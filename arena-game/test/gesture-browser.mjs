// Run after npm run build --prefix site. PLAYWRIGHT_MODULE and CHROMIUM_EXECUTABLE
// select the installed Playwright/Chrome. GESTURE_HAND_FIXTURE can point to a cached
// copy of MediaPipe's right_hands.jpg for an entirely offline run.
import assert from 'node:assert/strict';
import { gestureHand } from './fixtures/gestureHand.ts';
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
        this.dual = false;
        if (String(url).endsWith('/handTracking.worker.js')) this.addEventListener('message', ({data}) => {
          if (data.type !== 'frame') return;
          if (this.dual && camera.rehearsal) {
            const seq = camera.rehearsal;
            // A software-rendered browser can stall between phases. Re-enter with
            // open palms after an actual sample gap, as a player must after loss.
            if (data.timestamp - seq.last > 150 || performance.now() - data.timestamp > 130) seq.start = data.timestamp;
            seq.last = data.timestamp;
            const [a,b] = data.timestamp - seq.start >= 550 ? seq.action : seq.neutral;
            camera.leftSynthetic = a;
            camera.synthetic = b;
          }
          if (this.dual) {
            camera.dualResults.push({ left: data.left?.points[9]?.x, right: data.points?.[9]?.x });
            if (camera.leftSynthetic) data.left = { points: camera.leftSynthetic };
          }
          if (camera.synthetic !== undefined) {
            data.points = camera.synthetic;
            data.world = undefined;
          }
          const age = performance.now() - data.timestamp;
          observed.push({ tracked: data.points?.length === 21, age, palmX: data.points?.[9]?.x, palmY: data.points?.[9]?.y });
          if (camera.sweepStart !== null && camera.trace.length < 100) {
            const frame = { captureMs: Math.round(data.timestamp - camera.sweepStart), ageMs: Math.round(age), timely: age <= 350, tracked: data.points?.length === 21,
              palmX: data.points?.[9]?.x.toFixed(3), palmY: data.points?.[9]?.y.toFixed(3) };
            camera.trace.push(frame);
            // Read the applied angle after the application's worker message handler.
            setTimeout(() => { frame.yaw = window.arena.controls.yaw.toFixed(3); }, 0);
          }
        });
      }
      postMessage(message, ...args) {
        if (message.type === 'init') this.dual = message.dual;
        if (this.dual && message.type === 'frame') camera.crops.push(!!message.crop);
        super.postMessage(message, ...args);
      }
    };
    let image = null;
    const camera = window.cameraFixture = {
      crops: [], dualResults: [], response: 'pending', input: 'blank', tilted: false, offsetX: 0, offsetY: 0,
      sweepStart: null, sweepEnded: false, trace: [], observed, requests: [], tracks: [], release: null,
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
        if (camera.tilted) {
          draw.translate(canvas.width / 2, canvas.height / 2);
          draw.rotate(.22);
          draw.scale(.84, .84);
          draw.translate(-canvas.width / 2, -canvas.height / 2);
          draw.filter = 'brightness(78%)';
        }
        if (camera.input === 'pair') {
          // Mirror one copy of the same photographed palm to form an anatomical pair.
          const half = width / 2, top = (canvas.height - height) / 2;
          draw.drawImage(image, image.width / 2, 0, image.width / 2, image.height, canvas.width / 2, top, half, height);
          draw.translate(canvas.width, 0); draw.scale(-1, 1);
          draw.drawImage(image, image.width / 2, 0, image.width / 2, image.height, canvas.width / 2, top, half, height);
        } else if (camera.input === 'single') {
          // Follow one player in combat. The original, uncropped two-hand image exercises selection in settings.
          draw.drawImage(image, image.width / 2, 0, image.width / 2, image.height,
            canvas.width * .60 - width / 4, (canvas.height - height) / 2, width / 2, height);
        } else draw.drawImage(image, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
        draw.restore();
      }
      function paint() {
        // A player moves continuously while inference is busy. Coupling each photo step
        // to a timely detection would turn a slow camera into a series of deliberate stops.
        if (camera.sweepStart !== null && !camera.sweepEnded) {
          const progress = Math.min(1, (performance.now() - camera.sweepStart) / 2800);
          camera.offsetX = -210 * progress;
          camera.offsetY = -32 * progress;
          if (progress === 1) {
            camera.sweepEnded = true;
            camera.sweepEnd = performance.now();
            camera.sweepEndYaw = window.arena.controls.yaw;
          }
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
    Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', { value: async () => [
      { kind: 'videoinput', deviceId: 'builtin', label: 'Built-in' },
      { kind: 'videoinput', deviceId: 'iphone', label: 'iPhone' },
    ] });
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
  await panel.getByLabel('摄像头 / Camera').selectOption('iphone');
  await panel.getByLabel('分辨率 / Resolution').selectOption('1080');
  assert.deepEqual(await page.evaluate(() => window.cameraFixture.requests), []);
  assert.deepEqual(requests.filter(p => engineRequest.test(p)), [], 'The initial lobby loaded the camera engine');

  await toggle.click();
  await page.waitForFunction(() => typeof window.cameraFixture.release === 'function');
  await waitStatus('starting');
  const request = await page.evaluate(() => window.cameraFixture.requests[0].video);
  assert.equal(request.deviceId.exact, 'iphone');
  assert.equal(request.height.ideal, 1080);
  await toggle.click();
  await waitStatus('off');
  await page.evaluate(() => window.cameraFixture.release());
  await page.waitForFunction(() => window.cameraFixture.tracks.length === 1);
  await assertStopped();
  await waitStatus('off');
  await panel.getByLabel('分辨率 / Resolution').selectOption('auto');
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
  // Feed known geometry at the worker boundary to verify the compiled practice UI
  // independently of the photograph and without dispatching gameplay inputs.
  const practice = panel.locator('.gesture-practice');
  assert.equal(await panel.locator('.gesture-bindings dt').count(), 5);
  async function practicePose(pose, expected) {
    await page.evaluate(points => { window.cameraFixture.synthetic = points; }, gestureHand(pose));
    await practice.filter({hasText: expected}).waitFor();
  }
  await practicePose('spread', /Open palm · ADS off/i);
  await practicePose('victory', /V sign · ADS on/i);
  await practicePose('joined', /Fire recognized · ADS on/i);
  await practicePose('fist', /Closed fist · ADS on/i);
  await practicePose('thumbUp', /Thumbs up · ADS on/i);
  await practicePose('two', /Unrecognized · ADS on/i);
  await practicePose('victory', /V sign · ADS off/i);
  assert.equal(await page.evaluate(() => window.arena.controls.aimHeld), false);
  await page.evaluate(() => {
    const select = document.querySelector('.parhelion-language select');
    select.value = 'zh';
    select.dispatchEvent(new Event('change'));
  });
  await practice.filter({hasText: '胜利手势 · 开镜已关闭'}).waitFor();
  assert.deepEqual(await panel.locator('.gesture-bindings dt').allTextContents(),
    ['张开手掌', '四指并拢', '握拳', '胜利手势', '竖起拇指']);
  await page.evaluate(() => {
    delete window.cameraFixture.synthetic;
    const select = document.querySelector('.parhelion-language select');
    select.value = 'en';
    select.dispatchEvent(new Event('change'));
  });
  console.log('PASS: five practice poses, ambiguous transitions, persistent ADS and both languages');
  await panel.getByRole('button', { name: 'Calibrate four-finger fire' }).click();
  await panel.getByRole('button', { name: 'Cancel calibration' }).click();
  await page.evaluate(() => { window.cameraFixture.tilted = false; window.cameraFixture.input = 'blank'; });
  await toggle.click();
  await waitStatus('off');
  await assertStopped();
  assert.equal(await panel.locator('video').count(), 0);
  console.log('PASS: only the right hand controls the camera; tracking recovered after loss and released the camera');
  await page.evaluate(() => { window.cameraFixture.input = 'pair'; });
  await panel.locator('[data-mode=dual]').click();
  await waitStatus('tracking');
  await page.waitForFunction(() => window.cameraFixture.dualResults.some(r => Math.abs(r.left - r.right) > .2));
  assert.equal(await page.evaluate(() => window.cameraFixture.requests.at(-1).video.width.ideal), 1280);
  async function pair(left, right) {
    await page.evaluate(([a,b]) => {
      delete window.cameraFixture.rehearsal;
      window.cameraFixture.leftSynthetic = a;
      window.cameraFixture.synthetic = b;
    }, [gestureHand(left, .73), gestureHand(right, .28)]);
  }
  const studio = panel.locator('.hand-studio');
  await pair('spread','spread');
  await studio.locator('output').filter({hasText: /Left · Open palm.*Right · Open palm/}).waitFor();
  await page.evaluate(action => {
    const f = window.cameraFixture;
    f.rehearsal = { action, neutral: [f.leftSynthetic, f.synthetic], last: -Infinity, start: 0 };
  }, [gestureHand('victory', .73), gestureHand('joined', .28)]);
  try {
    await studio.locator('output').filter({hasText: /V sign.*Four fingers together.*ADS on/}).waitFor();
  } catch (cause) {
    throw new Error('Dual practice state: ' + await studio.locator('output').textContent() + ' · ' + errors.join(', '), { cause });
  }
  assert.equal(await page.evaluate(() => window.arena.controls.aimHeld), false);
  const leftMode = studio.getByLabel('Left movement'), rightMode = studio.getByLabel('Right aim');
  await leftMode.selectOption('wrist');
  await leftMode.selectOption('micro');
  await rightMode.selectOption('hybrid');
  await pair('spread','spread');
  await studio.locator('output').filter({hasText: /Left · Open palm.*Right · Open palm/}).waitFor();
  const lab = studio.locator('.gesture-lab');
  await lab.getByRole('button',{name:'Start trial'}).click();
  await page.evaluate(action => {
    const f = window.cameraFixture;
    f.rehearsal = {action,neutral:[f.leftSynthetic,f.synthetic],last:-Infinity,start:0};
  }, [gestureHand('spread',.73,.46),gestureHand('spread',.28)]);
  try {
    await lab.locator('output').filter({hasText:/Stop at target/}).waitFor();
  } catch (cause) {
    throw new Error('Movement trial: '+await studio.innerText()+' · '+errors.join(', '),{cause});
  }
  await pair('joined','joined');
  await lab.locator('output').filter({hasText:/Completed/}).waitFor();
  const report = page.waitForEvent('download');
  await lab.getByRole('button',{name:'Export trials JSON'}).click();
  const blob = await report;
  const {trials:[trial]} = JSON.parse(await readFile(await blob.path(),'utf8'));
  assert.equal(trial.settings.movement,'micro'); assert.equal(trial.settings.aiming,'hybrid');
  assert.ok(trial.completed && trial.activationLatencyMs.length===1 && trial.stopLatencyMs.length===1);
  assert.ok(trial.frames>3 && trial.inferenceMs>0 && trial.inferenceFps>0 && trial.accidentalActions===1);
  await leftMode.selectOption('displacement');
  await rightMode.selectOption('relative');
  console.log('PASS: V3 mode selection, concurrent stop/fire, cued start-stop trial and labeled metrics export');
  await studio.getByRole('button', {name:'Calibrate all poses'}).click();
  await pair('spread','spread');
  await studio.locator('p').filter({hasText: /Turn slightly/}).waitFor();
  await page.evaluate(() => {
    const f = window.cameraFixture;
    f.leftSynthetic = f.leftSynthetic.map(p => {
      const x = p.x-.73, y = (p.y-.5)*.75;
      return { x: .73+1.18*(.96*x-.28*y), y: .5+1.18*(.28*x+.96*y)/.75 };
    });
  });
  await studio.locator('p').filter({hasText: /2.9.*Left.*Closed fist/}).waitFor();
  await pair('fist','spread');
  await studio.locator('output').filter({hasText: /Left · Closed fist/}).waitFor();
  const sample = page.waitForEvent('download');
  await studio.getByRole('button', {name:'Export landmarks with this label'}).click();
  assert.equal((await sample).suggestedFilename(), 'arena-Left-fist.json');
  assert.ok(await page.evaluate(() => window.cameraFixture.crops.length > 3 && window.cameraFixture.crops.every(c => !c)));
  await panel.locator('[data-mode=keyboard]').click();
  await assertStopped();
  await page.evaluate(() => {
    delete window.cameraFixture.synthetic; delete window.cameraFixture.leftSynthetic;
  });
  console.log('PASS: exclusive dual landmarks, full-frame inference, separate practice ADS, guided calibration, local export and keyboard fallback');
  await page.evaluate(() => { window.cameraFixture.input = 'single'; });
  await toggle.click();
  await waitStatus('tracking');
  await page.locator('#arena-settings [data-close]').click();
  await page.locator('#range-confirm').click();
  await page.locator('#hero-confirm').click();
  await page.locator('#name').fill('Camera range test');
  await page.locator('#play').click();
  await page.waitForFunction(() => window.arena?.game?.playerAlive && window.arena.controls.locked, null, { timeout: 60000 });
  await page.waitForFunction(() => document.hasFocus() && document.querySelector('.gesture-hud')?.dataset.state === 'tracking');
  async function stationarySamples(count) {
    return page.evaluate(async count => {
      const fixture = window.cameraFixture;
      const samples = [];
      let cursor = fixture.observed.length;
      const deadline = performance.now() + 30000;
      while (samples.length < count && performance.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 16));
        const end = fixture.observed.length;
        const frame = fixture.observed[end - 1];
        if (end !== cursor && frame.tracked && frame.age <= 350) {
          const { yaw, pitch } = window.arena.controls;
          samples.push({ yaw, pitch, palmX: frame.palmX, palmY: frame.palmY });
        }
        cursor = end;
      }
      return samples;
    }, count);
  }
  const rest = await stationarySamples(7);
  assert.equal(rest.length, 7, 'Failed to acquire a stationary right palm in the range');
  const reference = rest.at(-1);
  await page.evaluate(() => {
    const camera = window.cameraFixture;
    const map = window.arena.scene.scene;
    const afterRender = map.onAfterRender;
    camera.world = { frames: 0, calls: 0, triangles: 0 };
    map.onAfterRender = function(renderer, ...rest) {
      afterRender.call(this, renderer, ...rest);
      if (camera.sweepEnded) return;
      const { calls, triangles } = renderer.info.render;
      camera.world.frames++;
      camera.world.calls += calls;
      camera.world.triangles += triangles;
    };
    camera.endWorldMeasurement = () => { map.onAfterRender = afterRender; };
    camera.sweepStartYaw = window.arena.controls.yaw;
    camera.sweepStart = performance.now();
  });
  let final;
  try {
    await page.waitForFunction(() => window.cameraFixture.sweepEnded, null, { timeout: 30000 });
    final = await stationarySamples(10);
  } finally {
    const summary = await page.evaluate(() => {
      const camera = window.cameraFixture;
      camera.endWorldMeasurement();
      const elapsed = (camera.sweepEnd ?? performance.now()) - camera.sweepStart;
      const attempts = camera.trace.filter(frame => frame.captureMs >= 0 && frame.captureMs <= Math.round(elapsed));
      const ages = attempts.map(frame => frame.ageMs).sort((a, b) => a - b);
      const { frames, calls, triangles } = camera.world;
      return { durationMs: Math.round(elapsed), results: attempts.length,
        timelyTracked: attempts.filter(frame => frame.tracked && frame.timely).length,
        ageP50Ms: ages[Math.floor((ages.length - 1) / 2)] ?? null, ageMaxMs: ages.at(-1) ?? null,
        turnDuringMotionDeg: Math.round((camera.sweepStartYaw - (camera.sweepEndYaw ?? window.arena.controls.yaw)) * 180 / Math.PI),
        worldFrames: frames, meanWorldDrawCalls: frames ? Math.round(calls / frames) : null,
        meanWorldTriangles: frames ? Math.round(triangles / frames) : null };
    });
    console.log('Range camera sweep: ' + JSON.stringify(summary));
  }
  assert.equal(final.length, 10, 'Failed to keep tracking the palm at the end of the swipe');
  const held = final.slice(-5);
  const trace = await page.evaluate(() => window.cameraFixture.trace);
  const details = JSON.stringify({ reference, final, trace });
  assert.ok(held.every(sample => reference.palmX - sample.palmX > .28 && reference.palmY - sample.palmY > .04),
    'The detector must see the actual sideways and upward motion: ' + details);
  assert.ok(held.every(sample => reference.yaw - sample.yaw > 3 * Math.PI / 4),
    'One-third-width swipe must turn the actual range view over 135 degrees: ' + details);
  assert.ok(held.every(sample => sample.pitch > reference.pitch + .035),
    'Moving the palm up must also tilt the range view up: ' + details);
  const pitch = held.map(sample => sample.pitch);
  assert.ok(Math.max(...pitch) - Math.min(...pitch) < .025, 'The raised hand must hold its new pitch: ' + details);
  const yaw = held.map(sample => sample.yaw);
  assert.ok(Math.max(...yaw) - Math.min(...yaw) < .025, 'The stationary hand must hold its new heading: ' + details);
  console.log('PASS: the real right-hand photo moved left and up. The range camera turned ' +
    Math.round((reference.yaw - held.at(-1).yaw) * 180 / Math.PI) + ' degrees without a mouse and held the raised pitch.');
  const constraints = await page.evaluate(() => window.cameraFixture.requests);
  assert.equal(constraints.length, 5);
  assert.ok(constraints.every(request => request.video && !request.audio), 'Only video should be requested');
  assert.deepEqual(foreign.filter(url => engineRequest.test(url)), [], 'Tracking tried to fetch external model files');
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  if (server.listening) await new Promise(resolve => server.close(resolve));
}
