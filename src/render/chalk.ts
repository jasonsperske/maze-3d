import * as THREE from "three";
import { makeSeededRandom } from "../utils/seededRandom";
import { type PropStyle } from "./geometryBuffer";

const CHALK = { color: new THREE.Color("#ece8da"), roughness: 1 };
const RED_CHALK = { color: new THREE.Color("#dc4a30"), roughness: 1 };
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

/** Something that shows up on whatever it's drawn on, or on both things if there are two. */
export const chalkFor = (on: PropStyle, and = on): PropStyle => {
  const [a, b] = [on, and].map(({ color }) => color.r * 0.3 + color.g * 0.59 + color.b * 0.11 > 0.3);
  return a !== b ? RED_CHALK : a ? CHARCOAL : CHALK;
};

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

type Point = [number, number];
type Dab = (x0: number, x1: number, y0: number, y1: number) => void;

/** Drags the chalk from one place to another. It misses here and there, more so towards the end. */
function drag([x0, y0]: Point, [x1, y1]: Point, random: () => number, miss: number, bend: number, dab: Dab) {
  const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / (GRAIN * 0.8));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const [skip, drift, w] = [random(), random(), random()];
    if (skip < miss * (0.05 + 0.16 * t)) continue;
    const bow = Math.sin(t * Math.PI) * bend;
    const [x, y] = [x0 + (x1 - x0) * t + bow + (drift - 0.5) * 0.003, y0 + (y1 - y0) * t];
    const half = GRAIN * (0.42 + w * 0.35);
    dab(x - half, x + half, y - GRAIN * 0.55, y + GRAIN * 0.55);
  }
}

/**
 * One stroke for each time through. `dab` puts down a speck, given its edges in metres
 * across and up from the middle of the top row.
 */
export function drawTally(count: number, seed: number, dab: Dab) {
  const random = makeSeededRandom(seed ^ 0xc4a1);
  for (const [from, to] of strokes(count, seed)) drag(from, to, random, 1, 0.004, dab);
}

// Capitals, as somebody in a hurry makes them: one across and two up, a digit a point
const LETTERS: Record<string, string> = Object.fromEntries(`
A 00 24 40,11 31|B 00 04 34 43 32 02,32 41 30 00|C 43 34 14 03 01 10 30 41|D 00 04 24 42 41 20 00|E 44 04 00 40,02 32
F 44 04 00,02 32|G 43 34 14 03 01 10 30 41 42 22|H 04 00,44 40,02 42|I 24 20|J 34 31 20 10 01|K 04 00,44 02 40|L 04 00 40
M 00 04 22 44 40|N 00 04 40 44|O 14 03 01 10 30 41 43 34 14|P 00 04 34 43 32 02|Q 14 03 01 10 30 41 43 34 14,21 40
R 00 04 34 43 32 02,22 40|S 43 34 14 03 12 32 41 30 10 01|T 04 44,24 20|U 04 01 10 30 41 44|V 04 20 44|W 04 10 22 30 44
X 04 40,44 00|Y 04 22 44,22 20|Z 04 44 00 40|0 14 03 01 10 30 41 43 34 14|1 13 24 20|2 03 14 34 43 00 40
3 03 14 34 43 32 22,32 41 30 10 01|4 30 34 01 41|5 44 04 02 32 41 30 00|6 34 03 01 10 30 41 32 02|7 04 44 10
8 12 03 14 34 43 32 12 01 10 30 41 32|9 42 12 03 14 34 43 41 20`.trim().split(/[|\n]/).map((l) => [l[0], l.slice(2)]));

const CAP = 0.085;
const WIDE = 0.044;
const STEP = WIDE + 0.018;
const LEADING = CAP + 0.034;
/** What fits across a door, and how many lines before it gets silly. */
const ACROSS = 11;
const LINES = 3;

/** The lines of a name, each as strokes in metres from the middle of the bottom of the last. */
export function lettering(name: string, seed: number): Array<[from: Point, to: Point]> {
  const random = makeSeededRandom(seed ^ 0x1e77);
  const lines: string[] = [];
  for (const word of name.toUpperCase().replace(/[^A-Z0-9 ]/g, "").split(" ").filter(Boolean)) {
    const last = lines.length - 1;
    if (last >= 0 && lines[last].length + 1 + word.length <= ACROSS) lines[last] += ` ${word}`;
    else lines.push(word.slice(0, ACROSS));
  }
  lines.length = Math.min(lines.length, LINES);
  return lines.flatMap((line, i) => {
    const slope = (random() - 0.5) * 0.05;
    return [...line].flatMap((letter, k) => {
      const [dy, size, lean] = [(random() - 0.5) * 0.01, 0.93 + random() * 0.14, (random() - 0.5) * 0.12];
      const left = (k - line.length / 2) * STEP + (STEP - WIDE) / 2;
      return (LETTERS[letter] ?? "").split(",").flatMap((path) => {
        const points = path.split(" ").filter(Boolean).map(([u, v]): Point => {
          const up = (Number(v) / 4) * CAP * size;
          const x = left + (Number(u) / 4) * WIDE * size + up * lean;
          return [x, (lines.length - 1 - i) * LEADING + up + dy + x * slope];
        });
        return points.slice(1).map((p, j): [Point, Point] => [points[j], p]);
      });
    });
  });
}

/** The name of a floor, written with the same chalk. */
export function drawName(name: string, seed: number, dab: Dab) {
  const random = makeSeededRandom(seed ^ 0x3a1f);
  for (const [from, to] of lettering(name, seed)) drag(from, to, random, 0.35, 0, dab);
}

/** Where a name goes on a door, above the tally and any number: the bottom of its last line. */
export const nameHeight = (doorTop: number) => (doorTop > 2 ? 1.7 : doorTop * 0.6 + 0.13);
