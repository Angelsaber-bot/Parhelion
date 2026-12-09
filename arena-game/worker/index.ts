// Public Arena server for https://parhelion-game.pages.dev: a Cloudflare Worker + Durable Objects.
// Same rules as the local Colyseus server (both wrap shared/room.ts), plain-JSON WebSocket protocol:
//   connect  wss://<worker>/arena?o=<encodeURIComponent(JSON JoinOptions)>
//   client → {t:'input', d:Input[]} | {t:'rematch'}
//   server → {t:'welcome', d:{id,tick,map,rulesVersion}} | {t:'snap', d:Snapshot} | {t:'error', d:string}
//   fastFeedback clients also exchange ping/pong tokens and receive per-tick confirmations.
// Lobby (one DO) keeps open rooms per layout/map/bots key; each ArenaRoomDO runs one 60 Hz match.
// Weapon telemetry (human shooters only, no names) lands in one ArenaStats DO:
//   GET  /stats?since=<ms>&limit=<n>  → {records: MatchRecord[]} oldest first
//   POST /stats  (offline browser rounds; online rooms write server-side)

import { DurableObject } from 'cloudflare:workers';
import { TEAM_CAPACITY, TICK_HZ, validateLoadout, validateUtility } from '../shared/content.ts';
import { LAYOUTS, ROOM_CODE_IN_USE, ROOM_NOT_OPEN, RULES_VERSION, RULES_MISMATCH, normalizeRoomCode, type JoinOptions, type RoomPlacement } from '../shared/protocol.ts';
import { RoomCore } from '../shared/room.ts';
import { assignedPlacement, assignRoom, reportRoom, ROOM_HEARTBEAT_MS, type MatchQueue, type OpenRoom } from './lobbyRooms.ts';
import { normalizePeerCode, directPeerInvite, peerRoomCode, PEER_CODE_IN_USE, PEER_SIGNAL_PATH, PEER_SIGNAL_VERSION, validPeerInvite } from '../shared/peerInvite.ts';
import { INACTIVE_PEER_CODE, PEER_ROOM_LIFETIME_MS, PeerCodeDirectory, randomCode } from './peerCodes.ts';
import { PeerSignaling } from './peerSignaling.ts';
import { WorldRelayCore, WORLD_COOP_VERSION, validWorldRoomCode } from './worldRelay.ts';
import { sanitizeRecord, type MatchRecord } from '../shared/combat/weaponStats.ts';
import { trainingRequest, trainingStore, type ArenaTraining } from './training.ts';
export { ArenaTraining } from './training.ts';

export interface Env {
  LOBBY: DurableObjectNamespace<Lobby>;
  ROOM: DurableObjectNamespace<ArenaRoomDO>;
  WORLD: DurableObjectNamespace<WorldRoomDO>;
  STATS: DurableObjectNamespace<ArenaStats>;
  TRAINING: DurableObjectNamespace<ArenaTraining>;
  ARENA_DEPLOYMENT?: { timestamp: string };
  ARENA_NEURAL_CORPUS_TOKEN?: string;
  ARENA_BACKGROUND_TRAINING_PAUSED?: string;
}

const statsStore = (env: Env) => env.STATS.get(env.STATS.idFromName('stats'));
const peerDirectory = (env: Env) => env.LOBBY.get(env.LOBBY.idFromName('arena-p2p-code-directory'));
function rejectedPeerSocket(message: string): Response {
  const sockets = new WebSocketPair();
  sockets[1].accept();
  sockets[1].send(JSON.stringify({ kind: 'error', message }));
  sockets[1].close(1000, 'private room unavailable');
  return new Response(null, { status: 101, webSocket: sockets[0] });
}
const CODE_LEASE_PATH = '/internal/peer-code-lease';
const MAX_STATS_BODY = 64 * 1024;

const CORS = { 'access-control-allow-origin': '*' };
const JSON_HEADERS = { ...CORS, 'content-type': 'application/json' };

const PROBE_PATH = '/arena/route-probe';
const PROBE_CAPACITY = 64;
const PROBE_LIFETIME_MS = 8000;
const PROBE_MESSAGES = 16;

