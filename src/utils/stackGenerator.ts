import { type LayersConfig, type LevelConfig } from "../types/LevelConfig";
import { HEADINGS, type Heading } from "./frame";
import { type FixtureState, type LightFixture } from "./lightPlacement";
import { makeSeededRandom } from "./seededRandom";
import { makeWarp, type Warp } from "./warp";

/**
 * A level with several storeys, joined by stairs and ramps and pierced by pits.
 *
 * Storeys wrap: the flight up from the top one arrives on the bottom one, and a
 * shaft that runs through all of them has no bottom to reach.
 *
 * Everything here is in plan space, on a square grid. `warp` says where it
 * really stands.
 */

// Cell codes. Ramps are RAMP + heading + 4 * part, where the part says how much
// of the climb this cell makes. The light bake decodes the same numbers.
export const FLOOR = 0;
export const VOID = 1;
const RAMP = 2;

export type EdgeKind = "open" | "full" | "door" | "half" | "rail" | "stringer" | "arch";
export type Axis = "x" | "z";

export interface RampRun {
  storey: number;
  style: "stairs" | "ramp";
  heading: Heading;
  /** Cells from bottom to top. */
  cells: Array<[number, number]>;
}

export type PieceKind =
  | "sofa" | "recliner" | "television" | "desk" | "dining" | "bookcase"
  | "plant" | "torchiere" | "cartons" | "chair";

/** Furniture stands against a wall, facing `heading`; the origin is on the wall. */
export interface Piece {
  kind: PieceKind;
  storey: number;
  x: number;
  z: number;
  heading: Heading;
  /** Metres along the wall from the middle of the cell, for the slim pieces. */
  offset: number;
  /** Stands against the wall cutting off this cell's corner, not behind `heading`. */
  diagonal: boolean;
  /** 0–1, picks colours and small variations. */
  roll: number;
  /** In a dark corner: nothing on it is switched on. */
  dark: boolean;
}

export interface StackFixture {
  storey: number;
  fixture: LightFixture;
}

export interface Stack {
  nx: number;
  nz: number;
  storeys: number;
  cellSize: number;
  /** Floor to ceiling. */
  clear: number;
  /** Thickness of the floor between storeys. */
  slab: number;
  /** Floor to floor. */
  rise: number;
  runs: RampRun[];
  /** Ramps that climb towards the ceiling and stop at a small door. */
  crawls: RampRun[];
  pieces: Piece[];
  fixtures: StackFixture[];
  start: { x: number; z: number; storey: number; heading: Heading };
  /** Cell code; storeys wrap, and everything off the grid is floor. */
  cell(x: number, z: number, storey: number): number;
  edge(axis: Axis, line: number, along: number, storey: number): EdgeKind;
  /** Cells that no light of their own reaches. */
  dark(x: number, z: number, storey: number): boolean;
  /** Where the opening in an "arch" edge is, as fractions of the edge. */
  arch(axis: Axis, line: number, along: number, storey: number): { centre: number; half: number };
  /** Which corner a diagonal wall cuts off: 0 for none, else see CORNERS. */
  corner(x: number, z: number, storey: number): number;
  /** Floor to ceiling here, or Infinity where the floor above is missing. */
  ceiling(x: number, z: number, storey: number): number;
  warp: Warp;
}

export const SLAB = 0.4;
export const HALF_WALL = 1.05;
/** Height of an opening in a wall, and how far a dropped ceiling drops. */
export const ARCH_TOP = 2.08;
export const CEILING_DROP = 0.42;
const ARCH_HALF = 0.22;
const ARCH_CENTRES = [0.32, 0.5, 0.68];
/** How much of a storey a crawl ramp climbs. */
export const CRAWL = 0.42;
/** Sides (x, z) of the corner cut off, by code. */
export const CORNERS = [[0, 0], [-1, -1], [1, -1], [-1, 1], [1, 1]] as const;
export const passable = (kind: EdgeKind) => kind === "open" || kind === "arch";

const SMALLER: PieceKind[] = ["recliner", "bookcase", "television", "cartons", "desk", "plant", "chair"];
/** Half the width of each piece, and how far it comes out from the wall. */
const FOOTPRINTS: Record<PieceKind, [half: number, depth: number]> = {
  sofa: [1.64, 1.95], recliner: [0.53, 1.42], television: [0.75, 0.56], desk: [0.7, 1.32], dining: [0.75, 2.65],
  bookcase: [0.45, 0.32], plant: [0.25, 0.65], torchiere: [0.15, 0.52], cartons: [0.6, 0.52], chair: [0.24, 1.32],
};

const mod = (n: number, m: number) => ((n % m) + m) % m;

export interface RampCell {
  heading: Heading;
  /** Height at the low and high edge, as fractions of a storey. */
  from: number;
  to: number;
}

export function rampOf(code: number): RampCell | null {
  if (code < RAMP) return null;
  const part = (code - RAMP) >> 2;
  const [from, to] = [[0, 1], [0, 0.5], [0.5, 1], [0, CRAWL / 2], [CRAWL / 2, CRAWL]][part];
  return { heading: ((code - RAMP) & 3) as Heading, from, to };
}

