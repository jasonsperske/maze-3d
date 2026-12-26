import * as THREE from "three";
import { ARCH } from "../utils/arches";
import { type Room } from "../utils/chambers";
import { WATER_DROP } from "../utils/pools";
import { makeSeededRandom } from "../utils/seededRandom";
import { TUNNEL } from "../utils/tunnels";
import { type GeometryBuffer, type PropStyle } from "./geometryBuffer";
import { sillOf, type MazeLayout } from "./mazeLayout";

type V3 = [number, number, number];

/** How far the skin stands off the wall behind it at the least. */
const SKIN = 0.13;
/** Above this openings are over with, and the skin is laid out more coarsely. */
const FINE_BELOW = 15;

const smoothstep = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function makeNoise(seed: number) {
  const hash = (x: number, y: number, z: number) => {
    let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647) ^ seed;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const noise = (x: number, y: number, z: number) => {
    const [i, j, k] = [Math.floor(x), Math.floor(y), Math.floor(z)];
    const ease = (t: number) => t * t * (3 - 2 * t);
    const [u, v, w] = [ease(x - i), ease(y - j), ease(z - k)];
    const mix = (a: number, b: number, t: number) => a + (b - a) * t;
    const row = (b: number, c: number) => mix(hash(i, j + b, k + c), hash(i + 1, j + b, k + c), u);
    return mix(mix(row(0, 0), row(1, 0), v), mix(row(0, 1), row(1, 1), v), w);
  };
  /** 0-1: big folds with sharp creases between them, and smaller lumps on those. */
  return (x: number, y: number, z: number) => {
    const fold = 1 - Math.abs(noise(x * 0.16, y * 0.1, z * 0.16) * 2 - 1);
    const lump = noise(x * 0.43 + 9, y * 0.3, z * 0.43);
    const grit = noise(x * 1.1, y * 0.8 + 5, z * 1.1);
    return fold * 0.52 + lump * 0.33 + grit * 0.15;
  };
}

/** A part of the wall to leave bare: along it, and up. */
interface Hole { s0: number; s1: number; y0: number; y1: number }

/**
 * The inside of a cavern. Underneath, it is a room like any other, and that is
 * what the light is baked for. This hangs a skin of the same tile in front of its
 * walls and ceiling, folded and bulging like a cave's,
 * with holes in it where there's something to see or walk through, each corner
 * lit by the spot on the flat wall behind it.
 */
