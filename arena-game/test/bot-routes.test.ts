import { describe, expect, it, vi } from 'vitest';
import { getMap } from '../shared/maps/arenaMap.ts';
import { navFor } from '../shared/ai/botLocomotion.ts';
import { seededRandom } from '../shared/ai/botNeuralControl.ts';
import { botObserver, enemyFront, openingLanes, teamOpeningLane, V5_FEATURES } from '../shared/ai/botObservation.ts';
import { bundledOpponent, learnedOpponent, opponentWithLaneRandom } from '../shared/ai/learnedOpponent.ts';
import { lineOfSight, type Vec3 } from '../shared/physics/map.ts';
import { Match } from '../shared/match.ts';
import { parseNeuralPolicy } from '../shared/ai/neuralPolicy.ts';
import { createMatch, retreatController, scriptedController } from '../scripts/arena-rl/env.ts';

const MAPS = ['homeward', 'aster', 'camlann', 'blackflag', 'frostcourt', 'sakura', 'lishan', 'suntemple', 'orleans'];
const FRONT_DISTANCE = V5_FEATURES.indexOf('front.distance');
const MEMORY = V5_FEATURES.indexOf('memory.recency');

function live(map = 'aster') {
  const m = new Match(getMap(map), '1v1');
  m.addPlayer('pilot', { name: 'pilot', team: 'A', char: 2, skins: [], bot: true, loadout: ['lumen', 'longnight', 'blade'], utility: 'frag' });
  m.addPlayer('rival', { name: 'rival', team: 'B', char: 3, skins: [], bot: true, loadout: ['corona', 'firefly', 'polearm'], utility: 'smoke' });
  m.phase = 'countdown'; m.phaseT = 1; m.step(); m.snapshot();
  return m;
}

/** Put the rival where the pilot cannot see it. */
function hide(m: Match) {
  const nav = navFor(m), pilot = m.player('pilot')!, rival = m.player('rival')!;
  const eye: Vec3 = [pilot.x, pilot.y + m.map.eye, pilot.z];
  const spot = nav.nodes.find(n => Math.hypot(n.x - pilot.x, n.z - pilot.z) > 12 &&
    !lineOfSight(m.map, eye, [n.x, n.y + 1.1, n.z]) && !lineOfSight(m.map, eye, [n.x, n.y + 1.6, n.z]))!;
  Object.assign(rival, { x: spot.x, y: spot.y, z: spot.z });
}

