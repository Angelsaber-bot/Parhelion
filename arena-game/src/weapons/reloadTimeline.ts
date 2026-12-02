import { WEAPONS } from '../../shared/content.ts';
import type { PlayerState } from '../../shared/sim.ts';
import { reloadBeats } from './reloadMotion.ts';

export type ReloadCue = 'release' | 'seat' | 'action';
type ReloadState = Pick<PlayerState, 'id' | 'lifeId' | 'alive' | 'weapon' | 'ammo' | 'reload'>;
type ActiveReload = { life: number; weapon: number; empty: boolean; elapsed: number };

// Covers a six-tick render catch-up or two ordinary remote snapshot intervals.
const MAX_CUE_AGE_TICKS = 6;

/** Cues follow the visible reload clock. No audio is scheduled beyond the current sample. */
export class ReloadAudioTimeline {
  private readonly active = new Map<string, ActiveReload>();

  sample(player: ReloadState): ReloadCue | undefined {
    const weapon = WEAPONS[player.weapon];
    if (!player.alive || !weapon || weapon.kind !== 'gun' || player.reload <= 0) {
      this.cancel(player.id);
      return;
    }
    let reload = this.active.get(player.id);
    if (!reload || reload.life !== player.lifeId || reload.weapon !== player.weapon) {
      reload = { life: player.lifeId, weapon: player.weapon, empty: player.ammo[player.weapon] === 0, elapsed: -1 };
      this.active.set(player.id, reload);
    }
    const elapsed = Math.max(0, weapon.reload - player.reload);
    if (elapsed <= reload.elapsed) return;
    // Reconciliation may rewind the clock. A later advance must not repeat a heard cue.
    const previous = Math.max(reload.elapsed, elapsed - MAX_CUE_AGE_TICKS - 1);
    reload.elapsed = elapsed;
    const beats = reloadBeats(player.weapon);
    const crossed = (at: number) => {
      const tick = Math.ceil(at * weapon.reload);
      return previous < tick && tick <= elapsed;
    };
    if ((reload.empty || weapon.id === 'corona') && crossed(beats.action)) return 'action';
    if (crossed(beats.seat)) return 'seat';
    if (crossed(beats.release)) return 'release';
  }

  cancel(playerId: string) { this.active.delete(playerId); }
  reset() { this.active.clear(); }
}
