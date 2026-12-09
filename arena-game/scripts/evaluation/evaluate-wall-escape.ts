// Start beside actual collision geometry near each spawn. Ordinary matches can
// finish without a single prolonged wall press, leaving recovery unmeasured.
import { getMap } from '../../shared/maps/arenaMap.ts';
import { navFor } from '../../shared/ai/botLocomotion.ts';
import { TICK_HZ, type Team } from '../../shared/content.ts';
import { playerHitbox } from '../../shared/combat/hit.ts';
import { opponentWithLaneRandom } from '../../shared/ai/learnedOpponent.ts';
import { blockedAt, spawnAnchors, type ArenaMap } from '../../shared/physics/map.ts';
import { Match, type PlayerInfo } from '../../shared/match.ts';
import type { NeuralPolicyModel } from '../../shared/ai/neuralPolicy.ts';
import { trialSeed } from '../self-play-seeds.ts';
import { rng } from './evaluate-spawn-search.ts';

interface Start { x: number; y: number; z: number; yaw: number }

function wallStarts(map: ArenaMap, side: Team): Start[] {
  const starts: Start[] = [];
  const anchors = spawnAnchors(map, side);
  for (const node of navFor({ map }).nodes) {
    if (node.links.length < 3 || !anchors.some(({ position: [x, y, z] }) =>
      Math.abs(node.y - y) < .35 && Math.hypot(node.x - x, node.z - z) <= 10)) continue;
    for (let i = 0; i < 8; i++) {
      const yaw = i * Math.PI / 4;
      if (blockedAt(map, node.x - .35 * Math.sin(yaw), node.z - .35 * Math.cos(yaw), node.y))
        starts.push({ x: node.x, y: node.y, z: node.z, yaw });
    }
  }
  return starts;
}

function escapeTick(map: ArenaMap, side: Team, start: Start, seed: number, model: NeuralPolicyModel) {
  const game = new Match(map, '1v1');
  const kit: PlayerInfo = { name: 'pilot', team: side, skins: [], bot: true, char: 4,
    loadout: ['longnight', 'corona', 'blade'], utility: 'smoke' };
  game.addPlayer('pilot', kit, opponentWithLaneRandom(model, rng(seed)));
  game.addPlayer('rival', { ...kit, name: 'rival', team: side === 'A' ? 'B' : 'A' });
  game.phase = 'countdown'; game.phaseT = 1; game.step(); game.snapshot();
  const pilot = game.player('pilot')!, rival = game.player('rival')!;
  Object.assign(pilot, start, { vx: 0, vy: 0, vz: 0, pitch: 0, grounded: true });
  if ([1.1, playerHitbox(rival.crouched).headY].some(height => game.heroes.visible(
    [start.x, start.y + map.eye, start.z], [rival.x, rival.y + height, rival.z]))) return null;
  const life = pilot.lifeId;
  for (let tick = 1; tick <= 4 * TICK_HZ; tick++) {
    game.step(); game.snapshot();
    if (!pilot.alive || pilot.lifeId !== life) break;
    if (Math.hypot(pilot.x - start.x, pilot.z - start.z) >= 2) return tick;
  }
  return Infinity;
}

export function evaluateWallEscape(mapId: string, side: Team, seed: number, repeats: number,
  candidate: NeuralPolicyModel, incumbent: NeuralPolicyModel) {
  const map = getMap(mapId), starts = wallStarts(map, side);
  const random = rng(trialSeed(seed, 'wall-start', mapId, side === 'A' ? 0 : 1));
  const result = { map: mapId, side, attempted: 0, trials: 0, candidate: { byTwoSeconds: 0, byFourSeconds: 0 },
    incumbent: { byTwoSeconds: 0, byFourSeconds: 0 } };
  // Bound the cost on maps with little cover near the spawn. Report the actual denominator.
  while (starts.length && result.trials < repeats && result.attempted < repeats * 4) {
    result.attempted++;
    const i = Math.floor(random() * starts.length);
    const start = starts[i];
    starts[i] = starts[starts.length - 1]; starts.pop();
    const trial = trialSeed(seed, 'wall-pilot', mapId, result.trials);
    const mine = escapeTick(map, side, start, trial, candidate);
    if (mine === null) continue;
    const theirs = escapeTick(map, side, start, trial, incumbent);
    if (theirs === null) throw new Error('Wall fixture visibility differed between policies');
    result.trials++;
    for (const [counts, tick] of [[result.candidate, mine], [result.incumbent, theirs]] as const) {
      if (tick <= 2 * TICK_HZ) counts.byTwoSeconds++;
      if (tick <= 4 * TICK_HZ) counts.byFourSeconds++;
    }
  }
  return result;
}
