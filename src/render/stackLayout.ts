import * as THREE from "three";
import { type DoorEntry, doorEntryUrl } from "../utils/doorUtils";
import { HEADINGS, type Heading } from "../utils/frame";
import { type LightFixture } from "../utils/lightPlacement";
import {
  ARCH_TOP, CEILING_DROP, CORNERS, CRAWL, FLOOR, HALF_WALL, VOID, edgeTowards, rampHeight, rampOf,
  type Axis, type EdgeKind, type Stack,
} from "../utils/stackGenerator";
import { type Placement } from "../utils/warp";
import { buildPiece, type Box } from "./furniture";
import { type BakeLight } from "./lightmapBaker";
import { type MazeLayout } from "./mazeLayout";

/** Furniture boxes per cell the light bake will test against. */
export const MAX_BOXES = 6;
/** Added to a cell's box count to mark a dark corner. */
const DARK = 16;
/** Likewise, times the code of the corner a diagonal wall cuts off. */
const DIAGONAL = 32;
/** Likewise, for a dropped ceiling. */
const LOWERED = 256;
/** What the shaders need to read any of this. */
export const STACK_DEFINES: Record<string, string> = {
  HAS_STOREYS: "", MAX_BOXES: String(MAX_BOXES), DARK: String(DARK), DIAGONAL: String(DIAGONAL), LOWERED: String(LOWERED),
  CRAWL: CRAWL.toFixed(3), CEILING_DROP: CEILING_DROP.toFixed(3), ARCH_TOP: ARCH_TOP.toFixed(3), ARCH_HALF: "0.22",
};
export const DEFAULT_WOOD = "#957246";
export const EYE_HEIGHT = 1.7;

const BUFFER = 0.3; // how close the player gets to a wall
const HEADROOM = EYE_HEIGHT + 0.05;
const STEP_UP = 0.3;
const JAMB = 0.22; // the same, for the sides of an opening
/** The least room over the player's eyes before they start to stoop. */
const STOOP = 0.14;

/**
 * The parts of a multi-storey level that a flat MazeLayout can't express.
 * Lights and shades are in plan space; the methods take and return world space.
 */
export interface StackRuntime extends Stack {
  lights: BakeLight[];
  shades: Box[][];
  /** Where a step ends up, sliding along whatever is in the way. */
  move(x: number, z: number, dx: number, dz: number, feet: number): [x: number, z: number];
  /** How far the eyes have to come down to fit under the ceiling. */
  stoop(x: number, z: number, feet: number): number;
  /** Whether moving from one spot to another at this height is stopped by something. */
  blocked(x: number, z: number, feet: number, fromX: number, fromZ: number): boolean;
  /** Height of the first floor at or below, or -Infinity over a pit. */
  ground(x: number, z: number, feet: number): number;
  raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, max: number): number;
  /** Somewhere to wake up. */
  randomFloor(): { x: number; y: number; z: number };
}

interface Solid {
  placement: Placement;
  box: Box;
}

