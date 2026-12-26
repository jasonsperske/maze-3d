import * as THREE from "three";
import { TUNNEL } from "../utils/tunnels";
import { type MazeLayout } from "./mazeLayout";
import { ATLAS_GLSL, TRACE_GLSL, makeAtlas, type LightmapAtlas } from "./lightmapAtlas";
import { STACK_DEFINES, makeStackTextures, wrapLights } from "./stackLayout";
import { LAMPS } from "../utils/pools";
import { withTarget } from "./surfaceTextures";

/** A static light, already reduced to what the baker needs. */
export interface BakeLight {
  position: THREE.Vector3;
  /** Linear RGB radiant intensity. */
  color: THREE.Color;
  /** Emitter footprint in metres: [x, z] extents of a panel, or bulb diameter. */
  size: [number, number];
  /** Aim direction. Panels fall off with its cosine, spots are cut by the cone. */
  direction?: THREE.Vector3;
  /** Cosines of the outer and inner cone angles; omit for bulbs and panels. */
  cone?: [number, number];
  range: number;
  /** 0 = steady, 1 or 2 = one of the two animated flicker channels. */
  flicker: 0 | 1 | 2;
}

export interface BakeSurface {
  color: THREE.Color;
  map: THREE.Texture | null;
  tile: number;
}

const DIRECT_PASSES = 20;
const BOUNCES = 2;
const GATHER_PASSES = 20;
const RAYS_PER_PASS = 8;
const MAX_LIGHTS_PER_CELL = 24;
const DIRECT_DENSITY = 8;
const INDIRECT_DENSITY = 4;
/** Several storeys share one atlas, and so do tiers, so each gets a little less of it. */
const STACK_DENSITY = 6;

