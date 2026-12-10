import { afterEach, expect, it, vi } from 'vitest';
import { SettingsStore } from '../../shared-client/settings/settings.ts';
import { ARENA_MAP } from '../shared/maps/arenaMap.ts';
import { Match, sanitize } from '../shared/match.ts';
import { aimDir, applyInput, BTN, clonePlayer, newPlayer, type Input } from '../shared/sim.ts';
import { Game } from '../src/game.ts';
import { Controls } from '../src/input/controls.ts';

afterEach(() => vi.unstubAllGlobals());

function browserInput() {
  const win = new EventTarget(), doc = new EventTarget(), canvas = new EventTarget();
  vi.stubGlobal('addEventListener', win.addEventListener.bind(win));
  vi.stubGlobal('document', doc);
  const settings = new SettingsStore('arena', { getItem: () => null, setItem() {} });
  settings.bind('fire', 'KeyI', false, 'secondary');
  const controls = new Controls(canvas as HTMLCanvasElement, settings);
  controls.force = true;
  const send = (type: string, fields: Record<string, unknown> = {}) => {
    const destination = type === 'mousedown' ? canvas : type === 'visibilitychange' ? doc : win;
    const { timeStamp, ...properties } = fields;
    const event = Object.assign(new Event(type), properties);
    if (timeStamp !== undefined) Object.defineProperty(event, 'timeStamp', { value: timeStamp });
    destination.dispatchEvent(event);
  };
  return { controls, send };
}

it('retains physical action presses, ignores repeats and overlapping bindings, clears on focus loss', () => {
  const { controls, send } = browserInput();
  send('mousedown', { button: 0 });
  expect(controls.sample().pressed).toBe(BTN.FIRE);
  send('keydown', { code: 'KeyI' });
  send('mouseup', { button: 0 });
  send('keydown', { code: 'KeyI', repeat: true });
  const overlap = controls.sample();
  expect(overlap.buttons).toBe(BTN.FIRE);
  expect(overlap.pressed).toBeUndefined();
  send('keyup', { code: 'KeyI' });
  send('mousedown', { button: 0 });
  send('mouseup', { button: 0 });
  controls.yaw = .25;
  send('keydown', { code: 'KeyG' });
  expect(controls.sample()).toMatchObject({
    buttons: BTN.FIRE | BTN.THROW, pressed: BTN.FIRE | BTN.THROW,
    pressAim: { [BTN.FIRE]: { yaw: 0, pitch: 0 }, [BTN.THROW]: { yaw: .25, pitch: 0 } },
  });
  expect(controls.sample().pressAim).toBeUndefined();
  send('keyup', { code: 'KeyG' });
  send('keydown', { code: 'KeyF' });
  expect(controls.sample().pressed).toBe(BTN.THROW);
  send('keyup', { code: 'KeyF' });
  for (const event of ['blur', 'visibilitychange']) {
    send('mousedown', { button: 0 }); send(event);
    expect(controls.sample()).toEqual({ mx: 0, mz: 0, buttons: 0 });
  }
});

it('sends sub-tick repress aim through Game and authoritative input, without moving the camera or duplicating the shot', () => {
  const { controls, send } = browserInput();
  let now = 0, frame!: FrameRequestCallback;
  vi.stubGlobal('performance', { now: () => now });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frame = cb; return 1; });
  const noop = () => {};
  const packets: Input[] = [];
  const session = { id: 'p', map: ARENA_MAP, online: false, send: (inputs: Input[]) => packets.push(...inputs) };
  const scene = { viewmodel: {}, camera: { updateProjectionMatrix: noop }, clearCombatEffects: noop,
    endAvatars: noop, pruneAvatars: noop, update: noop, render: noop };
  new Game(session as never, scene as never, controls, { resetRound: noop, aim: noop, update: noop } as never, noop);
  const tick = () => { now += 1000 / 60 + .001; frame(now); return packets.at(-1)!; };
  const match = new Match(ARENA_MAP, '1v1');
  match.addPlayer('p', { name: 'P', team: 'A', char: 0, bot: false, skins: [], loadout: ['longnight', 'lumen', 'blade'] });
  const player = match.player('p')!;
  Object.assign(player, { x: 0, y: 0, z: 20, alive: true });
  const ammo = player.ammo[player.weapon];
  send('mousedown', { button: 0 });
  match.queueInputs('p', [tick()]); match.step();
  expect(player.ammo[player.weapon]).toBe(ammo - 1);

  // The cooldown expires between two adjacent samples, both with FIRE down.
  player.fireCd = 1;
  send('mouseup', { button: 0 });
  controls.yaw = -.5; controls.pitch = .1;
  send('mousedown', { button: 0 });
  controls.yaw = .8; controls.pitch = -.2;
  const input = tick();
  const prediction = clonePlayer(player);
  const predicted = applyInput(ARENA_MAP, prediction, input).find(e => e.type === 'fire')!;
  expect(predicted.dirs[0]).toEqual(aimDir(-.5, .1));
  match.snapshot();
  match.queueInputs('p', [input, input]); match.step();
  expect(player.ammo).toEqual(prediction.ammo);
  expect([player.yaw, player.pitch]).toEqual([.8, -.2]);
  const shots = match.snapshot().events.filter(e => e.t === 'shot');
  expect(shots).toHaveLength(1);
  expect(shots[0].to[0][0]).toBeGreaterThan(shots[0].from[0]);
  player.fireCd = 1;
  const held = tick();
  expect(held.pressed).toBeUndefined();
  expect(held.pressAim).toBeUndefined();
  match.queueInputs('p', [input, held]); match.step();
  expect(match.snapshot().events.filter(e => e.t === 'shot')).toHaveLength(0);
  expect(player.ammo[player.weapon]).toBe(ammo - 2);
});

