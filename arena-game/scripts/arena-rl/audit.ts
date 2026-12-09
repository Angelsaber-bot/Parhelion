// Behaviour audit for Arena bot policies: looping while searching, rubbing walls, aggression, smoke, and how the
// bot uses its loadout (weapon swaps, a weapon wrong for the range, frags and smokes).
// usage: node --import tsx scripts/arena-rl/audit.ts <policy.json | scripted> [--matches 18] [--smoke 60] [--seed 1]
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { getMap } from '../../shared/maps/arenaMap.ts';
import { navFor } from '../../shared/ai/botLocomotion.ts';
import { FRAG_KILL, SMOKE, TICK_HZ, type Team } from '../../shared/content.ts';
import { settleSmoke } from '../../shared/combat/grenade.ts';
import { humanObservation } from '../../shared/combat/humanCombat.ts';
import { learnedOpponent } from '../../shared/ai/learnedOpponent.ts';
import { lineOfSight, raycastMap, type Vec3 } from '../../shared/physics/map.ts';
import type { Controller, Match } from '../../shared/match.ts';
import { parseNeuralPolicy } from '../../shared/ai/neuralPolicy.ts';
import { aimDir, playerEye, type Input } from '../../shared/sim.ts';
import { createMatch, scriptedController, wrongWeapon } from './env.ts';

const MAPS = ['homeward', 'aster', 'camlann', 'blackflag', 'frostcourt', 'sakura', 'lishan', 'suntemple', 'orleans'];
const WINDOW = 3 * TICK_HZ;

function controllerFor(arg: string, seed: number): Controller {
  if (arg === 'scripted') return scriptedController('normal', seed);
  const model = parseNeuralPolicy(JSON.parse(readFileSync(arg, 'utf8')));
  if (!model) throw Error('bad policy ' + arg);
  return learnedOpponent(model);
}

/** What a seat sees: 1 clear, 0.5 glimpse, 0 nothing (same rules as the bots' camera). */
function sight(m: Match, id: string) {
  const me = m.player(id)!;
  const contacts = [...m.slots.values()].filter(s => s.state.alive && s.state.team !== me.team)
    .map(({ state: o }) => ({ team: o.team, crouched: o.crouched, feet: [o.x, o.y, o.z] as Vec3 }));
  return humanObservation(m.map, me, contacts, (a, b) => m.heroes.visible(a, b), [0, 0], undefined, undefined,
    (a, b) => m.heroes.visible(a, b, true))[0];
}

function nearestEnemy(m: Match, id: string) {
  const me = m.player(id)!;
  let best = Infinity;
  for (const { state: p } of m.slots.values()) if (p.alive && p.team !== me.team) best = Math.min(best, Math.hypot(p.x - me.x, p.z - me.z));
  return best;
}

interface Track { life: number; pts: [number, number, number, number][]; lastContact: number; spawnTick: number; contacted: boolean }

