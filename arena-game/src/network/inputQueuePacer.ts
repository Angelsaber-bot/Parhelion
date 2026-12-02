import { TICK_HZ } from '../../shared/content.ts';
import type { RoomFeedback } from '../../shared/protocol.ts';

const PERSIST_TICKS = Math.ceil(TICK_HZ / 2);
const RECEIPT_TIMEOUT_MS = 500;
const DRAIN_RATE = (TICK_HZ - 2) / TICK_HZ;

/** Let the room drain an established backlog before creating more input. Queued commands still run in order. */
export class InputQueuePacer {
  depth: number | null = null;
  private firstQueuedTick: number | null = null;
  private lastTick = -1;
  private lastReceiptAt = -Infinity;
  private seenDepthField = false;

  reset() {
    this.depth = null;
    this.firstQueuedTick = null;
    this.lastTick = -1;
    this.lastReceiptAt = -Infinity;
  }

  observe(feedback: RoomFeedback, now: number, knownDepth: boolean) {
    if (!Number.isSafeInteger(feedback.tick) || feedback.tick <= this.lastTick) return;
    const queued = feedback.queuedInputs;
    if (queued !== undefined && (!Number.isSafeInteger(queued) || queued < 0)) return;
    if (queued !== undefined) this.seenDepthField = true;
    // Older rooms can omit this field either because the queue emptied or because they cannot measure it.
    if (!knownDepth && !this.seenDepthField) return;
    if (now - this.lastReceiptAt > RECEIPT_TIMEOUT_MS || feedback.tick - this.lastTick > PERSIST_TICKS) {
      this.firstQueuedTick = null;
    }
    this.lastTick = feedback.tick;
    this.lastReceiptAt = now;
    this.depth = queued ?? 0;
    if (this.depth === 0) this.firstQueuedTick = null;
    else this.firstQueuedTick ??= feedback.tick;
  }

  scaleElapsed(seconds: number, now: number): number {
    if (now - this.lastReceiptAt > RECEIPT_TIMEOUT_MS) {
      this.depth = null;
      this.firstQueuedTick = null;
    }
    if (this.firstQueuedTick === null || this.lastTick - this.firstQueuedTick < PERSIST_TICKS) return seconds;
    // Stretch a sampling period by 0.57 ms at 60 Hz. The simulation DT and the input acknowledgement clock stay real.
    return seconds * DRAIN_RATE;
  }
}
