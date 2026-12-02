// Two controlled clients in a dedicated private room, using the actual Arena transport and input path.
// node --import tsx tools/latency-probe.ts [ws-url] [layout] [--room ABCDE] [--seconds 15] [--require-fast]
import { parseArgs } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { TICK_HZ, type Team } from '../shared/content.ts';
import type { Snapshot } from '../shared/match.ts';
import { isWorkerUrl, LAYOUTS, newRoomCode, normalizeRoomCode, PUBLIC_SERVER, type JoinOptions } from '../shared/protocol.ts';
import type { Input } from '../shared/sim.ts';
import { joinOnline, type Session } from '../src/network/session.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { room: { type: 'string' }, seconds: { type: 'string', default: '15' }, 'require-fast': { type: 'boolean' } },
});
const [url = PUBLIC_SERVER, layoutName = '1v1'] = positionals;
const layout = LAYOUTS.find(value => value === layoutName);
const room = values.room === undefined ? newRoomCode() : normalizeRoomCode(values.room);
const seconds = Number(values.seconds);
if (!layout || !room || positionals.length > 2 || !Number.isFinite(seconds) || seconds < 2 || seconds > 300) {
  throw new Error('Usage: latency-probe.ts [ws-url] [1v1|1v2|2v2] [--room DEDICATED_CODE] [--seconds 2..300] [--require-fast]');
}

const round = (value: number) => Math.round(value * 10) / 10;
function distribution(samples: number[]) {
  if (!samples.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = (p: number) => round(sorted[Math.ceil(p * sorted.length) - 1]);
  return { n: sorted.length, p50: percentile(.50), p95: percentile(.95), max: round(sorted[sorted.length - 1]) };
}

// This measures the public Worker ingress over HTTP, including client and HTTP overhead.
async function measureEdge(worker: string) {
  const endpoint = new URL('/health', worker);
  endpoint.protocol = endpoint.protocol === 'wss:' ? 'https:' : 'http:';
  const measured: number[] = [], ingressColos = new Set<string>();
  for (let i = 0; i <= 6; i++) {
    try {
      const started = performance.now();
      const response = await fetch(endpoint, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(1200) });
      await response.arrayBuffer();
      if (!response.ok) break;
      if (i > 0) {
        measured.push(performance.now() - started);
        const colo = response.headers.get('cf-ray')?.match(/-([a-z0-9]{3})$/i)?.[1];
        if (colo) ingressColos.add(colo.toUpperCase());
      }
      // Exclude connection warmup and leave the pooled connection available for the next request.
      if (i < 6) await wait(25);
    } catch { break; }
  }
  return { httpRoundTripIncludingClientOverheadMs: distribution(measured), ingressColos: [...ingressColos] };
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
    snapshots: s.snapshots, snapshotsPerSec: duration > 0 ? round((s.snapshots - 1) / duration) : null,
    ticksPerSec: duration > 0 ? round((s.lastTick - s.firstTick) / duration) : null,
    meanSnapshotBytes: s.snapshots > 0 ? Math.round(s.bytes / s.snapshots) : null,
  };
}

