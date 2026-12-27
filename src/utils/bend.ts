import { type BendConfig } from "../types/LevelConfig";
import { makeSeededRandom } from "./seededRandom";
import { Placement } from "./warp";

/** Metres it takes for the bends to come back outside a part without any, and in a level that repeats. */
const EASE = 14;
const EASE_REPEATING = 7;

/**
 * Bends a whole single-storey level, so that its hallways curve and no two are
 * the same width.
 *
 * Everything about the level is still worked out on a square plan: collision,
 * doors, light, saved positions. This only says where a point of the plan is in
 * the world. Unlike a Warp it is smooth, so walls come out as curves rather than
 * straight pieces with corners between them.
 */
export class Bend {
  private readonly scale: readonly [number, number];
  private readonly still?: readonly [number, number, number, number];
  private readonly period: number;
  private readonly waves: Array<{ to: 0 | 1; kx: number; kz: number; phase: number; reach: number }> = [];

  constructor(seed: number, { curve = 0.35, length = 30, uneven = 0.2, scale = [1, 1], period, still }: BendConfig, cellSize = 4) {
    const random = makeSeededRandom(seed);
    this.scale = scale;
    this.period = (period ?? 0) * cellSize;
    if (still) {
      const [x, z, w, d] = still.map((v) => v * cellSize);
      this.still = [x + w / 2, z + d / 2, w / 2, d / 2];
    }
    // Whole numbers of waves, so that they come round again
    const whole = (k: number) => {
      const one = (2 * Math.PI) / ((period ?? 0) * cellSize);
      return period ? Math.sign(k) * Math.max(1, Math.round(Math.abs(k) / one)) * one : k;
    };
    // A wave across one axis that travels along the other bends the lanes that run that
    // way. `slope` is how far over it leans them at the steepest: metres per metre.
    const wave = (to: 0 | 1, a: number, b: number, slope: number) => {
      const [along, across] = [a && whole(a), b && whole(b)];
      const [kx, kz] = to === 0 ? [across, along] : [along, across];
      this.waves.push({ to, kx, kz, phase: random() * Math.PI * 2, reach: slope / Math.max(Math.abs(along), Math.abs(across)) });
    };
    const k = (2 * Math.PI) / length;
    for (const to of [0, 1] as const) {
      const own = 0.85 + random() * 0.3;
      wave(to, k * own, 0, curve * 0.68);
      wave(to, k * own * 1.83, k * 0.31, curve * 0.32);
      // Along itself: lanes get wider and narrower
      wave(to, 0, k * (1.55 + random() * 0.5), uneven * 0.62);
      wave(to, 0, k * (3.1 + random() * 0.8), uneven * 0.38);
    }
  }

  /** How much bending there is at a point, and how that changes along x and z. */
  private ease(x: number, z: number): [number, number, number] {
    if (!this.still) return [1, 0, 0];
    const [cx, cz, hx, hz] = this.still;
    // Still in every repeat, if there are any
    const near = (d: number) => (this.period ? d - Math.round(d / this.period) * this.period : d);
    const [ox, oz] = [near(x - cx), near(z - cz)];
    const reach = this.period ? EASE_REPEATING : EASE;
    const [dx, dz] = [Math.max(0, Math.abs(ox) - hx), Math.max(0, Math.abs(oz) - hz)];
    const away = Math.hypot(dx, dz);
    if (away === 0) return [0, 0, 0];
    if (away >= reach) return [1, 0, 0];
    const t = away / reach;
    const slope = (6 * t * (1 - t)) / reach / away;
    return [t * t * (3 - 2 * t), slope * dx * Math.sign(ox), slope * dz * Math.sign(oz)];
  }

  /** Plan to world. */
  point(x: number, z: number): [number, number] {
    const out: [number, number] = [x, z];
    const [ease] = this.ease(x, z);
    for (const w of this.waves) out[w.to] += ease * w.reach * Math.sin(w.kx * x + w.kz * z + w.phase);
    return [out[0] * this.scale[0], out[1] * this.scale[1]];
  }

  /** World movement per metre of plan x, then per metre of plan z. */
  jacobian(x: number, z: number): [xx: number, zx: number, xz: number, zz: number] {
    const d = [1, 0, 0, 1];
    const [ease, ex, ez] = this.ease(x, z);
    for (const w of this.waves) {
      const at = w.kx * x + w.kz * z + w.phase;
      const [c, s] = [ease * w.reach * Math.cos(at), w.reach * Math.sin(at)];
      d[w.to] += c * w.kx + s * ex;
      d[2 + w.to] += c * w.kz + s * ez;
    }
    return [d[0] * this.scale[0], d[1] * this.scale[1], d[2] * this.scale[0], d[3] * this.scale[1]];
  }

