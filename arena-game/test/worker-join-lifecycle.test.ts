import { afterEach, expect, it, vi } from 'vitest';
import { joinOnline } from '../src/network/session.ts';
import { MAX_INPUTS_PER_MESSAGE, RULES_VERSION } from '../shared/protocol.ts';
import { BTN, type Input } from '../shared/sim.ts';

class Socket {
  static OPEN = 1; static CONNECTING = 0; static CLOSING = 2; static CLOSED = 3;
  static instances: Socket[] = [];
  readyState = Socket.OPEN; closes: (number | undefined)[] = []; sent: string[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor(readonly url: string) { Socket.instances.push(this); }
  send(value: string) { this.sent.push(value); }
  close(code?: number) { this.closes.push(code); this.readyState = Socket.CLOSING; }
  message(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }); }
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); Socket.instances = []; });

async function openSession() {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', Socket);
  const pending = joinOnline('wss://mock.invalid/arena', { layout: '1v1', team: 'A', name: 'Test', char: 0, skins: [] });
  const socket = Socket.instances[0];
  socket.message({ t: 'welcome', d: { id: 'p', rulesVersion: RULES_VERSION } });
  return { session: await pending, socket };
}

it('cancel immediately closes a pending Worker join and a late welcome cannot take the next seat', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', Socket);
  const options = { layout: '1v1' as const, team: 'auto' as const, name: 'Test', char: 0, skins: [], room: 'ABCDE', roomIntent: 'join' as const };
  const controller = new AbortController();
  const canceled = joinOnline('wss://mock.invalid/arena', options, controller.signal);
  const socket = Socket.instances[0], lateWelcome = socket.onmessage!;
  controller.abort();
  await expect(canceled).rejects.toMatchObject({ name: 'AbortError' });
  expect(socket.closes).toEqual([1000]);
  lateWelcome({ data: JSON.stringify({ t: 'welcome', d: { id: 'stale', rulesVersion: RULES_VERSION } }) });
  await expect(joinOnline('wss://mock.invalid/arena', options, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(Socket.instances).toHaveLength(1);
  expect(vi.getTimerCount()).toBe(0);
  const retry = joinOnline('wss://mock.invalid/arena', options);
  Socket.instances[1].message({ t: 'welcome', d: { id: 'retry', rulesVersion: RULES_VERSION } });
  const session = await retry;
  expect(session.id).toBe('retry');
  session.close();
});

const input = (seq: number, changes: Partial<Input> = {}): Input =>
  ({ seq, mx: 0, mz: 1, yaw: seq / 10, pitch: 0, buttons: 0, weapon: 0, view: seq, ...changes });

it('routes an early Worker confirmation without consuming the following snapshot', async () => {
  const { socket, session } = await openSession();
  const onDamage = vi.fn(), onSnapshot = vi.fn();
  session.onDamage = onDamage; session.onSnapshot = onSnapshot;
  const hit = { t: 'hit', eventId: 3, eventTick: 5, shooter: 'a', victim: 'b', dmg: 10, head: false };
  socket.message({ t: 'damage', d: [hit] });
  expect(onDamage).toHaveBeenCalledWith([hit]);
  expect(onSnapshot).not.toHaveBeenCalled();
  socket.message({ t: 'snap', d: { rulesVersion: RULES_VERSION, tick: 6, events: [hit] } });
  expect(onSnapshot).toHaveBeenCalledOnce();
  session.close();
  socket.message({ t: 'damage', d: [hit] });
  expect(onDamage).toHaveBeenCalledOnce();
});

it('sends movement, slot changes, held actions and fresh presses in sample order', async () => {
  const { socket, session } = await openSession();
  const samples = [input(1), input(2, { weapon: 1 }), input(3, { weapon: 1, buttons: BTN.FIRE }),
    input(4, { weapon: 1, buttons: BTN.FIRE }), input(5, { weapon: 1, buttons: BTN.FIRE, pressed: BTN.FIRE })];
  for (const sample of samples) session.send([sample]);
  expect(socket.sent.map(body => JSON.parse(body).d)).toEqual(samples.map(sample => [sample]));
  vi.advanceTimersByTime(30);
  expect(socket.sent).toHaveLength(samples.length);
  session.close();
});

it.each([BTN.FIRE, BTN.RELOAD, BTN.JUMP, BTN.DASH, BTN.SHIELD, BTN.THROW])('sends a fresh action %i without a timer', async buttons => {
  const { socket, session } = await openSession();
  const action = input(1, { buttons });
  session.send([action]);
  await Promise.resolve();
  expect(JSON.parse(socket.sent[0]).d).toEqual([action]);
  session.close();
});

it('splits a backlog at the shared limit and preserves every remaining input exactly once', async () => {
  const { socket, session } = await openSession();
  const batch = Array.from({ length: MAX_INPUTS_PER_MESSAGE * 2 + 3 }, (_, i) => input(i + 1));
  session.send(batch);
  await Promise.resolve();
  const messages = socket.sent.map(body => JSON.parse(body).d as Input[]);
  expect(messages.map(message => message.length)).toEqual([MAX_INPUTS_PER_MESSAGE, MAX_INPUTS_PER_MESSAGE, 3]);
  expect(messages.flat()).toEqual(batch);
  session.close();
});

it('retains wire order across a rematch with no stale timer', async () => {
  const { socket, session } = await openSession();
  session.send([input(1, { buttons: BTN.SHIELD })]);
  session.rematch();
  session.send([input(2)]);
  expect(socket.sent.map(body => JSON.parse(body).t)).toEqual(['input', 'rematch', 'input']);
  vi.advanceTimersByTime(30);
  expect(socket.sent).toHaveLength(3);
  session.close();
});
for (const failure of ['server-error', 'socket-error', 'timeout', 'bad-welcome', 'bad-snapshot', 'closed'] as const) it(`rejected Worker ${failure} releases client ownership and ignores late messages`, async () => {
  vi.useFakeTimers(); vi.stubGlobal('WebSocket', Socket);
  const pending = joinOnline('wss://mock.invalid/arena', { layout: '1v1', team: 'A', name: 'Test', char: 0, skins: [], map: 'blackflag' });
  const rejected = pending.then(() => { throw new Error('must reject'); }, error => error);
  const socket = Socket.instances[0], staleMessage = socket.onmessage!;
  if (failure === 'server-error') socket.message({ t: 'error', d: 'room full' });
  if (failure === 'socket-error') socket.onerror!();
  if (failure === 'timeout') vi.advanceTimersByTime(10000);
  if (failure === 'bad-welcome') socket.message({ t: 'welcome', d: { id: 'x', rulesVersion: -1 } });
  if (failure === 'bad-snapshot') socket.message({ t: 'snap', d: { rulesVersion: -1 } });
  if (failure === 'closed') { socket.readyState = Socket.CLOSED; socket.onclose!({ code: 1006 }); }
  expect(await rejected).toBeInstanceOf(Error);
  expect(socket.closes.length).toBe(failure === 'closed' ? 0 : 1);
  expect(vi.getTimerCount()).toBe(0); expect(socket.onmessage).toBeNull(); expect(socket.onerror).toBeNull();
  staleMessage({ data: JSON.stringify({ t: 'welcome', d: { id: 'late', rulesVersion: RULES_VERSION } }) });
  staleMessage({ data: JSON.stringify({ t: 'snap', d: { rulesVersion: RULES_VERSION } }) });
  expect(socket.closes.length).toBe(failure === 'closed' ? 0 : 1); expect(socket.sent).toEqual([]); expect(vi.getTimerCount()).toBe(0);
});
it('older Worker receives input immediately and keeps rematch and server-close delivery', async () => {
  vi.useFakeTimers(); vi.stubGlobal('WebSocket', Socket);
  const pending = joinOnline('wss://mock.invalid/arena', { layout: '1v1', team: 'A', name: 'Test', char: 0, skins: [] });
  const socket = Socket.instances[0]; socket.message({ t: 'welcome', d: { id: 'live', rulesVersion: RULES_VERSION } });
  const session = await pending; let snapshots = 0, closes = 0;
  session.onSnapshot = () => snapshots++; session.onClose = () => closes++;
  socket.message({ t: 'snap', d: { rulesVersion: RULES_VERSION } }); expect(snapshots).toBe(1);
  session.send([{ seq: 1, mx: 1, mz: 0, yaw: 0, pitch: 0, buttons: 0, weapon: 0, view: 0 }]);
  expect(JSON.parse(socket.sent[0]).t).toBe('input');
  vi.advanceTimersByTime(2000); expect(socket.sent).toHaveLength(1);
  session.rematch(); expect(JSON.parse(socket.sent[1]).t).toBe('rematch');
  socket.onclose!({ code: 1006 }); expect(closes).toBe(1); expect(vi.getTimerCount()).toBe(0);
  expect(session.closeReason).toBe('disconnected (1006)');
});

it('remembers a dropped private room while assets load, preserving only inputs sent before the drop', async () => {
  vi.useFakeTimers(); vi.stubGlobal('WebSocket', Socket);
  const pending = joinOnline('wss://mock.invalid/arena', { layout: '1v1', team: 'A', name: 'Guest', char: 0, skins: [], map: 'aster', room: 'ABCDE' });
  const socket = Socket.instances[0];
  socket.message({ t: 'welcome', d: { id: 'live', rulesVersion: RULES_VERSION, map: 'blackflag' } });
  const session = await pending;
  expect(session.mapId).toBe('blackflag');
  session.send([{ seq: 1, mx: 1, mz: 0, yaw: 0, pitch: 0, buttons: 0, weapon: 0, view: 0 }]);
  const lateClose = socket.onclose!, lateMessage = socket.onmessage!;
  lateClose({ code: 1006 });
  expect(session.closeReason).toBe('disconnected (1006)');
  session.onClose = vi.fn();
  session.onSnapshot = vi.fn();
  lateClose({ code: 1000 });
  lateMessage({ data: JSON.stringify({ t: 'snap', d: { rulesVersion: RULES_VERSION } }) });
  session.close();
  session.rematch();
  vi.advanceTimersByTime(30);
  expect(session.onClose).not.toHaveBeenCalled();
  expect(session.onSnapshot).not.toHaveBeenCalled();
  expect(session.closeReason).toBe('disconnected (1006)');
  expect(socket.sent.map(body => JSON.parse(body).t)).toEqual(['input']);
  expect(vi.getTimerCount()).toBe(0);
});

it('sends every sampled input immediately, splitting catch-up batches in order', async () => {
  vi.useFakeTimers(); vi.stubGlobal('WebSocket', Socket);
  const pending = joinOnline('wss://mock.invalid/arena', { layout: '1v1', team: 'A', name: 'Test', char: 0, skins: [] });
  const socket = Socket.instances[0];
  socket.message({ t: 'welcome', d: { id: 'live', rulesVersion: RULES_VERSION } });
  const session = await pending;
  const inputs = Array.from({ length: MAX_INPUTS_PER_MESSAGE * 2 + 1 }, (_, i) =>
    ({ seq: i + 1, mx: 0, mz: 1, yaw: 0, pitch: 0, buttons: 0, weapon: 0, view: 0 }));
  session.send([]); session.send(inputs); session.rematch();
  const messages = socket.sent.map(body => JSON.parse(body));
  expect(messages.map(m => m.t)).toEqual(['input', 'input', 'input', 'rematch']);
  expect(messages.slice(0, 3).map(m => m.d.length)).toEqual([MAX_INPUTS_PER_MESSAGE, MAX_INPUTS_PER_MESSAGE, 1]);
  expect(messages.slice(0, 3).flatMap(m => m.d)).toEqual(inputs);
  session.close(); session.send(inputs);
  expect(socket.sent).toHaveLength(4);
});

it('negotiates room echoes, ignores superseded or duplicate tokens and stops on peer close', async () => {
  vi.useFakeTimers(); vi.stubGlobal('WebSocket', Socket);
  const pending = joinOnline('wss://mock.invalid/arena', { layout: '1v1', team: 'A', name: 'Test', char: 0, skins: [] });
  const socket = Socket.instances[0], joined = JSON.parse(new URL(socket.url).searchParams.get('o')!);
  expect(joined.fastFeedback).toBe(true);
  socket.message({ t: 'welcome', d: { id: 'live', rulesVersion: RULES_VERSION, fastFeedback: true } });
  const session = await pending;
  session.onRoomRtt = vi.fn(); session.onFeedback = vi.fn();
  vi.advanceTimersByTime(1000);
  const first = JSON.parse(socket.sent[0]);
  vi.advanceTimersByTime(1000);
  const current = JSON.parse(socket.sent[1]);
  expect(first.t).toBe('ping'); expect(current.t).toBe('ping');
  vi.advanceTimersByTime(18);
  socket.message({ t: 'pong', d: first.d });
  expect(session.onRoomRtt).not.toHaveBeenCalled();
  socket.message({ t: 'pong', d: current.d }); socket.message({ t: 'pong', d: current.d });
  expect(session.onRoomRtt).toHaveBeenCalledExactlyOnceWith(18);
  const feedback = { seq: 52, tick: 139 };
  socket.message({ t: 'feedback', d: feedback });
  expect(session.onFeedback).toHaveBeenCalledExactlyOnceWith(feedback);
  socket.onclose!({ code: 1006 });
  vi.advanceTimersByTime(3000);
  expect(socket.sent).toHaveLength(2);
  expect(vi.getTimerCount()).toBe(0);
});
