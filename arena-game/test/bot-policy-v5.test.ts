import { afterEach, describe, expect, it, vi } from 'vitest';
import { getMap } from '../shared/maps/arenaMap.ts';
import { navFor } from '../shared/ai/botLocomotion.ts';
import { botObserver, V5_BASE_FEATURE_COUNT, V5_CLIMB_FEATURE_COUNT, V5_FEATURE_COUNT, V5_FEATURES, V5_PREFIX, walkable, weaponDps } from '../shared/ai/botObservation.ts';
import { WEAPONS } from '../shared/content.ts';
import { playAction, seededRandom } from '../shared/ai/botNeuralControl.ts';
import { BTN } from '../shared/sim.ts';
import { bundledOpponent, currentRelease, learnedOpponent, opponentWithLaneRandom } from '../shared/ai/learnedOpponent.ts';
import { legacyOpponent } from '../shared/ai/legacyOpponent.ts';
import { buildMap, lineOfSight, type ArenaMap, type MapObject, type Vec3 } from '../shared/physics/map.ts';
import { Match } from '../shared/match.ts';
import { createNeuralPolicy, decisionTicks, featureCount, parseNeuralPolicy } from '../shared/ai/neuralPolicy.ts';
import { PUBLIC_TRAINER, releasedBotPolicies } from '../shared/ai/releasedBotPolicy.ts';

