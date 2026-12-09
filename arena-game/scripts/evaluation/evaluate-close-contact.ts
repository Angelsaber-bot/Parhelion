// The same visible encounter is replayed with both actors, target motions and seats.
// Only the test target is scripted. The pilot keeps its normal sensors and controls.
import { getMap } from '../../shared/maps/arenaMap.ts';
import { navFor } from '../../shared/ai/botLocomotion.ts';
import { TICK_HZ, type Loadout, type UtilityId } from '../../shared/content.ts';
import { humanObservation } from '../../shared/combat/humanCombat.ts';
import { opponentWithLaneRandom } from '../../shared/ai/learnedOpponent.ts';
import { Match, type Controller } from '../../shared/match.ts';
import type { NavNode } from '../../shared/physics/nav.ts';
import type { NeuralPolicyModel } from '../../shared/ai/neuralPolicy.ts';
import { rng } from './evaluate-spawn-search.ts';
import { trialSeed } from '../self-play-seeds.ts';

type Start = Pick<NavNode, 'x' | 'y' | 'z'>;
// Completed public rules-43 1v1 rounds. These are equipment/score fixtures
// from aggregate match telemetry, separate from the consented training corpus.
interface MatchReference {
  map: string; at: number; bot: number; human: number;
  kit: Loadout; targetKit: Loadout; targetUtility: UtilityId; humanScore: number; botScore: number;
}
const references: MatchReference[] = [
  { map: 'frostcourt', at: 1795479452903, bot: 6, human: 3, kit: ['firefly', 'longnight', 'hammer'],
    targetKit: ['corona', 'longnight', 'hammer'], targetUtility: 'frag', humanScore: 7, botScore: 0 },
  { map: 'homeward', at: 1795382557118, bot: 3, human: 7, kit: ['corona', 'longnight', 'polearm'],
    targetKit: ['longnight', 'corona', 'polearm'], targetUtility: 'smoke', humanScore: 7, botScore: 2 },
  { map: 'blackflag', at: 1795381709043, bot: 6, human: 7, kit: ['corona', 'firefly', 'hammer'],
    targetKit: ['longnight', 'corona', 'polearm'], targetUtility: 'smoke', humanScore: 7, botScore: 1 },
];
// Recent completed matches, available separately so archived comparisons still replay exactly.
export const decemberContactReferences: MatchReference[] = [
  { map: 'frostcourt', at: 1796272881449, bot: 5, human: 4, kit: ['longnight', 'firefly', 'polearm'],
    targetKit: ['longnight', 'lumen', 'polearm'], targetUtility: 'smoke', humanScore: 4, botScore: 7 },
  { map: 'homeward', at: 1795744710489, bot: 6, human: 3, kit: ['halo', 'firefly', 'blade'],
    targetKit: ['corona', 'longnight', 'hammer'], targetUtility: 'frag', humanScore: 4, botScore: 1 },
  ...references.filter(reference => reference.map === 'blackflag'),
];
interface Fixture {
  reference: MatchReference; a: Start; b: Start; angle: number; laneSeed: number;
}

function encounter(f: Fixture, reverse: boolean, mx: number, model?: NeuralPolicyModel) {
  const side = reverse ? 'B' : 'A', other = reverse ? 'A' : 'B';
  const game = new Match(getMap(f.reference.map), '1v1');
  const info = { name: 'probe', skins: [], bot: true };
  const targetDriver: Controller = { think(match, id) {
    const me = match.player(id)!;
    return { seq: match.tick, view: match.tick, yaw: me.yaw, pitch: 0, mx,
      mz: 0, buttons: 0, weapon: me.weaponSlot };
  } };
  game.addPlayer('pilot', { ...info, team: side, char: f.reference.bot, loadout: f.reference.kit }, model && opponentWithLaneRandom(model, rng(f.laneSeed)));
  game.addPlayer('target', { ...info, team: other, char: f.reference.human, loadout: f.reference.targetKit,
    utility: f.reference.targetUtility }, targetDriver);
  const a = reverse ? f.b : f.a, b = reverse ? f.a : f.b;
  const yaw = Math.atan2(a.x - b.x, a.z - b.z);
  const pilot = game.player('pilot')!, target = game.player('target')!;
  Object.assign(pilot, { x: a.x, y: a.y, z: a.z, yaw: yaw + f.angle,
    pitch: Math.atan2(b.y - a.y, Math.hypot(a.x - b.x, a.z - b.z)), grounded: true });
  Object.assign(target, { x: b.x, y: b.y, z: b.z, yaw: yaw + Math.PI, grounded: true });
  game.phase = 'live'; game.phaseT = 3 * TICK_HZ;
  for (const seat of game.slots.values()) seat.spawnProtectedUntilTick = 0;
  return { game, pilot, target };
}