const VERTEX = /* glsl */ `
  void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const DECODE_GLSL = /* glsl */ `
  // Inverse of lmAddress: which surface point does this texel light?
  #ifdef HAS_STOREYS
  bool decodeTexel(vec2 px, out vec3 p, out vec3 n) {
    float cs = uGrid.z, H = uGrid.w;
    vec2 page = floor(px / pageSize(uAtlas));
    float s = page.y * uStack.z + page.x;
    if (s >= uStack.x) return false;
    px -= page * pageSize(uAtlas);
    ivec2 grid = ivec2(uGrid.xy);
    if (px.y < uAtlas.w) {
      bool ceiling = px.x >= uAtlas.y;
      vec2 xz = (px - vec2(ceiling ? uAtlas.y : 0.0, 0.0)) / uAtlas.x;
      if (xz.x > uGrid.x * cs) return false;
      ivec2 c = min(ivec2(floor(xz / cs)), grid - 1);
      vec4 here = cellAt(c, s);
      float code = here.b;
      // Under the shut-off side of a diagonal, borrow from the side that shows
      vec2 corner = cornerOf(here);
      vec2 f = xz / cs - vec2(c);
      xz -= corner * max(0.0, behind(corner, f) + 0.04) * 0.5 * cs;
      float y = ceiling ? ceilingOf(here) - 0.01 : code > 1.5 ? rampHeight(code, xz / cs - vec2(c)) + 0.03 : 0.01;
      p = vec3(xz.x, s * H + min(y, H - 0.005), xz.y);
      n = vec3(0.0, ceiling ? -1.0 : 1.0, 0.0);
      return true;
    }
    float side = px.x >= uAtlas.y ? 1.0 : -1.0;
    float along = (px.x - (side > 0.0 ? uAtlas.y : 0.0)) / uAtlas.x;
    float row = px.y - uAtlas.w;
    float line = floor(row / uAtlas.z);
    float y = clamp((row - line * uAtlas.z - 0.5) / (uAtlas.z - 1.0), 0.004, 0.996) * H;
    if (line > uGrid.x + uGrid.y + 1.5) {
      float row = line - uGrid.x - uGrid.y - 2.0;
      float column = floor(along / cs);
      if (column >= uGrid.x) return false;
      vec4 here = cellAt(ivec2(int(column), int(row)), s);
      // Just past the end of a diagonal: carry its last texels on a little
      if (cornerOf(here).x == 0.0) {
        float next = column + (along / cs - column < 0.5 ? -1.0 : 1.0);
        if (next < 0.0 || next >= uGrid.x || abs(along - max(column, next) * cs) > 0.6) return false;
        here = cellAt(ivec2(int(next), int(row)), s);
        along = clamp(along, next * cs + 0.05, (next + 1.0) * cs - 0.05);
        column = next;
      }
      vec2 corner = cornerOf(here);
      if (corner.x == 0.0 || corner.y * side > 0.0) return false;
      float f = clamp(along / cs - column, 0.02, 0.98);
      p = vec3((column + f) * cs, s * H + min(y, ceilingOf(here) - 0.02), (row + 0.5 - corner.y * corner.x * (f - 0.5)) * cs + side * 0.11);
      n = vec3(-corner.x, 0.0, -corner.y) * 0.70710678;
      return true;
    }
    bool xWall = line <= uGrid.x;
    if (!xWall) line -= uGrid.x + 1.0;
    if (along > (xWall ? uGrid.y : uGrid.x) * cs) return false;
    float across = line * cs + side * 0.105;
    if (across < 0.0 || across > (xWall ? uGrid.x : uGrid.y) * cs) return false;
    vec2 xz = xWall ? vec2(across, along) : vec2(along, across);
    ivec2 c = min(ivec2(floor(xz / cs)), grid - 1);
    // Rows inside the floor above or a ramp below borrow from the nearest open air
    vec4 here = cellAt(c, s);
    if (hasSlab(cellAt(c, s + 1.0))) y = min(y, ceilingOf(here) - 0.02);
    float code = here.b;
    if (code > 1.5) y = max(y, min(rampHeight(code, xz / cs - vec2(c)) + 0.05, H - 0.02));
    p = vec3(xz.x, s * H + y, xz.y);
    n = xWall ? vec3(side, 0.0, 0.0) : vec3(0.0, 0.0, side);
    return true;
  }
  #else
  bool decodeTexel(vec2 px, out vec3 p, out vec3 n) {
    float cs = uGrid.z;
    if (px.y < uAtlas.w) {
      bool ceiling = px.x >= uAtlas.y;
      vec2 xz = (px - vec2(ceiling ? uAtlas.y : 0.0, 0.0)) / uAtlas.x;
      if (xz.x > uGrid.x * cs) return false;
      ivec2 c = ivec2(min(floor(xz / cs), uGrid.xy - 1.0));
      float top = texelFetch(uWalls, c, 0).a * uGrid.w;
      float ground = 0.0;
      #ifdef HAS_RELIEF
        vec2 info = cellInfo(c);
        ground = info.r * uGrid.w;
        int code = int(info.g + 0.5);
        if (code > 0) {
          // Texels past the walls of a tunnel borrow from just inside them
          vec2 q = tunnelCoords(code, xz - vec2(c) * cs), across;
          const float W = ${(TUNNEL.half - 0.03).toFixed(3)};
          if (abs(q.y) > W) xz = vec2(c) * cs + tunnelPoint(code, clamp(q.x, 0.01, 0.99), clamp(q.y, -W, W), across);
        }
      #endif
      p = vec3(xz.x, ceiling ? top - 0.01 : ground + 0.01, xz.y);
      n = vec3(0.0, ceiling ? -1.0 : 1.0, 0.0);
      return true;
    }
    float side = px.x >= uAtlas.y ? 1.0 : -1.0;
    float along = (px.x - (side > 0.0 ? uAtlas.y : 0.0)) / uAtlas.x;
    float row = px.y - uAtlas.w;
    float line = floor(row / uAtlas.z);
    float y = clamp((row - line * uAtlas.z - 0.5) / (uAtlas.z - 1.0), 0.004, 0.996) * uGrid.w;
    bool xWall = line <= uGrid.x;
    if (!xWall) line -= uGrid.x + 1.0;
    if (along > (xWall ? uGrid.y : uGrid.x) * cs) return false;

    #ifdef HAS_RELIEF
      float inward = side > 0.0 ? line : line - 1.0;
      float beside = floor(along / cs);
      ivec2 facing = xWall ? ivec2(int(inward), int(beside)) : ivec2(int(beside), int(inward));
      if (inward < 0.0 || inward >= (xWall ? uGrid.x : uGrid.y)) return false;
      vec2 info = cellInfo(facing);
      // Nobody sees under the floor or over the ceiling, but the filter does
      y = clamp(y, info.r * uGrid.w + 0.01, texelFetch(uWalls, facing, 0).a * uGrid.w - 0.01);
      int code = int(info.g + 0.5);
      if (code > 0) {
        if (!xWall) return false;
        vec2 across;
        vec2 q = tunnelPoint(code, along / cs - beside, -side * ${(TUNNEL.half - 0.01).toFixed(3)}, across);
        p = vec3(float(facing.x) * cs + q.x, y, float(facing.y) * cs + q.y);
        n = side * vec3(across.x, 0.0, across.y);
        return true;
      }
    #endif

    // Skip strips with no wall on them. Texels near a junction are kept: wall
    // end caps and pillars borrow them.
    float cell = floor(along / cs);
    float junction = abs(along - floor(along / cs + 0.5) * cs);
    ivec2 edge = xWall ? ivec2(int(line), int(cell)) : ivec2(int(cell), int(line));
    vec4 w = texelFetch(uWalls, edge, 0);
    bool bare = junction > 0.6 && (xWall ? w.r : w.g) <= 0.0;
    #ifdef HAS_CHAMBERS
      // An open edge still has a face on it where the ceiling steps
      float behind = texelFetch(uWalls, max(edge - (xWall ? ivec2(1, 0) : ivec2(0, 1)), ivec2(0)), 0).a;
      bare = bare && abs(behind - w.a) < 1e-4;
      #ifdef HAS_RELIEF
        bare = bare && abs(cellInfo(edge).r - cellInfo(edge - (xWall ? ivec2(1, 0) : ivec2(0, 1))).r) < 1e-4;
      #endif
    #endif
    #ifdef HAS_RESTLESS
      // There may not be a wall here now, but there will be
      bare = false;
    #endif
    if (bare) return false;

    float offset = 0.105;
    #ifdef HAS_PILLARS
      if (junction < uPillarHalf + 0.06 && (xWall ? w.r : w.g) <= 0.0) offset = uPillarHalf + 0.01;
    #endif
    float across = line * cs + side * offset;
    // The far side of the outer shell looks out at nothing.
    if (across < 0.0 || across > (xWall ? uGrid.x : uGrid.y) * cs) return false;
    p = xWall ? vec3(across, y, along) : vec3(along, y, across);
    n = xWall ? vec3(side, 0.0, 0.0) : vec3(0.0, 0.0, side);
    return true;
  }
  #endif

  float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
