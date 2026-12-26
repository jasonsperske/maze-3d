import { type LevelConfig } from "../types/LevelConfig";
import { type MazeCell } from "./mazeGenerator";
import { type Chambers, type Room } from "./chambers";
import { makeSeededRandom } from "./seededRandom";
import { TUNNEL, tunnelCode } from "./tunnels";

const SIDES = ["north", "south", "east", "west"] as const;
type Side = (typeof SIDES)[number];
const STEP: Record<Side, readonly [number, number]> = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
const OPPOSITE: Record<Side, Side> = { north: "south", south: "north", east: "west", west: "east" };
/** Headroom it takes to get through a gap. */
const HEADROOM = 1.9;

/** Which walls have to have a door, and which can't, keyed "x,z,side". */
export interface DoorRules {
  always: Set<string>;
  never: Set<string>;
}

export interface Relief {
  /** Floor and ceiling heights by cell, `x * depth + z`. The lowest floor is 0. */
  floors: Float32Array;
  ceilings: Float32Array;
  tunnels: Uint8Array;
  /** 1 in the cells of caverns. */
  hollow: Uint8Array;
  caverns: Room[];
  /** Tunnel cells with water on the floor. */
  flooded: Set<number>;
  /** Edges with the mouth of a tunnel in them, keyed like wall segments. */
  mouths: Set<string>;
  doors: DoorRules;
  /** Can you get from one cell into the one beside it? Falling counts. */
  passable(x: number, z: number, side: Side): boolean;
  /** Could you, if there weren't a wall there? */
  fits(x: number, z: number, side: Side): boolean;
}

