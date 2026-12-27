import * as THREE from "three";
import { type LevelConfig } from "../types/LevelConfig";
import { Frame, HEADINGS, type Heading, type V3 } from "../utils/frame";
import { makeSeededRandom } from "../utils/seededRandom";
import {
  ARCH_TOP, CORNERS, CRAWL, FLOOR, HALF_WALL, VOID, edgeTowards, type Axis, type EdgeKind, type RampRun,
} from "../utils/stackGenerator";
import { type Placement } from "../utils/warp";
import { addFixture } from "./fixtures";
import { buildPiece } from "./furniture";
import { GeometryBuffer, type PropStyle } from "./geometryBuffer";
import { type LightmapAtlas } from "./lightmapAtlas";
import { type MazeLayout } from "./mazeLayout";
import { DEFAULT_WOOD, type StackRuntime } from "./stackLayout";
import { tallySeed } from "./chalk";
import { HALF_THICKNESS, addDoor, addPicture, doorStyles, style, type LocalBox } from "./wallDecor";

/** Cells per merged block. Storeys are never merged with each other. */
const CHUNK = 7;
/** Small things swap to a simpler version by the block, so those are smaller. */
const DETAIL_CHUNK = 3;
const STEPS = 16;
const RAIL = 0.95;

type Part = "walls" | "props" | "floor" | "ceiling" | "pictures" | "detail" | "lamps";
type Lod = "near" | "far";
const LODS = ["near", "far"] as const;

export interface StackBlock {
  part: Part;
  storey: number;
  /** Two versions of the same block, one for each side of some distance. */
  lod?: Lod;
  geometry: THREE.BufferGeometry;
}

