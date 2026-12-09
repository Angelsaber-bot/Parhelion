import type { SmokeExample } from '../../shared/training/utilityImitation.ts';

const key = (map: string) => 'arena-personal-smoke-v1:' + map;
const vector = (value: unknown,
  size: number) => Array.isArray(value) &&
  value.length === size &&
  value.every(Number.isFinite);
function valid(s: SmokeExample) {
  return s && vector(s.origin, 3) && vector(s.landing, 3) && vector(s.carry, 2) && vector(s.dir, 3) &&
    Math.abs(Math.hypot(...s.dir) - 1) < .01 && Math.abs(s.dir[1]) <= 1;
}
export function personalSmoke(map: string): SmokeExample[] {
  try {
    const rows = JSON.parse(localStorage.getItem(key(map)) ?? '[]');
    return Array.isArray(rows) ? rows.slice(-64).filter(valid) : [];
  } catch { return []; }
}
export function rememberPersonalSmoke(map: string, example: SmokeExample) {
  try {
    localStorage.setItem(key(map), JSON.stringify([...personalSmoke(map).slice(-63), example]));
  } catch {
    /* private mode */
  }
}