function clearStart(f: Fixture, reverse: boolean, mx: number) {
  const { game, pilot, target } = encounter(f, reverse, mx);
  const seen = humanObservation(game.map, pilot, [{ team: target.team, crouched: false, feet: [target.x, target.y, target.z] }],
    (a, b) => game.heroes.visible(a, b), [0, 0]);
  if (seen[0] !== 1) return false;
  const x = target.x, z = target.z;
  for (let tick = 0; tick < TICK_HZ / 2; tick++) game.step();
  return Math.hypot(target.x - x, target.z - z) >= 1;
}

export function closeContact(candidate: NeuralPolicyModel, incumbent: NeuralPolicyModel, seed: number, pairs = 8, matches = references) {
  return matches.flatMap(reference => {
    const { map } = reference;
    const draw = rng(trialSeed(seed, 'close-contact', map));
    const nodes = navFor({ map: getMap(map) }).nodes;
    const starts: Fixture[] = [];
    for (let i = 0; i < 12000 && starts.length < pairs; i++) {
      const a = nodes[Math.floor(draw() * nodes.length)], b = nodes[Math.floor(draw() * nodes.length)];
      const d = Math.hypot(a.x - b.x, a.z - b.z);
      if (d < 3 || d > 12) continue;
      const f = { reference, a, b, angle: (draw() - .5) * .7, laneSeed: trialSeed(seed, 'close-lane', map, starts.length) };
      if ([-1, 1].every(mx => clearStart(f, false, mx) && clearStart(f, true, mx))) starts.push(f);
    }
    if (starts.length !== pairs) throw Error('Insufficient paired close-contact starts on ' + map);
    const byMotion = [-1, 0, 1].map(mx => {
      const score = (model: NeuralPolicyModel) => {
        let byHalfSecond = 0, byTwoSeconds = 0;
        const hitsByStart = starts.map(() => 0);
        const earlyHitsByStart = starts.map(() => 0);
        for (const [i, f] of starts.entries()) for (const reverse of [false, true]) {
          const { game, pilot, target } = encounter(f, reverse, mx, model);
          for (let tick = 1; tick <= 2 * TICK_HZ && pilot.alive && target.alive; tick++) {
            game.step();
            if (game.snapshot().events.some(e => e.t === 'hit' && e.shooter === 'pilot' && e.victim === 'target' && e.dmg > 0)) {
              byTwoSeconds++; hitsByStart[i]++;
              if (tick <= TICK_HZ / 2) { byHalfSecond++; earlyHitsByStart[i]++; }
              break;
            }
          }
        }
        return { totals: { byHalfSecond, byTwoSeconds }, hitsByStart, earlyHitsByStart };
      };
      const pilot = score(candidate), rival = score(incumbent);
      return { mx, trials: starts.length * 2, candidate: pilot.totals, incumbent: rival.totals,
        earlyMargins: rival.earlyHitsByStart.map((hits, i) => hits - pilot.earlyHitsByStart[i]),
        incumbentMargins: rival.hitsByStart.map((hits, i) => hits - pilot.hitsByStart[i]) };
    });
    const [left, still, right] = byMotion;
    const movingTotals = (actor: 'candidate' | 'incumbent') => ({
      byHalfSecond: left[actor].byHalfSecond + right[actor].byHalfSecond,
      byTwoSeconds: left[actor].byTwoSeconds + right[actor].byTwoSeconds,
    });
    return [
      { map, reference, moving: false, trials: still.trials, candidate: still.candidate,
        incumbent: still.incumbent, earlyMargins: still.earlyMargins, incumbentMargins: still.incumbentMargins, directions: [] },
      { map, reference, moving: true, trials: left.trials + right.trials, candidate: movingTotals('candidate'),
        incumbent: movingTotals('incumbent'), directions: [left, right],
        earlyMargins: left.earlyMargins.map((margin, i) => margin + right.earlyMargins[i]),
        incumbentMargins: left.incumbentMargins.map((margin, i) => margin + right.incumbentMargins[i]) },
    ];
  });
}
