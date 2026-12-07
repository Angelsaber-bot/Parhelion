import { DEFAULT_FOUR_FINGERS, measureFourFingers, type HandPoint, type FourFingerThresholds } from './gestureFourFingers.ts';

export const HAND_FRAME_TIMEOUT_MS = 180;
export const MAX_HAND_CAPTURE_AGE_MS = 350;
export function handFrameTimeout(latencyMs: number) {
  // Inference is single-flight. Its latency predicts when the next sample can arrive.
  return Math.min(400, Math.max(HAND_FRAME_TIMEOUT_MS, latencyMs * 1.4 + 45));
}
const JITTER_BAND = .0035;
const MAX_REFERENCE_GAP_MS = 1000;
const FINE_YAW_GAIN = 3;
const WIDE_YAW_GAIN = 17.3;
const FINE_TRAVEL = .045;
const GAIN_RAMP_TRAVEL = .14;
const SWEEP_REST_MS = 220;
const REVERSE_TRAVEL = .010;
type AimPalm = NonNullable<ReturnType<typeof measureAimPalm>> & { capturedAt: number };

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
  const anchors = [wrist, index, middle, ring, pinky].map(p => ({ x: p.x, y: p.y }));
  return { x, y, size, facing, aspect, anchors };
}

function settledPosition(previous: number, next: number) {
  const delta = next - previous;
  return Math.abs(delta) <= JITTER_BAND + Number.EPSILON ? previous : next - Math.sign(delta) * JITTER_BAND;
}

// Integrate horizontal gain over the uninterrupted one-way stroke in image-width units.
// Taking angle differences makes the same physical sweep turn equally far at any camera cadence.
function horizontalSweepAngle(travel: number) {
  const distance = Math.abs(travel);
  const beyondFine = Math.max(0, distance - FINE_TRAVEL);
  const ramp = Math.min(beyondFine, GAIN_RAMP_TRAVEL);
  const beyondRamp = beyondFine - ramp;
  const extraAngle = (WIDE_YAW_GAIN - FINE_YAW_GAIN) * (ramp * ramp / (2 * GAIN_RAMP_TRAVEL) + beyondRamp);
  return Math.sign(travel) * (FINE_YAW_GAIN * distance + extraAngle);
}

// Keep a fixed origin for the stroke. Median landmark displacement rejects isolated detector
// jumps, and holding the same pose cannot accumulate motion between camera observations.
function palmDisplacement(origin: AimPalm, palm: AimPalm) {
  function median(axis: 'x' | 'y') {
    const offsets = palm.anchors.map((point, i) => point[axis] - origin.anchors[i][axis]);
    offsets.sort((a, b) => a - b);
    return offsets[2];
  }
  return { x: median('x'), y: median('y') };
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
  private origin?: AimPalm;
  private settledX = 0;
  private settledY = 0;
  private horizontalRun = 0;
  private horizontalPeak = 0;
  private progressMark = 0;
  private lastAdvanceAt = -Infinity;
  private observedPause = false;
  private armed = false;
  private held = false;
  private pressed = false;

  reset() {
    this.palm = this.origin = this.reference = undefined;
    this.settledX = this.settledY = this.horizontalRun = this.horizontalPeak = this.progressMark = 0;
    this.lastAdvanceAt = -Infinity;
    this.observedPause = false;
    this.trackedDuringGap = false;
    this.lastFrame = -Infinity;
    this.yaw = this.pitch = 0;
    this.armed = this.held = this.pressed = false;
  }

  /** Clear pending motion and fire. A later fresh observation may recover a bounded delta. */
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
    if (!this.origin) {
      if (spread && reference && capture > reference.capturedAt && capture - reference.capturedAt <= MAX_REFERENCE_GAP_MS &&
          facing !== 0 && facing === reference.facing && palmSize >= reference.size * .67 && palmSize <= reference.size * 1.5) {
        const delta = palmDisplacement(reference, palm);
        const dx = settledPosition(0, delta.x), dy = settledPosition(0, delta.y);
        const travel = Math.hypot(dx, dy / aspect);
        if (travel <= Math.min(.2, Math.max(.12, 2 * Math.min(palmSize, reference.size)))) {
          // A single bounded relative turn between two fresh observations.
          const shift = Math.hypot(dx, dy);
          const fraction = shift > .04 ? .04 / shift : 1;
          this.yaw += dx * fraction * FINE_YAW_GAIN;
          this.pitch -= dy * fraction * 2.2;
        }
      }
      this.origin = palm;
    } else {
      const delta = palmDisplacement(this.origin, palm);
      const nextX = settledPosition(this.settledX, delta.x);
      const nextY = settledPosition(this.settledY, delta.y);
      // Physical right is decreasing unmirrored camera x and decreasing Arena yaw.
      this.moveHorizontally(nextX - this.settledX, capture);
      this.pitch -= (nextY - this.settledY) * 2.2;
      this.settledX = nextX;
      this.settledY = nextY;
    }
    this.palm = palm;

    if (spread) {
      this.armed = true;
      this.held = false;
    } else if (pose.gap <= this.thresholds.close && this.armed && !this.held) {
      this.held = this.pressed = true;
    }
  }

  private moveHorizontally(delta: number, capturedAt: number) {
    // An actual still or backward sample must have arrived; a slow inference alone is not a pause.
    if (this.observedPause && capturedAt - this.lastAdvanceAt >= SWEEP_REST_MS) {
      this.horizontalRun = this.horizontalPeak = this.progressMark = 0;
      this.observedPause = false;
    }
    if (delta === 0) { this.observedPause = true; return; }

    const direction = Math.sign(this.horizontalPeak || delta);
    const previousOffset = this.horizontalRun - this.horizontalPeak;
    this.horizontalRun += delta;
    const offset = this.horizontalRun - this.horizontalPeak;
    if (offset * direction < -REVERSE_TRAVEL) {
      // The reverse stroke starts at the old peak. Its initial fine counter-travel was already emitted.
      this.yaw += horizontalSweepAngle(offset) - previousOffset * FINE_YAW_GAIN;
      this.horizontalRun = this.horizontalPeak = this.progressMark = offset;
      this.lastAdvanceAt = capturedAt;
      this.observedPause = false;
    } else if (offset * direction <= 0) {
      this.yaw += delta * FINE_YAW_GAIN;
      this.observedPause = true;
    } else {
      // Returning to the peak cancels the fine correction. Only new ground earns sweep gain.
      this.yaw += horizontalSweepAngle(this.horizontalRun) - horizontalSweepAngle(this.horizontalPeak) - previousOffset * FINE_YAW_GAIN;
      this.horizontalPeak = this.horizontalRun;
      if (!this.observedPause || Math.abs(this.horizontalPeak - this.progressMark) >= JITTER_BAND) {
        this.progressMark = this.horizontalPeak;
        this.lastAdvanceAt = capturedAt;
        this.observedPause = false;
      }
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
