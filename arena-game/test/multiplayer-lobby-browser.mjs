// Run against the built site and its bundled room server from two independent browser sessions.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const site = fileURLToPath(new URL('../../site/', import.meta.url));
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const reserve = createServer();
reserve.listen(0, '127.0.0.1');
await once(reserve, 'listening');
const { port } = reserve.address();
await new Promise(resolve => reserve.close(resolve));
const origin = 'http://127.0.0.1:' + port;
const server = fork(path.join(site, 'dist/server.cjs'), [site, String(port)], { silent: true });
const exit = once(server, 'exit');
server.stderr.on('data', bytes => process.stderr.write(bytes));
server.stdout.resume();
let browser;

async function joinLobby(page, hero) {
  await page.addInitScript(() => localStorage.setItem('parhelion-language-v1', 'en'));
  const url = new URL('/arena/', origin);
  url.search = new URLSearchParams({ low: '', hero, server: origin.replace('http:', 'ws:') });
  await page.goto(url.href, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof document.querySelector('[data-mode=online]')?.onclick === 'function');
  const openLobby = page.locator('[data-mode=online]');
  await openLobby.waitFor();
  const entrance = await openLobby.boundingBox();
  assert.ok(entrance && entrance.y >= 0 && entrance.y + entrance.height <= page.viewportSize().height,
    'The multiplayer entrance must be visible on the first screen');
  await openLobby.click();
  await page.locator('#multiplayer-lobby[data-entry=choice]').waitFor();
  for (const id of ['online-host', 'online-join', 'online-edit']) assert.ok(await page.locator('#' + id).isVisible());
  assert.equal(await page.locator('#room-code').isVisible(), false, 'Room codes appear after choosing Join');
  if (hero === 'saber') {
    await page.locator('#online-edit').click();
    const first = page.locator('.room-loadout-slot').first();
    await first.locator('select').selectOption('lumen');
    const before = await page.evaluate(() => localStorage.getItem('arena-lobby'));
    await first.locator('button').click();
    await page.locator('#armory-dialog[aria-busy=false]').waitFor();
    const finish = page.locator('#art-finishes [data-finish="1"]');
    const finishId = await finish.getAttribute('data-finish-id');
    await finish.click();
    await page.locator('#armory-dialog[aria-busy=false]').waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('arena-lobby')), before, 'Preview never writes saved equipment');
    await page.locator('#armory-close').click();
    await first.locator('button').click();
    await page.locator('#armory-dialog[aria-busy=false]').waitFor();
    await finish.click();
    await page.locator('#armory-dialog[aria-busy=false]').waitFor();
    await page.locator('#art-equip').click();
    assert.equal(await page.evaluate(() => localStorage.getItem('arena-lobby')), before, 'Room/profile draft still needs confirmation');
    await page.locator('#room-loadout-dialog [data-confirm]').click();
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('arena-lobby')).skinIds.lumen), finishId);
  }
  await page.locator('#online-join').click();
  await page.locator('#room-code').waitFor();
  assert.equal(await page.locator('#maps').isVisible(), false, 'Joining skips map selection');
  await page.locator('#online-lobby-back').click();
}

async function checkCodeCollision(page) {
  // Send the Worker's collision response over a real socket. The subsequent
  // Colyseus session must use Chromium's native binary WebSocket transport.
  const fixture = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(fixture, 'listening');
  fixture.on('connection', socket => socket.send(JSON.stringify({
    kind: 'error', message: 'This room code is already in use. Please create a new invitation.',
  })));
  const original = await page.evaluateHandle(() => window.WebSocket);
  try {
    await page.evaluate(endpoint => {
      window.WebSocket = new Proxy(window.WebSocket, {
        construct(target, args) {
          if (new URL(args[0], location.href).pathname === '/arena/p2p') args[0] = endpoint;
          return Reflect.construct(target, args);
        },
      });
    }, 'ws://127.0.0.1:' + fixture.address().port);
    await page.locator('#peer-mode').selectOption('direct');
    const before = await page.locator('#peer-link').inputValue();
    await page.locator('#online-host').click();
    await page.locator('#maps .mapcard.on').click();
    await page.locator('#error').filter({ hasText: 'share the new invitation' }).waitFor();
    assert.notEqual(await page.locator('#peer-link').inputValue(), before);
    await page.locator('#peer-mode').selectOption('server');
    console.log('The host received a fresh invitation after a code collision.');
  } finally {
    await page.evaluate(native => { window.WebSocket = native; }, original);
    await original.dispose();
    for (const socket of fixture.clients) socket.terminate();
    await new Promise(resolve => fixture.close(resolve));
  }
}

