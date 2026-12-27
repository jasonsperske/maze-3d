import * as THREE from "three";
import { makeSeededRandom } from "../utils/seededRandom";
import { type PropStyle } from "./geometryBuffer";

const CHALK = { color: new THREE.Color("#ece8da"), roughness: 1 };
const CHARCOAL = { color: new THREE.Color("#1d1a18"), roughness: 1 };

/** Strokes that fit before whoever it was stopped keeping count. */
const MOST = 15;
const GROUP = 5;
const TALL = 0.17;
const APART = 0.036;
const GRAIN = 0.0085;

/** Unlike any other door's, and the same from both sides. */
export const tallySeed = (axis: "x" | "z", line: number, along: number, storey = 0) =>
  (line * 73856093) ^ (along * 19349663) ^ (storey * 83492791) ^ (axis === "x" ? 0x7a11 : 0);

/** Something that shows up on whatever it's drawn on. */
export const chalkFor = ({ color }: PropStyle): PropStyle =>
  color.r * 0.3 + color.g * 0.59 + color.b * 0.11 > 0.3 ? CHARCOAL : CHALK;

/** Where the ends of each stroke are, in metres from the middle of the top row. */
export function strokes(count: number, seed: number): Array<[from: [number, number], to: [number, number]]> {
  const random = makeSeededRandom(seed);
  const n = Math.min(count, MOST);
  return Array.from({ length: n }, (_, i) => {
    // The same rolls whatever comes after, so that a stroke stays where it was made
    const [a, b, c, d] = [random(), random(), random(), random()].map((r) => (r - 0.5) * 0.02);
    const y = -Math.floor(i / GROUP) * (TALL + 0.05);
    const wide = 1.5 * APART;
    if (i % GROUP === GROUP - 1) return [[-wide - 0.035 + a, y - TALL * 0.3 + b], [wide + 0.035 + c, y + TALL * 0.3 + d]];
    const x = (i % GROUP) * APART - wide;
    return [[x + a, y + TALL / 2 + b], [x + c * 0.7, y - TALL / 2 + d]];
  });
}

/**
 * One stroke for each time through. `dab` puts down a speck, given its edges in metres
 * across and up from the middle of the top row.
 */
export function drawTally(count: number, seed: number, dab: (x0: number, x1: number, y0: number, y1: number) => void) {
  const random = makeSeededRandom(seed ^ 0xc4a1);
  for (const [[x0, y0], [x1, y1]] of strokes(count, seed)) {
    const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / (GRAIN * 0.8));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const [skip, drift, w] = [random(), random(), random()];
      // It misses in places, more so towards the end
      if (skip < 0.05 + 0.16 * t) continue;
      const bow = Math.sin(t * Math.PI) * 0.004;
      const [x, y] = [x0 + (x1 - x0) * t + bow + (drift - 0.5) * 0.003, y0 + (y1 - y0) * t];
      const half = GRAIN * (0.42 + w * 0.35);
      dab(x - half, x + half, y - GRAIN * 0.55, y + GRAIN * 0.55);
    }
  }
}
