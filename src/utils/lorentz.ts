/**
 * Hyperbolic space as the sheet x² + y² + z² − w² = −1, w > 0, and moving about in it as
 * 4×4 matrices that keep that form. Distances are in units of the space's own curvature.
 * Matrices are column-major, like three's: right, up, back, and where.
 */
export type V4 = [number, number, number, number];
export type M4 = number[];

export const dot = (a: V4, b: V4) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2] - a[3] * b[3];
export const add = (a: V4, b: V4, k = 1): V4 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k, a[3] + b[3] * k];
export const scale = (a: V4, k: number): V4 => [a[0] * k, a[1] * k, a[2] * k, a[3] * k];
/** To length one: a direction, or if `where`, a place. */
export const unit = (a: V4, where = false): V4 => scale(a, 1 / Math.sqrt(Math.abs(where ? -dot(a, a) : dot(a, a))));

export const IDENTITY: M4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
export const column = (m: M4, i: number): V4 => [m[i * 4], m[i * 4 + 1], m[i * 4 + 2], m[i * 4 + 3]];
export const fromColumns = (...c: V4[]): M4 => c.flat();

export function mul(a: M4, b: M4): M4 {
  const out = new Array<number>(16);
  for (let c = 0; c < 16; c += 4) {
    for (let r = 0; r < 4; r++) out[c + r] = a[r] * b[c] + a[4 + r] * b[c + 1] + a[8 + r] * b[c + 2] + a[12 + r] * b[c + 3];
  }
  return out;
}

export const apply = (m: M4, v: V4): V4 =>
  [0, 1, 2, 3].map((r) => m[r] * v[0] + m[4 + r] * v[1] + m[8 + r] * v[2] + m[12 + r] * v[3]) as V4;

/** The way back. No need to solve anything: it's the transpose, with some signs. */
export function invert(m: M4): M4 {
  const out = new Array<number>(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) out[c * 4 + r] = m[r * 4 + c] * ((c === 3) === (r === 3) ? 1 : -1);
  return out;
}

/** Straight ahead for |(x, y, z)|, in that direction, without turning. */
export function shift(x: number, y: number, z: number): M4 {
  const d = Math.hypot(x, y, z);
  if (d < 1e-12) return [...IDENTITY];
  const u = [x / d, y / d, z / d];
  const [c, s] = [Math.cosh(d), Math.sinh(d)];
  const out = new Array<number>(16);
  for (let j = 0; j < 3; j++) {
    for (let i = 0; i < 3; i++) out[j * 4 + i] = (i === j ? 1 : 0) + (c - 1) * u[i] * u[j];
    out[j * 4 + 3] = out[12 + j] = s * u[j];
  }
  out[15] = c;
  return out;
}

/** How far and which way a place is from the origin: what `shift` would need. */
export function reach([x, y, z, w]: V4): [number, number, number] {
  const s = Math.hypot(x, y, z);
  const k = s < 1e-12 ? 1 : Math.asinh(s) / s;
  return w > 0 ? [x * k, y * k, z * k] : [0, 0, 0];
}

/** Turn on the spot, about a direction of length one. */
export function turn([x, y, z]: [number, number, number], angle: number): M4 {
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const t = 1 - c;
  return [
    t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0,
    t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0,
    t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0,
    0, 0, 0, 1,
  ];
}

/** The angle a turn on the spot goes through, and what it's about. */
export function untwist(m: M4): { axis: [number, number, number]; angle: number } {
  const angle = Math.acos(Math.max(-1, Math.min(1, (m[0] + m[5] + m[10] - 1) / 2)));
  const v = [m[6] - m[9], m[8] - m[2], m[1] - m[4]];
  const d = Math.hypot(v[0], v[1], v[2]);
  return d < 1e-9 ? { axis: [0, 1, 0], angle: 0 } : { axis: [v[0] / d, v[1] / d, v[2] / d], angle };
}
