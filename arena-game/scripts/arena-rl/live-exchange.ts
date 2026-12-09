// Trainer-only paired ordinary duels. The rival keeps its neural controller and its actual
// view of the match. Only its two movement samples differ briefly after natural contact.
import { cameraObservation } from '../../shared/ai/botObservation.ts';
import type { Match } from '../../shared/match.ts';
import { seededRandom } from '../../shared/ai/botNeuralControl.ts';
import { TICK_HZ } from '../../shared/content.ts';
import type { PlayerState } from '../../shared/sim.ts';

type Body = Pick<PlayerState, 'id' | 'team' | 'x' | 'y' | 'z' | 'lifeId' | 'alive'>;
type Point = [number, number, number];
const point = (p: Body): Point => [p.x, p.y, p.z];

export interface ExchangeDecision {
  tick: number; lifeId: number; target?: { id: string; lifeId: number };
  seen: number[]; intent: number[];
}

/** Called inside the selected learner's decision, before applying its input. Re-read the pure camera
 * ranking only for a noticed contact. This keeps identity out of the policy and its random stream. */
export function exchangeDecision(match: Match, me: PlayerState, obs: number[], logits: number[]): ExchangeDecision {
  let target: ExchangeDecision['target'];
  if (obs[0]) cameraObservation(match, me, [0, 0], contact => {
    const player = contact.id === undefined ? undefined : match.player(contact.id);
    if (player) target = { id: player.id, lifeId: player.lifeId };
  });
  return { tick: match.tick, lifeId: me.lifeId, target, seen: obs.slice(0, 4), intent: [Math.tanh(logits[2]), Math.tanh(logits[3])] };
}

export class LiveExchange {
  private origin?: Point;
  private pilotLife = -1;
  private rivalLife = -1;
  private finished = false;
  private noise: [number, number] = [0, 0];
  private nextDraw = 0;
  private readonly random: () => number;
  readonly report = { start: -1, rivalId: null as string | null, pilot: [] as Point[], rival: [] as Point[], seen: [] as number[][], intent: [] as number[][], dealt: 0, taken: 0 };

  constructor(private leg: 0 | 1, seed: number, private pilotId: string) { this.random = seededRandom(seed ^ 0x76431); }

  afterStep(tick: number, pilot: Body, findRival: (id: string) => Body | undefined, decision?: ExchangeDecision) {
    if (this.finished || pilot.id !== this.pilotId) return;
    const rivalId = this.report.rivalId ?? decision?.target?.id;
    const rival = rivalId === undefined ? undefined : findRival(rivalId);
    if (this.report.start < 0) {
      if (this.pilotLife !== pilot.lifeId || !this.origin) {
        this.pilotLife = pilot.lifeId;
        this.origin = point(pilot);
      }
      if (!pilot.alive || !rival?.alive || rival.team === pilot.team || decision?.tick !== tick || decision.lifeId !== pilot.lifeId ||
          decision.target?.id !== rival.id || decision.target.lifeId !== rival.lifeId || decision.seen[0] !== 1 ||
          Math.hypot(pilot.x - this.origin[0], pilot.z - this.origin[2]) < 4) return;
      this.report.start = tick;
      this.report.rivalId = rival.id;
      this.rivalLife = rival.lifeId;
    }
    if (!pilot.alive || !rival?.alive || rival.id !== this.report.rivalId || pilot.lifeId !== this.pilotLife || rival.lifeId !== this.rivalLife || tick - this.report.start >= 5 * TICK_HZ) {
      this.finished = true;
      return;
    }
    // Paired fresh decisions keep the two bodies, the noticed cue, and the neural intent on one clock.
    if (decision?.tick === tick && decision.lifeId === pilot.lifeId) {
      this.report.pilot.push(point(pilot));
      this.report.rival.push(point(rival));
      // A different visible player or decoy cannot supply a cue about the selected rival.
      const offTarget = decision.seen[0] > 0 && (decision.target?.id !== rival.id || decision.target.lifeId !== rival.lifeId);
      this.report.seen.push(offTarget ? [-1, 0, 0, 0] : decision.seen);
      this.report.intent.push(decision.intent);
    }
  }

  hit(shooter: string, victim: string, damage: number) {
    if (this.finished || this.report.rivalId === null) return;
    if (shooter === this.pilotId && victim === this.report.rivalId) this.report.dealt += damage;
    if (shooter === this.report.rivalId && victim === this.pilotId) this.report.taken += damage;
  }

  movement(id: string, tick: number, means: readonly number[], std: readonly number[]): number[] | undefined {
    if (id !== this.report.rivalId || this.finished) return;
    if (tick >= this.nextDraw) {
      const scale = Math.sqrt(-2 * Math.log(1 - this.random()));
      const phase = 2 * Math.PI * this.random();
      const sign = this.leg === 0 ? 1 : -1;
      this.noise = [sign * scale * Math.cos(phase), sign * scale * Math.sin(phase)];
      // A frozen rival can commit briefly to its sampled input while the neural means still react
      // every decision. Opposite draws have the same marginal distribution across training starts.
      this.nextDraw = tick + Math.round(TICK_HZ * (.5 + .5 * this.random()));
    }
    return [means[2] + std[2] * this.noise[0], means[3] + std[3] * this.noise[1]];
  }
}
