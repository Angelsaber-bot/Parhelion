import type { BotSkill } from './bot.ts';
import { BTN, type Input } from '../sim.ts';

/** Apply only combat handicaps; perception, route choice, memory and collision probes keep running. */
export function easyCombatModifiers(easy: BotSkill, baseline: BotSkill) {
  let contactSince = -1, decisions = 0, advanced = false;
  return {
    reset() { contactSince = -1; decisions = 0; advanced = false; },
    apply(input: Input, tick: number, contact: boolean, deciding: boolean) {
      if (!contact) { contactSince = -1; return input; }
      if (contactSince < 0) contactSince = tick;
      if (deciding) advanced = ++decisions % 3 === 0;
      if (tick - contactSince < easy.reaction - baseline.reaction) input.buttons &= ~BTN.FIRE;
      // Smooth, bounded error avoids changing random draws made by the learned actor.
      const error = easy.aimError - baseline.aimError;
      input.yaw += (Math.sin(tick * .071) - Math.sin((tick - 1) * .071)) * error;
      input.pitch = Math.max(-1.45, Math.min(1.45, input.pitch + (Math.cos(tick * .053) - Math.cos((tick - 1) * .053)) * error * .6));
      input.mx *= .8;
      input.mz *= input.mz > 0 ? .72 : .9;
      if (!advanced) input.buttons &= ~(BTN.DASH | BTN.JUMP | BTN.SHIELD | BTN.THROW);
      return input;
    }
  };
}
