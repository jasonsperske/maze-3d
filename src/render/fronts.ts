import * as THREE from "three";
import { type GeometryBuffer, type PropStyle } from "./geometryBuffer";
import { HALF_THICKNESS, style, type LocalBox } from "./wallDecor";

/** Things that line whole walls: lockers, shop fronts, and the numbers on doors. */

interface Face {
  axis: "x" | "z";
  plane: number;
  side: 1 | -1;
  mid: number;
  width: number;
  floor: number;
  /** Height of the wall. */
  height: number;
}

const DARK = style("#0b0b0c", 0.9);
const STEEL = style("#8e9294", 0.35, 0.6);
const GLASS = style("#0a0e10", 0.08, 0.1);
const BRASS = style("#f0cd80", 0.35, 0.1);
const PLATE = style("#0f0b08", 0.5);

const LOCKER = { width: 0.38, height: 1.85, plinth: 0.1, depth: 0.11 };

/** A row of lockers, wall to wall. One or two were never shut properly. */
export function addLockers(props: GeometryBuffer, local: LocalBox, face: Face, colors: string[], random: () => number) {
  const { side, mid, width } = face;
  const count = Math.floor((width - 0.5) / LOCKER.width);
  const from = mid - (count * LOCKER.width) / 2;
  const back = side * HALF_THICKNESS;
  const front = side * (HALF_THICKNESS + LOCKER.depth);
  const paint = style(colors[Math.floor(random() * colors.length)], 0.42, 0.15);
  const seam = style("#17191a", 0.8);
  const top = LOCKER.plinth + LOCKER.height;
  local(props, from, from + count * LOCKER.width, 0, LOCKER.plinth, back, side * (HALF_THICKNESS + LOCKER.depth - 0.03), seam, side);
  local(props, from, from + count * LOCKER.width, LOCKER.plinth, top, back, front, seam, side);
  local(props, from - 0.01, from + count * LOCKER.width + 0.01, top, top + 0.025, back, front + side * 0.012, paint, side);
  for (let i = 0; i < count; i++) {
    const [s0, s1] = [from + i * LOCKER.width + 0.008, from + (i + 1) * LOCKER.width - 0.008];
    const ajar = random() < 0.05;
    const proud = front + side * (ajar ? 0.05 : 0.014);
    const [y0, y1] = [LOCKER.plinth + 0.012, top - 0.012];
    local(props, s0, s1, y0, y1, front, proud, paint, side);
    for (let v = 0; v < 3; v++) {
      for (const y of [y1 - 0.13 - v * 0.035, y0 + 0.08 + v * 0.035]) {
        local(props, s0 + 0.09, s1 - 0.09, y, y + 0.012, proud, proud + side * 0.002, seam, side);
      }
    }
    local(props, s1 - 0.07, s1 - 0.04, 1.02, 1.16, proud, proud + side * 0.014, STEEL, side);
  }
}

/** A shop, closed. Some have the shutter down, some have nothing in the window. */
export function addShop(props: GeometryBuffer, local: LocalBox, face: Face, colors: string[], random: () => number) {
  const { side, mid, width, height } = face;
  const [s0, s1] = [mid - width / 2 + 0.28, mid + width / 2 - 0.28];
  const top = Math.min(2.65, height - 0.75);
  const at = (d: number) => side * (HALF_THICKNESS + d);
  const back = at(0);
  const metal = style("#6d7073", 0.45, 0.4);
  const kind = random();
  // Frame
  local(props, s0 - 0.12, s0, 0, top + 0.05, back, at(0.09), metal, side);
  local(props, s1, s1 + 0.12, 0, top + 0.05, back, at(0.09), metal, side);
  if (kind < 0.72) {
    // Roller shutter, not always all the way down
    const gap = random() < 0.2 ? 0.25 + random() * 0.7 : 0;
    if (gap) local(props, s0, s1, 0, gap, back, at(0.004), DARK, side);
    const slats = Math.round((top - gap) / 0.105);
    const pitch = (top - gap) / slats;
    for (let i = 0; i < slats; i++) {
      const y = gap + i * pitch;
      local(props, s0, s1, y, y + pitch * 0.8, back, at(0.05), metal, side);
      local(props, s0, s1, y + pitch * 0.8, y + pitch, back, at(0.03), metal, side);
    }
    local(props, s0, s1, gap, gap + 0.07, back, at(0.065), STEEL, side);
  } else {
    // Plate glass, with the lights off behind it
    local(props, s0, s1, 0.35, top, back, at(0.015), GLASS, side);
    local(props, s0, s1, 0, 0.35, back, at(0.05), metal, side);
    for (const t of [0.333, 0.667]) {
      const s = s0 + (s1 - s0) * t;
      local(props, s - 0.025, s + 0.025, 0.35, top, back, at(0.045), STEEL, side);
    }
  }
  // The sign, with nothing on it. A few are still switched on.
  const color = colors[Math.floor(random() * colors.length)];
  const lit = random() < 0.3;
  const sign: PropStyle = { color: new THREE.Color(color), roughness: 0.4, emissive: lit ? 1.4 : 0, flicker: lit && random() < 0.25 ? 1 : 0 };
  local(props, s0 - 0.12, s1 + 0.12, top + 0.05, top + 0.6, back, at(0.12), metal, side);
  local(props, s0 - 0.04, s1 + 0.04, top + 0.12, top + 0.53, at(0.12), at(0.13), sign, side);
}

