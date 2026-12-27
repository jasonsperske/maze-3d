import * as THREE from "three";
import { type LevelConfig } from "../types/LevelConfig";
import { type LightFixture } from "../utils/lightPlacement";
import { ARCH } from "../utils/arches";
import { TUNNEL, tunnelPoint } from "../utils/tunnels";
import { SQUARES, WATER_DROP, type WaterMap } from "../utils/pools";
import { makeSeededRandom } from "../utils/seededRandom";
import { addCavern, inCavern } from "./cavernGeometry";
import { addSlide } from "./slideGeometry";
import { GeometryBuffer, type PropStyle } from "./geometryBuffer";
import { HALF_THICKNESS, addDoor, addPicture, doorStyles, style } from "./wallDecor";
import { addFixture } from "./fixtures";
import { addDoorNumber, addLockers, addShop } from "./fronts";
import { tallySeed } from "./chalk";
import { drawCorrections, drawWalls } from "./ink";
import { doorNumber } from "../utils/doorUtils";
import { type LightmapAtlas } from "./lightmapAtlas";
import { Placement } from "../utils/warp";
import { buildProp } from "./props";
import { type V3 } from "../utils/frame";
import { type Written } from "./lettering";
import { sillOf, type MazeLayout, type WallSegment } from "./mazeLayout";

/** Cells per merged block: small enough to cull, big enough to batch. */
const CHUNK = 5;

