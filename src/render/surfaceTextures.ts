import * as THREE from "three";
import { type SurfaceMaterialName, type SurfaceTextureSpec } from "../types/LevelConfig";

/**
 * Procedural surface materials, rendered on the GPU.
 *
 * Each material is one GLSL function returning colour, height (metres) and
 * roughness, so the bumps and the sheen always line up with what is painted.
 * Everything tiles: noise takes an integer period.
 */
const COMMON = /* glsl */ `
  uniform vec3 uC0;
  uniform vec3 uC1;
  uniform vec3 uC2;
  uniform float uSeed;
  uniform float uWear;
  uniform float uTile;     // metres per repeat
  uniform vec2 uCells;
  uniform float uUpright;  // 1 on walls: grime settles low, soot gathers high

  struct Surface { vec3 color; float height; float rough; };

  float hash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031 + uSeed * 0.0173);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  float noise(vec2 p, vec2 period) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    float a = hash(mod(i, period)), b = hash(mod(i + vec2(1, 0), period));
    float c = hash(mod(i + vec2(0, 1), period)), d = hash(mod(i + vec2(1, 1), period));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }
  float fbm(vec2 uv, vec2 period) {
    float s = 0.0, a = 0.5;
    for (int i = 0; i < 5; i++) {
      s += a * noise(uv * period + float(i) * 17.0, period);
      period *= 2.0;
      a *= 0.5;
    }
    return s / 0.96875;
  }
  float fbm(vec2 uv, float period) { return fbm(uv, vec2(period)); }

  // Distance to the nearest cell border of a jittered grid: cracks and flagstones.
  vec2 voronoi(vec2 uv, float period, out vec2 id) {
    vec2 p = uv * period, i = floor(p), f = fract(p);
    vec2 best = vec2(8.0), mr = vec2(0.0);
    float md = 8.0;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(x, y), c = mod(i + g, period);
      vec2 r = g + vec2(hash(c), hash(c + 71.0)) * 0.8 + 0.1 - f;
      float d = dot(r, r);
      if (d < md) { md = d; mr = r; id = c; }
    }
    float edge = 8.0;
    for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
      vec2 g = vec2(x, y), c = mod(i + g, period);
      vec2 r = g + vec2(hash(c), hash(c + 71.0)) * 0.8 + 0.1 - f;
      if (dot(mr - r, mr - r) > 1e-4) edge = min(edge, dot(0.5 * (mr + r), normalize(r - mr)));
    }
    return vec2(sqrt(md), edge);
  }
  float band(float x, float w) { return 1.0 - smoothstep(w * 0.6, w, abs(x)); }

  // Damp marks: a stained interior with a darker tide line around it.
  float stain(vec2 uv, float period, float threshold) {
    float n = fbm(uv + 0.37, period);
    float body = smoothstep(threshold, threshold + 0.10, n);
    float ring = band(n - threshold - 0.015, 0.022);
    return clamp(body * 0.45 + ring * 0.55, 0.0, 1.0);
  }
`;

