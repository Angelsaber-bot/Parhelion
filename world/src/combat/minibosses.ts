import type { Point3, SpawnPoint } from './combat';

/** A second, rarer move that makes an elite a fight rather than a bigger soldier. It replaces every
 * `every`-th attack when the player stands inside [min, max]; it always has its own full tell and a
 * longer recovery than the elite's normal strike, so committing to it is the elite's mistake to punish. */
export interface EliteSignature {
  name: readonly [string,
    string];
  counter: readonly [string,
    string];
  attack: 'thrust' | 'shot' | 'burst';
  every: number;
  min: number;
  max: number;
  radius: number;
  length?: number;
  windup: number;
  recovery: number;
  damage: number
}
export interface EliteProfile {
  hp: number;
  attack: 'sweep' | 'burst';
  range: number;
  radius: number;
  windup: number;
  recovery: number;
  speed: number;
  damage: number;
  paired?: boolean;
  signature?: EliteSignature
}

/** One roaming elite per region, never a new random pack or a progression requirement. */
export const MINIBOSSES = [
  {
    id: 'elite_valley_sentinel',
    profile: {
      hp: 220,
      attack: 'burst',
      range: 18,
      radius: 4.5,
      windup: 1.4,
      recovery: 1.6,
      speed: 2.6,
      damage: 20,
      signature: {
        name: ['棱光射线', 'Prism Lance'],
        counter: ['横移离开光束', 'Step out of the beam'],
        attack: 'thrust',
        every: 3,
        min: 5,
        max: 16,
        radius: 1.1,
        length: 17,
        windup: 1.6,
        recovery: 2.2,
        damage: 22
      }
    },
    region: 'alpha',
    name: ['棱光哨卫', 'Prism Sentinel'],
    x: 190,
    z: 40,
    kind: 'crystal',
    colors: ['#3c566c', '#8adfe5', '#c9ffff']
  },
  {
    id: 'elite_oath_knight',
    profile: {
      hp: 264,
      attack: 'sweep',
      range: 3.5,
      radius: 4,
      windup: 1.35,
      recovery: 1.5,
      speed: 3,
      damage: 24,
      signature: {
        name: ['失誓冲锋', 'Oathless Charge'],
        counter: ['冲锋锁定直线 · 侧闪后背刺', 'Locked lane · sidestep, then punish'],
        attack: 'thrust',
        every: 3,
        min: 4,
        max: 11,
        radius: 1.4,
        length: 12,
        windup: 1.3,
        recovery: 2.1,
        damage: 28
      }
    },
    region: 'britain',
    name: ['失誓骑士', 'Oathless Knight'],
    x: -610,
    z: 0,
    kind: 'shade',
    colors: ['#584c49', '#ddaa68', '#ffe3ae']
  },
  {
    id: 'elite_reef_captain',
    profile: {
      hp: 220,
      attack: 'sweep',
      range: 2.4,
      radius: 2.8,
      windup: .9,
      recovery: 1.7,
      speed: 4.4,
      damage: 20,
      signature: {
        name: ['燧发手枪', 'Flintlock'],
        counter: ['瞄准点锁定 · 移动或掩体', 'Locked point · move or take cover'],
        attack: 'shot',
        every: 3,
        min: 4,
        max: 18,
        radius: 1.4,
        windup: 1.15,
        recovery: 1.9,
        damage: 18
      }
    },
    region: 'blacksail',
    name: ['暗礁船长', 'Reef Captain'],
    x: 780,
    z: -790,
    kind: 'crystal',
    colors: ['#344c51', '#66cab8', '#b2fff1']
  },
  {
    id: 'elite_frost_officer',
    profile: {
      hp: 242,
      attack: 'sweep',
      range: 2.8,
      radius: 3.2,
      windup: 1.05,
      recovery: 1.2,
      speed: 4,
      damage: 20,
      signature: {
        name: ['霜环', 'Frost Ring'],
        counter: ['冰环落在你脚下 · 冲出圈外', 'The ring lands where you stand · sprint out'],
        attack: 'burst',
        every: 3,
        min: 3,
        max: 14,
        radius: 3.6,
        windup: 1.5,
        recovery: 2,
        damage: 22
      }
    },
    region: 'winter',
    name: ['霜线督军', 'Frostline Officer'],
    x: 40,
    z: -680,
    kind: 'crystal',
    colors: ['#405269', '#97cbff', '#e2f5ff']
  },
  {
    id: 'elite_ember_samurai',
    profile: {
      hp: 242,
      attack: 'sweep',
      range: 3,
      radius: 3.5,
      windup: 1,
      recovery: 1.65,
      speed: 3.8,
      damage: 18,
      paired: true,
      signature: {
        name: ['余烬突刺', 'Ember Lunge'],
        counter: ['长条突刺 · 横移闪开', 'Long lunge · step aside'],
        attack: 'thrust',
        every: 3,
        min: 4,
        max: 9,
        radius: 1.1,
        length: 10,
        windup: 1.05,
        recovery: 2,
        damage: 24
      }
    },
    region: 'kyoto',
    name: ['余烬武士', 'Ember Samurai'],
    x: 675,
    z: -1280,
    kind: 'shade',
    colors: ['#674343', '#ff976a', '#ffe3a1']
  },
] satisfies {
  id: string;
  region: string;
  name: [string,
    string];
  x: number;
  z: number;
  kind: 'shade' | 'crystal';
  colors: [string,
    string,
    string];
  profile: EliteProfile
}[];

/** Bounded deterministic placement through the same town/water/quest exclusion filter as regular enemies.
 * Skip an elite entirely when its remote pocket has no safe ground; never fall back into a settlement.
 */
export function makeMinibossSpawns(place: (x: number,
  z: number) => Point3 | null,
  existing: readonly SpawnPoint[] = []): SpawnPoint[] {
  const result: SpawnPoint[] = [];
  for (const def of MINIBOSSES) {
    for (let attempt = 0; attempt < 49; attempt++) {
      const ring = Math.ceil(attempt / 8), angle = (attempt % 8) * Math.PI / 4;
      const p = place(def.x + Math.cos(angle) * ring * 5, def.z + Math.sin(angle) * ring * 5);
      if (!p || [...existing, ...result].some(s => Math.hypot(s.p.x - p.x, s.p.z - p.z) < 16)) continue;
      result.push({ id: def.id, kind: def.kind, p, miniboss: def.id });
      break;
    }
  }
  return result;
}

/** At half health an elite rallies once: a short stance break to punish, then it presses harder —
 * its signature comes every second attack instead of every third, and it closes distance faster. */
export const ELITE_RALLY = Object.freeze({ opening: 1.1, speed: 1.12, cadence: 1 });
export function eliteName(e: Pick<SpawnPoint, 'miniboss'>): readonly [string, string] | undefined {
  return MINIBOSSES.find(def => def.id === e.miniboss)?.name;
}
/** How many attacks between signatures for this elite right now. */
export function signatureCadence(signature: EliteSignature, phase: 1 | 2) {
  return Math.max(2, signature.every - (phase === 2 ? ELITE_RALLY.cadence : 0));
}

/** The signature move this elite is currently performing, if any. */
export function activeSignature(e: Pick<SpawnPoint,
  'miniboss'> & { signatureActive?: boolean }): EliteSignature | undefined {
  return e.signatureActive ? minibossProfile(e)?.signature : undefined;
}
export function minibossProfile(e: Pick<SpawnPoint, 'miniboss'>): EliteProfile | undefined {
  return MINIBOSSES.find(def => def.id === e.miniboss)?.profile;
}