export interface MazeGeometry {
  /** Wall-textured surfaces, one per block. */
  walls: THREE.BufferGeometry[];
  /** Untextured trim, doors and fixtures, one per block. */
  props: THREE.BufferGeometry[];
  pictures: THREE.BufferGeometry | null;
  floor: THREE.BufferGeometry;
  ceiling: THREE.BufferGeometry | null;
  water: THREE.BufferGeometry | null;
  /** The folded walls and ceiling of each cavern. */
  caverns: THREE.BufferGeometry[];
  /** Waterslides, and the water on them. */
  /** One for each of the layout's restless sites, in the same order. */
  partitions: THREE.BufferGeometry[];
  slides: Array<{ shell: THREE.BufferGeometry; flow: THREE.BufferGeometry }>;
  /** Whatever has something written on it. */
  labels: Written[];
}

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
  const stripe = style(config.pools?.color ?? config.wallColor, 1);
  stripe.color.multiplyScalar(0.4);
  const half = style(config.halfHeightColor, 1);
  const trim = config.trim ? style(config.trim.color, config.trim.roughness ?? 0.6) : null;
  const cap = trim ?? style("#3b3226", 0.6);
  const doorLook = doorStyles(config);
  const pictureFrame = style(config.pictures?.frameColor ?? "#5a4030", 0.42);
  const pictures = make();
  const labels: Written[] = [];
  const signRandom = makeSeededRandom(seed ^ 0x516e);
  const doorSegments = layout.segments.filter((s) => s.kind === "door");
  // The same one every time
  const ajar = config.ajar ? doorSegments[Math.floor(makeSeededRandom(seed ^ 0xa1a2)() * doorSegments.length)] : undefined;
  const tints = new Map<string, PropStyle>();
  /** A cell's own shade of something: 0 for its walls, 1 floor, 2 ceiling. */
  const tinted = (base: PropStyle, x: number, z: number, which: 0 | 1 | 2): PropStyle => {
    const tint = layout.tintAt?.(x, z)?.[which];
    if (!tint) return base;
    const key = `${which}${base.color.getHexString()}${tint}`;
    let made = tints.get(key);
    if (!made) tints.set(key, (made = { ...base, color: base.color.clone().multiply(new THREE.Color(tint)) }));
    return made;
  };
  // Walls carry on down to the water
  const foot = layout.water ? -WATER_DROP : 0;

  // Both cells roll for doors/pictures on their own streams; decoration that
  // nothing else replicates gets its own.
  const pictureRandom = makeSeededRandom(seed ^ 0x91c7);
  const doorRandom = makeSeededRandom(seed ^ 0xd004);
  const carvingRandom = makeSeededRandom(seed ^ 0xca54);
  const frontRandom = makeSeededRandom(seed ^ 0xf407);

  // Lowest floor of the cells around a junction
  const lowest = (line: number, j: number, axis: "x" | "z") => {
    if (!layout.relief) return 0;
    const [x, z] = axis === "x" ? [line, j] : [j, line];
    return Math.min(layout.floorAt(x - 1, z - 1), layout.floorAt(x, z - 1), layout.floorAt(x - 1, z), layout.floorAt(x, z));
  };

  /** How far a straight line across a door is out from the curve of the wall, halfway along. */
  const bulgeOf = (axis: "x" | "z", plane: number, side: 1 | -1, mid: number, half: number) => {
    const { bend } = layout;
    if (!bend) return undefined;
    const at = (s: number) => (axis === "x" ? bend.point(plane, s) : bend.point(s, plane));
    const [p, m, q] = [at(mid - half), at(mid), at(mid + half)];
    const n = bend.normal(...(axis === "x" ? [plane, mid] : [mid, plane]) as [number, number], axis === "x" ? [side, 0, 0] : [0, 0, side]);
    return ((p[0] + q[0]) / 2 - m[0]) * n[0] + ((p[1] + q[1]) / 2 - m[1]) * n[2];
  };

  const heightOf = (s: WallSegment | undefined) => (!s ? 0 : s.kind === "half" ? h / 2 : h);

  for (const segment of layout.segments) {
    const { axis, line, along } = segment;
    const plane = line * cs;
    const a = along * cs;
    const b = a + cs;
    const mid = (a + b) / 2;
    const height = heightOf(segment);
    const { walls, props } = axis === "x" ? chunkAt(plane - 0.01, mid) : chunkAt(mid, plane - 0.01);
    const sill = sillOf(layout, segment);
    // Height of the floor that things fixed to the wall are standing over
    let ground = 0;
    const plainStyle = segment.kind === "half" ? half : full;
    const [behindX, behindZ] = axis === "x" ? [line - 1, along] : [along, line - 1];
    // The ends of it go with whichever side there is anything on
    let wallStyle = tinted(plainStyle, ...(layout.tintAt?.(behindX, behindZ) ? [behindX, behindZ] : axis === "x" ? [line, along] : [along, line]) as [number, number], 0);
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
      walls.wallQuad(other, at, side, plane - HALF_THICKNESS, plane + HALF_THICKNESS, lowest(line, j, axis) + foot, top, wallStyle);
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
      if (axis === "x") out.box([plane + lo, ground + y0, s0], [plane + hi, ground + y1, s1], st, ln);
      else out.box([s0, ground + y0, plane + lo], [s1, ground + y1, plane + hi], st, ln);
    };

    const isDoor = segment.kind === "door";
    const doorHalf = cs * 0.1;
    const doorTop = config.sky ? 2.1 : h * 0.8;
    const glowRoll = doorRandom();
    const hingeRoll = doorRandom();

    for (const side of [1, -1] as const) {
      // Nobody can stand outside the outer shell
      if ((line === 0 && side < 0) || (line === lines && side > 0)) continue;
      const face = plane + side * HALF_THICKNESS;
      const facing = side > 0 ? line : line - 1;
      const ceilingHere = axis === "x" ? layout.ceilingAt(facing, along) : layout.ceilingAt(along, facing);
      const [fx, fz] = axis === "x" ? [facing, along] : [along, facing];
      // The rock around a tunnel is nobody's wall
      if (layout.tunnelAt(fx, fz) || layout.hidden?.(fx, fz)) continue;
      wallStyle = tinted(plainStyle, fx, fz, 0);
      const full = wallStyle;
      ground = layout.floorAt(fx, fz);
      const top = segment.kind === "half" ? sill + height : ceilingHere;

      if (isDoor) {
        walls.wallQuad(axis, face, side, from, mid - doorHalf, ground, top, full);
        walls.wallQuad(axis, face, side, mid + doorHalf, to, ground, top, full);
        walls.wallQuad(axis, face, side, mid - doorHalf, mid + doorHalf, ground + doorTop, top, full);
      } else if (segment.kind === "arch") {
        addArch(walls, { axis, plane, side, mid, from, to, foot: ground + foot, sill, top }, full);
      } else if (segment.kind === "tunnel") {
        addMouth(walls, { axis, plane, side, mid, from, to, foot: ground + foot, sill, top }, full);
      } else {
        walls.wallQuad(axis, face, side, from, to, ground + foot, top, wallStyle);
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
          : segment.kind === "arch"
            ? [[s0, mid - ARCH.radius], [mid + ARCH.radius, s1]]
            : [[s0, s1]];
        const baseH = config.trim?.crown === false ? 0.11 : 0.2;
        for (const [r0, r1] of runs) {
          local(props, r0, r1, 0, baseH - 0.025, side * HALF_THICKNESS, side * (HALF_THICKNESS + 0.022), trim, side);
          local(props, r0, r1, baseH - 0.025, baseH, side * HALF_THICKNESS, side * (HALF_THICKNESS + 0.012), trim, side);
        }
        if ((config.trim?.crown ?? true) && height === h) {
          const h = ceilingHere - ground;
          local(props, s0, s1, h - 0.03, h, side * HALF_THICKNESS, side * (HALF_THICKNESS + 0.1), trim, side);
          local(props, s0, s1, h - 0.075, h - 0.03, side * HALF_THICKNESS, side * (HALF_THICKNESS + 0.055), trim, side);
          local(props, s0, s1, h - 0.12, h - 0.075, side * HALF_THICKNESS, side * (HALF_THICKNESS + 0.022), trim, side);
          // Picture rail
          local(props, s0, s1, h - 0.52, h - 0.49, side * HALF_THICKNESS, side * (HALF_THICKNESS + 0.02), trim, side);
        }
      }

      if (isDoor && !config.ink) {
        if (config.doorNumbers) {
          addDoorNumber(props, local, { axis, plane, side, mid, floor: ground }, doorNumber(seed, axis, line, along));
        }
        addDoor(props, local, { axis, plane, side, mid, doorHalf, doorTop, hingeRoll, glowRoll, floor: ground }, doorLook, segment === ajar ? (build) => {
          // Swung towards you on its hinges, about as far as a foot would hold it
          const s = mid - (hingeRoll < 0.5 ? 1 : -1) * doorHalf;
          const [hx, hz] = axis === "x" ? [plane, s] : [s, plane];
          const angle = 0.55 * (hingeRoll < 0.5 ? 1 : -1) * side * (axis === "x" ? 1 : -1);
          const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
          props.placement = new Placement(cos, sin, hx - (cos * hx - sin * hz), hz - (sin * hx + cos * hz));
          props.rigid = [hx, hz];
          build(props);
          props.placement = props.rigid = null;
        } : undefined, {
          count: layout.tally?.(axis, line, along) ?? 0, seed: tallySeed(axis, line, along), from: layout.origin?.(axis, line, along), bulge: bulgeOf(axis, plane, side, mid, doorHalf),
        });
        if (config.doorSigns) {
          const { text, color = "#1c2f4a", ink = "#f4e9c8", lit = 1, size: [w, tall] = [0.9, 0.34] } = config.doorSigns;
          const says = text[Math.floor(signRandom() * text.length)].replace(/%/g, () => String(1 + Math.floor(signRandom() * 48)));
          const on = signRandom() < lit;
          const y = Math.min(doorTop + 0.2, ceilingHere - ground - tall - 0.06);
          const d = HALF_THICKNESS + 0.1;
          const out = axis === "x" ? [side, 0] : [0, side];
          const [px, pz] = axis === "x" ? [plane, mid] : [mid, plane];
          // Stiff, as the lettering is, however the wall behind it goes
          props.rigid = [px, pz];
          local(props, mid - w / 2 - 0.03, mid + w / 2 + 0.03, y - 0.03, y + tall + 0.03, side * HALF_THICKNESS, side * (d - 0.004), style("#2a2c2e", 0.5, 0.3), side);
          props.rigid = null;
          labels.push({
            text: says, ink, paper: color, lit: on, pivot: [px, pz],
            corners: [[-w / 2, ground + y, d], [w / 2, ground + y, d], [w / 2, ground + y + tall, d], [-w / 2, ground + y + tall, d]],
            placement: new Placement(out[1], -out[0], px, pz),
          });
        }
      }

      if (segment.kind === "full" && carvingRandom() < (config.carvings ?? 0)) {
        carve(walls, axis, face, side, mid, wallStyle, carvingRandom);
      }

      const faceKey = `${axis},${line},${along},${side}`;
      const taken = layout.props?.faces.get(faceKey) ?? 0;
      if (segment.kind === "full" && !taken && (config.lockers || config.shops)) {
        const roll = frontRandom();
        const face = { axis, plane, side, mid, width: cs - 2 * HALF_THICKNESS, floor: ground, height: ceilingHere - ground };
        if (roll < (config.lockers ?? 0) + (config.shops ?? 0)) (layout.fronts ??= new Set()).add(faceKey);
        if (roll < (config.lockers ?? 0)) {
          addLockers(props, local, face, config.lockerColors ?? ["#5f7d86", "#4f6e78"], frontRandom);
        } else if (roll < (config.lockers ?? 0) + (config.shops ?? 0)) {
          addShop(props, local, { ...face, height: Math.min(h, face.height) }, config.signColors ?? ["#d9d2c0", "#c4574a", "#3f7f86"], frontRandom);
        }
      }

      // Framed pictures: each face rolls independently.
      if (config.pictures && segment.kind === "full" && pictureRandom() < config.pictures.frequency && taken < 1.15) {
        const hang = config.pictures.crowded ? 1 + Math.floor(pictureRandom() * 3.4) : 1;
        // Side by side, each keeping to its own part of the wall
        for (let i = 0; i < hang; i++) {
          const width = cs / hang + (hang > 1 ? 0.75 : 0);
          addPicture(props, pictures, local, { axis, plane, side, mid: mid + ((i + 0.5) / hang - 0.5) * (cs - 0.3), width, floor: ground }, pictureFrame, pictureRandom);
        }
      }
    }

    ground = sill;
    if (config.sky && isDoor) {
      // The front of a house, and none of the rest of it
      local(props, from - 0.06, to + 0.06, height, height + 0.08, -0.22, 0.22, cap);
    }
    if (segment.kind === "half") {
      if (config.wallTexture?.type === "surface" && config.wallTexture.material === "hedge") hedgeTop(walls, axis, plane, from, to, height, half);
      else local(props, from - 0.02, to + 0.02, height, height + 0.035, -0.13, 0.13, cap);
    }
  }

  if (config.ink) {
    const drawing = (x: number, z: number) => chunkAt(x, z).props;
    drawWalls(layout, drawing, seed, cs * 0.1, h * 0.8);
    const roll = makeSeededRandom(seed ^ 0x3e7a);
    const corrections = (["x", "z"] as const).flatMap((axis) => {
      const [lines, cells] = axis === "x" ? [nx, nz] : [nz, nx];
      return Array.from({ length: (lines - 1) * cells }, (_, i) => ({ axis, line: 1 + Math.floor(i / cells), along: i % cells }))
        .filter((e) => roll() < (config.ink?.corrections ?? 0) && !layout.segmentAt(e.axis, e.line, e.along));
    });
    drawCorrections(layout, drawing, corrections, seed);
  }

  const partitions = (layout.restless?.sites ?? []).map(({ axis, line, along }) => {
    const out = make();
    const [a, b] = [along * cs, (along + 1) * cs];
    const plane = line * cs;
    // A shade thinner than the walls that stay put, so as to fit in between them
    const r = HALF_THICKNESS - 0.012;
    for (const side of [1, -1] as const) {
      const tall = config.sky ? h / 2 : h;
      out.wallQuad(axis, plane + side * r, side, a - r, b + r, 0, tall, full);
      out.wallQuad(axis === "x" ? "z" : "x", side > 0 ? b + r : a - r, side, plane - r, plane + r, 0, tall, full);
      if (config.sky && side > 0) {
        const at = (s: number, d: number): [number, number] => (axis === "x" ? [plane + d, s] : [s, plane + d]);
        const [p, q] = [at(a - r, -r), at(b + r, r)];
        out.quad([[p[0], tall, q[1]], [q[0], tall, q[1]], [q[0], tall, p[1]], [p[0], tall, p[1]]], [0, 1, 0], full, [p[0], q[1], q[0], q[1], q[0], p[1], p[0], p[1]]);
      }
    }
    return out.build();
  });

  // Where a tall chamber opens onto something lower, close the gap above.
  if (layout.maxHeight > h) addCeilingSteps(layout, chunkAt, full);
  if (layout.relief) {
    addLedges(layout, chunkAt, foot, full, stripe);
    addTunnels(layout, chunkAt, foot, full);
  }

  for (const p of layout.pillars) {
    if (inCavern(layout, p.x, p.z)) continue;
    const { walls, props } = chunkAt(p.x, p.z);
    const [jx, jz] = [Math.round(p.x / cs), Math.round(p.z / cs)];
    const top = Math.max(
      layout.ceilingAt(jx - 1, jz - 1), layout.ceilingAt(jx, jz - 1),
      layout.ceilingAt(jx - 1, jz), layout.ceilingAt(jx, jz)
    );
    const r = p.size / 2;
    const bottom = lowest(jx, jz, "x") + foot;
    for (const side of [1, -1] as const) {
      walls.wallQuad("x", p.x + side * r, side, p.z - r, p.z + r, bottom, top, full);
      walls.wallQuad("z", p.z + side * r, side, p.x - r, p.x + r, bottom, top, full);
    }
    if (trim) props.box([p.x - r - 0.02, 0, p.z - r - 0.02], [p.x + r + 0.02, 0.11, p.z + r + 0.02], trim);
  }

  for (const piece of layout.props?.pieces ?? []) {
    const { labels: said } = buildProp(config, piece, chunkAt(piece.x, piece.z).props);
    labels.push(...said.map((l) => ({ ...l, pivot: [piece.x, piece.z] as [number, number] })));
  }
  if (config.joists) {
    const { every = 0.62, depth: deep = 0.16, color = "#7a6248" } = config.joists;
    const roll = makeSeededRandom(seed ^ 0x7015);
    const wood = [0.85, 1, 1.12].map((k) => {
      const s = style(color, 0.95);
      s.color.multiplyScalar(k);
      return s;
    });
    for (let x = 0; x < nx; x++) for (let z = 0; z < nz; z++) {
      if (layout.hidden?.(x, z)) continue;
      const { props } = chunkAt((x + 0.5) * cs, (z + 0.5) * cs);
      for (let i = 0; i < Math.floor(cs / every); i++) {
        // Nobody measured these
        const at = x * cs + (i + 0.5) * (cs / Math.floor(cs / every)) + (roll() - 0.5) * 0.1;
        const low = deep * (0.8 + roll() * 0.4);
        props.box([at - 0.025, h - low, z * cs], [at + 0.025, h, (z + 1) * cs], wood[Math.floor(roll() * 3)]);
      }
    }
  }

  for (const f of fixtures) addFixture(chunkAt(f.position.x, f.position.z).props, f, cs, layout.ceilingAt(f.cell.x, f.cell.z));

  // Floor and ceiling: UVs in metres, like the walls
  const w = nx * cs;
  const d = nz * cs;
  const floor = make();
  const floorStyle = style(config.floorColor, 1);
  const deck = (out: GeometryBuffer, x0: number, z0: number, x1: number, z1: number, y = 0) =>
    out.quad([[x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0]], [0, 1, 0], tinted(floorStyle, Math.floor(x0 / cs + 0.01), Math.floor(z0 / cs + 0.01), 1), [x0, -z1, x1, -z1, x1, -z0, x0, -z0]);
  let water: GeometryBuffer | null = null;
  if (layout.water) {
    addPoolSides(layout, layout.water, chunkAt, full);
    // One sheet under everything: the deck hides it wherever it is dry
    water = make();
    layDeck(layout, true, (x0, z0, x1, z1, y) => deck(water!, x0, z0, x1, z1, y - WATER_DROP));
  }
  layDeck(layout, false, (x0, z0, x1, z1, y) => deck(floor, x0, z0, x1, z1, y));
  const spec = config.wallTexture;
  const tile = spec?.type === "surface" ? spec.tileSize / (spec.cells?.[0] ?? 1) : cs / 4;
  const caverns = (layout.relief?.caverns ?? []).map((room, i) => {
    const out = make();
    addCavern(out, layout, room, full, seed ^ (0xcafe + i), tile);
    return out;
  });
  const colors = config.slides?.colors ?? ["#e8b92e", "#e8553f", "#2f78b7"];
  const slides = (layout.slides ?? []).map((slide) => {
    const [shell, flow] = [make(), make()];
    addSlide(shell, flow, layout, slide, colors[slide.color % colors.length]);
    return { shell: shell.build(), flow: flow.build() };
  });
  const ceiling = make();
  const ceilingStyle = style(config.ceilingColor, 1);
  const slab = (x0: number, z0: number, x1: number, z1: number, y: number) =>
    ceiling.quad([[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]], [0, -1, 0], tinted(ceilingStyle, Math.floor(x0 / cs + 0.01), Math.floor(z0 / cs + 0.01), 2), [x0, z0, x1, z0, x1, z1, x0, z1]);
  if (config.sky) {
    // Nothing up there
  } else if (layout.maxHeight === h && !layout.tintAt) slab(0, 0, w, d, h);
  else {
    for (let x = 0; x < nx; x++) {
      for (let z = 0; z < nz; z++) if (!layout.cavernAt(x, z) && !layout.hidden?.(x, z)) slab(x * cs, z * cs, (x + 1) * cs, (z + 1) * cs, layout.ceilingAt(x, z));
    }
  }

  const all = [...chunks.values()];
  return {
    walls: all.filter((c) => !c.walls.empty).map((c) => c.walls.build()),
    props: all.filter((c) => !c.props.empty).map((c) => c.props.build()),
    pictures: pictures.empty ? null : pictures.build(),
    floor: floor.build(),
    ceiling: ceiling.empty ? null : ceiling.build(),
    water: water?.build() ?? null,
    caverns: caverns.map((r) => r.build()),
    slides,
    partitions,
    labels,
  };
}

