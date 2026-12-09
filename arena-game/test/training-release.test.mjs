import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import { bundledOpponent } from '../shared/ai/learnedOpponent.ts';
import { ArenaTraining, trainingRequest } from '../worker/training.ts';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
} }));

it('lets the cloud trainer replace only the live release it benchmarked against', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const sql = { exec(query, ...values) {
      const stmt = db.prepare(query);
      if (stmt.columns().length) return { toArray: () => stmt.all(...values), one: () => stmt.get(...values) };
      stmt.run(...values);
    } };
    const secret = 'unit-test-credential';
    const object = new ArenaTraining({ storage: { sql, transactionSync: fn => fn() } }, { ARENA_NEURAL_CORPUS_TOKEN: secret });
    const ns = { idFromName: n => n, get: () => object };
    const url = 'https://parhelion-arena.lejiazhang-us.workers.dev/training/neural';
    const first = await trainingRequest(new Request(url), ns, secret);
    expect(first.status).toBe(200);
    const live = first.headers.get('etag');
    expect(await first.json()).toEqual(JSON.parse(JSON.stringify(bundledOpponent)));

    const candidate = JSON.parse(JSON.stringify(bundledOpponent));
    candidate.out.bias[0] += .25;
    const put = (ifMatch, auth = true) => trainingRequest(new Request(url, { method: 'PUT', body: JSON.stringify(candidate), headers: {
      ...(auth ? { authorization: 'Bearer ' + secret } : {}), ...(ifMatch ? { 'if-match': ifMatch } : {}) } }), ns, secret);
    expect((await put(live, false)).status).toBe(404);
    expect((await put(`"${'0'.repeat(64)}"`)).status).toBe(412);
    expect((await trainingRequest(new Request(url), ns, secret)).headers.get('etag')).toBe(live);

    const accepted = await put(live);
    expect(accepted.status).toBe(200);
    const { digest } = await accepted.json();
    expect(`"${digest}"`).not.toBe(live);
    // A retry after a lost response gets the same release back instead of a conflict.
    const retry = await put(live);
    expect(retry.status).toBe(200);
    expect((await retry.json()).digest).toBe(digest);
    const served = await trainingRequest(new Request(url), ns, secret);
    expect(served.headers.get('etag')).toBe(`"${digest}"`);
    expect((await served.json()).out.bias[0]).toBe(candidate.out.bias[0]);
    // Without If-Match the admin PUT still replaces the release, as before.
    candidate.out.bias[0] += .25;
    expect((await put(null)).status).toBe(200);
  } finally {
    db.close();
  }
});
