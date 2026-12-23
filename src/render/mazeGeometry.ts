import * as THREE from "three";
import { type LevelConfig } from "../types/LevelConfig";
import { type LightFixture } from "../utils/lightPlacement";
import { makeSeededRandom } from "../utils/seededRandom";
import { GeometryBuffer, type PropStyle } from "./geometryBuffer";
import { addFixture } from "./fixtures";
import { type LightmapAtlas } from "./lightmapAtlas";
import { type MazeLayout, type WallSegment } from "./mazeLayout";

const HALF_THICKNESS = 0.1;
/** Cells per merged block: small enough to cull, big enough to batch. */
const CHUNK = 5;

export interface MazeGeometry {
  /** Wall-textured surfaces, one per block. */
  walls: THREE.BufferGeometry[];
  /** Untextured trim, doors and fixtures, one per block. */
  props: THREE.BufferGeometry[];
  pictures: THREE.BufferGeometry | null;
  floor: THREE.BufferGeometry;
  ceiling: THREE.BufferGeometry;
}

const style = (color: string, roughness: number, metalness = 0): PropStyle => ({
  color: new THREE.Color(color),
  roughness,
  metalness,
});

export function buildMazeGeometry(
  layout: MazeLayout,
  atlas: LightmapAtlas,
  config: LevelConfig,
  fixtures: LightFixture[],
  seed: number
): MazeGeometry {
  const { cellSize: cs, wallHeight: h, nx, nz } = layout;
  const make = () => new GeometryBuffer(layout, atlas);
  const chunks = new Map<string, { walls: GeometryBuffer; props: GeometryBuffer }>();
  const chunkAt = (x: number, z: number) => {
    const clamp = (v: number, n: number) => Math.floor(Math.min(n - 1, Math.max(0, Math.floor(v / cs))) / CHUNK);
    const key = `${clamp(x, nx)},${clamp(z, nz)}`;
    let c = chunks.get(key);
    if (!c) chunks.set(key, (c = { walls: make(), props: make() }));
    return c;
  };

  const full = style(config.wallColor, 1);
  const half = style(config.halfHeightColor, 1);
  const trim = config.trim ? style(config.trim.color, config.trim.roughness ?? 0.6) : null;
  const frame = style(config.trim?.color ?? config.doorStyle?.color ?? "#4a3423", 0.5);
  const cap = trim ?? style("#3b3226", 0.6);
  const door = style(config.doorStyle?.color ?? "#5e3a20", 0.45);
  const doorPanel = config.doorStyle ? door : style("#4d2f19", 0.5);
  const plainDoors = config.doorStyle?.plain ?? false;
  const brass = style("#9a7b3f", 0.35, 0.8);
  const steel = style("#3a3a38", 0.4, 0.7);
  const pictureFrame = style(config.pictures?.frameColor ?? "#5a4030", 0.42);
  const pictures = make();
  const canvas = style("#ffffff", 1);

  // Both cells roll for doors/pictures on their own streams; decoration that
  // nothing else replicates gets its own.
  const pictureRandom = makeSeededRandom(seed ^ 0x91c7);
  const doorRandom = makeSeededRandom(seed ^ 0xd004);
  const carvingRandom = makeSeededRandom(seed ^ 0xca54);

  const heightOf = (s: WallSegment | undefined) => (!s ? 0 : s.kind === "half" ? h / 2 : h);

  for (const segment of layout.segments) {
    const { axis, line, along } = segment;
    const plane = line * cs;
    const a = along * cs;
    const b = a + cs;
    const mid = (a + b) / 2;
    const height = heightOf(segment);
    const { walls, props } = axis === "x" ? chunkAt(plane - 0.01, mid) : chunkAt(mid, plane - 0.01);
    const wallStyle = segment.kind === "half" ? half : full;
    const lines = axis === "x" ? nx : nz;
    const other = axis === "x" ? "z" : "x";

    // A wall that doesn't carry on past a junction runs on by half its
    // thickness and gets an end cap, which also squares off outer corners.
    const endA = heightOf(layout.segmentAt(axis, line, along - 1)) !== height;
    const endB = heightOf(layout.segmentAt(axis, line, along + 1)) !== height;
    const from = a - (endA ? HALF_THICKNESS : 0);
    const to = b + (endB ? HALF_THICKNESS : 0);
    // A free end is seen from every cell around its junction, so it runs up to
    // the tallest of their ceilings.
    const cap2 = (at: number, side: 1 | -1) => {
      const j = side < 0 ? along : along + 1;
      const top = segment.kind === "half" ? height : Math.max(
        ...[[line - 1, j - 1], [line, j - 1], [line - 1, j], [line, j]].map(([l, s]) =>
          axis === "x" ? layout.ceilingAt(l, s) : layout.ceilingAt(s, l)
        )
      );
      walls.wallQuad(other, at, side, plane - HALF_THICKNESS, plane + HALF_THICKNESS, 0, top, wallStyle);
    };
    if (endA) cap2(from, -1);
    if (endB) cap2(to, 1);

    // Box in wall-local space: s along the wall, d out from its centre plane.
    const local = (
      out: GeometryBuffer, s0: number, s1: number, y0: number, y1: number, d0: number, d1: number, st: PropStyle,
      facing?: 1 | -1
    ) => {
      const [lo, hi] = [Math.min(d0, d1), Math.max(d0, d1)];
      const ln: [number, number, number] | undefined = facing
        ? axis === "x" ? [facing, 0, 0] : [0, 0, facing]
        : undefined;
      if (axis === "x") out.box([plane + lo, y0, s0], [plane + hi, y1, s1], st, ln);
      else out.box([s0, y0, plane + lo], [s1, y1, plane + hi], st, ln);
    };

    const isDoor = segment.kind === "door";
    const doorHalf = cs * 0.1;
    const doorTop = h * 0.8;
    const glowRoll = doorRandom();
    const hingeRoll = doorRandom();

    for (const side of [1, -1] as const) {
      // Nobody can stand outside the outer shell
      if ((line === 0 && side < 0) || (line === lines && side > 0)) continue;
      const face = plane + side * HALF_THICKNESS;
      const facing = side > 0 ? line : line - 1;
      const ceilingHere = axis === "x" ? layout.ceilingAt(facing, along) : layout.ceilingAt(along, facing);
      const top = segment.kind === "half" ? height : ceilingHere;

      if (isDoor) {
        walls.wallQuad(axis, face, side, from, mid - doorHalf, 0, top, full);
        walls.wallQuad(axis, face, side, mid + doorHalf, to, 0, top, full);
        walls.wallQuad(axis, face, side, mid - doorHalf, mid + doorHalf, doorTop, top, full);
      } else {
        walls.wallQuad(axis, face, side, from, to, 0, top, wallStyle);
      }

      if (trim) {
        // Stop skirting where a perpendicular wall closes the corner
        const blocked = (junction: number) => {
          const across = side > 0 ? line : line - 1;
          return heightOf(layout.segmentAt(other, junction, across)) > 0;
        };
        const s0 = blocked(along) ? a : from - (endA ? 0.02 : 0);
        const s1 = blocked(along + 1) ? b : to + (endB ? 0.02 : 0);
        const runs: Array<[number, number]> = isDoor
          ? [[s0, mid - doorHalf - 0.09], [mid + doorHalf + 0.09, s1]]
          : [[s0, s1]];
        const baseH = config.trim?.crown === false ? 0.11 : 0.2;
        for (const [r0, r1] of runs) {
          local(props, r0, r1, 0, baseH - 0.025, side * HALF_THICKNESS, side * (HALF_THICKNESS + 0.022), trim, side);
          local(props, r0, r1, baseH - 0.025, baseH, side * HALF_THICKNESS, side * (HALF_THICKNESS + 0.012), trim, side);
        }
        if ((config.trim?.crown ?? true) && height === h) {
          const h = ceilingHere;
          local(props, s0, s1, h - 0.03, h, side * HALF_THICKNESS, side * (HALF_THICKNESS + 0.1), trim, side);
          local(props, s0, s1, h - 0.075, h - 0.03, side * HALF_THICKNESS, side * (HALF_THICKNESS + 0.055), trim, side);
          local(props, s0, s1, h - 0.12, h - 0.075, side * HALF_THICKNESS, side * (HALF_THICKNESS + 0.022), trim, side);
          // Picture rail
          local(props, s0, s1, h - 0.52, h - 0.49, side * HALF_THICKNESS, side * (HALF_THICKNESS + 0.02), trim, side);
        }
      }

      if (isDoor) {
        // Casing
        const o = HALF_THICKNESS + 0.03;
        const j = side * 0.02;
        local(props, mid - doorHalf - 0.09, mid - doorHalf + 0.012, 0, doorTop, j, side * o, frame, side);
        local(props, mid + doorHalf - 0.012, mid + doorHalf + 0.09, 0, doorTop, j, side * o, frame, side);
        local(props, mid - doorHalf - 0.11, mid + doorHalf + 0.11, doorTop - 0.012, doorTop + 0.1, j, side * (o + 0.012), frame, side);
        // Leaf: slab with stiles and rails standing proud of four panels
        const slab = side * 0.03;
        const proud = side * 0.045;
        const w0 = mid - doorHalf + 0.014;
        const w1 = mid + doorHalf - 0.014;
        const y0 = 0.018;
        const y1 = doorTop - 0.014;
        local(props, w0, w1, y0, y1, 0, slab, doorPanel, side);
        if (!plainDoors) {
          const stile = 0.1;
          const rails = [y0, y0 + 0.2, y1 * 0.44, y1 * 0.44 + 0.13, y1 - 0.12, y1];
          for (const [s0, s1] of [[w0, w0 + stile], [mid - 0.04, mid + 0.04], [w1 - stile, w1]]) {
            local(props, s0, s1, y0, y1, slab, proud, door, side);
          }
          for (let i = 0; i < rails.length; i += 2) {
            local(props, w0, w1, rails[i], rails[i + 1], slab, proud, door, side);
          }
        }
        const hinge = hingeRoll < 0.5 ? 1 : -1;
        const knobS = mid + hinge * (doorHalf - 0.07);
        const knob = (d: number): THREE.Matrix4 =>
          axis === "x"
            ? new THREE.Matrix4().makeTranslation(plane + side * d, 0.98, knobS)
            : new THREE.Matrix4().makeTranslation(knobS, 0.98, plane + side * d);
        const ln: [number, number, number] = axis === "x" ? [side, 0, 0] : [0, 0, side];
        local(props, knobS - 0.024, knobS + 0.024, 0.88, 1.06, proud, side * 0.05, brass, side);
        props.geometry(new THREE.SphereGeometry(0.03, 12, 8), knob(0.095), brass, ln);
        local(props, knobS - 0.009, knobS + 0.009, 0.971, 0.989, side * 0.05, side * 0.08, steel, side);
        // Some doors have a light on behind them.
        if (glowRoll < (config.doorStyle?.glow ?? 0.4)) {
          local(props, w0, w1, 0.001, y0, 0, side * 0.02, {
            color: new THREE.Color("#ffcf8f"), roughness: 1, emissive: 1.6,
            flicker: glowRoll < 0.05 ? 1 : 0,
          }, side);
        }
      }

      if (segment.kind === "full" && carvingRandom() < (config.carvings ?? 0)) {
        carve(walls, axis, face, side, mid, wallStyle, carvingRandom);
      }

      // Framed pictures: each face rolls independently.
      if (config.pictures && segment.kind === "full" && pictureRandom() < config.pictures.frequency) {
        const sizes = [[0.65, 0.85], [0.9, 0.7], [0.55, 0.65], [0.75, 1.0]];
        const [pw, ph] = sizes[Math.floor(pictureRandom() * sizes.length)];
        const cy = 1.55 + (pictureRandom() - 0.5) * 0.2;
        const at = mid + (pictureRandom() - 0.5) * Math.max(0, cs - pw - 1.8);
        const subject = Math.floor(pictureRandom() * 8);
        const m = 0.055;
        const back = side * HALF_THICKNESS;
        const front = side * (HALF_THICKNESS + 0.035);
        const [s0, s1, y0, y1] = [at - pw / 2, at + pw / 2, cy - ph / 2, cy + ph / 2];
        local(props, s0, s1, y0, y0 + m, back, front, pictureFrame, side);
        local(props, s0, s1, y1 - m, y1, back, front, pictureFrame, side);
        local(props, s0, s0 + m, y0, y1, back, front, pictureFrame, side);
        local(props, s1 - m, s1, y0, y1, back, front, pictureFrame, side);
        const gilt = side * (HALF_THICKNESS + 0.022);
        for (const [g0, g1, q0, q1] of [
          [s0 + m, s1 - m, y0 + m, y0 + m + 0.012],
          [s0 + m, s1 - m, y1 - m - 0.012, y1 - m],
          [s0 + m, s0 + m + 0.012, y0 + m, y1 - m],
          [s1 - m - 0.012, s1 - m, y0 + m, y1 - m],
        ]) local(props, g0, g1, q0, q1, back, gilt, brass, side);

        const [l, r] = (axis === "x" ? side > 0 : side < 0) ? [s1 - m, s0 + m] : [s0 + m, s1 - m];
        const d = plane + side * (HALF_THICKNESS + 0.012);
        const pt = (s: number, y: number): [number, number, number] => (axis === "x" ? [d, y, s] : [s, y, d]);
        const [u, v] = [(subject % 4) / 4, Math.floor(subject / 4) / 2];
        pictures.quad(
          [pt(l, y0 + m), pt(r, y0 + m), pt(r, y1 - m), pt(l, y1 - m)],
          axis === "x" ? [side, 0, 0] : [0, 0, side],
          canvas,
          [u, v, u + 0.25, v, u + 0.25, v + 0.5, u, v + 0.5]
        );
      }
    }

    if (segment.kind === "half") {
      local(props, from - 0.02, to + 0.02, height, height + 0.035, -0.13, 0.13, cap);
    }
  }

  // Where a tall chamber opens onto something lower, close the gap above.
  if (layout.maxHeight > h) addCeilingSteps(layout, chunkAt, full);

  for (const p of layout.pillars) {
    const { walls, props } = chunkAt(p.x, p.z);
    const [jx, jz] = [Math.round(p.x / cs), Math.round(p.z / cs)];
    const top = Math.max(
      layout.ceilingAt(jx - 1, jz - 1), layout.ceilingAt(jx, jz - 1),
      layout.ceilingAt(jx - 1, jz), layout.ceilingAt(jx, jz)
    );
    const r = p.size / 2;
    for (const side of [1, -1] as const) {
      walls.wallQuad("x", p.x + side * r, side, p.z - r, p.z + r, 0, top, full);
      walls.wallQuad("z", p.z + side * r, side, p.x - r, p.x + r, 0, top, full);
    }
    if (trim) props.box([p.x - r - 0.02, 0, p.z - r - 0.02], [p.x + r + 0.02, 0.11, p.z + r + 0.02], trim);
  }

  for (const f of fixtures) addFixture(chunkAt(f.position.x, f.position.z).props, f, cs, h);

  // Floor and ceiling: UVs in metres, like the walls
  const w = nx * cs;
  const d = nz * cs;
  const floor = make();
  floor.quad([[0, 0, d], [w, 0, d], [w, 0, 0], [0, 0, 0]], [0, 1, 0], style(config.floorColor, 1), [0, -d, w, -d, w, 0, 0, 0]);
  const ceiling = make();
  const ceilingStyle = style(config.ceilingColor, 1);
  const slab = (x0: number, z0: number, x1: number, z1: number, y: number) =>
    ceiling.quad([[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]], [0, -1, 0], ceilingStyle, [x0, z0, x1, z0, x1, z1, x0, z1]);
  if (layout.maxHeight === h) slab(0, 0, w, d, h);
  else {
    for (let x = 0; x < nx; x++) {
      for (let z = 0; z < nz; z++) slab(x * cs, z * cs, (x + 1) * cs, (z + 1) * cs, layout.ceilingAt(x, z));
    }
  }

  const all = [...chunks.values()];
  return {
    walls: all.filter((c) => !c.walls.empty).map((c) => c.walls.build()),
    props: all.filter((c) => !c.props.empty).map((c) => c.props.build()),
    pictures: pictures.empty ? null : pictures.build(),
    floor: floor.build(),
    ceiling: ceiling.build(),
  };
}