function ingressColo(req: Request): string {
  const colo = req.cf?.colo;
  return typeof colo === 'string' && /^[A-Z]{3}$/.test(colo) ? colo : '';
}

function isRoomPlacement(value: unknown): value is RoomPlacement {
  return value === 'auto' || value === 'wnam' || value === 'enam';
}

function roomStub(env: Env, name: string, placement: RoomPlacement) {
  const id = env.ROOM.idFromName(name);
  return placement === 'auto' ? env.ROOM.get(id) : env.ROOM.get(id, { locationHint: placement });
}

// Shared protocol lets the browser compare edge and room over matching WebSocket paths.
let edgeProbeCount = 0;
function echoProbe(route: string, colo: string, release: () => void): Response {
  const pair = new WebSocketPair();
  const ws = pair[1];
  ws.accept();
  let closed = false, count = 0;
  const finish = () => {
    if (closed) return;
    closed = true;
    clearTimeout(expiry);
    release();
    try { ws.close(1000, 'probe complete'); } catch { /* peer already gone */ }
  };
  const expiry = setTimeout(finish, PROBE_LIFETIME_MS);
  ws.addEventListener('close', finish);
  ws.addEventListener('error', finish);
  ws.addEventListener('message', event => {
    if (closed) return;
    const raw = event.data;
    if (typeof raw !== 'string' || raw.length > 64) { finish(); return; }
    try {
      const msg = JSON.parse(raw);
      if (msg?.t !== 'ping' || !Number.isInteger(msg.d) || msg.d < 0 || msg.d > 0x7fffffff) { finish(); return; }
      ws.send(JSON.stringify({ t: 'pong', d: msg.d }));
    } catch { finish(); return; }
    if (++count >= PROBE_MESSAGES) finish();
  });
  ws.send(JSON.stringify({ t: 'ready', d: { route, colo } }));
  return new Response(null, { status: 101, webSocket: pair[0] });
}

function parseOptions(url: URL): Partial<JoinOptions> {
  try { const value: unknown = JSON.parse(url.searchParams.get('o') ?? '{}'); return value && typeof value === 'object' && !Array.isArray(value) ? value as Partial<JoinOptions> : {}; } catch { return {}; }
}

function roomKey(o: Partial<JoinOptions>) {
  return `v${o.rulesVersion ?? 0}|${o.layout ?? '1v1'}|${o.map ?? ''}|${o.bots ? 1 : 0}`;
}
function roomCapacity(o: Partial<JoinOptions>) {
  const { A, B } = TEAM_CAPACITY[o.layout && LAYOUTS.includes(o.layout) ? o.layout : '1v1'];
  return A + B;
}