// v runs floor to ceiling on walls when tileSize equals the wall height.
const MATERIALS: Record<SurfaceMaterialName, string> = {
  // Printed office wallpaper: pinstripes and stacked chevrons.
  wallpaper: /* glsl */ `
    Surface surface(vec2 uv) {
      Surface s;
      vec2 cells = uCells;
      vec2 g = uv * cells;
      vec2 f = fract(g) - 0.5;
      float chevron = f.y * 0.9 + abs(f.x) * 0.95;
      float mask = 1.0 - smoothstep(0.17, 0.20, abs(f.x));
      float ink = max(band(fract(chevron * 2.0) - 0.5, 0.13) * mask, band(abs(f.x) - 0.36, 0.022));
      ink = max(ink, band(abs(f.x) - 0.42, 0.012) * 0.7);
      float fade = fbm(uv, 5.0);
      ink *= smoothstep(0.15, 0.6, fade) * 0.75;
      s.color = mix(uC0, uC1, ink);
      s.color *= 0.90 + 0.16 * fbm(uv, 7.0);
      // Pasted in drops: a hairline seam every other motif column
      float seam = band(abs(fract(g.x * 0.5) - 0.5) - 0.5, 0.008);
      float fibre = noise(uv * vec2(420.0, 260.0), vec2(420.0, 260.0));
      float bubble = fbm(uv + 0.6, 9.0);
      float damp = stain(uv, 3.0, 0.66 - uWear * 0.14);
      float grime = pow(1.0 - uv.y, 6.0) * (0.35 + 0.65 * fbm(uv, 12.0));
      float top = pow(uv.y, 10.0) * fbm(uv + 0.2, 8.0);
      s.color = mix(s.color, s.color * uC2, clamp(damp * uWear * 1.1 + grime * uWear + top * uWear * 0.8, 0.0, 1.0));
      s.color *= 1.0 - seam * 0.22;
      s.height = ink * 0.00022 + fibre * 0.00018 + bubble * 0.0045 * uWear - seam * 0.0006;
      s.rough = 0.82 - ink * 0.12 + damp * 0.1;
      return s;
    }`,

  // Victorian paper: ogee lattice around a rosette, on faint vertical stripes.
  damask: /* glsl */ `
    Surface surface(vec2 uv) {
      Surface s;
      vec2 g = uv * uCells;
      vec2 a = 6.2831853 * g;
      float ogee = cos(a.x) + cos(a.y) * (1.0 + 0.25 * cos(a.x));
      float ink = band(ogee, 0.16) + band(ogee - 0.34, 0.06) * 0.6;
      for (int k = 0; k < 2; k++) {
        vec2 f = fract(g + (k == 0 ? 0.0 : 0.5) + 0.5) - 0.5;
        f.y *= 0.78;
        float r = length(f) * 2.0, t = atan(f.x, f.y);
        float outer = 0.36 + 0.09 * abs(cos(t * 4.0)) + 0.07 * cos(t);
        float inner = 0.20 + 0.05 * abs(cos(t * 4.0 + 0.8)) + 0.03 * cos(t);
        ink = max(ink, band(r - outer, 0.035));
        ink = max(ink, (1.0 - smoothstep(outer - 0.09, outer - 0.06, r)) * smoothstep(inner + 0.02, inner + 0.05, r)
                       * smoothstep(0.10, 0.25, abs(sin(t * 4.0))));
        ink = max(ink, (1.0 - smoothstep(inner - 0.04, inner - 0.01, r)) * smoothstep(0.05, 0.08, r));
      }
      ink = clamp(ink, 0.0, 1.0);
      float worn = smoothstep(0.62 - uWear * 0.25, 0.80 - uWear * 0.2, fbm(uv + 0.11, 4.0));
      ink *= 1.0 - worn * 0.8;
      float stripe = 0.5 + 0.5 * sin(a.x * 6.0);
      s.color = mix(uC0 * (0.93 + 0.07 * stripe), uC1, ink * 0.8);
      s.color *= 0.82 + 0.3 * fbm(uv, 6.0);
      float fibre = noise(uv * vec2(380.0, 240.0), vec2(380.0, 240.0));
      float seam = band(abs(fract(g.x * 0.5) - 0.5) - 0.5, 0.006);
      float damp = stain(uv, 3.0, 0.62 - uWear * 0.14);
      // Water that ran down from the ceiling
      float run = smoothstep(0.55, 0.85, noise(vec2(uv.x * 26.0, 0.5), vec2(26.0, 1.0)))
                * smoothstep(0.2, 1.0, uv.y + 0.4 * fbm(uv, vec2(24.0, 2.0)) - 0.2);
      float grime = pow(1.0 - uv.y, 5.0) * (0.3 + 0.7 * fbm(uv, 11.0));
      s.color = mix(s.color, s.color * uC2, clamp(damp * uWear + grime * uWear + run * uWear * 0.5, 0.0, 1.0));
      s.color *= 1.0 - seam * 0.3;
      s.height = ink * 0.0004 + fibre * 0.0002 + fbm(uv + 0.6, 8.0) * 0.005 * uWear - seam * 0.0008;
      s.rough = 0.85 - ink * 0.25;
      return s;
    }`,

  // Low-pile office carpet: loops, tread wear, old spills.
  carpet: /* glsl */ `
    Surface surface(vec2 uv) {
      Surface s;
      float loops = floor(uTile * 90.0);
      vec2 g = uv * loops;
      g.x += 0.5 * mod(floor(g.y), 2.0);
      vec2 id = mod(floor(g), loops);
      vec2 f = fract(g) - 0.5;
      float tuft = 1.0 - smoothstep(0.1, 0.6, length(f + (vec2(hash(id), hash(id + 9.0)) - 0.5) * 0.35));
      float tone = hash(id + 3.0);
      float pile = fbm(uv, 6.0);
      s.color = mix(uC0, uC1, clamp(tone * 0.55 + pile * 0.6 - 0.2, 0.0, 1.0));
      s.color *= 0.62 + 0.5 * tuft;
      float damp = stain(uv, 3.0, 0.60 - uWear * 0.12);
      float spots = smoothstep(0.70, 0.76, fbm(uv + 0.7, 14.0));
      s.color = mix(s.color, s.color * uC2, clamp((damp + spots * 0.6) * uWear, 0.0, 1.0));
      s.height = tuft * 0.0028 + tone * 0.0008 + pile * 0.006;
      s.rough = 1.0 - damp * uWear * 0.25;
      return s;
    }`,

  // Suspended ceiling: pressed fibre tiles in a painted T-bar grid.
  "ceiling-tile": /* glsl */ `
    Surface surface(vec2 uv) {
      Surface s;
      vec2 g = uv * uCells;
      vec2 id = mod(floor(g), uCells);
      vec2 f = fract(g);
      vec2 metres = min(f, 1.0 - f) * uTile / uCells;
      float edge = min(metres.x, metres.y);
      float bar = 1.0 - smoothstep(0.011, 0.013, edge);
      float groove = smoothstep(0.012, 0.014, edge) * (1.0 - smoothstep(0.016, 0.028, edge));
      vec2 vid;
      float p = floor(uTile * 44.0);
      float hole = 1.0 - smoothstep(0.10, 0.24, voronoi(uv, p, vid).x);
      hole *= step(0.45, hash(vid + 5.0));
      float worm = smoothstep(0.72, 0.78, fbm(uv + 0.3, floor(uTile * 26.0))) * 0.7;
      float pits = max(hole, worm) * (1.0 - bar);
      float sag = hash(id + 40.0);
      s.color = uC0 * (0.90 + 0.12 * hash(id)) * (0.93 + 0.1 * fbm(uv, 24.0));
      s.color *= 1.0 - pits * 0.55 - groove * 0.45;
      // Leaks belong to one tile at a time
      float leak = step(1.0 - uWear * 0.35, hash(id + 13.0));
      float blot = fbm(uv + hash(id), 9.0) - length(f - 0.5) * 0.55;
      float damp = leak * clamp(smoothstep(0.18, 0.30, blot) * 0.5 + band(blot - 0.19, 0.035), 0.0, 1.0);
      s.color = mix(s.color, s.color * uC2, damp * (1.0 - bar));
      s.color = mix(s.color, uC1, bar);
      s.height = bar * 0.004 - pits * 0.003 - groove * 0.003 + (f.x - 0.5) * (sag - 0.5) * 0.006 * (1.0 - bar);
      s.rough = mix(0.98, 0.45, bar);
      return s;
    }`,

  // Acoustic popcorn: sprayed on, never painted since.
  popcorn: /* glsl */ `
    Surface surface(vec2 uv) {
      Surface s;
      vec2 id;
      float p = floor(uTile * 46.0);
      float d = voronoi(uv, p, id).x;
      float size = 0.25 + 0.55 * hash(id + 5.0);
      float blob = 1.0 - smoothstep(size * 0.4, size, d);
      float clump = fbm(uv + 0.3, floor(uTile * 9.0));
      blob *= 0.55 + 0.6 * clump;
      s.color = mix(uC1, uC0, blob) * (0.92 + 0.12 * fbm(uv, 5.0));
      float damp = stain(uv, 3.0, 0.66 - uWear * 0.14);
      s.color = mix(s.color, s.color * uC2, damp * uWear);
      s.height = blob * 0.0055 + clump * 0.002;
      s.rough = 1.0;
      return s;
    }`,

  // Floorboards along v, staggered, with dark gaps and a worn finish.
  planks: /* glsl */ `
    Surface surface(vec2 uv) {
      Surface s;
      float n = uCells.x;
      float col = floor(uv.x * n);
      float v = uv.y * uCells.y + hash(vec2(col, 1.0));
      float row = mod(floor(v), uCells.y);
      vec2 id = vec2(mod(col, n), row);
      vec2 f = vec2(fract(uv.x * n), fract(v));
      vec2 size = uTile / uCells;
      vec2 e = min(f, 1.0 - f) * size;
      float gap = 1.0 - smoothstep(0.0012, 0.0035, min(e.x, e.y));
      float bevel = 1.0 - smoothstep(0.0, 0.007, min(e.x, e.y));
      float offset = hash(id + 7.0);
      vec2 q = vec2(uv.x + offset * 0.31, uv.y);
      float warp = fbm(q, vec2(10.0, 2.0));
      float grain = noise(vec2(q.x * 190.0 + warp * 26.0, uv.y * 6.0), vec2(1e5, 6.0));
      float pores = noise(vec2(uv.x * 700.0, uv.y * 22.0), vec2(700.0, 22.0));
      float rings = 0.5 + 0.5 * sin((q.x * 60.0 + warp * 22.0) * 3.0 + offset * 30.0);
      s.color = mix(uC0, uC1, clamp(hash(id) * 0.65 + rings * 0.22 + grain * 0.25 - 0.1, 0.0, 1.0));
      s.color *= 0.74 + 0.3 * grain + 0.14 * pores;
      float worn = fbm(uv + 0.2, 4.0);
      float dirt = smoothstep(0.45, 0.8, fbm(uv + 0.55, 6.0)) * uWear;
      s.color = mix(s.color, s.color * uC2, dirt * 0.8);
      s.color *= 1.0 - gap * 0.88 - bevel * 0.12;
      s.height = -gap * 0.004 - bevel * 0.0012 + grain * 0.0003 + pores * 0.00012
               + (hash(id + 3.0) - 0.5) * 0.0012 + (f.x - 0.5) * (hash(id + 5.0) - 0.5) * 0.0025;
      s.rough = clamp(0.55 + (worn - 0.5) * 0.9 + dirt * 0.35 + gap * 0.4, 0.2, 1.0);
      return s;
    }`,

  // Coursed blocks. Rough and chipped with high wear, crisp painted block without.
  brick: /* glsl */ `
    Surface surface(vec2 uv) {
      Surface s;
      vec2 wob = (vec2(fbm(uv, 9.0), fbm(uv + 0.4, 9.0)) - 0.5) * 0.05 * uWear / uCells.y;
      vec2 g = (uv + wob) * uCells;
      float row = floor(g.y);
      g.x += 0.5 * mod(row, 2.0) + (hash(vec2(mod(row, uCells.y), 2.0)) - 0.5) * 0.3 * uWear;
      vec2 id = mod(floor(g), uCells);
      vec2 f = fract(g);
      vec2 e = min(f, 1.0 - f) * uTile / uCells;
      float rough = fbm(uv, 22.0);
      float edge = min(e.x, e.y) - (rough - 0.4) * 0.022 * uWear;
      float mortar = 1.0 - smoothstep(0.004, 0.011 + 0.012 * uWear, edge);
      float dome = smoothstep(0.0, 0.07, edge);
      float tone = hash(id);
      float pit = smoothstep(0.62, 0.8, fbm(uv + 0.8, 34.0));
      s.color = mix(uC0, uC1, clamp(tone * 0.8 + (rough - 0.5) * 0.8 * uWear, 0.0, 1.0));
      s.color *= mix(1.0, 0.72 + 0.5 * rough, 0.3 + 0.7 * uWear) * (1.0 - pit * 0.35 * uWear);
      s.color = mix(s.color, uC2 * (0.7 + 0.5 * rough), mortar * (0.35 + 0.65 * uWear));
      float damp = smoothstep(0.52, 0.72, fbm(uv + 0.15, 4.0)) * uWear;
      s.color *= 1.0 - damp * 0.45;
      s.height = -mortar * (0.004 + 0.012 * uWear) + dome * 0.010 * uWear + rough * 0.016 * uWear
               - pit * 0.006 * uWear + (tone - 0.5) * 0.004 * uWear + fbm(uv, 60.0) * 0.0012;
      s.rough = clamp(0.92 - damp * 0.5 - (1.0 - uWear) * 0.35 + mortar * 0.2, 0.3, 1.0);
      return s;
    }`,

  // Irregular flagstones in dirt.
  flagstone: /* glsl */ `
    Surface surface(vec2 uv) {
      Surface s;
      vec2 id;
      vec2 w = uv + (vec2(fbm(uv, 8.0), fbm(uv + 0.5, 8.0)) - 0.5) * 0.02;
      vec2 v = voronoi(w, uCells.x, id);
      float edge = v.y / uCells.x * uTile;
      float joint = 1.0 - smoothstep(0.010, 0.030, edge);
      float dome = smoothstep(0.0, 0.10, edge);
      float n = fbm(uv, 18.0), fine = fbm(uv + 0.3, 60.0);
      float tone = hash(id + 2.0);
      s.color = mix(uC0, uC1, tone) * (0.66 + 0.5 * n + 0.2 * fine);
      s.color = mix(s.color, uC2 * (0.6 + 0.6 * fine), joint);
      float damp = smoothstep(0.42, 0.62, fbm(uv + 0.77, 4.0));
      s.color *= 1.0 - 0.45 * damp * uWear;
      s.height = dome * 0.010 - joint * 0.010 + n * 0.012 + fine * 0.003 + (tone - 0.5) * 0.006;
      s.rough = clamp(0.95 - damp * uWear * 0.62 + joint * 0.2, 0.25, 1.0);
      return s;
    }`,

  // Trowelled plaster with cracks, damp and patches where the paint has let go.
  plaster: /* glsl */ `
    Surface surface(vec2 uv) {
      Surface s;
      float trowel = fbm(uv + 0.13 * vec2(fbm(uv, 4.0), fbm(uv + 0.5, 4.0)), vec2(7.0, 5.0));
      float fine = fbm(uv, 48.0);
      vec2 id;
      vec2 w = uv + (vec2(fbm(uv, 14.0), fbm(uv + 0.5, 14.0)) - 0.5) * 0.09;
      float crackWhere = smoothstep(0.50, 0.68, fbm(uv + 0.21, 3.0));
      float crack = (1.0 - smoothstep(0.0, 0.016, voronoi(w, 4.0, id).y)) * crackWhere * uWear;
      float peelField = fbm(uv + 0.63, 5.0) + (fbm(uv, 40.0) - 0.5) * 0.12;
      float t = 0.76 - uWear * 0.10;
      float peel = smoothstep(t, t + 0.008, peelField);
      float lip = band(peelField - t, 0.012) * (1.0 - peel);
      s.color = uC0 * (0.84 + 0.18 * trowel + 0.08 * fine);
      s.color = mix(s.color, uC1 * (0.7 + 0.5 * fine), peel);
      float damp = stain(uv + 0.4, 3.0, 0.60 - uWear * 0.12);
      float grime = uUpright * pow(1.0 - uv.y, 3.5) * (0.25 + 0.75 * fbm(uv + 0.1, 9.0));
      float soot = uUpright * pow(uv.y, 6.0) * fbm(uv + 0.9, 7.0);
      s.color = mix(s.color, s.color * uC2, clamp((damp * 0.9 + grime * 1.2 + soot * 0.8) * uWear, 0.0, 1.0));
      s.color *= 1.0 - crack * 0.7 - lip * 0.25;
      s.height = trowel * 0.007 + fine * 0.0012 - crack * 0.004 - peel * 0.0016 + lip * 0.0014;
      s.rough = clamp(0.72 + 0.2 * fine + peel * 0.25 - damp * uWear * 0.15, 0.3, 1.0);
      return s;
    }`,

  // Waxed vinyl or ceramic tiles in two colours.
  tile: /* glsl */ `
    Surface surface(vec2 uv) {
      Surface s;
      vec2 g = uv * uCells;
      vec2 id = mod(floor(g), uCells);
      vec2 f = fract(g);
      vec2 e = min(f, 1.0 - f) * uTile / uCells;
      float joint = 1.0 - smoothstep(0.0015, 0.004, min(e.x, e.y));
      float checker = mod(id.x + id.y, 2.0);
      float fleck = fbm(uv + hash(id), 40.0);
      s.color = mix(uC0, uC1, checker) * (0.80 + 0.22 * hash(id) * 0.5 + 0.26 * fleck);
      float scuff = fbm(uv, vec2(5.0, 9.0));
      float dirt = smoothstep(0.45, 0.8, fbm(uv + 0.4, 5.0)) * uWear;
      s.color = mix(s.color, s.color * uC2, dirt);
      s.color *= 1.0 - joint * 0.6;
      s.height = -joint * 0.0015 + (f.x - 0.5) * (hash(id + 2.0) - 0.5) * 0.0010
               + (f.y - 0.5) * (hash(id + 4.0) - 0.5) * 0.0010 + scuff * 0.0004;
      s.rough = clamp(0.35 + scuff * 0.5 * (0.4 + uWear) + dirt * 0.4 + joint * 0.4, 0.15, 1.0);
      return s;
    }`,

  // Small glazed squares, slightly pillowed, set a little unevenly in grout.
  ceramic: /* glsl */ `
    Surface surface(vec2 uv) {
      Surface s;
      vec2 g = uv * uCells;
      vec2 id = mod(floor(g), uCells);
      vec2 f = fract(g);
      vec2 e = min(f, 1.0 - f) * uTile / uCells;
      float edge = min(e.x, e.y);
      float grout = 1.0 - smoothstep(0.0020, 0.0036, edge);
      float pillow = smoothstep(0.0, 0.012, edge);
      float cloud = fbm(uv + hash(id) * 0.5, 24.0);
      s.color = uC0 * (0.93 + 0.07 * hash(id)) * (0.96 + 0.06 * cloud);
      s.color = mix(s.color, uC1 * (0.85 + 0.25 * fbm(uv, 30.0)), grout);
      // Limescale, and whatever grows where it never quite dries
      float damp = smoothstep(0.50, 0.72, fbm(uv + 0.31, 4.0));
      float low = uUpright * pow(1.0 - uv.y, 4.0) * (0.3 + 0.7 * fbm(uv + 0.1, 9.0));
      s.color = mix(s.color, s.color * uC2, clamp((damp * (0.25 + 0.75 * grout) + low) * uWear, 0.0, 1.0));
      s.height = pillow * 0.0011 - grout * 0.0009
               + ((f.x - 0.5) * (hash(id + 2.0) - 0.5) + (f.y - 0.5) * (hash(id + 4.0) - 0.5)) * 0.0011;
      s.rough = clamp(0.16 + 0.12 * cloud + damp * uWear * 0.3 + grout * 0.6, 0.1, 1.0);
      return s;
    }`,

  // Somebody's lawn, seen by porch light.
  grass: /* glsl */ `
    Surface surface(vec2 uv) {
      Surface s;
      float loops = floor(uTile * 26.0);
      float blades = 0.0, tone = 0.0;
      for (int i = 0; i < 3; i++) {
        float k = float(i);
        // Each layer leans its own way; whole shears keep it tiling
        vec2 p = vec2(uv.x + uv.y * (k - 1.0), uv.y) * vec2(loops * 3.0, loops) + k * 7.0;
        float blade = noise(p, vec2(loops * 3.0, loops));
        if (blade > blades) { blades = blade; tone = hash(vec2(k, 3.0)) + noise(p * 0.5, vec2(loops * 1.5, loops * 0.5)); }
      }
      float patches = fbm(uv + 0.2, 4.0);
      float bare = smoothstep(0.62, 0.74, fbm(uv + 0.6, 6.0)) * uWear;
      s.color = mix(uC0, uC1, clamp(tone * 0.5 + patches * 0.7 - 0.25, 0.0, 1.0)) * (0.25 + 0.95 * blades * blades);
      s.color = mix(s.color, uC2 * (0.6 + 0.5 * fbm(uv, 40.0)), bare);
      s.height = blades * 0.012 * (1.0 - bare) + patches * 0.02;
      s.rough = 0.95;
      return s;
    }`,

  // Clipped, but not lately. Leaves in clumps, and black gaps between them.
  hedge: /* glsl */ `
    Surface surface(vec2 uv) {
      Surface s;
      float n = floor(uTile * 15.0);
      float best = 0.0, tone = 0.0, vein = 0.0;
      // Leaves lying over one another, every way up, the deeper ones darker
      for (int k = 0; k < 6; k++) {
        float m = n + float(k) * 4.0;
        vec2 p = uv * m, c = floor(p);
        for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) {
          vec2 id = c + vec2(float(i), float(j));
          vec2 key = mod(id, m) + float(k) * 61.0;
          float r = hash(key);
          vec2 o = p - id - vec2(hash(key + 7.0), hash(key + 13.0));
          float a = r * 6.2832;
          o = mat2(cos(a), sin(a), -sin(a), cos(a)) * o;
          float across = abs(o.y) / (0.30 * (1.0 - pow(abs(o.x) / 0.72, 1.7)) + 0.001);
          float in_ = step(abs(o.x), 0.70) * (1.0 - smoothstep(0.80, 1.0, across));
          float up = in_ * (0.28 + 0.13 * float(k) + 0.10 * hash(key + 3.0)) * (0.82 + 0.18 * o.x);
          if (up > best) { best = up; tone = hash(key + 5.0); vein = smoothstep(0.16, 0.0, across) * 0.35 + 0.15 * step(0.0, o.y); }
        }
      }
      float clump = fbm(uv + 0.3, 5.0);
      float deep = smoothstep(0.28, 0.62, clump);
      s.color = mix(uC0, uC1, clamp(tone * 0.8 + clump * 0.4 - 0.1, 0.0, 1.0)) * (0.05 + 1.25 * best * best) * (0.35 + 0.75 * deep) * (1.0 + vein);
      float dead = smoothstep(0.66, 0.78, fbm(uv + 0.7, 7.0)) * uWear;
      s.color = mix(s.color, uC2 * (0.25 + 0.8 * best), dead);
      s.height = best * 0.022 + clump * 0.07;
      s.rough = 0.82;
      return s;
    }`,

  // Fallen since it was last walked on.
  snow: /* glsl */ `
    Surface surface(vec2 uv) {
      Surface s;
      float drift = fbm(uv, 3.0), lump = fbm(uv + 0.4, 11.0), grain = fbm(uv, 90.0);
      s.color = mix(uC1, uC0, clamp(drift * 0.9 + lump * 0.4 - 0.15, 0.0, 1.0)) * (0.94 + 0.08 * grain);
      float through = smoothstep(0.70, 0.80, fbm(uv + 0.6, 8.0) + grain * 0.08) * uWear;
      s.color = mix(s.color, uC2, through);
      s.height = drift * 0.05 + lump * 0.018 + grain * 0.0016 - through * 0.01;
      s.rough = 0.9;
      return s;
    }`,

  // A page out of an exercise book: ruled in blue, and put down on something wet once.
  paper: /* glsl */ `
    Surface surface(vec2 uv) {
      Surface s;
      float fibre = fbm(uv, vec2(60.0, 90.0));
      s.color = uC0 * (0.955 + 0.05 * fibre + 0.03 * fbm(uv + 0.4, 5.0));
      vec2 f = fract(uv * uCells);
      vec2 e = min(f, 1.0 - f) * uTile / uCells;
      float rule = 1.0 - smoothstep(0.003, 0.007, min(e.x, e.y));
      s.color = mix(s.color, uC1, rule * (0.45 + 0.25 * fibre));
      float damp = stain(uv + 0.15, 2.0, 0.66 - uWear * 0.12);
      s.color = mix(s.color, s.color * uC2, damp * uWear);
      s.height = 0.0;
      s.rough = 1.0;
      return s;
    }`,

  concrete: /* glsl */ `
    Surface surface(vec2 uv) {
      Surface s;
      float big = fbm(uv, 4.0), n = fbm(uv + 0.3, 16.0), fine = fbm(uv, 70.0);
      vec2 id;
      float pore = 1.0 - smoothstep(0.05, 0.16, voronoi(uv, 34.0, id).x);
      pore *= step(0.72, hash(id + 8.0));
      vec2 w = uv + (vec2(fbm(uv, 12.0), fbm(uv + 0.5, 12.0)) - 0.5) * 0.1;
      float crack = (1.0 - smoothstep(0.0, 0.012, voronoi(w, 3.0, id).y)) * smoothstep(0.5, 0.7, big) * uWear;
      s.color = mix(uC0, uC1, clamp(big * 0.7 + n * 0.5 - 0.1, 0.0, 1.0)) * (0.85 + 0.2 * fine);
      float damp = stain(uv + 0.15, 3.0, 0.60 - uWear * 0.12);
      s.color = mix(s.color, s.color * uC2, damp * uWear);
      s.color *= 1.0 - pore * 0.5 - crack * 0.6;
      s.height = n * 0.004 + fine * 0.0010 - pore * 0.004 - crack * 0.004;
      s.rough = clamp(0.9 - damp * uWear * 0.45, 0.3, 1.0);
      return s;
    }`,

  // Blank slate, honed smooth, then partly cut back with a chisel (wear). Under
  // a raking light the honed faces show the crossed plates of meteoric iron.
  slate: /* glsl */ `
    Surface surface(vec2 uv) {
      Surface s;
      float big = fbm(uv, 3.0);
      float fine = fbm(uv + 0.3, 40.0);
      // Riven layers: broad shallow terraces that break along ragged edges
      float n = fbm(uv + 0.6, vec2(3.0, 5.0)) * 7.0 + fine * 0.35;
      float terrace = floor(n) + smoothstep(0.86, 1.0, fract(n));
      float lip = smoothstep(0.80, 0.93, fract(n)) * (1.0 - smoothstep(0.96, 1.0, fract(n)));

      float t = 0.72 - uWear * 0.34;
      float cut = smoothstep(t, t + 0.035, fbm(uv + 0.17, 4.0) + (fine - 0.5) * 0.10);
      // Chisel strokes: long narrow grooves, the mason changing hands between
      // patches. Integer shears keep the slanted noise tiling.
      vec2 sway = vec2(fine * 0.9, 0.0);
      float left = noise(vec2(dot(uv, vec2(96.0, 48.0)), dot(uv, vec2(-6.0, 12.0))) + sway, vec2(48.0, 6.0));
      float right = noise(vec2(dot(uv, vec2(96.0, -48.0)), dot(uv, vec2(6.0, 12.0))) + sway + 9.0, vec2(48.0, 6.0));
      float hand = smoothstep(0.46, 0.54, fbm(uv + 0.44, 5.0));
      float scoop = abs(mix(left, right, hand) * 2.0 - 1.0);

      float plates = 0.0;
      for (int i = 0; i < 3; i++) {
        vec2 k = i == 0 ? vec2(176.0, 0.0) : vec2(88.0, i == 1 ? 176.0 : -176.0);
        float period = i == 0 ? 176.0 : 88.0;
        float line = dot(uv, k);
        float lath = step(0.62, hash(vec2(mod(floor(line), period), float(i) + 5.0)));
        lath *= smoothstep(0.42, 0.60, noise(uv * 30.0 + float(i) * 6.0, vec2(30.0)));
        plates = max(plates, lath * smoothstep(0.0, 0.12, fract(line)) * smoothstep(1.0, 0.88, fract(line)));
      }
      plates *= (1.0 - cut) * smoothstep(0.40, 0.62, fbm(uv + 0.81, 5.0));

      s.color = mix(uC1, uC0, clamp(0.25 + big * 0.7 + (fine - 0.5) * 0.4, 0.0, 1.0));
      s.color *= 1.0 - lip * 0.16;
      s.color = mix(s.color, mix(uC0, uC2, 0.35) * (0.62 + 0.45 * scoop + 0.25 * fine), cut * 0.8);
      s.color = mix(s.color, uC2, plates * 0.03);
      s.height = mix(terrace * 0.0011 + fine * 0.0007 + plates * 0.0001,
                     terrace * 0.0011 - 0.006 + scoop * 0.0055 + fine * 0.002, cut);
      s.rough = mix(0.60 + 0.14 * fine - plates * 0.12, 1.0, cut);
      return s;
    }`,
};

