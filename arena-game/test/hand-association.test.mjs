import { expect, it } from 'vitest';
import { HandAssociation, cameraLandmark, handRegion } from '../public/handAssociation.mjs';

const hand = x => Array.from({ length: 21 }, (_, i) => ({ x: x + i * .002, y: .5 }));
const label = (categoryName, score = .9) => [{categoryName, score}];

it('keeps the acquired hand when the detector swaps its order or handedness score', () => {
  const tracker = new HandAssociation();
  expect(tracker.select([hand(.2), hand(.7)], [label('Left'), label('Right')], 'Right', 0, 1)).toBe(1);
  expect(tracker.select([hand(.69), hand(.21)], [label('Left', .51), label('Right')], 'Right', 40, 1)).toBe(0);
  expect(tracker.select([hand(.2)], [label('Right')], 'Right', 80, 1)).toBe(-1);
  expect(tracker.select([hand(.67)], [label('Left')], 'Right', 125, 1)).toBe(0);
});

it('accepts one explicitly presented hand even if a virtual camera flips its label', () => {
  const tracker = new HandAssociation();
  expect(tracker.select([hand(.3)], [label('Right')], 'Left', 0, 1)).toBe(0);
  expect(tracker.select([], [], 'Left', 50, 1)).toBe(-1);
  expect(tracker.select([hand(.8)], [label('Right')], 'Left', 400, 1)).toBe(0);
});

it('acquires the central palm when every visible hand has the same unexpected label', () => {
  const tracker = new HandAssociation();
  expect(tracker.select([hand(.15), hand(.52)], [label('Right'), label('Right')], 'Left', 0, 1)).toBe(1);
});

it('maps cropped landmarks back into the camera frame and keeps a stable tracking region', () => {
  const points = [{ x: .4, y: .4 }, { x: .6, y: .6 }];
  const region = handRegion(points, undefined, 640, 480);
  expect(region).toMatchObject({ width: 256, height: 256 });
  expect(handRegion(points, region, 640, 480)).toBe(region);
  expect(cameraLandmark({x: .5, y: .5, z: .1}, region, 640, 480)).toMatchObject({x:.5,y:.5});
  expect(cameraLandmark({x: .5, y: .5, z: .1}, region, 640, 480).z).toBeCloseTo(.04);
  const edge = handRegion([{x:.99,y:.99}], region, 640, 480);
  expect(edge.x + edge.width).toBe(640);
  expect(edge.y + edge.height).toBe(480);
  expect(handRegion(null, edge, 640, 480)).toBeUndefined();
});
