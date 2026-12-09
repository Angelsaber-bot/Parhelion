import { describe, expect, it, vi } from 'vitest';
import { FRAG, FRAG_KILL, GRENADE, SMOKE, SPAWN_PROTECTION_TICKS, TICK_HZ, validateUtility } from '../shared/content.ts';
import { fragReaches, insideSmoke, launchGrenade, settleSmoke, smokeBlocks, stepGrenade, type Grenade, type Smoke } from '../shared/combat/grenade.ts';
import { buildMap, type MapData } from '../shared/physics/map.ts';
import { Match, type NetEvent } from '../shared/match.ts';
import { RoomCore } from '../shared/room.ts';
import { RULES_VERSION } from '../shared/protocol.ts';
import { Bot, BOT_SKILL, throwPitch } from '../shared/ai/bot.ts';
import { applyInput, BTN, clonePlayer, newPlayer, type Input, type SimEvent } from '../shared/sim.ts';
import { LoadoutStore } from '../src/ui/loadout.ts';
import { Game } from '../src/game.ts';
import { sfx } from '../src/audio/audio.ts';

const box = (id: string, position: [number, number, number], size: [number, number, number]): MapData['objects'][number] => ({ id, type: 'box', position, size, material: '', collision: true, role: 'wall' });
const data = (walls = true): MapData => ({
  mapId: 'grenade-fixture', version: '1', bounds: { min: [-30, -1, -30], max: [30, 12, 30] },
  player: { radius: .32, height: 1.8, eyeHeight: 1.65, walkSpeed: 5.2, stepHeight: .28 },
  objects: [box('floor', [0, -.1, 0], [60, .2, 60]), ...(walls ? [box('wall', [0, 1.5, -6], [8, 3, .4])] : [])] as MapData['objects'],
  anchors: [{ id: 'a', kind: 'spawn', team: 'west', position: [0, 0, 0] }, { id: 'b', kind: 'spawn', team: 'east', position: [0, 0, -2] },
    { id: 'c1', kind: 'cover', position: [10, 0, 10] }, { id: 'c2', kind: 'cover', position: [-10, 0, -10] }] as MapData['anchors'], routes: [],
});
const map = buildMap(data()), open = buildMap(data(false));
const input = (seq: number, o: Partial<Input> = {}): Input => ({ seq, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, weapon: 0, view: 0, ...o });
const nade = (o: Partial<Grenade> = {}): Grenade => ({ id: 1, owner: 'a', team: 'A', kind: 'frag', x: 0, y: 1.5, z: 0, vx: 0, vy: 0, vz: 0, fuse: FRAG.fuse, rest: false, ...o });

