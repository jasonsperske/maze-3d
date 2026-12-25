/** The ground under the player, and what happens when there isn't any. */

const GRAVITY = 9.8;
const TERMINAL_SPEED = 20;
/** Drops shorter than this are walked down, not fallen down. */
const STEP_DOWN = 0.45;

interface Ground {
  ground(x: number, z: number, feet: number): number;
}

export interface FallState {
  speed: number;
  /** Seconds since the feet last touched anything. */
  airborne: number;
  /** 0–1 blackout. */
  fade: number;
}

export const standing = (): FallState => ({ speed: 0, airborne: 0, fade: 0 });

export interface FallTiming {
  /** Seconds of falling before it starts to go dark, and how long that takes. */
  after: number;
  over: number;
}

/** Advance the player's feet by one frame. Mutates `state`, returns the new height. */
export function stepFeet(
  terrain: Ground, state: FallState, x: number, z: number, feet: number, delta: number, timing: FallTiming
): number {
  const dt = Math.min(delta, 0.1);
  const floor = terrain.ground(x, z, feet);
  if (state.airborne === 0 && floor >= feet - STEP_DOWN) {
    state.fade = Math.max(0, state.fade - dt / 0.9);
    // Quick enough to keep up with a run upstairs, slow enough to hide a ledge
    return feet + (floor - feet) * Math.min(1, dt * 30);
  }
  state.airborne += dt;
  state.speed = Math.min(TERMINAL_SPEED, state.speed + GRAVITY * dt);
  const next = feet - state.speed * dt;
  if (next <= floor) {
    state.airborne = state.speed = 0;
    return floor;
  }
  if (state.airborne > timing.after) state.fade = Math.min(1, state.fade + dt / timing.over);
  return next;
}

/** Keep a height within the storeys that exist; the building repeats beyond them. */
export function wrapHeight(feet: number, period: number): number {
  if (feet < -0.01) return feet + period;
  if (feet >= period - 0.01) return feet - period;
  return feet;
}
