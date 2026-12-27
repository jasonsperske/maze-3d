import { type PoolsConfig } from "../types/LevelConfig";
import { type MazeLayout } from "../render/mazeLayout";
import { ARCH } from "./arches";
import { type Room } from "./chambers";
import { makeSeededRandom } from "./seededRandom";
import { TUNNEL } from "./tunnels";

/** Basins are laid out on a finer grid than walls: this many squares to a cell. */
export const SQUARES = 8;
/** How far the water sits below the deck, in metres. */
export const WATER_DROP = 0.12;
/** Past this the player floats rather than stands. */
const FLOAT_DEPTH = 1.35;
/** Submerged steps: depth of the first, and how much each of the rest adds. */
const STEP = { first: 0.3, rise: 0.22, count: 5 };
/** Depth of a flooded stretch of floor. */
const FLOOD_DEPTH = 0.38;
/** How much likelier lamps are where the ceiling lights are dead, and where not. */
const LAMP_ODDS = { dark: 2.5, light: 0.4 };
/** How far from the water its light still plays on things, in squares. */
const GLOW_REACH = 6;

/** Bits of `edges`: the low four are corners standing in a pillar. */
const WALL_WEST = 16;
const WALL_NORTH = 32;
/** Set on the squares of a pool with lamps in it. Higher than all the others. */
export const LAMPS = 64;

export interface Ladder {
  /** Where it meets the edge of the pool. */
  x: number;
  z: number;
  /** Which way the water is. */
  dx: number;
  dz: number;
}

export interface WaterMap {
  nx: number;
  nz: number;
  /** Side of a square in metres. */
  square: number;
  /** Depth of the basin below the deck, 0 where it is dry. */
  depth: Float32Array;
  /** What stands in the water: pillars, and walls on a square's west and north sides. */
  edges: Uint8Array;
  /** 0-1, how close water is without going through a wall. */
  glow: Uint8Array;
  ladders: Ladder[];
  /** Depth of the basin at a point, 0 where it is dry. */
  depthAt(x: number, z: number): number;
  /** How far below the deck the player's feet are at a point. */
  sinkAt(x: number, z: number): number;
}

