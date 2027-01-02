import * as THREE from "three";
import { type LevelConfig, type TrainConfig, type ElevatorConfig, type LoopConfig } from "../types/LevelConfig";
import { makeSeededRandom } from "../utils/seededRandom";
import { Placement } from "../utils/warp";
import { Builder, glow, mat } from "./furniture";
import { GeometryBuffer } from "./geometryBuffer";
import { type LightmapAtlas } from "./lightmapAtlas";
import { chalkFor, drawName, drawTally, tallySeed } from "./chalk";
import { write } from "./lettering";
import { type MazeLayout } from "./mazeLayout";
import { Sounds, play } from "./sounds";
import { Statues } from "./statues";

/** What a moving part has to draw with. */
export interface Stage {
  layout: MazeLayout;
  atlas: LightmapAtlas;
  /** For anything lit like the rest of the level. */
  material: THREE.Material;
  group: THREE.Group;
  fade: THREE.IUniform<number>;
  own<T extends { dispose(): void }>(thing: T): T;
}

export interface Moment {
  time: number;
  delta: number;
  /** Where the player's eyes are, on the plan. */
  eye: THREE.Vector3;
  /** Which way they are looking. */
  facing: THREE.Vector3;
  headset: boolean;
}

/** Somebody being carried. They can look about, and that's all. */
export interface Held {
  /** Where their eyes are, on the plan and in the world. */
  plan: [number, number];
  world: [number, number];
  /** Which way to look to see what has them, in the world. */
  yaw: number;
  /** Seconds since it picked them up. */
  time: number;
  /** Metres off the ground. */
  lift: number;
}

/** Something in a level that doesn't stay as it was built. */
export interface LivePart {
  /** Is it in the way of somebody going from one place to another? */
  blocks?(x: number, z: number, fromX: number, fromZ: number): boolean;
  /** Puts the player somewhere else, if that's what it does. */
  move?(x: number, z: number): [number, number] | undefined;
  /** Where the player is being held, if something has hold of them. */
  held?(): Held | undefined;
  /**
   * Makes what there is to see of it, and returns what keeps that up to date. A level can be
   * drawn more than once, so what was made belongs to that and not to the part.
   */
  build?(stage: Stage): (now: Moment) => void;
}

const IDENTITY = new Placement(1, 0, 0, 0);
const PLAIN = { plan: (x: number, z: number): [number, number] => [x, z] };

/** A mesh of its own, built around the origin, lit as if it stood at (x, z). */
export function part(stage: Stage, x: number, z: number, build: (b: Builder) => void): THREE.Mesh {
  // Nothing about it is bent until it's put somewhere
  const out = new GeometryBuffer({ ...stage.layout, bend: undefined }, stage.atlas);
  const b = new Builder(0, IDENTITY, PLAIN, out, false, false);
  out.anchor = [x, 0, z];
  build(b);
  const g = stage.own(out.build());
  const count = g.getAttribute("position").count;
  const plan = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) plan.set([x, 1, z], i * 3);
  g.setAttribute("plan", new THREE.BufferAttribute(plan, 3));
  const mesh = new THREE.Mesh(g, stage.material);
  mesh.castShadow = mesh.receiveShadow = true;
  stage.group.add(mesh);
  return mesh;
}

/** Where something standing at a point on the plan, facing `placement`, is in the world. */
export function whereabouts(layout: MazeLayout, x: number, z: number, placement = new Placement(1, 0, x, z)): THREE.Matrix4 {
  const carrier = layout.bend?.carry(x, z) ?? IDENTITY;
  const at = carrier.point(...placement.point(0, 0));
  const right = carrier.direction(...placement.direction(1, 0));
  const out = carrier.direction(...placement.direction(0, 1));
  return new THREE.Matrix4()
    .makeBasis(new THREE.Vector3(right[0], 0, right[1]), new THREE.Vector3(0, 1, 0), new THREE.Vector3(out[0], 0, out[1]))
    .setPosition(at[0], 0, at[1]);
}

/** A flat thing with a picture on it that gets drawn again now and then. */
class Panel {
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private ctx: CanvasRenderingContext2D;
  private texture: THREE.CanvasTexture;
  private shown = "";
  private ink: string;
  private paper: string;
  constructor(stage: Stage, w: number, h: number, paper: string, ink: string, brightness = 1.3) {
    const canvas = document.createElement("canvas");
    canvas.height = 128;
    canvas.width = Math.round((128 * w) / h);
    this.ctx = canvas.getContext("2d")!;
    this.paper = paper;
    this.ink = ink;
    this.texture = stage.own(new THREE.CanvasTexture(canvas));
    this.texture.colorSpace = THREE.SRGBColorSpace;
    const material = stage.own(new THREE.MeshBasicMaterial({ map: this.texture }));
    material.color.setScalar(brightness);
    this.mesh = new THREE.Mesh(stage.own(new THREE.PlaneGeometry(w, h)), material);
    stage.group.add(this.mesh);
  }
  show(text: string) {
    if (text === this.shown) return;
    this.shown = text;
    const { width, height } = this.ctx.canvas;
    write(this.ctx, text, 0, 0, width, height, this.paper, this.ink);
    this.texture.needsUpdate = true;
  }
}

interface GadgetsView {
  drums: Array<{ mesh: THREE.Mesh; at: THREE.Matrix4; speed: number }>;
  displays: Panel[];
  tickets: Panel[];
}

