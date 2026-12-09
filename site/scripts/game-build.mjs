// Shared packaging steps used by the full site and the incremental Arena installer.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export { writeStarterAssets } from './starter-assets.mjs';

const site = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export async function addHomeNavigation(page) {
  const html = await fs.readFile(page, 'utf8');
  if (!html.includes('</body>')) throw new Error(`Missing </body> in ${page}`);
  const navigation = '<link rel="stylesheet" href="/site/nav.css"><script type="module" src="/site/home-nav.js"></script>';
  await fs.writeFile(page, html.replace('</body>', navigation + '</body>'));
}

export async function bundleLocalServer(outputDirectory) {
  const { build } = await import('../../arena-game/node_modules/esbuild/lib/main.js');
  return build({
    absWorkingDir: site,
    entryPoints: ['scripts/server.ts'],
    outfile: path.join(outputDirectory, 'server.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    nodePaths: [path.resolve(site, '../arena-game/node_modules')],
    legalComments: 'linked',
    logLevel: 'info',
  });
}

export async function installHomepage(output) {
  const { build } = await import('../../arena-game/node_modules/esbuild/lib/main.js');
  const web = path.join(site, 'web'), target = path.join(output, 'site');
  await fs.mkdir(target, { recursive: true });
  await fs.cp(web,
    target,
    {
      recursive: true, filter: file => !file.endsWith('.ts') &&
        !path.basename(file).startsWith('.')
    });
  await fs.rename(path.join(target, 'index.html'), path.join(output, 'index.html'));
  await fs.rename(path.join(target, 'starter-worker.js'), path.join(output, 'starter-worker.js'));
  await build({
    entryPoints: [path.join(web, 'home.ts')], outfile: path.join(target, 'home-language.js'),
    bundle: true, format: 'esm', target: 'es2022', minify: true, logLevel: 'warning'
  });
}
