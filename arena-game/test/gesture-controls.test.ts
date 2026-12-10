import { motionDefaults, OneEuro } from "../src/input/experimentalMotion.ts";
import { MovementHand } from "../src/input/dualHand.ts";
import { afterEach, expect, it, vi } from 'vitest';
import { sanitize } from '../shared/match.ts';
import { BTN, pressedButtons, quantAngle } from '../shared/sim.ts';
import { Controls } from '../src/input/controls.ts';
import { GestureAim, HAND_FRAME_TIMEOUT_MS } from '../src/input/gestureAim.ts';
import { gestureHand } from './fixtures/gestureHand.ts';

afterEach(() => vi.unstubAllGlobals());

function browser() {
  let now = 0;
  const win = new EventTarget(), canvas = new EventTarget();
  const doc = Object.assign(new EventTarget(), { hasFocus: vi.fn(() => true), hidden: false, pointerLockElement: canvas });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('addEventListener', win.addEventListener.bind(win));
  vi.stubGlobal('performance', { now: () => now });
  const controls = new Controls(canvas as HTMLCanvasElement);
  controls.setHandAim(true);
  const emit = (type: string, fields: Record<string, unknown> = {}) => {
    (type === 'mousedown' ? canvas : win).dispatchEvent(Object.assign(new Event(type), fields));
  };
  const frame = (time: number, points: ReturnType<typeof gestureHand> | null, capturedAt = time) => {
    now = time;
    controls.handFrame(points, capturedAt);
  };
  return { controls, doc, emit, frame, time(t: number) { now = t; } };
}

it('moves and turns during four-finger fire while preserving the angle at its press edge', () => {
  const { controls, emit, frame } = browser();
  emit('keydown', { code: 'KeyW' }); emit('keydown', { code: 'KeyD' });
  frame(0, gestureHand('spread', .5));
  frame(30, gestureHand('spread', .46));
  frame(60, gestureHand('joined', .42, .53));
  const pressAim = { yaw: quantAngle(controls.yaw), pitch: quantAngle(controls.pitch) };
  frame(90, gestureHand('joined', .38, .56));
  frame(120, gestureHand('joined', .34, .59));
  expect(quantAngle(controls.yaw)).toBeLessThan(pressAim.yaw);
  expect(quantAngle(controls.pitch)).toBeLessThan(pressAim.pitch);
  expect(controls.sample()).toMatchObject({
    mx: 1, mz: 1, buttons: BTN.FIRE, pressed: BTN.FIRE, pressAim: { [BTN.FIRE]: pressAim },
  });
  expect(controls.sample()).toMatchObject({ mx: 1, mz: 1, buttons: BTN.FIRE });
  frame(150, gestureHand('spread', .33, .6));
  expect(controls.sample()).toMatchObject({ mx: 1, mz: 1, buttons: 0 });
});

it('presents a measured turn once across render and simulation clocks and settles within one camera frame', () => {
  const { controls, frame, time } = browser();
  frame(0, gestureHand('spread', .5));
  frame(40, gestureHand('spread', .56, .46));
  const immediate = controls.yaw;
  expect(immediate).toBeGreaterThan(0);
  controls.updateHandLook(48);
  const intermediate = controls.yaw;
  expect(intermediate).toBeGreaterThan(immediate);
  time(48);
  controls.sample();
  controls.updateHandLook(48);
  expect(controls.yaw).toBe(intermediate);
  controls.updateHandLook(55);
  expect(controls.yaw).toBeGreaterThan(intermediate);
  controls.updateHandLook(72);
  expect(controls.yaw).toBeCloseTo(4 * immediate, 10);
  const settled = controls.yaw;
  controls.updateHandLook(160);
  expect(controls.yaw).toBe(settled);
});

it.each([60, 120])('smooths measured camera motion on a %i Hz display without adding travel or a stop tail', hz => {
  const { controls, frame } = browser();
  const raw = new GestureAim();
  let rawYaw = 0, previousRaw = 0, previousView = 0;
  const rawSteps: number[] = [], viewSteps: number[] = [];
  // Start off the refresh boundary; a 30 Hz camera does not deliver at perfectly regular intervals.
  const intervals = [28, 37, 33, 35, 31, 38, 30, 34];
  let nextCapture = 4, count = 0, restingView: number | undefined;
  for (let n = 0; n <= hz; n++) {
    const t = n * 1000 / hz;
    while (nextCapture <= t) {
      const points = gestureHand('spread', .25 + Math.min(nextCapture, 800) * .0004);
      raw.update(points, nextCapture);
      rawYaw += raw.sample(nextCapture).yaw;
      frame(nextCapture, points);
      nextCapture += intervals[count++ % intervals.length];
    }
    controls.updateHandLook(t);
    if (t > 200 && t < 780) {
      rawSteps.push(rawYaw - previousRaw);
      viewSteps.push(controls.yaw - previousView);
    }
    if (t >= 875) {
      restingView ??= controls.yaw;
      expect(controls.yaw).toBe(restingView);
      expect(controls.yaw).toBeCloseTo(rawYaw, 9);
    }
    previousRaw = rawYaw;
    previousView = controls.yaw;
  }
  function deviation(steps: number[]) {
    const mean = steps.reduce((sum, n) => sum + n, 0) / steps.length;
    return Math.sqrt(steps.reduce((sum, n) => sum + (n - mean) ** 2, 0) / steps.length);
  }
  expect(deviation(viewSteps)).toBeLessThan(.6 * deviation(rawSteps));
});