describe('opening lanes and match memory', () => {
  it('finds other routes to the enemy side on every map, with the shortest route first', () => {
    for (const name of MAPS) {
      const map = getMap(name);
      for (const team of ['A', 'B'] as const) {
        const lanes = openingLanes(map, team, 3);
        expect(lanes.fields[0]).toBe(enemyFront(map, team));
        // Every spawn keeps the shortest route and has at least one real alternative.
        for (let spawn = 0; spawn < lanes.spawns.length; spawn++) {
          expect(lanes.fromSpawn[0][spawn]).toBe(true);
          expect(lanes.fromSpawn.filter(valid => valid[spawn]).length, `${name} ${team} spawn ${spawn}`).toBeGreaterThanOrEqual(2);
        }
      }
    }
  });

  it('opens on the drawn lane and returns to the shortest route once the bot learns about the enemy', () => {
    const m = live('suntemple');
    hide(m);
    const pilot = m.player('pilot')!;
    // A team keeps the lane its first bot drew for the whole match, so each draw gets a match of its own.
    const route = (draw: number, hurt = false) => {
      const m = live('suntemple');
      hide(m);
      const pilot = m.player('pilot')!;
      const observer = botObserver(seededRandom(3), { openingLanes: 3, laneRandom: () => draw });
      observer.tick(m, pilot);
      const first = observer.observe(m, pilot)[FRONT_DISTANCE];
      if (hurt) { pilot.hp -= 10; observer.tick(m, pilot); pilot.hp += 10; }
      return [first, observer.observe(m, pilot)[FRONT_DISTANCE]];
    };
    const plain = botObserver(seededRandom(3));
    plain.tick(m, pilot);
    const shortest = plain.observe(m, pilot)[FRONT_DISTANCE];
    expect(route(0)[0]).toBe(shortest);
    // Another lane is a longer walk, reported in metres like the shortest route (not the field's penalised cost).
    const lane = route(.99)[0];
    expect(lane).toBeGreaterThan(shortest);
    expect(lane).toBeLessThanOrEqual(Math.min(1, shortest * 1.6 + .02));
    // A hit ends the opening for the rest of the match.
    expect(route(.99, true)[1]).toBe(shortest);
  });

  it('recovers its approach after repeated exchanges in the same life and after respawn', () => {
    const m = live('aster');
    const pilot = m.player('pilot')!;
    const observer = botObserver(seededRandom(3), {
      openingLanes: 3, lanesPerLife: true, liveSearchFront: true, laneRandom: () => .99,
    });
    for (let exchange = 0; exchange < 7; exchange++) {
      if (exchange % 2 === 1) m.respawnNow('pilot');
      hide(m);
      observer.tick(m, pilot);
      observer.observe(m, pilot);
      expect(observer.flanks().plan).toBe('lane');
      pilot.hp--;
      observer.tick(m, pilot);
      observer.observe(m, pilot);
      expect(observer.flanks().plan).toBeNull();
      m.tick += 240;
      observer.tick(m, pilot);
      observer.observe(m, pilot);
      expect(observer.flanks().plan).toBe('lane');
    }
  });

  it('offers the surviving duelist another approach after a confirmed kill', () => {
    const m = live('aster');
    hide(m);
    const pilot = m.player('pilot')!;
    const draw = vi.fn().mockReturnValueOnce(0).mockReturnValue(.99);
    const observer = botObserver(seededRandom(3), {
      openingLanes: 3, lanesPerLife: true, liveSearchFront: true, laneRandom: draw,
    });
    observer.tick(m, pilot);
    observer.observe(m, pilot);
    expect(observer.flanks().plan).toBeNull();
    m.slots.get('pilot')!.kills++;
    observer.tick(m, pilot);
    observer.observe(m, pilot);
    observer.tick(m, pilot);
    observer.observe(m, pilot);
    expect(draw).toHaveBeenCalledTimes(2);
    expect(observer.flanks().plan).toBe('lane');
  });

  it('reports a non-shortest opening lane as the followed route plan, in the walking metres the route input reads', () => {
    const m = live('suntemple');
    hide(m);
    const pilot = m.player('pilot')!, home = { x: pilot.x, z: pilot.z };
    const nav = navFor(m), meters = enemyFront(m.map, 'A')[nav.nearest(pilot.x, pilot.y, pilot.z)!.id];
    const opened = (draw: number, match = m, seat = pilot) => {
      const observer = botObserver(seededRandom(3), { openingLanes: 3, laneRandom: () => draw });
      observer.tick(match, seat);
      return { observer, distance: observer.observe(match, seat)[FRONT_DISTANCE] };
    };
    // The shortest lane is no plan of its own. (Drawn in a match of its own: a team keeps its first draw.)
    const shortestMatch = live('suntemple');
    hide(shortestMatch);
    expect(opened(0, shortestMatch, shortestMatch.player('pilot')!).observer.flanks()).toMatchObject({ active: false, plan: null, left: 0 });
    const { observer, distance } = opened(.99), start = observer.flanks();
    expect(start).toMatchObject({ active: false, plan: 'lane' });
    expect(distance).toBeCloseTo(Math.min(1, start.left / 80), 9);
    // Walking meters along the lane, not the lane field's penalised cost: no shorter than the shortest route and
    // within the detour a lane may take.
    expect(start.left).toBeGreaterThanOrEqual(meters - 1e-6);
    expect(start.left).toBeLessThan(1.6 * meters + 4);
    // Following the route input shortens it.
    const at = V5_FEATURES.indexOf('front.sin');
    for (let i = 0; i < 30; i++) {
      const f = observer.observe(m, pilot), yaw = pilot.yaw + Math.atan2(f[at], f[at + 1]);
      Object.assign(pilot, { x: pilot.x - Math.sin(yaw) * .5, z: pilot.z - Math.cos(yaw) * .5 });
      observer.tick(m, pilot);
    }
    observer.observe(m, pilot);
    expect(observer.flanks().plan).toBe('lane');
    expect(observer.flanks().left).toBeLessThan(start.left - 8);
    // Once the opening ends, no plan is followed.
    pilot.hp -= 10; observer.tick(m, pilot); pilot.hp += 10;
    observer.observe(m, pilot);
    expect(observer.flanks()).toMatchObject({ plan: null, left: 0 });
    Object.assign(pilot, home);
  });

  it('remembers the last sighting across a death only with match memory', () => {
    const m = live('aster');
    const pilot = m.player('pilot')!, rival = m.player('rival')!;
    const nav = navFor(m), eye: Vec3 = [pilot.x, pilot.y + m.map.eye, pilot.z];
    const spot = nav.nodes.find(n => {
      const d = Math.hypot(n.x - pilot.x, n.z - pilot.z);
      return d > 6 && d < 15 && Math.abs(n.y - pilot.y) < .3 && lineOfSight(m.map, eye, [n.x, n.y + 1.1, n.z]) &&
        lineOfSight(m.map, eye, [n.x, n.y + 1.6, n.z]);
    })!;
    Object.assign(rival, { x: spot.x, y: spot.y, z: spot.z });
    pilot.yaw = Math.atan2(-(spot.x - pilot.x), -(spot.z - pilot.z));
    pilot.pitch = Math.atan2(spot.y + 1.2 - eye[1], Math.hypot(spot.x - pilot.x, spot.z - pilot.z));
    const afterDeath = (matchMemory: boolean) => {
      const observer = botObserver(() => .99, { aimError: false, matchMemory });
      for (let i = 0; i < 4; i++) { observer.tick(m, pilot); observer.observe(m, pilot); }
      hide(m);
      const lifeId = pilot.lifeId;
      pilot.lifeId++; observer.reset();
      observer.tick(m, pilot);
      const after = observer.observe(m, pilot), recency = after[MEMORY];
      const previous = V5_FEATURES.indexOf('priorLife.sin');
      expect(Math.hypot(after[previous], after[previous + 1])).toBeCloseTo(matchMemory ? 1 : 0);
      expect(after.slice(previous - 2, previous)).toEqual([0, 0]);
      if (matchMemory) {
        m.phaseT = 1;
        m.step();
        m.rematch();
        while (m.phase !== 'live') m.step();
        hide(m);
        observer.tick(m, pilot);
        const rematch = observer.observe(m, pilot);
        expect(rematch[MEMORY]).toBe(0);
        expect(rematch.slice(previous - 2, previous + 2)).toEqual([0, 0, 0, 0]);
      }
      pilot.lifeId = lifeId; Object.assign(rival, { x: spot.x, y: spot.y, z: spot.z });
      return recency;
    };
    expect(afterDeath(false)).toBe(0);
    expect(afterDeath(true)).toBeGreaterThan(0);
  });

  it('never lets a hidden enemy position change the observation, with lanes and match memory on', () => {
    const m = live('frostcourt');
    const nav = navFor(m), pilot = m.player('pilot')!, rival = m.player('rival')!;
    const eye: Vec3 = [pilot.x, pilot.y + m.map.eye, pilot.z];
    const hidden = nav.nodes.filter(n => n.links.length >= 4 && Math.hypot(n.x - pilot.x, n.z - pilot.z) > 8 &&
      !lineOfSight(m.map, eye, [n.x, n.y + 1.1, n.z]) && !lineOfSight(m.map, eye, [n.x, n.y + 1.6, n.z]));
    const views = [hidden[0], hidden[Math.floor(hidden.length / 2)], hidden.at(-1)!].map(n => {
      Object.assign(rival, { x: n.x, y: n.y, z: n.z });
      const observer = botObserver(seededRandom(5), { openingLanes: 3, matchMemory: true });
      observer.tick(m, pilot);
      return observer.observe(m, pilot);
    });
    expect(views[1]).toEqual(views[0]);
    expect(views[2]).toEqual(views[0]);
  });

  it('lost-contact drill: the rival starts in sight, then walks out of the learner\'s view and waits', () => {
    let drills = 0, hidden = 0;
    for (const [map, seed] of [['aster', 11], ['camlann', 12], ['orleans', 13], ['sakura', 14], ['blackflag', 15], ['lishan', 16]] as const) {
      const idle = { think(m: Match, id: string) {
        const p = m.player(id)!;
        return { seq: 0, view: m.tick, yaw: p.yaw, pitch: p.pitch, mx: 0, mz: 0, buttons: 0, weapon: p.weaponSlot };
      } };
      const { match: m, ids, retreat } = createMatch({ map, layout: '1v1', team: 'A', seconds: 20, clockStart: 18000, seed,
        opponent: { kind: 'scripted', skill: 'normal' }, opponentName: 'rule', encounter: true, lostContact: true }, () => idle);
      if (!retreat) continue;
      drills++;
      const pilot = m.player(ids.A[0])!, rival = m.player(ids.B[0])!;
      const eye = (p: typeof pilot): Vec3 => [p.x, p.y + m.map.eye, p.z];
      expect(lineOfSight(m.map, eye(pilot), eye(rival))).toBe(true);
      m.slots.get(ids.B[0])!.controller = retreatController(retreat, 30);
      for (let t = 0; t < 5 * 60; t++) m.step();
      const goal = retreat.at(-1)!;
      expect(Math.hypot(rival.x - goal.x, rival.z - goal.z)).toBeLessThan(1);
      if (!lineOfSight(m.map, eye(pilot), [rival.x, rival.y + 1.1, rival.z])) hidden++;
    }
    expect(drills).toBeGreaterThanOrEqual(5);
    expect(hidden).toBeGreaterThanOrEqual(drills - 1);
  });

  it('long-range starts put the teams 30-60 m apart with a clear line', () => {
    const idle = { think(m: Match, id: string) {
      const p = m.player(id)!;
      return { seq: 0, view: m.tick, yaw: p.yaw, pitch: p.pitch, mx: 0, mz: 0, buttons: 0, weapon: p.weaponSlot };
    } };
    for (const [map, seed] of [['homeward', 3], ['camlann', 4], ['orleans', 5], ['lishan', 6]] as const) {
      const { match: m, ids } = createMatch({ map, layout: '1v1', team: 'A', seconds: 20, clockStart: 18000, seed,
        opponent: { kind: 'scripted', skill: 'normal' }, opponentName: 'rule', encounter: true, far: true }, () => idle);
      const a = m.player(ids.A[0])!, b = m.player(ids.B[0])!;
      const d = Math.hypot(a.x - b.x, a.z - b.z);
      expect(d, map).toBeGreaterThanOrEqual(30);
      expect(d, map).toBeLessThanOrEqual(60);
      expect(lineOfSight(m.map, [a.x, a.y + m.map.eye, a.z], [b.x, b.y + m.map.eye, b.z]), map).toBe(true);
    }
  });

  it('teammates follow the opening lane their team drew', () => {
    const pair = () => {
      const match = new Match(getMap('suntemple'), '2v2');
      for (const [id, team, char] of [['a0', 'A', 2], ['a1', 'A', 3], ['b0', 'B', 2], ['b1', 'B', 3]] as const)
        match.addPlayer(id, { name: id, team, char, skins: [], bot: true, loadout: ['lumen', 'longnight', 'blade'], utility: 'frag' });
      match.phase = 'countdown'; match.phaseT = 1; match.step(); match.snapshot();
      return match;
    };
    const m = pair();
    const [first, second] = [m.player('a0')!, m.player('a1')!];
    const drawFirst = botObserver(seededRandom(1), { openingLanes: 3, laneRandom: () => .99 });
    drawFirst.tick(m, first); drawFirst.observe(m, first);
    const lane = teamOpeningLane(m, 'A');
    expect(lane).toBeGreaterThan(0);
    // Alone, a draw of 0 would open on the shortest route; as a teammate it follows the team's lane.
    const follower = botObserver(seededRandom(2), { openingLanes: 3, laneRandom: () => 0 });
    follower.tick(m, second);
    const followed = follower.observe(m, second)[FRONT_DISTANCE];
    const alone = botObserver(seededRandom(2), { openingLanes: 3, laneRandom: () => 0 });
    const other = pair();
    const twin = other.player('a1')!;
    Object.assign(twin, { x: second.x, y: second.y, z: second.z, yaw: second.yaw });
    alone.tick(other, twin);
    expect(alone.observe(other, twin)[FRONT_DISTANCE]).not.toBe(followed);
    expect(teamOpeningLane(other, 'A')).toBe(0);
  });

  it('can retain or change a later-life route, and nearby squad respawns share the proposal', () => {
    const match = new Match(getMap('suntemple'), '2v2');
    for (const [id, team] of [['one', 'A'], ['two', 'A'], ['other', 'B']] as const) {
      match.addPlayer(id, { name: id, team, char: 2, skins: [], bot: true, loadout: ['lumen', 'longnight', 'blade'], utility: 'frag' });
    }
    match.phase = 'countdown'; match.phaseT = 1; match.step();
    const draws = [0, 0, .99];
    let count = 0;
    const leader = botObserver(seededRandom(3), { openingLanes: 3, lanesPerLife: true, laneRandom: () => draws[count++] });
    const teammate = botObserver(seededRandom(4), { openingLanes: 3, lanesPerLife: true, laneRandom: () => { throw Error('expected shared draw'); } });
    const see = (observer: typeof leader, id: string) => {
      const seat = match.player(id)!;
      observer.tick(match, seat); observer.observe(match, seat);
      return observer.flanks().plan;
    };
    expect(see(leader, 'one')).toBe(null);
    see(teammate, 'two');
    match.respawnNow('one'); match.respawnNow('two');
    expect(see(leader, 'one')).toBe(null); // The previous route still has positive weight.
    expect(see(teammate, 'two')).toBe(null);
    match.respawnNow('one'); match.respawnNow('two');
    expect(see(leader, 'one')).toBe('lane');
    see(teammate, 'two');
    expect(count).toBe(3);
  });

  it('reduces consecutive opening suggestions in a rematch without forbidding them or sharing history between rooms', () => {
    const m = live('suntemple');
    function opening(match: Match, draw: number) {
      hide(match);
      const seat = match.player('pilot')!;
      const observer = botObserver(seededRandom(5), { openingLanes: 3, lanesPerLife: true, laneRandom: () => draw });
      observer.tick(match, seat);
      observer.observe(match, seat);
      return teamOpeningLane(match, seat.team);
    }
    function rematch() {
      m.phaseT = 1; m.step(); m.rematch();
      while (m.phase !== 'live') m.step();
    }
    expect(opening(m, 0)).toBe(0);
    rematch();
    expect(opening(m, 0)).toBe(0);
    rematch();
    const seat = m.player('pilot')!, nav = navFor(m), point = nav.nearest(seat.x, seat.y, seat.z)!;
    const lanes = openingLanes(m.map, seat.team, 3);
    let nearest = 0;
    for (let i = 1; i < lanes.spawns.length; i++) {
      const distance = (index: number) => Math.hypot(lanes.spawns[index].x - point.x, lanes.spawns[index].z - point.z);
      if (distance(i) < distance(nearest)) nearest = i;
    }
    const count = lanes.fromSpawn.filter(valid => valid[nearest]).length;
    const draw = (.5 / count) + (.5 / (2 * count - 1));
    expect(opening(m, draw)).toBeGreaterThan(0);
    expect(opening(live('suntemple'), 0)).toBe(0);
  });

  it('keeps team opening draws compatible with release 7 rematches', () => {
    const m = live('suntemple');
    const draws = [0, .99];
    let drawn = 0;
    const model = { ...bundledOpponent, release: 7, observe: { lanes: 3, memory: 'match' as const } };
    m.slots.get('pilot')!.controller = opponentWithLaneRandom(model, () => draws[drawn++]);
    hide(m);
    m.step();
    expect(teamOpeningLane(m, 'A')).toBe(0);
    m.respawnNow('pilot');
    hide(m);
    m.step();
    expect(drawn).toBe(draws.length - 1);
    m.phaseT = 1;
    m.step();
    m.rematch();
    while (m.phase !== 'live') m.step();
    hide(m);
    m.step();
    expect(drawn).toBe(draws.length);
    expect(teamOpeningLane(m, 'A')).toBeGreaterThan(0);
  });

  it('runs released navigation without allocating a lane on spawn, respawn or rematch', () => {
    const match = live('suntemple');
    const actor = learnedOpponent(bundledOpponent);
    const check = () => {
      hide(match);
      actor.think(match, 'pilot');
      expect(teamOpeningLane(match, 'A')).toBeUndefined();
    };
    check(); match.respawnNow('pilot'); check();
    match.phaseT = 1; match.step(); match.rematch();
    while (match.phase !== 'live') match.step();
    check();
  });

  it('draws live perception and action randomness once per round, even for a reused seat', () => {
    const m = live('sakura');
    const model = { ...bundledOpponent, observe: undefined, play: { sample: true, axisStd: .2 } };
    const random = vi.spyOn(Math, 'random').mockReturnValueOnce(.25).mockReturnValueOnce(.75);
    try {
      const actor = learnedOpponent(model);
      const first = actor.think(m, 'pilot');
      expect(learnedOpponent(model).think(m, 'pilot')).toEqual(first);
      m.player('pilot')!.lifeId++;
      actor.think(m, 'pilot');
      expect(random).toHaveBeenCalledTimes(1);
      m.roundKey = {};
      const other = actor.think(m, 'pilot');
      expect([other.mx, other.mz]).not.toEqual([first.mx, first.mz]);
      expect(random).toHaveBeenCalledTimes(2);
      const pinned = opponentWithLaneRandom(model, () => .25).think(m, 'pilot');
      m.roundKey = {};
      expect(opponentWithLaneRandom(model, () => .25).think(m, 'pilot')).toEqual(pinned);
      expect(random).toHaveBeenCalledTimes(2);
    } finally {
      random.mockRestore();
    }
  });

  it('accepts observation options only in their known form', () => {
    const raw = JSON.parse(JSON.stringify(bundledOpponent));
    expect(parseNeuralPolicy({ ...raw, observe: { lanes: 3, memory: 'match' } })?.observe).toEqual({ lanes: 3, memory: 'match' });
    expect(parseNeuralPolicy({ ...raw, observe: { lanes: 9 } })).toBeUndefined();
    expect(parseNeuralPolicy({ ...raw, observe: { lanes: 3, extra: 1 } })).toBeUndefined();
    expect(parseNeuralPolicy({ ...raw, observe: { memory: 'forever' } })).toBeUndefined();
    delete raw.observe;
    expect(parseNeuralPolicy(raw)?.observe).toBeUndefined();
  });
});


