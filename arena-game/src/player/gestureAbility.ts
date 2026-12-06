interface HandPoint { x: number; y: number; z?: number }
type Pose = 'open' | 'relaxed' | 'other';

const MAX_FRAME_GAP_MS = 180;
const RELAX_MS = 90;
const OPEN_MS = 300;
const MAX_TRANSITION_MS = 450;

/** The tracker supplies the left hand in normalized, unmirrored image coordinates. */
function palmPose(points: readonly HandPoint[], aspect: number): Pose | undefined {
  // Distances in image-width units keep angles consistent on wide and tall video.
  const distance = (a: HandPoint, b: HandPoint) => Math.hypot(a.x - b.x, (a.y - b.y) / aspect, (a.z ?? 0) - (b.z ?? 0));
  const wrist = points[0], middle = points[9];
  const length = distance(wrist, middle), width = distance(points[5], points[17]);
  if (length < .025 || width < .35 * length) return;

  let extended = 0, folded = 0;
  let curvedPinky = false;
  for (const base of [5, 9, 13, 17]) {
    const knuckle = points[base], joint = points[base + 1], tip = points[base + 3];
    const near = distance(knuckle, joint), far = distance(joint, tip);
    if (near < .09 * length) continue;
    // A folded fingertip can project almost directly onto the middle joint.
    const reach = (distance(wrist, tip) - distance(wrist, joint)) / length;
    const dot = (joint.x - knuckle.x) * (tip.x - joint.x)
      + (joint.y - knuckle.y) * (tip.y - joint.y) / (aspect * aspect)
      + ((joint.z ?? 0) - (knuckle.z ?? 0)) * ((tip.z ?? 0) - (joint.z ?? 0));
    const alignment = far > .015 * length ? dot / (near * far) : 0;
    if (alignment > .65 && reach > .17) extended++;
    else if (reach < .05 || alignment < .15) folded++;
    else if (base === 17 && reach > .09 && alignment > .3) curvedPinky = true;
  }
  // A naturally curved little finger still opens outward. A tucked or unreadable tip cannot qualify.
  if ((extended === 4 || (extended === 3 && curvedPinky)) && distance(points[4], middle) > .7 * width) return 'open';
  return folded >= 2 ? 'relaxed' : 'other';
}

export class GestureAbility {
  private lastFrame = -Infinity;
  private poseSince = 0;
  private pose: Pose = 'other';
  private armed = false;

  reset() {
    this.lastFrame = -Infinity;
    this.pose = 'other';
    this.armed = false;
  }

  /** Returns true on one cast edge. Present a relaxed hand before each open-palm cast. */
  update(points: readonly HandPoint[] | null, capturedAtMs: number, imageAspect = 4 / 3, world?: readonly {x: number; y: number; z: number}[], maxGap = MAX_FRAME_GAP_MS): boolean {
    if (!Number.isFinite(capturedAtMs) || capturedAtMs <= this.lastFrame) return false;
    if (capturedAtMs - this.lastFrame > maxGap) this.reset();
    this.lastFrame = capturedAtMs;
    if (points?.length !== 21 || !points.every(p => p && Number.isFinite(p.x) && Number.isFinite(p.y))) {
      this.armed = false;
      this.pose = 'other';
      return false;
    }
    const spatial = world?.length === 21 && world.every(p => p && Number.isFinite(p.x + p.y + p.z));
    const spatialPose = spatial ? palmPose(world, 1) : undefined;
    const aspect = Number.isFinite(imageAspect) && imageAspect > 0 ? imageAspect : 4 / 3;
    const pose = spatialPose ?? palmPose(points.map(({x, y}) => ({x, y})), aspect) ?? 'other';
    if (this.pose === 'other' && capturedAtMs - this.poseSince > MAX_TRANSITION_MS) this.armed = false;
    if (pose !== this.pose) {
      this.pose = pose;
      this.poseSince = capturedAtMs;
    }
    const dwell = capturedAtMs - this.poseSince;
    if (pose === 'relaxed' && dwell >= RELAX_MS) this.armed = true;
    if (pose !== 'open' || !this.armed || dwell < OPEN_MS) return false;
    this.armed = false;
    return true;
  }
}