it('clutches immediately on tracking loss or manual mouse movement during an interpolated turn', () => {
  const { controls, frame, emit } = browser();
  frame(0, gestureHand('spread', .5));
  frame(40, gestureHand('spread', .55));
  frame(44, null);
  const atLoss = controls.yaw;
  controls.updateHandLook(60);
  expect(controls.yaw).toBe(atLoss);
  frame(80, gestureHand('spread', .68));
  frame(120, gestureHand('spread', .72));
  emit('mousemove', {movementX: 25, movementY: 0});
  const mouseAim = controls.yaw;
  controls.updateHandLook(150);
  expect(controls.yaw).toBe(mouseAim);
});

it('applies look sensitivity, ADS and inverted Y during firing as well as open-palm aiming', () => {
  function deltas(sensitivity: number, ads: number, invertY: boolean) {
    const {controls, frame} = browser();
    controls.settings.update({sensitivity, invertY});
    controls.lookScale = ads;
    frame(0, gestureHand('spread'));
    frame(40, gestureHand('joined'));
    frame(80, gestureHand('joined', .55, .45));
    controls.updateHandLook(112);
    return { yaw: controls.yaw, pitch: controls.pitch };
  }
  const base = deltas(1, 1, false), adjusted = deltas(2, .75, true);
  expect(base.yaw).toBeGreaterThan(0);
  expect(base.pitch).toBeGreaterThan(0);
  expect(adjusted.yaw).toBeCloseTo(1.5 * base.yaw, 8);
  expect(adjusted.pitch).toBeCloseTo(-1.5 * base.pitch, 8);
});

it.each(['spread', 'joined'] as const)('carries a single wide %s sweep through either 180-degree boundary into the input packet', pose => {
  for (const direction of [-1, 1]) {
    const {controls, frame} = browser();
    frame(0, gestureHand('spread'));
    frame(32, gestureHand(pose));
    controls.sample();
    for (let i = 1; i <= 12; i++) {
      frame(32 + 32 * i, gestureHand(pose, .5 + direction * .025 * i));
    }
    const t = 448;
    const input = controls.sample(t);
    const yaw = quantAngle(controls.yaw);
    expect(yaw * direction).toBeGreaterThan(Math.PI);
    expect(input.buttons & BTN.FIRE).toBe(pose === 'joined' ? BTN.FIRE : 0);
    const packet = sanitize({...input, seq: 12, yaw, pitch: quantAngle(controls.pitch)});
    expect(packet?.yaw).toBe(yaw);
    expect(packet?.pitch).toBe(0);
    // A new shot at the end of the sweep must also keep the angle that crossed the boundary.
    frame(t + 32, gestureHand('spread', .5 + direction * .30));
    frame(t + 64, gestureHand('joined', .5 + direction * .30));
    const press = sanitize({...controls.sample(), seq: 13, yaw, pitch: 0});
    expect(press?.pressAim?.[BTN.FIRE]?.yaw).toBe(yaw);
  }
});

it('uses palm motion like a mouse across the frame and lets the player lift and reposition', () => {
  const { controls, frame, time } = browser();
  frame(0, gestureHand('spread', .55));
  for (let step = 1; step <= 5; step++) frame(step * 35, gestureHand('spread', .55 + .06 * step));
  controls.updateHandLook(205);
  const atEdge = controls.yaw;
  expect(atEdge).toBeGreaterThan(.5);
  for (let step = 6; step <= 15; step++) {
    frame(step * 35, gestureHand('spread', .85));
    time(step * 35 + 12);
    controls.sample();
    expect(controls.yaw).toBeCloseTo(atEdge, 8);
  }
  frame(560, null);
  frame(595, gestureHand('spread', .28));
  expect(controls.yaw).toBeCloseTo(atEdge, 8);
  frame(630, gestureHand('spread', .32));
  expect(controls.yaw).toBeGreaterThan(atEdge);
});

it('allows a held mouse to take over firing without an extra edge when camera tracking stops', () => {
  const { controls, emit, frame } = browser();
  frame(0, gestureHand('spread', .5)); frame(35, gestureHand('joined', .5));
  expect(controls.sample().pressed).toBe(BTN.FIRE);
  emit('mousedown', { button: 0 });
  frame(70, null);
  expect(controls.sample()).toEqual({ mx: 0, mz: 0, buttons: BTN.FIRE });
  controls.setHandAim(false);
  emit('mousemove', { movementX: 20, movementY: 0 });
  expect(controls.yaw).toBeLessThan(0);
  emit('mouseup', { button: 0 });
  expect(controls.sample().buttons).toBe(0);
  emit('mousedown', { button: 0 });
  expect(controls.sample().pressed).toBe(BTN.FIRE);
});

