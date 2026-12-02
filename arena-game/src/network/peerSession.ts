import { getMap, mapIdOf } from '../../shared/arenaMap.ts';
import { DT, TEAM_CAPACITY, TICK_HZ } from '../../shared/content.ts';
import { assertContentManifest, CONTENT_MANIFEST } from '../../shared/manifest.ts';
import type { ImmediateDamage, Snapshot } from '../../shared/match.ts';
import { MAX_SIGNAL_BYTES, peerSignalUrl, validPeerInvite } from '../../shared/peerInvite.ts';
import { assertRulesVersion, RULES_VERSION, type JoinOptions, type RoomFeedback, type ServerMessages } from '../../shared/protocol.ts';
import { RoomCore } from '../../shared/room.ts';
import { sendInputBatches, startRoomRtt, type Session } from './session.ts';

const CHANNEL = 'parhelion-arena';
const MAX_GAME_BYTES = 64 * 1024;
const MAX_BUFFERED_BYTES = 256 * 1024;

type Message = { t: string; d?: unknown };
type SignalMessage =
  | { kind: 'ready'; id: string; host: string }
  | { kind: 'guest' | 'left'; id: string }
  | { kind: 'description'; from: string; data: RTCSessionDescriptionInit }
  | { kind: 'candidate'; from: string; data: RTCIceCandidateInit }
  | { kind: 'error'; message: string };
interface Peer {
  pc: RTCPeerConnection;
  channel?: RTCDataChannel;
  candidates: RTCIceCandidateInit[];
  incoming: Promise<void>;
  disconnect?: ReturnType<typeof setTimeout>;
}

function parseMessage(raw: unknown): Message | undefined {
  if (typeof raw !== 'string' || raw.length > MAX_GAME_BYTES) return;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && 't' in parsed && typeof parsed.t === 'string') return parsed as Message;
  } catch { /* discard malformed data */ }
}

