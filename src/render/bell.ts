import * as THREE from "three";
import { type BellConfig } from "../types/LevelConfig";
import { type MazeLayout } from "./mazeLayout";

/** Seconds from the bell to the last corridor going dark. */
const SPREAD = 14;
/** How long one corridor takes to go out. */
const FADE = 0.12;
/** Cells on one circuit. A long hallway is several, so that you can watch it coming. */
const CIRCUIT = 3;
/** How long the lights take to come back, all together. */
const RETURN = 0.9;

const darkFor = (config: BellConfig) => config.dark ?? 25;
const roundOf = (config: BellConfig) => Math.max(config.every ?? 120, SPREAD + darkFor(config) + RETURN + 5);

/** Whether every light is out. */
export function isOut(config: BellConfig, time: number): boolean {
  const since = time % roundOf(config);
  return time >= roundOf(config) && since > SPREAD && since < SPREAD + darkFor(config);
}

/**
 * Lights that go out one corridor at a time when the bell goes, the furthest first.
 * What is baked stays baked: this is how much of it to show, cell by cell.
 */
export class Bell {
  readonly texture: THREE.DataTexture;
  private data: Uint8Array;
  private layout: MazeLayout;
  private every: number;
  private dark: number;
  /** Which corridor each cell is in. */
  private corridor: Int32Array;
  private corridors = 0;
  /** When each corridor goes out, in seconds after the bell. */
  private order: Float32Array = new Float32Array();
  private rang = -1;

  constructor(layout: MazeLayout, config: BellConfig) {
    this.layout = layout;
    this.dark = darkFor(config);
    this.every = roundOf(config);
    const { nx, nz } = layout;
    this.data = new Uint8Array(nx * nz).fill(255);
    this.texture = new THREE.DataTexture(this.data, nx, nz, THREE.RedFormat);
    this.texture.unpackAlignment = 1;
    this.texture.magFilter = this.texture.minFilter = THREE.LinearFilter;
    this.texture.needsUpdate = true;
    this.corridor = this.findCorridors();
  }

  private open(x: number, z: number, dx: number, dz: number): boolean {
    const { nx, nz } = this.layout;
    if (x + dx < 0 || z + dz < 0 || x + dx >= nx || z + dz >= nz) return false;
    return dx !== 0
      ? !this.layout.segmentAt("x", dx > 0 ? x + 1 : x, z)
      : !this.layout.segmentAt("z", dz > 0 ? z + 1 : z, x);
  }

  /** Split the maze into short straight runs, the longest way each cell can be crossed. */
  private findCorridors(): Int32Array {
    const { nx, nz } = this.layout;
    const out = new Int32Array(nx * nz).fill(-1);
    const run = (x: number, z: number, dx: number, dz: number) => {
      const cells = [z * nx + x];
      for (const way of [1, -1]) {
        let [i, j] = [x, z];
        while (cells.length < CIRCUIT && this.open(i, j, dx * way, dz * way)) {
          i += dx * way;
          j += dz * way;
          if (out[j * nx + i] >= 0) break;
          cells.push(j * nx + i);
        }
      }
      return cells;
    };
    for (let k = 0; k < nx * nz; k++) {
      if (out[k] >= 0) continue;
      const [x, z] = [k % nx, Math.floor(k / nx)];
      const [a, b] = [run(x, z, 1, 0), run(x, z, 0, 1)];
      for (const cell of a.length >= b.length ? a : b) out[cell] = this.corridors;
      this.corridors++;
    }
    return out;
  }