export function buildStackLayout(stack: Stack, woodColor = DEFAULT_WOOD): MazeLayout {
  const { nx, nz, storeys, cellSize: cs, rise, warp } = stack;
  const cellIndex = (x: number, z: number, s: number) => ((((s % storeys) + storeys) % storeys) * nx + x) * nz + z;
  const solids: Solid[][] = Array.from({ length: nx * nz * storeys }, () => []);
  const shades: Box[][] = Array.from({ length: nx * nz * storeys }, () => []);
  const lights: BakeLight[] = [];
  for (const piece of stack.pieces) {
    const built = buildPiece(stack, piece, woodColor, null);
    const i = cellIndex(piece.x, piece.z, piece.storey);
    solids[i].push(...built.solids.map((box) => ({ placement: built.placement, box })));
    shades[i].push(...built.shades.slice(0, MAX_BOXES));
    lights.push(...built.lights);
  }

  const isVoid = (x: number, z: number, s: number) => stack.cell(x, z, s) === VOID;

  const floorUnder = (x: number, z: number, feet: number): number => {
    const cx = Math.floor(x / cs);
    const cz = Math.floor(z / cs);
    const top = Math.floor((feet + STEP_UP) / rise);
    for (let s = top; s > top - storeys; s--) {
      const code = stack.cell(cx, cz, s);
      if (code === FLOOR) return s * rise;
      const ramp = rampOf(code);
      if (ramp) return (s + rampHeight(ramp, x / cs - cx, z / cs - cz)) * rise;
    }
    return -Infinity;
  };

  /** Whether an edge is in the way of somebody at (x, z), who may be in an opening. */
  const shut = (edge: [Axis, number, number], s: number, x: number, z: number) => {
    const kind = stack.edge(...edge, s);
    if (kind !== "arch") return kind !== "open";
    return !within(edge, s, x, z);
  };
  const within = (edge: [Axis, number, number], s: number, x: number, z: number) => {
    const [axis, , along] = edge;
    const { centre, half } = stack.arch(...edge, s);
    return Math.abs((axis === "x" ? z : x) / cs - along - centre) < half - JAMB / warp.length(...edge);
  };

  /** How far past the face of a diagonal wall a spot is, or how far short if negative. */
  const intrusion = (x: number, z: number, s: number): [excess: number, sx: number, sz: number] => {
    const [cx, cz] = [Math.floor(x / cs), Math.floor(z / cs)];
    const [sx, sz] = CORNERS[stack.corner(cx, cz, s)];
    if (!sx) return [-Infinity, 0, 0];
    const [xx, zx, xz, zz] = warp.jacobian(x, z);
    const scale = (Math.abs(xx * zz - xz * zx) * Math.SQRT2) / Math.hypot(xx * sz - xz * sx, zx * sz - zz * sx);
    const past = (sx * (x - (cx + 0.5) * cs) + sz * (z - (cz + 0.5) * cs)) / Math.SQRT2;
    return [past + BUFFER / scale, sx, sz];
  };

  const planBlocked = (x: number, z: number, feet: number, fromX: number, fromZ: number): boolean => {
    const cx = Math.floor(fromX / cs);
    const cz = Math.floor(fromZ / cs);
    let s = Math.floor((feet + STEP_UP) / rise);
    // The top of a flight opens onto the storey above, wherever the feet are
    const climbing = rampOf(stack.cell(cx, cz, s));
    // Near the top of a flight the feet already belong to the storey above, but
    // the banisters alongside still stand on the one below.
    const below = isVoid(cx, cz, s) ? rampOf(stack.cell(cx, cz, s - 1)) : null;
    let arrived = 0;
    const buffer = { x: BUFFER / warp.outward("x", x, z), z: BUFFER / warp.outward("z", x, z) };

    for (const h of [0, 1, 2, 3] as Heading[]) {
      const [dx, dz] = HEADINGS[h];
      const moved = (x - fromX) * dx + (z - fromZ) * dz;
      if (moved <= 0) continue;
      const wall = (h & 1 ? (dx ? cx : cz) : (dx ? cx : cz) + 1) * cs;
      const gap = (wall - (dx ? x : z)) * (dx + dz);
      if (gap >= (dx ? buffer.x : buffer.z)) continue;
      const edge = edgeTowards(cx, cz, h);
      const arriving = climbing?.to === 1 && climbing.heading === h;
      if (shut(edge, arriving ? s + 1 : s, x, z)) return true;
      if (arriving) {
        arrived = 1;
        continue;
      }
      if (below && h >> 1 !== below.heading >> 1 && shut(edge, s - 1, x, z)) return true;
      // Falling past a floor: only its opening lets you in, not its edge
      const relative = feet - s * rise;
      if (relative > 0.05 && relative + HEADROOM > stack.ceiling(cx + dx, cz + dz, s)) return true;
    }

    s += arrived;

    const tx = Math.floor(x / cs);
    const tz = Math.floor(z / cs);
    if (tx < 0 || tz < 0 || tx >= nx || tz >= nz) return true;
    for (const h of [0, 1, 2, 3] as Heading[]) {
      const [dx, dz] = HEADINGS[h];
      const wall = (h & 1 ? (dx ? tx : tz) : (dx ? tx : tz) + 1) * cs;
      const gap = (wall - (dx ? x : z)) * (dx + dz);
      if (gap >= (dx ? buffer.x : buffer.z) * 0.9) continue;
      const edge = edgeTowards(tx, tz, h);
      if (tx !== cx || tz !== cz) {
        // Don't slip around the end of a wall into the cell it belongs to
        if (shut(edge, s, x, z)) return true;
      } else if (stack.edge(...edge, s) === "arch" && !within(edge, s, x, z) && within(edge, s, fromX, fromZ)) {
        // Nor sideways out of an opening into the wall
        return true;
      }
    }

    const reach = 0.24;
    const base = s * rise - (((s % storeys) + storeys) % storeys) * rise;
    const list = solids[cellIndex(tx, tz, s)];
    if (!list.length) return false;
    const [to, from] = [warp.point(x, z), warp.point(fromX, fromZ)];
    const touches = ({ placement, box: b }: Solid, spot: [number, number]) => {
      const [px, pz] = placement.inverse(...spot);
      return px > b[0][0] - reach && px < b[1][0] + reach && pz > b[0][2] - reach && pz < b[1][2] + reach &&
        feet < b[1][1] + base && feet + EYE_HEIGHT > b[0][1] + base;
    };
    return list.some((b) => touches(b, to) && !touches(b, from));
  };

  const ground = (x: number, z: number, feet: number) => floorUnder(...warp.plan(x, z), feet);

  const storeyAt = (feet: number) => Math.floor((feet + STEP_UP) / rise);
  const blocked = (x: number, z: number, feet: number, fromX: number, fromZ: number) => {
    const to = warp.plan(x, z);
    return planBlocked(...to, feet, ...warp.plan(fromX, fromZ)) || intrusion(...to, storeyAt(feet))[0] > 0.02;
  };

  // One plan axis at a time, so that what's left of a step blocked by a wall
  // runs along that wall, whichever way it leans
  const move = (x: number, z: number, dx: number, dz: number, feet: number): [number, number] => {
    const from = warp.plan(x, z);
    const to = warp.plan(x + dx, z + dz);
    let here = from;
    for (const next of [() => [to[0], here[1]], () => [here[0], here[1] + to[1] - from[1]]]) {
      const spot = next() as [number, number];
      const [excess, sx, sz] = intrusion(...spot, storeyAt(feet));
      if (excess > 0) {
        spot[0] -= (sx * excess) / Math.SQRT2;
        spot[1] -= (sz * excess) / Math.SQRT2;
      }
      if (!planBlocked(...spot, feet, ...here)) here = spot;
    }
    return warp.point(...here);
  };

  const stoop = (x: number, z: number, feet: number) => {
    const [px, pz] = warp.plan(x, z);
    const s = storeyAt(feet);
    const room = stack.ceiling(Math.floor(px / cs), Math.floor(pz / cs), s) - (feet - s * rise);
    // Only under a ceiling that is properly overhead: a flight's own is a storey up
    return rampOf(stack.cell(Math.floor(px / cs), Math.floor(pz / cs), s)) ? Math.max(0, EYE_HEIGHT + STOOP - room) : 0;
  };

  /** Coarse march; it only has to place the glow where the flashlight lands. */
  const raycast = (ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, max: number) => {
    const step = 0.08;
    const start = warp.plan(ox, oz);
    let [px, pz, ps] = [Math.floor(start[0] / cs), Math.floor(start[1] / cs), Math.floor(oy / rise)];
    for (let t = step; t < max; t += step) {
      const y = oy + dy * t;
      const [x, z] = warp.plan(ox + dx * t, oz + dz * t);
      const [cx, cz, s] = [Math.floor(x / cs), Math.floor(z / cs), Math.floor(y / rise)];
      if (y < floorUnder(x, z, y) + 0.001 || y - s * rise > stack.ceiling(cx, cz, s)) return t;
      if (cx !== px || cz !== pz) {
        const h: Heading = cx > px ? 0 : cx < px ? 1 : cz > pz ? 2 : 3;
        const edge = edgeTowards(px, pz, h);
        const kind = stack.edge(...edge, ps);
        const up = y - ps * rise;
        if (kind === "full" || kind === "door" || (kind === "half" && up < HALF_WALL)) return t;
        if (kind === "arch" && (up > ARCH_TOP || !within(edge, ps, x, z))) return t;
      }
      const [sx, sz] = CORNERS[stack.corner(cx, cz, s)];
      if (sx && sx * (x / cs - cx - 0.5) + sz * (z / cs - cz - 0.5) > 0) return t;
      [px, pz, ps] = [cx, cz, s];
    }
    return max;
  };

  const randomFloor = () => {
    for (;;) {
      const [x, z, s] = [nx, nz, storeys].map((n) => Math.floor(Math.random() * n));
      if (stack.cell(x, z, s) !== FLOOR || stack.corner(x, z, s) || solids[cellIndex(x, z, s)].length) continue;
      const [wx, wz] = warp.point((x + 0.5) * cs, (z + 0.5) * cs);
      return { x: wx, y: s * rise, z: wz };
    }
  };

  const runtime: StackRuntime = { ...stack, lights, shades, move, stoop, blocked, ground, raycast, randomFloor };
  return {
    nx, nz, cellSize: cs,
    // The atlas and the tracer measure walls in whole storeys, floor included
    wallHeight: rise,
    maxHeight: rise,
    segments: [],
    doors: listDoors(stack).map((d) => ({
      position: d.position,
      axis: d.direction === "east" || d.direction === "west" ? "x" : "z",
      normal: d.normal,
      oneSided: d.oneSided,
      reach: d.reach,
    })),
    pillars: [],
    ceilingAt: () => rise,
    floorAt: () => 0,
    tunnelAt: () => 0,
    cavernAt: () => false,
    segmentAt: () => undefined,
    stack: runtime,
  };
}