const live = (map: string | ArenaMap = 'aster') => {
  const m = new Match(typeof map === 'string' ? getMap(map) : map, '1v1');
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
    expect([V5_BASE_FEATURE_COUNT, V5_CLIMB_FEATURE_COUNT, V5_FEATURE_COUNT]).toContain(featureCount(bundledOpponent));
    expect(V5_FEATURES).toHaveLength(V5_FEATURE_COUNT);
    expect(decisionTicks(bundledOpponent)).toBeGreaterThanOrEqual(2);
    expect(bundledOpponent.embed.weight[0]).toHaveLength(featureCount(bundledOpponent));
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

  it('presses keys and switches weapons past per-key and slot cut-offs', () => {
    const raw = JSON.parse(JSON.stringify(bundledOpponent));
    const mode = { axisStd: 0, sample: false, keys: BTN.SHIELD | BTN.THROW, thresholds: [.5, .5, .5, .09, .5, .5, .2], slot: .25 };
    expect(parseNeuralPolicy({ ...raw, play: mode })?.play).toEqual(mode);
    expect(parseNeuralPolicy({ ...raw, play: { ...mode, thresholds: [.5, .5] } })).toBeUndefined();
    expect(parseNeuralPolicy({ ...raw, play: { ...mode, thresholds: [.5, .5, .5, 0, .5, .5, .2] } })).toBeUndefined();
    expect(parseNeuralPolicy({ ...raw, play: { ...mode, slot: 1 } })).toBeUndefined();
    const select = playAction(mode, seededRandom(6));
    const holding = (slot: number) => {
      const obs = Array(V5_FEATURE_COUNT).fill(0);
      obs[V5_FEATURES.indexOf('slot.0') + slot] = 1;
      return obs;
    };
    const logit = (p: number) => Math.log(p / (1 - p));
    const act = (throwP: number, slots: number[], held = 0) =>
      select(holding(held), [0, 0, 0, 0, 4, -4, -4, -4, -4, -4, logit(throwP), ...slots], false);
    expect(act(.15, [3, 0, 0]).buttons & BTN.THROW).toBe(0);
    expect(act(.25, [3, 0, 0]).buttons & BTN.THROW).toBe(BTN.THROW);
    // Slot 1 at about 19% stays below the cut-off, at about 31% it is taken; a held slot is kept otherwise.
    expect(act(.1, [2, .55, -3]).weapon).toBe(0);
    expect(act(.1, [2, 1.2, -3]).weapon).toBe(1);
    expect(act(.1, [-3, 2, -1], 1).weapon).toBe(1);
    expect(act(.1, [-3, 2, 3], 1).weapon).toBe(2);
  });

  it('runs the exported network on its observation', () => {
    const policy = createNeuralPolicy(bundledOpponent);
    const out = policy.think(Array.from({ length: featureCount(bundledOpponent) }, (_, i) => Math.sin(i)));
    expect(out).toHaveLength(14);
    expect(out.every(Number.isFinite)).toBe(true);
    expect(() => policy.think(Array(30).fill(0))).toThrow();
  });

  it('still runs weights of releases 1 to 3, which read the inputs before the frag block', () => {
    const raw = JSON.parse(JSON.stringify(bundledOpponent));
    // Older actors predate the route head and ignore inputs added after the climb block.
    delete raw.routeHead;
    delete raw.observe;
    raw.release = 1;
    const fit = (row: number[], columns: number) => Array.from({ length: columns },
      (_, index) => index < V5_CLIMB_FEATURE_COUNT ? row[index] ?? 0 : 0);
    const cut = (columns: number) => ({ ...raw, embed: { ...raw.embed, weight: raw.embed.weight.map((row: number[]) => fit(row, columns)) },
      skip: { weight: raw.skip.weight.map((row: number[]) => fit(row, columns)) } });
    expect(featureCount(parseNeuralPolicy(cut(V5_FEATURE_COUNT))!)).toBe(V5_FEATURE_COUNT);
    const deployed = parseNeuralPolicy(cut(V5_CLIMB_FEATURE_COUNT))!;
    expect(featureCount(deployed)).toBe(V5_CLIMB_FEATURE_COUNT);
    const model = createNeuralPolicy(parseNeuralPolicy(cut(V5_FEATURE_COUNT))!);
    const unchanged = createNeuralPolicy(deployed);
    for (let frame = 0; frame < 8; frame++) {
      const obs = Array.from({ length: V5_FEATURE_COUNT }, (_, i) => Math.sin(i + frame));
      expect(model.think(obs)).toEqual(unchanged.think(obs.slice(0, V5_CLIMB_FEATURE_COUNT)));
    }
    const older = parseNeuralPolicy(cut(V5_BASE_FEATURE_COUNT))!;
    expect(older).toBeDefined();
    expect(featureCount(older)).toBe(V5_BASE_FEATURE_COUNT);
    expect(parseNeuralPolicy(cut(V5_BASE_FEATURE_COUNT + 1))).toBeUndefined();
    const m = live('sakura');
    m.slots.get('pilot')!.controller = learnedOpponent(older);
    m.slots.get('rival')!.controller = learnedOpponent(bundledOpponent);
    for (let i = 0; i < 120; i++) { m.step(); m.snapshot(); }
    expect(Number.isFinite(m.player('pilot')!.x)).toBe(true);
  });

  it('compares each loadout slot\'s damage per second at the fight range', () => {
    const weapon = (id: string) => WEAPONS.find(w => w.id === id)!;
    expect(weaponDps(weapon('corona'), 4)).toBeGreaterThan(weaponDps(weapon('lumen'), 4));
    expect(weaponDps(weapon('corona'), 20)).toBeLessThan(weaponDps(weapon('longnight'), 20));
    expect(weaponDps(weapon('lumen'), 20)).toBeGreaterThan(weaponDps(weapon('longnight'), 20));
    expect(weaponDps(weapon('blade'), 2)).toBeGreaterThan(0);
    expect(weaponDps(weapon('blade'), 6)).toBe(0);
    // No enemy in view or remembered: the comparison uses a typical 20 m fight. The pilot carries lumen, longnight, blade.
    const m = live('aster'), pilot = m.player('pilot')!, observer = botObserver(seededRandom(9));
    observer.tick(m, pilot);
    const obs = observer.observe(m, pilot), at = V5_FEATURES.indexOf('slot0.dps');
    expect(obs.slice(at, at + 3).map(v => +v.toFixed(3))).toEqual([.333, .141, 0]);
  });

  it('notices a frag in view or at its feet, never one behind it or a teammate\'s', () => {
    const m = live('aster');
    const pilot = m.player('pilot')!, nav = navFor(m);
    const eye: Vec3 = [pilot.x, pilot.y + m.map.eye, pilot.z];
    const ahead = nav.nodes.find(n => {
      const d = Math.hypot(n.x - pilot.x, n.z - pilot.z);
      return d > 6 && d < 12 && Math.abs(n.y - pilot.y) < .3 && lineOfSight(m.map, eye, [n.x, n.y + .09, n.z]);
    })!;
    pilot.yaw = Math.atan2(-(ahead.x - pilot.x), -(ahead.z - pilot.z));
    pilot.pitch = -.2;
    const frag = (id: number, x: number, z: number, y: number, team: 'A' | 'B', owner: string) =>
      ({ id, owner, team, kind: 'frag' as const, x, y: y + .09, z, vx: 0, vy: 0, vz: 0, fuse: 60, rest: true });
    const block = (obs: number[]) => obs.slice(V5_FEATURES.indexOf('frag.noticed'), V5_FEATURES.indexOf('frag.mine') + 1);
    const look = () => {
      const observer = botObserver(seededRandom(7));
      observer.tick(m, pilot);
      return block(observer.observe(m, pilot));
    };
    expect(look()).toEqual([0, 0, 0, 0, 0, 0]);
    m.grenades.push(frag(1, ahead.x, ahead.z, ahead.y, 'B', 'rival'));
    const seen = look();
    expect(seen[0]).toBe(1);
    expect(seen[2]).toBeGreaterThan(.95); // straight ahead
    expect(seen[3]).toBeCloseTo(Math.hypot(ahead.x - pilot.x, ahead.z - pilot.z) / 12, 2);
    expect(seen[5]).toBe(0);
    // Behind the camera and past hearing range: not noticed. At the feet: heard wherever the camera points.
    m.grenades.length = 0;
    m.grenades.push(frag(2, 2 * pilot.x - ahead.x, 2 * pilot.z - ahead.z, pilot.y, 'B', 'rival'));
    expect(look()[0]).toBe(0);
    m.grenades.push(frag(3, pilot.x + Math.sin(pilot.yaw) * 2, pilot.z + Math.cos(pilot.yaw) * 2, pilot.y, 'B', 'rival'));
    expect(look()[0]).toBe(1);
    // A teammate's frag cannot hurt this player; its own frag can and is marked as its own.
    m.grenades.length = 0;
    m.grenades.push(frag(4, ahead.x, ahead.z, ahead.y, 'A', 'mate'));
    expect(look()[0]).toBe(0);
    m.grenades.push(frag(5, ahead.x, ahead.z, ahead.y, 'A', 'pilot'));
    expect(look()[5]).toBe(1);
    // A frag that went off is forgotten.
    const observer = botObserver(seededRandom(8));
    observer.tick(m, pilot);
    expect(block(observer.observe(m, pilot))[0]).toBe(1);
    m.grenades.length = 0;
    m.tick += 6;
    observer.tick(m, pilot);
    expect(block(observer.observe(m, pilot))[0]).toBe(0);
  });

  it('hears occluded shots without acquiring a tracer bearing or a remembered enemy position', () => {
    function shoot(screen: 'clear' | 'wall' | 'low wall' | 'smoke' | 'shield', x = 1, crouched = false) {
      const height = screen === 'low wall' ? 1.4 : 3;
      const wall = { id: 'cover', type: 'box' as const, position: [0, height / 2, -6] as Vec3,
        size: [10, height, .25] as Vec3, collision: true, role: 'wall', material: 'stone' };
      const floor = { ...wall, id: 'ground', position: [0, -.5, 0] as Vec3, size: [24, 1, 24] as Vec3, role: 'floor' };
      const m = live(buildMap({ ...getMap('aster').data, objects: screen.includes('wall') ? [floor, wall] : [floor] }));
      const me = m.player('pilot')!, rival = m.player('rival')!;
      Object.assign(me, { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 });
      Object.assign(rival, { x, y: 0, z: -8, yaw: 0, pitch: 0, fireCd: 0, reload: 0 });
      if (screen === 'smoke') m.smokes.push({ id: 1, owner: 'rival', x: 0, y: 0, z: -4, life: 150,
        box: { yaw: 0, width: 6, depth: 4, height: 3 } });
      if (screen === 'shield') m.shields.push({ id: 1, owner: 'rival', team: 'B', x: 0, y: 0, z: -4, yaw: 0, life: 100, hp: 100 });
      const observer = botObserver(() => .99, { matchMemory: true });
      observer.tick(m, me);
      m.queueInputs('rival', [{ seq: 1, view: m.tick, mx: 0, mz: 0, yaw: 0, pitch: 0,
        buttons: BTN.FIRE | (crouched ? BTN.CROUCH : 0), weapon: rival.weaponSlot }]);
      m.step();
      expect(m.snapshot().events.some(e => e.t === 'shot' && e.id === 'rival')).toBe(true);
      observer.tick(m, me);
      const obs = observer.observe(m, me);
      const value = (key: string) => obs[V5_FEATURES.indexOf(key)];
      return { loudness: value('shot.loudness'), near: value('shot.near'),
        tracer: [value('tracer.recency'), value('tracer.yaw'), value('tracer.pitch')], memory: value('memory.recency') };
    }

    const clear = shoot('clear');
    expect(clear.loudness).toBeGreaterThan(0);
    expect(clear.near).toBe(1);
    expect(clear.tracer[0]).toBe(1);
    expect(clear.tracer[1]).toBeLessThan(0);
    expect(clear.memory).toBe(1);
    const hidden = { ...clear, tracer: [0, 0, 0], memory: 0 };
    for (const screen of ['wall', 'smoke', 'shield'] as const) {
      expect(shoot(screen, 1), screen).toEqual(hidden);
      expect(shoot(screen, -1), screen).toEqual(hidden);
    }
    expect(shoot('low wall')).toEqual(clear);
    expect(shoot('low wall', 1, true)).toEqual(hidden);
  });

  it('updates the remembered route after a second visible muzzle flash and reports its bearing relative to the current view', () => {
    const floor = { id: 'ground', type: 'box' as const, position: [0, -.5, 0] as Vec3,
      size: [32, 1, 32] as Vec3, role: 'floor', material: 'stone', collision: true };
    const m = live(buildMap({ ...getMap('aster').data, objects: [floor] }));
    const pilot = m.player('pilot')!, rival = m.player('rival')!;
    Object.assign(pilot, { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 });
    Object.assign(rival, { x: -8, y: 0, z: -10 });
    const observer = botObserver(seededRandom(9), { matchMemory: true });
    observer.tick(m, pilot);
    function flash(x: number) {
      m.tick += 12;
      rival.x = x;
      rival.ammo[rival.weapon]--;
      observer.tick(m, pilot);
      // The muzzle was in view on this tick. The actor sees no body at its next decision.
      rival.x = 0; rival.z = 12;
      const frame = observer.observe(m, pilot);
      rival.z = -10;
      expect(frame[0]).toBe(0);
      return frame;
    }
    const memory = V5_FEATURES.indexOf('memory.sin'), tracer = V5_FEATURES.indexOf('tracer.yaw');
    const left = flash(-8), right = flash(8);
    expect(left[memory]).toBeGreaterThan(.25);
    expect(right[memory]).toBeLessThan(-.25);
    expect(right[tracer]).toBeLessThan(0);
    pilot.yaw = right[tracer]; pilot.pitch = .25; rival.z = 12;
    m.tick += 1;
    observer.tick(m, pilot);
    const turned = observer.observe(m, pilot);
    expect(turned[tracer]).toBeCloseTo(0, 8);
    expect(turned[tracer + 1]).toBeCloseTo(right[tracer + 1] - .25, 8);
  });

  it('takes a remembered upper deck via its ramp and reaches the same horizontal sighting on the floor below', () => {
    const floor: MapObject = { id: 'floor', type: 'box', role: 'floor', material: 'stone', collision: true,
      position: [0, -.5, 0], size: [32, 1, 32] };
    const deck: MapObject = { ...floor, id: 'deck', position: [0, 3.85, -6], size: [18, .3, 6] };
    const ramp: MapObject = { ...floor, id: 'ramp', type: 'ramp', axis: 'z', lowAt: 1,
      position: [7, 0, 1], size: [3, 4, 8] };
    const m = live(buildMap({ ...getMap('aster').data, objects: [floor, deck, ramp] }));
    const me = m.player('pilot')!, rival = m.player('rival')!;
    function revisit(y: number, crouched: boolean) {
      Object.assign(me, { x: 0, y: 0, z: 5, yaw: 0, pitch: 0 });
      Object.assign(rival, { x: 0, y, z: -3.25, crouched });
      const observer = botObserver(seededRandom(1), { aimError: false });
      let f: number[] = [];
      for (let i = 0; i < 4; i++) {
        m.tick += 6; observer.tick(m, me); f = observer.observe(m, me);
      }
      expect(f[0]).toBe(1);
      // Revisit the horizontal position at ground level while the rival is out of view.
      me.z = -3.25; rival.z = 12; m.tick += 6;
      observer.tick(m, me); f = observer.observe(m, me);
      expect(f[0]).toBe(0);
      return { recency: f[V5_FEATURES.indexOf('memory.recency')], distance: f[V5_FEATURES.indexOf('memory.distance')],
        direction: f[V5_FEATURES.indexOf('memory.sin')] };
    }
    expect(revisit(0, false)).toEqual({ recency: 0, distance: 0, direction: 0 });
    for (const crouched of [false, true]) {
      const upper = revisit(4, crouched);
      expect(upper.recency).toBeGreaterThan(.9);
      expect(upper.distance).toBeGreaterThan(.1);
      expect(upper.direction).toBeLessThan(-.2);
    }
  });

  it('uses decaying reacquisition confidence only for a noticed return of the same rival at a different position', () => {
    const floor: MapObject = { id: 'ground', type: 'box', position: [0, -.5, 0], size: [32, 1, 32],
      role: 'floor', material: 'stone', collision: true };
    function probe(reacquired: boolean, newX: number, changeRival = false) {
      const m = live(buildMap({ ...getMap('aster').data, objects: [floor] }));
      const me = m.player('pilot')!;
      let rival = m.player('rival')!;
      Object.assign(me, { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 });
      const observer = botObserver(seededRandom(1), { aimError: false, reacquired });
      function sample(x: number, z: number, dt = 6) {
        Object.assign(rival, { x, y: 0, z });
        m.tick += dt; observer.tick(m, me);
        return observer.observe(m, me);
      }
      const offset = V5_FEATURES.indexOf('lost.sin');
      const strength = (frame: number[]) => Math.hypot(frame[offset], frame[offset + 1]);
      for (let i = 0; i < 4; i++) sample(-4, -9);
      const first = strength(sample(0, 12));
      if (changeRival) {
        const info = m.slots.get('rival')!.info;
        m.removePlayer('rival'); m.addPlayer('second', info);
        rival = m.player('second')!;
      }
      for (let i = 0; i < 4; i++) sample(newX, -9, i === 0 ? 30 : 6);
      const after = strength(sample(0, 12));
      const later = strength(sample(0, 12, 100));
      const faded = strength(sample(0, 12, 100));
      return { first, after, later, faded };
    }
    const fresh = probe(true, 4);
    expect(fresh.first).toBe(0);
    expect(fresh.after).toBeGreaterThan(.9);
    expect(fresh.later).toBeGreaterThan(0);
    expect(fresh.later).toBeLessThan(fresh.after);
    expect(fresh.faded).toBe(0);
    expect(probe(true, -4).after).toBe(0);
    expect(probe(true, 4, true).after).toBe(0);
    expect(probe(false, 4).first).toBeCloseTo(1);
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
    const observer = botObserver(() => .99, { aimError: false }); // the fast branch: one decision of noticing time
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

  it('perceives a clear target with a human aim error that settles while it is tracked', () => {
    const m = live('aster');
    const nav = navFor(m), pilot = m.player('pilot')!, rival = m.player('rival')!;
    const eye: Vec3 = [pilot.x, pilot.y + m.map.eye, pilot.z];
    const spot = nav.nodes.find(n => {
      const d = Math.hypot(n.x - pilot.x, n.z - pilot.z);
      return d > 8 && d < 15 && Math.abs(n.y - pilot.y) < .3 && lineOfSight(m.map, eye, [n.x, n.y + 1.1, n.z]) &&
        lineOfSight(m.map, eye, [n.x, n.y + 1.6, n.z]);
    })!;
    Object.assign(rival, { x: spot.x, y: spot.y, z: spot.z });
    pilot.yaw = Math.atan2(-(spot.x - pilot.x), -(spot.z - pilot.z));
    pilot.pitch = Math.atan2(spot.y + 1.2 - eye[1], Math.hypot(spot.x - pilot.x, spot.z - pilot.z));
    const errors = (step: number) => Array.from({ length: 200 }, (_, seed) => {
      const observer = botObserver(seededRandom(seed)), exact = botObserver(seededRandom(seed), { aimError: false });
      // Decisions 0.1 s apart; `step` counts decisions since both observers first saw the rival clearly.
      let error = 0, since = -1;
      for (let i = 0; i < step + 6 && since < step; i++) {
        observer.tick(m, pilot); exact.tick(m, pilot);
        const seen = observer.observe(m, pilot), truth = exact.observe(m, pilot);
        if (seen[0] === 1 && truth[0] === 1 && ++since === step) error = Math.hypot(seen[1] - truth[1], seen[2] - truth[2]);
        m.tick += 6;
      }
      return error;
    });
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    const fresh = mean(errors(0)), settled = mean(errors(8));
    expect(fresh).toBeGreaterThan(.01);
    expect(settled).toBeGreaterThan(0);
    expect(settled).toBeLessThan(fresh * .6);
  });

  it('plans a flank route for some lives when the play mode asks for it', () => {
    const raw = JSON.parse(JSON.stringify(bundledOpponent));
    expect(parseNeuralPolicy({ ...raw, play: { axisStd: 0, sample: false, routes: .5 } })?.play?.routes).toBe(.5);
    expect(parseNeuralPolicy({ ...raw, play: { axisStd: 0, sample: false, routes: 1.5 } })).toBeUndefined();
    const m = live('frostcourt'), pilot = m.player('pilot')!;
    const front = (routes: number, seed: number) => {
      const observer = botObserver(seededRandom(seed), { routes });
      observer.tick(m, pilot);
      const obs = observer.observe(m, pilot), at = V5_FEATURES.indexOf('front.sin');
      return obs.slice(at, at + 3);
    };
    const shortest = front(0, 1);
    // Across seeds, some flank plans lead elsewhere and are longer; the same seed always plans the same route.
    const plans = Array.from({ length: 12 }, (_, seed) => front(1, seed));
    expect(plans.some(f => f[2] > shortest[2] + .01)).toBe(true);
    expect(plans.every(f => f[2] >= shortest[2] - 1e-9)).toBe(true);
    expect(front(1, 5)).toEqual(front(1, 5));
    // The observer reports a life's plan; a reached waypoint is counted once and the route returns to the shortest.
    const observer = botObserver(seededRandom(3), { routes: 1 });
    observer.tick(m, pilot); observer.observe(m, pilot);
    expect(observer.flanks()).toMatchObject({ active: true, planned: 1, reached: 0 });
    // `left` is the route left in meters (to the waypoint, then to the enemy side); following the route shortens it.
    const left = observer.flanks().left;
    expect(left).toBeGreaterThan(20);
    let shortened = false;
    for (let i = 0; i < 2400 && observer.flanks().active; i++) {
      const at = V5_FEATURES.indexOf('front.sin'), f = observer.observe(m, pilot);
      if (observer.flanks().active && observer.flanks().left < left - 5) shortened = true;
      const yaw = pilot.yaw + Math.atan2(f[at], f[at + 1]);
      Object.assign(pilot, { x: pilot.x - Math.sin(yaw) * .5, z: pilot.z - Math.cos(yaw) * .5 });
      observer.tick(m, pilot);
    }
    expect(shortened).toBe(true);
    expect(observer.flanks()).toMatchObject({ active: false, left: 0, planned: 1, reached: 1 });
  });

  it('measures walkable room around the body', () => {
    const m = live('aster');
    const p = m.player('pilot')!;
    const around = Array.from({ length: 16 }, (_, i) => walkable(m.map, p.x, p.y, p.z, -Math.sin(i * Math.PI / 8), -Math.cos(i * Math.PI / 8)));
    expect(Math.max(...around)).toBeGreaterThan(0);
    expect(around.every(d => d >= 0 && d <= 4)).toBe(true);
  });

  it('replays the same inputs for the same seat and opening lane', () => {
    const run = () => {
      const m = live('sakura');
      const a = opponentWithLaneRandom(bundledOpponent, () => .25), b = opponentWithLaneRandom(bundledOpponent, () => .75);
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
