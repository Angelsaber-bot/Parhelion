import { describe, expect, it } from 'vitest';
import { getMap, MAPS } from '../shared/maps/arenaMap.ts';
import { navFor } from '../shared/ai/botLocomotion.ts';
import { lanePath, openingLanes } from '../shared/ai/botObservation.ts';
import { openingFork } from '../scripts/arena-rl/opening-fork.ts';

describe('training credit for a cover-separated opening', () => {
  it('rewards a real corridor on every map and side, once per opening', () => {
    for (const { id } of MAPS) {
      const map = getMap(id), nav = navFor({ map });
      for (const team of ['A', 'B'] as const) {
        const lanes = openingLanes(map, team, 3);
        let forks = 0;
        for (const [i, start] of lanes.spawns.entries()) {
          const usual = lanePath(nav, lanes.fields[0], start).nodes;
          expect(openingFork(map, team, start, 3, 0)).toBeNull();
          for (let lane = 1; lane < lanes.fields.length; lane++) {
            if (!lanes.fromSpawn[lane][i]) continue;
            const control = openingFork(map, team, start, 3, lane);
            if (!control) continue;
            forks++;
            const selected = lanePath(nav, lanes.fields[lane], start).nodes;
            expect(usual.reduce((sum, p) => sum + control.advance(p), 0)).toBe(0);
            const trial = openingFork(map, team, start, 3, lane)!;
            const gains = selected.map(p => trial.advance(p));
            expect(gains.reduce((sum, n) => sum + n, 0)).toBeCloseTo(1, 8);
            expect(gains.filter(n => n > 0).length).toBeGreaterThan(1);
            for (const position of [...selected].reverse()) expect(trial.advance(position)).toBe(0);
          }
        }
        expect(forks, id + ' ' + team).toBeGreaterThan(0);
      }
    }
  }, 60_000);

  it('reserves most credit until the Suntemple A player rounds cover and continues', () => {
    const map = getMap('suntemple'), nav = navFor({ map });
    const { fields, spawns } = openingLanes(map, 'A', 3);
    const start = spawns[1], selected = lanePath(nav, fields[1], start).nodes;
    const usual = lanePath(nav, fields[0], start).nodes;
    const fork = openingFork(map, 'A', start, 3, 1)!;
    // The old target was the first point four metres away. Both approaches still
    // share open ground here. Standing on that point used to collect the entire reward.
    const outside = selected.findIndex(n => usual.every(p => Math.hypot(n.x - p.x, n.z - p.z) >= 4));
    expect(outside).toBeGreaterThan(0);
    let total = selected.slice(0, outside + 1).reduce((sum, p) => sum + fork.advance(p), 0);
    expect(total).toBeGreaterThan(0);
    expect(total).toBeLessThanOrEqual(.20001);
    expect(fork.advance(selected[outside])).toBe(0);
    const scores = [];
    for (const p of selected.slice(outside + 1)) {
      total += fork.advance(p);
      scores.push(total);
    }
    expect(scores.some(n => n > .2 && n < .99)).toBe(true);
    expect(total).toBeCloseTo(1, 8);
  });
});
