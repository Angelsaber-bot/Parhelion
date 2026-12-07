import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import type { mountGestureControls } from '../../arena-game/src/ui/gestureControls';

import { gestureHand } from '../../arena-game/test/fixtures/gestureHand.ts';

test('right-hand settings rehearse four-finger fire, enforce freshness and retain calibration', async () => {
  const entry = fileURLToPath(new URL('../../arena-game/src/ui/gestureControls.ts', import.meta.url));
  const bundle = await build({entryPoints: [entry], write: false, bundle: true, format: 'iife', globalName: 'gestures', loader: {'.css': 'empty'}});
  const dom = new JSDOM('<dialog open></dialog><div id="hud"></div>', {url: 'https://arena.test', runScripts: 'outside-only'});
  const w = dom.window, d = w.document;
  w.localStorage.setItem('parhelion-language-v1', 'en');
  w.localStorage.setItem('arena-camera-mode-v1', 'ability');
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
    assert.match(aimGuide, /small movements to fine-tune/i);
    assert.match(aimGuide, /swiping sideways.*28%.*180°/i);
    assert.match(aimGuide, /hold still to stop turning/i);
    assert.match(aimGuide, /out of view and back in with your palm open to set a new starting point/i);
    assert.equal(dialog.querySelector('.gesture-settings select'), null);
    assert.match(aimGuide, /four straight fingers together to fire/i);
    assert.match(aimGuide, /fine-tune or swipe while firing/i);
    const practice = d.querySelector<HTMLOutputElement>('.gesture-practice')!;
    const calibrate = dialog.querySelector<HTMLButtonElement>('figcaption button')!;
    const open = gestureHand('spread'), joined = gestureHand('joined'), two = gestureHand('two');
    function frame(points: typeof open, capture: number, age = 12) {
      now = capture + age;
      ui.setHand(points, 4 / 3, capture);
      return practice.dataset.result;
    }
    ui.setStatus('tracking');
    assert.equal(frame(joined, 100), 'ready');
    frame(open, 150);
    assert.equal(frame(two, 175), 'ready');
    assert.equal(frame(open, 185), 'ready');
    assert.equal(frame(joined, 200), 'firing');
    assert.match(practice.textContent!, /fire recognized/i);
    assert.equal(frame(open, 250), 'released');
    assert.equal(frame(joined, 300, 500), 'delayed');
    assert.equal(frame(joined, 900), 'ready');
    calibrate.click();
    assert.ok(practice.hidden);
    for (const t of [950, 1080, 1210, 1340]) frame(open, t);
    assert.match(dialog.querySelector('figcaption p')!.textContent!, /2\/2/);
    for (const t of [1420, 1550, 1680, 1810]) frame(joined, t);
    assert.equal(calibrations, 1);
    assert.equal(practice.hidden, false);
    ui.setStatus('searching');
    assert.ok(practice.hidden);
    ui.setStatus('tracking');
    assert.equal(frame(joined, 1900), 'ready');
    ui.dispose();
    const fresh = create();
    assert.match(dialog.querySelector('figcaption p')!.textContent!, /four-finger fire is calibrated/i);
    assert.equal(dialog.querySelector<HTMLElement>('.gesture-settings')!.dataset.state, 'off');
    assert.equal(cameraRequests, 0);
    fresh.dispose();
  } finally { w.close(); }
});
