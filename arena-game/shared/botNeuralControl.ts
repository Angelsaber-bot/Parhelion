import { botGunRecoil } from './aimRecoil.ts';
import { CHARACTERS, WEAPONS, loadoutWeapon } from './content.ts';
import { addSmokeDepths, explorationScene, EXPLORATION_TICKS, visibleSmokeDepths } from './exploration.ts';
import { botObserver } from './botObservation.ts';
import { humanObservation, wrapAngle, type CombatContact } from './humanCombat.ts';
import type { Match } from './match.ts';
import { createNeuralPolicy, decisionTicks, type NeuralPolicyModel } from './neuralPolicy.ts';
import { BTN, type Input, type PlayerState } from './sim.ts';

const EDGE_BUTTONS = BTN.JUMP | BTN.DASH | BTN.RELOAD | BTN.THROW;
const BUTTONS = [BTN.FIRE, BTN.JUMP, BTN.DASH, BTN.SHIELD, BTN.RELOAD, BTN.CROUCH, BTN.THROW];

export interface NeuralAction {
  axes: readonly number[]; // Four unsquashed camera and movement controls.
  buttons: number; // Same mask as a player's Input.
  weapon: number;
}

type SelectAction = (observation: number[], logits: number[], firstInLife: boolean) => NeuralAction;

export function greedyAction(_observation: number[], logits: number[]): NeuralAction {
  const buttons = BUTTONS.reduce((mask, button, i) => logits[4 + i] > 0 ? mask | button : mask, 0);
  let weapon = 0;
  for (let i = 1; i < 3; i++) if (logits[11 + i] > logits[11 + weapon]) weapon = i;
  return { axes: logits, buttons, weapon };
}

export function seededRandom(seed = Math.random() * 4294967296) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Version 5 keeps a little of its training exploration when it plays: aim noise and sampled keys. */
export function playAction(play: { axisStd: number; sample: boolean; keys?: number; threshold?: number }, random: () => number): SelectAction {
  return (observation, logits) => {
    if (!play.sample) {
      const action = greedyAction(observation, logits);
      if (!play.keys) return action;
      let buttons = action.buttons & ~play.keys;
      BUTTONS.forEach((button, i) => {
        if (!(play.keys! & button)) return;
        const p = 1 / (1 + Math.exp(-logits[4 + i]));
        if (play.threshold !== undefined ? p > play.threshold : random() < p) buttons |= button;
      });
      return { ...action, buttons };
    }
    const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
    const axes = logits.slice(0, 4).map(mean => mean + play.axisStd * normal());
    let buttons = 0;
    BUTTONS.forEach((button, i) => { if (random() < 1 / (1 + Math.exp(-logits[4 + i]))) buttons |= button; });
    const slots = logits.slice(11, 14), peak = Math.max(...slots);
    const weights = slots.map(v => Math.exp(v - peak)), total = weights.reduce((a, b) => a + b, 0);
    let ticket = random() * total, weapon = 0;
    while (weapon < 2 && ticket >= weights[weapon]) { ticket -= weights[weapon]; weapon++; }
    return { axes, buttons, weapon };
  };
}

/** Structured and rendered actors both emit ordinary player controls at the same cadence. */
export function applyNeuralAction(input: Input, me: PlayerState, raw: NeuralAction, choose: boolean): Input {
  const selected = WEAPONS[loadoutWeapon(me.loadout, raw.weapon)];
  // Guard reads the held key during startup as well as while blocking.
  const holdingGuard = CHARACTERS[me.char].ability === 'guard' &&
    (me.ability.phase === 'windup' || me.ability.phase === 'guard');
  const edge = EDGE_BUTTONS | (selected.auto && selected.kind === 'gun' ? 0 : BTN.FIRE) |
    (holdingGuard ? 0 : BTN.SHIELD);
  input.yaw = wrapAngle(me.yaw + Math.tanh(raw.axes[0]) * .9 / EXPLORATION_TICKS);
  input.pitch = Math.max(-1.45, Math.min(1.45, me.pitch + Math.tanh(raw.axes[1]) * .55 / EXPLORATION_TICKS));
  input.mx = Math.tanh(raw.axes[2]);
  input.mz = Math.tanh(raw.axes[3]);
  input.buttons = choose ? raw.buttons : raw.buttons & ~edge;
  input.weapon = raw.weapon;
  return input;
}

