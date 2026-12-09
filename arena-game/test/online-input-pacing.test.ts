import { afterEach, expect, it, vi } from 'vitest';
import { DT } from '../shared/content.ts';
import { getMap } from '../shared/maps/arenaMap.ts';
import type { Input } from '../shared/sim.ts';
import { Game } from '../src/game.ts';
import type { Session } from '../src/network/session.ts';

afterEach(() => { vi.unstubAllGlobals(); });

// Run the real Game frame/worker callbacks and capture the room's send entry point.
// The worker's phase is offset from rendering, like two independent browser clocks.
it.each([0, 10, 20, 60])('paces a 60 Hz online input stream with rendering at %i fps', fps => {
  const noop = () => {};
  let now = 0, frame!: FrameRequestCallback, worker!: Heartbeat;
  class Heartbeat {
    onmessage = noop;
    postMessage = noop;
    terminate = noop;
    constructor() { worker = this; }
  }
  vi.stubGlobal('Worker', Heartbeat);
  vi.stubGlobal('performance', { now: () => now });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frame = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', noop);
  const sent: { at: number; input: Input; locked: boolean }[] = [];
  const controls = { yaw: 0, pitch: 0, locked: false, weapon: 0, clearAim: noop, clearAll: noop,
    sample: () => ({ mx: 1, mz: 0, buttons: 0 }) };
  const session: Session = { id: 'self', online: true, map: getMap('aster'), onClose: noop, onSnapshot: noop,
    close: noop, rematch: noop, setPaused: noop, send: batch => {
      for (const input of batch) sent.push({ at: now, input, locked: controls.locked });
    } };
  const scene = { viewmodel: { clear: noop }, camera: { updateProjectionMatrix: noop }, clearCombatEffects: noop,
    endAvatars: noop, pruneAvatars: noop, update: noop, render: noop };
  const game = new Game(session, scene as never, controls as never, { resetRound: noop, aim: noop, update: noop } as never, noop);
  const tickMs = DT * 1000, end = 10_000;
  let frameNumber = 1, pulse = 1;
  try {
    while (true) {
      const renderAt = fps ? frameNumber * 1000 / fps + .01 : Infinity;
      const pulseAt = Math.ceil(pulse * tickMs + 4);
      now = Math.min(renderAt, pulseAt);
      if (now > end + 5) break;
      controls.locked = now >= end / 2;
      if (now === renderAt) { frameNumber++; frame(now); }
      else { pulse++; worker.onmessage(); }
    }
    expect(sent).toHaveLength(600);
    for (const [index, sample] of sent.entries()) {
      expect(sample.input.seq).toBe(index + 1);
      expect(sample.input.mx).toBe(sample.locked ? 1 : 0);
      const lateness = sample.at - (index + 1) * tickMs;
      expect(lateness).toBeGreaterThanOrEqual(-.001);
      expect(lateness).toBeLessThanOrEqual(tickMs + 1);
    }
  } finally { game.stop(); }
});
