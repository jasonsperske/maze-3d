import { Vector3 } from "three";
import { type V3 } from "../utils/frame";
import { assemble, chair, glow, legs, mat, tableLamp, type Builder } from "./furniture";
import { type PropStyle } from "./geometryBuffer";

/** What a model gets to vary itself with. */
export interface Look {
  /** The same numbers every time for the same piece: 0 to 1 for each n. */
  dice(n: number): number;
  /** One of the level's colours, or one of these. */
  color(n: number, others: string[]): string;
  wood: PropStyle;
  roll: number;
}

export interface Model {
  /** Against a wall, with its back to z = 0, or standing free with its middle there. */
  stands: "wall" | "middle";
  /** Metres to either side of its middle along the wall. */
  half: number;
  /** How far round it can be turned from where it belongs, in degrees. */
  loose?: number;
  build(b: Builder, l: Look): void;
}

const STEEL = mat("#9a9d9e", 0.35, 0.6);
const DARK_STEEL = mat("#4a4c4e", 0.45, 0.6);
const BLACK = mat("#1b1b1c", 0.5);
const RUBBER = mat("#232323", 0.95);
const WHITE = mat("#d9d9d4", 0.45);
const BRASS = mat("#9a7b3f", 0.35, 0.8);
const CARD = mat("#a07c50", 0.95);
const GLASS = mat("#10171a", 0.1);
const SOIL = mat("#3a3026", 1);
const PAPER = mat("#d8d2c0", 0.95);
const GREENS = ["#3d5230", "#4d6238", "#31452a"].map((c) => mat(c, 0.6));
const SPINES = ["#5a2a26", "#2d3a4a", "#1d1d1d", "#7a6a44", "#3c4a32", "#c8bfa4", "#6b4a5a", "#87674a"];
const CASES = ["#1f2a3a", "#6a2f2c", "#2c2c2e", "#4d5a40", "#8a7a5c", "#5a3d5c"];

const cycle = <T,>(list: T[], at: number) => list[Math.min(list.length - 1, Math.floor(at * list.length))];

/** A square room-within-a-room of thin boxes: carcass open at the front. */
function carcass(b: Builder, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, t: number, s: PropStyle) {
  b.box([x0, y0, z0], [x0 + t, y1, z1], s);
  b.box([x1 - t, y0, z0], [x1, y1, z1], s);
  b.box([x0 + t, y0, z0], [x1 - t, y0 + t, z1], s);
  b.box([x0 + t, y1 - t, z0], [x1 - t, y1, z1], s);
  b.box([x0 + t, y0 + t, z0], [x1 - t, y1 - t, z0 + t], s);
}

function suitcase(b: Builder, x: number, z: number, l: Look, n: number, lying = false) {
  const s = mat(l.color(n, CASES), 0.6);
  const [w, h, d] = [0.36 + l.dice(n + 1) * 0.16, 0.5 + l.dice(n + 2) * 0.24, 0.2 + l.dice(n + 3) * 0.08];
  if (lying) {
    b.occupy([x - h / 2, 0, z - w / 2], [x + h / 2, d, z + w / 2]);
    b.soft([x - h / 2, 0.01, z - w / 2], [x + h / 2, d, z + w / 2], 0.05, s);
    b.box([x - h / 2 - 0.002, d * 0.48, z - w / 2 - 0.002], [x + h / 2 + 0.002, d * 0.52, z + w / 2 + 0.002], BLACK);
    return;
  }
  b.occupy([x - w / 2, 0, z - d / 2], [x + w / 2, h, z + d / 2]);
  b.soft([x - w / 2, 0.05, z - d / 2], [x + w / 2, h, z + d / 2], 0.05, s);
  for (const y of [0.2, 0.5, 0.8]) b.box([x - w / 2 + 0.05, 0.05 + (h - 0.05) * y, z + d / 2 - 0.004], [x + w / 2 - 0.05, 0.065 + (h - 0.05) * y, z + d / 2 + 0.006], BLACK);
  for (const side of [-1, 1]) b.cylinder(x + side * (w / 2 - 0.05), 0, 0.06, z, 0.025, 0.025, RUBBER, 8);
  // Some were left with the handle up
  if (l.dice(n + 4) < 0.6) b.tube([[x - 0.09, h, z - d / 2 + 0.04], [x - 0.09, h + 0.36, z - d / 2 + 0.04], [x + 0.09, h + 0.36, z - d / 2 + 0.04], [x + 0.09, h, z - d / 2 + 0.04]], 0.009, STEEL);
}

function foliage(b: Builder, x: number, y0: number, y1: number, z: number, r: number, count: number, size: number, droop = 1.2) {
  for (let i = 0; i < count; i++) {
    const a = i * 2.39996;
    const at = (i * 0.7548) % 1;
    const out = r * Math.sqrt(((i * 0.618) % 1) * 0.9 + 0.1) * (1 - Math.abs(at - 0.5) * 0.9);
    b.leaf(x + Math.cos(a) * out, y0 + at * (y1 - y0), z + Math.sin(a) * out, -a + Math.PI / 2, droop + (i % 5) * 0.2, size * (0.8 + ((i * 0.37) % 1) * 0.5), GREENS[i % 3]);
  }
}

/** Books on one shelf, with gaps, and a few leaning into them. */
function books(b: Builder, x0: number, x1: number, y: number, z0: number, z1: number, tall: number, l: Look, n: number, full: number) {
  let x = x0 + l.dice(n) * 0.08;
  for (let k = 0; x < x1 - 0.05; k++) {
    if (l.dice(n + k * 3 + 1) > full) {
      x += 0.05 + l.dice(n + k * 3 + 2) * 0.28;
      continue;
    }
    // In runs of a set, or it would be thousands of boxes
    const w = Math.min(x1 - x, 0.035 + l.dice(n + k * 3 + 2) * 0.13);
    const h = tall * (0.68 + l.dice(n + k * 5 + 3) * 0.3);
    b.box([x, y, z0], [x + w - 0.003, y + h, z1 - l.dice(n + k * 7) * 0.05], mat(cycle(SPINES, l.dice(n + k * 11 + 5)), 0.8));
    x += w;
  }
}

function washer(b: Builder, x: number, l: Look, n: number, dryer = false) {
  const body = mat(dryer ? "#c4c2b8" : "#d6d8d6", 0.35);
  const top = dryer ? 1.02 : 0.96;
  for (const y of dryer ? [0, 1.02] : [0]) {
    b.soft([x - 0.34, y + 0.04, 0.03], [x + 0.34, y + top, 0.74], 0.02, body);
    b.box([x - 0.32, y + top - 0.16, 0.735], [x + 0.32, y + top - 0.02, 0.75], mat(l.color(3, ["#3f6f7a", "#8a4a3c", "#b0903a"]), 0.4));
    b.disc(x + 0.2, y + top - 0.09, 0.75, 0.775, 0.035, STEEL, 12);
    b.box([x - 0.26, y + top - 0.12, 0.75], [x - 0.08, y + top - 0.06, 0.756], BLACK);
    b.disc(x, y + 0.44, 0.735, 0.765, 0.235, STEEL, 22);
    b.disc(x, y + 0.44, 0.76, 0.77, 0.19, GLASS, 22);
    // One in a few has been left open
    if (l.dice(n + y) < 0.16) {
      b.box([x + 0.235, y + 0.25, 0.77], [x + 0.265, y + 0.63, 1.12], STEEL);
      b.disc(x, y + 0.44, 0.771, 0.774, 0.185, BLACK, 22);
    }
  }
  b.box([x - 0.33, 0, 0.08], [x + 0.33, 0.05, 0.68], BLACK);
}

function rack(b: Builder, x: number, z: number, l: Look, n: number, front: 1 | -1) {
  const [w, h, d] = [0.3, 2.05, 0.46];
  const f = z + front * d;
  const face = (y0: number, y1: number, x0: number, x1: number, out: number, s: PropStyle) =>
    b.box([x + x0, y0, Math.min(f, f + front * out)], [x + x1, y1, Math.max(f, f + front * out)], s);
  b.box([x - w, 0, z - d], [x + w, h, z + d], BLACK);
  for (const side of [-1, 1]) face(0.05, h - 0.03, side < 0 ? -w : w - 0.03, side < 0 ? -w + 0.03 : w, 0.02, DARK_STEEL);
  for (let y = 0.1, k = 0; y < h - 0.12; k++) {
    const u = 0.045 * (1 + Math.floor(l.dice(n + k * 3) * 4));
    // Empty slots, blank plates, drives, and switches with everything plugged in
    const kind = l.dice(n + k * 3 + 1);
    if (kind > 0.12) face(y, y + u - 0.006, -w + 0.035, w - 0.035, 0.012, mat(kind > 0.7 ? "#3c3f42" : "#26282a", 0.5, 0.3));
    if (kind > 0.3) {
      const lights = 1 + Math.floor(l.dice(n + k * 3 + 2) * 6);
      for (let i = 0; i < lights; i++) {
        const at = l.dice(n + k * 13 + i);
        const led = { ...glow(at < 0.7 ? "#46ff7a" : at < 0.9 ? "#4aa8ff" : "#ff9a30", 2.6), flicker: (at * 97 % 1 < 0.35 ? 1 : at * 97 % 1 < 0.65 ? 2 : 0) as 0 | 1 | 2 };
        face(y + u * 0.35, y + u * 0.35 + 0.012, w - 0.08 - i * 0.032, w - 0.064 - i * 0.032, 0.016, led);
      }
    }
    y += u;
  }
  if (l.dice(n + 900) < 0.35) {
    const y = 0.5 + l.dice(n + 901);
    const out = (v: number) => f + front * v;
    b.tube([[x - 0.18, y + 0.3, out(0.02)], [x - 0.1, y, out(0.13)], [x + 0.05, y - 0.3, out(0.1)], [x + 0.2, y - 0.42, out(0.02)]], 0.008, mat(cycle(["#2f6fc0", "#c9b22f", "#b03a34"], l.dice(n + 902)), 0.6));
  }
}

function moulded(b: Builder, x: number, z: number, shell: PropStyle, frame: PropStyle, on = 0.44) {
  b.soft([x - 0.23, on, z - 0.2], [x + 0.23, on + 0.05, z + 0.24], 0.025, shell);
  b.soft([x - 0.22, on + 0.12, z - 0.26], [x + 0.22, on + 0.46, z - 0.2], 0.03, shell);
  for (const side of [-1, 1]) b.box([x + side * 0.12 - 0.012, on - 0.02, z - 0.245], [x + side * 0.12 + 0.012, on + 0.3, z - 0.225], frame);
}

const table = (b: Builder, x0: number, x1: number, z0: number, z1: number, h: number, s: PropStyle, leg = 0.05) => {
  b.soft([x0, h - 0.04, z0], [x1, h, z1], 0.015, s);
  legs(b, x0 + 0.04, x1 - 0.04, z0 + 0.04, z1 - 0.04, h - 0.04, leg, s);
  b.occupy([x0, 0, z0], [x1, h, z1]);
};

const bin = (b: Builder, x: number, z: number, r: number, h: number, s: PropStyle) => {
  b.occupy([x - r, 0, z - r], [x + r, h, z + r]);
  b.cylinder(x, 0, h - 0.06, z, r * 0.88, r, s);
  b.cylinder(x, h - 0.07, h, z, r * 1.05, r * 0.8, DARK_STEEL);
  b.cylinder(x, h - 0.005, h + 0.002, z, r * 0.45, r * 0.45, BLACK);
};

/** Everything borrowed from the house. */
const house = (kind: string, half: number): Model => ({
  stands: "wall",
  half,
  build: (b, l) => assemble(b, { kind, roll: l.roll, offset: 0 } as Parameters<typeof assemble>[1], l.wood),
});

