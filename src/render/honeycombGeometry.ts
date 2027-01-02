import * as THREE from "three";
import {
  around, DOOR_RADIUS, FACE, FACES, hasSpandrel, OUT, OVER, sidesOf, STAIRS, STANDING,
  type Cell, type Honeycomb,
} from "../utils/honeycomb";
import { add, apply, column, dot, fromColumns, mul, reach, scale, shift, unit, type M4, type V4 } from "../utils/lorentz";
import { drawName, drawTally } from "./chalk";

type Vec3 = [number, number, number];
/** Where the light comes from, in the first cube's terms. There's no sun, but a print has one. */
const LIGHT = new THREE.Vector3(0.42, 0.8, 0.55).normalize();
const FIFTH = (2 * Math.PI) / 5;

/** Triangles in a cube's own terms, flat where they should be: see honeycombMaterial.ts. */
class Drawing {
  private position: number[] = [];
  private at: number[] = [];
  private half: number[] = [];
  private near: number[] = [];
  private ink: number[] = [];
  private index: number[] = [];
  private light: THREE.Vector3;
  private dim: number;
  wood = 0;

  constructor(light: THREE.Vector3, dim: number) {
    this.light = light;
    this.dim = dim;
  }

  /** `out` is roughly which way it faces, or which way each corner does. `half` is its size, if it has edges to go over. */
  quad(p: V4[], out: Vec3 | Vec3[], half: [number, number] = [0, 0], near: number[] = [0, 0, 0, 0], drawn = 0, tone = 1, at?: Array<[number, number]>) {
    const normals = (Array.isArray(out[0]) ? out : [out]) as Vec3[];
    const lit = normals.map((n) => (0.68 + 0.36 * new THREE.Vector3(...n).normalize().dot(this.light)) * this.dim * tone);
    const first = this.position.length / 3;
    const [w, h] = half;
    const uv = at ?? [[-w, -h], [w, -h], [w, h], [-w, h]];
    p.forEach((v, i) => {
      this.position.push(v[0] / v[3], v[1] / v[3], v[2] / v[3]);
      this.at.push(...uv[i]);
      this.half.push(...half);
      this.near.push(...near);
      this.ink.push(lit[i % lit.length], this.wood, drawn);
    });
    // Only from the front: the cube on the other side of a wall draws its own
    const [a, b, c] = [0, 1, p.length - 1].map((i) => new THREE.Vector3().fromArray(this.position, (first + i) * 3));
    const front = b.sub(a).cross(c.sub(a)).dot(new THREE.Vector3(...normals[0])) >= 0;
    for (let i = 1; i < p.length - 1; i++) this.index.push(first, first + (front ? i : i + 1), first + (front ? i + 1 : i));
  }

  /** A box in a frame of its own, in units: from one corner to the other. */
  box(frame: M4, [x0, y0, z0]: Vec3, [x1, y1, z1]: Vec3, metres: number, tone = 1) {
    const p = (x: number, y: number, z: number) => apply(frame, unit([x, y, z, Math.sqrt(1 + x * x + y * y + z * z)], true));
    const dir = (x: number, y: number, z: number): Vec3 => apply(frame, [x, y, z, 0]).slice(0, 3) as Vec3;
    const [w, h, d] = [(x1 - x0) * metres / 2, (y1 - y0) * metres / 2, (z1 - z0) * metres / 2];
    this.quad([p(x0, y0, z1), p(x1, y0, z1), p(x1, y1, z1), p(x0, y1, z1)], dir(0, 0, 1), [w, h], undefined, 0, tone);
    this.quad([p(x0, y0, z0), p(x1, y0, z0), p(x1, y1, z0), p(x0, y1, z0)], dir(0, 0, -1), [w, h], undefined, 0, tone);
    this.quad([p(x1, y0, z0), p(x1, y0, z1), p(x1, y1, z1), p(x1, y1, z0)], dir(1, 0, 0), [d, h], undefined, 0, tone);
    this.quad([p(x0, y0, z0), p(x0, y0, z1), p(x0, y1, z1), p(x0, y1, z0)], dir(-1, 0, 0), [d, h], undefined, 0, tone);
    this.quad([p(x0, y1, z0), p(x1, y1, z0), p(x1, y1, z1), p(x0, y1, z1)], dir(0, 1, 0), [w, d], undefined, 0, tone);
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    const set = (name: string, data: number[], size: number) => g.setAttribute(name, new THREE.Float32BufferAttribute(data, size));
    set("position", this.position, 3);
    set("aAt", this.at, 2);
    set("aHalf", this.half, 2);
    set("aNear", this.near, 4);
    set("aInk", this.ink, 3);
    g.setIndex(this.index);
    return g;
  }
}