/** What props have in them that goes round, or counts. */
class Gadgets implements LivePart {
  private config: LevelConfig;
  private number: number;
  private sinceCall = 0;
  constructor(config: LevelConfig, seed: number) {
    this.config = config;
    this.number = 31 + (seed % 60);
  }
  build(stage: Stage) {
    const view: GadgetsView = { drums: [], displays: [], tickets: [] };
    const { layout } = stage;
    const drums = layout.props!.pieces.flatMap((p) => p.moving.filter((m) => m.kind === "drum"));
    // Only one of them is turning, wherever it is
    const turning = Math.floor(drums.length * 0.618);
    let seen = 0;
    for (const piece of layout.props!.pieces) {
      const base = whereabouts(layout, piece.x, piece.z, piece.placement);
      for (const { kind, at, size } of piece.moving) {
        const spot = base.clone().multiply(new THREE.Matrix4().makeTranslation(...at));
        if (kind === "drum") {
          const speed = seen++ === turning ? 4.6 : 0;
          const [px, pz] = piece.placement.point(at[0], at[2] + 0.9);
          const mesh = part(stage, px, pz, (b) => {
            b.disc(0, 0, -0.01, 0, size, mat("#2a2d30", 0.4, 0.5), 22);
            for (let i = 0; i < 3; i++) {
              const a = i * 2.09;
              b.tube([[Math.cos(a) * size * 0.95, Math.sin(a) * size * 0.95, 0.006], [Math.cos(a + 0.2) * size * 0.6, Math.sin(a + 0.2) * size * 0.6, 0.012]], 0.012, mat("#8c9092", 0.4, 0.5));
            }
            if (speed) {
              const wash = ["#8a2f2a", "#c8bfa8", "#2f4a6a", "#c8bfa8"];
              wash.forEach((c, i) => b.ball(-0.06 + i * 0.045, -size * 0.52 + (i % 2) * 0.03, 0.004, [0.075, 0.05, 0.02], mat(c, 1), 0.3, i * 0.3));
            }
          });
          mesh.matrixAutoUpdate = false;
          mesh.matrix.copy(spot);
          mesh.castShadow = false;
          view.drums.push({ mesh, at: spot, speed });
        } else {
          const display = kind === "display";
          const panel = display ? new Panel(stage, 1.08, size * 0.88, "#120606", "#ff3a22", 1.7) : new Panel(stage, size, size * 0.62, "#efe9d8", "#26262a", 0.55);
          panel.mesh.matrixAutoUpdate = false;
          panel.mesh.matrix.copy(spot);
          (display ? view.displays : view.tickets).push(panel);
        }
      }
    }
    this.call(view);
    return (now: Moment) => this.update(now, view);
  }
  private call(view: GadgetsView) {
    for (const d of view.displays) d.show(`NOW SERVING\n${String(this.number - 1).padStart(3, "0")}`);
    for (const t of view.tickets) t.show(`YOU ARE\n${String(this.number).padStart(3, "0")}`);
  }
  private update({ time, delta }: Moment, view: GadgetsView) {
    for (const { mesh, at, speed } of view.drums) {
      if (!speed) continue;
      // It rocks as much as it turns
      mesh.matrix.copy(at).multiply(new THREE.Matrix4().makeRotationZ(time * speed + Math.sin(time * 1.9) * 0.35));
      mesh.matrixWorldNeedsUpdate = true;
    }
    if (!view.displays.length) return;
    this.sinceCall += delta;
    if (this.sinceCall < (this.config.queue?.every ?? 40)) return;
    this.sinceCall = 0;
    this.number = this.number > 998 ? 2 : this.number + 1;
    this.call(view);
    play("ding");
  }
}

const CAR = { length: 16, wide: 2.7, high: 2.45, door: 0.72, doorTop: 2.05 };
const PIT = 1.15;
/** Seconds from the start of a round: when it comes in, when it has stopped, and when it goes. */
const RUN = { enters: 5, stops: 13, leaves: 29, gone: 38, slide: 1.3, far: 95 };

interface TrainView {
  cars: THREE.Mesh[];
  leaves: Array<{ mesh: THREE.Mesh; way: number }>;
}