export const MODELS: Record<string, Model> = {
  sofa: house("sofa", 1.7),
  recliner: house("recliner", 0.6),
  television: house("television", 0.8),
  desk: house("desk", 0.75),
  dining: house("dining", 0.8),
  bookcase: house("bookcase", 0.5),
  plant: house("plant", 0.4),
  torchiere: house("torchiere", 0.25),
  cartons: house("cartons", 0.65),
  "facing-chair": house("chair", 0.3),

  // --- Airports, stations, anywhere people are kept waiting
  "beam-seats": {
    stands: "wall", half: 1.5, loose: 2,
    build(b, l) {
      const count = 3 + Math.floor(l.dice(1) * 3);
      const pitch = 0.58;
      const x0 = (-pitch * (count - 1)) / 2;
      const shell = mat(l.color(2, ["#2b2f36", "#3a4a5c", "#54433a"]), 0.6);
      b.litFrom(0, 1.4);
      b.occupy([x0 - 0.3, 0, 0.12], [-x0 + 0.3, 0.9, 0.75]);
      b.box([x0 - 0.2, 0.34, 0.4], [-x0 + 0.2, 0.4, 0.47], STEEL);
      for (const x of [x0 + 0.1, -x0 - 0.1]) {
        b.box([x - 0.025, 0.05, 0.41], [x + 0.025, 0.34, 0.46], STEEL);
        b.soft([x - 0.03, 0, 0.16], [x + 0.03, 0.05, 0.74], 0.02, STEEL);
      }
      for (let i = 0; i <= count; i++) {
        const x = x0 + (i - 0.5) * pitch;
        b.tube([[x, 0.4, 0.3], [x, 0.64, 0.27], [x, 0.65, 0.6], [x, 0.4, 0.62]], 0.014, STEEL);
      }
      for (let i = 0; i < count; i++) {
        const x = x0 + i * pitch;
        b.soft([x - 0.25, 0.41, 0.25], [x + 0.25, 0.48, 0.72], 0.03, shell);
        b.soft([x - 0.25, 0.5, 0.16], [x + 0.25, 0.95, 0.24], 0.035, shell);
      }
      if (l.dice(3) < 0.25) suitcase(b, x0 + Math.floor(l.dice(4) * count) * pitch, 1.0, l, 10);
      if (l.dice(5) < 0.2) b.soft([x0 - 0.12, 0.49, 0.36], [x0 + 0.16, 0.5, 0.58], 0.004, PAPER);
    },
  },
  "back-to-back": {
    stands: "middle", half: 1.2, loose: 14,
    build(b, l) {
      const count = 2 + Math.floor(l.dice(1) * 3);
      const x0 = -0.29 * (count - 1);
      const shell = mat(l.color(2, ["#2b2f36", "#3a4a5c", "#54433a"]), 0.6);
      b.litFrom(0, 1.3);
      b.occupy([x0 - 0.3, 0, -0.62], [-x0 + 0.3, 0.9, 0.62]);
      b.box([x0 - 0.2, 0.33, -0.03], [-x0 + 0.2, 0.39, 0.03], STEEL);
      for (const x of [x0, -x0]) {
        b.box([x - 0.025, 0.04, -0.025], [x + 0.025, 0.34, 0.025], STEEL);
        b.soft([x - 0.03, 0, -0.5], [x + 0.03, 0.045, 0.5], 0.02, STEEL);
      }
      for (let i = 0; i < count; i++) for (const side of [-1, 1]) {
        if (count > 2 && l.dice(20 + i * 2 + side) < 0.1) continue;
        const x = x0 + i * 0.58;
        const [s0, s1] = side > 0 ? [0.1, 0.58] : [-0.58, -0.1];
        const [t0, t1] = side > 0 ? [0.03, 0.1] : [-0.1, -0.03];
        b.soft([x - 0.25, 0.4, s0], [x + 0.25, 0.47, s1], 0.03, shell);
        b.soft([x - 0.25, 0.49, t0], [x + 0.25, 0.92, t1], 0.03, shell);
      }
    },
  },
  suitcase: {
    stands: "middle", half: 0.4, loose: 180,
    build(b, l) {
      b.litFrom(0, 0.6);
      suitcase(b, 0, 0, l, 3, l.dice(1) < 0.3);
      if (l.dice(2) < 0.35) suitcase(b, 0.55, 0.12, l, 30);
    },
  },
  "luggage-cart": {
    stands: "middle", half: 0.8, loose: 180,
    build(b, l) {
      b.litFrom(0, 0.9);
      b.occupy([-0.32, 0, -0.55], [0.32, 1.0, 0.5]);
      for (const x of [-0.28, 0.28]) {
        b.tube([[x, 0.16, 0.5], [x, 0.15, -0.3], [x, 0.4, -0.48], [x, 1.0, -0.56]], 0.018, STEEL);
        b.disc(x, 0.07, -0.42, -0.38, 0.07, RUBBER, 12);
        b.disc(x * 0.6, 0.07, 0.38, 0.42, 0.07, RUBBER, 12);
      }
      for (let i = 0; i < 5; i++) b.box([-0.28, 0.145, -0.3 + i * 0.18], [0.28, 0.165, -0.27 + i * 0.18], STEEL);
      b.tube([[-0.28, 1.0, -0.56], [0, 1.03, -0.6], [0.28, 1.0, -0.56]], 0.024, mat(l.color(2, ["#b5452f", "#2f6b8a", "#c9a02f"]), 0.5));
      const cases = Math.floor(l.dice(1) * 3);
      for (let i = 0; i < cases; i++) {
        const y = 0.17 + i * 0.25;
        b.soft([-0.27 + i * 0.03, y, -0.38], [0.25, y + 0.24, 0.3 - i * 0.12], 0.04, mat(l.color(5 + i, CASES), 0.7));
      }
    },
  },
  "check-in": {
    stands: "wall", half: 1.1,
    build(b, l) {
      const body = mat(l.color(1, ["#c9c6bc", "#6f7f88", "#8a6f58"]), 0.5);
      b.litFrom(0, 1.6);
      b.occupy([-1.0, 0, 0.5], [1.0, 1.1, 1.1]);
      b.soft([-1.0, 0.08, 0.6], [1.0, 1.04, 1.04], 0.02, body);
      b.box([-0.96, 0, 0.64], [0.96, 0.08, 1.0], BLACK);
      b.soft([-1.06, 1.04, 0.52], [1.06, 1.1, 1.12], 0.02, l.wood);
      b.box([0.35, 1.1, 0.66], [0.75, 1.42, 0.7], BLACK);
      b.cylinder(0.55, 1.1, 1.13, 0.72, 0.1, 0.09, BLACK);
      if (l.dice(3) < 0.5) b.label(cycle(["CLOSED", "NEXT DESK", "BACK SOON", "PLEASE WAIT"], l.dice(4)), -0.75, 1.12, -0.35, 1.28, 0.98, "#d8d4c4", "#30343a");
      b.box([-0.78, 1.1, 0.965], [-0.32, 1.3, 0.975], WHITE);
    },
  },
  "rope-barrier": {
    stands: "middle", half: 1.0, loose: 25,
    build(b, l) {
      const posts = [-0.95, 0, 0.95].map((x, i) => [x, (l.dice(i) - 0.5) * 0.3] as const);
      const band = mat(l.color(6, ["#7a2020", "#1f3a5c", "#202224"]), 0.8);
      b.litFrom(0, 0.7);
      for (const [x, z] of posts) {
        b.occupy([x - 0.1, 0, z - 0.1], [x + 0.1, 0.95, z + 0.1], false);
        b.cylinder(x, 0, 0.04, z, 0.17, 0.14, STEEL);
        b.cylinder(x, 0.03, 0.94, z, 0.025, 0.025, STEEL, 10);
        b.ball(x, 0.96, z, [0.045, 0.045, 0.045], STEEL);
      }
      for (let i = 0; i < 2; i++) {
        const [[ax, az], [bx, bz]] = [posts[i], posts[i + 1]];
        // Unhooked at one end, sometimes
        const low = l.dice(9 + i) < 0.18 ? 0.02 : 0.6;
        b.tube([[ax, 0.87, az], [(ax + bx) / 2, low, (az + bz) / 2 + 0.05], low < 0.1 ? [bx - 0.25, 0.02, bz + 0.12] : [bx, 0.87, bz]], 0.022, band);
      }
    },
  },
  bin: {
    stands: "wall", half: 0.3,
    build(b, l) {
      b.litFrom(0, 0.9);
      bin(b, 0, 0.35, 0.2 + l.dice(1) * 0.06, 0.65 + l.dice(2) * 0.3, mat(l.color(3, ["#55606a", "#3f4a3c", "#8a8578"]), 0.5, 0.2));
    },
  },
  bench: {
    stands: "wall", half: 0.95, loose: 3,
    build(b, l) {
      const w = 0.7 + l.dice(1) * 0.25;
      b.litFrom(0, 1.1);
      b.occupy([-w, 0, 0.12], [w, 0.5, 0.62]);
      for (let i = 0; i < 4; i++) b.soft([-w, 0.42, 0.16 + i * 0.115], [w, 0.46, 0.26 + i * 0.115], 0.01, l.wood);
      for (const x of [-w + 0.18, w - 0.18]) b.tube([[x, 0.42, 0.18], [x, 0.02, 0.14], [x, 0.02, 0.6], [x, 0.42, 0.58]], 0.02, DARK_STEEL);
      if (l.dice(2) < 0.6) for (let i = 0; i < 3; i++) b.soft([-w, 0.6 + i * 0.13, 0.08 - i * 0.012 + 0.02], [w, 0.7 + i * 0.13, 0.12 - i * 0.012 + 0.02], 0.01, l.wood);
      if (l.dice(3) < 0.15) b.soft([0.2, 0.46, 0.25], [0.48, 0.475, 0.5], 0.004, PAPER);
    },
  },
  vending: {
    stands: "wall", half: 0.55, loose: 2,
    build(b, l) {
      const body = mat(l.color(1, ["#8a2f2a", "#24405c", "#2c2c30", "#3f6b52"]), 0.4);
      const on = l.dice(2) < 0.7;
      b.litFrom(0, 1.5);
      b.occupy([-0.48, 0, 0.05], [0.48, 1.85, 0.85]);
      b.soft([-0.48, 0.05, 0.05], [0.48, 1.85, 0.83], 0.03, body);
      b.box([-0.45, 0, 0.1], [0.45, 0.06, 0.8], BLACK);
      if (l.dice(3) < 0.55) {
        // Glass front: five shelves, mostly sold out
        b.box([-0.42, 0.42, 0.825], [0.2, 1.74, 0.832], on ? b.lamp("#cfe0dc", 0.35, GLASS) : GLASS);
        for (let i = 0; i < 5; i++) {
          const y = 0.48 + i * 0.25;
          b.box([-0.42, y, 0.832], [0.2, y + 0.018, 0.85], STEEL);
          for (let k = 0; k < 6; k++) {
            if (l.dice(20 + i * 6 + k) < 0.55) continue;
            b.box([-0.4 + k * 0.1, y + 0.018, 0.833], [-0.33 + k * 0.1, y + 0.13 + l.dice(60 + i * 6 + k) * 0.05, 0.848], mat(cycle(["#c2452f", "#d8b23a", "#3a6fb0", "#4f8a4a", "#d8d2c0"], l.dice(90 + i * 6 + k)), 0.5));
          }
        }
        b.box([0.24, 0.85, 0.828], [0.44, 1.4, 0.842], BLACK);
        b.box([0.27, 1.28, 0.842], [0.41, 1.34, 0.846], on ? glow("#ff5a3a", 1.5) : BLACK);
      } else {
        b.label(cycle(["COLD", "ICE COLD", "DRINKS", "THIRSTY?"], l.dice(4)), -0.42, 0.75, 0.2, 1.72, 0.835, l.color(5, ["#b8322a", "#2a62a8", "#d8a22a"]), "#f4ecd8", on);
        for (let i = 0; i < 6; i++) b.box([0.27, 0.95 + i * 0.09, 0.828], [0.41, 1.01 + i * 0.09, 0.84], WHITE);
      }
      b.box([-0.36, 0.14, 0.828], [0.14, 0.32, 0.838], BLACK);
      if (on) b.light(0, 1.2, 1.1, "#dfe9ff", 5, { range: 6 });
    },
  },
  payphone: {
    stands: "wall", half: 0.45,
    build(b, l) {
      const hood = mat(l.color(1, ["#40596b", "#7a7468", "#2c3a3f"]), 0.4);
      b.litFrom(0, 0.8);
      b.occupy([-0.36, 0.5, 0], [0.36, 1.9, 0.4]);
      for (const x of [-0.36, 0.33]) b.soft([x, 1.0, 0.0], [x + 0.03, 1.9, 0.42], 0.01, hood);
      b.soft([-0.36, 1.86, 0], [0.36, 1.9, 0.44], 0.01, hood);
      b.soft([-0.16, 1.1, 0.0], [0.16, 1.62, 0.16], 0.02, mat("#2a2b2d", 0.35));
      for (let i = 0; i < 12; i++) b.box([-0.06 + (i % 3) * 0.055, 1.28 + Math.floor(i / 3) * 0.05, 0.16], [-0.02 + (i % 3) * 0.055, 1.315 + Math.floor(i / 3) * 0.05, 0.168], STEEL);
      // Off the hook
      const off = l.dice(2) < 0.35;
      const y = off ? 0.75 : 1.38;
      const z = off ? 0.1 : 0.2;
      b.soft([-0.145, y - 0.12, z - 0.02], [-0.095, y + 0.12, z + 0.03], 0.02, BLACK);
      b.tube(off ? [[-0.1, 1.15, 0.12], [-0.08, 1.0, 0.16], [-0.13, 0.88, 0.1]] : [[-0.1, 1.15, 0.12], [-0.02, 0.92, 0.2], [-0.12, 1.24, 0.2]], 0.008, STEEL);
    },
  },
  "flight-board": {
    stands: "middle", half: 0.7, loose: 30,
    build(b, l) {
      b.litFrom(0, 0.9);
      b.occupy([-0.5, 0, -0.12], [0.5, 2.0, 0.12]);
      for (const x of [-0.4, 0.4]) b.cylinder(x, 0, 1.1, 0, 0.03, 0.03, STEEL, 10);
      b.soft([-0.52, 0, -0.26], [0.52, 0.03, 0.26], 0.01, DARK_STEEL);
      b.soft([-0.56, 1.05, -0.05], [0.56, 1.95, 0.05], 0.02, BLACK);
      const rows = Array.from({ length: 6 }, (_, i) => `${String(1 + Math.floor(l.dice(i) * 5)).padStart(2, "0")}:${String(Math.floor(l.dice(i + 9) * 60)).padStart(2, "0")}  GATE 14  ${cycle(["DELAYED", "DELAYED", "BOARDING", "CLOSED", "SEE AGENT"], l.dice(i + 20))}`);
      b.label(rows.join("\n"), -0.52, 1.1, 0.52, 1.9, 0.055, "#0c0f12", "#ffb52e", true);
    },
  },
  "wheelchair": {
    stands: "wall", half: 0.4, loose: 50,
    build(b, l) {
      const cloth = mat(l.color(1, ["#23344a", "#3a2a2a", "#26282a"]), 0.8);
      const z = 0.62;
      b.litFrom(0, 1.5);
      b.occupy([-0.32, 0, z - 0.45], [0.32, 0.9, z + 0.45]);
      for (const x of [-0.29, 0.29]) {
        // The big wheels stand side on
        b.tube(Array.from({ length: 13 }, (_, i): V3 => [x, 0.3 + 0.29 * Math.sin((i / 12) * Math.PI * 2), z - 0.12 + 0.29 * Math.cos((i / 12) * Math.PI * 2)]), 0.016, RUBBER);
        b.tube([[x, 0.92, z - 0.42], [x * 0.92, 0.9, z - 0.3], [x * 0.92, 0.5, z - 0.26], [x * 0.92, 0.48, z + 0.22], [x * 0.92, 0.1, z + 0.38]], 0.014, STEEL);
        b.soft([x * 0.92 - 0.03, 0.68, z - 0.24], [x * 0.92 + 0.03, 0.72, z + 0.1], 0.012, BLACK);
        b.ball(x * 0.92, 0.07, z + 0.3, [0.02, 0.07, 0.07], RUBBER);
        b.soft([x > 0 ? 0.04 : -0.24, 0.1, z + 0.34], [x > 0 ? 0.24 : -0.04, 0.12, z + 0.5], 0.008, STEEL);
      }
      b.soft([-0.25, 0.47, z - 0.24], [0.25, 0.52, z + 0.2], 0.02, cloth);
      b.soft([-0.25, 0.53, z - 0.3], [0.25, 0.9, z - 0.26], 0.015, cloth);
    },
  },

  // --- Waiting rooms
  "waiting-chairs": {
    stands: "wall", half: 1.5, loose: 2,
    build(b, l) {
      const count = 2 + Math.floor(l.dice(1) * 4);
      const x0 = (-0.55 * (count - 1)) / 2;
      const shell = mat(l.color(2, ["#b5653a", "#5a7f86", "#8a8a5a"]), 0.5);
      b.litFrom(0, 1.3);
      for (let i = 0; i < count; i++) {
        const [x, z] = [x0 + i * 0.55, 0.42 + (l.dice(5 + i) - 0.5) * 0.1];
        b.occupy([x - 0.24, 0, z - 0.26], [x + 0.24, 0.85, z + 0.26]);
        moulded(b, x, z, shell, STEEL);
        for (const side of [-1, 1]) b.tube([[x + side * 0.2, 0.44, z - 0.18], [x + side * 0.24, 0.01, z - 0.24], [x + side * 0.2, 0.42, z + 0.04], [x + side * 0.24, 0.01, z + 0.24]], 0.011, STEEL);
      }
    },
  },
  "stray-chair": {
    stands: "middle", half: 0.35, loose: 180,
    build(b, l) {
      const shell = mat(l.color(2, ["#b5653a", "#5a7f86", "#8a8a5a"]), 0.5);
      b.litFrom(0, 0.7);
      b.occupy([-0.24, 0, -0.26], [0.24, 0.85, 0.26]);
      moulded(b, 0, 0, shell, STEEL);
      for (const side of [-1, 1]) b.tube([[side * 0.2, 0.44, -0.18], [side * 0.24, 0.01, -0.24], [side * 0.2, 0.42, 0.04], [side * 0.24, 0.01, 0.24]], 0.011, STEEL);
    },
  },
  "magazine-table": {
    stands: "middle", half: 0.6, loose: 20,
    build(b, l) {
      const r = 0.38 + l.dice(1) * 0.12;
      b.litFrom(0, 0.9);
      if (l.dice(2) < 0.5) {
        b.occupy([-r, 0, -r], [r, 0.44, r]);
        b.cylinder(0, 0.4, 0.44, 0, r, r, l.wood, 26);
        b.cylinder(0, 0.03, 0.4, 0, 0.04, 0.04, DARK_STEEL, 10);
        b.cylinder(0, 0, 0.03, 0, r * 0.6, r * 0.55, DARK_STEEL);
      } else table(b, -0.55, 0.55, -0.3, 0.3, 0.42, l.wood);
      for (let i = 0; i < 7; i++) {
        const [x, z] = [(l.dice(10 + i) - 0.5) * r, (l.dice(20 + i) - 0.5) * 0.4];
        const y = 0.442 + i * 0.005;
        b.box([x - 0.1, y, z - 0.13], [x + 0.1, y + 0.005, z + 0.13], mat(cycle(["#b8483a", "#d8c89a", "#4a7a9a", "#d8d2c8", "#6a8a5a"], l.dice(30 + i)), 0.4));
      }
    },
  },
  "water-cooler": {
    stands: "wall", half: 0.25,
    build(b, l) {
      b.litFrom(0, 0.8);
      b.occupy([-0.17, 0, 0.06], [0.17, 1.4, 0.42]);
      b.soft([-0.17, 0, 0.06], [0.17, 0.98, 0.4], 0.02, WHITE);
      b.box([-0.12, 0.68, 0.4], [0.12, 0.86, 0.405], mat("#8c918f", 0.4));
      for (const [x, c] of [[-0.05, "#3a6fc0"], [0.05, "#c0392f"]] as const) b.box([x - 0.015, 0.8, 0.405], [x + 0.015, 0.84, 0.44], mat(c, 0.4));
      const bottle = mat(l.dice(1) < 0.3 ? "#8fa3a8" : "#5f93b4", 0.08);
      b.cylinder(0, 0.98, 1.05, 0.23, 0.05, 0.14, bottle);
      b.cylinder(0, 1.05, 1.36, 0.23, 0.14, 0.14, bottle, 18);
      b.ball(0, 1.36, 0.23, [0.14, 0.05, 0.14], bottle);
      b.cylinder(0.21, 0.5, 0.85, 0.2, 0.04, 0.04, PAPER, 10);
    },
  },
  "ticket-display": {
    stands: "wall", half: 0.7,
    build(b) {
      b.occupy([-0.6, 1.9, 0], [0.6, 2.5, 0.12]);
      b.soft([-0.62, 1.95, 0], [0.62, 2.5, 0.1], 0.02, BLACK);
      b.move("display", 0, 2.225, 0.105, 0.5);
    },
  },
  "ticket-machine": {
    stands: "wall", half: 0.3,
    build(b) {
      b.litFrom(0, 0.7);
      b.occupy([-0.16, 0, 0.05], [0.16, 1.3, 0.3]);
      b.cylinder(0, 0, 0.03, 0.18, 0.17, 0.16, STEEL);
      b.cylinder(0, 0.03, 1.0, 0.18, 0.025, 0.025, STEEL, 10);
      b.soft([-0.17, 0.98, 0.06], [0.17, 1.4, 0.26], 0.04, mat("#b5382c", 0.35));
      b.box([-0.05, 1.03, 0.255], [0.05, 1.05, 0.28], BLACK);
      b.move("ticket", 0, 1.23, 0.264, 0.26);
    },
  },

  // --- Laundry
  washers: {
    stands: "wall", half: 1.8,
    build(b, l) {
      const count = 3 + Math.floor(l.dice(1) * 3);
      const x0 = -0.35 * (count - 1);
      const dryers = l.dice(2) < 0.35;
      b.litFrom(0, 1.5);
      b.occupy([x0 - 0.35, 0, 0], [-x0 + 0.35, dryers ? 2 : 1, 0.78]);
      const turning = Math.floor(l.dice(3) * count);
      for (let i = 0; i < count; i++) {
        const x = x0 + i * 0.7;
        // A gap where one has been taken away, and only its pipes left
        if (count > 3 && i !== turning && l.dice(40 + i) < 0.1) {
          b.tube([[x - 0.1, 0.9, 0.02], [x - 0.08, 0.6, 0.12], [x + 0.05, 0.3, 0.1], [x, 0.03, 0.3]], 0.02, mat("#7d8284", 0.7));
          continue;
        }
        washer(b, x, l, 50 + i * 4, dryers);
        if (i === turning) b.move("drum", x, 0.44, 0.772, 0.185);
      }
      if (!dryers && l.dice(6) < 0.4) b.soft([x0 - 0.1, 0.97, 0.2], [x0 + 0.2, 1.22, 0.4], 0.03, mat(l.color(7, ["#d8783a", "#3a78c0", "#58a058"]), 0.5));
    },
  },
  "folding-table": {
    stands: "middle", half: 0.95, loose: 10,
    build(b, l) {
      b.litFrom(0, 1);
      table(b, -0.9, 0.9, -0.38, 0.38, 0.88, mat("#c9c4b4", 0.5), 0.04);
      for (let i = 0; i < 4; i++) {
        if (l.dice(i) < 0.4) continue;
        const x = -0.65 + i * 0.42;
        const high = 1 + Math.floor(l.dice(i + 5) * 5);
        for (let k = 0; k < high; k++) b.soft([x - 0.15 + l.dice(k + i) * 0.02, 0.88 + k * 0.035, -0.13], [x + 0.15, 0.913 + k * 0.035, 0.13], 0.015, mat(cycle(["#c8bfae", "#6a7f94", "#94605a", "#e0dcd0", "#5f6b58"], l.dice(k * 7 + i)), 0.95));
      }
    },
  },
  basket: {
    stands: "middle", half: 0.35, loose: 180,
    build(b, l) {
      const weave = mat(l.color(1, ["#c9b48a", "#d8d8d4", "#4f7f94"]), 0.8);
      b.litFrom(0, 0.6);
      b.occupy([-0.28, 0, -0.22], [0.28, 0.36, 0.22]);
      b.bowl(0, 0, 0, [[0.01, 0.01], [0.21, 0.01], [0.27, 0.34], [0.285, 0.35]], weave, weave);
      if (l.dice(2) < 0.7) for (let i = 0; i < 4; i++) b.ball((l.dice(i + 3) - 0.5) * 0.22, 0.26 + l.dice(i + 9) * 0.08, (l.dice(i + 6) - 0.5) * 0.22, [0.13, 0.08, 0.12], mat(cycle(["#c8bfae", "#6a7f94", "#94605a", "#e0dcd0"], l.dice(i + 12)), 1), 0.3, l.dice(i));
    },
  },

  // --- Machines
  racks: {
    stands: "wall", half: 1.9,
    build(b, l) {
      const count = 3 + Math.floor(l.dice(1) * 4);
      const x0 = -0.305 * (count - 1);
      b.litFrom(0, 1.6);
      b.occupy([x0 - 0.3, 0, 0], [-x0 + 0.3, 2.05, 1.0]);
      for (let i = 0; i < count; i++) if (count < 5 || l.dice(70 + i) > 0.12) rack(b, x0 + i * 0.61, 0.52, l, 100 + i * 37, 1);
    },
  },
  "rack-island": {
    stands: "middle", half: 1.25, loose: 3,
    build(b, l) {
      b.litFrom(0, 1.2);
      b.occupy([-1.23, 0, -0.48], [1.23, 2.05, 0.48]);
      for (let i = 0; i < 4; i++) rack(b, -0.915 + i * 0.61, 0, l, 300 + i * 41, i === 1 && l.dice(2) < 0.3 ? -1 : 1);
    },
  },
  "crash-cart": {
    stands: "middle", half: 0.45, loose: 180,
    build(b, l) {
      b.litFrom(0, 0.8);
      b.occupy([-0.32, 0, -0.26], [0.32, 1.4, 0.26]);
      for (const x of [-0.3, 0.27]) for (const z of [-0.24, 0.21]) b.box([x, 0.06, z], [x + 0.03, 0.98, z + 0.03], DARK_STEEL);
      for (const y of [0.12, 0.55, 0.96]) b.box([-0.32, y, -0.26], [0.32, y + 0.025, 0.26], DARK_STEEL);
      b.soft([-0.22, 1.02, -0.06], [0.22, 1.36, 0.0], 0.02, BLACK);
      b.box([-0.2, 1.05, 0.0], [0.2, 1.33, 0.005], l.dice(1) < 0.6 ? glow("#1d3fae", 0.7) : GLASS);
      b.box([-0.2, 0.985, 0.06], [0.2, 1.005, 0.2], BLACK);
      b.tube([[0.25, 0.6, 0.1], [0.4, 0.2, 0.25], [0.5, 0.02, 0.5], [0.3, 0.015, 0.8]], 0.009, BLACK);
    },
  },
  "cable-drum": {
    stands: "middle", half: 0.45, loose: 180,
    build(b, l) {
      const r = 0.32 + l.dice(1) * 0.1;
      b.litFrom(0, 0.8);
      b.occupy([-r, 0, -r], [r, 0.5, r]);
      for (const y of [0, 0.44]) b.cylinder(0, y, y + 0.05, 0, r, r, CARD, 22);
      b.cylinder(0, 0.05, 0.44, 0, r * 0.75, r * 0.75, mat(l.color(3, ["#27508a", "#2a2a2a", "#b08a2a"]), 0.7), 20);
      b.tube([[r * 0.7, 0.2, 0.1], [r + 0.15, 0.03, 0.2], [r + 0.3, 0.015, -0.1], [r + 0.1, 0.015, -0.4]], 0.012, mat(l.color(3, ["#27508a", "#2a2a2a", "#b08a2a"]), 0.7));
    },
  },
  "hvac-unit": {
    stands: "wall", half: 0.85,
    build(b, l) {
      b.litFrom(0, 1.4);
      b.occupy([-0.8, 0, 0], [0.8, 1.95, 0.75]);
      b.soft([-0.8, 0, 0.02], [0.8, 1.95, 0.75], 0.02, mat("#b9bcb8", 0.5));
      for (let i = 0; i < 14; i++) b.box([-0.68, 0.25 + i * 0.055, 0.75], [0.68, 0.275 + i * 0.055, 0.765], DARK_STEEL);
      b.box([0.3, 1.4, 0.75], [0.62, 1.6, 0.76], BLACK);
      b.box([0.34, 1.5, 0.76], [0.44, 1.55, 0.764], glow(l.dice(1) < 0.8 ? "#50e0ff" : "#ff5030", 1.4));
    },
  },
  extinguisher: {
    stands: "wall", half: 0.2,
    build(b) {
      b.litFrom(0, 0.5);
      b.occupy([-0.1, 0.4, 0], [0.1, 1.1, 0.2], false);
      b.cylinder(0, 0.5, 0.92, 0.1, 0.075, 0.075, mat("#a8261f", 0.35));
      b.ball(0, 0.92, 0.1, [0.075, 0.06, 0.075], mat("#a8261f", 0.35));
      b.cylinder(0, 0.95, 1.03, 0.1, 0.02, 0.02, BLACK, 8);
      b.box([-0.02, 1.02, 0.04], [0.02, 1.045, 0.2], BLACK);
      b.tube([[0.02, 1.0, 0.12], [0.12, 0.9, 0.15], [0.1, 0.65, 0.14], [0.07, 0.55, 0.16]], 0.011, BLACK);
    },
  },

  // --- Libraries
  "low-shelves": {
    stands: "middle", half: 1.35, loose: 6,
    build(b, l) {
      const w = 0.95 + l.dice(1) * 0.4;
      const top = 1.18 + l.dice(2) * 0.14;
      b.litFrom(0, 1.1);
      b.occupy([-w, 0, -0.3], [w, top, 0.3]);
      for (const x of [-w, w - 0.03]) b.box([x, 0, -0.3], [x + 0.03, top, 0.3], l.wood);
      b.box([-w, top - 0.035, -0.31], [w, top, 0.31], l.wood);
      b.box([-w, 0, -0.012], [w, top, 0.012], l.wood);
      const parts = w > 1.1 ? [-w, 0, w] : [-w, w];
      if (parts.length === 3) b.box([-0.015, 0, -0.29], [0.015, top, 0.29], l.wood);
      for (let row = 0; row < 3; row++) {
        const y = 0.09 + row * ((top - 0.12) / 3);
        b.box([-w, y - 0.025, -0.29], [w, y, 0.29], l.wood);
        // The bottom shelf is the one the water got to
        const full = row === 0 ? 0.35 + l.dice(3) * 0.3 : 0.7 + l.dice(4 + row) * 0.28;
        for (let i = 0; i + 1 < parts.length; i++) for (const side of [-1, 1]) {
          books(b, parts[i] + 0.04, parts[i + 1] - 0.04, y, side > 0 ? 0.05 : -0.24, side > 0 ? 0.25 : -0.04, (top - 0.12) / 3 - 0.05, l, 100 + row * 190 + i * 71 + (side > 0 ? 37 : 0), full);
        }
      }
      if (l.dice(8) < 0.4) for (let i = 0; i < 4; i++) b.box([-0.5, top + i * 0.035, -0.12 + l.dice(i) * 0.04], [-0.28 + l.dice(i + 4) * 0.05, top + 0.032 + i * 0.035, 0.1], mat(cycle(SPINES, l.dice(i + 40)), 0.8));
    },
  },
  "wall-shelves": {
    stands: "wall", half: 0.95,
    build(b, l) {
      const top = 1.35;
      b.litFrom(0, 1);
      b.occupy([-0.9, 0, 0], [0.9, top, 0.32]);
      carcass(b, -0.9, 0.9, 0, top, 0.01, 0.32, 0.03, l.wood);
      for (let row = 0; row < 4; row++) {
        const y = 0.07 + row * 0.32;
        b.box([-0.88, y - 0.02, 0.03], [0.88, y, 0.31], l.wood);
        books(b, -0.86, 0.86, y, 0.06, 0.27, 0.27, l, 200 + row * 130, row ? 0.9 : 0.45);
      }
    },
  },
  "book-cart": {
    stands: "middle", half: 0.5, loose: 180,
    build(b, l) {
      b.litFrom(0, 0.8);
      b.occupy([-0.45, 0, -0.22], [0.45, 1.05, 0.22]);
      for (const x of [-0.45, 0.42]) b.box([x, 0.1, -0.22], [x + 0.03, 1.05, 0.22], l.wood);
      for (const [i, y] of [0.18, 0.56, 0.9].entries()) {
        b.box([-0.42, y, -0.2], [0.42, y + 0.02, 0.2], l.wood);
        if (i < 2 || l.dice(3) < 0.5) books(b, -0.4, 0.4, y + 0.02, -0.12, 0.12, 0.26, l, 50 + i * 90, 0.6);
      }
      for (const x of [-0.38, 0.38]) for (const z of [-0.16, 0.16]) b.disc(x, 0.05, z - 0.02, z + 0.02, 0.05, RUBBER, 10);
    },
  },
  "reading-table": {
    stands: "middle", half: 1.0, loose: 12,
    build(b, l) {
      b.litFrom(0, 1.5);
      table(b, -0.85, 0.85, -0.45, 0.45, 0.76, l.wood, 0.07);
      for (const [x, side] of [[-0.4, 1], [0.35, -1], [0.45, 1]] as const) {
        if (l.dice(3 + x * 10) < 0.25) continue;
        const z = side * (0.62 + l.dice(9 + x) * 0.18);
        chair(b, x, z, side > 0 ? -1 : 1, l.wood, mat("#5a4a3a", 0.9));
        b.occupy([x - 0.2, 0, z - 0.2], [x + 0.2, 0.9, z + 0.2], false);
      }
      b.cylinder(0, 0.76, 0.78, 0, 0.09, 0.08, BRASS);
      b.cylinder(0, 0.78, 1.02, 0, 0.012, 0.012, BRASS, 8);
      b.soft([-0.2, 1.0, -0.07], [0.2, 1.08, 0.07], 0.035, mat("#2c6b4a", 0.2));
      books(b, -0.75, -0.4, 0.76, -0.2, 0.02, 0.24, l, 400, 0.8);
    },
  },
  "card-catalogue": {
    stands: "wall", half: 0.6,
    build(b, l) {
      b.litFrom(0, 1.1);
      b.occupy([-0.55, 0, 0], [0.55, 1.25, 0.5]);
      b.box([-0.55, 0.12, 0.02], [0.55, 1.25, 0.46], l.wood);
      legs(b, -0.53, 0.53, 0.04, 0.44, 0.12, 0.05, l.wood);
      for (let i = 0; i < 30; i++) {
        const [x, y] = [-0.51 + (i % 5) * 0.205, 0.17 + Math.floor(i / 5) * 0.175];
        const out = l.dice(i) < 0.07 ? 0.2 : 0.012;
        b.box([x, y, 0.4], [x + 0.19, y + 0.155, 0.46 + out], l.wood);
        b.disc(x + 0.095, y + 0.05, 0.46 + out, 0.475 + out, 0.013, BRASS, 8);
        b.box([x + 0.05, y + 0.085, 0.46 + out], [x + 0.14, y + 0.12, 0.464 + out], PAPER);
      }
    },
  },

  // --- Galleries
  plinth: {
    stands: "middle", half: 0.4, loose: 45,
    build(b, l) {
      const h = 0.8 + l.dice(1) * 0.35;
      const stuff = mat(l.color(2, ["#c8c2b4", "#3a3836", "#8a6a4a", "#5f6f68"]), 0.3 + l.dice(3) * 0.6);
      b.litFrom(0, 0.8);
      b.occupy([-0.24, 0, -0.24], [0.24, h + 0.5, 0.24]);
      b.box([-0.24, 0, -0.24], [0.24, h, 0.24], WHITE);
      const kind = Math.floor(l.dice(4) * 5);
      if (kind === 0) for (let i = 0; i < 4; i++) b.ball((l.dice(i) - 0.5) * 0.08, h + 0.12 + i * 0.15, (l.dice(i + 5) - 0.5) * 0.08, [0.15 - i * 0.022, 0.11, 0.13 - i * 0.02], stuff, 0.22, l.dice(i + 9));
      else if (kind === 1) b.bowl(0, h, 0, [[0.05, 0], [0.13, 0.08], [0.17, 0.22], [0.07, 0.4], [0.09, 0.47]], stuff, stuff);
      else if (kind === 2) {
        b.tube(Array.from({ length: 9 }, (_, i): V3 => [Math.sin(i * 1.3 + l.roll * 9) * 0.16, h + 0.05 + i * 0.07, Math.cos(i * 1.7 + l.roll * 7) * 0.15]), 0.035, stuff, 9);
      } else if (kind === 3) {
        // A head, turned a little away. No face on it.
        b.cylinder(0, h, h + 0.17, 0, 0.09, 0.055, stuff);
        b.ball(0.01, h + 0.3, 0.015, [0.1, 0.145, 0.12], stuff, 0.05, l.dice(7));
        b.ball(0.01, h + 0.28, 0.13, [0.02, 0.035, 0.03], stuff);
      } else b.cylinder(0, h, h + 0.004, 0, 0.12, 0.12, mat("#a9a49a", 0.9)); // whatever was here has left a ring
      b.label(kind === 4 ? "On loan" : cycle(["Untitled", "Untitled (II)", "Study", "You, Asleep", "Likeness"], l.dice(8)), -0.1, h - 0.22, 0.1, h - 0.14, 0.242, "#e8e4da", "#3a3a3a");
    },
  },
  "gallery-bench": {
    stands: "middle", half: 0.9, loose: 8,
    build(b, l) {
      const w = 0.65 + l.dice(1) * 0.25;
      b.litFrom(0, 0.8);
      b.occupy([-w, 0, -0.24], [w, 0.45, 0.24]);
      b.soft([-w, 0.32, -0.24], [w, 0.45, 0.24], 0.04, mat(l.color(2, ["#2a2624", "#6a3a30", "#4a4a44"]), 0.45));
      for (const x of [-w + 0.12, w - 0.16]) b.box([x, 0, -0.2], [x + 0.04, 0.33, 0.2], DARK_STEEL);
    },
  },
  "guard-chair": {
    stands: "wall", half: 0.3, loose: 25,
    build(b, l) {
      b.litFrom(0, 1);
      b.occupy([-0.24, 0, 0.15], [0.24, 0.9, 0.62]);
      chair(b, 0, 0.4, 1, l.wood, mat("#2a2a2c", 0.9));
      if (l.dice(1) < 0.4) b.soft([-0.18, 0.49, 0.28], [0.12, 0.53, 0.5], 0.015, mat("#22304a", 0.95));
    },
  },
  "leaning-canvas": {
    stands: "wall", half: 0.7,
    build(b, l) {
      b.litFrom(0, 0.8);
      const count = 1 + Math.floor(l.dice(1) * 3);
      b.occupy([-0.6, 0, 0], [0.6, 1.1, 0.32]);
      for (let i = 0; i < count; i++) {
        const [w, h, x] = [0.35 + l.dice(i + 2) * 0.22, 0.6 + l.dice(i + 5) * 0.55, (l.dice(i + 8) - 0.5) * 0.25];
        // Face to the wall, so all there is to see is the stretcher
        const z = 0.08 + i * 0.07;
        b.box([x - w, 0.0, z], [x + w, h, z + 0.012], PAPER);
        for (const [x0, x1, y0, y1] of [[x - w, x + w, 0, 0.05], [x - w, x + w, h - 0.05, h], [x - w, x - w + 0.05, 0, h], [x + w - 0.05, x + w, 0, h], [x - w, x + w, h / 2 - 0.02, h / 2 + 0.02]]) b.box([x0, y0, z + 0.012], [x1, y1, z + 0.035], l.wood);
      }
    },
  },

  // --- Outside
  shrub: {
    stands: "middle", half: 0.7, loose: 180,
    build(b, l) {
      const r = 0.32 + l.dice(1) * 0.3;
      b.litFrom(0, r + 0.5);
      b.occupy([-r * 0.8, 0, -r * 0.8], [r * 0.8, r * 1.6, r * 0.8]);
      for (let i = 0; i < 4; i++) b.ball((l.dice(i) - 0.5) * r, r * (0.7 + l.dice(i + 4) * 0.4), (l.dice(i + 8) - 0.5) * r, [r * 0.72, r * 0.68, r * 0.7], GREENS[i % 3], 0.16, l.dice(i + 12));
      foliage(b, 0, 0.1, r * 1.75, 0, r * 1.25, 70, 0.1, 0.9);
    },
  },
  topiary: {
    stands: "middle", half: 0.55, loose: 180,
    build(b, l) {
      const kind = Math.floor(l.dice(1) * 4);
      const green = GREENS[Math.floor(l.dice(2) * 3)];
      b.litFrom(0, 1);
      b.occupy([-0.35, 0, -0.35], [0.35, 1.7, 0.35]);
      b.cylinder(0, 0, 0.5, 0, 0.045, 0.035, mat("#4a3a28", 1), 8);
      if (kind === 0) for (const [y, r] of [[0.62, 0.38], [1.22, 0.29], [1.68, 0.2]]) b.ball(0, y, 0, [r, r, r], green, 0.07, l.roll);
      else if (kind === 1) for (let i = 0; i < 9; i++) b.ball(Math.sin(i * 1.05) * 0.12, 0.38 + i * 0.17, Math.cos(i * 1.05) * 0.12, [0.36 - i * 0.033, 0.13, 0.36 - i * 0.033], green, 0.08, l.dice(i));
      else if (kind === 2) b.cylinder(0, 0.25, 1.95, 0, 0.42, 0.04, green, 16);
      else {
        // It was going to be some sort of animal
        b.ball(0, 0.78, 0, [0.27, 0.3, 0.5], green, 0.12, l.roll);
        b.ball(0.02, 1.25, 0.36, [0.17, 0.2, 0.2], green, 0.12, l.roll + 0.3);
        for (const x of [-0.09, 0.12]) b.ball(x, 1.52, 0.33, [0.04, 0.17, 0.05], green, 0.1, x);
      }
      foliage(b, 0, 0.3, 1.6, 0, 0.42, 60, 0.07, 0.8);
    },
  },
  "stone-urn": {
    stands: "wall", half: 0.4,
    build(b, l) {
      const stone = mat("#8b877c", 0.95);
      b.litFrom(0, 1);
      b.occupy([-0.28, 0, 0.12], [0.28, 0.9, 0.68]);
      b.box([-0.2, 0, 0.2], [0.2, 0.22, 0.6], stone);
      b.bowl(0, 0.22, 0.4, [[0.08, 0], [0.07, 0.1], [0.22, 0.28], [0.27, 0.5], [0.31, 0.54]], stone, stone);
      b.cylinder(0, 0.66, 0.7, 0.4, 0.25, 0.25, SOIL);
      if (l.dice(1) < 0.7) foliage(b, 0, 0.7, 1.15, 0.4, 0.3, 40, 0.13, 0.7);
    },
  },
  birdbath: {
    stands: "middle", half: 0.4, loose: 180,
    build(b) {
      const stone = mat("#918d82", 0.95);
      b.litFrom(0, 0.8);
      b.occupy([-0.22, 0, -0.22], [0.22, 0.85, 0.22]);
      b.bowl(0, 0, 0, [[0.24, 0], [0.22, 0.06], [0.09, 0.14], [0.07, 0.5], [0.1, 0.68], [0.36, 0.78], [0.38, 0.84], [0.34, 0.84], [0.05, 0.77]], stone, stone);
      b.cylinder(0, 0.8, 0.815, 0, 0.31, 0.32, mat("#1c2628", 0.05), 22);
    },
  },
  "garden-bench": {
    stands: "wall", half: 0.9, loose: 6,
    build(b, l) {
      const s = mat(l.color(1, ["#6a6a5c", "#5c4a38", "#3f5048"]), 0.8);
      b.litFrom(0, 1.1);
      b.occupy([-0.8, 0, 0.12], [0.8, 0.9, 0.68]);
      for (let i = 0; i < 4; i++) b.box([-0.78, 0.42, 0.18 + i * 0.12], [0.78, 0.45, 0.28 + i * 0.12], s);
      for (let i = 0; i < 9; i++) if (l.dice(i) > 0.08) b.box([-0.74 + i * 0.18, 0.45, 0.13], [-0.69 + i * 0.18, 0.88, 0.16], s);
      b.box([-0.8, 0.86, 0.12], [0.8, 0.93, 0.17], s);
      for (const x of [-0.8, 0.74]) {
        b.box([x, 0, 0.12], [x + 0.06, 0.9, 0.18], s);
        b.box([x, 0, 0.6], [x + 0.06, 0.64, 0.66], s);
        b.box([x - 0.01, 0.62, 0.12], [x + 0.07, 0.66, 0.7], s);
      }
    },
  },
  gnome: {
    stands: "wall", half: 0.25, loose: 60,
    build(b, l) {
      const coat = mat(l.color(1, ["#33568a", "#7a3a2a", "#3f6a3a"]), 0.7);
      const hat = mat("#a82a22", 0.7);
      b.litFrom(0, 0.8);
      b.occupy([-0.14, 0, 0.3], [0.14, 0.4, 0.58]);
      b.ball(0, 0.16, 0.45, [0.12, 0.16, 0.11], coat);
      b.ball(0, 0.33, 0.45, [0.075, 0.08, 0.075], mat("#c49a7a", 0.7));
      b.ball(0, 0.27, 0.51, [0.07, 0.1, 0.05], WHITE);
      b.cylinder(0, 0.38, 0.62, 0.44, 0.085, 0.005, hat, 12);
      for (const x of [-0.06, 0.06]) b.ball(x, 0.03, 0.5, [0.045, 0.035, 0.07], BLACK);
    },
  },
  wheelbarrow: {
    stands: "middle", half: 0.7, loose: 180,
    build(b, l) {
      const tray = mat(l.color(1, ["#3f6a4a", "#7a3a2a", "#6a6a68"]), 0.6);
      b.litFrom(0, 1.1);
      b.occupy([-0.32, 0, -0.5], [0.32, 0.6, 0.7]);
      b.disc(0, 0.18, 0.55, 0.62, 0.02, STEEL);
      b.ball(0, 0.18, 0.58, [0.035, 0.18, 0.18], RUBBER);
      b.bowl(0, 0.28, 0.05, [[0.02, 0], [0.24, 0.02], [0.4, 0.3]], tray, tray);
      for (const x of [-0.2, 0.2]) {
        b.tube([[x * 0.3, 0.2, 0.58], [x, 0.28, 0.1], [x * 1.4, 0.5, -0.9]], 0.018, l.wood);
        b.tube([[x, 0.3, -0.1], [x * 1.2, 0.01, -0.25]], 0.015, STEEL);
      }
      if (l.dice(2) < 0.6) b.ball(0, 0.5, 0.05, [0.28, 0.12, 0.28], SOIL, 0.25, l.roll);
    },
  },
  snowman: {
    stands: "middle", half: 0.55, loose: 180,
    build(b, l) {
      const snow = mat("#e4eaf0", 0.95);
      const tall = 0.8 + l.dice(1) * 0.35;
      b.litFrom(0, 1);
      b.occupy([-0.36 * tall, 0, -0.36 * tall], [0.36 * tall, 1.5 * tall, 0.36 * tall]);
      for (const [y, r] of [[0.32, 0.42], [0.88, 0.3], [1.29, 0.2]]) b.ball((l.dice(y * 10) - 0.5) * 0.05, y * tall, 0, [r * tall, r * tall * 0.92, r * tall], snow, 0.05, l.dice(y * 7));
      // No face, or the face is on the other side
      if (l.dice(2) < 0.5) {
        for (const x of [-0.06, 0.07]) b.ball(x, 1.34 * tall, 0.18 * tall, [0.018, 0.02, 0.018], BLACK);
        b.tube([[0, 1.28 * tall, 0.17 * tall], [0.01, 1.27 * tall, 0.36 * tall]], 0.016, mat("#c8702a", 0.8));
      }
      for (const side of [-1, 1]) b.tube([[side * 0.25, 0.95 * tall, 0], [side * 0.5, 1.12 * tall, 0.04], [side * 0.66, 1.05 * tall + side * 0.1, 0.02]], 0.012, mat("#3a2c20", 1));
    },
  },
  "snow-drift": {
    stands: "wall", half: 1.4,
    build(b, l) {
      const snow = mat("#dfe6ee", 0.95);
      b.litFrom(0, 1.2);
      for (let i = 0; i < 4; i++) b.ball(-0.9 + i * 0.6 + l.dice(i) * 0.2, 0, 0.1, [0.6, 0.14 + l.dice(i + 4) * 0.34, 0.45 + l.dice(i + 8) * 0.35], snow, 0.08, l.dice(i + 12));
    },
  },
  sled: {
    stands: "middle", half: 0.4, loose: 180,
    build(b, l) {
      b.litFrom(0, 0.9);
      b.occupy([-0.24, 0, -0.45], [0.24, 0.2, 0.45]);
      for (let i = 0; i < 4; i++) b.box([-0.21 + i * 0.11, 0.17, -0.42], [-0.12 + i * 0.11, 0.19, 0.4], l.wood);
      for (const x of [-0.2, 0.2]) b.tube([[x, 0.015, -0.45], [x, 0.015, 0.3], [x, 0.09, 0.5], [x, 0.2, 0.46]], 0.012, mat("#a82a22", 0.5));
      b.tube([[-0.18, 0.2, 0.46], [0.1, 0.03, 0.8], [0.18, 0.2, 0.46]], 0.008, CARD);
    },
  },
  mailbox: {
    stands: "wall", half: 0.25, loose: 12,
    build(b, l) {
      b.litFrom(0, 1);
      b.occupy([-0.12, 0, 0.35], [0.12, 1.25, 0.6]);
      b.box([-0.04, 0, 0.44], [0.04, 1.0, 0.52], l.wood);
      b.soft([-0.11, 1.0, 0.24], [0.11, 1.24, 0.7], 0.08, mat(l.color(1, ["#3a3c40", "#7a7c7e", "#5a2a26"]), 0.4, 0.4));
      b.box([0.112, 1.1, 0.35], [0.12, 1.3, 0.39], mat("#c0322a", 0.5));
    },
  },
  bins: {
    stands: "wall", half: 0.7, loose: 4,
    build(b, l) {
      b.litFrom(0, 1);
      const count = 1 + Math.floor(l.dice(1) * 2.6);
      for (let i = 0; i < count; i++) {
        const x = (i - (count - 1) / 2) * 0.62;
        b.occupy([x - 0.27, 0, 0.1], [x + 0.27, 1.0, 0.7]);
        const s = mat(cycle(["#2f4a38", "#2c3238", "#3f3a34"], l.dice(i + 2)), 0.6);
        b.soft([x - 0.26, 0.08, 0.12], [x + 0.26, 0.94, 0.66], 0.04, s);
        b.soft([x - 0.28, 0.94, 0.08], [x + 0.28, 1.0, 0.72], 0.025, s);
        for (const side of [-1, 1]) b.ball(x + side * 0.22, 0.1, 0.16, [0.03, 0.1, 0.1], RUBBER);
      }
    },
  },

  // --- Motels
  "patio-chair": {
    stands: "wall", half: 0.4, loose: 30,
    build(b, l) {
      const shell = mat(l.color(1, ["#4f8a86", "#c26a4a", "#d8c89a"]), 0.4);
      b.litFrom(0, 1.1);
      b.occupy([-0.3, 0, 0.2], [0.3, 0.85, 0.78]);
      // The metal kind, with a back like a shell
      for (let i = -3; i <= 3; i++) b.tube([[i * 0.07, 0.38, 0.68], [i * 0.072, 0.35, 0.42], [i * 0.085, 0.5, 0.29], [i * 0.095, 0.86 - Math.abs(i) * 0.035, 0.22]], 0.034, shell);
      for (const x of [-0.3, 0.3]) b.tube([[x * 0.8, 0.56, 0.26], [x, 0.58, 0.64], [x, 0.03, 0.72], [x, 0.02, 0.24], [x * 0.7, 0.33, 0.5]], 0.014, WHITE);
    },
  },
  "ice-machine": {
    stands: "wall", half: 0.6,
    build(b, l) {
      b.litFrom(0, 1.5);
      b.occupy([-0.5, 0, 0.04], [0.5, 1.7, 0.85]);
      b.soft([-0.5, 0.06, 0.04], [0.5, 0.95, 0.85], 0.03, WHITE);
      b.soft([-0.46, 0.96, 0.04], [0.46, 1.7, 0.72], 0.03, mat("#b8bcbc", 0.35, 0.3));
      b.box([-0.4, 0.55, 0.85], [0.4, 0.88, 0.868], mat("#8a9296", 0.4));
      b.label("ICE", -0.36, 1.2, 0.36, 1.6, 0.725, "#2f6fae", "#f2f6fa", l.dice(1) < 0.75);
      b.light(0, 1.4, 1.0, "#bcd8ff", 5, { range: 6 });
    },
  },
  "ashtray-stand": {
    stands: "wall", half: 0.2,
    build(b) {
      b.litFrom(0, 0.8);
      b.occupy([-0.12, 0, 0.2], [0.12, 0.65, 0.44], false);
      b.cylinder(0, 0, 0.03, 0.32, 0.14, 0.12, DARK_STEEL);
      b.cylinder(0, 0.03, 0.6, 0.32, 0.02, 0.02, DARK_STEEL, 8);
      b.bowl(0, 0.58, 0.32, [[0.02, 0], [0.12, 0.02], [0.13, 0.07]], STEEL, mat("#6a665e", 1));
    },
  },
  "housekeeping-cart": {
    stands: "middle", half: 0.7, loose: 25,
    build(b, l) {
      b.litFrom(0, 0.9);
      b.occupy([-0.6, 0, -0.27], [0.6, 1.1, 0.27]);
      for (const y of [0.18, 0.58, 0.96]) b.box([-0.45, y, -0.25], [0.45, y + 0.025, 0.25], DARK_STEEL);
      for (const x of [-0.45, 0.42]) for (const z of [-0.25, 0.22]) b.box([x, 0.08, z], [x + 0.03, 1.02, z + 0.03], DARK_STEEL);
      for (const [y, n] of [[0.205, 5], [0.605, 6]] as const) for (let i = 0; i < 3; i++) for (let k = 0; k < n * l.dice(i + y); k++) b.soft([-0.42 + i * 0.28, y + k * 0.045, -0.19], [-0.17 + i * 0.28, y + 0.042 + k * 0.045, 0.19], 0.018, mat(k % 3 ? "#d8d6cc" : "#9fb0b8", 1));
      b.soft([0.46, 0.25, -0.22], [0.66, 0.98, 0.22], 0.09, mat("#8a8f6a", 1));
      for (let i = 0; i < 4; i++) b.cylinder(-0.35 + i * 0.12, 0.985, 1.14, 0.1 - (i % 2) * 0.16, 0.03, 0.02, mat(cycle(["#5a9ac0", "#d8d8d4", "#c0a83a"], l.dice(i + 30)), 0.4), 8);
      b.tube([[-0.5, 0.06, 0.1], [-0.52, 0.8, 0.05], [-0.48, 1.45, 0.02]], 0.014, l.wood);
    },
  },

  // --- Showrooms
  bed: {
    stands: "wall", half: 0.95,
    build(b, l) {
      const cover = mat(l.color(1, ["#6d7f8a", "#a8816a", "#7a8068", "#8a6a7a"]), 1);
      const w = l.dice(2) < 0.35 ? 0.5 : 0.8;
      b.litFrom(0, 2.6);
      b.occupy([-w, 0, 0.03], [w, 0.6, 2.05]);
      b.soft([-w - 0.03, 0.05, 0.02], [w + 0.03, 1.02, 0.1], 0.02, l.wood);
      b.box([-w, 0.08, 0.1], [w, 0.28, 2.02], l.wood);
      b.soft([-w + 0.01, 0.28, 0.1], [w - 0.01, 0.5, 2.0], 0.06, WHITE);
      b.soft([-w - 0.02, 0.32, 0.68], [w + 0.02, 0.535, 2.06], 0.06, cover);
      for (const x of w > 0.6 ? [-0.38, 0.38] : [0]) b.ball(x, 0.56, 0.34, [0.31, 0.085, 0.19], mat("#e2ded2", 1), 0.1, l.dice(x + 3));
      // Somebody has been under this one
      if (l.dice(4) < 0.4) b.ball(-0.12, 0.52, 1.3, [0.26, 0.11, 0.6], cover, 0.12, l.roll);
    },
  },
  nightstand: {
    stands: "wall", half: 0.3,
    build(b, l) {
      b.litFrom(0, 0.9);
      b.occupy([-0.24, 0, 0.03], [0.24, 0.55, 0.42]);
      b.box([-0.24, 0.1, 0.03], [0.24, 0.55, 0.42], l.wood);
      legs(b, -0.23, 0.23, 0.05, 0.4, 0.1, 0.03, l.wood);
      b.disc(0, 0.34, 0.42, 0.44, 0.015, BRASS, 8);
      tableLamp(b, 0, 0.55, 0.22);
    },
  },
  armchair: {
    stands: "middle", half: 0.7, loose: 70,
    build(b, l) {
      b.litFrom(0, 1.2);
      const s = mat(l.color(1, ["#8d7c62", "#5f6b4c", "#4a5468", "#a86a4a"]), 0.95);
      b.occupy([-0.42, 0, -0.42], [0.42, 0.75, 0.42]);
      b.soft([-0.42, 0.12, -0.4], [0.42, 0.36, 0.42], 0.08, s);
      b.soft([-0.36, 0.34, -0.2], [0.36, 0.48, 0.44], 0.07, s);
      b.ball(0, 0.6, -0.34, [0.4, 0.38, 0.13], s);
      for (const x of [-0.38, 0.38]) b.soft([x - 0.09, 0.2, -0.38], [x + 0.09, 0.6, 0.38], 0.08, s);
      for (const x of [-0.32, 0.32]) for (const z of [-0.3, 0.32]) b.cylinder(x, 0, 0.13, z, 0.015, 0.025, l.wood, 8);
    },
  },
  rug: {
    stands: "middle", half: 1.3, loose: 20,
    build(b, l) {
      const [w, d] = [0.9 + l.dice(1) * 0.4, 0.65 + l.dice(2) * 0.4];
      b.litFrom(0, 0);
      const [c0, c1, c2] = [l.color(3, ["#6a2f2a", "#2f4a5a", "#7a6a4a"]), l.color(4, ["#c8b48a", "#a86a4a", "#4a5a4a"]), "#2a2420"];
      if (l.dice(5) < 0.4) {
        for (const [k, c] of [c2, c0, c1, c0].entries()) b.cylinder(0, 0.002, 0.008 + k * 0.002, 0, d * (1 - k * 0.2), d * (1 - k * 0.2), mat(c, 1), 30);
      } else [[0, c0], [0.09, c1], [0.14, c0], [0.42, c2]].forEach(([inset, c], k) => b.box([-w + Number(inset), 0.002, -d + Number(inset)], [w - Number(inset), 0.008 + k * 0.002, d - Number(inset)], mat(String(c), 1)));
    },
  },
  "price-tag": {
    stands: "middle", half: 0.25, loose: 40,
    build(b, l) {
      b.litFrom(0, 0.6);
      b.occupy([-0.12, 0, -0.12], [0.12, 1.2, 0.12], false);
      b.cylinder(0, 0, 0.025, 0, 0.15, 0.13, DARK_STEEL);
      b.cylinder(0, 0.02, 0.95, 0, 0.012, 0.012, DARK_STEEL, 8);
      b.soft([-0.16, 0.92, -0.01], [0.16, 1.34, 0.006], 0.004, WHITE);
      const price = `${1 + Math.floor(l.dice(1) * 9)}${Math.floor(l.dice(2) * 10)}9`;
      b.label(cycle([`YOUR\nLIVING ROOM\n${price}`, `AS YOU\nREMEMBER IT\n${price}`, "DISPLAY\nONLY", `SLEEPS 2\n${price}`, "SOLD", "SOMEBODY\nLIVES HERE"], l.dice(3)), -0.15, 0.93, 0.15, 1.33, 0.008, "#f0c419", "#1c2a5a");
    },
  },
  "kitchen-units": {
    stands: "wall", half: 1.5,
    build(b, l) {
      const front = mat(l.color(1, ["#d8d2c0", "#6f8478", "#8a5a44"]), 0.4);
      b.litFrom(0, 1.4);
      b.occupy([-1.45, 0, 0], [1.45, 0.92, 0.65]);
      b.occupy([-1.45, 1.45, 0], [1.45, 2.1, 0.36], false);
      b.box([-1.45, 0.1, 0.02], [1.45, 0.88, 0.58], front);
      b.box([-1.43, 0, 0.05], [1.43, 0.1, 0.52], BLACK);
      b.box([-1.47, 0.88, 0], [1.47, 0.92, 0.64], mat("#4a4a48", 0.25));
      for (let i = 0; i < 5; i++) {
        const x = -1.43 + i * 0.574;
        b.box([x, 0.13, 0.58], [x + 0.56, 0.85, 0.6], front);
        b.box([x + 0.45, 0.72, 0.6], [x + 0.47, 0.83, 0.62], STEEL);
        if (i !== 2) {
          b.box([x, 1.45, 0.02], [x + 0.56, 2.1, 0.34], front);
          b.box([x + 0.45, 1.5, 0.34], [x + 0.47, 1.61, 0.36], STEEL);
        }
      }
      // No water behind it
      b.box([-0.28, 0.921, 0.12], [0.28, 0.925, 0.52], STEEL);
      b.tube([[0, 0.92, 0.1], [0, 1.2, 0.1], [0, 1.26, 0.2], [0, 1.15, 0.28]], 0.013, STEEL);
      b.bowl(0.8, 0.92, 0.3, [[0.04, 0], [0.13, 0.09]], PAPER, PAPER);
      for (let i = 0; i < 4; i++) b.ball(0.76 + (i % 2) * 0.08, 0.99, 0.27 + (i >> 1) * 0.07, [0.04, 0.04, 0.04], mat("#b04a2a", 0.3));
    },
  },
  wardrobe: {
    stands: "wall", half: 0.7,
    build(b, l) {
      b.litFrom(0, 1.3);
      b.occupy([-0.6, 0, 0], [0.6, 2.0, 0.6]);
      carcass(b, -0.6, 0.6, 0.02, 2.0, 0.02, 0.56, 0.03, l.wood);
      const open = l.dice(1) < 0.45;
      for (const side of [-1, 1]) {
        const x = side * 0.3;
        if (open && side > 0) {
          b.box([0.57, 0.06, 0.56], [0.6, 1.97, 1.1], l.wood);
          b.box([0.02, 0.06, 0.06], [0.56, 1.94, 0.1], BLACK);
          for (let i = 0; i < 3; i++) b.soft([0.12 + i * 0.13, 0.8, 0.18], [0.17 + i * 0.13, 1.65, 0.48], 0.02, mat(cycle(SPINES, l.dice(i + 5)), 1));
        } else {
          b.box([x - 0.285, 0.06, 0.56], [x + 0.285, 1.97, 0.585], l.wood);
          b.box([-side * 0.03 + x - x + side * 0.05 - 0.008, 0.95, 0.585], [side * 0.05 + 0.008, 1.12, 0.61], BRASS);
        }
      }
    },
  },
  "flat-pack": {
    stands: "middle", half: 0.8, loose: 60,
    build(b, l) {
      b.litFrom(0, 0.9);
      for (let i = 0; i < 2 + l.dice(1) * 4; i++) {
        const x = (l.dice(i + 2) - 0.5) * 0.12;
        b.soft([-0.7 + x, i * 0.1, -0.24], [0.68 + x, 0.095 + i * 0.1, 0.24], 0.008, CARD);
        b.occupy([-0.7, 0, -0.24], [0.7, 0.1 + i * 0.1, 0.24], false);
      }
    },
  },

  // --- Changing rooms
  "locker-bench": {
    stands: "middle", half: 1.1, loose: 4,
    build(b, l) {
      b.litFrom(0, 0.8);
      b.occupy([-1.0, 0, -0.19], [1.0, 0.45, 0.19]);
      for (const z of [-0.17, -0.05, 0.07]) b.soft([-1.0, 0.41, z], [1.0, 0.45, z + 0.105], 0.01, l.wood);
      for (const x of [-0.75, 0.75]) b.tube([[x, 0.41, -0.15], [x, 0.02, -0.17], [x, 0.41, 0], [x, 0.02, 0.17], [x, 0.41, 0.15]], 0.016, STEEL);
      if (l.dice(1) < 0.5) b.soft([-0.6, 0.45, -0.13], [-0.25, 0.5, 0.13], 0.02, mat(l.color(2, ["#4f8fb0", "#c8c4b8", "#b06a5a"]), 1));
      if (l.dice(3) < 0.3) for (const x of [0.3, 0.42]) b.soft([x, 0, -0.42], [x + 0.09, 0.03, -0.16], 0.012, mat(l.color(4, ["#2f6fae", "#c04a3a"]), 0.7));
    },
  },
  "towel-bin": {
    stands: "wall", half: 0.4, loose: 10,
    build(b, l) {
      b.litFrom(0, 1);
      b.occupy([-0.32, 0, 0.1], [0.32, 0.75, 0.62]);
      for (const x of [-0.31, 0.29]) for (const z of [0.11, 0.59]) b.box([x, 0, z], [x + 0.02, 0.78, z + 0.02], STEEL);
      b.soft([-0.29, 0.14, 0.13], [0.29, 0.74, 0.59], 0.06, mat("#9aa8ac", 1));
      for (let i = 0; i < 5; i++) b.ball((l.dice(i) - 0.5) * 0.36, 0.74 + l.dice(i + 5) * 0.08, 0.36 + (l.dice(i + 9) - 0.5) * 0.26, [0.15, 0.07, 0.13], mat(i % 2 ? "#d8dcd8" : "#6fa0b8", 1), 0.3, l.dice(i + 14));
    },
  },
  "wet-floor": {
    stands: "middle", half: 0.3, loose: 180,
    build(b) {
      const s = mat("#d8b21f", 0.5);
      b.litFrom(0, 0.5);
      b.occupy([-0.15, 0, -0.16], [0.15, 0.6, 0.16], false);
      for (const side of [-1, 1]) b.tube([[0, 0.6, side * 0.01], [0, 0.0, side * 0.16]], 0.02, s);
      b.soft([-0.15, 0.03, 0.09], [0.15, 0.58, 0.115], 0.01, s);
      b.soft([-0.15, 0.03, -0.115], [0.15, 0.58, -0.09], 0.01, s);
      b.label("CAUTION\nWET", -0.13, 0.12, 0.13, 0.52, 0.117, "#d8b21f", "#1c1a16");
    },
  },
  "hair-dryer": {
    stands: "wall", half: 0.35,
    build(b) {
      b.litFrom(0, 0.7);
      b.soft([-0.14, 1.25, 0], [0.14, 1.6, 0.18], 0.05, WHITE);
      b.cylinder(0, 1.12, 1.26, 0.11, 0.045, 0.055, STEEL);
      b.disc(0, 1.45, 0.18, 0.2, 0.035, STEEL, 12);
    },
  },
  sinks: {
    stands: "wall", half: 1.3,
    build(b, l) {
      const count = 2 + Math.floor(l.dice(1) * 2);
      b.litFrom(0, 1);
      for (let i = 0; i < count; i++) {
        const x = (i - (count - 1) / 2) * 0.8;
        b.occupy([x - 0.27, 0.4, 0], [x + 0.27, 0.86, 0.46]);
        b.bowl(x, 0.6, 0.25, [[0.04, 0], [0.18, 0.05], [0.25, 0.22], [0.27, 0.24], [0.24, 0.24]], WHITE, WHITE);
        b.tube([[x, 0.84, 0.03], [x, 0.98, 0.04], [x, 1.0, 0.14], [x, 0.93, 0.18]], 0.014, STEEL);
        b.tube([[x, 0.6, 0.25], [x, 0.42, 0.24], [x, 0.4, 0.08], [x, 0.42, 0.0]], 0.02, STEEL);
        if (l.dice(i + 4) > 0.2) b.box([x - 0.25, 1.25, 0.004], [x + 0.25, 1.95, 0.014], mat("#39444a", 0.06));
      }
    },
  },

  // --- Backstage
  "costume-rack": {
    stands: "wall", half: 1.0, loose: 12,
    build(b, l) {
      b.litFrom(0, 1.2);
      b.occupy([-0.85, 0, 0.2], [0.85, 1.7, 0.7]);
      for (const x of [-0.85, 0.85]) {
        b.tube([[x, 0.06, 0.45], [x, 1.65, 0.45]], 0.018, STEEL);
        b.tube([[x, 0.07, 0.2], [x, 0.09, 0.45], [x, 0.07, 0.7]], 0.018, STEEL);
      }
      b.tube([[-0.85, 1.65, 0.45], [0, 1.63, 0.45], [0.85, 1.65, 0.45]], 0.018, STEEL);
      for (let i = 0; i < 13; i++) {
        if (l.dice(i) < 0.22) continue;
        const x = -0.75 + i * 0.125;
        const long = 0.55 + l.dice(i + 20) * 0.75;
        b.soft([x - 0.03, 1.58 - long, 0.22 + l.dice(i + 50) * 0.05], [x + 0.045, 1.56, 0.68], 0.03, mat(cycle(["#6a1f28", "#2a3f5a", "#8a7a4a", "#c8bfa8", "#3a2a4a", "#1f1f22", "#7a4a2a", "#3f5a3a"], l.dice(i + 80)), 1));
      }
    },
  },
  "scenery-flat": {
    stands: "wall", half: 1.4,
    build(b, l) {
      b.litFrom(0, 1);
      const count = 2 + Math.floor(l.dice(1) * 3);
      b.occupy([-1.25, 0, 0], [1.25, 2.6, 0.1 + count * 0.11]);
      for (let i = 0; i < count; i++) {
        const [w, h] = [0.7 + l.dice(i + 3) * 0.45, 2.1 + l.dice(i + 7) * 0.5];
        const x = (l.dice(i + 11) - 0.5) * 0.4;
        const z = 0.05 + (count - i) * 0.1;
        const [x0, x1] = [x - w, x + w];
        for (const s of [x0, x1 - 0.07, x - 0.035]) b.box([s, 0, z], [s + 0.07, h, z + 0.03], CARD);
        for (const y of [0, h * 0.5, h - 0.07]) b.box([x0, y, z], [x1, y + 0.07, z + 0.03], CARD);
        b.box([x0, 0, z - 0.008], [x1, h, z], mat(cycle(["#c8bca0", "#a8b0a0", "#b89a80"], l.dice(i + 15)), 1));
        b.label(cycle(["ACT 2", "THIS SIDE BACK", "KITCHEN L", "SKY", "ACT 5", "DO NOT STRIKE"], l.dice(i + 19)), x0 + 0.12, h * 0.6, x0 + 0.6, h * 0.7, z + 0.002, "#bcb098", "#3a3226");
      }
    },
  },
  backdrop: {
    stands: "wall", half: 5,
    build(b, l) {
      // Somebody painted a street on it, and an evening
      b.litFrom(0, 2.5);
      const paint = (c: string) => ({ ...mat(c, 1), emissive: 0.16 });
      const flat = (x0: number, y0: number, x1: number, y1: number, k: number, c: string) => b.box([x0, y0, 0.1 + k * 0.003], [x1, y1, 0.103 + k * 0.003], paint(c));
      b.tube([[-5.1, 5.5, 0.1], [5.1, 5.5, 0.1]], 0.05, BLACK, 8);
      ["#2c3a5a", "#4a4a6a", "#7a5a6a", "#b8785a", "#d8a468"].forEach((c, i) => flat(-5, 0.1 + (4 - i) * 1.08, 5, 0.1 + (5 - i) * 1.08, 0, c));
      let x = -5;
      for (let i = 0; x < 4.9; i++) {
        const w = Math.min(0.9 + l.dice(i) * 1.1, 5 - x);
        const h = 1.7 + l.dice(i + 9) * 1.9;
        flat(x, 0.1, x + w, h, 1 + (i % 2), cycle(["#3a2c34", "#2e2a3a", "#45323a"], l.dice(i + 17)));
        for (let k = 0; k < Math.floor(w / 0.45); k++) for (let j = 0; j < Math.floor(h / 0.8) - 1; j++) {
          if (l.dice(i * 31 + k * 7 + j) < 0.6) flat(x + 0.14 + k * 0.45, 1.1 + j * 0.75, x + 0.36 + k * 0.45, 1.5 + j * 0.75, 4, l.dice(i * 17 + k + j * 5) < 0.4 ? "#ffd27a" : "#1c1a24");
        }
        flat(x + w * 0.4, 0.1, x + w * 0.4 + 0.34, 0.85, 4, "#7a2f2a");
        x += w;
      }
    },
  },
  "ghost-light": {
    stands: "middle", half: 0.3,
    build(b) {
      b.litFrom(0, 0.8);
      b.occupy([-0.15, 0, -0.15], [0.15, 1.6, 0.15], false);
      for (let i = 0; i < 3; i++) b.tube([[0, 0.25, 0], [Math.cos(i * 2.09) * 0.28, 0.01, Math.sin(i * 2.09) * 0.28]], 0.014, BLACK);
      b.cylinder(0, 0.2, 1.42, 0, 0.014, 0.014, BLACK, 8);
      b.cylinder(0, 1.42, 1.5, 0, 0.025, 0.03, BRASS, 10);
      b.ball(0, 1.56, 0, [0.05, 0.065, 0.05], b.lamp("#ffd9a0", 9));
      for (let i = 0; i < 6; i++) b.tube([[Math.cos(i * 1.05) * 0.03, 1.48, Math.sin(i * 1.05) * 0.03], [Math.cos(i * 1.05) * 0.1, 1.58, Math.sin(i * 1.05) * 0.1], [0, 1.72, 0]], 0.003, STEEL, 4);
      b.tube([[0, 0.03, 0.02], [0.4, 0.012, 0.3], [0.7, 0.012, 1.1], [1.6, 0.012, 1.3]], 0.008, BLACK);
      b.light(0, 1.56, 0, "#ffd9a0", 26, { range: 22 });
    },
  },
  trunk: {
    stands: "wall", half: 0.6, loose: 15,
    build(b, l) {
      const s = mat(l.color(1, ["#4a3426", "#26313a", "#3a2626"]), 0.7);
      const open = l.dice(2) < 0.35;
      b.litFrom(0, 1);
      b.occupy([-0.5, 0, 0.1], [0.5, 0.6, 0.66]);
      b.soft([-0.5, 0, 0.1], [0.5, 0.42, 0.66], 0.015, s);
      for (const x of [-0.5, -0.17, 0.13, 0.46]) b.box([x, 0, 0.09], [x + 0.04, 0.43, 0.67], BRASS);
      if (open) {
        b.soft([-0.5, 0.42, 0.04], [0.5, 0.98, 0.14], 0.03, s);
        b.box([-0.46, 0.38, 0.16], [0.46, 0.425, 0.62], BLACK);
        for (let i = 0; i < 4; i++) b.ball(-0.3 + i * 0.2, 0.42, 0.38, [0.15, 0.09, 0.17], mat(cycle(["#8a2f3a", "#c8b070", "#4a5a8a"], l.dice(i + 6)), 1), 0.3, l.dice(i));
      } else b.soft([-0.51, 0.42, 0.09], [0.51, 0.58, 0.67], 0.05, s);
    },
  },
  "make-up-table": {
    stands: "wall", half: 0.85,
    build(b, l) {
      b.litFrom(0, 1.4);
      table(b, -0.75, 0.75, 0.02, 0.5, 0.76, l.wood);
      b.box([-0.55, 0.95, 0.01], [0.55, 1.75, 0.03], mat("#2f3a40", 0.05));
      const on = l.dice(1) < 0.6;
      for (let i = 0; i < 12; i++) {
        const [x, y] = i < 4 ? [-0.48 + i * 0.32, 1.82] : [i % 2 ? -0.63 : 0.63, 0.98 + ((i - 4) >> 1) * 0.24];
        b.ball(x, y, 0.06, [0.035, 0.035, 0.035], on && l.dice(i + 3) > 0.2 ? b.lamp("#ffdca8", 5) : mat("#a8a294", 0.3));
      }
      if (on) b.light(0, 1.45, 0.35, "#ffdca8", 11, { range: 8 });
      for (let i = 0; i < 6; i++) b.cylinder(-0.6 + i * 0.13, 0.76, 0.8 + l.dice(i) * 0.12, 0.15 + l.dice(i + 6) * 0.2, 0.025, 0.02, mat(cycle(["#c8b8a0", "#a83a3a", "#2a2a2c", "#d8c0b0"], l.dice(i + 12)), 0.4), 8);
      chair(b, 0.1, 0.85, -1, l.wood, mat("#6a2f35", 0.9));
      b.occupy([-0.12, 0, 0.63], [0.32, 0.9, 1.07], false);
    },
  },
  "theatre-row": {
    stands: "middle", half: 2,
    build(b, l) {
      const plush = mat(l.color(1, ["#5a1a20"]), 0.95);
      b.litFrom(0, 0.9);
      b.occupy([-1.98, 0, -0.4], [1.98, 0.95, 0.4]);
      for (let i = 0; i < 7; i++) {
        const x = -1.71 + i * 0.57;
        b.soft([x - 0.25, 0.42, -0.34], [x + 0.25, 1.0, -0.22], 0.06, plush);
        // One of them is down
        if (l.dice(i + 5) < 0.1) b.soft([x - 0.24, 0.42, -0.22], [x + 0.24, 0.52, 0.24], 0.04, plush);
        else b.soft([x - 0.24, 0.42, -0.22], [x + 0.24, 0.84, -0.1], 0.04, plush);
      }
      for (let i = 0; i <= 7; i++) {
        const x = -1.995 + i * 0.57;
        b.box([x - 0.02, 0, -0.26], [x + 0.02, 0.6, 0.12], BLACK);
        b.soft([x - 0.035, 0.6, -0.26], [x + 0.035, 0.64, 0.16], 0.015, l.wood);
      }
    },
  },
  curtain: {
    stands: "middle", half: 2,
    build(b, l) {
      const cloth = mat(l.color(1, ["#6a1a22"]), 1);
      const top = 5.6;
      b.occupy([-2, 0, -0.16], [2, 2, 0.16]);
      b.litFrom(0, 1);
      for (let i = 0; i < 17; i++) {
        const x = -2 + i * 0.25;
        const sway = (l.dice(i) - 0.5) * 0.12;
        b.tube([[x, top, 0], [x + sway * 0.3, top * 0.5, sway], [x + sway, 0.02, sway * 1.4]], 0.15 + l.dice(i + 30) * 0.03, cloth, 9);
      }
    },
  },
  "sand-bags": {
    stands: "wall", half: 0.5, loose: 25,
    build(b, l) {
      b.litFrom(0, 1);
      b.occupy([-0.4, 0, 0.12], [0.4, 0.35, 0.62]);
      for (let i = 0; i < 5; i++) b.ball(-0.22 + (i % 3) * 0.24 + (i > 2 ? 0.11 : 0), i > 2 ? 0.24 : 0.09, 0.37 + (l.dice(i) - 0.5) * 0.12, [0.17, 0.095, 0.22], mat("#8a7a58", 1), 0.12, l.dice(i + 5));
      b.tube([[0.1, 0.32, 0.36], [0.2, 0.5, 0.3], [0.45, 0.08, 0.5], [0.6, 0.015, 0.8], [0.3, 0.015, 0.95]], 0.014, CARD);
    },
  },

  // --- Under the floor
  pipes: {
    stands: "wall", half: 2,
    build(b, l) {
      b.litFrom(0, 0.8);
      for (let i = 0; i < 1 + l.dice(1) * 3; i++) {
        const [y, z] = [0.25 + i * 0.22, 0.1 + l.dice(i + 3) * 0.12];
        const r = 0.03 + l.dice(i + 6) * 0.05;
        const s = cycle([mat("#8a5a3a", 0.4, 0.7), mat("#6f7274", 0.5, 0.5), mat("#c8c4b4", 0.95)], l.dice(i + 9));
        b.occupy([-2, y - r, 0], [2, y + r, z + r], false);
        b.tube([[-2, y, z], [-0.7, y + (l.dice(i + 12) - 0.5) * 0.1, z], [0.6, y - (l.dice(i + 14) - 0.5) * 0.1, z], [2, y, z]], r, s, 9);
        for (const x of [-1.3, 0.9]) b.disc(x, y, z - r - 0.01, z + r + 0.012, r * 0.6, DARK_STEEL, 8);
      }
    },
  },
  insulation: {
    stands: "wall", half: 0.9,
    build(b, l) {
      b.litFrom(0, 1);
      b.occupy([-0.6, 0, 0.05], [0.6, 0.35, 0.6]);
      for (let i = 0; i < 5; i++) b.ball(-0.5 + i * 0.25, 0.12 + l.dice(i) * 0.12, 0.3 + (l.dice(i + 5) - 0.5) * 0.2, [0.25, 0.15, 0.26], mat(i % 2 ? "#b88a86" : "#c49a90", 1), 0.3, l.dice(i + 9));
    },
  },
  bricks: {
    stands: "middle", half: 0.4, loose: 180,
    build(b, l) {
      b.litFrom(0, 0.6);
      const n = 3 + Math.floor(l.dice(1) * 9);
      for (let i = 0; i < n; i++) {
        const [x, z] = [(l.dice(i + 2) - 0.5) * 0.5, (l.dice(i + 20) - 0.5) * 0.4];
        const y = i > 5 ? 0.07 : 0;
        b.box([x - 0.1, y, z - 0.05], [x + 0.1, y + 0.065, z + 0.05], mat(cycle(["#8a4a38", "#7a4030", "#9a5a44"], l.dice(i + 40)), 0.95));
      }
      b.occupy([-0.2, 0, -0.18], [0.2, 0.12, 0.18], false);
    },
  },
  "paint-tins": {
    stands: "wall", half: 0.4,
    build(b, l) {
      b.litFrom(0, 0.8);
      b.occupy([-0.32, 0, 0.08], [0.32, 0.36, 0.5]);
      for (let i = 0; i < 4; i++) {
        const [x, z, y] = i < 3 ? [-0.2 + i * 0.2, 0.2 + l.dice(i) * 0.14, 0] : [-0.1, 0.24, 0.18];
        b.cylinder(x, y, y + 0.17, z, 0.082, 0.082, STEEL);
        b.cylinder(x, y + 0.03, y + 0.13, z, 0.084, 0.084, mat(cycle(["#c8bfa4", "#5a7a8a", "#8a3a30", "#7a8a5a"], l.dice(i + 4)), 0.8));
      }
    },
  },

  // --- Trains and platforms
  "map-board": {
    stands: "wall", half: 0.9,
    build(b, l) {
      b.litFrom(0, 0.8);
      b.soft([-0.8, 0.9, 0], [0.8, 2.05, 0.05], 0.012, STEEL);
      b.box([-0.76, 0.94, 0.05], [0.76, 2.01, 0.054], PAPER);
      const lines = ["#c0392b", "#2a6fb0", "#3a8a4a", "#d8a020", "#6a4a8a"];
      lines.slice(0, 3 + Math.floor(l.dice(1) * 3)).forEach((c, i) => {
        // They all end up in the same place
        const pts = Array.from({ length: 5 }, (_, k): V3 => [-0.65 + k * 0.325, 1.2 + (k === 4 ? 0.3 : l.dice(i * 5 + k) * 0.65), 0.058]);
        b.tube(pts, 0.009, mat(c, 0.6), 5);
        for (const [x, y] of pts) b.disc(x, y, 0.06, 0.07, 0.014, WHITE, 10);
      });
      b.disc(0.65, 1.5, 0.06, 0.075, 0.035, mat("#c0392b", 0.5));
    },
  },
  advert: {
    stands: "wall", half: 1.3,
    build(b, l) {
      const lit = l.dice(1) < 0.6;
      b.litFrom(0, 1);
      b.soft([-1.15, 0.75, 0], [1.15, 2.2, 0.07], 0.015, DARK_STEEL);
      const [paper, ink] = cycle([["#c8402f", "#f4e8d0"], ["#f0d060", "#2a2a4a"], ["#2f5f7a", "#e8e0c8"], ["#e4ddc8", "#5a2a2a"], ["#3f6a4a", "#f0ead8"]], l.dice(2));
      b.label(cycle(["WISH YOU\nWERE HERE", "YOU ARE\nALREADY LATE", "HOME IS\nONE STOP AWAY", "HAVE YOU\nSEEN IT?", "NOTHING\nTO DECLARE", "SLEEP\nON IT"], l.dice(3)), -1.1, 0.8, 1.1, 2.15, 0.073, paper, ink, lit);
    },
  },
  "fold-seat": {
    stands: "wall", half: 0.3,
    build(b, l) {
      b.litFrom(0, 0.6);
      b.soft([-0.2, 0.5, 0], [0.2, 0.95, 0.05], 0.02, mat(l.color(1, ["#5a3a2a"]), 0.7));
    },
  },
  handrail: {
    stands: "wall", half: 2,
    build(b) {
      b.litFrom(0, 0.6);
      b.tube([[-2, 0.98, 0.07], [0, 0.98, 0.07], [2, 0.98, 0.07]], 0.018, BRASS, 8);
      for (const x of [-1, 1]) b.tube([[x, 0.98, 0.07], [x, 0.94, 0.0]], 0.01, BRASS);
    },
  },

  "stage-lamp": {
    stands: "middle", half: 0.3,
    build(b, l) {
      const y = 6.6;
      const warm = l.roll < 0.5 ? "#ffdcae" : "#ffe9d0";
      b.litFrom(0, 0.6);
      b.tube([[0, y + 1.6, 0], [0, y + 0.2, 0]], 0.02, BLACK);
      b.cylinder(0, y - 0.25, y + 0.2, 0, 0.16, 0.11, BLACK);
      b.cylinder(0, y - 0.262, y - 0.25, 0, 0.14, 0.14, b.lamp(warm, 9));
      // Those hung out over the house point back at the stage
      const lean = l.roll > 0.9 ? b.facing().multiplyScalar(3.1) : new Vector3();
      b.light(0, y - 0.3, 0, warm, l.roll > 0.9 ? 1500 : 260, { range: 40, direction: lean.add(new Vector3(0, -1, 0)).normalize(), cone: l.roll > 0.9 ? [0.93, 0.985] : [0.5, 0.85] });
    },
  },
  "globe-lamp": {
    stands: "middle", half: 0.3,
    build(b, l) {
      const y = 2.12;
      b.litFrom(0, 0.6);
      b.tube([[0, 2.75, 0], [0, y + 0.16, 0]], 0.008, BRASS);
      b.ball(0, y, 0, [0.19, 0.19, 0.19], b.lamp("#ffe2b4", 2.6));
      b.light(0, y, 0, "#ffe2b4", 24 + l.roll * 4, { range: 15 });
    },
  },
  "model-table": {
    stands: "middle", half: 1.1,
    build(b, l) {
      b.litFrom(0, 1.6);
      table(b, -1.12, 1.12, -1.12, 1.12, 0.92, l.wood, 0.09);
      b.box([-1.06, 0.92, -1.06], [1.06, 0.925, 1.06], mat("#3a4a32", 1));
    },
  },

  // --- The room that is always the same room
  clock: {
    stands: "wall", half: 0.25,
    build(b, l) {
      b.litFrom(0, 0.6);
      b.disc(0, 2.05, 0, 0.05, 0.19, BLACK, 26);
      b.disc(0, 2.05, 0.05, 0.054, 0.17, PAPER, 26);
      for (const [turn, long, w] of [[l.roll * 12, 0.09, 0.008], [l.roll * 144, 0.14, 0.005]] as const) {
        const a = (turn / 12) * Math.PI * 2;
        b.tube([[0, 2.05, 0.06], [Math.sin(a) * long, 2.05 + Math.cos(a) * long, 0.06]], w, BLACK, 5);
      }
    },
  },
  vase: {
    stands: "middle", half: 0.5,
    build(b, l) {
      const s = mat(l.color(1, ["#4a6a7a"]), 0.2);
      b.litFrom(0, 0.9);
      b.occupy([-0.35, 0, -0.35], [0.35, 1.2, 0.35]);
      b.cylinder(0, 0.62, 0.66, 0, 0.36, 0.36, l.wood, 28);
      b.cylinder(0, 0.03, 0.62, 0, 0.035, 0.035, l.wood, 10);
      b.cylinder(0, 0, 0.03, 0, 0.22, 0.2, l.wood);
      b.bowl(0, 0.66, 0, [[0.05, 0], [0.09, 0.1], [0.045, 0.24], [0.06, 0.28]], s, s);
      const stems = Math.round(l.roll * 5);
      for (let i = 0; i < stems; i++) {
        const [x, z] = [Math.cos(i * 1.9) * 0.13, Math.sin(i * 1.9) * 0.13];
        b.tube([[0, 0.7, 0], [x * 0.4, 1.0, z * 0.4], [x, 1.2 + i * 0.02, z]], 0.004, GREENS[0], 4);
        b.ball(x, 1.22 + i * 0.02, z, [0.045, 0.035, 0.045], mat("#b84a4a", 0.8), 0.3, i);
      }
    },
  },
};

export const modelOf = (kind: string): Model | undefined => MODELS[kind];
