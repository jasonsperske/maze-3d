import * as THREE from "three";
import { type BellConfig, type SinisterConfig } from "../types/LevelConfig";
import { makeSeededRandom } from "../utils/seededRandom";
import { BLUR, Twitch } from "../utils/twitch";
import { Placement } from "../utils/warp";
import { isOut } from "./bell";
import { seeThrough } from "./mazeMaterial";
import { flashlightUniforms } from "./flashlightState";
import { mat, type Builder } from "./furniture";
import { part, whereabouts, type Held, type LivePart, type Moment, type Stage } from "./live";
import { type MazeLayout } from "./mazeLayout";
import { play } from "./sounds";

/** How much room one of them needs on each side. */
const GIRTH = 0.45;
const ARMS_LENGTH = 0.85;
/** Wider than any screen, so that nobody sees one move out of the corner of their eye. */
const IN_VIEW = Math.cos((65 * Math.PI) / 180);
/** Near enough to have been noticed. */
const NOTICED = 25;
const BEAM = 16;
/** Metres on foot before one gives up, and between the sounds it makes. */
const LOST = 70;
const STEP = 1.3;
const HEARD = 16;
/** Held up at arm's length, a little off the ground. Metres, and metres a second. */
const HOLD = { ahead: 0.62, lift: 0.12, speed: 4 };
/** Seconds to be picked up in, to be put down in, and before any of them move again. */
const CARRY = { up: 0.5, down: 0.45, mercy: 6 };
/** How many metres they're carried, on foot. */
const TAKEN: [number, number] = [18, 28];
const WAYS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

interface Statue {
  x: number;
  z: number;
  /** Which way it faces on the plan. */
  dx: number;
  dz: number;
  awake: boolean;
  stepped: number;
}

/** One of them, with the player. */
interface Carrying {
  by: Statue;
  path: Array<[number, number]>;
  /** Metres along it, and how long it is. */
  gone: number;
  length: number;
  time: number;
  down: number;
  /** Where the player was, in the world. */
  from: [number, number];
  twitch: Twitch;
  /** How far in front of it they are at the moment. */
  ahead: number;
  stride: number;
}

type StatuesConfig = NonNullable<SinisterConfig["statues"]>;

/** They were always there. They weren't always there. */
export class Statues implements LivePart {
  readonly all: Statue[] = [];
  private layout: MazeLayout;
  private config: StatuesConfig;
  private bell?: BellConfig;
  private random: () => number;
  // The floor in squares a metre across, and how far each is from the player on foot
  private wide: number;
  private deep: number;
  private free: Uint8Array;
  /** Free, and nowhere near a wall. */
  private roomy: Uint8Array;
  private steps: Int32Array;
  private queue: Int32Array;
  /** Walls on the west and north sides of each cell, and a row past the end of each. */
  private west: Uint8Array;
  private north: Uint8Array;
  private reached = 0;
  private measured = -Infinity;
  private placed = false;
  private carrying: Carrying | null = null;
  /** The last one to put the player down, until they look away from it. */
  private leaving: Statue | null = null;
  private mercy = 0;
  /** After the bell they only get one of you. */
  private sated = false;

  constructor(layout: MazeLayout, config: StatuesConfig, bell: BellConfig | undefined, seed: number) {
    this.layout = layout;
    this.config = config;
    this.bell = bell;
    this.random = makeSeededRandom(seed);
    this.wide = layout.nx * layout.cellSize;
    this.deep = layout.nz * layout.cellSize;
    this.steps = new Int32Array(this.wide * this.deep);
    this.queue = new Int32Array(this.wide * this.deep);
    const { nx, nz } = layout;
    this.west = new Uint8Array((nx + 1) * nz);
    this.north = new Uint8Array(nx * (nz + 1));
    for (const { axis, line, along } of layout.segments) {
      if (axis === "x") this.west[line * nz + along] = 1;
      else this.north[along * (nz + 1) + line] = 1;
    }
    this.free = Uint8Array.from(this.steps, (_, k) => {
      const [x, z] = this.middle(k);
      if (layout.hidden?.(Math.floor(x / layout.cellSize), Math.floor(z / layout.cellSize))) return 0;
      const post = layout.pillars.some((p) => Math.max(Math.abs(p.x - x), Math.abs(p.z - z)) < p.size / 2 + GIRTH);
      return !post && (layout.props?.gap(x, z, 0) ?? Infinity) > GIRTH ? 1 : 0;
    });
    const beside = (k: number, way: readonly [number, number]) => {
      const next = this.neighbour(k, way);
      return next >= 0 && this.free[next] ? next : -1;
    };
    // Cornerwise too, both ways round, or they'd brush past the ends of walls
    this.roomy = this.free.map((free, k) => (free && WAYS.every((way) => {
      const next = beside(k, way);
      return next >= 0 && WAYS.every((other) => way[0] * other[0] + way[1] * other[1] !== 0 || beside(next, other) >= 0);
    }) ? 1 : 0));
  }