/** Smooth 0-1 noise over the grid, about `period` cells from one blob to the next. */
export function blobs(seed: number, period: number): (x: number, z: number) => number {
  const random = makeSeededRandom(seed);
  const size = 16;
  const lattice = Array.from({ length: size * size }, () => random());
  const at = (i: number, j: number) => lattice[(((j % size) + size) % size) * size + (((i % size) + size) % size)];
  const smooth = (t: number) => t * t * (3 - 2 * t);
  return (x, z) => {
    const [u, v] = [x / period, z / period];
    const [i, j] = [Math.floor(u), Math.floor(v)];
    const [a, b] = [smooth(u - i), smooth(v - j)];
    return (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b;
  };
}

/** Which cells have lost their lights. Whole neighbourhoods go at once. */
export function darkness(seed: number, amount: number, width: number, depth: number): (x: number, z: number) => boolean {
  if (amount <= 0) return () => false;
  const noise = blobs(seed, 4.5);
  const sorted: number[] = [];
  for (let x = 0; x < width; x++) for (let z = 0; z < depth; z++) sorted.push(noise(x, z));
  sorted.sort((a, b) => a - b);
  const threshold = sorted[Math.min(sorted.length - 1, Math.floor(amount * sorted.length))];
  return (x, z) => noise(x, z) < threshold;
}

/**
 * Drop parts of the maze to lower tiers and bore tunnels through it. There is no
 * way back up: every edge between tiers is a fall. Everywhere can be reached from
 * the start, and `guaranteeDoors` sees to it that there's a door wherever you
 * can't leave. Mutates the grid.
 */
export function carveRelief(
  grid: MazeCell[][], seed: number, config: LevelConfig, wallHeight: number,
  chambers: Chambers | undefined, start: { x: number; z: number }
): Relief {
  const random = makeSeededRandom(seed);
  const [nx, nz] = [grid.length, grid[0].length];
  const cells = nx * nz;
  const id = (x: number, z: number) => x * nz + z;
  const inside = (x: number, z: number) => x >= 0 && z >= 0 && x < nx && z < nz;
  const { count: tiers = 1, drop = 4.5, coverage = 0.6, overlooks = 0.35 } = config.tiers ?? {};

  // --- Floors
  const tier = new Uint8Array(cells);
  const noise = blobs(seed ^ 0x7e11, 6);
  // Raggedly downhill from the start, so that each tier is mostly in one piece
  const depths = Array.from({ length: cells }, (_, k) => {
    const [x, z] = [Math.floor(k / nz), k % nz];
    return noise(x, z) * 0.9 + Math.hypot(x - start.x, z - start.z) / Math.max(nx, nz);
  });
  const order = depths.map((_, k) => k).sort((a, b) => depths[b] - depths[a]);
  order.forEach((k, rank) => {
    const depth = 1 - rank / (cells * coverage);
    if (depth > 0) tier[k] = Math.min(tiers - 1, Math.floor(depth * (tiers - 1)) + (tiers > 1 ? 1 : 0));
  });
  for (let x = start.x - 1; x <= start.x + 1; x++) {
    for (let z = start.z - 1; z <= start.z + 1; z++) if (inside(x, z)) tier[id(x, z)] = 0;
  }
  const rooms = chambers?.rooms ?? [];
  const roomOf = new Int16Array(cells).fill(-1);
  const hollow = new Uint8Array(cells);
  const grandest = rooms.findIndex((r) => !r.cavern);
  rooms.forEach(({ x, z, w, d, cavern }, r) => {
    // A hall is all on one level: whichever most of it was going to be
    const heights: number[] = [];
    for (let i = x; i < x + w; i++) for (let j = z; j < z + d; j++) heights.push(tier[id(i, j)]);
    heights.sort((a, b) => a - b);
    let lowest = heights[heights.length >> 1];
    // These are what everything else is there to look down on
    if (cavern || r === grandest) lowest = tiers - 1;
    if (start.x >= x && start.x < x + w && start.z >= z && start.z < z + d) lowest = 0;
    for (let i = x; i < x + w; i++) {
      for (let j = z; j < z + d; j++) {
        tier[id(i, j)] = lowest;
        roomOf[id(i, j)] = r;
        if (cavern) hollow[id(i, j)] = 1;
      }
    }
  });

  const floors = new Float32Array(cells);
  const ceilings = new Float32Array(cells);
  /** Tiers above that a low ceiling has been taken away for. */
  const open = new Float32Array(cells);
  const settle = () => {
    for (let k = 0; k < cells; k++) {
      floors[k] = (tiers - 1 - tier[k]) * drop;
      const [x, z] = [Math.floor(k / nz), k % nz];
      // Sunken halls are open all the way up, so that every tier above can look down into them
      const hall = roomOf[k] >= 0 ? Math.max(chambers!.ceilings.get(`${x},${z}`)!, tier[k] > 0 ? tier[k] * drop + wallHeight : 0) : wallHeight;
      ceilings[k] = Math.max(floors[k] + hall, open[k]);
    }
  };
  settle();

  const tunnels = new Uint8Array(cells);
  const fits = (x: number, z: number, side: Side) => {
    const [i, j] = [x + STEP[side][0], z + STEP[side][1]];
    if (!inside(i, j)) return false;
    const [a, b] = [id(x, z), id(i, j)];
    return floors[b] <= floors[a] && ceilings[b] >= floors[a] + HEADROOM;
  };
  const passable = (x: number, z: number, side: Side) => !grid[x][z].walls[side] && fits(x, z, side);
  const setWall = (x: number, z: number, side: Side, wall: boolean) => {
    grid[x][z].walls[side] = wall;
    const [i, j] = [x + STEP[side][0], z + STEP[side][1]];
    if (inside(i, j)) grid[i][j].walls[OPPOSITE[side]] = wall;
  };
  const reach = (from: number) => {
    const seen = new Uint8Array(cells);
    seen[from] = 1;
    const queue = [from];
    for (let k = queue.pop(); k !== undefined; k = queue.pop()) {
      const [x, z] = [Math.floor(k / nz), k % nz];
      for (const side of SIDES) {
        const next = k + STEP[side][0] * nz + STEP[side][1];
        if (passable(x, z, side) && !seen[next]) {
          seen[next] = 1;
          queue.push(next);
        }
      }
    }
    return seen;
  };

  if (tiers > 1) {
    // Take the ceiling away beside some of the ledges
    for (let x = 0; x < nx; x++) {
      for (let z = 0; z < nz; z++) {
        for (const side of SIDES) {
          const [i, j] = [x + STEP[side][0], z + STEP[side][1]];
          if (!inside(i, j) || floors[id(i, j)] >= floors[id(x, z)] || roomOf[id(i, j)] >= 0) continue;
          if (random() < overlooks) open[id(i, j)] = Math.max(open[id(i, j)], ceilings[id(x, z)]);
        }
      }
    }
    settle();
    // Then whatever still can't be reached is either broken into or let down
    const home = id(start.x, start.z);
    for (let round = 0; round < cells; round++) {
      const seen = reach(home);
      const edges: Array<{ x: number; z: number; side: Side; down: boolean; level: boolean }> = [];
      for (let k = 0; k < cells; k++) {
        if (!seen[k]) continue;
        const [x, z] = [Math.floor(k / nz), k % nz];
        for (const side of SIDES) {
          const [i, j] = [x + STEP[side][0], z + STEP[side][1]];
          if (inside(i, j) && !seen[id(i, j)]) edges.push({ x, z, side, down: floors[id(i, j)] <= floors[k], level: floors[id(i, j)] === floors[k] });
        }
      }
      if (!edges.length) break;
      const { x, z, side, down } = edges.find((e) => e.level) ?? edges.find((e) => e.down) ?? edges[Math.floor(random() * edges.length)];
      const [i, j] = [x + STEP[side][0], z + STEP[side][1]];
      const [a, b] = [id(x, z), id(i, j)];
      setWall(x, z, side, false);
      if (down) open[b] = Math.max(open[b], floors[a] + wallHeight);
      else {
        // Everything stranded up there at that height comes down together
        const stranded = tier[b];
        const queue = [b];
        tier[b] = tier[a];
        for (let k = queue.pop(); k !== undefined; k = queue.pop()) {
          for (const s of SIDES) {
            const [p, q] = [Math.floor(k / nz) + STEP[s][0], (k % nz) + STEP[s][1]];
            if (!inside(p, q) || seen[id(p, q)] || tier[id(p, q)] !== stranded) continue;
            if (grid[p][q].walls[OPPOSITE[s]] && roomOf[id(p, q)] !== roomOf[k]) continue;
            tier[id(p, q)] = tier[a];
            queue.push(id(p, q));
          }
        }
      }
      settle();
    }
  }

  // --- Tunnels
  const flooded = new Set<number>();
  const mouths = new Set<string>();
  const doors: DoorRules = { always: new Set(), never: new Set() };
  const { count = 0, length = [6, 14], floodFrequency = 0.35 } = config.tunnels ?? {};
  const [shortest, longest] = length;
  const free = (x: number, z: number) =>
    inside(x, z) && !tunnels[id(x, z)] && roomOf[id(x, z)] < 0
    && Math.max(Math.abs(x - start.x), Math.abs(z - start.z)) > 1;

  const bore = (): boolean => {
    const [x0, z0] = [Math.floor(random() * nx), Math.floor(random() * nz)];
    if (tunnels[id(x0, z0)]) return false;
    const level = floors[id(x0, z0)];
    const goal = shortest + Math.floor(random() * (longest - shortest + 1));
    const path: Array<[number, number]> = [[x0, z0]];
    const heading: Side[] = [];
    const used = new Set([id(x0, z0)]);
    for (let last = false; !last; ) {
      const [x, z] = path[path.length - 1];
      // Long enough already, and there's a drop beside it: come out there
      const ledge = path.length > shortest && SIDES.some((side) => {
        const [i, j] = [x + STEP[side][0], z + STEP[side][1]];
        return inside(i, j) && !tunnels[id(i, j)] && floors[id(i, j)] < level && ceilings[id(i, j)] >= level + TUNNEL.height + 0.2;
      });
      last = ledge || path.length === goal + 1;
      const options = SIDES.filter((side) => {
        const [i, j] = [x + STEP[side][0], z + STEP[side][1]];
        if (!inside(i, j) || used.has(id(i, j)) || tunnels[id(i, j)]) return false;
        // It has to come out somewhere, which can be halfway up a wall
        if (last) return floors[id(i, j)] <= level && ceilings[id(i, j)] >= level + TUNNEL.height + 0.2;
        return free(i, j) && floors[id(i, j)] === level;
      });
      if (!options.length) return false;
      const falls = last ? options.filter((side) => floors[id(x + STEP[side][0], z + STEP[side][1])] < level) : [];
      const turns = options.filter((side) => side !== heading[heading.length - 1]);
      const from = falls.length ? falls : turns.length && random() < 0.72 ? turns : options;
      const side = from[Math.floor(random() * from.length)];
      heading.push(side);
      path.push([x + STEP[side][0], z + STEP[side][1]]);
      used.add(id(...path[path.length - 1]));
    }

    const bored = path.slice(1, -1);
    const before = bored.map(([x, z]) => SIDES.map((side) => grid[x][z].walls[side]));
    const floorsBefore = bored.map(([x, z]) => ceilings[id(x, z)]);
    for (const [x, z] of bored) for (const side of SIDES) setWall(x, z, side, true);
    path.slice(0, -1).forEach(([x, z], i) => setWall(x, z, heading[i], false));
    bored.forEach(([x, z], i) => {
      const [a, b] = [STEP[OPPOSITE[heading[i]]], STEP[heading[i + 1]]];
      tunnels[id(x, z)] = tunnelCode(a, b);
      ceilings[id(x, z)] = level + TUNNEL.height;
    });
    const seen = reach(id(start.x, start.z));
    if (seen.includes(0)) {
      // It cut something off: put it all back
      bored.forEach(([x, z], i) => {
        tunnels[id(x, z)] = 0;
        ceilings[id(x, z)] = floorsBefore[i];
      });
      for (let i = bored.length - 1; i >= 0; i--) SIDES.forEach((side, s) => setWall(...bored[i], side, before[i][s]));
      return false;
    }
    path.slice(0, -1).forEach(([x, z], i) => {
      const [dx, dz] = STEP[heading[i]];
      mouths.add(dx ? `x${Math.max(x, x + dx)},${z}` : `z${Math.max(z, z + dz)},${x}`);
    });
    if (random() < floodFrequency) for (const [x, z] of bored) flooded.add(id(x, z));
    return true;
  };
  for (let i = 0; i < count; i++) for (let attempt = 0; attempt < 80; attempt++) if (bore()) break;

  // No doors where both sides of the wall are out of sight
  for (let k = 0; k < cells; k++) {
    if (!tunnels[k]) continue;
    const [x, z] = [Math.floor(k / nz), k % nz];
    for (const side of SIDES) {
      const [i, j] = [x + STEP[side][0], z + STEP[side][1]];
      if (inside(i, j) && !tunnels[id(i, j)]) continue;
      doors.never.add(`${x},${z},${side}`);
      if (inside(i, j)) doors.never.add(`${i},${j},${OPPOSITE[side]}`);
    }
  }
  return { floors, ceilings, tunnels, hollow, caverns: rooms.filter((r) => r.cavern), flooded, mouths, doors, passable, fits: (x, z, side) => fits(x, z, side) };
}

/**
 * Put a door in every part of the maze that there's no other way out of. Run it
 * once nothing else is going to open or close.
 */
export function guaranteeDoors(grid: MazeCell[][], relief: Relief, seed: number, arches?: Set<string>) {
  const random = makeSeededRandom(seed);
  const [nx, nz] = [grid.length, grid[0].length];
  const { floors, tunnels, doors } = relief;
  const seen = new Uint8Array(nx * nz);
  for (let first = 0; first < nx * nz; first++) {
    if (seen[first]) continue;
    seen[first] = 1;
    const queue = [first];
    let ways = 0;
    const places: string[] = [];
    const ledges: Array<{ x: number; z: number; side: Side }> = [];
    for (let k = queue.pop(); k !== undefined; k = queue.pop()) {
      const [x, z] = [Math.floor(k / nz), k % nz];
      for (const side of SIDES) {
        const next = k + STEP[side][0] * nz + STEP[side][1];
        if (grid[x][z].walls[side]) {
          if (!tunnels[k]) places.push(`${x},${z},${side}`);
        } else if (relief.passable(x, z, side)) {
          if (floors[next] < floors[k]) ways++;
          else if (!seen[next]) {
            seen[next] = 1;
            queue.push(next);
          }
        } else if (!tunnels[k] && !tunnels[next]) {
          const [i, j] = [x + STEP[side][0], z + STEP[side][1]];
          const edge = i !== x ? `x${Math.max(x, i)},${z}` : `z${Math.max(z, j)},${x}`;
          if (!arches?.has(edge)) ledges.push({ x, z, side });
        }
      }
    }
    if (ways === 0 && !places.length && ledges.length > 1) {
      // A pit with ledges all round and nowhere to hang a door. Wall up one side:
      // it can still be fallen into from the others.
      const { x, z, side } = ledges[Math.floor(random() * ledges.length)];
      grid[x][z].walls[side] = grid[x + STEP[side][0]][z + STEP[side][1]].walls[OPPOSITE[side]] = true;
      places.push(`${x},${z},${side}`);
    }
    if (ways === 0 && places.length) doors.always.add(places[Math.floor(random() * places.length)]);
  }
}