// Eight pictures, 4×2, none of them quite readable.
const PICTURES = /* glsl */ `
  Surface surface(vec2 uv) {
    Surface s;
    vec2 g = uv * vec2(4.0, 2.0);
    float id = floor(g.x) + 4.0 * floor(g.y);
    vec2 p = fract(g);
    vec2 q = p - 0.5;
    float n = fbm(uv + id * 0.17, 16.0), paint = fbm(uv + id * 0.31, vec2(90.0, 60.0));
    q += (vec2(n, fbm(uv + 0.5, 16.0)) - 0.5) * 0.06;
    float kind = mod(id, 4.0);
    vec3 dark = uC0, mid = uC1, light = uC2;
    vec3 c = mix(dark, mid, clamp(n * 0.9 + 0.1 - length(q) * 0.6, 0.0, 1.0));
    if (kind < 0.5) {
      // Someone, sitting for a portrait. The face was never finished.
      float head = length((q - vec2(0.0, 0.10)) * vec2(1.35, 1.0));
      float body = length((q + vec2(0.0, 0.42)) * vec2(0.85, 1.0));
      c = mix(c, dark * 0.35, 1.0 - smoothstep(0.30, 0.34, body));
      c = mix(c, light * (0.45 + 0.4 * n), 1.0 - smoothstep(0.10, 0.135, head));
      c = mix(c, dark * 0.5, (1.0 - smoothstep(0.02, 0.10, head)) * 0.75);
    } else if (kind < 1.5) {
      // Marsh at dusk, one lit window
      float horizon = -0.08 + 0.05 * noise(vec2(p.x * 7.0 + id, id), vec2(64.0));
      c = mix(mix(mid, light, smoothstep(0.35, 0.0, abs(q.y - horizon)) * 0.7), dark * 0.6, smoothstep(horizon + 0.01, horizon - 0.02, q.y));
      vec2 h = q - vec2(0.17, horizon + 0.035);
      c = mix(c, dark * 0.2, step(abs(h.x), 0.05) * step(abs(h.y), 0.045));
      c += light * 1.6 * step(abs(h.x - 0.012), 0.008) * step(abs(h.y), 0.012);
    } else if (kind < 2.5) {
      // A corridor. This one, possibly.
      float d = max(abs(q.x), abs(q.y));
      float shade = smoothstep(0.02, 0.5, d);
      c = mix(dark * 0.2, mid * (abs(q.x) > abs(q.y) ? 1.0 : 0.6), shade);
      c *= 0.8 + 0.2 * step(0.5, fract(0.12 / max(d, 0.02)));
      c = mix(c, vec3(0.004), step(abs(q.x + 0.012), 0.010) * step(abs(q.y + 0.005), 0.024));
    } else {
      // Bare trees
      c = mix(mid * 0.9, light * 0.6, smoothstep(-0.4, 0.4, q.y) * n);
      for (int i = 0; i < 6; i++) {
        float x = (hash(vec2(float(i), id)) - 0.5) * 0.9 + sin(q.y * 9.0 + float(i)) * 0.015;
        c = mix(c, dark * 0.3, 1.0 - smoothstep(0.006, 0.014 + 0.012 * hash(vec2(id, float(i))), abs(q.x - x)));
      }
      c = mix(c, dark * 0.35, smoothstep(-0.25, -0.33, q.y));
    }
    float edge = min(min(p.x, 1.0 - p.x), min(p.y, 1.0 - p.y));
    c *= (0.75 + 0.45 * paint) * smoothstep(-0.05, 0.22, edge);
    s.color = c;
    s.height = paint * 0.0022;
    s.rough = 0.32 + 0.2 * paint;
    return s;
  }
`;

const VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

// The material functions are big, so each is evaluated exactly once per texel,
// into colour and (height, roughness). Inlining one several times over to take
// a gradient can cost a driver ten seconds of compile time.
const SURFACE_MAIN = /* glsl */ `
  layout(location = 0) out vec4 outColor;
  layout(location = 1) out vec4 outShape;
  in vec2 vUv;
  void main() {
    Surface s = surface(vUv);
    outColor = vec4(clamp(s.color, 0.0, 1.0), 1.0);
    outShape = vec4(s.height, s.rough, 0.0, 1.0);
  }
`;

// Tangent-space normal in rgb, roughness multiplier in a.
const DETAIL_FRAGMENT = /* glsl */ `
  uniform highp sampler2D uShape;
  uniform vec2 uMetres; // metres per texel, both axes
  void main() {
    ivec2 size = textureSize(uShape, 0);
    ivec2 p = ivec2(gl_FragCoord.xy);
    #define H(o) texelFetch(uShape, (p + o + size) % size, 0).r
    vec2 slope = vec2(H(ivec2(1, 0)) - H(ivec2(-1, 0)), H(ivec2(0, 1)) - H(ivec2(0, -1))) / (2.0 * uMetres);
    gl_FragColor = vec4(normalize(vec3(-slope, 1.0)) * 0.5 + 0.5, texelFetch(uShape, p, 0).g);
  }
`;

