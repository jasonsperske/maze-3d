/**
 * The door somebody is standing at, if they are. Nothing opens until they say so:
 * E on a keyboard, either trigger in a headset. Whatever moves the player offers it,
 * and whatever listens for the key takes it up.
 */

type Open = () => void;

let offered: { door: unknown; open: Open } | null = null;
let openedAt = -Infinity;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((f) => f());

/** Say which door is in reach, every frame. `door` is only compared with the last one. */
export function offerDoor(door: unknown, open: Open): void {
  const same = offered?.door === door;
  offered = { door, open };
  if (!same) changed();
}

export function withdrawDoor(): void {
  if (!offered) return;
  offered = null;
  changed();
}

/** Open the door in reach. False if there isn't one. */
export function openDoor(): boolean {
  if (!offered) return false;
  // It takes a moment to go anywhere, and people press things twice
  if (performance.now() - openedAt > 1500) {
    openedAt = performance.now();
    offered.open();
  }
  return true;
}

export const doorInReach = () => offered !== null;

export function onDoorInReach(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