export function addCavern(out: GeometryBuffer, layout: MazeLayout, room: Room, st: PropStyle, seed: number, tile: number) {
  const { cellSize: cs, nx, nz } = layout;
  const random = makeSeededRandom(seed);
  const rock = makeNoise(seed | 0);
  const ground = layout.floorAt(room.x, room.z);
  const top = layout.ceilingAt(room.x, room.z);
  const [x0, x1, z0, z1] = [room.x * cs, (room.x + room.w) * cs, room.z * cs, (room.z + room.d) * cs];

  /** Metres round something `r` across, as a whole number of tiles so that they meet up behind. */
  const girth = (r: number) => Math.max(3, Math.round((2 * Math.PI * r) / tile)) * tile;

  /** Add a grid of points as smooth quads, facing `facing`. */
  const sheet = (
    rows: number, columns: number, at: (i: number, j: number) => V3, uv: (i: number, j: number) => [number, number],
    light: (i: number, j: number) => V3, facing: V3, hollow: (i: number, j: number) => number, skip?: (i: number, j: number) => boolean
  ) => {
    const points = Array.from({ length: rows + 1 }, (_, j) => Array.from({ length: columns + 1 }, (_, i) => at(i, j)));
    const cross = (i: number, j: number): V3 => {
      const [a, b] = [points[j][Math.max(0, i - 1)], points[j][Math.min(columns, i + 1)]];
      const [c, d] = [points[Math.max(0, j - 1)][i], points[Math.min(rows, j + 1)][i]];
      const n = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2])
        .cross(new THREE.Vector3(d[0] - c[0], d[1] - c[1], d[2] - c[2])).normalize();
      if (n.x * facing[0] + n.y * facing[1] + n.z * facing[2] < 0) n.negate();
      return [n.x, n.y, n.z];
    };
    const normals = points.map((row, j) => row.map((_, i) => cross(i, j)));
    // Which way round is counter-clockwise from the front?
    const [o, u, v] = [points[0][0], points[0][1], points[1][0]];
    const turn = new THREE.Vector3(u[0] - o[0], u[1] - o[1], u[2] - o[2])
      .cross(new THREE.Vector3(v[0] - o[0], v[1] - o[1], v[2] - o[2]));
    const forward = turn.x * facing[0] + turn.y * facing[1] + turn.z * facing[2] > 0;
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < columns; i++) {
        if (skip?.(i, j)) continue;
        const corners: Array<[number, number]> = forward
          ? [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]]
          : [[i + 1, j], [i, j], [i, j + 1], [i + 1, j + 1]];
        out.cornerNormals = corners.map(([a, b]) => normals[b][a]);
        // The bake thinks this is flat. Most of what light there is comes up from
        // the water, and not much of it gets into the creases.
        out.cornerShade = corners.map(([a, b]) => (0.32 + 0.85 * hollow(a, b)) * (0.85 - 0.3 * normals[b][a][1]));
        out.lightPoints = corners.map(([a, b]) => light(a, b));
        const p = corners.map(([a, b]) => points[b][a]) as [V3, V3, V3, V3];
        out.quad(p, facing, st, corners.flatMap(([a, b]) => uv(a, b)));
      }
    }
    out.cornerNormals = out.cornerShade = out.lightPoints = null;
  };

  // --- Walls
  const heights: number[] = [ground - WATER_DROP];
  while (heights[heights.length - 1] < top) {
    const y = heights[heights.length - 1];
    heights.push(Math.min(top, y + (y < ground + FINE_BELOW ? 0.5 : 1)));
  }
  const wall = (axis: "x" | "z", line: number, side: 1 | -1) => {
    const [first, last] = axis === "x" ? [room.z, room.z + room.d] : [room.x, room.x + room.w];
    const plane = line * cs;
    const beyond = side > 0 ? line - 1 : line;
    const outside = beyond < 0 || beyond >= (axis === "x" ? nx : nz);
    const holes: Hole[] = [];
    for (let along = first; along < last && !outside; along++) {
      const segment = layout.segmentAt(axis, line, along);
      const [cx, cz] = axis === "x" ? [beyond, along] : [along, beyond];
      const mid = (along + 0.5) * cs;
      const sill = Math.max(ground, layout.floorAt(cx, cz));
      const hole = (half: number, y0: number, y1: number, pad: number) =>
        holes.push({ s0: mid - half - pad, s1: mid + half + pad, y0: y0 - pad, y1: y1 + pad });
      if (!segment || segment.kind === "half") {
        const high = Math.min(top, layout.ceilingAt(cx, cz));
        if (high > sill) hole(cs / 2, sill, high, 0.25);
      } else if (segment.kind === "arch") hole(ARCH.radius, sillOf(layout, segment), sillOf(layout, segment) + ARCH.spring + ARCH.radius, 0.2);
      else if (segment.kind === "tunnel") hole(TUNNEL.half, sillOf(layout, segment), sillOf(layout, segment) + TUNNEL.height, 0.2);
      else if (segment.kind === "door") hole(cs * 0.1, ground, ground + layout.wallHeight * 0.8, 0.35);
    }
    const from = first * cs;
    const columns = (last - first) * cs * 2;
    const world = (s: number, d: number, y: number): V3 => (axis === "x" ? [plane + side * d, y, s] : [s, y, plane + side * d]);
    const rough = (s: number, y: number) => rock(...world(s, 0, y));
    const depth = (s: number, y: number) => {
      let clear = Infinity;
      for (const h of holes) clear = Math.min(clear, Math.hypot(Math.max(h.s0 - s, s - h.s1, 0), Math.max(h.y0 - y, y - h.y1, 0)));
      // Flat enough to walk along at the bottom, and closing over at the top
      const loose = 0.03 + 0.97 * smoothstep(2.2, 5, y - ground);
      const dome = 5 * smoothstep(0.62, 1, (y - ground) / (top - ground)) ** 2;
      return SKIN + smoothstep(0, 2.2, clear) * loose * (rough(s, y) * 2.6 + dome);
    };
    sheet(
      heights.length - 1, columns,
      (i, j) => world(from + i / 2, depth(from + i / 2, heights[j]), heights[j]),
      (i, j) => [from + i / 2, heights[j]],
      (i, j) => world(Math.min(last * cs - 0.15, Math.max(from + 0.15, from + i / 2)), 0, heights[j]),
      axis === "x" ? [side, 0, 0] : [0, 0, side],
      (i, j) => rough(from + i / 2, heights[j]),
      (i, j) => holes.some((h) => from + (i + 1) / 2 > h.s0 && from + i / 2 < h.s1 && heights[j + 1] > h.y0 && heights[j] < h.y1)
    );
  };
  wall("x", room.x, 1);
  wall("x", room.x + room.w, -1);
  wall("z", room.z, 1);
  wall("z", room.z + room.d, -1);

  // --- Ceiling
  const sag = (x: number, z: number) => 0.2 + 3.4 * rock(x, top, z);
  const inset = (v: number, a: number, b: number) => Math.min(b - 0.15, Math.max(a + 0.15, v));
  const overhead = (x: number, z: number): V3 => [inset(x, x0, x1), top, inset(z, z0, z1)];
  sheet(
    z1 - z0, x1 - x0,
    (i, j) => [x0 + i, top - sag(x0 + i, z0 + j), z0 + j],
    (i, j) => [x0 + i, z0 + j],
    (i, j) => overhead(x0 + i, z0 + j),
    [0, -1, 0],
    (i, j) => rock(x0 + i, top, z0 + j)
  );

  // --- Things growing down out of it
  const spike = (x: number, z: number, length: number, radius: number) => {
    const base = top - sag(x, z) + 0.7;
    const phase = random() * 50;
    const [rows, columns] = [9, 9];
    const angle = (i: number) => (i / columns) * Math.PI * 2;
    const across = (i: number, j: number) => {
      const t = j / rows;
      const ripple = 0.8 + 0.5 * rock(phase + Math.cos(angle(i)) * 2, t * length * 2, Math.sin(angle(i)) * 2);
      return radius * ((1 - t) ** 1.7 * ripple + 0.02);
    };
    out.cornerNormals = null;
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < columns; i++) {
        const corners: Array<[number, number]> = [[i, j + 1], [i + 1, j + 1], [i + 1, j], [i, j]];
        // Out towards +x at 0, going round towards -z, so that this is the front
        const at = ([a, b]: [number, number]): V3 => {
          const r = across(a % columns, b);
          return [x + Math.cos(angle(a)) * r, base - (b / rows) * length, z - Math.sin(angle(a)) * r];
        };
        const normals = corners.map(([a]): V3 => [Math.cos(angle(a)) * 0.95, -0.3, -Math.sin(angle(a)) * 0.95]);
        out.cornerNormals = normals;
        out.cornerShade = corners.map(([, b]) => 0.45 + 0.4 * (b / rows));
        out.lightPoints = corners.map(() => overhead(x, z));
        out.quad(corners.map(at) as [V3, V3, V3, V3], [0, -1, 0], st,
          corners.flatMap(([a, b]) => [(a / columns) * girth(radius * 0.8), (b / rows) * length]));
      }
    }
    out.cornerNormals = out.cornerShade = out.lightPoints = null;
  };
  const wanted = Math.round((room.w * room.d) / 2.2);
  for (let i = 0; i < wanted; i++) {
    // In families: one big one with smaller ones round it
    const [cx, cz] = [x0 + 3 + random() * (x1 - x0 - 6), z0 + 3 + random() * (z1 - z0 - 6)];
    const size = random() ** 2;
    for (let k = 0; k < 4; k++) {
      const [x, z] = k ? [cx + (random() - 0.5) * 3.4, cz + (random() - 0.5) * 3.4] : [cx, cz];
      const length = (k ? 0.35 + random() * 0.4 : 1) * (2 + size * (top - ground) * 0.3);
      const tip = top - sag(x, z) - length;
      if (layout.slides?.some((s) => s.points.some((p) => p.y + 3 > tip && Math.hypot(p.x - x, p.z - z) < 2.5))) continue;
      spike(x, z, length, 0.16 + length * 0.11);
    }
  }

  // --- Columns, where a level this size would have pillars
  for (const p of layout.pillars) {
    if (!inCavern(layout, p.x, p.z) || p.x <= x0 || p.x >= x1 || p.z <= z0 || p.z >= z1) continue;
    const r = p.size / 2;
    const columns = 16;
    const rows = Math.round((top - ground) / 0.7);
    const height = (j: number) => ground - WATER_DROP + (j / rows) * (top - ground);
    const angle = (i: number) => (i / columns) * Math.PI * 2;
    const swell = (i: number, j: number) => {
      const [y, a] = [height(j), angle(i % columns)];
      const bumps = rock(p.x + Math.cos(a) * 1.6, y * 1.4, p.z + Math.sin(a) * 1.6);
      const up = (y - ground) / (top - ground);
      // Slim enough at the bottom to go round
      return 0.42 + 0.22 * bumps + smoothstep(2, 5, y - ground) * 0.9 * bumps + 2.8 * smoothstep(0.55, 1, up) ** 2;
    };
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < columns; i++) {
        const middle = angle(i + 0.5);
        const [c, s] = [Math.cos(middle), -Math.sin(middle)];
        const axis = Math.abs(c) > Math.abs(s) ? "x" : "z";
        const normal: V3 = axis === "x" ? [Math.sign(c), 0, 0] : [0, 0, Math.sign(s)];
        const corners: Array<[number, number]> = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]];
        const at = ([a, b]: [number, number]): V3 => {
          const w = swell(a, b);
          return [p.x + Math.cos(angle(a)) * w, height(b), p.z - Math.sin(angle(a)) * w];
        };
        out.cornerNormals = corners.map(([a, b]): V3 => {
          const lean = (swell(a, Math.min(rows, b + 1)) - swell(a, Math.max(0, b - 1))) / 1.4;
          const l = Math.hypot(1, lean);
          return [Math.cos(angle(a)) / l, -lean / l, -Math.sin(angle(a)) / l];
        });
        out.cornerShade = corners.map(([a, b]) => 0.4 + 0.7 * rock(p.x + Math.cos(angle(a)) * 1.6, height(b) * 1.4, p.z + Math.sin(angle(a)) * 1.6));
        out.lightPoints = corners.map(([a, b]): V3 => {
          const hold = (v: number) => Math.min(r, Math.max(-r, v));
          return axis === "x"
            ? [p.x + normal[0] * r, height(b), p.z - hold(Math.sin(angle(a)))]
            : [p.x + hold(Math.cos(angle(a))), height(b), p.z + normal[2] * r];
        });
        out.quad(corners.map(at) as [V3, V3, V3, V3], normal, st,
          corners.flatMap(([a, b]) => [(a / columns) * girth(0.75), height(b)]), normal);
      }
    }
    out.cornerNormals = out.cornerShade = out.lightPoints = null;
  }
}

/** Is all the ground round this junction part of a cavern? */
export function inCavern(layout: MazeLayout, x: number, z: number): boolean {
  const { cellSize: cs } = layout;
  return [[-1, -1], [1, -1], [-1, 1], [1, 1]].every(([a, b]) => layout.cavernAt(Math.floor((x + a) / cs), Math.floor((z + b) / cs)));
}
