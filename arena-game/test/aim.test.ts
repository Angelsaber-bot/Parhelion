import { afterEach, expect, it, vi } from 'vitest';
import { AimState, aimSensitivity } from '../src/player/aim.ts';
import { Controls } from '../src/input/controls.ts';
import { Feel } from '../src/player/feel.ts';
import { buildFighter, FighterAnimator } from '../src/player/fighter.ts';
import * as THREE from 'three';
import { applyInput, BTN, newPlayer, spreadDirs } from '../shared/sim.ts';
import { Hud } from '../src/ui/hud.ts';
import { ARENA_MAP } from '../shared/maps/arenaMap.ts';
class Target {
  listeners = new Map<string, ((e: any) => unknown)[]>();
  addEventListener(type: string, fn: (e: any) => unknown) { this.listeners.set(type, [...this.listeners.get(type) ?? [], fn]); }
  emit(type: string, e: object = {}) { for (const fn of this.listeners.get(type) ?? []) fn({ preventDefault() {}, ...e }); }
}
function setup() {
  const window = new Target(), canvas = new Target(), document = Object.assign(new Target(), { pointerLockElement: canvas });
  vi.stubGlobal('addEventListener', window.addEventListener.bind(window)); vi.stubGlobal('document', document);
  return { window, canvas, document, controls: new Controls(canvas as unknown as HTMLCanvasElement) };
}
it('samples only physical mouse turns for training, including ADS scaling and attempted motion at the pitch limit', () => {
  const { controls, window } = setup();
  controls.lookScale = .5;
  controls.pitch = 1.45;
  window.emit('mousemove', { movementX: 10, movementY: -10 });
  window.emit('mousemove', { movementX: -2, movementY: -2 });
  controls.yaw += .1; // External recoil or a reset affects the view alone.
  controls.pitch -= .08;
  const mouse = controls.sample().mouseLook!;
  expect(mouse[0]).toBeCloseTo(-.0088);
  expect(mouse[1]).toBeCloseTo(.0132);
  expect(controls.sample().mouseLook).toBeUndefined();
  window.emit('mousemove', { movementX: 4, movementY: 7 });
  window.emit('blur');
  expect(controls.sample().mouseLook).toBeUndefined();
});
afterEach(() => vi.unstubAllGlobals());
it('draws the projected spread envelope for every gun across FOV and viewport changes', () => {
  const style = new Map<string, string>(), classes = new Map<string, boolean>();
  const crosshair = {
    style: { setProperty: (k: string, v: string) => style.set(k, v) },
    classList: { toggle: (k: string, on: boolean) => classes.set(k, on) },
  };
  vi.stubGlobal('document', { getElementById: () => crosshair });
  const me = newPlayer('p', 'A', 0);
  for (const weapon of [0, 1, 2, 3, 4]) for (const moving of [false, true]) for (const grounded of [false, true]) {
    me.grounded = grounded;
    const rays = Array.from({ length: 256 }, (_, seq) => spreadDirs(me, seq, weapon, moving)).flat();
    for (const [fov, height] of [[78, 720], [56, 1080], [62, 1440]]) {
      Hud.prototype.reticle(weapon, moving, grounded, fov);
      const radius = parseFloat(style.get('--spread-radius')!) * height / 100;
      const scale = height / (2 * Math.tan(fov * Math.PI / 360));
      const maxRay = Math.max(...rays.map(([x, y, z]) => scale * Math.hypot(x, y) / -z));
      expect(maxRay).toBeLessThanOrEqual(radius + .001);
      expect(maxRay).toBeGreaterThanOrEqual(radius * .985 - .001);
      expect(classes.get('precise')).toBe(weapon === 2 || weapon === 4);
    }
  }
  Hud.prototype.reticle(5, true, false, 78);
  expect(style.get('--spread-radius')).toBe('4px');
  expect(classes.get('precise')).toBe(false);
});

