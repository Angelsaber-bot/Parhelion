import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { writeStarterAssets } from '../scripts/starter-assets.mjs';

test('selects built entry files and the default Arena map under the starter-pack limit', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'parhelion-starter-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const name of ['arena/assets', 'site', 'world/assets']) await fs.mkdir(path.join(root, name), { recursive: true });
  const files = {
    'arena/index.html': '<script src="./assets/index-ABCDEFGH.js"></script><link rel="stylesheet" href="./assets/lobby-abcdefgh.css">',
    'arena/assets/index-ABCDEFGH.js': 'start',
    'arena/assets/lobby-abcdefgh.css': 'style',
    'arena/assets/station_visual-Ab1234XZ.glb': 'model',
    'arena/assets/aster_overlay-hH1234XZ.glb': Buffer.alloc(10 * 1024 * 1024 + 1),
    'arena/assets/never-load-abcdefgh.glb': 'later',
    'world/index.html': '<link rel="modulepreload" href="./assets/engine-abcd1234.js"><script src="./assets/game-Abcd1234.js"></script>',
    'world/assets/engine-abcd1234.js': 'engine',
    'world/assets/game-Abcd1234.js': 'game',
  };
  await Promise.all(Object.entries(files).map(([name, value]) => fs.writeFile(path.join(root, name), value)));
  await writeStarterAssets(root);
  const pack = JSON.parse(await fs.readFile(path.join(root, 'site/starter-assets.json'), 'utf8'));
  assert.deepEqual(pack.arena, [
    { url: '/arena/assets/index-ABCDEFGH.js', bytes: 5 },
    { url: '/arena/assets/lobby-abcdefgh.css', bytes: 5 },
    { url: '/arena/assets/station_visual-Ab1234XZ.glb', bytes: 5 },
  ]);
  assert.deepEqual(pack.world.map(file => file.bytes), [6, 4]);
});