type ChunkAt = (x: number, z: number) => { walls: GeometryBuffer; props: GeometryBuffer };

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
        const taller = side > 0 ? line : line - 1;
        const ground = axis === "x" ? layout.floorAt(taller, along) : layout.floorAt(along, taller);
        const plane = line * cs;
        const edge = plane + side * HALF_THICKNESS;
        const a = along * cs - HALF_THICKNESS;
        const b = (along + 1) * cs + HALF_THICKNESS;
        const { walls } = axis === "x" ? chunkAt(plane, a + 1) : chunkAt(a + 1, plane);
        walls.wallQuad(axis, edge, side, a, b, Math.max(low, ground), high, st);
        if (low > ground) soffit(walls, axis, Math.min(plane, edge), Math.max(plane, edge), a, b, low, st, [0, -1, 0]);
      }
    }
  }
}

type Normal = [number, number, number];

/** One face of an archway. The first side also brings the way through it. */
function addArch(
  out: GeometryBuffer,
  spot: { axis: "x" | "z"; plane: number; side: 1 | -1; mid: number; from: number; to: number; foot: number; sill: number; top: number },
  st: PropStyle
) {
  const { axis, plane, side, mid, from, to, sill, top } = spot;
  const { radius } = ARCH;
  const spring = sill + ARCH.spring;
  // Below the opening on the lower side of a ledge, it is all wall
  const foot = Math.min(spot.foot, sill);
  if (foot < sill - 1) out.wallQuad(axis, spot.plane + side * HALF_THICKNESS, side, mid - radius, mid + radius, foot, sill, st);
  const other = axis === "x" ? "z" : "x";
  const face = plane + side * HALF_THICKNESS;
  const light: Normal = axis === "x" ? [side, 0, 0] : [0, 0, side];
  const back = plane - side * HALF_THICKNESS;
  const through = side > 0;
  // Down to the water, if there is any
  const base = sill + Math.max(foot - sill, -WATER_DROP);
  out.wallQuad(axis, face, side, from, mid - radius, foot, top, st);
  out.wallQuad(axis, face, side, mid + radius, to, foot, top, st);
  if (through) {
    out.wallQuad(other, mid - radius, 1, back, face, base, spring, st, light);
    out.wallQuad(other, mid + radius, -1, back, face, base, spring, st, light);
  }

  const at = (s: number, y: number, d: number): Normal => (axis === "x" ? [d, y, s] : [s, y, d]);
  // Left to right as seen from this side, so that the front faces out
  const way = (axis === "x" ? side > 0 : side < 0) ? -1 : 1;
  const count = 20;
  for (let i = 0; i < count; i++) {
    const [a, b] = [i, i + 1].map((k) => Math.PI * (1 - k / count));
    const [sa, sb] = [mid + way * radius * Math.cos(a), mid + way * radius * Math.cos(b)];
    const [ya, yb] = [spring + radius * Math.sin(a), spring + radius * Math.sin(b)];
    out.quad([at(sa, ya, face), at(sb, yb, face), at(sb, top, face), at(sa, top, face)], light, st, [sa, ya, sb, yb, sb, top, sa, top]);
    if (!through) continue;
    const m = (a + b) / 2;
    const inward = at(-way * Math.cos(m), -Math.sin(m), 0);
    const [ra, rb] = [radius * a, radius * b];
    out.quad(
      [at(sa, ya, back), at(sb, yb, back), at(sb, yb, face), at(sa, ya, face)], inward, st,
      [0, ra, 0, rb, 2 * HALF_THICKNESS, rb, 2 * HALF_THICKNESS, ra], light
    );
  }
}