it('measures accepted steering for the reticle even during forced movement', () => {
  const sample = { moving: true }, me = newPlayer('p', 'A', 0);
  me.alive = true;
  me.pullT = 1; me.pullX = 4;
  const input = { seq: 1, mx: 1, mz: 0, yaw: 0, pitch: 0, weapon: 0, buttons: 0, view: 0 };
  applyInput(ARENA_MAP, me, input, [], sample);
  expect(sample.moving).toBe(false);
  applyInput(ARENA_MAP, me, { ...input, seq: 2 }, [], sample);
  expect(sample.moving).toBe(true);
});
it('ADS zoom interpolates and clears on inactive state or weapon change; sensitivity follows zoom', () => {
  const aim = new AimState(); aim.update(.1, true, true, 0);
  for (let i = 0; i < 30; i++) aim.update(.05, true, true, 0);
  expect(aim.value).toBe(1); expect(aim.fov(0)).toBe(56); expect(aimSensitivity(24)).toBeLessThan(aimSensitivity(56));
  aim.update(.1, true, false, 0); expect(aim.value).toBe(0);
  aim.update(.1, true, true, 0); expect(aim.value).toBeGreaterThan(0);
  aim.update(.1, true, true, 2); expect(aim.value).toBe(0);
});
it('right mouse aims instead of raising shield; Q still shields and left mouse still fires', () => {
  const { controls, canvas, window } = setup();
  canvas.emit('mousedown', { button: 2 }); expect(controls.aimHeld).toBe(true); expect(controls.sample().buttons & BTN.SHIELD).toBe(0);
  window.emit('keydown', { code: 'KeyQ' }); expect(controls.sample().buttons & BTN.SHIELD).toBe(BTN.SHIELD);
  canvas.emit('mousedown', { button: 0 }); expect(controls.sample().buttons & BTN.FIRE).toBe(BTN.FIRE);
  window.emit('mouseup', { button: 2 }); expect(controls.aimHeld).toBe(false);
});
for (const event of ['blur', 'visibilitychange', 'pointerlockchange']) it(`ADS intent clears on ${event} while look scale tracks the displayed projection`, () => {
  const { controls, canvas, window, document } = setup(); canvas.emit('mousedown', { button: 2 }); controls.lookScale = .2;
  if (event === 'visibilitychange' || event === 'pointerlockchange') document.emit(event);
  else window.emit(event);
  expect(controls.aimHeld).toBe(false); expect(controls.lookScale).toBe(.2);
});

it('custom keyboard/mouse bindings, sensitivity, crouch and rebind cancellation execute real handlers', () => {
  const { controls, canvas, window } = setup();
  controls.settings.bind('forward', 'Mouse3'); canvas.emit('mousedown', { button: 3 }); expect(controls.sample().mz).toBe(1);
  controls.settings.bind('fire', 'KeyP'); expect(controls.sample().mz).toBe(0);
  window.emit('keydown', { code: 'KeyP' }); expect(controls.sample().buttons & BTN.FIRE).toBe(BTN.FIRE);
  window.emit('keyup', { code: 'KeyP' }); expect(controls.sample().buttons & BTN.FIRE).toBe(0);
  window.emit('keydown', { code: 'KeyC' }); expect(controls.sample().buttons & BTN.CROUCH).toBe(BTN.CROUCH);
  window.emit('keyup', { code: 'KeyC' }); expect(controls.sample().buttons & BTN.CROUCH).toBe(0);
  controls.settings.update({ sensitivity: 2, invertY: true });
  window.emit('mousemove', { movementX: 10, movementY: 10 }); expect(controls.yaw).toBeCloseTo(-.044); expect(controls.pitch).toBeCloseTo(.044);
  controls.blocked = true; canvas.emit('mousedown', { button: 0 }); window.emit('keydown', { code: 'KeyC' });
  expect(controls.sample()).toEqual({ mx: 0, mz: 0, buttons: 0 });
});

it('remote crouch visibly bends knees and places the head within the short hull', () => {
  for (const char of [0, 1]) {
    const rig = buildFighter(char, 0x55eeee), anim = new FighterAnimator(rig);
    for (let i = 0; i < 90; i++) anim.update(1/60, 0, 0, true);
    rig.root.updateMatrixWorld(true);
    const head = rig.joints.Head.getWorldPosition(new THREE.Vector3()).y + .11;
    expect(head).toBeGreaterThan(.97); expect(head).toBeLessThan(1.03);
    expect(rig.joints.Thigh_L.rotation.x).toBeGreaterThan(1);
    expect(rig.joints.Shin_L.rotation.x).toBeLessThan(-2);
    for (let i = 0; i < 90; i++) anim.update(1/60, 0, 0, false);
    expect(rig.aim.position.y).toBeGreaterThan(1.3);
  }
});

