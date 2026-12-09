import { afterEach, expect, it, vi } from 'vitest';
import { CHARACTERS, DT, WEAPONS, type Loadout } from '../shared/content.ts';
import { buildMap } from '../shared/physics/map.ts';
import { Match } from '../shared/match.ts';
import { BTN, quant, quantAngle, type Input } from '../shared/sim.ts';
import { applyPracticeLoadout } from '../shared/maps/trainingRange.ts';
import { Game } from '../src/game.ts';
import type { Session } from '../src/network/session.ts';
import { sfx } from '../src/audio/audio.ts';
import { reloadBeats } from '../src/weapons/reloadMotion.ts';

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
  const scene = { setView, camera: { fov: 78, updateProjectionMatrix: noop }, viewmodel: { reloading: null as number | null, reloadEmpty: false, set: noop, look: noop, fire, clear: noop, resetMotion: noop, hands: { update: noop } },
    localMuzzle: () => [0, 1.6, 0], muzzleFlash: noop, skinTracer: tracer, skinImpact: noop,
    clearCombatEffects: noop, syncHeroes: noop, syncShields: noop, syncGrenades: noop, endAvatars: noop, pruneAvatars: noop, update: noop, render: noop };
  const hud = { resetRound: noop, aim: noop, scope: noop, reticle: noop, update: noop };
  new Game(session, scene as never, controls as never, hud as never, noop);
  function snapshot(ack = inputs.at(-1)?.seq ?? -1) {
    match.tick++;
    player.lastSeq = ack;
    session.onSnapshot({ ...match.snapshot(), events: [] });
  }
  snapshot();
  return { controls, inputs, player, match, snapshot, viewmodel: scene.viewmodel, fire, tracer, frame(ms: number) {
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

it('uses the same hand aim for input packets and the drawn camera, even on frames between ticks', () => {
  const game = play();
  const look = vi.fn((now: number) => { game.controls.yaw = now / 100; });
  Object.assign(game.controls, {usingHandAim: true, updateHandLook: look});
  const firstYaw = game.frame(20)[3];
  expect(firstYaw).toBeCloseTo(.2);
  expect(game.inputs.at(-1)?.yaw).toBe(quantAngle(firstYaw));
  const betweenTicks = game.frame(26)[3];
  expect(betweenTicks).toBeCloseTo(.26);
  expect(game.inputs).toHaveLength(1);
  const nextYaw = game.frame(35)[3];
  expect(game.inputs.at(-1)?.yaw).toBe(quantAngle(nextYaw));
  expect(look.mock.calls.map(call => call[0])).toEqual([20, 26, 35]);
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

it('plays predicted reload beats in the running game and silences the remaining beats after a quick swap', () => {
  const game = play(), sound = vi.spyOn(sfx, 'reload').mockImplementation(() => {});
  game.player.ammo[0] = 10;
  game.snapshot();
  game.controls.sample = () => ({ mx: 0, mz: 0, buttons: BTN.RELOAD });
  const tickMs = DT * 1000;
  const releaseTick = 1 + Math.ceil(reloadBeats(0).release * WEAPONS[0].reload);
  for (let tick = 1; tick < releaseTick; tick++) game.frame(tick * tickMs + .01);
  expect(sound).not.toHaveBeenCalled();
  game.frame(releaseTick * tickMs + .01);
  expect(sound.mock.calls).toEqual([['release', 0]]);
  game.controls.weapon = 1;
  game.controls.sample = () => ({ mx: 0, mz: 0, buttons: 0 });
  game.frame((releaseTick + 1) * tickMs + .01);
  game.controls.weapon = 0;
  for (let tick = releaseTick + 2; tick < WEAPONS[0].reload + 10; tick++) game.frame(tick * tickMs + .01);
  expect(sound.mock.calls).toEqual([['release', 0]]);
});

it('renders the accepted reload at progress zero, advances between ticks, and keeps its phase on input replay', () => {
  const game = play(), tick = DT * 1000, total = WEAPONS[0].reload;
  game.player.ammo[0] = 9;
  game.snapshot();
  expect(game.viewmodel.reloading).toBeNull();
  game.controls.sample = () => ({ mx: 0, mz: 0, buttons: BTN.RELOAD });
  game.frame(tick);
  expect(game.inputs).toHaveLength(1);
  expect(game.viewmodel.reloading).toBeCloseTo(0, 12);
  expect(game.viewmodel.reloadEmpty).toBe(false);
  game.controls.sample = () => ({ mx: 0, mz: 0, buttons: 0 });
  game.frame(1.5 * tick);
  expect(game.inputs).toHaveLength(1);
  expect(game.viewmodel.reloading).toBeCloseTo(.5 / total, 8);

  // Server has not consumed this press. Replaying the pending input must produce the same visual phase.
  game.snapshot(-1);
  game.frame(1.5 * tick);
  expect(game.viewmodel.reloading).toBeCloseTo(.5 / total, 8);
  game.frame(2.25 * tick);
  expect(game.viewmodel.reloading).toBeCloseTo(1.25 / total, 8);
  game.controls.weapon = 1;
  game.frame(3.25 * tick);
  expect(game.viewmodel.reloading).toBeNull();
});

it('clears a predicted empty reload on death, respawn and a live training loadout change', () => {
  const game = play(['longnight', 'lumen', 'blade']), tick = DT * 1000;
  game.player.ammo[4] = 0;
  game.snapshot();
  game.frame(tick);
  expect(game.viewmodel.reloading).toBeCloseTo(0, 12);
  expect(game.viewmodel.reloadEmpty).toBe(true);
  // The simulation can retain an old countdown on the dead player until respawn.
  game.player.reload = WEAPONS[4].reload - 8;
  game.player.alive = false;
  game.snapshot(); game.frame(tick + 1);
  expect(game.viewmodel.reloading).toBeNull();
  game.match.respawnNow('a');
  game.snapshot(); game.frame(tick + 2);
  expect(game.viewmodel.reloading).toBeNull();
  expect(game.viewmodel.reloadEmpty).toBe(false);
  game.player.reload = WEAPONS[4].reload / 2;
  game.player.ammo[4] = 1;
  game.snapshot(); game.frame(tick + 3);
  expect(game.viewmodel.reloading).toBeGreaterThanOrEqual(.5);
  expect(applyPracticeLoadout(game.match, 'a', { loadout: ['lumen', 'halo', 'blade'], utility: 'frag', skins: [] })).toBe(true);
  game.snapshot(); game.frame(tick + 4);
  expect(game.viewmodel.reloading).toBeNull();
  expect(game.viewmodel.reloadEmpty).toBe(false);
});
