import { expect, it } from 'vitest';
import { getMap } from '../shared/maps/arenaMap.ts';
import { Match, type PlayerSnap } from '../shared/match.ts';
import { SnapshotInterpolation } from '../src/network/snapshotInterpolation.ts';

it('samples remote motion on the delayed clock, snaps teleports and starts a fresh history each round', () => {
  const match = new Match(getMap('aster'), '1v1');
  match.addPlayer('local', { name: 'Local', team: 'A', char: 0, skins: [], bot: false });
  match.addPlayer('remote', { name: 'Remote', team: 'B', char: 1, skins: [], bot: false });
  const remote = match.player('remote')!;
  match.tick = 100;
  remote.x = 0;
  remote.yaw = Math.PI - .1;
  const before = match.snapshot();
  const timeline = new SnapshotInterpolation();
  timeline.push(before, 0);
  match.tick = 110;
  remote.x = 2;
  remote.yaw = -Math.PI + .1;
  const after = match.snapshot();
  timeline.push(after, 100);
  timeline.advance(10 / 60, 100);
  expect(timeline.renderTick).toBeCloseTo(104);
  const [pose] = timeline.sample('local');
  expect(timeline.sample('local')).toHaveLength(1);
  expect(pose.snap.id).toBe('remote');
  expect(pose.pos[0]).toBeCloseTo(.8);
  expect(pose.yaw).toBeCloseTo(Math.PI - .02, 3);

  match.tick = 120;
  remote.x = 40;
  timeline.push(match.snapshot(), 200);
  timeline.advance(10 / 60, 200);
  expect(timeline.sample('local')[0].pos[0]).toBe(40);
  const gap = timeline.arrivalGapMs;
  timeline.resetRound();
  expect(timeline.sample('local')).toEqual([]);
  expect(timeline.renderTick).toBe(0);
  expect(timeline.ageSeconds(300)).toBeCloseTo(.1);
  expect(timeline.arrivalGapMs).toBe(gap);
});

function remoteSnapshot(tick: number, changes: Partial<PlayerSnap> = {}) {
  const match = new Match(getMap('aster'), '1v1');
  match.addPlayer('remote', { name: 'Remote', team: 'B', char: 1, skins: [], bot: false });
  match.tick = tick;
  Object.assign(match.player('remote')!, { x: tick / 10, y: 0, z: 0, alive: true, lifeId: 1 }, changes);
  return match.snapshot();
}

it('reports the tick actually shown before the buffer fills, through a stalled connection, and on recovery', () => {
  const timeline = new SnapshotInterpolation();
  timeline.push(remoteSnapshot(100), 0);
  expect(timeline.renderTick).toBe(100);
  timeline.push(remoteSnapshot(103), 50);
  for (let frame = 1; frame <= 60; frame++) timeline.advance(1 / 60, frame * 1000 / 60 + 50);
  expect(timeline.renderTick).toBe(103);
  expect(timeline.sample('local')[0].pos[0]).toBeCloseTo(10.3);
  timeline.push(remoteSnapshot(166), 1100);
  expect(timeline.displayedTick).toBe(103);
  timeline.advance(1 / 60, 1117);
  expect(timeline.renderTick).toBeGreaterThanOrEqual(160);
  expect(timeline.renderTick).toBeLessThanOrEqual(166);
  timeline.sample('local');
  expect(timeline.displayedTick).toBe(timeline.renderTick);
});

it('delays stance and weapon, applies authority immediately and never slides back into the previous life', () => {
  const timeline = new SnapshotInterpolation();
  timeline.push(remoteSnapshot(100, { weapon: 0, crouched: false }), 0);
  timeline.push(remoteSnapshot(110, { weapon: 2, crouched: true, hp: 40, revealedUntil: 130 }), 100);
  timeline.advance(10 / 60, 100); // tick 104
  expect(timeline.sample('local')[0].snap).toMatchObject({ weapon: 0, crouched: false, hp: 40, revealedUntil: 130 });
  timeline.push(remoteSnapshot(113, { alive: false, hp: 0 }), 150);
  expect(timeline.sample('local')[0].snap).toMatchObject({ alive: false, hp: 0, revealedUntil: 0 });
  timeline.push(remoteSnapshot(120, { x: 12, lifeId: 2, weapon: 1 }), 200);
  timeline.advance(10 / 60, 200); // tick 114; two spawn points are less than a metre apart
  expect(timeline.sample('local')[0]).toMatchObject({ pos: [12, 0, 0], snap: { lifeId: 2, alive: true, weapon: 1 } });
  timeline.push(remoteSnapshot(123, { x: 13, lifeId: 2 }), 250);
  expect(timeline.sample('local')[0].pos).toEqual([12, 0, 0]);
  timeline.advance(10 / 60, 400);
  expect(timeline.sample('local')[0].pos).toEqual([13, 0, 0]);
});

it('corrects the same packet timing offset at the same rate on low and high refresh displays', () => {
  const simulate = (hz: number) => {
    const timeline = new SnapshotInterpolation();
    timeline.push(remoteSnapshot(100), 0);
    // Ten ticks arrive after 100 ms (six ticks of wall time), leaving a four-tick offset.
    for (let i = 1; i <= hz / 10; i++) timeline.advance(1 / hz, 1000 * i / hz);
    timeline.push(remoteSnapshot(110), 100);
    for (let i = 1; i <= hz / 10; i++) timeline.advance(1 / hz, 100 + 1000 * i / hz);
    return timeline.renderTick;
  };
  expect(simulate(30)).toBeCloseTo(simulate(120), 5);
});

it('hides a confirmed death immediately, ignores an older living pose, and displays a new life', () => {
  const timeline = new SnapshotInterpolation();
  timeline.push(remoteSnapshot(100), 0);
  timeline.confirmDeath('remote', 1, 104);
  expect(timeline.sample('local')[0].snap).toMatchObject({ lifeId: 1, alive: false, hp: 0 });
  timeline.push(remoteSnapshot(102), 30);
  expect(timeline.sample('local')[0].snap.alive).toBe(false);
  timeline.push(remoteSnapshot(105, { lifeId: 2, alive: true, hp: 200 }), 80);
  expect(timeline.sample('local')[0].snap).toMatchObject({ lifeId: 2, alive: true, hp: 200 });
});
