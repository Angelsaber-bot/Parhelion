import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const site = new URL('../web/', import.meta.url);
const require = createRequire(new URL('../../arena-game/package.json', import.meta.url));
function bundleScript(name) {
  return require('esbuild').buildSync({
    entryPoints: [fileURLToPath(new URL(name, site))], bundle: true, write: false, format: 'iife',
  }).outputFiles[0].text;
}
const source = bundleScript('nav.js');

test('a six-digit homepage invite opens Arena and preserves leading zeroes', () => {
  const bundle = bundleScript('home.ts');
  const location = new URL('https://parheliongame.xyz/?map=sakura&other=1#042619');
  const redirects = [], handlers = {};
  location.replace = value => redirects.push(value);
  vm.runInNewContext(bundle, { URL, URLSearchParams, location, window: {
    addEventListener: (event, listener) => { handlers[event] = listener; },
  } });
  assert.deepEqual(redirects, ['https://parheliongame.xyz/arena/?map=sakura#042619']);
  location.hash = 'world';
  handlers.hashchange();
  assert.equal(redirects.length, 1);
  location.hash = '000123';
  handlers.hashchange();
  assert.match(redirects.at(-1), /#000123$/);
});

function boot({ search = '', readyState = 'loading', origin = 'http://127.0.0.1:43110' } = {}) {
  class Input { value = 'ws://old:2567'; }
  const elements = { server: new Input() }, documentEvents = {}, windowEvents = {};
  elements.server.parentElement = { append(element) { elements[element.id] = element; } };
  const document = {
    readyState, pointerLockElement: null, documentElement: { lang: 'zh-CN' },
    getElementById(id) { return elements[id] ?? null; },
    createElement(tag) {
      return {
        tag, children: [],
        setAttribute(key, value) { this[key] = value; },
        append(...children) { this.children.push(...children); },
        addEventListener(key, value) { this[key] = value; },
      };
    },
    body: { append(element) { elements[element.id] = element; } },
    addEventListener(key, value) { documentEvents[key] = value; },
  };
  const window = { addEventListener(key, value) { const previous = windowEvents[key]; windowEvents[key] = previous ? (() => { previous(); value(); }) : value; } };
  const localeListeners = [];
  class MutationObserver {
    constructor(refresh) { localeListeners.push(refresh); }
    observe() {}
  }
  const context = vm.createContext({ document, MutationObserver, window, HTMLInputElement: Input, URLSearchParams, location: { search, origin } });
  vm.runInContext(source, context);
  return { elements, document, documentEvents, windowEvents, context, localeListeners };
}

test('home link is native navigation and injection is idempotent', () => {
  const state = boot(), nav = state.elements['parhelion-home-nav'];
  assert.equal(nav.children[0].href, '/');
  assert.equal(nav['aria-label'], '游戏导航');
  vm.runInContext(source, state.context);
  assert.equal(state.elements['parhelion-home-nav'], nav);
});

test('pointer lock hides navigation; Escape release and page restore reveal it', () => {
  const state = boot(), nav = state.elements['parhelion-home-nav'];
  assert.equal(nav.hidden, false);
  state.document.pointerLockElement = {};
  state.documentEvents.pointerlockchange();
  assert.equal(nav.hidden, true);
  state.document.pointerLockElement = null;
  state.documentEvents.pointerlockchange();
  assert.equal(nav.hidden, false);
  state.windowEvents.pageshow();
  assert.equal(nav.hidden, false);
  assert.equal(state.documentEvents.keydown, undefined, 'never intercept game keys');
});

test('server field points to same-origin WebSocket including selected port', () => {
  const state = boot();
  assert.equal(state.elements.server.value, 'ws://127.0.0.1:43110');
  state.elements.server.value = 'ws://old:2567'; // Original module may finish later.
  state.windowEvents.load();
  assert.equal(state.elements.server.value, 'ws://127.0.0.1:43110');
  assert.equal(boot({ origin: 'https://example.test' }).elements.server.value, 'wss://example.test');
});

test('explicit server query is respected and already-loaded page initializes', () => {
  const explicit = boot({ search: '?server=ws://custom:4000' });
  assert.equal(explicit.elements.server.value, 'ws://old:2567');
  assert.ok(explicit.elements['parhelion-online-note']);
  const loaded = boot({ readyState: 'complete' });
  assert.equal(loaded.windowEvents.load, undefined);
  assert.equal(loaded.elements.server.value, 'ws://127.0.0.1:43110');
});

test('landing links both games, every chapter map and every World region with local assets only', () => {
  const html = readFileSync(new URL('index.html', site), 'utf8');
  assert.match(html, /href="\/arena\/"/);
  assert.match(html, /href="\/world\/"/);
  assert.match(html, /lang="zh-CN"/);
  assert.doesNotMatch(html.replace('<script type="module" src="/site/home-language.js"></script>', ''), /<iframe|<canvas|<script|https?:\/\//);
  // home-language.js is generated by the build; every other referenced file is source.
  for (const [, asset] of html.matchAll(/(?:src|href)="\/site\/([^"#]+)"/g)) {
    if (asset !== 'home-language.js') assert.ok(statSync(fileURLToPath(new URL(asset, site))).isFile(), asset);
  }
  for (const [, asset] of readFileSync(new URL('style.css', site), 'utf8').matchAll(/url\(\/site\/([^)]+)\)/g)) {
    assert.ok(statSync(fileURLToPath(new URL(asset, site))).isFile(), asset);
  }
  for (const id of ['aster', 'camlann', 'blackflag', 'frostcourt', 'sakura', 'lishan', 'suntemple', 'orleans']) assert.match(html, new RegExp(`href="/arena/\\?map=${id}"`));
  for (const id of ['britain', 'blacksail', 'winter', 'kyoto', 'qin', 'egypt', 'orleans', 'home']) assert.match(html, new RegExp(`href="/world/\\?region=${id}"`));
  assert.doesNotMatch(html, /neon|zenith|夜港|日冕/i);
});

test('local and public navigation switch languages with the game', () => {
  const state = boot();
  const nav = state.elements['parhelion-home-nav'];
  const note = state.elements['parhelion-online-note'];
  for (const [lang, home, instruction] of [
    ['en', '← Home', 'Turn off bot fill to leave seats for friends.'],
    ['zh-CN', '← 返回首页', '与好友同房时，请关闭人机补位。'],
  ]) {
    state.document.documentElement.lang = lang;
    for (const refresh of state.localeListeners) refresh();
    assert.equal(nav.children[0].textContent, home);
    assert.equal(note.textContent, instruction);
    assert.doesNotMatch(nav['aria-label'], lang === 'en' ? /[\p{Script=Han}]/u : /[A-Za-z]/);
  }
});

test('homepage branding, destinations and starter text have single-language labels', () => {
  const html = readFileSync(new URL('index.html', site), 'utf8');
  const labels = [...html.matchAll(/<[^<>]*\bdata-en="([^"]*)"[^<>]*>([^<>]*)<\//g)];
  assert.ok(labels.length >= 24);
  for (const [, en, zh] of labels) {
    assert.doesNotMatch(en, /[\p{Script=Han}]/u);
    assert.doesNotMatch(zh, /[A-Za-z]/);
  }
  const body = html.slice(html.indexOf('<body>')).replace(/<[^>]*>/g, '');
  assert.doesNotMatch(body, /[A-Za-z]/);
});
