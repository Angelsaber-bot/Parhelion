import fs from 'node:fs/promises';
import path from 'node:path';

const BUDGET = 10 * 1024 * 1024;
const HASHED_ASSET = /^assets\/[\w./-]+-[\w-]{8}\.(?:js|css|glb|gz|bin|webp|jpg|png)$/;

async function starterPack(base, game) {
  let html;
  try { html = await fs.readFile(path.join(base, 'index.html'), 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const initial = [...html.matchAll(/(?:src|href)="\.\/(assets\/[^"]+\.(?:js|css))"/g)].map(match => match[1]);
  // Arena's lobby opens the Aster map by default. Associated scenery is optional when the budget is tight.
  const nearby = game === 'arena'
    ? (await fs.readdir(path.join(base, 'assets'))).filter(name => /^(?:station_visual|aster_overlay)-.+\.glb$/.test(name)).map(name => 'assets/' + name)
    : [];
  const result = [];
  let size = 0;
  for (const file of new Set([...initial, ...nearby])) {
    if (!HASHED_ASSET.test(file)) continue;
    const { size: bytes } = await fs.stat(path.join(base, file));
    if (size + bytes > BUDGET) continue;
    result.push({ url: '/' + game + '/' + file, bytes });
    size += bytes;
  }
  return result;
}

export async function writeStarterAssets(root, { arenaRoot = path.join(root, 'arena'), worldRoot = path.join(root, 'world') } = {}) {
  const [arena, world] = await Promise.all([starterPack(arenaRoot, 'arena'), starterPack(worldRoot, 'world')]);
  await fs.writeFile(path.join(root, 'site', 'starter-assets.json'), JSON.stringify({ arena, world }) + '\n');
}