describe('throwing spends one recharging charge per life', () => {
  it.each([true, false])('shows a local throw once through prediction and authority (throw receipt support: %s)', identified => {
    const m = duel();
    const p = clonePlayer(m.player('a')!);
    const initial = m.snapshot();
    if (!identified) delete initial.throwReceipts;
    const throwGesture = vi.fn();
    const game = Object.assign(Object.create(Game.prototype), {
      latest: initial, me: p, session: { id: 'a' }, names: new Map(), lastThrowGid: 0, predictedThrows: new Map(),
      scene: { viewmodel: { throwGesture } },
    }) as { onLocal(event: SimEvent, tickTime: number): void; onEvent(event: NetEvent): void };
    const sound = vi.spyOn(sfx, 'throw').mockImplementation(() => {});
    try {
      const fireAndThrow = input(1, { buttons: BTN.FIRE | BTN.THROW });
      const events = applyInput(m.map, p, fireAndThrow);
      expect(events.map(event => event.type)).toEqual(['throw']);
      game.onLocal(events[0], 0);
      expect(throwGesture).toHaveBeenCalledTimes(identified ? 1 : 0);
      expect(sound).toHaveBeenCalledTimes(identified ? 1 : 0);
      m.phaseT = 1000;
      m.queueInputs('a', [fireAndThrow]); m.step();
      const confirmed = m.snapshot().events.find(e => e.t === 'throw')!;
      expect(confirmed).toMatchObject({ inputSeq: 1, ownerLife: p.lifeId, gid: 1 });
      if (!identified) { delete confirmed.inputSeq; delete confirmed.ownerLife; }
      game.onEvent(confirmed); game.onEvent(confirmed);
      expect(throwGesture).toHaveBeenCalledTimes(1);
      expect(sound).toHaveBeenCalledTimes(1);
      // A legal throw with no local prediction still presents. A remote throw only emits audio.
      game.onEvent({ ...confirmed, inputSeq: 20, gid: 2 });
      game.onEvent({ ...confirmed, id: 'b', gid: 3 });
      expect(throwGesture).toHaveBeenCalledTimes(2);
      expect(sound).toHaveBeenCalledTimes(3);
      game.onEvent({ ...confirmed, gid: 4, ownerLife: p.lifeId - 1 });
      expect(throwGesture).toHaveBeenCalledTimes(2);
      expect(sound).toHaveBeenCalledTimes(3);
    } finally { sound.mockRestore(); }
  });
  it('two charges per life: a short gap between throws, then one charge back per cooldown; prediction replays it', () => {
    const p = newPlayer('a', 'A', 0); p.alive = true;
    const shadow = clonePlayer(p);
    const first = applyInput(map, p, input(1, { buttons: BTN.THROW, pitch: .3 }));
    applyInput(map, shadow, input(1, { buttons: BTN.THROW, pitch: .3 }));
    expect(first.filter((e) => e.type === 'throw')).toHaveLength(1);
    expect(p.utilityCharges).toBe(GRENADE.charges - 1); expect(p.utilityCd).toBe(GRENADE.cooldown);
    expect(p.fireCd).toBeGreaterThanOrEqual(GRENADE.throwLock - 1);
    expect(JSON.stringify(p)).toBe(JSON.stringify(shadow));
    const throwsBy = (from: number, to: number) => { let n = 0; for (let seq = from; seq < to; seq++) n += applyInput(map, p, input(seq, { buttons: seq % 2 ? BTN.THROW : 0 })).filter((e) => e.type === 'throw').length; return n; };
    expect(throwsBy(2, GRENADE.throwGap - 1)).toBe(0);          // too soon
    expect(throwsBy(GRENADE.throwGap - 1, GRENADE.throwGap + 6)).toBe(1); // the second charge
    expect(p.utilityCharges).toBe(0);
    expect(throwsBy(GRENADE.throwGap + 6, GRENADE.cooldown - 4)).toBe(0); // empty until a charge returns
    let back = 0; for (let seq = GRENADE.cooldown; seq < GRENADE.cooldown + 40; seq++) { applyInput(map, p, input(seq)); if (p.utilityCharges === 1) { back = seq; break; } }
    expect(back).toBeGreaterThan(0); expect(p.utilityCd).toBe(GRENADE.cooldown); // the other charge starts recharging
  });
  it('dead players cannot throw and a respawn restores the charge', () => {
    const m = new Match(open, '1v1'); m.addPlayer('a', { name: 'a', team: 'A', char: 0, skins: [], bot: false });
    const a = m.player('a')!; a.utilityCd = 500; a.utilityCharges = 0; a.alive = false;
    expect(applyInput(open, a, input(1, { buttons: BTN.THROW })).some((e) => e.type === 'throw')).toBe(false);
    (m as unknown as { spawn(slot: unknown): void }).spawn(m.slots.get('a'));
    expect(m.player('a')!.utilityCd).toBe(0); expect(m.player('a')!.utilityCharges).toBe(GRENADE.charges);
  });
  it('utility choices are validated like loadouts and saved locally', () => {
    expect(validateUtility(undefined)).toBe('frag'); expect(validateUtility('smoke')).toBe('smoke');
    expect(() => validateUtility('nuke')).toThrow(/道具/);
    const core = new RoomCore({});
    expect(() => core.join('x', { rulesVersion: RULES_VERSION, utility: 'nuke' as never })).toThrow(/道具/);
    core.join('y', { rulesVersion: RULES_VERSION, utility: 'smoke' });
    expect(core.match.player('y')!.utility).toBe('smoke');
    const values = new Map<string, string>(), storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); } };
    const store = new LoadoutStore(storage); expect(store.utility).toBe('frag');
    expect(store.selectUtility('smoke')).toBe(true); expect(store.selectUtility('nuke')).toBe(false);
    expect(new LoadoutStore(storage).utility).toBe('smoke'); expect(new LoadoutStore(storage).value).toEqual(store.value);
  });
});

