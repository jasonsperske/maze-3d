import { type DoorEntry } from "./doorUtils";

/** Which doors somebody has been through, and how often. Kept in their browser and nowhere else. */

const KEY = "maze3d_doors";
/** Which floor each door last opened from. */
const FROM_KEY = "maze3d_doors_from";
/** The floor this tab is on its way from. All the levels are one site, so the next one can read it. */
const LEFT_KEY = "maze3d_left";

/** Times through each door, in or out, by id. */
export type DoorTally = Record<string, number>;

/** The same level with another seed is another set of doors. */
const placeOf = (seed: number) => `${window.location.pathname.replace(/(\/index\.html)?\/*$/, "")}#${seed}`;

function readAll<T>(key: string): Record<string, Record<string, T>> {
  try {
    const all = JSON.parse(localStorage.getItem(key) ?? "{}");
    return all && typeof all === "object" && !Array.isArray(all) ? all : {};
  } catch {
    return {};
  }
}

function put<T>(key: string, seed: number, id: string, value: (was: T | undefined) => T): void {
  const all = readAll<T>(key);
  const place = placeOf(seed);
  try {
    localStorage.setItem(key, JSON.stringify({ ...all, [place]: { ...all[place], [id]: value(all[place]?.[id]) } }));
  } catch {
    // Nowhere to write it down. The door still opens.
  }
}

export function readTally(seed: number): DoorTally {
  return readAll<number>(KEY)[placeOf(seed)] ?? {};
}

/** The name of the floor each door last opened from, by door id. */
export function readOrigins(seed: number): Record<string, string> {
  return readAll<string>(FROM_KEY)[placeOf(seed)] ?? {};
}

export function countDoor(seed: number, id: string): void {
  put<number>(KEY, seed, id, (was) => (Number(was) || 0) + 1);
}

/** What the lift would call this floor: "12 hotel". Its number too, because there are two houses. */
function floorName(): string | null {
  const [, level, name] = window.location.pathname.match(/^\/(?:level\/([^/]+)|map)\/([^/]+)/) ?? [];
  if (!name) return null;
  try {
    return [level, decodeURIComponent(name)].filter(Boolean).join(" ").replace(/[-_\s]+/g, " ");
  } catch {
    return null;
  }
}

/** Remember which floor this was, for whichever door comes next. */
export function leaveFloor(): void {
  const name = floorName();
  try {
    if (name) sessionStorage.setItem(LEFT_KEY, name);
  } catch {
    // The next door won't say
  }
}

/** Where the player was just now, if they left by a door. Only good for one arrival. */
export function takeLeft(): string | null {
  try {
    const name = sessionStorage.getItem(LEFT_KEY);
    sessionStorage.removeItem(LEFT_KEY);
    return name;
  } catch {
    return null;
  }
}

let arrived = false;

/** Count the door the player has just come in by, if that's how they got here. */
export function countArrival(seed: number, doors: DoorEntry[]): void {
  if (arrived) return;
  arrived = true;
  const from = takeLeft();
  // Reloading the page, or going back to it, isn't coming through the door again
  const [entry] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  if (entry && entry.type !== "navigate") return;
  const hashOf = (url: string) => new URL(url).searchParams.get("hash");
  const here = hashOf(window.location.href);
  const door = here && doors.find((d) => hashOf(d.dest_url) === here);
  if (!door) return;
  countDoor(seed, door.id);
  if (from) put<string>(FROM_KEY, seed, door.id, () => from);
}
