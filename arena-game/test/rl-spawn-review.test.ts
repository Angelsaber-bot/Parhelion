import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { bundledOpponent } from '../shared/ai/learnedOpponent.ts';
import { spawnReviewModel } from '../scripts/arena-rl/env.ts';

describe('ordinary spawn review in training', () => {
  it('changes only the match observation and preserves the cached release and its match memory', () => {
    const release = { ...bundledOpponent, observe: { lanes: 3, memory: 'match' as const } };
    const review = spawnReviewModel(release, true);
    expect(review.observe).toEqual({ memory: 'match' });
    expect(review.embed).toBe(release.embed);
    expect(review.play).toBe(release.play);
    expect(release.observe).toEqual({ lanes: 3, memory: 'match' });
    expect(spawnReviewModel(release, false)).toBe(release);
  });

  it('collects the ordinary-route observations without leaking the override into subsequent matches or evaluation', () => {
    const dir = mkdtempSync(join(tmpdir(), 'arena-spawn-review-'));
    try {
      // Release 8 uses live-search navigation instead of drawing opening lanes.
      // Pin the lane-based fixture so this checks the override independently of the bundled release.
      const model = { ...bundledOpponent, release: 7, observe: { lanes: 3, memory: 'match' as const } };
      const policy = join(dir, 'candidate.json'), baseline = join(dir, 'shortest.json');
      writeFileSync(policy, JSON.stringify(model));
      writeFileSync(baseline, JSON.stringify(spawnReviewModel(model, true)));
      const matches = Array.from({ length: 6 }, (_, seed) => ({ map: 'suntemple', layout: '1v1', team: 'A',
        seconds: .3, clockStart: 18000, seed, opponent: { kind: 'model', path: policy }, opponentName: 'candidate' }));
      const collect = (name: string, review = false, path = policy) => ({ cmd: 'collect', policy: path,
        axisStd: [0, 0, 0, 0], out: join(dir, name), matches: matches.map(m => ({ ...m, spawnReview: review,
          opponent: { kind: 'model', path } })) });
      const evaluation = (review: boolean) => ({ cmd: 'eval', policy, matches: matches.map(m => ({ ...m, seconds: 1, spawnReview: review })) });
      const waiting = { ...collect('waiting', true), matches: ['A', 'B'].map(team => ({ ...matches[0],
        team, seconds: 1, spawnReview: true, stationaryOpening: true })) };
      const commands = [collect('normal-before'), collect('review', true), collect('baseline', false, baseline),
        collect('normal-after'), evaluation(true), evaluation(false), waiting];
      const worker = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/arena-rl/worker.ts'], {
        cwd: resolve(import.meta.dirname, '..'), input: commands.map(c => JSON.stringify(c)).join('\n') + '\n',
        encoding: 'utf8', timeout: 60000, maxBuffer: 4 * 1024 * 1024,
      });
      expect(worker.error, worker.stderr).toBeUndefined();
      expect(worker.status, worker.stderr).toBe(0);
      const replies = worker.stdout.trim().split('\n').map(line => JSON.parse(line));
      expect(replies).toHaveLength(commands.length);
      expect(replies.every(r => r.ok), worker.stdout).toBe(true);
      expect(replies[1].results.every((r: { spawnReview?: boolean }) => r.spawnReview)).toBe(true);
      expect(readFileSync(join(dir, 'review.obs'))).toEqual(readFileSync(join(dir, 'baseline.obs')));
      expect(readFileSync(join(dir, 'normal-before.obs'))).toEqual(readFileSync(join(dir, 'normal-after.obs')));
      expect(readFileSync(join(dir, 'normal-before.obs'))).not.toEqual(readFileSync(join(dir, 'review.obs')));
      expect(replies[4]).toEqual(replies[5]);
      expect(replies[6].results).toHaveLength(2);
      expect(replies[6].results.every((r: { spawnReview?: boolean; stationaryOpeningTicks?: number }) =>
        r.spawnReview && (r.stationaryOpeningTicks ?? 0) > 0)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 65000);
});