describe('flight is deterministic, bounces off walls and settles', () => {
  it('a lob lands, slides, comes to rest on the floor and never leaves the arena', () => {
    const run = () => { const g = launchGrenade(open, 1, 'a', 'A', 'frag', [0, 1.5, 0], [0, .3, -.95], [0, 0]); const path: number[] = []; for (let i = 0; i < 400; i++) { stepGrenade(open, g); path.push(g.x, g.y, g.z); } return { g, path }; };
    const a = run(), b = run();
    expect(a.path).toEqual(b.path);
    expect(a.g.rest).toBe(true); expect(a.g.y).toBeCloseTo(GRENADE.radius, 1); expect(a.g.z).toBeLessThan(-6);
    for (let i = 0; i < a.path.length; i += 3) { expect(Math.abs(a.path[i])).toBeLessThan(30); expect(a.path[i + 1]).toBeGreaterThan(0); }
  });
  it('a throw into a wall rebounds instead of passing through', () => {
    const g = nade({ z: -3, y: 1.5, vz: -14 }); let minZ = 0;
    for (let i = 0; i < 120; i++) { stepGrenade(map, g); minZ = Math.min(minZ, g.z); }
    expect(minZ).toBeGreaterThan(-5.8 - GRENADE.radius); expect(g.z).toBeGreaterThan(-5.8);
  });
  it('the underside of a thin platform is not a landing surface; its top and a ramp are', () => {
    const layout = data(false);
    layout.objects.push(box('platform', [0, 1.48, 0], [4, .04, 4]),
      { ...box('ramp', [6, 0, 0], [4, 2, 4]), type: 'ramp', axis: 'x', lowAt: 1 });
    const elevated = buildMap(layout);
    const under = nade({ y: 1.35, vy: 5 });
    expect(stepGrenade(elevated, under)).toEqual({ loud: true, landed: false });
    expect(under.y).toBeCloseTo(1.46 - GRENADE.radius, 3);
    expect(under.vy).toBeLessThan(0);
    for (const [x, height] of [[0, 1.5], [6, 1]]) {
      const falling = nade({ x, y: height + GRENADE.radius + .03, vy: -5 });
      expect(stepGrenade(elevated, falling).landed).toBe(true);
      expect(falling.y).toBeCloseTo(height + GRENADE.radius, 3);
    }
  });
  it('the bot launch solver reaches the requested distance on flat ground', () => {
    for (const d of [5, 9, 14]) {
      const g = launchGrenade(open, 1, 'a', 'A', 'frag', [0, 1.53, 0], [-Math.sin(0) * Math.cos(throwPitch(d, 1.53)), Math.sin(throwPitch(d, 1.53)), -Math.cos(throwPitch(d, 1.53))], [0, 0]);
      let firstTouch = 0; for (let i = 0; i < 300 && !firstTouch; i++) { stepGrenade(open, g); if (g.y <= GRENADE.radius + .02) firstTouch = -g.z; }
      expect(Math.abs(firstTouch - d)).toBeLessThan(1.2);
    }
  });
});

function duel(walls = false) {
  const m = new Match(walls ? map : open, '2v2');
  m.addPlayer('a', { name: 'a', team: 'A', char: 0, skins: [], bot: false });
  m.addPlayer('b', { name: 'b', team: 'B', char: 0, skins: [], bot: false });
  m.addPlayer('c', { name: 'c', team: 'A', char: 0, skins: [], bot: false });
  m.phase = 'live';
  for (const s of m.slots.values()) s.spawnProtectedUntilTick = 0;
  return m;
}
function detonate(m: Match, at: [number, number, number], owner = 'a') {
  m.grenades.push(nade({ x: at[0], y: at[1], z: at[2], owner, team: m.player(owner)!.team, fuse: 1, rest: true }));
  (m as unknown as { stepGrenades(): void }).stepGrenades();
  return m.snapshot().events;
}

describe('throw effects require ground contact', () => {
  it.each(['frag', 'smoke'] as const)('a high %s stays live past its old timer and triggers exactly once on landing', (kind) => {
    const m = duel();
    m.player('a')!.utility = kind;
    m.queueInputs('a', [input(1, { pitch: 1.45, buttons: BTN.THROW })]);
    const effects: { tick: number; at: [number, number, number] }[] = [];
    for (let tick = 1; tick <= 4 * TICK_HZ; tick++) {
      m.step(); const snap = m.snapshot();
      for (const event of snap.events) if (event.t === 'blast' || event.t === 'smoke') effects.push({ tick, at: event.at });
      if (tick === FRAG.fuse) {
        expect(snap.grenades).toHaveLength(1);
        expect(snap.grenades![0].y).toBeGreaterThan(1);
        expect(snap.grenades![0].fuse).toBe(0);
        expect(snap.smokes).toHaveLength(0);
        expect(effects).toHaveLength(0);
      }
    }
    expect(effects).toHaveLength(1);
    expect(effects[0].tick).toBeGreaterThan(FRAG.fuse);
    expect(effects[0].at[1]).toBeCloseTo(GRENADE.radius, 3);
    expect(m.grenades).toHaveLength(0);
    expect(m.smokes).toHaveLength(kind === 'smoke' ? 1 : 0);
    if (kind === 'smoke') expect(m.smokes[0].y).toBeCloseTo(0, 3);
  });
  it('a frag whose fuse expires during a bounce waits for its next contact', () => {
    const m = duel();
    m.grenades.push(nade({ y: GRENADE.radius + .1, vy: -8, vx: 2, fuse: 4 }));
    m.step(); expect(m.snapshot().events.some(e => e.t === 'bounce')).toBe(true);
    for (let i = 0; i < 3; i++) { m.step(); expect(m.snapshot().events.some(e => e.t === 'blast')).toBe(false); }
    expect(m.grenades[0].fuse).toBe(0);
    expect(m.grenades[0].y).toBeGreaterThan(GRENADE.radius + .05);
    const events: NetEvent[] = [];
    for (let i = 0; i < TICK_HZ; i++) { m.step(); events.push(...m.snapshot().events); }
    const blasts = events.filter(e => e.t === 'blast');
    expect(blasts).toHaveLength(1);
    expect(blasts[0].at[1]).toBeCloseTo(GRENADE.radius, 3);
  });
});

