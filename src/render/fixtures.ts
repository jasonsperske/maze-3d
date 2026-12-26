import * as THREE from "three";
import { type LightFixture } from "../utils/lightPlacement";
import { type BakeLight } from "./lightmapBaker";
import { type GeometryBuffer, type PropStyle } from "./geometryBuffer";

const linear = (hex: string) => new THREE.Color(hex);

const DARK_METAL: PropStyle = { color: linear("#2a2a28"), roughness: 0.55, metalness: 0.4 };
const WHITE_METAL: PropStyle = { color: linear("#d5d2c6"), roughness: 0.5, metalness: 0.1 };
const BRASS: PropStyle = { color: linear("#8a6a35"), roughness: 0.4, metalness: 0.7 };

const FLUORESCENT = "#fff0c2";
const DAYLIGHT = "#e6f6ff";
const TUNGSTEN = "#ffc98a";
const SCONCE = "#ffe3b8";
const LANTERN = "#ffcf98";

/** Colour every fixture of a kind shares; flicker channels are tinted with it. */
export function fixtureColor(kind: LightFixture["kind"]): THREE.Color {
  switch (kind) {
    case "fluorescent": return linear(FLUORESCENT);
    case "skylight": return linear(DAYLIGHT);
    case "ceiling-pendant": return linear(TUNGSTEN);
    case "floor-lamp":
    case "corner-spot": return linear(LANTERN);
    default: return linear(SCONCE);
  }
}

export const flickerChannel = (f: LightFixture): 0 | 1 | 2 =>
  f.state === "flicker-a" ? 1 : f.state === "flicker-b" ? 2 : 0;

/** Fluorescent troffers span a 4×2 block of the 1/6-cell ceiling grid. */
const panelSize = (cellSize: number): [number, number] => [(cellSize * 2) / 3, cellSize / 3];

/** Glowing panels are flat rectangles; everything else reads as a bulb. */
export function panelOf(f: LightFixture, cellSize: number): [number, number] | null {
  if (f.kind === "fluorescent") return panelSize(cellSize);
  return f.kind === "skylight" ? [cellSize / 2, cellSize / 2] : null;
}

/** Where the glowing part of a fixture sits: used for reflections and the bake. */
export function emitterPosition(f: LightFixture, wallHeight: number): THREE.Vector3 {
  const { x, y, z } = f.position;
  switch (f.kind) {
    case "fluorescent":
    case "skylight": return new THREE.Vector3(x, wallHeight - 0.03, z);
    case "ceiling-pendant": return new THREE.Vector3(x, wallHeight - 0.62, z);
    case "floor-lamp": return new THREE.Vector3(x, y + 0.02, z);
    case "corner-spot":
      return new THREE.Vector3(x + f.direction.x * 0.16, y + f.direction.y * 0.16, z + f.direction.z * 0.16);
    default: return new THREE.Vector3(x, y, z);
  }
}

export function fixtureLight(
  f: LightFixture,
  cellSize: number,
  wallHeight: number,
  intensity: number,
  floor = 0
): BakeLight | null {
  if (f.state === "dead") return null;
  const position = emitterPosition(f, wallHeight);
  // Seeded per-fixture jitter so no two lamps read identically bright.
  const jitter = 1 + Math.sin(f.cell.x * 12.9898 + f.cell.z * 78.233) * 0.1;
  const color = fixtureColor(f.kind);
  const light = (power: number, extra: Partial<BakeLight>): BakeLight => ({
    position,
    color: color.clone().multiplyScalar(power * jitter * intensity),
    size: [0.16, 0.16],
    range: cellSize * 4,
    flicker: flickerChannel(f),
    ...extra,
  });
  const aim = (d: { x: number; y: number; z: number }) => new THREE.Vector3(d.x, d.y, d.z).normalize();

  switch (f.kind) {
    case "fluorescent":
      return light(27, {
        size: panelSize(cellSize),
        direction: new THREE.Vector3(0, -1, 0),
        range: cellSize * 5,
      });
    case "skylight":
      // Bigger halls get stronger daylight, or their pools would sit in the dark
      return light(30 * Math.max(1, (wallHeight - floor) / 3.4) ** 1.25, {
        size: [cellSize / 2, cellSize / 2],
        direction: new THREE.Vector3(0, -1, 0),
        range: cellSize * 6,
      });
    case "ceiling-pendant":
      return light(17, {});
    case "ceiling-sconce":
      position.y -= 0.1;
      return light(17, {});
    case "wall-sconce":
      position.x += f.direction.x * 0.06;
      position.z += f.direction.z * 0.06;
      return light(17, { size: [0.2, 0.2] });
    case "floor-lamp":
      // An open lantern: mostly thrown at the ceiling, but it spills
      return light(24, { position: position.clone().setY(0.42) });
    case "corner-spot":
      return light(90, {
        direction: aim(f.direction),
        cone: [Math.cos(Math.PI / 4), Math.cos(Math.PI / 9)],
        range: cellSize * 6,
      });
  }
}

