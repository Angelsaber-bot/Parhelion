// Compare the paths a shipped policy actually walks, holding the kit, match and seat RNG fixed.
// node --import tsx scripts/arena-rl/opening-path-audit.ts policy.json [--runs 4] [--seed 5000] [--details pairs.json]
// stdout: JSON counts, grouped by map/side and time. Diagnostic only. No training, release or gate changes.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { MAPS, getMap } from '../../shared/maps/arenaMap.ts';
import { enemyFront, teamOpeningLane } from '../../shared/ai/botObservation.ts';
import { navFor } from '../../shared/ai/botLocomotion.ts';
import { TICK_HZ, type Team } from '../../shared/content.ts';
import { humanObservation } from '../../shared/combat/humanCombat.ts';
import { opponentWithLaneRandom } from '../../shared/ai/learnedOpponent.ts';
import { lineOfSight, type ArenaMap } from '../../shared/physics/map.ts';
import type { Controller } from '../../shared/match.ts';
import { parseNeuralPolicy, type NeuralPolicyModel } from '../../shared/ai/neuralPolicy.ts';
import { createMatch } from './env.ts';

const TIMES = [8, 16, 24];
const DRAWS = [.12, .50, .88]; // Covers all distinct choices from a spawn with 1–3 lanes; these are strata, not probabilities.
const PAIRS = [[0, 1], [0, 2], [1, 2]];
type Position = { x: number; y: number; z: number; t: number };
type Sample = Position & { front: number };
type Track = { lane: number | null; firstView: number | null; points: Sample[] };
const distance = (a: Position, b: Position) => Math.hypot(a.x - b.x, a.z - b.z);
const round = (x: number) => Math.round(x * 1000) / 1000;
const still: Controller = { think(match, id) {
  const p = match.player(id)!;
  return { seq: 0, view: match.tick, yaw: p.yaw, pitch: p.pitch, mx: 0, mz: 0, buttons: 0, weapon: p.weaponSlot };
} };

function trace(model: NeuralPolicyModel, map: string, team: Team, seed: number, draw: number): Track {
  let draws = 0;
  const { match, ids } = createMatch({ map, layout: '1v1', team, seconds: values.respawn ? 30 : 24, clockStart: 18000, seed,
    opponent: { kind: 'scripted', skill: 'normal' }, opponentName: 'still' },
  (_id, side) => side === team ? opponentWithLaneRandom(model, () => values.respawn && draws++ === 0 ? DRAWS[0] : draw) : still);
  const me = ids[team][0], other = ids[team === 'A' ? 'B' : 'A'][0];
  const nav = navFor(match), field = enemyFront(match.map, team);
  if (values.respawn) {
    // Give every run the same first approach and vary only the draw after an actual engine respawn.
    for (let i = 0; i < 12; i++) { match.step(); match.snapshot(); }
    match.respawnNow(me);
  }
  const life = match.player(me)!.lifeId;
  const points: Sample[] = [];
  let firstView: number | null = null;
  for (let tick = 0; tick <= 24 * TICK_HZ && match.phase === 'live'; tick++) {
    if (tick > 0) { match.step(); match.snapshot(); }
    const p = match.player(me)!;
    if (!p.alive || p.lifeId !== life) break;
    if (tick % (TICK_HZ / 10) !== 0) continue;
    const t = tick / TICK_HZ, node = nav.nearest(p.x, p.y, p.z);
    points.push({ t, x: p.x, y: p.y, z: p.z, front: node ? field[node.id] : Infinity });
    const rival = match.player(other)!;
    if (firstView === null && rival.alive && humanObservation(match.map, p, [
      { team: rival.team, crouched: rival.crouched, feet: [rival.x, rival.y, rival.z] }],
    (a, b) => match.heroes.visible(a, b), [0, 0], undefined, undefined,
    (a, b) => match.heroes.visible(a, b, true))[0] >= 1) firstView = t;
  }
  return { lane: values.respawn ? null : teamOpeningLane(match, team) ?? null, firstView, points };
}

// Compare the first crossing of each whole metre toward the opponent's spawn on the shortest walkable field.
// Equal progress removes a simple speed difference. A missing nav sample cannot create crossings.
function crossings(points: Sample[]): Position[] {
  const out: Position[] = [];
  const initial = points[0]?.front;
  if (!Number.isFinite(initial)) return out;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (!Number.isFinite(a.front) || !Number.isFinite(b.front) || b.front >= a.front) continue;
    for (let metre = out.length + 1; initial - b.front >= metre; metre++) {
      const ratio = (a.front - (initial - metre)) / (a.front - b.front);
      if (ratio < 0) return out; // crossed during an unmeasurable segment
      out.push({ x: a.x + ratio * (b.x - a.x), y: a.y + ratio * (b.y - a.y),
        z: a.z + ratio * (b.z - a.z), t: a.t + ratio * (b.t - a.t) });
    }
  }
  return out;
}

function stalled(points: Sample[], t: number): boolean {
  const window = points.filter(p => p.t >= t - 4);
  const span = (axis: 'x' | 'z') => Math.max(...window.map(p => p[axis])) - Math.min(...window.map(p => p[axis]));
  return Math.hypot(span('x'), span('z')) < 1.5;
}

