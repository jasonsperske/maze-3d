import * as THREE from "three";
import { type Placement } from "../utils/warp";
import { cutToBend } from "../utils/bend";
import { type MazeLayout } from "./mazeLayout";
import { lightmapUV, type LightmapAtlas } from "./lightmapAtlas";

type V3 = [number, number, number];

export interface PropStyle {
  color: THREE.Color;
  roughness: number;
  metalness?: number;
  /** Emitted radiance as a multiple of `color`. */
  emissive?: number;
  /** Which flicker channel dims the emission (0 = steady, -1 = steady, and not off the mains). */
  flicker?: -1 | 0 | 1 | 2;
}

/**
 * Accumulates merged triangles with baked-light addresses. Everything static
 * goes through here so a whole block of the maze draws in one call.
 */
export class GeometryBuffer {
  /** Storey the geometry being added belongs to. */
  storey = 0;
  /** Take light from the floor at this point instead of from the nearest wall. */
  anchor: V3 | null = null;
  /** Take light from the wall at these points instead, one for each corner of a quad. */
  lightPoints: V3[] | null = null;
  /** Normals for each corner of a quad on something curved. */
  cornerNormals: V3[] | null = null;
  /** How bright to make each corner of a quad, on top of its colour. */
  cornerShade: number[] | null = null;
  /**
   * On warped levels everything is given in plan coordinates and bent on the way
   * in. With this set it is moved instead, and keeps its shape.
   */
  placement: Placement | null = null;
  /** On levels that bend: turn what is added next about this point, and keep its shape. */
  rigid: [number, number] | null = null;
  private pivots: Array<[number, number]> = [];
  /** Which pivot each vertex goes with, or -1. */
  private pivot: number[] = [];

  private position: number[] = [];
  private normal: number[] = [];
  private uv: number[] = [];
  private lightUv: number[] = [];
  private color: number[] = [];
  private pbr: number[] = [];
  private index: number[] = [];
  private scratch: [number, number] = [0, 0];

  private layout: MazeLayout;
  private atlas: LightmapAtlas;

  /** Boxes too thin to have sides: draw just the one that faces this way. */
  only: V3 | null = null;

  constructor(layout: MazeLayout, atlas: LightmapAtlas) {
    this.layout = layout;
    this.atlas = atlas;
  }

  private get floorY() {
    return this.storey * this.layout.maxHeight;
  }

  get empty() {
    return this.index.length === 0;
  }

