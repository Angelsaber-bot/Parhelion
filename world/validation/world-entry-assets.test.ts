import assert from 'node:assert/strict';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { loadWorldBatch, readWorldAsset } from '../src/core/worldAssets';

test('packed transport reproduces all GLB bytes and bounded decoding keeps geographic order', async t => {
  const model = new Uint8Array([103,108,84,70,2,0,0,0,0,255,83]);
  t.mock.method(globalThis, 'fetch', async () => new Response(gzipSync(model)));
  assert.deepEqual(new Uint8Array(await readWorldAsset('terrain.glb.gz', undefined, true)), model);
  let active = 0, peak = 0;
  const regions = [4, 1, 6, 2, 3, 5, 0];
  const result = await loadWorldBatch(regions, async id => {
    active++; peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, id));
    active--;
    return String(id);
  }, 2);
  assert.deepEqual(result, regions.map(String));
  assert.equal(peak, 2);
});
