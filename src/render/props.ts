import { type LevelConfig } from "../types/LevelConfig";
import { type Floorplan } from "../utils/floorplan";
import { blobs } from "../utils/relief";
import { makeSeededRandom } from "../utils/seededRandom";
import { Placement } from "../utils/warp";
import { Builder, mat, type Box, type Moving } from "./furniture";
import { type BakeLight } from "./lightmapBaker";
import { type GeometryBuffer } from "./geometryBuffer";
import { type MazeLayout } from "./mazeLayout";
import { modelOf, type Look, type Model } from "./models";

const PLAIN = { plan: (x: number, z: number): [number, number] => [x, z] };
/** How far from a wall's centre line things against it stand. */
const BACK = 0.105;
/** Higher than this and a player walks underneath. */
const HEADROOM = 1.75;

export interface Prop {
  kind: string;
  model: Model;
  /** What it stands on or against, in plan metres. */
  x: number;
  z: number;
  placement: Placement;
  roll: number;
  solids: Box[];
  /** What of it moves, and what of it shines. */
  moving: Moving[];
  lights: BakeLight[];
}

export interface PropMap {
  pieces: Prop[];
  /** How far up a face of a wall is taken, keyed "axis,line,along,side". Hung things take all of it. */
  faces: Map<string, number>;
  /** Metres to the nearest thing standing on the floor, for somebody with their feet at this height. */
  gap(x: number, z: number, feet: number): number;
}

const facing = (x: number, z: number, angle: number) => new Placement(Math.cos(angle), Math.sin(angle), x, z);

function lookOf(config: LevelConfig, roll: number): Look {
  const { colors, woodColor = "#7a5a3a" } = config.props ?? {};
  // Every number asked for gives an unrelated one back, and always the same
  const dice = (n: number) => {
    const s = Math.sin((n + 1) * 127.1 + roll * 9173.3) * 43758.5453;
    return s - Math.floor(s);
  };
  return {
    dice,
    roll,
    wood: mat(woodColor, 0.45),
    color: (n, others) => {
      const list = colors ?? others;
      return list[Math.floor(dice(n) * list.length)];
    },
  };
}

function build(config: LevelConfig, piece: Pick<Prop, "model" | "placement" | "roll">, out: GeometryBuffer | null): Builder {
  const b = new Builder(0, piece.placement, PLAIN, out, false, false);
  piece.model.build(b, lookOf(config, piece.roll));
  return b;
}

/** Draws a piece, and returns what about it isn't geometry. */
export function buildProp(config: LevelConfig, piece: Prop, out: GeometryBuffer): Builder {
  out.placement = piece.placement;
  out.rigid = [piece.x, piece.z];
  const b = build(config, piece, out);
  out.placement = out.anchor = out.rigid = null;
  return b;
}

/**
 * Leave things about. Nothing here opens or closes anything, and there is always
 * room to get round it: what stands against a wall is shallow, and what stands in
 * the middle of a cell keeps clear of its edges.
 */