/** A square opening into a tunnel, from the outside. */
function addMouth(
  out: GeometryBuffer,
  spot: { axis: "x" | "z"; plane: number; side: 1 | -1; mid: number; from: number; to: number; foot: number; sill: number; top: number },
  st: PropStyle
) {
  const { axis, plane, side, mid, from, to, foot, sill, top } = spot;
  const other = axis === "x" ? "z" : "x";
  const face = plane + side * HALF_THICKNESS;
  const light: Normal = axis === "x" ? [side, 0, 0] : [0, 0, side];
  const [d0, d1] = [Math.min(plane, face), Math.max(plane, face)];
  const [s0, s1, head] = [mid - TUNNEL.half, mid + TUNNEL.half, sill + TUNNEL.height];
  out.wallQuad(axis, face, side, from, s0, foot, top, st);
  out.wallQuad(axis, face, side, s1, to, foot, top, st);
  out.wallQuad(axis, face, side, s0, s1, head, top, st);
  if (foot < sill - 1) out.wallQuad(axis, face, side, s0, s1, foot, sill, st);
  out.wallQuad(other, s0, 1, d0, d1, sill - WATER_DROP, head, st, light);
  out.wallQuad(other, s1, -1, d0, d1, sill - WATER_DROP, head, st, light);
  soffit(out, axis, d0, d1, s0, s1, head, st, light);
}

