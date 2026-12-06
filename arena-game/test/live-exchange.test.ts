import { describe, expect, it } from 'vitest';
import { LiveExchange } from '../scripts/arena-rl/live-exchange.ts';

const body = (x: number, lifeId = 1) => ({ x, y: 0, z: 0, alive: true, lifeId });
const mean = [.1, .2, .3, .4], sigma = [0, 0, .3, .3];

describe('mid-route neural rival movement sampling', () => {
  it('preserves the normal opening, requires a clear sighting after real travel, and resets on death', () => {
    const duel = new LiveExchange(0, 74);
    duel.afterStep(1, body(0), body(10), [1], [0, 0], 0, 0);
    duel.afterStep(20, body(2), body(10), [1], [0, 0], 0, 0);
    duel.afterStep(40, body(7), body(10), [.5], [0, 0], 0, 0);
    expect(duel.movement(41, mean, sigma)).toBeUndefined();
    duel.afterStep(48, body(7), body(10), [1], [0, 0], 10, 13);
    expect(duel.movement(49, mean, sigma)).toHaveLength(2);
    duel.afterStep(50, body(7), { ...body(10), alive: false }, [0], [0, 0], 52, 20);
    expect(duel.movement(51, mean, sigma)).toBeUndefined();
    expect(duel.report.start).toBe(48);
    expect([duel.report.dealt, duel.report.taken]).toEqual([42, 7]);
  });

  it('branches around freshly computed neural means and stops after five seconds', () => {
    const arms = [new LiveExchange(0, 51), new LiveExchange(1, 51)];
    for (const duel of arms) {
      duel.afterStep(1, body(0), body(10), [0], [0, 0], 0, 0);
      duel.afterStep(49, body(5), body(10), [1], [0, 0], 0, 0);
    }
    const [a, b] = arms.map(x => x.movement(50, mean, sigma)!);
    expect(a).not.toEqual(b);
    expect(a[0] + b[0]).toBeCloseTo(2 * mean[2]);
    expect(a[1] + b[1]).toBeCloseTo(2 * mean[3]);
    expect(arms[0].movement(52, [0, 0, 2.3, -.6], sigma)![0] - a[0]).toBeCloseTo(2);
    arms[0].afterStep(349, body(7), body(10), [0], [0, 0], 0, 0);
    expect(arms[0].movement(350, mean, sigma)).toBeUndefined();
  });
});
