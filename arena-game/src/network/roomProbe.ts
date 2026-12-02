import { TICK_HZ, type Team } from '../../shared/content.ts';
import type { Snapshot } from '../../shared/match.ts';
import { isWorkerUrl, newRoomCode, type JoinOptions } from '../../shared/protocol.ts';
import type { Input } from '../../shared/sim.ts';
import { joinOnline, type Session } from './session.ts';
import { measureEdgeEcho, inspectRoomRoutes, type RoomRouteResult } from './roomPlacement.ts';
import { InputQueuePacer } from './inputQueuePacer.ts';

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const encoder = new TextEncoder();
const round = (value: number) => Math.round(value * 10) / 10;
function distribution(samples: number[]) {
  if (!samples.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = (p: number) => round(sorted[Math.ceil(p * sorted.length) - 1]);
  return { n: sorted.length, p50: percentile(.50), p95: percentile(.95), max: round(sorted[sorted.length - 1]) };
}

// This measures the public Worker ingress over HTTP, including client and HTTP overhead.
async function measureEdge(worker: string, signal?: AbortSignal) {
  const endpoint = new URL('/health', worker);
  endpoint.protocol = endpoint.protocol === 'wss:' ? 'https:' : 'http:';
  const measured: number[] = [], ingressColos = new Set<string>();
  for (let i = 0; i <= 6; i++) {
    signal?.throwIfAborted();
    try {
      const started = performance.now();
      const response = await fetch(endpoint, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(1200) });
      await response.arrayBuffer();
      if (!response.ok) break;
      if (i > 0) {
        measured.push(performance.now() - started);
        const colo = response.headers.get('x-arena-colo') ?? response.headers.get('cf-ray')?.match(/-([a-z0-9]{3})$/i)?.[1];
        if (colo) ingressColos.add(colo.toUpperCase());
      }
      // Exclude connection warmup and leave the pooled connection available for the next request.
      if (i < 6) await wait(25);
    } catch { break; }
  }
  return { httpRoundTripIncludingClientOverheadMs: distribution(measured), ingressColos: [...ingressColos] };
}

function under30ms(samples: number[]) {
  return samples.length ? round(100 * samples.filter(ms => ms < 30).length / samples.length) : null;
}

function windowStats() {
  return {
    rtt: [] as number[], applied: [] as number[], snapshotAck: [] as number[], gaps: [] as number[],
    queueDepth: [] as number[],
    snapshots: 0, firstAt: 0, lastAt: 0, firstTick: 0, lastTick: 0, bytes: 0, inputs: 0,
  };
}
type Samples = ReturnType<typeof windowStats>;
function summary(s: Samples) {
  const duration = (s.lastAt - s.firstAt) / 1000;
  return {
    inputs: s.inputs, roomRttMs: distribution(s.rtt), inputAppliedMs: distribution(s.applied),
    inputSnapshotAckMs: distribution(s.snapshotAck), snapshotGapMs: distribution(s.gaps),
    serverQueueInputs: distribution(s.queueDepth),
    roomRttUnder30Pct: under30ms(s.rtt), inputAppliedUnder30Pct: under30ms(s.applied),
    snapshots: s.snapshots, snapshotsPerSec: duration > 0 ? round((s.snapshots - 1) / duration) : null,
    ticksPerSec: duration > 0 ? round((s.lastTick - s.firstTick) / duration) : null,
    meanSnapshotBytes: s.snapshots > 0 ? Math.round(s.bytes / s.snapshots) : null,
  };
}

