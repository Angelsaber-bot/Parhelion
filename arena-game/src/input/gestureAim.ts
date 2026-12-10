import { motionDefaults, OneEuro } from './experimentalMotion.ts';
import {
  DEFAULT_FOUR_FINGERS,
  measureFourFingers, assessPose, type PoseTemplates, type HandPose,
  type HandPoint,
  type FourFingerThresholds
} from './gestureFourFingers.ts';

export const HAND_FRAME_TIMEOUT_MS = 180;
export const MAX_HAND_CAPTURE_AGE_MS = 350;
export const GESTURE_ADS_LOSS_MS = 900;
export function handFrameTimeout(latencyMs: number) {
  // Inference is single-flight. Its latency predicts when the next sample can arrive.
  return Math.min(400, Math.max(HAND_FRAME_TIMEOUT_MS, latencyMs * 1.4 + 45));
}
const JITTER_BAND = .0035;
const MAX_REFERENCE_GAP_MS = 1000;
const MAX_LINK_GAP_MS = 1500;
const MAX_LINKED_SWEEP_MS = 4000;
const MAX_LINKED_DISTANCE = .45;
const MAX_LINKED_PATH = .60;
const FINE_YAW_GAIN = 3;
const WIDE_YAW_GAIN = 17.3;
const FINE_TRAVEL = .045;
const GAIN_RAMP_TRAVEL = .14;
const SWEEP_REST_MS = 220;
const REVERSE_TRAVEL = .010;
type AimPalm = NonNullable<ReturnType<typeof measureAimPalm>> & { capturedAt: number; spread: boolean };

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

function palmDistance(previous: AimPalm, next: AimPalm) {
  const delta = palmDisplacement(previous, next);
  return Math.hypot(delta.x, delta.y / next.aspect);
}

function samePalm(previous: AimPalm, next: AimPalm, maxGap = MAX_REFERENCE_GAP_MS, maxDistance?: number) {
  const elapsed = next.capturedAt - previous.capturedAt;
  if (elapsed <= 0 || elapsed > maxGap ||
    !next.facing || next.facing !== previous.facing || Math.abs(next.aspect / previous.aspect - 1) > .08 ||
    next.size < previous.size * .67 || next.size > previous.size * 1.5) return false;
  const delta = palmDisplacement(previous, next);
  const size = Math.min(previous.size, next.size);
  if (Math.hypot(delta.x, delta.y / next.aspect) > (maxDistance ??
    Math.min(.22, Math.max(.18, 2 * size)))) return false;
  // A returning palm must translate as one hand; a changed silhouette cannot spend the old sweep gain.
  const consistent = next.anchors.filter((point, i) => {
    const from = previous.anchors[i];
    return Math.hypot(point.x - from.x - delta.x, (point.y - from.y - delta.y) / next.aspect) <= .32 * size;
  });
  return consistent.length >= 4;
}

/** Palm movement controls the view, while the joined four-finger pose controls fire. */
export class GestureAim {
  motion = { ...motionDefaults };
  private turnCenter?: AimPalm;
  private turnReady = false;
  private rateTurning = false;
  private turnFilter = new OneEuro();
  private clearRate() {
    this.turnCenter = undefined;
    this.turnReady = this.rateTurning = false;
    this.turnFilter.reset();
  }

  private hybridYaw(palm: AimPalm, fine: number) {
    const center = this.turnCenter;
    if (!center || !this.turnReady) {
      if (!palm.spread || !center || palmDistance(center,palm) > .09*center.size)
        this.turnCenter = palm.spread ? palm : undefined;
      else if (palm.capturedAt-center.capturedAt >= 100) this.turnReady = true;
      return;
    }
    const offset = palmDisplacement(center,palm).x / center.size;
    const active = Math.abs(offset) > this.motion.turnZone;
    if (active) {
      const filtered = this.turnFilter.update(offset,palm.capturedAt,3);
      const fraction = Math.min(1,Math.max(0,(Math.abs(filtered)-this.motion.turnZone)/.65));
      const dt = this.palm ? (palm.capturedAt-this.palm.capturedAt)/1000 : 0;
      if (dt > 0 && dt <= HAND_FRAME_TIMEOUT_MS/1000 && offset*filtered > 0)
        this.yaw += Math.sign(offset)*fraction*fraction*(3-2*fraction)*this.motion.maxSpeed*Math.PI/180*dt;
    } else {
      this.turnFilter.reset();
      if (!this.rateTurning) this.yaw += fine*FINE_YAW_GAIN*this.motion.sensitivity;
    }
    this.rateTurning = active;
  }

