/** The same contact frames drive the held model, the avatar and the sound cues.
 * Progress comes from the match reload countdown. Sampling a frame has no side effects. */
const beats = [
  { release: .22, out: .41, seat: .68, action: .84 }, // Lumen
  { release: .23, out: .39, seat: .63, action: .83 }, // Corona
  { release: .25, out: .44, seat: .71, action: .88 }, // Halo
  { release: .18, out: .36, seat: .60, action: .78 }, // Firefly
  { release: .26, out: .46, seat: .70, action: .89 }, // Longnight
] as const;

export function reloadBeats(weapon: number) { return beats[weapon] ?? beats[0]; }

export interface ReloadMotion {
  progress: number;    // playhead for authored prop visibility and separate exit/arrival paths
  exchange: number;    // old part lets go while the replacement comes into reach
  lift: number;        // raise the weapon into view
  reach: number;       // blend the off hand from its resting grip to the moving part
  travel: number;      // displacement of the removable part from its socket
  cycle: number;       // excursion of the action before it returns home
  seatImpact: number;  // short secondary movement when the part comes home
}

const rest: Readonly<ReloadMotion> = { progress: 0, exchange: 0, lift: 0, reach: 0, travel: 0, cycle: 0, seatImpact: 0 };

function ease(from: number, to: number, progress: number) {
  const t = Math.max(0, Math.min(1, (progress - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

/** A null sample is idle. Zero is the first accepted reload tick, even before the gun moves. */
export function reloadProgress(left: number, total: number, subTick = 0) {
  if (left <= 0 || total <= 0) return null;
  return Math.min(1, Math.max(0, 1 - (left - subTick) / total));
}

export function reloadMotion(weapon: number, progress: number | null, empty = false): Readonly<ReloadMotion> {
  if (progress === null || progress <= 0 || progress >= 1 || !beats[weapon]) return rest;
  const { release, out, seat, action } = beats[weapon];
  const cycle = weapon === 1 || empty;
  return {
    progress,
    exchange: ease(out, out + .10, progress),
    lift: ease(0, release + .02, progress) * (1 - ease(action, 1, progress)),
    reach: ease(.035, release, progress) * (1 - ease(weapon === 1 ? action : seat + .025, weapon === 1 ? .97 : action + .025, progress)),
    travel: ease(release, out, progress) * (1 - ease(out + .065, seat, progress)),
    cycle: cycle ? ease(seat + .012, action - .043, progress) * (1 - ease(action - .043, action, progress)) : 0,
    seatImpact: ease(seat - .035, seat, progress) * (1 - ease(seat, seat + .065, progress)),
  };
}
