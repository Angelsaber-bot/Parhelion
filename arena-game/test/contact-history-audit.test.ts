import { describe, expect, it } from 'vitest';
import { matchedPathSeparation, pairedContactAudit } from '../scripts/arena-rl/contact-history-audit.ts';
import { bundledOpponent } from '../shared/ai/learnedOpponent.ts';

describe('paired contact-history audit', () => {
  it('compares routes at equal walking distances even when the two runners have different speeds', () => {
    const p = (x: number, z = 0) => ({ x, y: 0, z });
    const slow = [p(0), p(.5), p(1.5), p(2.5)];
    expect(matchedPathSeparation(slow, [p(0), p(2), p(6)])).toBe(0);
    expect(matchedPathSeparation(slow, [p(0), p(0, 2)])).toBeCloseTo(1.5 * Math.SQRT2);
    expect(matchedPathSeparation(slow, [p(0), p(.5)])).toBeNull();
  });

  it('erases the effect of a sighting on the next life when cross-life memory is disabled', () => {
    const forgetful = { ...bundledOpponent, observe: undefined };
    const rows = pairedContactAudit(forgetful, 'blackflag', 'A', 7927, 'respawn');
    expect(rows?.[0]?.seconds).toBe(2);
    for (const row of rows!) if (row) {
      expect(row.spreadM).toBe(0);
      expect(row.ownTargetAdvantageM).toBe(0);
    }
  });

  it('changes the first two seconds of movement when only the last sighting changes', () => {
    const first = pairedContactAudit(bundledOpponent, 'aster', 'A', 31271, 'respawn')?.[0];
    expect(first?.seconds).toBe(2);
    expect(first?.matchedPathSeparationM).toBeGreaterThan(.4);
    expect(first?.ownTargetAdvantageM).toBeGreaterThan(.5);
  });

  it('replays both clues deterministically from the same seed in the current life', () => {
    const run = () => pairedContactAudit(bundledOpponent, 'homeward', 'A', 7927, 'lost');
    const rows = run();
    expect(rows?.[0]?.seconds).toBe(2);
    expect(run()).toEqual(rows);
  });
});
