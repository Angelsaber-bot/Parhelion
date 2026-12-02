import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const world = fileURLToPath(new URL('./', import.meta.url));
export default defineConfig({
  base: './',
  server: { host: true, port: 5173, fs: { allow: ['..'] } },
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
  plugins: [{
    name: 'bake-landscape-visuals',
    apply: 'build',
    writeBundle({ dir }) {
      // Vite has now copied public/ into this output, including custom --outDir builds.
      const assets = resolve(dir!, 'assets');
      execFileSync(process.execPath, ['--import', 'tsx', 'tools/bake-landscape-visuals.ts', assets],
        { cwd: world, stdio: 'inherit' });
    },
  }],
});
