import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { HEADINGS, Frame, type V3 } from "../utils/frame";
import { CORNERS, type Piece, type Stack } from "../utils/stackGenerator";
import { type Placement, type Warp } from "../utils/warp";
import { type GeometryBuffer, type PropStyle } from "./geometryBuffer";
import { type BakeLight } from "./lightmapBaker";

export type Box = [min: V3, max: V3];

export const mat = (hex: string, roughness: number, metalness = 0): PropStyle => ({
  color: new THREE.Color(hex), roughness, metalness,
});
export const glow = (hex: string, emissive: number): PropStyle => ({ color: new THREE.Color(hex), roughness: 0.4, emissive });

// Whatever was on the showroom floor in 2002
const UPHOLSTERY = ["#8d7c62", "#5f6b4c", "#6d3a34", "#4a5468", "#a08a68", "#6e5a48"];
const SILVER = mat("#8f8f8c", 0.45, 0.3);
const BLACK = mat("#1c1c1c", 0.5);
const PUTTY = mat("#c9c0a4", 0.6);
const SCREEN_OFF = mat("#15191a", 0.12);
const BRASS = mat("#9a7b3f", 0.35, 0.8);
const SHADE = "#ffd9a0";
const SHADE_OFF = mat("#c9bb98", 0.8);
const NO_SIGNAL = "#1c3cff";
const CARDBOARD = mat("#a07c50", 0.95);
const TAPE = mat("#b8a074", 0.5);

/**
 * Builds one piece in its own space: origin on the wall at floor level, x along
 * the wall, z out into the room. Run without `out` it only reports what the
 * collision and the light bake need to know.
 */
/** Something written on a piece, in its own space, readable from where z is growing. */
export interface Label {
  text: string;
  /** Corners in the world's plan, bottom left first and anticlockwise. */
  corners: [V3, V3, V3, V3];
  ink: string;
  paper: string;
  lit: boolean;
  placement: Placement;
}

/** Part of a piece that something else is going to move. */
export interface Moving {
  kind: "drum" | "display" | "ticket";
  at: V3;
  size: number;
}

export class Builder {
  readonly labels: Label[] = [];
  readonly moving: Moving[] = [];
  readonly solids: Box[] = [];
  readonly shades: Box[] = [];
  readonly lights: BakeLight[] = [];
  /** Where the piece stands; solids are in its own space, lights and shades in the plan's. */
  readonly placement: Placement;
  private warp: Pick<Warp, "plan">;
  private frame: Frame;
  private out: GeometryBuffer | null;
  private dark: boolean;
  /** Drop what can't be made out from across the building. */
  readonly coarse: boolean;

  constructor(floor: number, placement: Placement, warp: Pick<Warp, "plan">, out: GeometryBuffer | null, dark: boolean, coarse: boolean) {
    this.placement = placement;
    this.warp = warp;
    this.dark = dark;
    this.coarse = coarse;
    this.frame = new Frame([0, floor, 0], 2);
    this.out = out;
  }

  /** Something that glows, unless this is a corner where nothing works. */
  lamp(hex: string, emissive: number, off = SHADE_OFF): PropStyle {
    return this.dark ? off : glow(hex, emissive);
  }

  /** Volume the player can't walk into; `shade` also blocks baked light. */
  occupy(a: V3, b: V3, shade = true) {
    const box = this.frame.bounds(a, b);
    this.solids.push(box);
    if (shade) this.blockLight(a, b);
  }
  blockLight(a: V3, b: V3) {
    const [lo, hi] = this.frame.bounds(a, b);
    const spots = [[lo[0], lo[2]], [lo[0], hi[2]], [hi[0], lo[2]], [hi[0], hi[2]]].map(([x, z]) => this.toPlan(x, z));
    const [xs, zs] = [spots.map((s) => s[0]), spots.map((s) => s[1])];
    this.shades.push([[Math.min(...xs), lo[1], Math.min(...zs)], [Math.max(...xs), hi[1], Math.max(...zs)]]);
  }
  private toPlan(x: number, z: number) {
    return this.warp.plan(...this.placement.point(x, z));
  }

  /** Light the piece by the carpet in front of it; its own footprint is in shadow. */
  litFrom(x: number, z: number) {
    const [px, pz] = this.toPlan(x, z);
    if (this.out) this.out.anchor = [px, this.frame.origin[1], pz];
  }

