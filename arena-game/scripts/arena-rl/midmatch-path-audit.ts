// Paired mid-match visual replan audit. The shipped reference drives a real common approach.
// Only a later glimpse differs. Score blind locomotion after the rival returns to identical cover.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { MAPS } from '../../shared/maps/arenaMap.ts';
import { navFor } from '../../shared/ai/botLocomotion.ts';
import { neuralBotControl, greedyAction, playAction, seededRandom } from '../../shared/ai/botNeuralControl.ts';
import { TICK_HZ, type Team } from '../../shared/content.ts';
import { humanObservation } from '../../shared/combat/humanCombat.ts';
import { lineOfSight } from '../../shared/physics/map.ts';
import type { Controller, Match } from '../../shared/match.ts';
import { parseNeuralPolicy, type NeuralPolicyModel } from '../../shared/ai/neuralPolicy.ts';
import type { PlayerState } from '../../shared/sim.ts';
import { createMatch } from './env.ts';

type Point = Pick<PlayerState, 'x' | 'y' | 'z'>;
type Arm = 'left' | 'right' | 'none';
type Phase = 'approach' | 'common' | 'gap' | 'second' | 'blind';
interface Fixture { tick: number; approachMetres: number; center: Point; left: Point; right: Point; hide: Point }
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
const pos = ({ x, y, z }: Point): Point => ({ x, y, z });
const hold: Controller = { think(m, id) {
  const p = m.player(id)!;
  return { seq: m.tick, view: m.tick, yaw: p.yaw, pitch: p.pitch, mx: 0, mz: 0, buttons: 0, weapon: p.weaponSlot };
} };

function sight(m: Match, p: PlayerState, q: Point) {
  return humanObservation(m.map, p, [{ team: p.team === 'A' ? 'B' : 'A', crouched: false, feet: [q.x, q.y, q.z] }],
    (a, b) => m.heroes.visible(a, b), [0, 0], undefined, undefined, (a, b) => m.heroes.visible(a, b, true))[0];
}

function sampleAtMetres(path: Point[]): Point[] {
  const marks: Point[] = [];
  let walked = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i], step = distance(a, b);
    for (let mark = marks.length + 1; mark <= walked + step; mark++) {
      const f = (mark - walked) / step;
      marks.push({ x: a.x + f * (b.x - a.x), y: a.y + f * (b.y - a.y), z: a.z + f * (b.z - a.z) });
    }
    walked += step;
  }
  return marks;
}

/** Require both replays to make actual progress toward their own cue. Equal walked distance rules out pace differences. */
export function compareMidmatchPaths(left: Point[], right: Point[], clues: [Point, Point],
  blocked: (a: Point, b: Point) => boolean) {
  const a = sampleAtMetres(left), b = sampleAtMetres(right), length = Math.min(a.length, b.length);
  let consecutive = 0, directedRun = 0, directedMetres: number | null = null, forkMetres: number | null = null;
  let advantageAtSixMetres: number | null = null;
  for (let i = 0; i < length; i++) {
    const l = a[i], r = b[i], [lc, rc] = clues;
    const towardLeft = distance(r, lc) - distance(l, lc), towardRight = distance(l, rc) - distance(r, rc);
    if (i + 1 === 6) advantageAtSixMetres = (towardLeft + towardRight) / 2;
    const progress = distance(left[0], lc) - distance(l, lc) >= 2 && distance(right[0], rc) - distance(r, rc) >= 2;
    const directed = towardLeft >= 1 && towardRight >= 1 && progress;
    const split = directed && distance(l, r) >= 4;
    directedRun = split ? directedRun + 1 : 0;
    if (i + 1 >= 6 && directedRun >= 3 && directedMetres === null) directedMetres = i + 1;
    consecutive = split && blocked(l, r) ? consecutive + 1 : 0;
    if (i + 1 >= 6 && consecutive >= 3 && forkMetres === null) forkMetres = i + 1;
  }
  return { matchedMetres: length, directedMetres, forkMetres, advantageAtSixMetres };
}

