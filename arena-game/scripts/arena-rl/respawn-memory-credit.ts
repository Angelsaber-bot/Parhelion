import { TICK_HZ } from '../../shared/content.ts';
import { wrapAngle } from '../../shared/combat/humanCombat.ts';

type Point = { x: number; z: number };
type Pose = Point & { yaw: number; lifeId: number };
interface Sighting { from: Point; target: Point; tick: number; life: number }

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);

/** Training-side 1v1 reward. Both enemy positions below are estimates from clear camera
 * observations. Neither the opponent's true position nor a waypoint enters this calculation. */
export function respawnMemoryCredit(scale: number) {
  let life = -1;
  let seen: Sighting | undefined;
  let attempt: { clue: Sighting; spawn: Point; tick: number } | undefined;
  // Opportunities count eligible respawns until the seat's single payout for this match.
  const stats = { respawns: 0, opportunities: 0, paid: 0, reward: 0 };

  function step(tick: number, me: Pose, obs: readonly number[], remembers: boolean) {
    if (life !== me.lifeId) {
      if (life >= 0) stats.respawns++;
      attempt = !stats.paid && seen && seen.life === life && remembers && !obs[0] && tick - seen.tick <= 12 * TICK_HZ
        ? { clue: seen, spawn: { x: me.x, z: me.z }, tick } : undefined;
      if (attempt) stats.opportunities++;
      life = me.lifeId;
    }
    if (stats.paid) return 0;
    if (attempt && tick - attempt.tick > 10 * TICK_HZ) attempt = undefined;
    if (obs[0] !== 1) return 0;
    // Only the first unambiguous reacquisition can be paid. Clipped range cannot locate a sighting.
    const pending = attempt;
    attempt = undefined;
    if (obs[3] >= .99) { seen = undefined; return 0; }

    const range = obs[3] * 45, yaw = me.yaw + obs[1];
    const target = { x: me.x - Math.sin(yaw) * range, z: me.z - Math.cos(yaw) * range };
    seen = { target, from: { x: me.x, z: me.z }, life, tick };
    if (!pending || tick - pending.tick < .5 * TICK_HZ || distance(pending.spawn, me) < 2 ||
      distance(pending.clue.target, target) > 15) return 0;

    // Any successful return earns half. The extra half needs a meaningful angle at the old sighting.
    const { target: old, from } = pending.clue;
    let changedAngle = 0;
    if (distance(from, old) >= 2 && distance(me, old) >= 2) {
      const delta = Math.atan2(me.x - old.x, me.z - old.z) - Math.atan2(from.x - old.x, from.z - old.z);
      changedAngle = Math.min(1, Math.abs(wrapAngle(delta)) / (Math.PI / 2));
    }
    stats.paid++;
    stats.reward = scale * (.5 + .5 * changedAngle);
    return stats.reward;
  }
  return { step, stats };
}
