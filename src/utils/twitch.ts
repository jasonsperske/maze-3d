type Pose = [shake: number, nod: number, tilt: number];

/** Times a second, however few of them get drawn. */
const RATE = 240;
/** The fewest of those to show in one picture: a sixtieth of a second's worth. */
const FEWEST = 4;
const LONGEST = 48;

/**
 * A head that can't keep still: it snaps somewhere, sometimes stays there, and snaps somewhere else.
 * It does this at its own rate. What happened since the last picture is all there to be drawn in the
 * next one, so that a slow computer shows more of it at once, not less of it.
 */
export class Twitch {
  /** Radians: shaking it, nodding it, and putting it on one side. */
  at: Pose = [0, 0, 0];
  /** Where it has been, the latest last. */
  private trail: Pose[] = [[0, 0, 0]];
  /** How much of that is since the last picture. */
  private fresh = FEWEST;
  private to: Pose = [0, 0, 0];
  private until = 0;
  private owed = 0;

  /** True when it has snapped since the last time. */
  update(delta: number): boolean {
    this.owed += delta * RATE;
    const ticks = Math.min(LONGEST, Math.floor(this.owed));
    this.owed -= Math.floor(this.owed);
    let snapped = false;
    for (let i = 0; i < ticks; i++) snapped = this.tick() || snapped;
    this.fresh = Math.max(FEWEST, ticks);
    this.trail.splice(0, this.trail.length - LONGEST);
    return snapped;
  }

  private tick(): boolean {
    const any = (most: number) => (Math.random() * 2 - 1) * most;
    const snapped = --this.until < 0;
    if (snapped) {
      // Now and then it stops dead, and then it's worse
      this.until = Math.random() < 0.07 ? 24 + Math.random() * 24 : 3 + Math.random() * 9;
      this.to = [any(1.4), any(0.6), any(0.85)];
    }
    // All the way there in about three ticks, and never quite still when it is
    this.at = this.at.map((v, i) => v + (this.to[i] - v) * 0.5 + any(0.035)) as Pose;
    this.trail.push(this.at);
    return snapped;
  }

  /** Up to this many of the places it was on the way to where it is now, the latest first. */
  blur(most: number): Pose[] {
    const been = this.trail.slice(-this.fresh - 1, -1).reverse();
    if (been.length <= most) return been;
    return Array.from({ length: most }, (_, i) => been[Math.floor((i * been.length) / most)]);
  }
}

/** How much of each of those to show. */
export const BLUR = Array.from({ length: 8 }, (_, i) => 0.42 - i * 0.035);
