const WINDOW = 45; // frames per measurement
const SLOW = 1 / 45;
const FAST = 1 / 57;
const MIN_SCALE = 0.55;

/**
 * Trades scene resolution for frame rate. Drops quickly when frames run long,
 * climbs back cautiously, and gives up if shrinking doesn't help — then the
 * limit is the display or the CPU, and blurring the picture buys nothing.
 */
export class ResolutionGovernor {
  private scale = 1;
  private frames = 0;
  private elapsed = 0;
  private skip = 90; // ignore start-up: shader compiles and the light bake
  private calm = 0;
  private ceiling = 1;
  private before: { average: number; scale: number } | null = null;
  private settled = false;

  sample(delta: number): number {
    if (this.settled) return this.scale;
    if (this.skip > 0) {
      this.skip--;
      return this.scale;
    }
    // A hidden tab or a stall says nothing about rendering cost
    if (delta > 0.25) {
      this.frames = this.elapsed = 0;
      return this.scale;
    }
    this.frames++;
    this.elapsed += delta;
    if (this.frames < WINDOW) return this.scale;
    const average = this.elapsed / this.frames;
    this.frames = this.elapsed = 0;

    if (this.before && average > this.before.average * 0.95 && average > SLOW) {
      this.scale = this.before.scale;
      this.settled = true;
      return this.scale;
    }
    this.before = null;

    if (average > SLOW && this.scale > MIN_SCALE) {
      this.before = { average, scale: this.scale };
      if (this.calm < 0) this.ceiling = this.scale * 0.95; // the last climb was a mistake
      this.scale = Math.max(MIN_SCALE, this.scale * 0.84);
      this.calm = 0;
      this.skip = 5;
    } else if (average < FAST && this.scale < this.ceiling) {
      this.calm++;
      if (this.calm >= 6) {
        this.scale = Math.min(this.ceiling, this.scale * 1.1);
        this.calm = -2;
        this.skip = 5;
      }
    } else {
      this.calm = 0;
    }
    return this.scale;
  }
}
