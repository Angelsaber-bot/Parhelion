import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizePeerCode, createPeerInvite, directPeerInvite, PEER_CODE_IN_USE, peerInviteUrl, peerSignalUrl, validPeerInvite } from '../shared/peerInvite.ts';
import { PEER_ROOM_LIFETIME_MS, PeerCodeDirectory } from '../worker/peerCodes.ts';
import worker, { Lobby, WorldRoomDO } from '../worker/index.ts';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
} }));
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function openDirectory() {
  const db = new DatabaseSync(':memory:');
  const sql = { exec(query, ...params) {
    const statement = db.prepare(query);
    const rows = statement.all(...params);
    return { toArray: () => rows };
  } };
  return { sql, db, directory: new PeerCodeDirectory(sql) };
}

describe('six-digit private room codes', () => {
  it('preserves leading zeros, tolerates grouping and keeps the long invite format', () => {
    for (const input of ['001234', '001-234', ' 001 234 ']) expect(normalizePeerCode(input)).toBe('001234');
    for (const invalid of ['ABCDE', '12345', '1234567', '123a56', '123.456', '', null]) expect(normalizePeerCode(invalid)).toBeNull();
    const page = new URL('http://localhost/arena/?debug=1');
    expect(peerInviteUrl('001234', page)).toBe('https://parheliongame.xyz/#001234');
    expect(peerInviteUrl('001234', page, 'sakura')).toBe('https://parheliongame.xyz/?map=sakura#001234');
    const long = 'a'.repeat(32);
    expect(peerInviteUrl(long, page, 'sakura')).toBe('https://parheliongame.xyz/arena/?map=sakura#peer=' + long);
    expect(validPeerInvite(long)).toBe(true);
    expect(validPeerInvite('001234')).toBe(true);
    expect(peerSignalUrl(long, true).searchParams.get('short')).toBe('1');
    expect(peerSignalUrl('001234', false).searchParams.has('short')).toBe(false);
  });

  it('claims each code atomically, preserves it across directory restarts and expires it after the match lifetime', () => {
    const { sql, db, directory } = openDirectory();
    try {
      const codes = ['000123', '000123', '000124'];
      const next = () => codes.shift();
      expect(directory.reserve('long-a', 'host-a', 1, next)).toBe('000123');
      expect(directory.reserve('long-a', 'host-a', 2, next)).toBe('000123');
      expect(directory.reserve('long-b', 'host-b', 3, next)).toBe('000124');
      const fresh = new PeerCodeDirectory(sql);
      expect(fresh.resolve('000123', 10)).toEqual({ invite: 'long-a', host: 'host-a' });
      expect(fresh.resolve('000124', 10)).toEqual({ invite: 'long-b', host: 'host-b' });
      expect(fresh.resolve('009999', 10)).toBeNull();
      expect(fresh.resolve('000123', 1 + PEER_ROOM_LIFETIME_MS)).toBeNull();
      expect(fresh.reserve('long-c', 'host-c', 1 + PEER_ROOM_LIFETIME_MS, () => '000123')).toBe('000123');
    } finally { db.close(); }
  });

  it('keeps live aliases readable during a database outage and avoids a legacy collision on allocation', async () => {
    const now = Date.now(), legacyRead = vi.fn(() => { throw new Error('storage unavailable'); });
    const socket = { deserializeAttachment: () => ({ invite: 'legacy-compatible', host: 'host-id' }) };
    const state = { storage: { sql: { exec: legacyRead } }, getWebSockets: code => code === '000010' ? [socket] : [] };
    const recent = new Lobby(state, { ARENA_DEPLOYMENT: { timestamp: new Date(now).toISOString() } });
    await expect(recent.resolvePeerCode('000010')).resolves.toMatchObject({ host: 'host-id' });
    expect(legacyRead).not.toHaveBeenCalled();
    await expect(recent.resolvePeerCode('000011')).rejects.toThrow('Legacy room codes temporarily unavailable');
    const drained = new Lobby(state, { ARENA_DEPLOYMENT: { timestamp: new Date(now - PEER_ROOM_LIFETIME_MS - 300_001).toISOString() } });
    legacyRead.mockClear();
    await expect(drained.resolvePeerCode('000011')).resolves.toBeNull();
    expect(legacyRead).not.toHaveBeenCalled();
  });

  it('routes a code to its exact live host and rejects stale, missing, host-role and spoofed requests', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocketPair', class {
      constructor() {
        this[0] = Object.assign(new EventTarget(), { accept() {}, packets: [], close: () => this[1].dispatchEvent(new Event('close')) });
        this[1] = Object.assign(new EventTarget(), {
          accept() {}, send: text => this[0].packets.push(JSON.parse(text)), close: () => this[0].dispatchEvent(new Event('close')),
          serializeAttachment(value) { this.attachment = value; }, deserializeAttachment() { return this.attachment; },
        });
      }
    });
    vi.stubGlobal('Response', class { constructor(_, init) { Object.assign(this, init); this.headers = new Headers(init.headers); } });
    const { sql, db, directory } = openDirectory();
    const rooms = new Map();
    const leases = new Map();
    const state = { storage: { sql }, getWebSockets: tag => leases.has(tag) ? [leases.get(tag)] : [],
      acceptWebSocket(socket, [tag]) { leases.set(tag, socket); socket.addEventListener('close', () => leases.delete(tag)); } };
    const env = {
      LOBBY: { idFromName: name => name, get: () => ({
        fetch: (url, options) => lobby.fetch(new Request(url, options)),
        resolvePeerCode: code => lobby.resolvePeerCode(code),
      }) },
      WORLD: { idFromName: name => name, get: name => {
        if (!rooms.has(name)) rooms.set(name, new WorldRoomDO({}, env));
        return rooms.get(name);
      } },
    };
    let lobby = new Lobby(state, env);
    const connect = async (invite, seat, extra = '') => {
      const response = await worker.fetch(new Request('https://example.invalid/arena/p2p?v=2&seat=' + seat + '&invite=' + invite + extra,
        { headers: { Upgrade: 'websocket' } }), env);
      expect(response.status).toBe(101);
      return response.webSocket;
    };
    try {
      const invite = 'b'.repeat(32);
      const legacy = await connect('a'.repeat(32), 'host');
      expect(legacy.packets[0].kind).toBe('ready');
      expect(legacy.packets[0]).not.toHaveProperty('code');
      expect(db.prepare('SELECT count(*) AS n FROM peer_codes').get().n).toBe(0);
      expect((await connect('a'.repeat(32), 'guest')).packets[0].host).toBe(legacy.packets[0].id);
      legacy.close();
      const waiting = await connect(invite, 'guest');
      expect(waiting.packets[0].kind).toBe('waiting');
      const collideWithLegacy = directory.reserve('retired-invite', 'legacy-host', Date.now(), () => '000001');
      const numbers = [Number(collideWithLegacy), 2, 2, 3];
      vi.spyOn(crypto, 'getRandomValues').mockImplementation(array => { array[0] = numbers.shift() ?? 4; return array; });
      const host = await connect(invite, 'host', '&short=1');
      const { id, code } = host.packets[0];
      expect(code).toBe('000002');
      expect(waiting.packets.at(-1)).toMatchObject({ kind: 'ready', host: id });
      expect((await connect('c'.repeat(32), 'host', '&short=1')).packets[0].code).toBe('000003');
      lobby = new Lobby(state, env); // Hibernation preserves live socket attachments.
      waiting.close();
      const guest = await connect(code, 'guest', '&expectedHost=spoofed');
      expect(guest.packets[0]).toMatchObject({ kind: 'ready', host: id });
      expect(host.packets.at(-1)).toMatchObject({ kind: 'guest', id: guest.packets[0].id });
      expect((await connect(code, 'host')).packets[0].kind).toBe('error');
      expect((await connect(invite, 'host')).packets[0].kind).toBe('error');
      expect((await connect(code === '111111' ? '111112' : '111111', 'guest')).packets[0].kind).toBe('error');
      host.close();
      expect((await connect(code, 'guest')).packets[0].kind).toBe('error');
      const replacement = await connect(invite, 'host', '&short=1');
      expect(replacement.packets[0].code).not.toBe(code);
      expect((await connect(code, 'guest')).packets[0].kind).toBe('error');
      // A returning directory entry after an unexpected room process restart cannot admit a guest either.
      rooms.clear();
      expect((await connect(replacement.packets[0].code, 'guest')).packets[0].kind).toBe('error');
    } finally { vi.restoreAllMocks(); db.close(); }
  });
});

