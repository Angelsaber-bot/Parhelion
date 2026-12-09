import { describe, expect, it } from 'vitest';
import { compareMidmatchPaths, midmatchCase } from '../scripts/arena-rl/midmatch-path-audit.ts';
import { bundledOpponent } from '../shared/ai/learnedOpponent.ts';
import { TICK_HZ } from '../shared/content.ts';

const p = (x: number, z = 0) => ({ x, z, y: 0 });
const left = [p(0), p(0, 2), p(-8, 2)];
const right = [p(0), p(0, 2), p(8, 2)];
const clues: [ReturnType<typeof p>, ReturnType<typeof p>] = [p(-8, 2), p(8, 2)];
const blocked = () => true;

describe('mid-match route changes after a second sighting', () => {
  it('requires two signal-directed routes on opposite sides of cover for three consecutive progress metres', () => {
    const success = compareMidmatchPaths(left, right, clues, blocked);
    expect(success.forkMetres).toBe(6);
    expect(success.advantageAtSixMetres).toBeGreaterThan(1);
    expect(compareMidmatchPaths(left, right, clues, () => false).forkMetres).toBeNull();
    expect(compareMidmatchPaths(left, right, clues, (a) => a.x <= -5 && a.x >= -6).forkMetres).toBeNull();
    const wrongWay = compareMidmatchPaths(right, left, clues, blocked);
    expect(wrongWay.forkMetres).toBeNull();
    expect(wrongWay.advantageAtSixMetres).toBeLessThan(0);
  });

  it('does not credit a stationary camera, different speeds on a shared route, or movement in one arm alone', () => {
    const stationary = compareMidmatchPaths([p(0), p(0)], [p(0), p(0)], clues, blocked);
    expect(stationary.matchedMetres).toBe(0);
    expect(stationary.forkMetres).toBeNull();
    const same = compareMidmatchPaths([p(0), p(1), p(8)], [p(0), p(3), p(12)], clues, blocked);
    expect(same.advantageAtSixMetres).toBe(0);
    expect(same.directedMetres).toBeNull();
    expect(compareMidmatchPaths(left, [p(0), p(0, 2)], clues, blocked).forkMetres).toBeNull();
  });

  it('intervenes after a moving approach, first sighting and blind gap; repeated no-cue controls stay identical', () => {
    const result = midmatchCase(bundledOpponent, bundledOpponent, 'homeward', 'A', 392071);
    expect(result.reason).toBeUndefined();
    expect(result.fixture!.tick).toBeGreaterThanOrEqual(4 * TICK_HZ);
    expect(result.fixture!.approachMetres).toBeGreaterThanOrEqual(8);
    expect(result.beforeCue).toMatch(/^[a-f0-9]{64}$/);
    expect(result.control!.directedMetres).toBeNull();
    expect(result.control!.forkMetres).toBeNull();
  }, 30000);
});
