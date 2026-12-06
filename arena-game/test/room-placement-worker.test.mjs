import { afterEach, expect, it, vi } from 'vitest';
import worker, { ArenaRoomDO, Lobby } from '../worker/index.ts';
import { ROOM_CODE_IN_USE, ROOM_NOT_OPEN, RULES_VERSION } from '../shared/protocol.ts';
import { assignRoom, reportRoom } from '../worker/lobbyRooms.ts';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
} }));

function request(path, cf = { colo: 'DFW', continent: 'NA' }, headers = { Upgrade: 'websocket' }) {
  const value = new Request('https://example.invalid' + path, {headers});
  Object.defineProperty(value, 'cf', {value: cf});
  return value;
}
function fixture() {
  const rooms = [], lobby = new Lobby({}, {});
  const env = {
    LOBBY: { idFromName: name => name, get: () => lobby },
    ROOM: { idFromName: name => name, get: (name, hint) => ({
      fetch: req => { rooms.push({name, hint, url: new URL(req.url)}); return new Response(); },
    }) },
  };
  const join = (opts, cf) => worker.fetch(request('/arena?o=' + encodeURIComponent(JSON.stringify({
    rulesVersion: RULES_VERSION, layout: '1v1', ...opts,
  })), cf), env);
  return { env, rooms, join };
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('exposes request ingress, validates routes, and never uses a client-supplied probe location or room name', async () => {
  const {env, rooms} = fixture();
  const health = await worker.fetch(request('/health'), env);
  expect(health.headers.get('x-arena-colo')).toBe('DFW');
  expect(health.headers.get('x-arena-continent')).toBe('NA');
  expect(health.headers.get('access-control-expose-headers')).toContain('cf-ray');
  expect(health.headers.get('cache-control')).toBe('no-store');
  for (const route of ['auto', 'wnam', 'enam']) {
    await worker.fetch(request('/arena/route-probe?route='+route+'&colo=LAX&room=fake'), env);
    expect(rooms.at(-1).name).toBe('route-probe:v1:DFW:' + route);
    expect(rooms.at(-1).hint).toEqual(route === 'auto' ? undefined : {locationHint:route});
    expect(rooms.at(-1).url.searchParams.get('colo')).toBe('DFW');
    expect(rooms.at(-1).url.searchParams.has('room')).toBe(false);
  }
  expect((await worker.fetch(request('/arena/route-probe?route=abc'),env)).status).toBe(400);
  expect((await worker.fetch(request('/arena/route-probe?route=wnam', {colo:'FRA',continent:'EU'}),env)).status).toBe(404);
  expect((await worker.fetch(request('/arena/route-probe?route=wnam', {colo:'made-up',continent:'NA'}),env)).status).toBe(404);
  expect((await worker.fetch(request('/arena/route-probe?route=auto', undefined, {}),env)).status).toBe(426);
  expect(rooms).toHaveLength(3);
});

it('preserves private IDs and pins a newly assigned public room even if the next player prefers a different route', async () => {
  const {rooms, join} = fixture();
  await join({room:'ABCDE',roomPlacement:'enam'});
  await join({room:'ABCDE',roomPlacement:'wnam'});
  await join({room:'ABCDE'});
  expect(rooms.map(r=>r.name)).toEqual(Array(3).fill('code:v'+RULES_VERSION+':ABCDE'));
  expect(rooms.map(r=>r.hint)).toEqual([{locationHint:'enam'},{locationHint:'wnam'},undefined]);
  await join({roomPlacement:'wnam'});
  await join({roomPlacement:'enam'});
  const west = rooms.at(-1);
  expect(west.name).toBe(rooms.at(-2).name);
  expect(west.hint).toEqual({locationHint:'wnam'});
  await join({roomPlacement:'enam'});
  expect(rooms.at(-1).name).not.toBe(west.name);
  expect(rooms.at(-1).hint).toEqual({locationHint:'enam'});
  await join({room:'FGHJK',roomPlacement:'wnam'}, {colo:'FRA',continent:'EU'});
  expect(rooms.at(-1).hint).toBeUndefined();
});

it('prefers matching placement when multiple heartbeat-restored rooms have seats', () => {
  const rooms = {}, key = 'v43|1v1|aster|0';
  for (const suffix of ['west~wnam', 'default', 'east~enam']) reportRoom(rooms,key+'#'+suffix,1,1,{key,cap:2});
  expect(assignRoom(rooms,key,2,2,()=>'', 'enam')).toBe(key+'#east~enam');
  expect(assignRoom(rooms,key,2,3,()=>'', 'wnam')).toBe(key+'#west~wnam');
  expect(assignRoom(rooms,key,2,4,()=>'', 'wnam')).toBe(key+'#default');
});

function mockWorkerSockets() {
  class Socket extends EventTarget {
    sent = []; closed = false;
    accept() {}
    send(message) { this.sent.push(JSON.parse(message)); }
    close() { this.closed = true; }
    message(data) { this.dispatchEvent(Object.assign(new Event('message'), {data})); }
  }
  const sockets = [];
  vi.stubGlobal('WebSocketPair', class {
    constructor() { this[0] = new Socket(); this[1] = new Socket(); sockets.push(this[1]); }
  });
  const OriginalResponse = Response;
  vi.stubGlobal('Response', class extends OriginalResponse {
    constructor(body, options) { super(body, {...options, status: options.status === 101 ? 200 : options.status}); }
  });
  return sockets;
}

it('only a host opens a coded Worker room, one creator wins and the code expires after its last seat leaves', async () => {
  vi.useFakeTimers();
  const sockets = mockWorkerSockets();
  const room = new ArenaRoomDO({ blockConcurrencyWhile: run => run() }, {});
  const env = { ROOM: { idFromName: name => name, get: () => room } };
  const join = (roomIntent, map = 'aster', extras = {}) => worker.fetch(request('/arena?o=' + encodeURIComponent(JSON.stringify({
    room: 'ABCDE', rulesVersion: RULES_VERSION, roomIntent, layout: '1v1', team: 'auto', map, ...extras,
  }))), env);
  await join('join');
  expect(sockets.at(-1).sent).toEqual([{ t: 'error', d: ROOM_NOT_OPEN }]);
  expect(room.core).toBeNull();
  await join('create', 'sakura', { contentManifest: 'wrong' });
  expect(sockets.at(-1).sent[0].t).toBe('error');
  expect(room.core).toBeNull();
  await Promise.all([join('create', 'blackflag'), join('create', 'sakura')]);
  const [host, collision] = sockets.slice(-2);
  expect(host.sent[0]).toMatchObject({ t: 'welcome', d: { map: 'blackflag' } });
  expect(collision.sent).toEqual([{ t: 'error', d: ROOM_CODE_IN_USE }]);
  await join('join', 'sakura');
  const guest = sockets.at(-1);
  expect(guest.sent[0]).toMatchObject({ t: 'welcome', d: { map: 'blackflag' } });
  await join('join');
  expect(sockets.at(-1).sent).toEqual([{ t: 'error', d: 'Room is full' }]);
  host.dispatchEvent(new Event('close'));
  await join('create');
  expect(sockets.at(-1).sent[0].d).toBe(ROOM_CODE_IN_USE);
  guest.dispatchEvent(new Event('close'));
  await join('join');
  expect(sockets.at(-1).sent[0].d).toBe(ROOM_NOT_OPEN);
  await join(undefined);
  expect(sockets.at(-1).sent[0].t).toBe('welcome');
  sockets.at(-1).dispatchEvent(new Event('close'));
  expect(vi.getTimerCount()).toBe(0);
});

it('probe connections echo a capped number of valid tokens, expire promptly, and never start a match', async () => {
  vi.useFakeTimers();
  const sockets = mockWorkerSockets();
  const room = new ArenaRoomDO({},{}), req = request('/arena/route-probe?route=wnam&colo=DFW');
  await room.fetch(req);
  expect(sockets[0].sent).toEqual([{t:'ready',d:{route:'wnam',colo:'DFW'}}]);
  for (let token = 0; token < 17; token++) sockets[0].message(JSON.stringify({t:'ping',d:token}));
  expect(sockets[0].sent).toHaveLength(17);
  expect(sockets[0].sent.at(-1)).toEqual({t:'pong',d:15});
  expect(sockets[0].closed).toBe(true);
  await room.fetch(req);
  sockets[1].message(JSON.stringify({t:'ping',d:-1}));
  expect(sockets[1].closed).toBe(true);
  for (let i=0;i<64;i++) await room.fetch(req);
  expect((await room.fetch(req)).status).toBe(503);
  vi.advanceTimersByTime(8000);
  expect(sockets.every(ws=>ws.closed)).toBe(true);
  await room.fetch(req);
  sockets.at(-1).dispatchEvent(new Event('close'));
  expect(vi.getTimerCount()).toBe(0);
  expect(room.core).toBeNull();

  // Direct ingress echo works outside North America and does not need any Durable Object binding.
  await worker.fetch(request('/arena/edge-echo', {colo:'FRA',continent:'EU'}), {});
  const edge = sockets.at(-1);
  expect(edge.sent).toEqual([{t:'ready',d:{route:'edge',colo:'FRA'}}]);
  edge.message(JSON.stringify({t:'ping',d:42}));
  expect(edge.sent.at(-1)).toEqual({t:'pong',d:42});
  vi.advanceTimersByTime(8000);
  expect(edge.closed).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});
