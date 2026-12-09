import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(import.meta.url);

/** Reuse an installed compiler or the editor API; never download dependencies. */
export function loadTypeScript() {
  const candidates = [
    process.env.PARHELION_TYPESCRIPT_API,
    '../../world/node_modules/typescript',
    '../../arena-game/node_modules/typescript',
    '/Applications/Visual Studio Code.app/Contents/Resources/app/extensions/node_modules/typescript/lib/typescript.js',
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const api = require(candidate);
      if (api.createSourceFile && api.formatting) return api;
    } catch {
      // An optional local compiler/editor may not be installed.
    }
  }
  throw new Error('Set PARHELION_TYPESCRIPT_API to an installed TypeScript JavaScript API (for example the editor SDK). TypeScript 7 CLI alone has no formatter API.');
}
