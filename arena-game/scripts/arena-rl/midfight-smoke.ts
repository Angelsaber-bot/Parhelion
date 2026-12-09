import { visibleSmokeDepths } from '../../shared/ai/exploration.ts';
import { SMOKE, TICK_HZ } from '../../shared/content.ts';
import { settleSmoke } from '../../shared/combat/grenade.ts';
import { raycastMap, type Vec3 } from '../../shared/physics/map.ts';
import type { Match } from '../../shared/match.ts';
import { navFor } from '../../shared/ai/botLocomotion.ts';
import { playerEye, type PlayerState } from '../../shared/sim.ts';

type Point = { x: number; y: number; z: number };

/** Training-only paired interventions. The same player pose must admit a visible,
 * reachable location on each side. The normal smoke physics then resolve the cloud. */
export function pairedSmokeSites(match: Match, pilot: PlayerState): [Point, Point] | undefined {
  const eye: Vec3 = [pilot.x, pilot.y + playerEye(match.map, pilot), pilot.z];
  const nav = navFor(match), start = nav.nearest(pilot.x, pilot.y, pilot.z);
  if (!start) return;
  for (const distance of [9, 7, 11]) {
    const sites: Point[] = [];
    for (const sign of [-1, 1]) {
      const angle = pilot.yaw + sign * .70;
      const dir: Vec3 = [-Math.sin(angle), 0, -Math.cos(angle)];
      if (raycastMap(match.map, eye, dir, distance) < distance) break;
      const x = pilot.x + dir[0] * distance, z = pilot.z + dir[2] * distance;
      const node = nav.nearest(x, pilot.y, z);
      if (!node || Math.hypot(node.x - x, node.z - z) > 1 || Math.abs(node.y - pilot.y) > 1.3) break;
      const path = nav.path(start, node, 800);
      if (!path?.length) break;
      let metres = 0;
      for (let i = 1; i < path.length; i++) metres += Math.hypot(path[i].x - path[i-1].x, path[i].z - path[i-1].z);
      if (metres > distance * 2.5) break;
      const site = { x: node.x, y: node.y, z: node.z };
      // A large cloud at a narrow corner can swallow both choices. Keep fixtures where the
      // two placements actually produce distinguishable camera evidence once the smoke blooms.
      const bloom = settleSmoke(match.map, { ...site, id: -1201, owner: '', life: SMOKE.life - SMOKE.bloom });
      const visible = visibleSmokeDepths(match.map, pilot, [bloom], match.shields);
      const nearRay = sign < 0 ? 0 : 2, farRay = 2 - nearRay;
      if (!visible || visible[nearRay] >= 0 || visible[farRay] !== 0) break;
      sites.push(site);
    }
    if (sites.length === 2) return [sites[0], sites[1]];
  }
}

/** A scenario smoke has normal bloom, occlusion, collision bounds, lifetime and visibility.
 * It does not generate directional input or alter any seat's controller. */
export function placeMidfightSmoke(match: Match, spot: Point, owner: string) {
  match.smokes.push(settleSmoke(match.map, { ...spot, id: -1201, owner, life: SMOKE.life }));
}

/** Keep regular spawn play through the approach. Only the first life is eligible, and the
 * shared fixture has to support either intervention before the chosen side is revealed. */
export function midfightSmokePractice(match: Match, pilot: PlayerState, owner: string, side: 0 | 1, seed: number) {
  const start = { tick: match.tick, life: pilot.lifeId, x: pilot.x, z: pilot.z };
  let placed = false;
  return () => {
    const elapsed = match.tick - start.tick;
    if (placed || !pilot.alive || pilot.lifeId !== start.life || elapsed < (2 + seed % 3) * TICK_HZ ||
        elapsed > 13 * TICK_HZ || elapsed % 12 || match.smokes.length || Math.hypot(pilot.x - start.x, pilot.z - start.z) < 4) return false;
    const sites = pairedSmokeSites(match, pilot);
    if (!sites) return false;
    placeMidfightSmoke(match, sites[side], owner);
    placed = true;
    return true;
  };
}
