import { afterEach, expect, it, vi } from 'vitest';
import { BTN, quantAngle } from '../shared/sim.ts';
import { Controls } from '../src/player/controls.ts';
import { HAND_FRAME_TIMEOUT_MS } from '../src/player/gestureAim.ts';

afterEach(() => vi.unstubAllGlobals());

function hand(x: number, pose: 'open' | 'pinch' | 'relaxed') {
  const points = [{ x, y: .65 }, ...Array.from({ length: 4 }, () => ({ x: x + .09, y: .57 }))];
  for (const offset of [.04, .012, -.015, -.044]) {
    const base = offset < -.04 ? .56 : .53;
    for (const dy of [0, -.035, -.05, pose === 'relaxed' ? -.009 : -.08]) {
      points.push({ x: x + offset, y: base + dy });
    }
  }
  if (pose === 'pinch') points[4] = { ...points[8] };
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

it('combines WASD with a short pinch and records the aim at the moment of the pinch', () => {
  const { controls, emit, frame } = browser();
  emit('keydown', { code: 'KeyW' }); emit('keydown', { code: 'KeyD' });
  frame(0, hand(.5, 'open'));
  frame(35, hand(.46, 'pinch'));
  const shotYaw = quantAngle(controls.yaw);
  expect(shotYaw).toBeLessThan(0);
  frame(65, hand(.42, 'open'));
  expect(quantAngle(controls.yaw)).toBeLessThan(shotYaw);
  expect(controls.sample()).toMatchObject({
    mx: 1, mz: 1, buttons: BTN.FIRE, pressed: BTN.FIRE, pressAim: { [BTN.FIRE]: { yaw: shotYaw, pitch: 0 } },
  });
  expect(controls.sample()).toMatchObject({ mx: 1, mz: 1, buttons: 0 });
});

it('allows a held mouse to take over firing without an extra edge when camera tracking stops', () => {
  const { controls, emit, frame } = browser();
  frame(0, hand(.5, 'open')); frame(35, hand(.5, 'pinch'));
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

it.each(['null', 'stalled', 'lateFrame', 'blur'] as const)('clears an unsent pinch and hold after %s', loss => {
  const { controls, doc, emit, frame, time } = browser();
  frame(0, hand(.5, 'open')); frame(35, hand(.5, 'pinch'));
  const next = 35 + HAND_FRAME_TIMEOUT_MS + 1;
  if (loss === 'null') frame(60, null);
  if (loss === 'stalled') time(next);
  if (loss === 'lateFrame') frame(next, hand(.5, 'pinch'), 35);
  if (loss === 'blur') {
    doc.hasFocus.mockReturnValue(false);
    emit('blur');
    frame(60, hand(.42, 'open')); frame(100, hand(.36, 'pinch'));
    doc.hasFocus.mockReturnValue(true);
  }
  expect(controls.sample()).toEqual({ mx: 0, mz: 0, buttons: 0 });
  const yaw = controls.yaw;
  frame(next + 5, hand(.28, 'pinch'));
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

it('delivers a pinch under sustained 210 ms inference and clears fire on loss or a stall', () => {
  const { controls, frame, time } = browser();
  frame(210, hand(.5, 'open'), 0);
  frame(440, hand(.46, 'pinch'), 230);
  expect(controls.sample()).toMatchObject({ buttons: BTN.FIRE, pressed: BTN.FIRE });
  time(650);
  expect(controls.sample().buttons).toBe(BTN.FIRE);
  frame(670, null, 460);
  expect(controls.sample().buttons).toBe(0);
  frame(900, hand(.5, 'open'), 690);
  frame(1130, hand(.5, 'pinch'), 920);
  expect(controls.sample().buttons).toBe(BTN.FIRE);
  time(1531);
  expect(controls.sample().buttons).toBe(0);
  frame(1700, hand(.46, 'pinch'), 1200);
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
