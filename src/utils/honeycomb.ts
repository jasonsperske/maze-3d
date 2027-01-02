import { type HyperbolicConfig } from "../types/LevelConfig";
import { makeSeededRandom } from "./seededRandom";
import {
  add, apply, column, dot, fromColumns, invert, mul, reach, scale, shift, turn, unit,
  type M4, type V4,
} from "./lorentz";

/**
 * A grid of cubes in hyperbolic space. Five of them fit around every edge instead of
 * four, so their corners are 72° and there is more room in every direction than there
 * should be. Every solid face is somebody's floor.
 *
 * Faces are 0–5: +x, −x, +y, −y, +z, −z, in the cube's own terms. Two cubes needn't agree.
 */

/** From the middle of a cube to a face: sinh² of it is the cosine of the angle at the edges. */
const HALF = Math.asinh(Math.sqrt(Math.cos((2 * Math.PI) / 5)));
/** The same where straight lines are straight (Klein's model), where a cube is a cube. */
export const FACE = Math.tanh(HALF);
const FIFTH = (2 * Math.PI) / 5;

export const FACES = [0, 1, 2, 3, 4, 5];
const axisOf = (f: number) => f >> 1;
const signOf = (f: number) => (f & 1 ? -1 : 1);
export const NAMES = ["east", "west", "upper", "lower", "south", "north"];
export const sidesOf = (f: number) => FACES.filter((s) => axisOf(s) !== axisOf(f));

const along = (axis: number, k = 1): V4 => [0, 1, 2, 3].map((i) => (i === axis ? k : 0)) as V4;
/** Which way is out through each face. Inside the cube, everything is on the negative side of all six. */
export const OUT = FACES.map((f): V4 => add(along(axisOf(f), signOf(f) * Math.cosh(HALF)), along(3, Math.sinh(HALF))));
/** Within one face, which way is out over the edge it shares with another. */
export const OVER = FACES.map((f) => FACES.map((s): V4 => (axisOf(f) === axisOf(s) ? [0, 0, 0, 0] : unit(add(OUT[s], OUT[f], -dot(OUT[s], OUT[f]))))));
const corner = (k: number): V4 => unit([FACE * (k & 1 ? 1 : -1), FACE * (k & 2 ? 1 : -1), FACE * (k & 4 ? 1 : -1), 1], true);

/** Standing in the middle of a face: right, up, back, and where. */
export const STANDING = FACES.map((f): M4 => {
  const [a, b] = [(axisOf(f) + 1) % 3, (axisOf(f) + 2) % 3];
  // Up is in, so a, up, ±b is right-handed one way on one side and the other on the other
  return fromColumns(along(a), scale(OUT[f], -1), along(b, signOf(f)), apply(shift(...(along(axisOf(f), signOf(f) * HALF).slice(0, 3) as [number, number, number])), along(3)));
});

export interface Next {
  cell: number;
  /** Their name for each face, by ours, if they'd been carried straight over from here. */
  names: number[];
  /** From their terms to ours. */
  frame: M4;
}

export interface Cell {
  /** From this cube's terms to the first one's. */
  frame: M4;
  next: Array<Next | null>;
  solid: boolean[];
  /** The door on each face, if there is one. */
  door: Array<string | null>;
  /** stairs[f][s]: in the corner between two faces. Down one is up the other. */
  stairs: boolean[][];
  /** Whether it's part of the hall, and if not how many rooms away. */
  away: number;
}

export interface HoneycombDoor {
  id: string;
  cell: number;
  face: number;
  /** A face next to it that somebody can stand on. */
  from: number;
}

export interface Honeycomb {
  cells: Cell[];
  doors: HoneycombDoor[];
  start: Standing;
  /** Metres to one unit of curvature. */
  scale: number;
}

/** Somebody's feet: on which face of which cube, and facing down −z of a frame that lies on it. */
export interface Standing {
  cell: number;
  face: number;
  at: M4;
}

// In metres
export const STAIRS = { deep: 1.7, half: 0.95, steps: 8 };
export const DOOR_RADIUS = 1.5;
/** Where a corner of an open face is filled in, how far out from the middle of the edge. */
export const SPANDREL = 2.05;
const BODY = 0.3;
const CLEAR = 0.8; // walls lean in: 72° is not 90°
const RAIL = 0.7;
const STEP = 0.05;
/** How steep the stairs are, and how far over somebody on them is: halfway from one floor to the other, whichever they came from. */
const SLANT = (Math.PI - FIFTH) / 2;
/** From the line the stairs are cut along to the edges of the steps, which is what they stand on. */
const NOSE = (STAIRS.deep / STAIRS.steps) * Math.sin(SLANT);
/** Halfway up, by distance from the corner. Here one staircase turns into the other. */
const HALFWAY = STAIRS.deep * (1 - Math.sin(FIFTH / 2) * Math.cos(SLANT));

