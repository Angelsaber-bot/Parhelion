import { afterEach, expect, it, vi } from 'vitest';
import { BTN, quantAngle } from '../shared/sim.ts';
import { Controls } from '../src/player/controls.ts';
import { HAND_FRAME_TIMEOUT_MS } from '../src/player/gestureAim.ts';

afterEach(() => vi.unstubAllGlobals());

function hand(x: number, pose: 'open' | 'fingerGun' | 'relaxed') {
  const points = [{ x, y: .65 }, ...Array.from({ length: 4 }, () => ({ x: x + .09, y: .57 }))];
  const offsets = [.04, .012, -.015, -.044];
  for (const [finger, offset] of offsets.entries()) {
    const base = finger === 3 ? .56 : .53;
    const curled = pose === 'relaxed' || (pose === 'fingerGun' && finger >= 2);
    const joints = curled ? [0, -.035, -.032, -.009] : [0, -.035, -.055, -.08];
    const lateral = pose === 'fingerGun' && finger < 2 ? (finger === 0 ? -.009 : .009) : 0;
    for (const [joint, dy] of joints.entries()) {
      points.push({ x: x + offset + lateral * joint / 3, y: base + dy });
    }
  }
  return points;
}

function browser(mode: 'aim' | 'ability' = 'aim') {
  let now = 0;
  const win = new EventTarget(), canvas = new EventTarget();
  const doc = Object.assign(new EventTarget(), { hasFocus: vi.fn(() => true), hidden: false, pointerLockElement: canvas });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('addEventListener', win.addEventListener.bind(win));
  vi.stubGlobal('performance', { now: () => now });
  const controls = new Controls(canvas as HTMLCanvasElement);
  controls.setHandMode(mode);
  const emit = (type: string, fields: Record<string, unknown> = {}) => {
    (type === 'mousedown' ? canvas : win).dispatchEvent(Object.assign(new Event(type), fields));
  };
  const frame = (time: number, points: ReturnType<typeof hand> | null, capturedAt = time) => {
    now = time;
    controls.handFrame(points, capturedAt);
  };
  return { controls, doc, emit, frame, time(t: number) { now = t; } };
}

it('combines WASD with a brief finger gun and records the aim at the moment of firing', () => {
  const { controls, emit, frame } = browser();
  emit('keydown', { code: 'KeyW' }); emit('keydown', { code: 'KeyD' });
  frame(0, hand(.5, 'open'));
  frame(35, hand(.46, 'fingerGun'));
  const shotYaw = quantAngle(controls.yaw);
  expect(shotYaw).toBeLessThan(0);
  frame(65, hand(.42, 'open'));
  expect(quantAngle(controls.yaw)).toBeLessThan(shotYaw);
  expect(controls.sample()).toMatchObject({
    mx: 1, mz: 1, buttons: BTN.FIRE, pressed: BTN.FIRE, pressAim: { [BTN.FIRE]: { yaw: shotYaw, pitch: 0 } },
  });
  expect(controls.sample()).toMatchObject({ mx: 1, mz: 1, buttons: 0 });
});

it('uses palm motion like a mouse across the frame and lets the player lift and reposition', () => {
  const { controls, frame, time } = browser();
  frame(0, hand(.55, 'open'));
  for (let step = 1; step <= 5; step++) frame(step * 35, hand(.55 + .06 * step, 'open'));
  const atEdge = controls.yaw;
  expect(atEdge).toBeGreaterThan(.5);
  for (let step = 6; step <= 15; step++) {
    frame(step * 35, hand(.85, 'open'));
    time(step * 35 + 12);
    controls.sample();
    expect(controls.yaw).toBeCloseTo(atEdge, 8);
  }
  frame(560, null);
  frame(595, hand(.28, 'open'));
  expect(controls.yaw).toBeCloseTo(atEdge, 8);
  frame(630, hand(.32, 'open'));
  expect(controls.yaw).toBeGreaterThan(atEdge);
});

it('allows a held mouse to take over firing without an extra edge when camera tracking stops', () => {
  const { controls, emit, frame } = browser();
  frame(0, hand(.5, 'open')); frame(35, hand(.5, 'fingerGun'));
  expect(controls.sample().pressed).toBe(BTN.FIRE);
  emit('mousedown', { button: 0 });
  frame(70, null);
  expect(controls.sample()).toEqual({ mx: 0, mz: 0, buttons: BTN.FIRE });
  controls.setHandMode(undefined);
  emit('mousemove', { movementX: 20, movementY: 0 });
  expect(controls.yaw).toBeLessThan(0);
  emit('mouseup', { button: 0 });
  expect(controls.sample().buttons).toBe(0);
  emit('mousedown', { button: 0 });
  expect(controls.sample().pressed).toBe(BTN.FIRE);
});

