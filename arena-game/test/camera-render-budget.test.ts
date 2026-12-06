import { expect, it } from 'vitest';
import { CameraRenderBudget } from '../src/rendering/cameraRenderBudget.ts';

it('reduces drawing pressure on late inputs, recovers gradually, and restores immediately on camera exit', () => {
  const budget = new CameraRenderBudget();
  expect(budget.observe(150)).toBe(false);
  expect(budget.observe(150)).toBe(true);
  expect(budget.scale).toBe(.8);
  budget.observe(450);
  expect(budget.scale).toBe(.4);
  expect([0, 20, 70].map(t => budget.allowDraw(t))).toEqual([true,false,true]);
  for (let i = 0; i < 45; i++) budget.observe(20);
  expect(budget.scale).toBe(.6);
  expect(budget.reset()).toBe(true);
  expect(budget.scale).toBe(1);
  expect(budget.reset()).toBe(false);
});
