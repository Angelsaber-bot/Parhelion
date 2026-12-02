import { afterEach, describe, expect, it, vi } from 'vitest';
import { getMap } from '../shared/arenaMap.ts';
import { navFor } from '../shared/botLocomotion.ts';
import { botObserver, V5_FEATURE_COUNT, V5_FEATURES, V5_PREFIX, walkable } from '../shared/botObservation.ts';
import { playAction, seededRandom } from '../shared/botNeuralControl.ts';
import { BTN } from '../shared/sim.ts';
import { bundledOpponent, currentRelease, learnedOpponent } from '../shared/learnedOpponent.ts';
import { legacyOpponent } from '../shared/legacyOpponent.ts';
import { lineOfSight, type Vec3 } from '../shared/map.ts';
import { Match } from '../shared/match.ts';
import { createNeuralPolicy, decisionTicks, featureCount, parseNeuralPolicy } from '../shared/neuralPolicy.ts';
import { PUBLIC_TRAINER, releasedBotPolicies } from '../shared/releasedBotPolicy.ts';

const live = (map = 'aster') => {
  const m = new Match(getMap(map), '1v1');
  m.addPlayer('pilot', { name: 'pilot', team: 'A', char: 2, skins: [], bot: true, loadout: ['lumen', 'longnight', 'blade'], utility: 'frag' });
  m.addPlayer('rival', { name: 'rival', team: 'B', char: 3, skins: [], bot: true, loadout: ['corona', 'firefly', 'polearm'], utility: 'smoke' });
  m.phase = 'countdown'; m.phaseT = 1; m.step(); m.snapshot();
  return m;
};

afterEach(() => vi.unstubAllGlobals());

