import { afterEach, expect, it, vi } from 'vitest';
import { getMap } from '../shared/maps/arenaMap.ts';
import { Match, type ImmediateDamage, type NetEvent } from '../shared/match.ts';
import { BTN } from '../shared/sim.ts';
import { RULES_VERSION, type JoinOptions, type RoomFeedback } from '../shared/protocol.ts';
import { RoomCore } from '../shared/room.ts';
import { Game } from '../src/game.ts';
import type { Session } from '../src/network/session.ts';
import { sfx } from '../src/audio/audio.ts';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('enables early delivery per negotiated seat and forgets departed clients', () => {
  const core = new RoomCore({ layout: '1v1' });
  expect(core.join('old', { rulesVersion: RULES_VERSION, team: 'A' }).immediateDamage).toBeUndefined();
  expect(core.join('new', { rulesVersion: RULES_VERSION, team: 'B', immediateDamage: true }).immediateDamage).toBe(true);
  expect([...core.damageSubscribers]).toEqual(['new']);
  core.leave('new');
  expect(core.damageSubscribers.size).toBe(0);
});

it.each(['immediate first', 'snapshot first', 'snapshot only'])('presents each confirmed hit/kill once with %s delivery', order => {
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  const hitSound = vi.spyOn(sfx, 'hit').mockImplementation(() => {});
  const killSound = vi.spyOn(sfx, 'kill').mockImplementation(() => {});
  const match = new Match(getMap('aster'), '1v1');
  for (const [id, team] of [['a', 'A'], ['b', 'B']] as const) {
    match.addPlayer(id, { name: id, team, char: 0, skins: [], bot: false });
  }
  const noop = () => {};
  const session: Session = { id: 'a', online: false, map: match.map, send: noop, onSnapshot: noop,
    onClose: noop, close: noop, rematch: noop, setPaused: noop };
  const hud = { hit: vi.fn(), kill: vi.fn(), killPop: vi.fn(), aim: noop, resetRound: noop };
  const scene = { camera: { updateProjectionMatrix: noop }, viewmodel: { clear: noop }, clearCombatEffects: noop,
    killFinisher: noop, pruneAvatars: noop };
  const game = new Game(session, scene as never, { clearAim: noop, clearAll: noop } as never, hud as never, noop);
  try {
    match.tick = 100;
    match.phase = 'live';
    const initial = match.snapshot();
    initial.events = [];
    session.onSnapshot(initial);
    const victimLife = match.player('b')!.lifeId;
    const confirmed: ImmediateDamage[] = [
      { t: 'hit', eventId: 1, eventTick: 101, shooter: 'a', victim: 'b', victimLife, dmg: 30, head: false },
      { t: 'kill', eventId: 2, eventTick: 101, killer: 'a', victim: 'b', victimLife, w: 0, head: false },
    ];
    const final = { ...initial, tick: 102, events: confirmed, score: { A: 1, B: 0 } };
    // A receipt for a newly spawned victim waits for the snapshot introducing that life.
    session.onDamage!([{ ...confirmed[0], victimLife: victimLife + 1 }]);
    expect(hitSound).not.toHaveBeenCalled();
    if (order === 'immediate first') {
      session.onDamage!(confirmed); session.onDamage!(confirmed);
      expect(hitSound).toHaveBeenCalledTimes(1);
      expect(killSound).toHaveBeenCalledTimes(1);
      expect(initial.score.A).toBe(0);
    }
    session.onSnapshot(final);
    if (order !== 'snapshot only') session.onDamage!(confirmed);
    session.onSnapshot(final);
    session.onSnapshot({ ...final, tick: 105 });
    expect(hud.killPop).toHaveBeenCalledTimes(1);
    expect(hud.hit).toHaveBeenCalledTimes(2);
    expect(hitSound).toHaveBeenCalledTimes(1);
    expect(killSound).toHaveBeenCalledTimes(1);
  } finally { game.stop(); }
});

it('routes one early damage copy per negotiated seat at every snapshot offset', () => {
  const features: Partial<JoinOptions>[] = [{}, { fastFeedback: true }, { immediateDamage: true },
    { fastFeedback: true, immediateDamage: true }];
  for (const sender of features) for (const victim of features) for (const offset of [0, 1, 2]) {
    const core = new RoomCore({ layout: '1v1', map: 'aster' });
    const { match } = core;
    core.join('a', { rulesVersion: RULES_VERSION, team: 'A', ...sender });
    core.join('b', { rulesVersion: RULES_VERSION, team: 'B', ...victim });
    for (const slot of match.slots.values()) slot.spawnProtectedUntilTick = 0;
    Object.assign(match.player('a')!, { x: 0, y: 0, z: 20, alive: true });
    Object.assign(match.player('b')!, { x: 0, y: 0, z: 26, hp: 1, alive: true });
    match.phase = 'live'; match.phaseT = 10000; match.tick = 99 + offset;
    match.snapshot();
    core.input('a', [{ seq: 1, mx: 0, mz: 0, yaw: Math.PI, pitch: 0, buttons: BTN.FIRE, weapon: 0, view: match.tick }]);

    const early: Record<string, Extract<NetEvent, { t: 'hit' | 'kill' }>[]> = { a: [], b: [] };
    const messages = new Map<string, RoomFeedback[]>();
    const tick = match.tick + 1;
    const step = () => core.step((id, feedback) => {
      const history = messages.get(id) ?? [];
      history.push(feedback);
      messages.set(id, history);
      early[id].push(...(feedback.events ?? []));
    }, receipts => {
      for (const id of core.damageSubscribers) early[id].push(...receipts);
    });
    const snapshot = step() ?? step() ?? step()!;
    const saved = snapshot.events.filter(e => e.t === 'hit' || e.t === 'kill');
    expect(saved.map(e => e.t)).toEqual(['hit', 'kill']);
    expect(snapshot.score.A).toBe(1);
    for (const [id, capabilities] of [['a', sender], ['b', victim]] as const) {
      const expected = capabilities.immediateDamage ? (tick % 3 === 0 ? [] : ['hit', 'kill'])
        : capabilities.fastFeedback && id === 'a' ? ['hit'] : [];
      expect(early[id].map(event => event.t)).toEqual(expected);
      expect(early[id].every(e => saved.some(copy => copy.eventId === e.eventId))).toBe(true);
      expect(messages.has(id)).toBe(capabilities.fastFeedback === true && id === 'a');
    }
  }
});
