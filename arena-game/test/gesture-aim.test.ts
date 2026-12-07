import { afterEach, expect, it, vi } from 'vitest';
import { GestureAim } from '../src/player/gestureAim.ts';
import { DEFAULT_FOUR_FINGERS, FourFingerCalibration, loadFourFingers, measureFourFingers, saveFourFingers } from '../src/player/gestureFourFingers.ts';
import { gestureHand } from './fixtures/gestureHand.ts';

const aspect = 4 / 3;
const idle = { yaw: 0, pitch: 0, tracking: false, fireHeld: false, firePressed: false };
const tracked = { ...idle, tracking: true };
const shot = { ...tracked, fireHeld: true, firePressed: true };
const observe = (aim: GestureAim, hand: ReturnType<typeof gestureHand> | null, time: number) => {
  aim.update(hand, time);
  return aim.sample(time);
};
afterEach(() => vi.unstubAllGlobals());

it('steers by relative palm movement in either part of the image and stays still at the edge', () => {
  const swipe = (x: number, y: number) => {
    const aim = new GestureAim();
    expect(observe(aim, gestureHand('spread', x, y), 0)).toEqual(tracked);
    expect(observe(aim, gestureHand('spread', x + .002, y - .002), 20)).toEqual(tracked);
    const end = gestureHand('spread', x - .06, y + .03);
    const turn = observe(aim, end, 40);
    for (let t = 70; t < 500; t += 30) {
      expect(aim.sample(t - 1)).toEqual(tracked);
      expect(observe(aim, end, t)).toEqual(tracked);
    }
    return turn;
  };
  const first = swipe(.81, .35), second = swipe(.14, .83);
  expect(first.yaw).toBeLessThan(0);
  expect(first.pitch).toBeLessThan(0);
  expect(first.yaw).toBeCloseTo(second.yaw, 12);
  expect(first.pitch).toBeCloseTo(second.pitch, 12);
});

it('keeps the same relative aim while joining, firing, and spreading the fingers', () => {
  const aim = new GestureAim(), openOnly = new GestureAim();
  expect(observe(aim, gestureHand('joined'), 0)).toEqual(idle);
  const steps = [
    ['spread', .50, .50], ['spread', .43, .55], ['joined', .39, .60],
    ['joined', .46, .54], ['joined', .46, .54], ['spread', .51, .50],
  ] as const;
  for (const [i, [pose, x, y]] of steps.entries()) {
    const time = (i + 1) * 30;
    const shot = observe(aim, gestureHand(pose, x, y), time);
    const open = observe(openOnly, gestureHand('spread', x, y), time);
    expect(shot.yaw).toBeCloseTo(open.yaw, 12);
    expect(shot.pitch).toBeCloseTo(open.pitch, 12);
    expect(shot.fireHeld).toBe(pose === 'joined');
    expect(shot.firePressed).toBe(i === 2);
    if (i === 2) { expect(shot.yaw).toBeLessThan(0); expect(shot.pitch).toBeLessThan(0); }
    if (i === 3) { expect(shot.yaw).toBeGreaterThan(0); expect(shot.pitch).toBeGreaterThan(0); }
    if (i === 4) { expect(shot.yaw).toBe(0); expect(shot.pitch).toBe(0); }
    expect(aim.sample(time + 1)).toMatchObject({ yaw: 0, pitch: 0, firePressed: false });
  }
  aim.update(gestureHand('joined', .51, .50), 200);
  aim.update(gestureHand('spread', .51, .50), 220);
  expect(aim.sample(220)).toEqual({ ...tracked, firePressed: true });
  expect(aim.sample(220)).toEqual(tracked);
});

it('rejects isolated landmark shifts and bounded jitter during a long stationary hold without drift', () => {
  const aim = new GestureAim();
  observe(aim, gestureHand('spread'), 0);
  for (let i = 1; i <= 160; i++) {
    const hand = gestureHand('spread', .5 + .0013 * Math.sin(i), .5 + .0011 * Math.cos(i));
    // The wrist and one MCP each jump by several detector pixels while the other three remain still.
    hand[0].x += .016 * Math.sin(i * .3);
    hand[0].y += .012 * Math.cos(i * .3);
    for (const joint of [5, 6, 7, 8]) hand[joint].x += .011 * Math.sin(i * .4);
    expect(observe(aim, hand, i * 35)).toEqual(tracked);
  }
  expect(observe(aim, gestureHand('spread'), 5650)).toEqual(tracked);
});

