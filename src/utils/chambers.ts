import { type MazeCell } from "./mazeGenerator";
import { type ChamberConfig } from "../types/LevelConfig";
import { type Pillar } from "./openPlan";
import { makeSeededRandom } from "./seededRandom";

/** Ceiling height per cell where it differs from the level's, keyed "x,z". */
export type CeilingMap = Map<string, number>;

/** A rectangle of cells. */
export interface Room {
  x: number;
  z: number;
  w: number;
  d: number;
  cavern?: boolean;
}

export interface Chambers {
  ceilings: CeilingMap;
  rooms: Room[];
  /** Cells that get no light fixtures, keyed "x,z". */
  unlit: Set<string>;
}

/**
 * Hollow out rooms whose ceilings are higher than the corridors around them.
 * Only ever removes walls, so the maze stays connected. Mutates the grid.
 * Rooms keep clear of each other, and of the cell `clear`, so list the ones that matter most first.
 */
export function carveChambers(grid: MazeCell[][], seed: number, chambers: ChamberConfig[], clear?: { x: number; z: number }): Chambers {
  const random = makeSeededRandom(seed);
  const width = grid.length;
  const depth = grid[0].length;
  const ceilings: CeilingMap = new Map();
  const rooms: Room[] = [];
  const unlit = new Set<string>();

  for (const { count, size, height, lit, cavern } of chambers) {
    const span = (limit: number) =>
      Math.min(limit, size[0] + Math.floor(random() * (size[1] - size[0] + 1)));
    for (let i = 0; i < count; i++) {
      for (let attempt = 0; attempt < (cavern ? 200 : 24); attempt++) {
        const w = span(width);
        const d = span(depth);
        const x0 = Math.floor(random() * (width - w + 1));
        const z0 = Math.floor(random() * (depth - d + 1));
        let free = !clear || clear.x < x0 - 1 || clear.x > x0 + w || clear.z < z0 - 1 || clear.z > z0 + d;
        for (let x = x0 - 1; x <= x0 + w && free; x++) {
          for (let z = z0 - 1; z <= z0 + d && free; z++) free = !ceilings.has(`${x},${z}`);
        }
        if (!free) continue;
        rooms.push({ x: x0, z: z0, w, d, cavern });

        for (let x = x0; x < x0 + w; x++) {
          for (let z = z0; z < z0 + d; z++) {
            ceilings.set(`${x},${z}`, height);
            if (!lit) unlit.add(`${x},${z}`);
            if (x < x0 + w - 1) {
              grid[x][z].walls.east = false;
              grid[x + 1][z].walls.west = false;
            }
            if (z < z0 + d - 1) {
              grid[x][z].walls.south = false;
              grid[x][z + 1].walls.north = false;
            }
          }
        }
        break;
      }
    }
  }
  return { ceilings, rooms, unlit };
}

/** A cavern is held up by a few big columns, not a forest of them. */
export function thinColumns(pillars: Pillar[], rooms: Room[], cellSize: number, seed: number): Pillar[] {
  const random = makeSeededRandom(seed);
  const caverns = rooms.filter((r) => r.cavern);
  return pillars.filter((p) => {
    const [x, z] = [p.x / cellSize, p.z / cellSize];
    const room = caverns.find((r) => x >= r.x && x <= r.x + r.w && z >= r.z && z <= r.z + r.d);
    if (!room) return true;
    const edge = Math.min(x - room.x, room.x + room.w - x, z - room.z, room.z + room.d - z);
    return random() < 0.2 && edge >= 2;
  });
}
