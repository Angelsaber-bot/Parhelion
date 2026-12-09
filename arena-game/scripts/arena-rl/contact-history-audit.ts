// Paired memory audit. Two identical 1v1 starts show the policy a stationary rival at different
// visible spots. After contact the rival waits at the same covered spot in both replays. Compare
// blind movement in the current life or following a normal three-second respawn. No game-side changes.
import { parseArgs } from 'node:util';
import { MAPS } from '../../shared/maps/arenaMap.ts';
import { navFor } from '../../shared/ai/botLocomotion.ts';
import { greedyAction, neuralBotControl, playAction, seededRandom } from '../../shared/ai/botNeuralControl.ts';
import { RESPAWN_TICKS, TICK_HZ, type Team } from '../../shared/content.ts';
import { humanObservation } from '../../shared/combat/humanCombat.ts';
import { lineOfSight, type Vec3 } from '../../shared/physics/map.ts';
import type { Controller, Match } from '../../shared/match.ts';
import { decisionTicks, type NeuralPolicyModel } from '../../shared/ai/neuralPolicy.ts';
import type { PlayerState } from '../../shared/sim.ts';
import { createMatch, loadModel } from './env.ts';

type Point = Pick<PlayerState, 'x' | 'y' | 'z'>;
type Scenario = 'respawn' | 'lost';
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
const point = ({ x, y, z }: Point): Point => ({ x, y, z });
const HOLD: Controller = { think(m, id) {
  const p = m.player(id)!;
  return { seq: m.tick, view: m.tick, yaw: p.yaw, pitch: p.pitch, mx: 0, mz: 0, buttons: 0, weapon: p.weaponSlot };
} };
const HORIZONS = [2, 4, 8] as const;

function sight(m: Match, pilot: PlayerState, feet: Point, crouched = false) {
  return humanObservation(m.map, pilot, [{ team: pilot.team === 'A' ? 'B' : 'A', crouched, feet: [feet.x, feet.y, feet.z] }],
    (a, b) => m.heroes.visible(a, b), [0, 0], undefined, undefined, (a, b) => m.heroes.visible(a, b, true))[0];
}

interface Fixture { origin: Point; yaw: number; clues: [Point, Point]; cover: Point }

function makeFixture(m: Match, pilot: PlayerState, rival: PlayerState): Fixture | undefined {
  const nav = navFor(m), spawn = nav.nearest(pilot.x, pilot.y, pilot.z), enemySpawn = nav.nearest(rival.x, rival.y, rival.z);
  if (!spawn || !enemySpawn) return;
  const lane = nav.path(spawn, enemySpawn) ?? [];
  // Some spawns sit at the end of a narrow corridor. Move the shared exposure point along
  // the normal opening route until it offers two equally distant, visible, walkable clues.
  for (const fraction of [0, .25, .5, .75]) {
    const origin = fraction === 0 ? spawn : lane[Math.floor((lane.length - 1) * fraction)];
    if (!origin) continue;
    const eye: Vec3 = [origin.x, origin.y + m.map.eye, origin.z];
    const distant = nav.nodes.filter(n => n.links.length >= 4 && distance(n, origin) >= 20)
      .sort((a, b) => distance(b, origin) - distance(a, origin));
    const cover = distant.find(n => [1.1, 1.7].every(h => !lineOfSight(m.map, eye, [n.x, n.y + h, n.z])));
    if (!cover) continue;
    for (const radius of [12, 8, 6]) for (let k = 0; k < 16; k++) {
      const yaw = pilot.yaw + k * Math.PI / 8, camera = { ...pilot, ...point(origin), yaw };
      const clues: Point[] = [];
      for (const side of [-1, 1]) {
        const angle = yaw + side * .5;
        const x = origin.x - radius * Math.sin(angle), z = origin.z - radius * Math.cos(angle);
        const n = nav.nearest(x, origin.y, z);
        if (n && Math.hypot(n.x - x, n.z - z) < 1 && sight(m, camera, n) === 1 && nav.path(origin, n)) clues.push(point(n));
      }
      if (clues.length === 2) return { origin: point(origin), yaw, clues: [clues[0], clues[1]], cover: point(cover) };
    }
  }
}

function setup(map: string, team: Team, seed: number) {
  const { match, ids } = createMatch({ map, layout: '1v1', team, seconds: 20, seed, clockStart: 18000,
    opponent: { kind: 'scripted', skill: 'normal' }, opponentName: 'stationary' }, () => HOLD);
  return { match, pilot: match.player(ids[team][0])!, rival: match.player(ids[team === 'A' ? 'B' : 'A'][0])! };
}