/** Fraction of a storey climbed at (u, v), the 0–1 position within a ramp cell. */
export function rampHeight(ramp: RampCell, u: number, v: number): number {
  const t = [u, 1 - u, v, 1 - v][ramp.heading];
  return ramp.from + (ramp.to - ramp.from) * t;
}

/** Grid edge between a cell and its neighbour in the direction of `heading`. */
export function edgeTowards(x: number, z: number, heading: Heading): [Axis, number, number] {
  return heading === 0 ? ["x", x + 1, z] : heading === 1 ? ["x", x, z] : heading === 2 ? ["z", z + 1, x] : ["z", z, x];
}

export const opposite = (h: Heading) => (h ^ 1) as Heading;

export function generateStack(seed: number, config: LevelConfig, layers: LayersConfig, cellSize: number): Stack {
  const random = makeSeededRandom(seed ^ 0x57ac);
  const int = (lo: number, hi: number) => lo + Math.floor(random() * (hi - lo + 1));
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(random() * list.length)];

  const [nx, nz] = (layers.size ?? [14, 14]).map((n) => Math.max(8, Math.round(n)));
  // Fewer than three storeys and a flight would arrive under its own feet
  const storeys = Math.max(3, Math.round(layers.storeys ?? 5));
  const clear = config.wallHeight ?? 2.6;

  const crooked = layers.irregularity ?? 0.8;
  const warp = makeWarp(nx, nz, cellSize, crooked, makeSeededRandom(seed ^ 0xbe4d));

  const cells = new Uint8Array(nx * nz * storeys);
  // Which hole a void cell belongs to: a shaft, or something with a floor below
  const holes = new Int16Array(nx * nz * storeys).fill(-1);
  const shafts = new Set<number>();
  const landings = new Set<number>();
  // Which dark corner a cell belongs to, or -1 where the lights work
  const gloom = new Int16Array(nx * nz * storeys).fill(-1);
  // Which room or hallway a cell belongs to, or -1
  const regions = new Int16Array(nx * nz * storeys).fill(-1);
  const lowered = new Uint8Array(nx * nz * storeys);
  const corners = new Uint8Array(nx * nz * storeys);
  const at = (x: number, z: number, s: number) => (mod(s, storeys) * nx + x) * nz + z;
  const inside = (x: number, z: number) => x >= 0 && z >= 0 && x < nx && z < nz;
  const isFloor = (x: number, z: number, s: number) => inside(x, z) && cells[at(x, z, s)] === FLOOR;

  const size = nx + nz + 2;
  const edges: EdgeKind[] = new Array(size * Math.max(nx, nz) * storeys).fill("open");
  const edgeAt = (axis: Axis, line: number, along: number, s: number) =>
    (mod(s, storeys) * size + (axis === "x" ? line : nx + 1 + line)) * Math.max(nx, nz) + along;

  /** True when every lit floor cell of a storey can be walked to from any other. */
  const connected = (s: number) => {
    const counts = (x: number, z: number) => isFloor(x, z, s) && gloom[at(x, z, s)] < 0;
    const seen = new Set<number>();
    let total = 0;
    let queue: Array<[number, number]> = [];
    for (let x = 0; x < nx; x++) for (let z = 0; z < nz; z++) {
      if (!counts(x, z)) continue;
      if (total++ === 0) {
        queue = [[x, z]];
        seen.add(at(x, z, s));
      }
    }
    while (queue.length) {
      const [x, z] = queue.pop()!;
      for (const [dx, dz] of HEADINGS) {
        const k = at(x + dx, z + dz, s);
        if (!counts(x + dx, z + dz) || seen.has(k)) continue;
        seen.add(k);
        queue.push([x + dx, z + dz]);
      }
    }
    return total > 0 && seen.size === total;
  };

  /** Write cells, keeping the change only if the storeys involved stay whole. */
  const commit = (changes: Array<[index: number, code: number]>, touched: number[], hole: number) => {
    const before = changes.map(([i]) => cells[i]);
    changes.forEach(([i, code]) => (cells[i] = code));
    if (!touched.every(connected)) {
      changes.forEach(([i], k) => (cells[i] = before[k]));
      return false;
    }
    changes.forEach(([i, code]) => code === VOID && (holes[i] = hole));
    return true;
  };
  let nextHole = 0;

  // --- Pits: the same hole through every storey, so there is nothing to land on
  const allStoreys = Array.from({ length: storeys }, (_, s) => s);
  const [minPit, maxPit] = layers.pitSize ?? [2, 3];
  for (let i = 0; i < (layers.pits ?? 3); i++) {
    for (let attempt = 0; attempt < 40; attempt++) {
      const w = Math.min(nx - 4, int(minPit, maxPit));
      const d = Math.min(nz - 4, int(minPit, maxPit));
      const x0 = int(1, nx - w - 1);
      const z0 = int(1, nz - d - 1);
      let free = true;
      for (let x = x0 - 2; x < x0 + w + 2; x++) for (let z = z0 - 2; z < z0 + d + 2; z++) {
        if (inside(x, z) && cells[at(x, z, 0)] !== FLOOR) free = false;
      }
      if (!free) continue;
      const changes: Array<[number, number]> = [];
      for (const s of allStoreys) for (let x = x0; x < x0 + w; x++) for (let z = z0; z < z0 + d; z++) {
        changes.push([at(x, z, s), VOID]);
      }
      if (!commit(changes, allStoreys, nextHole)) continue;
      shafts.add(nextHole++);
      break;
    }
  }

  // --- Flights: a landing, one stair cell or two ramp cells, and a landing above
  const runs: RampRun[] = [];
  const tryRun = (s: number, style: RampRun["style"], x: number, z: number, heading: Heading, relaxed = false) => {
    const length = style === "stairs" ? 1 : 2;
    const [dx, dz] = HEADINGS[heading];
    const step = (n: number): [number, number] => [x + dx * n, z + dz * n];
    const top = step(length + 1);
    if (!isFloor(x, z, s) || !isFloor(...top, s + 1)) return false;
    // Too short is a ladder, too narrow is a chute
    const [long, wide] = heading < 2 ? [0, 1] : [1, 0];
    const fits = (n: number) => warp.size(...step(n))[long] > 3.4 && warp.size(...step(n))[wide] > 2.7;
    if (!relaxed && !Array.from({ length }, (_, i) => i + 1).every((n) => inside(...step(n)) && fits(n))) return false;
    const changes: Array<[number, number]> = [];
    const path: Array<[number, number]> = [];
    for (let i = 1; i <= length; i++) {
      const c = step(i);
      if (!isFloor(...c, s) || !isFloor(...c, s + 1)) return false;
      const [low, high] = [at(...c, s), at(...c, s + 1)];
      if (landings.has(low) || landings.has(high)) return false;
      const part = length === 1 ? 0 : i;
      changes.push([low, RAMP + heading + 4 * part], [high, VOID]);
      path.push(c);
    }
    if (!commit(changes, [s, s + 1], nextHole)) return false;
    nextHole++;
    landings.add(at(x, z, s)).add(at(...top, s + 1));
    runs.push({ storey: s, style, heading, cells: path });
    return true;
  };
  for (const s of allStoreys) {
    const wanted: Array<RampRun["style"]> = [
      ...Array(layers.stairs ?? 2).fill("stairs"),
      ...Array(layers.ramps ?? 1).fill("ramp"),
    ];
    const before = runs.length;
    for (const style of wanted) {
      for (let attempt = 0; attempt < 160; attempt++) {
        if (tryRun(s, style, int(0, nx - 1), int(0, nz - 1), int(0, 3) as Heading)) break;
      }
    }
    // Every storey needs a way up, whatever the config or the dice say
    for (let i = 0; runs.length === before && i < nx * nz * 8; i++) {
      tryRun(s, "stairs", Math.floor(i / 4) % nx, Math.floor(i / 4 / nx) % nz, (i % 4) as Heading, i >= nx * nz * 4);
    }
  }

  const neighbours = (x: number, z: number) => HEADINGS.map(([dx, dz]) => [x + dx, z + dz] as [number, number]);
  const lay = makeSeededRandom(seed ^ 0x4a11);

  // --- Crawls: the carpet slopes up until there is barely room left under the ceiling
  const crawls: RampRun[] = [];
  for (const s of allStoreys) for (let i = 0; i < (layers.crawls ?? 1); i++) {
    for (let attempt = 0; attempt < 60; attempt++) {
      const heading = Math.floor(lay() * 4) as Heading;
      const [dx, dz] = HEADINGS[heading];
      const [x, z] = [Math.floor(lay() * nx), Math.floor(lay() * nz)];
      const path: Array<[number, number]> = [[x + dx, z + dz], [x + dx * 2, z + dz * 2]];
      const plain = ([a, b]: [number, number]) =>
        isFloor(a, b, s) && !landings.has(at(a, b, s)) && cells[at(a, b, s + 1)] !== VOID;
      if (![[x, z] as [number, number], ...path].every(plain)) continue;
      if (path.some((c) => warp.size(...c)[heading < 2 ? 1 : 0] < 3.6)) continue;
      if (path.some((c) => neighbours(...c).some(([a, b]) => inside(a, b) && cells[at(a, b, s)] >= RAMP))) continue;
      if (!commit(path.map((c, k) => [at(...c, s), RAMP + heading + 4 * (3 + k)]), [s], -1)) continue;
      landings.add(at(x, z, s));
      crawls.push({ storey: s, style: "ramp", heading, cells: path });
      break;
    }
  }

  // --- Hallways: the longest straight runs left, down the narrowest lanes, each
  // ending in a room that comes to a point or fans out
  interface Hall { storey: number; cells: Array<[number, number]>; dim: boolean }
  const halls: Hall[] = [];
  const mouths = new Set<number>();
  const angular = new Set<number>();
  const dimmed = new Set<number>();
  let nextRegion = 0;
  for (const s of allStoreys) for (let i = 0; i < (layers.hallways ?? 2); i++) {
    const free = (x: number, z: number) => isFloor(x, z, s) && regions[at(x, z, s)] < 0;
    const hallway = (x: number, z: number) =>
      free(x, z) && !landings.has(at(x, z, s)) && cells[at(x, z, s + 1)] !== VOID;
    let best: { cells: Array<[number, number]>; heading: Heading; score: number } | null = null;
    for (const heading of [0, 1, 2, 3] as Heading[]) {
      const [dx, dz] = HEADINGS[heading];
      for (let x = 0; x < nx; x++) for (let z = 0; z < nz; z++) {
        const path: Array<[number, number]> = [];
        // Stop two short of anything solid: the room at the end needs somewhere to go
        while (path.length < 8 && hallway(x + dx * path.length, z + dz * path.length)) {
          path.push([x + dx * path.length, z + dz * path.length]);
        }
        while (path.length && ![1, 2].every((k) => free(path[path.length - 1][0] + dx * k, path[path.length - 1][1] + dz * k))) path.pop();
        if (path.length < 5) continue;
        const width = path.reduce((sum, c) => sum + warp.size(...c)[heading < 2 ? 1 : 0], 0) / path.length;
        const score = path.length * 0.7 - width * 2 + lay() * 2.5;
        if (!best || score > best.score) best = { cells: path, heading, score };
      }
    }
    if (!best) break;
    const { cells: path, heading } = best;
    const [dx, dz] = HEADINGS[heading];
    const dim = path.length >= 6 && lay() < (layers.dimHallways ?? 0.7);
    path.forEach(([x, z], k) => {
      regions[at(x, z, s)] = nextRegion;
      lowered[at(x, z, s)] = 1;
      if (dim && k >= 2 && k < path.length - 2) dimmed.add(at(x, z, s));
    });
    nextRegion++;
    halls.push({ storey: s, cells: path, dim });

    const [ex, ez] = path[path.length - 1];
    const depth = 2 + Math.floor(lay() * 2);
    const fans = lay() < 0.5;
    const lean = Math.floor(lay() * 3) - 1;
    const room: Array<[number, number]> = [];
    for (let k = 0; k < depth; k++) {
      const spread = fans ? k : depth - 1 - k;
      for (let j = lean > 0 ? 0 : -spread; j <= (lean < 0 ? 0 : spread); j++) {
        const [x, z] = [ex + dx * (k + 1) + dz * j, ez + dz * (k + 1) + dx * j];
        const attached = (k === 0 && j === 0) || room.some(([a, b]) => Math.abs(a - x) + Math.abs(b - z) === 1);
        if (free(x, z) && attached) room.push([x, z]);
      }
    }
    room.forEach(([x, z]) => (regions[at(x, z, s)] = nextRegion));
    angular.add(nextRegion++);
    mouths.add(edgeAt(...edgeTowards(ex, ez, heading), s));
  }

  // --- Overlooks: a floor missing above a room, one storey deep
  for (let i = 0; i < (layers.overlooks ?? 4); i++) {
    for (let attempt = 0; attempt < 40; attempt++) {
      const s = int(0, storeys - 1);
      const w = int(2, 3);
      const d = int(2, 3);
      const x0 = int(0, nx - w);
      const z0 = int(0, nz - d);
      const changes: Array<[number, number]> = [];
      let free = true;
      for (let x = x0 - 1; x <= x0 + w; x++) for (let z = z0 - 1; z <= z0 + d; z++) {
        if (!inside(x, z)) continue;
        const core = x >= x0 && x < x0 + w && z >= z0 && z < z0 + d;
        if (cells[at(x, z, s + 1)] !== FLOOR) free = false;
        if (core && (regions[at(x, z, s)] >= 0 || regions[at(x, z, s + 1)] >= 0)) free = false;
        if (!core) continue;
        if (landings.has(at(x, z, s + 1)) || cells[at(x, z, s)] !== FLOOR) free = false;
        changes.push([at(x, z, s + 1), VOID]);
      }
      if (!free || !commit(changes, [s + 1], nextHole)) continue;
      nextHole++;
      break;
    }
  }

  // --- Dark corners: pockets where every lamp is out. Kept clear of drops and
  // landings, so the dark hides furniture and walls but never a fall.
  const shade = makeSeededRandom(seed ^ 0xda2c);
  const pockets: Array<{ storey: number; cells: Array<[number, number]> }> = [];
  for (const s of allStoreys) for (let i = 0; i < (layers.darkCorners ?? 2); i++) {
    const free = (x: number, z: number) =>
      isFloor(x, z, s) && regions[at(x, z, s)] < 0 && gloom[at(x, z, s)] < 0 && !landings.has(at(x, z, s)) && cells[at(x, z, s + 1)] !== VOID &&
      neighbours(x, z).every(([a, b]) => !inside(a, b) || cells[at(a, b, s)] !== VOID);
    const [least, most] = layers.darkSize ?? [6, 12];
    const target = least + Math.floor(shade() * (most - least + 1));
    for (let attempt = 0; attempt < 12; attempt++) {
      // Of a few candidates, the one nearest a corner of the building
      const cornered = ([x, z]: [number, number]) => Math.min(x, nx - 1 - x) + Math.min(z, nz - 1 - z);
      const seeds = Array.from({ length: 5 }, (): [number, number] => [Math.floor(shade() * nx), Math.floor(shade() * nz)])
        .filter((c) => free(...c))
        .sort((a, b) => cornered(a) - cornered(b));
      if (!seeds.length) continue;
      const pocket = [seeds[0]];
      const has = (x: number, z: number) => pocket.some(([a, b]) => a === x && b === z);
      while (pocket.length < target) {
        const rim = pocket.flatMap(([x, z]) => neighbours(x, z)).filter(([x, z]) => free(x, z) && !has(x, z));
        if (!rim.length) break;
        // Listed once per side it shares with the pocket, so it grows compact
        pocket.push(rim[Math.floor(shade() * rim.length)]);
      }
      if (pocket.length < Math.min(least, 4)) continue;
      pocket.forEach(([x, z]) => (gloom[at(x, z, s)] = pockets.length));
      const reachable = pocket.some(([x, z]) => neighbours(x, z).some(([a, b]) => isFloor(a, b, s) && gloom[at(a, b, s)] < 0));
      if (!connected(s) || !reachable) {
        pocket.forEach(([x, z]) => (gloom[at(x, z, s)] = -1));
        continue;
      }
      pockets.push({ storey: s, cells: pocket });
      break;
    }
  }

  // --- Rooms: whatever is left is shared out in blocks, some of them missing a corner
  for (const s of allStoreys) {
    const free = (x: number, z: number) => isFloor(x, z, s) && regions[at(x, z, s)] < 0 && gloom[at(x, z, s)] < 0;
    for (let i = 0; i < 90; i++) {
      const [w, d] = [1 + Math.floor(lay() * 4), 1 + Math.floor(lay() * 4)];
      const [x0, z0] = [Math.floor(lay() * nx), Math.floor(lay() * nz)];
      const cutOff = lay() < 0.45 * Math.min(1, crooked * 1.5) ? 1 + Math.floor(lay() * 4) : 0;
      const [sx, sz] = CORNERS[cutOff];
      const low = lay() < 0.16;
      const room: Array<[number, number]> = [];
      for (let a = 0; a < w; a++) for (let b = 0; b < d; b++) {
        const [u, v] = [sx > 0 ? w - 1 - a : a, sz > 0 ? d - 1 - b : b];
        if (cutOff && u + v < Math.min(w, d) - 1) continue;
        room.push([x0 + a, z0 + b]);
      }
      if (room.length < 2 || !room.every(([x, z]) => free(x, z))) continue;
      room.forEach(([x, z]) => {
        regions[at(x, z, s)] = nextRegion;
        if (low && !landings.has(at(x, z, s))) lowered[at(x, z, s)] = 1;
      });
      if (cutOff) angular.add(nextRegion);
      nextRegion++;
    }
    // Scraps between the rooms make crooked little passages
    for (let x = 0; x < nx; x++) for (let z = 0; z < nz; z++) {
      if (free(x, z) && lay() < 0.4 && !landings.has(at(x, z, s))) lowered[at(x, z, s)] = 1;
    }
  }

  // --- Partitions: a spanning tree keeps every floor in one piece, preferring to
  // go through rooms, and to leave dark places and hallways shut. Then some of
  // the rest is opened up as well.
  const openness = layers.openness ?? 0.5;
  const hallRegions = new Set(halls.map((h) => regions[at(...h.cells[0], h.storey)]));
  for (const s of allStoreys) {
    const joined = new Set<number>();
    const parent = new Map<number, number>();
    const root = (k: number): number => {
      let r = k;
      while (parent.has(r)) r = parent.get(r)!;
      if (r !== k) parent.set(k, r);
      return r;
    };
    const shutters = (a: number, b: number) =>
      gloom[a] !== gloom[b] ? 10
        : regions[a] >= 0 && regions[a] === regions[b] ? 0
        : dimmed.has(a) || dimmed.has(b) ? 6
        : hallRegions.has(regions[a]) || hallRegions.has(regions[b]) ? 2 : 1;
    const links: Array<{ k: number; a: number; b: number; cost: number }> = [];
    for (let x = 0; x < nx; x++) for (let z = 0; z < nz; z++) for (const h of [0, 2] as Heading[]) {
      const [tx, tz] = [x + HEADINGS[h][0], z + HEADINGS[h][1]];
      if (!isFloor(x, z, s) || !isFloor(tx, tz, s)) continue;
      const [a, b] = [at(x, z, s), at(tx, tz, s)];
      const k = edgeAt(...edgeTowards(x, z, h), s);
      links.push({ k, a, b, cost: mouths.has(k) ? -1 : shutters(a, b) + random() });
    }
    links.sort((p, q) => p.cost - q.cost);
    for (const { k, a, b } of links) {
      const [p, q] = [root(a), root(b)];
      if (p === q) continue;
      parent.set(p, q);
      joined.add(k);
    }

    // A second way into each dark corner
    for (const pocket of pockets.filter((p) => p.storey === s)) {
      const ways = pocket.cells.flatMap(([x, z]) =>
        ([0, 1, 2, 3] as Heading[])
          .filter((h) => {
            const [a, b] = [x + HEADINGS[h][0], z + HEADINGS[h][1]];
            return isFloor(a, b, s) && gloom[at(a, b, s)] < 0 && !dimmed.has(at(a, b, s));
          })
          .map((h) => edgeAt(...edgeTowards(x, z, h), s))
      ).filter((k) => !joined.has(k));
      if (ways.length) joined.add(ways[Math.floor(shade() * ways.length)]);
    }

    const guards = new Map<string, EdgeKind>();
    for (const axis of ["x", "z"] as const) {
      const [lines, cellsAlong] = axis === "x" ? [nx, nz] : [nz, nx];
      for (let line = 0; line <= lines; line++) for (let along = 0; along < cellsAlong; along++) {
        const before: [number, number] = axis === "x" ? [line - 1, along] : [along, line - 1];
        const after: [number, number] = axis === "x" ? [line, along] : [along, line];
        const k = edgeAt(axis, line, along, s);
        const wall = (): EdgeKind =>
          random() < config.doorFrequency ? "door"
            : config.halfHeightPartitions && random() < config.halfHeightFrequency ? "half" : "full";
        if (line === 0 || line === lines) {
          const [x, z] = line === 0 ? after : before;
          edges[k] = isFloor(x, z, s) && random() < config.doorFrequency ? "door" : "full";
          continue;
        }
        const [a, b] = [cells[at(...before, s)], cells[at(...after, s)]];
        if (a === FLOOR && b === FLOOR) {
          const [i, j] = [at(...before, s), at(...after, s)];
          const kept = shutters(i, j);
          const airy = cells[at(...before, s + 1)] === VOID && cells[at(...after, s + 1)] === VOID;
          const roll = random();
          // A hole in a very short wall would be a slot; leave the wall out instead
          const arch = (): EdgeKind => (warp.length(axis, line, along) < 2.6 ? "open" : "arch");
          if (mouths.has(k) || airy) edges[k] = "open";
          else if (kept === 0) edges[k] = joined.has(k) || roll < 0.75 + 0.25 * openness ? "open" : roll > 0.95 ? "full" : "half";
          else if (kept >= 2) edges[k] = joined.has(k) ? arch() : roll < config.doorFrequency ? "door" : "full";
          else if (joined.has(k)) edges[k] = roll < 0.35 ? "open" : arch();
          else edges[k] = roll < openness * 0.45 ? arch() : wall();
        } else if (a >= RAMP || b >= RAMP) {
          // Settled below, once per flight
          edges[k] = "full";
        } else if (a !== b) {
          // A drop. Each side of a hole is finished one way all along.
          const [cell, side] = a === VOID ? [before, 1] : [after, -1];
          const hole = holes[at(...cell, s)];
          const key = `${hole},${axis},${side},${line}`;
          let guard = guards.get(key);
          if (!guard) {
            const roll = random();
            guard = roll < (layers.wallFrequency ?? 0.2) ? "full" : roll < (layers.wallFrequency ?? 0.2) + 0.25 ? "half" : "rail";
            guards.set(key, guard);
          }
          if (hallRegions.has(regions[at(...(a === VOID ? after : before), s)])) guard = "full";
          const missing = guard !== "full" && shafts.has(hole) && random() < (layers.gapFrequency ?? 0.15);
          edges[k] = missing ? "open" : guard;
        }
      }
    }
  }

  for (const run of runs) {
    const { storey: s, heading, cells: path } = run;
    const sides = ([0, 1, 2, 3] as Heading[]).filter((h) => h >> 1 !== heading >> 1);
    path.forEach(([x, z], i) => {
      const down = edgeAt(...edgeTowards(x, z, opposite(heading)), s);
      const up = edgeTowards(x, z, heading);
      edges[down] = "open";
      if (i < path.length - 1) edges[edgeAt(...up, s)] = "open";
      else {
        edges[edgeAt(...up, s)] = "full";
        edges[edgeAt(...up, s + 1)] = "open";
      }
    });
    for (const side of sides) {
      const clearSide = path.every(([x, z]) => {
        const [tx, tz] = [x + HEADINGS[side][0], z + HEADINGS[side][1]];
        return inside(tx, tz) && cells[at(tx, tz, s)] < RAMP;
      });
      const kind: EdgeKind = clearSide && random() < 0.65 ? "stringer" : "full";
      for (const [x, z] of path) edges[edgeAt(...edgeTowards(x, z, side), s)] = kind;
    }
  }

  for (const { storey: s, heading, cells: path } of crawls) {
    path.forEach(([x, z], i) => {
      for (const h of [0, 1, 2, 3] as Heading[]) {
        const open = h === opposite(heading) || (h === heading && i === 0);
        edges[edgeAt(...edgeTowards(x, z, h), s)] = open ? "open" : "full";
      }
    });
  }

  const cell = (x: number, z: number, s: number) => (inside(x, z) ? cells[at(x, z, s)] : FLOOR);
  const edge = (axis: Axis, line: number, along: number, s: number): EdgeKind => {
    const [lines, cellsAlong] = axis === "x" ? [nx, nz] : [nz, nx];
    return line < 0 || along < 0 || line > lines || along >= cellsAlong ? "open" : edges[edgeAt(axis, line, along, s)];
  };

  const dark = (x: number, z: number, s: number) => inside(x, z) && (gloom[at(x, z, s)] >= 0 || dimmed.has(at(x, z, s)));

  // --- Where you come in: at the edge of a pit, looking across it
  const views: Array<Stack["start"]> = [];
  const anywhere: Array<Stack["start"]> = [];
  for (const s of allStoreys) for (let x = 0; x < nx; x++) for (let z = 0; z < nz; z++) {
    if (!isFloor(x, z, s) || dark(x, z, s) || hallRegions.has(regions[at(x, z, s)])) continue;
    for (const h of [0, 1, 2, 3] as Heading[]) {
      const [tx, tz] = [x + HEADINGS[h][0], z + HEADINGS[h][1]];
      const place = { x, z, storey: s, heading: h };
      anywhere.push(place);
      if (inside(tx, tz) && shafts.has(holes[at(tx, tz, s)]) && edge(...edgeTowards(x, z, h), s) === "rail") views.push(place);
    }
  }
  const start = pick(views.length ? views : anywhere);

  // --- Diagonals: where two solid walls meet, some corners are cut off
  const slant = makeSeededRandom(seed ^ 0xd1a6);
  for (const s of allStoreys) for (let x = 0; x < nx; x++) for (let z = 0; z < nz; z++) {
    const [turn, roll] = [Math.floor(slant() * 4), slant()];
    const i = at(x, z, s);
    if (!isFloor(x, z, s) || landings.has(i) || cells[at(x, z, s + 1)] === VOID || hallRegions.has(regions[i])) continue;
    if (x === start.x && z === start.z && s === start.storey) continue;
    const space = Math.min(...warp.size(x, z));
    if (space < 2.8) continue;
    if (roll > (angular.has(regions[i]) ? 1 : 0.55) * Math.min(1, crooked * 1.5)) continue;
    for (let n = 0; n < 4; n++) {
      const code = 1 + ((turn + n) & 3);
      const [sx, sz] = CORNERS[code];
      const [across, down] = [edgeTowards(x, z, sx > 0 ? 0 : 1), edgeTowards(x, z, sz > 0 ? 2 : 3)];
      if (edge(...across, s) !== "full" || edge(...down, s) !== "full") continue;
      corners[i] = code;
      break;
    }
  }
  /** Whether a diagonal hides the wall on this side of a cell. */
  const hidden = (x: number, z: number, h: Heading, s: number) => {
    const [sx, sz] = CORNERS[corners[at(x, z, s)]];
    return (HEADINGS[h][0] !== 0 && HEADINGS[h][0] === sx) || (HEADINGS[h][1] !== 0 && HEADINGS[h][1] === sz);
  };
  const arch = (axis: Axis, line: number, along: number, s: number) => {
    const pick = Math.sin(line * 12.9898 + along * 78.233 + mod(s, storeys) * 37.719 + (axis === "x" ? 4.1 : 0)) * 43758.5453;
    return { centre: ARCH_CENTRES[Math.floor((pick - Math.floor(pick)) * 3)], half: ARCH_HALF };
  };
  const ceiling = (x: number, z: number, s: number) =>
    !inside(x, z) ? clear : cells[at(x, z, s + 1)] === VOID ? Infinity : clear - (lowered[at(x, z, s)] ? CEILING_DROP : 0);

  // --- Furniture, on its own stream so it never disturbs the plan
  const pieces: Piece[] = [];
  const furnish = makeSeededRandom(seed ^ 0xf0a);
  const catalogue: Array<[PieceKind, number]> = [
    ["sofa", 5], ["television", 4], ["recliner", 3], ["torchiere", 4], ["bookcase", 3],
    ["plant", 3], ["desk", 2], ["dining", 2], ["cartons", 2], ["chair", 2],
  ];
  const weight = catalogue.reduce((sum, [, w]) => sum + w, 0);
  for (const s of allStoreys) for (let x = 0; x < nx; x++) for (let z = 0; z < nz; z++) {
    const roll = furnish();
    let choice = furnish() * weight;
    const turn = Math.floor(furnish() * 4);
    const variation = furnish();
    const i = at(x, z, s);
    const cornered = corners[i] > 0;
    // The rooms at the ends of hallways always have something waiting in them
    const chance = layers.furniture ?? 0.3;
    if (roll >= (cornered && angular.has(regions[i]) ? Math.max(chance, 0.6) : chance)) continue;
    if (!isFloor(x, z, s) || landings.has(i) || hallRegions.has(regions[i])) continue;
    if (x === start.x && z === start.z && s === start.storey) continue;
    if (cornered) {
      if (Math.min(...warp.size(x, z)) < 3.5) continue;
      const kinds: PieceKind[] = ["chair", "television", "plant", "chair", "torchiere"];
      pieces.push({
        kind: kinds[Math.floor((choice / weight) * kinds.length)], storey: s, x, z, heading: 0,
        offset: 0, diagonal: true, roll: variation, dark: dark(x, z, s),
      });
      continue;
    }
    const wanted = catalogue.find(([, w]) => (choice -= w) < 0)?.[0] ?? "chair";
    // If that doesn't fit, something smaller
    const spare = Math.floor(variation * 997) % SMALLER.length;
    place: for (const kind of [wanted, ...SMALLER.slice(spare), ...SMALLER.slice(0, spare)]) for (let k = 0; k < 4; k++) {
      const heading = ((turn + k) & 3) as Heading;
      if (edge(...edgeTowards(x, z, opposite(heading)), s) !== "full" || hidden(x, z, opposite(heading), s)) continue;
      const offset = fit(kind, x, z, s, heading, variation < 0.5 ? -1 : 1);
      if (offset === null) continue;
      pieces.push({ kind, storey: s, x, z, heading, offset, diagonal: false, roll: variation, dark: dark(x, z, s) });
      break place;
    }
  }

  /**
   * Where along its wall a piece can stand and leave a way past it to every
   * other side of the cell, or null.
   */
  function fit(kind: PieceKind, x: number, z: number, s: number, heading: Heading, side: 1 | -1): number | null {
    const [half, depth] = FOOTPRINTS[kind];
    const [axis, line, along] = edgeTowards(x, z, opposite(heading));
    const [fx, fz] = HEADINGS[heading];
    const placement = warp.against(
      (x + 0.5 - fx * 0.5) * cellSize + fx * 0.1, (z + 0.5 - fz * 0.5) * cellSize + fz * 0.1, [fx, fz]
    );
    const way = 1.1; // wide enough for shoulders, with a wall on the other side
    const slack = warp.length(axis, line, along) / 2 - half - 0.45;
    // Slim things go to one side, everything else in the middle
    for (const offset of half < 0.3 ? [side * slack, -side * slack] : [0]) {
      // Rooms lean, so measure from where its corners really end up to each wall
      const spots = [-half, half].flatMap((a) => [0.05, depth].map((d) => warp.plan(...placement.point(offset + a, d))));
      const margin = (h: Heading) => {
        const [dx, dz] = HEADINGS[h];
        const wall = ((dx ? x : z) + (h & 1 ? 0 : 1)) * cellSize;
        return Math.min(...spots.map(([px, pz]) =>
          (wall - (dx ? px : pz)) * (dx + dz) * warp.outward(dx ? "x" : "z", px, pz)));
      };
      const front = margin(heading);
      const flanks = ([0, 1, 2, 3] as Heading[]).filter((h) => h >> 1 !== heading >> 1);
      if (slack > -0.3 && front > way && flanks.every((h) =>
        margin(h) > (passable(edge(...edgeTowards(x, z, h), s)) && front < 2.2 ? way : 0.2)
      )) return offset;
    }
    return null;
  }

  // --- Ceiling lights on a grid that slips by a cell from storey to storey
  const fixtures: StackFixture[] = [];
  const health = makeSeededRandom(seed ^ 0x1a47);
  const stride = Math.max(1, Math.round(config.lightSpacing));
  const style = config.lightStyle ?? "flush-mount";
  const kind = style === "fluorescent" || style === "ceiling-pendant" ? style : "ceiling-sconce";
  const hang = (x: number, z: number, s: number, failing: number) => {
    const roll = health();
    const channel: FixtureState = health() < 0.5 ? "flicker-a" : "flicker-b";
    if (style === "none" || !Number.isFinite(ceiling(x, z, s)) || cell(x, z, s) === VOID) return;
    const dead = dark(x, z, s) ? 1 : failing;
    const state = roll < dead ? "dead" : roll < dead + (config.flickerFrequency ?? 0.08) ? channel : "steady";
    // Out from under a diagonal wall
    const [sx, sz] = isFloor(x, z, s) ? CORNERS[corners[at(x, z, s)]] : [0, 0];
    fixtures.push({
      storey: s,
      fixture: {
        kind, state, cell: { x, z },
        position: {
          x: (x + 0.5 - sx * 0.2) * cellSize, y: s * (clear + SLAB) + ceiling(x, z, s) - 0.16, z: (z + 0.5 - sz * 0.2) * cellSize,
        },
      },
    });
  };
  const dying = config.deadLightFrequency ?? 0;
  const lamps = makeSeededRandom(seed ^ 0x11f7);
  for (const s of allStoreys) {
    const rooms = new Map<number, Array<[number, number]>>();
    for (let x = 0; x < nx; x++) for (let z = 0; z < nz; z++) {
      const region = regions[at(x, z, s)];
      if (hallRegions.has(region) && isFloor(x, z, s)) continue;
      if (region >= 0 && isFloor(x, z, s)) rooms.set(region, [...(rooms.get(region) ?? []), [x, z]]);
      else if ((x + s) % stride === 0 && (z + (s >> 1)) % stride === 0) hang(x, z, s, dying);
    }
    // Rooms get as many as they need, wherever that is
    for (const room of rooms.values()) {
      const count = Math.max(1, Math.round(room.length / (stride * stride)));
      const chosen: Array<[number, number]> = [];
      const gap = ([x, z]: [number, number]) => Math.min(9, ...chosen.map(([a, b]) => Math.hypot(a - x, b - z)));
      for (let i = 0; i < count; i++) {
        const order = room.map((c) => ({ c, d: gap(c) + lamps() * 0.5 })).sort((p, q) => q.d - p.d);
        if (gap(order[0].c) < 1) break;
        chosen.push(order[0].c);
        hang(...order[0].c, s, dying);
      }
    }
    // Hallways are lit at the ends. In between, only if somebody bothered.
    for (const hall of halls.filter((h) => h.storey === s)) {
      const last = hall.cells.length - 1;
      hall.cells.forEach((c, k) => {
        if (k === 0 || k === last) hang(...c, s, 0);
        else if (hall.dim ? k === last >> 1 : k % 3 === 0 && k < last - 1) hang(...c, s, dying);
      });
    }
  }

  return {
    nx, nz, storeys, cellSize, clear, slab: SLAB, rise: clear + SLAB, runs, crawls, pieces, fixtures, start,
    cell, edge, dark, arch, corner: (x, z, s) => (inside(x, z) ? corners[at(x, z, s)] : 0), ceiling, warp,
  };
}
