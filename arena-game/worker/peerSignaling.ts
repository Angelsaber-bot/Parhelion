import { MAX_SIGNAL_BYTES } from '../shared/peerInvite.ts';

interface Connection {
  send: (data: string) => void;
  close: () => void;
  messages: number;
  since: number;
}

/** A private, in-memory WebRTC rendezvous. Only negotiation messages travel through this room. */
export class PeerSignaling {
  private host?: string;
  private capacity = 2;
  private readonly members = new Map<string, Connection>();

  add(id: string, host: boolean, capacity: number, send: Connection['send'], close: Connection['close']) {
    if (host && this.host) throw new Error('host already connected');
    if (!host && !this.host) throw new Error('host is not available');
    if (!host && this.members.size >= this.capacity) throw new Error('room full');
    if (host) { this.host = id; this.capacity = capacity; }
    this.members.set(id, { send, close, messages: 0, since: Date.now() });
    this.send(id, { kind: 'ready', id, host: this.host });
    if (!host) this.send(this.host!, { kind: 'guest', id });
  }

  remove(id: string) {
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
    if (!member || typeof raw !== 'string' || raw.length > MAX_SIGNAL_BYTES) return false;
    if (now - member.since >= 1000) { member.since = now; member.messages = 0; }
    if (++member.messages > 80) return false;
    let msg;
    try { msg = JSON.parse(raw); } catch { return false; }
    if (!msg || typeof msg.to !== 'string' || !this.members.has(msg.to) || msg.to === from) return false;
    const hosting = from === this.host;
    if (!hosting && msg.to !== this.host) return false;
    if (msg.kind === 'description') {
      if (msg.data?.type !== (hosting ? 'offer' : 'answer') || typeof msg.data?.sdp !== 'string') return false;
      this.send(msg.to, { kind: 'description', from, data: { type: msg.data.type, sdp: msg.data.sdp } });
      return true;
    }
    if (msg.kind !== 'candidate' || typeof msg.data?.candidate !== 'string' || msg.data.candidate.length > 2048) return false;
    const { candidate, sdpMid, sdpMLineIndex, usernameFragment } = msg.data;
    if ((sdpMid != null && (typeof sdpMid !== 'string' || sdpMid.length > 64)) ||
        (sdpMLineIndex != null && (!Number.isInteger(sdpMLineIndex) || sdpMLineIndex < 0 || sdpMLineIndex > 16)) ||
        (usernameFragment != null && (typeof usernameFragment !== 'string' || usernameFragment.length > 256))) return false;
    this.send(msg.to, { kind: 'candidate', from, data: { candidate, sdpMid, sdpMLineIndex, usernameFragment } });
    return true;
  }

  private send(id: string, msg: object) {
    try { this.members.get(id)?.send(JSON.stringify(msg)); } catch { /* the close event removes this connection */ }
  }
}
