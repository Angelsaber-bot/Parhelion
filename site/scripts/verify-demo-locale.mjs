// Run after the site build, optionally passing the deployed website as the first argument.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createStaticHandler } from './http.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
let server;
let browser;
const failures = new Set();

async function check(page, stage, locale) {
  const leaks = await page.evaluate(lang => {
    const leaks = new Set();
    function inspect(text, field) {
      const trimmed = (text ?? '').trim();
      if (!trimmed || /^https?:\/\/\S+$|^wss?:\/\/\S+$/.test(trimmed)) return;
      // Key names printed on a physical keyboard can be part of a translated shortcut.
      const words = trimmed.replace(/\b(?:Escape|Esc|Tab|Enter|Space|Shift|Control|Ctrl|Alt|WASD|[A-Z]|F\d{1,2})\b/gi,
        key => key.length === 1 && key !== key.toUpperCase() ? key : '');
      if (lang === 'en' ? /\p{Script=Han}/u.test(trimmed) : /[A-Za-z]/.test(words)) {
        leaks.add(field + ' ' + trimmed.slice(0, 180));
      }
    }
    const rendered = el => el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    inspect(document.title, 'title');
    for (const el of document.body.querySelectorAll('*')) {
      if (el.matches('script,style,option,textarea') || !rendered(el)) continue;
      for (const name of ['aria-label', 'title', 'alt', 'placeholder']) inspect(el.getAttribute(name), name);
      if (el instanceof HTMLSelectElement) inspect(el.selectedOptions[0]?.text, 'selection');
      for (const node of el.childNodes) {
        if (node.nodeType === Node.TEXT_NODE && !el.closest('kbd')) inspect(node.textContent, el.id || el.localName);
      }
    }
    return [...leaks];
  }, locale);
  for (const leak of leaks) failures.add(stage + ' [' + locale + '] ' + leak);
}

try {
  let origin = process.argv[2];
  if (!origin) {
    const site = fileURLToPath(new URL('../', import.meta.url));
    server = createServer(await createStaticHandler(site));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = 'http://127.0.0.1:' + server.address().port;
  }
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  for (const locale of ['zh', 'en']) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    try {
      await context.addInitScript(lang => localStorage.setItem('parhelion-language-v1', lang), locale);
      const page = await context.newPage();
      page.setDefaultTimeout(45000);
      await page.goto(new URL('/', origin).href, { waitUntil: 'domcontentloaded' });
      const picker = page.locator('.parhelion-language select');
      await picker.waitFor();
      assert.equal(await picker.inputValue(), locale);
      await check(page, 'Home', locale);
      await picker.selectOption(locale === 'en' ? 'zh' : 'en');
      await check(page, 'Home switched', locale === 'en' ? 'zh' : 'en');

      await page.goto(new URL('/arena/?low', origin).href, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => typeof document.querySelector('[data-mode=range]')?.onclick === 'function');
      await check(page, 'Arena modes', locale);
      await page.locator('[data-mode=range]').click();
      await page.locator('#range-confirm').waitFor();
      assert.equal(await page.locator('#maps .mapcard').count(), 9);
      const shortcut = page.locator('.gesture-range-setup');
      await shortcut.waitFor();
      assert.equal(await shortcut.textContent(), locale === 'zh' ? '设置摄像头手势' : 'Set up camera gestures');
      await check(page, 'Practice maps', locale);
      await page.locator('#range-confirm').click();
      await page.locator('#hero-confirm').waitFor();
      await check(page, 'Hero selection', locale);
      await page.locator('#hero-confirm').click();
      await page.locator('#weapon-choices [data-weapon]').first().waitFor();
      await check(page, 'Equipment', locale);

      await page.goto(new URL('/world/?q=low', origin).href, { waitUntil: 'domcontentloaded' });
      await page.locator('#start').waitFor();
      await page.locator('.parhelion-language select').waitFor({ state: 'attached' });
      await check(page, 'World start', locale);
    } finally { await context.close(); }
  }
  assert.equal(failures.size, 0, 'Mixed-language labels:\n' + [...failures].join('\n'));
  console.log('Home, Arena preparation and World start passed in Chinese and English.');
} finally {
  await browser?.close();
  if (server?.listening) await new Promise(resolve => server.close(resolve));
}
