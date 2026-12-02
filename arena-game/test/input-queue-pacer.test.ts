import { afterEach, expect, it, vi } from 'vitest';
import { DT, TICK_HZ } from '../shared/content.ts';
import { RULES_VERSION, type RoomFeedback } from '../shared/protocol.ts';
import { RoomCore } from '../shared/room.ts';
import { BTN, type Input } from '../shared/sim.ts';
import { Game } from '../src/game.ts';
import { InputQueuePacer } from '../src/network/inputQueuePacer.ts';
import type { Session } from '../src/network/session.ts';

afterEach(() => vi.unstubAllGlobals());

it('ignores transient queues, unknown capability and stale evidence, and resumes full rate on zero', () => {
  const pacer = new InputQueuePacer();
  const sample = (tick: number, queued?: number, supported = true) =>
    pacer.observe({ tick, seq: tick, queuedInputs: queued }, tick * DT * 1000, supported);
  for (let tick = 0; tick < 60; tick++) sample(tick, undefined, false);
  expect(pacer.depth).toBeNull();
  for (let tick = 60; tick < 90; tick++) sample(tick, 5);
  expect(pacer.scaleElapsed(1, 1500)).toBe(1);
  sample(90, 5);
  const reduced = pacer.scaleElapsed(1, 1500);
  expect(reduced).toBeCloseTo(58 / 60);
  sample(80, 0); // stale packet
  expect(pacer.scaleElapsed(1, 1500)).toBe(reduced);
  sample(91, undefined, false); // previously observed depth establishes support for zero omission
  expect(pacer.depth).toBe(0);
  expect(pacer.scaleElapsed(1, 1517)).toBe(1);
  for (let tick = 100; tick <= 130; tick++) sample(tick, 2);
  expect(pacer.scaleElapsed(1, 3000)).toBe(1);
  expect(pacer.depth).toBeNull();
  sample(185, 2);
  expect(pacer.scaleElapsed(1, 3084)).toBe(1);
});

it.each([5, 16])('clears a real %i-command RoomCore backlog without skipping or replaying input', backlog => {
  let now = 0;
  const noop = () => {};
  vi.stubGlobal('performance', { now: () => now });
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', noop);
  const core = new RoomCore({ layout: '1v1', map: 'aster' });
  core.join('self', { rulesVersion: RULES_VERSION, fastFeedback: true, char: 0, team: 'A' });
  const sent: Input[] = [];
  const session: Session = { id: 'self', online: true, hasInputQueueDepth: true, map: core.match.map,
    onSnapshot: noop, onClose: noop, close: noop, rematch: noop, setPaused: noop,
    send: batch => { sent.push(...batch); core.input('self', batch); } };
  let tapped = false, pendingTap = false;
  const capturedAim = { yaw: .45, pitch: -.3 };
  const controls = { yaw: 0, pitch: 0, weapon: 0, locked: true, clearAim: noop, clearAll: noop,
    sample: () => {
      const pressed = pendingTap ? BTN.FIRE : 0;
      pendingTap = false;
      return { mx: 0, mz: 0, buttons: pressed, pressed, pressAim: pressed ? { [BTN.FIRE]: capturedAim } : undefined };
    } };
  const scene = { camera: { updateProjectionMatrix: noop }, viewmodel: { clear: noop }, clearCombatEffects: noop, pruneAvatars: noop };
  const game = new Game(session, scene as never, controls as never, { resetRound: noop, aim: noop } as never, noop);
  const delayed: RoomFeedback[][] = [];
  try {
    session.onSnapshot({ ...core.match.snapshot(), events: [] });
    const ammo = core.match.player('self')!.ammo[0];
    // Commands were already generated while the first network delivery was stalled.
    for (let i = 0; i <= backlog; i++) { now += DT * 1000; game['advance'](DT); }
    const depths: number[] = [];
    let sentAtSteadyState = 0;
    for (let tick = 1; tick <= 900; tick++) {
      if (tick > 1) {
        now += DT * 1000;
        const before = sent.length;
        game['advance'](DT);
        // One click between samples must keep its aim through the next command.
        if (!tapped && sent.length === before) { tapped = true; pendingTap = true; }
      }
      const receipts: RoomFeedback[] = [];
      core.step((_id, receipt) => receipts.push(receipt));
      delayed.push(receipts);
      if (delayed.length > 4) for (const receipt of delayed.shift()!) session.onFeedback!(receipt);
      depths.push(core.match.slots.get('self')!.queue.length);
      if (tick === 720) sentAtSteadyState = sent.length;
    }
    expect(depths[0]).toBe(backlog);
    expect(depths.slice(720).every(depth => depth === 0)).toBe(true);
    expect(sent.length - sentAtSteadyState).toBe(3 * TICK_HZ);
    expect(sent.every((input, index) => input.seq === index + 1)).toBe(true);
    const clicks = sent.filter(input => input.pressed === BTN.FIRE);
    expect(clicks).toHaveLength(1);
    expect(clicks[0].pressAim?.[BTN.FIRE]).toEqual(capturedAim);
    expect(core.match.player('self')!.ammo[0]).toBe(ammo - 1);
    expect(core.match.player('self')!.lastSeq).toBe(sent.at(-1)!.seq);
  } finally { game.stop(); }
});
