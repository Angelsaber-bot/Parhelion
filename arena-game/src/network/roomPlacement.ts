import { isWorkerUrl } from '../../shared/protocol.ts';

const routes = ['auto', 'wnam', 'enam'] as const;
type Route = typeof routes[number];
export const ROOM_ROUTE_CACHE_MS = 180_000;
export interface RoomRouteResult {
  ingress: string;
  placement: Route;
  medianMs: Partial<Record<Route, number>>;
  measuredAt: number;
}

function workerOrigin(server: string): string | null {
  if (!isWorkerUrl(server)) return null;
  try { return new URL(server).origin; } catch { return null; }
}

interface EchoSamples { ingress: string; samples: number[] }
type EchoOutcome = 'complete' | 'timeout' | 'socket-error' | 'closed' | 'invalid-response';
interface EchoAttempt extends EchoSamples { outcome: EchoOutcome }
type ProbeDetails = { outcome: EchoOutcome; ingress?: string; n: number; medianMs?: number };
interface RouteInspection {
  health: { status?: number; ingress?: string; continent?: string };
  candidates: Partial<Record<Route, ProbeDetails>>;
  outcome: 'unavailable' | 'outside-region' | 'default-unavailable' | 'no-comparable-region' | 'compared';
  selection: RoomRouteResult | null;
}

/** Upgrades, the readiness message and the first echo are warmup. Subsequent pings never overlap. */
function sampleEcho(origin: string, route: Route | 'edge', signal: AbortSignal): Promise<EchoAttempt> {
  const path = route === 'edge' ? '/arena/edge-echo' : `/arena/route-probe?route=${route}`;
  const wanted = route === 'edge' ? 12 : 5;
  const samples: number[] = [];
  return new Promise(resolve => {
    if (signal.aborted) { resolve({ ingress: '', samples, outcome: 'timeout' }); return; }
    let socket: WebSocket;
    try { socket = new WebSocket(new URL(path, origin)); }
    catch { resolve({ ingress: '', samples, outcome: 'socket-error' }); return; }
    let token = 0, sentAt = 0, done = false, ingress = '';
    const abort = () => finish('timeout');
    const finish = (outcome: EchoOutcome) => {
      if (done) return;
      done = true;
      signal.removeEventListener('abort', abort);
      socket.onmessage = socket.onerror = socket.onclose = null;
      socket.close();
      resolve({ ingress, samples, outcome });
    };
    const ping = () => {
      sentAt = performance.now();
      try { socket.send(JSON.stringify({ t: 'ping', d: ++token })); } catch { finish('socket-error'); }
    };
    signal.addEventListener('abort', abort, { once: true });
    socket.onerror = () => finish('socket-error');
    socket.onclose = () => finish('closed');
    socket.onmessage = event => {
      let msg;
      try { msg = JSON.parse(String(event.data)); } catch { finish('invalid-response'); return; }
      if (msg?.t === 'ready' && token === 0) {
        if (msg.d?.route !== route || !/^[A-Z]{3}$/.test(msg.d?.colo ?? '')) { finish('invalid-response'); return; }
        ingress = msg.d.colo;
        ping();
      } else if (msg?.t === 'pong' && token > 0 && msg.d === token) {
        if (token > 1) samples.push(performance.now() - sentAt);
        if (samples.length === wanted) finish('complete'); else ping();
      }
    };
  });
}

async function withinBudget<T>(ms: number, signal: AbortSignal | undefined,
  run: (active: AbortSignal) => Promise<T | null>): Promise<T | null> {
  if (signal?.aborted) return null;
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timeout = setTimeout(abort, ms);
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const result = await run(controller.signal);
    return signal?.aborted ? null : result;
  } catch { return null; }
  finally { clearTimeout(timeout); signal?.removeEventListener('abort', abort); abort(); }
}

/** RTT to the serving Worker at ingress. This path never touches a room Durable Object. */
export function measureEdgeEcho(server: string, signal?: AbortSignal): Promise<EchoSamples | null> {
  const origin = workerOrigin(server);
  if (!origin) return Promise.resolve(null);
  return withinBudget(6500, signal, async active => {
    const { ingress, samples } = await sampleEcho(origin, 'edge', active);
    return samples.length >= 3 ? { ingress, samples } : null;
  });
}

