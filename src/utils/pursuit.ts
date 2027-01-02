import { around, FACES, OUT, sidesOf, STANDING, type Honeycomb, type Standing, type Walker } from "./honeycomb";
import { add, apply, column, dot, invert, mul, shift, unit, type M4, type V4 } from "./lorentz";

type Triple = { x: number; y: number; z: number };

const CHEST = 1.2;
/** How far the light reaches anybody, and how much of its edge counts. */
const REACH = 13;
const EDGE = 0.9;
/** Metres either side of the middle that still gets somebody up the stairs. */
const LINED_UP = 0.3;

/** Metres between whoever everything is drawn from and somebody's feet, or the same height up them as `eye`. */
export const apart = (body: M4, m: number, eye: number | null) => {
  const p = column(eye === null ? body : mul(body, shift(0, eye / m, 0)), 3);
  return Math.asinh(Math.hypot(p[0], p[1], p[2])) * m;
};

/** Metres between the feet of two people in the same cube. */
export const between = (a: M4, b: M4, m: number) => Math.acosh(Math.max(1, -dot(column(a, 3), column(b, 3)))) * m;

/** Whether the light is on them. The same sum the light itself does, in honeycombMaterial.ts. */
export function inTorch(body: M4, m: number, from: Triple, to: Triple): boolean {
  return [0.5, CHEST, 1.65].some((y) => {
    const p = apply(shift(-from.x / m, -from.y / m, -from.z / m), column(mul(body, shift(0, y / m, 0)), 3));
    const d = Math.hypot(p[0], p[1], p[2]);
    return Math.asinh(d) * m < REACH && p[0] * to.x + p[1] * to.y + p[2] * to.z > EDGE * d;
  });
}

/** The way from any floor to any other, for somebody who doesn't mind which way is down. */
export class Pursuit {
  private comb: Honeycomb;
  /** For each face of each cube, the floors next to it on foot, and over which edge. */
  private ways: Array<Array<{ side: number; to: number }>>;
  private steps: Int32Array;
  private order: number[] = [];
  private from = -1;

  constructor(comb: Honeycomb) {
    this.comb = comb;
    const { cells } = comb;
    this.steps = new Int32Array(cells.length * 6);
    this.ways = cells.flatMap((cell, c) => FACES.map((f) => !cell.solid[f] ? [] : sidesOf(f).flatMap((side) => {
      if (cell.solid[side]) return cell.stairs[f][side] ? [{ side, to: c * 6 + side }] : [];
      const next = around(cells, c, f, side);
      return next.fifths <= 3 ? [{ side, to: next.cell * 6 + next.face }] : [];
    })));
  }

  private measure({ cell, face }: Walker) {
    const from = cell * 6 + face;
    if (from === this.from) return;
    this.from = from;
    this.steps.fill(-1);
    this.steps[from] = 0;
    this.order = [from];
    for (const k of this.order) {
      for (const { to } of this.ways[k]) {
        if (this.steps[to] >= 0) continue;
        this.steps[to] = this.steps[k] + 1;
        this.order.push(to);
      }
    }
  }

  /**
   * Takes somebody towards somebody else, turning first if they have to. False if there's no
   * way. `detour` is how many more seconds they'll go by way of the middle of the floor,
   * which has nothing on it, having walked into the side of some stairs.
   */
  advance(walker: Walker, goal: Walker, speed: number, delta: number, state: { detour: number }, turning = 7): boolean {
    const way = this.toward(walker, goal);
    if (!way) return false;
    state.detour -= delta;
    const off = walker.bearing(state.detour > 0 ? column(STANDING[walker.face], 3) : way);
    walker.turn(Math.sign(off) * Math.min(Math.abs(off), delta * turning));
    if (speed > 0 && Math.abs(off) < 0.5 && !walker.move(0, -speed * delta) && state.detour < -0.5) state.detour = 0.9;
    return true;
  }

  /** What to walk towards, in the cube they're in, to get to somebody else. Null if there's no way. */
  private toward(walker: Walker, goal: Walker): V4 | null {
    this.measure(goal);
    const here = walker.cell * 6 + walker.face;
    if (this.steps[here] < 0) return null;
    if (this.steps[here] === 0) return column(goal.at, 3);
    const { side } = this.ways[here].reduce((best, way) => (this.steps[way.to] < this.steps[best.to] ? way : best));
    // Stairs only go up the middle, so cross the floor by way of the middle too
    if (walker.astray(side) > LINED_UP) return column(STANDING[walker.face], 3);
    return OUT[side];
  }

  /** The middle of a floor about this many floors away, or as near to that as there is. */
  within(walker: Walker, least: number, most: number): Standing {
    this.measure(walker);
    const clear = this.order.filter((k) => !this.comb.cells[Math.floor(k / 6)].door[k % 6]);
    const some = clear.filter((k) => this.steps[k] >= least && this.steps[k] <= most);
    const k = some.length ? some[Math.floor(Math.random() * some.length)] : clear[clear.length - 1] ?? this.order[0];
    return { cell: Math.floor(k / 6), face: k % 6, at: STANDING[k % 6] };
  }

  /** Whether there's nothing but air between the two of them. */
  sees(a: Walker, b: Walker): boolean {
    const { cells, scale: m } = this.comb;
    let c = a.cell;
    let p = a.above(CHEST);
    let q = apply(mul(invert(cells[c].frame), cells[b.cell].frame), b.above(CHEST));
    const n = Math.ceil((Math.acosh(Math.max(1, -dot(p, q))) * m) / 0.25);
    for (let i = 1; i <= n; i++) {
      // Straight lines stay straight, and nobody is counting how evenly these are spaced
      let at = unit(add(p, add(q, p, -1), i / n), true);
      for (let hops = 0; hops < 3; hops++) {
        const out = FACES.find((f) => dot(at, OUT[f]) > 1e-6);
        if (out === undefined) break;
        const next = cells[c].solid[out] ? null : cells[c].next[out];
        if (!next) return false;
        const back = invert(next.frame);
        [p, q, at] = [apply(back, p), apply(back, q), apply(back, at)];
        c = next.cell;
      }
    }
    return true;
  }
}
