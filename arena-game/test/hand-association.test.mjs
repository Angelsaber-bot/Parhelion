import { expect, it } from 'vitest';
import { HandAssociation, cameraLandmark, handRegion } from '../public/handAssociation.mjs';

const hand = x => Array.from({ length: 21 }, (_, i) => ({ x: x + i * .002, y: .5 }));
const label = (categoryName, score = .9) => [{categoryName, score}];

it('keeps the acquired hand when the detector swaps its order or handedness score', () => {
  const tracker = new HandAssociation();
  expect(tracker.select([hand(.2), hand(.7)], [label('Left'), label('Right')], 'Right', 0, 1)).toBe(1);
  expect(tracker.select([hand(.69), hand(.21)], [label('Left', .51), label('Right')], 'Right', 40, 1)).toBe(0);
  expect(tracker.select([hand(.2)], [label('Right')], 'Right', 80, 1)).toBe(-1);
  expect(tracker.select([hand(.67)], [label('Left')], 'Right', 125, 1)).toBe(-1);
  expect(tracker.select([hand(.67)], [label('Right')], 'Right', 160, 1)).toBe(0);
});

it('follows the moving palm through crossing hands even when labels become uncertain and ordering flips', () => {
  const tracker = new HandAssociation();
  const uncertain = [label('Left', .51), label('Left', .51)];
  expect(tracker.select([hand(.20), hand(.41)], [label('Right'), label('Left')], 'Right', 0, 1)).toBe(0);
  expect(tracker.select([hand(.365), hand(.245)], uncertain, 'Right', 40, 1)).toBe(1);
  expect(tracker.select([hand(.29), hand(.32)], uncertain, 'Right', 80, 1)).toBe(0);
  expect(tracker.select([hand(.275), hand(.335)], uncertain, 'Right', 120, 1)).toBe(1);
  expect(tracker.select([hand(.38), hand(.23)], uncertain, 'Right', 160, 1)).toBe(0);
  // Once the hand has left the frame, its old velocity must not steer a new acquisition.
  expect(tracker.select([], [], 'Right', 200, 1)).toBe(-1);
  expect(tracker.select([hand(.13), hand(.62)], [label('Right'), label('Left')], 'Right', 700, 1)).toBe(0);
  expect(tracker.select([hand(.12), hand(.17)], uncertain, 'Right', 740, 1)).toBe(0);
});

it('requests both hands after a cropped detector switches to the approaching hand', () => {
  const tracker = new HandAssociation();
  for (const [t, x] of [[0,.20],[40,.245],[80,.29]]) {
    expect(tracker.select([hand(x)], [label('Right')], 'Right', t, 1, t > 0)).toBe(0);
  }
  expect(tracker.select([hand(.275)], [label('Left', .52)], 'Right', 120, 1, true)).toBe(-1);
  expect(tracker.select([hand(.23),hand(.38)], [label('Left'),label('Right')], 'Right', 160, 1, false)).toBe(1);
});

it('requires a confirmed control hand at acquisition and rejects the other hand during occlusion', () => {
  const tracker = new HandAssociation();
  expect(tracker.select([hand(.3)], [label('Right')], 'Left', 0, 1)).toBe(-1);
  expect(tracker.select([hand(.3), hand(.52)], [label('Right'), label('Right')], 'Left', 50, 1)).toBe(-1);
  expect(tracker.select([hand(.52)], [label('Left')], 'Left', 100, 1)).toBe(0);
  expect(tracker.select([hand(.52)], [label('Right')], 'Left', 145, 1, true)).toBe(-1);
  expect(tracker.select([hand(.52)], [label('Right', .55)], 'Left', 170, 1)).toBe(-1);
  expect(tracker.select([hand(.52)], [label('Right')], 'Left', 450, 1)).toBe(-1);
  expect(tracker.select([hand(.52)], [label('Left')], 'Left', 500, 1)).toBe(0);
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

it('maintains exclusive dual tracks through order changes, rejects crossing ambiguity and keeps the surviving hand', async () => {
  const { DualHandAssociation } = await import('../public/handAssociation.mjs');
  const tracker = new DualHandAssociation();
  const select = (xs, names, t) => tracker.select(xs.map(hand), names.map(n => label(n, n ? .92 : .5)), t, 1);
  expect(select([.28,.68],['Left','Right'],0)).toEqual({Left:0,Right:1});
  expect(select([.62,.34],['Right','Left'],50)).toEqual({Left:1,Right:0});
  expect(select([.40,.56],['',''],100)).toEqual({Left:0,Right:1});
  expect(select([.47,.48],['Right','Left'],150)).toEqual({Left:-1,Right:-1});
  expect(select([.44,.52],['Right','Left'],200)).toEqual({Left:1,Right:0});
  expect(select([.39],['Right'],250)).toEqual({Left:-1,Right:0});
  expect(select([.58],['Right'],300)).toEqual({Left:-1,Right:-1});
});

it('recovers a nearby unconfirmed palm after one missing detection but refuses contrary identity', () => {
  const tracker = new HandAssociation();
  const pick = (hands,labels,t) => tracker.select(hands,labels,'Right',t,1);
  expect(pick([hand(.65)],[label('Right')],0)).toBe(0);
  expect(pick([],[],55)).toBe(-1);
  expect(pick([hand(.64)],[label('Left',.52)],112)).toBe(0);
  expect(pick([hand(.64)],[label('Left')],160)).toBe(-1);
  expect(pick([hand(.64)],[label('Right',.54)],200)).toBe(-1);
});
