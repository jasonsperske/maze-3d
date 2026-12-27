import { lettering, nameHeight, strokes, tallySeed } from "./chalk";
import { type GeometryBuffer, type PropStyle } from "./geometryBuffer";
import { HALF_THICKNESS, style } from "./wallDecor";
import { type MazeLayout, type WallSegment } from "./mazeLayout";
import { makeSeededRandom } from "../utils/seededRandom";

/** Everything drawn on a wall by hand, with a pen that isn't quite steady. */

const INK = style("#15171f", 1);
const RED = style("#b3261e", 1);
const PENCIL = style("#8d8f96", 1);
/** Width of a line in metres. */
const NIB = 0.032;

type V2 = [number, number];

class Pen {
  private out: GeometryBuffer;
  private axis: "x" | "z";
  private at: number;
  private side: 1 | -1;
  private random: () => number;

  /** Draws on a plane facing `side`, in metres along it and up it. */
  constructor(out: GeometryBuffer, axis: "x" | "z", at: number, side: 1 | -1, random: () => number) {
    this.out = out;
    this.axis = axis;
    this.at = at;
    this.side = side;
    this.random = random;
  }

  line([s0, y0]: V2, [s1, y1]: V2, st: PropStyle = INK, width = NIB, wobble = 0.012) {
    const length = Math.hypot(s1 - s0, y1 - y0);
    if (length < 0.01) return;
    const pieces = wobble > 0 ? Math.max(1, Math.round(length / 0.45)) : 1;
    const [ns, ny] = [-(y1 - y0) / length, (s1 - s0) / length];
    const points = Array.from({ length: pieces + 1 }, (_, i) => {
      const t = i / pieces;
      const off = (this.random() - 0.5) * 2 * wobble;
      const half = (width / 2) * (0.75 + this.random() * 0.5);
      return { s: s0 + (s1 - s0) * t + ns * off, y: y0 + (y1 - y0) * t + ny * off, half };
    });
    const put = (s: number, y: number): [number, number, number] =>
      this.axis === "x" ? [this.at, Math.max(0.002, y), s] : [s, Math.max(0.002, y), this.at];
    const normal: [number, number, number] = this.axis === "x" ? [this.side, 0, 0] : [0, 0, this.side];
    const front = this.axis === "x" ? this.side < 0 : this.side > 0;
    for (let i = 0; i < pieces; i++) {
      const [a, b] = [points[i], points[i + 1]];
      const corners = [
        put(a.s - ns * a.half, a.y - ny * a.half), put(b.s - ns * b.half, b.y - ny * b.half),
        put(b.s + ns * b.half, b.y + ny * b.half), put(a.s + ns * a.half, a.y + ny * a.half),
      ];
      if (!front) corners.reverse();
      this.out.quad(corners as [(typeof corners)[0], (typeof corners)[0], (typeof corners)[0], (typeof corners)[0]], normal, st);
    }
  }

  path(points: V2[], st?: PropStyle, width?: number, wobble?: number) {
    for (let i = 1; i < points.length; i++) this.line(points[i - 1], points[i], st, width, wobble);
  }
}

