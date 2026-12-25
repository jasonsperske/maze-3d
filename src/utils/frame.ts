import * as THREE from "three";

export type V3 = [number, number, number];

/** Ground-plane headings, in the order ramps and furniture store them. */
export const HEADINGS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
export type Heading = 0 | 1 | 2 | 3;

/**
 * A quarter-turn placement: local +z points along `heading`, local +x to its
 * side, y up. Always a pure rotation, so boxes stay axis-aligned and triangles
 * keep their winding.
 */
export class Frame {
  readonly origin: V3;
  readonly heading: Heading;

  constructor(origin: V3, heading: Heading) {
    this.origin = origin;
    this.heading = heading;
  }

  point(x: number, y: number, z: number): V3 {
    const [fx, fz] = HEADINGS[this.heading];
    const [ox, oy, oz] = this.origin;
    return [ox + fz * x + fx * z, oy + y, oz - fx * x + fz * z];
  }

  direction(x: number, y: number, z: number): V3 {
    const [fx, fz] = HEADINGS[this.heading];
    return [fz * x + fx * z, y, -fx * x + fz * z];
  }

  /** World-space min and max corners of a local box. */
  bounds(a: V3, b: V3): [V3, V3] {
    const p = this.point(...a);
    const q = this.point(...b);
    return [
      [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.min(p[2], q[2])],
      [Math.max(p[0], q[0]), Math.max(p[1], q[1]), Math.max(p[2], q[2])],
    ];
  }

  matrix(x: number, y: number, z: number): THREE.Matrix4 {
    const m = new THREE.Matrix4().makeBasis(
      new THREE.Vector3(...this.direction(1, 0, 0)),
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(...this.direction(0, 0, 1))
    );
    return m.setPosition(...this.point(x, y, z));
  }
}
