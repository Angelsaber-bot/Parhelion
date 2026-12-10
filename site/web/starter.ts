import { bilingual, onLanguageChange } from '../../shared-client/i18n/i18n';

type Game = 'arena' | 'world';
type File = { url: string; bytes: number; sha: string };
type Manifest = Record<Game, File[]>;
type Status = 'idle' | 'loading' | 'ready' | 'unavailable';

// Must match starter-worker.js: the worker serves an entry only when its hash is current.
const CACHE = 'parhelion-pack-v2';
const PARALLEL = 6;
const STALL_MS = 15_000;
const ENTRY_WAIT_MS = 12_000;
const BUDGET: Record<Game, number> = { arena: 16 * 1024 * 1024, world: 24 * 1024 * 1024 };

function startupPack(game: Game, files: File[]) {
  const code = files.filter(file => /\.(?:js|css)$/.test(file.url));
  const packedCore = typeof DecompressionStream === 'function' && files.some(file => file.url.endsWith('/world_alpha.core.glb.gz'));
  const initial = files.filter(file => game === 'arena'
    ? /\/(?:station_visual|aster_overlay)[^/]*\.glb$/.test(file.url)
    : packedCore ? file.url.endsWith('/world_alpha.core.glb.gz') : /\/world_alpha[._-](?:core|spawn)[^/]*\.(?:glb|gz|bin)$/.test(file.url));
  const selected: File[] = [];
  let bytes = 0;
  for (const file of new Set([...code, ...initial])) {
    if (bytes + file.bytes > BUDGET[game] && selected.length) continue;
    selected.push(file);
    bytes += file.bytes;
  }
  return selected.length ? selected : files.slice(0, 1);
}
const names = {
  arena: () => bilingual('竞技场', 'Arena'),
  world: () => bilingual('世界主线', 'World'),
};

const hex = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)].map(byte => byte.toString(16).padStart(2, '0')).join('');

async function downloadFile(file: File, cache: Cache, signal: AbortSignal, progress: (bytes: number) => void, reload = false) {
  const cached = await cache.match(file.url);
  if (cached?.headers.get('x-parhelion-sha') === file.sha) { progress(file.bytes); return; }
  const response = await fetch(file.url, { signal, redirect: 'error', cache: reload ? 'reload' : 'default' });
  if (!response.ok || !response.body) throw new Error('Game file unavailable');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      progress(Math.min(file.bytes, received));
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Blob(chunks);
  // A stale CDN error page or an incomplete file must never be served as this build's file.
  if (received !== file.bytes || hex(await crypto.subtle.digest('SHA-256', await body.arrayBuffer())) !== file.sha) {
    if (!reload && !signal.aborted) { progress(0); return downloadFile(file, cache, signal, progress, true); }
    throw new Error('Game file changed');
  }
  await cache.put(file.url, new Response(body, {
    headers: {
      'content-type': response.headers.get('content-type') ?? 'application/octet-stream',
      'content-length': String(received),
      'x-parhelion-sha': file.sha,
    }
  }));
}

