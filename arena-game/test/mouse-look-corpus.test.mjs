import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import { newPlayer } from '../shared/sim.ts';
import { HumanDemo } from '../src/player/humanDemo.ts';
import { ArenaTraining, trainingRequest } from '../worker/training.ts';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
} }));

it('preserves measured, stationary and unavailable turns alongside executed angles through ingestion and authenticated export', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const sql = { exec(query, ...values) {
      const stmt = db.prepare(query);
      if (stmt.columns().length) return { toArray: () => stmt.all(...values), one: () => stmt.get(...values) };
      stmt.run(...values);
    } };
    const secret = 'test-only', storage = { sql, transactionSync: fn => fn(), getAlarm: () => 1 };
    const object = new ArenaTraining({ storage }, { ARENA_NEURAL_CORPUS_TOKEN: secret });
    const ns = { idFromName: name => name, get: () => object };
    const training = 'https://parhelion-arena.lejiazhang-us.workers.dev/training';
    const post = batch => trainingRequest(new Request(training, { method: 'POST', headers: {
      origin: 'https://parhelion-game.pages.dev', 'content-type': 'application/json',
    }, body: JSON.stringify(batch) }), ns, secret);
    const batches = [], demo = new HumanDemo('aster', batch => batches.push(batch));
    const me = newPlayer('player', 'A', 0);
    for (const seq of [1, 2, 3, 7]) {
      demo.record(me, { seq, view: 0, yaw: .1, pitch: .035, mx: 0, mz: 0, buttons: 1, weapon: 0 },
        () => Array(18).fill(0), () => Array(12).fill(0), undefined, seq === 3 ? [-.01, .02] : [0, 0]);
    }
    demo.flush();
    const [batch] = batches;
    expect(batch.mouseLookV1).toEqual([null, [0, 0], [-.01, .02], null]);
    expect(batch.rows.map(row => row.slice(19, 21))).toEqual(Array(4).fill([.1, .035]));
    for (const invalid of [[], [[1000, 0], null, null, null], ['text', null, null, null]]) {
      expect((await post({ ...batch, mouseLookV1: invalid })).status).toBe(400);
    }
    expect((await post(batch)).status).toBe(202);
    expect((await post(batch)).status).toBe(202);
    const legacy = { ...batch, capture: 'a'.repeat(32) };
    delete legacy.mouseLookV1;
    expect((await post(legacy)).status).toBe(202);
    const exportResponse = await trainingRequest(new Request(training + '/corpus', {
      headers: { authorization: 'Bearer ' + secret },
    }), ns, secret);
    const { records } = await exportResponse.json();
    expect(records.map(record => record.batch)).toEqual([batch, legacy]);
  } finally { db.close(); }
});