/** Outline every wall, shade the ones facing away from the window, and draw in the doors. */
export function drawWalls(
  layout: MazeLayout, bufferAt: (x: number, z: number) => GeometryBuffer, seed: number, doorHalf: number, doorTop: number
) {
  const { cellSize: cs, wallHeight: h } = layout;
  const random = makeSeededRandom(seed ^ 0x1a4b);
  const other = (axis: "x" | "z") => (axis === "x" ? "z" : "x");
  for (const { axis, line, along, kind } of layout.segments) {
    const lines = axis === "x" ? layout.nx : layout.nz;
    const [a, b] = [along * cs, (along + 1) * cs];
    const mid = (a + b) / 2;
    const plane = line * cs;
    for (const side of [1, -1] as const) {
      if ((line === 0 && side < 0) || (line === lines && side > 0)) continue;
      const beside = side > 0 ? line : line - 1;
      const at = plane + side * (HALF_THICKNESS + 0.006);
      const out = axis === "x" ? bufferAt(at, mid) : bufferAt(mid, at);
      const pen = new Pen(out, axis, at, side, random);
      // Where this stretch of wall stops, on this side, and whether anything shows there
      const end = (junction: number, next: number, way: 1 | -1): [number, boolean] => {
        if (layout.segmentAt(other(axis), junction, beside)) return [junction * cs - way * HALF_THICKNESS, true];
        const straightOn = layout.segmentAt(axis, line, next) !== undefined;
        return [junction * cs + (straightOn ? 0 : way * HALF_THICKNESS), !straightOn];
      };
      const [s0, corner0] = end(along, along - 1, -1);
      const [s1, corner1] = end(along + 1, along + 1, 1);
      const door = kind === "door";
      if (door) {
        pen.line([s0, 0.01], [mid - doorHalf, 0.01]);
        pen.line([mid + doorHalf, 0.01], [s1, 0.01]);
      } else pen.line([s0, 0.01], [s1, 0.01]);
      pen.line([s0, h - 0.012], [s1, h - 0.012]);
      if (corner0) pen.line([s0, 0], [s0, h]);
      if (corner1) pen.line([s1, 0], [s1, h]);
      if (door) {
        // Gone over twice, so there's no mistaking it
        for (const o of [0, 0.045]) {
          pen.path([[mid - doorHalf - o, 0], [mid - doorHalf - o, doorTop + o], [mid + doorHalf + o, doorTop + o], [mid + doorHalf + o, 0]]);
        }
        for (const [y0, y1] of [[0.2, doorTop * 0.42], [doorTop * 0.52, doorTop - 0.15]]) {
          for (const way of [-1, 1]) {
            const [p, q] = [mid + way * 0.05, mid + way * (doorHalf - 0.08)];
            pen.path([[p, y0], [q, y0], [q, y1], [p, y1], [p, y0]], INK, 0.012, 0.005);
          }
        }
        const knob = Array.from({ length: 9 }, (_, i): V2 => [
          mid + doorHalf - 0.06 + 0.028 * Math.cos((i / 8) * Math.PI * 2), 1 + 0.028 * Math.sin((i / 8) * Math.PI * 2),
        ]);
        pen.path(knob, INK, 0.012, 0);
        // In the red pencil, in the margin of the top panels
        const marker = new Pen(out, axis, at, side, makeSeededRandom(tallySeed(axis, line, along)));
        const flip = (axis === "x") === (side > 0) ? -1 : 1;
        for (const [p, q] of strokes(layout.tally?.(axis, line, along) ?? 0, tallySeed(axis, line, along))) {
          const on = ([x, y]: [number, number]): V2 => [mid + flip * x, Math.min(1.4, doorTop * 0.62) + y];
          marker.line(on(p), on(q), RED, 0.012, 0);
        }
        for (const [p, q] of lettering(layout.origin?.(axis, line, along) ?? "", tallySeed(axis, line, along))) {
          const on = ([x, y]: [number, number]): V2 => [mid + flip * x, nameHeight(doorTop) + y];
          marker.line(on(p), on(q), RED, 0.009, 0);
        }
      } else if (axis === "z" ? side > 0 : side < 0 && random() < 0.4) {
        // Hatching stands in for shade
        const reach = h * (0.5 + random() * 0.5);
        for (let s = s0 + 0.1; s < s1 - 0.05; s += 0.16 + random() * 0.05) {
          const top = Math.min(reach, (s1 - s) * 2.2);
          pen.line([s, 0.04], [s + top / 2.2, 0.04 + top * (0.9 + random() * 0.1)], PENCIL, 0.009, 0);
        }
      }
    }
  }
}

/** Walls that somebody drew and then thought better of. There's nothing there now. */
export function drawCorrections(
  layout: MazeLayout, bufferAt: (x: number, z: number) => GeometryBuffer, corrections: Array<Pick<WallSegment, "axis" | "line" | "along">>, seed: number
) {
  const { cellSize: cs, wallHeight: h } = layout;
  const random = makeSeededRandom(seed ^ 0x7ed1);
  for (const { axis, line, along } of corrections) {
    const [a, b] = [along * cs + 0.14, (along + 1) * cs - 0.14];
    const plane = line * cs;
    for (const side of [1, -1] as const) {
      const at = plane + side * 0.004;
      const out = axis === "x" ? bufferAt(at, (a + b) / 2) : bufferAt((a + b) / 2, at);
      // The same hand on both sides, or it would be two drawings
      const roll = makeSeededRandom(seed ^ (line * 7919 + along * 104729 + (axis === "x" ? 1 : 2)));
      const pen = new Pen(out, axis, at, side, roll);
      pen.path([[a, 0.01], [b, 0.01], [b, h - 0.015], [a, h - 0.015], [a, 0.01]], PENCIL);
      // Struck out, more than once
      pen.line([a + 0.2, 0.35], [b - 0.25, h - 0.4], RED, 0.05, 0.03);
      pen.line([a + 0.3, h - 0.35], [b - 0.2, 0.3], RED, 0.045, 0.03);
      const scribble: V2[] = Array.from({ length: 9 }, (_, i) => [
        (a + b) / 2 - 0.7 + i * 0.17, h * 0.5 + (i % 2 ? 0.34 : -0.34) * (0.7 + roll() * 0.5),
      ]);
      if (random() < 0.5) pen.path(scribble, RED, 0.03, 0.01);
    }
  }
}
