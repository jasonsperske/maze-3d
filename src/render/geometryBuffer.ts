import * as THREE from "three";
import { type MazeLayout } from "./mazeLayout";
import { lightmapUV, type LightmapAtlas } from "./lightmapAtlas";

type V3 = [number, number, number];

export interface PropStyle {
  color: THREE.Color;
  roughness: number;
  metalness?: number;
  /** Emitted radiance as a multiple of `color`. */
  emissive?: number;
  /** Which flicker channel dims the emission (0 = steady). */
  flicker?: 0 | 1 | 2;
}

/**
 * Accumulates merged triangles with baked-light addresses. Everything static
 * goes through here so a whole block of the maze draws in one call.
 */
export class GeometryBuffer {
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

  constructor(layout: MazeLayout, atlas: LightmapAtlas) {
    this.layout = layout;
    this.atlas = atlas;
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
    corners.forEach(([x, y, z], i) => {
      this.vertex(x, y, z, normal, style, uvs ? uvs[i * 2] : 0, uvs ? uvs[i * 2 + 1] : 0, lightNormal);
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
    this.quad([at(l, y0), at(r, y0), at(r, y1), at(l, y1)], n, style, [l, y0, r, y0, r, y1, l, y1], lightNormal ?? n);
  }

  box(min: V3, max: V3, style: PropStyle, lightNormal?: V3) {
    const [x0, y0, z0] = min;
    const [x1, y1, z1] = max;
    const q = (c: [V3, V3, V3, V3], n: V3) => this.quad(c, n, style, undefined, lightNormal ?? n);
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
      this.vertex(v.x, v.y, v.z, [m.x, m.y, m.z], style, 0, 0, lightNormal);
    }
    const idx = source.getIndex();
    if (idx) for (let i = 0; i < idx.count; i++) this.index.push(base + idx.getX(i));
    else for (let i = 0; i < p.count; i++) this.index.push(base + i);
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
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

  private vertex(x: number, y: number, z: number, n: V3, s: PropStyle, u: number, v: number, ln: V3) {
    this.position.push(x, y, z);
    this.normal.push(...n);
    this.uv.push(u, v);
    lightmapUV(this.layout, this.atlas, x, y, z, ln[0], ln[1], ln[2], this.scratch);
    this.lightUv.push(this.scratch[0], this.scratch[1]);
    this.color.push(s.color.r, s.color.g, s.color.b);
    this.pbr.push(s.roughness, s.metalness ?? 0, s.emissive ?? 0, s.flicker ?? 0);
  }
}
