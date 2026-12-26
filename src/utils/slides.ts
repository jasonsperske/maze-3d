import { type SlidesConfig } from "../types/LevelConfig";
import { type MazeLayout } from "../render/mazeLayout";
import { type Room } from "./chambers";
import { WATER_DROP } from "./pools";
import { makeSeededRandom } from "./seededRandom";

/** Radius of the trough, and how far apart the points along it are, in metres. */
export const SLIDE = { radius: 0.8, step: 0.25 };
/** Height of the lip of the last piece over the water. */
const LIP = 0.32;
/** Water at least this deep under the end, and wherever you could bump your head. */
const LANDING = 1.2;
/** Room for somebody to pass under one part of a slide on another. */
const HEADROOM = 2.6;
const TIGHTEST = 3.2;
/** How many pieces to try before giving up on a way in. */
const PATIENCE = 2500;

export interface SlidePoint {
  x: number;
  /** Bottom of the trough. */
  y: number;
  z: number;
  /** Same convention as the camera's: 0 looks towards -z. */
  yaw: number;
  /** Radians a metre, to the left. */
  curve: number;
}

export interface Slide {
  points: SlidePoint[];
  length: number;
  /** Stretches with a roof over them, in metres from the top. */
  tubes: Array<[number, number]>;
  /** Picks one of the level's colours. */
  color: number;
}

/** Where you are after going `s` metres down. */
export function slideAt({ points }: Slide, s: number): SlidePoint {
  const t = Math.min(points.length - 1.001, Math.max(0, s / SLIDE.step));
  const i = Math.floor(t);
  const f = t - i;
  const [a, b] = [points[i], points[i + 1]];
  const mix = (p: number, q: number) => p + (q - p) * f;
  return { x: mix(a.x, b.x), y: mix(a.y, b.y), z: mix(a.z, b.z), yaw: mix(a.yaw, b.yaw), curve: mix(a.curve, b.curve) };
}

/** The slide whose top a player standing at this height has just stepped into, if any. */
export function slideFrom(slides: Slide[], x: number, z: number, feet: number): Slide | undefined {
  return slides.find(({ points: [top] }) => {
    const [dx, dz] = [x - top.x, z - top.z];
    const ahead = -dx * Math.sin(top.yaw) - dz * Math.cos(top.yaw);
    const aside = dx * Math.cos(top.yaw) - dz * Math.sin(top.yaw);
    return Math.abs(feet - top.y) < 0.5 && ahead > 0 && ahead < 1.2 && Math.abs(aside) < SLIDE.radius + 0.15;
  });
}

/** Distance to the nearest part of a slide that comes down low enough over the water to swim into. */
export function slideNear(slides: Slide[], x: number, z: number, feet: number): number {
  let nearest = Infinity;
  for (const { points } of slides) {
    const end = points[points.length - 1].y;
    for (let i = points.length - 1; i >= 0; i -= 2) {
      const p = points[i];
      if (p.y > end + 1.9) break;
      if (p.y > feet + 1.9 || p.y + SLIDE.radius < feet) continue;
      nearest = Math.min(nearest, Math.hypot(p.x - x, p.z - z));
    }
  }
  return nearest;
}

/**
 * Run waterslides from openings high in the walls of halls down into the pools
 * at the bottom of them. Each is grown a bend at a time, backing up whenever it
 * comes too close to a wall, a column, another slide or itself.
 */