const DEFAULT_CELLS: Record<SurfaceMaterialName, [number, number]> = {
  wallpaper: [12, 14],
  damask: [6, 5],
  carpet: [1, 1],
  "ceiling-tile": [6, 6],
  planks: [16, 2],
  brick: [6, 8],
  flagstone: [5, 5],
  plaster: [1, 1],
  tile: [8, 8],
  ceramic: [24, 24],
  concrete: [1, 1],
  slate: [1, 1],
  popcorn: [1, 1],
  grass: [1, 1],
  paper: [12, 12],
  hedge: [1, 1],
  snow: [1, 1],
};

export interface SurfaceTextures {
  map: THREE.Texture;
  detail: THREE.Texture;
  dispose(): void;
}

async function render(
  gl: THREE.WebGLRenderer,
  body: string,
  uniforms: Record<string, THREE.IUniform>,
  width: number,
  height: number,
  metres: THREE.Vector2
): Promise<SurfaceTextures> {
  const target = (count: number) =>
    new THREE.WebGLRenderTarget(width, height, {
      count,
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.RepeatWrapping,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: true,
      anisotropy: Math.min(8, gl.capabilities.getMaxAnisotropy()),
      depthBuffer: false,
    });
  const surface = target(2);
  const [map, shape] = surface.textures;
  map.colorSpace = THREE.SRGBColorSpace;
  shape.format = THREE.RGFormat;
  shape.type = THREE.HalfFloatType;
  shape.minFilter = shape.magFilter = THREE.NearestFilter;
  shape.generateMipmaps = false;
  const detail = target(1);

  const flags = { depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false };
  const surfaceMaterial = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VERTEX,
    fragmentShader: COMMON + body + SURFACE_MAIN,
    uniforms,
    ...flags,
  });
  const detailMaterial = new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: DETAIL_FRAGMENT,
    uniforms: { uShape: { value: shape }, uMetres: { value: metres } },
    ...flags,
  });
  const geometry = new THREE.PlaneGeometry(2, 2);
  const camera = new THREE.Camera();
  const draws = [
    { mesh: new THREE.Mesh(geometry, surfaceMaterial), target: surface },
    { mesh: new THREE.Mesh(geometry, detailMaterial), target: detail },
  ];

  await Promise.all(
    draws.map((d) => withTarget(gl, d.target, () => gl.compileAsync(d.mesh, camera)))
  );
  for (const d of draws) {
    d.mesh.frustumCulled = false;
    withTarget(gl, d.target, () => gl.render(d.mesh, camera));
  }

  surfaceMaterial.dispose();
  detailMaterial.dispose();
  geometry.dispose();
  return {
    map,
    detail: detail.texture,
    dispose: () => {
      surface.dispose();
      detail.dispose();
    },
  };
}

