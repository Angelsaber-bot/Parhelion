import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { writeStarterAssets } from '../scripts/starter-assets.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');

test('game packs list every file a game loads after its page, entry files first, with content hashes', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'parhelion-starter-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const name of ['arena/assets', 'arena/avatars', 'arena/net-test', 'site', 'world/assets/enemies']) await fs.mkdir(path.join(root, name), { recursive: true });
  const files = {
    'arena/index.html': '<script src="./assets/index-ABCDEFGH.js"></script><link rel="stylesheet" href="./assets/lobby-abcdefgh.css">',
    'arena/assets/index-ABCDEFGH.js': 'start',
    'arena/assets/lobby-abcdefgh.css': 'style',
    'arena/assets/aster_overlay-hH1234XZ.glb': Buffer.alloc(10 * 1024 * 1024 + 1),
    'arena/avatars/saber.webp': 'face',
    'arena/neural-runtime.json': '{}',
    'arena/net-test/index.html': 'tool',
    'arena/assets/index-ABCDEFGH.js.map': 'map',
    'arena/.DS_Store': 'x',
    'world/index.html': '<script src="./assets/game-Abcd1234.js"></script>',
    'world/assets/game-Abcd1234.js': 'game',
    'world/assets/world_alpha.core.glb': 'region',
    'world/assets/enemies/wolf.glb': 'wolf',
  };
  await Promise.all(Object.entries(files).map(([name, value]) => fs.writeFile(path.join(root, name), value)));
  await writeStarterAssets(root);
  const pack = JSON.parse(await fs.readFile(path.join(root, 'site/starter-assets.json'), 'utf8'));
  assert.deepEqual(pack.arena.map(file => file.url), [
    '/arena/assets/index-ABCDEFGH.js', '/arena/assets/lobby-abcdefgh.css',
    '/arena/assets/aster_overlay-hH1234XZ.glb', '/arena/avatars/saber.webp', '/arena/neural-runtime.json',
  ]);
  assert.deepEqual(pack.arena[0], { url: '/arena/assets/index-ABCDEFGH.js', bytes: 5, sha: sha('start') });
  assert.equal(pack.arena[2].bytes, 10 * 1024 * 1024 + 1);
  assert.deepEqual(pack.world.map(file => file.url), ['/world/assets/game-Abcd1234.js', '/world/assets/enemies/wolf.glb', '/world/assets/world_alpha.core.glb']);
  assert.equal(pack.world[2].sha, sha('region'));
});