  private middle(k: number): [number, number] {
    return [Math.floor(k / this.deep) + 0.5, (k % this.deep) + 0.5];
  }
  private squareAt(x: number, z: number): number {
    const clamp = (v: number, n: number) => Math.min(n - 1, Math.max(0, Math.floor(v)));
    return clamp(x, this.wide) * this.deep + clamp(z, this.deep);
  }

  /** Is there a wall between one cell and the one beside it? */
  private walled(i: number, j: number, a: number, b: number): boolean {
    const { nx, nz } = this.layout;
    if (Math.min(i, j, a, b) < 0 || Math.max(i, a) >= nx || Math.max(j, b) >= nz) return true;
    if (i !== a && this.west[Math.max(i, a) * nz + j]) return true;
    return j !== b && this.north[a * (nz + 1) + Math.max(j, b)] === 1;
  }

  private neighbour(k: number, [dx, dz]: readonly [number, number]): number {
    const [x, z] = [Math.floor(k / this.deep), k % this.deep];
    const [a, b] = [x + dx, z + dz];
    if (a < 0 || b < 0 || a >= this.wide || b >= this.deep) return -1;
    const cell = (v: number) => Math.floor(v / this.layout.cellSize);
    return this.walled(cell(x), cell(z), cell(a), cell(b)) ? -1 : a * this.deep + b;
  }

  private measure(x: number, z: number) {
    const { steps, queue, free } = this;
    steps.fill(-1);
    queue[0] = this.squareAt(x, z);
    steps[queue[0]] = 0;
    this.reached = 1;
    for (let i = 0; i < this.reached; i++) {
      for (const way of WAYS) {
        const next = this.neighbour(queue[i], way);
        if (next < 0 || steps[next] >= 0) continue;
        steps[next] = steps[queue[i]] + 1;
        // Too close to the furniture to go through, but one that followed somebody in has to get out
        if (free[next]) queue[this.reached++] = next;
      }
    }
  }

  /** Somewhere that can be walked to, between two distances if there is anywhere. */
  private somewhere(from: number, to: number): [number, number] {
    // They are in order of how far away they are
    const first = this.queue.subarray(0, this.reached).findIndex((k) => this.steps[k] >= from);
    if (first < 0) return this.middle(this.queue[this.reached - 1]);
    let last = first;
    while (last + 1 < this.reached && this.steps[this.queue[last + 1]] <= to) last++;
    return this.middle(this.queue[first + Math.floor(this.random() * (last - first + 1))]);
  }

  private place() {
    this.all.length = 0;
    for (let i = 0; i < (this.config.count ?? 4); i++) {
      // The first is never far, and the rest are further and further off
      let [x, z] = this.somewhere(12 + i * 9, 26 + i * 14);
      for (let n = 0; n < 8 && this.all.some((s) => Math.hypot(s.x - x, s.z - z) < 3); n++) [x, z] = this.somewhere(12, 90);
      const angle = this.random() * Math.PI * 2;
      this.all.push({ x, z, dx: Math.sin(angle), dz: Math.cos(angle), awake: this.config.moves === "dark", stepped: 0 });
    }
    this.placed = true;
  }

  private world(x: number, z: number): [number, number] {
    return this.layout.bend?.point(x, z) ?? [x, z];
  }

