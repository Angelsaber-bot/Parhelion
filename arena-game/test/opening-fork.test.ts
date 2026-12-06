import { describe, expect, it } from 'vitest';
import { getMap, MAPS } from '../shared/arenaMap.ts';
import { navFor } from '../shared/botLocomotion.ts';
import { lanePath, openingLanes } from '../shared/botObservation.ts';
import { openingFork } from '../scripts/arena-rl/opening-fork.ts';

describe('training credit for a distinct opening branch', () => {
  it('credits the selected branch and gives zero for every point on the shortest route', () => {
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
            const fork = openingFork(map, team, start, 3, lane);
            if (!fork) continue;
            forks++;
            for (const position of usual) expect(fork.advance(position)).toBe(0);
            expect(fork.advance({ ...fork.target, y: fork.target.y + 2 })).toBe(0);
            const selected = lanePath(nav, lanes.fields[lane], start).nodes;
            expect(selected.reduce((sum, p) => sum + fork.advance(p), 0)).toBeCloseTo(1, 8);
            for (const position of [...selected].reverse()) expect(fork.advance(position)).toBe(0);
          }
        }
        expect(forks, id + ' ' + team).toBeGreaterThan(0);
      }
    }
  });
});
