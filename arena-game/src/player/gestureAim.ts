import { DEFAULT_PINCH, pinchRatio, type HandPoint, type PinchThresholds } from './gesturePinch.ts';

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
  return previous + Math.sign(next - previous) * Math.max(0, Math.abs(next - previous) - JITTER_BAND);
}

function turnRate(displacement: number, start: number, ramp: number, maximum: number) {
  const strength = Math.min(1, Math.max(0, (Math.abs(displacement) - start) / ramp));
  return Math.sign(displacement) * maximum * strength * strength;
}

/** Palm movement controls the view, while independent fingertip separation controls fire. */
export class GestureAim {
  thresholds: PinchThresholds = DEFAULT_PINCH;
  private lastFrame = -Infinity;
  private lastIntegrated = -Infinity;
  private palm?: AimPalm;
  private reference?: AimPalm;
  private trackedDuringGap = false;
  private origin = { x: 0, y: 0 };
  private yaw = 0;
  private pitch = 0;
  private armed = false;
  private held = false;
  private pressed = false;

  reset() {
    this.palm = this.reference = undefined;
    this.trackedDuringGap = false;
    this.lastFrame = this.lastIntegrated = -Infinity;
    this.yaw = this.pitch = 0;
    this.armed = this.held = this.pressed = false;
  }

  /** Expire rate integration and all pinch state. Only a fresh observation can use this reference. */
  suspend(tracked: boolean) {
    const palm = this.palm ?? this.reference;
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
    this.integrate(receivedAtMs);
    this.lastFrame = receivedAtMs;
    const measured = points && measureAimPalm(points, imageAspect);
    if (!measured || !points) { this.loseTracking(receivedAtMs); return; }
    const { x, y, size: palmSize, facing, aspect } = measured;
    const palm = { ...measured, capturedAt: capture };
    if (!this.palm) {
      if (reference && capture > reference.capturedAt && capture - reference.capturedAt <= MAX_REFERENCE_GAP_MS &&
          facing !== 0 && facing === reference.facing && palmSize >= reference.size * .67 && palmSize <= reference.size * 1.5) {
        const dx = settledPosition(reference.x, x) - reference.x, dy = settledPosition(reference.y, y) - reference.y;
        const travel = Math.hypot(dx, dy / aspect);
        if (travel <= Math.min(.2, Math.max(.12, 2 * Math.min(palmSize, reference.size)))) {
          // A single bounded relative turn. Recenter the edge-turn origin at the fresh hand below.
          const shift = Math.hypot(dx, dy);
          const fraction = shift > .04 ? .04 / shift : 1;
          this.yaw += dx * fraction * 3;
          this.pitch -= dy * fraction * 2.2;
        }
      }
      this.palm = palm;
      this.origin = { x, y };
      this.lastIntegrated = receivedAtMs;
    } else {
      const nextX = settledPosition(this.palm.x, x);
      const nextY = settledPosition(this.palm.y, y);
      // Moving the hand right decreases camera x; looking right decreases Arena yaw.
      this.yaw += (nextX - this.palm.x) * 3;
      this.pitch -= (nextY - this.palm.y) * 2.2;
      this.palm = { ...palm, x: nextX, y: nextY };
    }

    const pinch = pinchRatio(points, aspect, world);
    if (pinch >= this.thresholds.release) {
      this.armed = true;
      this.held = false;
    } else if (pinch <= this.thresholds.close && this.armed && !this.held) {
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
  sample(nowMs: number, maxGap = HAND_FRAME_TIMEOUT_MS) {
    if (this.palm && nowMs - this.lastFrame > maxGap) this.loseTracking(nowMs);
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