/** The curved and straight walls of every tunnel. Floors and ceilings are laid with the rest. */
function addTunnels(layout: MazeLayout, chunkAt: ChunkAt, foot: number, st: PropStyle) {
  const { nx, nz, cellSize: cs } = layout;
  for (let x = 0; x < nx; x++) {
    for (let z = 0; z < nz; z++) {
      const code = layout.tunnelAt(x, z);
      if (!code) continue;
      const { walls } = chunkAt((x + 0.5) * cs, (z + 0.5) * cs);
      const [y0, y1] = [layout.floorAt(x, z) + foot, layout.floorAt(x, z) + TUNNEL.height];
      const steps = code < 3 ? 1 : 14;
      for (const side of [-1, 1] as const) {
        const s = side * TUNNEL.half;
        // Tiles keep their size around a bend: whole ones to each side of a cell
        const length = code < 3 ? cs : (Math.PI / 2) * (cs / 2 + s);
        for (let i = 0; i < steps; i++) {
          const [u0, u1] = [(i / steps) * cs, ((i + 1) / steps) * cs];
          const [a, b] = [tunnelPoint(code, cs, u0, s), tunnelPoint(code, cs, u1, s)];
          const m = tunnelPoint(code, cs, (u0 + u1) / 2, s);
          const n: Normal = [-side * m.ax, 0, -side * m.az];
          const strip = (side < 0 ? x : x + 1) * cs;
          const borrow = (u: number, y: number): Normal => [strip, y, z * cs + Math.min(cs - 0.1, Math.max(0.1, u))];
          const inward = (p: typeof a): Normal => [-side * p.ax, 0, -side * p.az];
          let ends = [{ ...a, u: u0, t: (i / steps) * length }, { ...b, u: u1, t: ((i + 1) / steps) * length }];
          // Counter-clockwise from the front, whichever way the tunnel is going
          if ((b.x - a.x) * -n[2] + (b.z - a.z) * n[0] > 0) ends = [ends[1], ends[0]];
          const corners = [[0, y0], [1, y0], [1, y1], [0, y1]].map(([e, y]) => ({ ...ends[e], y }));
          walls.lightPoints = corners.map((c) => borrow(c.u, c.y));
          walls.cornerNormals = corners.map(inward);
          const at = (c: (typeof corners)[number]): Normal => [x * cs + c.x, c.y, z * cs + c.z];
          walls.quad(
            [at(corners[0]), at(corners[1]), at(corners[2]), at(corners[3])], n, st,
            corners.flatMap((c) => [c.t, c.y]), [-side, 0, 0]
          );
          walls.lightPoints = walls.cornerNormals = null;
        }
      }
    }
  }
}

