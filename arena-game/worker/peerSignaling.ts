import { MAX_SIGNAL_BYTES, PEER_GAME_BYTES } from '../shared/peerInvite.ts';

// A game frame contains a JSON string inside a JSON envelope. Quotes and backslashes
// in a fully serialized game packet can double its length on the wire.
const MAX_WIRE_BYTES = 2 * PEER_GAME_BYTES + 512;
const SIGNALS_PER_SECOND = 80;
const GAME_FRAMES_PER_LINK = 240;
const GAME_BYTES_PER_LINK = 2 * 1024 * 1024;
const MAX_WAITING_GUESTS = 3;
const HOST_WAIT_MS = 90_000;
const encoder = new TextEncoder();

function fitsBytes(text: string, limit: number) {
  return text.length <= limit && (text.length <= limit / 3 || encoder.encode(text).byteLength <= limit);
}

interface Connection {
  send: (data: string) => void;
  close: () => void;
  supportsRelay: boolean;
  relaying: boolean;
  frames: number;
  signals: number;
  gameBytes: number;
  since: number;
}

/** Each guest negotiates a direct connection or a WebSocket relay to the same host. */
export class PeerSignaling {
  private host?: string;
  private capacity = 2;
  private readonly members = new Map<string, Connection>();
  private readonly waiting = new Map<string, Pick<Connection,
    'send' | 'close'> & { timer: ReturnType<typeof setTimeout> }>();

  get occupied(): boolean { return this.members.size > 0 || this.waiting.size > 0; }

  add(id: string,
    host: boolean,
    capacity: number,
    send: Connection['send'],
    close: Connection['close'],
    supportsRelay = false,
    code?: string) {
    if (host && this.host) throw new Error('host already connected');
    if (!host && !this.host) {
      if (!supportsRelay) throw new Error('host is not available');
      if (this.waiting.size >= MAX_WAITING_GUESTS) throw new Error('room full');
      const timer = setTimeout(() => this.rejectWaiting(id, 'The host did not start the match in time.'), HOST_WAIT_MS);
      this.waiting.set(id, { send, close, timer });
      this.send(id, { kind: 'waiting' });
      return;
    }
    if (!host && this.members.size >= this.capacity) throw new Error('room full');
    if (host) { this.host = id; this.capacity = capacity; }
    this.members.set(id,
      {
        send,
        close,
        supportsRelay,
        relaying: false,
        frames: 0,
        signals: 0,
        gameBytes: 0,
        since: Date.now()
      });
    const hostSupportsRelay = this.members.get(this.host!)!.supportsRelay;
    this.send(id,
      {
        kind: 'ready',
        id,
        host: this.host,
        ...(host &&
          code ? { code } : {}),
        ...(supportsRelay &&
          !hostSupportsRelay ? { directOnly: true } : {})
      });
    if (!host) this.send(this.host!,
      {
        kind: 'guest', id, ...(hostSupportsRelay &&
          !supportsRelay ? { directOnly: true } : {})
      });
    else for (const [guestId, guest] of this.waiting) {
      if (this.members.size >= this.capacity) { this.rejectWaiting(guestId, 'room full'); continue; }
      this.remove(guestId);
      this.add(guestId, false, this.capacity, guest.send, guest.close, true);
    }
  }

  private rejectWaiting(id: string, message: string) {
    const guest = this.waiting.get(id);
    if (!guest) return;
    this.send(id, { kind: 'error', message });
    this.remove(id);
    guest.close();
  }

  remove(id: string) {
    const pending = this.waiting.get(id);
    if (pending) {
      clearTimeout(pending.timer);
      this.waiting.delete(id);
      return;
    }
    if (!this.members.delete(id)) return;
    if (id === this.host) {
      this.host = undefined;
      const guests = [...this.members.values()];
      this.members.clear();
      for (const guest of guests) guest.close();
    } else if (this.host) this.send(this.host, { kind: 'left', id });
  }

  relay(from: string, raw: unknown, now = Date.now()) {
    const member = this.members.get(from);
    if (!member || typeof raw !== 'string' || raw.length > MAX_WIRE_BYTES) return false;
    if (now - member.since >= 1000) {
      member.since = now; member.frames = member.signals = member.gameBytes = 0;
    }
    const hosting = from === this.host;
    const links = hosting ? this.capacity - 1 : 1;
    if (++member.frames > SIGNALS_PER_SECOND + links * GAME_FRAMES_PER_LINK ||
      !fitsBytes(raw, MAX_WIRE_BYTES)) return false;
    let msg;
    try { msg = JSON.parse(raw); } catch { return false; }
    if (!msg || typeof msg.to !== 'string' || msg.to === from || (!hosting && msg.to !== this.host)) return false;
    const target = this.members.get(msg.to);
    if (!target) return false;
    const guest = hosting ? target : member;
    if (msg.kind === 'game') {
      if (!guest.relaying || typeof msg.data !== 'string' || msg.data.length > PEER_GAME_BYTES) return false;
      const bytes = encoder.encode(msg.data).byteLength;
      if (bytes > PEER_GAME_BYTES || member.gameBytes + bytes > links * GAME_BYTES_PER_LINK) return false;
      member.gameBytes += bytes;
      this.send(msg.to, { kind: 'game', from, data: msg.data });
      return true;
    }
    if (++member.signals > SIGNALS_PER_SECOND || !fitsBytes(raw, MAX_SIGNAL_BYTES)) return false;
    if (msg.kind === 'use-relay') {
      if (!target.supportsRelay || !member.supportsRelay) return false;
      if (!guest.relaying) {
        guest.relaying = true;
        const guestId = hosting ? msg.to : from;
        this.send(this.host!, { kind: 'use-relay', from: guestId });
        this.send(guestId, { kind: 'use-relay', from: this.host });
      }
      return true;
    }
    if (guest.relaying) return false;
    if (msg.kind === 'description') {
      if (msg.data?.type !== (hosting ? 'offer' : 'answer') || typeof msg.data?.sdp !== 'string') return false;
      this.send(msg.to, { kind: 'description', from, data: { type: msg.data.type, sdp: msg.data.sdp } });
      return true;
    }
    if (msg.kind !== 'candidate' ||
      typeof msg.data?.candidate !== 'string' ||
      msg.data.candidate.length > 2048) return false;
    const { candidate, sdpMid, sdpMLineIndex, usernameFragment } = msg.data;
    if ((sdpMid != null && (typeof sdpMid !== 'string' || sdpMid.length > 64)) ||
      (sdpMLineIndex != null && (!Number.isInteger(sdpMLineIndex) || sdpMLineIndex < 0 || sdpMLineIndex > 16)) ||
      (usernameFragment != null &&
        (typeof usernameFragment !== 'string' ||
          usernameFragment.length > 256))) return false;
    this.send(msg.to, { kind: 'candidate', from, data: { candidate, sdpMid, sdpMLineIndex, usernameFragment } });
    return true;
  }

  private send(id: string, msg: object) {
    const target = this.members.get(id) ?? this.waiting.get(id);
    try { target?.send(JSON.stringify(msg)); } catch { /* the close event removes this connection */ }
  }
}