type ChunkAt = (x: number, z: number) => { walls: GeometryBuffer };

function addCeilingSteps(layout: MazeLayout, chunkAt: ChunkAt, st: PropStyle) {
  const { nx, nz, cellSize: cs } = layout;
  for (const axis of ["x", "z"] as const) {
    const [lines, cells] = axis === "x" ? [nx, nz] : [nz, nx];
    const heightAt = (l: number, s: number) => (axis === "x" ? layout.ceilingAt(l, s) : layout.ceilingAt(s, l));
    for (let line = 1; line < lines; line++) {
      for (let along = 0; along < cells; along++) {
        const before = heightAt(line - 1, along);
        const after = heightAt(line, along);
        const segment = layout.segmentAt(axis, line, along);
        if (before === after || (segment && segment.kind !== "half")) continue;
        const side = after > before ? 1 : -1;
        const [low, high] = [Math.min(before, after), Math.max(before, after)];
        const plane = line * cs;
        const edge = plane + side * HALF_THICKNESS;
        const a = along * cs - HALF_THICKNESS;
        const b = (along + 1) * cs + HALF_THICKNESS;
        const { walls } = axis === "x" ? chunkAt(plane, a + 1) : chunkAt(a + 1, plane);
        walls.wallQuad(axis, edge, side, a, b, low, high, st);
        soffit(walls, axis, Math.min(plane, edge), Math.max(plane, edge), a, b, low, st, [0, -1, 0]);
      }
    }
  }
}