it.each(['null', 'stalled', 'lateFrame', 'blur'] as const)('clears an unsent shot and held four-finger pose after %s', loss => {
  const { controls, doc, emit, frame, time } = browser();
  frame(0, gestureHand('spread', .5)); frame(35, gestureHand('joined', .5));
  const next = 35 + HAND_FRAME_TIMEOUT_MS + 1;
  if (loss === 'null') frame(60, null);
  if (loss === 'stalled') time(next);
  if (loss === 'lateFrame') frame(next, gestureHand('joined', .5), 35);
  if (loss === 'blur') {
    doc.hasFocus.mockReturnValue(false);
    emit('blur');
    frame(60, gestureHand('spread', .42)); frame(100, gestureHand('joined', .36));
    doc.hasFocus.mockReturnValue(true);
  }
  expect(controls.sample()).toEqual({ mx: 0, mz: 0, buttons: 0 });
  const yaw = controls.yaw;
  frame(next + 5, gestureHand('joined', .28));
  expect(controls.sample()).toEqual({ mx: 0, mz: 0, buttons: 0 });
  expect(controls.yaw).toBe(yaw);
});

it('keeps a sideways thumb and joined two-finger pose clear of view, fire and ability inputs', () => {
  const { controls, frame } = browser();
  frame(0, gestureHand('spread', .5));
  frame(35, gestureHand('two', .58));
  frame(70, gestureHand('sideThumb', .65));
  frame(105, gestureHand('spread', .7));
  expect(controls.yaw).toBe(0);
  expect(controls.sample()).toEqual({mx: 0, mz: 0, buttons: 0});
});

it('fires with four fingers together under sustained 210 ms inference and clears fire on loss or a stall', () => {
  const { controls, frame, time } = browser();
  frame(210, gestureHand('spread', .5), 0);
  frame(440, gestureHand('joined', .46), 230);
  expect(controls.sample()).toMatchObject({ buttons: BTN.FIRE, pressed: BTN.FIRE });
  time(650);
  expect(controls.sample().buttons).toBe(BTN.FIRE);
  frame(670, null, 460);
  expect(controls.sample().buttons).toBe(0);
  frame(900, gestureHand('spread', .5), 690);
  frame(1130, gestureHand('joined', .5), 920);
  expect(controls.sample().buttons).toBe(BTN.FIRE);
  time(1531);
  expect(controls.sample().buttons).toBe(0);
  frame(1700, gestureHand('joined', .46), 1200);
  expect(controls.sample().buttons).toBe(0);
});

it.each([-1, 1])('keeps a held trigger and wide turn through variable fresh inference in direction %i', direction => {
  const {controls, frame, time, emit} = browser();
  emit('keydown', { code: 'KeyW' });
  emit('keydown', { code: 'KeyD' });
  let previousButtons = 0, presses = 0;
  function tick(t: number, held: boolean) {
    time(t);
    const sample = controls.sample();
    expect(sample).toMatchObject({mx: 1, mz: 1, buttons: held ? BTN.FIRE : 0});
    const input = sanitize({...sample, seq: 1, yaw: controls.yaw, pitch: controls.pitch})!;
    if (pressedButtons(input, previousButtons) & BTN.FIRE) presses++;
    previousButtons = input.buttons;
  }
  frame(110, gestureHand('spread', .5), 0);
  let receipt = 110;
  for (const [i, age] of [110, 290, 110, 340, 110, 290, 110].entries()) {
    const capture = receipt + (i === 3 ? 95 : 8);
    time(capture);
    controls.handCaptureStarted(capture);
    for (let t = capture; t < capture + age; t += 16) tick(t, i > 0);
    receipt = capture + age;
    frame(receipt, gestureHand('joined', .5 + direction * .05 * i), capture);
    tick(receipt, true);
  }
  tick(receipt + 35, true);
  expect(controls.yaw * direction).toBeGreaterThan(Math.PI);
  expect(presses).toBe(1);
  frame(receipt + 48, gestureHand('spread', .5 + direction * .30), receipt + 40);
  tick(receipt + 48, false);
  frame(receipt + 85, gestureHand('joined', .5 + direction * .30), receipt + 61);
  tick(receipt + 85, true);
  expect(presses).toBe(2);
});

it.each(['missing result', 'late capture start', 'stale result', 'lost hand', 'other palm', 'focus loss'] as const)(
  'releases a held trigger and requires a fresh spread after %s', interruption => {
    const {controls, frame, time, doc} = browser();
    frame(110, gestureHand('spread'), 0);
    frame(228, gestureHand('joined'), 118);
    expect(controls.sample().buttons).toBe(BTN.FIRE);
    const capture = interruption === 'late capture start' ? 445 : 236;
    time(capture);
    controls.handCaptureStarted(capture);
    if (interruption === 'missing result') {
      time(320);
      controls.handCaptureStarted(320); // A duplicate capture notification cannot extend the deadline.
      time(587);
    }
    if (interruption === 'stale result') frame(587, gestureHand('joined', .56), capture);
    if (interruption === 'lost hand') frame(460, null, capture);
    if (interruption === 'other palm') {
      const other = gestureHand('joined', .56);
      for (const point of other) point.x = 1.12 - point.x;
      frame(525, other, capture);
    }
    if (interruption === 'focus loss') { doc.hasFocus.mockReturnValue(false); time(440); }
    expect(controls.sample().buttons).toBe(0);
    const yaw = controls.yaw;
    doc.hasFocus.mockReturnValue(true);
    frame(705, gestureHand('joined', .59), 615);
    expect(controls.sample()).toEqual({mx: 0, mz: 0, buttons: 0});
    expect(controls.yaw).toBe(yaw);
  },
);

