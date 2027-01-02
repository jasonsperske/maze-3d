import { seedIsCurrent, type DoorEntry } from "./doorUtils";

/** Which doors somebody has been through, and how often. Kept in their browser and nowhere else. */

const KEY = "maze3d_doors";
/** Which floor each door last opened from. */
const FROM_KEY = "maze3d_doors_from";
/** The floor this tab is on its way from. All the levels are one site, so the next one can read it. */
const LEFT_KEY = "maze3d_left";
/**
 * Which of the player's seeds at backrooms.zone the marks belong to. Reset it there
 * and every door leads somewhere else, so the marks are wrong. Empty if there were no
 * marks before the first seed; missing if there were, and nobody knows whose they are.
 */
const SEED_KEY = "maze3d_seed";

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

function put<T>(key: string, place: string, id: string, value: (was: T | undefined) => T): void {
  const all = readAll<T>(key);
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

const addStroke = (place: string, id: string) => put<number>(KEY, place, id, (was) => (Number(was) || 0) + 1);

/** Everything wiped off, ready for the doors of another seed. */
function wipe(seed: string): void {
  localStorage.removeItem(KEY);
  localStorage.removeItem(FROM_KEY);
  localStorage.setItem(SEED_KEY, seed);
}

/** What the lift would call this floor: "12 hotel", even if it isn't really. Its number too, because there are two houses. */
function floorName(): string | null {
  const [, level, name] = window.location.pathname.match(/^\/(?:(?:level|sinister)\/([^/]+)|map)\/([^/]+)/) ?? [];
  if (!name) return null;
  try {
    return [level, decodeURIComponent(name)].filter(Boolean).join(" ").replace(/[-_\s]+/g, " ");
  } catch {
    return null;
  }
}

/** The door somebody left by, and the name of the floor it's on. */
interface Left {
  name: string | null;
  place: string;
  door: string;
}

/** Count the door they're leaving by, and remember it for whichever door comes next. */
export function countDeparture(seed: number, door: string): void {
  const left: Left = { name: floorName(), place: placeOf(seed), door };
  addStroke(left.place, door);
  try {
    sessionStorage.setItem(LEFT_KEY, JSON.stringify(left));
  } catch {
    // The next door won't say
  }
}

/** Where the player was just now, if they left by a door. Only good for one arrival. */
export function takeLeft(): Left | null {
  try {
    const left = JSON.parse(sessionStorage.getItem(LEFT_KEY) ?? "null");
    sessionStorage.removeItem(LEFT_KEY);
    return left && typeof left === "object" ? left : null;
  } catch {
    return null;
  }
}

/** Takes the seed off the address, where it would otherwise be copied along with a link. */
function takeSeed(): string | null {
  const seed = new URLSearchParams(window.location.hash.slice(1)).get("bz_seed");
  if (seed) window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
  return seed;
}

/** Wipe the marks if they were made on another seed's doors. */
function settleSeed(seed: string | null, left: Left | null): void {
  try {
    const known = localStorage.getItem(SEED_KEY);
    if (!seed) {
      if (known === null && !localStorage.getItem(KEY)) localStorage.setItem(SEED_KEY, "");
    } else if (known === "") localStorage.setItem(SEED_KEY, seed);
    else if (known !== seed) {
      wipe(seed);
      // The door they just left by is one of the new ones
      if (left) addStroke(left.place, left.door);
    }
  } catch {
    // Then there are no marks either
  }
}

/** Ask whether the marks are still about the same doors. True if they weren't, and are gone. */
export async function wipeIfReset(): Promise<boolean> {
  try {
    const seed = localStorage.getItem(SEED_KEY);
    if (!seed || (await seedIsCurrent(seed)) || localStorage.getItem(SEED_KEY) !== seed) return false;
    wipe("");
    return true;
  } catch {
    return false; // Nobody at the desk. Leave them.
  }
}

let arrived = false;

/** Count the door the player has just come in by, if that's how they got here. */
export function countArrival(seed: number, doors: Array<Pick<DoorEntry, "id" | "dest_url">>): void {
  if (arrived) return;
  arrived = true;
  const left = takeLeft();
  settleSeed(takeSeed(), left);
  // Reloading the page, or going back to it, isn't coming through the door again
  const [entry] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  if (entry && entry.type !== "navigate") return;
  const hashOf = (url: string) => new URL(url).searchParams.get("hash");
  const here = hashOf(window.location.href);
  const door = here && doors.find((d) => hashOf(d.dest_url) === here);
  if (!door) return;
  addStroke(placeOf(seed), door.id);
  const name = left?.name;
  if (name) put<string>(FROM_KEY, placeOf(seed), door.id, () => name);
}
