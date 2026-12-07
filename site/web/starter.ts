import { bilingual, onLanguageChange } from '../../shared-client/i18n';

type Game = 'arena' | 'world';
type File = { url: string; bytes: number };
type Manifest = Record<Game, File[]>;
type Status = 'idle' | 'loading' | 'ready' | 'unavailable';

const CACHE = 'parhelion-starter-v1';
const names = {
  arena: () => bilingual('竞技场', 'Arena'),
  world: () => bilingual('世界主线', 'World'),
};

async function downloadFile(file: File, cache: Cache, signal: AbortSignal, progress: (bytes: number) => void) {
  if (await cache.match(file.url)) { progress(file.bytes); return; }
  const response = await fetch(file.url, { signal, redirect: 'error' });
  if (!response.ok || !response.body) throw new Error('Starter asset unavailable');
  const stored = response.clone();
  const reader = response.body.getReader();
  let received = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      progress(Math.min(file.bytes, received));
    }
    // A stale CDN error page or an incomplete file must never poison a hashed URL's cache.
    if (received !== file.bytes) throw new Error('Starter asset size changed');
    await cache.put(file.url, stored);
  } catch (error) {
    void stored.body?.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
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
    const response = await fetch('/site/starter-assets.json', { cache: 'no-store', signal: AbortSignal.timeout(10_000), redirect: 'error' });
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
      : state === 'ready' ? bilingual(`${names[game]()}启动资源已缓存`, `${names[game]()} starter files ready`)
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
    const deadline = setTimeout(() => controller.abort(), 30_000);
    try {
      await init();
      signal.throwIfAborted();
      const pack = manifest?.[requested];
      if (!Array.isArray(pack) || !pack.length) throw new Error('Empty starter pack');
      const cache = await caches.open(CACHE);
      const total = pack.reduce((sum, file) => sum + file.bytes, 0);
      let completed = 0;
      for (const file of pack) {
        signal.throwIfAborted();
        await downloadFile(file, cache, signal, bytes => {
          if (active !== controller || signal.aborted) return;
          const next = Math.min(99, Math.floor(100 * (completed + bytes) / total));
          if (next !== percent) { percent = next; render(); }
        });
        completed += file.bytes;
      }
      if (active !== controller) return;
      signal.throwIfAborted();
      // Retain the other game's cache and remove outdated files for the game just refreshed.
      const keep = new Set(pack.map(file => new URL(file.url, location.origin).href));
      for (const request of await cache.keys()) {
        if (new URL(request.url).pathname.startsWith('/' + requested + '/assets/') && !keep.has(request.url)) {
          await cache.delete(request);
        }
      }
      if (active !== controller) return;
      percent = 100; state = 'ready';
    } catch {
      if (active === controller) state = 'unavailable';
    } finally {
      clearTimeout(deadline);
      if (active === controller) { active = undefined; render(); enter(); }
    }
  }

  skip.onclick = () => { active?.abort(); enter(); };
  for (const link of links) link.addEventListener('click', event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = link.dataset.starter as Game;
    if (state === 'unavailable' || (game === target && state === 'ready')) return;
    event.preventDefault(); entry = link.href;
    render(); void prepare(target);
  });
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (!connection?.saveData) void prepare('arena');
}