export function mountStarterDownload() {
  const panel = document.querySelector<HTMLElement>('#starter-download')!;
  const label = panel.querySelector<HTMLElement>('[role=status]')!;
  const bar = panel.querySelector<HTMLProgressElement>('progress')!;
  const skip = panel.querySelector<HTMLButtonElement>('button')!;
  const localizeControls = () => {
    bar.setAttribute('aria-label', bilingual('下载进度', 'Download progress'));
    skip.textContent = bilingual('直接进入', 'Enter now');
  };
  localizeControls();
  onLanguageChange(localizeControls);
  if (!window.isSecureContext || !navigator.serviceWorker || !window.caches) return;
  const links = [...document.querySelectorAll<HTMLAnchorElement>('a[data-starter]')];
  let entry: string | undefined, game: Game = 'arena', state: Status = 'idle', percent = 0;
  let measurable = false;
  let active: AbortController | undefined;
  let entryTimer: ReturnType<typeof setTimeout> | undefined;
  let manifest: Manifest | undefined;
  let initialized: Promise<void> | undefined;
  const init = () => initialized ??= (async () => {
    await navigator.serviceWorker.register('/starter-worker.js', { scope: '/' });
    const response = await fetch('/site/starter-assets.json',
      { cache: 'no-store', signal: AbortSignal.timeout(10_000), redirect: 'error' });
    if (!response.ok) throw new Error('Starter pack unavailable');
    manifest = await response.json();
  })().catch(error => { initialized = undefined; throw error; });

  function render() {
    panel.hidden = state === 'idle';
    bar.hidden = state !== 'loading';
    if (measurable && percent < 100) {
      bar.value = percent;
      bar.setAttribute('aria-valuetext', percent + '%');
    } else {
      bar.removeAttribute('value');
      bar.removeAttribute('aria-valuetext');
    }
    label.textContent = state === 'loading'
      ? !measurable ? bilingual('正在读取启动清单', 'Reading the startup manifest')
        : percent === 100 ? bilingual('正在校验启动资源', 'Verifying startup assets')
          : bilingual(`正在准备${names[game]()} · ${percent}%`, `Preparing ${names[game]()} · ${percent}%`)
      : state === 'ready' ? bilingual(`${names[game]()}启动资源已准备`, `${names[game]()} startup assets ready`)
        : bilingual('预加载暂不可用，可以直接进入游戏。', 'Preload is unavailable. You can still open the game.');
    skip.hidden = !entry || state !== 'loading';
  }
  onLanguageChange(render);

  function enter() {
    if (!entry) return;
    const destination = entry;
    entry = undefined;
    clearTimeout(entryTimer);
    entryTimer = undefined;
    location.assign(destination);
  }

  async function prepare(requested: Game) {
    if (requested === game && (state === 'loading' || state === 'ready')) {
      if (state === 'ready') enter();
      return;
    }
    active?.abort();
    const controller = new AbortController();
    const signal = controller.signal;
    active = controller;
    game = requested; state = 'loading'; percent = 0; measurable = false; render();
    // Speculative preparation may continue while the homepage is open; a click has its own hard deadline.
    let lastProgress = Date.now();
    const watchdog = setInterval(() => { if (Date.now() - lastProgress > STALL_MS) controller.abort(); }, 5_000);
    try {
      await init();
      signal.throwIfAborted();
      const fullPack = manifest?.[requested];
      if (!Array.isArray(fullPack) || !fullPack.length) throw new Error('Empty game pack');
      const pack = startupPack(requested, fullPack);
      void caches.delete('parhelion-starter-v1');
      const cache = await caches.open(CACHE);
      const total = pack.reduce((sum, file) => sum + file.bytes, 0);
      measurable = total > 0; render();
      const received = new Map<string, number>();
      const update = (file: File, bytes: number) => {
        lastProgress = Date.now();
        received.set(file.url, bytes);
        if (active !== controller || signal.aborted) return;
        let sum = 0;
        for (const value of received.values()) sum += value;
        const next = Math.min(100, Math.floor(100 * sum / total));
        if (next !== percent) { percent = next; render(); }
      };
      const queue = [...pack];
      const worker = async () => {
        for (let file = queue.shift(); file; file = queue.shift()) {
          signal.throwIfAborted();
          await downloadFile(file, cache, signal, bytes => update(file!, bytes));
        }
      };
      const connection = (navigator as Navigator & { connection?: { effectiveType?: string } }).connection;
      const parallel = /^(?:slow-2g|2g|3g)$/.test(connection?.effectiveType ?? '') ? 3 : PARALLEL;
      await Promise.all(Array.from({ length: Math.min(parallel, queue.length) }, worker));
      if (active !== controller) return;
      signal.throwIfAborted();
      // Retain the other game's files and remove ones this game's current build no longer uses.
      const keep = new Set(fullPack.map(file => new URL(file.url, location.origin).href));
      for (const request of await cache.keys()) {
        if (new URL(request.url).pathname.startsWith('/' + requested + '/') && !keep.has(request.url)) {
          await cache.delete(request);
        }
      }
      if (active !== controller) return;
      percent = 100; state = 'ready';
    } catch {
      controller.abort();
      if (active === controller) state = 'unavailable';
    } finally {
      clearInterval(watchdog);
      if (active === controller) { active = undefined; render(); enter(); }
    }
  }

  skip.onclick = () => { active?.abort(); enter(); };
  for (const link of links) link.addEventListener('click', event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = link.dataset.starter as Game;
    if (game === target && state === 'ready') return;
    event.preventDefault(); entry = link.href;
    clearTimeout(entryTimer);
    entryTimer = setTimeout(() => { active?.abort(); enter(); }, ENTRY_WAIT_MS);
    render(); void prepare(target);
  });
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (!connection?.saveData) {
    // Prefetch the intended game on hover or keyboard focus, not both full games on homepage load.
    for (const link of links) {
      const warm = () => { if (!entry) void prepare(link.dataset.starter as Game); };
      link.addEventListener('pointerenter', warm);
      link.addEventListener('focus', warm);
    }
  }
}