const opposite = (f: number) => f ^ 1;
const same = (a: V4, b: V4) => -dot(a, b) < 1.001;

/**
 * The first solid surface somebody comes to on walking off face `f` over the edge it
 * shares with `s`, and how many fifths of the way round the edge it is.
 */
export function around(cells: Cell[], cell: number, f: number, s: number): { fifths: number; cell: number; face: number; frame: M4 } {
  let [c, floor, side] = [cell, f, s];
  let frame = shift(0, 0, 0);
  for (let fifths = 1; ; fifths++) {
    if (cells[c].solid[side]) return { fifths, cell: c, face: side, frame };
    const n = cells[c].next[side]!;
    // Carried over, the floor is still the floor. It's just the wall we came through that's behind us.
    [c, side, floor] = [n.cell, n.names[floor], n.names[opposite(side)]];
    frame = mul(frame, n.frame);
    void floor;
  }
}

function lay(random: () => number, config: HyperbolicConfig): Cell[] {
  const cells: Cell[] = [];
  const put = (frame: M4, away: number) => {
    cells.push({
      frame, away, next: FACES.map(() => null), solid: FACES.map(() => true),
      door: FACES.map(() => null), stairs: FACES.map(() => FACES.map(() => false)),
    });
    return cells.length - 1;
  };
  const beside = (c: number, f: number) =>
    mul(cells[c].frame, shift(...(along(axisOf(f), signOf(f) * 2 * HALF).slice(0, 3) as [number, number, number])));
  const find = (frame: M4) => cells.findIndex((c) => same(column(c.frame, 3), column(frame, 3)));

  // The hall: all twenty cubes that meet at one corner
  const middle = corner(7);
  put(shift(0, 0, 0), 0);
  for (let i = 0; i < cells.length; i++) {
    for (const f of FACES) {
      const frame = beside(i, f);
      const touches = Array.from({ length: 8 }, (_, k) => same(apply(frame, corner(k)), middle)).some(Boolean);
      if (touches && find(frame) < 0) put(frame, 0);
    }
  }
  const hall = cells.length;
  const passages = new Set<string>();
  // And rooms off it, and rooms off those
  for (let tries = 0; cells.length < hall + (config.rooms ?? 60) && tries < 5000; tries++) {
    const c = Math.floor(random() * cells.length);
    const f = Math.floor(random() * 6);
    const frame = beside(c, f);
    if (cells[c].away >= (config.depth ?? 4) || find(frame) >= 0) continue;
    const added = put(frame, cells[c].away + 1);
    passages.add(`${c},${added}`);
  }

  cells.forEach((cell, c) => {
    for (const f of FACES) {
      const frame = beside(c, f);
      const n = find(frame);
      if (n < 0) continue;
      const theirs = invert(cells[n].frame);
      const twist = mul(theirs, frame);
      const names = FACES.map((g) => {
        const v = apply(twist, along(axisOf(g), signOf(g)));
        const axis = [0, 1, 2].reduce((best, i) => (Math.abs(v[i]) > Math.abs(v[best]) ? i : best), 0);
        return axis * 2 + (v[axis] > 0 ? 0 : 1);
      });
      cell.next[f] = { cell: n, names, frame: mul(invert(cell.frame), cells[n].frame) };
    }
  });
  const open = (c: number, f: number) => {
    const n = cells[c].next[f]!;
    cells[c].solid[f] = cells[n.cell].solid[n.names[opposite(f)]] = false;
  };
  cells.forEach((cell, c) => {
    for (const f of FACES) {
      const n = cell.next[f];
      if (!n || n.cell < c) continue;
      const roll = random();
      const both = c < hall && n.cell < hall;
      if (both ? roll > (config.ledges ?? 0.3) : passages.has(`${c},${n.cell}`) || roll < 0.3) open(c, f);
    }
  });
  return cells;
}

