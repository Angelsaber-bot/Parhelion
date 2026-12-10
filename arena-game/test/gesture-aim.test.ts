import { afterEach, expect, it, vi } from 'vitest';
import { GestureAim } from '../src/input/gestureAim.ts';
import { classifyPose, DEFAULT_FOUR_FINGERS, FourFingerCalibration, loadFourFingers, measureFourFingers, saveFourFingers } from '../src/input/gestureFourFingers.ts';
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
  expect(aim.sample(220)).toEqual(tracked);
  expect(aim.sample(220)).toEqual(tracked);
});

it('turns about 180 degrees for a 28%-width sweep at either cadence, direction or firing state', () => {
  for (const frames of [1, 4, 18, 45]) {
    for (const sign of [-1, 1]) {
      for (const pose of ['spread', 'joined'] as const) {
        const aim = new GestureAim();
        observe(aim, gestureHand('spread'), 0);
        observe(aim, gestureHand(pose), 20);
        let yaw = 0, pitch = 0;
        for (let i = 1; i <= frames; i++) {
          const progress = i / frames;
          const x = .5 + sign * .28 * progress, y = .5 + .07 * progress;
          const time = 20 + i * (frames === 4 ? 230 : 25);
          aim.update(gestureHand(pose, x, y), time, aspect, undefined, 400);
          const motion = aim.sample(time, 400);
          yaw += motion.yaw;
          pitch += motion.pitch;
          expect(motion.fireHeld).toBe(pose === 'joined');
        }
        expect(yaw * sign).toBeCloseTo(Math.PI, 2);
        expect(pitch).toBeCloseTo(-2.2 * (.07 - .0035), 10);
      }
    }
  }
});

it('retains fine control at the start, on reversal and when nudging in the same direction after resting', () => {
  const aim = new GestureAim();
  observe(aim, gestureHand('spread', .20), 0);
  expect(observe(aim, gestureHand('spread', .24), 50).yaw).toBeCloseTo(3 * (.04 - .0035), 10);
  let turn = 0;
  for (let i = 1; i <= 8; i++) turn += observe(aim, gestureHand('joined', .24 + i * .03), 50 + i * 50).yaw;
  expect(turn).toBeGreaterThan(3);
  const correction = observe(aim, gestureHand('joined', .445), 500);
  expect(correction.yaw).toBeCloseTo(-3 * (.035 - 2 * .0035), 10);
  expect(correction.fireHeld).toBe(true);

  observe(aim, gestureHand('spread', .72), 550);
  for (let time = 600; time <= 1000; time += 40) {
    expect(observe(aim, gestureHand('spread', .72), time)).toEqual(tracked);
  }
  expect(observe(aim, gestureHand('spread', .745), 1040).yaw).toBeCloseTo(3 * .025, 10);

  // A slow camera confirms the pause with two samples at the same position.
  observe(aim, gestureHand('spread', .91), 1090);
  expect(observe(aim, gestureHand('spread', .91), 1250)).toEqual(tracked);
  expect(observe(aim, gestureHand('spread', .91), 1370)).toEqual(tracked);
  expect(observe(aim, gestureHand('spread', .935), 1500).yaw).toBeCloseTo(3 * .025, 10);
});

it.each([145, 270])('preserves a wide swipe when a %i ms camera repeats each moving position once', interval => {
  for (const direction of [-1, 1]) {
    const aim = new GestureAim();
    let capture = 0, yaw = 0;
    function frame(x: number) {
      aim.update(gestureHand('spread', x), capture, aspect, undefined, 400);
      const result = aim.sample(capture, 400);
      capture += interval;
      return result.yaw;
    }
    frame(.5);
    for (let i = 1; i <= 10; i++) {
      const x = .5 + direction * i * .028;
      yaw += frame(x);
      expect(frame(x)).toBe(0);
    }
    expect(yaw * direction).toBeCloseTo(Math.PI, 2);
    // The next still frame confirms a real hold, so the following nudge uses fine gain.
    expect(frame(.5 + direction * .28)).toBe(0);
    expect(frame(.5 + direction * .30) * direction).toBeCloseTo(3 * .02, 10);
  }
});

