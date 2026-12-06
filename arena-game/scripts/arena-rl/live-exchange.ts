// Trainer-only paired ordinary duels. The rival keeps its neural controller and its actual
// view of the match. Only its two movement samples differ briefly after natural contact.
import { seededRandom } from '../../shared/botNeuralControl.ts';
import { TICK_HZ } from '../../shared/content.ts';
import type { PlayerState } from '../../shared/sim.ts';

type Body = Pick<PlayerState, 'x' | 'y' | 'z' | 'lifeId' | 'alive'>;
type Point = [number, number, number];
const point = (p: Body): Point => [p.x, p.y, p.z];

export class LiveExchange {
  private origin?: Point;
  private pilotLife = -1;
  private rivalLife = -1;
  private finished = false;
  private noise: [number, number] = [0, 0];
  private nextDraw = 0;
  private readonly random: () => number;
  private damageAtStart = 0;
  private receivedAtStart = 0;
  readonly report = { start: -1, pilot: [] as Point[], rival: [] as Point[], seen: [] as number[][], intent: [] as number[][], dealt: 0, taken: 0 };

  constructor(private leg: 0 | 1, seed: number) { this.random = seededRandom(seed ^ 0x76431); }

  afterStep(tick: number, pilot: Body, rival: Body, obs: readonly number[] | undefined, move: readonly number[] | undefined, dealt: number, taken: number) {
    if (this.finished) return;
    if (this.report.start < 0) {
      if (this.pilotLife !== pilot.lifeId || !this.origin) {
        this.pilotLife = pilot.lifeId;
        this.origin = point(pilot);
      }
      if (!pilot.alive || !rival.alive || obs?.[0] !== 1 || Math.hypot(pilot.x - this.origin[0], pilot.z - this.origin[2]) < 4) return;
      this.report.start = tick;
      this.rivalLife = rival.lifeId;
      this.damageAtStart = dealt;
      this.receivedAtStart = taken;
    }
    this.report.dealt = dealt - this.damageAtStart;
    this.report.taken = taken - this.receivedAtStart;
    if (!pilot.alive || !rival.alive || pilot.lifeId !== this.pilotLife || rival.lifeId !== this.rivalLife || tick - this.report.start >= 5 * TICK_HZ) {
      this.finished = true;
      return;
    }
    // Fixed-time samples for sensor comparisons, and short polylines for equal-distance comparisons.
    if ((tick - this.report.start) % 6 === 0 && obs && move) {
      this.report.pilot.push(point(pilot));
      this.report.rival.push(point(rival));
      this.report.seen.push(obs.slice(0, 4));
      this.report.intent.push([...move]);
    }
  }

  movement(tick: number, means: readonly number[], std: readonly number[]): number[] | undefined {
    if (this.report.start < 0 || this.finished) return;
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
