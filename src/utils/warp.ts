/**
 * Bends a floor plan so that it stops looking like a grid.
 *
 * Levels are planned, lit and collided with in plan space, where every cell is
 * the same square. The warp moves the corners those cells share: rows and
 * columns get uneven widths, and long stretches of wall lean off square before
 * breaking to another angle. Walls stay straight from one corner to the next,
 * and every storey bends alike, so shafts and stairs still line up.
 */
export class Warp {
  readonly nx: number;
  readonly nz: number;
  readonly cellSize: number;
  /** World x, z of each corner, (nx + 1) * (nz + 1) of them. */
  private readonly nodes: Float64Array;
  /** Metres walked along each grid line up to each corner, for wallpaper. */
  private readonly walked: Record<"x" | "z", Float64Array>;

  constructor(nx: number, nz: number, cellSize: number, nodes: Float64Array) {
    this.nx = nx;
    this.nz = nz;
    this.cellSize = cellSize;
    this.nodes = nodes;
    const size = (nx + 1) * (nz + 1);
    this.walked = { x: new Float64Array(size), z: new Float64Array(size) };
    for (let i = 0; i <= nx; i++) for (let j = 0; j <= nz; j++) {
      const k = i * (nz + 1) + j;
      if (j > 0) this.walked.x[k] = this.walked.x[k - 1] + this.length("x", i, j - 1);
      if (i > 0) this.walked.z[k] = this.walked.z[k - nz - 1] + this.length("z", j, i - 1);
    }
  }

  private node(i: number, j: number): [number, number] {
    const k = (i * (this.nz + 1) + j) * 2;
    return [this.nodes[k], this.nodes[k + 1]];
  }

  /** Real length of the wall on a grid edge. */
  length(axis: "x" | "z", line: number, along: number): number {
    const [a, b] = axis === "x"
      ? [this.node(line, along), this.node(line, along + 1)]
      : [this.node(along, line), this.node(along + 1, line)];
    return Math.hypot(b[0] - a[0], b[1] - a[1]);
  }

  /** Metres along a grid line to the plan coordinate `s`. */
  measure(axis: "x" | "z", line: number, s: number): number {
    const cells = axis === "x" ? this.nz : this.nx;
    const along = Math.min(cells - 1, Math.max(0, Math.floor(s / this.cellSize)));
    const k = axis === "x" ? line * (this.nz + 1) + along : along * (this.nz + 1) + line;
    return this.walked[axis][k] + (s / this.cellSize - along) * this.length(axis, line, along);
  }

  /** Mean width and depth of a cell. */
  size(x: number, z: number): [number, number] {
    return [
      (this.length("z", z, x) + this.length("z", z + 1, x)) / 2,
      (this.length("x", x, z) + this.length("x", x + 1, z)) / 2,
    ];
  }

  private cellOf(px: number, pz: number): [number, number, number, number] {
    const { cellSize: cs } = this;
    const i = Math.min(this.nx - 1, Math.max(0, Math.floor(px / cs)));
    const j = Math.min(this.nz - 1, Math.max(0, Math.floor(pz / cs)));
    return [i, j, px / cs - i, pz / cs - j];
  }

  private bilinear(i: number, j: number, u: number, v: number) {
    const [a, b, c, d] = [this.node(i, j), this.node(i + 1, j), this.node(i, j + 1), this.node(i + 1, j + 1)];
    const at = (n: 0 | 1) => (a[n] * (1 - u) + b[n] * u) * (1 - v) + (c[n] * (1 - u) + d[n] * u) * v;
    const du = (n: 0 | 1) => (b[n] - a[n]) * (1 - v) + (d[n] - c[n]) * v;
    const dv = (n: 0 | 1) => (c[n] - a[n]) * (1 - u) + (d[n] - b[n]) * u;
    return { x: at(0), z: at(1), xu: du(0), zu: du(1), xv: dv(0), zv: dv(1) };
  }

  /** Plan to world. */
  point(px: number, pz: number): [number, number] {
    const { x, z } = this.bilinear(...this.cellOf(px, pz));
    return [x, z];
  }