describe('frag blasts', () => {
  it('reaches everything inside its radius and nothing beyond it', () => {
    expect(fragReaches(0)).toBe(true); expect(fragReaches(FRAG.radius)).toBe(true);
    expect(fragReaches(FRAG.radius + .01)).toBe(false); expect(fragReaches(Number.NaN)).toBe(false);
  });
  it('any full-health enemy the blast reaches dies, even at the edge of the radius', () => {
    for (const d of [.5, 3, FRAG.radius - .6]) {
      const m = duel(); Object.assign(m.player('a')!, { x: 20, z: 20 }); Object.assign(m.player('b')!, { x: 0, z: -d, hp: 200 }); Object.assign(m.player('c')!, { x: 22, z: 20 });
      detonate(m, [0, GRENADE.radius, 0]); expect(m.player('b')!.alive, `at ${d} m`).toBe(false);
    }
    const far = duel(); Object.assign(far.player('a')!, { x: 20, z: 20 }); Object.assign(far.player('b')!, { x: 0, z: -(FRAG.radius + 1.5), hp: 200 }); Object.assign(far.player('c')!, { x: 22, z: 20 });
    detonate(far, [0, GRENADE.radius, 0]); expect(far.player('b')!.hp).toBe(200);
  });
  it('hurts an enemy in the open, spares a teammate, and hurts the thrower only a little and never fatally', () => {
    const m = duel(); Object.assign(m.player('a')!, { x: 0, z: 2, hp: 10 }); Object.assign(m.player('b')!, { x: 0, z: -1.5 }); Object.assign(m.player('c')!, { x: 1, z: 0 });
    const hpB = m.player('b')!.hp, hpC = m.player('c')!.hp;
    const events = detonate(m, [0, GRENADE.radius, 0]);
    expect(m.player('b')!.hp).toBeLessThan(hpB); expect(m.player('b')!.alive).toBe(false); expect(m.player('c')!.hp).toBe(hpC);
    expect(m.player('a')!.hp).toBeGreaterThanOrEqual(1); expect(m.player('a')!.alive).toBe(true);
    expect(events.find(e => e.t === 'hit' && e.victim === 'a')).toMatchObject({ shooter: 'a', w: FRAG_KILL, cause: 'frag', gid: 1 });
    expect(events.some((e) => e.t === 'blast')).toBe(true);
  });
  it('G03: a solid wall between the blast and the enemy shelters them; round its end it does not', () => {
    const m = duel(true); Object.assign(m.player('a')!, { x: 10, z: 10 }); Object.assign(m.player('b')!, { x: 0, z: -8, hp: 200 }); Object.assign(m.player('c')!, { x: 12, z: 10 });
    const hp = m.player('b')!.hp, vz = m.player('b')!.vz;
    detonate(m, [0, GRENADE.radius, -4]);
    expect(m.player('b')!.alive).toBe(true); expect(m.player('b')!.hp).toBe(hp); expect(m.player('b')!.vz).toBe(vz); // no damage, no knockback
    const edge = duel(true); Object.assign(edge.player('a')!, { x: 10, z: 10 }); Object.assign(edge.player('b')!, { x: 5.0, z: -8 }); Object.assign(edge.player('c')!, { x: 12, z: 10 });
    detonate(edge, [3.5, GRENADE.radius, -4]);
    expect(edge.player('b')!.alive).toBe(false); // a sliver of body past the wall's end is enough
  });
  it('G03: a floor shelters the room beneath it; an open stairwell does not', () => {
    const slab = (hole: boolean) => buildMap({ ...data(false), objects: [box('floor', [0, -.1, 0], [60, .2, 60]),
      ...(hole ? [box('slab_w', [-6.5, 3.1, 0], [11, .2, 12]), box('slab_e', [6.5, 3.1, 0], [11, .2, 12])] : [box('slab', [0, 3.1, 0], [24, .2, 12])])] as MapData['objects'] });
    for (const hole of [false, true]) {
      const m = new Match(slab(hole), '2v2');
      for (const [id, team] of [['a', 'A'], ['b', 'B'], ['c', 'A']] as const) m.addPlayer(id, { name: id, team, char: 0, skins: [], bot: false });
      m.phase = 'live'; for (const s of m.slots.values()) s.spawnProtectedUntilTick = 0;
      Object.assign(m.player('a')!, { x: 20, z: 5 }); Object.assign(m.player('c')!, { x: 22, z: 5 }); Object.assign(m.player('b')!, { x: 0, y: 0, z: 0, hp: 200 });
      detonate(m, [0, 3.2 + GRENADE.radius, 1.5]);
      expect(m.player('b')!.alive, hole ? 'stairwell' : 'solid floor').toBe(!hole ? true : false);
    }
  });
  it('a shield does not save the player behind it, and shields in range are blown apart', () => {
    const m = duel(); Object.assign(m.player('a')!, { x: 10, z: 10 }); Object.assign(m.player('b')!, { x: 0, z: -3 }); Object.assign(m.player('c')!, { x: 12, z: 10 });
    m.shields.push({ id: 9, team: 'B', owner: 'b', x: 0, y: 0, z: -1.5, yaw: 0, hp: 300, life: 600 }, { id: 10, team: 'B', owner: 'b', x: 0, y: 0, z: -15, yaw: 0, hp: 300, life: 600 });
    detonate(m, [0, GRENADE.radius, 0]);
    expect(m.player('b')!.alive).toBe(false); expect(m.shields).toHaveLength(0); // owner death clears all of their barriers
  });
  it('the blast throws enemies away from it and off their feet', () => {
    const m = duel(); Object.assign(m.player('a')!, { x: 10, z: 10 }); Object.assign(m.player('b')!, { x: 0, z: -2.5, vx: 0, vz: 0, hp: 200 }); Object.assign(m.player('c')!, { x: 12, z: 10 });
    detonate(m, [0, GRENADE.radius, 0]);
    const b = m.player('b')!; expect(b.vz).toBeLessThan(-2); expect(b.vy).toBeGreaterThan(1); expect(b.grounded).toBe(false);
  });
  it('a full-health enemy at the centre of a frag dies', () => {
    const m = duel(); Object.assign(m.player('a')!, { x: 10, z: 10 }); Object.assign(m.player('b')!, { x: 0, z: -.4, hp: 200 }); Object.assign(m.player('c')!, { x: 12, z: 10 });
    detonate(m, [0, GRENADE.radius, 0]); expect(m.player('b')!.alive).toBe(false);
  });
  it('a lethal blast credits the thrower with a grenade kill', () => {
    const m = duel(); Object.assign(m.player('a')!, { x: 10, z: 10 }); Object.assign(m.player('b')!, { x: 0, z: -.5, hp: 20 }); Object.assign(m.player('c')!, { x: 12, z: 10 });
    const events = detonate(m, [0, GRENADE.radius, 0]);
    const kill = events.find((e): e is Extract<NetEvent, { t: 'kill' }> => e.t === 'kill');
    expect(kill).toMatchObject({ killer: 'a', victim: 'b', w: FRAG_KILL, cause: 'frag', gid: 1 }); expect(m.score.A).toBe(1);
    const hit = events.find(e => e.t === 'hit');
    expect(hit).toMatchObject({ w: FRAG_KILL, cause: 'frag', gid: 1, victimLife: m.player('b')!.lifeId });
    expect(hit?.eventId).not.toBe(kill?.eventId);
  });
  it('100% lethal sweep: every enemy within the radius and in open air dies — any direction, crouched or airborne, behind shields, any hp', () => {
    let cases = 0;
    for (let ring = 0; ring <= 6; ring++) for (let k = 0; k < 12; k++) for (const crouched of [false, true]) for (const lift of [0, 1.2]) for (const cover of [false, true]) {
      const d = Math.min(FRAG.radius, ring * FRAG.radius / 6), ang = k / 12 * Math.PI * 2, cz = cover ? -3 : 0, bx = Math.sin(ang) * d, bz = cz - Math.cos(ang) * d;
      const m = duel(); Object.assign(m.player('a')!, { x: 25, z: 25 }); Object.assign(m.player('c')!, { x: 27, z: 25 });
      Object.assign(m.player('b')!, { x: bx, z: bz, y: lift, crouched, hp: 1 + (cases * 37) % 200 });
      if (cover) m.shields.push({ id: 50, team: 'B', owner: 'b', x: bx * .5, y: 0, z: (bz + cz) * .5, yaw: ang, hp: 300, life: 600 });
      detonate(m, [0, GRENADE.radius, cz]);
      expect(m.player('b')!.alive, `d=${d.toFixed(2)} ang=${k} crouched=${crouched} lift=${lift} cover=${cover}`).toBe(false);
      cases++;
    }
    expect(cases).toBe(672);
  });
  it('a thrower who left the match before the fuse ran out still kills with it', () => {
    const m = duel(); Object.assign(m.player('b')!, { x: 0, z: -2, hp: 200 }); Object.assign(m.player('c')!, { x: 20, z: 20 });
    m.grenades.push(nade({ x: 0, y: GRENADE.radius, z: 0, owner: 'a', team: 'A', fuse: 1, rest: true }));
    m.removePlayer('a');
    (m as unknown as { stepGrenades(): void }).stepGrenades();
    expect(m.player('b')!.alive).toBe(false); expect(m.score.A).toBe(1);
  });
  it('attributes a live frag to the life that threw it when its owner has already respawned', () => {
    const m = duel(), owner = m.player('a')!, lifeAtThrow = owner.lifeId;
    m.phaseT = 1000;
    m.queueInputs('a', [input(1, { buttons: BTN.THROW })]); m.step();
    const frag = m.grenades[0];
    m.respawnNow('a');
    Object.assign(frag, { x: 0, y: GRENADE.radius, z: -2, rest: true, fuse: 1 });
    Object.assign(m.player('b')!, { x: 0, y: 0, z: -2.5 });
    m.step();
    const kill = m.snapshot().events.find(e => e.t === 'kill');
    expect(owner.lifeId).not.toBe(lifeAtThrow);
    expect(kill).toMatchObject({ cause: 'frag', gid: frag.id, killer: 'a', shooterLife: lifeAtThrow, victim: 'b' });
  });
  it('spawn protection and the warm-up phase still apply', () => {
    const m = duel(); Object.assign(m.player('b')!, { x: 0, z: -1 }); m.slots.get('b')!.spawnProtectedUntilTick = m.tick + SPAWN_PROTECTION_TICKS;
    const hp = m.player('b')!.hp; detonate(m, [0, GRENADE.radius, 0]); expect(m.player('b')!.hp).toBe(hp);
    m.phase = 'countdown'; m.slots.get('b')!.spawnProtectedUntilTick = 0; detonate(m, [0, GRENADE.radius, 0]); expect(m.player('b')!.hp).toBe(hp);
  });
  it('a real thrown frag flies, waits for both fuse and landing, and appears in snapshots meanwhile', () => {
    const m = duel(); Object.assign(m.player('a')!, { x: 0, z: 0, yaw: 0 }); Object.assign(m.player('b')!, { x: 0, z: -9 }); Object.assign(m.player('c')!, { x: 6, z: 6 });
    m.queueInputs('a', [{ seq: 1, mx: 0, mz: 0, yaw: 0, pitch: .15, buttons: BTN.THROW, weapon: 0, view: 0 }]);
    m.step(); const flying = m.snapshot();
    expect(flying.grenades).toHaveLength(1); expect(flying.events.some((e) => e.t === 'throw')).toBe(true);
    const blasts: NetEvent[] = [];
    for (let i = 1; i <= 4 * TICK_HZ; i++) {
      m.step();
      const events = m.snapshot().events.filter(e => e.t === 'blast');
      if (i + 1 < FRAG.fuse) expect(events).toHaveLength(0);
      blasts.push(...events);
    }
    expect(blasts).toHaveLength(1); expect(m.grenades).toHaveLength(0);
  });
});