function auditMatches(policy: string, matches: number, seed: number) {
  const t = { live: 0, noContact: 0, looping: 0, spinning: 0, windows: 0, moving: 0, blocked: 0, faceWall: 0, forwardTicks: 0,
    clear: 0, glimpse: 0, onsets: 0, distSum: 0, distN: 0, firstContact: 0, firstN: 0, approach: 0, approachN: 0,
    glimpseFire: 0, kills: 0, deaths: 0, damage: 0, fight: 0, wrong: 0, swaps: 0, frags: 0, smokes: 0, fragKills: 0, selfHarm: 0 };
  for (let i = 0; i < matches; i++) {
    const map = MAPS[i % MAPS.length], layout = i % 2 ? '2v2' as const : '1v1' as const;
    const inputs = new Map<string, Input>();
    const { match: m, ids } = createMatch({ map, layout, team: 'A', seconds: 120, clockStart: 18000, seed: seed + 7919 * i,
      opponent: { kind: 'scripted', skill: 'normal' }, opponentName: 'x' }, (id, team, s) => {
      const inner = team === 'A' ? controllerFor(policy, s) : scriptedController('normal', s);
      return { think(mm, pid) { const input = inner.think(mm, pid); inputs.set(pid, input); return input; } };
    });
    const tracks = new Map<string, Track>();
    const slots = new Map<string, number>();
    const end = m.tick + 120 * TICK_HZ;
    while (m.phase === 'live' && m.tick < end) {
      m.step();
      for (const e of m.snapshot().events) {
        if (e.t === 'kill' && ids.A.includes(e.killer) && !ids.A.includes(e.victim)) t.kills++;
        if (e.t === 'kill' && ids.A.includes(e.victim) && !ids.A.includes(e.killer)) t.deaths++;
        if (e.t === 'hit' && ids.A.includes(e.shooter) && !ids.A.includes(e.victim)) t.damage += e.dmg;
        if (e.t === 'hit' && e.shooter === e.victim && ids.A.includes(e.victim)) t.selfHarm += e.dmg;
        if (e.t === 'kill' && ids.A.includes(e.killer) && !ids.A.includes(e.victim) && e.w === FRAG_KILL) t.fragKills++;
        if (e.t === 'throw' && ids.A.includes(e.id)) { if (e.kind === 'frag') t.frags++; else t.smokes++; }
      }
      for (const id of ids.A) {
        const me = m.player(id)!;
        if (!me.alive) { tracks.delete(id); continue; }
        let tr = tracks.get(id);
        if (!tr || tr.life !== me.lifeId) { tr = { life: me.lifeId, pts: [], lastContact: -1e9, spawnTick: m.tick, contacted: false }; tracks.set(id, tr); }
        else if (slots.get(id) !== me.weaponSlot) t.swaps++;
        slots.set(id, me.weaponSlot);
        t.live++;
        const seen = sight(m, id), input = inputs.get(id);
        if (seen === 1) t.clear++;
        if (seen === .5) { t.glimpse++; if (input && input.buttons & 1) t.glimpseFire++; }
        if (seen > 0) {
          if (m.tick - tr.lastContact > TICK_HZ) t.onsets++;
          if (!tr.contacted) { tr.contacted = true; t.firstContact += m.tick - tr.spawnTick; t.firstN++; }
          tr.lastContact = m.tick;
        }
        const d = nearestEnemy(m, id);
        if (Number.isFinite(d)) { t.distSum += d; t.distN++; }
        if (seen === 1 && Number.isFinite(d)) { t.fight++; if (wrongWeapon(me, d)) t.wrong++; }
        tr.pts.push([me.x, me.z, me.yaw, d]);
        if (tr.pts.length > WINDOW) tr.pts.shift();
        const searching = m.tick - tr.lastContact > 2 * TICK_HZ;
        if (searching) t.noContact++;
        // Movement quality while the move keys are held.
        const command = input ? Math.hypot(input.mx, input.mz) : 0;
        if (command > .5) {
          t.moving++;
          const speed = Math.hypot(me.vx, me.vz);
          if (speed < .4 * 5.2 * Math.min(1, command) && me.grounded && !me.crouched) t.blocked++;
          if (input && input.mz > .5) {
            t.forwardTicks++;
            const eye: Vec3 = [me.x, me.y + playerEye(m.map, me), me.z];
            if (raycastMap(m.map, eye, aimDir(me.yaw, 0), 1) < .8 || raycastMap(m.map, [me.x, me.y + .5, me.z], aimDir(me.yaw, 0), 1) < .6) t.faceWall++;
          }
        }
        // Every 3 s window spent searching: loop (lots of path, little progress) or spin (turned more than a full circle).
        if (searching && tr.pts.length === WINDOW && m.tick % 30 === 0) {
          t.windows++;
          let path = 0, turn = 0;
          for (let k = 1; k < WINDOW; k++) {
            path += Math.hypot(tr.pts[k][0] - tr.pts[k - 1][0], tr.pts[k][1] - tr.pts[k - 1][1]);
            turn += Math.abs(Math.atan2(Math.sin(tr.pts[k][2] - tr.pts[k - 1][2]), Math.cos(tr.pts[k][2] - tr.pts[k - 1][2])));
          }
          const net = Math.hypot(tr.pts[WINDOW - 1][0] - tr.pts[0][0], tr.pts[WINDOW - 1][1] - tr.pts[0][1]);
          if (path >= 6 && net <= .35 * path) t.looping++;
          if (turn >= 2 * Math.PI) t.spinning++;
          const d0 = tr.pts[0][3], d1 = tr.pts[WINDOW - 1][3];
          if (Number.isFinite(d0) && Number.isFinite(d1)) { t.approach += (d0 - d1) / 3; t.approachN++; }
        }
      }
    }
  }
  const pct = (a: number, b: number) => +(100 * a / Math.max(1, b)).toFixed(1);
  const minutes = t.live / TICK_HZ / 60;
  return {
    loopingSearchPct: pct(t.looping, t.windows), spinningSearchPct: pct(t.spinning, t.windows),
    blockedMovePct: pct(t.blocked, t.moving), faceWallPct: pct(t.faceWall, t.forwardTicks),
    clearSightPct: pct(t.clear, t.live), engagementsPerMin: +(t.onsets / Math.max(1e-9, minutes)).toFixed(2),
    meanEnemyDistance: +(t.distSum / Math.max(1, t.distN)).toFixed(1), secondsToFirstContact: +(t.firstContact / Math.max(1, t.firstN) / TICK_HZ).toFixed(1),
    approachMetersPerSecWhileSearching: +(t.approach / Math.max(1, t.approachN)).toFixed(2),
    glimpseFirePct: pct(t.glimpseFire, t.glimpse), kd: +(t.kills / Math.max(1, t.deaths)).toFixed(2), damagePerMin: +(t.damage / Math.max(1e-9, minutes)).toFixed(0),
    wrongWeaponInFightPct: pct(t.wrong, t.fight), swapsPerMin: +(t.swaps / Math.max(1e-9, minutes)).toFixed(2),
    fragsPerMin: +(t.frags / Math.max(1e-9, minutes)).toFixed(2), smokesPerMin: +(t.smokes / Math.max(1e-9, minutes)).toFixed(2),
    fragKillsPerMin: +(t.fragKills / Math.max(1e-9, minutes)).toFixed(2), selfHarmPerMin: +(t.selfHarm / Math.max(1e-9, minutes)).toFixed(1),
  };
}

