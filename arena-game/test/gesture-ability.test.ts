import { expect, it } from 'vitest';
import { GestureAbility } from '../src/player/gestureAbility.ts';

function landmarks(foldedFingers: number, scale = .1, rotation = 0, aspect = 4 / 3) {
  const points = [
    [0, 0], [.32, .3], [.52, .5], [.7, .62], [.87, .66],
  ];
  for (const [index, x] of [.4, .12, -.16, -.44].entries()) {
    const base = index === 3 ? .77 : 1;
    const folded = index < foldedFingers;
    points.push([x, base], [x, base + .27], [x, base + (folded ? .21 : .46)], [x, base + (folded ? .08 : .67)]);
  }
  return points.map(([x, y]) => ({
    x: .6 + scale * (Math.cos(rotation) * x - Math.sin(rotation) * y),
    y: .5 + scale * aspect * (Math.sin(rotation) * x + Math.cos(rotation) * y),
  }));
}

const relaxed = landmarks(3), open = landmarks(0);
function frames(input: GestureAbility, points: typeof open | null, ...times: number[]) {
  return times.map(t => input.update(points, t));
}

it('requires a relaxed hand, casts once after a sustained open palm, and rearms only after relaxing', () => {
  const input = new GestureAbility();
  expect(frames(input, open, 0, 100, 200, 300, 400)).not.toContain(true);
  frames(input, relaxed, 450, 550);
  expect(frames(input, open, 600, 700, 800, 899, 900, 1000)).toEqual([false, false, false, false, true, false]);
  frames(input, relaxed, 1050); // One mistaken closed frame cannot rearm.
  expect(frames(input, open, 1100, 1250, 1400)).not.toContain(true);
  frames(input, relaxed, 1450, 1550);
  expect(frames(input, open, 1600, 1750, 1900)).toEqual([false, false, true]);
});

it('drops dwell and disarms on missing landmarks, stalled cameras, and controls reset', () => {
  for (const loss of ['missing', 'stall', 'reset', 'bad'] as const) {
    const input = new GestureAbility();
    frames(input, relaxed, 0, 100);
    frames(input, open, 150, 250, 350);
    if (loss === 'missing') input.update(null, 370);
    if (loss === 'bad') input.update([{ x: NaN, y: 0 }, ...open.slice(1)], 370);
    if (loss === 'reset') input.reset();
    const t = loss === 'stall' ? 550 : 400;
    expect(frames(input, open, t, t + 100, t + 200, t + 300, t + 400)).not.toContain(true);
  }
});

it('recognizes palm motion across camera aspect, rotation, scale, and delays a cast after a partial opening', () => {
  for (const [scale, angle, aspect] of [[.045, 1.1, 16 / 9], [.16, 2.8, .75]]) {
    const input = new GestureAbility();
    const hand = (folded: number, t: number) => input.update(landmarks(folded, scale, angle, aspect), t, aspect);
    hand(2, 0); hand(2, 100);
    hand(0, 150); hand(0, 250); hand(1, 350);
    expect([400, 500, 600, 700].map(t => hand(0, t))).toEqual([false, false, false, true]);
  }
});
