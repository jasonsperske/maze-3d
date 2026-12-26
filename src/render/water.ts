import * as THREE from "three";
import { WATER_DROP, type WaterMap } from "../utils/pools";

/** What the light bake sees when it looks at a pool. */
const WATER_ALBEDO = new THREE.Color(0.2, 0.62, 0.62);

/** And what comes up out of one with its lamps on. */
const LAMP_LIGHT = new THREE.Color(0.55, 1.9, 1.9);

export interface WaterTextures {
  uniforms: Record<string, THREE.IUniform>;
  dispose(): void;
}

export function makeWaterTextures(water: WaterMap | undefined, tint: string, murk = 1): WaterTextures | null {
  if (!water) return null;
  const { nx, nz } = water;
  const data = new Float32Array(nx * nz * 2);
  water.depth.forEach((d, i) => {
    data[i * 2] = d;
    data[i * 2 + 1] = water.edges[i];
  });
  const basin = new THREE.DataTexture(data, nx, nz, THREE.RGFormat, THREE.FloatType);
  basin.needsUpdate = true;
  const glow = new THREE.DataTexture(water.glow, nx, nz, THREE.RedFormat);
  glow.magFilter = glow.minFilter = THREE.LinearFilter;
  glow.unpackAlignment = 1;
  glow.needsUpdate = true;
  const caustic = makeCaustics();
  return {
    uniforms: {
      uWater: { value: basin },
      uWaterGlow: { value: glow },
      uCaustic: { value: caustic },
      uWaterTint: { value: new THREE.Color(tint) },
      uMurk: { value: murk },
      uWaterAlbedo: { value: WATER_ALBEDO },
      uLampLight: { value: LAMP_LIGHT },
      uSquare: { value: water.square },
      uTime: { value: 0 },
      uWade: { value: 0 },
    },
    dispose: () => [basin, glow, caustic].forEach((t) => t.dispose()),
  };
}

