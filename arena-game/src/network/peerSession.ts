import { getMap, mapIdOf } from '../../shared/maps/arenaMap.ts';
import { DT, TEAM_CAPACITY, TICK_HZ } from '../../shared/content.ts';
import { assertContentManifest, CONTENT_MANIFEST } from '../../shared/manifest.ts';
import type { ImmediateDamage, Snapshot } from '../../shared/match.ts';
import { MAX_SIGNAL_BYTES, PEER_GAME_BYTES, normalizePeerCode, peerSignalUrl, validPeerInvite } from '../../shared/peerInvite.ts';
import { assertRulesVersion, RULES_VERSION, type JoinOptions, type RoomFeedback, type RoomAction, type RoomActionResult, type ServerMessages } from '../../shared/protocol.ts';
import { RoomCore } from '../../shared/room.ts';
import { sendInputBatches, startRoomRtt, type Session } from './session.ts';

const CHANNEL = 'parhelion-arena';
const MAX_BUFFERED_BYTES = 256 * 1024;
const DIRECT_WAIT_MS = 5_000;
const JOIN_WAIT_MS = 25_000;
const MISSED_DIRECT_PINGS = 4;

type Message = { t: string; d?: unknown };
type SignalMessage =
  | { kind: 'waiting' }
  | { kind: 'ready'; id: string; host: string; directOnly?: boolean; code?: string }
  | { kind: 'guest' | 'left'; id: string; directOnly?: boolean }
  | { kind: 'description'; from: string; data: RTCSessionDescriptionInit }
  | { kind: 'candidate'; from: string; data: RTCIceCandidateInit }
  | { kind: 'use-relay'; from: string }
  | { kind: 'game'; from: string; data: string }
  | { kind: 'error'; message: string };
interface Peer {
  route: 'negotiating' | 'direct' | 'requesting' | 'relay';
  pc?: RTCPeerConnection;
  channel?: RTCDataChannel;
  welcome?: ServerMessages['welcome'];
  candidates: RTCIceCandidateInit[];
  incoming: Promise<void>;
  timer?: ReturnType<typeof setTimeout>;
  signalGone?: boolean;
  directOnly?: boolean;
  rematchPending?: boolean;
}

function parseMessage(raw: unknown): Message | undefined {
  if (typeof raw !== 'string' || raw.length > PEER_GAME_BYTES) return;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && 't' in parsed && typeof parsed.t === 'string') return parsed as Message;
  } catch { /* discard malformed data */ }
}

