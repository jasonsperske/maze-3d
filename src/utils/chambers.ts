import { type MazeCell } from "./mazeGenerator";
import { type ChamberConfig } from "../types/LevelConfig";
import { makeSeededRandom } from "./seededRandom";

/** Ceiling height per cell where it differs from the level's, keyed "x,z". */
export type CeilingMap = Map<string, number>;

/**
 * Hollow out rooms whose ceilings are higher than the corridors around them.
 * Only ever removes walls, so the maze stays connected. Mutates the grid.
 * Rooms keep clear of each other, so list the ones that matter most first.
 */
export function carveChambers(grid: MazeCell[][], seed: number, chambers: ChamberConfig[]): CeilingMap {
  const random = makeSeededRandom(seed);
  const width = grid.length;
  const depth = grid[0].length;
  const ceilings: CeilingMap = new Map();

  for (const { count, size, height } of chambers) {
    const span = (limit: number) =>
      Math.min(limit, size[0] + Math.floor(random() * (size[1] - size[0] + 1)));
    for (let i = 0; i < count; i++) {
      for (let attempt = 0; attempt < 24; attempt++) {
        const w = span(width);
        const d = span(depth);
        const x0 = Math.floor(random() * (width - w + 1));
        const z0 = Math.floor(random() * (depth - d + 1));
        let free = true;
        for (let x = x0 - 1; x <= x0 + w && free; x++) {
          for (let z = z0 - 1; z <= z0 + d && free; z++) free = !ceilings.has(`${x},${z}`);
        }
        if (!free) continue;

        for (let x = x0; x < x0 + w; x++) {
          for (let z = z0; z < z0 + d; z++) {
            ceilings.set(`${x},${z}`, height);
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
  return ceilings;
}
