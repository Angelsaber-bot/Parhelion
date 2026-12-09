import { wrapAngle } from '../../shared/combat/humanCombat.ts';

/** Training credit for actually turning to search a clear opening. Each angular improvement is available
 * only once per life. Reaching a sightline or passing a stationary target with the camera fixed cannot earn it. */
export class WaitingSearchTurn {
  private bestError = Math.PI;
  private previousClearYaw: number | undefined;

  step(yaw: number, clearBearing?: number): number {
    if (clearBearing === undefined) {
      this.previousClearYaw = undefined;
      return 0;
    }
    const error = Math.abs(wrapAngle(clearBearing - yaw));
    const previousError = this.previousClearYaw === undefined ? error : Math.abs(wrapAngle(clearBearing - this.previousClearYaw));
    // Holding the old yaw at the CURRENT position removes gains caused by translation. The historical
    // record also prevents a look-away/look-back loop or a repeated peek from generating more reward.
    const gain = Math.max(0, Math.min(this.bestError, previousError) - error) / Math.PI;
    this.bestError = Math.min(this.bestError, error);
    this.previousClearYaw = yaw;
    return gain;
  }
}
