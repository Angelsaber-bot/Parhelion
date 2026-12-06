import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_FINGER_GUN, FingerGunCalibration, loadFingerGun, measureFingerGun, saveFingerGun } from '../src/player/gestureFingerGun.ts';
import { GestureAim } from '../src/player/gestureAim.ts';

// Camera-space landmarks with a 0.1-wide palm. Gap is measured in palm widths.
function hand(x = .5, y = .5, gap = .65, extended = [true, true, false, false], aspect = 4 / 3) {
  const points = Array.from({ length: 21 }, () => ({ x, y }));
  points[0] = { x, y: y + .05 * aspect };
  points[4] = { x: x - .07, y };
  for (const [i, offset] of [-.05, -.02, .015, .05].entries()) {
    const base = 5 + 4 * i;
    const tipX = i === 0 ? -.035 - gap * .05 : i === 1 ? -.035 + gap * .05 : offset;
    for (const [j, fraction] of [0, .42, .73, 1].entries()) {
      const rise = extended[i] ? .09 * fraction : [0, .032, .024, .006][j];
      points[base + j] = { x: x + offset + fraction * (tipX - offset), y: y - (.01 + rise) * aspect };
    }
  }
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

  it('holds through small separation jitter, releases on a shallow V and fires again when joined', () => {
    const aim = new GestureAim();
    const observe = (gap: number, time: number) => {
      aim.update(hand(.5, .5, gap), time);
      return aim.sample(time);
    };
    observe(.65, 0);
    expect(observe(.29, 30)).toMatchObject({ fireHeld: true, firePressed: true });
    for (const [gap, time] of [[.39, 60], [.36, 90], [.42, 120]]) {
      expect(observe(gap, time)).toMatchObject({ fireHeld: true, firePressed: false });
    }
    expect(observe(.455, 150)).toMatchObject({ fireHeld: false, firePressed: false });
    expect(observe(.40, 180)).toMatchObject({ fireHeld: false, firePressed: false });
    expect(observe(.28, 210)).toMatchObject({ fireHeld: true, firePressed: true });
  });

  it('turns only while moving, even when the hand stays in a corner for many frames', () => {
    const aim = new GestureAim();
    aim.update(hand(), 0);
    const corner = hand(.16, .18);
    aim.update(corner, 30);
    const turn = aim.sample(30);
    expect(turn.yaw).toBeLessThan(0);
    expect(turn.pitch).toBeGreaterThan(0);
    for (let time = 60; time <= 600; time += 30) {
      expect(aim.sample(time - 1)).toEqual({ ...idle, tracking: true });
      aim.update(corner, time);
      expect(aim.sample(time)).toEqual({ ...idle, tracking: true });
    }
  });

  it('gives the same turn for the same displacement anywhere in the camera frame', () => {
    const swipe = (x: number, y: number) => {
      const aim = new GestureAim();
      aim.update(hand(x, y), 0);
      expect(aim.sample(0)).toEqual({ ...idle, tracking: true });
      aim.update(hand(x + .06, y - .03), 40);
      return aim.sample(40);
    };
    const first = swipe(.1, .82), second = swipe(.85, .19);
    expect(first.yaw).toBeGreaterThan(0);
    expect(first.pitch).toBeGreaterThan(0);
    expect(first.yaw).toBeCloseTo(second.yaw, 12);
    expect(first.pitch).toBeCloseTo(second.pitch, 12);
  });

  it('starts a new stroke after an abrupt tracking jump and requires a deliberate firing pose', () => {
    const aim = new GestureAim();
    aim.update(hand(.12, .4), 0);
    aim.update(hand(.87, .4, .16), 30);
    expect(aim.sample(30)).toEqual({ ...idle, tracking: true });
    aim.update(hand(.85, .4, .16), 60);
    const next = aim.sample(60);
    expect(next.yaw).toBeLessThan(0);
    expect(next.fireHeld).toBe(false);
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

it('requires the two extended fingers and both curled outer fingers, regardless of thumb position', () => {
  const aim = new GestureAim();
  const nonFiringHands = [
    hand(.5, .5, .18, [true, false, false, false]), // single pointer
    hand(.5, .5, .18, [false, false, false, false]), // fist
    hand(.5, .5, .18, [true, true, true, false]),
    hand(.5, .5, .18, [true, true, false, true]),
    hand(.5, .5, .18, [true, true, true, true]), // even with all fingertips close
    hand(.5, .5, .8), // V sign
  ];
  const thumbPinch = hand(.5, .5, .8, [true, true, true, true]);
  thumbPinch[4] = { ...thumbPinch[8] };
  nonFiringHands.push(thumbPinch);
  let t = 0;
  for (const pose of nonFiringHands) {
    aim.update(pose, t += 30);
    expect(aim.sample(t)).toMatchObject({ fireHeld: false, firePressed: false });
    const gun = hand(.5, .5, .23);
    gun[4] = t % 60 ? { ...gun[9] } : { ...gun[0], x: .38 };
    aim.update(gun, t += 30);
    expect(aim.sample(t)).toMatchObject({ fireHeld: true, firePressed: true });
  }
});

it('uses world landmarks to reject fingers separated in depth, even when the tips overlap on screen', () => {
  const aim = new GestureAim();
  const projected = hand(.5, .5, .04);
  const world = projected.map(p => ({ ...p, z: 0 }));
  for (const [joint, z] of [[10, .025], [11, .046], [12, .065]]) world[joint].z = z;
  aim.update(projected, 0, 1, world);
  aim.update(projected, 50, 1, world);
  expect(aim.sample(50).fireHeld).toBe(false);
  for (const joint of [10, 11, 12]) world[joint].z = .002 * (joint - 9);
  aim.update(projected, 100, 1, world);
  expect(aim.sample(100)).toMatchObject({ firePressed: true, fireHeld: true });
});

it('recognizes unequal finger lengths while keeping sideways separation and crossed fingers distinct', () => {
  const joined = hand(.5, .5, .33);
  // The middle fingertip extends 0.23 palm widths past the index fingertip.
  for (const [i, extra] of [[10, .009], [11, .016], [12, .023]]) joined[i].y -= extra * 4 / 3;
  const aim = new GestureAim();
  aim.update(hand(), 0);
  aim.update(joined, 30);
  expect(aim.sample(30).firePressed).toBe(true);
  aim.update(hand(.5, .5, -.20), 60);
  expect(aim.sample(60).fireHeld).toBe(false);
  aim.update(hand(.5, .5, .45), 90);
  expect(aim.sample(90).firePressed).toBe(false);
  aim.update(joined, 120);
  expect(aim.sample(120).firePressed).toBe(true);
});

it('uses metric depth to reject converging and nearly overlapped fingers in either hand orientation', () => {
  const overlap = hand(.5, .5, -.04);
  // The fingertips have only just passed each other; an image alone can look like joined fingers.
  for (const sign of [-1, 1]) {
    const world = overlap.map(p => ({ x: sign * (p.x - .5), y: (p.y - .5) / (4 / 3), z: 0 }));
    expect(measureFingerGun(overlap, 4/3, world)?.fingersReady).toBe(false);
  }
  expect(measureFingerGun(overlap, 4/3)?.fingersReady).toBe(true);
});

it('supports rotated hands at different sizes and aspect ratios and falls back from a collapsed world skeleton', () => {
  const collapsed = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
  for (const [aspect, scale, angle] of [[16 / 9, .55, -.7], [.75, 1.45, 1.4]]) {
    const rotated = (gap: number) => hand(0, 0, gap, undefined, 1).map(({x,y}) => ({
      x: .6 + scale * (x * Math.cos(angle) - y * Math.sin(angle)),
      y: .5 + aspect * scale * (y * Math.cos(angle) + x * Math.sin(angle)),
    }));
    const aim = new GestureAim();
    aim.update(rotated(.75), 0, aspect, collapsed);
    aim.update(rotated(.24), 40, aspect, collapsed);
    expect(aim.sample(40)).toMatchObject({ firePressed: true, fireHeld: true });
  }
});

it('disarms when a finger skeleton collapses and requires a clear release before firing again', () => {
  const aim = new GestureAim();
  const gun = hand(.5, .5, .2);
  aim.update(hand(), 0);
  aim.update(gun, 30);
  const collapsed = gun.map(p => ({...p}));
  collapsed[14] = collapsed[13];
  aim.update(collapsed, 60);
  expect(aim.sample(60)).toMatchObject({ fireHeld: false, firePressed: false });
  aim.update(gun, 90);
  expect(aim.sample(90).fireHeld).toBe(false);
});

it('calibrates only stable spread and joined two-finger poses', () => {
  const calibration = new FingerGunCalibration();
  const read = (gap: number, t: number) => calibration.sample(measureFingerGun(hand(.5, .5, gap), 4/3), t);
  calibration.start();
  for (let t = 0; t <= 400; t += 50) calibration.sample({ fingersReady: false, gap: .85 }, t);
  expect(calibration.phase).toBe('spread');
  for (let t = 450; t <= 850; t += 50) read(.85, t);
  expect(calibration.phase).toBe('joined');
  for (let t = 900; t <= 1050; t += 50) read(.19, t);
  calibration.sample(undefined, 1100);
  expect(read(.19, 1300)).toBeUndefined();
  let profile;
  for (let t = 1350; t <= 1700; t += 50) profile = read(.19, t);
  expect(profile?.close).toBeCloseTo(.3352);
  expect(profile?.release).toBeCloseTo(.5332);
  expect(calibration.phase).toBe('idle');
});

it('calibrates a shallow V only when the joined pose gives a distinct smaller gap', () => {
  const calibration = new FingerGunCalibration();
  calibration.start();
  const observe = (gap: number, start: number) => {
    let profile;
    for (let t = start; t <= start + 400; t += 50) {
      profile = calibration.sample({ fingersReady: true, gap }, t);
    }
    return profile;
  };
  observe(.455, 0);
  expect(calibration.phase).toBe('joined');
  expect(observe(.39, 450)).toBeUndefined();
  expect(calibration.phase).toBe('joined');
  const profile = observe(.277, 900)!;
  expect(profile.close).toBeGreaterThan(.277);
  expect(profile.release).toBeGreaterThan(profile.close);
  expect(profile.release).toBeLessThan(.455);
  expect(calibration.phase).toBe('idle');
});

it('stores the two-finger calibration independently of earlier thumb-pinch calibration', () => {
  const storage = new Map([['arena-camera-pinch-v1', JSON.stringify({ close: .28, release: .56 })]]);
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k), setItem: (k: string,v: string) => storage.set(k,v) });
  try {
    expect(loadFingerGun()).toEqual(DEFAULT_FINGER_GUN);
    // A user's adjacent fingers can measure wider than the default.
    const profile = { close: .46, release: .62 };
    saveFingerGun(profile);
    expect(loadFingerGun()).toEqual(profile);
  } finally { vi.unstubAllGlobals(); }
});
