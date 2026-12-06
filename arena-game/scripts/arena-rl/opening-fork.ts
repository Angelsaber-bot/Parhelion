import { navFor } from '../../shared/botLocomotion.ts';
import { lanePath, openingLanes } from '../../shared/botObservation.ts';
import { lineOfSight, type ArenaMap } from '../../shared/map.ts';
import type { Team } from '../../shared/content.ts';

type Point = { x: number; y: number; z: number };
export interface OpeningFork { target: Point; advance(position: Point): number }

/** Training geometry for an ordinary opening. Use the same downhill paths as the route observation. */
export function openingFork(map: ArenaMap, team: Team, spawn: Point, count: number, lane: number): OpeningFork | null {
  if (lane <= 0 || lane >= count) return null;
  const nav = navFor({ map }), start = nav.nearest(spawn.x, spawn.y, spawn.z);
  if (!start) return null;
  const { fields } = openingLanes(map, team, count);
  const shortest = lanePath(nav, fields[0], start).nodes;
  // A 3 m scoring region around a point at least 4 m off the usual path leaves a margin for grid discretisation.
  const target = lanePath(nav, fields[lane], start).nodes.find(n =>
    shortest.every(p => (n.x - p.x) ** 2 + (n.z - p.z) ** 2 >= 16));
  if (!target) return null;
  let best = 0;
  return { target, advance(p) {
    if (best === 1 || Math.abs(p.y - target.y) > 1) return 0;
    const distance = Math.hypot(p.x - target.x, p.z - target.z);
    if (distance >= 3 || !lineOfSight(map, [p.x, p.y + .6, p.z], [target.x, target.y + .6, target.z])) return 0;
    const next = Math.min(1, (3 - distance) / 2);
    const gain = Math.max(0, next - best);
    best += gain;
    return gain;
  } };
}