it('moves along nearby geometry and changes travel direction in live simulated matches', () => {
  const totals = { jumps: 0, dashes: 0, coverEntries: 0, wallMeters: 0, turns: 0 };
  for (const map of ['aster', 'frostcourt', 'sakura', 'blackflag']) for (const seed of [1661, 4927, 8107]) {
    const { match } = createMatch({ map, layout: '1v1', team: 'B', clockStart: 5400, seconds: 90, seed,
      opponent: { kind: 'scripted', skill: 'normal' }, opponentName: 'normal' },
      (_, side, s) => side === 'B' ? opponentWithLaneRandom(bundledOpponent, seededRandom(s)) : scriptedController('normal', s));
    let prior: { life: number; x: number; z: number; wall: boolean; dx: number; dz: number } | undefined;
    let hit: { life: number; tick: number; x: number; z: number; eye: Vec3 } | undefined;
    while (match.phase === 'live') {
      match.step();
      const p = match.player('B0')!, a = match.player('A0')!, events = match.snapshot().events;
      if (!p.alive) { prior = undefined; hit = undefined; continue; }
      const chest: Vec3 = [p.x, p.y + (p.crouched ? .65 : 1.1), p.z];
      if (!a.alive || hit?.life !== p.lifeId || match.tick - hit.tick > 180) hit = undefined;
      if (hit && Math.hypot(p.x - hit.x, p.z - hit.z) > 1.5 && !lineOfSight(match.map, hit.eye, chest)) {
        totals.coverEntries++; hit = undefined;
      }
      for (const e of events) {
        if (e.t === 'fx' && e.id === p.id) {
          if (e.kind === 'jump') totals.jumps++;
          if (e.kind === 'dash') totals.dashes++;
        }
        if (e.t === 'hit' && e.victim === p.id && e.shooter === a.id && a.alive) {
          const eye: Vec3 = [a.x, a.y + (a.crouched ? 1.05 : 1.6), a.z];
          if (lineOfSight(match.map, eye, chest)) hit = { eye, life: p.lifeId, tick: match.tick, x: p.x, z: p.z };
        }
      }
      if (match.tick % 30) continue;
      const wall = Array.from({ length: 8 }, (_, i) => i * Math.PI / 4).some(angle =>
        !lineOfSight(match.map, chest, [p.x + 2 * Math.cos(angle), chest[1], p.z + 2 * Math.sin(angle)]));
      const dx = prior ? p.x - prior.x : 0, dz = prior ? p.z - prior.z : 0, length = Math.hypot(dx, dz);
      if (prior?.life === p.lifeId && length > .85) {
        if (prior.wall && wall) totals.wallMeters += length;
        const previousLength = Math.hypot(prior.dx, prior.dz);
        if (previousLength > .85 && dx * prior.dx + dz * prior.dz < .707 * previousLength * length) totals.turns++;
      }
      prior = { life: p.lifeId, x: p.x, z: p.z, dx, dz, wall };
    }
  }
  console.info('Arena traversal over 12 seeded matches', totals);
  for (const count of Object.values(totals)) expect(count).toBeGreaterThan(0);
}, 240_000);