/** Smoke edge duel: the rival (rule bot) stands just inside the near rim of a fresh smoke, 7-12 m away. */
function smokeDuels(policy: string, trials: number, seed: number) {
  let damaged = 0, killed = 0, died = 0, firstHit = 0, glimpses = 0, fired = 0, ticks = 0;
  for (let i = 0; i < trials; i++) {
    const map = MAPS[i % MAPS.length];
    const inputs = new Map<string, Input>();
    const { match: m, ids } = createMatch({ map, layout: '1v1', team: 'A', seconds: 10, clockStart: 18000, seed: seed + 104729 * i,
      opponent: { kind: 'scripted', skill: 'normal' }, opponentName: 'x' }, (id, team, s) => {
      const inner = team === 'A' ? controllerFor(policy, s) : scriptedController('normal', s);
      return { think(mm, pid) { const input = inner.think(mm, pid); inputs.set(pid, input); return input; } };
    });
    const nav = navFor(m), nodes = nav.nodes.filter(n => n.links.length >= 4);
    let rand = (seed + i * 2654435761) >>> 0;
    const r = () => ((rand = (Math.imul(1664525, rand) + 1013904223) >>> 0) / 2 ** 32);
    let placed = false;
    for (let attempt = 0; attempt < 600 && !placed; attempt++) {
      const a = nodes[Math.floor(r() * nodes.length)], b = nodes[Math.floor(r() * nodes.length)];
      const d = Math.hypot(a.x - b.x, a.z - b.z);
      if (d < 7 || d > 12 || Math.abs(a.y - b.y) > .6 || !lineOfSight(m.map, [a.x, a.y + 1.6, a.z], [b.x, b.y + 1.6, b.z])) continue;
      // Cloud centre behind the rival, so the rival stands just inside the rim that faces the pilot.
      const ux = (b.x - a.x) / d, uz = (b.z - a.z) / d, back = SMOKE.radius * (.75 + .2 * r());
      const node = nav.nearest(b.x + ux * back, b.y, b.z + uz * back);
      if (!node || Math.abs(node.y - b.y) > .6) continue;
      const smoke = settleSmoke(m.map, { id: -1, owner: ids.B[0], x: node.x, y: node.y, z: node.z, life: SMOKE.life - SMOKE.bloom });
      m.smokes.push(smoke);
      const pilot = m.player(ids.A[0])!, rival = m.player(ids.B[0])!;
      Object.assign(pilot, { x: a.x, y: a.y, z: a.z, vx: 0, vy: 0, vz: 0, yaw: Math.atan2(-(b.x - a.x), -(b.z - a.z)) + (r() - .5) * .8, pitch: 0 });
      Object.assign(rival, { x: b.x, y: b.y, z: b.z, vx: 0, vy: 0, vz: 0, yaw: Math.atan2(-(a.x - b.x), -(a.z - b.z)), pitch: 0 });
      for (const id of [...ids.A, ...ids.B]) m.slots.get(id)!.spawnProtectedUntilTick = 0;
      placed = true;
    }
    if (!placed) continue;
    const start = m.tick;
    let hit = false;
    while (m.phase === 'live' && m.tick < start + 6 * TICK_HZ) {
      m.step();
      for (const e of m.snapshot().events) {
        if (e.t === 'hit' && e.shooter === ids.A[0] && e.victim === ids.B[0] && !hit) { hit = true; damaged++; firstHit += m.tick - start; }
        if (e.t === 'kill' && e.killer === ids.A[0]) killed++;
        if (e.t === 'kill' && e.victim === ids.A[0]) died++;
      }
      if (!m.player(ids.A[0])!.alive || !m.player(ids.B[0])!.alive) break;
      ticks++;
      const s = sight(m, ids.A[0]);
      if (s === .5) { glimpses++; if ((inputs.get(ids.A[0])?.buttons ?? 0) & 1) fired++; }
    }
  }
  const pct = (a: number) => +(100 * a / Math.max(1, trials)).toFixed(1);
  return { trials, damagedPct: pct(damaged), killedPct: pct(killed), diedPct: pct(died),
    secondsToFirstHit: +(firstHit / Math.max(1, damaged) / TICK_HZ).toFixed(2),
    glimpseTickPct: +(100 * glimpses / Math.max(1, ticks)).toFixed(1), fireWhileGlimpsePct: +(100 * fired / Math.max(1, glimpses)).toFixed(1) };
}

const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  matches: { type: 'string', default: '18' }, smoke: { type: 'string', default: '60' }, seed: { type: 'string', default: '1' } } });
const policy = positionals[0];
console.log(JSON.stringify({ policy: policy.split('/').pop(), match: auditMatches(policy, Number(values.matches), Number(values.seed)),
  smokeEdge: smokeDuels(policy, Number(values.smoke), Number(values.seed)) }));
void ([] as Team[]);
