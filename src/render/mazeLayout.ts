import { type MazeCell } from "../utils/mazeGenerator";
import { type LevelConfig } from "../types/LevelConfig";
import { type Pillar } from "../utils/openPlan";
import { ARCH, inArch } from "../utils/arches";
import { type CeilingMap } from "../utils/chambers";
import { type Relief } from "../utils/relief";
import { TUNNEL, tunnelOffset, type TunnelCode } from "../utils/tunnels";
import { type Slide } from "../utils/slides";
import { type Bend } from "../utils/bend";
import { type Floorplan } from "../utils/floorplan";
import { type Restless } from "../utils/restless";
import { type WaterMap } from "../utils/pools";
import { makeSeededRandom } from "../utils/seededRandom";
import { type StackRuntime } from "./stackLayout";
import { type PropMap } from "./props";
import { type Live } from "./live";

export type Axis = "x" | "z";

/**
 * One wall segment on the maze grid. `axis` is the wall's normal: an "x" wall
 * stands on the line x = line * cellSize and runs along z through cell `along`.
 */
export interface WallSegment {
  axis: Axis;
  line: number;
  along: number;
  /** Arches, and the mouths of tunnels, are full walls with a way through the middle. */
  kind: "full" | "half" | "door" | "arch" | "tunnel";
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
  /** For a way out that isn't always there. */
  shut?(): boolean;
  /** Which door on the list it counts as, if not the one at its position. */
  id?: string;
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
  /** How often the player has been through the door in a wall. */
  tally?(axis: Axis, line: number, along: number, storey?: number): number;
  /** The floor it last opened from, if they came in by it. */
  origin?(axis: Axis, line: number, along: number, storey?: number): string | undefined;
  pillars: Pillar[];
  /** Height of the ceiling over a cell. */
  ceilingAt(x: number, z: number): number;
  /** Height of the floor of a cell; 0 without tiers. */
  floorAt(x: number, z: number): number;
  tunnelAt(x: number, z: number): TunnelCode;
  /** Is the cell part of a cavern? */
  cavernAt(x: number, z: number): boolean;
  /** Set where floors are at different heights or there are tunnels. */
  relief?: Relief;
  /** Segment standing on a grid edge, or undefined if the edge is open. */
  segmentAt(axis: Axis, line: number, along: number): WallSegment | undefined;
  /** Pools let into the floor. */
  water?: WaterMap;
  slides?: Slide[];
  /** Partitions that come and go. Not among `segments`. */
  restless?: Restless;
  /** There is no ceiling: `ceilingAt` is only how high things are built. */
  sky?: boolean;
  /** Cells nobody will ever see the inside of. */
  hidden?(x: number, z: number): boolean;
  /** Cells with no floor, which something else fills. */
  pit?(x: number, z: number): boolean;
  /** Colours to multiply a cell's walls, floor and ceiling by. */
  tintAt?(x: number, z: number): readonly [string, string, string] | undefined;
  /** Faces of walls with something built onto them, keyed as `props.faces` is. */
  fronts?: Set<string>;
  /** Things standing about on the floor. */
  props?: PropMap;
  /** Whatever moves by itself. */
  live?: Live;
  /** Metres the player has to keep their head down by, everywhere. */
  stoop?: number;
  /** How much the floor moves underfoot. */
  sway?: number;
  /** Where the plan ends up in the world, if that isn't simply where it says. */
  bend?: Bend;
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
  ceilings?: CeilingMap,
  arches?: Set<string>,
  relief?: Relief,
  plan?: Floorplan
): MazeLayout {
  const nx = maze.length;
  const nz = maze[0].length;
  const random = makeSeededRandom(seed);
  const halfRandom = makeSeededRandom(seed ^ 0xf00d);
  const segments = new Map<string, WallSegment>();
  const key = (axis: Axis, line: number, along: number) => `${axis}${line},${along}`;

  const visit = (x: number, z: number, direction: Direction) => {
    const place = `${x},${z},${direction}`;
    let hasDoor = explicitDoors ? explicitDoors.has(place) : random() < config.doorFrequency;
    const rules = plan?.rules ?? relief?.doors;
    if (rules) hasDoor = (hasDoor && !rules.never.has(place)) || rules.always.has(place);
    const isHalf =
      !hasDoor &&
      !explicitDoors &&
      ((config.halfHeightPartitions && halfRandom() < config.halfHeightFrequency) || config.sky !== undefined);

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
      kind: hasDoor ? "door" : isHalf && (!isShell || config.sky) ? "half" : "full",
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

  const openings = (keys: Iterable<string>, kind: "arch" | "tunnel") => {
    for (const k of keys) {
      const [line, along] = k.slice(1).split(",").map(Number);
      segments.set(k, { axis: k[0] as Axis, line, along, kind });
    }
  };
  openings(arches ?? [], "arch");
  openings(relief?.mouths ?? [], "tunnel");

  const whole = [...segments.values()];
  const doors = whole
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

  // Still there to walk into, but there is nothing to see
  for (const k of plan?.unseen ?? []) segments.delete(k);
  const list = plan ? [...segments.values()] : whole;
  const tints = new Map(Object.entries(config.plan?.tints ?? {}).map(([region, colors]) => {
    const [wall, floor = wall, ceiling = "#ffffff"] = colors.split(",");
    return [region, [wall, floor, ceiling] as const];
  }));

  const cell = (x: number, z: number) => Math.min(nx - 1, Math.max(0, x)) * nz + Math.min(nz - 1, Math.max(0, z));

  return {
    nx,
    nz,
    cellSize,
    wallHeight,
    maxHeight: Math.max(wallHeight, ...(relief?.ceilings ?? ceilings?.values() ?? [])),
    ceilingAt: relief ? (x, z) => relief.ceilings[cell(x, z)] : (x, z) => ceilings?.get(`${x},${z}`) ?? wallHeight,
    floorAt: (x, z) => relief?.floors[cell(x, z)] ?? 0,
    tunnelAt: (x, z) => (relief && x >= 0 && z >= 0 && x < nx && z < nz ? relief.tunnels[cell(x, z)] : 0),
    cavernAt: (x, z) => relief !== undefined && relief.hollow[cell(x, z)] === 1,
    relief,
    sky: config.sky !== undefined,
    hidden: plan && ((x, z) => plan.region(x, z) === "#"),
    tintAt: plan && tints.size ? (x, z) => tints.get(plan.region(x, z)) : undefined,
    segments: list,
    doors,
    pillars,
    segmentAt: (axis, line, along) => segments.get(key(axis, line, along)),
  };
}

/** Height of the floor on the higher side of a wall: what an opening in it stands on. */
export function sillOf(layout: MazeLayout, { axis, line, along }: WallSegment): number {
  if (!layout.relief) return 0;
  return axis === "x"
    ? Math.max(line > 0 ? layout.floorAt(line - 1, along) : 0, line < layout.nx ? layout.floorAt(line, along) : 0)
    : Math.max(line > 0 ? layout.floorAt(along, line - 1) : 0, line < layout.nz ? layout.floorAt(along, line) : 0);
}

/** Is a player this wide too close to a drop upwards, with their feet at this height? */
export function hitsLedge(layout: MazeLayout, x: number, z: number, feet: number, buffer: number): boolean {
  const { cellSize: cs } = layout;
  return [[0, 0], [buffer, 0], [-buffer, 0], [0, buffer], [0, -buffer]].some(([dx, dz]) => {
    const [cx, cz] = [Math.floor((x + dx) / cs), Math.floor((z + dz) / cs)];
    return layout.floorAt(cx, cz) > feet + 0.3 || layout.ceilingAt(cx, cz) < feet + 1.8;
  });
}

/**
 * Where a player this wide has to be to stand clear of any ledge higher than
 * `height`. Whoever steps off one is still overlapping its face on the way down.
 */
export function clearOfLedges(layout: MazeLayout, x: number, z: number, height: number, buffer: number): [number, number] {
  const { cellSize: cs } = layout;
  const [cx, cz] = [Math.floor(x / cs), Math.floor(z / cs)];
  const margin = buffer + 0.01; // hitsLedge has to agree that this is far enough
  const [x0, z0] = [cx * cs, cz * cs];
  if (layout.floorAt(cx - 1, cz) > height) x = Math.max(x, x0 + margin);
  if (layout.floorAt(cx + 1, cz) > height) x = Math.min(x, x0 + cs - margin);
  if (layout.floorAt(cx, cz - 1) > height) z = Math.max(z, z0 + margin);
  if (layout.floorAt(cx, cz + 1) > height) z = Math.min(z, z0 + cs - margin);
  return [x, z];
}

/** Is a player this wide up against the solid part of an archway or a tunnel mouth? */
export function hitsArch(layout: MazeLayout, x: number, z: number, buffer: number): boolean {
  const { cellSize: cs } = layout;
  for (const axis of ["x", "z"] as const) {
    const [across, s] = axis === "x" ? [x, z] : [z, x];
    const line = Math.round(across / cs);
    if (Math.abs(across - line * cs) >= buffer) continue;
    const along = Math.floor(s / cs);
    const kind = layout.segmentAt(axis, line, along)?.kind;
    if (kind !== "arch" && kind !== "tunnel") continue;
    // Inside the tunnel the walls themselves are enough, and wider than this at a bend
    if (kind === "tunnel" && layout.tunnelAt(Math.floor(x / cs), Math.floor(z / cs))) continue;
    if (Math.abs(s - (along + 0.5) * cs) > (kind === "arch" ? ARCH.radius : TUNNEL.half) - buffer) return true;
  }
  return false;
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

  let entered = 0;

  while (cx >= 0 && cz >= 0 && cx < nx && cz < nz) {
    const crossX = tx < tz;
    const t = crossX ? tx : tz;
    const ty =
      dy > 1e-6 ? (layout.sky ? Infinity : (layout.ceilingAt(cx, cz) - oy) / dy) : dy < -1e-6 ? (layout.floorAt(cx, cz) - oy) / dy : Infinity;
    const end = Math.min(ty, maxDistance);
    const code = layout.tunnelAt(cx, cz);
    if (code) {
      for (let d = entered; d < Math.min(t, end); d += 0.12) {
        if (Math.abs(tunnelOffset(code, cs, ox + dx * d - cx * cs, oz + dz * d - cz * cs)) > TUNNEL.half) return d;
      }
    }
    if (t >= end) return end;
    entered = t;
    const segment = crossX
      ? layout.segmentAt("x", stepX > 0 ? cx + 1 : cx, cz)
      : layout.segmentAt("z", stepZ > 0 ? cz + 1 : cz, cx);
    if (segment) {
      const y = oy + dy * t;
      const s = crossX ? oz + dz * t - (cz + 0.5) * cs : ox + dx * t - (cx + 0.5) * cs;
      const above = y - sillOf(layout, segment);
      const open = segment.kind === "half" ? above >= h / 2
        : segment.kind === "arch" ? inArch(s, above)
        : segment.kind === "tunnel" && Math.abs(s) < TUNNEL.half && above < TUNNEL.height;
      if (!open) return t;
    }
    if (crossX) {
      cx += stepX;
      tx += invX;
    } else {
      cz += stepZ;
      tz += invZ;
    }
    // The drop where a tall room meets a low corridor
    if ((!layout.sky && oy + dy * t > layout.ceilingAt(cx, cz)) || oy + dy * t < layout.floorAt(cx, cz)) return t;
  }
  return maxDistance;
}