/** Run `fn` with a render target bound, leaving the renderer as it was found. */
export function withTarget<T>(gl: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget, fn: () => T): T {
  const previousTarget = gl.getRenderTarget();
  const previousXR = gl.xr.enabled;
  gl.xr.enabled = false;
  gl.setRenderTarget(target);
  try {
    return fn();
  } finally {
    gl.setRenderTarget(previousTarget);
    gl.xr.enabled = previousXR;
  }
}

const color = (c: string) => ({ value: new THREE.Color(c) });

export function renderSurface(gl: THREE.WebGLRenderer, spec: SurfaceTextureSpec, upright: boolean): Promise<SurfaceTextures> {
  const size = Math.min(spec.size ?? 1024, gl.capabilities.maxTextureSize);
  const [c0, c1, c2] = spec.colors;
  return render(
    gl,
    MATERIALS[spec.material],
    {
      uC0: color(c0),
      uC1: color(c1),
      uC2: color(c2),
      uSeed: { value: (spec.seed ?? 1) % 997 },
      uWear: { value: spec.wear ?? 0.5 },
      uUpright: { value: upright ? 1 : 0 },
      uTile: { value: spec.tileSize },
      uCells: { value: new THREE.Vector2(...(spec.cells ?? DEFAULT_CELLS[spec.material])) },
    },
    size,
    size,
    new THREE.Vector2(spec.tileSize / size, spec.tileSize / size)
  );
}

export function renderPictures(gl: THREE.WebGLRenderer, seed: number): Promise<SurfaceTextures> {
  return render(
    gl,
    PICTURES,
    {
      uC0: color("#1c1a14"),
      uC1: color("#6a6248"),
      uC2: color("#c9b48a"),
      uSeed: { value: Math.abs(seed) % 997 },
      uWear: { value: 0 },
      uUpright: { value: 1 },
      uTile: { value: 3 },
      uCells: { value: new THREE.Vector2(1, 1) },
    },
    1024,
    512,
    new THREE.Vector2(3 / 1024, 1.5 / 512)
  );
}