  templates: PoseTemplates = {};
  thresholds: FourFingerThresholds = DEFAULT_FOUR_FINGERS;
  private lastFrame = -Infinity;
  private palm?: AimPalm;
  private reference?: AimPalm;
  private trackedDuringGap = false;
  private lateChain?: { last: AimPalm; travel: number; count: number } | 'presenceOnly';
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
  pose: HandPose = 'unknown';
  observedPose: HandPose = 'unknown';
  assessment?: ReturnType<typeof assessPose>;
  measuredHand = false;
  private candidate: HandPose = 'unknown';
  private since = 0;
  private observations = 0;
  private lastPoseCapture = -Infinity;
  private confirmNextFire = false;
  private committed: HandPose = 'unknown';
  private edge?: 'fist' | 'victory' | 'thumbUp';

  takeAction() {
    const action = this.edge;
    this.edge = undefined;
    return action;
  }

  private observePose(pose: HandPose, capture: number) {
    if (pose !== this.candidate || capture - this.lastPoseCapture > 300) {
      this.candidate = pose;
      this.since = capture;
      this.observations = 0;
    }
    this.lastPoseCapture = capture;
    this.observations++;
    // A transition or a single uncertain frame cannot release a committed action.
    // A fist needs the longest confirmation because it spends an equipped utility.
    const dwell = pose === 'fist' ? 320 : pose === 'victory' || pose === 'thumbUp' ? 150 : 75;
    const stable = this.observations >= (pose === 'fist' ? 3 : 2) && capture - this.since >= dwell;
    const action = pose === 'fist' || pose === 'victory' || pose === 'thumbUp';
    this.pose = action && !stable ? 'unknown' : pose;
    if (stable && pose !== 'unknown' && this.committed !== pose) {
      this.committed = pose;
      if (action) this.edge = pose;
    }
  }

  get openPalm() { return this.palm?.spread === true; }

  reset() {
    this.clearRate();
    this.assessment = undefined;
    this.measuredHand = false;
    this.observedPose = this.pose = this.candidate = this.committed = 'unknown';
    this.edge = undefined;
    this.observations = 0;
    this.palm = this.origin = this.reference = undefined;
    this.settledX = this.settledY = this.horizontalRun = this.horizontalPeak = this.progressMark = 0;
    this.lastAdvanceAt = -Infinity;
    this.observedPause = false;
    this.trackedDuringGap = false;
    this.lateChain = undefined;
    this.lastFrame = -Infinity;
    this.yaw = this.pitch = 0;
    this.confirmNextFire = false;
    this.armed = this.held = this.pressed = false;
  }

  /** Keep an inactive stroke only as evidence. Suspended observations never emit motion or fire. */
  suspend(tracked: boolean) {
    if (this.motion.aiming === 'hybrid') { this.reset(); return; }
    this.assessment = undefined;
    this.measuredHand = false;
    this.observedPose = this.pose = this.candidate = this.committed = 'unknown';
    this.edge = undefined;
    const previous = this.palm ?? this.reference;
    if (!previous?.spread) { this.reset(); return; }
    this.reference = previous;
    this.palm = undefined;
    this.trackedDuringGap ||= tracked;
    this.yaw = this.pitch = 0;
    this.confirmNextFire = false;
    this.armed = this.held = this.pressed = false;
  }

