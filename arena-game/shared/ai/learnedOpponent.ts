import { BOT_SKILL } from './bot.ts';
import { easyCombatModifiers } from './easyDifficulty.ts';
import weights from '../directPolicyV5.json';
import { neuralBotControl } from './botNeuralControl.ts';
import type { Controller } from '../match.ts';
import { parseNeuralPolicy, type NeuralPolicyModel } from './neuralPolicy.ts';

export function directPolicy(model?: NeuralPolicyModel | null): model is NeuralPolicyModel {
  return !!model && !model.synthetic && (model.version === 1 || model.version === 4 || model.version === 5);
}

export function bundledPolicy(raw: unknown): NeuralPolicyModel {
  const parsed = parseNeuralPolicy(raw);
  if (!directPolicy(parsed)) throw Error('Invalid bundled Arena policy');
  return parsed;
}
/** The self-play policy shipped with the game. Offline play uses it when no newer release is available. */
export const bundledOpponent = bundledPolicy(weights);

/** Release selection: a published model replaces the bundled one only if it is at least as new
 * (a later policy version, or the same version with the same or a later release number). */
export function currentRelease(model?: NeuralPolicyModel | null): model is NeuralPolicyModel {
  if (!directPolicy(model)) return false;
  if (model.version !== bundledOpponent.version) return model.version > bundledOpponent.version;
  return (model.release ?? 1) >= (bundledOpponent.release ?? 1);
}

/** One policy context per seat. Outside play, send only the current pose. An explicit
 * direct policy of any version is honoured, so paired research tools can still run older actors. */
export function learnedOpponent(model?: NeuralPolicyModel | null, difficulty: 'easy' | 'hard' = 'hard'): Controller {
  return opponentWithLaneRandom(model, undefined, difficulty);
}

/** Give paired fixtures a repeatable opening without changing action or perception sampling. */
export function opponentWithLaneRandom(model?: NeuralPolicyModel | null, laneRandom?: () => number, difficulty: 'easy' | 'hard' = 'hard'): Controller {
  const actor = neuralBotControl(directPolicy(model) ? model : bundledOpponent, undefined, undefined, laneRandom,
    difficulty === 'easy' ? easyCombatModifiers(BOT_SKILL.easy, BOT_SKILL.normal) : undefined);
  let seq = 0;
  return {
    think(match, id) {
      const me = match.player(id)!;
      const input = {
        seq: ++seq, view: match.tick, yaw: me.yaw, pitch: me.pitch,
        mx: 0, mz: 0, buttons: 0, weapon: me.weaponSlot
      };
      if (me.alive && match.phase === 'live') return actor.apply(match, me, input);
      actor.reset();
      return input;
    }
  };
}
