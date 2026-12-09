import { expect, it, vi } from 'vitest';
import { newPlayer } from '../shared/sim.ts';
import { smokeExampleFor, type SmokeExample } from '../shared/training/utilityImitation.ts';
import { personalSmoke, rememberPersonalSmoke } from '../src/player/personalSmoke.ts';

it('uses a completed local demonstration only on its map and near its release pose', () => {
  const values = new Map<string,string>();
  vi.stubGlobal('localStorage', { getItem: (k:string) => values.get(k), setItem: (k:string,v:string) => values.set(k,v) });
  try {
    const example: SmokeExample = { origin:[0,1.35,0], landing:[0,0,-12], dir:[0,0,-1], carry:[0,0] };
    rememberPersonalSmoke('aster', example);
    const me = newPlayer('bot', 'B', 0);
    expect(smokeExampleFor(personalSmoke('aster'), me)?.pitch).toBe(0);
    expect(smokeExampleFor(personalSmoke('sakura'), me)).toBeUndefined();
    me.x = 7;
    expect(smokeExampleFor(personalSmoke('aster'), me)).toBeUndefined();
  } finally { vi.unstubAllGlobals(); }
});
