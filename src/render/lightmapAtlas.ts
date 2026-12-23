import { type MazeLayout } from "./mazeLayout";

/**
 * Lightmap atlas addressing.
 *
 * The maze is a regular grid, so no chart packing is needed: the floor and the
 * ceiling are two rectangles, and every grid line owns a full-length strip for
 * each of its two sides. Any (position, axis-aligned normal) maps straight to a
 * texel, which lets the baker, the reflection tracer and the geometry builder
 * all agree on addresses without sharing any lookup tables.
 *
 *   +----------+----------+
 *   |  floor   | ceiling  |  nz * cellSize * density
 *   +----------+----------+
 *   | side −   | side +   |  one row of `stripRows` texels per grid line,
 *   | ...      | ...      |  x-lines first, then z-lines
 *   +----------+----------+
 */
export interface LightmapAtlas {
  width: number;
  height: number;
  /** Texels per metre along the ground plane. */
  density: number;
  stripWidth: number;
  stripRows: number;
  stripTop: number;
}

export function makeAtlas(layout: MazeLayout, density: number, maxSize: number): LightmapAtlas {
  const { nx, nz, cellSize, maxHeight } = layout;
  for (let d = density; ; d--) {
    const stripWidth = Math.max(nx, nz) * cellSize * d;
    const stripRows = Math.max(4, Math.round(maxHeight * d));
    const stripTop = nz * cellSize * d;
    const width = stripWidth * 2;
    const height = stripTop + (nx + nz + 2) * stripRows;
    if (d <= 1 || Math.max(width, height) <= maxSize) {
      return { width, height, density: d, stripWidth, stripRows, stripTop };
    }
  }
}

/** CPU twin of the GLSL lmAddress(): atlas UV for a point on an axis-aligned face. */
export function lightmapUV(
  layout: MazeLayout,
  atlas: LightmapAtlas,
  x: number, y: number, z: number,
  nx: number, ny: number, nz: number,
  out: [number, number]
): void {
  const { cellSize, maxHeight } = layout;
  const { density, stripWidth, stripRows, stripTop, width, height } = atlas;
  let px: number;
  let py: number;
  if (Math.abs(ny) > 0.71) {
    px = x * density + (ny > 0 ? 0 : stripWidth);
    py = z * density;
  } else {
    const alongZ = Math.abs(nx) > Math.abs(nz);
    const line = alongZ
      ? Math.round(x / cellSize)
      : layout.nx + 1 + Math.round(z / cellSize);
    const positive = (alongZ ? nx : nz) > 0;
    px = (alongZ ? z : x) * density + (positive ? stripWidth : 0);
    const v = Math.min(1, Math.max(0, y / maxHeight));
    py = stripTop + line * stripRows + 0.5 + v * (stripRows - 1);
  }
  out[0] = px / width;
  out[1] = py / height;
}

export const ATLAS_GLSL = /* glsl */ `
  uniform vec4 uGrid;       // nx, nz, cellSize, tallest ceiling
  uniform vec4 uAtlas;      // density, stripWidth, stripRows, stripTop
  uniform vec2 uAtlasSize;

  // atlas = (density, stripWidth, stripRows, stripTop)
  vec2 lmAddressIn(vec3 p, vec3 n, vec4 atlas, vec2 size) {
    vec2 px;
    if (abs(n.y) > 0.71) {
      px = p.xz * atlas.x + vec2(n.y > 0.0 ? 0.0 : atlas.y, 0.0);
    } else {
      bool alongZ = abs(n.x) > abs(n.z);
      float line = alongZ ? floor(p.x / uGrid.z + 0.5) : uGrid.x + 1.0 + floor(p.z / uGrid.z + 0.5);
      px.x = (alongZ ? p.z : p.x) * atlas.x + ((alongZ ? n.x : n.z) > 0.0 ? atlas.y : 0.0);
      px.y = atlas.w + line * atlas.z + 0.5 + clamp(p.y / uGrid.w, 0.0, 1.0) * (atlas.z - 1.0);
    }
    return px / size;
  }

  vec2 lmAddress(vec3 p, vec3 n) { return lmAddressIn(p, n, uAtlas, uAtlasSize); }
`;

/**
 * Grid ray tracer. uWalls holds one texel per cell: r/g are the relative
 * heights of the walls on the cell's west and north edges, b is a bitmask of
 * which corners carry a pillar, a is the relative height of its ceiling.
 */