it('accumulates intentional micro-movements and follows a slow reversal without a continuing turn', () => {
  const aim = new GestureAim();
  observe(aim, gestureHand('spread'), 0);
  let outward = 0, inward = 0;
  for (let i = 1; i <= 20; i++) {
    outward += observe(aim, gestureHand('spread', .5 - i * .001), 30 * i).yaw;
  }
  for (let i = 1; i <= 20; i++) {
    inward += observe(aim, gestureHand('joined', .48 + i * .001), 600 + 30 * i).yaw;
  }
  expect(outward).toBeLessThan(-.045);
  expect(inward).toBeGreaterThan(.035);
  expect(observe(aim, gestureHand('joined'), 1240)).toMatchObject({ yaw: 0, pitch: 0, fireHeld: true });
});

it('stops aiming and firing on folded fingers or loss, and starts the next stroke at the new palm location', () => {
  const joined = gestureHand('joined');
  const thumbPinch = gestureHand('two');
  thumbPinch[4] = { ...thumbPinch[8] };
  for (const loss of [null, gestureHand('fist', .23), gestureHand('two', .74), thumbPinch]) {
    const aim = new GestureAim();
    observe(aim, gestureHand('spread'), 0);
    expect(observe(aim, joined, 30)).toEqual(shot);
    expect(observe(aim, loss, 60)).toEqual(idle);
    expect(observe(aim, gestureHand('joined', .77), 90)).toEqual(idle);
    expect(observe(aim, gestureHand('spread', .77), 120)).toEqual(tracked);
    expect(observe(aim, gestureHand('joined', .77), 150)).toEqual(shot);
  }
});

it('disarms on a stalled camera, malformed hand or abrupt reacquisition and drops a stale tap', () => {
  const invalid = gestureHand('joined');
  invalid[15].x = NaN;
  for (const scenario of ['stall', 'invalid', 'jump', 'reset']) {
    const aim = new GestureAim();
    aim.update(gestureHand('spread', .12), 0);
    aim.update(gestureHand('joined', .12), 30);
    if (scenario === 'stall') { expect(aim.sample(240)).toEqual(idle); aim.update(gestureHand('joined', .12), 40); }
    if (scenario === 'invalid') aim.update(invalid, 60);
    if (scenario === 'jump') aim.update(gestureHand('joined', .87), 60);
    if (scenario === 'reset') aim.reset();
    expect(aim.sample(250)).toEqual(idle);
    expect(observe(aim, gestureHand('joined', .87), 270)).toEqual(idle);
    expect(observe(aim, gestureHand('spread', .87), 300)).toEqual(tracked);
  }
});

it('pauses immediately when any one of the four fingers folds, including the pinky', () => {
  const fist = gestureHand('fist');
  for (const base of [5, 9, 13, 17]) {
    const aim = new GestureAim();
    observe(aim, gestureHand('spread'), 0);
    expect(observe(aim, gestureHand('joined'), 30)).toEqual(shot);
    const partial = gestureHand('joined');
    partial.splice(base, 4, ...fist.slice(base, base + 4));
    expect(observe(aim, partial, 60)).toEqual(idle);
    expect(observe(aim, gestureHand('joined'), 90)).toEqual(idle);
  }
});

it('requires all three neighboring pairs to close, regardless of thumb position', () => {
  const aim = new GestureAim();
  let t = 0;
  observe(aim, gestureHand('spread'), t);
  for (const joint of [5, 9, 13]) {
    const joined = gestureHand('joined');
    joined[4] = joint === 5 ? { ...joined[8] } : { ...joined[joint] };
    expect(observe(aim, joined, t += 30)).toEqual(shot);
    const oneGap = gestureHand('joined');
    for (let base = joint + 4; base <= 17; base += 4) {
      for (let j = 1; j <= 3; j++) oneGap[base + j].x += .045 * j / 3;
    }
    expect(observe(aim, oneGap, t += 30)).toEqual(tracked);
  }
});