`;

// Both targets are purely additive, so any number of passes can be summed:
//   target 0: rgb = steady irradiance,         a = flicker channel 1 (luma)
//   target 1: rgb = Σ direction × luminance,   a = flicker channel 2 (luma)
const DIRECT_FRAGMENT = /* glsl */ `
  layout(location = 0) out vec4 outIrradiance;
  layout(location = 1) out vec4 outDirection;
  ${ATLAS_GLSL}
  ${TRACE_GLSL}
  ${DECODE_GLSL}
  uniform highp sampler2D uLights;     // 4 texels per light
  uniform highp sampler2D uLightIndex; // MAX_LIGHTS_PER_CELL texels per cell
  uniform vec2 uJitter;
  uniform float uWeight;

  void main() {
    outIrradiance = vec4(0.0);
    outDirection = vec4(0.0);
    vec3 p, n;
    if (!decodeTexel(gl_FragCoord.xy, p, n)) return;
    ivec2 cell = clamp(ivec2(floor((p.xz + n.xz * 0.05) / uGrid.z)), ivec2(0), ivec2(uGrid.xy) - 1);
    #ifdef HAS_STOREYS
      cell.y += int(floor(p.y / uGrid.w)) * int(uGrid.y);
    #endif

    for (int k = 0; k < ${MAX_LIGHTS_PER_CELL}; k++) {
      int id = int(texelFetch(uLightIndex, ivec2(cell.x * ${MAX_LIGHTS_PER_CELL} + k, cell.y), 0).r);
      if (id < 0) break;
      vec4 a = texelFetch(uLights, ivec2(0, id), 0); // position, size.x
      vec4 b = texelFetch(uLights, ivec2(1, id), 0); // color, size.y
      vec4 c = texelFetch(uLights, ivec2(2, id), 0); // direction, range
      vec4 d = texelFetch(uLights, ivec2(3, id), 0); // cone cosines, flicker, kind

      vec3 toLight = a.xyz + vec3(uJitter.x * a.w, 0.0, uJitter.y * b.w) - p;
      float dist = length(toLight);
      vec3 l = toLight / dist;
      float ndl = dot(n, l);
      if (ndl <= 0.0 || dist > c.w) continue;

      float window = 1.0 - pow(dist / c.w, 4.0);
      float atten = window * window / max(dist * dist, 0.02);
      if (d.w > 0.5) {
        float aim = dot(-l, c.xyz);
        atten *= d.w > 1.5 ? smoothstep(d.x, d.y, aim) : max(aim, 0.0);
      }
      if (atten * ndl < 1e-4) continue;

      vec3 hn;
      if (traceMaze(p, l, dist - 0.02, 24, hn) >= 0.0) continue;

      vec3 e = b.rgb * (atten * ndl * uWeight);
      float lum = luma(e);
      if (d.z < 0.5) outIrradiance.rgb += e;
      else if (d.z < 1.5) outIrradiance.a += lum;
      else outDirection.a += lum;
      outDirection.rgb += l * lum;
    }
  }
