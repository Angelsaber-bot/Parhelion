// Run after npm run build --prefix site. PLAYWRIGHT_MODULE and CHROMIUM_EXECUTABLE
// select the installed Playwright/Chrome. GESTURE_HAND_FIXTURE can point to a cached
// copy of MediaPipe's right_hands.jpg for an entirely offline run.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createStaticHandler } from '../../site/scripts/http.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const source = 'https://storage.googleapis.com/mediapipe-assets/right_hands.jpg?generation=1692122016203904';
const digest = '4b5134daa4cb60465535239535f9f74c2842aba3aa5fd30bf04ef5678f93d87f';
async function handPhoto() {
  if (process.env.GESTURE_HAND_FIXTURE) return readFile(process.env.GESTURE_HAND_FIXTURE);
  const response = await fetch(source, { signal: AbortSignal.timeout(30000) });
  assert.ok(response.ok, `Upstream test photo: ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

// Exercise the production local server's paths and MIME types, including requests
// from workers, which are not necessarily visible in the window's Resource Timing.
const serve = await createStaticHandler(fileURLToPath(new URL('../../site/', import.meta.url)));
const requests = [];
const server = createServer((req, res) => {
  requests.push(new URL(req.url, 'http://localhost').pathname);
  void serve(req, res);
});
let browser;
try {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE,
    headless: true,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'],
  });
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const foreign = [];
  await page.context().route('**/*', route => {
    const address = new URL(route.request().url());
    if (!['http:', 'https:'].includes(address.protocol) || address.origin === origin) return route.continue();
    foreign.push(address.href);
    return route.abort();
  });
  // Only replace the camera device. The compiled application loads and runs the
  // actual worker/model and receives a normal HTMLVideoElement + MediaStream.
  await page.addInitScript(() => {
    localStorage.setItem('parhelion-language-v1', 'en');
    // Measure the actual model's responses in this fixture, including time spent off the UI thread.
    const observed = [];
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(url, options) {
        super(url, options);
        if (String(url).endsWith('/handTracking.worker.js')) this.addEventListener('message', ({data}) => {
          if (data.type === 'frame') observed.push({ tracked: data.points?.length === 21, age: performance.now() - data.timestamp, palmX: data.points?.[9]?.x, yaw: window.arena?.controls.yaw });
        });
      }
    };
    let image = null;
    const camera = window.cameraFixture = {
      response: 'pending', input: 'blank', tilted: false, motion: false, offsetX: 0, offsetY: 0, sweep: null, observed, requests: [], tracks: [], release: null,
      async loadPhoto(encoded) {
        image = new Image();
        image.src = 'data:image/jpeg;base64,' + encoded;
        await image.decode();
      },
    };
    function stream() {
      const canvas = document.createElement('canvas');
      canvas.width = 640; canvas.height = 480;
      const draw = canvas.getContext('2d');
      const still = document.createElement('canvas');
      still.width = canvas.width; still.height = canvas.height;
      const stillDraw = still.getContext('2d');
      let lastImage, lastInput, lastTilt, lastX, lastY;
      function paintPhoto(draw) {
        draw.fillStyle = '#303030';
        draw.fillRect(0, 0, canvas.width, canvas.height);
        if (!image || camera.input === 'blank') return;
        const scale = Math.min(canvas.width / image.width, canvas.height / image.height);
        const width = image.width * scale, height = image.height * scale;
        draw.save();
        if (camera.input === 'mirrored') {
          draw.translate(canvas.width, 0);
          draw.scale(-1, 1);
        }
        draw.translate(camera.offsetX, camera.offsetY);
        if (camera.motion) draw.translate(55 * Math.sin(performance.now() / 450), 0);
        if (camera.tilted) {
          draw.translate(canvas.width / 2, canvas.height / 2);
          draw.rotate(.22);
          draw.scale(.84, .84);
          draw.translate(-canvas.width / 2, -canvas.height / 2);
          draw.filter = 'brightness(78%)';
        }
        draw.drawImage(image, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
        draw.restore();
      }
      function paint() {
        if (camera.sweep) {
          const progress = Math.min(1, (performance.now() - camera.sweep.start) / 1900);
          camera.offsetX = camera.sweep.pixels * progress;
          if (progress === 1) camera.sweep = null;
        }
        if (camera.motion) {
          paintPhoto(draw);
          return;
        }
        // A fixed pose has identical pixels. Keep emitting camera frames without
        // filtering and rotating the photograph again on every capture tick.
        if (image !== lastImage || camera.input !== lastInput || camera.tilted !== lastTilt || camera.offsetX !== lastX || camera.offsetY !== lastY) {
          paintPhoto(stillDraw);
          lastImage = image;
          lastInput = camera.input;
          lastTilt = camera.tilted;
          lastX = camera.offsetX;
          lastY = camera.offsetY;
        }
        draw.drawImage(still, 0, 0);
      }
      paint();
      const video = canvas.captureStream(18);
      const track = video.getVideoTracks()[0];
      camera.tracks.push(track);
      const timer = setInterval(() => {
        if (track.readyState === 'ended') clearInterval(timer);
        else paint();
      }, 55);
      return video;
    }
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async constraints => {
      camera.requests.push(constraints);
      if (camera.response === 'denied') throw new DOMException('Camera permission denied', 'NotAllowedError');
      if (camera.response === 'pending') await new Promise(resolve => { camera.release = resolve; });
      return stream();
    } });
  });
  const panel = page.locator('.gesture-settings');
  const engineRequest = /handTracking|hand[-_]landmark|vision[_-](?:bundle|wasm)|\.wasm$/i;
  async function waitStatus(state) {
    try {
      await page.locator(`.gesture-settings[data-state="${state}"]`).waitFor({ timeout: 60000 });
    } catch (cause) {
      const feedback = await panel.locator('.gesture-feedback').textContent({ timeout: 1000 }).catch(() => '');
      throw new Error(`Expected "${state}". Feedback: ${feedback}. Tracking assets: ${requests.filter(p => engineRequest.test(p)).join(', ')}. Browser errors: ${errors.join(', ')}`, { cause });
    }
  }
  const toggle = page.locator('#gesture-camera-toggle');
  async function assertStopped() {
    await page.waitForFunction(() => window.cameraFixture.tracks.every(track => track.readyState === 'ended'));
  }
  await page.goto(origin + '/arena/?low&test&mode=range');
  await page.locator('.gesture-range-setup').click();
  await waitStatus('off');
  assert.equal(await panel.locator('select').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.cameraFixture.requests), []);
  assert.deepEqual(requests.filter(p => engineRequest.test(p)), [], 'The initial lobby loaded the camera engine');

  await toggle.click();
  await page.waitForFunction(() => typeof window.cameraFixture.release === 'function');
  await waitStatus('starting');
  await toggle.click();
  await waitStatus('off');
  await page.evaluate(() => window.cameraFixture.release());
  await page.waitForFunction(() => window.cameraFixture.tracks.length === 1);
  await assertStopped();
  await waitStatus('off');
  console.log('PASS: camera off by default, range shortcut and cancel during pending permission');

  await page.evaluate(() => { window.cameraFixture.response = 'denied'; });
  await toggle.click();
  await waitStatus('error');
  assert.match(await page.locator('.gesture-feedback').innerText(), /allow camera access/i);
  assert.equal(await toggle.isEnabled(), true);
  console.log('PASS: denied permission gives an actionable retry');

  const photo = await handPhoto();
  assert.equal(createHash('sha256').update(photo).digest('hex'), digest, 'Unexpected test fixture contents');
  await page.evaluate(async encoded => {
    await window.cameraFixture.loadPhoto(encoded);
    window.cameraFixture.response = 'granted';
  }, photo.toString('base64'));

  await toggle.click();
  await waitStatus('searching');
  // This source shows two anatomic right hands. Mirroring the raw pixels makes them left hands.
  await page.evaluate(() => { window.cameraFixture.input = 'mirrored'; });
  const leftOnly = await page.evaluate(() => window.cameraFixture.observed.length);
  await page.waitForFunction(n => window.cameraFixture.observed.length >= n + 8, leftOnly);
  const leftFrames = await page.evaluate(n => window.cameraFixture.observed.slice(n, n + 8), leftOnly);
  assert.ok(leftFrames.every(frame => !frame.tracked), 'The other hand must not take control');
  await page.evaluate(() => { window.cameraFixture.input = 'original'; });
  await waitStatus('tracking');
  await page.evaluate(() => { window.cameraFixture.input = 'blank'; });
  await waitStatus('searching');
  await page.evaluate(() => { window.cameraFixture.tilted = true; window.cameraFixture.input = 'original'; });
  await waitStatus('tracking');
  assert.equal(await panel.locator('.gesture-frame video').isVisible(), true);
  const start = await page.evaluate(() => window.cameraFixture.observed.length);
  await page.waitForFunction(n => window.cameraFixture.observed.length >= n + 10, start);
  const observed = await page.evaluate(n => window.cameraFixture.observed.slice(n, n + 10), start);
  const hits = observed.filter(frame => frame.tracked).length;
  const age = observed.map(frame => frame.age).sort((a,b) => a-b);
  console.log('Tilted/dimmed right-hand photo: ' + hits + '/10 tracked, median capture-to-result ' + Math.round(age[5]) + ' ms');
  assert.ok(hits >= 8, 'Recognition must stay on the transformed photo across frames');
  const usable = observed.filter(frame => frame.tracked && frame.age <= 350).length;
  console.log(usable + '/10 frames within the combat input age limit');
  assert.ok(usable >= 8, 'Most tracked frames must arrive in time to control the game');
  await panel.getByRole('button', { name: 'Calibrate four-finger fire' }).click();
  await panel.getByRole('button', { name: 'Cancel calibration' }).click();
  await page.evaluate(() => { window.cameraFixture.tilted = false; window.cameraFixture.input = 'blank'; });
  await toggle.click();
  await waitStatus('off');
  await assertStopped();
  assert.equal(await panel.locator('video').count(), 0);
  console.log('PASS: only the right hand controls the camera; tracking recovered after loss and released the camera');
  await page.evaluate(() => { window.cameraFixture.input = 'original'; });
  await toggle.click();
  await waitStatus('tracking');
  await page.locator('#arena-settings [data-close]').click();
  await page.locator('#name').fill('Camera range test');
  await page.locator('#play').click();
  await page.waitForFunction(() => window.arena?.game?.playerAlive && window.arena.controls.locked, null, { timeout: 60000 });
  await page.waitForFunction(() => document.hasFocus() && document.querySelector('.gesture-hud')?.dataset.state === 'tracking');
  const yaw = await page.evaluate(() => {
    window.cameraFixture.motion = true;
    return window.arena.controls.yaw;
  });
  try {
    await page.waitForFunction(start => Math.abs(window.arena.controls.yaw - start) > .06, yaw, { timeout: 30000 });
  } catch (error) {
    const state = await page.evaluate(() => ({
      alive: window.arena.game.playerAlive, locked: window.arena.controls.locked, focus: document.hasFocus(),
      mode: window.arena.controls.usingHandAim, scale: window.arena.scene.renderer.getPixelRatio(), lastFrames: window.cameraFixture.observed.slice(-12),
    }));
    throw new Error('Live range aim did not move: ' + JSON.stringify(state), {cause: error});
  }
  console.log('PASS: moving the hand photo rotated the live training-range view with no mouse movement');
  // Keep the hand raised after moving it. This is a position change, not a request
  // for continuing angular velocity. Measure the actual range controls on fresh camera frames.
  async function trackedPitches(count) {
    return page.evaluate(async count => {
      const fixture = window.cameraFixture;
      const pitches = [];
      let cursor = fixture.observed.length;
      const deadline = performance.now() + 30000;
      while (pitches.length < count && performance.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 16));
        const end = fixture.observed.length;
        if (end !== cursor && fixture.observed[end - 1].tracked && fixture.observed[end - 1].age <= 350) {
          pitches.push(window.arena.controls.pitch);
        }
        cursor = end;
      }
      return pitches;
    }, count);
  }
  await page.evaluate(() => { window.cameraFixture.motion = false; });
  const rest = await trackedPitches(6);
  assert.equal(rest.length, 6, 'Failed to acquire a stationary reference palm');
  await page.evaluate(() => { window.cameraFixture.offsetY = -32; });
  const raised = await trackedPitches(14);
  assert.equal(raised.length, 14, 'Failed to keep tracking the raised palm');
  const steady = raised.slice(-7);
  assert.ok(steady.every(p => p > rest.at(-1) + .035), 'Moving the hand up must tilt the view up');
  assert.ok(Math.max(...steady) - Math.min(...steady) < .025, 'Holding the hand up must hold the new pitch');
  console.log('PASS: one upward palm movement tilted the range camera up; holding it there kept pitch steady.');
  const sweep = await page.evaluate(() => {
    const fixture = window.cameraFixture;
    const palmX = fixture.observed.filter(frame => frame.tracked).at(-1).palmX;
    const sign = palmX < .5 ? 1 : -1;
    fixture.sweep = { start: performance.now(), pixels: sign * 210 };
    return { yaw: window.arena.controls.yaw, sign, firstFrame: fixture.observed.length, palmX };
  });
  await page.waitForFunction(({ yaw, sign }) => (window.arena.controls.yaw - yaw) * sign > 3 * Math.PI / 4,
    sweep, { timeout: 20000 }).catch(async error => {
      const state = await page.evaluate(start => ({
        yaw: window.arena.controls.yaw, locked: window.arena.controls.locked,
        alive: window.arena.game.playerAlive, startFrames: window.cameraFixture.observed.slice(start, start + 30),
      }), sweep.firstFrame);
      throw new Error('A one-third-width swipe failed to produce a large turn: ' + JSON.stringify({ sweep, state }), { cause: error });
    });
  console.log('PASS: swiping the real right-hand photo across one third of the camera turned the range view over 135 degrees.');
  const constraints = await page.evaluate(() => window.cameraFixture.requests);
  assert.equal(constraints.length, 4);
  assert.ok(constraints.every(request => request.video && !request.audio), 'Only video should be requested');
  assert.deepEqual(foreign.filter(url => engineRequest.test(url)), [], 'Tracking tried to fetch external model files');
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  if (server.listening) await new Promise(resolve => server.close(resolve));
}
