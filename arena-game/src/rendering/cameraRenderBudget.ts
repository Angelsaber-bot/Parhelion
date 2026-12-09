import { MAX_HAND_CAPTURE_AGE_MS } from '../input/gestureAim.ts';

const scales = [1, .8, .6, .4];
const drawIntervals = [0, 25, 40, 65, 80, 100, 100];
const floor = scales.length - 1;
const sharedGpuLevel = drawIntervals.length - 1;
const maxQuietMs = 500;

// Only active while the player uses a camera in a live match. Simulation and HUD ticks remain independent.
export class CameraRenderBudget {
  private level = 0;
  private samplesSinceSlow = 2;
  private fast = 0;
  private lastDraw = -Infinity;
  private lastCompletion = -Infinity;
  private timelyResults = 0;
  get sharingGpu() { return this.level === sharedGpuLevel; }
  get scale() { return this.sharingGpu ? .28 : scales[Math.min(this.level, floor)]; }
  get limited() { return this.level > 0; }

  /** Returns true only when the render targets need resizing. */
  observe(age: number, tracked: boolean, now = performance.now()) {
    if (!Number.isFinite(age) || age < 0) return false;
    const before = this.scale;
    if (this.sharingGpu &&
      age <= MAX_HAND_CAPTURE_AGE_MS &&
      now - age >= Math.max(this.lastCompletion, this.lastDraw)) {
      this.timelyResults++;
    }
    const atFloor = this.level >= floor;
    const overBudget = atFloor ? tracked && age > MAX_HAND_CAPTURE_AGE_MS : age > 120;
    const canRecover = this.level > floor ? !tracked || age <= MAX_HAND_CAPTURE_AGE_MS - 25 : age < 45;
    // At the minimum scale, two expired poses in three observations warrant fewer GPU draws.
    // At higher scales, keep the requirement for consecutive slow frames.
    const repeatedSlow = overBudget && this.samplesSinceSlow <= (atFloor ? 1 : 0);
    this.samplesSinceSlow = overBudget ? 0 : Math.min(2, this.samplesSinceSlow + 1);
    this.fast = canRecover ? this.fast + 1 : 0;
    if (repeatedSlow || (!atFloor && age > 400)) {
      const step = !atFloor && age > 400 ? 2 : 1;
      // Ordinary late poses still adjust the draw interval. Sustained severe
      // contention needs complete inference slots once the scene is at minimum scale.
      if (atFloor && age > 1.5 * MAX_HAND_CAPTURE_AGE_MS) this.level = sharedGpuLevel;
      else if (!this.sharingGpu) this.level = Math.min(atFloor ? sharedGpuLevel - 1 : floor, this.level + step);
      this.samplesSinceSlow = 2;
    } else if (this.fast >= (this.sharingGpu && tracked ? 24 : this.level > floor ? 8 : 45)) {
      this.level = Math.max(0, this.level - 1);
      this.fast = 0;
    }
    return before !== this.scale;
  }
  drawCompleted(now: number) {
    this.lastCompletion = now;
    this.timelyResults = 0;
  }
  allowDraw(now: number) {
    if (now - this.lastDraw < drawIntervals[this.level]) return false;
    // On a slow GPU the previous draw may finish after the submission interval has elapsed.
    // Reserve one or two 60 Hz ticks after its fence signals before submitting more 3D work.
    const quietTicks = this.level - floor;
    if (quietTicks > 0 && now - this.lastCompletion < quietTicks * (1000 / 60)) return false;
    // Count only results captured after the previous draw completed. A worker
    // result for an overlapping capture cannot vouch for a free inference slot.
    // The deadline keeps the match visible even if the camera stops producing frames.
    if (this.sharingGpu &&
      this.timelyResults < 2 &&
      now - Math.max(this.lastDraw, this.lastCompletion) < maxQuietMs) return false;
    this.lastDraw = now;
    this.timelyResults = 0;
    return true;
  }
  reset() {
    const changed = this.limited;
    this.level = this.fast = 0;
    this.samplesSinceSlow = 2;
    this.timelyResults = 0;
    this.lastDraw = this.lastCompletion = -Infinity;
    return changed;
  }
}