it('retains sweep gain through alternating and random four-pixel jitter during a slow 60 Hz sweep', () => {
  for (const pattern of ['random', 'alternating'] as const) {
    for (const sign of [-1, 1]) {
      const aim = new GestureAim();
      const startX = .5, endX = startX + sign * .30;
      observe(aim, gestureHand('spread', startX), 0);
      let state = 147, yaw = 0;
      const noise = (frame: number) => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        const jitter = pattern === 'random' ? 2 * state / 2 ** 32 - 1 : frame % 2 ? 1 : -1;
        return jitter * 4 / 640;
      };
      for (let i = 1; i <= 96; i++) {
        const x = startX + sign * .30 * i / 96 + noise(i);
        yaw += observe(aim, gestureHand('joined', x), i * 1000 / 60).yaw;
      }
      yaw += observe(aim, gestureHand('joined', endX), 1620).yaw;
      expect(yaw * sign * 180 / Math.PI).toBeGreaterThan(190);
      expect(yaw * sign * 180 / Math.PI).toBeLessThan(208);

      // Stationary sensor noise must not keep an earlier accelerated sweep primed.
      let drift = 0;
      for (let i = 1; i <= 90; i++) drift += observe(aim, gestureHand('joined', endX + noise(i)), 1620 + i * 16).yaw;
      expect(Math.abs(drift)).toBeLessThan(.13);
      const nudge = observe(aim, gestureHand('joined', endX + sign * .015), 3100).yaw;
      expect(nudge * sign).toBeGreaterThan(0);
      expect(nudge * sign).toBeLessThan(.08);
    }
  }
});

it('cancels a tiny counter-motion on returning to the peak and accelerates a deliberate reverse sweep', () => {
  const aim = new GestureAim();
  observe(aim, gestureHand('spread', .34), 0);
  observe(aim, gestureHand('spread', .62), 50);
  const back = observe(aim, gestureHand('spread', .608), 75).yaw;
  expect(back).toBeCloseTo(-.015, 10);
  expect(observe(aim, gestureHand('spread', .62), 100).yaw).toBeCloseTo(-back, 10);
  expect(observe(aim, gestureHand('spread', .64), 125).yaw).toBeGreaterThan(.32);
  let reverse = 0;
  for (let i = 1; i <= 28; i++) reverse += observe(aim, gestureHand('joined', .64 - i * .01), 125 + i * 20).yaw;
  expect(reverse * 180 / Math.PI).toBeLessThan(-170);
});

it('recovers a long sweep from verified fresh open-palms across late model frames without using stale positions', () => {
  for (const direction of [-1, 1]) {
    const fast = new GestureAim(), slow = new GestureAim();
    let total = 0;
    for (let i = 0; i <= 4; i++) {
      const hand = gestureHand('spread', .5 + direction * i * .075);
      const expected = observe(fast, hand, i * 45);
      const capture = i * 650, receipt = capture + 110;
      if (i) {
        const previousReceipt = receipt - 650;
        expect(slow.sample(previousReceipt + 205, 200)).toEqual(idle);
        expect(slow.openPalm).toBe(false);
        slow.suspend(true); // A late right-hand open-palm observation supplies no coordinates.
        expect(slow.sample(receipt - 20, 200)).toEqual(idle);
      }
      slow.update(hand, receipt, aspect, undefined, 200, capture);
      const current = slow.sample(receipt, 200);
      expect(current).toMatchObject({ tracking: true, fireHeld: false, firePressed: false });
      expect(slow.openPalm).toBe(true);
      expect(current.yaw).toBeCloseTo(expected.yaw, 10);
      total += current.yaw;
    }
    expect(direction * total).toBeGreaterThan(Math.PI);
  }
});

it('starts a fresh stroke when suspension has no corroboration or the returning hand cannot be matched', () => {
  for (const scenario of ['silent', 'joined', 'previousJoined', 'far', 'changedScale', 'changedFacing', 'deformed', 'expired']) {
    const aim = new GestureAim();
    observe(aim, gestureHand('spread', .2), 0);
    observe(aim, gestureHand(scenario === 'previousJoined' ? 'joined' : 'spread', .5), 80);
    aim.suspend(false);
    if (scenario !== 'silent') aim.suspend(true);
    const capture = scenario === 'expired' ? 1200 : 650;
    const x = scenario === 'far' ? .80 : .58;
    const pose = gestureHand(scenario === 'joined' ? 'joined' : 'spread', x);
    if (scenario === 'changedScale') for (const p of pose) { p.x = x + .54 * (p.x - x); p.y = .5 + .54 * (p.y - .5); }
    if (scenario === 'changedFacing') for (const p of pose) p.x = 2 * x - p.x;
    if (scenario === 'deformed') {
      for (const i of [5, 6, 7, 8]) pose[i].x += .042;
      for (const i of [13, 14, 15, 16]) pose[i].x -= .042;
    }
    aim.update(pose, capture + 100, aspect, undefined, 200, capture);
    expect(aim.sample(capture + 100, 200)).toMatchObject({ yaw: 0, pitch: 0, fireHeld: false, firePressed: false });
  }
});