/** Tiling web of bright lines: light focused by a rippled surface. */
function makeCaustics(): THREE.DataTexture {
  const size = 256;
  const cells = 7;
  const point = (x: number, y: number, c: number) => {
    const wrap = (v: number) => ((v % cells) + cells) % cells;
    const s = Math.sin(wrap(x) * 127.1 + wrap(y) * 311.7 + c * 74.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const data = new Uint8Array(size * size);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const [u, v] = [(px / size) * Math.PI * 2, (py / size) * Math.PI * 2];
      const x = (px / size) * cells + 0.16 * Math.sin(v * 3) + 0.08 * Math.sin(u * 5 + v * 2);
      const y = (py / size) * cells + 0.16 * Math.sin(u * 4 + 1) + 0.08 * Math.cos(v * 6 - u);
      const [ix, iy] = [Math.floor(x), Math.floor(y)];
      let nearest = 9;
      let second = 9;
      for (let gx = ix - 1; gx <= ix + 1; gx++) {
        for (let gy = iy - 1; gy <= iy + 1; gy++) {
          const d = Math.hypot(gx + 0.1 + 0.8 * point(gx, gy, 0) - x, gy + 0.1 + 0.8 * point(gx, gy, 1) - y);
          if (d < nearest) [nearest, second] = [d, nearest];
          else if (d < second) second = d;
        }
      }
      data[py * size + px] = 255 * Math.min(1, Math.exp(-(second - nearest) * 5.5));
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RedFormat);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

/** For every surface on a level with water: its light, thrown back up at the room. */
export const CAUSTIC_GLSL = /* glsl */ `
  uniform sampler2D uCaustic;
  uniform sampler2D uWaterGlow;
  uniform highp float uTime;
  uniform float uSquare;

  // Two webs drifting through each other; light gathers where they agree
  float caustic(vec2 p) {
    float a = texture2D(uCaustic, p * 0.31 + vec2(0.021, 0.013) * uTime).r;
    float b = texture2D(uCaustic, p.yx * 0.27 + vec2(-0.017, 0.019) * uTime + 0.37).r;
    return min(a, b);
  }

  float shimmer(vec3 p, vec3 n) {
    vec2 at = (p.xz + n.xz * 0.45) / (uGrid.xy * uGrid.z);
    float near = texture2D(uWaterGlow, at).r;
    vec2 q = abs(n.y) > 0.5 ? p.xz : vec2(abs(n.x) > 0.5 ? p.z : p.x, p.y * 0.8);
    q += 0.25 * sin(q.yx * 1.3 + uTime * vec2(0.5, 0.4));
    #ifdef HAS_RELIEF
      p.y -= cellInfo(ivec2(floor(at * uGrid.xy))).r * uGrid.w;
    #endif
    // Faint overhead, strongest low on the walls, and none on the lip of the pool
    float reach = smoothstep(-0.02, 0.1, p.y + step(0.5, n.y)) * mix(0.35, 1.0, exp(-max(p.y, 0.0) * 0.45));
    return 1.0 + near * near * reach * (caustic(q * 0.6) * 1.1 - 0.16);
  }
`;

/**
 * The surface of the water, and everything under it. The basins have no geometry
 * of their own: each pixel follows its refracted ray down through the squares of
 * the pool until it meets a side, a step, a pillar or the bottom.
 */
export const WATER_GLSL = /* glsl */ `
  uniform highp sampler2D uWater;
  uniform vec3 uWaterTint;
  uniform float uMurk;
  uniform float uWade;

  vec3 waterNormal(vec3 p) {
    vec2 slope = vec2(0.0);
    float k = 1.1;
    float amp = 0.011;
    vec2 q = p.xz + 0.3 * sin(p.zx * 0.7 + uTime * 0.2);
    for (int i = 0; i < 6; i++) {
      float a = float(i) * 2.4 + 0.6;
      vec2 d = vec2(cos(a), sin(a));
      slope += d * cos(dot(d, q) * k + uTime * sqrt(k) * 1.3) * amp;
      k *= 1.62;
      amp *= 0.94;
    }
    // Rings going out from whoever is wading
    vec2 away = p.xz - cameraPosition.xz;
    float r = max(length(away), 0.05);
    slope += away / r * (cos(r * 8.0 - uTime * 7.0) * exp(-r * 0.6) * 0.13 * uWade);
    slope /= 1.0 + distance(p, cameraPosition) * 0.05;
    return normalize(vec3(-slope.x, 1.0, -slope.y));
  }

  // Colour of whatever is at the end of the refracted ray, through the water, and
  // the light of any lamps down there
  vec3 basinColor(vec3 p, vec3 rd, float eye, out vec3 glow) {
    // From here on heights are from the deck
    p.y = ${(-WATER_DROP).toFixed(3)};
    rd = mix(rd, vec3(1e-5), vec3(lessThan(abs(rd), vec3(1e-5))));
    vec2 g = p.xz / uSquare;
    ivec2 size = textureSize(uWater, 0);
    ivec2 c = clamp(ivec2(floor(g)), ivec2(0), size - 1);
    ivec2 stp = ivec2(rd.x > 0.0 ? 1 : -1, rd.z > 0.0 ? 1 : -1);
    vec2 inv = uSquare / abs(rd.xz);
    vec2 f = g - vec2(c);
    vec2 t2 = vec2(rd.x > 0.0 ? 1.0 - f.x : f.x, rd.z > 0.0 ? 1.0 - f.y : f.y) * inv;
    vec2 here = texelFetch(uWater, c, 0).rg;
    bool lamps = int(here.g + 0.5) >= LAMPS;
    vec3 n = vec3(0.0, 1.0, 0.0);
    float t = 0.0;

    for (int i = 0; i < 48; i++) {
      float down = (-here.r - p.y) / rd.y;
      bool crossX = t2.x < t2.y;
      t = crossX ? t2.x : t2.y;
      #ifdef HAS_PILLARS
        int corners = int(here.g + 0.5) & 15;
        if (corners != 0) {
          vec3 pn;
          bool hit = false;
          for (int k = 0; k < 4; k++) {
            if ((corners & (1 << k)) == 0) continue;
            float tp = hitPillar(p.xz, 1.0 / rd.xz, vec2(c + ivec2(k & 1, k >> 1)) * uSquare, pn);
            if (tp >= 0.0 && tp < min(t, down)) { t = tp; n = pn; hit = true; }
          }
          if (hit) break;
        }
      #endif
      if (down <= t) { t = down; break; }
      ivec2 to = c + (crossX ? ivec2(stp.x, 0) : ivec2(0, stp.y));
      vec3 side = crossX ? vec3(-float(stp.x), 0.0, 0.0) : vec3(0.0, 0.0, -float(stp.y));
      if (to.x < 0 || to.y < 0 || to.x >= size.x || to.y >= size.y) { n = side; break; }
      vec2 next = texelFetch(uWater, to, 0).rg;
      int edge = int((crossX ? max(c, to).x == to.x : max(c, to).y == to.y) ? next.g + 0.5 : here.g + 0.5);
      if ((edge & (crossX ? 16 : 32)) != 0) {
        // Walls are a little thicker than the line they stand on
        t = max(0.0, t - 0.1 / abs(crossX ? rd.x : rd.z));
        n = side;
        break;
      }
      if (p.y + rd.y * t < -next.r) { n = side; break; }
      c = to;
      here = next;
      if (crossX) t2.x += inv.x; else t2.y += inv.y;
    }

    vec3 q = p + rd * t;
    vec2 uv = n.y > 0.5 ? q.xz : vec2(abs(n.x) > 0.5 ? q.z : q.x, q.y);
    float slant = max(abs(dot(rd, n)), 0.2);
    float lod = clamp(log2((eye + t) * 1.3 * uReflectTiles.x / slant), 0.0, 9.0);
    vec3 color = textureLod(uWallMap, uv * uReflectTiles.x, lod).rgb;
    float under = p.y - q.y;
    // Band of darker tile along the waterline
    if (n.y < 0.5) color *= mix(vec3(1.0), uWaterTint * 0.55, step(under, 0.16));
    color *= n.y > 0.5 ? 1.0 : 0.72;
    float web = caustic(q.xz * 0.75 + q.y * 0.4);
    float focus = smoothstep(0.05, 0.6, under) * exp(-under * 0.35);
    color *= 0.82 + web * 1.5 * focus;
    // Light goes down through the water and comes back up through it
    float path = t + under;
    vec3 through = exp(-(1.0 - uWaterTint) * path * 0.42 * uMurk);
    glow = vec3(0.0);
    if (lamps) {
      // Round fittings in the sides, one to a cell, and the haze of light they make
      float d = n.y > 0.5 ? 9.0 : length(vec2(mod(uv.x, uGrid.z) - uGrid.z * 0.5, under - 0.62));
      float fill = 0.42 * exp(-under * 0.16) + 1.1 * exp(-d * 1.5);
      glow = through * (color * fill + vec3(0.85, 1.0, 0.95) * 5.0 * smoothstep(0.15, 0.12, d));
      glow += uWaterTint * uWaterTint * vec3(0.30, 0.42, 0.44) * (1.0 - exp(-path * 0.35)) * mix(1.0, 0.3, smoothstep(3.0, 15.0, path));
    }
    vec3 scattered = uWaterTint * vec3(0.30, 0.40, 0.46);
    return mix(scattered * exp(-under * 0.3 * uMurk), color, through);
  }
`;
