import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

// Pages are always fetched fresh; the network test page is a developer tool.
const SKIP = /^(?:index\.html|net-test\/.*|.*\.map)$/;

async function listFiles(dir, prefix = '') {
  const out = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const rel = prefix + entry.name;
    if (entry.isDirectory()) out.push(...await listFiles(path.join(dir, entry.name), rel + '/'));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

/** Every file a game can request after its page loads, with the content hash the
 * Service Worker uses to tell a current cached copy from one left by an older build. */
async function gamePack(base, game) {
  let html;
  try { html = await fs.readFile(path.join(base, 'index.html'), 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const entry = [...html.matchAll(/(?:src|href)="\.\/(assets\/[^"]+\.(?:js|css))"/g)].map(match => match[1]);
  const rest = (await listFiles(base)).filter(file => !SKIP.test(file)).sort();
  const result = [];
  for (const file of new Set([...entry, ...rest])) {
    let bytes;
    try { bytes = await fs.readFile(path.join(base, file)); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    result.push({
      url: '/' + game + '/' + file,
      bytes: bytes.length,
      sha: createHash('sha256').update(bytes).digest('hex')
    });
  }
  return result;
}

export async function writeStarterAssets(root,
  {
    arenaRoot = path.join(root, 'arena'),
    worldRoot = path.join(root, 'world') } = {}) {
  const [arena, world] = await Promise.all([gamePack(arenaRoot, 'arena'), gamePack(worldRoot, 'world')]);
  await fs.writeFile(path.join(root, 'site', 'starter-assets.json'), JSON.stringify({ arena, world }) + '\n');
}
