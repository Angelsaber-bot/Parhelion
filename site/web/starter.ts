import { bilingual, onLanguageChange } from '../../shared-client/i18n/i18n';

type Game = 'arena' | 'world';
type File = { url: string; bytes: number; sha: string };
type Manifest = Record<Game, File[]>;
type Status = 'idle' | 'loading' | 'ready' | 'unavailable';

// Must match starter-worker.js: the worker serves an entry only when its hash is current.
const CACHE = 'parhelion-pack-v2';
const PARALLEL = 4;
const STALL_MS = 30_000;
const names = {
  arena: () => bilingual('竞技场', 'Arena'),
  world: () => bilingual('世界主线', 'World'),
};

const hex = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)].map(byte => byte.toString(16).padStart(2, '0')).join('');

async function downloadFile(file: File, cache: Cache, signal: AbortSignal, progress: (bytes: number) => void) {
  const cached = await cache.match(file.url);
  if (cached?.headers.get('x-parhelion-sha') === file.sha) { progress(file.bytes); return; }
  const response = await fetch(file.url, { signal, redirect: 'error', cache: 'no-cache' });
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
  let active: AbortController | undefined;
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
    bar.value = percent;
    bar.setAttribute('aria-valuetext', percent + '%');
    label.textContent = state === 'loading'
      ? bilingual(`正在准备${names[game]()} · ${percent}%`, `Preparing ${names[game]()} · ${percent}%`)
      : state === 'ready' ? bilingual(`${names[game]()}已全部下载`, `${names[game]()} fully downloaded`)
        : bilingual('预加载暂不可用，可以直接进入游戏。', 'Preload is unavailable. You can still open the game.');
    skip.hidden = !entry || state !== 'loading';
  }
  onLanguageChange(render);

  function enter() {
    if (!entry) return;
    const destination = entry;
    entry = undefined;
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
    game = requested; state = 'loading'; percent = 0; render();
    // Large packs take minutes on slow links; give up only when the download stops moving.
    let lastProgress = Date.now();
    const watchdog = setInterval(() => { if (Date.now() - lastProgress > STALL_MS) controller.abort(); }, 5_000);
    try {
      await init();
      signal.throwIfAborted();
      const pack = manifest?.[requested];
      if (!Array.isArray(pack) || !pack.length) throw new Error('Empty game pack');
      void caches.delete('parhelion-starter-v1');
      const cache = await caches.open(CACHE);
      const total = pack.reduce((sum, file) => sum + file.bytes, 0);
      const received = new Map<string, number>();
      const update = (file: File, bytes: number) => {
        lastProgress = Date.now();
        received.set(file.url, bytes);
        if (active !== controller || signal.aborted) return;
        let sum = 0;
        for (const value of received.values()) sum += value;
        const next = Math.min(99, Math.floor(100 * sum / total));
        if (next !== percent) { percent = next; render(); }
      };
      const queue = [...pack];
      const worker = async () => {
        for (let file = queue.shift(); file; file = queue.shift()) {
          signal.throwIfAborted();
          await downloadFile(file, cache, signal, bytes => update(file!, bytes));
        }
      };
      await Promise.all(Array.from({ length: PARALLEL }, worker));
      if (active !== controller) return;
      signal.throwIfAborted();
      // Retain the other game's files and remove ones this game's current build no longer uses.
      const keep = new Set(pack.map(file => new URL(file.url, location.origin).href));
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
    if (target === 'world') {
      entry = undefined;
      active?.abort();
      return;
    }
    if (state === 'unavailable' || (game === target && state === 'ready')) return;
    event.preventDefault(); entry = link.href;
    render(); void prepare(target);
  });
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (!connection?.saveData) void prepare('arena');
}
