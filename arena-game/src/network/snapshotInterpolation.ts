import { INTERP_TICKS, TICK_HZ } from '../../shared/content.ts';
import type { Vec3 } from '../../shared/physics/map.ts';
import type { PlayerSnap, Snapshot } from '../../shared/match.ts';

export interface RemotePose {
  snap: PlayerSnap;
  pos: Vec3;
  yaw: number;
  pitch: number;
}

const RESYNC_TICKS = TICK_HZ / 2;

/** Delayed presentation timeline for the remote players in an Arena session. */
export class SnapshotInterpolation {
  private readonly history: Snapshot[] = [];
  private readonly deaths = new Map<string, { lifeId: number; tick: number }>();
  private receivedAt: number | null = null;
  private playhead = 0;
  private lastSampledTick: number | null = null;
  arrivalGapMs = 50;

  get renderTick() {
    return this.history.length ? Math.max(this.history[0].tick, this.playhead) : 0;
  }

  /** A snapshot can arrive between frames. New input still targets the last frame actually drawn. */
  get displayedTick() {
    return this.lastSampledTick ?? this.renderTick;
  }

  resetRound() {
    this.history.length = 0;
    this.deaths.clear();
    this.playhead = 0;
    this.lastSampledTick = null;
  }

  confirmDeath(id: string, lifeId: number, tick: number) {
    this.deaths.set(id, { lifeId, tick });
  }

  confirmedDead(player: Pick<PlayerSnap, 'id' | 'lifeId'>) {
    return this.deaths.get(player.id)?.lifeId === player.lifeId;
  }

  push(snapshot: Snapshot, now: number) {
    const previous = this.history.at(-1);
    if (previous && snapshot.tick <= previous.tick) return;
    for (const [id, death] of this.deaths) {
      if (snapshot.tick >= death.tick) this.deaths.delete(id);
    }
    if (this.receivedAt !== null) {
      this.arrivalGapMs += (now - this.receivedAt - this.arrivalGapMs) * .1;
    }
    this.receivedAt = now;
    // After a long outage there are no samples for the route taken between the endpoints.
    if (previous && snapshot.tick - previous.tick > RESYNC_TICKS) this.history.length = 0;
    if (!this.history.length) this.playhead = snapshot.tick - INTERP_TICKS;
    this.history.push(snapshot);
    if (this.history.length > 40) this.history.shift();
  }

  ageSeconds(now: number) {
    return this.receivedAt === null ? 0 : (now - this.receivedAt) / 1000;
  }

  advance(elapsedSeconds: number, now: number) {
    const latest = this.history.at(-1);
    if (!latest) return;
    const target = latest.tick + this.ageSeconds(now) * TICK_HZ - INTERP_TICKS;
    const travel = elapsedSeconds * TICK_HZ;
    const expected = this.playhead + travel;
    const error = target - expected;
    // Settle arrival jitter in wall time, limiting small corrections to 15% of playback speed.
    const correction = error * -Math.expm1(-5 * elapsedSeconds);
    const step = Math.max(-travel * .15, Math.min(travel * .15, correction));
    const next = Math.abs(error) > RESYNC_TICKS ? target : expected + step;
    this.playhead = Math.min(latest.tick, Math.max(this.playhead, next));
  }

  sample(localPlayerId: string): RemotePose[] {
    const latest = this.history.at(-1);
    if (!latest) return [];

    const tick = this.renderTick;
    this.lastSampledTick = tick;
    let before = this.history[0], after = before;
    for (let i = this.history.length - 1; i >= 0; i--) {
      if (this.history[i].tick <= tick) {
        before = this.history[i];
        after = this.history[i + 1] ?? before;
        break;
      }
    }
    const interval = after.tick - before.tick;
    const fraction = interval > 0 ? (tick - before.tick) / interval : 0;
    const poses: RemotePose[] = [];
    for (const current of latest.players) {
      if (current.id === localPlayerId) continue;
      let a = before.players.find(p => p.id === current.id);
      let b = after.players.find(p => p.id === current.id);
      // Immediate respawns use the first known position of the current life until playback catches up.
      if (!a || a.lifeId !== current.lifeId) {
        let first = current;
        for (const frame of this.history) {
          const spawn = frame.players.find(p => p.id === current.id && p.lifeId === current.lifeId);
          if (spawn) { first = spawn; break; }
        }
        a = b = first;
      }
      if (!b || b.lifeId !== a.lifeId) b = a;
      const teleport = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) > 4;
      const t = teleport ? 1 : fraction;
      const stance = teleport ? b : a;
      const dead = this.confirmedDead(current);
      const yawDelta = b.yaw - a.yaw;
      poses.push({
        snap: stance === current && !dead ? current : {
          ...stance, alive: current.alive && !dead, hp: dead ? 0 : current.hp, respawn: current.respawn,
          kills: current.kills, deaths: current.deaths, revealedUntil: current.revealedUntil,
          spawnProtectedUntilTick: current.spawnProtectedUntilTick,
        },
        pos: [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t],
        yaw: a.yaw + Math.atan2(Math.sin(yawDelta), Math.cos(yawDelta)) * t,
        pitch: a.pitch + (b.pitch - a.pitch) * t,
      });
    }
    return poses;
  }
}