/** Numerals as single strokes, in a box one wide and two high. */
const STROKES: Array<Array<Array<[number, number]>>> = [
  [[[0.5, 2], [0.08, 1.6], [0, 1], [0.08, 0.4], [0.5, 0], [0.92, 0.4], [1, 1], [0.92, 1.6], [0.5, 2]]],
  [[[0.2, 1.6], [0.55, 2]], [[0.55, 2], [0.55, 0]]],
  [[[0.05, 1.5], [0.2, 1.88], [0.55, 2], [0.92, 1.75], [0.9, 1.3], [0.45, 0.6], [0, 0]], [[0, 0], [1, 0]]],
  [[[0.05, 1.75], [0.5, 2], [0.92, 1.7], [0.8, 1.2], [0.4, 1.05]], [[0.4, 1.05], [0.9, 0.9], [1, 0.45], [0.6, 0.02], [0, 0.25]]],
  [[[0.75, 0], [0.75, 2]], [[0.75, 2], [0, 0.6]], [[0, 0.6], [1, 0.6]]],
  [[[0.9, 2], [0.15, 2]], [[0.15, 2], [0.08, 1.15]], [[0.08, 1.15], [0.5, 1.3], [0.95, 1], [0.95, 0.4], [0.5, 0], [0, 0.2]]],
  [[[0.85, 1.9], [0.35, 1.5], [0.02, 0.7], [0.2, 0.1], [0.6, 0], [0.98, 0.35], [0.9, 0.9], [0.5, 1.1], [0.05, 0.75]]],
  [[[0, 2], [1, 2]], [[1, 2], [0.35, 0]]],
  [[[0.5, 1.08], [0.1, 1.4], [0.2, 1.9], [0.5, 2], [0.8, 1.9], [0.9, 1.4], [0.5, 1.08], [0.02, 0.6], [0.15, 0.08], [0.5, 0], [0.85, 0.08], [0.98, 0.6], [0.5, 1.08]]],
  [[[0.15, 0.1], [0.65, 0.5], [0.98, 1.3], [0.8, 1.9], [0.4, 2], [0.02, 1.65], [0.1, 1.1], [0.5, 0.9], [0.95, 1.25]]],
];

/** Brass numbers on a dark plate, at about the height of a face. */
export function addDoorNumber(
  props: GeometryBuffer, local: LocalBox, face: Pick<Face, "axis" | "plane" | "side" | "mid" | "floor">, value: number
) {
  const { axis, plane, side, mid, floor } = face;
  const digits = String(value).split("").map(Number);
  const [w, gap, y] = [0.062, 0.032, 1.5];
  const total = digits.length * w + (digits.length - 1) * gap;
  const d = 0.062;
  local(props, mid - total / 2 - 0.035, mid + total / 2 + 0.035, y - 0.03, y + w * 2 + 0.03, side * 0.045, side * (d - 0.006), PLATE, side);
  // Left to right, as seen by somebody facing it
  const way = (axis === "x" ? side > 0 : side < 0) ? -1 : 1;
  const light: [number, number, number] = axis === "x" ? [side, 0, 0] : [0, 0, side];
  digits.forEach((digit, i) => {
    const left = -total / 2 + i * (w + gap);
    for (const stroke of STROKES[digit]) {
      const points = stroke.map(([u, v]) => {
        const s = mid + way * (left + u * w);
        const h = floor + y + v * w;
        return axis === "x" ? new THREE.Vector3(plane + side * d, h, s) : new THREE.Vector3(s, h, plane + side * d);
      });
      const curve = points.length === 2 ? new THREE.LineCurve3(points[0], points[1]) : new THREE.CatmullRomCurve3(points, false, "centripetal");
      props.geometry(new THREE.TubeGeometry(curve, points.length === 2 ? 1 : points.length * 3, 0.0075, 5), new THREE.Matrix4(), BRASS, light);
    }
  });
}