const direction = (v: V4): Vec3 => [v[0], v[1], v[2]];
const lightIn = ({ frame }: Cell) => {
  // Carry the light over from the first cube without turning it
  const v = reach(column(frame, 3));
  const m = mul(shift(-v[0], -v[1], -v[2]), frame);
  return new THREE.Vector3(...[0, 1, 2].map((c) => m[c * 4] * LIGHT.x + m[c * 4 + 1] * LIGHT.y + m[c * 4 + 2] * LIGHT.z) as Vec3);
};

/** At the middle of the edge between two faces: along it, up off the first, and back across it. */
function edgeFrame(f: number, s: number): M4 {
  const axis = 3 - (f >> 1) - (s >> 1);
  const where = unit(FACES.reduce((v, k) => (k === f || k === s ? add(v, [0, 1, 2, 3].map((i) => (i === k >> 1 ? (k & 1 ? -FACE : FACE) : 0)) as V4) : v), [0, 0, 0, 1] as V4), true);
  const flat = (v: V4) => unit(add(v, where, dot(v, where)));
  const [up, back] = [flat(scale(OUT[f], -1)), flat(scale(OVER[f][s], -1))];
  const right: V4 = [0, 1, 2, 3].map((i) => (i === axis ? 1 : 0)) as V4;
  const cross = up[1] * back[2] - up[2] * back[1], cross2 = up[2] * back[0] - up[0] * back[2], cross3 = up[0] * back[1] - up[1] * back[0];
  return fromColumns(scale(right, Math.sign([cross, cross2, cross3][axis]) || 1), up, back, where);
}

function drawStairs(out: Drawing, f: number, s: number, m: number) {
  const edge = edgeFrame(f, s);
  const { deep, half, steps } = STAIRS;
  const each = deep / steps;
  // `a` out along one face and `b` out along the other, `x` along the edge between them
  const p = (x: number, a: number, b: number): V4 => {
    const along = mul(edge, shift(x / m, 0, 0));
    return column(mul(along, shift(0, (b * Math.sin(FIFTH)) / m, (a + b * Math.cos(FIFTH)) / m)), 3);
  };
  const [ex, up, back] = [column(edge, 0), column(edge, 1), column(edge, 2)].map(direction);
  const minus = (v: Vec3): Vec3 => [-v[0], -v[1], -v[2]];
  const over = up.map((v, i) => back[i] * Math.sin(FIFTH) - v * Math.cos(FIFTH)) as Vec3;
  for (let i = 0; i < steps; i++) {
    const [a0, a1, b0, b1] = [deep - i * each, deep - (i + 1) * each, i * each, (i + 1) * each];
    out.quad([p(-half, a0, b1), p(half, a0, b1), p(half, a1, b1), p(-half, a1, b1)], up, [half, each / 2], undefined, 0, 1.08);
    out.quad([p(-half, a0, b0), p(half, a0, b0), p(half, a0, b1), p(-half, a0, b1)], over, [half, each / 2], undefined, 0, 0.86);
    for (const side of [-1, 1]) {
      const x = side * half;
      out.quad([p(x, a1, 0), p(x, a0, 0), p(x, a0, b1), p(x, a1, b1)], side > 0 ? ex : minus(ex), [0, 0], undefined, 0, 0.72,
        [[a1, 0], [a0, 0], [a0, b1], [a1, b1]]);
    }
  }
}

