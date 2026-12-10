export interface HandPoint { x: number; y: number; z?: number }
export interface FourFingerThresholds { close: number; release: number }
export const DEFAULT_FOUR_FINGERS: FourFingerThresholds = { close: .38, release: .46 };
export type HandPose = 'open' | 'joined' | 'fist' | 'victory' | 'thumbUp' | 'indexUp' | 'unknown';
type Label = Exclude<HandPose, 'unknown'>;
type Vector = { x: number; y: number; z: number };
type Signature = { spatial: boolean; values: number[] };
export type PoseTemplates = Partial<Record<Label, Signature[]>>;
export type Tolerance = 'strict' | 'balanced' | 'relaxed';
const toleranceKey = 'arena-gesture-tolerance';
export let tolerance: Tolerance = 'balanced';
try {
  const saved = localStorage.getItem(toleranceKey);
  if (saved === 'strict' || saved === 'relaxed') tolerance = saved;
} catch { /* Storage is optional. */ }
export function setTolerance(value: Tolerance) {
  tolerance = value;
  try { localStorage.setItem(toleranceKey,value); } catch { /* Session setting remains active. */ }
}
const mean = (values: number[]) => values.reduce((a,b) => a+b,0)/values.length;
const dot = (a: Vector, b: Vector) => a.x * b.x + a.y * b.y + a.z * b.z;
const length = (v: Vector) => Math.sqrt(dot(v, v));
const sub = (a: Vector, b: Vector) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const unit = (v: Vector) => {
  const n = length(v);
  return { x: v.x / n, y: v.y / n, z: v.z / n };
};
const cross = (a: Vector, b: Vector) => ({ x: a.y*b.z - a.z*b.y, y: a.z*b.x - a.x*b.z, z: a.x*b.y - a.y*b.x });
const ramp = (value: number, low: number, high: number) => Math.max(0, Math.min(1, (value-low)/(high-low)));

function measureHand(hand: readonly HandPoint[], aspect: number, depth: boolean, spatial: boolean) {
  if (hand.length !== 21 || !hand.every(p => p && Number.isFinite(p.x + p.y) && (!depth || Number.isFinite(p.z)))) return;
  const metric = hand.map(p => ({ x: p.x, y: p.y / aspect, z: depth ? p.z! : 0 }));
  const across = sub(metric[17], metric[5]), forward = sub(metric[9], metric[0]);
  const size = Math.max(length(across), .75 * length(forward));
  const normal = cross(across, forward);
  if (size < .015 || length(normal) < .20 * size * size) return;
  const x = unit(across), z = unit(normal), y = cross(z, x);
  const local = metric.map(p => {
    const v = sub(p, metric[0]);
    return { x: dot(v,x)/size, y: dot(v,y)/size, z: dot(v,z)/size };
  });
  const bone = (from: number, to: number) => sub(local[to], local[from]);
  const dist = (a: number, b: number) => length(bone(a,b));
  const alignment = (a: Vector, b: Vector) => dot(a,b) / Math.max(.00001, length(a)*length(b));
  const extended: number[] = [], curled: number[] = [];
  const features: number[] = [];
  for (const i of [1,5,9,13,17]) {
    const a = bone(i,i+1), b = bone(i+1,i+2), c = bone(i+2,i+3);
    const lengths = [length(a), length(b), length(c)];
    if (Math.min(...lengths) < .035 || Math.max(...lengths) > 1.2) return;
    const reach = dist(i,i+3), efficiency = reach / lengths.reduce((sum,v) => sum+v,0);
    const pip = alignment(a,b), dip = alignment(b,c);
    features.push(efficiency, reach, pip, dip);
    if (i === 1) continue;
    extended.push(Math.min(ramp(efficiency,.63,.87), ramp(pip,-.1,.55), ramp(dip,-.50,.35),
      ramp(reach,.28,.50), ramp(alignment(bone(i,i+3),bone(0,i)),-.32,.08)));
    curled.push(Math.min(ramp(1-efficiency,.17,.43), ramp(1-Math.min(pip,dip),.50,1.35),
      ramp(dist(0,i+1)-dist(0,i+3),-.21,-.02)));
  }

  const thumb = bone(2,4), ip = features[3], mcp = features[2];
  const thumbExtended = ip > .38 && length(thumb) > .34;
  const thumbApart = dist(4,5) > .29 && dist(4,8) > .30 && bone(4,5).x > .13;
  const curl = mean(curled);
  // Require positive evidence on opposite sides of the knuckles. A thumb in
  // transit, or sticking straight out to the side, satisfies neither gate.
  const aboveKnuckles = Math.min(ramp(thumb.y/Math.max(.001,length(thumb)),.32,.67), ramp(bone(5,4).y,.08,.30));
  const beyondPalm = Math.min(ramp(-bone(5,4).x,.36,.58), ramp(length(thumb),.55,.74),
    ramp(dist(4,8),.45,.70));
  const raised = Math.min(ramp(ip,.25,.77), ramp(mcp,-.62,.12), ramp(length(thumb),.36,.60),
    Math.max(aboveKnuckles,beyondPalm), ramp(dist(4,9),.46,.70));
  const acrossPalm = Math.min(ramp(thumb.x,.09,.26),
    Math.max(ramp(1-ip,.1,.6), ramp(1-mcp,.58,1.2)));
  const tucked = Math.min(ramp(1-ip,.84,1.40), ramp(.42-length(thumb),0,.18),
    ramp(.48-dist(4,5),0,.18));
  const folded = Math.min(Math.max(acrossPalm,tucked), ramp(.80-dist(4,9),0,.25),
    ramp(.86-dist(4,5),0,.22), ramp(.17-bone(5,4).y,0,.19));
  // A slightly bent digit contributes partial evidence. A fully folded digit releases fire.
  const fingers = Math.max(...curled) > .78 ? 0 : .68*mean(extended) + .32*Math.min(...extended);
  let gap = 0, minGap = Infinity, firstGap = 0;
  const gaps: number[] = [];
  for (const i of [5,9,13]) {
    const a = bone(i,i+3), b = bone(i+4,i+7);
    const sum = {x:a.x+b.x, y:a.y+b.y, z:a.z+b.z};
    const axis = unit(length(sum) > .05 ? sum : bone(i,i+1));
    const tips = bone(i+3,i+7);
    const lateral = length(cross(tips, axis));
    if (!Number.isFinite(lateral)) return;
    gaps.push(lateral);
    gap = Math.max(gap,lateral);
    minGap = Math.min(minGap,lateral);
    if (i === 5) firstGap = lateral;
  }
  features.push(thumb.x, thumb.y, dist(4,9), dist(4,5), gap, minGap);
  const middleGap = gaps.sort((a,b) => a-b)[1];
  const scores = {
    fist: folded >= .66 && curl >= .56 ? .52*folded + .48*curl : 0,
    thumbUp: raised >= .60 && curl >= .52 ? .66*raised + .34*curl : 0,
    indexUp: extended[0] > .48 && curled[1] > .36 && mean(curled.slice(1)) >= .46 ? .45*extended[0] + .55*mean(curled.slice(1)) : 0,
    victory: Math.max(...extended.slice(2)) < .90 && Math.min(...extended.slice(0,2)) > .48 && firstGap/dist(5,9) > 1.04 && firstGap > .34
      ? .38*mean(extended.slice(0,2)) + .36*mean(curled.slice(2)) + .26*ramp(firstGap,.34,.52) : 0,
    open: thumbApart && thumbExtended && fingers && middleGap > .30
      ? .68*fingers + .32*ramp(middleGap,.28,.46) : 0,
    joined: thumbApart ? fingers : 0,
  };
  return { scores, fingersReady: fingers >= .58, gap, minGap, thumbApart, thumbExtended,
    signature: { spatial, values: features }, view: [x.x,x.y,x.z,y.x,y.y,y.z] };
}

