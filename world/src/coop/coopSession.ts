import {
  WORLD_COOP_SERVER, WORLD_COOP_VERSION, decodeEnemies, decodeHit, decodeState,
  type EnemyWireState, type HitWire, type PlayerWireState,
} from './coopProtocol';

export type CoopIntent = 'host' | 'visit';
export type CoopOwnership = 'personal' | 'joining' | 'hosting' | 'visiting' | 'returning';
export type CoopStatus = 'idle' | 'connecting' | 'waiting' | 'paired' | 'reconnecting' | 'closed' | 'error';
export interface CoopSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}
export interface CoopEvents {
  status?(status: CoopStatus, detail?: string): void;
  partnerState?(state: PlayerWireState): void;
  enemies?(enemies: EnemyWireState[]): void;
  hit?(hit: HitWire): void;
  event?(event: { kind: string; data?: unknown }): void;
  role?(host: boolean): void;
}
export const COOP_HANDSHAKE_MS = 12_000;
const HEARTBEAT_MS = 10_000, SILENCE_MS = 45_000;

/** A socket and its timers own one generation. Detach them before announcing any transition. */
export class CoopSession {
  status: CoopStatus = 'idle';
  detail?: string;
  code: string | null = null;
  id: string | null = null;
  host = false;
  partner: string | null = null;
  private socket: CoopSocket | null = null;
  intent?: CoopIntent;
  private timer?: ReturnType<typeof setTimeout>;
  private heartbeat?: ReturnType<typeof setInterval>;
  private lastPacket = 0;
  constructor(private readonly events: CoopEvents = {},
    private readonly open: (url: string) => CoopSocket = url => new WebSocket(url) as unknown as CoopSocket,
    private readonly server = WORLD_COOP_SERVER) {}
  get paired() { return this.status === 'paired'; }
  connect(code: string, intent?: CoopIntent) {
    this.leave();
    this.code = code; this.intent = intent;
    this.setStatus('connecting');
    this.dial();
  }
  private dial(previousHost?: string) {
    let socket: CoopSocket;
    try { socket = this.open(`${this.server}?code=${encodeURIComponent(this.code!)}&v=${WORLD_COOP_VERSION}`); }
    catch { this.finish('error', 'connection'); return; }
    this.socket = socket;
    this.timer = setTimeout(() => {
      if (this.socket === socket) this.finish('error', 'timeout');
    }, COOP_HANDSHAKE_MS);
    socket.onmessage = ev => { if (this.socket === socket) this.receive(ev.data, previousHost); };
    socket.onclose = ev => {
      if (this.socket !== socket) return;
      if (this.paired && !this.host) this.reconnect();
      else this.finish('closed', ev.code === 1000 ? 'closed' : 'connection');
    };
    socket.onerror = () => {
      if (this.socket !== socket) return;
      if (this.paired && !this.host) this.reconnect();
      else this.finish('error', 'connection');
    };
  }
  private reconnect() {
    const previousHost = this.partner;
    this.detach();
    if (!previousHost) { this.finish('closed', 'host-left'); return; }
    this.setStatus('reconnecting');
    // One bounded attempt. The relay must still identify the very same host.
    this.timer = setTimeout(() => this.dial(previousHost), 500);
  }
  private detach() {
    clearTimeout(this.timer); clearInterval(this.heartbeat);
    const socket = this.socket;
    this.socket = null; this.partner = null; this.id = null; this.host = false;
    if (socket) {
      socket.onmessage = socket.onclose = socket.onerror = socket.onopen = null;
      try { socket.close(1000, 'left'); } catch { /* already closed */ }
    }
  }
  private finish(status: 'closed' | 'error', detail: string) {
    this.detach(); this.setStatus(status, detail);
  }
  leave() {
    this.detach(); this.code = null;
    if (this.status !== 'idle') this.setStatus('idle');
  }
  send(t: 'state' | 'enemies' | 'hit' | 'event', d: unknown) {
    if (!this.socket || this.socket.readyState !== 1 || !this.paired || !this.partner) return false;
    try { this.socket.send(JSON.stringify({ t, d })); return true; } catch { return false; }
  }
  private startHeartbeat() {
    this.lastPacket = Date.now();
    clearInterval(this.heartbeat);
    this.heartbeat = setInterval(() => {
      if (!this.paired) return;
      if (Date.now() - this.lastPacket <= SILENCE_MS) this.send('event', { kind: 'heartbeat' });
      else if (this.host) this.finish('closed', 'timeout');
      else this.reconnect();
    }, HEARTBEAT_MS);
    // Node-based relay tests do not keep the process alive just to tick a browser timer.
    (this.heartbeat as unknown as { unref?(): void }).unref?.();
  }
  private receive(raw: unknown, previousHost?: string) {
    let msg: { t?: string; d?: unknown; from?: string };
    try { msg = JSON.parse(typeof raw === 'string' ? raw : ''); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    const d = msg.d as Record<string, unknown> | undefined;
    switch (msg.t) {
      case 'welcome': {
        if (this.status !== 'connecting' && this.status !== 'reconnecting') return;
        if (typeof d?.id !== 'string' || typeof d.host !== 'boolean' || !Array.isArray(d.peers)) {
          this.finish('error', 'connection'); return;
        }
        const peer = typeof d.peers[0] === 'string' ? d.peers[0] : null;
        if ((this.intent === 'visit' && d.host) || (previousHost && (d.host || peer !== previousHost))) {
          this.finish(previousHost ? 'closed' : 'error', previousHost ? 'host-left' : 'missing'); return;
        }
        if (this.intent === 'host' && !d.host) { this.finish('error', 'occupied'); return; }
        clearTimeout(this.timer);
        this.id = d.id; this.host = d.host; this.partner = peer;
        this.events.role?.(this.host);
        this.startHeartbeat();
        this.setStatus(peer ? 'paired' : 'waiting'); return;
      }
      case 'peer':
        if (!this.id || typeof d?.id !== 'string') return;
        if (d.joined && this.host) { this.partner = d.id; this.lastPacket = Date.now(); this.setStatus('paired'); }
        else if (d.id === this.partner && !d.joined) {
          if (!this.host) this.finish('closed', 'host-left');
          else { this.partner = null; this.setStatus('waiting'); }
        }
        return;
      case 'host':
        // Older relays promote the guest after its host leaves. A visit never gains personal authority.
        if (!this.host) this.finish('closed', 'host-left');
        return;
      case 'error': this.finish('error', msg.d === 'room full' ? 'full' : 'connection'); return;
    }
    if (!this.paired || !this.partner || msg.from !== this.partner) return;
    this.lastPacket = Date.now();
    switch (msg.t) {
      case 'state': { const s = decodeState(msg.d); if (s) this.events.partnerState?.(s); return; }
      case 'enemies': { if (!this.host) { const e = decodeEnemies(msg.d); if (e) this.events.enemies?.(e); } return; }
      case 'hit': { if (this.host) { const h = decodeHit(msg.d); if (h) this.events.hit?.(h); } return; }
      case 'event':
        if (d?.kind === 'heartbeat') this.send('event', { kind: 'alive' });
        else if (typeof d?.kind === 'string' && d.kind !== 'alive') this.events.event?.({ kind: d.kind.slice(0, 32), data: d.data });
    }
  }
  private setStatus(status: CoopStatus, detail?: string) {
    this.status = status; this.detail = detail; this.events.status?.(status, detail);
  }
}