/** Arrives, opens, and doesn't wait long. */
class Train implements LivePart {
  private config: TrainConfig;
  private x0: number;
  private count: number;
  private center: number;
  private announced = -1;
  private time = 0;
  constructor(layout: MazeLayout, config: TrainConfig) {
    this.config = config;
    const { cellSize: cs } = layout;
    this.x0 = config.from * cs + cs / 2 - CAR.length / 4;
    this.count = Math.max(1, Math.floor(((config.to - config.from) * cs) / CAR.length));
    this.center = config.line * cs - 0.14 - CAR.wide / 2;
    for (const door of layout.doors) {
      if (door.axis === "z" && Math.abs(door.position.z - config.line * cs) < 0.01) {
        door.shut = () => !this.open;
        door.reach = 0.9;
      }
    }
  }
  private get phase() {
    return this.time % (this.config.every ?? 60);
  }
  private get open() {
    return this.phase > RUN.stops + RUN.slide && this.phase < RUN.leaves - RUN.slide;
  }
  build(stage: Stage) {
    const view: TrainView = { cars: [], leaves: [] };
    const { cellSize: cs } = stage.layout;
    const { from, to, line, color = "#b8bcb8" } = this.config;
    const [mid, light] = [((from + to) / 2) * cs, line * cs + 2.2];
    const shell = mat(color, 0.35, 0.35);
    const inside = { ...mat("#c9b98e", 0.5), emissive: 0.22 };
    const band = mat("#8a2f2a", 0.5);
    const { length, wide, high, door, doorTop } = CAR;
    const [half, h] = [wide / 2, length - 0.35];
    for (let i = 0; i < this.count; i++) {
      view.cars.push(part(stage, mid, light, (b) => {
        const front = half;
        // Under the floor, the floor, the roof and the far side
        b.box([0, -0.12, -half], [h, 0, half], mat("#3a3c3c", 0.7));
        b.box([0.6, -0.75, -half + 0.3], [h - 0.6, -0.12, half - 0.35], mat("#1c1c1d", 0.8));
        b.box([0, 0.0, -half + 0.06], [h, 0.012, half - 0.06], { ...mat("#6a5a48", 0.6), emissive: 0.12 });
        b.soft([0, high, -half], [h, high + 0.28, half], 0.16, shell);
        b.box([0.05, high - 0.02, -half + 0.06], [h - 0.05, high, half - 0.06], inside);
        for (const z of [-0.45, 0.45]) b.box([0.3, high - 0.05, z - 0.07], [h - 0.3, high - 0.02, z + 0.07], glow("#f4f2e4", 2.4));
        b.box([0, 0, -half], [h, high, -half + 0.06], inside);
        for (let k = 0; k < 6; k++) b.box([0.7 + k * 2.55, 0.95, -half + 0.06], [2.6 + k * 2.55, 1.85, -half + 0.075], mat("#0c0f12", 0.1));
        for (const x of [0, h - 0.06]) b.box([x, 0, -half], [x + 0.06, high, half], shell);
        // The near side: a wall with doorways, and windows between them
        const ways = [length / 4, (length * 3) / 4];
        const edges = [0, ...ways.flatMap((x) => [x - door, x + door]), h];
        for (let k = 0; k < edges.length; k += 2) {
          const [a, c] = [edges[k], edges[k + 1]];
          b.box([a, 0, front - 0.07], [c, 0.95, front], shell);
          b.box([a, 0.62, front], [c, 0.74, front + 0.004], band);
          b.box([a, 1.8, front - 0.07], [c, high, front], shell);
          for (const x of [a, c - 0.12, (a + c) / 2 - 0.05]) b.box([x, 0.95, front - 0.07], [x + 0.12, 1.8, front], shell);
        }
        for (const x of ways) b.box([x - door, doorTop, front - 0.07], [x + door, high, front], shell);
        // Seats along the far side, poles by the doors, straps that all lean the same way
        for (const [a, c] of [[0.5, 6.4], [9.4, 15]]) {
          b.soft([a, 0.4, -half + 0.08], [c, 0.5, -half + 0.55], 0.04, { ...mat("#8a4a2c", 0.9), emissive: 0.16 });
          b.soft([a, 0.5, -half + 0.07], [c, 0.92, -half + 0.16], 0.04, { ...mat("#8a4a2c", 0.9), emissive: 0.16 });
          b.box([a, 0, -half + 0.1], [c, 0.4, -half + 0.45], mat("#4a4a48", 0.5));
        }
        for (const x of [2.6, 5.4, 10.6, 13.4]) b.cylinder(x, 0, high - 0.02, 0.1, 0.017, 0.017, mat("#c8a23a", 0.3, 0.6), 8);
        for (let k = 0; k < 9; k++) b.tube([[1.4 + k * 1.6, high, 0.62], [1.43 + k * 1.6, high - 0.24, 0.62], [1.49 + k * 1.6, high - 0.36, 0.62]], 0.011, mat("#d8d0b8", 0.7), 4);
        ways.forEach((x) => {
          const along = Math.floor((this.x0 + i * length + x) / cs);
          const at = (s: number, y: number) => (x0: number, x1: number, y0: number, y1: number) =>
            b.box([x + door + s + x0, y + y0, front], [x + door + s + x1, y + y1, front + 0.0015], chalkFor(shell));
          drawTally(stage.layout.tally?.("z", line, along) ?? 0, tallySeed("z", line, along), at(0.3, 0.51));
          const from = stage.layout.origin?.("z", line, along);
          if (from) drawName(from, tallySeed("z", line, along), at(0.8, 0.38));
        });
        // Which end is the front depends on where you're standing
        if (i === 0 || i === this.count - 1) {
          const x = i === 0 ? -0.01 : h;
          for (const z of [-0.85, 0.85]) b.box([x, 0.42, z - 0.14], [x + 0.012, 0.6, z + 0.14], glow(i === 0 ? "#fff0cc" : "#ff2a1a", i === 0 ? 7 : 3));
          b.box([x, 1.0, -1.05], [x + 0.012, 1.95, 1.05], mat("#0a0c0e", 0.08));
        }
      }));
      for (const way of [-1, 1]) {
        const mesh = part(stage, mid, light, (b) => {
          for (const x of [length / 4, (length * 3) / 4]) {
            const [a, c] = way < 0 ? [x - door, x - 0.006] : [x + 0.006, x + door];
            b.box([a, 0.01, half - 0.05], [c, 1.0, half - 0.02], shell);
            b.box([a, 1.85, half - 0.05], [c, doorTop, half - 0.02], shell);
            b.box([a, 1.0, half - 0.05], [a + 0.09, 1.85, half - 0.02], shell);
            b.box([c - 0.09, 1.0, half - 0.05], [c, 1.85, half - 0.02], shell);
          }
        });
        view.leaves.push({ mesh, way });
      }
    }
    // What it runs in
    const [t0, t1] = [0, stage.layout.nx * cs];
    const track = part(stage, mid, light, (b) => {
      const [far, near] = [line * cs - cs + 0.1, line * cs - 0.05];
      b.box([t0, -PIT - 0.1, far - 0.1], [t1, -PIT, near], mat("#3a3732", 1));
      b.box([t0, -PIT, near - 0.02], [t1, 0, near + 0.02], mat("#45423c", 1));
      b.box([t0, -PIT, far - 0.12], [t1, 0.02, far - 0.02], mat("#45423c", 1));
      for (const z of [-0.72, 0.72]) b.box([t0, -PIT + 0.1, this.center + z - 0.035], [t1, -PIT + 0.24, this.center + z + 0.035], mat("#8a8078", 0.3, 0.7));
      for (let x = t0; x < t1; x += 0.72) b.box([x, -PIT, this.center - 1.2], [x + 0.24, -PIT + 0.1, this.center + 1.2], mat("#2f2820", 1));
      // The edge, and the line to stand behind
      b.box([t0, 0, near - 0.05], [t1, 0.012, near + 0.42], mat("#b8b4a8", 0.8));
      b.box([t0, 0, near + 0.5], [t1, 0.008, near + 0.72], mat("#d8ae1e", 0.7));
    });
    track.castShadow = false;
    const black = stage.own(new THREE.MeshBasicMaterial({ color: 0x000000, fog: false }));
    for (const [cell, way] of [[from - 2, 1], [to + 2, -1]] as const) {
      const hole = new THREE.Mesh(stage.own(new THREE.PlaneGeometry(cs, 5)), black);
      hole.rotation.y = (way * Math.PI) / 2;
      hole.position.set(cell * cs + way * 0.13, 2.5 - PIT, line * cs - cs / 2);
      stage.group.add(hole);
    }
    this.pose(view);
    return (now: Moment) => this.update(now, view);
  }
  private pose(view: TrainView) {
    const t = this.phase;
    const [inward, outward] = [(t - RUN.enters) / (RUN.stops - RUN.enters), (t - RUN.leaves) / (RUN.gone - RUN.leaves)];
    const away = outward > 0 ? -RUN.far * outward ** 2 : inward < 1 ? RUN.far * Math.max(0, 1 - Math.max(0, inward)) ** 2 : 0;
    const visible = inward > 0 && outward < 1;
    const smooth = (v: number) => THREE.MathUtils.smoothstep(v, 0, 1);
    const ajar = smooth((t - RUN.stops) / RUN.slide) * (1 - smooth((t - RUN.leaves + RUN.slide) / RUN.slide));
    view.cars.forEach((car, i) => {
      car.visible = visible;
      car.position.set(this.x0 + i * CAR.length + away, 0, this.center);
      for (const { mesh, way } of view.leaves.slice(i * 2, i * 2 + 2)) {
        mesh.visible = visible;
        mesh.position.copy(car.position);
        mesh.position.x += way * ajar * (CAR.door - 0.08);
      }
    });
  }
  private update({ time }: Moment, view: TrainView) {
    this.time = time;
    const round = Math.floor(time / (this.config.every ?? 60));
    if (this.announced !== round && this.phase > RUN.enters - 1) {
      this.announced = round;
      play("train");
    }
    this.pose(view);
  }
}

