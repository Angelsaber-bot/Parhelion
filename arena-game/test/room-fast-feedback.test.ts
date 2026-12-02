import { expect, it, vi } from 'vitest';
import { RoomCore } from '../shared/room.ts';
import { RULES_VERSION, type RoomFeedback } from '../shared/protocol.ts';
import { BTN } from '../shared/sim.ts';

const seat = { rulesVersion: RULES_VERSION, char: 0, skins: [] };
const input = (seq: number, buttons = 0) => ({ seq, mx: 0, mz: 0, yaw: Math.PI, pitch: 0, buttons, weapon: 0, view: 0 });

it('opts in per seat, accepts integer room echoes, and only confirms inputs the server applied', () => {
  const room = new RoomCore({ layout: '1v1' });
  expect(room.join('old', seat)).not.toHaveProperty('fastFeedback');
  expect(room.join('fast', { ...seat, fastFeedback: true })).toMatchObject({ fastFeedback: true, inputQueueDepth: true });
  expect(room.acceptsPing('old', 7)).toBe(false);
  expect(room.acceptsPing('fast', 7)).toBe(true);
  for (const token of [3.5, {}, '7', Infinity]) expect(room.acceptsPing('fast', token)).toBe(false);
  const send = vi.fn();
  room.input('old', [input(1)]);
  room.input('fast', [input(1), input(2), input(3)]);
  room.match.phase = 'countdown'; room.match.phaseT = 1;
  expect(send).not.toHaveBeenCalled();
  room.step(send);
  // Round reset advances the state watermark to 3 to discard queued commands. Only command 1 ran.
  expect(room.match.player('fast')!.lastSeq).toBe(3);
  expect(send.mock.calls).toEqual([['fast', { seq: 1, tick: 1 }]]);
  room.step(send);
  expect(send).toHaveBeenCalledTimes(1);
  room.leave('fast');
  expect(room.acceptsPing('fast', 7)).toBe(false);
});

it('reports post-step queue depth alongside the applied sequence and omits an empty queue', () => {
  const room = new RoomCore({ layout: '1v1' });
  room.join('fast', { ...seat, fastFeedback: true });
  room.input('fast', [input(1), input(2), input(3)]);
  const send = vi.fn();
  room.step(send); room.step(send); room.step(send);
  expect(send.mock.calls).toEqual([
    ['fast', { seq: 1, tick: 1, queuedInputs: 2 }],
    ['fast', { seq: 2, tick: 2, queuedInputs: 1 }],
    ['fast', { seq: 3, tick: 3 }],
  ]);
});

it.each([[1, false], [3, false], [1, true], [3, true]] as const)('applies inputs and delivers one early hit path on tick %i with rich damage %s', (fireTick, richDamage) => {
  const room = new RoomCore({ layout: '1v1', map: 'aster' });
  room.join('shooter', { ...seat, team: 'A', fastFeedback: true, immediateDamage: richDamage, loadout: ['longnight', 'lumen', 'blade'] });
  room.join('victim', { ...seat, team: 'B', fastFeedback: true });
  const match = room.match;
  match.phase = 'live'; match.phaseT = 10000;
  Object.assign(match.player('shooter')!, { x: 0, y: 0, z: 20 });
  Object.assign(match.player('victim')!, { x: 0, y: 0, z: 26 });
  match.slots.get('victim')!.spawnProtectedUntilTick = 0;
  const messages: [string, RoomFeedback][] = [];
  const send = (id: string, receipt: RoomFeedback) => messages.push([id, receipt]);
  const damage = vi.fn();
  while (match.tick < fireTick - 1) room.step(send, damage);
  room.input('shooter', [input(1, BTN.FIRE)]);
  let snapshot = room.step(send, damage);
  expect(messages).toHaveLength(1);
  const [recipient, receipt] = messages[0];
  expect(recipient).toBe('shooter');
  expect(receipt).toMatchObject({ tick: fireTick, seq: 1 });
  if (richDamage) {
    expect(receipt.events).toBeUndefined();
    // Snapshot ticks already publish authoritative damage in the same simulation turn.
    expect(damage).toHaveBeenCalledTimes(fireTick === 3 ? 0 : 1);
  } else {
    expect(damage).not.toHaveBeenCalled();
    expect(receipt.events).toHaveLength(1);
  }
  while (!snapshot) snapshot = room.step(send, damage);
  const hits = snapshot.events.filter(event => event.t === 'hit');
  expect(hits).toMatchObject([{ shooter: 'shooter', victim: 'victim', eventTick: fireTick, eventId: expect.any(Number) }]);
  if (!richDamage) expect(receipt.events).toEqual(hits);
  if (richDamage && fireTick !== 3) expect(damage.mock.calls[0][0].filter((event: { t: string }) => event.t === 'hit')).toEqual(hits);
  expect(messages).toHaveLength(1);
});

it('delivers delayed damage on a tick without another input from its owner', () => {
  const room = new RoomCore({ layout: '1v1' });
  room.join('owner', { ...seat, team: 'A', fastFeedback: true });
  room.join('target', { ...seat, team: 'B' });
  const match = room.match;
  match.phase = 'live'; match.phaseT = 10000;
  Object.assign(match.player('target')!, { x: 0, y: 0, z: 26 });
  match.slots.get('target')!.spawnProtectedUntilTick = 0;
  match.grenades.push({ id: 1, owner: 'owner', team: 'A', kind: 'frag', x: 0, y: .1, z: 26,
    vx: 0, vy: 0, vz: 0, fuse: 2, rest: true });
  const send = vi.fn();
  room.input('owner', [input(1)]);
  room.step(send); room.step(send); room.step(send);
  expect(send.mock.calls).toMatchObject([
    ['owner', { seq: 1, tick: 1 }],
    ['owner', { seq: 1, tick: 2, events: [{ t: 'hit', victim: 'target' }] }],
  ]);
});