function observe(session: Session) {
  const warmup = windowStats(), live = windowStats();
  const pacer = new InputQueuePacer();
  let elapsedBudget = 0, hasQueueDepth = session.hasInputQueueDepth === true;
  let samples = warmup, sequence = 0, latest: Snapshot | undefined;
  const applied = new Map<number, number>(), snapshotAck = new Map<number, number>();
  let failure = '', fast = false, liveAt = 0;
  function acknowledge(pending: Map<number, number>, delays: number[], lastSeq: number, now: number) {
    for (const [seq, sentAt] of pending) {
      if (seq > lastSeq) break;
      delays.push(now - sentAt);
      pending.delete(seq);
    }
  }
  session.onClose = reason => { failure = reason; };
  session.onRoomRtt = ms => { fast = true; samples.rtt.push(ms); };
  session.onFeedback = feedback => {
    fast = true;
    const now = performance.now();
    hasQueueDepth ||= session.hasInputQueueDepth === true || typeof feedback.queuedInputs === 'number';
    if (hasQueueDepth) samples.queueDepth.push(feedback.queuedInputs ?? 0);
    pacer.observe(feedback, now, hasQueueDepth);
    acknowledge(applied, samples.applied, feedback.seq, now);
  };
  session.onSnapshot = snap => {
    const now = performance.now();
    latest = snap;
    if (snap.phase === 'live' && !liveAt) {
      liveAt = now; samples = live;
      // A round start can discard countdown inputs while advancing the acknowledged sequence.
      applied.clear(); snapshotAck.clear(); pacer.reset(); elapsedBudget = 0;
    }
    if (snap.phase === 'ended') failure = 'round ended during sampling';
    if (samples.snapshots === 0) { samples.firstAt = now; samples.firstTick = snap.tick; }
    else samples.gaps.push(now - samples.lastAt);
    samples.lastAt = now; samples.lastTick = snap.tick; samples.snapshots++;
    const me = snap.players.find(p => p.id === session.id);
    if (me) acknowledge(snapshotAck, samples.snapshotAck, me.lastSeq, now);
    samples.bytes += encoder.encode(JSON.stringify({ t: 'snap', d: snap })).length;
  };
  return {
    session, warmup, live, get liveAt() { return liveAt; }, get failure() { return failure || session.closeReason; },
    get fast() { return fast; }, get latest() { return latest; },
    advance(elapsedSeconds: number, now: number) {
      elapsedBudget = Math.min(4 / TICK_HZ, elapsedBudget + pacer.scaleElapsed(elapsedSeconds, now));
      const count = Math.floor(elapsedBudget * TICK_HZ);
      elapsedBudget -= count / TICK_HZ;
      const batch: Input[] = [];
      for (let i = 0; i < count; i++) {
        const seq = ++sequence;
        applied.set(seq, now); snapshotAck.set(seq, now); samples.inputs++;
        batch.push({ seq, mx: seq % 120 < 60 ? 1 : -1, mz: 0, yaw: 0, pitch: 0, buttons: 0, weapon: 0, view: latest?.tick ?? 0 });
      }
      if (batch.length) session.send(batch);
      return (1 / TICK_HZ - elapsedBudget) * 1000;
    },
  };
}

// A browser can leave or cancel the test while the transport is still handshaking.
function joinProbeSeat(url: string, opts: JoinOptions, signal?: AbortSignal): Promise<Session> {
  signal?.throwIfAborted();
  const joining = joinOnline(url, opts);
  if (!signal) return joining;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    joining.then(session => {
      signal.removeEventListener('abort', abort);
      if (signal.aborted) session.close();
      else resolve(session);
    }, error => {
      signal.removeEventListener('abort', abort);
      reject(error);
    });
  });
}

export function guestInviteUrl(room: string, pageUrl = 'https://parhelion-game.pages.dev/arena/net-test/') {
  const page = new URL(pageUrl);
  // Only the hosted Pages build and its deployment previews are guaranteed reachable from a second subnet.
  const hosted = page.protocol === 'https:' && (page.hostname === 'parhelion-game.pages.dev' || page.hostname.endsWith('.parhelion-game.pages.dev'));
  const invite = new URL(hosted ? page.href : 'https://parhelion-game.pages.dev/arena/net-test/');
  invite.search = ''; invite.hash = ''; invite.searchParams.set('room', room);
  return invite.href;
}

export type ProbeSeat = 'both' | Team;
export type ProbePlacement = 'recommended' | RoomRouteResult['placement'];
export type ProbeStage = 'routes' | 'connecting' | 'waiting' | 'warmup' | 'live' | 'edge-ws' | 'edge';
export interface ProbeOptions {
  url: string;
  room?: string;
  seat?: ProbeSeat;
  onSeated?: (room: string) => void;
  layout?: JoinOptions['layout'];
  seconds?: number;
  placement?: ProbePlacement;
  signal?: AbortSignal;
  onProgress?: (stage: ProbeStage, elapsedSeconds: number) => void;
}