const LIFT = { half: 1.35, deep: 2.75, door: 0.95, top: 2.12, front: 0.12, wait: 4.5, slide: 1.3, ride: 6.2 };

interface ElevatorView {
  leaves: Array<{ mesh: THREE.Mesh; car: number; way: number; at: THREE.Matrix4 }>;
  panels: Panel[];
}

/** One car, in as many places as there are floors. */
class Elevator implements LivePart {
  private cars: Array<[number, number]>;
  private names: string[];
  private here = -1;
  private next = -1;
  private open = 1;
  private state: "open" | "closing" | "riding" | "opening" = "open";
  private clock = 0;
  private inside = false;
  private cs: number;
  constructor(layout: MazeLayout, config: ElevatorConfig) {
    this.cs = layout.cellSize;
    this.cars = config.cars;
    this.names = config.names ?? config.cars.map((_, i) => String(i + 1));
  }
  /** Position in a car's own terms: across, and in from its doors. */
  private within(car: number, x: number, z: number): [number, number] {
    const [cx, cz] = this.cars[car];
    return [x - (cx + 0.5) * this.cs, z - cz * this.cs];
  }
  blocks(x: number, z: number, fromX: number, fromZ: number) {
    return this.cars.some((_, i) => {
      const [[a, d], [fa, fd]] = [this.within(i, x, z), this.within(i, fromX, fromZ)];
      if (Math.abs(a) > this.cs / 2 || d < -0.45 || d > this.cs) return false;
      const shut = i !== this.here || this.open < 0.75;
      const side = (p: number, q: number) => (shut ? Infinity : Math.abs(p) + 0.28 - LIFT.door) > 0 && Math.abs(q) < 0.42;
      if (side(a, d) && !(side(fa, fd) && Math.abs(d) > Math.abs(fd))) return true;
      const room = (p: number, q: number) => (q > 0 ? Math.max(Math.abs(p) + 0.3 - LIFT.half, q + 0.3 - LIFT.deep) : 0);
      return room(a, d) > 0 && room(a, d) > room(fa, fd);
    });
  }
  move(x: number, z: number): [number, number] | undefined {
    if (this.here < 0) {
      const far = this.cars.map((_, i) => Math.hypot(...this.within(i, x, z)));
      this.here = far.indexOf(Math.min(...far));
    }
    const [a, d] = this.within(this.here, x, z);
    this.inside = Math.abs(a) < LIFT.half && d > 0.42 && d < LIFT.deep;
    if (this.next < 0) return;
    const [from, to] = [this.cars[this.here], this.cars[this.next]];
    this.here = this.next;
    this.next = -1;
    return [x + (to[0] - from[0]) * this.cs, z + (to[1] - from[1]) * this.cs];
  }
  build(stage: Stage) {
    const view: ElevatorView = { leaves: [], panels: [] };
    const steel = mat("#8f9290", 0.3, 0.5);
    const panel = mat("#6a4a32", 0.4);
    const { half, deep, door, top, front } = LIFT;
    const high = stage.layout.wallHeight;
    // Lit the same everywhere, or going from one to the next would show
    const lit = (this.cars[0][0] + 0.5) * this.cs;
    const from = this.cars[0][1] * this.cs - 2;
    this.cars.forEach(([cx, cz], i) => {
      const [x, z] = [(cx + 0.5) * this.cs, cz * this.cs];
      const at = whereabouts(stage.layout, x, z);
      const add = (build: (b: Builder) => void) => {
        const mesh = part(stage, lit, from, build);
        mesh.matrixAutoUpdate = false;
        mesh.matrix.copy(at);
        return mesh;
      };
      add((b) => {
        for (const side of [-1, 1]) {
          const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, s: typeof steel) =>
            b.box([Math.min(side * x0, side * x1), y0, z0], [Math.max(side * x0, side * x1), y1, z1], s);
          box(door, this.cs / 2 - 0.09, 0, high, -front, front, steel);
          box(half, half + 0.04, 0, high, 0, deep, { ...mat("#7a5a40", 0.5), emissive: 0.25 });
          for (let k = 0; k < 3; k++) box(half - 0.025, half, 0.12, 2.3, 0.2 + k * 0.86, 0.96 + k * 0.86, { ...panel, emissive: 0.4 });
          b.tube([[side * (half - 0.09), 0.95, 0.3], [side * (half - 0.09), 0.95, deep - 0.2]], 0.02, mat("#b8923f", 0.3, 0.8), 8);
        }
        b.box([-door, top, -front], [door, high, front], steel);
        b.box([-half, 0, deep], [half, high, deep + 0.04], { ...mat("#7a5a40", 0.5), emissive: 0.25 });
        for (let k = 0; k < 3; k++) b.box([-half + 0.06 + k * 0.86, 0.12, deep - 0.025], [-half + 0.84 + k * 0.86, 2.3, deep], { ...panel, emissive: 0.4 });
        b.tube([[-half + 0.2, 0.95, deep - 0.09], [half - 0.2, 0.95, deep - 0.09]], 0.02, mat("#b8923f", 0.3, 0.8), 8);
        b.box([-half, 0, -front], [half, 0.015, deep], { ...mat("#3a2a2c", 1), emissive: 0.15 });
        b.box([-half, 2.42, front], [half, 2.46, deep], { ...mat("#c8c2b0", 0.6), emissive: 0.3 });
        b.box([-0.55, 2.4, 0.7], [0.55, 2.42, 2.1], glow("#ffe9c4", 2.6));
        // Buttons. Most of them have been worn blank.
        b.box([door + 0.08, 0.95, front], [door + 0.32, 1.5, front + 0.012], mat("#b8923f", 0.35, 0.7));
        for (let k = 0; k < 10; k++) b.disc(door + 0.15 + (k % 2) * 0.1, 1.03 + Math.floor(k / 2) * 0.095, front + 0.012, front + 0.024, 0.027, k === 7 ? glow("#ffb048", 2) : mat("#e0d8c4", 0.4), 12);
      });
      for (const way of [-1, 1]) {
        const mesh = add((b) => {
          b.box([way < 0 ? -door : 0.004, 0.01, -0.03], [way < 0 ? -0.004 : door, top, 0.03], mat("#a0a3a0", 0.28, 0.5));
          b.box([way < 0 ? -0.05 : 0.02, 0.01, 0.03], [way < 0 ? -0.02 : 0.05, top, 0.034], mat("#5c5f5e", 0.4));
        });
        view.leaves.push({ mesh, car: i, way, at });
      }
      const sign = new Panel(stage, 0.62, 0.2, "#140a04", "#ff9a3a", 1.5);
      sign.mesh.matrixAutoUpdate = false;
      sign.mesh.matrix.copy(at).multiply(new THREE.Matrix4().makeTranslation(0, 2.27, front + 0.012));
      view.panels.push(sign);
      const outside = new Panel(stage, 0.62, 0.2, "#140a04", "#ff9a3a", 1.5);
      outside.mesh.matrixAutoUpdate = false;
      outside.mesh.matrix.copy(at).multiply(new THREE.Matrix4().makeRotationY(Math.PI).setPosition(0, 2.33, -front - 0.012));
      view.panels.push(outside);
    });
    return (now: Moment) => this.update(now, view);
  }
  private update({ delta }: Moment, view: ElevatorView) {
    this.clock += delta;
    const go = (state: typeof this.state) => {
      this.state = state;
      this.clock = 0;
    };
    if (this.state === "open") {
      this.open = 1;
      if (!this.inside) this.clock = Math.min(this.clock, LIFT.wait - 1.6);
      else if (this.clock > LIFT.wait) go("closing");
    } else if (this.state === "closing") {
      this.open = 1 - this.clock / LIFT.slide;
      // Nobody gets shut out of it, or in half of it
      if (!this.inside) go("opening");
      else if (this.open <= 0) {
        go("riding");
        play("lift");
      }
    } else if (this.state === "riding") {
      this.open = 0;
      if (this.clock > LIFT.ride) {
        // Never where you were
        this.next = (this.here + 1 + Math.floor(Math.random() * (this.cars.length - 1))) % this.cars.length;
        go("opening");
        play("ding");
      }
    } else {
      this.open = Math.min(1, Math.max(this.open, this.clock / LIFT.slide));
      if (this.open >= 1 && this.clock > LIFT.slide) go("open");
    }
    this.open = THREE.MathUtils.clamp(this.open, 0, 1);
    for (const { mesh, car, way, at } of view.leaves) {
      const open = car === (this.next >= 0 ? this.next : this.here) ? this.open : 0;
      mesh.matrix.copy(at).multiply(new THREE.Matrix4().makeTranslation(way * THREE.MathUtils.smoothstep(open, 0, 1) * (LIFT.door - 0.06), 0, 0));
      mesh.matrixWorldNeedsUpdate = true;
    }
    const riding = this.state === "riding";
    view.panels.forEach((p, i) => {
      const own = this.names[i >> 1];
      p.show(i % 2 ? own : riding ? this.names[Math.floor(this.clock * 2.3) % this.names.length] : own);
    });
  }
}