  /** World movement per metre of plan x, then per metre of plan z. */
  jacobian(px: number, pz: number): [xx: number, zx: number, xz: number, zz: number] {
    const { xu, zu, xv, zv } = this.bilinear(...this.cellOf(px, pz));
    const { cellSize: cs } = this;
    return [xu / cs, zu / cs, xv / cs, zv / cs];
  }

  /** World metres straight out from a wall facing `axis`, per plan metre. */
  outward(axis: "x" | "z", px: number, pz: number): number {
    const [xx, zx, xz, zz] = this.jacobian(px, pz);
    return Math.abs(xx * zz - xz * zx) / (axis === "x" ? Math.hypot(xz, zz) : Math.hypot(xx, zx));
  }

  /** World to plan. */
  plan(wx: number, wz: number): [number, number] {
    const { nx, nz, cellSize: cs } = this;
    let [i, j] = this.hint;
    let best: [number, number] = [0, 0];
    let bestError = Infinity;
    for (let step = 0; step < nx + nz + 8; step++) {
      let [u, v] = [0.5, 0.5];
      for (let k = 0; k < 8; k++) {
        const c = this.bilinear(i, j, u, v);
        const [ex, ez] = [wx - c.x, wz - c.z];
        const det = c.xu * c.zv - c.xv * c.zu;
        const [du, dv] = [(ex * c.zv - ez * c.xv) / det, (ez * c.xu - ex * c.zu) / det];
        u += du;
        v += dv;
        // Far outside this cell only the direction matters
        if (Math.abs(u - 0.5) > 1.5 || Math.abs(v - 0.5) > 1.5 || Math.abs(du) + Math.abs(dv) < 1e-10) break;
      }
      const error = Math.max(0, -u, u - 1) + Math.max(0, -v, v - 1);
      if (error < bestError) {
        bestError = error;
        best = [(i + u) * cs, (j + v) * cs];
        this.hint = [i, j];
      }
      if (error < 1e-9) break;
      const ti = Math.min(nx - 1, Math.max(0, i + (u < 0 ? -1 : u > 1 ? 1 : 0)));
      const tj = Math.min(nz - 1, Math.max(0, j + (v < 0 ? -1 : v > 1 ? 1 : 0)));
      if (ti === i && tj === j) break;
      [i, j] = [ti, tj];
    }
    return best;
  }
  /** Where the last lookup ended up: the next one is nearly always beside it. */
  private hint: [number, number] = [0, 0];

  /** Local space for something against a wall: z straight out of it, x along it. */
  against(px: number, pz: number, inward: readonly [number, number]): Placement {
    const [xx, zx, xz, zz] = this.jacobian(px, pz);
    const [tx, tz] = [xx * inward[1] - xz * inward[0], zx * inward[1] - zz * inward[0]];
    const scale = 1 / Math.hypot(tx, tz);
    return new Placement(tx * scale, tz * scale, ...this.point(px, pz));
  }

  /**
   * Sets things down without bending them: a rigid move that carries the plan
   * point (px, pz) and the plan direction `along` to where the warp puts them.
   */
  place(px: number, pz: number, along: readonly [number, number]): Placement {
    const [xx, zx, xz, zz] = this.jacobian(px, pz);
    const tx = xx * along[0] + xz * along[1];
    const tz = zx * along[0] + zz * along[1];
    const scale = 1 / (Math.hypot(tx, tz) * Math.hypot(...along));
    const cos = (along[0] * tx + along[1] * tz) * scale;
    const sin = (along[0] * tz - along[1] * tx) * scale;
    const [x, z] = this.point(px, pz);
    return new Placement(cos, sin, x - (cos * px - sin * pz), z - (sin * px + cos * pz));
  }
}

/** A rotation about the vertical and a shift. */
export class Placement {
  readonly cos: number;
  readonly sin: number;
  readonly x: number;
  readonly z: number;

  constructor(cos: number, sin: number, x: number, z: number) {
    this.cos = cos;
    this.sin = sin;
    this.x = x;
    this.z = z;
  }

  point(x: number, z: number): [number, number] {
    return [this.x + this.cos * x - this.sin * z, this.z + this.sin * x + this.cos * z];
  }

