import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import { ArenaTraining, trainingRequest } from '../worker/training.ts';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
} }));

it('returns the original server receipt time only through the authenticated corpus route', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const sql = { exec(query, ...values) {
      const stmt = db.prepare(query);
      if (stmt.columns().length) return { toArray: () => stmt.all(...values) };
      stmt.run(...values);
    } };
    const secret = 'unit-test-credential';
    const object = new ArenaTraining({ storage: { sql } }, { ARENA_NEURAL_CORPUS_TOKEN: secret });
    const at = Date.now() - 86400000;
    db.prepare('INSERT INTO corpus (batch, at, payload) VALUES (?, ?, ?)').run('game:0', at, '{"capture":"game"}');
    db.prepare('INSERT INTO corpus (batch, at, payload) VALUES (?, ?, ?)').run('expired:0', at - 31 * 86400000, '{}');
    const ns = { idFromName: n => n, get: () => object };
    const url = 'https://parhelion-arena.lejiazhang-us.workers.dev/training/corpus';
    expect((await trainingRequest(new Request(url), ns, secret)).status).toBe(404);
    const response = await trainingRequest(new Request(url, { headers: { authorization: 'Bearer ' + secret } }), ns, secret);
    expect(await response.json()).toEqual({ records: [{ id: 1, receivedAt: at, batch: { capture: 'game' } }] });
    db.exec('PRAGMA query_only = ON');
    expect(await object.corpusRows(1)).toEqual([]);
    expect(response.headers.get('cache-control')).toBe('no-store');
  } finally {
    db.close();
  }
});

it('distinguishes a storage limit from other status failures and exposes no raw diagnostics', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    for (const [message, code] of [['Daily limit exceeded', 'storage_limit'], ['internal detail', 'status_unavailable']]) {
      const ns = { idFromName: n => n, get: () => ({ status: async () => { throw new Error(message); } }) };
      const response = await trainingRequest(new Request('https://parhelion-arena.lejiazhang-us.workers.dev/training/status'), ns);
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: code });
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
  } finally {
    log.mockRestore();
  }
});

it('reuses the corpus count between status reads and refreshes it after retention or acknowledgement', async () => {
  const db = new DatabaseSync(':memory:');
  let scans = 0;
  const sql = { exec(query, ...params) {
    if (query.includes('COUNT(DISTINCT')) scans++;
    const stmt = db.prepare(query);
    if (!stmt.columns().length) return stmt.run(...params);
    return { one: () => stmt.get(...params), toArray: () => stmt.all(...params) };
  } };
  const storage = { sql, get: async () => null, getAlarm: async () => 1,
    transactionSync: fn => fn() };
  const env = { ARENA_NEURAL_CORPUS_TOKEN: 'test' };
  try {
    const trainer = new ArenaTraining({ storage }, env);
    const counts = async () => (await trainer.status(42)).dataset;
    expect(await counts()).toMatchObject({ batches: 0, matches: 0, revision: 0 });
    await counts();
    expect(scans).toBe(1);
    const batch = { capture: 'a'.repeat(32), sequence: 0, exploration: [[0]] };
    await trainer.enqueue(batch, true);
    expect(await counts()).toEqual({ batches: 1, matches: 1, revision: 1 });
    await trainer.enqueue(batch, true);
    await counts();
    expect(scans).toBe(2);
    db.prepare('UPDATE corpus SET at=0').run();
    await trainer.enqueue({ ...batch, sequence: 1 }, true);
    expect(await counts()).toEqual({ batches: 1, matches: 1, revision: 2 });
    const cold = new ArenaTraining({ storage }, env);
    expect((await cold.status(42)).dataset).toEqual(await counts());
    await trainer.acknowledgeCorpus(2);
    expect(await counts()).toEqual({ batches: 0, matches: 0, revision: 0 });
  } finally { db.close(); }
});

it('pauses scheduled and already queued training while preserving matches and expiring old consented data', async () => {
  const db = new DatabaseSync(':memory:');
  const sql = { exec(query, ...values) {
    const stmt = db.prepare(query);
    if (!stmt.columns().length) return stmt.run(...values);
    return { one: () => stmt.get(...values), toArray: () => stmt.all(...values) };
  } };
  const storage = { sql, transactionSync: fn => fn(), get: async () => null,
    getAlarm: async () => null, setAlarm: vi.fn() };
  const trainer = new ArenaTraining({ storage }, { ARENA_BACKGROUND_TRAINING_PAUSED: 'true' });
  const batch = { capture: 'a'.repeat(32), sequence: 0, exploration: [[0]] };
  try {
    // Work received before the pause may already have an alarm attached.
    db.prepare('INSERT INTO batches VALUES (?, ?, ?)').run('before-pause', Date.now(), JSON.stringify(batch));
    db.prepare('INSERT INTO corpus (batch, at, payload) VALUES (?, ?, ?)').run('expired', 0, '{}');
    for (let sequence = 1; sequence <= 100; sequence++) {
      expect(await trainer.enqueue({ ...batch, sequence }, true)).toBe(true);
    }
    expect(await trainer.enqueue({ ...batch, sequence: 100 }, true)).toBe(true);
    expect(await trainer.enqueue({ ...batch, sequence: 101 }, false)).toBe(false);
    await trainer.alarm();
    await trainer.selfPlay(Date.now());
    expect(storage.setAlarm).not.toHaveBeenCalled();
    expect(db.prepare('SELECT COUNT(*) AS n FROM checkpoint').get().n).toBe(0);
    expect(db.prepare('SELECT payload FROM batches WHERE id=?').get('before-pause').payload).toBe(JSON.stringify(batch));
    expect(db.prepare('SELECT COUNT(*) AS n FROM corpus WHERE at=0').get().n).toBe(0);
    const status = await trainer.status(42);
    expect(status).toMatchObject({ backgroundTrainingPaused: true, queuedBatches: 96, dataset: { batches: 100 } });

    // On resumption the next cron wakes the existing queue, even if nobody submits new data.
    const resumed = new ArenaTraining({ storage }, {});
    const now = Date.now();
    db.prepare('INSERT INTO checkpoint(id, model, interval) VALUES(2, ?, ?)').run('{}', Math.floor(now / 300000));
    await resumed.selfPlay(now);
    expect(storage.setAlarm).toHaveBeenCalledOnce();
  } finally { db.close(); }
});
