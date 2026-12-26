/** The bore of a tunnel: a square-cut passage much narrower than its cell. Metres. */
export const TUNNEL = { half: 0.95, height: 2.3 };

/**
 * How a tunnel crosses its cell: 0 for none, 1 straight along z, 2 straight along
 * x, and 3-6 a quarter turn about one of the corners, 3 + x + 2z with x and z
 * saying which.
 */
export type TunnelCode = number;

/** The corner a bend goes around, as 0 or 1 on each axis. */
export const bendCorner = (code: TunnelCode): [number, number] => [(code - 3) & 1, (code - 3) >> 1];

/** Code for a cell entered and left on these sides, each a step like [1, 0]. */
export function tunnelCode(a: readonly [number, number], b: readonly [number, number]): TunnelCode {
  if (a[0] + b[0] === 0 && a[1] + b[1] === 0) return a[0] === 0 ? 1 : 2;
  return 3 + (a[0] + b[0] > 0 ? 1 : 0) + (a[1] + b[1] > 0 ? 2 : 0);
}

/**
 * A point in a tunnel cell from how far through it is, `u` metres of `cs`, and
 * how far across, `s`. Also says which way "across" points there.
 */
export function tunnelPoint(code: TunnelCode, cs: number, u: number, s: number): { x: number; z: number; ax: number; az: number } {
  if (code === 1) return { x: cs / 2 + s, z: u, ax: 1, az: 0 };
  if (code === 2) return { x: u, z: cs / 2 + s, ax: 0, az: 1 };
  const [kx, kz] = bendCorner(code);
  const angle = (u / cs) * (Math.PI / 2);
  const [ax, az] = [(kx ? -1 : 1) * Math.cos(angle), (kz ? -1 : 1) * Math.sin(angle)];
  return { x: kx * cs + ax * (cs / 2 + s), z: kz * cs + az * (cs / 2 + s), ax, az };
}

/** How far a point in a tunnel cell is from the middle of the passage. */
export function tunnelOffset(code: TunnelCode, cs: number, x: number, z: number): number {
  if (code === 1) return x - cs / 2;
  if (code === 2) return z - cs / 2;
  const [kx, kz] = bendCorner(code);
  return Math.hypot(x - kx * cs, z - kz * cs) - cs / 2;
}

/** Move a point in a tunnel cell in from the walls, if it is closer than `margin`. */
export function keepInTunnel(code: TunnelCode, cs: number, x: number, z: number, margin: number): [number, number] {
  const s = tunnelOffset(code, cs, x, z);
  const limit = TUNNEL.half - margin;
  if (Math.abs(s) <= limit) return [x, z];
  const by = Math.sign(s) * limit - s;
  if (code === 1) return [x + by, z];
  if (code === 2) return [x, z + by];
  const [kx, kz] = bendCorner(code);
  const [dx, dz] = [x - kx * cs, z - kz * cs];
  const scale = 1 + by / Math.max(1e-6, Math.hypot(dx, dz));
  return [kx * cs + dx * scale, kz * cs + dz * scale];
}