it('limits explicit edges to actions in this sample and drops malformed or unrelated aim', () => {
  const base = { seq: 1, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: BTN.FIRE, view: 0, weapon: 0 };
  expect(sanitize(base)).toEqual(base);
  const pressAim = { [BTN.FIRE]: { yaw: Infinity, pitch: .3 }, [BTN.DASH]: { yaw: 1, pitch: 0 } };
  expect(sanitize({ ...base, pressed: BTN.FIRE | BTN.DASH, pressAim })).toEqual({ ...base, pressed: BTN.FIRE });
  expect(sanitize({ ...base, pressed: 1.5, pressAim })).toEqual(base);
  expect(sanitize({ ...base, pressed: 257, pressAim })).toEqual(base);
  expect(sanitize({ ...base, buttons: 0, pressed: BTN.FIRE, pressAim })).toEqual({ ...base, buttons: 0 });
});

it('keeps later automatic shots on the current aim after a pressed shot', () => {
  const player = newPlayer('p', 'A', 0, ['halo', 'lumen', 'blade']);
  Object.assign(player, { alive: true, x: 0, y: 0, z: 20 });
  const input: Input = { seq: 1, mx: 0, mz: 0, yaw: .6, pitch: .2, buttons: BTN.FIRE, pressed: BTN.FIRE,
    pressAim: { [BTN.FIRE]: { yaw: 0, pitch: 0 } }, view: 0, weapon: 0 };
  const first = applyInput(ARENA_MAP, player, input).find(e => e.type === 'fire')!;
  expect(first.dirs[0]).toEqual([0, 0, -1]);
  player.fireCd = 1;
  const next = applyInput(ARENA_MAP, player, { ...input, seq: 2, pressed: undefined }).find(e => e.type === 'fire')!;
  aimDir(.6, .2).forEach((value, axis) => expect(next.dirs[0][axis]).toBeCloseTo(value, 12));
});

it('uses legacy held input until an online host advertises its press format', () => {
  const { controls, send } = browserInput();
  const packets: Input[] = [];
  const game = Object.assign(Object.create(Game.prototype), { controls, session: { online: true, send: (batch: Input[]) => packets.push(...batch) },
    interpolation: { displayedTick: 0 }, seq: 0, pending: [], sentAt: new Map(), scene: {} });
  const snapshot = new Match(ARENA_MAP, '1v1').snapshot();
  expect(snapshot.inputEdges).toBe(true);
  for (const compatible of [false, true]) {
    game.latest = { ...snapshot, inputEdges: compatible ? true : undefined };
    send('mouseup', { button: 0 });
    send('mousedown', { button: 0 });
    game.tickInput(100);
    const packet = packets.at(-1)!;
    expect(packet.buttons).toBe(BTN.FIRE);
    expect(packet.pressed).toBe(compatible ? BTN.FIRE : undefined);
    expect(Boolean(packet.pressAim)).toBe(compatible);
  }
});

it('switches once per trackpad swipe, ignores momentum and preserves mouse wheel steps', () => {
  const { controls, send } = browserInput();
  const wheel = (timeStamp: number, deltaY: number, deltaX = 0, deltaMode = 0, ctrlKey = false) =>
    send('wheel', { timeStamp, deltaY, deltaX, deltaMode, ctrlKey });
  wheel(0, 4); wheel(16, 9);
  expect(controls.weapon).toBe(0);
  wheel(32, 21);
  expect(controls.weapon).toBe(1);
  for (let i = 0; i < 20; i++) {
    wheel(48 + 16 * i, 20 - i);
    expect(controls.weapon).toBe(1);
  }
  wheel(600, -35);
  expect(controls.weapon).toBe(0);
  wheel(800, 0, 70); wheel(820, 34, 80); wheel(840, 50, 0, 0, true);
  expect(controls.weapon).toBe(0);
  wheel(1100, 100); wheel(1160, 100);
  expect(controls.weapon).toBe(2);
  wheel(1170, -3, 0, 1); wheel(1180, -3, 0, 1);
  expect(controls.weapon).toBe(0);
});