/** Everything about a door that the player can bump into. */
interface StackDoor extends Omit<DoorEntry, "dest_url"> {
  storey: number;
  normal: { x: number; z: number };
  oneSided: boolean;
  reach: number;
}

function listDoors(stack: Stack): StackDoor[] {
  const { nx, nz, storeys, cellSize: cs, rise, clear, warp } = stack;
  const out: StackDoor[] = [];
  /** `h` points from the room into the door. */
  const add = (id: string, x: number, z: number, s: number, h: Heading, height: number, oneSided: boolean) => {
    const [axis, line, along] = edgeTowards(x, z, h);
    const mid = (along + 0.5) * cs;
    const plan: [number, number] = axis === "x" ? [line * cs, mid] : [mid, line * cs];
    const [wx, wz] = warp.point(...plan);
    const [dx, dz] = HEADINGS[h];
    const inward = warp.against(...plan, [-dx, -dz]).direction(0, 1);
    out.push({
      id, cell: { x, z }, direction: names[h], storey: s, oneSided,
      position: { x: wx, y: s * rise + height, z: wz },
      normal: { x: inward[0], z: inward[1] },
      reach: Math.min(2, warp.length(axis, line, along) / 2),
    });
  };
  const names = ["east", "west", "south", "north"] as const;
  for (let s = 0; s < storeys; s++) for (let x = 0; x < nx; x++) for (let z = 0; z < nz; z++) {
    if (stack.cell(x, z, s) !== FLOOR) continue;
    ([0, 1, 2, 3] as Heading[]).forEach((h) => {
      const [axis, line, along] = edgeTowards(x, z, h);
      if (stack.edge(axis, line, along, s) !== "door") return;
      // Shared walls are listed once, from the cell on their near side
      const [dx, dz] = HEADINGS[h];
      const shared = x + dx >= 0 && z + dz >= 0 && x + dx < nx && z + dz < nz;
      if (shared && h & 1) return;
      add(`door-${names[h]}-${x}-${z}-s${s}`, x, z, s, h, clear / 2, false);
    });
  }
  for (const { storey, heading, cells } of stack.crawls) {
    const [x, z] = cells[cells.length - 1];
    add(`door-crawl-${x}-${z}-s${storey}`, x, z, storey, heading, CRAWL * rise + 0.6, true);
  }
  return out;
}