  box(a: V3, b: V3, s: PropStyle) {
    if (this.out) this.out.box(...this.frame.bounds(a, b), s);
  }
  soft(a: V3, b: V3, radius: number, s: PropStyle) {
    if (!this.out) return;
    if (this.coarse) return this.box(a, b, s);
    const size = a.map((v, i) => b[i] - v);
    // One bevel is plenty: the normals are smooth, and there are hundreds of these
    const g = new RoundedBoxGeometry(size[0], size[1], size[2], 1, Math.min(radius, ...size.map((v) => v / 2.01)));
    this.out.geometry(g, this.frame.matrix((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2), s, [0, 1, 0]);
    g.dispose();
  }
  cylinder(x: number, y0: number, y1: number, z: number, r0: number, r1: number, s: PropStyle, sides = 14) {
    if (!this.out) return;
    const g = new THREE.CylinderGeometry(r1, r0, y1 - y0, this.coarse ? 5 : sides);
    this.out.geometry(g, this.frame.matrix(x, (y0 + y1) / 2, z), s, [0, 1, 0]);
    g.dispose();
  }
  /** Like a cylinder, but lying along z: a porthole, a clock, a wheel seen from the front. */
  disc(x: number, y: number, z0: number, z1: number, r: number, s: PropStyle, sides = 18) {
    if (!this.out) return;
    const g = new THREE.CylinderGeometry(r, r, z1 - z0, this.coarse ? 6 : sides).rotateX(Math.PI / 2);
    this.out.geometry(g, this.frame.matrix(x, y, (z0 + z1) / 2), s, [0, 1, 0]);
    g.dispose();
  }
  /** Pipe, hose, rope or bent steel through some points. */
  tube(points: V3[], r: number, s: PropStyle, sides = 6) {
    if (!this.out) return;
    const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), false, "centripetal");
    const g = new THREE.TubeGeometry(curve, (points.length - 1) * 5, r, sides);
    this.out.geometry(g, this.frame.matrix(0, 0, 0), s, [0, 1, 0]);
    g.dispose();
  }
  /** A lump. `rough` pushes it out of shape. */
  ball(x: number, y: number, z: number, size: V3, s: PropStyle, rough = 0, seed = 0) {
    if (!this.out) return;
    const g = new THREE.SphereGeometry(1, 14, 10);
    const at = g.getAttribute("position");
    for (let i = 0; i < at.count; i++) {
      const [a, b, c] = [at.getX(i), at.getY(i), at.getZ(i)];
      const k = 1 + rough * (Math.sin(a * 3.1 + seed * 40) * Math.sin(b * 3.7 + seed * 70) + 0.5 * Math.sin(c * 6.3 + a * 4.4 + seed * 90));
      at.setXYZ(i, a * k * size[0], b * k * size[1], c * k * size[2]);
    }
    if (rough) g.computeVertexNormals();
    else for (let i = 0, n = g.getAttribute("normal"); i < n.count; i++) {
      const v = new THREE.Vector3(at.getX(i) / size[0] ** 2, at.getY(i) / size[1] ** 2, at.getZ(i) / size[2] ** 2).normalize();
      n.setXYZ(i, v.x, v.y, v.z);
    }
    this.out.geometry(g, this.frame.matrix(x, y, z), s, [0, 1, 0]);
    g.dispose();
  }
  label(text: string, x0: number, y0: number, x1: number, y1: number, z: number, paper: string, ink: string, lit = false) {
    const at = (x: number, y: number) => this.frame.point(x, y, z);
    this.labels.push({ text, corners: [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)], ink, paper, lit, placement: this.placement });
  }
  move(kind: Moving["kind"], x: number, y: number, z: number, size: number) {
    this.moving.push({ kind, at: this.frame.point(x, y, z), size });
  }
  /** Surface of revolution, seen from both sides. */
  bowl(x: number, y: number, z: number, profile: Array<[number, number]>, outer: PropStyle, inner: PropStyle) {
    if (!this.out) return;
    const points = profile.map(([r, h]) => new THREE.Vector2(r, h));
    for (const [list, s] of [[points, outer], [[...points].reverse(), inner]] as const) {
      const g = new THREE.LatheGeometry(list, this.coarse ? 8 : 20);
      this.out.geometry(g, this.frame.matrix(x, y, z), s, [0, 1, 0]);
      g.dispose();
    }
  }
  leaf(x: number, y: number, z: number, yaw: number, droop: number, length: number, s: PropStyle) {
    if (!this.out) return;
    const blade = new THREE.PlaneGeometry(length * 0.42, length).translate(0, length / 2, 0);
    const back = blade.clone().rotateY(Math.PI);
    const turn = new THREE.Matrix4().makeRotationY(yaw).multiply(new THREE.Matrix4().makeRotationX(droop));
    for (const g of [blade, back]) {
      this.out.geometry(g, this.frame.matrix(x, y, z).multiply(turn), s, [0, 1, 0]);
      g.dispose();
    }
  }
  light(x: number, y: number, z: number, hex: string, power: number, extra: Partial<BakeLight> = {}) {
    if (this.dark) return;
    const [px, pz] = this.toPlan(x, z);
    this.lights.push({
      position: new THREE.Vector3(px, this.frame.origin[1] + y, pz),
      color: new THREE.Color(hex).multiplyScalar(power),
      size: [0.16, 0.16],
      range: 10,
      flicker: 0,
      ...extra,
    });
  }
  facing() {
    const [[x0, z0], [x1, z1]] = [this.toPlan(0, 0), this.toPlan(0, 0.5)];
    return new THREE.Vector3(x1 - x0, 0, z1 - z0).normalize();
  }
}

