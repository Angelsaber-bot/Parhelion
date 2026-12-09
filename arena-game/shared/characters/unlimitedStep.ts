import { CHARACTERS, HERO_COMBAT, abilityFor } from '../content.ts';
import type { PlayerState } from '../sim.ts';

export function unlimitedStepActive(p: PlayerState, tick = p.abilityTick): boolean {
  return CHARACTERS[p.char].ability === 'decoy' && p.ability.phase === 'active' && tick < p.ability.endTick;
}

/** Reserve the full cycle at acceptance so death cannot shorten the cooldown. */
export function startUnlimitedStep(p: PlayerState, tick: number, yaw: number) {
  Object.assign(p.ability, {
    phase: 'active', startTick: tick, endTick: tick + HERO_COMBAT.decoy.duration,
    readyAt: tick + HERO_COMBAT.decoy.duration + abilityFor(p.char).cooldown,
    castSeq: p.ability.castSeq + 1, lockUntil: tick, yaw,
    failure: '', failureUntil: 0, target: undefined, dodgeTarget: undefined
  });
  p.dashQueue.length = 0;
}

/** Discard free buffered dashes at expiration without changing ordinary charges or recharge progress. */
export function expireUnlimitedStep(p: PlayerState, tick: number) {
  if (CHARACTERS[p.char].ability === 'decoy' && p.ability.phase === 'active' && tick >= p.ability.endTick) {
    p.ability.phase = 'idle';
    if (p.dashT > 0) p.vx = p.vz = 0;
    p.dashQueue.length = 0;
    p.dashT = 0;
  }
}
