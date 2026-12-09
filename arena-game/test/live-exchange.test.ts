import { describe, expect, it, vi } from 'vitest';
import { exchangeDecision, LiveExchange, type ExchangeDecision } from '../scripts/arena-rl/live-exchange.ts';
import { getMap } from '../shared/maps/arenaMap.ts';
import { botObserver } from '../shared/ai/botObservation.ts';
import { seededRandom } from '../shared/ai/botNeuralControl.ts';
import { buildMap } from '../shared/physics/map.ts';
import { Match } from '../shared/match.ts';
import type { Team } from '../shared/content.ts';

const body = (id: string, x: number, lifeId = 1) => ({ id, team: id[0] as Team, x, y: 0, z: 0, alive: true, lifeId });
const frame = (tick: number, confidence: number, id = 'B0'): ExchangeDecision =>
  ({ tick, lifeId: 1, target: { id, lifeId: 1 }, seen: [confidence, 0, 0, .2], intent: [0, 0] });
const mean = [.1, .2, .3, .4], sigma = [0, 0, .3, .3];
const rival = (id: string) => body(id, 10);

describe('mid-route neural rival movement sampling', () => {
  it('requires travel and a fresh, noticed sighting of a living rival of the same identity and life', () => {
    const duel = new LiveExchange(0, 74, 'A0');
    duel.afterStep(1, body('A0', 0), rival, frame(1, 1));
    duel.afterStep(20, body('A0', 2), rival, frame(20, 1));
    duel.afterStep(40, body('A0', 7), rival, frame(40, .5));
    duel.afterStep(41, body('A0', 7), rival, frame(40, 1));
    duel.afterStep(42, body('A0', 7), () => body('B1', 10), frame(42, 1));
    duel.afterStep(43, body('A0', 7), id => body(id, 10, 2), frame(43, 1));
    duel.afterStep(44, body('A0', 7), rival, frame(44, 1, 'A1'));
    duel.afterStep(45, body('A1', 7), rival, frame(45, 1));
    expect(duel.movement('B0', 46, mean, sigma)).toBeUndefined();
    duel.afterStep(48, body('A0', 7), rival, frame(48, 1, 'B1'));
    expect(duel.report.rivalId).toBe('B1');
    expect(duel.movement('B0', 49, mean, sigma)).toBeUndefined();
    expect(duel.movement('B1', 49, mean, sigma)).toHaveLength(2);
    duel.hit('A0', 'B1', 42);
    duel.hit('B1', 'A0', 7);
    duel.hit('A1', 'B1', 60);
    duel.hit('B0', 'A0', 80);
    duel.afterStep(54, body('A0', 7), rival, frame(48, 1, 'B1'));
    expect(duel.report.intent).toHaveLength(1);
    duel.afterStep(55, body('A0', 7), rival, frame(55, 1, 'B0'));
    expect(duel.report.seen).toEqual([[1, 0, 0, .2], [-1, 0, 0, 0]]);
    duel.afterStep(56, body('A0', 7), id => ({ ...rival(id), alive: false }), frame(56, 0));
    expect(duel.movement('B1', 56, mean, sigma)).toBeUndefined();
    expect([duel.report.start, duel.report.dealt, duel.report.taken]).toEqual([48, 42, 7]);
  });

  it('samples only the locked rival around its neural means, without consuming other players’ draws', () => {
    const arms = [new LiveExchange(0, 51, 'A0'), new LiveExchange(1, 51, 'A0')];
    for (const duel of arms) {
      duel.afterStep(1, body('A0', 0), rival, frame(1, 0));
      duel.afterStep(49, body('A0', 5), rival, frame(49, 1));
    }
    // A call from the other enemy in just one leg must not advance the paired Gaussian draw.
    expect(arms[0].movement('B1', 50, mean, sigma)).toBeUndefined();
    const [a, b] = arms.map(x => x.movement('B0', 50, mean, sigma)!);
    expect(a).not.toEqual(b);
    expect(a[0] + b[0]).toBeCloseTo(2 * mean[2]);
    expect(a[1] + b[1]).toBeCloseTo(2 * mean[3]);
    expect(arms[0].movement('B0', 52, [0, 0, 2.3, -.6], sigma)![0] - a[0]).toBeCloseTo(2);
    arms[0].afterStep(349, body('A0', 7), rival, frame(349, 0));
    expect(arms[0].movement('B0', 350, mean, sigma)).toBeUndefined();
  });

  it('uses the actor’s noticed camera selection, including occlusion, teammates and decoys', () => {
    const map = buildMap({ ...getMap('aster').data, objects: [
      { id: 'screen', type: 'box', position: [0, 2, -3], size: [1.4, 4, .25], material: 'stone', role: 'wall', collision: true },
    ] });
    const match = new Match(map, '2v2');
    for (const [id, x, z] of [['A0', 0, 0], ['A1', 0, -1], ['B0', 0, -6], ['B1', 4, -6]] as const) {
      match.addPlayer(id, { name: id, team: id[0] as Team, char: 0, skins: [], bot: true, loadout: ['lumen', 'longnight', 'blade'], utility: 'frag' });
      Object.assign(match.player(id)!, { alive: true, x, z, y: 0, yaw: 0, pitch: 0 });
    }
    const me = match.player('A0')!, camera = botObserver(seededRandom(19));
    const read = () => {
      match.tick += 6;
      camera.tick(match, me);
      const obs = camera.observe(match, me);
      return exchangeDecision(match, me, obs, mean);
    };
    expect(read().target).toBeUndefined(); // noticing delay
    let decision = read();
    if (!decision.seen[0]) decision = read();
    expect(decision.seen[0]).toBe(1);
    expect(decision.target?.id).toBe('B1'); // A1 is central, B0 is behind the screen
    Object.assign(match.player('B1')!, { z: 6 });
    expect(read().target).toBeUndefined();
    Object.assign(match.player('B1')!, { z: -6 });
    vi.spyOn(match.heroes, 'decoys').mockReturnValue([{ ...match.player('B0')!, id: 'echo-1', x: 0, z: -2 }]);
    decision = read();
    expect(decision.seen[0]).toBe(1);
    expect(decision.target).toBeUndefined(); // visible decoy outranks the real, off-centre rival
  });
});