describe('smoke', () => {
  it('obscures perception without reducing bullet damage from either side', () => {
    const shoot = (smokeAt: number) => {
      const m = duel(); Object.assign(m.player('a')!, { x: 0, z: 8, yaw: 0 }); Object.assign(m.player('b')!, { x: 0, z: 0, hp: 200 }); Object.assign(m.player('c')!, { x: 10, z: 10 });
      m.smokes = [{ id: 1, owner: 'b', x: 0, y: 0, z: smokeAt, life: 600 }];
      m.queueInputs('a', [{ seq: 1, mx: 0, mz: 0, yaw: 0, pitch: -.04, buttons: BTN.FIRE, weapon: 0, view: 0 }]);
      for (let i = 0; i < 20; i++) m.step();
      return 200 - m.player('b')!.hp;
    };
    const open = shoot(60), covered = shoot(0), shooterInside = shoot(6);
    expect(open).toBeGreaterThan(0); expect(covered).toBe(open); expect(covered).toBeCloseTo(open * SMOKE.cover, 0);
    expect(shooterInside).toBe(open);
  });
  it('deploys on landing, blocks sight lines through it for its lifetime, then clears', () => {
    const m = duel(); m.grenades.push(nade({ kind: 'smoke', fuse: 0, y: GRENADE.radius + .03, vy: -6 }));
    m.step(); expect(m.smokes).toHaveLength(1);
    expect(smokeBlocks(m.smokes, [-6, 1.5, 0], [6, 1.5, 0])).toBe(true);
    expect(smokeBlocks(m.smokes, [-6, 1.5, 8], [6, 1.5, 8])).toBe(false);
    for (let i = 0; i < SMOKE.life; i++) m.step();
    expect(m.smokes).toHaveLength(0);
  });
  it('a bot cannot see an enemy standing behind a smoke cloud', () => {
    const m = new Match(open, '1v1');
    m.addPlayer('bot', { name: 'bot', team: 'A', char: 0, skins: [], bot: true }, new Bot(3, BOT_SKILL.hard));
    m.addPlayer('b', { name: 'b', team: 'B', char: 0, skins: [], bot: false });
    m.phase = 'live';
    const look = (smoke: boolean) => {
      Object.assign(m.player('bot')!, { x: 0, z: 0, yaw: 0, hp: 200 }); Object.assign(m.player('b')!, { x: 0, z: -12 });
      m.smokes = smoke ? [{ id: 1, owner: 'b', x: 0, y: 0, z: -6, life: 400 }] : [];
      const bot = new Bot(3, BOT_SKILL.hard); let fired = false;
      for (let i = 0; i < 90; i++) { const inp = bot.think(m, 'bot'); if (inp.buttons & BTN.FIRE) fired = true; }
      return fired;
    };
    expect(look(false)).toBe(true); expect(look(true)).toBe(false);
  });
});