/** Merged geometry for every storey, in blocks small enough to cull. */
export function buildStackGeometry(
  layout: MazeLayout, stack: StackRuntime, atlas: LightmapAtlas, config: LevelConfig, seed: number
): StackBlock[] {
  const { nx, nz, storeys, cellSize: cs, clear, rise, warp } = stack;
  const buffers = new Map<string, { part: Part; storey: number; lod?: Lod; buffer: GeometryBuffer }>();
  const into = (part: Part, x: number, z: number, storey: number, lod?: Lod): GeometryBuffer => {
    const [cx, cz] = [Math.min(x, nx - 1), Math.min(z, nz - 1)].map((v) => Math.floor(Math.max(0, v) / (lod ? DETAIL_CHUNK : CHUNK)));
    const key = `${part},${cx},${cz},${storey},${lod}`;
    let entry = buffers.get(key);
    if (!entry) {
      entry = { part, storey, lod, buffer: new GeometryBuffer(layout, atlas) };
      entry.buffer.storey = storey;
      buffers.set(key, entry);
    }
    return entry.buffer;
  };

  const wall = style(config.wallColor, 1);
  const half = style(config.halfHeightColor, 1);
  const trim = style(config.trim?.color ?? "#e4dcc6", config.trim?.roughness ?? 0.5);
  const spindle = style(config.layers?.railColor ?? "#e9e2d0", 0.45);
  const woodColor = config.layers?.woodColor ?? DEFAULT_WOOD;
  const wood = style(woodColor, 0.38);
  const carpet = style(config.floorColor, 1);
  const ceiling = style(config.ceilingColor, 1);
  const pictureFrame = style(config.pictures?.frameColor ?? woodColor, 0.42);
  const doorLook = doorStyles(config);
  const decor = makeSeededRandom(seed ^ 0x91c7);

  const inside = (x: number, z: number) => x >= 0 && z >= 0 && x < nx && z < nz;
  const isVoid = (x: number, z: number, s: number) => inside(x, z) && stack.cell(x, z, s) === VOID;

  // Carpet and popcorn are laid after the walls went up, so they run straight
  const laid = (corners: V3[], flip: 1 | -1) => corners.flatMap(([x, , z]) => {
    const [u, v] = warp.point(x, z);
    return [u, v * flip];
  });
  /** Put something up without bending it. */
  const rigid = (placement: Placement, buffers: GeometryBuffer[], build: () => void) => {
    for (const b of buffers) b.placement = placement;
    build();
    for (const b of buffers) b.placement = null;
  };

  for (let s = 0; s < storeys; s++) {
    const y = s * rise;

    for (let x = 0; x < nx; x++) for (let z = 0; z < nz; z++) {
      const [x0, x1, z0, z1] = [x * cs, (x + 1) * cs, z * cs, (z + 1) * cs];
      if (stack.cell(x, z, s) === FLOOR) {
        const quad: [V3, V3, V3, V3] = [[x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0]];
        into("floor", x, z, s).quad(quad, [0, 1, 0], carpet, laid(quad, -1));
      }
      if (!isVoid(x, z, s + 1)) {
        const top = y + stack.ceiling(x, z, s);
        const quad: [V3, V3, V3, V3] = [[x0, top, z0], [x1, top, z0], [x1, top, z1], [x0, top, z1]];
        into("ceiling", x, z, s).quad(quad, [0, -1, 0], ceiling, laid(quad, 1));
      }
      if (stack.corner(x, z, s)) addDiagonal(x, z, s);
    }

    for (const axis of ["x", "z"] as const) {
      const [lines, cells] = axis === "x" ? [nx, nz] : [nz, nx];
      for (let line = 0; line <= lines; line++) for (let along = 0; along < cells; along++) {
        addEdge(axis, line, along, s);
      }
    }
  }

  /** The wall cutting off a corner, flush with the walls it runs between. */
  function addDiagonal(x: number, z: number, s: number) {
    const [sx, sz] = CORNERS[stack.corner(x, z, s)];
    const y = s * rise;
    const top = y + stack.ceiling(x, z, s);
    const n: V3 = [-sx * Math.SQRT1_2, 0, -sz * Math.SQRT1_2];
    /** A point `t` (0–1) along it in x, `d` out from its centre plane. */
    const at = (t: number, d: number, h: number): V3 =>
      [(x + t) * cs, h, (z + 0.5 - sx * sz * (t - 0.5)) * cs - sz * d * Math.SQRT2];
    // One end meets a wall that stands inside this cell, so it stops short there
    const end = (t: number) => (sx * (t - 0.5) < 0 ? t : t - (Math.sign(t - 0.5) * HALF_THICKNESS) / cs);
    const [a, b] = (-sz > 0 ? [0, 1] : [1, 0]).map(end);
    const [p, q] = [warp.point((x + a) * cs, at(a, 0, 0)[2]), warp.point((x + b) * cs, at(b, 0, 0)[2])];
    const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const face = Math.SQRT1_2 * HALF_THICKNESS;
    const h = top - y;
    into("walls", x, z, s).quad([at(a, face, y), at(b, face, y), at(b, face, top), at(a, face, top)], n, wall, [0, 0, length, 0, length, h, 0, h]);
    const props = into("props", x, z, s);
    const [d, r] = [face + 0.018, y + 0.1];
    props.quad([at(a, d, y), at(b, d, y), at(b, d, r), at(a, d, r)], n, trim);
    props.quad([at(a, d, r), at(b, d, r), at(b, face, r), at(a, face, r)], [0, 1, 0], trim, undefined, n);
  }

  /** Everything standing on one grid edge, and the edge of the floor above it. */
  function addEdge(axis: Axis, line: number, along: number, s: number) {
    const y = s * rise;
    const kind = stack.edge(axis, line, along, s);
    const [cx, cz] = axis === "x" ? [line, along] : [along, line];
    const cellOn = (side: 1 | -1, a = along): [number, number] => {
      const l = side > 0 ? line : line - 1;
      return axis === "x" ? [l, a] : [a, l];
    };
    const walls = into("walls", cx, cz, s);
    const props = into("props", cx, cz, s);
    const plane = line * cs;
    const a = along * cs;
    const b = a + cs;
    const mid = (a + b) / 2;
    const other: Axis = axis === "x" ? "z" : "x";
    const local: LocalBox = (out, s0, s1, y0, y1, d0, d1, st, facing) => {
      const [lo, hi] = [Math.min(d0, d1), Math.max(d0, d1)];
      const ln: V3 | undefined = facing ? (axis === "x" ? [facing, 0, 0] : [0, 0, facing]) : undefined;
      if (axis === "x") out.box([plane + lo, y + y0, s0], [plane + hi, y + y1, s1], st, ln);
      else out.box([s0, y + y0, plane + lo], [s1, y + y1, plane + hi], st, ln);
    };

    const length = warp.length(axis, line, along);
    const tall = (k: EdgeKind) => k === "full" || k === "door" || k === "arch";
    const heightOf = (k: EdgeKind) => (tall(k) ? 2 : k === "half" ? 1 : 0);
    const upright = heightOf(kind) > 0;
    const endA = upright && heightOf(stack.edge(axis, line, along - 1, s)) !== heightOf(kind);
    const endB = upright && heightOf(stack.edge(axis, line, along + 1, s)) !== heightOf(kind);
    // Where it runs into the side of another wall there is no end to see, and
    // with a bend at the junction one would stick out
    const butts = (junction: number) =>
      [line - 1, line].every((across) => heightOf(stack.edge(other, junction, across, s)) >= heightOf(kind));
    const [capA, capB] = [endA && !butts(along), endB && !butts(along + 1)];
    const from = a - (capA ? HALF_THICKNESS : 0);
    const to = b + (capB ? HALF_THICKNESS : 0);
    const openAbove = ([1, -1] as const).map((side) => isVoid(...cellOn(side), s + 1) || !inside(...cellOn(side)));
    const wallStyle = kind === "half" ? half : wall;
    const wallTop = kind === "half" ? HALF_WALL : openAbove[0] && openAbove[1] ? rise : clear;
    if (capA) walls.wallQuad(other, from, -1, plane - HALF_THICKNESS, plane + HALF_THICKNESS, y, y + wallTop, wallStyle);
    if (capB) walls.wallQuad(other, to, 1, plane - HALF_THICKNESS, plane + HALF_THICKNESS, y, y + wallTop, wallStyle);

    const doorHalf = cs * 0.1;
    const cut = (doorHalf * cs) / length; // as wide in the bent wall as the door is
    const doorTop = clear * 0.8;
    const tally = { count: layout.tally?.(axis, line, along, s) ?? 0, seed: tallySeed(axis, line, along, s), from: layout.origin?.(axis, line, along, s) };
    const [hingeRoll, glowRoll] = kind === "door" ? [decor(), decor()] : [0, 0];

    for (const side of [1, -1] as const) {
      const cell = cellOn(side);
      if (!inside(...cell)) continue;
      const face = plane + side * HALF_THICKNESS;
      const code = stack.cell(...cell, s);
      const roofless = isVoid(...cell, s + 1);

      // Nobody sees the walls a diagonal has shut away
      const [sx, sz] = CORNERS[stack.corner(...cell, s)];
      if (upright && (axis === "x" ? sx : sz) === -side) continue;
      const spot = (d: number, at: number): [number, number] => (axis === "x" ? [d, at] : [at, d]);
      const hung = (d: number) => warp.place(...spot(d, mid), axis === "x" ? [0, 1] : [1, 0]);
      const settled = hung(face);
      // How far the back of the door on the other side comes through this one
      const through = (half: number) => {
        const beyond = hung(plane - side * HALF_THICKNESS);
        return Math.max(...[-half, half].map((s) => {
          const [x, z] = settled.inverse(...beyond.point(...spot(plane, mid + s)));
          return ((axis === "x" ? x : z) - plane) * side;
        }));
      };
      const holed = (h0: number, h1: number, sill: number, head: number) => {
        walls.wallQuad(axis, face, side, from, h0, y, y + wallTop, wall);
        walls.wallQuad(axis, face, side, h1, to, y, y + wallTop, wall);
        walls.wallQuad(axis, face, side, h0, h1, y + head, y + wallTop, wall);
        if (sill > 0) walls.wallQuad(axis, face, side, h0, h1, y, y + sill, wall);
      };

      const crawl = kind === "full" && stack.crawls.find((run) => {
        const [x, z] = run.cells[1];
        const edge = edgeTowards(x, z, run.heading);
        return run.storey === s && x === cell[0] && z === cell[1] && edge[0] === axis && edge[1] === line && edge[2] === along;
      });
      const opening = kind === "arch" ? stack.arch(axis, line, along, s) : null;
      if (crawl) {
        // A door for whoever this was built for
        const sill = CRAWL * rise;
        const [h, top] = [0.36, 1.12];
        const raised: LocalBox = (out, s0, s1, y0, y1, d0, d1, st, facing) => local(out, s0, s1, y0 + sill, y1 + sill, d0, d1, st, facing);
        holed(mid - (h * cs) / length, mid + (h * cs) / length, sill, sill + top);
        rigid(settled, [props], () =>
          addDoor(props, raised, { axis, plane, side, mid, doorHalf: h, doorTop: top, hingeRoll: decor(), glowRoll: decor() * 0.6, floor: y + sill }, doorLook, undefined, { ...tally, through: through(h) }));
      } else if (kind === "door") {
        holed(mid - cut, mid + cut, 0, doorTop);
        rigid(settled, [props], () =>
          addDoor(props, local, { axis, plane, side, mid, doorHalf, doorTop, hingeRoll, glowRoll, floor: y }, doorLook, undefined, { ...tally, through: through(doorHalf) }));
      } else if (opening) {
        const h0 = a + (opening.centre - opening.half) * cs;
        const h1 = a + (opening.centre + opening.half) * cs;
        holed(h0, h1, 0, ARCH_TOP);
        // Its sides and head, each half lit from the room it faces
        const lit: V3 = axis === "x" ? [side, 0, 0] : [0, 0, side];
        const [d0, d1] = [Math.min(plane, face), Math.max(plane, face)];
        walls.wallQuad(other, h0, 1, d0, d1, y, y + ARCH_TOP, wall, lit);
        walls.wallQuad(other, h1, -1, d0, d1, y, y + ARCH_TOP, wall, lit);
        const [x0, x1, z0, z1] = axis === "x" ? [d0, d1, h0, h1] : [h0, h1, d0, d1];
        const head = y + ARCH_TOP;
        walls.quad([[x0, head, z0], [x1, head, z0], [x1, head, z1], [x0, head, z1]], [0, -1, 0], wall, undefined, lit);
      } else if (upright) walls.wallQuad(axis, face, side, from, to, y, y + wallTop, wallStyle);

      // Skirting, stopping where another wall closes the corner
      if (upright && code === FLOOR) {
        const closed = (junction: number) => {
          const across = side > 0 ? line : line - 1;
          return heightOf(stack.edge(other, junction, across, s)) > 0;
        };
        const s0 = closed(along) ? a : from;
        const s1 = closed(along + 1) ? b : to;
        const casing = cut + (0.09 * cs) / length;
        const runs = kind === "door" ? [[s0, mid - casing], [mid + casing, s1]]
          : opening ? [[s0, a + (opening.centre - opening.half) * cs], [a + (opening.centre + opening.half) * cs, s1]] : [[s0, s1]];
        for (const [r0, r1] of runs) {
          local(props, r0, r1, 0, 0.1, side * HALF_THICKNESS, side * (HALF_THICKNESS + 0.018), trim, side);
          local(into("detail", cx, cz, s, "near"), r0, r1, 0.1, 0.125, side * HALF_THICKNESS, side * (HALF_THICKNESS + 0.01), trim, side);
        }
      }

      if (kind === "full" && code === FLOOR) {
        const crowded = stack.pieces.some((p) => p.storey === s && p.x === cell[0] && p.z === cell[1]);
        const roll = decor();
        const pictures = config.pictures?.frequency ?? 0;
        if (roll < pictures) {
          const canvas = into("pictures", cx, cz, s);
          rigid(settled, [props, canvas], () =>
            addPicture(props, canvas, local, { axis, plane, side, mid, width: length, floor: y }, pictureFrame, decor));
        } else if (length > 2.4 && !crowded && !stack.dark(...cell, s) && roll < pictures + 0.05) {
          for (const lod of LODS) {
            const out = into("detail", cx, cz, s, lod);
            rigid(settled, [out], () => addWindow(local, out, side, mid, lod === "near"));
          }
        }
        // Outlets, every few metres, to code
        if (decor() < 0.4) {
          const at = mid + (decor() - 0.5) * 0.6 * length;
          const detail = into("detail", cx, cz, s, "near");
          rigid(settled, [detail], () => {
            local(detail, at - 0.036, at + 0.036, 0.3, 0.415, side * HALF_THICKNESS, side * (HALF_THICKNESS + 0.006), spindle, side);
            for (const h of [0.325, 0.368]) {
              local(detail, at - 0.016, at + 0.016, h, h + 0.026, side * HALF_THICKNESS, side * (HALF_THICKNESS + 0.0075), trim, side);
            }
          });
        }
      }

      // The cut edge of the floor above, where this side is open to it
      const beyond = cellOn((-side) as 1 | -1);
      const landing = arrives(axis, line, along, s + 1);
      if (roofless && inside(...beyond) && !isVoid(...beyond, s + 1) && !landing) {
        const turns = (at: number) => isVoid(...cellOn(side, at), s + 1) && isVoid(...cellOn((-side) as 1 | -1, at), s + 1);
        const f0 = a - (turns(along - 1) ? HALF_THICKNESS : 0);
        const f1 = b + (turns(along + 1) ? HALF_THICKNESS : 0);
        const under = stack.ceiling(...beyond, s);
        local(props, f0, f1, under, rise, 0, side * HALF_THICKNESS, trim, side);
        local(props, f0, f1, under - 0.012, under + 0.05, side * HALF_THICKNESS, side * (HALF_THICKNESS + 0.014), trim, side);
        local(props, f0, f1, rise - 0.07, rise + 0.004, side * HALF_THICKNESS, side * (HALF_THICKNESS + 0.02), wood, side);
      }

      // The step down to a dropped ceiling, papered like the walls
      const [high, low] = [stack.ceiling(...cell, s), inside(...beyond) ? stack.ceiling(...beyond, s) : clear];
      if (!tall(kind) && !roofless && low < high) {
        const steps = (at: number) => stack.ceiling(...cellOn((-side) as 1 | -1, at), s) < stack.ceiling(...cellOn(side, at), s);
        const b0 = a - (steps(along - 1) ? 0 : HALF_THICKNESS);
        const b1 = b + (steps(along + 1) ? 0 : HALF_THICKNESS);
        walls.wallQuad(axis, face, side, b0, b1, y + low, y + high, wall);
        const lit: V3 = axis === "x" ? [side, 0, 0] : [0, 0, side];
        const [d0, d1] = [Math.min(plane, face), Math.max(plane, face)];
        const [x0, x1, z0, z1] = axis === "x" ? [d0, d1, b0, b1] : [b0, b1, d0, d1];
        walls.quad([[x0, y + low, z0], [x1, y + low, z0], [x1, y + low, z1], [x0, y + low, z1]], [0, -1, 0], wall, undefined, lit);
        for (const [end, facing] of [[b0, -1], [b1, 1]] as const) walls.wallQuad(other, end, facing, d0, d1, y + low, y + high, wall, lit);
      }
    }

    if (kind === "half") {
      local(props, from - 0.02, to + 0.02, HALF_WALL, HALF_WALL + 0.035, -0.13, 0.13, wood);
    } else if (tall(kind) && wallTop === rise && !tall(stack.edge(axis, line, along, s + 1)) && line > 0) {
      local(props, from - 0.02, to + 0.02, rise, rise + 0.035, -0.13, 0.13, wood);
    } else if (kind === "rail") {
      const continues = (at: number) => stack.edge(axis, line, at, s) === "rail";
      local(props, a, b, 0, 0.035, -0.06, 0.06, wood);
      local(props, a, b, RAIL - 0.05, RAIL, -0.032, 0.032, wood);
      local(props, a, b, RAIL - 0.075, RAIL - 0.05, -0.02, 0.02, wood);
      const count = Math.round(length / 0.125);
      for (let i = 0; i < count; i++) {
        const at = a + ((i + 0.5) * cs) / count;
        for (const lod of LODS) {
          local(into("detail", cx, cz, s, lod), at - 0.016, at + 0.016, 0.035, RAIL - 0.07, -0.016, 0.016, spindle);
        }
      }
      if (!continues(along - 1)) newel(local, props, a);
      if (!continues(along + 1)) newel(local, props, b);
      else if (along % 2) newel(local, props, b);
    }
  }

  function newel(local: LocalBox, out: GeometryBuffer, at: number) {
    local(out, at - 0.045, at + 0.045, 0, RAIL + 0.06, -0.045, 0.045, wood);
    local(out, at - 0.06, at + 0.06, RAIL + 0.06, RAIL + 0.085, -0.06, 0.06, wood);
    local(out, at - 0.04, at + 0.04, RAIL + 0.085, RAIL + 0.12, -0.04, 0.04, wood);
  }

  /** Vinyl blinds, closed, with something bright behind them. There is no outside. */
  function addWindow(local: LocalBox, out: GeometryBuffer, side: 1 | -1, mid: number, blinds: boolean) {
    const [w, y0, y1] = [0.62, 0.95, 2.1];
    const d = (n: number) => side * (HALF_THICKNESS + n);
    for (const [s0, s1, h0, h1] of [
      [mid - w - 0.07, mid - w, y0 - 0.07, y1 + 0.07], [mid + w, mid + w + 0.07, y0 - 0.07, y1 + 0.07],
      [mid - w, mid + w, y1, y1 + 0.07], [mid - w - 0.1, mid + w + 0.1, y0 - 0.1, y0 - 0.05],
    ]) local(out, s0, s1, h0, h1, d(0), d(0.03), trim, side);
    local(out, mid - w, mid + w, y0 - 0.05, y1, d(0), d(0.003), { color: new THREE.Color("#dfe6e2"), roughness: 1, emissive: blinds ? 0.9 : 0.35 }, side);
    if (!blinds) return;
    const slats = 34;
    for (let i = 0; i < slats; i++) {
      const h = y0 - 0.05 + ((i + 0.12) * (y1 - y0 + 0.05)) / slats;
      local(out, mid - w + 0.01, mid + w - 0.01, h, h + 0.029, d(0.012), d(0.018), spindle, side);
    }
  }

  /** Whether a flight comes up onto this edge, which then has no lip. */
  function arrives(axis: Axis, line: number, along: number, s: number) {
    return stack.runs.some((run) => {
      if ((run.storey + 1) % storeys !== s % storeys) return false;
      const [x, z] = run.cells[run.cells.length - 1];
      const edge = edgeTowards(x, z, run.heading);
      return edge[0] === axis && edge[1] === line && edge[2] === along;
    });
  }

  for (const run of stack.runs) addRun(run, rise);
  for (const run of stack.crawls) addRun(run, CRAWL * rise);

  function addRun(run: RampRun, climb: number) {
    const { storey: s, heading } = run;
    const [fx, fz] = HEADINGS[heading];
    const [x, z] = run.cells[0];
    const length = run.cells.length * cs;
    const floor = into("floor", x, z, s);
    const walls = into("walls", x, z, s);
    const props = into("props", x, z, s);
    // Origin at the foot of the flight, on its centre line, z climbing
    const frame = new Frame([(x + 0.5) * cs - (fx * cs) / 2, s * rise, (z + 0.5) * cs - (fz * cs) / 2], heading);
    const slope = climb / length;
    // Real width and length, for the carpet and the banisters
    const sizes = run.cells.map((c) => warp.size(...c));
    const [along, over] = heading < 2 ? [0, 1] : [1, 0];
    const run3d = sizes.reduce((sum, size) => sum + size[along], 0);
    const wide = sizes[0][over] / 2;
    const stretch = run3d / length;
    const up = Math.hypot(1, slope);
    const w = cs / 2;
    const UP: V3 = [0, 1, 0];
    const quad = (out: GeometryBuffer, corners: V3[], normal: V3, st: PropStyle, light: V3 = UP, uvs?: number[]) =>
      out.quad(corners.map((c) => frame.point(...c)) as [V3, V3, V3, V3], frame.direction(...normal), st, uvs, light);

    if (run.style === "ramp") {
      // A cell at a time: the walls can bend where two meet
      for (let z0 = 0; z0 < length; z0 += cs) {
        const z1 = z0 + cs;
        const [v0, v1] = [z0 * stretch * up, z1 * stretch * up];
        quad(floor, [[w, z0 * slope, z0], [-w, z0 * slope, z0], [-w, z1 * slope, z1], [w, z1 * slope, z1]], [0, 1 / up, -slope / up], carpet, UP,
          [wide, v0, -wide, v0, -wide, v1, wide, v1]);
      }
    } else {
      const [tread, riser] = [length / STEPS, rise / STEPS];
      for (let i = 0; i < STEPS; i++) {
        const [z0, z1, y0, y1] = [i * tread, (i + 1) * tread, i * riser, (i + 1) * riser];
        const deep = tread * stretch;
        const v = i * (deep + riser);
        quad(floor, [[w, y0, z0], [-w, y0, z0], [-w, y1, z0], [w, y1, z0]], [0, 0, -1], carpet, UP, [wide, v, -wide, v, -wide, v + riser, wide, v + riser]);
        quad(floor, [[w, y1, z0], [-w, y1, z0], [-w, y1, z1], [w, y1, z1]], UP, carpet, UP,
          [wide, v + riser, -wide, v + riser, -wide, v + riser + deep, wide, v + riser + deep]);
      }
    }

    for (const side of [1, -1] as const) {
      const sideHeading = ([0, 1, 2, 3] as Heading[]).find((h) => {
        const d = frame.direction(side, 0, 0);
        return HEADINGS[h][0] === Math.round(d[0]) && HEADINGS[h][1] === Math.round(d[2]);
      })!;
      const kind = stack.edge(...edgeTowards(x, z, sideHeading), s);
      const outward: V3 = [side, 0, 0];
      // A board following the slope: from the wall line `d0`..`d1`, `lo`..`hi` above it.
      // One length per cell, so it follows the wall round a bend
      const board = (out: GeometryBuffer, d0: number, d1: number, lo: number, hi: number, st: PropStyle) => {
        for (let z0 = 0; z0 < length; z0 += cs) plank(out, d0, d1, lo, hi, z0, z0 + cs, st);
      };
      const plank = (out: GeometryBuffer, d0: number, d1: number, lo: number, hi: number, z0: number, z1: number, st: PropStyle) => {
        const h = (t: number) => t * slope;
        const [p, q] = [side * w + Math.min(side * d0, side * d1), side * w + Math.max(side * d0, side * d1)];
        // Boards against a wall are lit from the flight, open ones from the room
        const light = frame.direction(kind === "stringer" ? side : -side, 0, 0);
        const tilt: V3 = [0, 1 / up, -slope / up];
        const under: V3 = [0, -1 / up, slope / up];
        quad(out, [[q, h(z0) + hi, z0], [p, h(z0) + hi, z0], [p, h(z1) + hi, z1], [q, h(z1) + hi, z1]], tilt, st, light);
        quad(out, [[p, h(z0) + lo, z0], [q, h(z0) + lo, z0], [q, h(z1) + lo, z1], [p, h(z1) + lo, z1]], under, st, light);
        quad(out, [[q, h(z1) + lo, z1], [q, h(z0) + lo, z0], [q, h(z0) + hi, z0], [q, h(z1) + hi, z1]], [1, 0, 0], st, light);
        quad(out, [[p, h(z0) + lo, z0], [p, h(z1) + lo, z1], [p, h(z1) + hi, z1], [p, h(z0) + hi, z0]], [-1, 0, 0], st, light);
        quad(out, [[p, h(z0) + lo, z0], [p, h(z0) + hi, z0], [q, h(z0) + hi, z0], [q, h(z0) + lo, z0]], [0, 0, -1], st, light);
        quad(out, [[q, h(z1) + lo, z1], [q, h(z1) + hi, z1], [p, h(z1) + hi, z1], [p, h(z1) + lo, z1]], [0, 0, 1], st, light);
      };
      const top = run.style === "stairs" ? rise / STEPS : 0;
      if (kind !== "stringer") {
        board(props, -0.12, -0.1, 0, top + 0.12, trim);
        continue;
      }

      // Drywall closing the space under the flight, one cell at a time so each
      // stays within its own stretch of lightmap
      const f = side * (w + HALF_THICKNESS);
      const light = frame.direction(...outward);
      for (let i = 0; i < run.cells.length; i++) {
        const [z0, z1] = [i * cs, (i + 1) * cs];
        const [h0, h1] = [z0 * slope, z1 * slope];
        const corners: V3[] = side > 0
          ? [[f, 0, z1], [f, 0, z0], [f, h0, z0], [f, h1, z1]]
          : [[f, 0, z0], [f, 0, z1], [f, h1, z1], [f, h0, z0]];
        const uvs = side > 0 ? [-z1, 0, -z0, 0, -z0, h0, -z1, h1] : [z0, 0, z1, 0, z1, h1, z0, h0];
        quad(walls, corners, outward, wall, light, uvs);
      }
      board(props, -0.1, 0.115, -0.2, top + 0.05, trim);
      board(props, -0.035, 0.035, RAIL - 0.05, RAIL, wood);
      const count = Math.round(run3d / 0.125);
      for (let i = 0; i < count; i++) {
        const t = ((i + 0.5) * length) / count;
        const [lo, hi] = frame.bounds([side * w - 0.016, t * slope + top, t - 0.016], [side * w + 0.016, t * slope + RAIL - 0.04, t + 0.016]);
        for (const lod of LODS) into("detail", x, z, s, lod).box(lo, hi, spindle, light);
      }
      for (const t of [0.05, length - 0.05]) {
        const base = t * slope;
        const post = (r: number, lo: number, hi: number) =>
          props.box(...frame.bounds([side * w - r, lo, t - r], [side * w + r, hi, t + r]), wood, light);
        post(0.05, t < 1 ? 0 : base, base + RAIL + 0.1);
        post(0.065, base + RAIL + 0.1, base + RAIL + 0.13);
      }
    }
  }

  for (const { storey, fixture } of stack.fixtures) {
    const { x, z } = fixture.cell;
    const { position: p } = fixture;
    const square = warp.place(p.x, p.z, [1, 0]);
    for (const lod of LODS) {
      const out = into("lamps", x, z, storey, lod);
      rigid(square, [out], () => addFixture(out, fixture, cs, storey * rise + stack.ceiling(x, z, storey), lod === "far"));
    }
  }
  for (const piece of stack.pieces) for (const lod of LODS) {
    buildPiece(stack, piece, woodColor, into("detail", piece.x, piece.z, piece.storey, lod), lod === "far");
  }

  return [...buffers.values()]
    .filter((b) => !b.buffer.empty)
    .map(({ part, storey, lod, buffer }) => ({ part, storey, lod, geometry: buffer.build() }));
}