export function placeProps(
  layout: MazeLayout, seed: number, config: LevelConfig, start: { x: number; z: number } | undefined, plan?: Floorplan
): PropMap {
  const { cellSize: cs, nx, nz } = layout;
  const { kinds = {}, walls = 0.3, middles = 0.05, place = [] } = config.props ?? {};
  const random = makeSeededRandom(seed);
  const pieces: Prop[] = [];
  const faces = new Map<string, number>();
  const add = (kind: string, model: Model, x: number, z: number, angle: number, roll: number) => {
    const placement = facing(x, z, angle);
    const { solids, moving, lights } = build(config, { model, placement, roll }, null);
    pieces.push({ kind, model, x, z, placement, roll, solids, moving, lights });
  };

  const sorted = (stands: Model["stands"]) => {
    const list = Object.entries(kinds).flatMap(([kind, weight]) => {
      const model = modelOf(kind);
      if (!model) console.error(`There is no such thing as a ${kind}`);
      return model?.stands === stands ? [{ kind, model, weight }] : [];
    });
    const total = list.reduce((sum, e) => sum + e.weight, 0);
    return (roll: number) => {
      let at = roll * total;
      return list.find((e) => (at -= e.weight) < 0) ?? list[list.length - 1];
    };
  };
  const [against, standing] = [sorted("wall"), sorted("middle")];
  // Some parts of the place have collected more than others
  const crowd = blobs(seed ^ 0x3c0d, 3.5);
  // Partitions will do, if they're as tall as a room
  const solid = (kind: string) => kind === "full" || (kind === "half" && layout.wallHeight / 2 > 1.7);
  const doorAt = (axis: "x" | "z", line: number, along: number) => layout.segmentAt(axis, line, along)?.kind === "door";

  /** Straight things against a curved wall touch it where it sticks out the most. */
  const clear = (x: number, z: number, angle: number, half: number): [number, number] => {
    if (!layout.bend) return [x, z];
    const carrier = layout.bend.carry(x, z);
    const [ox, oz] = carrier.point(x, z);
    const [ux, uz] = carrier.direction(-Math.sin(angle), Math.cos(angle));
    let out = 0;
    for (const t of [-1, -0.5, 0.5, 1]) {
      const [wx, wz] = layout.bend.point(x + Math.cos(angle) * half * t, z + Math.sin(angle) * half * t);
      out = Math.max(out, (wx - ox) * ux + (wz - oz) * uz);
    }
    out = Math.min(out, 0.4);
    return [x - Math.sin(angle) * out, z + Math.cos(angle) * out];
  };
  const waiting = (x: number, z: number) => config.elevator?.cars.some(([a, b]) => Math.abs(a - x) <= 1 && Math.abs(b - z) <= 1);

  for (let x = 0; x < nx; x++) {
    for (let z = 0; z < nz; z++) {
      const region = plan?.region(x, z) ?? ".";
      const [cx, cz] = [(x + 0.5) * cs, (z + 0.5) * cs];
      const often = Math.max(0, crowd(x, z) * 2.6 - 0.45);
      const home = (start && Math.hypot(cx - start.x, cz - start.z) < cs * 0.8) || waiting(x, z);
      const sides = [
        { axis: "z", line: z, along: x, angle: 0 },
        { axis: "x", line: x + 1, along: z, angle: Math.PI / 2 },
        { axis: "z", line: z + 1, along: x, angle: Math.PI },
        { axis: "x", line: x, along: z, angle: -Math.PI / 2 },
      ] as const;
      const exits = sides.filter((s) => doorAt(s.axis, s.line, s.along)).length;
      let busy = 0;
      for (const { axis, line, along, angle } of sides) {
        const [roll, pick, slide, turn, piece] = [random(), random(), random(), random(), random()];
        const wall = layout.segmentAt(axis, line, along);
        if (!wall || !solid(wall.kind) || region === "#" || roll >= walls * often) continue;
        // Two at most, and not in the corner between two walls that both have something
        if (busy >= (exits ? 1 : 2) || home) continue;
        const chosen = against(pick);
        if (!chosen) continue;
        busy++;
        const { kind, model } = chosen;
        // Clear of whatever is on the walls to either side
        const room = Math.max(0, cs / 2 - 0.12 - model.half - (busy > 1 ? 0.9 : 0));
        const s = (slide * 2 - 1) * room;
        const [px, pz] = clear(cx + Math.sin(angle) * (cs / 2 - BACK) + Math.cos(angle) * s, cz - Math.cos(angle) * (cs / 2 - BACK) + Math.sin(angle) * s, angle, model.half);
        add(kind, model, px, pz, angle + ((turn * 2 - 1) * (model.loose ?? 0) * Math.PI) / 180, piece);
        const { solids } = pieces[pieces.length - 1];
        const key = `${axis},${line},${along},${angle === 0 || angle === -Math.PI / 2 ? 1 : -1}`;
        faces.set(key, Math.max(faces.get(key) ?? 0, solids.length ? Math.max(...solids.map(([, hi]) => hi[1])) : Infinity));
      }
      const [roll, pick, dx, dz, turn, piece] = [random(), random(), random(), random(), random(), random()];
      if (home || busy > 1 || exits > 0 || region === "#" || roll >= middles * often * 1.6) continue;
      const chosen = standing(pick);
      if (!chosen) continue;
      const { kind, model } = chosen;
      // Off to one side, so that there's a way past
      const room = Math.max(0, cs / 2 - 0.9 - Math.min(model.half, 0.8));
      const quarter = layout.segmentAt("x", x, z) || layout.segmentAt("x", x + 1, z) ? Math.PI / 2 : 0;
      add(kind, model, cx + (dx * 2 - 1) * room, cz + (dz * 2 - 1) * room, quarter + ((turn * 2 - 1) * (model.loose ?? 180) * Math.PI) / 180, piece);
    }
  }
  for (const [kind, x, z, turn = 0, roll = 0.5] of place) {
    const model = modelOf(kind);
    if (model) add(kind, model, x, z, (turn * Math.PI) / 180, roll);
    else console.error(`There is no such thing as a ${kind}`);
  }
  return { pieces, faces, gap: measure(layout, pieces) };
}

/** Distances are taken in the world, where the pieces keep their shape. */
function measure(layout: MazeLayout, pieces: Prop[]): PropMap["gap"] {
  const { cellSize: cs, bend } = layout;
  const index = new Map<string, Array<{ piece: Prop; carrier: Placement | null }>>();
  for (const piece of pieces) {
    const solids = piece.solids.filter(([lo]) => lo[1] < HEADROOM);
    if (!solids.length) continue;
    const reach = Math.max(...solids.flatMap(([lo, hi]) => [lo, hi].map((c) => Math.hypot(c[0], c[2])))) + 1;
    const entry = { piece: { ...piece, solids }, carrier: bend?.carry(piece.x, piece.z) ?? null };
    for (let i = Math.floor((piece.x - reach) / cs); i <= (piece.x + reach) / cs; i++) {
      for (let j = Math.floor((piece.z - reach) / cs); j <= (piece.z + reach) / cs; j++) {
        index.set(`${i},${j}`, [...(index.get(`${i},${j}`) ?? []), entry]);
      }
    }
  }
  return (x, z, feet) => {
    let best = Infinity;
    for (const { piece, carrier } of index.get(`${Math.floor(x / cs)},${Math.floor(z / cs)}`) ?? []) {
      const [px, pz] = carrier && bend ? carrier.inverse(...bend.point(x, z)) : [x, z];
      const [lx, lz] = piece.placement.inverse(px, pz);
      for (const [lo, hi] of piece.solids) {
        if (lo[1] > feet + HEADROOM || hi[1] < feet + 0.12) continue;
        best = Math.min(best, Math.hypot(Math.max(lo[0] - lx, 0, lx - hi[0]), Math.max(lo[2] - lz, 0, lz - hi[2])));
      }
    }
    return best;
  };
}