it('bots run out of the radius of a frag about to explode', () => {
  const m = new Match(open, '1v1');
  m.addPlayer('bot', { name: 'bot', team: 'A', char: 0, skins: [], bot: true }, new Bot(5, BOT_SKILL.normal));
  m.addPlayer('b', { name: 'b', team: 'B', char: 0, skins: [], bot: false });
  Object.assign(m.player('bot')!, { x: 0, z: 0, yaw: 0 }); Object.assign(m.player('b')!, { x: 25, z: 25 });
  m.grenades.push(nade({ x: 1.5, y: GRENADE.radius, z: 0, owner: 'b', team: 'B', fuse: Math.round(.8 * TICK_HZ), rest: true }));
  const bot = new Bot(5, BOT_SKILL.normal), start = { x: 0, z: 0 };
  const p = m.player('bot')!;
  for (let i = 0; i < 30; i++) applyInput(open, p, bot.think(m, 'bot'));
  expect(Math.hypot(p.x - 1.5, p.z) - Math.hypot(start.x - 1.5, start.z)).toBeGreaterThan(1);
});

it('the client view follows snapshots: models appear and disappear, clouds fade in, blasts clean up', async () => {
  const THREE = await import('three');
  const { GrenadeView } = await import('../src/rendering/grenades.ts');
  const scene = new THREE.Scene(), view = new GrenadeView(scene);
  view.sync([nade({ fuse: 30, rest: true })], [{ id: 2, owner: 'a', x: 3, y: 0, z: 0, life: SMOKE.life }], 0);
  expect(view.counts).toMatchObject({ grenades: 1, clouds: 1 });
  expect(scene.getObjectByName('Frag warning ring')!.visible).toBe(true);
  view.blast([0, 0, 0]); view.update(.5); expect(view.counts.blasts).toBe(1);
  // The smoke column and dust linger for a few seconds; the scorch mark a little longer. All of it cleans up.
  view.update(1); expect(view.counts.blasts).toBe(1);
  expect(scene.getObjectByName('Frag grenade')).toBeDefined();
  view.update(5); expect(view.counts.blasts).toBe(0);
  view.update(4);
  view.sync([], [], 0); expect(view.counts).toMatchObject({ grenades: 0, clouds: 0 });
  expect(scene.children).toHaveLength(0); view.dispose();
});