/** The same level every time for the same seed. */
export function generateHoneycomb(seed: number, config: HyperbolicConfig): Honeycomb {
  const random = makeSeededRandom(seed);
  const cells = lay(random, config);
  const metres = (config.cell ?? 4.4) / (2 * HALF);

  const id = (c: number, f: number) => c * 6 + f;
  const parent = cells.flatMap((_, c) => FACES.map((f) => id(c, f)));
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  const shuffled = <T,>(list: T[]): T[] => {
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
  };
  const faces = cells.flatMap((cell, c) => FACES.filter((f) => cell.solid[f]).map((f) => [c, f] as const));

  // Doors before stairs: a door needs the whole wall
  const wanted: Array<readonly [number, number]> = [];
  for (const [c, f] of shuffled([...faces])) {
    if (wanted.length >= (config.doors ?? 40)) break;
    if (cells[c].door.some(Boolean) || !sidesOf(f).some((s) => cells[c].solid[s])) continue;
    cells[c].door[f] = `door-${c}-${NAMES[f]}`;
    wanted.push([c, f]);
  }

  // Ways there are to get about already, and stairs until there's a way to everywhere
  for (const [c, f] of faces) {
    for (const s of sidesOf(f)) {
      const to = around(cells, c, f, s);
      if (to.fifths === 2 || to.fifths === 3) parent[root(id(c, f))] = root(id(to.cell, to.face));
    }
  }
  const corners = shuffled(faces.flatMap(([c, f]) => sidesOf(f).filter((s) => s > f && cells[c].solid[s] && !cells[c].door[f] && !cells[c].door[s]).map((s) => [c, f, s] as const)));
  const climb = (c: number, f: number, s: number) => {
    cells[c].stairs[f][s] = cells[c].stairs[s][f] = true;
    parent[root(id(c, f))] = root(id(c, s));
  };
  for (const [c, f, s] of corners) if (root(id(c, f)) !== root(id(c, s))) climb(c, f, s);
  for (const [c, f, s] of corners) if (!cells[c].stairs[f][s] && random() < (config.stairs ?? 0.12)) climb(c, f, s);

  // Start in the hall, on the ground with the most of the level to be reached from it, and the most to be seen
  const size = new Map<number, number>();
  for (const [c, f] of faces) size.set(root(id(c, f)), (size.get(root(id(c, f))) ?? 0) + 1);
  const outlook = ([c, f]: readonly [number, number]) => sidesOf(f).reduce((n, s) => {
    // The middle of the hall is over whichever sides have more of the hall behind them
    const beyond = cells[c].next[s];
    return n + (cells[c].stairs[f][s] ? 1 : 0) + (!cells[c].solid[s] && beyond && cells[beyond.cell].away === 0 && around(cells, c, f, s).fifths < 4 ? 2 : 0);
  }, 0);
  const [home] = faces
    .filter(([c, f]) => cells[c].away === 0 && !cells[c].door[f])
    .sort((a, b) => size.get(root(id(...b)))! - size.get(root(id(...a)))! || outlook(b) - outlook(a) || id(...a) - id(...b));
  const reachable = (c: number, f: number) => cells[c].solid[f] && root(id(c, f)) === root(id(...home));

  const doors: HoneycombDoor[] = [];
  for (const [c, f] of wanted) {
    const from = sidesOf(f).find((s) => reachable(c, s));
    if (from === undefined) cells[c].door[f] = null;
    else doors.push({ id: cells[c].door[f]!, cell: c, face: f, from });
  }
  doors.sort((a, b) => a.cell - b.cell || a.face - b.face);

  // Facing the middle of the hall
  const at = STANDING[home[1]];
  const middle = apply(invert(at), apply(invert(cells[home[0]].frame), corner(7)));
  return { cells, doors, scale: metres, start: { cell: home[0], face: home[1], at: mul(at, turn([0, 1, 0], Math.atan2(-middle[0], -middle[2]))) } };
}

/** Exactly on the face, and exactly upright, whatever the arithmetic has done to it. */
function settle(at: M4, face: number): M4 {
  const n = OUT[face];
  const where = column(at, 3);
  const p = unit(add(where, n, -dot(where, n)), true);
  const flat = (v: V4) => {
    const t = add(v, n, -dot(v, n));
    return add(t, p, dot(t, p));
  };
  const right = unit(flat(column(at, 0)));
  const back = flat(column(at, 2));
  return fromColumns(right, scale(n, -1), unit(add(back, right, -dot(back, right))), p);
}

/** Tips somebody forwards in the direction (x, z), so that what was ahead is up. */
const tip = (x: number, z: number, angle: number) => turn([-z, 0, x].map((v) => v) as [number, number, number], angle);