type Normal = [number, number, number];

/** Horizontal strip facing down: d0..d1 across the wall, a..b along it. */
function soffit(
  out: GeometryBuffer, axis: "x" | "z", d0: number, d1: number, a: number, b: number, y: number,
  st: PropStyle, light: Normal
) {
  const [x0, x1, z0, z1] = axis === "x" ? [d0, d1, a, b] : [a, b, d0, d1];
  out.quad([[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]], [0, -1, 0], st, [x0, z0, x1, z0, x1, z1, x0, z1], light);
}

/** Raised shapes cut from the wall itself, some of them never finished. */
function carve(
  out: GeometryBuffer, axis: "x" | "z", face: number, side: 1 | -1, mid: number, st: PropStyle, random: () => number
) {
  const other = axis === "x" ? "z" : "x";
  const light: Normal = axis === "x" ? [side, 0, 0] : [0, 0, side];
  const block = (s0: number, s1: number, y0: number, y1: number, depth: number) => {
    const front = face + side * depth;
    const [d0, d1] = [Math.min(face, front), Math.max(face, front)];
    out.wallQuad(axis, front, side, s0, s1, y0, y1, st);
    out.wallQuad(other, s0, -1, d0, d1, y0, y1, st, light);
    out.wallQuad(other, s1, 1, d0, d1, y0, y1, st, light);
    if (y0 > 0) soffit(out, axis, d0, d1, s0, s1, y0, st, light);
    const [x0, x1, z0, z1] = axis === "x" ? [d0, d1, s0, s1] : [s0, s1, d0, d1];
    out.quad([[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], [0, 1, 0], st, [x0, z1, x1, z1, x1, z0, x0, z0], light);
  };

  const kind = random();
  const finished = random();
  if (kind < 0.45) {
    // The outline of a doorway. There is only more stone inside it.
    const w = 0.52;
    const top = 2.15;
    block(mid - w - 0.16, mid - w, 0, top, 0.07);
    block(mid + w, mid + w + 0.16, 0, finished > 0.45 ? top : 0.5 + random() * 1.1, 0.07);
    block(mid - w - 0.24, finished > 0.45 ? mid + w + 0.24 : mid - w * 0.2 + random() * 0.5, top, top + 0.2, 0.1);
    if (finished > 0.7) block(mid - w, mid + w, 0, 0.12, 0.05);
  } else if (kind < 0.75) {
    // Ribs, each cut a little less far than the last
    const count = 5;
    for (let i = 0; i < count; i++) {
      const s = mid - 1.3 + i * 0.6;
      const reach = finished > 0.6 ? 2.6 : 2.6 * (1 - i / count) + 0.15;
      block(s, s + 0.2, 0, reach, 0.05);
    }
  } else {
    // Bosses a mason would have trimmed off last
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 4; col++) {
        if (random() > 0.55 + finished * 0.4) continue;
        const s = mid - 1.45 + col * 0.82 + (row % 2) * 0.3;
        block(s, s + 0.2, 0.55 + row * 0.75, 0.73 + row * 0.75, 0.06 + random() * 0.04);
      }
    }
  }
}