  /** Could something at one place be seen from another? Places are in the world, where light goes straight. */
  private clear([ax, az]: [number, number], [bx, bz]: [number, number]): boolean {
    const { bend, cellSize: cs } = this.layout;
    const n = Math.ceil(Math.hypot(bx - ax, bz - az) / 0.5);
    let [x, z] = bend?.plan(ax, az) ?? [ax, az];
    let [i, j] = [Math.floor(x / cs), Math.floor(z / cs)];
    for (let k = 1; k <= n; k++) {
      const [wx, wz] = [ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n];
      if (bend) {
        // Each step starts from the last, so twice is near enough. Solving it from nothing is slow.
        for (let twice = 0; twice < 2; twice++) {
          const [px, pz] = bend.point(x, z);
          const [dx, dz] = bend.unbend(x, z, wx - px, wz - pz);
          x += dx;
          z += dz;
        }
      } else [x, z] = [wx, wz];
      const [a, b] = [Math.floor(x / cs), Math.floor(z / cs)];
      if (a === i && b === j) continue;
      // Past a corner, either way round it will do
      if (this.walled(i, j, a, b) && (a === i || b === j || this.walled(a, b, i, j))) return false;
      [i, j] = [a, b];
    }
    return true;
  }

  /** Whether any of it is where they are looking, with nothing in the way. */
  private seen(s: Statue, eye: [number, number], height: number, facing: THREE.Vector3): boolean {
    const [x, z] = this.world(s.x, s.z);
    const [dx, dz] = [x - eye[0], z - eye[1]];
    const d = Math.hypot(dx, dz) || 1;
    const ahead = [0.1, 1, 1.75].some((y) => {
      const dy = y - height;
      return dx * facing.x + dy * facing.y + dz * facing.z > IN_VIEW * Math.hypot(dx, dy, dz);
    });
    // Too far off to be worth finding out
    return ahead && (d > 45 || [0, -0.35, 0.35].some((side) => this.clear(eye, [x - (dz / d) * side, z + (dx / d) * side])));
  }

  private inBeam(s: Statue): boolean {
    const { uBeam, uBeamPosition: { value: from }, uBeamDirection: { value: along } } = flashlightUniforms;
    if (uBeam.value.x <= 0) return false;
    const [x, z] = this.world(s.x, s.z);
    return [0.5, 1.1, 1.65].some((y) => {
      const [dx, dy, dz] = [x - from.x, y - from.y, z - from.z];
      const d = Math.hypot(dx, dy, dz);
      return d < BEAM && dx * along.x + dy * along.y + dz * along.z > uBeam.value.y * d;
    }) && this.clear([from.x, from.z], [x, z]);
  }

  private walk(s: Statue, metres: number, x: number, z: number) {
    for (let left = metres; left > 1e-4; ) {
      const here = this.squareAt(s.x, s.z);
      const away = Math.hypot(x - s.x, z - s.z);
      let [tx, tz] = [x, z];
      if (this.steps[here] < 0) return;
      if (this.steps[here] > 1) {
        const next = WAYS.map((way) => this.neighbour(here, way)).filter((k) => k >= 0 && this.steps[k] >= 0).sort((a, b) => this.steps[a] - this.steps[b] || this.free[b] - this.free[a])[0];
        [tx, tz] = this.middle(next);
      } else if (away < ARMS_LENGTH * 0.8) return;
      const d = Math.hypot(tx - s.x, tz - s.z);
      const by = Math.min(left, d);
      if (d < 1e-4) return;
      s.x += ((tx - s.x) / d) * by;
      s.z += ((tz - s.z) / d) * by;
      left -= by;
    }
  }

  /** Like `measure`, for somebody with their arms full: a step beside a wall counts for several. */
  private weigh(x: number, z: number) {
    const { steps, free, roomy } = this;
    steps.fill(-1);
    const here = this.squareAt(x, z);
    steps[here] = 0;
    const waiting: number[][] = [[here]];
    for (let d = 0; d < waiting.length; d++) {
      for (const k of waiting[d] ?? []) {
        if (steps[k] !== d || (d > 0 && !free[k])) continue;
        for (const way of WAYS) {
          const next = this.neighbour(k, way);
          if (next < 0) continue;
          const there = d + (roomy[next] ? 1 : free[next] ? 5 : 40);
          if (steps[next] >= 0 && steps[next] <= there) continue;
          steps[next] = there;
          (waiting[there] ??= []).push(next);
        }
      }
    }
    // `queue` is no longer in order
    this.measured = -Infinity;
  }

  /** The way down from here in `steps`, with the corners taken off. */
  private route(s: Statue): Array<[number, number]> {
    const squares: Array<[number, number]> = [[s.x, s.z]];
    for (let k = this.squareAt(s.x, s.z); this.steps[k] > 0; ) {
      const on = WAYS.map((way) => this.neighbour(k, way)).filter((n) => n >= 0 && this.steps[n] >= 0 && this.steps[n] < this.steps[k]);
      if (!on.length) break;
      k = on.reduce((a, b) => (this.steps[b] < this.steps[a] ? b : a));
      squares.push(this.middle(k));
    }
    return squares.map((_, i) => {
      const reach = Math.min(2, i, squares.length - 1 - i);
      const near = squares.slice(i - reach, i + reach + 1);
      return [0, 1].map((c) => near.reduce((sum, p) => sum + p[c], 0) / near.length) as [number, number];
    });
  }