/** A round one. There's no wrong way up to come at it. */
function drawDoor(out: Drawing, f: number, m: number) {
  const N = 48;
  const at = (angle: number, r: number, h: number): V4 =>
    column(mul(mul(STANDING[f], shift((Math.cos(angle) * r) / m, 0, (Math.sin(angle) * r) / m)), shift(0, h / m, 0)), 3);
  const facing = (angle: number, tilt: number): Vec3 => {
    const [r, u, b] = [0, 1, 2].map((i) => column(STANDING[f], i));
    return [0, 1, 2].map((i) => (r[i] * Math.cos(angle) + b[i] * Math.sin(angle)) * tilt + u[i] * (1 - Math.abs(tilt))) as Vec3;
  };
  const R = DOOR_RADIUS;
  // Radius, height, which way it leans, tone, wood
  const profile: Array<[number, number, number, number, number]> = [
    [R + 0.24, 0, 0.9, 0.7, 0], [R + 0.2, 0.13, 0, 1.02, 0], [R + 0.02, 0.13, -0.9, 0.6, 0], [R, 0.03, 0, 0.72, 1],
    [R - 0.1, 0.05, 0, 0.86, 1], [0.62, 0.05, 0.6, 0.5, 1], [0.58, 0.09, 0, 0.95, 1], [0.2, 0.09, 0.4, 0.55, 1], [0.17, 0.15, 0.5, 1.0, 0], [0.08, 0.2, 0, 1.1, 0], [0, 0.21, 0, 1, 0],
  ];
  for (let i = 0; i < N; i++) {
    const [a, b] = [(i / N) * 2 * Math.PI, ((i + 1) / N) * 2 * Math.PI];
    for (let k = 0; k < profile.length - 1; k++) {
      const [r0, h0, lean, tone, wood] = profile[k];
      const [r1, h1] = profile[k + 1];
      out.wood = wood;
      // Twelve boards, light and dark, with the joints in shadow
      const board = wood && k === 4 ? 0.88 + 0.16 * ((Math.floor(i / 4) * 5) % 3) / 2 : 1;
      out.quad([at(a, r0, h0), at(b, r0, h0), at(b, r1, h1), at(a, r1, h1)], facing((a + b) / 2, lean), [0, 0], undefined, 0, tone * board,
        k < 3
          ? [[a * R, r0 - h0], [b * R, r0 - h0], [b * R, r1 - h1], [a * R, r1 - h1]]
          : [[Math.cos(a) * r0, Math.sin(a) * r0], [Math.cos(b) * r0, Math.sin(b) * r0], [Math.cos(b) * r1, Math.sin(b) * r1], [Math.cos(a) * r1, Math.sin(a) * r1]]);
    }
    if (i % 4 === 0) {
      out.wood = 1;
      const w = 0.012;
      const j = (r: number, side: number) => at(a + (side * w) / r, r, 0.054);
      out.quad([j(R - 0.1, -1), j(R - 0.1, 1), j(0.63, 1), j(0.63, -1)], facing(a, 0), [0, 0], undefined, 0, 0.25);
    }
  }
  out.wood = 0;
}

/** Something to stop at, where the floor ends and there's nothing round the corner. */
function drawRailing(out: Drawing, f: number, s: number, m: number) {
  const edge = edgeFrame(f, s);
  const [in_, high, long] = [0.38, 0.95, 2.35];
  const post = (x: number, w: number, y0: number, y1: number) => {
    const at = mul(mul(edge, shift(x / m, 0, 0)), shift(0, 0, in_ / m));
    out.box(at, [-w / m, y0 / m, -w / m], [w / m, y1 / m, w / m], m, 0.95);
  };
  const N = 9;
  for (let i = -N; i <= N; i++) {
    const x = (i / N) * long;
    if (i % N === 0) post(x, 0.085, 0, high + 0.12);
    else {
      post(x, 0.045, 0, 0.12);
      post(x, 0.022, 0.12, 0.4);
      post(x, 0.042, 0.4, 0.56);
      post(x, 0.022, 0.56, high);
    }
  }
  const pieces = 6;
  for (let i = 0; i < pieces; i++) {
    const at = mul(mul(edge, shift((((i + 0.5) / pieces) * 2 - 1) * long / m, 0, 0)), shift(0, 0, in_ / m));
    const l = long / pieces / m * 1.03;
    out.box(at, [-l, (high - 0.045) / m, -0.07 / m], [l, (high + 0.045) / m, 0.07 / m], m, 1.05);
    out.box(at, [-l, 0, -0.06 / m], [l, 0.06 / m, 0.06 / m], m, 0.9);
  }
}

/** Something round the end of a wall, which would otherwise have no thickness. */
function drawNosing(out: Drawing, f: number, s: number, m: number) {
  const edge = edgeFrame(f, s);
  const pieces = 6;
  const long = 3.42;
  for (let i = 0; i < pieces; i++) {
    const at = mul(edge, shift((((i + 0.5) / pieces) * 2 - 1) * long / m, 0, 0));
    const l = long / pieces / m * 1.03;
    out.box(at, [-l, -0.09 / m, -0.09 / m], [l, 0.09 / m, 0.09 / m], m, 0.9);
  }
}