export default {
  async scheduled(event: ScheduledController, env: Env): Promise<void> {
    await trainingStore(env.TRAINING).selfPlay(event.scheduledTime);
  },
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/' || url.pathname === '/health') {
      return new Response('Parhelion Arena server OK', { headers: {
        ...CORS, 'cache-control': 'no-store', 'access-control-expose-headers': 'cf-ray, x-arena-colo, x-arena-continent',
        'x-arena-colo': ingressColo(req), 'x-arena-continent': typeof req.cf?.continent === 'string' ? req.cf.continent : '',
      } });
    }
    if (url.pathname === '/training' || url.pathname.startsWith('/training/')) {
      return trainingRequest(req, env.TRAINING, env.ARENA_NEURAL_CORPUS_TOKEN);
    }
    if (url.pathname === '/stats') {
      if (req.method === 'OPTIONS') return new Response(null, { headers: { ...CORS, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type' } });
      if (req.method === 'GET') {
        const since = Number(url.searchParams.get('since')) || 0, limit = Number(url.searchParams.get('limit')) || 500;
        return new Response(JSON.stringify({ records: await statsStore(env).list(since, limit) }), { headers: JSON_HEADERS });
      }
      if (req.method !== 'POST') return new Response('method not allowed', { status: 405, headers: CORS });
      const body = await req.text();
      if (body.length > MAX_STATS_BODY) return new Response('too large', { status: 413, headers: CORS });
      let raw: unknown;
      try { raw = JSON.parse(body); } catch { return new Response('bad json', { status: 400, headers: CORS }); }
      const record = sanitizeRecord(raw, 'offline');
      if (!record) return new Response('bad record', { status: 400, headers: CORS });
      await statsStore(env).add(record);
      return new Response(null, { status: 204, headers: CORS });
    }
    if (url.pathname === PEER_SIGNAL_PATH) {
      if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') return new Response('expected websocket', { status: 426 });
      const invite = url.searchParams.get('invite'), seat = url.searchParams.get('seat'), version = url.searchParams.get('v');
      if (!validPeerInvite(invite) || (version !== '1' && version !== '2' && version !== PEER_SIGNAL_VERSION) ||
          (seat !== 'host' && seat !== 'guest')) return new Response('invalid direct room', { status: 400 });
      const code = normalizePeerCode(invite);
      if (directPeerInvite(invite) || (code && version === PEER_SIGNAL_VERSION)) {
        if (code && seat === 'host') return rejectedPeerSocket(INACTIVE_PEER_CODE);
        return env.WORLD.get(env.WORLD.idFromName('arena-p2p-v3:' + peerRoomCode(invite))).fetch(req);
      }
      if (code) {
        if (seat !== 'guest' || version !== '2') return rejectedPeerSocket(INACTIVE_PEER_CODE);
        const target = await peerDirectory(env).resolvePeerCode(code);
        if (!target) return rejectedPeerSocket(INACTIVE_PEER_CODE);
        url.searchParams.set('expectedHost', target.host);
        return env.WORLD.get(env.WORLD.idFromName('arena-p2p:' + target.invite)).fetch(new Request(url, req));
      }
      // Reuse the in-memory relay binding with an isolated ID space. No Arena match runs in this object.
      return env.WORLD.get(env.WORLD.idFromName('arena-p2p:' + invite)).fetch(req);
    }
    if (url.pathname === '/world') {
      // World co-op: a plain relay room per 5-character code (see worldRelay.ts).
      if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') return new Response('expected websocket', { status: 426, headers: CORS });
      if (Number(url.searchParams.get('v')) !== WORLD_COOP_VERSION) return new Response('world co-op version mismatch; reload the page', { status: 426, headers: CORS });
      const code = url.searchParams.get('code');
      if (!validWorldRoomCode(code)) return new Response('bad room code', { status: 400, headers: CORS });
      return env.WORLD.get(env.WORLD.idFromName(`world:${code}`)).fetch(req);
    }
    if (url.pathname === '/arena/edge-echo') {
      if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') return new Response('expected websocket', { status: 426 });
      if (edgeProbeCount >= PROBE_CAPACITY) return new Response('probe busy', { status: 503 });
      edgeProbeCount++;
      return echoProbe('edge', ingressColo(req), () => { edgeProbeCount--; });
    }
    if (url.pathname === PROBE_PATH) {
      if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') return new Response('expected websocket', { status: 426 });
      const route = url.searchParams.get('route'), colo = ingressColo(req);
      if (!isRoomPlacement(route)) return new Response('invalid route', { status: 400 });
      if (req.cf?.continent !== 'NA' || !colo) return new Response('placement comparison unavailable here', { status: 404 });
      // One pooled object per ingress and candidate. A probe never opens a playable room.
      const fwd = new URL(PROBE_PATH, url.origin);
      fwd.searchParams.set('route', route);
      fwd.searchParams.set('colo', colo);
      return roomStub(env, `route-probe:v1:${colo}:${route}`, route).fetch(new Request(fwd, req));
    }
    if (url.pathname !== '/arena') return new Response('not found', { status: 404, headers: CORS });
    if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('expected websocket', { status: 426, headers: CORS });
    }
    const opts = parseOptions(url);
    if (opts.rulesVersion !== RULES_VERSION) return new Response(RULES_MISMATCH, { status: 426, headers: CORS });
    try { validateLoadout(opts.loadout); validateUtility(opts.utility); } catch (e) { return new Response((e as Error).message, { status: 400, headers: CORS }); }
    const preferred = req.cf?.continent === 'NA' && isRoomPlacement(opts.roomPlacement) ? opts.roomPlacement : 'auto';
    if (opts.room !== undefined) {
      // Private room: everyone with the code shares one room; no matchmaking.
      const code = normalizeRoomCode(opts.room);
      if (!code) return new Response('bad room code', { status: 400, headers: CORS });
      const fwd = new URL(req.url);
      fwd.searchParams.set('room', `code:v${RULES_VERSION}:${code}`);
      return roomStub(env, `code:v${RULES_VERSION}:${code}`, preferred).fetch(new Request(fwd, req));
    }
    const key = roomKey(opts);
    const lobby = env.LOBBY.get(env.LOBBY.idFromName('lobby'));
    let room: string;
    try {
      room = await lobby.assign(key, roomCapacity(opts), preferred);
    } catch (error) {
      console.error('Arena quick-match assignment failed', error);
      return new Response('quick-match assignment unavailable', { status: 503, headers: CORS });
    }
    const fwd = new URL(req.url);
    fwd.searchParams.set('room', room);
    fwd.searchParams.set('key', key);
    return roomStub(env, room, assignedPlacement(room)).fetch(new Request(fwd, req));
  },
};



