import { type MazeCell } from "../utils/mazeGenerator";
import { type LevelConfig } from "../types/LevelConfig";
import { type Pillar } from "../utils/openPlan";
import { type CeilingMap } from "../utils/chambers";
import { makeSeededRandom } from "../utils/seededRandom";
import { type StackRuntime } from "./stackLayout";

export type Axis = "x" | "z";

/**
 * One wall segment on the maze grid. `axis` is the wall's normal: an "x" wall
 * stands on the line x = line * cellSize and runs along z through cell `along`.
 */
export interface WallSegment {
  axis: Axis;
  line: number;
  along: number;
  kind: "full" | "half" | "door";
}

export interface DoorPlacement {
  /** World-space centre of the doorway, matching listMazeDoors positions. */
  position: { x: number; y: number; z: number };
  axis: Axis;
  /** Set where walls aren't square to the world: which way the door faces. */
  normal?: { x: number; z: number };
  /** Only a door from the side its normal is on. */
  oneSided?: boolean;
  /** How far either side of its middle counts as being at the door. */
  reach?: number;
}

export interface MazeLayout {
  nx: number;
  nz: number;
  cellSize: number;
  /** Ceiling height everywhere except in chambers. */
  wallHeight: number;
  /** Tallest ceiling in the maze; equals wallHeight without chambers. */
  maxHeight: number;
  segments: WallSegment[];
  doors: DoorPlacement[];
  pillars: Pillar[];
  /** Ceiling height over a cell. */
  ceilingAt(x: number, z: number): number;
  /** Segment standing on a grid edge, or undefined if the edge is open. */
  segmentAt(axis: Axis, line: number, along: number): WallSegment | undefined;
  /** Set on multi-storey levels, where `segments` and the heights above don't apply. */
  stack?: StackRuntime;
}

type Direction = "north" | "south" | "east" | "west";

/**
 * Resolve the grid into unique wall segments.
 *
 * Each interior wall belongs to two cells and both of them roll for a door, in
 * the draw order doorUtils.listMazeDoors replicates — so the streams here must
 * keep consuming exactly one door roll per cell wall. If either side rolled a
 * door the segment is a door: that is what listMazeDoors reports and what the
 * player collides with.
 */
export function buildMazeLayout(
  maze: MazeCell[][],
  cellSize: number,
  wallHeight: number,
  seed: number,
  config: LevelConfig,
  pillars: Pillar[],
  explicitDoors?: Map<string, string>,
  ceilings?: CeilingMap
): MazeLayout {
  const nx = maze.length;
  const nz = maze[0].length;
  const random = makeSeededRandom(seed);
  const halfRandom = makeSeededRandom(seed ^ 0xf00d);
  const segments = new Map<string, WallSegment>();
  const key = (axis: Axis, line: number, along: number) => `${axis}${line},${along}`;

  const visit = (x: number, z: number, direction: Direction) => {
    const hasDoor = explicitDoors
      ? explicitDoors.has(`${x},${z},${direction}`)
      : random() < config.doorFrequency;
    const isHalf =
      !hasDoor &&
      !explicitDoors &&
      config.halfHeightPartitions &&
      halfRandom() < config.halfHeightFrequency;

    const axis: Axis = direction === "east" || direction === "west" ? "x" : "z";
    const line =
      direction === "east" ? x + 1 : direction === "west" ? x : direction === "south" ? z + 1 : z;
    const along = axis === "x" ? z : x;
    // The outer shell is always full height; there is nothing out there to see.
    const isShell = line === 0 || line === (axis === "x" ? nx : nz);

    const k = key(axis, line, along);
    const existing = segments.get(k);
    if (existing) {
      if (hasDoor) existing.kind = "door";
      return;
    }
    segments.set(k, {
      axis,
      line,
      along,
      kind: hasDoor ? "door" : isHalf && !isShell ? "half" : "full",
    });
  };

  for (let x = 0; x < nx; x++) {
    for (let z = 0; z < nz; z++) {
      const { walls } = maze[x][z];
      if (walls.north) visit(x, z, "north");
      if (walls.south) visit(x, z, "south");
      if (walls.east) visit(x, z, "east");
      if (walls.west) visit(x, z, "west");
    }
  }

  const list = [...segments.values()];
  const doors = list
    .filter((s) => s.kind === "door")
    .map((s): DoorPlacement => {
      const line = s.line * cellSize;
      const mid = s.along * cellSize + cellSize / 2;
      return {
        axis: s.axis,
        position: {
          x: s.axis === "x" ? line : mid,
          y: wallHeight / 2,
          z: s.axis === "x" ? mid : line,
        },
      };
    });

  return {
    nx,
    nz,
    cellSize,
    wallHeight,
    maxHeight: Math.max(wallHeight, ...(ceilings?.values() ?? [])),
    ceilingAt: (x, z) => ceilings?.get(`${x},${z}`) ?? wallHeight,
    segments: list,
    doors,
    pillars,
    segmentAt: (axis, line, along) => segments.get(key(axis, line, along)),
  };
}

/**
 * Distance along a ray to the first wall, floor or ceiling. Walks the grid
 * instead of raycasting triangles, so it is cheap enough to run every frame.
 */
export function raycastMaze(
  layout: MazeLayout,
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  maxDistance: number
): number {
  if (layout.stack) return layout.stack.raycast(ox, oy, oz, dx, dy, dz, maxDistance);
  const { cellSize: cs, wallHeight: h, nx, nz } = layout;
  let cx = Math.floor(ox / cs);
  let cz = Math.floor(oz / cs);
  const stepX = dx > 0 ? 1 : -1;
  const stepZ = dz > 0 ? 1 : -1;
  const invX = cs / Math.max(Math.abs(dx), 1e-6);
  const invZ = cs / Math.max(Math.abs(dz), 1e-6);
  let tx = (dx > 0 ? cx + 1 - ox / cs : ox / cs - cx) * invX;
  let tz = (dz > 0 ? cz + 1 - oz / cs : oz / cs - cz) * invZ;

  while (cx >= 0 && cz >= 0 && cx < nx && cz < nz) {
    const crossX = tx < tz;
    const t = crossX ? tx : tz;
    const ty =
      dy > 1e-6 ? (layout.ceilingAt(cx, cz) - oy) / dy : dy < -1e-6 ? -oy / dy : Infinity;
    const end = Math.min(ty, maxDistance);
    if (t >= end) return end;
    const segment = crossX
      ? layout.segmentAt("x", stepX > 0 ? cx + 1 : cx, cz)
      : layout.segmentAt("z", stepZ > 0 ? cz + 1 : cz, cx);
    if (segment && (segment.kind !== "half" || oy + dy * t < h / 2)) return t;
    if (crossX) {
      cx += stepX;
      tx += invX;
    } else {
      cz += stepZ;
      tz += invZ;
    }
    // The drop where a tall room meets a low corridor
    if (oy + dy * t > layout.ceilingAt(cx, cz)) return t;
  }
  return maxDistance;
}