/** Cells of a 9 by 9 block where the way out of one room turns into the way into another. */
const TURNS = [
  { at: [5, 2], by: [-1, 5] }, { at: [3, 7], by: [1, -5] },
  { at: [6, 5], by: [-5, -1] }, { at: [1, 3], by: [5, 1] },
] as const;

class Loop implements LivePart {
  private config: LoopConfig;
  private cs: number;
  private last = -1;
  private turns = 0;
  private settled = true;
  constructor(layout: MazeLayout, config: LoopConfig) {
    this.config = config;
    this.cs = layout.cellSize;
  }
  move(x: number, z: number): [number, number] | undefined {
    const { wrap, rooms, out = [], after = 5 } = this.config;
    const { cs } = this;
    if (wrap) {
      const length = (wrap.to - wrap.from) * cs;
      if (z > wrap.to * cs) return [x, z - length];
      if (z < wrap.from * cs) return [x, z + length];
      return;
    }
    if (!rooms) return;
    const [i, j] = [Math.floor(x / cs), Math.floor(z / cs)];
    const here = rooms.findIndex(([a, b]) => i >= a && j >= b && i < a + 9 && j < b + 9);
    if (here < 0) return;
    const [a, b] = rooms[here];
    const [li, lj] = [i - a, j - b];
    // Once they've been in the room, turning round leads somewhere else
    if (li >= 3 && li <= 5 && lj >= 3 && lj <= 5 && !this.settled) this.settled = true;
    const turn = TURNS.find(({ at }) => at[0] === li && at[1] === lj);
    if (!turn) return;
    let next = this.last;
    if (this.settled || next < 0) {
      this.turns++;
      const choices = rooms.map((_, k) => k).filter((k) => k !== here && k !== this.last && !out.includes(k));
      next = this.turns > after && out.length && Math.random() < 0.4
        ? out[Math.floor(Math.random() * out.length)]
        : choices[Math.floor(Math.random() * choices.length)];
      if (next === here) next = choices[0];
    }
    this.last = here;
    this.settled = false;
    return [x + (rooms[next][0] - a + turn.by[0]) * cs, z + (rooms[next][1] - b + turn.by[1]) * cs];
  }
}

const STRIDE = 0.66;
const TRAIL = 520;
const AHEAD = 150;

interface FootprintsView {
  mesh: THREE.InstancedMesh;
}