it('E and RMB stay aimed until BOTH aliases are released, in either press/release order', () => {
  for (const mouseFirst of [false, true]) {
    const { controls, window, canvas } = setup();
    const keyDown = () => window.emit('keydown', { code: 'KeyE' });
    const mouseDown = () => canvas.emit('mousedown', { button: 2 });
    if (mouseFirst) { mouseDown(); keyDown(); } else { keyDown(); mouseDown(); }
    expect(controls.aimHeld).toBe(true);
    if (mouseFirst) window.emit('keyup', { code: 'KeyE' }); else window.emit('mouseup', { button: 2 });
    expect(controls.aimHeld).toBe(true);
    if (mouseFirst) window.emit('mouseup', { button: 2 }); else window.emit('keyup', { code: 'KeyE' });
    expect(controls.aimHeld).toBe(false);
  }
});
it('ADS aliases cannot revive after blur, menu or rebind without a fresh press', () => {
  for (const action of ['blur', 'menu', 'rebind']) {
    const { controls, window, canvas } = setup();
    window.emit('keydown', { code: 'KeyE' }); canvas.emit('mousedown', { button: 2 });
    if (action === 'blur') window.emit('blur');
    if (action === 'menu') window.emit('keydown', { code: 'KeyO' });
    if (action === 'rebind') controls.settings.bind('aim', 'KeyP');
    window.emit('mouseup', { button: 2 }); window.emit('keydown', { code: 'KeyE', repeat: true });
    expect(controls.aimHeld, action).toBe(false);
  }
});

it('preserves both physical ADS bindings across wheel and direct equipment selection', () => {
  const { controls, canvas, window } = setup();
  window.emit('keydown', { code: 'KeyE' });
  canvas.emit('mousedown', { button: 2 });
  window.emit('wheel', { deltaY: 1 });
  window.emit('keydown', { code: 'Digit3' });
  window.emit('mouseup', { button: 2 });
  expect(controls.aimHeld).toBe(true);
  window.emit('keyup', { code: 'KeyE' });
  expect(controls.aimHeld).toBe(false);
});

it.each([.85, 1.1])('keeps the central projection gain continuous throughout zoom at gain %d', preference => {
  for (const weapon of [0, 1, 2, 3, 4]) {
    const aim = new AimState();
    for (let i = 0; i <= 100; i++) {
      aim.value = i / 100;
      const fov = aim.fov(weapon);
      const scale = aimSensitivity(fov, preference, aim.value);
      const gain = scale * Math.tan(78 * Math.PI / 360) / Math.tan(fov * Math.PI / 360);
      expect(gain).toBeCloseTo(1 + (preference - 1) * aim.value, 12);
    }
  }
});

it('only returns the climb that fit below the pitch ceiling and respects the floor during recovery', () => {
  const { controls } = setup();
  const feel = new Feel();
  controls.pitch = 1.449;
  feel.kickAim(controls, 4);
  expect(controls.pitch).toBe(1.45);
  feel.update(2, controls);
  expect(controls.pitch).toBeCloseTo(1.45 - .001 * .9, 7);
  controls.pitch = 0;
  feel.kickAim(controls, 4);
  controls.pitch = -1.45;
  feel.update(1, controls);
  expect(controls.pitch).toBe(-1.45);
});
it('wheel cycles exactly three selected equipment slots, not the global weapon catalog', () => {
  const { controls, window } = setup();
  const slots: number[] = [];
  for (let i = 0; i < 6; i++) { window.emit('wheel', { deltaY: 1 }); slots.push(controls.weapon); }
  expect(slots).toEqual([1,2,0,1,2,0]);
  window.emit('wheel', { deltaY: -1 }); expect(controls.weapon).toBe(2);
});