export const TRACE_GLSL = /* glsl */ `
  uniform highp sampler2D uWalls;
  uniform float uPillarHalf;

  // Slab test against a square column centred on c. Returns entry distance or -1.
  float hitPillar(vec2 o, vec2 inv, vec2 c, out vec3 n) {
    vec2 a = (c - uPillarHalf - o) * inv;
    vec2 b = (c + uPillarHalf - o) * inv;
    vec2 lo = min(a, b);
    vec2 hi = max(a, b);
    float enter = max(lo.x, lo.y);
    n = lo.x > lo.y ? vec3(-sign(inv.x), 0.0, 0.0) : vec3(0.0, 0.0, -sign(inv.y));
    return (min(hi.x, hi.y) > max(enter, 0.0)) ? max(enter, 0.0) : -1.0;
  }

  // Distance to the first surface, or -1 if nothing is hit before tmax.
  float traceMaze(vec3 ro, vec3 rd, float tmax, int maxSteps, out vec3 n) {
    float cs = uGrid.z;
    float h = uGrid.w;
    rd.x = abs(rd.x) < 1e-5 ? 1e-5 : rd.x;
    rd.z = abs(rd.z) < 1e-5 ? 1e-5 : rd.z;
    vec2 p = ro.xz / cs;
    ivec2 c = ivec2(floor(p));
    ivec2 stp = ivec2(rd.x > 0.0 ? 1 : -1, rd.z > 0.0 ? 1 : -1);
    vec2 inv = cs / abs(rd.xz);
    vec2 f = p - vec2(c);
    vec2 t2 = vec2(rd.x > 0.0 ? 1.0 - f.x : f.x, rd.z > 0.0 ? 1.0 - f.y : f.y) * inv;
    float ty = rd.y > 1e-5 ? (h - ro.y) / rd.y : (rd.y < -1e-5 ? -ro.y / rd.y : 1e9);
    float end = min(ty, tmax);
    ivec2 grid = ivec2(uGrid.xy);

    for (int i = 0; i < maxSteps; i++) {
      if (c.x < 0 || c.y < 0 || c.x >= grid.x || c.y >= grid.y) return -1.0;
      bool crossX = t2.x < t2.y;
      float t = crossX ? t2.x : t2.y;
      #ifdef HAS_CHAMBERS
        if (rd.y > 1e-5) {
          ty = (texelFetch(uWalls, c, 0).a * h - ro.y) / rd.y;
          end = min(ty, tmax);
        }
      #endif

      #ifdef HAS_PILLARS
        int mask = int(texelFetch(uWalls, c, 0).b * 255.0 + 0.5);
        if (mask != 0) {
          float best = 1e9;
          vec3 pn;
          for (int k = 0; k < 4; k++) {
            if ((mask & (1 << k)) == 0) continue;
            float tp = hitPillar(ro.xz, 1.0 / rd.xz, vec2(c + ivec2(k & 1, k >> 1)) * cs, pn);
            if (tp >= 0.0 && tp < best) { best = tp; n = pn; }
          }
          if (best < min(t, end)) return best;
        }
      #endif

      if (t >= end) break;
      float y = (ro.y + rd.y * t) / h;
      if (crossX) {
        float wall = texelFetch(uWalls, ivec2(stp.x > 0 ? c.x + 1 : c.x, c.y), 0).r;
        if (wall > 0.0 && y <= wall) { n = vec3(-float(stp.x), 0.0, 0.0); return t; }
        c.x += stp.x;
        t2.x += inv.x;
      } else {
        float wall = texelFetch(uWalls, ivec2(c.x, stp.y > 0 ? c.y + 1 : c.y), 0).g;
        if (wall > 0.0 && y <= wall) { n = vec3(0.0, 0.0, -float(stp.y)); return t; }
        c.y += stp.y;
        t2.y += inv.y;
      }
      #ifdef HAS_CHAMBERS
        // The drop where a tall room meets a low corridor
        if (c.x >= 0 && c.y >= 0 && c.x < grid.x && c.y < grid.y && y > texelFetch(uWalls, c, 0).a + 1e-4) {
          n = crossX ? vec3(-float(stp.x), 0.0, 0.0) : vec3(0.0, 0.0, -float(stp.y));
          return t;
        }
      #endif
    }
    if (ty <= tmax) { n = vec3(0.0, -sign(rd.y), 0.0); return ty; }
    return -1.0;
  }
`;