/** Yours, behind you. And some more, which are also yours. */
class Footprints implements LivePart {
  private layout: MazeLayout;
  private last: [number, number] | null = null;
  private count = 0;
  private path: Array<[number, number]> = [];
  private random: () => number;
  constructor(layout: MazeLayout, seed: number) {
    this.layout = layout;
    this.random = makeSeededRandom(seed);
  }
  build(stage: Stage) {
    const view: FootprintsView = { mesh: undefined! };
    const material = stage.own(new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      blending: THREE.CustomBlending, blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcColorFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
      vertexShader: /* glsl */ `
        varying vec2 vAt; varying float vFar;
        void main() {
          vAt = uv * 2.0 - 1.0;
          vec4 eye = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
          vFar = -eye.z;
          gl_Position = projectionMatrix * eye;
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vAt; varying float vFar;
        float blob(vec2 c, vec2 r) { return 1.0 - smoothstep(0.72, 1.05, length((vAt - c) / r)); }
        void main() {
          float sole = max(blob(vec2(0.04, 0.36), vec2(0.66, 0.56)), max(blob(vec2(-0.02, -0.62), vec2(0.5, 0.33)), blob(vec2(0.06, -0.2), vec2(0.4, 0.4))));
          float tread = 0.85 + 0.15 * step(0.0, sin(vAt.y * 32.0));
          // Darker on the side away from the light, for some depth
          float depth = sole * tread * (0.8 + 0.2 * vAt.x);
          gl_FragColor = vec4(mix(vec3(1.0), vec3(0.36, 0.45, 0.6), depth * smoothstep(34.0, 16.0, vFar)), 1.0);
        }`,
    }));
    const plane = stage.own(new THREE.PlaneGeometry(0.16, 0.34).rotateX(-Math.PI / 2));
    view.mesh = new THREE.InstancedMesh(plane, material, TRAIL + AHEAD);
    view.mesh.frustumCulled = false;
    view.mesh.renderOrder = 2;
    const gone = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < TRAIL + AHEAD; i++) view.mesh.setMatrixAt(i, gone);
    stage.group.add(view.mesh);
    return (now: Moment) => this.update(now, view);
  }
  private print(view: FootprintsView, slot: number, x: number, z: number, dx: number, dz: number, foot: number) {
    const long = Math.hypot(dx, dz) || 1;
    const [ux, uz] = [dx / long, dz / long];
    const [px, pz] = [x - uz * foot * 0.11, z + ux * foot * 0.11];
    const { bend } = this.layout;
    const [wx, wz] = bend?.point(px, pz) ?? [px, pz];
    const facing = Math.atan2(-ux, -uz) - foot * 0.12;
    const m = new THREE.Matrix4().makeRotationY(bend?.yaw(px, pz, facing) ?? facing);
    if (foot < 0) m.multiply(new THREE.Matrix4().makeScale(-1, 1, 1));
    view.mesh.setMatrixAt(slot, m.setPosition(wx, 0.012 + (slot % 5) * 0.0006, wz));
    view.mesh.instanceMatrix.needsUpdate = true;
  }
  /** Cell by cell to a door a good way off, starting a little ahead of the player. */
  private route(x: number, z: number, facing: THREE.Vector3): Array<[number, number]> {
    const { nx, nz, cellSize: cs, doors } = this.layout;
    const from = Math.floor(x / cs) * nz + Math.floor(z / cs);
    const back = new Int32Array(nx * nz).fill(-1);
    back[from] = from;
    const order = [from];
    for (let k = 0; k < order.length; k++) {
      const [i, j] = [Math.floor(order[k] / nz), order[k] % nz];
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const [a, b] = [i + di, j + dj];
        if (a < 0 || b < 0 || a >= nx || b >= nz || back[a * nz + b] >= 0) continue;
        if (di ? this.layout.segmentAt("x", Math.max(i, a), j) : this.layout.segmentAt("z", Math.max(j, b), i)) continue;
        back[a * nz + b] = order[k];
        order.push(a * nz + b);
      }
    }
    const steps = (k: number) => {
      let n = 0;
      for (; k !== from; k = back[k]) n++;
      return n;
    };
    const ends = doors.flatMap(({ axis, position: p }) => {
      const cells = [-0.5, 0.5].map((s) => {
        const [i, j] = axis === "x" ? [p.x / cs + s, p.z / cs] : [p.x / cs, p.z / cs + s];
        return i >= 0 && j >= 0 && i < nx && j < nz ? Math.floor(i) * nz + Math.floor(j) : -1;
      }).filter((k) => k >= 0 && back[k] >= 0);
      return cells.map((k) => {
        // Where it is after three cells says which way it sets off
        const n = steps(k);
        let near = k;
        for (let i = n; i > 3; i--) near = back[near];
        const [dx, dz] = [(Math.floor(near / nz) + 0.5) * cs - x, ((near % nz) + 0.5) * cs - z];
        return { k, n, p, seen: (dx * facing.x + dz * facing.z) / (Math.hypot(dx, dz) || 1) };
      });
    }).filter((e) => e.n > 5 && e.n < 16);
    // Somewhere it will be noticed
    ends.sort((a, b) => b.seen - a.seen);
    const end = ends[Math.floor(this.random() * Math.min(4, ends.length))];
    if (!end) return [];
    const cells: Array<[number, number]> = [[end.p.x, end.p.z]];
    for (let k = end.k; k !== from; k = back[k]) {
      cells.unshift([(Math.floor(k / nz) + 0.5 + (this.random() - 0.5) * 0.36) * cs, ((k % nz) + 0.5 + (this.random() - 0.5) * 0.36) * cs]);
    }
    return cells;
  }
  private update({ eye, facing }: Moment, view: FootprintsView) {
    const [x, z] = [eye.x, eye.z];
    this.last ??= [x, z];
    const [dx, dz] = [x - this.last[0], z - this.last[1]];
    const far = Math.hypot(dx, dz);
    if (far > 6) this.last = [x, z];
    else if (far > STRIDE) {
      this.print(view, this.count % TRAIL, x, z, dx, dz, this.count % 2 ? 1 : -1);
      this.count++;
      this.last = [x, z];
    }
    const lost = !this.path.some(([a, b]) => Math.hypot(a - x, b - z) < 10);
    if (!lost) return;
    this.path = this.route(x, z, facing);
    if (this.path.length < 3) return;
    const curve = new THREE.CatmullRomCurve3(this.path.map(([a, b]) => new THREE.Vector3(a, 0, b)), false, "centripetal");
    const total = Math.min(AHEAD, Math.floor(curve.getLength() / STRIDE));
    const gone = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < AHEAD; i++) {
      if (i >= total) view.mesh.setMatrixAt(TRAIL + i, gone);
      else {
        const t = i / total;
        const [p, d] = [curve.getPointAt(t), curve.getTangentAt(t)];
        this.print(view, TRAIL + i, p.x, p.z, d.x, d.z, i % 2 ? 1 : -1);
      }
    }
  }
}

interface SnowfallView {
  points: THREE.Points;
}

