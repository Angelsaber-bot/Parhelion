import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Serve the model, runtime, and matching WASM from the Arena origin. The browser
// requests them only after the player enables the camera.
const arena = fileURLToPath(new URL('../', import.meta.url));
const runtime = path.join(arena, 'node_modules/@mediapipe/tasks-vision');
const directory = path.join(arena, 'public/gesture-model/0.10.14');
const model = path.join(directory, 'hand_landmarker.task');
const modelUrl = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const expected = 'fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function prepareModel() {
  try {
    if (sha256(await readFile(model)) === expected) return;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const response = await fetch(modelUrl, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`Hand model download failed (HTTP ${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (sha256(bytes) !== expected) throw new Error('Hand model checksum mismatch');
  const temp = model + '.' + randomUUID();
  try {
    await writeFile(temp, bytes);
    await rename(temp, model);
  } finally { await rm(temp, { force: true }); }
}

await mkdir(path.join(directory, 'wasm'), { recursive: true });
for (const file of ['vision_bundle.mjs', 'wasm/vision_wasm_internal.js', 'wasm/vision_wasm_internal.wasm',
  'wasm/vision_wasm_nosimd_internal.js', 'wasm/vision_wasm_nosimd_internal.wasm']) {
  await copyFile(path.join(runtime, file), path.join(directory, file));
}
await prepareModel();