export function listStackDoors(stack: Stack, seed: number): DoorEntry[] {
  return listDoors(stack).map(({ storey, id, cell, direction, position }) => ({
    id, cell, storey, direction, position,
    dest_url: doorEntryUrl(seed, direction, position.x, storey * stack.rise + EYE_HEIGHT, position.z),
  }));
}

/** Fixtures as the flat levels know them, for proximity and the map printout. */
export const stackFixtures = (stack: Stack): LightFixture[] => stack.fixtures.map((f) => f.fixture);

/**
 * What the tracer walks: per cell and storey, r/g = wall heights on the west and
 * north edges (or 2 + which opening is in them), b = cell code, a = furniture
 * boxes in the cell, plus DARK where the base light doesn't reach, DIAGONAL times
 * the corner cut off, and LOWERED under a dropped ceiling.
 */
export function makeStackTextures(stack: StackRuntime): { walls: THREE.DataTexture; boxes: THREE.DataTexture } {
  const { nx, nz, storeys, rise } = stack;
  const w = nx + 1;
  const h = nz + 1;
  const walls = new Float32Array(w * h * storeys * 4);
  const boxes = new Float32Array(nx * MAX_BOXES * 2 * nz * storeys * 4);
  const height = (axis: Axis, line: number, along: number, s: number) => {
    const kind = stack.edge(axis, line, along, s);
    if (kind === "arch") return 2 + Math.round((stack.arch(axis, line, along, s).centre - 0.32) / 0.18);
    return kind === "full" || kind === "door" ? 1 : kind === "half" ? HALF_WALL / rise : 0;
  };
  for (let s = 0; s < storeys; s++) for (let z = 0; z < h; z++) for (let x = 0; x < w; x++) {
    const i = ((s * h + z) * w + x) * 4;
    walls[i] = height("x", x, z, s);
    walls[i + 1] = height("z", z, x, s);
    walls[i + 2] = stack.cell(x, z, s);
    if (x === nx || z === nz) continue;
    const list = stack.shades[(s * nx + x) * nz + z];
    walls[i + 3] = list.length + (stack.dark(x, z, s) ? DARK : 0) + stack.corner(x, z, s) * DIAGONAL +
      (stack.ceiling(x, z, s) < stack.clear ? LOWERED : 0);
    list.forEach(([lo, hi], k) => {
      const j = ((s * nz + z) * nx * MAX_BOXES * 2 + (x * MAX_BOXES + k) * 2) * 4;
      boxes.set([...lo, 0, ...hi, 0], j);
    });
  }
  const texture = (data: Float32Array, width: number, rows: number) => {
    const t = new THREE.DataTexture(data, width, rows, THREE.RGBAFormat, THREE.FloatType);
    t.needsUpdate = true;
    return t;
  };
  return { walls: texture(walls, w, h * storeys), boxes: texture(boxes, nx * MAX_BOXES * 2, nz * storeys) };
}

