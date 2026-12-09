export interface HandPoint { x: number; y: number; z?: number }
export interface FourFingerThresholds { close: number; release: number }
export const DEFAULT_FOUR_FINGERS: FourFingerThresholds = { close: .36, release: .46 };
interface FourFingerMeasurement { fingersReady: boolean; gap: number }
type Vector = { x: number; y: number; z: number };
const dot = (a: Vector, b: Vector) => a.x * b.x + a.y * b.y + a.z * b.z;
const length = (v: Vector) => Math.sqrt(dot(v, v));

function measureHand(hand: readonly HandPoint[], aspect: number, depth: boolean): FourFingerMeasurement | undefined {
  if (hand.length !== 21 ||
    !hand.every(p => p &&
      Number.isFinite(p.x) &&
      Number.isFinite(p.y) &&
      (!depth ||
        Number.isFinite(p.z)))) return;
  const between = (from: number, to: number): Vector => ({
    x: hand[to].x - hand[from].x,
    y: (hand[to].y - hand[from].y) / aspect,
    z: depth ? hand[to].z! - hand[from].z! : 0,
  });
  const width = length(between(5, 17)), wristToMiddle = length(between(0, 9));
  const palm = Math.max(width, .75 * wristToMiddle);
  // In a purely 2D side view the four fingertips can overlap irrespective of their actual spacing.
  if (palm < .015 || (!depth && width < .4 * wristToMiddle)) return;

  let fingersReady = true;
  for (const base of [5, 9, 13, 17]) {
    const proximal = between(base, base + 1), distal = between(base + 1, base + 3);
    const first = length(proximal), last = length(distal);
    if (first < .05 * palm ||
      length(between(base + 1, base + 2)) + length(between(base + 2, base + 3)) < .08 * palm) return;
    // A naturally curved short pinky can still point outward with the rest of the hand.
    const straight = base === 17 ? .48 : .61;
    if (last < .14 * palm || length(between(base, base + 3)) < .36 * palm ||
      dot(proximal, distal) < straight * first * last) fingersReady = false;
  }
  if (!fingersReady) return { fingersReady: false, gap: NaN };

  let gap = 0;
  for (const base of [5, 9, 13]) {
    const first = between(base, base + 3), next = between(base + 4, base + 7);
    const axis = { x: first.x + next.x, y: first.y + next.y, z: first.z + next.z };
    const axisLength = length(axis);
    if (axisLength < .15 * palm) return { fingersReady: false, gap: NaN };
    const tips = between(base + 3, base + 7);
    const along = dot(tips, axis) / axisLength;
    // Compare the space *across* each adjacent pair. The shorter pinky can end well
    // below the ring finger. Depth away from the finger axis still contributes in full.
    const lateral = Math.sqrt(Math.max(0, dot(tips, tips) - along * along)) / palm;
    gap = Math.max(gap, lateral);
  }
  return { fingersReady, gap };
}

export function measureFourFingers(points: readonly HandPoint[], aspect: number, world?: readonly HandPoint[]) {
  const spatial = world && measureHand(world, 1, true);
  if (spatial) return spatial;
  const scale = Number.isFinite(aspect) && aspect > 0 ? aspect : 4 / 3;
  return measureHand(points, scale, points.every(p => p && Number.isFinite(p.z)));
}

const key = 'arena-camera-four-fingers-v1';
export function loadFourFingers(): FourFingerThresholds {
  try {
    const profile = JSON.parse(localStorage.getItem(key) ?? 'null') as FourFingerThresholds | null;
    if (profile && Number.isFinite(profile.close) && Number.isFinite(profile.release) &&
      profile.close >= .18 &&
      profile.close <= .48 &&
      profile.release >= profile.close + .07 &&
      profile.release <= .70) return profile;
  } catch { /* Storage is optional. */ }
  return DEFAULT_FOUR_FINGERS;
}
export function saveFourFingers(profile: FourFingerThresholds) {
  try { localStorage.setItem(key, JSON.stringify(profile)); } catch { /* The active session retains the profile. */ }
}

export class FourFingerCalibration {
  phase: 'idle' | 'spread' | 'joined' = 'idle';
  private readings: { t: number; value: number }[] = [];
  private spread = 0;

  start() { this.phase = 'spread'; this.readings = []; }
  cancel() { this.phase = 'idle'; this.readings = []; }

  sample(hand: FourFingerMeasurement | undefined, t: number): FourFingerThresholds | undefined {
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
    const sorted = this.readings.map(r => r.value).sort((a, b) => a - b);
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