/** Fills in the corner of an open face between two sides, which makes an arch of it whichever of them is the floor. */
function drawSpandrel(out: Drawing, open: number, a: number, b: number) {
  const N = 10;
  const thick = 0.045;
  const v = (f: number, k: number): number[] => [0, 1, 2].map((i) => (i === f >> 1 ? (f & 1 ? -k : k) : 0));
  const on = (p: number, q: number, deep: number): V4 => {
    const [x, y, z] = [v(open, FACE), v(a, p), v(b, q)].reduce((s, w) => s.map((t, i) => t + w[i]), [0, 0, 0]);
    return add(unit([x, y, z, 1], true), OUT[open], -deep);
  };
  const r = FACE * 0.4;
  const inside = scale(OUT[open], -1);
  const point = (i: number): [number, number] => {
    const t = (i / N) * (Math.PI / 2);
    return [FACE - r + r * Math.cos(t), FACE - r + r * Math.sin(t)];
  };
  for (let i = 0; i < N; i++) {
    const [[p0, q0], [p1, q1]] = [point(i), point(i + 1)];
    const uv = ([p, q]: [number, number]): [number, number] => [p * 5, q * 5];
    out.quad([on(FACE, FACE, thick), on(p0, q0, thick), on(p1, q1, thick)], direction(inside), [0, 0], undefined, 0, 0.98, [uv([FACE, FACE]), uv([p0, q0]), uv([p1, q1])]);
    const toward = add(v(a, -(p0 + p1)).concat(0) as V4, v(b, -(q0 + q1)).concat(0) as V4);
    out.quad([on(p0, q0, thick), on(p1, q1, thick), on(p1, q1, 0), on(p0, q0, 0)], direction(toward), [0, 0], undefined, 0, 0.8, [[i * 0.17, 0], [i * 0.17 + 0.17, 0], [i * 0.17 + 0.17, 0.19], [i * 0.17, 0.19]]);
  }
}

/** One cube and what's in it. */
export function drawCell(comb: Honeycomb, c: number): THREE.BufferGeometry {
  const { cells, scale: m } = comb;
  const cell = cells[c];
  const out = new Drawing(lightIn(cell), Math.pow(0.9, cell.away));
  const wide = FACE * 1.2 * m;
  for (const f of FACES) {
    const sides = sidesOf(f);
    if (!cell.solid[f]) {
      const [a, , b] = sides;
      for (const p of [a, a ^ 1]) for (const q of [b, b ^ 1]) if (hasSpandrel(cells, c, f, p, q)) drawSpandrel(out, f, p, q);
      continue;
    }
    const [a, , b] = sides;
    const fifths = sides.map((s) => around(cells, c, f, s).fifths);
    const p = (x: number, y: number): V4 => {
      const v = [0, 0, 0, 1] as V4;
      v[f >> 1] = f & 1 ? -FACE : FACE;
      v[a >> 1] = x * FACE;
      v[b >> 1] = y * FACE;
      return v;
    };
    // The corners come from the positive end of each axis, and `sides` goes positive then negative
    out.quad([p(-1, -1), p(1, -1), p(1, 1), p(-1, 1)], direction(scale(OUT[f], -1)), [wide, wide], fifths.map((n) => (n === 1 ? 1 : n === 2 ? 0.35 : 0.02)), 1);
    if (cell.door[f]) drawDoor(out, f, m);
    sides.forEach((s, i) => {
      if (cell.stairs[f][s] && s > f) drawStairs(out, f, s, m);
      if (fifths[i] < 4) return;
      drawRailing(out, f, s, m);
      drawNosing(out, f, s, m);
    });
  }
  return out.build();
}

/** Chalk on a round door, the same from all four sides. */
export function drawMarks(face: number, m: number, count: number, name: string | undefined, seed: number) {
  const SIZE = 1024;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  const px = SIZE / 3;
  for (let side = 0; side < 4; side++) {
    ctx.setTransform(1, 0, 0, 1, SIZE / 2, SIZE / 2);
    ctx.rotate((side * Math.PI) / 2);
    // Up is towards the middle of the door
    const dab = (y: number, k: number) => (x0: number, x1: number, y0: number, y1: number) =>
      ctx.fillRect(x0 * k * px, (y - y1 * k) * px, (x1 - x0) * k * px, (y1 - y0) * k * px);
    drawTally(count, seed, dab(1.1, 0.95));
    if (name) drawName(name, seed, dab(0.92, 1.25));
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.anisotropy = 8;
  texture.flipY = false;
  const p = (x: number, z: number) => column(mul(mul(STANDING[face], shift(x / m, 0, z / m)), shift(0, 0.062 / m, 0)), 3);
  const out = new Drawing(LIGHT, 1);
  const up = direction(column(STANDING[face], 1));
  const h = DOOR_RADIUS;
  const N = 6; // a few pieces, so that it lies on the door
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      const [x0, x1, z0, z1] = [i, i + 1, j, j + 1].map((k) => (k / N) * 2 * h - h);
      const at: Array<[number, number]> = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
      out.quad(at.map(([x, z]) => p(x, z)), up, [0, 0], undefined, 0, 1, at);
    }
  }
  return { geometry: out.build(), texture };
}