`;

const GATHER_FRAGMENT = /* glsl */ `
  layout(location = 0) out vec4 outIrradiance;
  layout(location = 1) out vec4 outDirection;
  ${ATLAS_GLSL}
  ${TRACE_GLSL}
  ${DECODE_GLSL}
  uniform sampler2D uSource0;
  uniform sampler2D uSource1;
  uniform sampler2D uPrevious0;
  uniform sampler2D uPrevious1;
  uniform vec4 uSrcAtlas;
  uniform vec2 uSrcAtlasSize;
  uniform vec3 uWallAlbedo;
  uniform vec3 uFloorAlbedo;
  uniform vec3 uCeilingAlbedo;
  #ifdef HAS_WATER
    uniform highp sampler2D uWater;
    uniform float uSquare;
    uniform vec3 uWaterAlbedo;
    uniform vec3 uLampLight;
  #endif
  uniform sampler2D uWallMap;
  uniform sampler2D uFloorMap;
  uniform sampler2D uCeilingMap;
  uniform float uAmbient;
  uniform float uWeight;
  uniform int uFirstRay;
  uniform int uRayCount;

  float radicalInverse(uint bits) {
    bits = (bits << 16u) | (bits >> 16u);
    bits = ((bits & 0x55555555u) << 1u) | ((bits & 0xAAAAAAAAu) >> 1u);
    bits = ((bits & 0x33333333u) << 2u) | ((bits & 0xCCCCCCCCu) >> 2u);
    bits = ((bits & 0x0F0F0F0Fu) << 4u) | ((bits & 0xF0F0F0F0u) >> 4u);
    bits = ((bits & 0x00FF00FFu) << 8u) | ((bits & 0xFF00FF00u) >> 8u);
    return float(bits) * 2.3283064365386963e-10;
  }

  void main() {
    outIrradiance = vec4(0.0);
    outDirection = vec4(0.0);
    vec3 p, n;
    if (!decodeTexel(gl_FragCoord.xy, p, n)) return;
    vec3 t = abs(n.y) > 0.5 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    vec3 b = cross(n, t);

    for (int i = uFirstRay; i < uFirstRay + ${RAYS_PER_PASS}; i++) {
      vec2 xi = vec2((float(i) + 0.5) / float(uRayCount), radicalInverse(uint(i)));
      float phi = 6.2831853 * xi.y;
      float r = sqrt(xi.x);
      vec3 rd = normalize(t * (r * cos(phi)) + b * (r * sin(phi)) + n * sqrt(1.0 - xi.x));
      vec3 hn = vec3(0.0);
      float dist = traceMaze(p, rd, 60.0, 24, hn);

      // Ambient is an occluded constant: open space gets all of it, corners don't.
      float open = dist < 0.0 ? 1.0 : smoothstep(0.0, 2.2, dist);
      #ifdef HAS_STOREYS
        // What a dark corner sees of itself is dark. Only its way out isn't.
        vec3 seen = p + rd * max(dist - 0.02, 0.0);
        if (dist >= 0.0 && flagged(cellAt(ivec2(floor(seen.xz / uGrid.z)), floor(seen.y / uGrid.w)), DARK)) open = 0.0;
      #endif
      vec3 e = vec3(uAmbient * open);
      vec2 flick = vec2(0.0);

      if (dist >= 0.0) {
        vec3 hp = p + rd * dist + hn * 0.02;
        vec2 srcUv = lmAddressIn(hp, hn, uSrcAtlas, uSrcAtlasSize);
        vec2 uv = lmAddress(hp, hn);
        vec4 src0 = textureLod(uSource0, srcUv, 0.0);
        vec4 src1 = textureLod(uSource1, srcUv, 0.0);
        vec4 prev0 = textureLod(uPrevious0, uv, 0.0);
        vec4 prev1 = textureLod(uPrevious1, uv, 0.0);
        // The smallest mip is the surface's average colour.
        vec3 albedo = hn.y > 0.5
          ? uFloorAlbedo * textureLod(uFloorMap, vec2(0.5), 14.0).rgb
          : hn.y < -0.5
            ? uCeilingAlbedo * textureLod(uCeilingMap, vec2(0.5), 14.0).rgb
            : uWallAlbedo * textureLod(uWallMap, vec2(0.5), 14.0).rgb;
        #ifdef HAS_WATER
          if (hn.y > 0.5) {
            vec2 water = texelFetch(uWater, ivec2(hp.xz / uSquare), 0).rg;
            if (water.r > 0.0) {
              albedo = uWaterAlbedo;
              if (int(water.g + 0.5) >= LAMPS) e += uLampLight;
            }
          }
        #endif
        e += (src0.rgb + prev0.rgb) * albedo;
        flick = vec2(src0.a + prev0.a, src1.a + prev1.a) * luma(albedo);
      }

      e *= uWeight;
      flick *= uWeight;
      outIrradiance += vec4(e, flick.x);
      outDirection += vec4(rd * (luma(e) + flick.x + flick.y), flick.y);
    }
  }