export function measureFourFingers(points: readonly HandPoint[], aspect: number, world?: readonly HandPoint[]) {
  const spatial = world && measureHand(world, 1, true, true);
  return spatial ?? measureHand(points, aspect > 0 ? aspect : 4/3, points.every(p => p && Number.isFinite(p.z)), false);
}
type FourFingerMeasurement = NonNullable<ReturnType<typeof measureFourFingers>>;
const entry = {open:.45, joined:.50, fist:.65, thumbUp:.55, victory:.55, indexUp:.55};
const labels = Object.keys(entry) as Label[];
const signatureDistance = (a: Signature, b: Signature) => a.spatial !== b.spatial ? Infinity :
  Math.sqrt(a.values.reduce((sum,v,i) => sum + (v-b.values[i])**2,0)/a.values.length);

export function plausible(hand: FourFingerMeasurement, label: Label) {
  if (hand.scores[label] < (label === 'fist' || label === 'thumbUp' ? .43 : .32)) return false;
  return label === 'joined' ? hand.gap < .49 : label === 'open' ? hand.gap > .38 : true;
}

export function assessPose(hand: FourFingerMeasurement | undefined, thresholds: FourFingerThresholds,
  templates: PoseTemplates = {}, firing = false, prior: HandPose = 'unknown') {
  let candidate: HandPose = 'unknown', score = 0, second = 0;
  if (hand) for (const label of labels) {
    let value = hand.scores[label];
    if (label === 'joined' && hand.gap > (firing ? thresholds.release : thresholds.close)) value = 0;
    if (label === 'open' && hand.gap < thresholds.release) value = 0;
    if (value > 0 && templates[label]?.length) {
      const distance = Math.min(...templates[label]!.map(s => signatureDistance(hand.signature,s)));
      value = Math.min(1,value + .08*ramp(.20-distance,0,.15));
    }
    if (value > score) { second = score; score = value; candidate = label; }
    else second = Math.max(second,value);
  }
  const offset = tolerance === 'strict' ? .09 : tolerance === 'relaxed' ? -.05 : 0;
  const retained = candidate === prior || (candidate === 'joined' && firing);
  const pose = candidate !== 'unknown' && score >= entry[candidate]+offset-(retained ? .06 : 0)
    && score-second >= .10 ? candidate : 'unknown';
  return {pose:pose as HandPose,candidate,score};
}

export function classifyPose(hand: FourFingerMeasurement | undefined, thresholds: FourFingerThresholds, firing = false) {
  return assessPose(hand,thresholds,{},firing).pose;
}
export function matchPose(hand: FourFingerMeasurement | undefined, thresholds: FourFingerThresholds,
  templates: PoseTemplates, firing = false) {
  return assessPose(hand,thresholds,templates,firing).pose;
}

export function calibrationSample(hand: FourFingerMeasurement, label: Label, templates: PoseTemplates, thresholds: FourFingerThresholds) {
  const base = classifyPose(hand, thresholds);
  return plausible(hand,label) && (base === 'unknown' || base === label) &&
    !Object.entries(templates).some(([other,samples]) => other !== label &&
      samples.some(s => signatureDistance(hand.signature,s) < .12));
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
    if (!hand || !plausible(hand,this.phase === 'spread' ? 'open' : 'joined') || !hand.thumbApart || !Number.isFinite(hand.gap) || !Number.isFinite(t) ||
      (this.phase === 'spread' ? !hand.thumbExtended || hand.gap < .40 : hand.gap > Math.min(.44, this.spread - .16))) {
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