describe('version 5 bot policy', () => {
  it('ships a valid bundled policy with its own decision interval and observation size', () => {
    expect(bundledOpponent.version).toBe(5);
    expect(bundledOpponent.controller).toBe('learned-input-v2');
    expect(featureCount(bundledOpponent)).toBe(V5_FEATURE_COUNT);
    expect(V5_FEATURES).toHaveLength(V5_FEATURE_COUNT);
    expect(decisionTicks(bundledOpponent)).toBeGreaterThanOrEqual(2);
    expect(bundledOpponent.embed.weight[0]).toHaveLength(V5_FEATURE_COUNT);
    // The research tools still load the last version 4 release explicitly.
    expect(legacyOpponent.version).toBe(4);
  });

  it('rejects malformed version 5 weights', () => {
    const raw = JSON.parse(JSON.stringify(bundledOpponent));
    expect(parseNeuralPolicy(raw)).toBeDefined();
    expect(parseNeuralPolicy({ ...raw, interval: undefined })).toBeUndefined();
    expect(parseNeuralPolicy({ ...raw, interval: 1 })).toBeUndefined();
    expect(parseNeuralPolicy({ ...raw, controller: 'learned-input-v1' })).toBeUndefined();
    expect(parseNeuralPolicy({ ...raw, play: { axisStd: 3, sample: true } })).toBeUndefined();
    expect(parseNeuralPolicy({ ...raw, play: { axisStd: .1, sample: true } })?.play).toEqual({ axisStd: .1, sample: true });
    const narrow = { ...raw, embed: { ...raw.embed, weight: raw.embed.weight.map((row: number[]) => row.slice(0, 30)) } };
    expect(parseNeuralPolicy(narrow)).toBeUndefined();
    // Version 4 weights may not carry version 5 fields.
    const v4 = JSON.parse(JSON.stringify(legacyOpponent));
    expect(parseNeuralPolicy({ ...v4, interval: 6 })).toBeUndefined();
  });

  it('samples only the listed keys at play time and keeps everything else greedy', () => {
    const raw = JSON.parse(JSON.stringify(bundledOpponent));
    expect(parseNeuralPolicy({ ...raw, play: { axisStd: 0, sample: false, keys: BTN.SHIELD | BTN.THROW } })?.play)
      .toEqual({ axisStd: 0, sample: false, keys: BTN.SHIELD | BTN.THROW });
    expect(parseNeuralPolicy({ ...raw, play: { axisStd: 0, sample: false, keys: 128 } })).toBeUndefined();
    const select = playAction({ axisStd: 0, sample: false, keys: BTN.SHIELD | BTN.THROW }, seededRandom(3));
    // Fire is clearly on, jump clearly off, the ability a coin flip and the throw never.
    const logits = [.3, -.2, .5, .9, 4, -4, -4, 0, -4, -4, -30, 5, 0, 0];
    let ability = 0;
    for (let i = 0; i < 400; i++) {
      const action = select([], logits, false);
      expect(action.axes.slice(0, 4)).toEqual(logits.slice(0, 4));
      expect(action.buttons & BTN.FIRE).toBe(BTN.FIRE);
      expect(action.buttons & (BTN.JUMP | BTN.THROW)).toBe(0);
      expect(action.weapon).toBe(0);
      if (action.buttons & BTN.SHIELD) ability++;
    }
    expect(ability).toBeGreaterThan(150);
    expect(ability).toBeLessThan(250);
    // With a threshold the listed keys become a deterministic, lower cut-off.
    const cut = playAction({ axisStd: 0, sample: false, keys: BTN.SHIELD, threshold: .09 }, seededRandom(4));
    const at = (logit: number) => cut([], [0, 0, 0, 0, 4, -4, -4, logit, -4, -4, -4, 5, 0, 0], false).buttons & BTN.SHIELD;
    expect(at(Math.log(.08 / .92))).toBe(0);
    expect(at(Math.log(.1 / .9))).toBe(BTN.SHIELD);
    expect(parseNeuralPolicy({ ...raw, play: { axisStd: 0, sample: false, keys: BTN.SHIELD, threshold: 1 } })).toBeUndefined();
  });

  it('runs the exported network on the full observation', () => {
    const policy = createNeuralPolicy(bundledOpponent);
    const out = policy.think(Array.from({ length: V5_FEATURE_COUNT }, (_, i) => Math.sin(i)));
    expect(out).toHaveLength(14);
    expect(out.every(Number.isFinite)).toBe(true);
    expect(() => policy.think(Array(30).fill(0))).toThrow();
  });

  it('never lets a hidden enemy position change what the bot observes', () => {
    const m = live('frostcourt');
    const nav = navFor(m), pilot = m.player('pilot')!, rival = m.player('rival')!;
    const eye: Vec3 = [pilot.x, pilot.y + m.map.eye, pilot.z];
    const hidden = nav.nodes.filter(n => n.links.length >= 4 && Math.hypot(n.x - pilot.x, n.z - pilot.z) > 8 &&
      !lineOfSight(m.map, eye, [n.x, n.y + 1.1, n.z]) && !lineOfSight(m.map, eye, [n.x, n.y + 1.6, n.z]));
    expect(hidden.length).toBeGreaterThan(10);
    const views = [hidden[0], hidden[Math.floor(hidden.length / 2)], hidden.at(-1)!].map(n => {
      Object.assign(rival, { x: n.x, y: n.y, z: n.z });
      const observer = botObserver(seededRandom(5));
      observer.tick(m, pilot);
      return observer.observe(m, pilot);
    });
    expect(views[0]).toHaveLength(V5_FEATURE_COUNT);
    expect(views[1]).toEqual(views[0]);
    expect(views[2]).toEqual(views[0]);
  });

  it('withholds a newly visible enemy for at least one decision, then reports it', () => {
    const m = live('aster');
    const nav = navFor(m), pilot = m.player('pilot')!, rival = m.player('rival')!;
    const eye: Vec3 = [pilot.x, pilot.y + m.map.eye, pilot.z];
    const spot = nav.nodes.find(n => {
      const d = Math.hypot(n.x - pilot.x, n.z - pilot.z);
      return d > 6 && d < 15 && Math.abs(n.y - pilot.y) < .3 && lineOfSight(m.map, eye, [n.x, n.y + 1.1, n.z]) &&
        lineOfSight(m.map, eye, [n.x, n.y + 1.6, n.z]);
    })!;
    Object.assign(rival, { x: spot.x, y: spot.y, z: spot.z });
    pilot.yaw = Math.atan2(-(spot.x - pilot.x), -(spot.z - pilot.z));
    pilot.pitch = Math.atan2(spot.y + 1.2 - eye[1], Math.hypot(spot.x - pilot.x, spot.z - pilot.z));
    const observer = botObserver(() => .99); // the fast branch: one decision of noticing time
    observer.tick(m, pilot);
    const first = observer.observe(m, pilot);
    expect(first.slice(0, 5)).toEqual([0, 0, 0, 0, 0]);
    m.tick += 6;
    observer.tick(m, pilot);
    const second = observer.observe(m, pilot);
    expect(second[0]).toBe(1);
    expect(Math.abs(second[1])).toBeLessThan(.05);
    // Crosshair indicator is part of the HUD block near the end of the vector.
    expect(second[V5_FEATURES.indexOf('crosshair')]).toBe(1);
    expect(first.slice(V5_PREFIX)).toHaveLength(V5_FEATURE_COUNT - V5_PREFIX);
  });

  it('measures walkable room around the body', () => {
    const m = live('aster');
    const p = m.player('pilot')!;
    const around = Array.from({ length: 16 }, (_, i) => walkable(m.map, p.x, p.y, p.z, -Math.sin(i * Math.PI / 8), -Math.cos(i * Math.PI / 8)));
    expect(Math.max(...around)).toBeGreaterThan(0);
    expect(around.every(d => d >= 0 && d <= 4)).toBe(true);
  });

  it('replays the same inputs for the same seat', () => {
    const run = () => {
      const m = live('sakura');
      const a = learnedOpponent(bundledOpponent), b = learnedOpponent(bundledOpponent);
      m.slots.get('pilot')!.controller = a;
      m.slots.get('rival')!.controller = b;
      for (let i = 0; i < 240; i++) { m.step(); m.snapshot(); }
      const p = m.player('pilot')!, r = m.player('rival')!;
      return [p.x, p.z, p.yaw, r.x, r.z, r.yaw, m.score.A, m.score.B];
    };
    expect(run()).toEqual(run());
  });

  it('keeps the bundled policy when the service still serves an older release', async () => {
    expect(currentRelease(legacyOpponent)).toBe(false);
    expect(currentRelease(bundledOpponent)).toBe(true);
    // Within version 5 the release number orders weights: the first v5 release yields to the bundled one.
    expect(bundledOpponent.release).toBeGreaterThanOrEqual(2);
    expect(currentRelease({ ...bundledOpponent, release: undefined })).toBe(false);
    expect(currentRelease({ ...bundledOpponent, release: bundledOpponent.release! + 1 })).toBe(true);
    expect(parseNeuralPolicy({ ...JSON.parse(JSON.stringify(legacyOpponent)), release: 2 })).toBeUndefined();
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json(legacyOpponent)));
    expect((await releasedBotPolicies(PUBLIC_TRAINER).forMatch()).neural).toBeUndefined();
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json(bundledOpponent)));
    expect((await releasedBotPolicies(PUBLIC_TRAINER).forMatch()).neural?.version).toBe(5);
  });
});
