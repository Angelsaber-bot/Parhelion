// Serves game files that the homepage preloaded, but only while the cached bytes
// match the current build's manifest. Anything else goes to the network.
const CACHE = 'parhelion-pack-v2';
const OLD_CACHES = ['parhelion-starter-v1'];
const MANIFEST = '/site/starter-assets.json';
const MANIFEST_COPY = '/__parhelion/starter-assets.json';
const FRESH_MS = 60_000;
let manifest = null;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(
  Promise.all(OLD_CACHES.map(name => caches.delete(name))).then(() => self.clients.claim())));

function index(data) {
  const files = new Map();
  for (const game of ['arena', 'world']) for (const file of data?.[game] ?? []) files.set(file.url, file.sha);
  return files;
}

async function readManifest() {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(MANIFEST, { cache: 'no-store', signal: AbortSignal.timeout(4000) });
    if (!response.ok) throw new Error('manifest ' + response.status);
    const data = await response.json();
    await cache.put(MANIFEST_COPY,
      new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } }));
    return index(data);
  } catch {
    // Offline: the last manifest still describes what the cached copies belong to.
    const copy = await cache.match(MANIFEST_COPY);
    return copy ? index(await copy.json()) : new Map();
  }
}

function currentFiles() {
  if (!manifest || Date.now() - manifest.at > FRESH_MS) {
    const files = readManifest();
    manifest = { at: Date.now(), files };
    files.catch(() => { manifest = null; });
  }
  return manifest.files;
}

async function respond(request, url) {
  try {
    const expected = (await currentFiles()).get(url.pathname);
    if (expected) {
      const cached = await (await caches.open(CACHE)).match(url.href);
      if (cached && cached.headers.get('x-parhelion-sha') === expected) return cached;
    }
  } catch { /* Fall through to the network. */ }
  return fetch(request);
}

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || request.mode === 'navigate' || url.origin !== self.location.origin || url.search ||
    request.headers.has('range') || !/^\/(?:arena|world)\/./.test(url.pathname)) return;
  event.respondWith(respond(request, url));
});
