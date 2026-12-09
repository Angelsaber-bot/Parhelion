import { TICK_HZ } from '../../shared/content.ts';

/** Shares one input clock between rendered frames and a worker heartbeat in slow or hidden windows. */
export class BackgroundTicker {
  private lastFrame: number;
  private lastBeat: number;
  private worker: Worker | null = null;
  private url = '';

  /** `step(seconds)` advances the game's fixed-step input clock by that much real time. */
  constructor(private step: (seconds: number) => void,
    private now: () => number = () => performance.now(),
    readonly beatMs = 1000 / TICK_HZ) {
    this.lastFrame = this.lastBeat = now();
  }

  /** Start the worker heartbeat; silently does nothing where workers are unavailable. */
  start(): void {
    if (this.worker ||
      typeof Worker === 'undefined' ||
      typeof Blob === 'undefined' ||
      typeof URL?.createObjectURL !== 'function') return;
    try {
      // Keep one notification in flight while the main thread is busy. Absolute deadlines avoid
      // rounding a 60 Hz timer to 16 ms and running its phase ahead of the simulation.
      const source = `
        const period = ${this.beatMs};
        let deadline = performance.now() + period;
        let pending = false;
        onmessage = () => { pending = false; };
        function pulse() {
          const now = performance.now();
          if (!pending) { pending = true; postMessage(0); }
          deadline += period;
          if (deadline <= now) deadline = now + period;
          setTimeout(pulse, Math.ceil(deadline - now));
        }
        setTimeout(pulse, Math.ceil(period));
      `;
      this.url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      this.worker = new Worker(this.url);
      this.worker.onmessage = () => { this.worker?.postMessage(0); this.beat(); };
    } catch { this.stop(); }
  }

  stop(): void {
    this.worker?.terminate(); this.worker = null;
    if (this.url) { URL.revokeObjectURL(this.url); this.url = ''; }
  }

  /** Return only time the heartbeat has not already simulated. The rAF timestamp can predate a beat. */
  frame(t = this.now()): number {
    this.lastFrame = Math.max(t, this.lastFrame);
    const seconds = Math.max(0, (t - this.lastBeat) / 1000);
    this.lastBeat = Math.max(t, this.lastBeat);
    return seconds;
  }

  /** After a frame misses one input period the worker drives input, including at steady low FPS. */
  beat(t = this.now()): boolean {
    if (t - this.lastFrame < this.beatMs || t <= this.lastBeat) return false;
    const seconds = Math.max(0, (t - this.lastBeat) / 1000);
    this.lastBeat = t;
    this.step(seconds);
    return true;
  }
}
