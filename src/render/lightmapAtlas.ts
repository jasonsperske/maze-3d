import { ARCH } from "../utils/arches";
import { TUNNEL } from "../utils/tunnels";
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
 *
 * The walls of a tunnel aren't on grid lines, but a cell with one in it has no
 * other walls showing. They borrow the strips just inside its west and east sides.
 *
 * Multi-storey levels repeat that page once per storey, `columns` to a row, and
 * add a strip per row of cells for the walls that cut across them diagonally.
 */
export interface LightmapAtlas {
  width: number;
  height: number;
  /** Texels per metre along the ground plane. */
  density: number;
  stripWidth: number;
  stripRows: number;
  stripTop: number;
  /** Pages side by side; 1 for single-storey levels. */
  columns: number;
}

/** Metres of wall that get as many rows as they would columns. */
const TALLEST = 14;

/** Strips on a page. */
const stripCount = ({ nx, nz, stack }: MazeLayout) => nx + nz + 2 + (stack ? nz : 0);

export function makeAtlas(layout: MazeLayout, density: number, maxSize: number): LightmapAtlas {
  const { nx, nz, cellSize, maxHeight } = layout;
  const pages = layout.stack?.storeys ?? 1;
  for (let d = density; ; d--) {
    const stripWidth = Math.max(nx, nz) * cellSize * d;
    // Where there are caverns walls get taller than their light has any detail for
    const tallest = layout.relief ? Math.min(maxHeight, TALLEST) : maxHeight;
    const stripRows = Math.max(4, Math.round(tallest * d));
    const stripTop = nz * cellSize * d;
    const pageWidth = stripWidth * 2;
    const pageHeight = stripTop + stripCount(layout) * stripRows;
    // Whichever number of columns comes out closest to square
    let best: LightmapAtlas | null = null;
    for (let columns = 1; columns <= pages; columns++) {
      const width = pageWidth * columns;
      const height = pageHeight * Math.ceil(pages / columns);
      if (!best || Math.max(width, height) < Math.max(best.width, best.height)) {
        best = { width, height, density: d, stripWidth, stripRows, stripTop, columns };
      }
    }
    if (d <= 1 || Math.max(best!.width, best!.height) <= maxSize) return best!;
  }
}

/** CPU twin of the GLSL lmAddress(): atlas UV for a point on an axis-aligned face. */
export function lightmapUV(
  layout: MazeLayout,
  atlas: LightmapAtlas,
  x: number, y: number, z: number,
  nx: number, ny: number, nz: number,
  out: [number, number],
  storey = 0
): void {
  const { cellSize, maxHeight } = layout;
  const { density, stripWidth, stripRows, stripTop, width, height } = atlas;
  let px: number;
  let py: number;
  if (Math.abs(ny) > 0.71) {
    px = x * density + (ny > 0 ? 0 : stripWidth);
    py = z * density;
  } else {
    const alongZ = Math.abs(nx) > Math.abs(nz) + 0.3;
    const diagonal = layout.stack && Math.abs(Math.abs(nx) - Math.abs(nz)) < 0.3;
    const line = diagonal
      ? layout.nx + layout.nz + 2 + Math.min(layout.nz - 1, Math.max(0, Math.floor((z - nz * 0.07) / cellSize)))
      : alongZ
      ? Math.round(x / cellSize)
      : layout.nx + 1 + Math.round(z / cellSize);
    const positive = (alongZ ? nx : nz) > 0;
    px = (alongZ ? z : x) * density + (positive ? stripWidth : 0);
    const v = Math.min(1, Math.max(0, y / maxHeight - storey));
    py = stripTop + line * stripRows + 0.5 + v * (stripRows - 1);
  }
  if (layout.stack) {
    px += (storey % atlas.columns) * stripWidth * 2;
    py += Math.floor(storey / atlas.columns) * (stripTop + stripCount(layout) * stripRows);
  }
  out[0] = px / width;
  out[1] = py / height;
}

