import * as THREE from "three";
import { type LevelConfig } from "../types/LevelConfig";
import { chalkFor, drawName, drawTally, nameHeight } from "./chalk";
import { type GeometryBuffer, type PropStyle } from "./geometryBuffer";

/** Things fixed to walls, shared by every kind of level. */

export const HALF_THICKNESS = 0.1;

export const style = (color: string, roughness: number, metalness = 0): PropStyle => ({
  color: new THREE.Color(color),
  roughness,
  metalness,
});

const BRASS = style("#9a7b3f", 0.35, 0.8);
const STEEL = style("#3a3a38", 0.4, 0.7);
/** The back of a door, which gets no light. */
const SHADE = style("#000000", 1);
const CANVAS = style("#ffffff", 1);

/**
 * Adds a box in wall-local space: s along the wall, y up from the floor, d out
 * from the wall's centre plane.
 */
export type LocalBox = (
  out: GeometryBuffer, s0: number, s1: number, y0: number, y1: number, d0: number, d1: number, st: PropStyle,
  facing?: 1 | -1
) => void;

interface WallSpot {
  axis: "x" | "z";
  plane: number;
  side: 1 | -1;
  mid: number;
  /** World height of the floor the wall stands on. */
  floor: number;
}

/** Times through a door, and whatever makes its strokes unlike the next one's. */
export interface Tally {
  count: number;
  seed: number;
  /** The floor the door last opened from. */
  from?: string;
  /** On a curved wall a door is as straight as ever: how far its middle is out from the curve. */
  bulge?: number;
  /** Where a wall curves hard, the back of the door on its other side comes this far through. */
  through?: number;
}

export interface DoorLook {
  frame: PropStyle;
  door: PropStyle;
  panel: PropStyle;
  plain: boolean;
  glow: number;
}

export function doorStyles(config: LevelConfig): DoorLook {
  const door = style(config.doorStyle?.color ?? "#5e3a20", 0.45);
  return {
    frame: style(config.trim?.color ?? config.doorStyle?.color ?? "#4a3423", 0.5),
    door,
    panel: config.doorStyle ? door : style("#4d2f19", 0.5),
    plain: config.doorStyle?.plain ?? false,
    glow: config.doorStyle?.glow ?? 0.4,
  };
}

export function addDoor(
  props: GeometryBuffer, local: LocalBox,
  spot: WallSpot & { doorHalf: number; doorTop: number; hingeRoll: number; glowRoll: number },
  look: DoorLook, ajar?: (build: (out: GeometryBuffer) => void) => void,
  tally?: Tally
) {
  const { axis, plane, side, mid, doorHalf, doorTop, hingeRoll, glowRoll, floor } = spot;
  const { frame, door, panel } = look;
  // Casing
  const o = HALF_THICKNESS + 0.03;
  const j = side * 0.02;
  local(props, mid - doorHalf - 0.09, mid - doorHalf + 0.012, 0, doorTop, j, side * o, frame, side);
  local(props, mid + doorHalf - 0.012, mid + doorHalf + 0.09, 0, doorTop, j, side * o, frame, side);
  local(props, mid - doorHalf - 0.11, mid + doorHalf + 0.11, doorTop - 0.012, doorTop + 0.1, j, side * (o + 0.012), frame, side);
  // Leaf: slab with stiles and rails standing proud of four panels
  if (ajar) {
    // Somebody's light is on. It isn't possible to see who.
    const inside = { color: new THREE.Color("#ffbf73"), roughness: 1, emissive: 1.1 };
    local(props, mid - doorHalf, mid + doorHalf, 0, doorTop, 0, side * 0.004, inside, side);
    local(props, mid - doorHalf, mid + doorHalf, 0, 0.5, side * 0.004, side * 0.006, { ...inside, emissive: 0.35 }, side);
  }
  const slab = side * 0.03;
  const proud = side * 0.045;
  const leaf = (props: GeometryBuffer) => {
    const w0 = mid - doorHalf + 0.014;
    const w1 = mid + doorHalf - 0.014;
    const y0 = 0.018;
    const y1 = doorTop - 0.014;
    local(props, w0, w1, y0, y1, 0, slab, panel, side);
    if (!look.plain) {
      const stile = 0.1;
      const rails = [y0, y0 + 0.2, y1 * 0.44, y1 * 0.44 + 0.13, y1 - 0.12, y1];
      for (const [s0, s1] of [[w0, w0 + stile], [mid - 0.04, mid + 0.04], [w1 - stile, w1]]) {
        local(props, s0, s1, y0, y1, slab, proud, door, side);
      }
      for (let i = 0; i < rails.length; i += 2) {
        local(props, w0, w1, rails[i], rails[i + 1], slab, proud, door, side);
      }
    }
    if (tally?.count) {
      const { through = 0 } = tally;
      const chalk = through > 0.03 ? chalkFor(door, SHADE) : look.plain ? chalkFor(panel) : chalkFor(door, panel);
      const stile = doorHalf - 0.114;
      // On the panels where there are panels, and on what stands proud of them where there isn't
      const upright = (x: number) => !look.plain && Math.abs(x) < 0.04;
      const raised = (x: number, y: number) => upright(x) || (!look.plain && (Math.abs(x) > stile || y > y1 - 0.12 || (y > y1 * 0.44 && y < y1 * 0.44 + 0.13)));
      const bulge = tally.bulge === undefined ? 0 : tally.bulge + 0.002;
      const at = (middle: number) => (x0: number, x1: number, y0: number, y1: number) => {
        // The strip up the middle is narrow enough to follow the wall. Nothing else on the door does.
        const out = upright((x0 + x1) / 2) ? Math.max(0, bulge) : bulge;
        const panels = side * Math.max(0.03, through + 0.002);
        const on = (raised((x0 + x1) / 2, middle + (y0 + y1) / 2) ? proud : panels) + side * out;
        // Read left to right from in front of the door
        const [s0, s1] = (axis === "x") === (side > 0) ? [mid - x1, mid - x0] : [mid + x0, mid + x1];
        local(props, s0, s1, middle + y0, middle + y1, on, on + side * 0.0015, chalk, side);
      };
      props.only = axis === "x" ? [side, 0, 0] : [0, 0, side];
      drawTally(tally.count, tally.seed, at(Math.min(1.3, doorTop * 0.6)));
      if (tally.from) drawName(tally.from, tally.seed, at(nameHeight(doorTop)));
      props.only = null;
    }
    const hinge = hingeRoll < 0.5 ? 1 : -1;
    const knobS = mid + hinge * (doorHalf - 0.07);
    // At hand height, or as near as a small door allows
    const reach = Math.min(0.98, doorTop * 0.6);
    const knob = (d: number): THREE.Matrix4 =>
      axis === "x"
        ? new THREE.Matrix4().makeTranslation(plane + side * d, floor + reach, knobS)
        : new THREE.Matrix4().makeTranslation(knobS, floor + reach, plane + side * d);
    const ln: [number, number, number] = axis === "x" ? [side, 0, 0] : [0, 0, side];
    local(props, knobS - 0.024, knobS + 0.024, reach - 0.1, reach + 0.08, proud, side * 0.05, BRASS, side);
    props.geometry(new THREE.SphereGeometry(0.03, 12, 8), knob(0.095), BRASS, ln);
    local(props, knobS - 0.009, knobS + 0.009, reach - 0.009, reach + 0.009, side * 0.05, side * 0.08, STEEL, side);
  };
  if (ajar) return ajar(leaf);
  leaf(props);
  const [w0, w1, y0] = [mid - doorHalf + 0.014, mid + doorHalf - 0.014, 0.018];
  // Some doors have a light on behind them.
  if (glowRoll < look.glow) {
    local(props, w0, w1, 0.001, y0, 0, side * 0.02, {
      color: new THREE.Color("#ffcf8f"), roughness: 1, emissive: 1.6,
      flicker: glowRoll < 0.05 ? 1 : 0,
    }, side);
  }
}