  private pickUp(by: Statue, x: number, z: number) {
    this.weigh(by.x, by.z);
    const near: number[] = [];
    let furthest = this.squareAt(by.x, by.z);
    this.roomy.forEach((roomy, k) => {
      if (!roomy || this.steps[k] < 0) return;
      if (this.steps[k] >= TAKEN[0] && this.steps[k] <= TAKEN[1]) near.push(k);
      if (this.steps[k] <= TAKEN[1] && this.steps[k] > this.steps[furthest]) furthest = k;
    });
    const to = this.middle(near.length ? near[Math.floor(this.random() * near.length)] : furthest);
    this.weigh(...to);
    const path = this.route(by);
    const length = path.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - path[i][0], p[1] - path[i][1]), 0);
    this.carrying = { by, path, gone: 0, length, time: 0, down: Infinity, from: this.world(x, z), twitch: new Twitch(), stride: 0, ahead: HOLD.ahead };
    for (const s of this.all) s.awake = this.config.moves === "dark";
    play("caught");
  }

  private carry(c: Carrying, delta: number, headset: boolean) {
    const { by, path } = c;
    c.time += delta;
    if (c.twitch.update(delta) && Math.random() < 0.5) play("twitch");
    if (c.time > CARRY.up && c.time < c.down) {
      // Gets going, and slows down when it's nearly there
      const pace = Math.min(1, (c.time - CARRY.up) / 0.6, 0.25 + (c.length - c.gone) / 2);
      const by_ = HOLD.speed * (headset ? 0.6 : 1) * pace * delta;
      c.gone += by_;
      c.stride += by_;
      let left = c.gone;
      let i = 0;
      for (; i < path.length - 2; i++) {
        const d = Math.hypot(path[i + 1][0] - path[i][0], path[i + 1][1] - path[i][1]);
        if (left < d) break;
        left -= d;
      }
      const [a, b] = [path[i], path[i + 1] ?? path[i]];
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (d > 1e-6) {
        const t = Math.min(1, left / d);
        [by.x, by.z] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        // Never round faster than somebody can stand to be taken
        const off = Math.atan2(b[0] - a[0], b[1] - a[1]) - Math.atan2(by.dx, by.dz);
        const turn = Math.atan2(Math.sin(off), Math.cos(off)) * (1 - Math.exp(-delta * 3.5));
        const most = (headset ? 1.6 : 2.6) * delta;
        const angle = Math.atan2(by.dx, by.dz) + Math.max(-most, Math.min(most, turn));
        [by.dx, by.dz] = [Math.sin(angle), Math.cos(angle)];
      }
      if (c.gone >= c.length) c.down = c.time;
    }
    // Held closer where there isn't much room, but never snatched
    let ahead: number = HOLD.ahead;
    while (ahead > 0.3 && !this.room(by.x + by.dx * ahead, by.z + by.dz * ahead, by)) ahead -= 0.04;
    c.ahead += Math.max(-2.5 * delta, Math.min(0.5 * delta, ahead - c.ahead));
    if (c.time < c.down + CARRY.down) return;
    this.carrying = null;
    this.leaving = by;
    this.mercy = CARRY.mercy;
    this.sated = this.config.moves === "dark";
    this.measured = -Infinity;
  }

  held(): Held | undefined {
    const c = this.carrying;
    if (!c) return;
    const { by } = c;
    const { bend } = this.layout;
    const carrier = bend?.carry(by.x, by.z);
    const { ahead } = c;
    const at: [number, number] = [by.x + by.dx * ahead, by.z + by.dz * ahead];
    const there = carrier?.point(...at) ?? at;
    const [dx, dz] = carrier?.direction(by.dx, by.dz) ?? [by.dx, by.dz];
    const t = THREE.MathUtils.smoothstep(c.time, 0, CARRY.up);
    const world: [number, number] = [c.from[0] + (there[0] - c.from[0]) * t, c.from[1] + (there[1] - c.from[1]) * t];
    return {
      world,
      plan: bend?.plan(...world) ?? world,
      yaw: Math.atan2(dx, dz),
      time: c.time,
      lift: HOLD.lift * t * (1 - THREE.MathUtils.smoothstep(c.time, c.down, c.down + CARRY.down)),
    };
  }

  /** Whether there's space for a head, without going through a wall to get to it. */
  private room(x: number, z: number, from: Statue, about = 0.42): boolean {
    const cell = (v: number) => Math.floor(v / this.layout.cellSize);
    if ((this.layout.props?.gap(x, z, 0) ?? Infinity) < 0.25) return false;
    return WAYS.every(([dx, dz]) => !this.walled(cell(from.x), cell(from.z), cell(x + dx * about), cell(z + dz * about)));
  }

  /** Everything but the drawing. */
  live({ time, delta, eye, facing, headset }: Moment) {
    const { x, z } = eye;
    if (this.carrying) return this.carry(this.carrying, delta, headset);
    if (time - this.measured > 0.35 || !this.placed) {
      this.measured = time;
      this.measure(x, z);
    }
    if (!this.placed) this.place();
    const from = this.world(x, z);
    this.mercy -= delta;
    if (this.leaving && this.mercy < CARRY.mercy - 1 && !this.seen(this.leaving, from, eye.y, facing)) {
      // They looked away, and it isn't there any more
      [this.leaving.x, this.leaving.z] = this.somewhere(25, 50);
      this.leaving = null;
    }
    const dark = this.config.moves === "dark";
    if (dark && !(this.bell && isOut(this.bell, time))) {
      this.sated = false;
      return;
    }
    if (this.sated || this.mercy > 0) return;
    for (const s of this.all) {
      const away = Math.hypot(s.x - x, s.z - z);
      if (!s.awake && away > NOTICED) continue;
      if (dark ? this.inBeam(s) : this.seen(s, from, eye.y, facing)) {
        s.awake = true;
        continue;
      }
      if (!s.awake) continue;
      const far = this.steps[this.squareAt(s.x, s.z)];
      if (!dark && far > LOST) s.awake = false;
      if (away > 0.1) [s.dx, s.dz] = [(x - s.x) / away, (z - s.z) / away];
      const by = (this.config.speed ?? 3) * (headset ? 0.6 : 1) * delta;
      if (away > ARMS_LENGTH) this.walk(s, by, x, z);
      s.stepped += by;
      if (s.stepped > STEP) {
        s.stepped = 0;
        if (far >= 0 && far < HEARD) play("scrape");
      }
      if (Math.hypot(s.x - x, s.z - z) < ARMS_LENGTH && this.clear(this.world(s.x, s.z), from)) {
        this.pickUp(s, x, z);
        return;
      }
    }
  }

  build(stage: Stage) {
    const views = Array.from({ length: this.config.count ?? 4 }, () => ({ parts: [] as THREE.Mesh[], made: "" }));
    const clear = (parts: THREE.Mesh[]) => parts.forEach((mesh) => {
      mesh.removeFromParent();
      mesh.geometry.dispose();
    });
    stage.own({ dispose: () => views.forEach(({ parts }) => clear(parts)) });
    const style = mat(this.config.color ?? "#dedad0", 0.9);
    // Near enough to touch, there's always enough light to see it by
    const close = this.config.moves === "dark" ? { ...mat("#77716a", 0.9), emissive: 0.6, flicker: -1 as const } : style;
    const loose = new THREE.Matrix4();
    const ghosts = BLUR.map((opacity, i) => {
      const mesh = new THREE.Mesh(undefined, stage.own(seeThrough(stage.material, opacity)));
      mesh.matrixAutoUpdate = mesh.visible = false;
      mesh.renderOrder = BLUR.length - i;
      stage.group.add(mesh);
      return mesh;
    });
    /** Turned about a point this high up. */
    const turned = (out: THREE.Matrix4, at: THREE.Matrix4, from: number, [shake, nod, tilt]: [number, number, number]) => {
      loose.makeRotationFromEuler(new THREE.Euler(nod, shake, tilt, "YXZ"));
      out.copy(at).multiply(new THREE.Matrix4().makeTranslation(0, from, 0)).multiply(loose).multiply(new THREE.Matrix4().makeTranslation(0, -from, 0));
    };
    return (now: Moment) => {
      this.live(now);
      for (const ghost of ghosts) ghost.visible = false;
      this.all.forEach((s, i) => {
        const view = views[i];
        const c = this.carrying?.by === s ? this.carrying : null;
        const made = `${Math.floor(s.x / stage.layout.cellSize)},${Math.floor(s.z / stage.layout.cellSize)},${c !== null}`;
        if (view.made !== made) {
          // It takes its light from the floor it's on, so in another cell it's another one
          clear(view.parts);
          const pieces = c ? PIECES.map((p) => [p]) : [PIECES];
          view.parts = pieces.map((list) => part(stage, s.x, s.z, (b) => list.forEach((p) => p.build(b, c ? close : style))));
          view.parts.forEach((mesh) => {
            mesh.matrixAutoUpdate = false;
            if (c && close !== style) shade(mesh.geometry);
          });
          view.made = made;
        }
        // `part` puts x to the right and z out in front
        const at = whereabouts(stage.layout, s.x, s.z, new Placement(s.dz, -s.dx, s.x, s.z));
        view.parts.forEach((mesh, k) => {
          mesh.matrix.copy(at);
          if (c) {
            const { from, swing, arm } = PIECES[k];
            const angles: [number, number, number] = k === HEAD ? c.twitch.at
              : [0, arm ? -ARMS_UP * THREE.MathUtils.smoothstep(c.time, 0, 0.25) : Math.sin(c.stride * 2.6) * 0.45 * swing, 0];
            turned(mesh.matrix, at, from, angles);
            if (k === HEAD) c.twitch.blur(ghosts.length).forEach((pose, i) => {
              ghosts[i].geometry = mesh.geometry;
              ghosts[i].visible = ghosts[i].matrixWorldNeedsUpdate = true;
              turned(ghosts[i].matrix, at, from, pose);
            });
          }
          mesh.matrixWorldNeedsUpdate = true;
        });
      });
    };
  }
}

