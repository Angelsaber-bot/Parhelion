import { afterEach, expect, it, vi } from 'vitest';
import { getMap } from '../shared/maps/arenaMap.ts';
import { DT } from '../shared/content.ts';
import { Match, type NetEvent } from '../shared/match.ts';
import { Game } from '../src/game.ts';
import type { Session } from '../src/network/session.ts';
import { sfx } from '../src/audio/audio.ts';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function startRoom() {
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal('Worker', undefined);
  const match = new Match(getMap('aster'), '1v1');
  match.addPlayer('a', { name: 'A', team: 'A', char: 0, skins: [], bot: false });
  match.addPlayer('b', { name: 'B', team: 'B', char: 1, skins: [], bot: false });
  const session: Session = { id: 'a', map: match.map, online: true, onSnapshot() {}, onClose() {}, close() {}, rematch() {}, send() {}, setPaused() {} };
  const controls = { yaw: 0, pitch: 0, clearAll() {}, clearAim() {}, sample: () => ({ mx: 0, mz: 0, buttons: 0 }) };
  const scene = { viewmodel: { clear() {} }, camera: { updateProjectionMatrix() {} }, pruneAvatars() {}, clearCombatEffects() {} };
  const hud = { announce() {}, resetRound() {}, aim() {}, hit: vi.fn(), hurt: vi.fn() };
  const game = new Game(session, scene as never, controls as never, hud as never, () => {});
  match.phase = 'live';
  match.tick = 100;
  match.player('a')!.alive = true;
  session.onSnapshot(match.snapshot());
  return { game, session, hud, match };
}

it('times every input in a cumulative acknowledgement once and waits for state to reconcile prediction', () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
  const { game, session, match } = startRoom();
  try {
    clock.mockReturnValue(1); game['advance'](DT);
    clock.mockReturnValue(17); game['advance'](DT);
    clock.mockReturnValue(33); game['advance'](DT);
    clock.mockReturnValue(51); session.onFeedback!({ tick: 101, seq: 3 });
    expect(game['inputConfirmationMs']).toBe(34); // (50 + 34 + 18) / 3
    expect(game['pending'].map(input => input.seq)).toEqual([1, 2, 3]);
    clock.mockReturnValue(81); match.tick = 102; match.player('a')!.lastSeq = 3;
    session.onSnapshot(match.snapshot());
    expect(game['inputConfirmationMs']).toBe(34);
    expect(game['pending']).toHaveLength(0);

    clock.mockReturnValue(90); game['advance'](DT);
    clock.mockReturnValue(124); match.tick = 105; match.player('a')!.lastSeq = 4;
    session.onSnapshot(match.snapshot()); // server without the fast receipt
    expect(game['sentAt'].size).toBe(0);
    expect(game['inputConfirmationMs']).toBe(34);
    expect(game['roomRttMs']).toBeNull();
    session.onRoomRtt!(19); expect(game['roomRttMs']).toBe(19);
  } finally { game.stop(); }
});

it('shows early hit and hurt once, deduplicates subsequent snapshot effects, and accepts legacy hits', () => {
  const { game, session, hud, match } = startRoom();
  const hitSound = vi.spyOn(sfx, 'hit').mockImplementation(() => {});
  const hurtSound = vi.spyOn(sfx, 'hurt').mockImplementation(() => {});
  const dealt: Extract<NetEvent, { t: 'hit' }> = { t: 'hit', shooter: 'a', victim: 'b', dmg: 10, head: false, eventId: 11 };
  const received = { ...dealt, shooter: 'b', victim: 'a', eventId: 12 };
  const legacy = { ...dealt, eventId: undefined };
  const feedback = { seq: 0, tick: 101, events: [dealt, received, legacy] };
  try {
    session.onFeedback!(feedback); session.onFeedback!(feedback);
    expect(hud.hit).toHaveBeenCalledTimes(1); expect(hud.hurt).toHaveBeenCalledTimes(1);
    expect(hurtSound).toHaveBeenCalledTimes(1); expect(hitSound).toHaveBeenCalledTimes(1);
    match.tick = 102;
    session.onSnapshot({ ...match.snapshot(), events: [dealt, received, legacy] });
    expect(hud.hit).toHaveBeenCalledTimes(2); expect(hud.hurt).toHaveBeenCalledTimes(1);
    expect(hurtSound).toHaveBeenCalledTimes(1); expect(hitSound).toHaveBeenCalledTimes(2);
    session.onFeedback!(feedback);
    expect(hud.hit).toHaveBeenCalledTimes(2);
    game.stop();
    session.onFeedback!({ ...feedback, tick: 103 }); expect(hud.hit).toHaveBeenCalledTimes(2);
  } finally { game.stop(); }
});

it('shows the reported number of queued inputs on the HUD, keeping unavailable distinct from zero', () => {
  const { game, session, match } = startRoom();
  const label = () => game['networkLabel'](true);
  const queue = (value: string) => new RegExp(`(?:输入队列|Queued inputs) ${value}(?: ·|$)`);
  try {
    expect(label()).toMatch(queue('—'));
    match.tick = 103;
    session.onSnapshot(match.snapshot()); // snapshot-only servers have no queue measurement
    expect(label()).toMatch(queue('—'));
    session.onFeedback!({ seq: 3, tick: 104 }); // a legacy fast-receipt server without queue depth
    expect(label()).toMatch(queue('—'));
    session.onFeedback!({ seq: 4, tick: 105, queuedInputs: 6 });
    expect(label()).toMatch(queue('6'));
    session.onFeedback!({ seq: 5, tick: 106 }); // an empty queue is omitted on the fast-feedback wire
    expect(label()).toMatch(queue('0'));
    expect(label()).toMatch(/测量延迟中|Measuring ping/);
    session.onRoomRtt!(35.7);
    const compact = game['networkLabel'](false);
    expect(compact).toMatch(/延迟 36 毫秒|Ping 36 ms/);
    expect(compact).not.toMatch(/输入队列|Queued inputs/);
    Object.assign(session, { transport: 'peer-relay' });
    expect(game['networkLabel'](false)).toMatch(/测量延迟中|Measuring ping/);
    Object.assign(session, { transport: 'peer-host' });
    expect(game['networkLabel'](false)).toMatch(/^(?:直连房主|P2P host)$/);
    Object.assign(session, { online: false });
    expect(game['networkLabel'](true)).toBe('');
  } finally { game.stop(); }
});

it('does not send or predict gameplay inputs during room preparation and resumes after Start', () => {
  const { game, session, match } = startRoom();
  session.send = vi.fn();
  try {
    match.tick++;
    session.onSnapshot({ ...match.snapshot(), roomLobby: { hostId: 'a', ready: [], slots: { a: 0, b: 1 } } });
    game['advance'](DT);
    expect(session.send).not.toHaveBeenCalled();
    expect(game['pending']).toHaveLength(0);
    match.tick++; session.onSnapshot(match.snapshot());
    game['advance'](DT);
    expect(session.send).toHaveBeenCalledOnce();
  } finally { game.stop(); }
});
