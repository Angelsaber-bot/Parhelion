import type { WebGLRenderer } from 'three';
import { RULES_VERSION } from '../../shared/protocol.ts';
import { CONTENT_MANIFEST } from '../../shared/manifest.ts';

type Stage = 'advance' | 'scene' | 'render' | 'capture' | 'hud';
const stages: Stage[] = ['advance', 'scene', 'render', 'capture', 'hud'];
const windowSize = 240;
type Frame = Record<Stage, number> & { interval: number; total: number };
type ShotTrace = {
  kind: 'press' | 'predicted' | 'presented' | 'shot' | 'hit' | 'kill'; input?: number;
  shot?: number; event?: number; tick?: number; weapon?: number; life?: number; view?: number
};

/** Optional QA overlay. All times are CPU wall times on this browser's clock. */
export function renderTelemetry(renderer: WebGLRenderer) {
  if (!new URLSearchParams(location.search).has('perf')) return null;
  const output = document.createElement('output');
  output.id = 'arena-perf';
  output.setAttribute('data-i18n-ignore', '');
  output.style.cssText = 'position:fixed;left:12px;top:110px;z-index:20000;background:#101824e8;color:#fff;padding:8px;font:12px monospace;pointer-events:none';
  output.textContent = 'FPS · warming up';
  document.body.append(output);
  const frames: Frame[] = [];
  const shots: (ShotTrace & { ms: number })[] = [];
  let previous: number | undefined, active: Frame | undefined;
  let start = 0, boundary = 0, nextReport = 0;
  let snapshotMs = 0, snapshots = 0;
  function pause() {
    previous = undefined;
    active = undefined;
  }
  function stage(name: Stage) {
    if (!active) return;
    const now = performance.now();
    active[name] += now - boundary;
    boundary = now;
  }
  return {
    pause, stage,
    session(map: string, mode: string, quality: string) {
      pause();
      frames.length = 0;
      shots.length = 0;
      snapshots = 0;
      snapshotMs = 0;
      nextReport = 0;
      Object.assign(output.dataset, { map, mode, quality, rules: String(RULES_VERSION), manifest: CONTENT_MANIFEST });
      output.textContent = 'FPS · warming up';
    },
    snapshot(started: number, layout?: string) {
      snapshotMs += performance.now() - started; snapshots++;
      if (layout && output.dataset.layout !== layout) output.dataset.layout = layout;
    },
    shot(entry: ShotTrace) {
      if (shots.length === 64) shots.shift();
      shots.push({ ...entry, ms: performance.now() });
    },
    begin() {
      start = boundary = performance.now();
      active = {
        interval: previous === undefined ? 0 : start - previous,
        total: 0,
        advance: 0,
        scene: 0,
        render: 0,
        capture: 0,
        hud: 0
      };
      previous = start;
    },
    end() {
      if (!active) return;
      stage('hud');
      active.total = boundary - start;
      if (active.interval > 0) frames.push(active);
      active = undefined;
      if (frames.length > windowSize) frames.shift();
      if (boundary < nextReport || frames.length < 20) return;
      nextReport = boundary + 1000;
      const mean = (key: keyof Frame) => frames.reduce((sum, f) => sum + f[key], 0) / frames.length;
      const sorted = frames.map(f => f.interval).sort((a, b) => a - b);
      const percentile = (fraction: number) => sorted[Math.ceil(sorted.length * fraction) - 1].toFixed(1);
      const fps = (1000 / mean('interval')).toFixed(1), p95 = percentile(.95), p99 = percentile(.99);
      const cpu = mean('total').toFixed(2);
      Object.assign(output.dataset, {
        fps, p95, p99, samples: String(frames.length), frameCpuMs: cpu,
        over50ms: String(frames.filter(f => f.interval > 50).length), snapshotCount: String(snapshots),
        snapshotMs: (snapshots ? snapshotMs / snapshots : 0).toFixed(2)
      });
      for (const name of stages) output.dataset[name + 'Ms'] = mean(name).toFixed(2);
      output.dataset.shots = JSON.stringify(shots);
      snapshots = 0;
      snapshotMs = 0;
      output.textContent = `FPS ${fps} · P95 ${p95} · P99 ${p99} ms · CPU frame ${cpu} / render ${output.dataset.renderMs} ms · ${renderer.domElement.width}×${renderer.domElement.height}`;
    },
  };
}