  /**
   * Flat quad, corners counter-clockwise seen from the front. `lightNormal`
   * picks the lightmap face when the quad itself isn't axis-aligned with one.
   */
  quad(corners: [V3, V3, V3, V3], normal: V3, style: PropStyle, uvs?: number[], lightNormal: V3 = normal) {
    const base = this.position.length / 3;
    const facing = this.turn(normal, (corners[0][0] + corners[2][0]) / 2, (corners[0][2] + corners[2][2]) / 2);
    corners.forEach(([x, y, z], i) => {
      this.vertex(x, y, z, this.cornerNormals?.[i] ?? facing, style, uvs ? uvs[i * 2] : 0, uvs ? uvs[i * 2 + 1] : 0, lightNormal, this.lightPoints?.[i], this.cornerShade?.[i]);
    });
    this.index.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  /**
   * Quad on the plane facing `n` (axis-aligned, horizontal), spanning a..b along
   * the other ground axis and y0..y1 up. UVs are in metres so patterns run on
   * unbroken from one segment to the next.
   */
  wallQuad(axis: "x" | "z", plane: number, side: 1 | -1, a: number, b: number, y0: number, y1: number, style: PropStyle, lightNormal?: V3) {
    const n: V3 = axis === "x" ? [side, 0, 0] : [0, 0, side];
    // Walking a→b must be left-to-right as seen from the front face
    const flip = axis === "x" ? side > 0 : side < 0;
    const [l, r] = flip ? [b, a] : [a, b];
    const at = (s: number, y: number): V3 => (axis === "x" ? [plane, y, s] : [s, y, plane]);
    // Every storey's wall starts the pattern again from its own floor
    const [v0, v1] = [y0 - this.floorY, y1 - this.floorY];
    const { warp } = this;
    const line = Math.round(plane / this.layout.cellSize);
    const [ul, ur] = warp ? [warp.measure(axis, line, l), warp.measure(axis, line, r)] : [l, r];
    this.quad([at(l, y0), at(r, y0), at(r, y1), at(l, y1)], n, style, [ul, v0, ur, v0, ur, v1, ul, v1], lightNormal ?? n);
  }

  box(min: V3, max: V3, style: PropStyle, lightNormal?: V3) {
    const [x0, y0, z0] = min;
    const [x1, y1, z1] = max;
    const { only } = this;
    const q = (c: [V3, V3, V3, V3], n: V3) => (!only || n.every((v, i) => v === only[i])) && this.quad(c, n, style, undefined, lightNormal ?? n);
    q([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1]);
    q([[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], [0, 0, -1]);
    q([[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], [1, 0, 0]);
    q([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], [-1, 0, 0]);
    q([[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], [0, 1, 0]);
    q([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0]);
  }

  /** Append any three.js geometry, lit as if it lay on the face `lightNormal`. */
  geometry(source: THREE.BufferGeometry, matrix: THREE.Matrix4, style: PropStyle, lightNormal: V3) {
    const base = this.position.length / 3;
    const p = source.getAttribute("position");
    const n = source.getAttribute("normal");
    const v = new THREE.Vector3();
    const m = new THREE.Vector3();
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(matrix);
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(matrix);
      m.fromBufferAttribute(n, i).applyMatrix3(normalMatrix).normalize();
      this.vertex(v.x, v.y, v.z, this.turn([m.x, m.y, m.z], v.x, v.z), style, 0, 0, lightNormal);
    }
    const idx = source.getIndex();
    if (idx) for (let i = 0; i < idx.count; i++) this.index.push(base + idx.getX(i));
    else for (let i = 0; i < p.count; i++) this.index.push(base + i);
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    if (this.layout.bend) this.follow(g);
    const attribute = (name: string, data: number[], size: number) =>
      g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(data), size));
    attribute("position", this.position, 3);
    attribute("normal", this.normal, 3);
    attribute("uv", this.uv, 2);
    attribute("lightUv", this.lightUv, 2);
    attribute("color", this.color, 3);
    attribute("pbr", this.pbr, 4);
    g.setIndex(this.index);
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }

  /** Bend everything, and note where on the plan it came from. */
  private follow(g: THREE.BufferGeometry) {
    const bend = this.layout.bend!;
    const streams = [[this.position, 3], [this.normal, 3], [this.uv, 2], [this.lightUv, 2], [this.color, 3], [this.pbr, 4], [this.pivot, 1]]
      .map(([data, size]) => ({ data, size }) as { data: number[]; size: number });
    this.index = cutToBend({ streams, index: this.index }, (v) => this.pivot[v] >= 0);
    const plan = new Float32Array(this.position);
    const carriers = this.pivots.map(([x, z]) => bend.carry(x, z));
    for (let i = 0; i < this.position.length; i += 3) {
      const [x, z] = [plan[i], plan[i + 2]];
      const n: V3 = [this.normal[i], this.normal[i + 1], this.normal[i + 2]];
      const carrier = carriers[this.pivot[i / 3]];
      [this.position[i], this.position[i + 2]] = carrier ? carrier.point(x, z) : bend.point(x, z);
      if (carrier) [this.normal[i], this.normal[i + 2]] = carrier.direction(n[0], n[2]);
      else [this.normal[i], this.normal[i + 1], this.normal[i + 2]] = bend.normal(x, z, n);
    }
    g.setAttribute("plan", new THREE.BufferAttribute(plan, 3));
  }

  private get warp() {
    return this.layout.stack?.warp;
  }

  /** A plan-space normal as it ends up in the world. */
  private turn(n: V3, x: number, z: number): V3 {
    const { warp, placement } = this;
    if (placement) {
      const [a, b] = placement.direction(n[0], n[2]);
      return [a, n[1], b];
    }
    if (!warp) return n;
    const [xx, zx, xz, zz] = warp.jacobian(x, z);
    const det = xx * zz - xz * zx;
    const [a, b] = [(zz * n[0] - zx * n[2]) / det, (xx * n[2] - xz * n[0]) / det];
    const scale = 1 / Math.hypot(a, n[1], b);
    return [a * scale, n[1] * scale, b * scale];
  }

  private vertex(x: number, y: number, z: number, n: V3, s: PropStyle, u: number, v: number, ln: V3, from?: V3, shade = 1) {
    const { warp, placement } = this;
    if (warp) {
      const [wx, wz] = placement ? placement.point(x, z) : warp.point(x, z);
      this.position.push(wx, y, wz);
      if (placement && !this.anchor) [x, z] = warp.plan(wx, wz);
    } else {
      if (placement) [x, z] = placement.point(x, z);
      this.position.push(x, y, z);
      if (this.layout.bend) {
        if (this.rigid && this.pivots[this.pivots.length - 1] !== this.rigid) this.pivots.push(this.rigid);
        this.pivot.push(this.rigid ? this.pivots.length - 1 : -1);
      }
    }
    this.normal.push(...n);
    if (from) [x, y, z] = from;
    this.uv.push(u, v);
    if (this.anchor) {
      lightmapUV(this.layout, this.atlas, ...this.anchor, 0, 1, 0, this.scratch, this.storey);
      // One light level for the whole piece, so let its shape do the shading
      if (!s.emissive) shade = 0.62 + 0.38 * n[1] * (n[1] > 0 ? 1 : 0.9) + 0.12 * Math.abs(n[2]);
    } else lightmapUV(this.layout, this.atlas, x, y, z, ln[0], ln[1], ln[2], this.scratch, this.storey);
    this.lightUv.push(this.scratch[0], this.scratch[1]);
    this.color.push(s.color.r * shade, s.color.g * shade, s.color.b * shade);
    this.pbr.push(s.roughness, s.metalness ?? 0, s.emissive ?? 0, s.flicker ?? 0);
  }
}