it('releases at the in-flight freshness limit even after a previous slow result set a longer timeout', () => {
  const {controls, frame, time} = browser();
  frame(300, gestureHand('spread'), 0);
  frame(610, gestureHand('joined'), 310);
  expect(controls.sample().buttons).toBe(BTN.FIRE);
  time(616);
  controls.handCaptureStarted(616);
  time(966);
  expect(controls.sample().buttons).toBe(BTN.FIRE);
  time(967);
  expect(controls.sample().buttons).toBe(0);
});

it('keeps a valid held pose when a faster result lowers the timeout for the following frame', () => {
  const {controls, frame, time} = browser();
  frame(300, gestureHand('spread'), 0);
  frame(610, gestureHand('joined', .55), 310);
  expect(controls.sample().pressed).toBe(BTN.FIRE);
  frame(815, gestureHand('joined', .62), 705);
  expect(controls.sample().buttons).toBe(BTN.FIRE);
  time(850);
  controls.updateHandLook();
  expect(controls.yaw).toBeGreaterThan(.5);
  time(1015);
  expect(controls.sample().buttons).toBe(0);
});

it('drops the fire edge on a stale result and requires a fresh open hand before another shot', () => {
  const {controls, frame} = browser();
  frame(110, gestureHand('spread'), 0);
  frame(230, gestureHand('joined'), 118);
  // Even between simulation ticks, receiving the stale frame must cancel the unsent press.
  frame(698, gestureHand('joined', .54), 238);
  expect(controls.sample()).toEqual({mx: 0, mz: 0, buttons: 0});
  const stopped = controls.yaw;
  frame(816, gestureHand('joined', .58), 706);
  expect(controls.yaw).toBe(stopped);
  expect(controls.sample().buttons).toBe(0);
  frame(938, gestureHand('spread', .58), 824);
  frame(1060, gestureHand('joined', .58), 946);
  expect(controls.sample()).toMatchObject({buttons: BTN.FIRE, pressed: BTN.FIRE});
});

it('turns only on fresh observations while timely and 530 ms old poses alternate across simulation ticks', () => {
  function replay(staleX: number) {
    const { controls, frame, time } = browser();
    let received = 0;
    const freshTurns: number[] = [];
    for (const [age, x] of [[155,.84],[530,staleX],[155,.73],[530,staleX],[155,.67],[530,staleX],[155,.78]]) {
      const capture = received + 30, next = capture + age;
      const yaw = controls.yaw;
      for (let t = received + 1000 / 60; t < next; t += 1000 / 60) {
        time(t);
        expect(controls.sample().buttons).toBe(0);
        expect(controls.yaw).toBe(yaw);
      }
      frame(next, gestureHand('spread', x), capture);
      expect(controls.sample().buttons).toBe(0);
      if (age > 350) expect(controls.yaw).toBe(yaw);
      else freshTurns.push(controls.yaw - yaw);
      received = next;
    }
    return freshTurns;
  }
  const turns = replay(.04);
  expect(replay(.98)).toEqual(turns);
  expect(turns[0]).toBe(0);
  expect(turns[1]).toBeLessThan(-.06);
  expect(turns[2]).toBeLessThan(-.06);
  expect(turns[3]).toBeGreaterThan(.06);
  // Only the fresh endpoints determine the turn, including its gain on the second
  // same-direction movement. An intervening late hand is never itself displacement.
  const reference = new GestureAim();
  let yaw = 0;
  for (const [i, x] of [.84, .73, .67, .78].entries()) {
    reference.update(gestureHand('spread', x), i * 60);
    yaw += reference.sample(i * 60).yaw;
  }
  expect(turns.reduce((sum, turn) => sum + turn, 0)).toBeCloseTo(yaw, 7);
});

it.each([
  ['variable timely inference', [110, 295, 115, 310, 120, 280]] as const,
  ['alternating timely and stale inference', [110, 290, 460, 180, 395, 205, 310, 125]] as const,
])('retains a wide single-flight sweep under %s and never turns on a stale observation', (_, latency) => {
  const {controls, frame, time} = browser();
  let received = 0;
  let lastCapture = 0;
  for (let i = 0; i < 15; i++) {
    const capture = i ? received + 8 : 0;
    const age = latency[i % latency.length], next = capture + age;
    for (let t = received + 1000 / 60; t < next; t += 1000 / 60) {
      time(t);
      expect(controls.sample().buttons).toBe(0);
    }
    const before = controls.yaw;
    const x = .25 + .30 * Math.min(1, Math.max(0, capture - 200) / 1300);
    frame(next, gestureHand('spread', x), capture);
    expect(controls.sample().buttons).toBe(0);
    if (age > 350) expect(controls.yaw).toBe(before);
    received = next;
    lastCapture = capture;
  }
  expect(lastCapture).toBeGreaterThan(1500);
  expect(controls.yaw * 180 / Math.PI).toBeGreaterThan(178);
  expect(controls.yaw * 180 / Math.PI).toBeLessThan(201);
  const stopped = controls.yaw;
  time(received + 450);
  expect(controls.sample().buttons).toBe(0);
  expect(controls.yaw).toBe(stopped);
});