it('forgets the preceding large turn after clutching and re-arms without moving the view', () => {
  const aim = new GestureAim();
  observe(aim, gestureHand('spread', .22), 0);
  expect(observe(aim, gestureHand('joined', .52), 80).yaw).toBeGreaterThan(Math.PI);
  expect(observe(aim, gestureHand('sideThumb', .52), 120)).toEqual(idle);
  expect(observe(aim, gestureHand('joined', .2), 160)).toEqual(idle);
  expect(observe(aim, gestureHand('spread', .2), 200)).toEqual(tracked);
  expect(observe(aim, gestureHand('joined', .23), 240).yaw).toBeCloseTo(3 * (.03 - .0035), 10);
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
  for (const loss of [null, gestureHand('sideThumb', .23), gestureHand('two', .74), thumbPinch]) {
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
  const fist = gestureHand('sideThumb');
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

it('requires all three neighboring pairs to close and the thumb to stay separated', () => {
  const aim = new GestureAim();
  let t = 0;
  observe(aim, gestureHand('spread'), t);
  for (const joint of [5, 9, 13]) {
    const joined = gestureHand('joined');
    joined[4] = joint === 5 ? { ...joined[8] } : { ...joined[joint] };
    expect(observe(aim, joined, t += 30)).toEqual(tracked);
    expect(observe(aim, gestureHand('joined'), t += 30)).toEqual(shot);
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

it('separates all five poses and rejects partly folded or touching fingers across image scale', () => {
  const recognize = (pose: ReturnType<typeof gestureHand>, scale: number) => {
    const normalized = pose.map(p => ({x: .1 + p.x * scale, y: .2 + p.y * scale}));
    return classifyPose(measureFourFingers(normalized, aspect), DEFAULT_FOUR_FINGERS);
  };
  for (const scale of [.55, 1, 1.6]) {
    for (const [input, output] of [
      ['spread', 'open'], ['joined', 'joined'], ['fist', 'fist'], ['victory', 'victory'],
      ['thumbUp', 'thumbUp'], ['sideThumb', 'unknown'], ['two', 'unknown'],
    ] as const) expect(recognize(gestureHand(input), scale)).toBe(output);
    const partial = gestureHand('spread');
    partial.splice(13, 4, ...gestureHand('fist').slice(13, 17));
    expect(recognize(partial, scale)).toBe('unknown');
    const thumbIn = gestureHand('joined');
    thumbIn.splice(1, 4, ...gestureHand('fist').slice(1, 5));
    expect(recognize(thumbIn, scale)).toBe('unknown');
    const partialSpread = gestureHand('joined');
    partialSpread.splice(17, 4, ...gestureHand('spread').slice(17, 21));
    expect(recognize(partialSpread, scale)).toBe('unknown');
  }
});

it('recognizes both hands under combined roll, tilt, perspective and sub-millimeter joint noise', () => {
  const labels = { spread:'open', joined:'joined', fist:'fist', thumbUp:'thumbUp', indexUp:'indexUp',
    victory:'victory', sideThumb:'unknown', two:'unknown' } as const;
  for (const [pose,expected] of Object.entries(labels)) {
    for (const mirror of [-1,1]) for (const roll of [-1.3,.6,1.55]) for (const distance of [.48,.82]) {
      const world = gestureHand(pose as keyof typeof labels,0,0,1).map((p,i) => {
        const x = mirror*p.x, y = p.y;
        // Tilt the palm in depth, with a slight natural arch and landmark jitter.
        const a = .86*x+.50*.035*y, b = .91*y-.20*x, z = -.47*x+.36*y+.0008*Math.cos(i);
        return { x: a*Math.cos(roll)-b*Math.sin(roll)+.0003*Math.sin(i*5),
          y: a*Math.sin(roll)+b*Math.cos(roll), z };
      });
      const camera = world.map(p => ({x:.52+p.x/(distance+p.z), y:.47+aspect*p.y/(distance+p.z), z:p.z/distance}));
      for (const metric of [world,undefined]) {
        expect(classifyPose(measureFourFingers(camera,aspect,metric),DEFAULT_FOUR_FINGERS),
          [pose,mirror,roll,distance,!!metric].join(' ')).toBe(expected);
      }
    }
  }
});

it('rejects intermediate thumb positions even against a personally trained fist', async () => {
  const {matchPose,calibrationSample} = await import('../src/input/gestureFourFingers.ts');
  const fist = gestureHand('fist'), raised = gestureHand('thumbUp');
  const learned = {fist:[measureFourFingers(fist,aspect)!.signature]};
  for (const t of [.25,.35,.45,.55,.65,.75,.80]) {
    const points = fist.map((p,i) => ({x:p.x+t*(raised[i].x-p.x),y:p.y+t*(raised[i].y-p.y)}));
    const geometry = measureFourFingers(points,aspect)!;
    expect(matchPose(geometry,DEFAULT_FOUR_FINGERS,learned)).toBe('unknown');
    expect(calibrationSample(geometry,'fist',learned,DEFAULT_FOUR_FINGERS)).toBe(false);
  }
  const wrongLabel = {thumbUp:learned.fist};
  expect(calibrationSample(measureFourFingers(fist,aspect)!,'fist',wrongLabel,DEFAULT_FOUR_FINGERS)).toBe(false);
});