  /** Furthest from the player goes first, on foot. */
  private plan(eye: THREE.Vector3) {
    const { nx, nz, cellSize } = this.layout;
    const clamp = (v: number, n: number) => Math.min(n - 1, Math.max(0, Math.floor(v / cellSize)));
    const steps = new Int32Array(nx * nz).fill(-1);
    const from = clamp(eye.z, nz) * nx + clamp(eye.x, nx);
    const queue = [from];
    steps[from] = 0;
    for (let i = 0; i < queue.length; i++) {
      const [x, z] = [queue[i] % nx, Math.floor(queue[i] / nx)];
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const next = (z + dz) * nx + x + dx;
        if (!this.open(x, z, dx, dz) || steps[next] >= 0) continue;
        steps[next] = steps[queue[i]] + 1;
        queue.push(next);
      }
    }
    const nearest = new Float32Array(this.corridors).fill(Infinity);
    this.corridor.forEach((c, k) => {
      if (steps[k] >= 0) nearest[c] = Math.min(nearest[c], steps[k]);
    });
    const ranked = [...nearest.keys()].sort((a, b) => nearest[b] - nearest[a]);
    this.order = new Float32Array(this.corridors);
    // Slower as it gets closer: most of them are too far off to see
    ranked.forEach((c, i) => (this.order[c] = 1 + (SPREAD - 1) * ((i + 1) / ranked.length) ** 6));
  }

  /** Returns true on the frame the bell goes. */
  update(time: number, eye: THREE.Vector3): boolean {
    const round = Math.floor(time / this.every);
    const since = time - round * this.every;
    if (round < 1) return false;
    const rings = this.rang !== round;
    if (rings) {
      this.rang = round;
      this.plan(eye);
    }
    const back = SPREAD + this.dark;
    if (since > back + RETURN + 0.5) return rings;
    this.corridor.forEach((c, k) => {
      const out = Math.min(1, Math.max(0, (since - this.order[c]) / FADE));
      // Tubes catch, drop out, and catch again
      const on = since < back ? 0 : since > back + RETURN ? 1 : Math.sin((since - back) * 40 + c) > 0.2 ? 0.7 : 0;
      this.data[k] = 255 * Math.max(1 - out, on);
    });
    this.texture.needsUpdate = true;
    return rings;
  }
}

/** Lights that would rather not be looked at: they go out around the player, and come back behind. */
export class Shy {
  readonly texture: THREE.DataTexture;
  private data: Uint8Array;
  private level: Float32Array;
  private layout: MazeLayout;
  private reach: number;

  constructor(layout: MazeLayout, reach: number) {
    this.layout = layout;
    this.reach = reach;
    const { nx, nz } = layout;
    this.data = new Uint8Array(nx * nz).fill(255);
    this.level = new Float32Array(nx * nz).fill(1);
    this.texture = new THREE.DataTexture(this.data, nx, nz, THREE.RedFormat);
    this.texture.unpackAlignment = 1;
    this.texture.magFilter = this.texture.minFilter = THREE.LinearFilter;
    this.texture.needsUpdate = true;
  }

  update(time: number, delta: number, eye: THREE.Vector3) {
    const { nx, nz, cellSize: cs } = this.layout;
    for (let k = 0; k < nx * nz; k++) {
      const [x, z] = [((k % nx) + 0.5) * cs, (Math.floor(k / nx) + 0.5) * cs];
      const near = Math.hypot(x - eye.x, z - eye.z);
      // Each has its own idea of how close is too close
      const own = this.reach * (0.8 + 0.4 * Math.abs(Math.sin(k * 12.9898)));
      const out = near < own;
      const was = this.level[k];
      const now = was + ((out ? 0.035 : 1) - was) * (1 - Math.exp(-delta * (out ? 7 : 0.55)));
      this.level[k] = now;
      // They catch before they go
      const stutter = out && was > 0.3 && Math.sin(time * 60 + k) > 0.3 ? 0.4 : 1;
      this.data[k] = 255 * now * stutter;
    }
    this.texture.needsUpdate = true;
  }
}

let audio: AudioContext | null = null;

/** An electric bell somewhere down the hall. Silent until the page has been clicked on. */
export function ringBell() {
  if (!navigator.userActivation?.hasBeenActive) return;
  audio ??= new AudioContext();
  void audio.resume();
  const now = audio.currentTime + 0.02;
  const length = 2.6;
  const out = audio.createGain();
  out.gain.setValueAtTime(0, now);
  out.gain.linearRampToValueAtTime(0.05, now + 0.03);
  out.gain.setValueAtTime(0.05, now + length);
  out.gain.exponentialRampToValueAtTime(0.0001, now + length + 1.4);
  const far = audio.createBiquadFilter();
  far.type = "lowpass";
  far.frequency.value = 2600;
  out.connect(far).connect(audio.destination);
  // The clapper
  const strike = audio.createGain();
  strike.gain.value = 0.55;
  strike.connect(out);
  const clapper = audio.createOscillator();
  clapper.type = "square";
  clapper.frequency.value = 21;
  const depth = audio.createGain();
  depth.gain.value = 0.45;
  clapper.connect(depth).connect(strike.gain);
  const voices = [clapper];
  for (const [ratio, level] of [[1, 1], [2.76, 0.6], [5.4, 0.35], [8.93, 0.2]]) {
    const tone = audio.createOscillator();
    tone.frequency.value = 620 * ratio;
    const gain = audio.createGain();
    gain.gain.value = level;
    tone.connect(gain).connect(strike);
    voices.push(tone);
  }
  for (const v of voices) {
    v.start(now);
    v.stop(now + length + 1.5);
  }
}
