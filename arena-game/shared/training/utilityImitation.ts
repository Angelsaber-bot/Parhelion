import { wrapAngle } from '../combat/humanCombat.ts';
import type { Vec3 } from '../physics/map.ts';
import type { PlayerState } from '../sim.ts';

/** A completed personal game demonstration, expressed in this map's coordinates. */
export interface SmokeExample { origin: Vec3; dir: Vec3; carry: [number, number]; landing: Vec3 }

export function smokeExampleFor(examples: readonly SmokeExample[], me: PlayerState) {
  let best = 1, choice: { yaw: number; pitch: number } | undefined;
  for (const sample of examples) {
    const dx = me.x - sample.origin[0], dz = me.z - sample.origin[2];
    const yaw = Math.atan2(-sample.dir[0], -sample.dir[2]);
    const error = Math.hypot(dx, dz) / 3 + Math.abs(me.y + 1.35 - sample.origin[1]) / 2 +
      Math.abs(wrapAngle(yaw - me.yaw)) / .85 + Math.hypot(me.vx - sample.carry[0], me.vz - sample.carry[1]) / 8;
    if (error >= best) continue;
    best = error;
    const oldBearing = Math.atan2(sample.origin[0] - sample.landing[0], sample.origin[2] - sample.landing[2]);
    const newBearing = Math.atan2(me.x - sample.landing[0], me.z - sample.landing[2]);
    choice = { yaw: wrapAngle(yaw + wrapAngle(newBearing - oldBearing)), pitch: Math.asin(sample.dir[1]) };
  }
  return choice;
}