/** Temporary seat reservations. Room heartbeats rebuild this index after an
 * eviction. Matchmaking shares no storage reads or writes with training. */
export class Lobby extends DurableObject<Env> {
  private readonly rooms: Record<string, OpenRoom> = {};
  private codes?: PeerCodeDirectory;
  private legacyCodes?: Map<string, { invite: string; host: string; expires: number }>;
  private retryLegacyAt = 0;
  private lastLegacyReservation = 0;

  // The room holds one private socket for the lifetime of its host. Hibernation
  // preserves the socket and its attachment if this directory is evicted.
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const invite = url.searchParams.get('invite'), host = url.searchParams.get('host');
    if (url.pathname !== CODE_LEASE_PATH || request.headers.get('upgrade')?.toLowerCase() !== 'websocket' ||
        !invite || !/^[a-f0-9]{32}$/.test(invite) || !host) return new Response(null, { status: 400 });
    for (let attempt = 0; attempt < 16; attempt++) {
      const code = randomCode();
      if (this.ctx.getWebSockets(code).length || this.legacyPeerCode(code)) continue;
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1], [code]);
      pair[1].serializeAttachment({ invite, host });
      return new Response(null, { status: 101, webSocket: pair[0], headers: { 'x-peer-code': code } });
    }
    return new Response(null, { status: 409 });
  }

  webSocketClose(socket: WebSocket) { socket.close(1000, 'room closed'); }
  webSocketError(socket: WebSocket) { socket.close(1011, 'lease lost'); }

  // During a rolling upgrade, sockets minted by the previous Worker can still be alive.
  // A read-only check avoids reusing an unexpired legacy code; no per-match writes.
  private legacyPeerCode(code: string) {
    const now = Date.now();
    const deployed = Date.parse(this.env.ARENA_DEPLOYMENT?.timestamp ?? '');
    // Older room instances can drain for five minutes after a deploy. Their codes
    // are unusable after two hours; later reservations are handled by this Lobby.
    if (Number.isFinite(deployed) && now > Math.max(deployed + 300_000, this.lastLegacyReservation) + PEER_ROOM_LIFETIME_MS) return null;
    if (!this.legacyCodes && now >= this.retryLegacyAt) {
      try {
        const sql = this.ctx.storage.sql;
        const exists = sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='peer_codes'").toArray();
        const rows = exists.length ? sql.exec<{ code: string; invite: string; host: string; expires: number }>(
          'SELECT code, invite, host, expires FROM peer_codes WHERE expires > ?', now).toArray() : [];
        this.legacyCodes = new Map(rows.map(row => [row.code, row]));
      } catch {
        // Avoid new allocations in an unreadable legacy namespace while leases may still be live.
        this.retryLegacyAt = now + 60_000;
      }
    }
    if (!this.legacyCodes) throw new Error('Legacy room codes temporarily unavailable');
    const legacy = this.legacyCodes.get(code);
    return legacy && legacy.expires > now ? { invite: legacy.invite, host: legacy.host } : null;
  }

  async reservePeerCode(invite: string, host: string) {
    // Older room instances may still call this RPC while deploying the new Worker.
    const legacy = this.codes ??= new PeerCodeDirectory(this.ctx.storage.sql);
    const reserved = legacy.reserve(invite, host, Date.now(), () => {
      const code = randomCode();
      return this.ctx.getWebSockets(code).length ? null : code;
    });
    this.legacyCodes = undefined;
    this.retryLegacyAt = 0;
    this.lastLegacyReservation = Date.now();
    return reserved;
  }

  async resolvePeerCode(code: string) {
    const live = this.ctx.getWebSockets(code)[0];
    return live?.deserializeAttachment() as { invite: string; host: string } | undefined ?? this.legacyPeerCode(code);
  }

  async assign(key: string, cap: number, preferred: RoomPlacement = 'auto'): Promise<string> {
    return assignRoom(this.rooms, key, cap, Date.now(), () => crypto.randomUUID().slice(0, 8), preferred);
  }

  async report(name: string, humans: number, queue?: MatchQueue) {
    reportRoom(this.rooms, name, humans, Date.now(), queue);
  }
}

