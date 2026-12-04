import { describe, expect, it } from 'vitest';
import { getMap } from '../shared/arenaMap.ts';
import { navFor } from '../shared/botLocomotion.ts';
import { seededRandom } from '../shared/botNeuralControl.ts';
import { botObserver, enemyFront, openingLanes, V5_FEATURES } from '../shared/botObservation.ts';
import { bundledOpponent } from '../shared/learnedOpponent.ts';
import { lineOfSight, type Vec3 } from '../shared/map.ts';
import { Match } from '../shared/match.ts';
import { parseNeuralPolicy } from '../shared/neuralPolicy.ts';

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
    const route = (draw: number, hurt = false) => {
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
      const recency = observer.observe(m, pilot)[MEMORY];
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

  it('accepts observation options only in their known form', () => {
    const raw = JSON.parse(JSON.stringify(bundledOpponent));
    expect(parseNeuralPolicy({ ...raw, observe: { lanes: 3, memory: 'match' } })?.observe).toEqual({ lanes: 3, memory: 'match' });
    expect(parseNeuralPolicy({ ...raw, observe: { lanes: 9 } })).toBeUndefined();
    expect(parseNeuralPolicy({ ...raw, observe: { lanes: 3, extra: 1 } })).toBeUndefined();
    expect(parseNeuralPolicy({ ...raw, observe: { memory: 'forever' } })).toBeUndefined();
    expect(parseNeuralPolicy(raw)?.observe).toBeUndefined();
  });
});