/** Walks about in a honeycomb. Down is whatever they're standing on. */
export class Walker {
  cell: number;
  face: number;
  at: M4;
  /** Metres up the stairs. */
  height = 0;
  /** Where they were upright before a change of down, from where they are now. Whoever draws it lets go of it slowly. */
  lean: M4 = shift(0, 0, 0);
  /** Metres off either floor, halfway up the stairs: where the two of them are as far away as each other. */
  private readonly peak: number;
  /** How often down has changed. */
  changes = 0;
  readonly comb: Honeycomb;

  constructor(comb: Honeycomb, { cell, face, at }: Standing) {
    this.comb = comb;
    this.peak = Math.atanh(Math.tan(FIFTH / 2) * Math.sinh(HALFWAY / comb.scale)) * comb.scale;
    this.cell = cell;
    this.face = face;
    this.at = settle(at, face);
    this.height = this.climbed();
  }

  /** Metres to the edge shared with `s`, and metres along it from its middle. */
  private from(s: number, at = this.at): [away: number, along: number] {
    const p = column(at, 3);
    const d = Math.asinh(-dot(p, OVER[this.face][s]));
    const third = 3 - axisOf(this.face) - axisOf(s);
    return [d * this.comb.scale, Math.asinh(p[third] / Math.cosh(d)) * this.comb.scale];
  }

  /** Which way that edge is, in their own terms: right, and back. */
  private toward(s: number, at = this.at): [number, number] {
    const u = OVER[this.face][s];
    const [x, z] = [dot(u, column(at, 0)), dot(u, column(at, 2))];
    const d = Math.hypot(x, z) || 1;
    return [x / d, z / d];
  }

  /** The side they are on the stairs to, if they are. */
  private climbing(): number | undefined {
    return sidesOf(this.face).find((s) => {
      if (!this.comb.cells[this.cell].stairs[this.face][s]) return false;
      const [away, side] = this.from(s);
      return away < STAIRS.deep && Math.abs(side) < STAIRS.half;
    });
  }

  private climbed(): number {
    const s = this.climbing();
    return s === undefined ? 0 : ((STAIRS.deep - Math.max(this.from(s)[0], HALFWAY)) / (STAIRS.deep - HALFWAY)) * this.peak;
  }

  /** On the stairs, down is halfway between the two floors. */
  private slant(): M4 {
    const s = this.climbing();
    return s === undefined ? shift(0, 0, 0) : tip(...this.toward(s), SLANT);
  }

  /** Feet on the ground or the edges of the steps, and upright by their own idea of it. */
  private stood(): M4 {
    const lift = NOSE * Math.min(1, this.height / 0.4);
    return mul(mul(mul(this.at, shift(0, this.height / this.comb.scale, 0)), this.slant()), shift(0, lift / this.comb.scale, 0));
  }

  private blocked(to: M4): boolean {
    const { cells } = this.comb;
    const here = cells[this.cell];
    return sidesOf(this.face).some((s) => {
      const [[away, side], [was, wasSide]] = [this.from(s, to), this.from(s)];
      if (here.stairs[this.face][s] && away < STAIRS.deep && Math.abs(side) < STAIRS.half + BODY) {
        const wide = STAIRS.half - 0.2;
        return Math.abs(side) > wide && !(was < STAIRS.deep && Math.abs(wasSide) > wide && Math.abs(wasSide) < STAIRS.half + BODY);
      }
      if (away >= was) return false;
      if (here.solid[s]) return away < CLEAR;
      if (around(cells, this.cell, this.face, s).fifths > 3) return away < RAIL;
      return away < BODY && Math.abs(side) > SPANDREL && Math.abs(side) >= Math.abs(wasSide) - 0.02 && this.filled(s, side);
    });
  }

  /** Whether the corner of an open face, off to one side of somebody going through it, is filled in. */
  private filled(s: number, side: number): boolean {
    const third = 3 - axisOf(this.face) - axisOf(s);
    return hasSpandrel(this.comb.cells, this.cell, s, this.face, third * 2 + (side > 0 ? 0 : 1));
  }

