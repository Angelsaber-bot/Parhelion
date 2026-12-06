export interface HandPoint { x: number; y: number; z?: number }
export interface PinchThresholds { close: number; release: number }
export const DEFAULT_PINCH: PinchThresholds = { close: .26, release: .47 };

export function pinchRatio(points: readonly HandPoint[], aspect: number, world?: readonly HandPoint[]) {
  if (points.length !== 21) return NaN;
  const distance = (hand: readonly HandPoint[], i: number, j: number, scale: number, depth: boolean) =>
    Math.hypot(hand[i].x - hand[j].x, (hand[i].y - hand[j].y) / scale, depth ? Number(hand[i].z) - Number(hand[j].z) : 0);
  function ratio(hand: readonly HandPoint[], scale: number, depth: boolean) {
    const span = Math.max(distance(hand, 5, 17, scale, depth), .75 * distance(hand, 0, 9, scale, depth));
    return span > .015 ? distance(hand, 4, 8, scale, depth) / span : NaN;
  }
  const spatial = world?.length === 21 ? ratio(world, 1, true) : NaN;
  return Number.isFinite(spatial) ? spatial : ratio(points, aspect, false);
}

const key = 'arena-camera-pinch-v1';
export function loadPinch(): PinchThresholds {
  try {
    const profile = JSON.parse(localStorage.getItem(key) ?? 'null') as PinchThresholds | null;
    if (profile && Number.isFinite(profile.close) && Number.isFinite(profile.release) &&
        profile.close >= .12 && profile.close <= .42 && profile.release >= profile.close + .07 && profile.release <= .85) return profile;
  } catch { /* Storage is optional. */ }
  return DEFAULT_PINCH;
}
export function savePinch(profile: PinchThresholds) {
  try { localStorage.setItem(key, JSON.stringify(profile)); } catch { /* The active session retains the profile. */ }
}

export class PinchCalibration {
  phase: 'idle' | 'open' | 'pinch' = 'idle';
  private readings: { t: number; value: number }[] = [];
  private open = 0;
  start() { this.phase = 'open'; this.readings = []; }
  cancel() { this.phase = 'idle'; this.readings = []; }
  sample(value: number, t: number): PinchThresholds | undefined {
    if (this.phase === 'idle') return;
    const previous = this.readings.at(-1);
    if (previous && (t <= previous.t || t - previous.t > 350)) this.readings = [];
    const suitable = this.phase === 'open' ? value >= .5 : value <= Math.min(.42, this.open * .55);
    if (!Number.isFinite(value) || !suitable) { this.readings = []; return; }
    this.readings.push({ t, value });
    this.readings = this.readings.filter(r => t - r.t <= 1300);
    if (this.readings.length < 4 || t - this.readings[0].t < 380) return;
    const sorted = this.readings.map(r => r.value).sort((a,b) => a-b);
    const quantile = (q: number) => sorted[Math.floor((sorted.length - 1) * q)];
    if (quantile(.85) - quantile(.15) > .13) return;
    const measured = quantile(.5);
    this.readings = [];
    if (this.phase === 'open') { this.open = measured; this.phase = 'pinch'; return; }
    const range = this.open - measured;
    const close = Math.max(.12, Math.min(.42, measured + .22 * range));
    this.cancel();
    return { close, release: Math.max(close + .08, Math.min(.85, measured + .52 * range)) };
  }
}
