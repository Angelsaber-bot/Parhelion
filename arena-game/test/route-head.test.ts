import { describe, expect, it } from 'vitest';
import { V5_FEATURES } from '../shared/ai/botObservation.ts';
import { bundledOpponent } from '../shared/ai/learnedOpponent.ts';
import { createNeuralPolicy, featureCount, parseNeuralPolicy } from '../shared/ai/neuralPolicy.ts';

const columns = featureCount(bundledOpponent);
const zeros = (width: number) => Array.from({ length: 3 }, () => Array(width).fill(0));
const routeHead = { out: { weight: zeros(bundledOpponent.width), bias: [.3, -.4, .8] },
  skip: { weight: zeros(columns) } };
const base = { ...bundledOpponent, routeHead: undefined };

describe('navigation readout', () => {
  it('only adjusts the learned navigation axes in a pre-contact observation', () => {
    const plain = createNeuralPolicy(base);
    const routed = createNeuralPolicy(parseNeuralPolicy({ ...base, routeHead })!);
    const observation = Array(columns).fill(0);
    observation[V5_FEATURES.indexOf('front.distance')] = .5;
    const current = plain.think(observation), changed = routed.think(observation);
    const adjustments = [.3, 0, -.4, .8];
    for (let axis = 0; axis < current.length; axis++)
      expect(changed[axis] - current[axis]).toBeCloseTo(adjustments[axis] ?? 0, 12);
    const cues = ['v4.0', 'memory.recency', 'shot.loudness', 'tracer.recency', 'hurt', 'frag.noticed'] as const;
    for (const cue of cues) {
      const frame = [...observation];
      frame[V5_FEATURES.indexOf(cue)] = 1;
      expect(routed.think(frame)).toEqual(plain.think(frame));
    }
  });

  it('reads the whole opening history in one frame and preserves native combat controls on transition', () => {
    const model = parseNeuralPolicy({ ...base, routeHead })!;
    const native = createNeuralPolicy(model), reversed = createNeuralPolicy(model);
    const routed = createNeuralPolicy(model);
    const worldPose = [18, 20, 21, 22];
    let changed = false;
    for (let tick = 0; tick < model.context + 4; tick++) {
      const obs = Array<number>(columns).fill(0);
      obs[V5_FEATURES.indexOf('front.distance')] = .7;
      obs[V5_FEATURES.indexOf('front.sin')] = .7;
      for (const index of worldPose) obs[index] = Math.sin(index + tick);
      if (tick % 3 === 2) obs[0] = 1;
      if (tick % 3 === 1) obs[V5_FEATURES.indexOf('memory.recency')] = .8;
      const rotated = obs.slice();
      for (const i of worldPose) rotated[i] = -rotated[i];
      const standard = native.think(obs), canonical = reversed.think(rotated);
      const useFrame = tick % 4 !== 0;
      const actual = routed.think(obs, useFrame);
      for (let axis = 0; axis < actual.length; axis++) {
        const navigation = useFrame && !obs[0] && [0, 2, 3].includes(axis);
        expect(actual[axis]).toBe(navigation ? canonical[axis] : standard[axis]);
        if (navigation && canonical[axis] !== standard[axis]) changed = true;
      }
    }
    expect(changed).toBe(true);
  });

  it('rejects malformed navigation weights and preserves compatible older policies', () => {
    expect(parseNeuralPolicy(base)?.routeHead).toBeUndefined();
    expect(parseNeuralPolicy({ ...base, routeHead: { ...routeHead, out: { ...routeHead.out, bias: [0] } } })).toBeUndefined();
    expect(parseNeuralPolicy({ ...base, routeHead: { ...routeHead, skip: { weight: zeros(columns - 1) } } })).toBeUndefined();
    expect(parseNeuralPolicy({ ...base, observe: { reacquired: 'yes' } })).toBeUndefined();
    expect(parseNeuralPolicy({ ...base, observe: { lanesPerLife: true } })).toBeUndefined();
  });
});