function observe(session: Session) {
  const warmup = windowStats(), live = windowStats();
  let samples = warmup, sequence = 0, latest: Snapshot | undefined;
  const applied = new Map<number, number>(), snapshotAck = new Map<number, number>();
  let failure = '', fast = false, liveAt = 0;
  function acknowledge(pending: Map<number, number>, displacements: number[], lastSeq: number, now: number) {
    for (const [seq, sentAt] of pending) {
      if (seq > lastSeq) break;
      displacements.push(now - sentAt);
      pending.delete(seq);
    }
  }
  session.onClose = reason => { failure = reason; };
  session.onRoomRtt = ms => { fast = true; samples.rtt.push(ms); };
  session.onFeedback = feedback => {
    fast = true;
    samples.queueDepth.push(feedback.queuedInputs ?? 0);
    acknowledge(applied, samples.applied, feedback.seq, performance.now());
  };
  session.onSnapshot = snap => {
    const now = performance.now();
    latest = snap;
    if (snap.phase === 'live' && !liveAt) {
      liveAt = now; samples = live;
      // A round start can discard countdown inputs while advancing the acknowledged sequence.
      applied.clear(); snapshotAck.clear();
    }
    if (snap.phase === 'ended') failure = 'round ended during sampling';
    if (samples.snapshots === 0) { samples.firstAt = now; samples.firstTick = snap.tick; }
    else samples.gaps.push(now - samples.lastAt);
    samples.lastAt = now; samples.lastTick = snap.tick; samples.snapshots++;
    const me = snap.players.find(p => p.id === session.id);
    if (me) acknowledge(snapshotAck, samples.snapshotAck, me.lastSeq, now);
    samples.bytes += Buffer.byteLength(JSON.stringify({ t: 'snap', d: snap }));
  };
  return {
    session, warmup, live, get liveAt() { return liveAt; }, get failure() { return failure || session.closeReason; },
    get fast() { return fast; }, get latest() { return latest; },
    send(count: number) {
      const batch: Input[] = [];
      const now = performance.now();
      for (let i = 0; i < count; i++) {
        const seq = ++sequence;
        applied.set(seq, now); snapshotAck.set(seq, now); samples.inputs++;
        batch.push({ seq, mx: seq % 120 < 60 ? 1 : -1, mz: 0, yaw: 0, pitch: 0, buttons: 0, weapon: 0, view: latest?.tick ?? 0 });
      }
      session.send(batch);
    },
  };
}

const opts: JoinOptions = { layout, room, map: 'aster', team: 'A', name: 'Latency A', char: 0, bots: false, skins: [], loadout: ['lumen', 'corona', 'blade'], utility: 'smoke' };
const peers: ReturnType<typeof observe>[] = [];
const joinsMs: number[] = [];
try {
  for (const team of ['A', 'B'] as Team[]) {
    const started = performance.now();
    const session = await joinOnline(url, { ...opts, team, name: 'Latency ' + team });
    joinsMs.push(round(performance.now() - started));
    peers.push(observe(session));
  }
  const ids = new Set(peers.map(p => p.session.id));
  const stepMs = 1000 / TICK_HZ, start = performance.now();
  let nextTick = start;
  while (true) {
    const now = performance.now();
    for (const p of peers) {
      if (p.failure) throw new Error(p.failure);
      if (p.latest?.players.some(player => !ids.has(player.id))) throw new Error('Room already occupied; use a fresh private code.');
    }
    if (peers.every(p => p.liveAt > 0)) {
      if (now - Math.max(...peers.map(p => p.liveAt)) >= seconds * 1000) break;
    } else if (now - start > 15000) throw new Error('Both private clients did not enter the live phase.');
    if (now >= nextTick) {
      const due = Math.floor((now - nextTick) / stepMs) + 1;
      nextTick += due * stepMs;
      for (const p of peers) p.send(Math.min(4, due));
    }
    await wait(Math.max(1, nextTick - performance.now()));
  }
  // Count the last outstanding batches without inflating steady-state snapshot cadence with a long idle tail.
  await wait(250);
  for (const p of peers) if (p.failure) throw new Error(p.failure);
} finally {
  for (const p of peers) p.session.close();
}
console.log(JSON.stringify({
  url, layout, room, liveSeconds: seconds,
  edgeHealth: isWorkerUrl(url) ? await measureEdge(url) : undefined,
  seats: peers.map((p, i) => ({
    team: i === 0 ? 'A' : 'B', joinMs: joinsMs[i], fastFeedbackObserved: p.fast,
    warmup: summary(p.warmup), live: summary(p.live),
  })),
}, null, 2));
if (peers.some(p => !p.live.snapshotAck.length)) throw new Error('Missing authoritative input confirmation in live snapshots.');
if (values['require-fast'] && peers.some(p => !p.live.rtt.length || !p.live.applied.length)) {
  throw new Error('The connected room did not provide both a live pong and executed-input feedback to each seat.');
}