// Discrete Frechet reachability at 5 Hz: can the entire first track be matched in order to a prefix
// of the second track while staying within two metres? Allows the two bots to walk at different speeds.
function followsPrefix(first: Sample[], second: Sample[]): boolean {
  const a = first.filter((_, i) => i % 2 === 0), b = second.filter((_, i) => i % 2 === 0);
  let previous = new Uint8Array(b.length);
  for (let i = 0; i < a.length; i++) {
    const next = new Uint8Array(b.length);
    for (let j = 0; j < b.length; j++) {
      const reachable = (i === 0 && j === 0) || previous[j] || (j > 0 && (previous[j - 1] || next[j - 1]));
      if (reachable && distance(a[i], b[j]) <= 2) next[j] = 1;
    }
    if (!next.includes(1)) return false;
    previous = next;
  }
  return previous.includes(1);
}

function compare(a: Track, b: Track, t: number, map: ArenaMap) {
  const first = a.points.filter(p => p.t <= t), second = b.points.filter(p => p.t <= t);
  const endA = first.at(-1), endB = second.at(-1);
  if (endA?.t !== t || endB?.t !== t) return null;
  const frontA = crossings(first), frontB = crossings(second);
  let separated = 0, blocked = 0, spread = false;
  let fork: { forwardMetres: number; atSeconds: number; beforeFirstClearView: boolean } | null = null;
  for (let i = 0; i < Math.min(frontA.length, frontB.length); i++) {
    const x = frontA[i], y = frontB[i], apart = distance(x, y) >= 4;
    separated = apart ? separated + 1 : 0;
    const barrier = apart && !lineOfSight(map, [x.x, x.y + .8, x.z], [y.x, y.y + .8, y.z]);
    blocked = barrier ? blocked + 1 : 0;
    if (separated >= 3) spread = true;
    // Three consecutive progress slices on opposite sides of solid cover, 4+ metres apart.
    if (blocked >= 3 && !fork) fork = { forwardMetres: i - 1, atSeconds: round(Math.max(x.t, y.t)),
      beforeFirstClearView: x.t < (a.firstView ?? Infinity) && y.t < (b.firstView ?? Infinity) };
  }
  const gap = distance(endA, endB);
  return { gap: round(gap), fork, spreadWithoutBarrier: spread && !fork,
    samePathDifferentPace: gap >= 4 && !spread && (followsPrefix(first, second) || followsPrefix(second, first)),
    closeAgainAfterFork: !!fork && gap <= 2.5 };
}

function empty() {
  return { fixtures: 0, survivingPairs: 0, forkPairs: 0, beforeSightPairs: 0, convergedPairs: 0,
    spreadOnlyPairs: 0, paceOnlyPairs: 0, survivingRuns: 0, stalledRuns: 0, fixturesWithFork: 0, fixturesWithPreSightFork: 0 };
}
const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  respawn: { type: 'boolean', default: false }, runs: { type: 'string', default: '4' }, seed: { type: 'string', default: '5000' }, details: { type: 'string' } } });
if (positionals.length !== 1) throw Error('Expected one policy JSON path.');
const runs = Number(values.runs), seed = Number(values.seed);
if (!Number.isSafeInteger(runs) || runs < 1 || !Number.isSafeInteger(seed)) throw Error('Expected positive runs and an integer seed.');
const bytes = readFileSync(positionals[0]), model = parseNeuralPolicy(JSON.parse(bytes.toString()));
if (!model || model.version !== 5) throw Error('Expected a v5 policy.');
const digest = createHash('sha256').update(bytes).digest('hex');
const byMap: Record<string, Record<string, Record<number, ReturnType<typeof empty>>>> = {};
const counts = () => Object.fromEntries(TIMES.map(t => [t, empty()]));
const totals = counts();
const details = [];
for (const { id: map } of MAPS) {
  byMap[map] = {};
  for (const team of ['A', 'B'] as const) {
    const side = byMap[map][team] = counts();
    for (let k = 0; k < runs; k++) {
      const matchSeed = seed + k * 7919 + (team === 'A' ? 0 : 104729);
      const tracks = DRAWS.map(draw => trace(model, map, team, matchSeed, draw));
      for (const t of TIMES) {
        const pairs = PAIRS.map(([i, j]) => compare(tracks[i], tracks[j], t, getMap(map)));
        const alive = tracks.map(s => s.points.filter(p => p.t <= t)).filter(ps => ps.at(-1)?.t === t);
        for (const count of [side[t], totals[t]]) {
          count.fixtures++;
          count.survivingRuns += alive.length;
          count.stalledRuns += alive.filter(ps => stalled(ps, t)).length;
          count.fixturesWithFork += Number(pairs.some(p => p?.fork));
          count.fixturesWithPreSightFork += Number(pairs.some(p => p?.fork?.beforeFirstClearView));
          for (const p of pairs) if (p) {
            count.survivingPairs++;
            count.forkPairs += Number(!!p.fork);
            count.beforeSightPairs += Number(!!p.fork?.beforeFirstClearView);
            count.convergedPairs += Number(p.closeAgainAfterFork);
            count.spreadOnlyPairs += Number(p.spreadWithoutBarrier);
            count.paceOnlyPairs += Number(p.samePathDifferentPace);
          }
        }
        if (values.details) details.push({ map, team, matchSeed, t, lanes: tracks.map(s => s.lane), firstViews: tracks.map(s => s.firstView), pairs });
      }
    }
  }
}
const settings = { ...(values.respawn ? { respawn: true } : {}), release: model.release, digest, seed, runsPerMapSide: runs, times: TIMES, draws: DRAWS, comparedDrawIndices: PAIRS };
if (values.details) writeFileSync(values.details, JSON.stringify({ ...settings, details }) + '\n');
console.log(JSON.stringify({ ...settings, totals, byMap }));