const UP: [number, number, number] = [0, 1, 0];
const DOWN: [number, number, number] = [0, -1, 0];

export function addFixture(out: GeometryBuffer, f: LightFixture, cellSize: number, wallHeight: number, coarse = false) {
  const flicker = flickerChannel(f);
  const dead = f.state === "dead";
  const { x, y, z } = f.position;
  const h = wallHeight;
  const glow = (strength: number): PropStyle =>
    dead
      ? { color: linear("#6e6a5e"), roughness: 0.35 }
      : { color: fixtureColor(f.kind), roughness: 0.4, emissive: strength, flicker };
  const place = (px: number, py: number, pz: number) => new THREE.Matrix4().makeTranslation(px, py, pz);
  const cylinder = (rt: number, rb: number, ch: number, m: THREE.Matrix4, s: PropStyle, ln = DOWN) =>
    out.geometry(new THREE.CylinderGeometry(rt, rb, ch, coarse ? 7 : 14), m, s, ln);

  switch (f.kind) {
    case "fluorescent": {
      const [w, d] = panelSize(cellSize);
      const [x0, x1, z0, z1] = [x - w / 2, x + w / 2, z - d / 2, z + d / 2];
      const lip = 0.035;
      // Frame around a recessed prismatic diffuser, split down the middle
      out.box([x0, h - 0.03, z0], [x1, h, z0 + lip], WHITE_METAL, DOWN);
      out.box([x0, h - 0.03, z1 - lip], [x1, h, z1], WHITE_METAL, DOWN);
      out.box([x0, h - 0.03, z0], [x0 + lip, h, z1], WHITE_METAL, DOWN);
      out.box([x1 - lip, h - 0.03, z0], [x1, h, z1], WHITE_METAL, DOWN);
      out.box([x - lip / 2, h - 0.028, z0], [x + lip / 2, h, z1], WHITE_METAL, DOWN);
      out.quad(
        [[x0, h - 0.012, z0], [x1, h - 0.012, z0], [x1, h - 0.012, z1], [x0, h - 0.012, z1]],
        DOWN,
        glow(4.5)
      );
      break;
    }
    case "skylight": {
      const r = cellSize / 4;
      const lip = 0.05;
      const [x0, x1, z0, z1] = [x - r, x + r, z - r, z + r];
      out.box([x0, h - 0.04, z0], [x1, h, z0 + lip], WHITE_METAL, DOWN);
      out.box([x0, h - 0.04, z1 - lip], [x1, h, z1], WHITE_METAL, DOWN);
      out.box([x0, h - 0.04, z0 + lip], [x0 + lip, h, z1 - lip], WHITE_METAL, DOWN);
      out.box([x1 - lip, h - 0.04, z0 + lip], [x1, h, z1 - lip], WHITE_METAL, DOWN);
      out.quad([[x0, h - 0.012, z0], [x1, h - 0.012, z0], [x1, h - 0.012, z1], [x0, h - 0.012, z1]], DOWN, glow(4));
      break;
    }
    case "ceiling-pendant": {
      const bulb = emitterPosition(f, h).y;
      cylinder(0.055, 0.07, 0.03, place(x, h - 0.015, z), DARK_METAL);
      cylinder(0.006, 0.006, h - bulb - 0.1, place(x, (h + bulb + 0.1) / 2, z), DARK_METAL);
      cylinder(0.022, 0.026, 0.07, place(x, bulb + 0.085, z), BRASS);
      // Enamel shade, open at the bottom: lathe both ways so the inside shows
      const profile = [[0.03, 0.1], [0.06, 0.09], [0.15, 0.03], [0.17, 0.005]].map(
        ([r, py]) => new THREE.Vector2(r, py)
      );
      out.geometry(new THREE.LatheGeometry(profile, 18), place(x, bulb + 0.02, z), DARK_METAL, DOWN);
      out.geometry(
        new THREE.LatheGeometry([...profile].reverse(), 18),
        place(x, bulb + 0.018, z),
        dead ? WHITE_METAL : { ...WHITE_METAL, emissive: 0.7, flicker },
        DOWN
      );
      out.geometry(new THREE.SphereGeometry(0.045, 12, 10), place(x, bulb + 0.02, z), glow(16), DOWN);
      break;
    }
    case "ceiling-sconce":
      cylinder(0.17, 0.17, 0.05, place(x, h - 0.025, z), DARK_METAL);
      out.geometry(
        new THREE.SphereGeometry(0.15, coarse ? 7 : 16, coarse ? 2 : 8, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2).scale(1, 0.6, 1),
        place(x, h - 0.05, z),
        glow(6),
        DOWN
      );
      break;
    case "wall-sconce": {
      const { x: dx, z: dz } = f.direction;
      const wallX = x - dx * 0.18;
      const wallZ = z - dz * 0.18;
      const wide = (v: number) => (v === 0 ? 0.05 : 0.012);
      const ln: [number, number, number] = [dx, 0, dz];
      out.box(
        [wallX - wide(dx), y - 0.14, wallZ - wide(dz)],
        [wallX + wide(dx), y + 0.1, wallZ + wide(dz)],
        BRASS,
        ln
      );
      const arm = (v: number) => (v === 0 ? 0.01 : 0.09);
      out.box(
        [x - dx * 0.09 - arm(dx), y - 0.115, z - dz * 0.09 - arm(dz)],
        [x - dx * 0.09 + arm(dx), y - 0.095, z - dz * 0.09 + arm(dz)],
        BRASS,
        ln
      );
      cylinder(0.03, 0.045, 0.03, place(x, y - 0.1, z), BRASS, ln);
      // Flared frosted-glass shade
      out.geometry(
        new THREE.CylinderGeometry(0.095, 0.05, 0.19, 16),
        place(x, y + 0.01, z),
        glow(5),
        ln
      );
      break;
    }
    case "floor-lamp": {
      cylinder(0.13, 0.15, 0.06, place(x, 0.03, z), DARK_METAL, UP);
      cylinder(0.07, 0.1, 0.05, place(x, 0.085, z), DARK_METAL, UP);
      out.geometry(new THREE.CylinderGeometry(0.06, 0.075, 0.17, 14), place(x, 0.195, z), glow(9), UP);
      cylinder(0.05, 0.085, 0.05, place(x, 0.305, z), DARK_METAL, UP);
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + f.direction.x * 4;
        cylinder(0.005, 0.005, 0.2, place(x + Math.cos(a) * 0.088, 0.2, z + Math.sin(a) * 0.088), DARK_METAL, UP);
      }
      out.geometry(
        new THREE.TorusGeometry(0.085, 0.005, 6, 18, Math.PI),
        place(x, 0.32, z).multiply(new THREE.Matrix4().makeRotationY(f.direction.z * 6)),
        DARK_METAL,
        UP
      );
      break;
    }
    case "corner-spot": {
      const d = new THREE.Vector3(f.direction.x, f.direction.y, f.direction.z).normalize();
      const turn = new THREE.Matrix4().makeRotationFromQuaternion(
        new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d)
      );
      const along = (t: number) => place(x + d.x * t, y + d.y * t, z + d.z * t).multiply(turn);
      const ln: [number, number, number] = [Math.sign(d.x), 0, 0];
      cylinder(0.02, 0.02, 0.22, place(x - d.x * 0.06, y + 0.1, z - d.z * 0.06), DARK_METAL, ln);
      cylinder(0.1, 0.06, 0.2, along(0.04), DARK_METAL, ln);
      cylinder(0.085, 0.085, 0.01, along(0.142), glow(18), ln);
      break;
    }
  }
}
