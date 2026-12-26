import { type MazeCell } from "./mazeGenerator";
import { type RestlessConfig } from "../types/LevelConfig";
import { makeSeededRandom } from "./seededRandom";

/** An edge of the grid where a partition may or may not be standing. */
export interface Site {
  axis: "x" | "z";
  line: number;
  along: number;
  up: boolean;
}

export interface Restless {
  sites: Site[];
  /** Seconds between one move and the next. */
  every: number;
  siteAt(axis: "x" | "z", line: number, along: number): Site | undefined;
  /**
   * Take a few partitions down and put as many up, all of them somewhere that
   * isn't being looked at. Returns whether anything moved.
   */
  shuffle(eye: Point, facing: Point, random?: () => number): boolean;
}

interface Point {
  x: number;
  z: number;
}

/** Nothing moves closer to the player than this, in metres. */
const NEAR = 3;
/** One in this many of the partitions moves at a time. */
const MOVERS = 50;
/** Cosine of how far off the middle of the view still counts as looking at it. */
const SEEN = Math.cos((80 * Math.PI) / 180);

/**
 * Loosen some of the walls of a finished grid. They come out of it, and stand on
 * their own from then on. Mutates the grid.
 */
export function loosenWalls(grid: MazeCell[][], seed: number, config: RestlessConfig, cellSize: number): Restless {
  const random = makeSeededRandom(seed);
  const [nx, nz] = [grid.length, grid[0].length];
  const sites: Site[] = [];
  for (let x = 0; x < nx; x++) {
    for (let z = 0; z < nz; z++) {
      const { walls } = grid[x][z];
      if (x < nx - 1 && random() < config.share) {
        sites.push({ axis: "x", line: x + 1, along: z, up: walls.east });
        walls.east = grid[x + 1][z].walls.west = false;
      }
      if (z < nz - 1 && random() < config.share) {
        sites.push({ axis: "z", line: z + 1, along: x, up: walls.south });
        walls.south = grid[x][z + 1].walls.north = false;
      }
    }
  }
  const key = (axis: string, line: number, along: number) => `${axis}${line},${along}`;
  const index = new Map(sites.map((s) => [key(s.axis, s.line, s.along), s]));
  const siteAt = (axis: "x" | "z", line: number, along: number) => index.get(key(axis, line, along));

  /** Can you still get everywhere? */
  const connected = (): boolean => {
    const seen = new Uint8Array(nx * nz);
    const queue = [0];
    seen[0] = 1;
    let count = 1;
    const visit = (x: number, z: number) => {
      if (seen[x * nz + z]) return;
      seen[x * nz + z] = 1;
      count++;
      queue.push(x * nz + z);
    };
    for (let k = queue.pop(); k !== undefined; k = queue.pop()) {
      const [x, z] = [Math.floor(k / nz), k % nz];
      const { walls } = grid[x][z];
      if (!walls.west && x > 0 && !siteAt("x", x, z)?.up) visit(x - 1, z);
      if (!walls.east && x < nx - 1 && !siteAt("x", x + 1, z)?.up) visit(x + 1, z);
      if (!walls.north && z > 0 && !siteAt("z", z, x)?.up) visit(x, z - 1);
      if (!walls.south && z < nz - 1 && !siteAt("z", z + 1, x)?.up) visit(x, z + 1);
    }
    return count === nx * nz;
  };

  const unseen = ({ axis, line, along }: Site, eye: Point, facing: Point): boolean =>
    [0, 0.25, 0.5, 0.75, 1].every((t) => {
      const [across, s] = [line * cellSize, (along + t) * cellSize];
      const [dx, dz] = axis === "x" ? [across - eye.x, s - eye.z] : [s - eye.x, across - eye.z];
      const away = Math.hypot(dx, dz);
      return away > NEAR && (dx * facing.x + dz * facing.z) / away < SEEN;
    });

  const shuffle: Restless["shuffle"] = (eye, facing, roll = Math.random) => {
    const length = Math.hypot(facing.x, facing.z);
    // Looking straight up or down, there is no telling what is behind you
    if (length < 0.3) return false;
    const ahead = { x: facing.x / length, z: facing.z / length };
    const distance = ({ axis, line, along }: Site) => {
      const [a, b] = [line * cellSize, (along + 0.5) * cellSize];
      return axis === "x" ? Math.hypot(a - eye.x, b - eye.z) : Math.hypot(b - eye.x, a - eye.z);
    };
    // The nearest ones first, more or less: it's no good if nobody ever finds out
    const free = sites
      .filter((s) => unseen(s, eye, ahead))
      .map((site) => ({ site, order: distance(site) * (0.5 + roll()) }))
      .sort((a, b) => a.order - b.order)
      .map(({ site }) => site);
    const count = Math.ceil(sites.length / MOVERS);
    const down = free.filter((s) => s.up).slice(0, count);
    const gaps = free.filter((s) => !s.up).slice(0, count * 3);
    for (const site of down) site.up = false;
    let raised = 0;
    for (const site of gaps) {
      if (raised === down.length) break;
      site.up = true;
      if (connected()) raised++;
      else site.up = false;
    }
    return down.length > 0;
  };

  return { sites, every: config.every ?? 4, siteAt, shuffle };
}

/** Is a player this wide up against a partition that is standing? */
export function hitsPartition(restless: Restless, cellSize: number, x: number, z: number, buffer: number): boolean {
  for (const axis of ["x", "z"] as const) {
    const [across, s] = axis === "x" ? [x, z] : [z, x];
    const line = Math.round(across / cellSize);
    if (Math.abs(across - line * cellSize) >= buffer) continue;
    if (restless.siteAt(axis, line, Math.floor(s / cellSize))?.up) return true;
  }
  return false;
}
