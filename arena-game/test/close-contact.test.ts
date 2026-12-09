import { expect, it, vi } from 'vitest';
import { bundledOpponent as directOpponent } from '../shared/ai/learnedOpponent.ts';
import { closeContact } from '../scripts/evaluation/evaluate-close-contact.ts';
import { legacyOpponent as bundledOpponent } from '../shared/ai/legacyOpponent.ts';

import { passesCloseMovingDamage, passesCloseStationaryDamage } from '../scripts/evaluation/evaluate-self-play.ts';

it('counts actual damage and keeps identical fixtures for both actors and target motions', () => {
  const idle = structuredClone(bundledOpponent);
  for (const w of idle.out.weight) w.fill(0);
  idle.out.bias.fill(0);
  idle.out.bias.fill(-20, 4, 11);
  const seed = 1045372;
  const baseline = closeContact(bundledOpponent, bundledOpponent, seed, 2);
  const changed = closeContact(idle, bundledOpponent, seed, 2);
  expect(baseline).toHaveLength(6);
  for (const [i, row] of changed.entries()) {
    expect(row.trials).toBe(row.moving ? 8 : 4);
    if (row.moving) {
      expect(row.directions.map(d => d.mx)).toEqual([-1, 1]);
      for (const d of row.directions) {
        expect(d.trials).toBe(4);
        expect(d.incumbentMargins).toHaveLength(2);
      }
      for (const metric of ['byHalfSecond', 'byTwoSeconds'] as const) {
        expect(row.incumbent[metric]).toBe(row.directions.reduce((sum, d) => sum + d.incumbent[metric], 0));
      }
    }
    expect(row.earlyMargins.reduce((a, b) => a + b, 0)).toBe(row.incumbent.byHalfSecond - row.candidate.byHalfSecond);
    expect(baseline[i].incumbentMargins).toEqual([0, 0]);
    expect(row.incumbentMargins.reduce((a, b) => a + b, 0)).toBe(row.incumbent.byTwoSeconds - row.candidate.byTwoSeconds);
    expect(row.incumbent).toEqual(baseline[i].candidate);
    expect(row.candidate).toEqual({ byHalfSecond: 0, byTwoSeconds: 0 });
    expect(row.incumbent.byHalfSecond).toBeLessThanOrEqual(row.incumbent.byTwoSeconds);
  }
  expect(changed.some(r => r.incumbent.byTwoSeconds > 0)).toBe(true);
});

it('detects a consistent loss in either direction even when pooled damage is tied', () => {
  const totals = { byHalfSecond: 0, byTwoSeconds: 0 };
  const passes = (starts: number, margin: number, earlyMargin = 0) => passesCloseMovingDamage([{
    map: 'homeward', moving: true, earlyMargins: Array(starts).fill(2 * earlyMargin), incumbentMargins: Array(starts).fill(0),
    directions: [-1, 1].map(mx => ({ mx, trials: 2 * starts, candidate: totals, incumbent: totals,
      earlyMargins: Array(starts).fill(earlyMargin), incumbentMargins: Array(starts).fill(mx * margin) })),
  }]);
  expect(passes(8, 0)).toBe(true);
  expect(passes(8, 0, 1)).toBe(false);
  expect(passes(8, 0, -1)).toBe(true);
  expect(passes(2, 1)).toBe(true);
  expect(passes(8, 1)).toBe(false);
  expect(passes(8, -1)).toBe(false);
});

it('checks stationary first damage at both deadlines with mirrored seats in one block', () => {
  const row = { map: 'homeward', moving: false, directions: [] };
  const passes = (early: number[], later: number[]) => passesCloseStationaryDamage([
    { ...row, earlyMargins: early, incumbentMargins: later },
    { ...row, moving: true, earlyMargins: early.map(v => -v), incumbentMargins: later.map(v => -v) },
  ]);
  const ties = Array(8).fill(0), slower = Array(8).fill(1);
  expect(passes(ties, ties)).toBe(true);
  expect(passes(slower, ties)).toBe(false);
  expect(passes(ties, slower)).toBe(false);
  expect(passes(slower.map(v => -v), ties)).toBe(true);
  expect(passesCloseStationaryDamage([])).toBe(false);
});

it('replays the same opening lanes when scoring both actors against a moving or stationary target', () => {
  const policy = { ...directOpponent, observe: { lanes: 3, memory: 'match' as const } };
  const random = vi.spyOn(Math, 'random');
  try {
    random.mockReturnValue(.01);
    const first = closeContact(policy, policy, 680753117, 4);
    random.mockReturnValue(.99);
    expect(closeContact(policy, policy, 680753117, 4)).toEqual(first);
    for (const row of first) expect(row.candidate).toEqual(row.incumbent);
  } finally {
    random.mockRestore();
  }
});