/** The face of every drop, with a dark line of tile along the top of it. */
function addLedges(layout: MazeLayout, chunkAt: ChunkAt, foot: number, st: PropStyle, stripe: PropStyle) {
  const { nx, nz, cellSize: cs } = layout;
  for (const axis of ["x", "z"] as const) {
    const [lines, cells] = axis === "x" ? [nx, nz] : [nz, nx];
    const cell = (l: number, s: number): [number, number] => (axis === "x" ? [l, s] : [s, l]);
    for (let line = 1; line < lines; line++) {
      for (let along = 0; along < cells; along++) {
        const before = layout.floorAt(...cell(line - 1, along));
        const after = layout.floorAt(...cell(line, along));
        if (before === after) continue;
        const kind = layout.segmentAt(axis, line, along)?.kind;
        if (kind === "full" || kind === "door") continue;
        const side = after < before ? 1 : -1;
        const [low, high] = [Math.min(before, after), Math.max(before, after)];
        const below = cell(side > 0 ? line : line - 1, along);
        const top = Math.min(high, layout.ceilingAt(...below));
        const plane = line * cs;
        const face = plane + side * HALF_THICKNESS;
        const open = kind === undefined;
        const reach = open ? HALF_THICKNESS : kind === "arch" ? ARCH.radius - cs / 2 : TUNNEL.half - cs / 2;
        const [a, b] = [along * cs - reach, (along + 1) * cs + reach];
        const { walls } = axis === "x" ? chunkAt(plane + side, a + 1) : chunkAt(a + 1, plane + side);
        if (open) walls.wallQuad(axis, face, side, a, b, low + foot, top, st);
        if (top < high) continue;
        const proud = face + side * 0.004;
        walls.wallQuad(axis, proud, side, a, b, high - 0.15, high, stripe);
        const [x0, x1, z0, z1] = axis === "x"
          ? [Math.min(plane, proud), Math.max(plane, proud), a, b]
          : [a, b, Math.min(plane, proud), Math.max(plane, proud)];
        // The end of the upper floor, lit like the rest of it
        const inland = plane - side * 0.05;
        walls.lightPoints = [[x0, z1], [x1, z1], [x1, z0], [x0, z0]].map(([x, z]) => (axis === "x" ? [inland, high, z] : [x, high, inland]));
        walls.quad([[x0, high, z1], [x1, high, z1], [x1, high, z0], [x0, high, z0]], [0, 1, 0], st, [x0, -z1, x1, -z1, x1, -z0, x0, -z0]);
        walls.lightPoints = null;
      }
    }
  }
}

