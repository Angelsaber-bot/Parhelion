import { it, expect } from 'vitest';
import { assessPose, measureFourFingers, DEFAULT_FOUR_FINGERS, setTolerance } from '../src/input/gestureFourFingers.ts';
import { naturalGestures } from './fixtures/naturalGestures.ts';
import { gestureHand } from './fixtures/gestureHand.ts';

it('recognizes natural variants while rejecting degenerate projections', () => {
  let recognized = 0;
  for (const {points,label} of naturalGestures()) {
    const geometry = measureFourFingers(points,4/3);
    const result = assessPose(geometry,DEFAULT_FOUR_FINGERS);
    expect(result.pose).toBe(geometry ? label : 'unknown');
    if (result.pose === label) recognized++;
  }
  expect(recognized).toBeGreaterThanOrEqual(30);
});

it('applies tolerance and hysteresis to score boundaries while rejecting close competitors', () => {
  const hand = measureFourFingers(gestureHand('fist'),4/3)!;
  try {
    hand.scores.fist = .63;
    expect(assessPose(hand,DEFAULT_FOUR_FINGERS).pose).toBe('unknown');
    expect(assessPose(hand,DEFAULT_FOUR_FINGERS,{},false,'fist').pose).toBe('fist');
    setTolerance('relaxed');
    expect(assessPose(hand,DEFAULT_FOUR_FINGERS).pose).toBe('fist');
    hand.scores.thumbUp = .59;
    expect(assessPose(hand,DEFAULT_FOUR_FINGERS).pose).toBe('unknown');
    setTolerance('strict');
    hand.scores.thumbUp = 0;
    expect(assessPose(hand,DEFAULT_FOUR_FINGERS,{},false,'fist').pose).toBe('unknown');
  } finally { setTolerance('balanced'); }
});