it('routes v3 guest-first, long and short joins directly, isolating colliding invitations', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocketPair', class {
    constructor() {
      this[0] = { packets: [], close: () => this[1].dispatchEvent(new Event('close')) };
      this[1] = Object.assign(new EventTarget(), {
        accept() {}, send: text => this[0].packets.push(JSON.parse(text)), close() {},
      });
    }
  });
  vi.stubGlobal('Response', class { constructor(_, init) { Object.assign(this, init); } });
  const rooms = new Map();
  // Only the named room may participate; an attempted directory access fails this test.
  const env = { WORLD: { idFromName: name => name, get: name => {
    if (!rooms.has(name)) rooms.set(name, new WorldRoomDO({}, env));
    return rooms.get(name);
  } } };
  const connect = async (token, host) => (await worker.fetch(
    new Request(peerSignalUrl(token, host), { headers: { Upgrade: 'websocket' } }), env)).webSocket;
  expect(directPeerInvite(createPeerInvite())).toBe(true);
  const first = 'a3eac0de00000001' + 'a'.repeat(16), collision = 'a3eac0de00000001' + 'b'.repeat(16);
  const number = '000001';
  expect((await connect(number, false)).packets[0].kind).toBe('error');
  expect((await connect(number, true)).packets[0].kind).toBe('error');
  // A previously distributed browser joining the new tagged long link reaches this same room.
  const oldGuest = peerSignalUrl(first, false);
  oldGuest.searchParams.set('v', '2');
  const early = (await worker.fetch(new Request(oldGuest, { headers: { Upgrade: 'websocket' } }), env)).webSocket;
  expect(early.packets[0].kind).toBe('waiting');
  expect((await connect(collision, true)).packets[0].message).toBe(PEER_CODE_IN_USE);
  expect((await connect(collision, false)).packets[0].message).toBe(PEER_CODE_IN_USE);
  const host = await connect(first, true);
  expect(host.packets[0]).toMatchObject({ kind: 'ready', code: number });
  const id = host.packets[0].id;
  expect(early.packets.at(-1)).toMatchObject({ kind: 'ready', host: id });
  early.close();
  expect((await connect(collision, true)).packets[0].message).toBe(PEER_CODE_IN_USE);
  expect((await connect(collision, false)).packets[0].message).toBe(PEER_CODE_IN_USE);
  expect((await connect(number, false)).packets[0]).toMatchObject({ kind: 'ready', host: id });
  host.close();
  expect((await connect(number, false)).packets[0].kind).toBe('error');
  const abandoned = await connect(first, false);
  expect(abandoned.packets[0].kind).toBe('waiting');
  await vi.advanceTimersByTimeAsync(90_001);
  expect(abandoned.packets.at(-1).kind).toBe('error');
  const next = await connect(collision, true);
  expect(next.packets[0]).toMatchObject({ kind: 'ready', code: number });
  expect(next.packets[0].id).not.toBe(id);
  expect((await connect(first, false)).packets[0].message).toBe(PEER_CODE_IN_USE);
  expect([...rooms.keys()]).toEqual(['arena-p2p-v3:' + number]);
});