export function joinPeerRoom(opts: JoinOptions, invite: string, hosting: boolean, signal: AbortSignal, onWaitingForHost?: (waiting: boolean) => void): Promise<Session> {
  signal.throwIfAborted();
  const typedCode = normalizePeerCode(invite);
  if (!validPeerInvite(typedCode ?? invite) || (hosting && typedCode)) return Promise.reject(new Error('Invalid direct invitation.'));
  const joinOptions = { ...opts, room: undefined, rulesVersion: RULES_VERSION, contentManifest: CONTENT_MANIFEST, fastFeedback: true, immediateDamage: true };
  // Host authority reuses the same fixed-step simulation and input validation as a public room.
  const core = hosting ? new RoomCore(joinOptions) : undefined;
  const cap = TEAM_CAPACITY[opts.layout];
  const ws = new WebSocket(peerSignalUrl(typedCode ?? invite, hosting, cap.A + cap.B));
  const peers = new Map<string, Peer>();
  let localId = '', hostId = '';
  let roomCode = typedCode ?? undefined;
  let waitingForHost = false, signalingClosed = false;
  let session: Session | undefined, closed = false, closeReason: string | undefined;
  let tickTimer: ReturnType<typeof setInterval> | undefined;
  let rtt: ReturnType<typeof startRoomRtt> | undefined;
  let unansweredDirectPings = 0;

  return new Promise<Session>((resolve, reject) => {
    const joinTimeout = () => setTimeout(() => finish(new Error('The private room connection timed out. Reopen the invitation to try again.')), JOIN_WAIT_MS);
    let timeout = joinTimeout();
    const abort = () => finish(signal.reason);
    signal.addEventListener('abort', abort, { once: true });

    function stopDirect(peer: Peer) {
      if (peer.channel) {
        peer.channel.onopen = peer.channel.onmessage = peer.channel.onclose = peer.channel.onerror = null;
        peer.channel.close();
        peer.channel = undefined;
      }
      if (peer.pc) {
        peer.pc.onconnectionstatechange = peer.pc.onicecandidate = peer.pc.ondatachannel = null;
        peer.pc.close();
        peer.pc = undefined;
      }
      peer.candidates.length = 0;
    }

    function drop(id: string, reason: string) {
      const peer = peers.get(id);
      if (!peer) return;
      peers.delete(id);
      clearTimeout(peer.timer);
      stopDirect(peer);
      if (core) {
        core.leave(id);
        if (signalingClosed && !peers.size && !closed) finish(new Error('The private room connection closed.'));
      }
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

    function sendSignal(to: string, kind: 'description' | 'candidate' | 'use-relay' | 'game', data?: unknown) {
      if (ws.readyState !== WebSocket.OPEN) return false;
      try { ws.send(JSON.stringify({ to, kind, data })); return true; }
      catch { return false; }
    }

    function requestRelay(id: string) {
      const peer = peers.get(id);
      if (!peer || peer.route === 'relay' || peer.route === 'requesting') return;
      peer.route = 'requesting';
      clearTimeout(peer.timer);
      if (peer.directOnly || peer.signalGone || !sendSignal(id, 'use-relay')) {
        drop(id, peer.directOnly ? 'Both players must refresh Arena to use this network route.' : 'The private room connection closed.');
        return;
      }
      peer.timer = setTimeout(() => drop(id, 'The private room relay did not respond.'), DIRECT_WAIT_MS);
    }

    function transmit(id: string, type: string, data?: unknown) {
      const peer = peers.get(id);
      if (!peer) return;
      const frame = JSON.stringify({ t: type, d: data });
      if (frame.length > PEER_GAME_BYTES) return;
      if (peer.route === 'relay') {
        // Drop transient gameplay while a busy socket drains, reserving bounded space for control frames.
        if (ws.bufferedAmount > MAX_BUFFERED_BYTES) {
          if (type !== 'join' && type !== 'welcome' && type !== 'error' && type !== 'roomAction' && type !== 'roomActionResult' && type !== 'rematch') return;
          if (ws.bufferedAmount > MAX_BUFFERED_BYTES + PEER_GAME_BYTES) {
            finish(new Error('The private room relay stopped draining.'));
            return;
          }
        }
        if (!sendSignal(id, 'game', frame)) finish(new Error('The private room relay closed.'));
        return;
      }
      if (peer.route !== 'direct') {
        if (type === 'rematch') peer.rematchPending = true;
        return;
      }
      const channel = peer.channel;
      if (channel?.readyState === 'open' && channel.bufferedAmount <= MAX_BUFFERED_BYTES) {
        try { channel.send(frame); return; } catch { /* try the private room relay */ }
      }
      if (type === 'rematch') peer.rematchPending = true;
      requestRelay(id);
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
        peerRoomCode: roomCode,
        get transport() { return host ? 'peer-host' : peers.get(hostId)?.route === 'relay' ? 'peer-relay' : 'peer'; },
        ...(welcome.roomLobby ? { roomAction: (action: RoomAction) => {
          if (host) { const result = host.roomAction(localId, action); session?.onRoomActionResult?.(result); }
          else transmit(hostId, 'roomAction', action);
        } } : {}),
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
      if (!host) clearTimeout(peers.get(hostId)?.timer);
      if (host) startAuthority();
      else rtt = startRoomRtt(token => {
        const peer = peers.get(hostId);
        // ICE can stay connected while one direction silently stops. Count probes actually
        // attempted, so returning from a suspended tab cannot trigger an immediate switch.
        if (peer?.route === 'direct' && !peer.directOnly && !peer.signalGone) {
          if (unansweredDirectPings >= MISSED_DIRECT_PINGS) { requestRelay(hostId); return; }
          unansweredDirectPings++;
        }
        transmit(hostId, 'ping', token);
      }, ms => session?.onRoomRtt?.(ms));
      resolve(session);
    }

    function receive(id: string, raw: unknown) {
      const msg = parseMessage(raw);
      if (!msg || closed) return;
      if (core) {
        const peer = peers.get(id);
        if (!peer) return;
        // A route change can lose the first welcome after the host has already assigned the seat.
        if (msg.t === 'join' && peer.welcome) { transmit(id, 'welcome', peer.welcome); return; }
        if (!core.match.slots.has(id)) {
          if (msg.t !== 'join' || typeof msg.d !== 'object' || msg.d === null) { drop(id, 'Invalid join.'); return; }
          try {
            peer.welcome = core.join(id, msg.d as JoinOptions);
            transmit(id, 'welcome', peer.welcome);
          }
          catch (error) {
            transmit(id, 'error', (error as Error).message);
            clearTimeout(peer.timer);
            peer.timer = setTimeout(() => drop(id, 'The host could not seat this player.'), 500);
          }
          return;
        }
        if (msg.t === 'input') core.input(id, msg.d);
        if (msg.t === 'ping' && core.acceptsPing(id, msg.d)) transmit(id, 'pong', msg.d);
        if (msg.t === 'rematch') core.rematch();
        if (msg.t === 'roomAction') transmit(id, 'roomActionResult', core.roomAction(id, msg.d));
        return;
      }
      if (msg.t === 'error') { finish(new Error(String(msg.d))); return; }
      try {
        if (msg.t === 'welcome' && !session) { connected(msg.d as ServerMessages['welcome']); return; }
        if (!session) return;
        if (msg.t === 'pong' && Number.isSafeInteger(msg.d)) {
          unansweredDirectPings = 0;
          rtt?.pong(msg.d);
        }
        if (msg.t === 'roomActionResult') session.onRoomActionResult?.(msg.d as RoomActionResult);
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
      if (channel.label !== CHANNEL || peer.channel || peer.route !== 'negotiating') { channel.close(); return; }
      peer.channel = channel;
      channel.onmessage = event => { if (peer.route === 'direct') receive(id, event.data); };
      channel.onclose = channel.onerror = () => requestRelay(id);
      const enter = () => {
        if (peer.route !== 'negotiating') return;
        peer.route = 'direct';
        if (hosting) clearTimeout(peer.timer);
        else transmit(id, 'join', joinOptions);
      };
      channel.onopen = enter;
      if (channel.readyState === 'open') enter();
    }

    function create(id: string, directOnly = false) {
      const peer: Peer = { route: 'negotiating', candidates: [], incoming: Promise.resolve(), directOnly };
      peers.set(id, peer);
      peer.timer = setTimeout(() => requestRelay(id), directOnly ? JOIN_WAIT_MS : DIRECT_WAIT_MS);
      try {
        peer.pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] });
      } catch {
        requestRelay(id);
        return;
      }
      const pc = peer.pc;
      pc.onicecandidate = ({ candidate }) => {
        if (candidate) sendSignal(id, 'candidate', candidate.toJSON());
      };
      pc.onconnectionstatechange = () => {
        if (peer.route === 'direct' && (hosting || session)) {
          clearTimeout(peer.timer);
          if (pc.connectionState === 'disconnected') peer.timer = setTimeout(() => requestRelay(id), 2_000);
        }
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') requestRelay(id);
      };
      pc.ondatachannel = (event) => {
        if (hosting) event.channel.close();
        else attach(id, peer, event.channel);
      };
      if (hosting) {
        try {
          attach(id, peer, pc.createDataChannel(CHANNEL));
          peer.incoming = (async () => {
            await pc.setLocalDescription(await pc.createOffer());
            if (peer.pc === pc) sendSignal(id, 'description', pc.localDescription);
          })().catch(() => { if (peer.pc === pc) requestRelay(id); });
        } catch { requestRelay(id); }
      }
    }

    ws.onmessage = event => {
      if (closed || typeof event.data !== 'string' || event.data.length > PEER_GAME_BYTES * 2 + 512) return;
      let msg: SignalMessage;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (!msg || (msg.kind !== 'game' && event.data.length > MAX_SIGNAL_BYTES + 512)) return;
      if (msg.kind === 'error') { finish(new Error(msg.message)); return; }
      if (msg.kind === 'waiting' && !hosting && !localId && !waitingForHost) {
        waitingForHost = true;
        clearTimeout(timeout);
        timeout = setTimeout(() => finish(new Error('The host has not opened this private room. Ask them to press Start, then reopen the invitation.')), 92_000);
        onWaitingForHost?.(true);
      } else if (msg.kind === 'ready' && !localId) {
        localId = msg.id; hostId = msg.host;
        roomCode = normalizePeerCode(msg.code) ?? roomCode;
        if (waitingForHost) {
          waitingForHost = false;
          clearTimeout(timeout);
          timeout = joinTimeout();
          onWaitingForHost?.(false);
        }
        try {
          if (core) connected(core.join(localId, joinOptions));
          else create(hostId, msg.directOnly);
        } catch (error) { finish(error); }
      } else if (msg.kind === 'guest' && hosting && !peers.has(msg.id)) {
        create(msg.id, msg.directOnly);
      } else if (msg.kind === 'use-relay') {
        const peer = peers.get(msg.from);
        if (!peer || peer.route === 'relay') return;
        peer.route = 'relay';
        clearTimeout(peer.timer);
        if (!hosting && !session) transmit(msg.from, 'join', joinOptions);
        if (peer.rematchPending) { peer.rematchPending = false; transmit(msg.from, 'rematch'); }
        stopDirect(peer);
      } else if (msg.kind === 'game') {
        if (peers.get(msg.from)?.route === 'relay') receive(msg.from, msg.data);
      } else if (msg.kind === 'left' && hosting) {
        const peer = peers.get(msg.id);
        if (peer?.route === 'direct' && peer.channel?.readyState === 'open') peer.signalGone = true;
        else drop(msg.id, 'Guest left the private room.');
      } else if (msg.kind === 'candidate' || msg.kind === 'description') {
        const peer = peers.get(msg.from);
        if (!peer) return;
        peer.incoming = peer.incoming.then(async () => {
          if (peers.get(msg.from) !== peer) return;
          const { pc } = peer;
          if (!pc || peer.route === 'relay' || peer.route === 'requesting') return;
          if (msg.kind === 'candidate') {
            if (pc.remoteDescription) await pc.addIceCandidate(msg.data).catch(() => {});
            else if (peer.candidates.length < 64) peer.candidates.push(msg.data);
            return;
          }
          if (pc.remoteDescription) return;
          await pc.setRemoteDescription(msg.data);
          for (const candidate of peer.candidates.splice(0)) await pc.addIceCandidate(candidate).catch(() => {});
          if (!hosting) {
            await pc.setLocalDescription(await pc.createAnswer());
            if (peer.pc === pc) sendSignal(hostId, 'description', pc.localDescription);
          }
        }).catch(() => requestRelay(msg.from));
      }
    };
    ws.onerror = ws.onclose = () => {
      signalingClosed = true;
      for (const [id, peer] of peers) {
        if (peer.route === 'direct' && peer.channel?.readyState === 'open') peer.signalGone = true;
        else drop(id, 'The private room relay closed.');
      }
      if (!session || !peers.size) finish(new Error('Private room signaling closed. Reopen the invitation to try again.'));
    };
  });
}