/**
 * Cover the floor in as few rectangles as a simple greedy pass finds, leaving out
 * the pools. With `sheet` it covers all of it.
 */
function layDeck(layout: MazeLayout, sheet: boolean, add: (x0: number, z0: number, x1: number, z1: number, y: number) => void) {
  const { water } = layout;
  const scale = water && !sheet ? SQUARES : 1;
  const [nx, nz, square] = [layout.nx * scale, layout.nz * scale, layout.cellSize / scale];
  const height = (i: number, j: number) => layout.floorAt(Math.floor(i / scale), Math.floor(j / scale));
  const done = new Uint8Array(nx * nz);
  const cell = (v: number) => Math.floor(v / scale);
  const free = (i: number, j: number) => !done[j * nx + i] && !layout.pit?.(cell(i), cell(j)) && !layout.hidden?.(cell(i), cell(j)) && (scale === 1 || water!.depth[j * nx + i] === 0);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      if (!free(i, j)) continue;
      const y = height(i, j);
      const tint = layout.tintAt?.(cell(i), cell(j));
      const same = (a: number, b: number) => free(a, b) && height(a, b) === y && layout.tintAt?.(cell(a), cell(b)) === tint;
      let i1 = i + 1;
      while (i1 < nx && same(i1, j)) i1++;
      let j1 = j + 1;
      for (; j1 < nz; j1++) {
        let whole = true;
        for (let k = i; k < i1 && whole; k++) whole = same(k, j1);
        if (!whole) break;
      }
      for (let b = j; b < j1; b++) done.fill(1, b * nx + i, b * nx + i1);
      add(i * square, j * square, i1 * square, j1 * square, y);
    }
  }
}