export async function runRoomProbe(options: ProbeOptions) {
  const { url, layout = '1v1', seconds = 30, seat = 'both', placement = 'recommended', signal, onProgress, onSeated } = options;
  if (seat !== 'both' && layout !== '1v1') throw new Error('A two-device test requires a private 1v1 room.');
  if (seat === 'B' && !options.room) throw new Error('Joining seat B requires the host’s private room code.');
  const room = options.room ?? newRoomCode();
  signal?.throwIfAborted();
  const worker = isWorkerUrl(url);
  let routeCheck: Awaited<ReturnType<typeof inspectRoomRoutes>> | undefined;
  if (worker && seat !== 'B' && placement === 'recommended') {
    onProgress?.('routes', 0);
    routeCheck = await inspectRoomRoutes(url, signal);
    signal?.throwIfAborted();
  }
  const routeComparison = routeCheck?.selection;
  const requestedPlacement = placement === 'recommended' ? routeComparison?.placement ?? 'auto' : placement;
  const opts: JoinOptions = { layout, room, ...(worker && seat !== 'B' ? { roomPlacement: requestedPlacement } : {}), map: 'aster', team: 'A', name: 'Latency A', char: 0, bots: false, skins: [], loadout: ['lumen', 'corona', 'blade'], utility: 'smoke' };
  const peers: ReturnType<typeof observe>[] = [];
  const joinsMs: number[] = [];
  const teams: Team[] = seat === 'both' ? ['A', 'B'] : [seat];
  const oppositeIds = new Map<string, string>();
  const closeSeats = () => { for (const p of peers) p.session.close(); };
  signal?.throwIfAborted();
  signal?.addEventListener('abort', closeSeats, { once: true });
  try {
    onProgress?.('connecting', 0);
    for (const team of teams) {
      const started = performance.now();
      const session = await joinProbeSeat(url, { ...opts, team, name: 'Latency ' + team }, signal);
      joinsMs.push(round(performance.now() - started));
      peers.push(observe(session));
      signal?.throwIfAborted();
    }
    const ids = new Set(peers.map(p => p.session.id));
    onSeated?.(room);
    const stepMs = 1000 / TICK_HZ, start = performance.now();
    let waitStage: ProbeStage = seat === 'both' ? 'warmup' : 'waiting';
    onProgress?.(waitStage, 0);
    let previous = start - stepMs, displayed = -1;
    while (true) {
      signal?.throwIfAborted();
      const now = performance.now();
      for (const p of peers) {
        if (p.failure) throw new Error(p.failure);
        const snap = p.latest;
        if (!snap) continue;
        if (seat === 'both' && snap.players.some(player => !ids.has(player.id))) {
          throw new Error('Room already occupied; use a fresh private code.');
        }
        const me = snap.players.find(player => player.id === p.session.id);
        const other = me && snap.players.find(player => player.id !== me.id && player.team !== me.team && !player.bot);
        if (seat !== 'both' && (snap.players.some(player => player.bot) || (me && me.team !== seat) ||
          (other && other.name !== 'Latency ' + other.team))) throw new Error('Use a dedicated private room with one diagnostic client on each team.');
        if (other && snap.phase === 'live') {
          const locked = oppositeIds.get(p.session.id);
          if (locked && locked !== other.id) throw new Error('The other seat changed during the live measurement.');
          oppositeIds.set(p.session.id, other.id);
        }
        if (oppositeIds.has(p.session.id) && (!other || snap.phase !== 'live')) {
          throw new Error('The other seat left before the live measurement finished.');
        }
      }
      if (peers.every(p => p.liveAt > 0 && oppositeIds.has(p.session.id))) {
        const elapsed = (now - Math.max(...peers.map(p => p.liveAt))) / 1000;
        const wholeSeconds = Math.floor(elapsed);
        if (wholeSeconds !== displayed) { displayed = wholeSeconds; onProgress?.('live', wholeSeconds); }
        if (elapsed >= seconds) break;
      } else {
        const partnered = peers.every(p => (p.latest?.players.length ?? 0) >= 2);
        const stage = seat === 'both' || partnered ? 'warmup' : 'waiting';
        if (waitStage !== stage) { waitStage = stage; onProgress?.(stage, 0); }
        if (now - start > (seat === 'both' ? 15000 : 180000)) throw new Error('Timed out waiting for both private seats to enter the live phase.');
        if (seat !== 'both' && !partnered) {
          previous = now;
          await wait(80);
          continue;
        }
      }
      const elapsedSeconds = (now - previous) / 1000;
      previous = now;
      const next = Math.min(...peers.map(peer => peer.advance(elapsedSeconds, now)));
      await wait(Math.max(1, now + next - performance.now()));
    }
    // Count the last outstanding batches without inflating steady-state snapshot cadence with a long idle tail.
    await wait(250);
    for (const p of peers) if (p.failure) throw new Error(p.failure);
    if (seat !== 'both') {
      // Allow the other device to finish its return path without extending this seat's sample window.
      for (const { session } of peers) {
        session.onSnapshot = () => {}; session.onFeedback = undefined; session.onRoomRtt = undefined;
      }
      await wait(1800);
    }
  } finally {
    signal?.removeEventListener('abort', closeSeats);
    closeSeats();
  }
  signal?.throwIfAborted();
  let edgeWebSocket;
  if (worker) {
    onProgress?.('edge-ws', seconds);
    const echo = await measureEdgeEcho(url, signal);
    signal?.throwIfAborted();
    if (echo?.samples.length) {
      edgeWebSocket = { ingress: echo.ingress, roundTripMs: distribution(echo.samples), under30Pct: under30ms(echo.samples) };
    }
  }
  onProgress?.('edge', seconds);
  const edgeHealth = isWorkerUrl(url) ? await measureEdge(url, signal) : undefined;
  signal?.throwIfAborted();
  return {
    url, layout, room, seatMode: seat, liveSeconds: seconds,
    requestedPlacement: worker && seat !== 'B' ? requestedPlacement : undefined, routeComparison: routeComparison ?? undefined,
    routeCheck: routeCheck ? { health: routeCheck.health, candidates: routeCheck.candidates, outcome: routeCheck.outcome } : undefined,
    edgeWebSocket, edgeHealth,
    seats: peers.map((p, i) => ({
      team: teams[i], sessionId: p.session.id, remoteSessionId: oppositeIds.get(p.session.id),
      joinMs: joinsMs[i], fastFeedbackObserved: p.fast,
      rawLiveMs: seat === 'both' ? undefined : { roomRtt: p.live.rtt, inputApplied: p.live.applied },
      warmup: summary(p.warmup), live: summary(p.live),
    })),
  };
}

export type ProbeReport = Awaited<ReturnType<typeof runRoomProbe>>;
