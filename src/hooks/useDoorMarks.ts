import { useEffect, useMemo, useState } from "react";
import { countArrival, readOrigins, readTally, takeLeft, wipeIfReset } from "../utils/doorTally";
import { type DoorEntry } from "../utils/doorUtils";

/** What is chalked on this level's doors, by door id. Counts the one they came in by. */
export function useDoorMarks(seed: number, doors: Array<Pick<DoorEntry, "id" | "dest_url">>) {
  // Read again on the way back in: a page left through a door can be shown as it was
  const [visit, setVisit] = useState(0);
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      takeLeft(); // They never got anywhere
      setVisit((n) => n + 1);
    };
    // They may have reset their seed since, here or in another tab
    const check = () => {
      if (document.visibilityState === "visible") wipeIfReset().then((wiped) => { if (wiped) setVisit((n) => n + 1); });
    };
    check();
    window.addEventListener("pageshow", onShow);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.removeEventListener("pageshow", onShow);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
  return useMemo(() => {
    void visit;
    // First, so that the stroke is there by the time they turn round
    countArrival(seed, doors);
    return { counts: readTally(seed), origins: readOrigins(seed) };
  }, [doors, seed, visit]);
}
