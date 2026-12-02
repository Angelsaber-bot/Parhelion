import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { inspectRoomRoutes, LobbyRoomPlacement, measureEdgeEcho, measureRoomRoutes } from '../src/network/roomPlacement.ts';
import { PUBLIC_SERVER } from '../shared/protocol.ts';

type Route = 'auto' | 'wnam' | 'enam' | 'edge';
let continent: string, ingress: string, socketIngress: Partial<Record<Route, string>>;
let delays: Record<Route, number[]>;
let opened: Route[], closed: number;
class ReferenceRoom {
  onmessage?: (event: { data: string }) => void;
  onclose?: () => void;
  onerror?: () => void;
  timer: ReturnType<typeof setTimeout>;
  route: Route;
  constructor(url: URL) {
    expect(['/arena/route-probe', '/arena/edge-echo']).toContain(url.pathname);
    this.route = url.pathname === '/arena/edge-echo' ? 'edge' : url.searchParams.get('route') as Route;
    opened.push(this.route);
    this.timer = setTimeout(() => this.deliver({ t: 'ready', d: { route: this.route, colo: socketIngress[this.route] ?? ingress } }), 70);
  }
  deliver(msg: unknown) { this.onmessage?.({ data: JSON.stringify(msg) }); }
  send(text: string) {
    const { t, d } = JSON.parse(text); expect(t).toBe('ping');
    const ms = delays[this.route][d - 1];
    if (ms !== undefined) this.timer = setTimeout(() => this.deliver({ t: 'pong', d }), ms);
  }
  close() { clearTimeout(this.timer); closed++; }
}
beforeEach(() => {
  vi.useFakeTimers();
  opened = []; closed = 0; continent = 'NA'; ingress = 'DFW'; socketIngress = {};
  delays = { edge: [200, ...Array(12).fill(15)], auto: [100, 46, 46, 46, 46, 46], wnam: [220, 20, 20, 20, 90, 20], enam: [30, 58, 58, 58, 58, 58] };
  vi.stubGlobal('WebSocket', ReferenceRoom);
  vi.stubGlobal('fetch', vi.fn(async (url: URL) => {
    expect(url.href).toBe('https://parhelion-arena.lejiazhang-us.workers.dev/health');
    return new Response('OK', { headers: { 'X-Arena-Colo': ingress, 'X-Arena-Continent': continent } });
  }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

async function finish<T>(promise: Promise<T>, ms = 2300) {
  await vi.advanceTimersByTimeAsync(ms);
  return promise;
}

it('selects the median steady-state route, discarding setup, first echo and a single jitter spike', async () => {
  const routes = await finish(measureRoomRoutes(PUBLIC_SERVER));
  expect(routes).toMatchObject({ ingress: 'DFW', placement: 'wnam', medianMs: { auto: 46, wnam: 20, enam: 58 } });
  expect(opened).toEqual(['auto', 'wnam', 'enam']); expect(closed).toBe(3);
});

it('keeps default placement for marginal wins and never compares samples from different ingress points', async () => {
  delays.wnam = Array(6).fill(43);
  expect((await finish(measureRoomRoutes(PUBLIC_SERVER)))?.placement).toBe('auto');
  delays.wnam = Array(6).fill(5); socketIngress.wnam = 'SJC';
  const route = await finish(measureRoomRoutes(PUBLIC_SERVER));
  expect(route?.placement).toBe('auto'); expect(route?.medianMs.wnam).toBeUndefined();
});

it('uses the default WebSocket ingress when HTTP took another path and records excluded candidates', async () => {
  ingress = 'ATL';
  socketIngress = { auto: 'MIA', wnam: 'MIA', enam: 'DFW' };
  const check = await finish(inspectRoomRoutes(PUBLIC_SERVER));
  expect(check.health.ingress).toBe('ATL');
  expect(check.selection).toMatchObject({ ingress: 'MIA', placement: 'wnam', medianMs: { auto: 46, wnam: 20 } });
  expect(check.selection?.medianMs.enam).toBeUndefined();
  expect(check.candidates.enam).toMatchObject({ outcome: 'complete', ingress: 'DFW', n: 5, medianMs: 58 });
  expect(check.outcome).toBe('compared');
});

it('recovers with websocket eligibility when HTTP routing headers are hidden', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('OK')));
  const check = await finish(inspectRoomRoutes(PUBLIC_SERVER));
  expect(check.health).toMatchObject({ status: 200, ingress: undefined, continent: undefined });
  expect(check.selection?.placement).toBe('wnam');
});

it('gives a manual test longer to collect samples and explains a timed-out default path', async () => {
  delays.auto = Array(6).fill(650);
  expect(await finish(measureRoomRoutes(PUBLIC_SERVER), 2200)).toBeNull();
  const measured = await finish(inspectRoomRoutes(PUBLIC_SERVER), 5000);
  expect(measured.candidates.auto).toMatchObject({ outcome: 'complete', n: 5, medianMs: 650 });
  delays.auto = [];
  const unavailable = await finish(inspectRoomRoutes(PUBLIC_SERVER), 7100);
  expect(unavailable.outcome).toBe('default-unavailable');
  expect(unavailable.candidates.auto).toMatchObject({ outcome: 'timeout', n: 0, ingress: 'DFW' });
  expect(unavailable.candidates.wnam?.medianMs).toBe(20);
});

it('uses no candidate sockets outside North America or for LAN Colyseus, and bounds unresponsive routes', async () => {
  continent = 'AS'; expect(await measureRoomRoutes(PUBLIC_SERVER)).toBeNull();
  expect(await measureRoomRoutes('ws://127.0.0.1:2567')).toBeNull(); expect(opened).toHaveLength(0);
  continent = 'NA'; delays.auto = []; delays.wnam = [];
  expect(await finish(measureRoomRoutes(PUBLIC_SERVER), 2200)).toBeNull(); expect(closed).toBe(3);
});

it('joins without waiting, verifies ingress before cache reuse and forgets a stale or changed network', async () => {
  const lobby = new LobbyRoomPlacement();
  const warm = lobby.warm(PUBLIC_SERVER);
  expect(lobby.current(PUBLIC_SERVER)).toBeUndefined();
  await finish(warm); expect(lobby.current(PUBLIC_SERVER)?.placement).toBe('wnam');
  expect(lobby.current('wss://some-other.example/arena')).toBeUndefined();
  await finish(lobby.warm(PUBLIC_SERVER)); expect(opened).toHaveLength(3);
  ingress = 'ORD'; await finish(lobby.warm(PUBLIC_SERVER)); expect(opened).toHaveLength(6);
  lobby.networkChanged(); expect(lobby.current(PUBLIC_SERVER)).toBeUndefined();
  await finish(lobby.warm(PUBLIC_SERVER)); expect(opened).toHaveLength(9);
  await vi.advanceTimersByTimeAsync(180_001); expect(lobby.current(PUBLIC_SERVER)).toBeUndefined();
  await finish(lobby.warm(PUBLIC_SERVER)); expect(opened).toHaveLength(12);
});

it('discards cancelled measurements after changing mode or network', async () => {
  const lobby = new LobbyRoomPlacement();
  const warm = lobby.warm(PUBLIC_SERVER); await vi.advanceTimersByTimeAsync(120);
  lobby.stop(); await finish(warm);
  expect(closed).toBe(3); expect(lobby.current(PUBLIC_SERVER)).toBeUndefined();
});

it('measures the edge independently of HTTP and the region-eligible room candidates', async () => {
  continent = 'AS'; ingress = 'NRT';
  const result = await finish(measureEdgeEcho(PUBLIC_SERVER));
  expect(result).toEqual({ ingress: 'NRT', samples: Array(12).fill(15) });
  expect(fetch).not.toHaveBeenCalled(); expect(opened).toEqual(['edge']); expect(closed).toBe(1);
});
