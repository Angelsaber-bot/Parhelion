import { describe, expect, it } from 'vitest';
import { WaitingSearchTurn } from '../scripts/arena-rl/waiting-search-turn.ts';

describe('waiting rival search turn', () => {
  it('credits a new turn only across consecutive clear views, accounting for bearing at the new position', () => {
    const turn = new WaitingSearchTurn();
    expect(turn.step(0, Math.PI)).toBe(0);
    expect(turn.step(0, Math.PI / 2)).toBe(0);
    // Half the 90° gain came from walking; the camera turned for the other half.
    expect(turn.step(Math.PI / 4, Math.PI / 4)).toBeCloseTo(.25);
    expect(turn.step(0, Math.PI / 4)).toBe(0);
    expect(turn.step(Math.PI / 4, Math.PI / 4)).toBe(0);
  });

  it('withholds first-sight and hidden turns and bounds repeated peeks by the life record', () => {
    const turn = new WaitingSearchTurn();
    expect(turn.step(0, Math.PI)).toBe(0);
    expect(turn.step(Math.PI * .25, Math.PI)).toBeCloseTo(.25);
    expect(turn.step(Math.PI * .7)).toBe(0);
    expect(turn.step(Math.PI * .75, Math.PI)).toBe(0);
    expect(turn.step(Math.PI * .5, Math.PI)).toBe(0);
    expect(turn.step(-Math.PI, Math.PI)).toBeCloseTo(.25);
    expect(turn.step(0, 0)).toBeCloseTo(0, 12);
  });
});
