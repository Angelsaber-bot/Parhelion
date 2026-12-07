import { afterEach, expect, it, vi } from 'vitest';
import { BTN, quantAngle } from '../shared/sim.ts';
import { Controls } from '../src/player/controls.ts';
import { HAND_FRAME_TIMEOUT_MS } from '../src/player/gestureAim.ts';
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

it('combines WASD with a brief four-finger shot and records the aim at the moment of firing', () => {
  const { controls, emit, frame } = browser();
  emit('keydown', { code: 'KeyW' }); emit('keydown', { code: 'KeyD' });
  frame(0, gestureHand('spread', .5));
  frame(30, gestureHand('spread', .46));
  const shotYaw = quantAngle(controls.yaw);
  expect(shotYaw).toBeLessThan(0);
  frame(60, gestureHand('joined', .42, .55));
  frame(90, gestureHand('joined', .7, .63));
  frame(120, gestureHand('spread', .69, .61));
  expect(quantAngle(controls.yaw)).toBe(shotYaw);
  expect(controls.pitch).toBe(0);
  frame(150, gestureHand('spread', .65, .61));
  expect(quantAngle(controls.yaw)).toBeLessThan(shotYaw);
  expect(controls.sample()).toMatchObject({
    mx: 1, mz: 1, buttons: BTN.FIRE, pressed: BTN.FIRE, pressAim: { [BTN.FIRE]: { yaw: shotYaw, pitch: 0 } },
  });
  expect(controls.sample()).toMatchObject({ mx: 1, mz: 1, buttons: 0 });
});

it('uses palm motion like a mouse across the frame and lets the player lift and reposition', () => {
  const { controls, frame, time } = browser();
  frame(0, gestureHand('spread', .55));
  for (let step = 1; step <= 5; step++) frame(step * 35, gestureHand('spread', .55 + .06 * step));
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

it('keeps a fist and a two-finger pose clear of view, fire and ability inputs', () => {
  const { controls, frame } = browser();
  frame(0, gestureHand('spread', .5));
  frame(35, gestureHand('two', .58));
  frame(70, gestureHand('fist', .65));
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
  expect(turns.every(x => Math.abs(x) <= .120001)).toBe(true);
});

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