/** One live match. Runs only while humans are connected. */
export class ArenaRoomDO extends DurableObject<Env> {
  private core: RoomCore | null = null;
  private name = '';
  private queue?: MatchQueue;
  private sockets = new Map<string, WebSocket>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private seq = 0;
  private reportedAt = 0;
  private probeCount = 0;

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === PROBE_PATH) {
      if (this.probeCount >= PROBE_CAPACITY) return new Response('probe busy', { status: 503 });
      this.probeCount++;
      return echoProbe(url.searchParams.get('route')!, url.searchParams.get('colo')!, () => { this.probeCount--; });
    }
    const opts = parseOptions(url);
    this.name = url.searchParams.get('room') ?? this.name;
    const key = url.searchParams.get('key');
    if (key !== null && !this.name.startsWith('code:')) this.queue = { key, cap: roomCapacity(opts) };
    const pair = new WebSocketPair();
    const [client, ws] = [pair[0], pair[1]];
    ws.accept();
    const id = `p${++this.seq}-${crypto.randomUUID().slice(0, 6)}`;
    const admit = (): string | undefined => {
      if (opts.room && opts.roomIntent === 'create' && this.sockets.size) return ROOM_CODE_IN_USE;
      const core = this.core!;
      try {
        const welcome = core.join(id, opts);
        ws.send(JSON.stringify({ t: 'welcome', d: welcome }));
        this.sockets.set(id, ws);
      } catch (error) {
        if (core.match.slots.has(id)) core.leave(id);
        if (!this.sockets.size) this.core = null;
        return (error as Error).message;
      }
    };
    let rejection: string | undefined;
    if (this.core) rejection = admit();
    else if (opts.room && opts.roomIntent === 'join') rejection = ROOM_NOT_OPEN;
    else {
      // Seat the creator before releasing the input gate, including during an asynchronous bot model fetch.
      rejection = await this.ctx.blockConcurrencyWhile(async () => {
        if (!this.core) {
          const model = opts.bots ? await trainingStore(this.env.TRAINING).botNeuralModel().catch(() => null) : null;
          this.core = new RoomCore(opts, 'online', model ?? undefined);
        }
        return admit();
      });
    }
    if (rejection) {
      ws.send(JSON.stringify({ t: 'error', d: rejection }));
      ws.close(4000, 'could not join room');
      this.report();
      return new Response(null, { status: 101, webSocket: client });
    }
    ws.addEventListener('message', (ev) => {
      let msg: { t?: string; d?: unknown };
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ''); } catch { return; }
      if (msg.t === 'input') this.core?.input(id, msg.d);
      else if (msg.t === 'rematch') this.core?.rematch();
      else if (msg.t === 'roomAction') ws.send(JSON.stringify({ t: 'roomActionResult', d: this.core?.roomAction(id, msg.d) }));
      else if (msg.t === 'ping' && this.core?.acceptsPing(id, msg.d)) ws.send(JSON.stringify({ t: 'pong', d: msg.d }));
    });
    const gone = () => this.drop(id);
    ws.addEventListener('close', gone);
    ws.addEventListener('error', gone);
    this.start();
    this.report();
    return new Response(null, { status: 101, webSocket: client });
  }

  private start() {
    if (this.timer) return;
    // fixed-step clock: catch up after timer jitter, but never more than 6 ticks at once
    let last = Date.now(), acc = 0;
    const dt = 1000 / TICK_HZ;
    this.timer = setInterval(() => {
      const core = this.core;
      if (!core) return;
      const now = Date.now();
      acc = Math.min(acc + now - last, dt * 6);
      last = now;
      while (acc >= dt) {
        acc -= dt;
        const snap = core.step((id, feedback) => {
          try { this.sockets.get(id)?.send(JSON.stringify({ t: 'feedback', d: feedback })); } catch { /* closing */ }
        }, events => {
          const data = JSON.stringify({ t: 'damage', d: events });
          for (const id of core.damageSubscribers) {
            try { this.sockets.get(id)?.send(data); } catch { /* closing */ }
          }
        });
        if (snap) {
          const data = JSON.stringify({ t: 'snap', d: snap });
          for (const ws of this.sockets.values()) { try { ws.send(data); } catch { /* closing */ } }
        }
      }
      this.saveStats(core);
      if (now - this.reportedAt > ROOM_HEARTBEAT_MS) this.report();
    }, dt);
  }

  /** Server-side human weapon telemetry; never blocks the tick. */
  private saveStats(core: RoomCore) {
    for (const r of core.match.stats.drain()) {
      const record = sanitizeRecord(r, 'online');
      if (record) void statsStore(this.env).add(record).catch(() => {});
    }
  }

  private drop(id: string) {
    if (!this.sockets.delete(id)) return;
    this.core?.leave(id);
    if (this.sockets.size === 0) {
      if (this.core) { this.core.match.flushStats(); this.saveStats(this.core); }
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      this.core = null; // next player to get this room name starts fresh
    }
    this.report();
  }

  private report() {
    this.reportedAt = Date.now();
    if (!this.queue) return;
    const lobby = this.env.LOBBY.get(this.env.LOBBY.idFromName('lobby'));
    this.ctx.waitUntil(lobby.report(this.name, this.sockets.size, this.queue).catch(error => {
      console.error('Arena lobby occupancy update failed', error);
    }));
  }
}

