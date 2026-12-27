/** Which doors somebody has been through, and how often. Kept in their browser and nowhere else. */

const KEY = "maze3d_doors";

/** Times through each door, by id. */
export type DoorTally = Record<string, number>;

/** The same level with another seed is another set of doors. */
const placeOf = (seed: number) => `${window.location.pathname.replace(/(\/index\.html)?\/*$/, "")}#${seed}`;

function readAll(): Record<string, DoorTally> {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return all && typeof all === "object" && !Array.isArray(all) ? all : {};
  } catch {
    return {};
  }
}

export function readTally(seed: number): DoorTally {
  return readAll()[placeOf(seed)] ?? {};
}

export function countDoor(seed: number, id: string): void {
  const all = readAll();
  const place = placeOf(seed);
  const here = all[place] ?? {};
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...all, [place]: { ...here, [id]: (Number(here[id]) || 0) + 1 } }));
  } catch {
    // Nowhere to write it down. The door still opens.
  }
}