export function makeSlides(layout: MazeLayout, seed: number, config: SlidesConfig, rooms: Room[]): Slide[] {
  const { water, cellSize: cs } = layout;
  if (!water || !layout.relief) return [];
  const random = makeSeededRandom(seed);
  const slides: Slide[] = [];
  const shuffle = <T>(list: T[]) => {
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
  };

  const entrances = (room: Room): SlidePoint[] => {
    const out: SlidePoint[] = [];
    const floor = layout.floorAt(room.x, room.z);
    const consider = (axis: "x" | "z", line: number, along: number, inward: 1 | -1) => {
      const beyond = inward > 0 ? line - 1 : line;
      if (beyond < 0 || beyond >= (axis === "x" ? layout.nx : layout.nz)) return;
      const [cx, cz] = axis === "x" ? [beyond, along] : [along, beyond];
      const y = layout.floorAt(cx, cz);
      const kind = layout.segmentAt(axis, line, along)?.kind;
      if (y < floor + 3 || (kind && kind !== "arch" && kind !== "tunnel")) return;
      if (layout.ceilingAt(room.x, room.z) < y + HEADROOM) return;
      const mid = (along + 0.5) * cs;
      const [x, z] = axis === "x" ? [line * cs, mid] : [mid, line * cs];
      // Nobody should have to swim to it
      const behind = axis === "x" ? water.depthAt(x - inward * 0.7, z) : water.depthAt(x, z - inward * 0.7);
      if (behind > 0.5) return;
      const yaw = axis === "x" ? -inward * (Math.PI / 2) : inward > 0 ? Math.PI : 0;
      out.push({ x, y, z, yaw, curve: 0 });
    };
    for (let j = room.z; j < room.z + room.d; j++) {
      consider("x", room.x, j, 1);
      consider("x", room.x + room.w, j, -1);
    }
    for (let i = room.x; i < room.x + room.w; i++) {
      consider("z", room.z, i, 1);
      consider("z", room.z + room.d, i, -1);
    }
    return out;
  };

  const grow = (room: Room, top: SlidePoint): SlidePoint[] | null => {
    const floor = layout.floorAt(room.x, room.z);
    const bottom = floor - WATER_DROP + LIP;
    const slope = 0.19 + random() * 0.1;
    const margin = room.cavern ? 3.2 : 1.4;
    const [x0, x1] = [room.x * cs + margin, (room.x + room.w) * cs - margin];
    const [z0, z1] = [room.z * cs + margin, (room.z + room.d) * cs - margin];
    const columns = layout.pillars.filter((p) =>
      p.x > x0 - margin - 1 && p.x < x1 + margin + 1 && p.z > z0 - margin - 1 && p.z < z1 + margin + 1);
    const path = [top];
    let pieces = 0;

    const clear = (p: SlidePoint): boolean => {
      const s = path.length * SLIDE.step;
      if (s > 3.2 && (p.x < x0 || p.x > x1 || p.z < z0 || p.z > z1)) return false;
      if (p.y < floor + 2.2 && water.depthAt(p.x, p.z) < LANDING) return false;
      if (columns.some((c) => Math.hypot(c.x - p.x, c.z - p.z) < c.size / 2 + (room.cavern ? 1.8 : 1.2))) return false;
      const hits = (q: SlidePoint) => Math.abs(q.y - p.y) < HEADROOM && Math.hypot(q.x - p.x, q.z - p.z) < 2.1;
      for (let i = 0; i < path.length - 16; i++) if (hits(path[i])) return false;
      return !slides.some((other) => other.points.some(hits));
    };

    /** Lay one piece. Returns how many points it took, or -1 if it doesn't fit. */
    const lay = (length: number, curve: number): number => {
      const start = path.length;
      for (let i = 0; i < Math.round(length / SLIDE.step); i++) {
        const last = path[path.length - 1];
        // Ease from one bend into the next
        const k = last.curve + (curve - last.curve) * 0.35;
        const yaw = last.yaw + k * SLIDE.step;
        const p = {
          x: last.x - Math.sin(yaw) * SLIDE.step,
          y: Math.max(bottom, last.y - slope * SLIDE.step),
          z: last.z - Math.cos(yaw) * SLIDE.step,
          yaw,
          curve: k,
        };
        if (!clear(p)) {
          path.length = start;
          return -1;
        }
        path.push(p);
        if (p.y === bottom) break;
      }
      return path.length - start;
    };

    const extend = (): boolean => {
      const last = path[path.length - 1];
      if (last.y === bottom) {
        // Somewhere to come out: open water for a few metres ahead
        return [0, 1.5, 3].every((d) => {
          const [x, z] = [last.x - Math.sin(last.yaw) * d, last.z - Math.cos(last.yaw) * d];
          return water.depthAt(x, z) >= LANDING && columns.every((c) => Math.hypot(c.x - x, c.z - z) > c.size / 2 + 1);
        });
      }
      const way = random() < 0.5 ? 1 : -1;
      const bends = shuffle([1 / TIGHTEST, 1 / 4.5, 1 / 7, -1 / 4.5, 0]);
      for (const bend of bends) {
        if (++pieces > PATIENCE) return false;
        const before = path.length;
        if (lay(2.5 + random() * 4.5, bend * way) < 0) continue;
        if (extend()) return true;
        path.length = before;
      }
      return false;
    };
    return lay(3.5, 0) > 0 && extend() ? path : null;
  };

  // The biggest drops first, then round again
  const halls = rooms
    .map((room) => ({ room, ways: shuffle(entrances(room)) }))
    .filter(({ ways }) => ways.length)
    .sort((a, b) => Number(b.room.cavern ?? false) - Number(a.room.cavern ?? false) || b.room.w * b.room.d - a.room.w * a.room.d);
  for (let round = 0; round < 6 && slides.length < config.count; round++) {
    for (const { room, ways } of halls) {
      if (slides.length >= config.count) break;
      for (let way = ways.pop(); way; way = ways.pop()) {
        const path = grow(room, way);
        if (!path) continue;
        const points = level(path);
        const length = (points.length - 1) * SLIDE.step;
        const tubes: Slide["tubes"] = [];
        if (length > 16 && random() < (config.tubes ?? 0.5)) {
          const from = 4 + random() * length * 0.25;
          tubes.push([from, Math.min(length - 4, from + length * (0.3 + random() * 0.3))]);
        }
        slides.push({ points, length, tubes, color: slides.length });
        break;
      }
    }
  }
  return slides;
}

/** Ease the slope in at the top and out at the bottom. */
function level(path: SlidePoint[]): SlidePoint[] {
  const ys = path.map((p) => p.y);
  // Carry both ends on flat, so that the average doesn't move them
  const at = (i: number) => ys[Math.min(ys.length - 1, Math.max(0, i))];
  return path.map((p, i) => {
    const reach = Math.min(7, i, path.length - 1 - i);
    let sum = 0;
    for (let k = -reach; k <= reach; k++) sum += at(i + k);
    return { ...p, y: sum / (reach * 2 + 1) };
  });
}
