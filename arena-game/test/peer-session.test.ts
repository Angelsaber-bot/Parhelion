import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { joinPeerRoom } from '../src/network/peerSession.ts';
import type { Session } from '../src/network/session.ts';
import type { JoinOptions } from '../shared/protocol.ts';
import type { Snapshot } from '../shared/match.ts';
import { PeerSignaling } from '../worker/peerSignaling.ts';

let room: PeerSignaling;
let sockets: Socket[];
let sessions: Session[];

class Socket {
  static OPEN = 1;
  readyState = 1;
  bufferedAmount = 0;
  id = String(sockets.length + 1);
  onmessage?: (event: { data: string }) => void;
  onclose?: () => void;
  sent: string[] = [];

  constructor(url: URL) {
    sockets.push(this);
    queueMicrotask(() => room.add(this.id, url.searchParams.get('seat') === 'host', Number(url.searchParams.get('capacity')),
      data => queueMicrotask(() => this.onmessage?.({ data })), () => this.close(), url.searchParams.get('v') !== '1'));
  }
  send(data: string) {
    this.sent.push(data);
    queueMicrotask(() => room.relay(this.id, data));
  }
  close() {
    if (this.readyState !== Socket.OPEN) return;
    this.readyState = 3;
    room.remove(this.id);
    queueMicrotask(() => this.onclose?.());
  }
}

class Channel {
  label = 'parhelion-arena';
  readyState = 'connecting';
  bufferedAmount = 0;
  other?: Channel;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: () => void;
  send(data: string) { queueMicrotask(() => this.other?.onmessage?.({ data })); }
  close() {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.onclose?.();
    this.other?.close();
  }
  open() { this.readyState = 'open'; this.onopen?.(); }
}

class Rtc {
  static instances: Rtc[] = [];
  channel?: Channel;
  localDescription?: RTCSessionDescriptionInit;
  remoteDescription?: RTCSessionDescriptionInit;
  ondatachannel?: (event: { channel: Channel }) => void;
  constructor() { Rtc.instances.push(this); }
  createDataChannel() { return this.channel = new Channel(); }
  async createOffer() { return { type: 'offer', sdp: 'test' }; }
  async createAnswer() { return { type: 'answer', sdp: 'test' }; }
  async setLocalDescription(value: RTCSessionDescriptionInit) { this.localDescription = value; }
  async setRemoteDescription(value: RTCSessionDescriptionInit) { this.remoteDescription = value; }
  close() { this.channel?.close(); }
}

const options: JoinOptions = { layout: '1v2', team: 'auto', name: 'Player', char: 0, skins: [] };
function join(host: boolean, signal = new AbortController().signal, waiting?: (state: boolean) => void) {
  return joinPeerRoom(options, 'a'.repeat(32), host, signal, waiting).then(session => { sessions.push(session); return session; });
}