const STATS_CAP = 3000;
const statsKey = (at: number) => `r:${String(Math.max(0, Math.floor(at))).padStart(15, '0')}`;

/** Rolling store of the latest STATS_CAP match records, one storage key each. */
export class ArenaStats extends DurableObject<Env> {
  async add(record: MatchRecord): Promise<void> {
    const store = this.ctx.storage;
    await store.put(`${statsKey(record.at)}:${crypto.randomUUID().slice(0, 8)}`, record);
    const n = ((await store.get<number>('count')) ?? 0) + 1;
    if (n <= STATS_CAP + 100) { await store.put('count', n); return; }
    const oldest = [...(await store.list({ prefix: 'r:', limit: n - STATS_CAP })).keys()];
    await store.delete(oldest);
    await store.put('count', n - oldest.length);
  }

  async list(since: number, limit: number): Promise<MatchRecord[]> {
    const rows = await this.ctx.storage.list<MatchRecord>({ prefix: 'r:', start: statsKey(since), limit: Math.max(1, Math.min(1000, limit | 0)) });
    return [...rows.values()];
  }
}

/** One World co-op room: relays messages between at most two players; no game state is kept. */
export class WorldRoomDO extends DurableObject<Env> {
  private core = new WorldRelayCore();
  private seq = 0;
  private signaling?: PeerSignaling;
  private peerHost?: string;
  private fullInvite?: string;
  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === PEER_SIGNAL_PATH) return this.directSocket(url);
    const pair = new WebSocketPair();
    const [client, ws] = [pair[0], pair[1]];
    ws.accept();
    const id = `w${++this.seq}-${crypto.randomUUID().slice(0, 6)}`;
    try { this.core.join(id, data => ws.send(data)); }
    catch (e) {
      ws.send(JSON.stringify({ t: 'error', d: (e as Error).message }));
      ws.close(4000, 'room full');
      return new Response(null, { status: 101, webSocket: client });
    }
    ws.addEventListener('message', ev => { this.core.message(id, ev.data); });
    const gone = () => this.core.leave(id);
    ws.addEventListener('close', gone);
    ws.addEventListener('error', gone);
    return new Response(null, { status: 101, webSocket: client });
  }

  private async directSocket(url: URL) {
    const signaling = this.signaling ??= new PeerSignaling();
    const id = crypto.randomUUID();
    const host = url.searchParams.get('seat') === 'host';
    const invite = url.searchParams.get('invite')!;
    const supportsRelay = url.searchParams.get('v') !== '1';
    const direct = directPeerInvite(invite) || (!!normalizePeerCode(invite) && url.searchParams.get('v') === PEER_SIGNAL_VERSION);
    if (direct) {
      if (normalizePeerCode(invite)) {
        if (host || !this.peerHost) return rejectedPeerSocket(INACTIVE_PEER_CODE);
      } else {
        if (signaling.occupied && this.fullInvite !== invite) return rejectedPeerSocket(PEER_CODE_IN_USE);
        this.fullInvite = invite;
      }
    } else if (!host && normalizePeerCode(invite) && this.peerHost !== url.searchParams.get('expectedHost')) {
      return rejectedPeerSocket(INACTIVE_PEER_CODE);
    }
    let code: string | undefined, lease: WebSocket | null = null;
    if (host) {
      if (this.peerHost) return rejectedPeerSocket('host already connected');
      this.peerHost = id;
      try {
        if (direct) code = peerRoomCode(invite);
        else if (supportsRelay && url.searchParams.get('short') === '1') {
          const target = new URL(CODE_LEASE_PATH, url);
          target.protocol = 'https:';
          target.search = new URLSearchParams({ invite, host: id }).toString();
          const response = await peerDirectory(this.env).fetch(target, { headers: { Upgrade: 'websocket' } });
          lease = response.webSocket;
          code = normalizePeerCode(response.headers.get('x-peer-code')) ?? undefined;
          if (!lease) throw new Error('Room code unavailable');
          lease.accept();
          if (!code) { lease.close(); throw new Error('Invalid room code'); }
        }
      }
      catch {
        this.peerHost = undefined;
        return rejectedPeerSocket('无法生成房间码，请重新开房。 / Could not reserve a room code. Please try again.');
      }
    }
    const pair = new WebSocketPair(), socket = pair[1];
    socket.accept();
    const close = () => { try { socket.close(1000, 'direct room closed'); } catch { /* already closed */ } };
    const requested = Number(url.searchParams.get('capacity'));
    const capacity = requested === 3 || requested === 4 ? requested : 2;
    try { signaling.add(id, host, capacity, data => socket.send(data), close, supportsRelay, code); }
    catch (error) {
      lease?.close();
      if (this.peerHost === id) this.peerHost = undefined;
      socket.send(JSON.stringify({ kind: 'error', message: (error as Error).message }));
      close();
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    const gone = () => {
      clearTimeout(expiry);
      const activeLease = lease;
      lease = null;
      activeLease?.removeEventListener('close', expire);
      activeLease?.removeEventListener('error', expire);
      activeLease?.close();
      if (this.peerHost === id) this.peerHost = undefined;
      signaling.remove(id);
    };
    const expire = () => { gone(); close(); };
    const expiry = setTimeout(expire, PEER_ROOM_LIFETIME_MS);
    lease?.addEventListener('close', expire, { once: true });
    lease?.addEventListener('error', expire, { once: true });
    socket.addEventListener('message', event => { signaling.relay(id, event.data); });
    socket.addEventListener('close', gone);
    socket.addEventListener('error', gone);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
}