it('recovers the photographed range sweep from fresh endpoints across several late open palms', () => {
  const {controls, frame, time} = browser();
  const trace = [
    [-9, 662, .609], [654, 777, .609], [1430, 192, .536],
    [1622, 709, .446], [2332, 714, .410], [3046, 1257, .335], [4311, 186, .280],
  ];
  let lastReceipt = 0;
  for (const [capture, age, x] of trace) {
    const receipt = capture + age;
    if (capture >= lastReceipt) { time(capture); controls.handCaptureStarted(capture); }
    for (let t = Math.max(lastReceipt, capture) + 16; t < receipt; t += 16) {
      time(t);
      expect(controls.sample().buttons).toBe(0);
      expect(controls.yaw).toBe(0);
    }
    frame(receipt, gestureHand('spread', x), capture);
    expect(controls.sample().buttons).toBe(0);
    if (capture !== 4311) expect(controls.yaw).toBe(0);
    lastReceipt = receipt;
  }
  const degrees = -controls.yaw * 180 / Math.PI;
  expect(degrees).toBeGreaterThan(135);
  expect(degrees).toBeLessThan(165);
  const stopped = controls.yaw;
  for (let t = lastReceipt + 40; t < lastReceipt + 1000; t += 40) {
    frame(t, gestureHand('spread', .280), t - 20);
    expect(controls.sample().buttons).toBe(0);
    expect(controls.yaw).toBe(stopped);
  }
});

it('uses only fresh endpoint displacement after a 1.3 s first link, even if late poses reverse direction', () => {
  function replay(path: number[]) {
    const {controls, frame} = browser();
    frame(140, gestureHand('spread', .35), 0);
    for (const [i, x] of path.entries()) {
      const capture = 1300 + i * 530;
      frame(capture + 500, gestureHand('spread', x), capture);
      expect(controls.sample().buttons).toBe(0);
      expect(controls.yaw).toBe(0);
    }
    frame(3040, gestureHand('spread', .59), 2920);
    expect(controls.sample().buttons).toBe(0);
    return controls.yaw;
  }
  const straight = replay([.42, .47, .53]);
  expect(straight).toBeGreaterThan(2);
  expect(replay([.49, .40, .50])).toBeCloseTo(straight, 10);
});

it.each(['joined', 'missing', 'other palm', 'jump', 'slow link', 'total time', 'total travel', 'late start'] as const)(
  'discards a chain of late observations after %s', interruption => {
    const {controls, frame} = browser();
    frame(120, gestureHand('spread', .22), 0);
    frame(800, gestureHand('spread', .30), 130);
    const second = gestureHand(interruption === 'joined' ? 'joined' : 'spread', interruption === 'jump' ? .74 : .38);
    if (interruption === 'other palm') for (const p of second) p.x = .76 - p.x;
    const cap = interruption === 'slow link' ? 1900 : 810;
    frame(cap + 700, interruption === 'missing' ? null : second, cap);
    let next = cap + 715;
    if (interruption === 'total time' || interruption === 'total travel') {
      for (let i = 0; i < 5; i++) {
        frame(next + 415, gestureHand('spread', interruption === 'total travel' && i % 2 ? .27 : .44), next);
        next += interruption === 'total time' ? 850 : 430;
      }
    }
    if (interruption === 'late start') next += 1800;
    expect(controls.yaw).toBe(0);
    frame(next + 125, gestureHand('spread', .50), next);
    expect(controls.sample()).toEqual({mx: 0, mz: 0, buttons: 0});
    expect(controls.yaw).toBe(0);
  },
);

it.each(['no detections', 'explicit loss', 'collapsed late hand', 'late firing pose', 'focus loss', 'camera restart', 'long gap', 'another hand', 'far hand'] as const)(
  'reacquires without a turn or fire after %s', loss => {
    const { controls, frame, time, doc } = browser();
    frame(155, gestureHand('spread', .5), 0);
    frame(220, gestureHand('joined', .5), 65);
    expect(controls.sample().pressed).toBe(BTN.FIRE);
    frame(255, gestureHand('spread', .5), 100);
    time(540);
    expect(controls.sample().buttons).toBe(0);
    if (loss !== 'no detections') frame(780, gestureHand('spread', .9),250);
    if (loss === 'explicit loss') frame(815, null, 800);
    if (loss === 'late firing pose') frame(815, gestureHand('joined', .5), 285);
    if (loss === 'collapsed late hand') frame(815, Array.from({length:21}, () => ({x:.2,y:.4})), 285);
    if (loss === 'focus loss') {
      doc.hasFocus.mockReturnValue(false);
      controls.sample();
      doc.hasFocus.mockReturnValue(true);
    }
    if (loss === 'camera restart') { controls.setHandAim(false); controls.setHandAim(true); }
    const capture = loss === 'long gap' ? 1250 : 825;
    const x = loss === 'far hand' ? .93 : .59;
    const points = gestureHand('spread', x);
    if (loss === 'another hand') for (const point of points) point.x = 2 * x - point.x;
    const previous = controls.yaw;
    frame(capture + 155,points,capture);
    expect(controls.yaw).toBe(previous);
    expect(controls.sample().buttons).toBe(0);
  },
);

