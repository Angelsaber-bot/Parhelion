// Only explicit, fingerprinted starter assets can be served from this cache.
const CACHE = 'parhelion-starter-v1';
const ASSET = /^\/(?:arena|world)\/assets\/[\w./-]+-[\w-]{8}\.(?:js|css|glb|gz|bin|webp|jpg|png)$/;
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.search ||
      request.headers.has('range') || !ASSET.test(url.pathname)) return;
  event.respondWith(caches.open(CACHE).then(cache => cache.match(url.href)).catch(() => undefined)
    .then(cached => cached || fetch(request)));
});