  private step(x: number, z: number): boolean {
    const m = this.comb.scale;
    const stairs = this.climbing();
    if (stairs !== undefined) {
      // They walk up the slope, and `at` is only what's under them on the floor
      const [ux, uz] = this.toward(stairs);
      const less = (x * ux + z * uz) * (1 - Math.cos(SLANT));
      [x, z] = [x - ux * less, z - uz * less];
    }
    const to = mul(this.at, shift(x / m, 0, z / m));
    if (this.blocked(to)) return false;
    const before = this.at;
    const slant = this.slant();
    let by: M4 | undefined;
    this.at = to;
    const cell = this.comb.cells[this.cell];
    for (const s of sidesOf(this.face)) {
      const [away, side] = this.from(s);
      const climbing = cell.stairs[this.face][s] && Math.abs(side) < STAIRS.half;
      if (climbing ? away >= HALFWAY || away >= this.from(s, before)[0] : away >= 0) continue;
      const [fx, fz] = this.toward(s);
      if (climbing) {
        const up = this.peak / m;
        by = tip(fx, fz, Math.PI - FIFTH);
        // Nobody on the stairs notices this. Upright is the same from either side.
        this.at = mul(mul(mul(this.at, shift(0, up, 0)), by), shift(0, -up, 0));
        const below = this.face;
        this.face = s;
        // As far down this side as they'd got past the middle on that one
        const [dx, dz] = this.toward(below);
        const off = (this.from(below)[0] - (2 * HALFWAY - away)) / m;
        this.at = mul(settle(this.at, s), shift(dx * off, 0, dz * off));
      } else {
        const next = around(this.comb.cells, this.cell, this.face, s);
        by = tip(fx, fz, Math.PI - FIFTH * next.fifths);
        this.at = mul(invert(next.frame), mul(this.at, by));
        this.cell = next.cell;
        this.face = next.face;
      }
      break;
    }
    this.at = settle(this.at, this.face);
    this.height = this.climbed();
    const still = stairs !== undefined && this.climbing() !== undefined;
    if (still || (!by && stairs === this.climbing())) return true;
    const was = by ? mul(invert(by), slant) : slant;
    this.lean = mul(mul(invert(this.slant()), was), this.lean);
    this.changes++;
    return true;
  }

  /** Walk this many metres to the right and back. False if something was in the way of some of it. */
  move(x: number, z: number): boolean {
    const n = Math.ceil(Math.hypot(x, z) / STEP);
    let free = true;
    for (let i = 0; i < n; i++) {
      // The frame is carried along as it tips, so ahead stays ahead
      if (this.step(x / n, z / n)) continue;
      free = false;
      const [ax, az] = this.toward(sidesOf(this.face)[0]);
      const [a, b] = [(x * ax + z * az) / n, (z * ax - x * az) / n];
      if (Math.abs(a) > 1e-6) this.step(a * ax, a * az);
      if (Math.abs(b) > 1e-6) this.step(-b * az, b * ax);
    }
    return free;
  }

  turn(angle: number) {
    this.at = settle(mul(this.at, turn([0, 1, 0], angle)), this.face);
  }

  /** Somewhere else altogether. */
  put({ cell, face, at }: Standing) {
    this.cell = cell;
    this.face = face;
    this.at = settle(at, face);
    this.height = this.climbed();
    this.lean = shift(0, 0, 0);
    this.changes++;
  }

  /** How far to turn to face somewhere, in this cube's terms. Left is positive. */
  bearing(to: V4): number {
    const [x, z] = [dot(to, column(this.at, 0)), dot(to, column(this.at, 2))];
    return Math.hypot(x, z) < 1e-6 ? 0 : Math.atan2(-x, -z);
  }

  /** Metres from the line straight up the middle of the floor to the edge shared with `s`. */
  astray(s: number): number {
    return Math.abs(this.from(s)[1]);
  }

  /** Somewhere on the line straight up from their feet, this many metres up, whichever way they are leaning. */
  above(metres: number): V4 {
    return column(mul(this.stood(), shift(0, metres / this.comb.scale, 0)), 3);
  }

  /** Feet on the stairs, and leaning. */
  body(): M4 {
    return mul(this.stood(), this.lean);
  }

  /** The door they could open from here, if they're looking (x, y, z in their own terms) at it or standing on it. */
  door(look: [number, number, number]): HoneycombDoor | null {
    const m = this.comb.scale;
    const chest = mul(this.stood(), shift(0, 1.2 / m, 0));
    for (const door of this.comb.doors) {
      if (door.cell !== this.cell) continue;
      const [p, n] = [column(chest, 3), OUT[door.face]];
      const off = Math.asinh(-dot(p, n)) * m;
      const foot = unit(add(p, n, -dot(p, n)), true);
      const out = Math.acosh(Math.max(1, -dot(foot, column(STANDING[door.face], 3)))) * m;
      if (off > 1.7 || out > DOOR_RADIUS + 0.4) continue;
      if (door.face === this.face) return door;
      const facing = look[0] * dot(n, column(chest, 0)) + look[1] * dot(n, column(chest, 1)) + look[2] * dot(n, column(chest, 2));
      if (facing > 0.3) return door;
    }
    return null;
  }
}