it('can jump and dash in ordinary travel before any opponent appears', () => {
  let jumps = 0, dashes = 0, openings = 0, varied = 0, progress = 0, turns = 0;
  const gaps: number[] = [];
  let repeated = 0;
  for (const map of MAPS) for (const team of ['A', 'B'] as const) for (const seed of [3199, 8677]) {
    const { match, ids } = createMatch({ map, layout: '1v1', team, seconds: 30, clockStart: 1800, seed,
      opponent: { kind: 'scripted', skill: 'normal' }, opponentName: 'absent' },
      (_, side, s) => side === team ? opponentWithLaneRandom(bundledOpponent, seededRandom(s)) : scriptedController('normal', s));
    const rival = match.slots.get(ids[team === 'A' ? 'B' : 'A'][0])!;
    rival.state.alive = false;
    rival.respawn = 1800;
    const p = match.player(ids[team][0])!, x0 = p.x, z0 = p.z;
    let movingTicks = 0, last = 0, actions = 0;
    let acted = false, reach = 0, x = x0, z = z0, dx = 0, dz = 0;
    for (let tick = 1; tick <= 720; tick++) {
      match.step();
      if (Math.hypot(p.vx, p.vz) >= 1) movingTicks++;
      let usedKey = false;
      for (const e of match.snapshot().events) {
        if (e.t !== 'fx' || e.id !== p.id || Math.hypot(p.vx, p.vz) < 1) continue;
        if (e.kind === 'jump') { jumps++; acted = usedKey = true; }
        if (e.kind === 'dash') { dashes++; acted = usedKey = true; }
      }
      if (usedKey) { gaps.push((movingTicks - last) / 60); last = movingTicks; actions++; }
      reach = Math.max(reach, Math.hypot(p.x - x0, p.z - z0));
      if (tick % 30 === 0) {
        const nx = p.x - x, nz = p.z - z;
        const a = Math.hypot(dx, dz), b = Math.hypot(nx, nz);
        if (a > .85 && b > .85 && nx * dx + nz * dz < .707 * a * b) turns++;
        dx = nx; dz = nz; x = p.x; z = p.z;
      }
    }
    gaps.push((movingTicks - last) / 60);
    if (actions >= 4) repeated++;
    openings++; varied += Number(acted); progress += reach;
  }
  gaps.sort((a, b) => a - b);
  const p90 = gaps[Math.floor(.9 * gaps.length)];
  console.info('Travel before contact', { openings, varied, repeated, p90, jumps, dashes, turns, meanReach: progress / openings });
  expect(repeated).toBeGreaterThanOrEqual(openings * .8);
  expect(p90).toBeLessThan(4);
  expect(turns / openings).toBeGreaterThan(4);
  expect(progress / openings).toBeGreaterThan(35);
  expect(jumps / openings).toBeGreaterThan(3);
  expect(dashes / openings).toBeGreaterThan(3);
}, 120_000);

