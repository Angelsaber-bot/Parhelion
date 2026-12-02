import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const origin = 'https://parhelion-game.pages.dev';
const browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const context = await browser.newContext();
await context.addInitScript(() => {
  const connections = window.__testWebRTC = [];
  const Connection = RTCPeerConnection;
  window.RTCPeerConnection = class extends Connection {
    constructor(...args) {
      super(...args);
      const connection = { ice: this, gathered: [], states: [], dataOpen: 0 };
      connections.push(connection);
      this.addEventListener('icecandidate', event => { if (event.candidate) connection.gathered.push(event.candidate.type); });
      this.addEventListener('iceconnectionstatechange', () => connection.states.push(this.iceConnectionState));
      this.addEventListener('datachannel', event => event.channel.addEventListener('open', () => connection.dataOpen++));
    }
  };
});
const host = await context.newPage();
const guest = await context.newPage();
async function diagnostics(page) {
  return page.evaluate(async () => Promise.all(window.__testWebRTC.map(async ({ ice, gathered, states, dataOpen }) => {
    const stats = await ice.getStats().catch(() => []);
    const types = [...stats.values()].filter(report => ['local-candidate', 'remote-candidate', 'candidate-pair'].includes(report.type))
      .map(({ type, candidateType, protocol, state, nominated }) => ({ type, candidateType, protocol, state, nominated }));
    return { gathered, states, dataOpen, types };
  }))).catch(() => []);
}
try {
  await host.goto(origin, { waitUntil: 'domcontentloaded' });
  await host.getByRole('status').filter({ hasText: /starter files ready|启动资源已缓存/ }).waitFor({ timeout: 40_000 });
  const assetCount = await host.evaluate(async () => (await (await caches.open('parhelion-starter-v1')).keys()).length);
  assert(assetCount >= 4, 'starter assets are cached');
  const cachedScript = host.waitForResponse(res => /\/arena\/assets\/index-.+\.js$/.test(new URL(res.url()).pathname));
  await host.getByRole('link', { name: /Enter Arena|进入竞技场/ }).click();
  assert((await cachedScript).fromServiceWorker(), 'game navigation uses the starter cache');

  await host.locator('.tab[data-mode=online]').click();
  await host.locator('#peer-mode').selectOption('direct');
  await host.locator('#name').fill('LocalHostQA');
  const invite = await host.locator('#peer-link').inputValue();
  await guest.goto(invite, { waitUntil: 'domcontentloaded' }).catch(() => { throw new Error('Guest navigation failed'); });
  assert.equal(await guest.locator('#peer-mode').inputValue(), 'direct');
  await guest.locator('#name').fill('LocalGuestQA');

  await host.locator('#play').click();
  await host.waitForFunction(() => window.session?.transport === 'peer-host', null, { timeout: 45_000 });
  await guest.locator('#play').click();
  await guest.waitForFunction(() => window.session?.transport === 'peer', null, { timeout: 45_000 });
  await guest.waitForFunction(() => window.game?.latest?.players?.some(player => player.name === 'LocalHostQA'), null, { timeout: 12_000 });
  await host.waitForFunction(() => window.game?.latest?.players?.some(player => player.name === 'LocalGuestQA'), null, { timeout: 12_000 });
  await guest.waitForFunction(() => window.game?.latest?.phase === 'live' && window.game?.roomRttMs != null, null, { timeout: 14_000 });
  const guestState = await guest.evaluate(() => ({ phase: window.game.latest.phase, rtt: window.game.roomRttMs }));
  assert(guestState.rtt >= 0);
  console.log(JSON.stringify({ pool: 'same CI machine; no school-network RTT claim', assetCount, guestState, browserTransport: await diagnostics(guest) }));
} catch {
  const error = await guest.locator('#error').textContent().catch(() => undefined);
  console.error(JSON.stringify({ error, host: await diagnostics(host), guest: await diagnostics(guest) }));
  throw new Error('Public WebRTC browser acceptance failed');
} finally { await browser.close(); }
