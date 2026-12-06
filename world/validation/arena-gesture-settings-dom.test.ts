import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import type { mountGestureControls } from '../../arena-game/src/ui/gestureControls';

function landmarks(pose: 'open' | 'relaxed' | 'spread' | 'joined' = 'open') {
  const points = [[0, 0], [.32, .3], [.52, .5], [.7, .62], [.87, .66]];
  const gun = pose === 'spread' || pose === 'joined';
  const shift = pose === 'spread' ? .2 : -.095;
  for (const [index, x] of [.4, .12, -.16, -.44].entries()) {
    const base = index === 3 ? .77 : 1;
    const folded = pose === 'relaxed' || (gun && index >= 2);
    const tipShift = gun ? [shift, -shift, 0, 0][index] : 0;
    points.push(
      [x, base], [x + tipShift * .4, base + .27],
      [x + tipShift * .7, base + (folded ? .21 : .46)], [x + tipShift, base + (folded ? .08 : .67)],
    );
  }
  return points.map(([x, y]) => ({x: .5 + x * .1, y: .5 + y * .1 * 4 / 3}));
}

test('camera settings rehearse combat gestures, enforce freshness and retain the mode and calibration', async () => {
  const entry = fileURLToPath(new URL('../../arena-game/src/ui/gestureControls.ts', import.meta.url));
  const bundle = await build({entryPoints: [entry], write: false, bundle: true, format: 'iife', globalName: 'gestures', loader: {'.css': 'empty'}});
  const dom = new JSDOM('<dialog open></dialog><div id="hud"></div>', {url: 'https://arena.test', runScripts: 'outside-only'});
  const w = dom.window, d = w.document;
  w.localStorage.setItem('parhelion-language-v1', 'en');
  Object.defineProperty(w.HTMLCanvasElement.prototype, 'getContext', {value: () => null});
  let now = 0;
  Object.defineProperty(w.performance, 'now', {value: () => now});
  try {
    const mount = w.eval(bundle.outputFiles[0].text + '\ngestures.mountGestureControls') as typeof mountGestureControls;
    const dialog = d.querySelector('dialog')!;
    let cameraRequests = 0, calibrations = 0;
    const create = () => mount(dialog, d.querySelector('#hud')!, () => { cameraRequests++; }, () => { calibrations++; });
    const ui = create();
    const aimGuide = d.getElementById('gesture-instructions')!.textContent!;
    assert.match(aimGuide, /move your palm farther to turn farther/i);
    assert.match(aimGuide, /hold still to stop turning/i);
    assert.match(aimGuide, /out of view and back in to set a new starting point/i);
    const mode = d.querySelector<HTMLSelectElement>('#gesture-mode')!;
    const practice = d.querySelector<HTMLOutputElement>('.gesture-practice')!;
    const calibrate = dialog.querySelector<HTMLButtonElement>('figcaption button')!;
    const open = landmarks(), relaxed = landmarks('relaxed'), spread = landmarks('spread'), joined = landmarks('joined');
    const thumbPinch = landmarks();
    thumbPinch[4] = thumbPinch[8];
    function frame(points: typeof open, capture: number, age = 12) {
      now = capture + age;
      ui.setHand(points, 4 / 3, capture);
      return practice.dataset.result;
    }
    ui.setStatus('tracking');
    assert.equal(frame(joined, 100), 'ready');
    frame(open, 150);
    assert.equal(frame(thumbPinch, 175), 'ready');
    assert.equal(frame(spread, 185), 'ready');
    assert.equal(frame(joined, 200), 'firing');
    assert.match(practice.textContent!, /fire recognized/i);
    assert.equal(frame(open, 250), 'released');
    assert.equal(frame(joined, 300, 500), 'delayed');
    assert.equal(frame(joined, 900), 'ready');
    calibrate.click();
    assert.ok(practice.hidden);
    for (const t of [950, 1080, 1210, 1340]) frame(spread, t);
    assert.match(dialog.querySelector('figcaption p')!.textContent!, /2\/2/);
    for (const t of [1420, 1550, 1680, 1810]) frame(joined, t);
    assert.equal(calibrations, 1);
    assert.equal(practice.hidden, false);
    ui.setStatus('off');
    mode.value = 'ability';
    mode.dispatchEvent(new w.Event('change'));
    ui.setStatus('tracking');
    frame(relaxed, 1900); frame(relaxed, 2000);
    for (const t of [2100, 2200, 2300]) assert.equal(frame(open, t), 'ready');
    assert.equal(frame(open, 2400), 'cast');
    ui.setStatus('searching');
    assert.ok(practice.hidden);
    ui.setStatus('tracking');
    assert.equal(frame(open, 2450), 'ready');
    ui.dispose();
    const fresh = create();
    assert.equal(dialog.querySelector<HTMLSelectElement>('#gesture-mode')!.value, 'ability');
    assert.equal(dialog.querySelector<HTMLElement>('.gesture-settings')!.dataset.state, 'off');
    assert.equal(cameraRequests, 0);
    fresh.dispose();
  } finally { w.close(); }
});
