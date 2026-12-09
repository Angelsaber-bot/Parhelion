import { CHARACTERS, WEAPONS } from '../content.ts';
import { playerHitbox } from './hit.ts';
import type { ArenaMap, Vec3 } from '../physics/map.ts';
import { BTN, forward, playerEye, type PlayerState } from '../sim.ts';

export const HUMAN_FEATURES = [
  'contact', 'targetYaw', 'targetPitch', 'distance', 'targetCrouched', 'health',
  'forwardSpeed', 'strafeSpeed', 'ammo', 'reload', 'fireCooldown', 'previousTrigger',
  'grounded', 'crouched', 'automatic', 'weaponRange', 'previousYaw', 'previousPitch',
] as const;

export const wrapAngle = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));
const bounded = (x: number, scale: number) => Math.max(-1, Math.min(1, x / scale));

export interface CombatContact { id?: string; team: PlayerState['team']; crouched: boolean; feet: Vec3 }

/** Only include contacts inside the player's view and unobstructed by the round's visibility rules. */
export function humanObservation(
  map: ArenaMap, me: PlayerState, contacts: readonly CombatContact[], canSee: (from: Vec3, to: Vec3) => boolean,
  priorTurn: readonly [number, number], verticalFov = 78 * Math.PI / 180, aspect = 16 / 9,
  thinGlimpse?: (from: Vec3, to: Vec3) => boolean, selected?: (contact: CombatContact) => void,
): number[] {
  const eye: Vec3 = [me.x, me.y + playerEye(map, me), me.z];
  const hfov = Math.atan(Math.tan(verticalFov / 2) * aspect);
  let found: CombatContact | undefined, yaw = 0, pitch = 0, distance = 0, best = Infinity, confidence = 0;
  for (const contact of contacts) {
    if (contact.team === me.team) continue;
    const [x, y, z] = contact.feet;
    const head = y + playerHitbox(contact.crouched).headY;
    const chest = y + (contact.crouched ? .65 : 1.1);
    const dx = x - me.x, dz = z - me.z;
    const horizontal = Math.hypot(dx, dz);
    const dyaw = wrapAngle(Math.atan2(-dx, -dz) - me.yaw);
    const dpitch = Math.atan2((head + chest) / 2 - eye[1], horizontal) - me.pitch;
    if (Math.abs(dyaw) > hfov || Math.abs(dpitch) > verticalFov / 2) continue;
    const score = Math.hypot(dyaw, dpitch) + horizontal * .002;
    const chestPoint: Vec3 = [x, chest, z], headPoint: Vec3 = [x, head, z];
    const clear = canSee(eye, chestPoint) || canSee(eye, headPoint);
    // Give clear contacts priority. A faint silhouette conveys a screen region, not exact targeting data.
    const rank = score + (clear ? 0 : 2);
    if (rank >= best) continue;
    let glimpse = !clear && (thinGlimpse?.(eye, chestPoint) || thinGlimpse?.(eye, headPoint));
    // A partly exposed torso supplies only the same coarse cue as a thin veil.
    // Test points inside the hit volume through the same wall, shield and smoke checks.
    if (!clear && !glimpse && thinGlimpse && horizontal > .01) {
      const radius = playerHitbox(contact.crouched).bodyRadius * .8;
      glimpse = [-1, 1].some(side => {
        const edge: Vec3 = [x - side * dz * radius / horizontal, chest, z + side * dx * radius / horizontal];
        return thinGlimpse(eye, edge);
      });
    }
    if (!clear && !glimpse) continue;
    best = rank;
    found = contact;
    confidence = clear ? 1 : .5;
    yaw = clear ? dyaw : Math.round(dyaw / .15) * .15;
    pitch = clear ? dpitch : Math.round(dpitch / .15) * .15;
    distance = clear ? horizontal : Math.round(horizontal / 3) * 3;
  }
  if (found) selected?.(found);
  const [fx, fz] = forward(me.yaw);
  const weapon = WEAPONS[me.weapon];
  return [
    confidence, yaw, pitch, bounded(distance, 45), Number(confidence === 1 && found?.crouched),
    me.hp / CHARACTERS[me.char].hp, bounded(me.vx * fx + me.vz * fz, 8), bounded(-me.vx * fz + me.vz * fx, 8),
    me.ammo[me.weapon] / Math.max(1, weapon.mag), Number(me.reload > 0), bounded(me.fireCd, 100),
    Number(!!(me.prevButtons & BTN.FIRE)), Number(me.grounded), Number(me.crouched), Number(weapon.auto),
    bounded(weapon.falloffStart, 80), bounded(priorTurn[0], .4), bounded(priorTurn[1], .4),
  ];
}

export interface HumanCombatModel {
  version: 1;
  rulesVersion: number;
  features: readonly string[];
  offsets: number[];
  weights: number[][];
  bias: number[];
  output: number[][];
  outputBias: number[];
  centers: [number[], number[]];
}

export interface HumanTurn { yaw: number; pitch: number; fire: boolean }

export function humanCombatPolicy(model: HumanCombatModel, random: () => number) {
  const history: number[][] = [];
  const hidden = model.bias.slice();
  const logits = model.outputBias.slice();
  const depth = Math.max(...model.offsets) + 1;
  const yawBins = model.centers[0].length;
  const pitchBins = model.centers[1].length;

  function sample(start: number, centers: number[]) {
    let high = -Infinity, sum = 0;
    for (let i = 0; i < centers.length; i++) high = Math.max(high, logits[start + i]);
    for (let i = 0; i < centers.length; i++) {
      const probability = Math.exp(logits[start + i] - high);
      logits[start + i] = probability;
      sum += probability;
    }
    let draw = random() * sum;
    for (let i = 0; i < centers.length - 1; i++) {
      draw -= logits[start + i];
      if (draw < 0) return centers[i];
    }
    return centers[centers.length - 1];
  }

  return {
    reset: () => { history.length = 0; },
    think(features: number[]): HumanTurn {
      history.push(features);
      if (history.length > depth) history.shift();
      for (let h = 0; h < hidden.length; h++) {
        let activation = model.bias[h], index = 0;
        for (const lag of model.offsets) {
          const frame = history[Math.max(0, history.length - 1 - lag)];
          for (const value of frame) activation += value * model.weights[h][index++];
        }
        hidden[h] = Math.tanh(activation);
      }
      for (let i = 0; i < logits.length; i++) {
        let value = model.outputBias[i];
        for (let h = 0; h < hidden.length; h++) value += model.output[i][h] * hidden[h];
        logits[i] = value;
      }
      return {
        yaw: sample(0, model.centers[0]), pitch: sample(yawBins, model.centers[1]),
        fire: random() < 1 / (1 + Math.exp(-logits[yawBins + pitchBins])),
      };
    },
  };
}