  /** A late open hand can corroborate identity. Only fresh observations enter the motion estimator. */
  noteLateOpen(points: readonly HandPoint[], capturedAt: number, imageAspect?: number) {
    const start = this.reference;
    if (!start) return;
    const measured = measureAimPalm(points, imageAspect);
    const chain = this.lateChain;
    if (!measured || chain === 'presenceOnly' || capturedAt - start.capturedAt > MAX_LINKED_SWEEP_MS) {
      this.reset();
      return;
    }
    const next = { ...measured, capturedAt, spread: true };
    const previous = chain?.last ?? start;
    if (!samePalm(previous, next, MAX_LINK_GAP_MS)) {
      // One isolated open-hand detection is only evidence of presence. A short gap can
      // still be recovered by matching its two fresh endpoints independently of its position.
      if (!chain && samePalm(start, next, MAX_REFERENCE_GAP_MS, Infinity)) this.lateChain = 'presenceOnly';
      else this.reset();
      return;
    }
    const travel = (chain?.travel ?? 0) + palmDistance(previous, next);
    if (travel > MAX_LINKED_PATH) { this.reset(); return; }
    this.lateChain = { last: next, count: (chain?.count ?? 0) + 1, travel };
  }

  private canResume(palm: AimPalm) {
    const start = this.reference, chain = this.lateChain;
    if (!start || !this.trackedDuringGap || !palm.spread) return false;
    if ((!chain || chain === 'presenceOnly' || chain.count === 1) && samePalm(start, palm)) return true;
    return !!chain && chain !== 'presenceOnly' && samePalm(chain.last, palm, MAX_LINK_GAP_MS) &&
      chain.travel + palmDistance(chain.last, palm) <= MAX_LINKED_PATH &&
      samePalm(start, palm, MAX_LINKED_SWEEP_MS, MAX_LINKED_DISTANCE);
  }

  /** Receipt time drives holds; capture time bounds the distance between two accepted observations. */
  update(points: readonly HandPoint[] | null,
    receivedAtMs: number,
    imageAspect = 4 / 3,
    world?: readonly {
      x: number;
      y: number;
      z: number
    }[],
    maxGap = HAND_FRAME_TIMEOUT_MS,
    capture = receivedAtMs,
    verifyPalm = false) {
    if (!Number.isFinite(receivedAtMs) || receivedAtMs < this.lastFrame) return;
    if (!this.reference && receivedAtMs - this.lastFrame > maxGap) this.reset();
    this.lastFrame = receivedAtMs;
    const measured = points && measureAimPalm(points, imageAspect);
    if (!measured || !points) { this.loseTracking(receivedAtMs); return; }
    const pose = measureFourFingers(points, measured.aspect, world);
    if (!pose) { this.loseTracking(receivedAtMs); return; }
    const { x, y, aspect } = measured;
    const assessment = assessPose(pose, this.thresholds, this.templates, this.held, this.observedPose);
    const verified = assessment.pose;
    const recognized = verified === 'indexUp' ? 'unknown' : verified;
    const spread = recognized === 'open';
    const palm = { ...measured, capturedAt: capture, spread };
    const hybrid = this.motion.aiming === 'hybrid';
    if (hybrid && this.palm && !samePalm(this.palm,palm,HAND_FRAME_TIMEOUT_MS)) {
      this.loseTracking(receivedAtMs);
      return;
    }
    if (verifyPalm && this.palm && !samePalm(this.palm, palm)) this.loseTracking(receivedAtMs);
    const resumed = this.canResume(palm);
    if (this.reference && !resumed) this.loseTracking(receivedAtMs);
    this.reference = undefined;
    this.trackedDuringGap = false;
    this.lateChain = undefined;
    if (this.palm && Math.hypot(x - this.palm.x, (y - this.palm.y) / aspect) > Math.max(.5, 3 * this.palm.size)) {
      // The tracker can reacquire elsewhere without reporting an empty frame.
      this.loseTracking(receivedAtMs);
    }
    this.assessment = assessment;
    this.measuredHand = true;
    this.observedPose = recognized;
    if (!this.armed && !spread) return;
    this.observePose(recognized, capture);
    if (this.pose !== 'unknown' && recognized !== 'joined') this.confirmNextFire = false;
    if (recognized === 'unknown' && !pose.fingersReady) this.confirmNextFire = true;
    if (this.confirmNextFire && recognized === 'joined' && capture - this.since >= 75) this.confirmNextFire = false;
    if ((recognized === 'unknown' && !pose.fingersReady) || (recognized === 'joined' && this.confirmNextFire)) {
      this.pose = 'unknown';
      // Keep the confirmed edge latch through uncertain fingers. Re-anchor motion
      // after this gap without spending the previous sweep's gain.
      this.clearRate();
      this.palm = this.origin = undefined;
      this.yaw = this.pitch = this.settledX = this.settledY = 0;
      this.horizontalRun = this.horizontalPeak = this.progressMark = 0;
      this.held = this.pressed = false;
      return;
    }
    if (!this.origin) {
      this.origin = palm;
      if (hybrid) this.hybridYaw(palm,0);
    } else {
      const delta = palmDisplacement(this.origin, palm);
      const nextX = settledPosition(this.settledX, delta.x);
      const nextY = settledPosition(this.settledY, delta.y);
      // Physical right is decreasing unmirrored camera x and decreasing Arena yaw.
      if (hybrid) this.hybridYaw(palm,nextX-this.settledX);
      else this.moveHorizontally(nextX - this.settledX, capture);
      const dy = nextY - this.settledY;
      this.pitch -= (resumed ? Math.max(-.04, Math.min(.04, dy)) : dy) * 2.2 * (hybrid ? this.motion.sensitivity : 1);
      this.settledX = nextX;
      this.settledY = nextY;
    }
    this.palm = palm;

    if (spread) {
      this.armed = true;
    }
    if (recognized !== 'joined') {
      this.held = this.pressed = false;
    } else if (!this.held) {
      this.held = this.pressed = true;
    }
  }