/** Something that glows is the same all over. This gives it back its shape. */
function shade(g: THREE.BufferGeometry) {
  const [color, normal] = [g.getAttribute("color"), g.getAttribute("normal")];
  for (let i = 0; i < color.count; i++) {
    const k = 0.3 + 0.35 * (1 + normal.getY(i)) * 0.5 + 0.35 * Math.abs(normal.getZ(i));
    color.setXYZ(i, color.getX(i) * k, color.getY(i) * k, color.getZ(i) * k);
  }
}

interface Piece {
  /** How high up it turns about, and which way it goes with each step. */
  from: number;
  swing: number;
  arm?: boolean;
  build(b: Builder, s: ReturnType<typeof mat>): void;
}

const ARMS_UP = 1.35;
const leg = (side: number): Piece => ({
  from: 0.92, swing: side,
  build: (b, s) => {
    b.ball(side * 0.1, 0.045, 0.05, [0.05, 0.045, 0.13], s);
    b.cylinder(side * 0.1, 0.04, 0.48, 0, 0.042, 0.062, s);
    b.cylinder(side * 0.095, 0.48, 0.92, 0, 0.06, 0.088, s);
  },
});
const arm = (side: number): Piece => ({
  from: 1.42, swing: 0, arm: true,
  build: (b, s) => {
    b.ball(side * 0.205, 1.42, 0, [0.07, 0.07, 0.07], s);
    b.tube([[side * 0.21, 1.42, 0], [side * 0.245, 1.14, -0.015], [side * 0.235, 0.84, 0.04]], 0.04, s, 10);
    b.ball(side * 0.232, 0.77, 0.055, [0.032, 0.085, 0.045], s);
  },
});

/** Somebody, as far as it goes. Nobody did the face. */
const PIECES: Piece[] = [
  {
    from: 0, swing: 0,
    build: (b, s) => {
      b.ball(0, 0.95, 0, [0.175, 0.13, 0.115], s);
      b.cylinder(0, 0.95, 1.2, 0, 0.14, 0.135, s, 18);
      b.ball(0, 1.28, 0, [0.19, 0.2, 0.12], s);
      b.cylinder(0, 1.42, 1.58, 0, 0.06, 0.05, s);
      // For when the head isn't on straight
      b.ball(0, 1.58, 0, [0.052, 0.052, 0.052], s);
    },
  },
  // Looking very slightly down
  { from: 1.6, swing: 0, build: (b, s) => b.ball(0, 1.66, 0.015, [0.082, 0.118, 0.1], s) },
  leg(-1), leg(1), arm(-1), arm(1),
];
const HEAD = 1;