/** Shader inputs that take a point in the world back to the plan. */
export function planLookup(layout: MazeLayout): Record<"uPlan" | "uPlanBox", THREE.IUniform> {
  const warp = layout.stack?.warp;
  if (!warp) return { uPlan: { value: null }, uPlanBox: { value: new THREE.Vector4() } };
  const { nx, nz, cellSize: cs } = layout;
  const box = new THREE.Box2();
  for (let i = 0; i <= nx; i++) for (let j = 0; j <= nz; j++) box.expandByPoint(new THREE.Vector2(...warp.point(i * cs, j * cs)));
  const size = 160;
  const data = new Uint16Array(size * size * 4);
  for (let row = 0; row < size; row++) for (let k = 0; k < size; k++) {
    const col = row & 1 ? size - 1 - k : k; // back and forth, so each lookup starts next to the last
    const spot = [(col + 0.5) / size, (row + 0.5) / size];
    const [x, z] = warp.plan(
      box.min.x + (box.max.x - box.min.x) * spot[0],
      box.min.y + (box.max.y - box.min.y) * spot[1]
    );
    const at = (row * size + col) * 4;
    data[at] = THREE.DataUtils.toHalfFloat(THREE.MathUtils.clamp(x, 0, nx * cs - 0.01));
    data[at + 1] = THREE.DataUtils.toHalfFloat(THREE.MathUtils.clamp(z, 0, nz * cs - 0.01));
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.HalfFloatType);
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return {
    uPlan: { value: texture },
    uPlanBox: { value: new THREE.Vector4(box.min.x, box.min.y, 1 / (box.max.x - box.min.x), 1 / (box.max.y - box.min.y)) },
  };
}