const STEEL: PropStyle = { color: new THREE.Color("#c9d2d4"), roughness: 0.25, metalness: 0.25 };

/** The few centimetres of pool wall above the water, and the ladders over them. */
function addPoolSides(layout: MazeLayout, water: WaterMap, chunkAt: ChunkAt, st: PropStyle) {
  const { nx, nz, square, depth } = water;
  const wet = (i: number, j: number) => i >= 0 && j >= 0 && i < nx && j < nz && depth[j * nx + i] > 0;
  for (const axis of ["x", "z"] as const) {
    const [lines, squares] = axis === "x" ? [nx, nz] : [nz, nx];
    const wetAt = (l: number, s: number) => (axis === "x" ? wet(l, s) : wet(s, l));
    for (let line = 1; line < lines; line++) {
      for (let s = 0; s < squares; s++) {
        const [before, after] = [wetAt(line - 1, s), wetAt(line, s)];
        if (before === after) continue;
        const [plane, a] = [line * square, s * square];
        const { walls } = axis === "x" ? chunkAt(plane, a) : chunkAt(a, plane);
        // Lit by the deck: there is nothing in the bake for a wall this low
        const [l, c] = [Math.floor((after ? line : line - 1) / SQUARES), Math.floor(s / SQUARES)];
        const deck = axis === "x" ? layout.floorAt(l, c) : layout.floorAt(c, l);
        walls.wallQuad(axis, plane, after ? 1 : -1, a, a + square, deck - WATER_DROP, deck, st, [0, 1, 0]);
      }
    }
  }

  for (const { x, z, dx, dz } of water.ladders) {
    const { props } = chunkAt(x, z);
    const deck = layout.floorAt(Math.floor((x + dx * 0.1) / layout.cellSize), Math.floor((z + dz * 0.1) / layout.cellSize));
    for (const s of [-0.28, 0.28]) {
      // Up out of the deck, over the edge and down into the water
      const path = new THREE.CatmullRomCurve3(
        [[-0.42, 0], [-0.42, 0.62], [-0.3, 0.84], [-0.08, 0.88], [0.1, 0.74], [0.14, 0.4], [0.14, -0.5]].map(
          ([out, y]) => new THREE.Vector3(x + dx * out + dz * s, deck + y, z + dz * out + dx * s)
        ),
        false, "catmullrom", 0.4
      );
      props.geometry(new THREE.TubeGeometry(path, 28, 0.021, 8), new THREE.Matrix4(), STEEL, [0, 1, 0]);
    }
  }
}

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

/** Nobody has been along with the shears for a while. */
function hedgeTop(out: GeometryBuffer, axis: "x" | "z", plane: number, from: number, to: number, height: number, s: PropStyle) {
  // Where two of them meet they have to agree, so all of it depends only on the place
  const wild = (a: number, b: number, k: number) =>
    Math.sin(a * 5.1 + b * 3.7 + k) * 0.5 + Math.sin(a * 11.3 - b * 7.9 + k * 2.3) * 0.3 + Math.sin(a * 23.7 + b * 17.1 + k * 3.1) * 0.2;
  const [long, round] = [18, 6];
  const at = (i: number, j: number): [number, number, number] => {
    const [t, a] = [from + ((to - from) * i) / long, (Math.PI * j) / round];
    const over = 0.17 + 0.05 * wild(t, plane, 1 + j * 0.7);
    const d = Math.cos(a) * over;
    const y = height - 0.12 + Math.sin(a) * (0.26 + 0.16 * wild(t, plane + d, 0)) + (j === 0 || j === round ? 0.05 * wild(t, plane, 9 + j) : 0);
    return axis === "x" ? [plane + d, y, t] : [t, y, plane + d];
  };
  const side = axis === "x" ? 1 : -1;
  for (let i = 0; i < long; i++) for (let j = 0; j < round; j++) {
    const c = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)] as [V3, V3, V3, V3];
    if (side > 0) c.reverse();
    const [u, v] = [0, 1, 2].map((k) => [c[1][k] - c[0][k], c[3][k] - c[0][k]]).reduce<[number[], number[]]>((o, [p, q]) => [[...o[0], p], [...o[1], q]], [[], []]);
    const n: V3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const size = Math.hypot(...n) || 1;
    const out1 = Math.cos((Math.PI * (j + 0.5)) / round) > 0 ? 1 : -1;
    const lit: V3 = axis === "x" ? [out1, 0, 0] : [0, 0, out1];
    out.quad(c, [n[0] / size, n[1] / size, n[2] / size], s, c.flatMap((p) => [axis === "x" ? p[2] : p[0], p[1] + (axis === "x" ? p[0] : p[2]) - plane]), lit);
  }
}
