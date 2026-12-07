// Run from arena-game: PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/peer-browser.mjs
// CHROMIUM_EXECUTABLE can select an installed Chromium. The default Worker runs locally.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { unstable_dev } from 'wrangler';

const arena = fileURLToPath(new URL('../', import.meta.url));
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const bundle = await build({
  absWorkingDir: arena, bundle: true,
  stdin: { resolveDir: arena, contents: `export { joinPeerRoom } from './src/network/peerSession.ts';
    export { createPeerInvite } from './shared/peerInvite.ts';` },
  globalName: 'PeerClient', format: 'iife', platform: 'browser', write: false,
});
const browser = await chromium.launch({
  headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE,
  args: ['--disable-features=WebRtcHideLocalIpsWithMdns'],
});
let worker;

async function openClient(signalOrigin, blocked) {
  const page = await browser.newPage();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  cdp.on('Network.webSocketHandshakeResponseReceived', ({ response }) => {
    console.log('Arena WebSocket upgrade:', response.status, response.statusText);
  });
  cdp.on('Network.webSocketFrameError', ({ errorMessage }) => console.error('Arena WebSocket:', errorMessage));
  const health = new URL('/health', signalOrigin);
  health.protocol = health.protocol === 'wss:' ? 'https:' : 'http:';
  const response = await page.goto(health.href);
  assert.equal(response?.status(), 200, 'Could not reach the Arena Worker over HTTP');
  assert.equal(await response.text(), 'Parhelion Arena server OK');
  await page.setContent('<!doctype html><title>Arena private room test</title>');
  await page.evaluate(({ signalOrigin, blocked }) => {
    const Socket = WebSocket, PeerConnection = RTCPeerConnection;
    window.gameFramesSent = 0;
    window.dataFramesSent = 0;
    window.WebSocket = class extends Socket {
      constructor(value, protocols) {
        const url = new URL(value);
        if (url.pathname !== '/arena/p2p') throw new Error('Unexpected game socket ' + url.pathname);
        super(signalOrigin + url.pathname + url.search, protocols ?? []);
        this.addEventListener('close', event => console.debug('Arena socket closed', event.code, event.reason));
      }
      send(raw) {
        if (JSON.parse(raw).kind === 'game') window.gameFramesSent++;
        super.send(raw);
      }
    };
    window.RTCPeerConnection = class extends PeerConnection {
      constructor(config) {
        // Relay-only ICE without TURN produces zero usable candidates, even on a single machine.
        super({ ...config, iceServers: [], iceTransportPolicy: blocked ? 'relay' : 'all' });
      }
      createDataChannel(...args) {
        const channel = super.createDataChannel(...args);
        window.hostChannel = channel;
        const send = channel.send.bind(channel);
        channel.send = frame => { window.dataFramesSent++; send(frame); };
        return channel;
      }
    };
  }, { signalOrigin, blocked });
  page.on('console', message => {
    if (message.text().startsWith('Arena socket closed')) console.log(message.text());
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  return page;
}

async function join(page, invite, host) {
  return page.evaluate(async ({ invite, host }) => {
    const session = await PeerClient.joinPeerRoom({
      layout: '2v2', team: 'auto', name: host ? 'Host' : 'Guest',
      char: 0, skins: [], bots: false,
    }, invite, host, new AbortController().signal);
    window.session = session;
    window.report = { tick: 0, phase: 'waiting', countdown: false, players: [], feedback: -1, rtts: 0, closed: false };
    session.onSnapshot = snap => {
      report.tick = snap.tick;
      report.phase = snap.phase;
      if (snap.phase === 'countdown') report.countdown = true;
      report.players = snap.players.map(p => ({ id: p.id, team: p.team, char: p.char, seq: p.lastSeq }));
    };
    session.onFeedback = feedback => { report.feedback = feedback.seq; };
    session.onRoomRtt = ms => { if (Number.isFinite(ms) && ms >= 0) report.rtts++; };
    session.onClose = () => { report.closed = true; };
    return session.id;
  }, { invite, host });
}

async function sendAndVerify(host, guest, guestId, sequence) {
  const before = await guest.evaluate(() => ({ tick: report.tick, rtts: report.rtts }));
  await guest.evaluate(seq => session.send([{
    seq, mx: 1, mz: 0, yaw: 0, pitch: 0, buttons: 0, weapon: 0, view: report.tick,
  }]), sequence);
  for (const page of [host, guest]) {
    await page.waitForFunction(({ id, seq }) => report.players.length === 2 &&
      report.players.some(p => p.id === id && p.seq >= seq), { id: guestId, seq: sequence }, { timeout: 10000 });
  }
  await guest.waitForFunction(({ before, sequence }) =>
    report.feedback >= sequence && report.tick > before.tick && report.rtts > before.rtts,
  { before, sequence }, { timeout: 10000 });
  assert.equal(await guest.evaluate(() => report.closed), false);
}

async function match(signalOrigin, blocked) {
  const host = await openClient(signalOrigin, blocked);
  const guest = await openClient(signalOrigin, blocked);
  try {
    const invite = await host.evaluate(() => PeerClient.createPeerInvite());
    const hostId = await join(host, invite, true);
    const code = await host.evaluate(() => session.peerRoomCode);
    assert.match(code, /^\d{6}$/, 'The host must receive a six-digit code it can share');
    const guestId = await join(guest, code, false);
    assert.notEqual(hostId, guestId);
    assert.equal(await guest.evaluate(() => session.transport), blocked ? 'peer-relay' : 'peer');
    for (const page of [host, guest]) {
      await page.waitForFunction(ids => report.countdown && report.phase === 'live' &&
        ids.every(id => report.players.some(p => p.id === id && p.char === 0)) &&
        new Set(report.players.map(p => p.team)).size === 2, [hostId, guestId], { timeout: 15000 });
    }
    await sendAndVerify(host, guest, guestId, 1);
    if (blocked) {
      assert.equal(await host.evaluate(() => dataFramesSent), 0);
      assert.ok(await guest.evaluate(() => gameFramesSent > 0));
      console.log('Six-digit join with blocked ICE: two-player snapshots, input acknowledgement and RTT over the private relay.');
    } else {
      assert.ok(await host.evaluate(() => dataFramesSent > 0));
      assert.equal(await guest.evaluate(() => gameFramesSent), 0);
      console.log('Six-digit join over direct WebRTC: two-player snapshots, input acknowledgement and RTT over the data channel.');
      await host.evaluate(() => hostChannel.close());
      await guest.waitForFunction(() => session.transport === 'peer-relay', null, { timeout: 12000 });
      await sendAndVerify(host, guest, guestId, 2);
      assert.ok(await guest.evaluate(() => gameFramesSent > 0));
      assert.equal(await guest.evaluate(() => session.id), guestId);
      console.log('Interrupted WebRTC: same two seats, continuing snapshots, new input acknowledgement and RTT.');
    }
  } finally {
    await Promise.all([guest.close(), host.close()]);
  }
}

try {
  let signalOrigin = process.env.PEER_TEST_SIGNAL_ORIGIN;
  if (!signalOrigin) {
    worker = await unstable_dev(arena + 'worker/index.ts', {
      config: arena + 'worker/wrangler.toml', ip: '127.0.0.1', port: 0, inspectorPort: 0, local: true, persist: false,
      experimental: { disableExperimentalWarning: true, watch: false },
    });
    signalOrigin = 'ws://' + worker.address + ':' + worker.port;
  }
  await match(signalOrigin, false);
  await match(signalOrigin, true);
} finally {
  await browser.close();
  await worker?.stop();
}
