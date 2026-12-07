import { expect, it, vi } from 'vitest';
import { ArenaScene } from '../src/rendering/scene.ts';
import { CameraRenderBudget } from '../src/rendering/cameraRenderBudget.ts';

it('reduces drawing pressure on late inputs, recovers gradually, and restores immediately on camera exit', () => {
  const budget = new CameraRenderBudget();
  expect(budget.observe(150, true)).toBe(false);
  expect(budget.observe(150, true)).toBe(true);
  expect(budget.scale).toBe(.8);
  budget.observe(450, true);
  expect(budget.scale).toBe(.4);
  expect([0, 20, 70].map(t => budget.allowDraw(t))).toEqual([true,false,true]);
  for (let i = 0; i < 45; i++) budget.observe(20, true);
  expect(budget.scale).toBe(.6);
  expect(budget.reset()).toBe(true);
  expect(budget.scale).toBe(1);
  expect(budget.reset()).toBe(false);
});

it('reserves draw-free time after two consecutive tracked poses exceed the input age limit at the floor', () => {
  const budget = new CameraRenderBudget();
  budget.observe(470, true);
  budget.observe(450, true);
  expect(budget.scale).toBe(.4);
  const interval = (now: number, ms: number) => {
    expect(budget.allowDraw(now)).toBe(true);
    expect(budget.allowDraw(now + ms - 1)).toBe(false);
    expect(budget.allowDraw(now + ms)).toBe(true);
  };
  for (const [age, tracked] of [[470,false],[480,false],[350,true],[451,true],[349,true]] as const) {
    expect(budget.observe(age, tracked)).toBe(false);
  }
  interval(0, 65);
  for (const age of [450, 480]) expect(budget.observe(age, true)).toBe(false);
  interval(1000, 80);
  for (const age of [452, 473]) expect(budget.observe(age, true)).toBe(false);
  interval(2000, 100);
  expect(budget.scale).toBe(.4);
  // Occasional good results or poses just under expiry cannot immediately raise the draw rate.
  for (const age of [210, 216, 340, 230, 248, 470]) budget.observe(age, true);
  interval(3200, 100);
  for (let i = 0; i < 8; i++) budget.observe(320, true);
  interval(4000, 80);
  for (let i = 0; i < 8; i++) budget.observe(470, false);
  interval(5000, 65);
  expect(budget.reset()).toBe(true);
  expect(budget.allowDraw(5000)).toBe(true);
});

it('reduces draw frequency one step at a time for alternating timely and expired tracked poses', () => {
  const budget = new CameraRenderBudget();
  budget.observe(450, true);
  budget.observe(450, true);
  expect(budget.scale).toBe(.4);

  const interval = (now: number, ms: number) => {
    expect(budget.allowDraw(now)).toBe(true);
    expect(budget.allowDraw(now + ms - 1)).toBe(false);
    expect(budget.allowDraw(now + ms)).toBe(true);
  };
  // Isolated stalls separated by two usable frames must not accumulate indefinitely.
  for (const age of [450, 110, 110, 450]) budget.observe(age, true);
  interval(0, 65);
  for (const age of [110, 450]) budget.observe(age, true);
  interval(1000, 80);
  for (const age of [110, 450, 110]) budget.observe(age, true);
  interval(2000, 80);
  budget.observe(450, true);
  interval(3000, 100);
  for (let i = 0; i < 8; i++) budget.observe(110, true);
  interval(4000, 80);
});

it('leaves healthy hand input at the original frame rate and ignores invalid timing data', () => {
  const budget = new CameraRenderBudget();
  for (let i = 0; i < 120; i++) {
    expect(budget.observe(25, true)).toBe(false);
    expect(budget.allowDraw(i * 1000 / 60)).toBe(true);
  }
  expect(budget.observe(Infinity, true)).toBe(false);
  expect(budget.observe(-1, true)).toBe(false);
  expect(budget.scale).toBe(1);
  expect(budget.limited).toBe(false);
});

it('gives two complete camera inferences time after an overloaded draw and keeps rendering if camera feedback stops', () => {
  const budget = new CameraRenderBudget();
  for (const age of [620, 715, 165, 660, 1257]) budget.observe(age, true, 0);
  expect(budget.sharingGpu).toBe(true);
  expect(budget.scale).toBe(.28);
  expect(budget.allowDraw(0)).toBe(true);
  budget.drawCompleted(120);
  budget.observe(150, true, 200); // Capture began at 50, before the scene fence.
  expect(budget.allowDraw(240)).toBe(false);
  budget.observe(165, true, 340); // First full inference after the fence.
  expect(budget.allowDraw(430)).toBe(false);
  budget.observe(155, true, 515);
  expect(budget.allowDraw(515)).toBe(true);
  budget.drawCompleted(555);
  budget.observe(350, true, 655); // Old capture delivered after this fence.
  expect(budget.allowDraw(1054)).toBe(false);
  expect(budget.allowDraw(1055)).toBe(true);
  // A missing fence has the same bounded waiting time from the last submission.
  expect(budget.allowDraw(1554)).toBe(false);
  expect(budget.allowDraw(1555)).toBe(true);
  for (let i = 1; i <= 24; i++) budget.observe(155, true, 1555 + i * 165);
  expect(budget.sharingGpu).toBe(false);
  expect(budget.scale).toBe(.4);
  budget.reset();
  expect(budget.allowDraw(5556)).toBe(true);
  expect(budget.allowDraw(5572)).toBe(true);
});

it.each([
  { lateResults: 0, interval: 65, quietMs: 0 },
  { lateResults: 2, interval: 80, quietMs: 1000 / 60 },
  { lateResults: 4, interval: 100, quietMs: 2000 / 60 },
])('applies a post-fence quiet period only for expired tracked hands ($interval ms target)', ({ lateResults, interval, quietMs }) => {
  let now = 0, complete = false;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  try {
    const budget = new CameraRenderBudget();
    for (let i = 0; i < 2 + lateResults; i++) budget.observe(455, true);
    const gl = {
      SYNC_GPU_COMMANDS_COMPLETE: 1, TIMEOUT_EXPIRED: 2, CONDITION_SATISFIED: 3, ALREADY_SIGNALED: 4,
      fenceSync: () => ({}), flush() {}, deleteSync() {},
      clientWaitSync: vi.fn(() => complete ? 3 : 2),
    };
    const renderer = { getContext: () => gl, clear() {}, render: vi.fn() };
    const scene = { renderer, cameraBudget: budget } as unknown as ArenaScene;
    const draw = (time: number, signalled: boolean) => {
      now = time;
      complete = signalled;
      ArenaScene.prototype.render.call(scene, false);
    };
    draw(0, false);
    draw(10, true); // fast completion leaves ample quiet time before the normal target
    draw(interval - 1, true);
    expect(renderer.render).toHaveBeenCalledTimes(1);
    draw(interval, true);
    expect(renderer.render).toHaveBeenCalledTimes(2);
    const late = 2 * interval + 40;
    draw(late - 1, false); // even past the target, an unfinished fence cannot dispatch another draw
    expect(renderer.render).toHaveBeenCalledTimes(2);
    draw(late, true);
    if (quietMs) {
      expect(renderer.render).toHaveBeenCalledTimes(2);
      draw(late + Math.floor(quietMs), true);
      expect(renderer.render).toHaveBeenCalledTimes(2);
      draw(late + Math.ceil(quietMs), true);
    }
    expect(renderer.render).toHaveBeenCalledTimes(3);
    for (const args of gl.clientWaitSync.mock.calls) expect(args.slice(1)).toEqual([0, 0]);
  } finally {
    clock.mockRestore();
  }
});