  /** World to plan. */
  plan(wx: number, wz: number): [number, number] {
    let [x, z] = [wx / this.scale[0], wz / this.scale[1]];
    for (let i = 0; i < 12; i++) {
      const [px, pz] = this.point(x, z);
      const [dx, dz] = this.unbend(x, z, wx - px, wz - pz);
      x += dx;
      z += dz;
      if (Math.abs(dx) + Math.abs(dz) < 1e-7) break;
    }
    return [x, z];
  }

  /** A small step in the world as a step on the plan, from the plan point (x, z). */
  unbend(x: number, z: number, dx: number, dz: number): [number, number] {
    const [xx, zx, xz, zz] = this.jacobian(x, z);
    const det = xx * zz - xz * zx;
    return [(zz * dx - xz * dz) / det, (xx * dz - zx * dx) / det];
  }

  /** Which way something facing `yaw` on the plan is facing in the world. */
  yaw(x: number, z: number, yaw: number): number {
    const [xx, zx, xz, zz] = this.jacobian(x, z);
    const [dx, dz] = [-Math.sin(yaw), -Math.cos(yaw)];
    return Math.atan2(-(xx * dx + xz * dz), -(zx * dx + zz * dz));
  }
  planYaw(x: number, z: number, yaw: number): number {
    const [dx, dz] = this.unbend(x, z, -Math.sin(yaw), -Math.cos(yaw));
    return Math.atan2(-dx, -dz);
  }

  /** A plan-space surface normal as it ends up in the world. */
  normal(x: number, z: number, n: readonly [number, number, number]): [number, number, number] {
    const [xx, zx, xz, zz] = this.jacobian(x, z);
    const det = xx * zz - xz * zx;
    const [a, b] = [(zz * n[0] - zx * n[2]) / det, (xx * n[2] - xz * n[0]) / det];
    const s = 1 / Math.hypot(a, n[1], b);
    return [a * s, n[1] * s, b * s];
  }

  /** Moves something at (x, z) to where it belongs, turning it but keeping its shape. */
  carry(x: number, z: number): Placement {
    const [xx, zx, xz, zz] = this.jacobian(x, z);
    // The nearest pure rotation to the bend here
    const angle = Math.atan2(zx - xz, xx + zz);
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const [wx, wz] = this.point(x, z);
    return new Placement(cos, sin, wx - (cos * x - sin * z), wz - (sin * x + cos * z));
  }
}

/** Metres between the cuts made in anything flat so that it can follow a curve. */
const STEP = 4 / 3;

export interface Mesh {
  /** Position, normal, uv, light uv, colour, pbr: numbers per vertex for each. */
  streams: Array<{ data: number[]; size: number }>;
  index: number[];
}

/**
 * Cut every triangle along a grid, so that neighbours are always cut in the same
 * places and no cracks open between them. `skip` says which vertices belong to
 * things that keep their shape.
 */
export function cutToBend({ streams, index }: Mesh, skip: (vertex: number) => boolean): number[] {
  const position = streams[0].data;
  let triangles = index;
  for (const axis of [0, 2]) {
    const out: number[] = [];
    const cuts = new Map<string, number>();
    const between = (a: number, b: number, line: number): number => {
      const key = a < b ? `${a},${b},${line}` : `${b},${a},${line}`;
      const known = cuts.get(key);
      if (known !== undefined) return known;
      const [pa, pb] = [position[a * 3 + axis], position[b * 3 + axis]];
      const t = (line * STEP - pa) / (pb - pa);
      const made = position.length / 3;
      for (const { data, size } of streams) {
        for (let i = 0; i < size; i++) data.push(data[a * size + i] + (data[b * size + i] - data[a * size + i]) * t);
      }
      position[made * 3 + axis] = line * STEP;
      cuts.set(key, made);
      return made;
    };
    for (let i = 0; i < triangles.length; i += 3) {
      let polygon = [triangles[i], triangles[i + 1], triangles[i + 2]];
      if (skip(polygon[0])) {
        out.push(...polygon);
        continue;
      }
      const at = polygon.map((v) => position[v * 3 + axis] / STEP);
      const [lo, hi] = [Math.min(...at), Math.max(...at)];
      for (let line = Math.floor(lo + 1e-4) + 1; line < hi - 1e-4; line++) {
        const [below, above]: [number[], number[]] = [[], []];
        polygon.forEach((a, k) => {
          const b = polygon[(k + 1) % polygon.length];
          const [sa, sb] = [position[a * 3 + axis] / STEP - line, position[b * 3 + axis] / STEP - line];
          if (sa <= 1e-6) below.push(a);
          if (sa >= -1e-6) above.push(a);
          if ((sa < -1e-6 && sb > 1e-6) || (sa > 1e-6 && sb < -1e-6)) {
            const m = between(a, b, line);
            below.push(m);
            above.push(m);
          }
        });
        for (let k = 2; k < below.length; k++) out.push(below[0], below[k - 1], below[k]);
        polygon = above;
        if (polygon.length < 3) break;
      }
      for (let k = 2; k < polygon.length; k++) out.push(polygon[0], polygon[k - 1], polygon[k]);
    }
    triangles = out;
  }
  return triangles;
}