async function openDirect() {
  // Signaling and SDP complete, then the test supplies the actual data channel opening.
  await vi.advanceTimersByTimeAsync(0);
  const [guestPc, hostPc] = Rtc.instances;
  const hostChannel = hostPc.channel!;
  const guestChannel = new Channel();
  hostChannel.other = guestChannel;
  guestChannel.other = hostChannel;
  guestPc.ondatachannel!({ channel: guestChannel });
  hostChannel.open();
  guestChannel.open();
  return { guestChannel, hostChannel };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  room = new PeerSignaling(); sockets = []; sessions = []; Rtc.instances = [];
  vi.stubGlobal('WebSocket', Socket);
  vi.stubGlobal('RTCPeerConnection', Rtc);
});
afterEach(() => {
  for (const session of sessions) session.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('uses the same host and invite when ICE never produces a channel', async () => {
  const host = await join(true);
  const pending = join(false);
  await vi.advanceTimersByTimeAsync(5500);
  const guest = await pending;
  expect(guest.transport).toBe('peer-relay');
  expect(host.transport).toBe('peer-host');
  const snapshots: Snapshot[] = [];
  guest.onSnapshot = snap => snapshots.push(snap);
  guest.onFeedback = vi.fn();
  guest.send([{ seq: 1, mx: 1, mz: 0, yaw: 0, pitch: 0, buttons: 0, weapon: 0, view: 0 }]);
  await vi.advanceTimersByTimeAsync(200);
  expect(snapshots.at(-1)?.players.map(player => player.id)).toEqual([host.id, guest.id]);
  expect(guest.onFeedback).toHaveBeenCalledWith(expect.objectContaining({ seq: 1 }));
  guest.onClose = vi.fn();
  host.close();
  await vi.advanceTimersByTimeAsync(0);
  expect(guest.onClose).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('keeps a direct guest playing alongside a guest whose browser cannot create WebRTC', async () => {
  const host = await join(true);
  const direct = join(false);
  const { guestChannel } = await openDirect();
  const first = await direct;
  expect(first.transport).toBe('peer');
  expect(sockets.some(socket => socket.sent.some(frame => JSON.parse(frame).kind === 'game'))).toBe(false);
  vi.stubGlobal('RTCPeerConnection', undefined);
  const other = await join(false);
  expect(other.transport).toBe('peer-relay');
  expect(first.transport).toBe('peer');
  const snapshots: Snapshot[] = [];
  first.onSnapshot = snapshot => snapshots.push(snapshot);
  await vi.advanceTimersByTimeAsync(150);
  const lastTick = snapshots.at(-1)!.tick;
  guestChannel.close();
  await vi.advanceTimersByTimeAsync(150);
  expect(first.transport).toBe('peer-relay');
  expect(snapshots.at(-1)!.tick).toBeGreaterThan(lastTick);
  expect(snapshots.at(-1)!.players.map(player => player.id)).toEqual([host.id, first.id, other.id]);
});

it('returns the same seat if the direct welcome is lost just before fallback', async () => {
  const host = await join(true);
  const pending = join(false);
  await vi.advanceTimersByTimeAsync(0);
  const hostChannel = Rtc.instances[1].channel!;
  const send = hostChannel.send.bind(hostChannel);
  hostChannel.send = data => {
    if (JSON.parse(data).t === 'welcome') hostChannel.close();
    else send(data);
  };
  await openDirect();
  const guest = await pending;
  expect(guest.transport).toBe('peer-relay');
  const snapshots: Snapshot[] = [];
  guest.onSnapshot = snapshot => snapshots.push(snapshot);
  await vi.advanceTimersByTimeAsync(150);
  expect(snapshots.at(-1)!.players.map(player => player.id)).toEqual([host.id, guest.id]);
});

it.each(['guest', 'host'] as const)('recovers an open but silent channel in the %s direction without reseating', async direction => {
  const host = await join(true);
  const pending = join(false);
  const { guestChannel, hostChannel } = await openDirect();
  const guest = await pending;
  const channel = direction === 'guest' ? guestChannel : hostChannel;
  const send = channel.send;
  channel.send = () => {};
  await vi.advanceTimersByTimeAsync(3000);
  expect(guest.transport).toBe('peer');
  channel.send = send;
  await vi.advanceTimersByTimeAsync(2000);
  expect(guest.transport).toBe('peer');

  channel.send = () => {};
  const snapshots: Snapshot[] = [];
  guest.onSnapshot = snap => snapshots.push(snap);
  guest.onFeedback = vi.fn();
  await vi.advanceTimersByTimeAsync(5500);
  expect(guest.transport).toBe('peer-relay');
  guest.send([{ seq: 42, mx: 1, mz: 0, yaw: 0, pitch: 0, buttons: 0, weapon: 0, view: 0 }]);
  await vi.advanceTimersByTimeAsync(150);
  expect(snapshots.at(-1)?.players.map(player => player.id)).toEqual([host.id, guest.id]);
  expect(guest.onFeedback).toHaveBeenCalledWith(expect.objectContaining({ seq: 42 }));
});

it('waits for a late host, then starts a fresh connection deadline on the original invitation', async () => {
  const waiting = vi.fn();
  const guest = join(false, undefined, waiting);
  await vi.advanceTimersByTimeAsync(89_000);
  expect(waiting).toHaveBeenCalledExactlyOnceWith(true);
  await join(true);
  await vi.advanceTimersByTimeAsync(5500);
  expect((await guest).transport).toBe('peer-relay');
  expect(waiting.mock.calls).toEqual([[true], [false]]);
});

it('ends a guest wait with a host-specific error and frees all timers', async () => {
  const ended = expect(join(false)).rejects.toThrow(/host/i);
  await vi.advanceTimersByTimeAsync(93_000);
  await ended;
  expect(vi.getTimerCount()).toBe(0);
});

it('releases the seat and stops negotiating when a guest cancels the connection', async () => {
  await join(true);
  const controller = new AbortController();
  const pending = join(false, controller.signal);
  await vi.advanceTimersByTimeAsync(0);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await vi.advanceTimersByTimeAsync(6000);
  expect(sockets[1].sent.some(frame => JSON.parse(frame).kind === 'use-relay')).toBe(false);
  vi.stubGlobal('RTCPeerConnection', undefined);
  expect((await join(false)).transport).toBe('peer-relay');
});

it.each(['direct', 'relay'])('prepares and starts a private room over %s with authoritative acknowledgements', async route => {
  const prepare = (host: boolean) => joinPeerRoom({ ...options, lobby: true }, 'b'.repeat(32), host, new AbortController().signal)
    .then(session => { sessions.push(session); return session; });
  if (route === 'relay') vi.stubGlobal('RTCPeerConnection', undefined);
  const host = await prepare(true), pending = prepare(false);
  if (route === 'direct') await openDirect();
  const guest = await pending;
  const snapshots: Snapshot[] = [], replies = vi.fn();
  guest.onSnapshot = snap => snapshots.push(snap); guest.onRoomActionResult = replies;
  await vi.advanceTimersByTimeAsync(150);
  expect(snapshots.at(-1)?.roomLobby?.hostId).toBe(host.id);
  guest.roomAction!({ kind: 'start' }); await vi.advanceTimersByTimeAsync(0);
  expect(replies).toHaveBeenLastCalledWith(expect.objectContaining({ ok: false }));
  guest.roomAction!({ kind: 'ready', ready: true }); host.roomAction!({ kind: 'ready', ready: true });
  await vi.advanceTimersByTimeAsync(150);
  expect(replies).toHaveBeenLastCalledWith({ ok: true });
  expect(snapshots.at(-1)?.roomLobby?.ready).toEqual(expect.arrayContaining([host.id, guest.id]));
  host.roomAction!({ kind: 'start' }); await vi.advanceTimersByTimeAsync(150);
  expect(snapshots.at(-1)?.roomLobby).toBeUndefined();
  expect(snapshots.at(-1)?.phase).toBe('countdown');
});
