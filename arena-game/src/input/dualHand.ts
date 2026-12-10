import { ExperimentalStick, motionDefaults, palmNormal } from './experimentalMotion.ts';
import { assessPose, DEFAULT_FOUR_FINGERS, measureFourFingers, type PoseTemplates, type HandPose } from './gestureFourFingers.ts';
import { HAND_FRAME_TIMEOUT_MS } from './gestureAim.ts';
import type { TrackedHand } from './handTracking.ts';

export type Center = { x: number; y: number; size: number; palmX?: number; palmY?: number };
export const dualDefaults = { deadZone: .018, hysteresis: .30, smoothing: 20 };
export type StickSettings = typeof dualDefaults;
export type Centers = { Left: Center; Right?: { x: number; y: number } };

// The wrist stays put when the fingers curl or the knuckles rotate around it.
// Use the projected metric palm bones (including estimated depth) for scale.
export function stickPalm(hand: TrackedHand, aspect: number): Center | undefined {
  const p = hand.points;
  if (p.length !== 21 || !p.every(v => v && Number.isFinite(v.x + v.y)) || !(aspect > 0)) return;
  const bone = (a: number,b: number) => Math.hypot(p[a].x-p[b].x,(p[a].y-p[b].y)/aspect,(p[a].z ?? 0)-(p[b].z ?? 0));
  const size = Math.max(bone(5,17), .8*bone(0,9));
  if (!(size >= .025 && size <= .65)) return;
  const anchors = [p[0],p[5],p[9],p[13],p[17]];
  return { x: p[0].x, y: p[0].y, size,
    palmX: anchors.reduce((v,a) => v+a.x,0)/5, palmY: anchors.reduce((v,a) => v+a.y,0)/5 };
}

function displacement(center: Center, palm: Center, key: 'x' | 'y') {
  const common = (a: number,b: number) => Math.sign(a) === Math.sign(b)
    ? Math.sign(a)*Math.min(Math.abs(a),Math.abs(b)) : 0;
  const delta = (before: number,now: number) => common(before-now,
    .5+(before-.5)*palm.size/center.size-now);
  const wrist = delta(center[key],palm[key]);
  const anchor = key === 'x' ? 'palmX' : 'palmY';
  const from = center[anchor], to = palm[anchor];
  // Rotation can swing the wrist around the palm or the knuckles around the
  // wrist. Translation and perspective-corrected translation must agree at both.
  return from === undefined || to === undefined ? wrist : common(wrist,delta(from,to));
}

export class PoseLatch {
  private candidate: HandPose = 'unknown';
  private since = 0;
  private count = 0;
  private ready = false;
  display: HandPose = 'unknown';

  reset() { this.display = this.candidate = 'unknown'; this.count = 0; this.ready = false; }
  update(pose: HandPose, time: number) {
    if (this.candidate !== pose) {
      this.candidate = pose;
      this.since = time;
      this.count = 0;
    }
    this.count++;
    const dwell = time - this.since;
    this.display = pose === 'open' || pose === 'joined' || (this.count >= 2 && dwell >= 65) ? pose : 'unknown';
    if (pose === 'open' && this.count >= 2 && dwell >= 70) this.ready = true;
    if (pose === 'unknown' || pose === 'joined' || pose === 'open') return;
    if (this.ready && this.count >= 3 && dwell >= (pose === 'fist' ? 320 : 130)) {
      this.ready = false;
      return pose;
    }
  }
}

// Use a fixed observation window. Comparing to the first sample prevents a
// series of individually small movements from walking the neutral point away.
export class NeutralHold {
  private start?: Center;
  private since = 0;
  private sum = { x: 0, y: 0, size: 0, palmX: 0, palmY: 0 };
  private count = 0;
  reset() { this.start = undefined; this.count = 0; }
  sample(p: Center, time: number, aspect: number) {
    if (!this.start || Math.hypot(p.x-this.start.x,(p.y-this.start.y)/aspect) > .09*p.size ||
        Math.hypot((p.palmX ?? p.x)-(this.start.palmX ?? this.start.x),
          ((p.palmY ?? p.y)-(this.start.palmY ?? this.start.y))/aspect) > .09*p.size ||
        Math.abs(p.size/this.start.size-1) > .10) {
      this.start = p; this.since = time; this.count = 0;
      this.sum = { x: 0, y: 0, size: 0, palmX: 0, palmY: 0 };
    }
    this.sum.palmX += p.palmX ?? p.x; this.sum.palmY += p.palmY ?? p.y;
    this.sum.x += p.x; this.sum.y += p.y; this.sum.size += p.size; this.count++;
    if (this.count >= 3 && time-this.since >= 100) {
      return { x: this.sum.x/this.count, y: this.sum.y/this.count, size: this.sum.size/this.count,
        palmX: this.sum.palmX/this.count, palmY: this.sum.palmY/this.count };
    }
  }
}

