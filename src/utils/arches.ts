import { type MazeCell } from "./mazeGenerator";
import { type Relief } from "./relief";
import { makeSeededRandom } from "./seededRandom";

/** The opening: straight jambs up to `spring`, then half a circle. Metres. */
export const ARCH = { radius: 1.5, spring: 1.1 };

/** Is a point in the plane of an arched wall in the opening? `s` is from its middle. */
export const inArch = (s: number, y: number) =>
  Math.abs(s) < ARCH.radius && (y < ARCH.spring || Math.hypot(s, y - ARCH.spring) < ARCH.radius);

/**
 * Open some of the walls still standing into archways. Mutates the grid, and
 * returns which edges they are on, keyed like wall segments: "x3,7" is the
 * wall on the line x = 3 beside cell 7. Leaves tunnels alone, and walls with
 * nothing to walk or fall into behind them.
 */
export function openArches(grid: MazeCell[][], seed: number, frequency: number, relief?: Relief): Set<string> {
  const random = makeSeededRandom(seed);
  const arches = new Set<string>();
  const depth = grid[0].length;
  const allowed = (x: number, z: number, i: number, j: number) => {
    if (!relief) return true;
    if (relief.tunnels[x * depth + z] || relief.tunnels[i * depth + j]) return false;
    return i > x
      ? relief.fits(x, z, "east") || relief.fits(i, j, "west")
      : relief.fits(x, z, "south") || relief.fits(i, j, "north");
  };
  for (let x = 0; x < grid.length; x++) {
    for (let z = 0; z < grid[0].length; z++) {
      const { walls } = grid[x][z];
      if (walls.east && x < grid.length - 1 && random() < frequency && allowed(x, z, x + 1, z)) {
        walls.east = grid[x + 1][z].walls.west = false;
        arches.add(`x${x + 1},${z}`);
      }
      if (walls.south && z < grid[0].length - 1 && random() < frequency && allowed(x, z, x, z + 1)) {
        walls.south = grid[x][z + 1].walls.north = false;
        arches.add(`z${z + 1},${x}`);
      }
    }
  }
  return arches;
}