export const ATLAS_GLSL = /* glsl */ `
  uniform vec4 uGrid;       // nx, nz, cellSize, tallest ceiling
  uniform vec4 uAtlas;      // density, stripWidth, stripRows, stripTop
  uniform vec2 uAtlasSize;

  #ifdef HAS_STOREYS
    uniform vec4 uStack; // storeys, slab thickness, atlas columns, ceiling height
    uniform sampler2D uPlan;   // plan x, z for a world x, z
    uniform vec4 uPlanBox;     // world corner, 1 / world size
    vec3 toPlan(vec3 p) {
      vec2 q = textureLod(uPlan, (p.xz - uPlanBox.xy) * uPlanBox.zw, 0.0).xy;
      return vec3(q.x, p.y, q.y);
    }
    float wrapStorey(float s) { return s - uStack.x * floor(s / uStack.x); }
    vec2 pageSize(vec4 atlas) { return vec2(atlas.y * 2.0, atlas.w + (uGrid.x + uGrid.y * 2.0 + 2.0) * atlas.z); }
  #endif

  #ifdef HAS_RELIEF
    // Per cell: height of the floor, relative to the tallest ceiling, and tunnel
    // code. See tunnels.ts, which has the CPU's version of these.
    uniform highp sampler2D uCells;
    vec2 cellInfo(ivec2 c) { return texelFetch(uCells, clamp(c, ivec2(0), ivec2(uGrid.xy) - 1), 0).rg; }
    vec2 bendCorner(int code) { return vec2(float((code - 3) & 1), float((code - 3) >> 1)); }

    // How far through the tunnel (0-1) and how far off its middle a point is
    vec2 tunnelCoords(int code, vec2 q) {
      float cs = uGrid.z;
      if (code == 1) return vec2(q.y / cs, q.x - cs * 0.5);
      if (code == 2) return vec2(q.x / cs, q.y - cs * 0.5);
      vec2 d = abs(q - bendCorner(code) * cs);
      return vec2(atan(d.y, d.x) / 1.57079633, length(d) - cs * 0.5);
    }
    vec2 tunnelPoint(int code, float u, float s, out vec2 across) {
      float cs = uGrid.z;
      if (code == 1) { across = vec2(1.0, 0.0); return vec2(cs * 0.5 + s, u * cs); }
      if (code == 2) { across = vec2(0.0, 1.0); return vec2(u * cs, cs * 0.5 + s); }
      vec2 k = bendCorner(code);
      across = (1.0 - 2.0 * k) * vec2(cos(u * 1.57079633), sin(u * 1.57079633));
      return k * cs + across * (cs * 0.5 + s);
    }
  #endif

  // atlas = (density, stripWidth, stripRows, stripTop)
  vec2 lmAddressIn(vec3 p, vec3 n, vec4 atlas, vec2 size) {
    vec2 px;
    #ifdef HAS_STOREYS
      float storey = floor(p.y / uGrid.w);
      p.y -= storey * uGrid.w;
      storey = wrapStorey(storey);
    #endif
    if (abs(n.y) > 0.71) {
      px = p.xz * atlas.x + vec2(n.y > 0.0 ? 0.0 : atlas.y, 0.0);
    } else {
      bool alongZ = abs(n.x) > abs(n.z) + 0.3;
      float line = alongZ ? floor(p.x / uGrid.z + 0.5) : uGrid.x + 1.0 + floor(p.z / uGrid.z + 0.5);
      #ifdef HAS_STOREYS
        if (abs(abs(n.x) - abs(n.z)) < 0.3) line = uGrid.x + uGrid.y + 2.0 + clamp(floor((p.z - n.z * 0.07) / uGrid.z), 0.0, uGrid.y - 1.0);
      #endif
      #ifdef HAS_RELIEF
        vec2 at = p.xz + n.xz * 0.03;
        ivec2 c = ivec2(floor(at / uGrid.z));
        int code = int(cellInfo(c).g + 0.5);
        if (code > 0) {
          vec2 q = tunnelCoords(code, at - vec2(c) * uGrid.z);
          float margin = 0.5 / atlas.x;
          return vec2(
            float(c.y) * uGrid.z * atlas.x + clamp(q.x * uGrid.z, margin, uGrid.z - margin) * atlas.x + (q.y < 0.0 ? atlas.y : 0.0),
            atlas.w + (float(c.x) + (q.y < 0.0 ? 0.0 : 1.0)) * atlas.z + 0.5 + clamp(p.y / uGrid.w, 0.0, 1.0) * (atlas.z - 1.0)
          ) / size;
        }
      #endif
      px.x = (alongZ ? p.z : p.x) * atlas.x + ((alongZ ? n.x : n.z) > 0.0 ? atlas.y : 0.0);
      px.y = atlas.w + line * atlas.z + 0.5 + clamp(p.y / uGrid.w, 0.0, 1.0) * (atlas.z - 1.0);
    }
    #ifdef HAS_STOREYS
      float row = floor((storey + 0.5) / uStack.z);
      px += vec2(storey - row * uStack.z, row) * pageSize(atlas);
    #endif
    return px / size;
  }

  vec2 lmAddress(vec3 p, vec3 n) { return lmAddressIn(p, n, uAtlas, uAtlasSize); }
`;