`;

// Adds the low-density bounce light into the full-density atlas. Sampling is
// kept on its own side of any perpendicular wall so light can't bleed through.
const COMPOSE_FRAGMENT = /* glsl */ `
  layout(location = 0) out vec4 outIrradiance;
  layout(location = 1) out vec4 outDirection;
  ${ATLAS_GLSL}
  ${TRACE_GLSL}
  ${DECODE_GLSL}
  uniform sampler2D uPrevious0;
  uniform sampler2D uPrevious1;
  uniform vec4 uPrevAtlas;
  uniform vec2 uPrevAtlasSize;

  float keepSide(float v, float lowWall, float highWall) {
    float cs = uGrid.z;
    float cell = floor(v / cs);
    float margin = 0.5 / uPrevAtlas.x;
    float lo = lowWall > 0.0 ? cell * cs + margin : -1e6;
    float hi = highWall > 0.0 ? (cell + 1.0) * cs - margin : 1e6;
    return clamp(v, lo, hi);
  }

  void main() {
    outIrradiance = vec4(0.0);
    outDirection = vec4(0.0);
    vec3 p, n;
    if (!decodeTexel(gl_FragCoord.xy, p, n)) return;
    ivec2 c = ivec2(floor((p.xz + n.xz * 0.05) / uGrid.z));
    #ifdef HAS_STOREYS
      c.y += int(floor(p.y / uGrid.w)) * (int(uGrid.y) + 1);
    #endif
    vec4 here = texelFetch(uWalls, c, 0);
    float east = texelFetch(uWalls, c + ivec2(1, 0), 0).r;
    float south = texelFetch(uWalls, c + ivec2(0, 1), 0).g;
    #ifdef HAS_RELIEF
      // A ledge keeps light apart as well as a wall does, and tunnels see to themselves
      vec2 info = cellInfo(c);
      if (abs(cellInfo(c - ivec2(1, 0)).r - info.r) > 1e-4) here.r = 1.0;
      if (abs(cellInfo(c - ivec2(0, 1)).r - info.r) > 1e-4) here.g = 1.0;
      if (abs(cellInfo(c + ivec2(1, 0)).r - info.r) > 1e-4) east = 1.0;
      if (abs(cellInfo(c + ivec2(0, 1)).r - info.r) > 1e-4) south = 1.0;
      if (info.g > 0.5 && abs(n.y) < 0.5) here.rg = vec2(east = south = 0.0);
    #endif
    if (abs(n.x) < 0.5) p.x = keepSide(p.x, here.r, east);
    else if (abs(n.x) < 0.8) p.x = keepSide(p.x, 1.0, 1.0);
    if (abs(n.z) < 0.5) p.z = keepSide(p.z, here.g, south);

    vec2 uv = lmAddressIn(p, n, uPrevAtlas, uPrevAtlasSize);
    outIrradiance = textureLod(uPrevious0, uv, 0.0);
    outDirection = textureLod(uPrevious1, uv, 0.0);
  }