/** Sink basins into a finished layout. Doors and the start always stay dry. */
export function makePools(
  layout: MazeLayout, seed: number, config: PoolsConfig, rooms: Room[], start: { x: number; z: number },
  dark: (x: number, z: number) => boolean
): WaterMap {
  const random = makeSeededRandom(seed);
  const square = layout.cellSize / SQUARES;
  const nx = layout.nx * SQUARES;
  const nz = layout.nz * SQUARES;
  const depth = new Float32Array(nx * nz);
  const edges = new Uint8Array(nx * nz);
  const ladders: Ladder[] = [];
  const at = (i: number, j: number) => j * nx + i;
  const wet = (i: number, j: number) => i >= 0 && j >= 0 && i < nx && j < nz && depth[at(i, j)] > 0;

  const between = ([lo, hi]: [number, number]) => lo + random() * (hi - lo);

  /** One basin, inset from the cells it takes up. False if something is in the way. */
  const dig = ({ x, z, w, d, cavern }: Room, inset: number, deepest: number, stepped: boolean): boolean => {
    const [i0, j0] = [x * SQUARES + inset, z * SQUARES + inset];
    const [i1, j1] = [(x + w) * SQUARES - inset, (z + d) * SQUARES - inset];
    const floor = layout.floorAt(x, z);
    for (let i = x; i < x + w; i++) {
      for (let j = z; j < z + d; j++) if (layout.floorAt(i, j) !== floor || layout.tunnelAt(i, j)) return false;
    }
    // Leave a deck between one pool and the next
    for (let i = i0 - 2; i < i1 + 2; i++) for (let j = j0 - 2; j < j1 + 2; j++) if (wet(i, j)) return false;

    const odds = dark(x + (w >> 1), z + (d >> 1)) ? LAMP_ODDS.dark : LAMP_ODDS.light;
    const lamps = (random() < (config.lit ?? 0) * odds || cavern === true) && stepped;
    const allRound = random() < 0.35;
    const side = Math.floor(random() * 4);
    for (let i = i0; i < i1; i++) {
      for (let j = j0; j < j1; j++) {
        const from = [i - i0, i1 - 1 - i, j - j0, j1 - 1 - j];
        const step = allRound ? Math.min(...from) : from[side];
        const tread = stepped && step < STEP.count ? STEP.first + step * STEP.rise : Infinity;
        depth[at(i, j)] = Math.min(deepest, tread);
        if (lamps) edges[at(i, j)] = LAMPS;
      }
    }
    if (stepped && !allRound) {
      const [mi, mj] = [Math.round((i0 + i1) / 2) * square, Math.round((j0 + j1) / 2) * square];
      // Facing the steps, on the far side
      ladders.push([
        { x: i1 * square, z: mj, dx: -1, dz: 0 },
        { x: i0 * square, z: mj, dx: 1, dz: 0 },
        { x: mi, z: j1 * square, dx: 0, dz: -1 },
        { x: mi, z: j0 * square, dx: 0, dz: 1 },
      ][side]);
    }
    return true;
  };

  const deepest = () => (random() < (config.deepFrequency ?? 0.25) ? between(config.deepDepth ?? [4.5, 4.5]) : between(config.depth ?? [0.9, 1.3]));
  // Caverns and the first hall are the big ones, and get the deepest water there is
  const grandest = rooms.findIndex((r) => !r.cavern);
  rooms.forEach((room, i) => {
    const floor = (room.cavern || i === grandest) && config.deepFrequency !== 0 ? (config.deepDepth ?? [4.5, 4.5])[1] : deepest();
    dig(room, (room.cavern ? 5 : 3) + Math.floor(random() * 2), floor, true);
  });

  const [smallest, largest] = config.size ?? [2, 5];
  const span = () => smallest + Math.floor(random() * (largest - smallest + 1));
  const scatter = (count: number, place: (room: Room) => boolean) => {
    for (let i = 0; i < count; i++) {
      for (let attempt = 0; attempt < 24; attempt++) {
        const [w, d] = [Math.min(span(), layout.nx), Math.min(span(), layout.nz)];
        const x = Math.floor(random() * (layout.nx - w + 1));
        const z = Math.floor(random() * (layout.nz - d + 1));
        if (place({ x, z, w, d })) break;
      }
    }
  };
  scatter(config.count ?? 12, (room) => dig(room, 1 + Math.floor(random() * 2), deepest(), true));
  if (config.everywhere) depth.fill(FLOOD_DEPTH);
  else scatter(config.floods ?? 6, (room) => dig(room, besideLedge(layout, room) ? 1 : 0, FLOOD_DEPTH, false));
  for (const k of layout.relief?.flooded ?? []) {
    const [x, z] = [Math.floor(k / layout.nz) * SQUARES, (k % layout.nz) * SQUARES];
    for (let i = x; i < x + SQUARES; i++) for (let j = z; j < z + SQUARES; j++) depth[at(i, j)] = FLOOD_DEPTH;
  }

  const drain = (x0: number, z0: number, x1: number, z1: number) => {
    const clamp = (v: number, n: number) => Math.min(n, Math.max(0, Math.round(v / square)));
    for (let i = clamp(x0, nx); i < clamp(x1, nx); i++) {
      for (let j = clamp(z0, nz); j < clamp(z1, nz); j++) depth[at(i, j)] = 0;
    }
  };
  const half = layout.cellSize / 2;
  for (const { axis, position: { x, z } } of layout.doors) {
    const [rx, rz] = axis === "x" ? [1.5, half] : [half, 1.5];
    drain(x - rx, z - rz, x + rx, z + rz);
  }
  drain(start.x - half, start.z - half, start.x + half, start.z + half);

  for (const { axis, line, along, kind } of layout.segments) {
    // Between two cells of the same tunnel there's nothing but tunnel
    const inTunnel = axis === "x"
      ? layout.tunnelAt(line - 1, along) && layout.tunnelAt(line, along)
      : layout.tunnelAt(along, line - 1) && layout.tunnelAt(along, line);
    if (kind === "tunnel" && inTunnel) continue;
    for (let k = 0; k < SQUARES; k++) {
      const opening = kind === "arch" ? ARCH.radius : kind === "tunnel" ? TUNNEL.half : 0;
      if (Math.abs((k + 0.5) * square - half) < opening) continue;
      const [i, j] = axis === "x" ? [line * SQUARES, along * SQUARES + k] : [along * SQUARES + k, line * SQUARES];
      if (i < nx && j < nz) edges[at(i, j)] |= axis === "x" ? WALL_WEST : WALL_NORTH;
    }
  }
  for (const p of layout.pillars) {
    for (let k = 0; k < 4; k++) edges[at(Math.round(p.x / square) - (k & 1), Math.round(p.z / square) - (k >> 1))] |= 1 << k;
  }

  const depthAt = (x: number, z: number) => {
    const [i, j] = [Math.floor(x / square), Math.floor(z / square)];
    return wet(i, j) ? depth[at(i, j)] : 0;
  };
  // A ladder needs deck behind it, water in front, and no wall across either
  const usable = ladders.filter(({ x, z, dx, dz }) =>
    [-0.45, 0, 0.45].every((s) => {
      const [px, pz] = [x + dz * s, z + dx * s];
      const [i, j] = [Math.floor((px + 0.01) / square), Math.floor((pz + 0.01) / square)];
      return depthAt(px + dx * 0.25, pz + dz * 0.25) > 0.8
        && depthAt(px - dx * 0.25, pz - dz * 0.25) === 0
        && depthAt(px - dx * 0.75, pz - dz * 0.75) === 0
        && !(i < nx && j < nz && edges[at(i, j)] & ~LAMPS);
    })
  );

  return {
    nx, nz, square, depth, edges, ladders: usable,
    glow: spreadGlow(nx, nz, depth, edges, (k) => layout.floorAt(Math.floor((k % nx) / SQUARES), Math.floor(k / nx / SQUARES))),
    depthAt,
    sinkAt: (x, z) => Math.min(FLOAT_DEPTH, depthAt(x, z)),
  };
}