/** Somebody. In metres from between their feet, facing −z, in pieces that swing. */
export function drawFigure(m: number) {
  const point = ([x, y, z]: Vec3): V4 => column(shift(x / m, y / m, z / m), 3);
  const piece = (profile: Array<[y: number, rx: number, rz: number]>, [cx, cz]: [number, number], tone: number, first = 0, last = profile.length - 1) => {
    const out = new Drawing(new THREE.Vector3(0.45, 0.65, 0.6).normalize(), 1);
    const N = 20;
    const round = (t: number, k: number): Vec3 => {
      const [[y0, x0, z0], [y1, x1, z1]] = [profile[Math.max(0, k - 1)], profile[Math.min(profile.length - 1, k + 1)]];
      const [, rx, rz] = profile[k];
      return [Math.cos(t) / Math.max(rx, 0.02) * 0.1, -(x1 + z1 - x0 - z0) / (y1 - y0) * 0.5, Math.sin(t) / Math.max(rz, 0.02) * 0.1];
    };
    for (let k = first; k < last; k++) {
      const [[y0, x0, z0], [y1, x1, z1]] = [profile[k], profile[k + 1]];
      for (let i = 0; i < N; i++) {
        const [a, b] = [i, i + 1].map((n) => (n / N) * 2 * Math.PI);
        const at = (t: number, y: number, rx: number, rz: number): V4 => point([cx + Math.cos(t) * rx, y, cz + Math.sin(t) * rz]);
        out.quad([at(a, y0, x0, z0), at(b, y0, x0, z0), at(b, y1, x1, z1), at(a, y1, x1, z1)],
          [round(a, k), round(b, k), round(b, k + 1), round(a, k + 1)], [0, 0], undefined, 0, tone,
          [[a * 0.15, y0], [b * 0.15, y0], [b * 0.15, y1], [a * 0.15, y1]]);
      }
    }
    return out.build();
  };
  // No faces, and no hands either: they were never drawn
  const whole: Array<[y: number, rx: number, rz: number]> = [
    [0.86, 0.13, 0.1], [0.98, 0.165, 0.115], [1.12, 0.15, 0.105], [1.28, 0.185, 0.12], [1.4, 0.2, 0.115], [1.47, 0.13, 0.08], [1.5, 0.055, 0.055],
    [1.55, 0.05, 0.055], [1.57, 0.06, 0.07], [1.63, 0.083, 0.1], [1.7, 0.085, 0.102], [1.76, 0.066, 0.08], [1.795, 0.03, 0.035], [1.8, 0, 0],
  ];
  const neck = 7;
  const limb = (x: number, top: number, bottom: number, wide: number) => piece([
    [top, wide * 0.6, wide * 0.6], [top - 0.05, wide, wide], [(top + bottom) / 2, wide * 0.72, wide * 0.75], [bottom + 0.12, wide * 0.55, wide * 0.6], [bottom + 0.04, wide * 0.62, wide], [bottom, wide * 0.5, wide * 0.8],
  ], [x, 0], 0.72);
  return {
    // Rounded off inside the head, for when that isn't on straight
    body: piece([...whole.slice(0, neck + 1), [1.59, 0.048, 0.053], [1.62, 0.03, 0.033], [1.635, 0, 0]], [0, 0], 0.82),
    /** It turns on the top of the neck. */
    head: { geometry: piece(whole, [0, 0], 0.82, neck), from: whole[neck][0] },
    /** Each with how high it hangs from, and which way it swings. */
    limbs: [
      { geometry: limb(-0.085, 0.92, 0, 0.082), from: 0.9, swing: 1 }, { geometry: limb(0.085, 0.92, 0, 0.082), from: 0.9, swing: -1 },
      { geometry: limb(-0.235, 1.44, 0.78, 0.05), from: 1.4, swing: -0.8 }, { geometry: limb(0.235, 1.44, 0.78, 0.05), from: 1.4, swing: 0.8 },
    ],
  };
}