function median(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  return (sorted[Math.floor(sorted.length / 2)] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2;
}

function chooseRoute(median: RoomRouteResult['medianMs']): Route {
  if (median.auto === undefined) return 'auto';
  let best: Route = 'auto';
  for (const route of routes) {
    if ((median[route] ?? Infinity) < median[best]!) best = route;
  }
  // Small differences can reverse between the reference object and the newly placed room.
  return median.auto - median[best]! >= Math.max(5, median.auto * .15) ? best : 'auto';
}

async function compareRoomRoutes(server: string, signal: AbortSignal | undefined, diagnostic: boolean,
  cached?: (ingress: string) => RoomRouteResult | undefined): Promise<RouteInspection> {
  const report: RouteInspection = { health: {}, candidates: {}, outcome: 'unavailable', selection: null };
  const origin = workerOrigin(server);
  if (!origin) return report;
  await withinBudget(diagnostic ? 7000 : 2200, signal, async active => {
    const url = new URL('/health', origin);
    url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
    // An unavailable/CORS-hidden HTTP hint must not suppress a valid WebSocket route comparison.
    // The probe Worker independently enforces the eligible geography.
    const health = await withinBudget(diagnostic ? 1500 : 550, active, async httpSignal => {
      const response = await fetch(url, { cache: 'no-store', redirect: 'error', signal: httpSignal });
      report.health.status = response.status;
      if (!response.ok) return null;
      return response.headers;
    });
    const httpIngress = health?.get('X-Arena-Colo') ?? undefined;
    const continent = health?.get('X-Arena-Continent') ?? undefined;
    report.health = { ...report.health, ingress: httpIngress, continent };
    if (continent && continent !== 'NA') { report.outcome = 'outside-region'; return null; }
    const previous = httpIngress ? cached?.(httpIngress) : undefined;
    if (previous) { report.selection = previous; report.outcome = 'compared'; return previous; }
    await Promise.all(routes.map(async route => {
      const { outcome, ingress, samples } = await sampleEcho(origin, route, active);
      report.candidates[route] = {
        outcome, ingress: ingress || undefined, n: samples.length,
        medianMs: samples.length >= 3 ? median(samples) : undefined
      };
    }));
    const base = report.candidates.auto;
    if (!base?.ingress || base.medianMs === undefined) { report.outcome = 'default-unavailable'; return null; }
    // Only compare sockets with the default socket's actual ingress. HTTP and WebSocket
    // may use different ingress points even on the same device and network.
    const medianMs: RoomRouteResult['medianMs'] = {};
    for (const route of routes) {
      const probe = report.candidates[route];
      if (probe?.ingress === base.ingress && probe.medianMs !== undefined) medianMs[route] = probe.medianMs;
    }
    report.outcome = medianMs.enam !== undefined || medianMs.wnam !== undefined ? 'compared' : 'no-comparable-region';
    report.selection = { ingress: base.ingress, placement: chooseRoute(medianMs), medianMs, measuredAt: Date.now() };
    return report.selection;
  });
  if (signal?.aborted) report.selection = null;
  return report;
}

export async function measureRoomRoutes(server: string, signal?: AbortSignal,
  cached?: (ingress: string) => RoomRouteResult | undefined): Promise<RoomRouteResult | null> {
  return (await compareRoomRoutes(server, signal, false, cached)).selection;
}

/** A manually started network test can wait longer and explain incomplete or incomparable paths. */
export function inspectRoomRoutes(server: string, signal?: AbortSignal) {
  return compareRoomRoutes(server, signal, true);
}

/** A completed measurement can be used without holding up the room join. */
export class LobbyRoomPlacement {
  private cache?: { origin: string; result: RoomRouteResult };
  private verifiedOrigin: string | null = null;
  private controller?: AbortController;

  current(server: string): RoomRouteResult | undefined {
    const origin = workerOrigin(server);
    if (origin && this.verifiedOrigin === origin && this.cache?.origin === origin
      && Date.now() - this.cache.result.measuredAt < ROOM_ROUTE_CACHE_MS) return this.cache.result;
  }

  async warm(server: string) {
    this.stop();
    const origin = workerOrigin(server);
    if (!origin) return;
    const controller = new AbortController();
    this.controller = controller;
    const result = await measureRoomRoutes(server, controller.signal, ingress => {
      const cache = this.cache;
      return cache?.origin === origin &&
        cache.result.ingress === ingress &&
        Date.now() - cache.result.measuredAt < ROOM_ROUTE_CACHE_MS
        ? cache.result : undefined;
    });
    if (controller.signal.aborted || this.controller !== controller) return;
    this.controller = undefined;
    if (result) {
      this.cache = { origin, result };
      this.verifiedOrigin = origin;
    }
  }

  stop() {
    this.controller?.abort();
    this.controller = undefined;
    this.verifiedOrigin = null;
  }

  networkChanged() {
    this.stop();
    this.cache = undefined;
  }
}
