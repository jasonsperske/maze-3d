import { type DoorEntry } from "./doorUtils";

/** Which doors somebody has been through, and how often. Kept in their browser and nowhere else. */

const KEY = "maze3d_doors";

/** Times through each door, in or out, by id. */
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

let arrived = false;

/** Count the door the player has just come in by, if that's how they got here. */
export function countArrival(seed: number, doors: DoorEntry[]): void {
  if (arrived) return;
  arrived = true;
  // Reloading the page, or going back to it, isn't coming through the door again
  const [entry] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  if (entry && entry.type !== "navigate") return;
  const hashOf = (url: string) => new URL(url).searchParams.get("hash");
  const here = hashOf(window.location.href);
  const door = here && doors.find((d) => hashOf(d.dest_url) === here);
  if (door) countDoor(seed, door.id);
}
