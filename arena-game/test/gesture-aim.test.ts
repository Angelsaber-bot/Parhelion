import { describe, expect, it } from 'vitest';
import { PinchCalibration } from '../src/player/gesturePinch.ts';
import { GestureAim } from '../src/player/gestureAim.ts';

function hand(x = .5, y = .5, pinch = .65) {
  const points = Array.from({ length: 21 }, () => ({ x, y }));
  points[0] = { x, y: y + .04 };
  points[5] = { x: x - .05, y: y - .01 };
  points[9] = { x: x - .015, y: y - .01 };
  points[13] = { x: x + .015, y: y - .01 };
  points[17] = { x: x + .05, y: y - .01 };
  points[4] = { x: x - .05, y: y - .1 };
  points[8] = { x: x - .05 + pinch * .1, y: y - .1 };
  return points;
}

const idle = { yaw: 0, pitch: 0, tracking: false, fireHeld: false, firePressed: false };

describe('camera combat aim', () => {
  it('uses mirrored horizontal movement, camera-down pitch and filters tracking jitter', () => {
    const aim = new GestureAim();
    aim.update(hand(), 0);
    expect(aim.sample(0)).toEqual({ ...idle, tracking: true });
    aim.update(hand(.502, .498), 30);
    expect(aim.sample(30)).toEqual({ ...idle, tracking: true });
    aim.update(hand(.44, .54), 60);
    const moved = aim.sample(60);
    expect(moved.yaw).toBeLessThan(0);
    expect(moved.pitch).toBeLessThan(0);
    expect(aim.sample(61)).toEqual({ ...idle, tracking: true });
  });

  it('keeps tapping, holding, and releasing independent of the aim point', () => {
    const aim = new GestureAim();
    aim.update(hand(), 0);
    aim.update(hand(.5, .5, .14), 30);
    expect(aim.sample(30)).toEqual({ ...idle, tracking: true, fireHeld: true, firePressed: true });
    aim.update(hand(.5, .5, .37), 60);
    expect(aim.sample(60)).toEqual({ ...idle, tracking: true, fireHeld: true });
    aim.update(hand(), 90);
    expect(aim.sample(90)).toEqual({ ...idle, tracking: true });
    aim.update(hand(.5, .5, .16), 120);
    aim.update(hand(), 150);
    expect(aim.sample(150)).toEqual({ ...idle, tracking: true, firePressed: true });
    expect(aim.sample(150).firePressed).toBe(false);
  });

  it('turns continuously at the edge and stops when the hand returns', () => {
    const aim = new GestureAim();
    aim.update(hand(), 0);
    aim.update(hand(.16, .5), 30);
    expect(aim.sample(30).yaw).toBeLessThan(0);
    expect(aim.sample(50).yaw).toBeCloseTo(-2.8 * .020);
    expect(aim.sample(70).yaw).toBeCloseTo(-2.8 * .020);
    aim.update(hand(), 90);
    aim.sample(90);
    expect(aim.sample(110).yaw).toBe(0);
  });

  it('stops on loss and silently recenters until the player first opens their hand', () => {
    const aim = new GestureAim();
    aim.update(hand(), 0);
    aim.update(hand(.1, .5, .12), 30);
    aim.update(null, 60);
    expect(aim.sample(65)).toEqual(idle);
    aim.update(hand(.81, .24, .12), 90);
    expect(aim.sample(100)).toEqual({ ...idle, tracking: true });
    aim.update(hand(.81, .24), 125);
    aim.update(hand(.81, .24, .12), 160);
    expect(aim.sample(160)).toEqual({ ...idle, tracking: true, fireHeld: true, firePressed: true });
  });

  it('expires a frozen video and discards late frames and invalid landmark sets', () => {
    const aim = new GestureAim();
    aim.update(hand(), 0);
    aim.update(hand(.12, .5, .12), 30);
    expect(aim.sample(240)).toEqual(idle);
    aim.update(hand(.12, .5, .12), 40);
    expect(aim.sample(250)).toEqual(idle);
    aim.update(hand(), 271);
    aim.update(hand(.1, .5, .1), 300);
    const invalid = hand();
    invalid[4].x = NaN;
    aim.update(invalid, 330);
    expect(aim.sample(330)).toEqual(idle);
    aim.update(hand(), 331);
    aim.reset();
    expect(aim.sample(332)).toEqual(idle);
  });
});

it('distinguishes overlapping fingertips from contact using measured 3D landmarks', () => {
  const aim = new GestureAim();
  const projected = hand(.5, .5, .04);
  const world = projected.map(p => ({ ...p, z: 0 }));
  world[8].z = .065;
  aim.update(projected, 0, 1, world);
  aim.update(projected, 50, 1, world);
  expect(aim.sample(50).fireHeld).toBe(false);
  world[8].z = .009;
  aim.update(projected, 100, 1, world);
  expect(aim.sample(100)).toMatchObject({ firePressed: true, fireHeld: true });
});


it('learns separate pinch and release thresholds only from two stable, consecutive poses', () => {
  const calibration = new PinchCalibration();
  calibration.start();
  for (let t = 0; t <= 400; t += 50) calibration.sample(.85, t);
  expect(calibration.phase).toBe('pinch');
  for (const t of [450,500,550]) calibration.sample(.19,t);
  calibration.sample(NaN,600);
  expect(calibration.sample(.19,800)).toBeUndefined();
  let profile;
  for (let t = 850; t <= 1200; t += 50) profile = calibration.sample(.19,t);
  expect(profile?.close).toBeCloseTo(.3352);
  expect(profile?.release).toBeCloseTo(.5332);
  expect(calibration.phase).toBe('idle');
});