/** Whether an open face has the corner between two of its sides filled in, which makes an arch of it from both. */
export function hasSpandrel(cells: Cell[], c: number, open: number, a: number, b: number): boolean {
  const n = cells[c].next[open];
  if (!n || cells[c].solid[open]) return false;
  const held = (f: number) => cells[c].solid[f] && cells[n.cell].solid[n.names[f]];
  return held(a) && held(b);
}

const EXACT = 1e3;
const round = (v: number) => Math.round(v * EXACT) / EXACT || 0;

/** Three numbers for where somebody is and three for which way up, from the first cube. */
export function toState(comb: Honeycomb, { cell, at }: Standing, pitch = 0) {
  const whole = mul(mul(comb.cells[cell].frame, at), turn([1, 0, 0], pitch));
  const v = reach(column(whole, 3));
  const m = mul(shift(-v[0], -v[1], -v[2]), whole);
  // three's "YXZ"
  const x = Math.asin(-Math.max(-1, Math.min(1, m[9])));
  const level = Math.abs(m[9]) < 0.9999999;
  const [y, z] = level ? [Math.atan2(m[8], m[10]), Math.atan2(m[1], m[5])] : [Math.atan2(-m[2], m[0]), 0];
  return {
    position: { x: round(v[0] * comb.scale), y: round(v[1] * comb.scale), z: round(v[2] * comb.scale) },
    rotation: { x: round(x), y: round(y), z: round(z) },
  };
}

type Triple = { x: number; y: number; z: number };

/** And back, to the nearest floor that agrees. Undefined if it's nowhere in here. */
export function fromState(comb: Honeycomb, position: Triple, rotation: Triple): { standing: Standing; pitch: number } | undefined {
  const m = comb.scale;
  const whole = mul(
    shift(position.x / m, position.y / m, position.z / m),
    mul(mul(turn([0, 1, 0], rotation.y), turn([1, 0, 0], rotation.x)), turn([0, 0, 1], rotation.z))
  );
  let best: { cell: number; face: number; at: M4; upright: number } | undefined;
  comb.cells.forEach((c, cell) => {
    const at = mul(invert(c.frame), whole);
    const p = column(at, 3);
    if (FACES.some((f) => dot(p, OUT[f]) > 0.004)) return;
    for (const face of FACES) {
      if (!c.solid[face] || dot(p, OUT[face]) < -0.004) continue;
      const upright = -dot(column(at, 1), OUT[face]);
      if (!best || upright > best.upright) best = { cell, face, at, upright };
    }
  });
  if (!best || !(best.upright > 0)) return undefined;
  const { cell, face, at } = best;
  const pitch = Math.asin(Math.max(-1, Math.min(1, dot(column(at, 2), OUT[face]))));
  return { standing: { cell, face, at: settle(at, face) }, pitch };
}

/** Beside a door with their back to it, as somebody would be who had just come through. */
export function entrance(comb: Honeycomb, door: HoneycombDoor): Standing {
  const at = STANDING[door.from];
  const p = OVER[door.from][door.face];
  // From the middle of the floor, towards the door until it's this close
  const facing = turn([0, 1, 0], Math.atan2(-dot(p, column(at, 0)), -dot(p, column(at, 2))));
  const middle = Math.asinh(-dot(column(at, 3), p));
  const by = middle - 1.35 / comb.scale;
  return { cell: door.cell, face: door.from, at: settle(mul(mul(mul(at, facing), shift(0, 0, -by)), turn([0, 1, 0], Math.PI)), door.from) };
}

/** Every door with a way to it, as backrooms.zone wants to hear about them. */
export function listHoneycombDoors(comb: Honeycomb, seed: number) {
  return comb.doors.map((door) => ({
    id: door.id,
    label: `${NAMES[door.face]} face, cube ${door.cell}`,
    dest_url: `${window.location.origin}${window.location.pathname}?hash=${btoa(JSON.stringify({ seed, ...toState(comb, entrance(comb, door)) }))}`,
  }));
}