export function joinPeerRoom(opts: JoinOptions, invite: string, hosting: boolean, signal: AbortSignal): Promise<Session> {
  signal.throwIfAborted();
  if (!validPeerInvite(invite)) return Promise.reject(new Error('Invalid direct invitation.'));
  if (typeof RTCPeerConnection === 'undefined') return Promise.reject(new Error('This browser does not support WebRTC.'));
  const joinOptions = { ...opts, room: undefined, rulesVersion: RULES_VERSION, contentManifest: CONTENT_MANIFEST, fastFeedback: true, immediateDamage: true };
  // Host authority reuses the same fixed-step simulation and input validation as a public room.
  const core = hosting ? new RoomCore(joinOptions) : undefined;
  const cap = TEAM_CAPACITY[opts.layout];
  const ws = new WebSocket(peerSignalUrl(invite, hosting, cap.A + cap.B));
  const peers = new Map<string, Peer>();
  let localId = '', hostId = '', guestSeated = false;
  let session: Session | undefined, closed = false, closeReason: string | undefined;
  let tickTimer: ReturnType<typeof setInterval> | undefined;
  let rtt: ReturnType<typeof startRoomRtt> | undefined;

  return new Promise<Session>((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error('Direct connection timed out. Confirm the host is online, or switch to the public room.')), 25_000);
    const abort = () => finish(signal.reason);
    signal.addEventListener('abort', abort, { once: true });

    function drop(id: string, reason: string) {
      const peer = peers.get(id);
      if (!peer) return;
      peers.delete(id);
      clearTimeout(peer.disconnect);
      peer.channel?.close();
      peer.pc.close();
      if (core) core.leave(id);
      else if (!closed) finish(new Error(reason));
    }

    function finish(error?: unknown) {
      if (closed) return;
      closed = true;
      closeReason = error instanceof Error ? error.message : undefined;
      clearTimeout(timeout); clearInterval(tickTimer); rtt?.stop();
      signal.removeEventListener('abort', abort);
      ws.onmessage = ws.onclose = ws.onerror = null;
      try { ws.close(); } catch { /* already closed */ }
      for (const id of peers.keys()) drop(id, 'Direct room closed.');
      if (core && localId) core.leave(localId);
      if (!session) reject(error ?? new Error('Direct connection closed.'));
      else if (closeReason) session.onClose(closeReason);
    }

    function sendSignal(to: string, kind: 'description' | 'candidate', data: unknown) {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ to, kind, data }));
    }

    function transmit(id: string, type: string, data?: unknown) {
      const channel = peers.get(id)?.channel;
      if (channel?.readyState !== 'open') return;
      if (channel.bufferedAmount > MAX_BUFFERED_BYTES) { drop(id, 'Direct connection stalled.'); return; }
      try { channel.send(JSON.stringify({ t: type, d: data })); }
      catch { drop(id, 'Direct connection closed.'); }
    }

    function startAuthority() {
      const room = core!;
      let last = performance.now(), accumulator = 0;
      tickTimer = setInterval(() => {
        const now = performance.now();
        // Background timer stalls should never turn into long catch-up bursts.
        accumulator = Math.min(accumulator + (now - last) / 1000, DT * 6);
        last = now;
        while (!closed && accumulator >= DT) {
          accumulator -= DT;
          const snapshot = room.step((id, feedback) => {
            if (id === localId) session?.onFeedback?.(feedback);
            else transmit(id, 'feedback', feedback);
          }, (damage) => {
            session?.onDamage?.(damage);
            for (const id of peers.keys()) if (room.damageSubscribers.has(id)) transmit(id, 'damage', damage);
          });
          if (!snapshot) continue;
          session?.onSnapshot(snapshot);
          for (const id of peers.keys()) if (room.match.slots.has(id)) transmit(id, 'snap', snapshot);
        }
      }, 1000 / TICK_HZ);
    }

    function connected(welcome: ServerMessages['welcome']) {
      assertRulesVersion(welcome.rulesVersion);
      assertContentManifest(welcome.contentManifest);
      if (closed || typeof welcome.id !== 'string') throw new Error('Invalid direct match handshake.');
      const host = core;
      session = {
        id: welcome.id,
        online: true,
        transport: host ? 'peer-host' : 'peer',
        hasInputQueueDepth: welcome.inputQueueDepth === true,
        map: getMap(welcome.map),
        mapId: mapIdOf(welcome.map),
        get closeReason() { return closeReason; },
        send(inputs) {
          sendInputBatches(inputs, batch => host ? host.input(localId, batch) : transmit(hostId, 'input', batch));
        },
        onSnapshot() {},
        onClose() {},
        close: () => finish(),
        rematch: () => host ? host.rematch() : transmit(hostId, 'rematch'),
        setPaused() {},
      };
      clearTimeout(timeout);
      if (host) startAuthority();
      else rtt = startRoomRtt(token => transmit(hostId, 'ping', token), ms => session?.onRoomRtt?.(ms));
      resolve(session);
    }

    function receive(id: string, raw: unknown) {
      const msg = parseMessage(raw);
      if (!msg || closed) return;
      if (core) {
        if (!core.match.slots.has(id)) {
          if (msg.t !== 'join' || typeof msg.d !== 'object' || msg.d === null) { drop(id, 'Invalid join.'); return; }
          try { transmit(id, 'welcome', core.join(id, msg.d as JoinOptions)); }
          catch (error) {
            transmit(id, 'error', (error as Error).message);
            setTimeout(() => drop(id, 'The host could not seat this player.'), 500);
          }
          return;
        }
        if (msg.t === 'input') core.input(id, msg.d);
        if (msg.t === 'ping' && core.acceptsPing(id, msg.d)) transmit(id, 'pong', msg.d);
        if (msg.t === 'rematch') core.rematch();
        return;
      }
      if (msg.t === 'error') { finish(new Error(String(msg.d))); return; }
      try {
        if (msg.t === 'welcome' && !session) { connected(msg.d as ServerMessages['welcome']); return; }
        if (!session) return;
        if (msg.t === 'pong') rtt?.pong(msg.d);
        if (msg.t === 'feedback') session.onFeedback?.(msg.d as RoomFeedback);
        if (msg.t === 'damage' && Array.isArray(msg.d)) session.onDamage?.(msg.d as ImmediateDamage[]);
        if (msg.t === 'snap') {
          const snap = msg.d as Snapshot;
          assertRulesVersion(snap.rulesVersion);
          session.onSnapshot(snap);
        }
      } catch (error) { finish(error); }
    }

    function attach(id: string, peer: Peer, channel: RTCDataChannel) {
      if (channel.label !== CHANNEL || peer.channel) { channel.close(); return; }
      peer.channel = channel;
      channel.onmessage = event => receive(id, event.data);
      channel.onclose = channel.onerror = () => drop(id, 'Direct link closed. You can reconnect from the lobby or use the public room.');
      const enter = () => {
        if (!hosting && !guestSeated) { guestSeated = true; transmit(id, 'join', joinOptions); }
      };
      channel.onopen = enter;
      if (channel.readyState === 'open') enter();
    }

    function create(id: string) {
      // STUN discovers public ICE candidates. No TURN server is configured.
      const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] });
      const peer: Peer = { pc, candidates: [], incoming: Promise.resolve() };
      peers.set(id, peer);
      pc.onicecandidate = ({ candidate }) => {
        if (candidate) sendSignal(id, 'candidate', candidate.toJSON());
      };
      pc.onconnectionstatechange = () => {
        clearTimeout(peer.disconnect);
        if (pc.connectionState === 'disconnected') peer.disconnect = setTimeout(() => drop(id, 'Direct link lost.'), 8_000);
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') drop(id, 'Direct connection unavailable on this route. Use the public room.');
      };
      pc.ondatachannel = (event) => {
        if (hosting) event.channel.close();
        else attach(id, peer, event.channel);
      };
      return peer;
    }

    ws.onmessage = event => {
      if (closed || typeof event.data !== 'string' || event.data.length > MAX_SIGNAL_BYTES + 512) return;
      let msg: SignalMessage;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.kind === 'error') { finish(new Error(msg.message)); return; }
      if (msg.kind === 'ready' && !localId) {
        localId = msg.id; hostId = msg.host;
        try {
          if (core) connected(core.join(localId, joinOptions));
          else create(hostId);
        } catch (error) { finish(error); }
      } else if (msg.kind === 'guest' && hosting && !peers.has(msg.id)) {
        const guestId = msg.id;
        try {
          const peer = create(guestId);
          attach(guestId, peer, peer.pc.createDataChannel(CHANNEL));
          peer.incoming = (async () => {
            await peer.pc.setLocalDescription(await peer.pc.createOffer());
            sendSignal(guestId, 'description', peer.pc.localDescription);
          })().catch(() => drop(guestId, 'Could not offer a direct connection.'));
        } catch { drop(guestId, 'Could not create a direct connection.'); }
      } else if (msg.kind === 'left' && hosting) {
        const peer = peers.get(msg.id);
        if (peer?.channel?.readyState !== 'open') drop(msg.id, 'Guest left the direct room.');
      } else if (msg.kind === 'candidate' || msg.kind === 'description') {
        const peer = peers.get(msg.from);
        if (!peer) return;
        peer.incoming = peer.incoming.then(async () => {
          if (peers.get(msg.from) !== peer) return;
          const { pc } = peer;
          if (msg.kind === 'candidate') {
            if (pc.remoteDescription) await pc.addIceCandidate(msg.data);
            else if (peer.candidates.length < 64) peer.candidates.push(msg.data);
            return;
          }
          if (pc.remoteDescription) return;
          await pc.setRemoteDescription(msg.data);
          for (const candidate of peer.candidates.splice(0)) await pc.addIceCandidate(candidate);
          if (!hosting) {
            await pc.setLocalDescription(await pc.createAnswer());
            sendSignal(hostId, 'description', pc.localDescription);
          }
        }).catch(() => drop(msg.from, 'WebRTC negotiation failed. Use the public room.'));
      }
    };
    ws.onerror = ws.onclose = () => {
      if (!session || hosting) finish(new Error('Direct room signaling closed. Start your private room again, or use the public room.'));
    };
  });
}