  direction(x: number, z: number): [number, number] {
    return [this.cos * x - this.sin * z, this.sin * x + this.cos * z];
  }

  inverse(wx: number, wz: number): [number, number] {
    const [dx, dz] = [wx - this.x, wz - this.z];
    return [this.cos * dx + this.sin * dz, this.cos * dz - this.sin * dx];
  }
}

/** `amount` 0 leaves the grid square, 1 is as crooked as it stays walkable. */
export function makeWarp(nx: number, nz: number, cellSize: number, amount: number, random: () => number): Warp {
  const between = (lo: number, hi: number) => lo + random() * (hi - lo);

  // Every few lanes one is only corridor-wide, with broader ones beside it
  const lanes = (count: number) => {
    const widths = Array.from({ length: count }, () => between(0.85, 1.35));
    for (let i = Math.floor(between(1, 3)); i < count; i += Math.floor(between(3, 6))) {
      widths[i] = between(0.6, 0.7);
      if (i + 1 < count) widths[i + 1] = between(1.1, 1.5);
    }
    const lines = [0];
    for (const w of widths) lines.push(lines[lines.length - 1] + (1 + (w - 1) * amount) * cellSize);
    return lines;
  };
  // Walls run straight between these, and break to a new angle at them
  const breaks = (count: number) => {
    const at = [0];
    while (count - at[at.length - 1] > 5) at.push(at[at.length - 1] + Math.floor(between(3, 6)));
    return [...at, count];
  };
  const [xs, zs] = [lanes(nx), lanes(nz)];
  const [bx, bz] = [breaks(nx), breaks(nz)];
  // Mostly whole rows of corners sliding along themselves, first one way and then
  // the other: that leans walls hard over without pinching the rooms between them
  const slide = (list: number[]) => {
    const first = random() < 0.5 ? 0 : 1;
    return list.map((_, i) => ((i + first) % 2 ? 1 : -1) * between(0.3, 0.65));
  };
  const [slideX, slideZ] = [slide(bz), slide(bx)];
  const shifts = bx.map((_, a) => bz.map((_, b) => [slideX[b] + between(-0.4, 0.4), slideZ[a] + between(-0.4, 0.4)]));

  const span = (list: number[], lines: number[], i: number): [number, number] => {
    const k = list.findIndex((_, n) => i <= list[n + 1]);
    const [a, b] = [lines[list[k]], lines[list[k + 1]]];
    return [k, (lines[i] - a) / (b - a)];
  };
  for (let reach = amount * cellSize * 1.15; ; reach *= 0.9) {
    const nodes = new Float64Array((nx + 1) * (nz + 1) * 2);
    for (let i = 0; i <= nx; i++) for (let j = 0; j <= nz; j++) {
      const [a, u] = span(bx, xs, i);
      const [b, v] = span(bz, zs, j);
      for (const n of [0, 1]) {
        const shift =
          (shifts[a][b][n] * (1 - u) + shifts[a + 1][b][n] * u) * (1 - v) +
          (shifts[a][b + 1][n] * (1 - u) + shifts[a + 1][b + 1][n] * u) * v;
        nodes[(i * (nz + 1) + j) * 2 + n] = (n === 0 ? xs[i] : zs[j]) + shift * reach;
      }
    }
    const warp = new Warp(nx, nz, cellSize, nodes);
    if (reach < 0.05 || walkable(warp)) return warp;
  }
}

/** No cell pinched too tight to walk through or furnish. */
function walkable(warp: Warp): boolean {
  const { nx, nz, cellSize: cs } = warp;
  for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) for (const u of [0.001, 0.999]) for (const v of [0.001, 0.999]) {
    const [px, pz] = [(i + u) * cs, (j + v) * cs];
    const [xx, zx, xz, zz] = warp.jacobian(px, pz);
    const square = (xx * zz - xz * zx) / (Math.hypot(xx, zx) * Math.hypot(xz, zz));
    if (square < 0.7 || warp.outward("x", px, pz) < 0.5 || warp.outward("z", px, pz) < 0.5) return false;
  }
  return true;
}