/**
 * Grid ray tracer. uWalls holds one texel per cell: r/g are the relative
 * heights of the walls on the cell's west and north edges, b is a bitmask of
 * which corners carry a pillar, a is the relative height of its ceiling. A wall
 * over 1.5 is full height with an archway in it, and over 2.5 the mouth of a tunnel.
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

  #ifdef HAS_STOREYS
  // Storeys sit one after another down the texture. Here b is the cell's code
  // (0 floor, 1 nothing, 2+ a ramp) and a the number of boxes standing in it,
  // plus DARK in a dark corner, DIAGONAL times the corner cut off, and LOWERED
  // under a dropped ceiling. A wall over 1.5 has an opening in it.
  uniform highp sampler2D uBoxes;

  vec4 cellAt(ivec2 c, float s) {
    return texelFetch(uWalls, ivec2(c.x, c.y + int(wrapStorey(s) + 0.5) * (int(uGrid.y) + 1)), 0);
  }
  bool flagged(vec4 cell, int flag) { return (int(cell.a + 0.5) & flag) != 0; }
  // Sides (x, z) of the corner a diagonal wall cuts off, or 0
  vec2 cornerOf(vec4 cell) {
    int k = (int(cell.a + 0.5) / DIAGONAL) & 7;
    return k == 0 ? vec2(0.0) : vec2((k & 1) == 0 ? 1.0 : -1.0, k > 2 ? 1.0 : -1.0);
  }
  // Positive behind the diagonal; f is the 0-1 position in the cell
  float behind(vec2 corner, vec2 f) { return dot(corner, f - 0.5); }
  float ceilingOf(vec4 cell) { return uStack.w - (flagged(cell, LOWERED) ? CEILING_DROP : 0.0); }
  bool blocks(float wall, float along, float y) {
    if (wall < 1.5) return wall > 0.0 && y <= wall;
    float centre = 0.32 + 0.18 * floor(wall - 1.5);
    return y * uGrid.w > ARCH_TOP || abs(fract(along) - centre) > ARCH_HALF;
  }
  bool hasSlab(vec4 cell) { return cell.b < 0.5 || cell.b > 1.5; }

  // Height of a ramp above its storey's floor; f is the 0-1 position in the cell.
  float rampHeight(float code, vec2 f) {
    int k = int(code + 0.5) - 2;
    int heading = k & 3, part = k >> 2;
    float u = clamp(heading == 0 ? f.x : heading == 1 ? 1.0 - f.x : heading == 2 ? f.y : 1.0 - f.y, 0.0, 1.0);
    return (part == 0 ? u : part == 1 ? u * 0.5 : part == 2 ? 0.5 + u * 0.5 : (u + float(part - 3)) * CRAWL * 0.5) * uGrid.w;
  }

  // Distance to the first surface, or -1 if nothing is hit before tmax.
  float traceMaze(vec3 ro, vec3 rd, float tmax, int maxSteps, out vec3 n) {
    float cs = uGrid.z, H = uGrid.w;
    n = vec3(0.0, 1.0, 0.0);
    rd = mix(rd, vec3(1e-5), vec3(lessThan(abs(rd), vec3(1e-5))));
    vec3 invRd = 1.0 / rd;
    ivec2 grid = ivec2(uGrid.xy);
    ivec2 c = ivec2(floor(ro.xz / cs));
    float s = floor(ro.y / H);
    ivec2 stp = ivec2(rd.x > 0.0 ? 1 : -1, rd.z > 0.0 ? 1 : -1);
    vec2 inv = cs * abs(invRd.xz);
    vec2 f = ro.xz / cs - vec2(c);
    vec2 t2 = vec2(rd.x > 0.0 ? 1.0 - f.x : f.x, rd.z > 0.0 ? 1.0 - f.y : f.y) * inv;
    float t0 = 0.0;

    for (int i = 0; i < maxSteps + 12; i++) {
      if (c.x < 0 || c.y < 0 || c.x >= grid.x || c.y >= grid.y) return -1.0;
      vec4 here = cellAt(c, s);
      bool roofed = hasSlab(cellAt(c, s + 1.0));
      float base = s * H;
      bool crossX = t2.x < t2.y;
      float t = crossX ? t2.x : t2.y;
      float ty = max(((rd.y > 0.0 ? base + (roofed ? ceilingOf(here) : H) : base) - ro.y) * invRd.y, t0);
      float end = min(min(t, ty), tmax);

      int count = int(here.a + 0.5) & (DARK - 1);
      if (count > 0) {
        float page = wrapStorey(s);
        vec3 o = ro - vec3(0.0, (s - page) * H, 0.0);
        float best = 1e9;
        for (int k = 0; k < count; k++) {
          ivec2 at = ivec2((c.x * MAX_BOXES + k) * 2, c.y + int(page + 0.5) * grid.y);
          vec3 a = (texelFetch(uBoxes, at, 0).xyz - o) * invRd;
          vec3 b = (texelFetch(uBoxes, at + ivec2(1, 0), 0).xyz - o) * invRd;
          vec3 lo = min(a, b), hi = max(a, b);
          float enter = max(max(lo.x, lo.y), max(lo.z, 0.0));
          if (min(min(hi.x, hi.y), hi.z) > enter) best = min(best, enter);
        }
        if (best < end) { n = vec3(0.0, 1.0, 0.0); return best; }
      }

      vec2 corner = cornerOf(here);
      if (corner.x != 0.0) {
        float a = behind(corner, (ro.xz + rd.xz * t0) / cs - vec2(c));
        float b = behind(corner, (ro.xz + rd.xz * end) / cs - vec2(c));
        if (b > 0.0 && b > a) {
          n = vec3(-corner.x, 0.0, -corner.y) * 0.70710678;
          return t0 + (end - t0) * clamp(-a / (b - a), 0.0, 1.0);
        }
      }

      if (here.b > 1.5) {
        vec3 a = ro + rd * t0, b = ro + rd * end;
        float fa = a.y - base - rampHeight(here.b, a.xz / cs - vec2(c));
        float fb = b.y - base - rampHeight(here.b, b.xz / cs - vec2(c));
        if (fa < -1e-3) return t0;
        if (fb < 0.0) { n = vec3(0.0, 1.0, 0.0); return t0 + (end - t0) * max(fa, 0.0) / max(fa - fb, 1e-5); }
      }

      if (end >= tmax) return -1.0;
      if (ty < t) {
        n = vec3(0.0, -sign(rd.y), 0.0);
        if (rd.y > 0.0) {
          if (roofed) return ty;
          s += 1.0;
        } else {
          if (hasSlab(here)) return ty;
          s -= 1.0;
        }
        t0 = ty;
        continue;
      }

      float y = (ro.y + rd.y * t - base) / H;
      n = crossX ? vec3(-float(stp.x), 0.0, 0.0) : vec3(0.0, 0.0, -float(stp.y));
      ivec2 edge = crossX ? ivec2(max(c.x, c.x + stp.x), c.y) : ivec2(c.x, max(c.y, c.y + stp.y));
      vec4 w = cellAt(edge, s);
      float wall = crossX ? w.r : w.g;
      if (blocks(wall, (crossX ? ro.z + rd.z * t : ro.x + rd.x * t) / cs, y)) return t;
      if (crossX) { c.x += stp.x; t2.x += inv.x; } else { c.y += stp.y; t2.y += inv.y; }
      // The edge of a floor or a dropped ceiling, met from the taller space beside it
      if (c.x >= 0 && c.y >= 0 && c.x < grid.x && c.y < grid.y && y * H > ceilingOf(cellAt(c, s)) && hasSlab(cellAt(c, s + 1.0))) return t;
      t0 = t;
    }
    return -1.0;
  }
  #else

  // y is measured from the higher of the floors on either side
  bool blocks(float wall, float along, float y) {
    if (wall < 1.5) return wall > 0.0 && y <= wall;
    vec2 p = vec2((fract(along) - 0.5) * uGrid.z, max(y * uGrid.w - ${ARCH.spring.toFixed(3)}, 0.0));
    if (wall > 2.5) return abs(p.x) > ${TUNNEL.half.toFixed(3)};
    return dot(p, p) > ${(ARCH.radius ** 2).toFixed(4)};
  }

  #ifdef HAS_RELIEF
    // First wall of a tunnel met between tMin and tMax, or -1. o is within the cell.
    float hitTunnel(int code, vec2 o, vec2 d, float tMin, float tMax, out vec3 n) {
      const float W = ${TUNNEL.half.toFixed(3)};
      float cs = uGrid.z;
      if (code < 3) {
        float s = (code == 1 ? o.x : o.y) - cs * 0.5;
        float ds = code == 1 ? d.x : d.y;
        float t = max((sign(ds) * W - s) / ds, tMin);
        n = code == 1 ? vec3(-sign(ds), 0.0, 0.0) : vec3(0.0, 0.0, -sign(ds));
        return t < tMax ? t : -1.0;
      }
      vec2 q = o - bendCorner(code) * cs;
      float a = dot(d, d), b = dot(q, d), r2 = dot(q, q);
      float inner = cs * 0.5 - W, outer = cs * 0.5 + W;
      float disc = b * b - a * (r2 - inner * inner);
      if (disc > 0.0 && b < 0.0) {
        float t = max((-b - sqrt(disc)) / a, tMin);
        if (t < tMax) { vec2 m = normalize(q + d * t); n = vec3(m.x, 0.0, m.y); return t; }
      }
      disc = b * b - a * (r2 - outer * outer);
      float t = max((-b + sqrt(max(disc, 0.0))) / a, tMin);
      if (t < tMax) { vec2 m = -normalize(q + d * t); n = vec3(m.x, 0.0, m.y); return t; }
      return -1.0;
    }
  #endif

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
    float sill = 0.0;
    #ifdef HAS_RELIEF
      float entered = 0.0;
    #endif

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
      #ifdef HAS_RELIEF
        vec2 info = cellInfo(c);
        if (rd.y < -1e-5) {
          ty = max(0.0, (info.r * h - ro.y) / rd.y);
          end = min(ty, tmax);
        }
        if (info.g > 0.5) {
          float hit = hitTunnel(int(info.g + 0.5), ro.xz - vec2(c) * cs, rd.xz, entered, min(t, end), n);
          if (hit >= 0.0) return hit;
        }
        entered = t;
        sill = max(info.r, cellInfo(c + (crossX ? ivec2(stp.x, 0) : ivec2(0, stp.y))).r);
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
        if (blocks(wall, (ro.z + rd.z * t) / cs, y - sill)) { n = vec3(-float(stp.x), 0.0, 0.0); return t; }
        c.x += stp.x;
        t2.x += inv.x;
      } else {
        float wall = texelFetch(uWalls, ivec2(c.x, stp.y > 0 ? c.y + 1 : c.y), 0).g;
        if (blocks(wall, (ro.x + rd.x * t) / cs, y - sill)) { n = vec3(0.0, 0.0, -float(stp.y)); return t; }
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
      #ifdef HAS_RELIEF
        // The face of a ledge, met from below
        if (y < cellInfo(c).r - 1e-4) {
          n = crossX ? vec3(-float(stp.x), 0.0, 0.0) : vec3(0.0, 0.0, -float(stp.y));
          return t;
        }
      #endif
    }
    if (ty <= tmax) { n = vec3(0.0, -sign(rd.y), 0.0); return ty; }
    return -1.0;
  }
  #endif
`;
