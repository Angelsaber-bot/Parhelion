import { classifyPose, loadFourFingers, measureFourFingers, verifyPose, type PoseTemplates, type HandPose } from './gestureFourFingers.ts';
import { HAND_FRAME_TIMEOUT_MS, measureAimPalm } from './gestureAim.ts';
import type { TrackedHand } from './handTracking.ts';

export type Center = { x: number; y: number };
export const dualDefaults = { deadZone: .024, hysteresis: .35, smoothing: 55 };
export type StickSettings = typeof dualDefaults;
export type Centers = { Left: Center; Right: Center };

// One neutral hold grants exactly one action. Unknown frames interrupt dwell
// without granting another edge. Loss requires a new neutral hold.
export class PoseLatch {
  private candidate: HandPose = 'unknown';
  private since = 0;
  private ready = false;

  reset() { this.candidate = 'unknown'; this.ready = false; }
  update(pose: HandPose, time: number) {
    if (this.candidate !== pose) {
      this.candidate = pose;
      this.since = time;
      return;
    }
    const dwell = time - this.since;
    if (pose === 'open' && dwell >= 75) this.ready = true;
    if (pose === 'unknown' || pose === 'joined' || pose === 'open') return;
    if (this.ready && dwell >= (pose === 'fist' ? 320 : 150)) {
      this.ready = false;
      return pose;
    }
  }
}

export class MovementHand {
  templates: PoseTemplates = {};
  thresholds = loadFourFingers();
  settings = { ...dualDefaults };
  calibrated?: Center;
  pose: HandPose = 'unknown';
  mx = 0;
  mz = 0;
  private center?: Center;
  private filtered = { x: 0, y: 0 };
  private last = -Infinity;
  private latch = new PoseLatch();

  reset() {
    this.center = undefined;
    this.mx = this.mz = this.filtered.x = this.filtered.y = 0;
    this.pose = 'unknown';
    this.last = -Infinity;
    this.latch.reset();
  }

  update(hand: TrackedHand | null, time: number, aspect: number) {
    if (time - this.last > HAND_FRAME_TIMEOUT_MS || time <= this.last) this.reset();
    const palm = hand && measureAimPalm(hand.points, aspect);
    if (!palm || !hand) { this.reset(); return; }
    this.pose = verifyPose(classifyPose(measureFourFingers(hand.points, aspect, hand.world), this.thresholds),
      this.templates, hand.points, aspect, hand.world);
    const action = this.latch.update(this.pose, time);
    const dt = time - this.last;
    this.last = time;
    if (!this.center && this.pose === 'open') {
      const c = this.calibrated;
      this.center = c && Math.hypot(palm.x - c.x, (palm.y - c.y) / aspect) < this.settings.deadZone ? c : palm;
    }
    if (!this.center) return;
    const { deadZone, hysteresis, smoothing } = this.settings;
    const blend = smoothing ? 1 - Math.exp(-dt / smoothing) : 1;
    const axis = (key: 'x' | 'y', delta: number, prior: number) => {
      const release = deadZone * (1 - hysteresis);
      if (Math.abs(delta) <= release) { this.filtered[key] = 0; return 0; }
      this.filtered[key] += blend * (delta - this.filtered[key]);
      const value = this.filtered[key];
      const threshold = prior === Math.sign(value) ? release : deadZone;
      return Math.abs(value) >= threshold ? Math.sign(value) : 0;
    };
    this.mx = axis('x', this.center.x - palm.x, this.mx);
    this.mz = axis('y', (this.center.y - palm.y) / aspect, this.mz);
    return action;
  }
}
