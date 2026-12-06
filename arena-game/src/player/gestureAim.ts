/** Raw, unmirrored image coordinates from the hand tracker. */
interface HandPoint { x: number; y: number; z?: number }

export const HAND_FRAME_TIMEOUT_MS = 180;
const JITTER_BAND = .0035;

function settledPosition(previous: number, next: number) {
  return previous + Math.sign(next - previous) * Math.max(0, Math.abs(next - previous) - JITTER_BAND);
}

function turnRate(displacement: number, start: number, ramp: number, maximum: number) {
  const strength = Math.min(1, Math.max(0, (Math.abs(displacement) - start) / ramp));
  return Math.sign(displacement) * maximum * strength * strength;
}

/** Palm movement controls the view, while independent fingertip separation controls fire. */
export class GestureAim {
  private lastFrame = -Infinity;
  private lastIntegrated = -Infinity;
  private palm?: { x: number; y: number };
  private origin = { x: 0, y: 0 };
  private yaw = 0;
  private pitch = 0;
  private armed = false;
  private held = false;
  private pressed = false;

  reset() {
    this.palm = undefined;
    this.lastFrame = this.lastIntegrated = -Infinity;
    this.yaw = this.pitch = 0;
    this.armed = this.held = this.pressed = false;
  }

  /** Timestamps use the same monotonic clock as sample(). Each observed loss releases fire. */
  update(points: readonly HandPoint[] | null, capturedAtMs: number, imageAspect = 4 / 3, world?: readonly { x: number; y: number; z: number }[]) {
    if (!Number.isFinite(capturedAtMs) || capturedAtMs < this.lastFrame) return;
    if (capturedAtMs - this.lastFrame > HAND_FRAME_TIMEOUT_MS) this.reset();
    this.integrate(capturedAtMs);
    this.lastFrame = capturedAtMs;
    if (points?.length !== 21 || !points.every(p => p && Number.isFinite(p.x) && Number.isFinite(p.y))) {
      this.loseTracking(capturedAtMs);
      return;
    }

    // The thumb and index tips never contribute to the aim point.
    const wrist = points[0], index = points[5], middle = points[9], ring = points[13], pinky = points[17];
    const x = (wrist.x + index.x + middle.x + ring.x + pinky.x) / 5;
    const y = (wrist.y + index.y + middle.y + ring.y + pinky.y) / 5;
    const aspect = Number.isFinite(imageAspect) && imageAspect > 0 ? imageAspect : 4 / 3;
    const distance = (a: HandPoint, b: HandPoint) => Math.hypot(a.x - b.x, (a.y - b.y) / aspect);
    const palmSize = Math.max(distance(index, pinky), .75 * distance(wrist, middle));
    if (palmSize < .025) {
      this.loseTracking(capturedAtMs);
      return;
    }

    if (!this.palm) {
      this.palm = { x, y };
      this.origin = { x, y };
      this.lastIntegrated = capturedAtMs;
    } else {
      const nextX = settledPosition(this.palm.x, x);
      const nextY = settledPosition(this.palm.y, y);
      // Moving the hand right decreases camera x; looking right decreases Arena yaw.
      this.yaw += (nextX - this.palm.x) * 3;
      this.pitch -= (nextY - this.palm.y) * 2.2;
      this.palm = { x: nextX, y: nextY };
    }

    let pinch = distance(points[4], points[8]) / palmSize;
    if (world?.length === 21) {
      const dist = (i: number, j: number) => Math.hypot(world[i].x - world[j].x, world[i].y - world[j].y, world[i].z - world[j].z);
      const span = Math.max(dist(5, 17), .75 * dist(0, 9));
      const spatial = dist(4, 8) / span;
      if (span > .015 && Number.isFinite(spatial)) pinch = spatial;
    }
    if (pinch >= .47) {
      this.armed = true;
      this.held = false;
    } else if (pinch <= .26 && this.armed && !this.held) {
      this.held = this.pressed = true;
    }
  }

  private loseTracking(atMs: number) {
    this.reset();
    this.lastFrame = atMs;
  }

  private integrate(nowMs: number) {
    if (!this.palm || nowMs <= this.lastIntegrated) return;
    const seconds = Math.min(50, nowMs - this.lastIntegrated) / 1000;
    this.lastIntegrated = nowMs;
    this.yaw += seconds * turnRate(this.palm.x - this.origin.x, .17, .16, 2.8);
    this.pitch -= seconds * turnRate(this.palm.y - this.origin.y, .17, .16, 1.7);
  }

  /** Deltas are radians in Arena convention. A short pinch is reported once, even between ticks. */
  sample(nowMs: number) {
    if (this.palm && nowMs - this.lastFrame > HAND_FRAME_TIMEOUT_MS) this.loseTracking(nowMs);
    this.integrate(nowMs);
    const sample = {
      yaw: this.yaw, pitch: this.pitch,
      tracking: !!this.palm, fireHeld: this.held, firePressed: this.pressed,
    };
    this.yaw = this.pitch = 0;
    this.pressed = false;
    return sample;
  }
}
