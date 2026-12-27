import { type PlanConfig } from "../types/LevelConfig";
import { type MazeCell } from "./mazeGenerator";
import { type CeilingMap } from "./chambers";
import { type DoorRules } from "./relief";
import { type Pillar } from "./openPlan";
import { makeSeededRandom } from "./seededRandom";

const SIDES = ["north", "south", "east", "west"] as const;
type Side = (typeof SIDES)[number];
const STEP = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] } as const;
const OPPOSITE = { north: "south", south: "north", east: "west", west: "east" } as const;

/** Nothing there at all. */
const SOLID = "#";
/** Whatever the maze was going to be. */
const MAZE = ".";

export interface Floorplan {
  /** The letter a cell was given. */
  region(x: number, z: number): string;
  rules: DoorRules;
  ceilings: CeilingMap;
  /** Cells without ceiling lights, keyed "x,z". */
  unlit: Set<string>;
  /** Edges nobody can cross and nobody can see, keyed like wall segments. */
  unseen: Set<string>;
  pillars: Pillar[];
}

/**
 * Lays rooms that somebody drew over a finished maze. What was generated stays
 * in the cells the drawing leaves alone, and in the regions it calls loose.
 * Mutates the grid, and runs once everything else that opens walls has.
 */
export function applyPlan(grid: MazeCell[][], seed: number, plan: PlanConfig, pillars: Pillar[], cellSize: number): Floorplan {
  const random = makeSeededRandom(seed);
  const [nx, nz] = [grid.length, grid[0].length];
  const [ox, oz] = plan.at ?? [0, 0];
  const inside = (x: number, z: number) => x >= 0 && z >= 0 && x < nx && z < nz;
  const region = (x: number, z: number) => (inside(x, z) ? plan.rows[z - oz]?.[x - ox] ?? MAZE : SOLID);
  const loose = (r: string) => r === MAZE || (plan.loose ?? "").includes(r);
  const listed = (pairs: string[] | undefined, a: string, b: string) => pairs?.some((p) => p === a + b || p === b + a) ?? false;
  const setWall = (x: number, z: number, side: Side, wall: boolean) => {
    grid[x][z].walls[side] = wall;
    const [i, j] = [x + STEP[side][0], z + STEP[side][1]];
    if (inside(i, j)) grid[i][j].walls[OPPOSITE[side]] = wall;
  };
  const edgeOf = (x: number, z: number, side: Side) =>
    side === "east" || side === "west" ? `x${side === "east" ? x + 1 : x},${z}` : `z${side === "south" ? z + 1 : z},${x}`;

  const unseen = new Set<string>();
  const borders = new Map<string, Array<{ x: number; z: number; side: Side }>>();
  for (let x = 0; x < nx; x++) {
    for (let z = 0; z < nz; z++) {
      const here = region(x, z);
      for (const side of ["east", "south"] as const) {
        const there = region(x + STEP[side][0], z + STEP[side][1]);
        if (!inside(x + STEP[side][0], z + STEP[side][1])) continue;
        if (here === there) {
          if (here === SOLID) setWall(x, z, side, true);
          else if (!loose(here)) setWall(x, z, side, false);
          continue;
        }
        setWall(x, z, side, !listed(plan.open, here, there));
        if (listed(plan.unseen, here, there)) unseen.add(edgeOf(x, z, side));
        const pair = [here, there].sort().join("");
        borders.set(pair, [...(borders.get(pair) ?? []), { x, z, side }]);
      }
    }
  }

  // The generated parts have been cut up, so join each of them together again
  const seen = new Uint8Array(nx * nz);
  const spread = (from: [number, number]) => {
    const queue = [from];
    seen[from[0] * nz + from[1]] = 1;
    for (let c = queue.pop(); c; c = queue.pop()) {
      for (const side of SIDES) {
        const [i, j] = [c[0] + STEP[side][0], c[1] + STEP[side][1]];
        if (!inside(i, j) || seen[i * nz + j] || grid[c[0]][c[1]].walls[side] || region(i, j) !== region(...c)) continue;
        seen[i * nz + j] = 1;
        queue.push([i, j]);
      }
    }
  };
  for (let x = 0; x < nx; x++) {
    for (let z = 0; z < nz; z++) {
      if (seen[x * nz + z] || !loose(region(x, z))) continue;
      spread([x, z]);
      for (let joined = true; joined; ) {
        joined = false;
        const ways: Array<{ x: number; z: number; side: Side }> = [];
        for (let i = 0; i < nx; i++) {
          for (let j = 0; j < nz; j++) {
            if (!seen[i * nz + j] || region(i, j) !== region(x, z)) continue;
            for (const side of SIDES) {
              const [p, q] = [i + STEP[side][0], j + STEP[side][1]];
              if (region(p, q) === region(x, z) && !seen[p * nz + q]) ways.push({ x: i, z: j, side });
            }
          }
        }
        if (!ways.length) break;
        const way = ways[Math.floor(random() * ways.length)];
        setWall(way.x, way.z, way.side, false);
        spread([way.x + STEP[way.side][0], way.z + STEP[way.side][1]]);
        joined = true;
      }
    }
  }

  for (const pair of plan.gaps ?? []) {
    const border = borders.get([...pair.slice(0, 2)].sort().join("")) ?? [];
    // "AB3" for three ways through, spread out along it
    const count = Math.min(border.length, Number(pair.slice(2)) || 1);
    for (let i = 0; i < count; i++) {
      const { x, z, side } = border[Math.floor(((i + 0.5) / count) * border.length)];
      setWall(x, z, side, false);
    }
  }

  const rules: DoorRules = { always: new Set(plan.doors), never: new Set() };
  const ceilings: CeilingMap = new Map();
  const unlit = new Set<string>();
  for (let x = 0; x < nx; x++) {
    for (let z = 0; z < nz; z++) {
      const here = region(x, z);
      const height = plan.heights?.[here];
      if (height) ceilings.set(`${x},${z}`, height);
      if (here === SOLID || (plan.dark ?? "").includes(here)) unlit.add(`${x},${z}`);
      for (const side of SIDES) {
        const there = region(x + STEP[side][0], z + STEP[side][1]);
        // Only where the drawing says, except in what was generated
        if (loose(here) && (there === here || !inside(x + STEP[side][0], z + STEP[side][1]))) continue;
        const key = `${x},${z},${side}`;
        if (!rules.always.has(key)) rules.never.add(key);
      }
    }
  }
  const clear = pillars.filter((p) => {
    const [jx, jz] = [Math.round(p.x / cellSize), Math.round(p.z / cellSize)];
    return [[jx - 1, jz - 1], [jx, jz - 1], [jx - 1, jz], [jx, jz]].every(([x, z]) => region(x, z) === MAZE);
  });
  return { region, rules, ceilings, unlit, unseen, pillars: clear };
}