/** Is any floor around a rectangle of cells at another height? */
function besideLedge(layout: MazeLayout, { x, z, w, d }: Room): boolean {
  const floor = layout.floorAt(x, z);
  for (let i = x - 1; i <= x + w; i++) for (let j = z - 1; j <= z + d; j++) if (layout.floorAt(i, j) !== floor) return true;
  return false;
}

/** Walk outwards from the water, so that its light stays on its own side of a wall. */
function spreadGlow(nx: number, nz: number, depth: Float32Array, edges: Uint8Array, floor: (k: number) => number): Uint8Array {
  const glow = new Uint8Array(nx * nz);
  let ring: number[] = [];
  depth.forEach((d, k) => {
    if (d > 0) {
      glow[k] = 255;
      ring.push(k);
    }
  });
  for (let step = 1; step < GLOW_REACH; step++) {
    const next: number[] = [];
    const reach = (from: number, to: number, wall: number) => {
      if (glow[to] || edges[Math.max(from, to)] & wall || floor(from) !== floor(to)) return;
      glow[to] = 255 * (1 - step / GLOW_REACH);
      next.push(to);
    };
    for (const k of ring) {
      const i = k % nx;
      if (i > 0) reach(k, k - 1, WALL_WEST);
      if (i < nx - 1) reach(k, k + 1, WALL_WEST);
      if (k >= nx) reach(k, k - nx, WALL_NORTH);
      if (k < nx * (nz - 1)) reach(k, k + nx, WALL_NORTH);
    }
    ring = next;
  }
  return glow;
}