/** Repeatable per seat: paired evaluations and replays see the same noticing times and sampled keys. */
function seatSeed(id: string) {
  let seed = 2166136261;
  for (let i = 0; i < id.length; i++) seed = Math.imul(seed ^ id.charCodeAt(i), 16777619);
  return seed >>> 0;
}

/** Version 5: the body, route, hearing and HUD observer, at the model's own decision interval. */
function directControlV5(model: NeuralPolicyModel, selectAction: SelectAction | undefined, seeded: (() => number) | undefined) {
  const policy = createNeuralPolicy(model);
  const recoil = botGunRecoil();
  const interval = decisionTicks(model);
  let random = seeded;
  let choose: SelectAction | undefined, observer: ReturnType<typeof botObserver> | undefined;
  let life = -1, next = -1;
  let action: NeuralAction = { axes: [0, 0, 0, 0], buttons: 0, weapon: 0 };
  function reset() {
    if (life === -1) return;
    policy.reset(); observer?.reset();
    life = next = -1;
  }
  return {
    reset,
    apply(match: Match, me: PlayerState, input: Input): Input {
      if (!observer) {
        random ??= seededRandom(seatSeed(me.id));
        choose = selectAction ?? (model.play ? playAction(model.play, random) : greedyAction);
        observer = botObserver(random);
      }
      if (life !== me.lifeId) { reset(); life = me.lifeId; }
      observer.tick(match, me);
      const deciding = match.tick >= next;
      if (deciding) {
        const features = observer.observe(match, me);
        action = choose!(features, policy.think(features), next === -1);
        next = match.tick + interval;
      }
      applyNeuralAction(input, me, action, deciding);
      recoil(me, input);
      observer.turned(wrapAngle(input.yaw - me.yaw), input.pitch - me.pitch);
      return input;
    },
  };
}

/** Use the same observations, actuator limits and decision interval in the live game and RL rollouts. */
export function neuralBotControl(model: NeuralPolicyModel, selectAction?: SelectAction, random?: () => number) {
  if (model.version === 5) return directControlV5(model, selectAction, random);
  const select = selectAction ?? greedyAction;
  const policy = createNeuralPolicy(model);
  const recoil = model.version === 4 ? botGunRecoil() : undefined;
  let life = -1, next = -1, bearing = 0, seenAt = -Infinity;
  let prior: [number, number] = [0, 0];
  let action: NeuralAction = { axes: [0, 0, 0, 0], buttons: 0, weapon: 0 };

  function reset() {
    if (life === -1) return;
    policy.reset();
    life = next = -1;
    seenAt = -Infinity;
    prior = [0, 0];
  }

  return {
    reset,
    apply(match: Match, me: PlayerState, input: Input): Input {
      if (life !== me.lifeId) {
        reset(); life = me.lifeId;
      }
      const choose = match.tick >= next;
      const contacts: CombatContact[] = [];
      for (const { state } of match.slots.values()) {
        if (state.alive && state.team !== me.team) contacts.push({ team: state.team, crouched: state.crouched, feet: [state.x, state.y, state.z] });
      }
      for (const decoy of match.heroes.decoys()) contacts.push({ team: decoy.team, crouched: decoy.crouched, feet: [decoy.x, decoy.y, decoy.z] });
      const observation = humanObservation(match.map, me, contacts, (from, to) => match.heroes.visible(from, to), prior,
        undefined, undefined, (from, to) => match.heroes.visible(from, to, true));
      if (observation[0]) { bearing = me.yaw + observation[1]; seenAt = match.tick; }
      if (choose) {
        const scene = explorationScene(match.map, me, [bearing, match.tick - seenAt]);
        if (model.version === 4) addSmokeDepths(scene, visibleSmokeDepths(match.map, me, match.smokes, match.shields));
        const features = [...observation, ...scene];
        action = select(features, policy.think(features), next === -1);
        next = match.tick + EXPLORATION_TICKS;
      }
      applyNeuralAction(input, me, action, choose);
      recoil?.(me, input);
      prior = [wrapAngle(input.yaw - me.yaw), input.pitch - me.pitch];
      return input;
    },
  };
}