it('keeps a hold within the dead band, releases above it and requires another deliberate close', () => {
  const aim = new GestureAim();
  const joined = gestureHand('joined'), spread = gestureHand('spread');
  const intermediate = joined.map((p, i) => ({ x: p.x + (spread[i].x - p.x) * .33, y: p.y }));
  const gap = measureFourFingers(intermediate, aspect)!.gap;
  expect(gap).toBeGreaterThan(DEFAULT_FOUR_FINGERS.close);
  expect(gap).toBeLessThan(DEFAULT_FOUR_FINGERS.release);
  observe(aim, spread, 0);
  expect(observe(aim, joined, 30)).toEqual(shot);
  expect(observe(aim, intermediate, 60)).toEqual({ ...tracked, fireHeld: true });
  expect(observe(aim, spread, 90)).toEqual(tracked);
  expect(observe(aim, intermediate, 120)).toEqual(tracked);
  expect(observe(aim, joined, 150)).toEqual(shot);
});

it('respects the metric depth gap of an out-of-plane finger despite overlap in the image', () => {
  const joined = gestureHand('joined');
  const world = joined.map(p => ({ x: p.x, y: p.y / aspect, z: 0 }));
  for (const [j, weight] of [0, .42, .73, 1].entries()) world[17 + j].z = .072 * weight;
  const aim = new GestureAim();
  observe(aim, gestureHand('spread'), 0);
  aim.update(joined, 30, aspect, world);
  expect(aim.sample(30)).toEqual(tracked);
  for (const p of world) p.z = 0;
  aim.update(joined, 60, aspect, world);
  expect(aim.sample(60)).toEqual(shot);
});

it('ignores differences in finger length across image rotation, mirror and scale, and falls back from collapsed world points', () => {
  const collapsed = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
  for (const [scale, angle, ratio, sign] of [[.55, -.7, 16 / 9, 1], [1.45, 1.4, .75, -1]]) {
    const rotated = (pose: 'joined' | 'spread') => gestureHand(pose, 0, 0, 1).map(({x, y}) => ({
      x: .6 + scale * sign * (x * Math.cos(angle) - y * Math.sin(angle)),
      y: .5 + scale * ratio * (y * Math.cos(angle) + x * Math.sin(angle)),
    }));
    const aim = new GestureAim();
    aim.update(rotated('spread'), 0, ratio, collapsed);
    aim.update(rotated('joined'), 40, ratio, collapsed);
    expect(aim.sample(40)).toEqual(shot);
  }
});

it('calibrates distinct, stable spread and joined four-finger poses while rejecting a fist or old two-finger pose', () => {
  const calibration = new FourFingerCalibration();
  const observePose = (pose: Parameters<typeof gestureHand>[0], start: number) => {
    let profile;
    for (let t = start; t <= start + 400; t += 50) profile = calibration.sample(measureFourFingers(gestureHand(pose), aspect), t);
    return profile;
  };
  calibration.start();
  observePose('two', 0);
  expect(calibration.phase).toBe('spread');
  observePose('spread', 450);
  expect(calibration.phase).toBe('joined');
  expect(observePose('fist', 900)).toBeUndefined();
  expect(observePose('spread', 1350)).toBeUndefined();
  expect(observePose('joined', 1800)?.release).toBeLessThan(measureFourFingers(gestureHand('spread'), aspect)!.gap);
  expect(calibration.phase).toBe('idle');
});

it('keeps four-finger calibration separate from the previous two-finger profile', () => {
  const storage = new Map([['arena-camera-finger-gun-v2', JSON.stringify({ close: .28, release: .56 })]]);
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k), setItem: (k: string, v: string) => storage.set(k,v) });
  expect(loadFourFingers()).toEqual(DEFAULT_FOUR_FINGERS);
  const profile = { close: .4, release: .53 };
  saveFourFingers(profile);
  expect(loadFourFingers()).toEqual(profile);
});
