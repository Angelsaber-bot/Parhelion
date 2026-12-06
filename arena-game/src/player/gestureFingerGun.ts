export interface HandPoint { x: number; y: number; z?: number }
export interface FingerGunThresholds { close: number; release: number }
export const DEFAULT_FINGER_GUN: FingerGunThresholds = { close: .37, release: .44 };
interface FingerGunMeasurement { fingersReady: boolean; gap: number }
type Vector = { x: number; y: number; z: number };
const dot = (a: Vector, b: Vector) => a.x * b.x + a.y * b.y + a.z * b.z;

function measureHand(hand: readonly HandPoint[], aspect: number, space: 'image' | 'imageDepth' | 'world'): FingerGunMeasurement | undefined {
  const depth = space !== 'image';
  if (hand.length !== 21 || !hand.every(p => p && Number.isFinite(p.x) && Number.isFinite(p.y) && (!depth || Number.isFinite(p.z)))) return;
  const distance = (i: number, j: number) => {
    const a = hand[i], b = hand[j];
    return Math.hypot(a.x - b.x, (a.y - b.y) / aspect, depth ? a.z! - b.z! : 0);
  };
  // Palm width foreshortens in the side view typical of a finger gun.
  const palm = Math.max(distance(5, 17), .75 * distance(0, 9));
  if (palm < .015) return;
  let fingersReady = true;
  for (const base of [5, 9, 13, 17]) {
    const pip = base + 1, dip = base + 2, tip = base + 3;
    const proximal = distance(base, pip), distal = distance(pip, tip), reach = distance(base, tip);
    if (proximal < .05 * palm || distance(pip, dip) + distance(dip, tip) < .08 * palm) return;
    // Compare the segments at the middle knuckle, independent of where the hand is pointing.
    const alignment = distal > .02 * palm
      ? (reach * reach - proximal * proximal - distal * distal) / (2 * proximal * distal) : 0;
    const extended = alignment > .65 && reach > .42 * palm && distal > .16 * palm;
    const folded = alignment < .38 || distal < .13 * palm;
    if (!(base <= 9 ? extended : folded)) fingersReady = false;
  }
  const displacement = (from: number, to: number): Vector => ({
    x: (hand[to].x - hand[from].x) / palm,
    y: (hand[to].y - hand[from].y) / (aspect * palm),
    z: depth ? (hand[to].z! - hand[from].z!) / palm : 0,
  });
  const index = displacement(5, 8), middle = displacement(9, 12);
  const axis = { x: index.x + middle.x, y: index.y + middle.y, z: index.z + middle.z };
  const length = Math.sqrt(dot(axis, axis));
  if (length < .1) return { fingersReady: false, gap: distance(8, 12) / palm };
  axis.x /= length;
  axis.y /= length;
  axis.z /= length;

  // Joined fingers lie alongside each other even when one fingertip extends farther.
  // Only subtract the length mismatch along the fingers. Retain their lateral and depth separation.
  const tips = displacement(8, 12), knuckles = displacement(5, 9);
  const along = dot(tips, axis), knuckleAlong = dot(knuckles, axis);
  const lateral = Math.sqrt(Math.max(0, dot(tips, tips) - along * along));
  const gap = Math.hypot(lateral, Math.max(0, Math.abs(along) - .17));
  const knuckleWidth = Math.sqrt(Math.max(0, dot(knuckles, knuckles) - knuckleAlong * knuckleAlong));
  if (fingersReady && knuckleWidth > .05) {
    // Compare the order of the fingertips along the hand's own width, invariant to mirroring.
    const side = (v: Vector) => (dot(knuckles, v) - knuckleAlong * dot(v, axis)) / knuckleWidth;
    const tipSide = side(tips);
    if (tipSide < -.08) fingersReady = false;
    // Crossed fingers sometimes overlap without swapping tip order. In metric 3D, also
    // reject converging fingers whose distal joints and tips both lie on the same lateral line.
    if (space === 'world' && tipSide <= .04 && side(displacement(7, 11)) <= .06 &&
        dot(index, middle) < .97 * Math.sqrt(dot(index, index) * dot(middle, middle))) fingersReady = false;
  }
  return { fingersReady, gap };
}

export function measureFingerGun(points: readonly HandPoint[], aspect: number, world?: readonly HandPoint[]) {
  const spatial = world && measureHand(world, 1, 'world');
  if (spatial) return spatial;
  const scale = Number.isFinite(aspect) && aspect > 0 ? aspect : 4 / 3;
  return measureHand(points, scale, points.every(p => p && Number.isFinite(p.z)) ? 'imageDepth' : 'image');
}

const key = 'arena-camera-finger-gun-v2';
export function loadFingerGun(): FingerGunThresholds {
  try {
    const profile = JSON.parse(localStorage.getItem(key) ?? 'null') as FingerGunThresholds | null;
    if (profile && Number.isFinite(profile.close) && Number.isFinite(profile.release) &&
        profile.close >= .18 && profile.close <= .48 && profile.release >= profile.close + .07 && profile.release <= .70) return profile;
  } catch { /* Storage is optional. */ }
  return DEFAULT_FINGER_GUN;
}
export function saveFingerGun(profile: FingerGunThresholds) {
  try { localStorage.setItem(key, JSON.stringify(profile)); } catch { /* The active session retains the profile. */ }
}

export class FingerGunCalibration {
  phase: 'idle' | 'spread' | 'joined' = 'idle';
  private readings: { t: number; value: number }[] = [];
  private spread = 0;

  start() { this.phase = 'spread'; this.readings = []; }
  cancel() { this.phase = 'idle'; this.readings = []; }

  sample(hand: FingerGunMeasurement | undefined, t: number): FingerGunThresholds | undefined {
    if (this.phase === 'idle') return;
    const previous = this.readings.at(-1);
    if (previous && (t <= previous.t || t - previous.t > 350)) this.readings = [];
    if (!hand?.fingersReady || !Number.isFinite(hand.gap) || !Number.isFinite(t) ||
        (this.phase === 'spread' ? hand.gap < .40 : hand.gap > Math.min(.44, this.spread - .16))) {
      this.readings = [];
      return;
    }
    this.readings.push({ t, value: hand.gap });
    this.readings = this.readings.filter(r => t - r.t <= 1300);
    if (this.readings.length < 4 || t - this.readings[0].t < 380) return;
    const sorted = this.readings.map(r => r.value).sort((a,b) => a-b);
    const quantile = (q: number) => sorted[Math.floor((sorted.length - 1) * q)];
    if (quantile(.85) - quantile(.15) > .13) return;
    const measured = quantile(.5);
    this.readings = [];
    if (this.phase === 'spread') { this.spread = measured; this.phase = 'joined'; return; }
    const range = this.spread - measured;
    const close = Math.max(.18, Math.min(.48, measured + .22 * range));
    this.cancel();
    return { close, release: Math.max(close + .08, Math.min(.70, measured + .52 * range)) };
  }
}
