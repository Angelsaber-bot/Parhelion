import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getMap } from '../shared/maps/arenaMap.ts';
import { RULES_VERSION } from '../shared/protocol.ts';
import { RoomCore } from '../shared/room.ts';
import { guestInviteUrl, runRoomProbe } from '../src/network/roomProbe.ts';
import { joinOnline, type Session } from '../src/network/session.ts';

vi.mock('../src/network/session.ts', () => ({ joinOnline: vi.fn() }));
const endpoint = 'ws://127.0.0.1:2567';
const sessions = new Map<string, Session>();
let core: RoomCore | undefined;
let timer: ReturnType<typeof setInterval>;
beforeEach(() => {
  vi.useFakeTimers();
  sessions.clear(); core = undefined;
  vi.mocked(joinOnline).mockReset().mockImplementation(async (_url, opts) => {
    const room = core ??= new RoomCore(opts);
    const id = 'device-' + opts.team;
    room.join(id, { ...opts, rulesVersion: RULES_VERSION, fastFeedback: true });
    const session: Session = {
      id, online: true, map: getMap(opts.map), roomCode: opts.room, hasInputQueueDepth: true,
      send: inputs => room.input(id, inputs), onSnapshot: () => {}, onClose: () => {}, rematch: () => {}, setPaused: () => {},
      close: () => { sessions.delete(id); room.leave(id); },
    };
    sessions.set(id, session);
    return session;
  });
  timer = setInterval(() => {
    if (!core || sessions.size < 2) return;
    const snap = core.step((id, feedback) => sessions.get(id)?.onFeedback?.(feedback));
    if (snap) for (const session of sessions.values()) session.onSnapshot(snap);
    if (core.match.tick % 60 === 0) for (const session of sessions.values()) session.onRoomRtt?.(12);
  }, 1000 / 60);
});
afterEach(() => { clearInterval(timer); vi.useRealTimers(); });

it('leaves the other seat empty until a second endpoint joins, then reports only locally measured samples', async () => {
  const room = 'FZG2E', onSeated = vi.fn();
  const host = runRoomProbe({ url: endpoint, room, seat: 'A', seconds: 2, onSeated });
  await vi.advanceTimersByTimeAsync(25_000);
  expect([...sessions.keys()]).toEqual(['device-A']);
  expect(onSeated).toHaveBeenCalledWith(room);
  expect(core?.match.phase).toBe('waiting');
  const guest = runRoomProbe({ url: endpoint, room, seat: 'B', seconds: 2 });
  await vi.advanceTimersByTimeAsync(9_000);
  const [a, b] = await Promise.all([host, guest]);
  expect(vi.mocked(joinOnline)).toHaveBeenCalledTimes(2);
  for (const [report, own, other] of [[a, 'A', 'B'], [b, 'B', 'A']] as const) {
    expect(report.room).toBe(room); expect(report.seatMode).toBe(own); expect(report.seats).toHaveLength(1);
    const seat = report.seats[0];
    expect(seat.team).toBe(own); expect(seat.sessionId).toBe('device-' + own); expect(seat.remoteSessionId).toBe('device-' + other);
    expect(seat.rawLiveMs?.inputApplied.length).toBe(seat.live.inputs);
    expect(seat.live.inputs).toBeGreaterThan(108); expect(seat.rawLiveMs?.roomRtt.length).toBeGreaterThan(0);
  }
  expect(sessions.size).toBe(0);
}, 15000);

it('can cancel a host waiting for a peer and refuses to create an unpaired guest', async () => {
  const controller = new AbortController();
  const check = expect(runRoomProbe({ url: endpoint, seat: 'A', room: 'AZDEF', signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  await vi.advanceTimersByTimeAsync(200);
  controller.abort(); await vi.advanceTimersByTimeAsync(100); await check;
  expect(sessions.size).toBe(0);
  await expect(runRoomProbe({ url: endpoint, seat: 'B' })).rejects.toThrow(/room code/);
  expect(vi.mocked(joinOnline)).toHaveBeenCalledTimes(1);
});

it('shares a public guest link from a local build and preserves deployed previews', () => {
  const publicLink = 'https://parheliongame.xyz/arena/net-test/?room=AZDEF';
  expect(guestInviteUrl('AZDEF', 'https://parheliongame.xyz/arena/net-test/#old')).toBe(publicLink);
  expect(guestInviteUrl('AZDEF', 'http://127.0.0.1:8787/arena/net-test/')).toBe(publicLink);
  expect(guestInviteUrl('AZDEF', 'http://192.168.10.4/arena/net-test/')).toBe(publicLink);
  expect(guestInviteUrl('AZDEF', 'file:///local/net-test/index.html')).toBe(publicLink);
  expect(guestInviteUrl('AZDEF', 'https://nightly.parhelion-game.pages.dev/arena/net-test/?room=XXXXX#old'))
    .toBe('https://nightly.parhelion-game.pages.dev/arena/net-test/?room=AZDEF');
});
