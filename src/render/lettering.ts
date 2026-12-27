import * as THREE from "three";
import { GeometryBuffer } from "./geometryBuffer";
import { type Label } from "./furniture";
import { type LightmapAtlas } from "./lightmapAtlas";
import { type MazeLayout } from "./mazeLayout";

const FONT = '"Helvetica Neue", Helvetica, Arial, "Liberation Sans", sans-serif';
const SHEET = 2048;
const WHITE = { color: new THREE.Color("#ffffff"), roughness: 0.6 };

/** Writes on a rectangle of canvas, as large as will fit. */
export function write(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, w: number, h: number, paper: string, ink: string) {
  ctx.fillStyle = paper;
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = ink;
  const lines = text.split("\n");
  let size = (h * 0.86) / lines.length / 1.08;
  ctx.font = `600 ${size}px ${FONT}`;
  const widest = Math.max(...lines.map((l) => ctx.measureText(l).width));
  size *= Math.min(1, (w * 0.88) / widest);
  ctx.font = `600 ${size}px ${FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  lines.forEach((line, i) => ctx.fillText(line, x + w / 2, y + h / 2 + (i - (lines.length - 1) / 2) * size * 1.12 + size * 0.04));
}

export interface Written extends Label {
  /** Turn it about this point where the level bends. */
  pivot: [number, number];
}

/** Everything with words on it, on one sheet: the lit ones and the rest. */
export function letter(layout: MazeLayout, atlas: LightmapAtlas, labels: Written[]) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SHEET;
  const ctx = canvas.getContext("2d")!;
  const slots = new Map<string, [number, number, number, number]>();
  let [x, y, row] = [0, 0, 0];
  const buffers = { lit: new GeometryBuffer(layout, atlas), plain: new GeometryBuffer(layout, atlas) };
  for (const { text, corners, ink, paper, lit, placement, pivot } of labels) {
    const [w, h] = [Math.hypot(corners[1][0] - corners[0][0], corners[1][2] - corners[0][2]), corners[2][1] - corners[1][1]];
    const key = [text, ink, paper, (w / h).toFixed(2)].join("|");
    let slot = slots.get(key);
    if (!slot) {
      const tall = Math.min(256, Math.max(48, Math.round(h * 260)));
      const wide = Math.min(SHEET, Math.round((tall * w) / h));
      if (x + wide > SHEET) [x, y, row] = [0, y + row + 4, 0];
      if (y + tall > SHEET) continue; // enough has been said
      write(ctx, text, x, y, wide, tall, paper, ink);
      slot = [(x + 1) / SHEET, 1 - (y + tall - 1) / SHEET, (x + wide - 1) / SHEET, 1 - (y + 1) / SHEET];
      slots.set(key, slot);
      [x, row] = [x + wide + 4, Math.max(row, tall)];
    }
    const [u0, v0, u1, v1] = slot;
    const out = lit ? buffers.lit : buffers.plain;
    out.placement = placement;
    out.rigid = pivot;
    const [ax, az] = placement.point((corners[0][0] + corners[1][0]) / 2, corners[0][2] + 0.6);
    out.anchor = [ax, 0, az];
    out.quad(corners, [0, 0, 1], WHITE, [u0, v0, u1, v0, u1, v1, u0, v1]);
    out.placement = out.anchor = out.rigid = null;
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return { texture, lit: buffers.lit.empty ? null : buffers.lit.build(), plain: buffers.plain.empty ? null : buffers.plain.build() };
}

/** Lit from behind. */
export function makeLitMaterial(map: THREE.Texture): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({ map });
}
