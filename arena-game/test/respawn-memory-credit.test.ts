import { describe, expect, it } from 'vitest';
import { respawnMemoryCredit } from '../scripts/arena-rl/respawn-memory-credit.ts';

const pose = (lifeId: number, x: number, z: number, yaw = 0) => ({ lifeId, x, z, yaw });
const clear = [1, 0, 0, 10 / 45], hidden = [0, 0, 0, 0];
const oldView = pose(1, 0, 0), spawn = pose(2, 12, -10);
const flank = pose(2, 10, -10, Math.PI / 2);

function exposure(old = clear, spawnTick = 200, memory = true) {
  const credit = respawnMemoryCredit(.15);
  credit.step(0, oldView, old, true);
  credit.step(spawnTick, spawn, hidden, memory);
  return credit;
}

describe('training after a 1v1 respawn', () => {
  it('requires actual reacquisition and rewards an alternate angle at most once in a match', () => {
    const credit = exposure();
    expect(credit.step(250, flank, hidden, true)).toBe(0);
    expect(credit.step(260, flank, clear, true)).toBe(.15);
    expect(credit.step(270, flank, clear, true)).toBe(0);
    credit.step(480, pose(3, 12, -10), hidden, true);
    expect(credit.stats).toEqual({ respawns: 2, opportunities: 1, paid: 1, reward: .15 });
    expect(exposure().step(260, pose(2, 0, 4), clear, true)).toBe(.075);
  });

  it('uses the ordinary reacquisition credit when either viewing angle is undefined', () => {
    expect(exposure().step(260, pose(2, 0, -10), clear, true)).toBe(.075);
    expect(exposure([1, 0, 0, 0]).step(260, pose(2, 0, 10), clear, true)).toBe(.075);
  });

  it('rejects a glimpse, clipped range, stale sighting, missing memory and short or unrelated returns', () => {
    for (const credit of [exposure([.5, 0, 0, .3]), exposure([1, 0, 0, 1]), exposure(clear, 800),
      exposure(clear, 200, false)]) {
      expect(credit.stats.opportunities).toBe(0);
      expect(credit.step(850, flank, clear, true)).toBe(0);
    }
    for (const [tick, where, seen] of [[220, flank, clear], [260, spawn, clear],
      [850, flank, clear], [260, flank, [1, 0, 0, .8]]] as const) {
      const credit = exposure();
      expect(credit.step(tick, where, seen, true)).toBe(0);
      expect(credit.stats.paid).toBe(0);
      expect(credit.step(tick + 10, flank, clear, true)).toBe(0);
    }
  });
});