it('changes position and still lands hits during exchanges of fire', () => {
  let ticks = 0, jumps = 0, dashes = 0, sideTicks = 0, reversals = 0, followupHits = 0, shots = 0;
  for (const map of ['aster', 'sakura', 'blackflag', 'frostcourt']) for (const seed of [401, 2081, 9011, 12321, 30449, 61837]) {
    const { match } = createMatch({ map, layout: '1v1', team: 'B', seconds: 24, clockStart: 1440, seed, encounter: true,
      opponent: { kind: 'scripted', skill: 'normal' }, opponentName: 'normal' },
      (_, side, s) => side === 'B' ? opponentWithLaneRandom(bundledOpponent, seededRandom(s)) : scriptedController('normal', s));
    const p = match.player('B0')!, rival = match.player('A0')!;
    let own = -Infinity, other = -Infinity, maneuver = -Infinity, direction = 0, life = '', lastSide = -Infinity;
    while (match.phase === 'live') {
      match.step();
      const events = match.snapshot().events, pair = p.lifeId + '/' + rival.lifeId;
      if (life !== pair || !p.alive || !rival.alive) {
        own = other = maneuver = lastSide = -Infinity; direction = 0; life = pair;
      }
      if (!p.alive || !rival.alive) continue;
      for (const e of events) if (e.t === 'shot') {
        if (e.id === p.id) own = match.tick;
        if (e.id === rival.id) other = match.tick;
      }
      if (match.tick - Math.min(own, other) > 90) { direction = 0; continue; }
      ticks++;
      const x = rival.x - p.x, z = rival.z - p.z;
      const lateral = (p.vx * z - p.vz * x) / Math.max(.1, Math.hypot(x, z));
      if (Math.abs(lateral) > 2) {
        sideTicks++;
        if (direction === -Math.sign(lateral) && match.tick - lastSide < 45) { reversals++; maneuver = match.tick; }
        direction = Math.sign(lateral); lastSide = match.tick;
      }
      for (const e of events) {
        if (e.t === 'fx' && e.id === p.id && Math.hypot(p.vx, p.vz) > 1) {
          if (e.kind === 'jump') { jumps++; maneuver = match.tick; }
          if (e.kind === 'dash') { dashes++; maneuver = match.tick; }
        }
        if (e.t === 'shot' && e.id === p.id) shots++;
        if (e.t === 'hit' && e.shooter === p.id && e.victim === rival.id && e.cause === 'gun' && match.tick - maneuver <= 60) followupHits++;
      }
    }
  }
  console.info('Movement during two-sided gunfire', { ticks, jumps, dashes, sideTicks, reversals, followupHits, shots });
  expect(ticks).toBeGreaterThan(1800);
  expect(sideTicks / ticks).toBeGreaterThan(.48);
  expect(reversals * 600 / ticks).toBeGreaterThan(3);
  expect(jumps * 600 / ticks).toBeGreaterThan(3);
  expect(dashes * 600 / ticks).toBeGreaterThan(3);
  expect(followupHits).toBeGreaterThan(10);
}, 120_000);