export class MovementHand {
  templates: PoseTemplates = {};
  assessment?: ReturnType<typeof assessPose>;
  thresholds = DEFAULT_FOUR_FINGERS;
  settings = { ...dualDefaults };
  calibrated?: Center;
  motion = { ...motionDefaults };
  private experimental = new ExperimentalStick();
  private recentered?: Center;
  private afterStop = false;
  clearCalibrationOverride() { this.recentered = undefined; this.afterStop = false; }

  pose: HandPose = 'unknown';
  mx = 0;
  mz = 0;
  private center?: Center;
  private neutral = new NeutralHold();
  private filtered = { x: 0, y: 0 };
  private last = -Infinity;
  private latch = new PoseLatch();

  reset() {
    this.center = undefined;
    this.experimental.reset();
    this.neutral.reset();
    this.mx = this.mz = this.filtered.x = this.filtered.y = 0;
    this.pose = 'unknown';
    this.assessment = undefined;
    this.last = -Infinity;
    this.latch.reset();
  }

  update(hand: TrackedHand | null, time: number, aspect: number) {
    if (!Number.isFinite(time) || time <= this.last) { this.reset(); return; }
    if (time - this.last > HAND_FRAME_TIMEOUT_MS) this.reset();
    const palm = hand && stickPalm(hand, aspect);
    const geometry = hand && measureFourFingers(hand.points, aspect, hand.world);
    if (!palm) { this.reset(); return; }
    const measured = geometry ?? undefined;
    const assessment = assessPose(measured,this.thresholds,this.templates,this.pose === 'joined',this.pose);
    this.assessment = assessment;
    this.pose = assessment.pose;
    if (this.pose === 'joined') {
      this.reset();
      this.assessment = assessment;
      this.pose = 'joined';
      this.afterStop = true;
      this.last = time;
      return;
    }
    const mode = this.motion.movement;
    const hasDepth = geometry?.signature.spatial || hand?.points.every(p => Number.isFinite(p.z));
    const normal = geometry && hasDepth ? palmNormal(geometry.view) : undefined;
    const dt = time - this.last;
    this.last = time;
    if (!this.center) {
      if (this.pose !== 'open') { this.neutral.reset(); this.experimental.reset(); return; }
      const c = this.afterStop || mode === 'wrist' ? undefined : this.recentered ?? this.calibrated;
      if (c && Math.hypot(displacement(c,palm,'x'),displacement(c,palm,'y')/aspect) > .22*palm.size) {
        this.neutral.reset(); this.latch.reset(); return;
      }
      const stable = this.neutral.sample(palm,time,aspect);
      const ready = mode !== 'wrist' || (normal && this.experimental.neutral(normal,time));
      if (!ready || !stable) { this.latch.update(this.pose,time); return; }
      this.center = mode === 'micro' && c?.palmX === undefined ? stable : c ?? stable;
      if (this.afterStop) this.recentered = stable;
      this.afterStop = false;
    }
    const action = this.latch.update(this.pose, time);
    this.pose = this.latch.display;
    const { deadZone, hysteresis, smoothing } = this.settings;
    const center = this.center;
    if (mode !== 'displacement') {
      const delta = [displacement(center,palm,'x')/palm.size,displacement(center,palm,'y')/(aspect*palm.size)];
      const result = this.experimental.update(mode,delta,normal,this.motion.angle,deadZone,hysteresis,[this.mx,this.mz],time);
      if (!result) { this.reset(); return; }
      [this.mx,this.mz] = result;
      return action;
    }
    const blend = smoothing ? 1 - Math.exp(-dt / smoothing) : 1;
    const axis = (key: 'x' | 'y', prior: number) => {
      const delta = displacement(center,palm,key) / (key === 'y' ? aspect : 1);
      const activate = deadZone * palm.size / .10, release = activate * (1-hysteresis);
      if (Math.abs(delta) <= release) { this.filtered[key] = 0; return 0; }
      const dir = Math.sign(delta);
      // A decisive input crosses on this frame. For small excursions just
      // outside the dead band the smoothing slider filters detector jitter.
      const decisive = Math.abs(delta) >= 1.18 * activate;
      if (Math.sign(this.filtered[key]) !== dir) this.filtered[key] = 0;
      this.filtered[key] = decisive ? delta : this.filtered[key] + blend*(delta-this.filtered[key]);
      return Math.abs(this.filtered[key]) >= (dir === prior ? release : activate) ? dir : 0;
    };
    this.mx = axis('x',this.mx);
    this.mz = axis('y',this.mz);
    return action;
  }
}
