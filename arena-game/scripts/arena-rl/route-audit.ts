// Route audit for Arena bot policies, in real 1v1 matches against the normal rule bot on every map and side:
// - lane spread: the same match (map, spawn, kit) replayed with six seeds of the bot's own randomness, the rival
//   standing still: how far apart the bot is 8 s after spawning. A deterministic route gives exactly 0, so any spread
//   is the policy taking different routes (the opening lane is drawn from that randomness);
// - opening spread: how far apart the bot is, across matches with the same start, 4/6/8 s after spawning (before it
//   first sees the enemy). A bot that runs the same route every match stays within a few metres of itself;
// - pursuit: after losing sight of the enemy for a second, how fast it closes on the spot where it last saw it, and
//   how often it finds the enemy again within 4 s;
// - unseen hits: shot by an enemy it cannot see, whether it finds the shooter or breaks the line within 1.5 s;
// - long range: when a clear line opens at 25 m or more with the enemy on screen, whether it turns to face the enemy
//   within 1.5 s and fires within 2 s.
// usage: node --import tsx scripts/arena-rl/route-audit.ts <policy.json | scripted> [--runs 4] [--seed 5000]
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { TICK_HZ } from '../../shared/content.ts';
import { humanObservation, wrapAngle } from '../../shared/combat/humanCombat.ts';
import { lineOfSight, type Vec3 } from '../../shared/physics/map.ts';
import type { Match } from '../../shared/match.ts';
import { parseNeuralPolicy } from '../../shared/ai/neuralPolicy.ts';
import { playerEye } from '../../shared/sim.ts';
import { createMatch, frozenController, scriptedController } from './env.ts';

const MAPS = ['homeward', 'aster', 'camlann', 'blackflag', 'frostcourt', 'sakura', 'lishan', 'suntemple', 'orleans'];
const SECONDS = 120;
const HFOV = Math.atan(Math.tan(39 * Math.PI / 180) * 16 / 9);

/** What a seat sees: 1 clear, 0.5 glimpse, 0 nothing (the bots' camera rules). */
function sight(m: Match, id: string) {
  const me = m.player(id)!;
  const contacts = [...m.slots.values()].filter(s => s.state.alive && s.state.team !== me.team)
    .map(({ state: o }) => ({ team: o.team, crouched: o.crouched, feet: [o.x, o.y, o.z] as Vec3 }));
  return humanObservation(m.map, me, contacts, (a, b) => m.heroes.visible(a, b), [0, 0], undefined, undefined,
    (a, b) => m.heroes.visible(a, b, true))[0];
}

/** Lane spread: one fixed match per map and side, six seeds of the bot's own randomness, the rival standing still. */
function laneSpread(model: ReturnType<typeof parseNeuralPolicy> | null, seed: number) {
  const distances: number[] = [];
  const still = { think(m: Match, id: string) {
    const p = m.player(id)!;
    return { seq: 0, view: m.tick, yaw: p.yaw, pitch: p.pitch, mx: 0, mz: 0, buttons: 0, weapon: p.weaponSlot };
  } };
  for (const map of MAPS) for (const team of ['A', 'B'] as const) {
    const ends: [number, number][] = [];
    for (let k = 0; k < 6; k++) {
      const { match: m, ids } = createMatch({ map, layout: '1v1', team, seconds: 8, clockStart: 18000, seed: seed + (team === 'A' ? 0 : 104729),
        opponent: { kind: 'scripted', skill: 'normal' }, opponentName: 'still' },
      (_id, t) => t === team ? (model ? frozenController(model, seed * 31 + 7919 * k + 1) : scriptedController('normal', seed * 31 + 7919 * k + 1)) : still);
      const me = ids[team][0];
      for (let t = 0; t < 8 * TICK_HZ && m.phase === 'live'; t++) { m.step(); m.snapshot(); }
      const p = m.player(me)!;
      if (p.alive) ends.push([p.x, p.z]);
    }
    for (let i = 0; i < ends.length; i++) for (let j = i + 1; j < ends.length; j++)
      distances.push(Math.hypot(ends[i][0] - ends[j][0], ends[i][1] - ends[j][1]));
  }
  return distances;
}

