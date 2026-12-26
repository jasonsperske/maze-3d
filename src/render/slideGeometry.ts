import * as THREE from "three";
import { WATER_DROP } from "../utils/pools";
import { SLIDE, slideAt, type Slide, type SlidePoint } from "../utils/slides";
import { type GeometryBuffer, type PropStyle } from "./geometryBuffer";
import { type MazeLayout } from "./mazeLayout";

type V3 = [number, number, number];

const THICKNESS = 0.05;
/** How far up each side of an open trough goes, from the bottom. */
const OPEN = 1.75;
const RING = 0.5;
const POST = { every: 5, radius: 0.07 };
const STEEL: PropStyle = { color: new THREE.Color("#e6eeee"), roughness: 0.35, metalness: 0.2 };

/**
 * The troughs go in `shell` and the water running down them in `flow`, whose UVs
 * are metres across and metres along. Nothing here is on the lightmap: what
 * faces up borrows the light of the floor below it, and the rest the ceiling's.
 */
export function addSlide(shell: GeometryBuffer, flow: GeometryBuffer, layout: MazeLayout, slide: Slide, color: string) {
  const count = Math.round(slide.length / RING);
  const rings = Array.from({ length: count + 1 }, (_, i) => slideAt(slide, (i / count) * slide.length));
  const covered = (i: number) => {
    const s = ((i + 0.5) / count) * slide.length;
    return slide.tubes.some(([a, b]) => s > a && s < b);
  };
  const plastic: PropStyle = { color: new THREE.Color(color).multiplyScalar(2.1), roughness: 0.22, emissive: 0.025 };

  const stream: PropStyle = { color: plastic.color.clone().lerp(new THREE.Color(1.5, 1.9, 1.9), 0.5), roughness: 0.08, emissive: 0.02 };

  /** A point on the cross-section, `a` radians round from the bottom towards the right. */
  const on = (p: SlidePoint, a: number, r: number): V3 => [
    p.x + Math.cos(p.yaw) * Math.sin(a) * r, p.y + SLIDE.radius - Math.cos(a) * r, p.z - Math.sin(p.yaw) * Math.sin(a) * r,
  ];
  const out = (p: SlidePoint, a: number, sign: number): V3 => [
    Math.cos(p.yaw) * Math.sin(a) * sign, -Math.cos(a) * sign, -Math.sin(p.yaw) * Math.sin(a) * sign,
  ];
  const patch = (
    buffer: GeometryBuffer, corners: [V3, V3, V3, V3], normals: V3[], st: PropStyle, inside: boolean, dim = 1, uvs?: number[]
  ) => {
    buffer.cornerNormals = normals;
    buffer.cornerShade = normals.map((n) => dim * (0.72 + 0.28 * Math.abs(n[1])));
    buffer.quad(corners, normals[0], st, uvs, inside ? [0, 1, 0] : [0, -1, 0]);
    buffer.cornerNormals = buffer.cornerShade = null;
  };

  for (let i = 0; i < count; i++) {
    const [p, q] = [rings[i], rings[i + 1]];
    const tube = covered(i);
    const half = tube ? Math.PI : OPEN;
    const sides = tube ? 20 : 12;
    // Only what comes in at the ends gets into a tube
    const dim = tube ? 0.35 : 1;
    for (let k = 0; k < sides; k++) {
      const [a, b] = [-half + (2 * half * k) / sides, -half + (2 * half * (k + 1)) / sides];
      const inner = SLIDE.radius;
      const outer = SLIDE.radius + THICKNESS;
      patch(shell, [on(p, a, inner), on(p, b, inner), on(q, b, inner), on(q, a, inner)],
        [out(p, a, -1), out(p, b, -1), out(q, b, -1), out(q, a, -1)], plastic, true, dim);
      patch(shell, [on(p, b, outer), on(p, a, outer), on(q, a, outer), on(q, b, outer)],
        [out(p, b, 1), out(p, a, 1), out(q, a, 1), out(q, b, 1)], plastic, Math.cos((a + b) / 2) < 0);
      // The cut edge, at both ends and wherever a roof starts or stops
      for (const end of [0, 1]) {
        const beyond = end ? i + 1 : i - 1;
        const free = beyond < 0 || beyond >= count || (tube && !covered(beyond));
        if (!free) continue;
        const r = end ? q : p;
        const n: V3 = [-Math.sin(r.yaw) * (end ? 1 : -1), 0, -Math.cos(r.yaw) * (end ? 1 : -1)];
        const [c, d] = end ? [a, b] : [b, a];
        patch(shell, [on(r, c, inner), on(r, d, inner), on(r, d, outer), on(r, c, outer)], [n, n, n, n], plastic, true);
      }
    }
    if (!tube) {
      // Rolled edges
      for (const side of [-1, 1]) {
        const a = OPEN * side;
        const lip = SLIDE.radius + THICKNESS + 0.03;
        const [c, d] = side > 0 ? [SLIDE.radius - 0.03, lip] : [lip, SLIDE.radius - 0.03];
        const up: V3 = [0, 1, 0];
        patch(shell, [on(p, a, c), on(p, a, d), on(q, a, d), on(q, a, c)].reverse() as [V3, V3, V3, V3], [up, up, up, up], plastic, true, 1.1);
        patch(shell, [on(p, a, c), on(p, a, d), on(q, a, d), on(q, a, c)], [up, up, up, up], plastic, true, 1.1);
      }
    }

    const [s0, s1] = [(i / count) * slide.length, ((i + 1) / count) * slide.length];
    for (let k = 0; k < 4; k++) {
      const [a, b] = [-0.5 + k * 0.25, -0.25 + k * 0.25];
      const r = SLIDE.radius - 0.025;
      patch(flow, [on(p, a, r), on(p, b, r), on(q, b, r), on(q, a, r)],
        [out(p, a, -1), out(p, b, -1), out(q, b, -1), out(q, a, -1)], stream, true, dim, [a, s0, b, s0, b, s1, a, s1]);
    }
  }

  // It pours off the end
  const end = rings[count];
  const [fx, fz] = [-Math.sin(end.yaw), -Math.cos(end.yaw)];
  const floor = layout.floorAt(Math.floor(end.x / layout.cellSize), Math.floor(end.z / layout.cellSize));
  const fall = (a: number, t: number): V3 => {
    const [x, y, z] = on(end, a, SLIDE.radius - 0.025);
    return [x + fx * t * 0.35, y + (floor - WATER_DROP - y) * t * t, z + fz * t * 0.35];
  };
  for (let k = 0; k < 4; k++) {
    const [a, b] = [-0.5 + k * 0.25, -0.25 + k * 0.25];
    for (let t = 0; t < 1; t += 0.25) {
      const n: V3 = [fx * 0.7, 0.7, fz * 0.7];
      patch(flow, [fall(a, t), fall(b, t), fall(b, t + 0.25), fall(a, t + 0.25)], [n, n, n, n], stream, true, 1,
        [a, slide.length + t, b, slide.length + t, b, slide.length + t + 0.25, a, slide.length + t + 0.25]);
    }
  }

  for (let s = POST.every; s < slide.length; s += POST.every) {
    const p = slideAt(slide, s);
    // Not through the slide where it passes underneath itself
    if (layout.slides?.some((other) => other.points.some((o) => o.y < p.y - 1 && Math.hypot(o.x - p.x, o.z - p.z) < SLIDE.radius + 0.4))) continue;
    const ground = layout.floorAt(Math.floor(p.x / layout.cellSize), Math.floor(p.z / layout.cellSize)) - WATER_DROP;
    const height = p.y - THICKNESS - ground;
    if (height < 0.3) continue;
    const post = new THREE.CylinderGeometry(POST.radius, POST.radius, height, 8, 1, true);
    shell.geometry(post, new THREE.Matrix4().makeTranslation(p.x, ground + height / 2, p.z), STEEL, [0, 1, 0]);
  }
}