/** A framed picture, somewhere along the wall at about eye level. */
export function addPicture(
  props: GeometryBuffer, pictures: GeometryBuffer, local: LocalBox,
  spot: WallSpot & { width: number },
  frame: PropStyle, random: () => number
) {
  const { axis, plane, side, mid, width, floor } = spot;
  const sizes = [[0.65, 0.85], [0.9, 0.7], [0.55, 0.65], [0.75, 1.0]];
  const [pw, ph] = sizes[Math.floor(random() * sizes.length)];
  const cy = 1.55 + (random() - 0.5) * 0.2;
  const at = mid + (random() - 0.5) * Math.max(0, width - pw - 1.8);
  const subject = Math.floor(random() * 8);
  const m = 0.055;
  const back = side * HALF_THICKNESS;
  const front = side * (HALF_THICKNESS + 0.035);
  const [s0, s1, y0, y1] = [at - pw / 2, at + pw / 2, cy - ph / 2, cy + ph / 2];
  local(props, s0, s1, y0, y0 + m, back, front, frame, side);
  local(props, s0, s1, y1 - m, y1, back, front, frame, side);
  local(props, s0, s0 + m, y0, y1, back, front, frame, side);
  local(props, s1 - m, s1, y0, y1, back, front, frame, side);
  const gilt = side * (HALF_THICKNESS + 0.022);
  for (const [g0, g1, q0, q1] of [
    [s0 + m, s1 - m, y0 + m, y0 + m + 0.012],
    [s0 + m, s1 - m, y1 - m - 0.012, y1 - m],
    [s0 + m, s0 + m + 0.012, y0 + m, y1 - m],
    [s1 - m - 0.012, s1 - m, y0 + m, y1 - m],
  ]) local(props, g0, g1, q0, q1, back, gilt, BRASS, side);

  const [l, r] = (axis === "x" ? side > 0 : side < 0) ? [s1 - m, s0 + m] : [s0 + m, s1 - m];
  const d = plane + side * (HALF_THICKNESS + 0.012);
  const pt = (s: number, y: number): [number, number, number] => (axis === "x" ? [d, floor + y, s] : [s, floor + y, d]);
  const [u, v] = [(subject % 4) / 4, Math.floor(subject / 4) / 2];
  pictures.quad(
    [pt(l, y0 + m), pt(r, y0 + m), pt(r, y1 - m), pt(l, y1 - m)],
    axis === "x" ? [side, 0, 0] : [0, 0, side],
    CANVAS,
    [u, v, u + 0.25, v, u + 0.25, v + 0.5, u, v + 0.5]
  );
}
