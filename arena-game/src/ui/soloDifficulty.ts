export type SoloDifficulty = 'easy' | 'hard';
export function soloDifficulty(value: unknown): SoloDifficulty { return value === 'easy' ? 'easy' : 'hard'; }
/** Share the existing lobby record, preserving every other preference. */
export function saveSoloDifficulty(storage: Pick<Storage, 'getItem' | 'setItem'>, difficulty: SoloDifficulty) {
  let prior: Record<string, unknown> = {};
  try {
    const value = JSON.parse(storage.getItem('arena-lobby') ?? '{}');
    if (value && typeof value === 'object' && !Array.isArray(value)) prior = value;
  } catch { /* A malformed or unavailable record must not prevent saving a new selection. */ }
  try { storage.setItem('arena-lobby', JSON.stringify({ ...prior, difficulty })); }
  catch { /* Storage may be unavailable in private browsing. */ }
}
