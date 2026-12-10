export interface HandPoint { x: number; y: number; z?: number }
export interface FourFingerThresholds { close: number; release: number }
export const DEFAULT_FOUR_FINGERS: FourFingerThresholds = { close: .36, release: .46 };
export type HandPose = 'open' | 'joined' | 'fist' | 'victory' | 'thumbUp' | 'indexUp' | 'unknown';
interface FourFingerMeasurement {
  fingersReady: boolean;
  gap: number;
  minGap: number;
  thumbApart: boolean;
  thumbExtended: boolean;
  curledPose: HandPose;
}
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

  const extended: boolean[] = [], curled: boolean[] = [];
  const distance = (a: number, b: number) => length(between(a, b)) / palm;
  const alignment = (a: Vector, b: Vector) => dot(a, b) / (length(a) * length(b));
  if (distance(2, 3) < .06 || distance(3, 4) < .06) return;
  const thumbExtended = alignment(between(2, 3), between(3, 4)) > .55 && distance(2, 4) > .38;
  const thumbApart = distance(4, 5) > .335 && distance(4, 8) > .32 &&
    dot(between(5, 4), between(17, 5)) > .18 * palm * width;

  for (const base of [5, 9, 13, 17]) {
    const proximal = between(base, base + 1), distal = between(base + 1, base + 3);
    const first = length(proximal), last = length(distal);
    if (first < .05 * palm ||
      length(between(base + 1, base + 2)) + length(between(base + 2, base + 3)) < .08 * palm) return;
    // A naturally curved short pinky can still point outward with the rest of the hand.
    const straight = base === 17 ? .48 : .61;
    const reach = distance(base, base + 3);
    const bend = alignment(proximal, distal);
    const palmAxis = between(0, base);
    extended.push(last >= .14 * palm && reach >= .36 && bend >= straight &&
      alignment(between(base, base + 3), palmAxis) > -.1);
    curled.push(reach < .69 && bend < .05 && distance(0, base + 3) < distance(0, base + 1) + .09);
  }
  const fingersReady = extended.every(Boolean);
  let curledPose: HandPose = 'unknown';
  const index = between(5, 8);
  if (extended[0] && curled.slice(1).every(Boolean) && -index.y > .65 * length(index)) curledPose = 'indexUp';
  if (curled.every(Boolean)) {
    const thumb = between(2, 4);
    const straightThumb = alignment(between(2, 3), between(3, 4)) > .65;
    if (straightThumb && length(thumb) > .42 * palm && -thumb.y > .72 * length(thumb) &&
      hand[4].y < Math.min(hand[8].y, hand[12].y) - .12 * palm * aspect) curledPose = 'thumbUp';
    else if (distance(4, 9) < .63 && distance(4, 5) < .79 &&
      dot(between(2, 4), between(5, 17)) > .04 * palm * width) curledPose = 'fist';
  }

  let gap = 0, minGap = Infinity;
  for (const base of [5, 9, 13]) {
    const first = between(base, base + 3), next = between(base + 4, base + 7);
    const axis = { x: first.x + next.x, y: first.y + next.y, z: first.z + next.z };
    const axisLength = length(axis);
    if (axisLength < .15 * palm) {
      if (fingersReady) return;
      continue;
    }
    const tips = between(base + 3, base + 7);
    const along = dot(tips, axis) / axisLength;
    // Compare the space *across* each adjacent pair. The shorter pinky can end well
    // below the ring finger. Depth away from the finger axis still contributes in full.
    const lateral = Math.sqrt(Math.max(0, dot(tips, tips) - along * along)) / palm;
    gap = Math.max(gap, lateral);
    minGap = Math.min(minGap, lateral);
    if (base === 5 && extended[0] && extended[1] && curled[2] && curled[3] &&
      lateral > .43 && lateral > 1.18 * distance(5, 9)) curledPose = 'victory';
  }
  return { fingersReady, gap, minGap, thumbApart, thumbExtended, curledPose };
}

export function measureFourFingers(points: readonly HandPoint[], aspect: number, world?: readonly HandPoint[]) {
  const spatial = world && measureHand(world, 1, true);
  if (spatial) return spatial;
  const scale = Number.isFinite(aspect) && aspect > 0 ? aspect : 4 / 3;
  return measureHand(points, scale, points.every(p => p && Number.isFinite(p.z)));
}

export function classifyPose(hand: FourFingerMeasurement | undefined, thresholds: FourFingerThresholds, firing = false): HandPose {
  if (!hand) return 'unknown';
  if (!hand.fingersReady) return hand.curledPose;
  if (!hand.thumbApart) return 'unknown';
  if (hand.gap <= (firing ? thresholds.release : thresholds.close)) return 'joined';
  if (hand.thumbExtended && hand.gap >= thresholds.release && hand.minGap > .29) return 'open';
  return 'unknown';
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
    if (!hand?.fingersReady || !hand.thumbApart || !Number.isFinite(hand.gap) || !Number.isFinite(t) ||
      (this.phase === 'spread' ? !hand.thumbExtended || hand.minGap <= .29 || hand.gap < .40 : hand.gap > Math.min(.44, this.spread - .16))) {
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

// Scale-free finger reaches and thumb distances for personal pose calibration.
// Keep camera-space and metric world samples separate.
export function poseSignature(points: readonly HandPoint[], aspect: number, world?: readonly HandPoint[]) {
  const spatial = !!world && world.length === 21 && world.every(p => Number.isFinite(p.x + p.y + p.z!));
  const hand = spatial ? world! : points;
  if (hand.length !== 21) return;
  const dist = (a: number, b: number) => Math.hypot(hand[a].x - hand[b].x,
    (hand[a].y - hand[b].y) / (spatial ? 1 : aspect), spatial ? hand[a].z! - hand[b].z! : 0);
  const size = Math.max(dist(5, 17), .75 * dist(0, 9));
  if (!(size > .015)) return;
  return { spatial, values: [dist(2, 4), dist(4, 5), dist(4, 9), ...[5,9,13,17].map(i => dist(i, i + 3))].map(n => n / size) };
}
export type PoseTemplates = Partial<Record<HandPose, NonNullable<ReturnType<typeof poseSignature>>>>;
export function verifyPose(pose: HandPose, templates: PoseTemplates, points: readonly HandPoint[], aspect: number, world?: readonly HandPoint[]) {
  const template = templates[pose];
  if (!template) return pose;
  const sample = poseSignature(points, aspect, world);
  if (!sample || template.spatial !== sample.spatial) return pose;
  const rms = Math.sqrt(sample.values.reduce((sum, v, i) => sum + (v - template.values[i]) ** 2, 0) / sample.values.length);
  return rms <= .36 ? pose : 'unknown';
}