it.each(['null', 'stalled', 'lateFrame', 'blur'] as const)('clears an unsent shot and held finger gun after %s', loss => {
  const { controls, doc, emit, frame, time } = browser();
  frame(0, hand(.5, 'open')); frame(35, hand(.5, 'fingerGun'));
  const next = 35 + HAND_FRAME_TIMEOUT_MS + 1;
  if (loss === 'null') frame(60, null);
  if (loss === 'stalled') time(next);
  if (loss === 'lateFrame') frame(next, hand(.5, 'fingerGun'), 35);
  if (loss === 'blur') {
    doc.hasFocus.mockReturnValue(false);
    emit('blur');
    frame(60, hand(.42, 'open')); frame(100, hand(.36, 'fingerGun'));
    doc.hasFocus.mockReturnValue(true);
  }
  expect(controls.sample()).toEqual({ mx: 0, mz: 0, buttons: 0 });
  const yaw = controls.yaw;
  frame(next + 5, hand(.28, 'fingerGun'));
  expect(controls.sample()).toEqual({ mx: 0, mz: 0, buttons: 0 });
  expect(controls.yaw).toBe(yaw);
});

it('casts an open-palm skill through the existing shield input, preserves its press aim and leaves mouse aim active', () => {
  const { controls, emit, frame } = browser('ability');
  frame(0, hand(.45, 'relaxed')); frame(100, hand(.45, 'relaxed'));
  frame(150, hand(.45, 'open')); frame(260, hand(.45, 'open')); frame(385, hand(.45, 'open'));
  emit('mousemove', { movementX: 40, movementY: 10 });
  const yaw = quantAngle(controls.yaw), pitch = quantAngle(controls.pitch);
  frame(455, hand(.45, 'open'));
  emit('mousemove', { movementX: -15, movementY: -4 });
  expect(controls.sample()).toMatchObject({ buttons: BTN.SHIELD, pressed: BTN.SHIELD, pressAim: { [BTN.SHIELD]: { yaw, pitch } } });
  frame(490, hand(.45, 'open'));
  expect(controls.sample().buttons).toBe(0);
});

it('fires a finger gun under sustained 210 ms inference and clears fire on loss or a stall', () => {
  const { controls, frame, time } = browser();
  frame(210, hand(.5, 'open'), 0);
  frame(440, hand(.46, 'fingerGun'), 230);
  expect(controls.sample()).toMatchObject({ buttons: BTN.FIRE, pressed: BTN.FIRE });
  time(650);
  expect(controls.sample().buttons).toBe(BTN.FIRE);
  frame(670, null, 460);
  expect(controls.sample().buttons).toBe(0);
  frame(900, hand(.5, 'open'), 690);
  frame(1130, hand(.5, 'fingerGun'), 920);
  expect(controls.sample().buttons).toBe(BTN.FIRE);
  time(1531);
  expect(controls.sample().buttons).toBe(0);
  frame(1700, hand(.46, 'fingerGun'), 1200);
  expect(controls.sample().buttons).toBe(0);
});

it('recognizes a single held palm cast when inference takes 200 ms per frame', () => {
  const { controls, frame } = browser('ability');
  for (const t of [200,420]) frame(t, hand(.5,'relaxed'), t - 200);
  for (const t of [640,860,1080]) frame(t, hand(.5,'open'), t - 200);
  expect(controls.sample().pressed).toBe(BTN.SHIELD);
  frame(1300, hand(.5,'open'), 1100);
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
      frame(next, hand(x, 'fingerGun'), capture);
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

it.each(['no detections', 'explicit loss', 'collapsed late hand', 'focus loss', 'mode change', 'long gap', 'another hand', 'far hand'] as const)(
  'reacquires without a turn or fire after %s', loss => {
    const { controls, frame, time, doc } = browser();
    frame(155, hand(.5,'open'), 0);
    frame(220, hand(.5,'fingerGun'), 65);
    expect(controls.sample().pressed).toBe(BTN.FIRE);
    time(510);
    expect(controls.sample().buttons).toBe(0);
    if (loss !== 'no detections') frame(780, hand(.9,'fingerGun'),250);
    if (loss === 'explicit loss') frame(815, null, 800);
    if (loss === 'collapsed late hand') frame(815, Array.from({length:21}, () => ({x:.2,y:.4})), 285);
    if (loss === 'focus loss') {
      doc.hasFocus.mockReturnValue(false);
      controls.sample();
      doc.hasFocus.mockReturnValue(true);
    }
    if (loss === 'mode change') { controls.setHandMode('ability'); controls.setHandMode('aim'); }
    const capture = loss === 'long gap' ? 1250 : 825;
    const x = loss === 'far hand' ? .93 : .59;
    const points = hand(x,'fingerGun');
    if (loss === 'another hand') for (const point of points) point.x = 2 * x - point.x;
    const previous = controls.yaw;
    frame(capture + 155,points,capture);
    expect(controls.yaw).toBe(previous);
    expect(controls.sample().buttons).toBe(0);
  },
);