async function verifyViewport(page, selector) {
  const bounds = await page.locator(selector).boundingBox();
  const viewport = page.viewportSize();
  assert.ok(bounds && bounds.width >= viewport.width - 2 && bounds.height >= viewport.height - 2,
    'The multiplayer screen must cover the viewport: ' + JSON.stringify({ bounds, viewport }));
  assert.ok(await page.locator(selector).evaluate(el => el.scrollWidth <= el.clientWidth + 2),
    'The multiplayer screen must fit without horizontal scrolling');
}

async function screenshot(page, name) {
  const directory = process.env.LOBBY_SCREENSHOTS;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: path.join(directory, name + '.png'), animations: 'disabled' });
}

try {
  const ready = await Promise.race([once(server, 'message').then(([message]) => message), exit]);
  assert.equal(ready.event, 'ready', 'The bundled local game server must be ready');
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
  });
  const host = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const guest = await browser.newPage({ viewport: { width: 390, height: 844 } });
  for (const page of [host, guest]) page.setDefaultTimeout(45000);
  await joinLobby(host, 'saber');
  await verifyViewport(host, '#multiplayer-lobby');
  await screenshot(host, 'desktop-lobby');
  await joinLobby(guest, 'musashi');
  await verifyViewport(guest, '#multiplayer-lobby');
  await screenshot(guest, 'mobile-lobby');
  console.log('Both lobby entrances are interactive and fill their viewports.');
  await host.bringToFront();
  await host.locator('#name').fill('Max');
  await checkCodeCollision(host);
  await host.locator('#room-new').click();
  await host.locator('#maps .mapcard.on').click();
  const codeButton = host.locator('#room-share-pause');
  await host.waitForFunction(() => !document.getElementById('room-share-pause').classList.contains('hidden')
    || document.getElementById('error').textContent.trim());
  assert.equal(await host.locator('#error').textContent(), '');
  await codeButton.waitFor();
  const code = (await codeButton.textContent()).trim();
  assert.match(code, /^[A-HJ-NP-Z2-9]{5}$/);
  console.log('The host created a room and received a shareable code.');
  await guest.bringToFront();
  await guest.locator('#name').fill('Ethan');
  await guest.locator('#online-join').click();
  await guest.locator('#room-code').fill(code);
  await guest.locator('#room-join').click();
  for (const page of [host, guest]) {
    await page.locator('#pause.inviting #room-roster').waitFor();
    await page.waitForFunction(() => {
      const roster = document.getElementById('room-roster');
      return ['Max', 'Ethan'].every(name => roster.textContent.includes(name))
        && ['saber', 'musashi'].every(hero => Array.from(roster.querySelectorAll('img')).some(image =>
          image.src.endsWith('/avatars/' + hero + '.webp') && image.complete && image.naturalWidth > 0));
    });
    await verifyViewport(page, '#pause');
  }
  await screenshot(host, 'desktop-room');
  await screenshot(guest, 'mobile-room');
  console.log('Each client shows the room roster with both names and portraits.');
  await host.locator('#room-ready').click();
  await guest.locator('#room-ready').click();
  await host.locator('#room-start').click();
  await host.locator('#room-controls').waitFor({ state: 'hidden' });
  await guest.locator('#leave').click();
  await guest.locator('#arena-confirm button[value=leave]').click();
  await guest.locator('#multiplayer-lobby').waitFor();
  await host.waitForFunction(() => {
    const roster = document.getElementById('room-roster');
    return roster.textContent.includes('Max') && !roster.textContent.includes('Ethan');
  });
  await host.bringToFront();
  await host.locator('#resume').click();
  await host.waitForFunction(() => document.pointerLockElement === document.getElementById('view'));
  console.log('PASS: desktop host, mobile guest, code join, portraits and names, player departure and entry into play.');
} finally {
  try { await browser?.close(); } finally { server.kill('SIGTERM'); await exit; }
}