function replay(model: NeuralPolicyModel, map: string, team: Team, seed: number, f: Fixture, clue: Point, scenario: Scenario) {
  const { match: m, pilot, rival } = setup(map, team, seed);
  const random = seededRandom(seed), choose = model.play ? playAction(model.play, random) : greedyAction;
  let holding = true, notices = 0;
  const actor = neuralBotControl(model, (obs, logits, first, full) => {
    if (holding && obs[0] === 1) notices++;
    return choose(obs, logits, first, full);
  }, random);
  const slot = m.slots.get(pilot.id)!;
  slot.controller = { think(match, id) {
    const input = HOLD.think(match, id);
    if (!pilot.alive) { actor.reset(); return input; }
    const command = actor.apply(match, pilot, { ...input });
    return holding ? input : command;
  } };
  Object.assign(pilot, f.origin, { yaw: f.yaw });
  Object.assign(rival, clue);
  // Four decisions exceed the maximum noticing delay. Hold both bodies to isolate the single
  // difference in past visual information; no discrepant shots, movement, damage or hero effects.
  for (let t = 0; t < 4 * decisionTicks(model); t++) m.step();
  if (!notices) throw Error('Map fixture did not present a noticed clear contact');
  Object.assign(rival, f.cover);
  holding = false;
  if (scenario === 'respawn') {
    pilot.alive = false; pilot.hp = 0; slot.respawn = RESPAWN_TICKS;
    for (let t = 0; t < RESPAWN_TICKS; t++) m.step();
    if (!pilot.alive) throw Error('Respawn failed');
  }
  const start = point(pilot), yaw = pilot.yaw, checkpoints: { endpoint: Point; path: Point[] }[] = [];
  const path = [start];
  const life = pilot.lifeId;
  for (let t = 1; t <= 8 * TICK_HZ; t++) {
    // A new visual or a death ends the blind comparison before it can influence an action.
    if (!pilot.alive || pilot.lifeId !== life || !rival.alive || sight(m, pilot, rival, rival.crouched) > 0) break;
    m.step(); m.snapshot();
    if (!pilot.alive || pilot.lifeId !== life || !rival.alive) break;
    path.push(point(pilot));
    if (HORIZONS.some(s => t === s * TICK_HZ)) checkpoints.push({ endpoint: path.at(-1)!, path: path.slice() });
  }
  return { start, yaw, notices, checkpoints };
}

/** Sample at equal metres travelled so a faster runner on an otherwise identical path
 * has zero route separation. Ignore the section that only one runner has covered. */
export function matchedPathSeparation(left: Point[], right: Point[]): number | null {
  function samples(path: Point[]) {
    const marks: Point[] = [];
    let walked = 0;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i], step = distance(a, b);
      for (let mark = marks.length + 1; mark <= walked + step; mark++) {
        const f = (mark - walked) / step;
        marks.push({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f });
      }
      walked += step;
    }
    return marks;
  }
  const l = samples(left), r = samples(right), count = Math.min(l.length, r.length);
  if (!count) return null;
  let sum = 0;
  for (let i = 0; i < count; i++) sum += distance(l[i], r[i]);
  return sum / count;
}

/** Crossed distances cancel a map's preferred side. Positive means each replay finished closer
 * to its own last sighting than the replay that saw the other one. This measures directional
 * response to known information; spread alone can also come from turning the other way. */
export function pairedContactAudit(model: NeuralPolicyModel, map: string, team: Team, seed: number, scenario: Scenario) {
  const { match, pilot, rival } = setup(map, team, seed);
  const fixture = makeFixture(match, pilot, rival);
  if (!fixture) return null;
  const [a, b] = fixture.clues;
  const left = replay(model, map, team, seed, fixture, a, scenario);
  const right = replay(model, map, team, seed, fixture, b, scenario);
  if (distance(left.start, right.start) > 1e-6 || left.start.y !== right.start.y || left.yaw !== right.yaw)
    throw Error('Paired starts did not match');
  return HORIZONS.map((seconds, i) => {
    const lc = left.checkpoints[i], rc = right.checkpoints[i];
    if (!lc || !rc) return null;
    const l = lc.endpoint, r = rc.endpoint;
    return { seconds, spreadM: distance(l, r), matchedPathSeparationM: matchedPathSeparation(lc.path, rc.path),
      ownTargetAdvantageM: (distance(r, a) - distance(l, a) + distance(l, b) - distance(r, b)) / 2 };
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    seed: { type: 'string', default: '7927' }, runs: { type: 'string', default: '4' } } });
  if (positionals.length !== 1 || !Number.isSafeInteger(Number(values.seed)) ||
    !Number.isSafeInteger(Number(values.runs)) || Number(values.runs) < 1) throw Error('Expected <policy.json> [--seed N] [--runs N]');
  const model = loadModel(positionals[0]);
  if (model.version !== 5) throw Error('The audit requires a v5 policy');
  const report = [];
  for (const scenario of ['respawn', 'lost'] as const) {
    const cases: { map: string; team: Team; seed: number; checkpoints: ReturnType<typeof pairedContactAudit> }[] = [];
    for (const { id } of MAPS) for (const team of ['A', 'B'] as const) for (let i = 0; i < Number(values.runs); i++) {
      const seed = Number(values.seed) + i * 7919;
      cases.push({ map: id, team, seed, checkpoints: pairedContactAudit(model, id, team, seed, scenario) });
    }
    const horizons = HORIZONS.map((seconds, i) => {
      const rows = cases.flatMap(c => c.checkpoints?.[i] ? [c.checkpoints[i]!] : []);
      const avg = (key: 'spreadM' | 'ownTargetAdvantageM') => rows.length
        ? +(rows.reduce((s, r) => s + r[key], 0) / rows.length).toFixed(3) : null;
      const paths = rows.flatMap(r => r.matchedPathSeparationM === null ? [] : [r.matchedPathSeparationM]);
      return { seconds, pairs: rows.length, meanSpreadM: avg('spreadM'), meanOwnTargetAdvantageM: avg('ownTargetAdvantageM'),
        movingPairs: paths.length, meanMatchedPathSeparationM: paths.length ? +(paths.reduce((a, b) => a + b) / paths.length).toFixed(3) : null };
    });
    report.push({ scenario, attempted: cases.length, fixtures: cases.filter(c => c.checkpoints).length, horizons, cases });
  }
  console.log(JSON.stringify({ release: model.release, report }));
}
