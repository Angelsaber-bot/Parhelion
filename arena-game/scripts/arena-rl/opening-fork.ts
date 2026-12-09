import { navFor } from '../../shared/ai/botLocomotion.ts';
import { lanePath, openingLanes } from '../../shared/ai/botObservation.ts';
import { lineOfSight, type ArenaMap } from '../../shared/physics/map.ts';
import type { NavNode } from '../../shared/physics/nav.ts';
import type { Team } from '../../shared/content.ts';

type Point = { x: number; y: number; z: number };
type Sample = Point & { front: number };
export interface OpeningFork { advance(position: Point): number }

const APPROACH_SHARE = .2;
const atDistance = (p: Point, front: number): Sample => ({ x: p.x, y: p.y, z: p.z, front });
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
const visible = (map: ArenaMap, a: Point, b: Point) =>
  lineOfSight(map, [a.x, a.y + .8, a.z], [b.x, b.y + .8, b.z]);

// Compare the paths at equal progress toward the other side. A detour can backtrack, so
// count only the first crossing of each metre, interpolated between neighbouring samples.
function progressCrossings(start: Sample) {
  let last = start, next = 1;
  return (sample: Sample, visit: (metre: number, p: Point) => void) => {
    if (Number.isFinite(last.front) && Number.isFinite(sample.front) && sample.front < last.front) {
      // A segment with missing navigation data contributes no inferred crossings.
      next = Math.max(next, Math.floor(start.front - last.front) + 1);
      for (; next <= start.front - sample.front; next++) {
        const t = (last.front - start.front + next) / (last.front - sample.front);
        visit(next, { x: last.x + t * (sample.x - last.x), y: last.y + t * (sample.y - last.y),
          z: last.z + t * (sample.z - last.z) });
      }
    }
    last = sample;
  };
}

function pathCrossings(nodes: NavNode[], front: Float64Array) {
  const out: Point[] = [];
  const walk = progressCrossings(atDistance(nodes[0], front[nodes[0].id]));
  for (const n of nodes) walk(atDistance(n, front[n.id]), (metre, p) => { out[metre] = p; });
  return out;
}

/** Train only on alternatives that can take a different corridor. Route length and speed alone
 * cannot earn this reward. Neither the scoring geometry nor an action is supplied to the actor. */
export function openingFork(map: ArenaMap, team: Team, spawn: Point, count: number, lane: number): OpeningFork | null {
  if (lane <= 0 || lane >= count) return null;
  const nav = navFor({ map }), start = nav.nearest(spawn.x, spawn.y, spawn.z);
  if (!start) return null;
  const { fields } = openingLanes(map, team, count), front = fields[0];
  if (!Number.isFinite(front[start.id])) return null;
  const usual = pathCrossings(lanePath(nav, front, start).nodes, front);
  const selected = pathCrossings(lanePath(nav, fields[lane], start).nodes, front);
  const covered = selected.map((p, i) => !!usual[i] && distance(p, usual[i]) >= 4 && !visible(map, p, usual[i]));
  // Discard isolated samples beside a corner. Keep every stretch of at least three metres:
  // a later real branch is still useful when the player missed an earlier one.
  const corridor = covered.map((valid, i) => valid && ((covered[i - 2] && covered[i - 1]) ||
    (covered[i - 1] && covered[i + 1]) || (covered[i + 1] && covered[i + 2])));
  if (!corridor.some(Boolean)) return null;
  const walk = progressCrossings(atDistance(spawn, front[start.id]));
  let lastValid = -2, streak = 0, best = 0, bestApproach = 0;
  return { advance(p) {
    if (best === 3 && bestApproach === 1) return 0;
    const node = nav.nearest(p.x, p.y, p.z);
    const previous = best, previousApproach = bestApproach;
    walk(atDistance(p, node ? front[node.id] : Infinity), (metre, at) => {
      const drawn = selected[metre], ordinary = usual[metre];
      if (!drawn || !ordinary || Math.abs(at.y - drawn.y) > 1) return;
      const fromDrawn = distance(at, drawn), fromUsual = distance(at, ordinary);
      if (fromDrawn > 3 || !visible(map, at, drawn)) return;
      // A small, one-time gradient before reaching cover encourages initially rare branches.
      // Moving down the usual path or going faster does not improve this margin.
      const approach = Math.min(1, (fromUsual - fromDrawn - 1) / 3);
      bestApproach = Math.max(bestApproach, approach);
      if (!corridor[metre] || fromUsual < 4 || visible(map, at, ordinary)) return;
      streak = lastValid === metre - 1 ? streak + 1 : 1;
      lastValid = metre;
      best = Math.max(best, Math.min(3, streak));
    });
    return (bestApproach - previousApproach) * APPROACH_SHARE + (best - previous) / 3 * (1 - APPROACH_SHARE);
  } };
}