function chooseFixture(m: Match, p: PlayerState, tick: number, approachMetres: number): Fixture | undefined {
  const nav = navFor(m), start = nav.nearest(p.x, p.y, p.z);
  if (!start) return;
  for (const radius of [10, 8, 14]) {
    const pts = [-.63, 0, .63].map(delta => {
      const yaw = p.yaw + delta, x = p.x - radius * Math.sin(yaw), z = p.z - radius * Math.cos(yaw);
      const n = nav.nearest(x, p.y, z);
      return n && n.links.length >= 2 && Math.hypot(n.x - x, n.z - z) <= 1.5 &&
        Math.abs(n.y - p.y) <= 1.5 && sight(m, p, n) === 1 && nav.path(start, n) ? n : undefined;
    });
    const [left, center, right] = pts;
    if (!left || !center || !right || distance(left, right) < 7) continue;
    // A shared nearby hiding place, geometrically behind cover even if the pilot turns its head.
    const candidates = nav.nodes.filter(n => n.links.length >= 3 && distance(n, p) >= 4 &&
      distance(n, left) <= 12 && distance(n, right) <= 12 && Math.abs(n.y - center.y) < 1.5);
    const opaque = (from: Point, to: Point) => [1.1, 1.7].every(h =>
      !lineOfSight(m.map, [from.x, from.y + m.map.eye, from.z], [to.x, to.y + h, to.z]));
    // Prefer cover that still blocks sight from a few steps down either plausible approach.
    const probes = [left, right].flatMap(n => {
      const path = nav.path(start, n) ?? [];
      const marks = sampleAtMetres([p, ...path]);
      return [marks[2], marks[5]].filter((v): v is Point => !!v);
    });
    const ranked = candidates.filter(n => opaque(p, n)).map(node => ({
      node, hidden: probes.filter(probe => opaque(probe, node)).length,
    })).sort((a, b) => b.hidden - a.hidden || distance(a.node, center) - distance(b.node, center));
    const hide = ranked.map(item => item.node).find(n => sight(m, p, n) === 0 && [left, right].every(clue => {
      const path = nav.path(clue, n);
      return path && sampleAtMetres([clue, ...path]).length <= 16;
    }));
    if (hide) return { tick, approachMetres, center: pos(center), left: pos(left), right: pos(right), hide: pos(hide) };
  }
}

function replay(model: NeuralPolicyModel, reference: NeuralPolicyModel, map: string, team: Team, seed: number,
  arm: Arm, fixture?: Fixture) {
  const { match: m, ids } = createMatch({ map, team, layout: '1v1', seconds: 45, clockStart: 18000, seed,
    opponent: { kind: 'scripted', skill: 'normal' }, opponentName: 'waiting' }, () => hold);
  const id = ids[team][0], pilot = m.player(id)!, rival = m.player(ids[team === 'A' ? 'B' : 'A'][0])!;
  const rng = seededRandom(seed), refRng = seededRandom(seed);
  const select = model.play ? playAction(model.play, rng) : greedyAction;
  const drive = neuralBotControl(reference, reference.play ? playAction(reference.play, refRng) : greedyAction, refRng);
  let phase: Phase = 'approach', sightings = 0, clearHints = 0;
  const actor = neuralBotControl(model, (obs, logits, first, full) => {
    if (obs[0] > 0) sightings++;
    if (obs[0] === 1) clearHints++;
    return select(obs, logits, first, full);
  }, rng);
  m.slots.get(id)!.controller = { think(match, playerId) {
    const input = hold.think(match, playerId);
    const common = phase === 'approach' ? drive.apply(match, pilot, { ...input }) : input;
    const actual = actor.apply(match, pilot, { ...input });
    return phase === 'blind' ? actual : common;
  } };
  const step = () => { m.step(); m.snapshot(); };
  const spawn = pos(pilot), life = pilot.lifeId;
  let t = 0;
  while (++t <= 18 * TICK_HZ) {
    step();
    if (!pilot.alive || pilot.lifeId !== life || !rival.alive) return { reason: 'interruptedApproach' } as const;
    if (fixture ? t === fixture.tick : t >= 4 * TICK_HZ && t % 30 === 0 && distance(pilot, spawn) >= 8) {
      fixture ??= chooseFixture(m, pilot, t, distance(pilot, spawn));
      if (fixture) break;
    }
  }
  if (!fixture) return { reason: 'noVisibleCluesAndCover' } as const;
  const holdFor = (next: Phase, at: Point, ticks: number) => {
    phase = next; sightings = 0; clearHints = 0;
    Object.assign(rival, at);
    for (let i = 0; i < ticks; i++) {
      step();
      if (!pilot.alive || pilot.lifeId !== life || !rival.alive) return false;
    }
    return true;
  };
  // A first clear sighting ends opening guidance. Every arm then loses that contact for a full second.
  const hintTicks = TICK_HZ / 2;
  if (!holdFor('common', fixture.center, hintTicks) || !clearHints) return { reason: 'missedCommonSighting' } as const;
  if (!holdFor('gap', fixture.hide, TICK_HZ + TICK_HZ / 10) || sightings) return { reason: 'commonGapVisible' } as const;
  const beforeCue = hash(m.snapshot());
  if (!holdFor('second', arm === 'none' ? fixture.hide : fixture[arm], hintTicks) ||
      (arm === 'none' ? sightings > 0 : clearHints === 0)) return { reason: 'missedSecondCue' } as const;
  Object.assign(rival, fixture.hide);
  const afterCue = hash(m.snapshot());
  phase = 'blind';
  const path = [pos(pilot)];
  for (let tick = 1; tick <= 8 * TICK_HZ; tick++) {
    if (!pilot.alive || pilot.lifeId !== life || !rival.alive || sight(m, pilot, rival) > 0) break;
    step();
    if (!pilot.alive || pilot.lifeId !== life || !rival.alive) break;
    path.push(pos(pilot));
  }
  return { fixture, beforeCue, afterCue, path, map: m.map } as const;
}