it('commits a deliberate fist once with its aim, survives ambiguous frames and requires a confirmed release', () => {
  const { controls, frame } = browser();
  const send = (pose: Parameters<typeof gestureHand>[0], t: number) => {
    frame(t, gestureHand(pose));
    return controls.sample();
  };
  send('spread', 0);
  for (const t of [30, 110, 190]) expect(send('fist', t).buttons).toBe(0);
  send('sideThumb', 220);
  for (const t of [260, 340, 440, 540]) expect(send('fist', t).buttons).toBe(0);
  controls.yaw = .9;
  controls.pitch = -.3;
  expect(send('fist', 600)).toMatchObject({
    pressed: BTN.THROW, buttons: BTN.THROW, pressAim: { [BTN.THROW]: { yaw: quantAngle(.9), pitch: quantAngle(-.3) } },
  });
  for (const [i, pose] of (['fist','spread','fist','fist','fist','sideThumb','fist','fist','fist','fist'] as const).entries()) {
    expect(send(pose, 700 + i * 120).buttons).toBe(0);
  }
  send('spread', 1900);
  send('spread', 2000);
  for (const t of [2100, 2200, 2300]) expect(send('fist', t).buttons).toBe(0);
  expect(send('fist', 2430).buttons).toBe(BTN.THROW);
});

it('toggles persistent ADS and reloads once while the keyboard and mouse retain ownership', () => {
  const { controls, frame, emit, time } = browser();
  frame(0, gestureHand('spread'));
  for (const t of [30, 100, 190, 260, 400]) frame(t, gestureHand('victory'));
  expect(controls.aimHeld).toBe(true);
  frame(460, gestureHand('joined', .56));
  expect(controls.yaw).toBeGreaterThan(0);
  expect(controls.sample().buttons).toBe(BTN.FIRE);
  expect(controls.aimHeld).toBe(true);
  frame(510, gestureHand('thumbUp'));
  expect(controls.sample().buttons).toBe(0);
  frame(620, gestureHand('thumbUp'));
  frame(710, gestureHand('thumbUp'));
  expect(controls.sample().pressed).toBe(BTN.RELOAD);
  frame(810, gestureHand('thumbUp'));
  expect(controls.sample().buttons).toBe(0);
  frame(900, gestureHand('victory'));
  frame(1060, gestureHand('victory'));
  expect(controls.aimHeld).toBe(false);
  frame(1120, gestureHand('spread'));
  frame(1220, gestureHand('spread'));
  frame(1300, gestureHand('victory'));
  frame(1460, gestureHand('victory'));
  expect(controls.aimHeld).toBe(true);
  emit('keydown', { code: 'KeyW' });
  emit('mousedown', { button: 0 });
  emit('mousedown', { button: 2 });
  frame(1500, null);
  expect(controls.aimHeld).toBe(true);
  time(2500);
  expect(controls.sample()).toMatchObject({ mz: 1, buttons: BTN.FIRE });
  expect(controls.aimHeld).toBe(true);
  emit('mouseup', {button: 2});
  expect(controls.aimHeld).toBe(false);
});

it.each(['death', 'disable', 'reset', 'sustained loss'] as const)('clears ADS and pending gesture input on %s', reason => {
  const { controls, frame, time } = browser();
  frame(0, gestureHand('spread'));
  frame(50, gestureHand('victory'));
  frame(215, gestureHand('victory'));
  expect(controls.aimHeld).toBe(true);
  if (reason === 'death') controls.clearGestureInput();
  if (reason === 'disable') controls.setHandAim(false);
  if (reason === 'reset') controls.clearAll();
  if (reason === 'sustained loss') { frame(250, null); time(1200); controls.sample(); }
  expect(controls.aimHeld).toBe(false);
  frame(1300, gestureHand('spread', .85));
  expect(controls.yaw).toBe(0);
  expect(controls.sample().buttons).toBe(0);
});

function dualBrowser() {
  const b = browser();
  b.controls.setHandAim(true, true);
  let t = 0;
  type Pose = Parameters<typeof gestureHand>[0] | null;
  function frame(left: Pose, right: Pose, x = .7, y = .5) {
    t += 50;
    b.frame(t, right && gestureHand(right, .3));
    const points = left && gestureHand(left, x, y).map(p => ({ x: 2 * x - p.x, y: p.y }));
    b.controls.leftFrame(points && { points }, t, 4 / 3);
  }
  function hold(left: Pose, right: Pose, count = 9, x = .7, y = .5) {
    return Array.from({ length: count }, () => { frame(left, right, x, y); return b.controls.sample(); });
  }
  return { ...b, frame, hold };
}

