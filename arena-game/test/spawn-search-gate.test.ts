import { describe, expect, it } from 'vitest';
import { compareSpawnSearch, passesSpawnSearch } from '../scripts/evaluation/evaluate-spawn-search.ts';

const baseline = { windows: 8, waitingTrials: 12, forwardMetersPerSecond: 2, reach: 20, stalled: 2, waitingAcquired: 3 / 12 };

describe('spawn search release diagnostics', () => {
  it('accepts the existing inclusive boundaries and reports the same decision as the gate', () => {
    const candidate = { ...baseline, forwardMetersPerSecond: 1.8, reach: 18, stalled: 2.4, waitingAcquired: 2 / 12 };
    const result = compareSpawnSearch(candidate, baseline);
    expect(result.passed).toBe(true);
    expect(result.failed).toEqual([]);
    expect(passesSpawnSearch(candidate, baseline)).toBe(result.passed);
    expect(result.checks.forwardMetersPerSecond).toMatchObject({ candidate: 1.8, incumbent: 2, minimum: 1.8, passed: true });
    expect(result.checks.reachMeters).toMatchObject({ candidate: 18, incumbent: 20, minimum: 18, passed: true });
    expect(result.checks.lowDisplacementFraction).toMatchObject({ candidate: .3, incumbent: .25, maximum: .3, passed: true });
    expect(result.checks.stationaryFound).toMatchObject({ candidate: 2, incumbent: 3, minimum: 2, passed: true });
  });

  it.each([
    ['forwardMetersPerSecond', { forwardMetersPerSecond: 1.8 - 1e-8 }],
    ['reachMeters', { reach: 18 - 1e-8 }],
    ['lowDisplacementFraction', { stalled: 2.4 + 1e-8 }],
    ['stationaryFound', { waitingAcquired: 1 / 12 }],
  ])('identifies an isolated %s regression without changing other checks', (name, change) => {
    const candidate = { ...baseline, ...change };
    const result = compareSpawnSearch(candidate, baseline);
    expect(result.failed).toEqual([name]);
    expect(result.passed).toBe(false);
    expect(passesSpawnSearch(candidate, baseline)).toBe(false);
  });

  it('reports every simultaneous regression instead of only the first failure', () => {
    const result = compareSpawnSearch({ ...baseline, forwardMetersPerSecond: 0, reach: 2, stalled: 8, waitingAcquired: 0 }, baseline);
    expect(result.failed).toEqual(['forwardMetersPerSecond', 'reachMeters', 'lowDisplacementFraction', 'stationaryFound']);
  });

  it('requires eligible matched trials and never treats missing windows as a measured zero stall rate', () => {
    expect(compareSpawnSearch({ ...baseline, waitingTrials: 11 }, baseline).failed).toEqual(['waitingTrials']);
    const noWindows = compareSpawnSearch({ ...baseline, windows: 0, stalled: 0 }, baseline);
    expect(noWindows.failed).toEqual(['searchWindows', 'lowDisplacementFraction']);
    expect(JSON.parse(JSON.stringify(noWindows)).checks.lowDisplacementFraction.candidate).toBeNull();
    const noWaiting = compareSpawnSearch({ ...baseline, waitingTrials: 0, waitingAcquired: 0 }, { ...baseline, waitingTrials: 0, waitingAcquired: 0 });
    expect(noWaiting.failed).toEqual(['waitingTrials', 'stationaryFound']);
  });

  it('still requires some discovery even when the incumbent found no waiting opponent', () => {
    const neither = { ...baseline, waitingAcquired: 0 };
    expect(compareSpawnSearch(neither, neither).failed).toEqual(['stationaryFound']);
    expect(compareSpawnSearch({ ...neither, waitingAcquired: 1 / 12 }, neither).passed).toBe(true);
  });

  it('retains the nonnegative speed floor when the incumbent searches backwards', () => {
    const reversing = { ...baseline, forwardMetersPerSecond: -2 };
    expect(compareSpawnSearch({ ...baseline, forwardMetersPerSecond: 0 }, reversing).checks.forwardMetersPerSecond.minimum).toBe(0);
    expect(compareSpawnSearch({ ...baseline, forwardMetersPerSecond: -1e-8 }, reversing).failed).toEqual(['forwardMetersPerSecond']);
  });
});