export function routeAudit(policy: string, runs: number, seed: number) {
  const model = policy === 'scripted' ? null : parseNeuralPolicy(JSON.parse(readFileSync(policy, 'utf8')));
  if (policy !== 'scripted' && !model) throw Error('bad policy ' + policy);
  const spread: number[][] = [[], [], []];
  const lostApproach: number[] = [], reacquired: number[] = [];
  let unseenHits = 0, foundShooter = 0, brokeLine = 0;
  const farFaced: number[] = [], farFired: number[] = [];
  for (const map of MAPS) for (const team of ['A', 'B'] as const) {
    const openings: ([number, number] | null)[][] = [];
    for (let k = 0; k < runs; k++) {
      const { match: m, ids } = createMatch({ map, layout: '1v1', team, seconds: SECONDS, clockStart: 18000,
        seed: seed + 7919 * k + (team === 'A' ? 0 : 104729), opponent: { kind: 'scripted', skill: 'normal' }, opponentName: 'rule' },
      (_id, t, s) => t === team ? (model ? frozenController(model, s) : scriptedController('normal', s)) : scriptedController('normal', s));
      const me = ids[team][0], rival = ids[team === 'A' ? 'B' : 'A'][0];
      const opening: ([number, number] | null)[] = [null, null, null];
      let life = -1, lifeTick = 0, firstLife = -1, sighted = false;
      let lastSeen: [number, number] | null = null, lastSeenTick = -1;
      let lostAt = -1, lostFrom: [number, number] = [0, 0], lostTarget: [number, number] = [0, 0];
      let hitAt = -1;
      let far: { start: number; faced: boolean; fired: boolean } | null = null, lastLine = -1e9;
      for (let t = 0; t < SECONDS * TICK_HZ && m.phase === 'live'; t++) {
        m.step();
        const events = m.snapshot().events;
        const p = m.player(me)!, r = m.player(rival)!;
        if (p.lifeId !== life) { life = p.lifeId; lifeTick = t; lastSeen = null; lostAt = -1; hitAt = -1; if (firstLife < 0) firstLife = life; }
        if (!p.alive) continue;
        const seen = r.alive ? sight(m, me) : 0;
        if (seen >= 1) sighted = true;
        // The opening: the first life, until the enemy is first seen.
        if (life === firstLife && !sighted) {
          const at = [4, 6, 8].indexOf((t - lifeTick) / TICK_HZ);
          if (at >= 0) opening[at] = [p.x, p.z];
        }
        // Losing sight: close the measurement first, so finding the enemy again ends it early and counts.
        if (lostAt >= 0 && (t - lostAt === 4 * TICK_HZ || seen >= 1)) {
          const dt = (t - lostAt) / TICK_HZ;
          reacquired.push(seen >= 1 ? 1 : 0);
          if (dt >= 1) lostApproach.push((Math.hypot(lostTarget[0] - lostFrom[0], lostTarget[1] - lostFrom[1]) -
            Math.hypot(lostTarget[0] - p.x, lostTarget[1] - p.z)) / dt);
          lostAt = -1;
        }
        if (seen >= 1) { lastSeenTick = t; lastSeen = [r.x, r.z]; }
        else if (lastSeen && r.alive && lostAt < 0 && t - lastSeenTick === TICK_HZ) {
          lostAt = t; lostFrom = [p.x, p.z]; lostTarget = lastSeen; lastSeen = null;
        }
        // Long range: a clear line opening at 25 m or more with the enemy on screen.
        if (r.alive) {
          const eye: Vec3 = [p.x, p.y + playerEye(m.map, p), p.z];
          const line = m.heroes.visible(eye, [r.x, r.y + 1.1, r.z]) || m.heroes.visible(eye, [r.x, r.y + 1.6, r.z]);
          const off = Math.abs(wrapAngle(Math.atan2(-(r.x - p.x), -(r.z - p.z)) - p.yaw));
          if (far) {
            if (t - far.start <= 1.5 * TICK_HZ && off < .1) far.faced = true;
            if (events.some(e => e.t === 'shot' && e.id === me)) far.fired = true;
            if (t - far.start >= 2 * TICK_HZ) { farFaced.push(Number(far.faced)); farFired.push(Number(far.fired)); far = null; }
          } else if (line && t - lastLine > TICK_HZ && Math.hypot(r.x - p.x, r.z - p.z) >= 25 && off <= HFOV) {
            far = { start: t, faced: false, fired: false };
          }
          if (line) lastLine = t;
        } else far = null;
        // Shot by an enemy it cannot see.
        for (const e of events) if (e.t === 'hit' && e.victim === me && e.shooter === rival && seen < 1 && hitAt < 0) hitAt = t;
        if (hitAt >= 0) {
          const eye: Vec3 = [r.x, r.y + playerEye(m.map, r), r.z];
          const cover = !r.alive || !lineOfSight(m.map, eye, [p.x, p.y + 1.1, p.z]);
          if (seen >= 1 || cover || t - hitAt >= 1.5 * TICK_HZ) {
            unseenHits++;
            if (seen >= 1) foundShooter++; else if (cover) brokeLine++;
            hitAt = -1;
          }
        }
      }
      openings.push(opening);
    }
    for (let s = 0; s < 3; s++) for (let i = 0; i < openings.length; i++) for (let j = i + 1; j < openings.length; j++) {
      const a = openings[i][s], b = openings[j][s];
      if (a && b) spread[s].push(Math.hypot(a[0] - b[0], a[1] - b[1]));
    }
  }
  const mean = (v: number[]) => v.length ? +(v.reduce((x, y) => x + y, 0) / v.length).toFixed(2) : null;
  const share = (v: number[], f: (x: number) => boolean) => v.length ? +(v.filter(f).length / v.length).toFixed(2) : null;
  const lanes = laneSpread(model, seed);
  return {
    laneSpread8s: mean(lanes), laneSameRoute8s: share(lanes, d => d < 4),
    openingSpread4s: mean(spread[0]), openingSpread6s: mean(spread[1]), openingSpread8s: mean(spread[2]),
    sameRouteAt6s: share(spread[1], d => d < 4),
    lostSightCases: lostApproach.length, lostSightApproachMps: mean(lostApproach), lostSightToward: share(lostApproach, v => v > .5),
    reacquiredWithin4s: mean(reacquired),
    unseenHits, unseenFoundShooter: +(foundShooter / Math.max(1, unseenHits)).toFixed(2),
    unseenBrokeLine: +(brokeLine / Math.max(1, unseenHits)).toFixed(2),
    farSightings: farFaced.length, farFaced: mean(farFaced), farFired2s: mean(farFired),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    runs: { type: 'string', default: '4' }, seed: { type: 'string', default: '5000' } } });
  console.log(JSON.stringify({ policy: positionals[0].split('/').pop(), ...routeAudit(positionals[0], Number(values.runs), Number(values.seed)) }));
}
