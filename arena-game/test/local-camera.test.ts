import { afterEach, expect, it, vi } from 'vitest';
import { CHARACTERS, DT, type Loadout } from '../shared/content.ts';
import { buildMap } from '../shared/map.ts';
import { Match } from '../shared/match.ts';
import { BTN, quant, type Input } from '../shared/sim.ts';
import { Game } from '../src/game.ts';
import type { Session } from '../src/network/session.ts';
import { sfx } from '../src/rendering/audio.ts';

const map = buildMap({
  mapId: 'camera', version: '1', bounds: { min: [-10, -1, -10], max: [10, 5, 10] },
  player: { radius: .32, height: 1.8, eyeHeight: 1.65, walkSpeed: 5.2, stepHeight: .28 },
  objects: [
    { id: 'floor', type: 'box', position: [0, -.1, 0], size: [20, .2, 20], material: '', collision: true, role: 'floor' },
    { id: 'wall', type: 'box', position: [0, 1, -3], size: [4, 2, 1], material: '', collision: true, role: 'wall' },
  ],
  anchors: [{ id: 'a', kind: 'spawn', team: 'west', position: [0, 0, 0] }], routes: [],
});

function play(loadout?: Loadout) {
  let now = 0;
  let nextFrame: FrameRequestCallback;
  const noop = () => {};
  vi.stubGlobal('performance', { now: () => now });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { nextFrame = callback; return 1; });
  vi.stubGlobal('cancelAnimationFrame', noop);
  vi.stubGlobal('document', { visibilityState: 'visible', hasFocus: () => true });
  const match = new Match(map, '1v1');
  match.addPlayer('a', { team: 'A', char: 0, name: 'A', bot: false, skins: [], loadout });
  match.phase = 'live';
  const player = match.player('a')!;
  Object.assign(player, { yaw: 0, x: 0, y: 0, z: 0 });
  const inputs: Input[] = [];
  const session: Session = { id: 'a', online: false, map, onClose: noop, onSnapshot: noop,
    close: noop, send: batch => inputs.push(...batch), rematch: noop, setPaused: noop };
  const controls = { yaw: 0, pitch: 0, locked: true, weapon: 0, adsSensitivity: 1, firePressedAt: -Infinity,
    sample: () => ({ mx: 0, mz: 1, buttons: 0 }), clearAll: noop, clearAim: noop };
  const setView = vi.fn((_x: number, _y: number, _z: number, _yaw: number) => {});
  const fire = vi.fn((_age: number) => {}), tracer = vi.fn();
  const scene = { setView, camera: { fov: 78, updateProjectionMatrix: noop }, viewmodel: { set: noop, look: noop, fire, clear: noop, resetMotion: noop, hands: { update: noop } },
    localMuzzle: () => [0, 1.6, 0], muzzleFlash: noop, skinTracer: tracer, skinImpact: noop,
    clearCombatEffects: noop, syncHeroes: noop, syncShields: noop, syncGrenades: noop, endAvatars: noop, pruneAvatars: noop, update: noop, render: noop };
  const hud = { resetRound: noop, aim: noop, scope: noop, reticle: noop, update: noop };
  new Game(session, scene as never, controls as never, hud as never, noop);
  function snapshot() {
    match.tick++;
    player.lastSeq = inputs.at(-1)?.seq ?? -1;
    session.onSnapshot({ ...match.snapshot(), events: [] });
  }
  snapshot();
  return { controls, inputs, player, snapshot, fire, tracer, frame(ms: number) {
    now = ms;
    nextFrame(now);
    return setView.mock.lastCall!;
  } };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each([30, 60, 120, 144, 240])('walks continuously at %i Hz with identical 60 Hz input simulation', hz => {
  const game = play();
  const speed = quant(CHARACTERS[0].speed * DT) / DT;
  const frames = Math.floor(hz / 5);
  // Include fractional ticks at 144 Hz. The wall is beyond this segment.
  for (let frame = 1; frame <= frames; frame++) {
    const time = frame * 1000 / hz + .001;
    const [, , z] = game.frame(time);
    expect(z).toBeCloseTo(-speed * Math.max(0, time / 1000 - DT), 6);
  }
  expect(game.inputs).toHaveLength(Math.floor(frames * 60 / hz));
});

it('uses current mouse angles between ticks and never extrapolates into a wall', () => {
  const game = play();
  const first = game.frame(20);
  game.controls.yaw = .7;
  expect(game.frame(22)[3]).toBe(.7);
  expect(game.inputs).toHaveLength(1);
  game.controls.yaw = 0;
  let lastZ = first[2];
  for (let t = 24; t <= 1000; t += 4) {
    const z = game.frame(t)[2];
    expect(z).toBeLessThanOrEqual(lastZ);
    expect(z).toBeGreaterThanOrEqual(-2.5 + map.radius - .001);
    lastZ = z;
  }
  expect(lastZ).toBeLessThan(-2);
});

it('keeps the rendered position continuous on reconciliation and snaps on a missed respawn event', () => {
  const game = play();
  const [, , before] = game.frame(25);
  game.player.z = -.5;
  game.snapshot();
  expect(game.frame(25)[2]).toBeCloseTo(before, 8);
  game.player.z = -.8;
  game.player.lifeId++;
  game.snapshot();
  expect(game.frame(25)[2]).toBe(-.8);
  game.player.z = 7;
  game.snapshot();
  expect(game.frame(25)[2]).toBe(7);
});

it('advances both Firefly shots during six catch-up ticks and presents the latest shot once', () => {
  const game = play(['firefly', 'lumen', 'blade']);
  const sound = vi.spyOn(sfx, 'shot').mockImplementation(() => {});
  game.controls.sample = () => ({ mx: 0, mz: 0, buttons: BTN.FIRE });
  game.frame(100);
  expect(game.inputs).toHaveLength(6);
  // Shots on ticks one and five both affect later input angles.
  expect(game.inputs[1].pitch).toBeGreaterThan(game.inputs[0].pitch);
  expect(game.inputs[5].pitch).toBeGreaterThan(game.inputs[4].pitch);
  expect(game.fire).toHaveBeenCalledTimes(1);
  expect(game.fire.mock.calls[0][0]).toBeCloseTo(DT, 8);
  game.frame(105);
  expect(sound).toHaveBeenCalledTimes(1);
  expect(game.tracer).toHaveBeenCalledTimes(1);
  expect(game.fire).toHaveBeenCalledTimes(1);
});

it('keeps a late semi-auto click fresh when it is consumed on the first catch-up tick', () => {
  const game = play(['longnight', 'lumen', 'blade']);
  game.controls.sample = () => ({ mx: 0, mz: 0, buttons: BTN.FIRE });
  game.controls.firePressedAt = 98;
  game.frame(100);
  expect(game.fire).toHaveBeenCalledTimes(1);
  expect(game.fire.mock.calls[0][0]).toBeCloseTo(.002, 8);
});