export function legs(b: Builder, x0: number, x1: number, z0: number, z1: number, top: number, w: number, s: PropStyle) {
  for (const x of [x0, x1 - w]) for (const z of [z0, z1 - w]) b.box([x, 0, z], [x + w, top, z + w], s);
}

export function tableLamp(b: Builder, x: number, y: number, z: number) {
  b.cylinder(x, y, y + 0.03, z, 0.08, 0.07, BRASS);
  b.cylinder(x, y + 0.03, y + 0.26, z, 0.06, 0.025, mat("#d8cdb4", 0.3));
  b.bowl(x, y + 0.24, z, [[0.17, 0], [0.09, 0.22]], b.lamp(SHADE, 1.5), b.lamp(SHADE, 3));
  b.light(x, y + 0.36, z, SHADE, 7);
}

export function chair(b: Builder, x: number, z: number, away: 1 | -1, wood: PropStyle, seat: PropStyle) {
  const back = z - away * 0.2;
  legs(b, x - 0.21, x + 0.21, z - 0.21, z + 0.21, 0.43, 0.04, wood);
  b.soft([x - 0.22, 0.42, z - 0.22], [x + 0.22, 0.49, z + 0.22], 0.025, seat);
  for (const dx of [-0.19, 0.19]) b.box([x + dx - 0.02, 0.43, back - 0.02], [x + dx + 0.02, 1.0, back + 0.02], wood);
  for (const y of [0.62, 0.77, 0.92]) b.box([x - 0.18, y, back - 0.012], [x + 0.18, y + 0.07, back + 0.012], wood);
}

export function couch(b: Builder, width: number, seats: number, fabric: PropStyle, wood: PropStyle) {
  const w = width / 2;
  const arm = 0.24;
  const inner = (width - arm * 2) / seats;
  b.occupy([-w, 0, 0.06], [w, 0.5, 0.98]);
  b.blockLight([-w, 0.45, 0.06], [w, 0.9, 0.34]);
  legs(b, -w + 0.05, w - 0.05, 0.12, 0.92, 0.08, 0.06, wood);
  b.soft([-w + 0.04, 0.07, 0.08], [w - 0.04, 0.34, 0.92], 0.04, fabric);
  b.soft([-w + 0.08, 0.2, 0.06], [w - 0.08, 0.84, 0.3], 0.09, fabric);
  for (const side of [-1, 1]) {
    const x = side * (w - arm / 2);
    b.soft([x - arm / 2, 0.08, 0.1], [x + arm / 2, 0.64, 0.98], 0.1, fabric);
  }
  for (let i = 0; i < seats; i++) {
    const x = -w + arm + i * inner;
    b.soft([x + 0.005, 0.31, 0.28], [x + inner - 0.005, 0.5, 0.96], 0.07, fabric);
    b.soft([x + 0.01, 0.46, 0.2], [x + inner - 0.01, 0.93, 0.44], 0.11, fabric);
  }
}