function hash(state: unknown) {
  return createHash('sha256').update(JSON.stringify(state)).digest('hex');
}

export function midmatchCase(model: NeuralPolicyModel, reference: NeuralPolicyModel, map: string, team: Team, seed: number) {
  const left = replay(model, reference, map, team, seed, 'left');
  if (!('path' in left) || !left.path) return { reason: left.reason };
  const { fixture } = left;
  const right = replay(model, reference, map, team, seed, 'right', fixture);
  const control = replay(model, reference, map, team, seed, 'none', fixture);
  const repeat = replay(model, reference, map, team, seed, 'none', fixture);
  if (!('path' in right) || !right.path) return { reason: right.reason };
  if (!('path' in control) || !control.path) return { reason: control.reason };
  if (!('path' in repeat) || !repeat.path) return { reason: repeat.reason };
  if ([right, control, repeat].some(r => r.beforeCue !== left.beforeCue || r.afterCue !== left.afterCue))
    return { reason: 'physicalStateDiverged' };
  if (hash(control.path) !== hash(repeat.path)) throw Error('Identical no-cue replays diverged');
  const blocked = (a: Point, b: Point) => !lineOfSight(left.map, [a.x, a.y + .8, a.z], [b.x, b.y + .8, b.z]);
  const compare = (a: Point[], b: Point[]) => compareMidmatchPaths(a, b, [fixture.left, fixture.right], blocked);
  const nav = navFor({ map: left.map }), origin = left.path[0], start = nav.nearest(origin.x, origin.y, origin.z);
  const directPaths = [fixture.left, fixture.right].map(clue => {
    const end = nav.nearest(clue.x, clue.y, clue.z);
    return [origin, ...(start && end ? nav.path(start, end) ?? [] : [])];
  });
  const geometry = compare(directPaths[0], directPaths[1]);
  return { fixture, beforeCue: left.beforeCue, commonState: left.afterCue, controlVerified: true, geometry,
    control: compare(control.path, repeat.path), response: compare(left.path, right.path),
    blindSeconds: Math.min(left.path.length - 1, right.path.length - 1) / TICK_HZ };
}

function summary(cases: ReturnType<typeof midmatchCase>[]) {
  const rows = cases.flatMap(c => c.response ? [c.response] : []);
  const moving = rows.filter(r => r.matchedMetres >= 6);
  const signed = moving.reduce((n, r) => n + r.advantageAtSixMetres!, 0);
  const reasons: Record<string, number> = {};
  for (const c of cases) if (c.reason) reasons[c.reason] = (reasons[c.reason] ?? 0) + 1;
  return { attempted: cases.length, eligible: rows.length, movedSixMetres: moving.length, reasons,
    meanOwnTargetAdvantageAt6m: moving.length ? signed / moving.length : null,
    directed: moving.filter(r => r.directedMetres !== null).length, directedCoverForks: moving.filter(r => r.forkMetres !== null).length,
    falseControlForks: cases.filter(c => c.control && c.control.forkMetres !== null).length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    reference: { type: 'string', default: 'shared/directPolicyV5.json' }, seed: { type: 'string', default: '392071' },
    runs: { type: 'string', default: '2' }, map: { type: 'string' } } });
  if (positionals.length !== 1) throw Error('Expected a policy path');
  const load = (path: string) => {
    const bytes = readFileSync(path), model = parseNeuralPolicy(JSON.parse(bytes.toString()));
    if (!model || model.version !== 5) throw Error('Expected a v5 Arena policy.');
    return { model, digest: createHash('sha256').update(bytes).digest('hex') };
  };
  const candidate = load(positionals[0]), incumbent = load(values.reference!);
  const model = candidate.model, reference = incumbent.model;
  const seed = Number(values.seed), runs = Number(values.runs);
  if (!Number.isSafeInteger(seed) || !Number.isSafeInteger(runs) || runs <= 0)
    throw Error('Expected v5 policies, integer seed and positive runs.');
  const maps = MAPS.filter(m => !values.map || m.id === values.map);
  if (!maps.length) throw Error('Unknown map');
  const cases: ({ map: string; team: Team; seed: number } & ReturnType<typeof midmatchCase>)[] = [];
  for (const { id } of maps) for (const team of ['A', 'B'] as const) for (let i = 0; i < runs; i++) {
    const matchSeed = seed + 7919 * i;
    cases.push({ map: id, team, seed: matchSeed, ...midmatchCase(model, reference, id, team, matchSeed) });
  }
  const byMap = Object.fromEntries(maps.map(m => [m.id, summary(cases.filter(c => c.map === m.id))]));
  console.log(JSON.stringify({ release: model.release, digest: candidate.digest, reference: reference.release,
    referenceDigest: incumbent.digest, seed, runs, totals: summary(cases), byMap, cases }));
}