describe('smoke modelled on current tactical shooters', () => {
  const landed = (m = open, x = 0, z = 0, age = 120): Smoke => settleSmoke(m, { id: 1, owner: 'a', x, y: 0, z, life: SMOKE.life - age });
  it('settles as a 5.2 m cloud about 5.5 m tall: sight is cut low and high inside it, and clear above and beside it', () => {
    const s = landed();
    expect(smokeBlocks([s], [-10, 1.6, 4.9], [10, 1.6, 4.9])).toBe(true);
    expect(smokeBlocks([s], [-10, 4.9, 0], [10, 4.9, 0])).toBe(true);
    expect(smokeBlocks([s], [-10, 6, 0], [10, 6, 0])).toBe(false);
    expect(smokeBlocks([s], [-10, 1.6, 5.6], [10, 1.6, 5.6])).toBe(false);
  });
  it('presses against a wall instead of passing through it, and spills further into the open', () => {
    const s = landed(map, 0, -4.5);
    expect(insideSmoke([s], [0, 1.6, -6.6])).toBe(false);
    expect(smokeBlocks([s], [-10, 1.6, -7], [10, 1.6, -7])).toBe(false);
    expect(Math.max(...s.reach!)).toBeGreaterThan(SMOKE.radius);
    expect(insideSmoke([s], [0, 1.6, -4.5 + SMOKE.radius + .3])).toBe(true);
  });
  it('fills against invisible air walls and the map edge, but spills over low cover and past a thin pillar', () => {
    const air = buildMap({ ...data(false), objects: [...data(false).objects, box('air', [3, 2, 0], [.2, 4, 20]), box('crate', [-2.5, .4, 0], [.6, .8, 6]), box('pillar', [0, 2, -3], [.3, 4, .3])] as MapData['objects'] });
    const s = landed(air, 0, 0);
    expect(insideSmoke([s], [3.4, 1.6, 0])).toBe(false);
    expect(insideSmoke([s], [-3.5, 1.6, 0])).toBe(true);
    expect(insideSmoke([s], [0, 1.6, -3.8])).toBe(true);
    const edge = landed(open, 28, 0);
    expect(insideSmoke([edge], [30.5, 1.6, 0])).toBe(false);
  });
  it('blooms out from the can in under a second and thins away, giving sight back half a second before it is gone', () => {
    expect(smokeBlocks([landed(open, 0, 0, 6)], [-10, 1.6, 3.6], [10, 1.6, 3.6])).toBe(false);
    expect(smokeBlocks([landed(open, 0, 0, SMOKE.bloom)], [-10, 1.6, 3.6], [10, 1.6, 3.6])).toBe(true);
    expect(smokeBlocks([{ ...landed(), life: SMOKE.clear + 1 }], [-10, 1.6, 0], [10, 1.6, 0])).toBe(true);
    expect(smokeBlocks([{ ...landed(), life: SMOKE.clear }], [-10, 1.6, 0], [10, 1.6, 0])).toBe(false);
  });
  it('smoke carries three charges a life and frags two, each recharging one at a time', () => {
    for (const [kind, count] of [['smoke', 3], ['frag', 2]] as const) {
      const p = newPlayer('a', 'A', 2, undefined, kind); expect(p.utilityCharges).toBe(count);
      const m = new Match(open, '1v1'); m.addPlayer('a', { team: 'A', char: 2, name: 'a', skins: [], bot: false, utility: kind }); expect(m.player('a')!.utilityCharges).toBe(count);
      const q = m.player('a')!; q.utilityCharges = 0; q.utilityCd = 1; q.abilityTick = 0;
      applyInput(open, q, { seq: q.lastSeq + 1, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, weapon: 0, view: 0 });
      expect(q.utilityCharges).toBe(1); expect(q.utilityCd).toBe(GRENADE.cooldown);
    }
  });
  it('a frag going off in the cloud blows it open for a moment, then the smoke rolls back', () => {
    const m = new Match(open, '1v1'); m.smokes.push(landed());
    const frag = { id: 9, owner: 'a', team: 'A', kind: 'frag', x: 0, y: .09, z: 0, vx: 0, vy: 0, vz: 0, fuse: 0, rest: true } as Grenade;
    (m as unknown as { blast(g: Grenade): void }).blast(frag);
    const line = (): boolean => smokeBlocks(m.smokes, [-10, 1.2, 0], [10, 1.2, 0]);
    expect(m.smokes[0].hole).toBeTruthy();
    for (let i = 0; i < 40; i++) m.step();
    expect(smokeBlocks(m.smokes, [-2, 1.2, 0], [2, 1.2, 0])).toBe(false);
    for (let i = 0; i < SMOKE.hole.life; i++) m.step();
    expect(m.smokes[0].hole).toBeUndefined(); expect(line()).toBe(true);
  });
});