it('moves diagonally through left-hand poses while firing, releases each hand independently and reacquires at rest', () => {
  const { controls, hold } = dualBrowser();
  hold('spread','spread');
  expect(hold('spread','joined', 4, .63, .43).at(-1)).toMatchObject({mx:1,mz:1,buttons:BTN.FIRE});
  const dash = hold('fist','joined', 12, .63, .43);
  expect(dash.every(s => s.mx === 1 && s.mz === 1 && (s.buttons & BTN.FIRE))).toBe(true);
  expect(dash.filter(s => (s.pressed ?? 0) & BTN.DASH)).toHaveLength(1);
  expect(hold(null,'joined', 1)[0]).toMatchObject({mx:0,mz:0,buttons:BTN.FIRE});
  // A single reacquired frame cannot establish a new joystick center.
  for (const x of [.57,.58,.55,.55,.55]) {
    expect(hold('spread',null,1,x)[0]).toMatchObject({mx:0,mz:0,buttons:0});
  }
  expect(hold('spread',null, 4, .60).at(-1)).toMatchObject({mx:-1,mz:0,buttons:0});
  expect(hold('spread','joined', 1, .55)[0]).toMatchObject({mx:0,mz:0,buttons:0});
  expect(controls.yaw).toBe(0);
});

it('only the left V toggles dual ADS, and stable open rearming gates each hand independently', () => {
  const { controls, hold } = dualBrowser();
  hold('spread','spread');
  hold('spread','victory');
  expect(controls.aimHeld).toBe(false);
  hold('victory','spread');
  expect(controls.aimHeld).toBe(true);
  hold('two','two');
  hold('thumbUp','fist');
  expect(controls.weapon).toBe(0);
  hold('spread','spread');
  const pulses = hold('thumbUp','thumbUp', 20);
  expect(controls.weapon).toBe(1);
  expect(pulses.filter(s => (s.pressed ?? 0) & BTN.RELOAD)).toHaveLength(1);
  hold('spread','spread');
  const actions = hold('indexUp','fist', 18);
  expect(actions.filter(s => (s.pressed ?? 0) & BTN.SHIELD)).toHaveLength(1);
  expect(actions.filter(s => (s.pressed ?? 0) & BTN.THROW)).toHaveLength(1);
  hold('spread','spread');
  hold('thumbUp','spread');
  expect(controls.weapon).toBe(0);
  hold(null,null, 25);
  expect(controls.aimHeld).toBe(true);
  controls.clearGestureInput();
  expect(controls.aimHeld).toBe(false);
});

it('cancels unconsumed dual actions on ambiguity, mode switch, blur and timeout', () => {
  for (const reason of ['ambiguity','keyboard','single','blur','timeout']) {
    const { controls, frame, hold, emit, time } = dualBrowser();
    hold('spread','spread');
    for (let i = 0; i < 10; i++) frame('indexUp','fist',.62);
    if (reason === 'ambiguity') frame(null,null);
    if (reason === 'keyboard') controls.setHandAim(false);
    if (reason === 'single') controls.setHandAim(true);
    if (reason === 'blur') emit('blur',{});
    if (reason === 'timeout') time(1600);
    expect(controls.sample()).toEqual({mx:0,mz:0,buttons:0});
    expect(hold('fist','fist').every(s => !s.buttons)).toBe(true);
  }
});

it('keeps a jittering palm at rest and stops a displaced joystick on returning to neutral', () => {
  const { hold } = dualBrowser();
  hold('spread',null);
  for (let n = 0; n < 45; n++) {
    expect(hold('spread',null,1,.7 + Math.sin(n) * .009)[0].mx).toBe(0);
  }
  expect(hold('spread',null,5,.75).at(-1)?.mx).toBe(-1);
  expect(hold('spread',null,1)[0].mx).toBe(0);
});

it('keeps a calibrated wrist at rest through pose and depth changes, and stops diagonals on the return frame', () => {
  const {controls,frame} = browser();
  controls.setHandAim(true,true);
  const anchor = gestureHand('spread',.69,.47)[0];
  const size = Math.hypot(.10,.015);
  controls.configureStick({deadZone:.018,hysteresis:.3,smoothing:120},{Left:{...anchor,size}});
  let t = 0;
  function send(pose: Parameters<typeof gestureHand>[0], scale = 1, dx = 0, dy = 0) {
    const points = gestureHand(pose,.69,.47).map(p => ({
      x:.5+(p.x-.5)*scale+dx, y:.5+(p.y-.5)*scale+dy,
    }));
    frame(t+=40,gestureHand('spread',.28));
    controls.leftFrame({points},t,4/3);
    return controls.sample();
  }
  for (let i=0;i<12;i++) expect(send('spread',1,.09)).toMatchObject({mx:0,mz:0});
  for (let i=0;i<5;i++) expect(send('spread')).toMatchObject({mx:0,mz:0});
  for (const s of [.96,.90,.85,.91,1,1.08,1.19]) expect(send('fist',s)).toMatchObject({mx:0,mz:0});
  for (let i=0;i<60;i++) expect(send('thumbUp',1,-.024,-.034)).toMatchObject({mx:1,mz:1});
  expect(send('victory',1,-.006,.004)).toMatchObject({mx:0,mz:0});
  expect(send('indexUp',1,.024)).toMatchObject({mx:-1,mz:0});
});

