import { DEFAULT_FOUR_FINGERS, measureFourFingers, type HandPoint, type FourFingerThresholds } from './gestureFourFingers.ts';

export const HAND_FRAME_TIMEOUT_MS = 180;
export const MAX_HAND_CAPTURE_AGE_MS = 350;
export function handFrameTimeout(latencyMs: number) {
  // Inference is single-flight. Its latency predicts when the next sample can arrive.
  return Math.min(400, Math.max(HAND_FRAME_TIMEOUT_MS, latencyMs * 1.4 + 45));
}
const JITTER_BAND = .0035;
const MAX_REFERENCE_GAP_MS = 1000;
type AimPalm = { x: number; y: number; size: number; facing: number; capturedAt: number };

// Only the wrist and knuckles steer. A collapsed or invalid skeleton represents a tracking loss.
export function measureAimPalm(points: readonly HandPoint[], imageAspect = 4 / 3) {
  if (points.length !== 21 || !points.every(p => p && Number.isFinite(p.x) && Number.isFinite(p.y))) return;
  const wrist = points[0], index = points[5], middle = points[9], ring = points[13], pinky = points[17];
  const x = (wrist.x + index.x + middle.x + ring.x + pinky.x) / 5;
  const y = (wrist.y + index.y + middle.y + ring.y + pinky.y) / 5;
  const aspect = Number.isFinite(imageAspect) && imageAspect > 0 ? imageAspect : 4 / 3;
  const distance = (a: HandPoint, b: HandPoint) => Math.hypot(a.x - b.x, (a.y - b.y) / aspect);
  const size = Math.max(distance(index, pinky), .75 * distance(wrist, middle));
  if (size < .025) return;
  const facing = Math.sign((index.x - wrist.x) * (pinky.y - wrist.y) - (pinky.x - wrist.x) * (index.y - wrist.y));
  return { x, y, size, facing, aspect };
}

function settledPosition(previous: number, next: number) {
  const delta = next - previous;
  return Math.abs(delta) <= JITTER_BAND + Number.EPSILON ? previous : next - Math.sign(delta) * JITTER_BAND;
}

/** Palm movement controls the view, while the joined four-finger pose controls fire. */
export class GestureAim {
  thresholds: FourFingerThresholds = DEFAULT_FOUR_FINGERS;
  private lastFrame = -Infinity;
  private palm?: AimPalm;
  private reference?: AimPalm;
  private trackedDuringGap = false;
  private yaw = 0;
  private pitch = 0;
  private steering = false;
  private armed = false;
  private held = false;
  private pressed = false;

  reset() {
    this.palm = this.reference = undefined;
    this.trackedDuringGap = false;
    this.lastFrame = -Infinity;
    this.yaw = this.pitch = 0;
    this.steering = this.armed = this.held = this.pressed = false;
  }

  /** Clear pending motion and fire. A later fresh observation may recover a bounded delta. */
  suspend(tracked: boolean) {
    const palm = this.steering ? this.palm : this.reference;
    const continuous = tracked || this.trackedDuringGap;
    this.reset();
    this.reference = palm;
    this.trackedDuringGap = continuous;
  }

  /** Receipt time drives holds; capture time bounds the distance between two accepted observations. */
  update(points: readonly HandPoint[] | null, receivedAtMs: number, imageAspect = 4 / 3, world?: readonly { x: number; y: number; z: number }[], maxGap = HAND_FRAME_TIMEOUT_MS, capture = receivedAtMs) {
    if (!Number.isFinite(receivedAtMs) || receivedAtMs < this.lastFrame) return;
    const reference = this.trackedDuringGap ? this.reference : undefined;
    this.reference = undefined;
    this.trackedDuringGap = false;
    if (receivedAtMs - this.lastFrame > maxGap) this.reset();
    this.lastFrame = receivedAtMs;
    const measured = points && measureAimPalm(points, imageAspect);
    if (!measured || !points) { this.loseTracking(receivedAtMs); return; }
    const pose = measureFourFingers(points, measured.aspect, world);
    if (!pose?.fingersReady) { this.loseTracking(receivedAtMs); return; }
    const { x, y, size: palmSize, facing, aspect } = measured;
    const palm = { ...measured, capturedAt: capture };
    if (this.palm && Math.hypot(x - this.palm.x, (y - this.palm.y) / aspect) > Math.max(.5, 3 * this.palm.size)) {
      // The tracker can reacquire elsewhere without reporting an empty frame.
      this.loseTracking(receivedAtMs);
    }
    const spread = pose.gap >= this.thresholds.release;
    if (!this.armed && !spread) { this.loseTracking(receivedAtMs); return; }
    if (!this.palm || !spread || !this.steering) {
      // Fire holds the last view direction. Reopening at a new hand position starts a fresh stroke.
      if (!this.palm && spread && reference && capture > reference.capturedAt && capture - reference.capturedAt <= MAX_REFERENCE_GAP_MS &&
          facing !== 0 && facing === reference.facing && palmSize >= reference.size * .67 && palmSize <= reference.size * 1.5) {
        const dx = settledPosition(reference.x, x) - reference.x, dy = settledPosition(reference.y, y) - reference.y;
        const travel = Math.hypot(dx, dy / aspect);
        if (travel <= Math.min(.2, Math.max(.12, 2 * Math.min(palmSize, reference.size)))) {
          // A single bounded relative turn between two fresh observations.
          const shift = Math.hypot(dx, dy);
          const fraction = shift > .04 ? .04 / shift : 1;
          this.yaw += dx * fraction * 3;
          this.pitch -= dy * fraction * 2.2;
        }
      }
      this.palm = palm;
    } else {
      const nextX = settledPosition(this.palm.x, x);
      const nextY = settledPosition(this.palm.y, y);
      // Moving the hand right decreases camera x; looking right decreases Arena yaw.
      this.yaw += (nextX - this.palm.x) * 3;
      this.pitch -= (nextY - this.palm.y) * 2.2;
      this.palm = { ...palm, x: nextX, y: nextY };
    }

    this.steering = spread;
    if (spread) {
      this.armed = true;
      this.held = false;
    } else if (pose.gap <= this.thresholds.close && this.armed && !this.held) {
      this.held = this.pressed = true;
    }
  }

  private loseTracking(atMs: number) {
    this.reset();
    this.lastFrame = atMs;
  }

  /** Deltas are radians in Arena convention. A short firing pose is reported once, even between ticks. */
  sample(nowMs: number, maxGap = HAND_FRAME_TIMEOUT_MS) {
    if (this.palm && nowMs - this.lastFrame > maxGap) this.loseTracking(nowMs);
    const sample = {
      yaw: this.yaw, pitch: this.pitch,
      tracking: !!this.palm, fireHeld: this.held, firePressed: this.pressed,
    };
    this.yaw = this.pitch = 0;
    this.pressed = false;
    return sample;
  }
}