  private moveHorizontally(delta: number, capturedAt: number) {
    if (delta === 0) { this.observeSweepRest(capturedAt); return; }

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
      this.observeSweepRest(capturedAt);
    } else {
      // Returning to the peak cancels the fine correction. Only new ground earns sweep gain.
      this.yaw += horizontalSweepAngle(this.horizontalRun) - horizontalSweepAngle(this.horizontalPeak) - previousOffset * FINE_YAW_GAIN;
      this.horizontalPeak = this.horizontalRun;
      if (!this.observedPause || Math.abs(this.horizontalPeak - this.progressMark) >= JITTER_BAND) {
        this.progressMark = this.horizontalPeak;
        this.lastAdvanceAt = capturedAt;
        this.observedPause = false;
      } else this.observeSweepRest(capturedAt);
    }
  }

  private observeSweepRest(capturedAt: number) {
    // A camera can deliver the same pose twice during one swipe. Only another
    // observation without meaningful progress can confirm that the hand rested.
    if (this.horizontalPeak === 0) return;
    if (this.observedPause && capturedAt - this.lastAdvanceAt >= SWEEP_REST_MS) {
      this.horizontalRun = this.horizontalPeak = this.progressMark = 0;
      this.observedPause = false;
    } else this.observedPause = true;
  }

  private loseTracking(atMs: number) {
    this.reset();
    this.lastFrame = atMs;
  }

  /** Deltas are radians in Arena convention. Releasing fire also cancels any unconsumed press. */
  sample(nowMs: number, maxGap = HAND_FRAME_TIMEOUT_MS) {
    if (this.palm && nowMs - this.lastFrame > maxGap) {
      this.suspend(false);
      this.lastFrame = nowMs;
    }
    const sample = {
      yaw: this.yaw, pitch: this.pitch,
      tracking: !!this.palm, fireHeld: this.held, firePressed: this.pressed,
    };
    this.yaw = this.pitch = 0;
    this.pressed = false;
    return sample;
  }
}