it('rejects apparent motion when the left hand rotates around the palm or wrist', () => {
  const {controls,frame} = browser();
  controls.setHandAim(true,true);
  const rest = gestureHand('spread',.68,.52);
  const anchors = [0,5,9,13,17];
  const palm = {x:anchors.reduce((s,i)=>s+rest[i].x,0)/5,y:anchors.reduce((s,i)=>s+rest[i].y,0)/5};
  let t = 0;
  for (const pivot of [palm,rest[0]]) for (const angle of [0,0,0,0,.14,.32,.53,.79,.42,0]) {
    const points = rest.map(p=>{
      const x=p.x-pivot.x,y=(p.y-pivot.y)*.75;
      return {x:pivot.x+x*Math.cos(angle)-y*Math.sin(angle),y:pivot.y+(x*Math.sin(angle)+y*Math.cos(angle))/.75};
    });
    frame(t+=40,null);
    controls.leftFrame({points},t,4/3);
    expect(controls.sample()).toMatchObject({mx:0,mz:0});
  }
});

it.each(['displacement','micro','wrist'] as const)('stops on the first joined left frame in %s and leaves right fire armed', movement => {
  const {controls,hold} = dualBrowser();
  controls.configureMotion({...motionDefaults,movement});
  hold('spread','spread');
  if (movement !== 'wrist') expect(hold('spread','joined',4,.65).at(-1)?.mx).toBe(1);
  const stopped = hold('joined','joined',12,.63);
  expect(stopped.every(s => !s.mx && !s.mz && s.buttons===BTN.FIRE)).toBe(true);
  expect(hold('fist','joined',9,.62).every(s => s.buttons===BTN.FIRE && !s.mx)).toBe(true);
  expect(hold('spread','spread',6,.61).every(s => !s.buttons && !s.mx && !s.mz)).toBe(true);
  if (movement !== 'wrist') expect(hold('spread','spread',4,.63).at(-1)?.mx).toBe(-1);
});

it('keeps hybrid rate turning for a full revolution while firing and cuts it on return or loss', () => {
  const {controls,frame,time} = browser();
  controls.configureMotion({...motionDefaults,aiming:'hybrid'});
  let t = 0;
  const send = (pose:'spread'|'joined',x:number) => frame(t+=40,gestureHand(pose,x));
  for (let n=0;n<5;n++) send('spread',.5);
  for (let n=0;n<60;n++) send('joined',.39);
  expect(controls.yaw).toBeLessThan(-2*Math.PI);
  const yaw = controls.yaw;
  expect(controls.sample().buttons).toBe(BTN.FIRE);
  send('spread',.5); time(t+20);
  controls.updateHandLook();
  expect(controls.yaw).toBe(yaw);
  expect(controls.sample().buttons).toBe(0);
  frame(t+=40,null);
  send('joined',.3);
  expect(controls.sample().buttons).toBe(0);
  expect(controls.yaw).toBe(yaw);
  controls.configureMotion({...motionDefaults});
  for (let n=0;n<8;n++) send('spread',.35);
  expect(controls.yaw).toBe(yaw);
});

it('calibrates a tilted wrist and maps eight camera-relative directions through a twisted hand', () => {
  for (const mirror of [-1,1]) for (const x of [-1,0,1]) for (const y of [-1,0,1]) {
    const movement = new MovementHand();
    movement.motion = {...motionDefaults,movement:'wrist'};
    let t = 0;
    function send(dx:number,dy:number,twist:number) {
      const points = gestureHand('spread');
      const world = points.map(p => {
        const a = mirror*(p.x-.5), b = (p.y-.5)*.75;
        const u = a*Math.cos(twist)-b*Math.sin(twist), v = a*Math.sin(twist)+b*Math.cos(twist);
        const pitch = .14-dy*.36, roll = .08+dx*.36;
        const z = v*Math.sin(pitch);
        return {x:u*Math.cos(roll)+z*Math.sin(roll),y:v*Math.cos(pitch),z:z*Math.cos(roll)-u*Math.sin(roll)};
      });
      movement.update({points,world},t+=40,4/3);
    }
    for (let i=0;i<6;i++) send(0,0,.45);
    for (let i=0;i<6;i++) send(x,y,.75);
    expect([movement.mx,movement.mz]).toEqual([x,y]);
    send(0,0,.45);
    expect([movement.mx,movement.mz]).toEqual([0,0]);
  }
});

it('rejects a micro-stick jump, holds neutral under jitter and accepts small intentional translations', () => {
  const {controls,hold} = dualBrowser();
  controls.configureMotion({...motionDefaults,movement:'micro'});
  hold('spread','spread');
  for (let n=0;n<48;n++) expect(hold('spread','spread',1,.7+.005*Math.sin(n))[0].mx).toBe(0);
  expect(hold('spread','spread',4,.685).at(-1)?.mx).toBe(1);
  expect(hold('spread','spread',1,.70)[0].mx).toBe(0);
  expect(hold('spread','spread',1,.48)[0].mx).toBe(0);
  expect(hold('spread','spread',1,.70)[0].mx).toBe(0);
});

it('reduces stationary noise at variable capture intervals while following a deliberate micro displacement', () => {
  const filter = new OneEuro();
  let time = 0, sum = 0, raw = 0;
  for (let i=0;i<100;i++) {
    const noise = .025*Math.sin(i*1.7);
    const value = filter.update(noise,time+=i%2 ? 24 : 50,3);
    sum += value*value; raw += noise*noise;
  }
  expect(sum/raw).toBeLessThan(.3);
  for (let i=0;i<4;i++) expect(filter.update(.30,time+=40,3)).toBeGreaterThan(.10);
  expect(filter.update(.30,time+=40,3)).toBeGreaterThan(.28);
});