`;

function makeTarget(atlas: LightmapAtlas): THREE.WebGLRenderTarget {
  const target = new THREE.WebGLRenderTarget(atlas.width, atlas.height, {
    count: 2,
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: false,
    generateMipmaps: false,
  });
  return target;
}

function atlasVector(a: LightmapAtlas): THREE.Vector4 {
  return new THREE.Vector4(a.density, a.stripWidth, a.stripRows, a.stripTop);
}

/** Storeys, slab thickness, atlas columns, ceiling height: uStack in the shaders. */
export function stackVector(layout: MazeLayout, atlas: LightmapAtlas): THREE.Vector4 {
  const { stack } = layout;
  return stack
    ? new THREE.Vector4(stack.storeys, stack.slab, atlas.columns, stack.clear)
    : new THREE.Vector4(1, 0, 1, layout.wallHeight);
}

function halton(index: number, base: number): number {
  let f = 1;
  let r = 0;
  for (let i = index; i > 0; i = Math.floor(i / base)) {
    f /= base;
    r += f * (i % base);
  }
  return r;
}

function makeWallTexture(layout: MazeLayout): THREE.DataTexture {
  const w = layout.nx + 1;
  const h = layout.nz + 1;
  const data = new Float32Array(w * h * 4);
  const halfWall = layout.wallHeight / layout.maxHeight / 2;
  for (let z = 0; z < h; z++) {
    for (let x = 0; x < w; x++) data[(z * w + x) * 4 + 3] = layout.ceilingAt(x, z) / layout.maxHeight;
  }
  const pillarMask = new Uint8Array(w * h);
  for (const s of layout.segments) {
    const [x, z] = s.axis === "x" ? [s.line, s.along] : [s.along, s.line];
    data[(z * w + x) * 4 + (s.axis === "x" ? 0 : 1)] = s.kind === "half" ? halfWall : s.kind === "arch" ? 2 : s.kind === "tunnel" ? 3 : 1;
  }
  for (const p of layout.pillars) {
    const jx = Math.round(p.x / layout.cellSize);
    const jz = Math.round(p.z / layout.cellSize);
    for (let k = 0; k < 4; k++) {
      const x = jx - (k & 1);
      const z = jz - (k >> 1);
      if (x >= 0 && z >= 0) pillarMask[z * w + x] |= 1 << k;
    }
  }
  pillarMask.forEach((mask, i) => (data[i * 4 + 2] = mask / 255));
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
  tex.needsUpdate = true;
  return tex;
}

/** Floor height, and tunnel code per cell. */
function makeCellTexture(layout: MazeLayout): THREE.DataTexture {
  const { nx, nz, maxHeight } = layout;
  const data = new Float32Array(nx * nz * 2);
  for (let z = 0; z < nz; z++) {
    for (let x = 0; x < nx; x++) data.set([layout.floorAt(x, z) / maxHeight, layout.tunnelAt(x, z)], (z * nx + x) * 2);
  }
  const tex = new THREE.DataTexture(data, nx, nz, THREE.RGFormat, THREE.FloatType);
  tex.needsUpdate = true;
  return tex;
}

function makeLightTextures(layout: MazeLayout, lights: BakeLight[]) {
  const data = new Float32Array(Math.max(1, lights.length) * 16);
  lights.forEach((l, i) => {
    const kind = l.cone ? 2 : l.direction ? 1 : 0;
    const d = l.direction ?? new THREE.Vector3(0, -1, 0);
    data.set(
      [
        l.position.x, l.position.y, l.position.z, l.size[0],
        l.color.r, l.color.g, l.color.b, l.size[1],
        d.x, d.y, d.z, l.range,
        l.cone?.[0] ?? 0, l.cone?.[1] ?? 0, l.flicker, kind,
      ],
      i * 16
    );
  });
  const lightTex = new THREE.DataTexture(
    data, 4, Math.max(1, lights.length), THREE.RGBAFormat, THREE.FloatType
  );
  lightTex.needsUpdate = true;

  // Strongest lights that can reach each cell, so texels never loop over the
  // whole maze.
  const { nx, nz, cellSize } = layout;
  const storeys = layout.stack?.storeys ?? 1;
  const rows = nz * storeys;
  const index = new Float32Array(nx * MAX_LIGHTS_PER_CELL * rows).fill(-1);
  for (let row = 0; row < rows; row++) {
    const z = row % nz;
    const storey = Math.floor(row / nz);
    for (let x = 0; x < nx; x++) {
      const near = lights
        .map((l, i) => {
          const dx = Math.max(0, Math.abs(l.position.x - (x + 0.5) * cellSize) - cellSize / 2);
          const dz = Math.max(0, Math.abs(l.position.z - (z + 0.5) * cellSize) - cellSize / 2);
          // A lamp on another storey has to find a hole to shine through
          const floors = layout.stack ? Math.abs(Math.floor(l.position.y / layout.stack.rise) - storey) : 0;
          const d = Math.hypot(dx, dz) + floors * 4;
          return { i, d, reach: d < l.range };
        })
        .filter((e) => e.reach)
        .sort((a, b) => a.d - b.d)
        .slice(0, MAX_LIGHTS_PER_CELL);
      near.forEach((e, k) => {
        index[(row * nx + x) * MAX_LIGHTS_PER_CELL + k] = e.i;
      });
    }
  }
  const indexTex = new THREE.DataTexture(
    index, nx * MAX_LIGHTS_PER_CELL, rows, THREE.RedFormat, THREE.FloatType
  );
  indexTex.needsUpdate = true;
  return { lightTex, indexTex };
}

/**
 * Bakes the maze's static lighting on the GPU: area-light shadows plus two
 * bounces of indirect light, traced against the wall grid.
 *
 * Work is split into small passes and `step()` runs a few per frame, so even a
 * phone or a headset never sees one long stall. Once `done`, the result costs
 * the scene two texture reads per pixel however many fixtures are placed.
 */
export class LightmapBaker {
  readonly atlas: LightmapAtlas;
  readonly target: THREE.WebGLRenderTarget;
  readonly wallTexture: THREE.DataTexture;
  readonly cellTexture: THREE.DataTexture | null;
  done = false;

  private passes: Array<(gl: THREE.WebGLRenderer) => void> = [];
  private disposables: Array<{ dispose(): void }> = [];
  private materials: THREE.ShaderMaterial[] = [];
  private scene = new THREE.Scene();
  private camera = new THREE.Camera();
  private quad: THREE.Mesh;

  constructor(
    gl: THREE.WebGLRenderer,
    layout: MazeLayout,
    lights: BakeLight[],
    surfaces: { wall: BakeSurface; floor: BakeSurface; ceiling: BakeSurface },
    ambient: number,
    water?: Record<string, THREE.IUniform>
  ) {
    // Tall levels are narrow but need a long strip of atlas for each wall
    const maxSize = Math.min(layout.relief ? 6144 : 4096, gl.capabilities.maxTextureSize);
    this.atlas = makeAtlas(layout, layout.stack || layout.relief ? STACK_DENSITY : DIRECT_DENSITY, maxSize);
    const low = makeAtlas(layout, Math.min(INDIRECT_DENSITY, this.atlas.density), maxSize);

    this.target = makeTarget(this.atlas);
    const stackTextures = layout.stack && makeStackTextures(layout.stack);
    this.wallTexture = stackTextures?.walls ?? makeWallTexture(layout);
    this.cellTexture = layout.relief ? makeCellTexture(layout) : null;
    const { lightTex, indexTex } = makeLightTextures(layout, layout.stack ? wrapLights(layout.stack, lights) : lights);
    const white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    white.needsUpdate = true;

    const geometry = new THREE.PlaneGeometry(2, 2);
    this.quad = new THREE.Mesh(geometry);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);

    const defines: Record<string, string> = {};
    if (layout.pillars.length) defines.HAS_PILLARS = "";
    if (layout.restless) defines.HAS_RESTLESS = "";
    if (layout.maxHeight > layout.wallHeight) defines.HAS_CHAMBERS = "";
    if (layout.stack) Object.assign(defines, STACK_DEFINES);
    if (water) Object.assign(defines, { HAS_WATER: "", LAMPS });
    if (layout.relief) Object.assign(defines, { HAS_RELIEF: "", HAS_CHAMBERS: "" });
    const common = (atlas: LightmapAtlas) => ({
      uGrid: { value: new THREE.Vector4(layout.nx, layout.nz, layout.cellSize, layout.maxHeight) },
      uAtlas: { value: atlasVector(atlas) },
      uAtlasSize: { value: new THREE.Vector2(atlas.width, atlas.height) },
      uWalls: { value: this.wallTexture },
      uCells: { value: this.cellTexture },
      uPillarHalf: { value: (layout.pillars[0]?.size ?? 0) / 2 },
      uStack: { value: stackVector(layout, atlas) },
      uBoxes: { value: stackTextures?.boxes ?? null },
    });
    const material = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>) => {
      const m = new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader: VERTEX,
        fragmentShader,
        uniforms,
        defines,
        depthTest: false,
        depthWrite: false,
        transparent: true,
        blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneFactor,
        blendSrcAlpha: THREE.OneFactor,
        blendDstAlpha: THREE.OneFactor,
      });
      this.disposables.push(m);
      this.materials.push(m);
      return m;
    };

    // --- Direct light, one area-light sample per pass
    const direct = material(DIRECT_FRAGMENT, {
      ...common(this.atlas),
      uLights: { value: lightTex },
      uLightIndex: { value: indexTex },
      uJitter: { value: new THREE.Vector2() },
      uWeight: { value: 1 / DIRECT_PASSES },
    });
    for (let i = 0; i < DIRECT_PASSES; i++) {
      this.passes.push((r) => {
        direct.uniforms.uJitter.value.set(halton(i + 1, 2) - 0.5, halton(i + 1, 3) - 0.5);
        this.draw(r, direct, this.target, i === 0);
      });
    }

    // --- Indirect light, at half density since it has no hard edges
    const albedo = (s: BakeSurface) => ({ value: s.color });
    const map = (s: BakeSurface) => ({ value: s.map ?? white });
    let previous = makeTarget(low);
    const empty = previous;
    this.passes.push((r) => this.draw(r, null, empty, true));
    this.disposables.push(previous);
    for (let bounce = 0; bounce < BOUNCES; bounce++) {
      const next = makeTarget(low);
      const gather = material(GATHER_FRAGMENT, {
        ...common(low),
        ...water,
        uSource0: { value: this.target.textures[0] },
        uSource1: { value: this.target.textures[1] },
        uPrevious0: { value: previous.textures[0] },
        uPrevious1: { value: previous.textures[1] },
        uSrcAtlas: { value: atlasVector(this.atlas) },
        uSrcAtlasSize: { value: new THREE.Vector2(this.atlas.width, this.atlas.height) },
        uWallAlbedo: albedo(surfaces.wall),
        uFloorAlbedo: albedo(surfaces.floor),
        uCeilingAlbedo: albedo(surfaces.ceiling),
        uWallMap: map(surfaces.wall),
        uFloorMap: map(surfaces.floor),
        uCeilingMap: map(surfaces.ceiling),
        uAmbient: { value: ambient },
        uWeight: { value: 1 / (GATHER_PASSES * RAYS_PER_PASS) },
        uFirstRay: { value: 0 },
        uRayCount: { value: GATHER_PASSES * RAYS_PER_PASS },
      });
      for (let i = 0; i < GATHER_PASSES; i++) {
        this.passes.push((r) => {
          gather.uniforms.uFirstRay.value = i * RAYS_PER_PASS;
          this.draw(r, gather, next, i === 0);
        });
      }
      this.disposables.push(next);
      previous = next;
    }

    const compose = material(COMPOSE_FRAGMENT, {
      ...common(this.atlas),
      uPrevious0: { value: previous.textures[0] },
      uPrevious1: { value: previous.textures[1] },
      uPrevAtlas: { value: atlasVector(low) },
      uPrevAtlasSize: { value: new THREE.Vector2(low.width, low.height) },
    });
    this.passes.push((r) => this.draw(r, compose, this.target, false));

    this.disposables.push(geometry, lightTex, indexTex, white);
    if (stackTextures) this.disposables.push(stackTextures.boxes);
  }

  /** Build the bake shaders off the main thread where the browser allows it. */
  async compile(gl: THREE.WebGLRenderer): Promise<void> {
    await Promise.all(
      this.materials.map((m) =>
        withTarget(gl, this.target, () => gl.compileAsync(new THREE.Mesh(this.quad.geometry, m), this.camera))
      )
    );
  }

  /** Run up to `count` passes. Returns true once the lightmap is complete. */
  step(gl: THREE.WebGLRenderer, count: number): boolean {
    for (let i = 0; i < count && this.passes.length > 0; i++) this.passes.shift()!(gl);
    if (!this.done && this.passes.length === 0) {
      this.done = true;
      this.releaseScratch();
    }
    return this.done;
  }

  private draw(
    gl: THREE.WebGLRenderer,
    material: THREE.Material | null,
    target: THREE.WebGLRenderTarget,
    clear: boolean
  ) {
    const autoClear = gl.autoClear;
    gl.autoClear = false;
    withTarget(gl, target, () => {
      if (clear) {
        const color = gl.getClearColor(new THREE.Color());
        const alpha = gl.getClearAlpha();
        gl.setClearColor(0x000000, 0);
        gl.clear(true, false, false);
        gl.setClearColor(color, alpha);
      }
      if (material) {
        this.quad.material = material;
        gl.render(this.scene, this.camera);
      }
    });
    gl.autoClear = autoClear;
  }

  private releaseScratch() {
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
  }

  dispose() {
    this.passes = [];
    this.releaseScratch();
    this.target.dispose();
    this.wallTexture.dispose();
    this.cellTexture?.dispose();
  }
}