export function assemble(b: Builder, piece: Piece, wood: PropStyle) {
  const { roll } = piece;
  const dice = (n: number) => (roll * 9973 * (n + 1)) % 1;
  const fabric = mat(UPHOLSTERY[Math.floor(dice(1) * UPHOLSTERY.length)], 0.95);
  b.litFrom(0, 1.35);

  switch (piece.kind) {
    case "sofa": {
      // From beyond the coffee table, clear of the shade between the two
      b.litFrom(0, 2.2);
      couch(b, 2.1, 3, fabric, wood);
      b.occupy([-0.55, 0.36, 1.42], [0.55, 0.43, 1.94]);
      b.soft([-0.56, 0.37, 1.41], [0.56, 0.42, 1.95], 0.015, wood);
      b.box([-0.5, 0.12, 1.47], [0.5, 0.14, 1.89], wood);
      legs(b, -0.53, 0.53, 1.44, 1.92, 0.37, 0.06, wood);
      b.box([0.16, 0.42, 1.55], [0.21, 0.438, 1.72], BLACK); // the remote
      if (dice(2) < 0.6) {
        b.litFrom(1.42, 0.85);
        b.occupy([1.2, 0, 0.12], [1.64, 0.55, 0.56]);
        b.box([1.2, 0.51, 0.12], [1.64, 0.55, 0.56], wood);
        legs(b, 1.22, 1.62, 0.14, 0.54, 0.51, 0.04, wood);
        tableLamp(b, 1.42, 0.55, 0.34);
      }
      break;
    }
    case "recliner":
      b.litFrom(0, 1.75);
      couch(b, 1.05, 1, fabric, wood);
      if (dice(3) < 0.5) {
        b.soft([-0.26, 0.3, 0.98], [0.26, 0.44, 1.42], 0.06, fabric);
        b.occupy([-0.26, 0.3, 0.98], [0.26, 0.44, 1.42]);
      }
      break;
    case "television": {
      // Entertainment centre, a tube set, and a VCR nobody ever set the clock on
      b.litFrom(0, 1.0);
      b.occupy([-0.75, 0, 0.02], [0.75, 0.56, 0.56]);
      b.box([-0.75, 0.52, 0.02], [0.75, 0.56, 0.56], wood);
      b.box([-0.75, 0, 0.02], [0.75, 0.06, 0.54], wood);
      for (const x of [-0.75, -0.3, 0.27, 0.72]) b.box([x, 0.06, 0.02], [x + 0.03, 0.52, 0.54], wood);
      b.box([-0.75, 0.06, 0.02], [0.75, 0.52, 0.04], wood);
      b.box([-0.27, 0.28, 0.04], [0.27, 0.3, 0.52], wood);
      for (const side of [-1, 1]) {
        const x = side * 0.51;
        b.box([x - 0.2, 0.08, 0.53], [x + 0.2, 0.5, 0.55], wood);
        b.cylinder(x - side * 0.15, 0.28, 0.31, 0.56, 0.012, 0.012, BRASS, 8);
      }
      b.box([-0.21, 0.3, 0.12], [0.21, 0.39, 0.48], BLACK);
      b.box([0.06, 0.335, 0.48], [0.15, 0.36, 0.483], glow("#35ff8a", 1.2));
      b.blockLight([-0.4, 0.56, 0.06], [0.4, 1.2, 0.5]);
      b.soft([-0.4, 0.57, 0.24], [0.4, 1.2, 0.5], 0.03, SILVER);
      b.soft([-0.3, 0.63, 0.04], [0.3, 1.12, 0.26], 0.06, BLACK);
      b.box([-0.35, 0.67, 0.5], [0.35, 1.17, 0.505], BLACK);
      const on = dice(4) < 0.4;
      b.soft([-0.32, 0.7, 0.485], [0.32, 1.14, 0.517], 0.015, on ? b.lamp(NO_SIGNAL, 1.5, SCREEN_OFF) : SCREEN_OFF);
      if (on) b.light(0, 0.92, 0.55, NO_SIGNAL, 9, { direction: b.facing(), size: [0.3, 0.3], range: 8 });
      break;
    }
    case "desk":
      b.litFrom(0, 1.6);
      b.occupy([-0.7, 0.7, 0.02], [0.7, 0.75, 0.66]);
      b.occupy([0.3, 0, 0.04], [0.68, 0.7, 0.62]);
      b.box([-0.7, 0.71, 0.02], [0.7, 0.75, 0.66], wood);
      b.box([-0.68, 0, 0.04], [-0.64, 0.71, 0.62], wood);
      b.box([0.3, 0.04, 0.04], [0.68, 0.71, 0.62], wood);
      for (const y of [0.1, 0.3, 0.5]) b.box([0.32, y, 0.62], [0.66, y + 0.18, 0.635], wood);
      b.soft([-0.24, 0.8, 0.26], [0.2, 1.18, 0.5], 0.02, PUTTY);
      b.soft([-0.18, 0.84, 0.06], [0.14, 1.12, 0.3], 0.05, PUTTY);
      b.box([-0.14, 0.75, 0.2], [0.1, 0.8, 0.42], PUTTY);
      b.soft([-0.18, 0.86, 0.49], [0.14, 1.13, 0.506], 0.007, SCREEN_OFF);
      b.box([-0.24, 0.75, 0.52], [0.2, 0.772, 0.64], PUTTY);
      b.box([0.42, 0.75, 0.12], [0.6, 1.15, 0.55], PUTTY);
      b.box([0.45, 1.05, 0.55], [0.57, 1.09, 0.553], mat("#8d8670", 0.6));
      b.occupy([-0.26, 0, 0.82], [0.26, 0.5, 1.32]);
      b.cylinder(0, 0.03, 0.09, 1.07, 0.27, 0.06, BLACK, 5);
      b.cylinder(0, 0.09, 0.42, 1.07, 0.03, 0.03, BLACK, 8);
      b.soft([-0.24, 0.42, 0.84], [0.24, 0.51, 1.3], 0.04, fabric);
      b.soft([-0.21, 0.6, 1.28], [0.21, 1.0, 1.36], 0.04, fabric);
      b.box([-0.03, 0.45, 1.3], [0.03, 0.7, 1.34], BLACK);
      break;
    case "dining": {
      const seat = mat("#7c7a5a", 0.9);
      const z = 1.9;
      b.litFrom(0, 3.1);
      b.occupy([-0.75, 0, z - 0.75], [0.75, 0.1, z + 0.75], false);
      b.blockLight([-0.72, 0.7, z - 0.45], [0.72, 0.75, z + 0.45]);
      b.soft([-0.72, 0.71, z - 0.45], [0.72, 0.755, z + 0.45], 0.015, wood);
      legs(b, -0.66, 0.66, z - 0.4, z + 0.4, 0.71, 0.07, wood);
      for (const x of [-0.34, 0.34]) for (const side of [1, -1] as const) {
        // One of them has been pulled out, as if somebody just got up
        const out = x > 0 && side < 0 && dice(5) < 0.6 ? 0.22 : 0;
        chair(b, x, z - side * (0.5 + out), side, wood, seat);
        b.blockLight([x - 0.2, 0.42, z - side * (0.5 + out) - 0.2], [x + 0.2, 0.48, z - side * (0.5 + out) + 0.2]);
      }
      b.cylinder(0, 0.755, 0.82, z, 0.09, 0.15, mat("#c8bca0", 0.4));
      break;
    }
    case "bookcase": {
      b.litFrom(0, 0.9);
      b.occupy([-0.45, 0, 0.02], [0.45, 1.85, 0.32]);
      for (const x of [-0.45, 0.43]) b.box([x, 0, 0.02], [x + 0.02, 1.85, 0.32], wood);
      b.box([-0.43, 0, 0.02], [0.43, 1.85, 0.03], wood);
      const spines = ["#5a2a26", "#2d3a4a", "#1d1d1d", "#7a6a44", "#3c4a32", "#c8bfa4"].map((c) => mat(c, 0.7));
      for (let i = 0; i <= 5; i++) {
        const y = 0.06 + i * 0.354;
        b.box([-0.43, y, 0.03], [0.43, y + 0.02, 0.32], wood);
        // Mostly empty. What's left is tapes.
        if (i === 5 || dice(6 + i) < 0.45) continue;
        let x = -0.42 + dice(12 + i) * 0.3;
        for (let k = 0; k < 4 + dice(20 + i) * 12 && x < 0.38; k++) {
          const w = 0.026 + dice(30 + k + i * 7) * 0.012;
          b.box([x, y + 0.02, 0.09], [x + w - 0.002, y + 0.21, 0.24], spines[Math.floor(dice(50 + k * 3 + i) * spines.length)]);
          x += w;
        }
      }
      break;
    }
    case "plant": {
      // Silk ficus: never watered, never died
      const x = piece.offset;
      const z = 0.45;
      b.litFrom(x, 1.0);
      b.occupy([x - 0.18, 0, z - 0.18], [x + 0.18, 0.32, z + 0.18]);
      b.blockLight([x - 0.3, 1.25, z - 0.3], [x + 0.3, 1.7, z + 0.3]);
      b.cylinder(x, 0, 0.3, z, 0.15, 0.2, mat("#8a6a40", 0.95));
      b.cylinder(x, 0.24, 0.302, z, 0.18, 0.18, mat("#4a4030", 1));
      b.cylinder(x, 0.3, 1.35, z, 0.022, 0.014, mat("#5b4a34", 0.9), 7);
      const greens = [mat("#3d5230", 0.6), mat("#4d6238", 0.6), mat("#31452a", 0.6)];
      for (let i = 0; i < 90; i += b.coarse ? 3 : 1) {
        const a = i * 2.39996;
        const r = 0.34 * Math.sqrt(((i * 0.618) % 1) * 0.9 + 0.1);
        const y = 0.95 + ((i * 0.7548) % 1) * 0.85;
        const taper = 1 - Math.abs(y - 1.4) * 0.8;
        b.leaf(x + Math.cos(a) * r * taper, y, z + Math.sin(a) * r * taper, -a + Math.PI / 2, 1.2 + (i % 5) * 0.2, b.coarse ? 0.2 : 0.13, greens[i % 3]);
      }
      break;
    }
    case "torchiere": {
      const x = piece.offset;
      const z = 0.4;
      b.litFrom(x, 0.9);
      b.occupy([x - 0.12, 0, z - 0.12], [x + 0.12, 1.8, z + 0.12], false);
      b.cylinder(x, 0, 0.03, z, 0.14, 0.13, BLACK);
      b.cylinder(x, 0.03, 1.72, z, 0.013, 0.013, BLACK, 8);
      b.bowl(x, 1.7, z, [[0.02, 0], [0.12, 0.03], [0.19, 0.1]], BLACK, b.lamp(SHADE, 5));
      b.light(x, 1.86, z, SHADE, 15);
      break;
    }
    case "cartons": {
      const stack: Array<[number, number, number, number, number]> = [
        [-0.55, 0, 0.05, 0.5, 0.42], [0.02, 0, 0.08, 0.58, 0.36], [-0.48, 0.42, 0.1, 0.42, 0.3],
      ];
      for (const [x, y, z, w, h] of stack.slice(0, dice(9) < 0.4 ? 2 : 3)) {
        b.occupy([x, y, z], [x + w, y + h, z + 0.42]);
        b.box([x, y, z], [x + w, y + h, z + 0.42], CARDBOARD);
        b.box([x + w / 2 - 0.025, y + h - 0.08, z - 0.001], [x + w / 2 + 0.025, y + h + 0.001, z + 0.421], TAPE);
      }
      break;
    }
    case "chair":
      // Facing the wall
      b.litFrom(0, 1.7);
      b.occupy([-0.22, 0, 0.88], [0.22, 0.5, 1.32], false);
      b.blockLight([-0.2, 0.42, 0.9], [0.2, 0.48, 1.3]);
      chair(b, 0, 1.1, -1, wood, fabric);
      break;
  }
}

export function buildPiece(stack: Stack, piece: Piece, woodColor: string, out: GeometryBuffer | null, coarse = false) {
  const { cellSize: cs, rise, warp } = stack;
  const [fx, fz] = piece.diagonal ? CORNERS[stack.corner(piece.x, piece.z, piece.storey)].map((c) => -c) : HEADINGS[piece.heading];
  // On the face of the wall behind it: half its thickness in, or that of a diagonal
  const back = piece.diagonal ? -0.05 : cs / 2 - 0.1;
  const placement = warp.against((piece.x + 0.5) * cs - fx * back, (piece.z + 0.5) * cs - fz * back, [fx, fz]);
  const b = new Builder(piece.storey * rise, placement, warp, out, piece.dark, coarse);
  if (out) out.placement = placement;
  if (out) out.storey = piece.storey;
  assemble(b, piece, mat(woodColor, 0.42));
  if (out) out.anchor = out.placement = null;
  return b;
}
