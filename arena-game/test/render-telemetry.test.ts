import { afterEach, expect, it, vi } from 'vitest';
import { renderTelemetry } from '../src/rendering/renderTelemetry.ts';

afterEach(() => vi.unstubAllGlobals());

it('keeps the timing overlay out of ordinary play', () => {
  vi.stubGlobal('location', { search: '' });
  expect(renderTelemetry({} as never)).toBeNull();
});

it('accounts for the whole game frame separately from submission and snapshot callbacks', () => {
  let now = 0;
  const output = { dataset: {} as Record<string, string>, style: {}, setAttribute() {} };
  vi.stubGlobal('performance', { now: () => now });
  vi.stubGlobal('location', { search: '?perf' });
  vi.stubGlobal('document', { createElement: () => output, body: { append() {} } });
  const trace = renderTelemetry({ domElement: { width: 1280, height: 720 } } as never)!;
  trace.session('range', 'offline', 'low');
  for (let frame = 0; frame < 21; frame++) {
    now = frame * 20;
    trace.snapshot(now - 2);
    trace.begin();
    now += 2; trace.stage('advance');
    now += 3; trace.stage('scene');
    now += 4; trace.stage('render');
    now += 1; trace.stage('capture');
    now += 2; trace.end();
  }
  expect(output.dataset).toMatchObject({ fps: '50.0', p99: '20.0', frameCpuMs: '12.00',
    advanceMs: '2.00', sceneMs: '3.00', renderMs: '4.00', captureMs: '1.00', hudMs: '2.00',
    snapshotCount: '21', snapshotMs: '2.00', mode: 'offline', map: 'range' });
  trace.pause();
  now += 5000;
  trace.begin();
  trace.end();
  expect(output.dataset.over50ms).toBe('0');
});