/** Coming down all round, and never on the lens. */
class Snowfall implements LivePart {
  private amount: number;
  constructor(amount: number) {
    this.amount = amount;
  }
  build(stage: Stage) {
    const view: SnowfallView = { points: undefined! };
    const count = Math.round(2600 * this.amount);
    const seeds = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) seeds.set([(0.5 + i * 0.8191725134) % 1, (0.5 + i * 0.6710436067) % 1, (0.5 + i * 0.5497004779) % 1], i * 3);
    const g = stage.own(new THREE.BufferGeometry());
    g.setAttribute("position", new THREE.BufferAttribute(seeds, 3));
    const material = stage.own(new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { uTime: { value: 0 }, uPixels: { value: 800 }, uFade: stage.fade },
      vertexShader: /* glsl */ `
        uniform float uTime, uPixels;
        varying float vSee;
        void main() {
          vec3 box = vec3(22.0, 9.0, 22.0);
          vec3 p = position * box;
          float own = fract(position.x * 91.7 + position.z * 37.3);
          p.y -= uTime * (0.55 + own * 0.5);
          p.x += sin(uTime * (0.5 + own) + own * 40.0) * 0.35 + uTime * 0.18;
          p.z += cos(uTime * (0.4 + own * 0.7) + own * 70.0) * 0.35;
          p = mod(p - cameraPosition, box) - box * 0.5 + cameraPosition;
          vec4 eye = viewMatrix * vec4(p, 1.0);
          float far = length(eye.xyz);
          vSee = smoothstep(0.5, 1.6, far) * smoothstep(11.0, 6.0, far) * step(0.0, p.y);
          gl_Position = projectionMatrix * eye;
          gl_PointSize = clamp((0.008 + own * 0.011) * uPixels / gl_Position.w, 1.0, 9.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uFade;
        varying float vSee;
        void main() {
          float a = smoothstep(0.5, 0.15, length(gl_PointCoord - 0.5));
          gl_FragColor = vec4(vec3(0.72, 0.79, 0.9) * uFade, a * vSee * 0.75);
        }`,
    }));
    view.points = new THREE.Points(g, material);
    view.points.frustumCulled = false;
    view.points.renderOrder = 5;
    view.points.onBeforeRender = (gl, _scene, camera) => {
      material.uniforms.uPixels.value = (gl.getDrawingBufferSize(new THREE.Vector2()).y * (camera as THREE.PerspectiveCamera).projectionMatrix.elements[5]) / 2;
    };
    stage.group.add(view.points);
    return (now: Moment) => this.update(now, view);
  }
  private update({ time }: Moment, view: SnowfallView) {
    (view.points.material as THREE.ShaderMaterial).uniforms.uTime.value = time;
  }
}

const PANES = /* glsl */ `
  uniform float uTime, uFade;
  varying vec2 vAt; varying vec3 vWorld;
  float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  float soft(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }
`;

interface PanesView {
  materials: THREE.ShaderMaterial[];
  lamp: THREE.PointLight | null;
}