/** Lamps close enough to the seam light the storeys on its other side too. */
export function wrapLights(stack: Stack, lights: BakeLight[]): BakeLight[] {
  const period = stack.storeys * stack.rise;
  return [-1, 0, 1].flatMap((k) =>
    lights
      .filter((l) => k === 0 || (l.position.y + k * period > -l.range && l.position.y + k * period < period + l.range))
      .map((l) => (k === 0 ? l : { ...l, position: l.position.clone().setY(l.position.y + k * period) }))
  );
}

/** One storey, drawn the way secretToEverybody() draws a maze. */
export function printStorey(stack: Stack, x: number, y: number, z: number, yaw: number): string {
  const { nx, nz, cellSize: cs } = stack;
  const s = ((Math.floor((y - EYE_HEIGHT + STEP_UP) / stack.rise) % stack.storeys) + stack.storeys) % stack.storeys;
  const lit = new Set(stack.fixtures.filter((f) => f.storey === s).map((f) => `${f.fixture.cell.x},${f.fixture.cell.z}`));
  const h: Record<EdgeKind, string> = { open: "  ", full: "--", door: "##", half: "- ", rail: "==", stringer: "==", arch: ".." };
  const v: Record<EdgeKind, string> = { open: " ", full: "|", door: "#", half: ":", rail: "!", stringer: "!", arch: ";" };
  const [px, pz] = stack.warp.plan(x, z).map((v) => Math.floor(v / cs));
  const arrow = "^<v>"[((Math.round(yaw / (Math.PI / 2)) % 4) + 4) % 4];
  let out = `storey ${s + 1} of ${stack.storeys}\n`;
  for (let row = 0; row <= nz; row++) {
    out += "+" + Array.from({ length: nx }, (_, c) => h[stack.edge("z", row, c, s)] + "+").join("") + "\n";
    if (row === nz) break;
    for (let c = 0; c <= nx; c++) {
      out += v[stack.edge("x", c, row, s)];
      if (c === nx) break;
      const code = stack.cell(c, row, s);
      const ramp = rampOf(code);
      out += c === px && row === pz ? ` \x1b[91m${arrow}\x1b[0m`
        : ramp ? `/${"><v^"[ramp.heading]}` : code === VOID ? "XX" : stack.corner(c, row, s) ? ` ${"/\\\\/"[stack.corner(c, row, s) - 1]}` : stack.dark(c, row, s) ? "::" : lit.has(`${c},${row}`) ? " ." : "  ";
    }
    out += "\n";
  }
  return out;
}

/** Where the player comes in, in the world. */
export function stackEntrance({ start, cellSize: cs, rise, warp }: Stack) {
  const plan: [number, number] = [(start.x + 0.5) * cs, (start.z + 0.5) * cs];
  const [x, z] = warp.point(...plan);
  const [ax, az] = warp.against(...plan, HEADINGS[start.heading]).direction(0, 1);
  return { position: new THREE.Vector3(x, start.storey * rise + EYE_HEIGHT, z), yaw: Math.atan2(-ax, -az) };
}