/** Windows with something going past, and glass blocks with something behind. */
class Panes implements LivePart {
  private config: LevelConfig;
  private seed: number;
  private layout: MazeLayout;
  constructor(layout: MazeLayout, config: LevelConfig, seed: number) {
    this.layout = layout;
    this.config = config;
    this.seed = seed;
  }
  build(stage: Stage) {
    const view: PanesView = { materials: [], lamp: null };
    const { layout, config } = this;
    const { cellSize: cs } = layout;
    const random = makeSeededRandom(this.seed);
    const taken = (x: number, z: number) => layout.props?.pieces.some((p) => Math.hypot(p.x - x, p.z - z) < 1.5) ?? false;
    for (const [chance, kind] of [[config.trainWindows ?? 0, "window"], [config.glassBlocks ?? 0, "blocks"]] as const) {
      if (!chance) continue;
      const [glass, frame] = [new GeometryBuffer(layout, stage.atlas), new GeometryBuffer(layout, stage.atlas)];
      for (const s of layout.segments) {
        if (s.kind !== "full") continue;
        for (const side of [-1, 1] as const) {
          const cell = side < 0 ? s.line - 1 : s.line;
          const [i, j] = s.axis === "x" ? [cell, s.along] : [s.along, cell];
          if (i < 0 || j < 0 || i >= layout.nx || j >= layout.nz || layout.hidden?.(i, j)) continue;
          // All the windows are on one side of a train
          if (kind === "window" ? s.axis !== "x" || side > 0 : false) continue;
          const [across, mid] = [s.line * cs + side * 0.1, (s.along + 0.5) * cs];
          const [px, pz] = s.axis === "x" ? [across, mid] : [mid, across];
          const key = `${s.axis},${s.line},${s.along},${side}`;
          if (random() >= chance || layout.props?.faces.has(key) || layout.fronts?.has(key) || taken(px, pz)) continue;
          const angle = s.axis === "x" ? (side > 0 ? -Math.PI / 2 : Math.PI / 2) : side > 0 ? 0 : Math.PI;
          const place = new Placement(Math.cos(angle), Math.sin(angle), px, pz);
          const [w, y0, y1] = kind === "window" ? [1.25, 0.95, 1.95] : [1.1 + Math.floor(random() * 3) * 0.2, 1.25, 2.25];
          for (const out of [glass, frame]) {
            out.placement = place;
            out.rigid = [px, pz];
          }
          const z = 0.075;
          glass.quad([[-w, y0, z], [w, y0, z], [w, y1, z], [-w, y1, z]], [0, 0, 1], mat("#ffffff", 1), [-w, y0, w, y0, w, y1, -w, y1]);
          const b = new Builder(0, place, PLAIN, frame, false, false);
          b.litFrom(0, 1);
          const trim = kind === "window" ? mat("#8a6a3f", 0.35, 0.6) : mat("#c8ccc8", 0.7);
          const t = kind === "window" ? 0.05 : 0.035;
          b.box([-w - t, y0 - t, -0.06], [w + t, y0, 0.1], trim);
          b.box([-w - t, y1, -0.06], [w + t, y1 + t, 0.1], trim);
          for (const x of [-w - t, w]) b.box([x, y0, -0.06], [x + t, y1, 0.1], trim);
          if (kind === "window") {
            b.box([-0.02, y0, 0.06], [0.02, y1, 0.09], trim);
            // Curtains, tied back by somebody
            for (const x of [-w, w]) for (let k = 0; k < 4; k++) b.tube([[x - Math.sign(x) * k * 0.07, y1 + 0.1, 0.13], [x - Math.sign(x) * k * 0.05, 1.45, 0.14], [x - Math.sign(x) * k * 0.03, 1.2, 0.13], [x - Math.sign(x) * k * 0.06, y0 - 0.12, 0.13]], 0.038, mat("#5a2a2a", 1), 6);
            b.box([-w, 0.8, -0.06], [w, 0.84, 0.2], mat("#5a3a24", 0.4));
          }
        }
      }
      if (glass.empty) continue;
      const material = stage.own(new THREE.ShaderMaterial({
        uniforms: { uTime: { value: 0 }, uFade: stage.fade },
        vertexShader: /* glsl */ `varying vec2 vAt; varying vec3 vWorld;
          void main() { vAt = uv; vWorld = position; gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0); }`,
        fragmentShader: PANES + (kind === "window" ? /* glsl */ `
          void main() {
            // Look through the glass, not at it: far things slide less
            vec3 ray = normalize(vWorld - cameraPosition);
            float lean = ray.z / max(abs(ray.x), 0.15);
            vec3 c = vec3(0.003, 0.004, 0.008);
            c += vec3(0.008, 0.009, 0.015) * smoothstep(1.3, 1.9, vAt.y);
            float hills = 1.32 + 0.16 * soft(vec2((vWorld.z + lean * 60.0) * 0.03 + uTime * 0.22, 1.0));
            c *= vAt.y < hills ? 0.45 : 1.0;
            for (int i = 0; i < 3; i++) {
              float k = float(i), depth = 7.0 + k * 13.0;
              float s = (vWorld.z + lean * depth) / (6.0 + k * 7.0) + uTime * (3.0 - k * 0.95) * 0.9;
              float id = floor(s), f = fract(s) - 0.5;
              float on = step(0.66, hash(vec2(id, k)));
              float y = 1.32 + 0.42 * hash(vec2(id, k + 7.0)) - k * 0.03;
              float streak = exp(-pow(f * (8.0 + k * 12.0), 2.0)) * exp(-pow((vAt.y - y) * (38.0 + k * 30.0), 2.0));
              c += on * streak * mix(vec3(1.0, 0.62, 0.25), vec3(0.75, 0.85, 1.0), hash(vec2(id, 3.0))) * (2.4 - k * 0.6);
            }
            // The corridor, looking back at itself
            c += vec3(0.012, 0.007, 0.004) * (0.4 + 0.6 * smoothstep(1.0, 1.9, vAt.y));
            gl_FragColor = vec4(c * uFade, 1.0);
          }` : /* glsl */ `
          void main() {
            vec2 g = vAt / 0.2, f = fract(g), id = floor(g);
            vec2 e = min(f, 1.0 - f);
            float block = smoothstep(0.03, 0.10, min(e.x, e.y));
            // Each block bends what's behind it its own way
            vec2 p = vAt + (f - 0.5) * 0.5 + hash(id) * 0.4;
            float a = soft(p * 5.0 + vec2(uTime * 0.55, uTime * 0.32)), b = soft(p * 6.5 - vec2(uTime * 0.42, -uTime * 0.5));
            float web = pow(1.0 - abs(a - b), 9.0);
            vec3 c = mix(vec3(0.05, 0.34, 0.40), vec3(0.42, 0.95, 0.98), web) * (0.75 + 0.35 * hash(id + 3.0));
            // Now and then somebody goes by
            float who = smoothstep(0.7, 0.1, abs(vAt.x + 3.0 - mod(uTime * 0.9 + floor(vWorld.x + vWorld.z), 23.0)));
            c *= (1.0 - 0.55 * who) * mix(0.30, 1.0, block);
            gl_FragColor = vec4(c * uFade * 1.15, 1.0);
          }`),
      }));
      view.materials.push(material);
      const panes = new THREE.Mesh(stage.own(glass.build()), material);
      const frames = new THREE.Mesh(stage.own(frame.build()), stage.material);
      frames.castShadow = frames.receiveShadow = true;
      stage.group.add(panes, frames);
    }
    if (config.trainWindows) {
      view.lamp = new THREE.PointLight("#ffc890", 0, 13, 1.6);
      stage.group.add(view.lamp);
    }
    return (now: Moment) => this.update(now, view);
  }
  private update({ time, eye }: Moment, view: PanesView) {
    for (const m of view.materials) m.uniforms.uTime.value = time;
    if (!view.lamp) return;
    // Every so often, something bright and close goes by outside
    const run = (time % 9.5) / 1.6;
    const z = eye.z + 26 - run * 52;
    const x = (Math.floor(eye.x / this.layout.cellSize) + 0.93) * this.layout.cellSize;
    const [wx, wz] = this.layout.bend?.point(x, z) ?? [x, z];
    view.lamp.position.set(wx, 1.6, wz);
    view.lamp.intensity = run < 1 ? 34 * Math.sin(run * Math.PI) : 0;
  }
}

export class Live {
  private parts: LivePart[];
  constructor(parts: LivePart[]) {
    this.parts = parts;
  }
  blocks(x: number, z: number, fromX: number, fromZ: number): boolean {
    return this.parts.some((p) => p.blocks?.(x, z, fromX, fromZ));
  }
  move(x: number, z: number): [number, number] | undefined {
    for (const p of this.parts) {
      const to = p.move?.(x, z);
      if (to) return to;
    }
  }
  held(): Held | undefined {
    for (const p of this.parts) {
      const held = p.held?.();
      if (held) return held;
    }
  }
  build(stage: Stage): (now: Moment) => void {
    const views = this.parts.flatMap((p) => p.build?.(stage) ?? []);
    return (now) => views.forEach((update) => update(now));
  }
}

export function makeLive(layout: MazeLayout, config: LevelConfig, seed: number): Live | undefined {
  const parts: LivePart[] = [];
  if (layout.props?.pieces.some((p) => p.moving.length)) parts.push(new Gadgets(config, seed));
  if (config.train) parts.push(new Train(layout, config.train));
  if (config.elevator) parts.push(new Elevator(layout, config.elevator));
  if (config.loop) parts.push(new Loop(layout, config.loop));
  if (config.snow?.footprints) parts.push(new Footprints(layout, seed ^ 0xf007));
  if (config.snow) parts.push(new Snowfall(config.snow.amount ?? 1));
  if (config.trainWindows || config.glassBlocks) parts.push(new Panes(layout, config, seed ^ 0x91a5));
  if (config.sinister?.statues) parts.push(new Statues(layout, config.sinister.statues, config.bell, seed ^ 0x57a7));
  if (config.sounds?.length) {
    const sounds = new Sounds(config.sounds);
    parts.push({ build: () => ({ time }) => sounds.update(time) });
  }
  return parts.length ? new Live(parts) : undefined;
}
