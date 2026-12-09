import type { easyCombatModifiers } from './easyDifficulty.ts';
import { lineOfSight, type Vec3 } from '../physics/map.ts';
import fragPitch from '../fragAim.json';
import { smokeExampleFor, type SmokeExample } from '../training/utilityImitation.ts';
import { botGunRecoil } from '../combat/aimRecoil.ts';
import { CHARACTERS, WEAPONS, loadoutWeapon } from '../content.ts';
import { addSmokeDepths, explorationScene, EXPLORATION_TICKS, visibleSmokeDepths } from './exploration.ts';
import { botObserver, V5_RING, V5_FEATURES, type ObservationSettings } from './botObservation.ts';
import { humanObservation, wrapAngle, type CombatContact } from '../combat/humanCombat.ts';
import type { Match } from '../match.ts';
import {
  createNeuralPolicy,
  decisionTicks,
  featureCount,
  type NeuralPolicyModel,
  type PlayMode
} from './neuralPolicy.ts';
import { BTN, type Input, type PlayerState } from '../sim.ts';

const EDGE_BUTTONS = BTN.JUMP | BTN.DASH | BTN.RELOAD | BTN.THROW;
const BUTTONS = [BTN.FIRE, BTN.JUMP, BTN.DASH, BTN.SHIELD, BTN.RELOAD, BTN.CROUCH, BTN.THROW];

export interface NeuralAction {
  axes: readonly number[]; // Four unsquashed camera and movement controls.
  buttons: number; // Same mask as a player's Input.
  weapon: number;
}

/** `observation` is what the model read; `full` is the whole version 5 observation it was cut from (training tools
 * record it, so labels and inputs come from the same perception draw and the same tick). */
type SelectAction = (observation: number[],
  logits: number[],
  firstInLife: boolean,
  full?: readonly number[]) => NeuralAction;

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

const CURRENT_SLOT = V5_FEATURES.indexOf('slot.0');

/** Keep the held weapon slot (the HUD one-hot) unless the likeliest other slot's probability passes `cutoff`. */
export function slotChoice(observation: readonly number[], logits: readonly number[], cutoff: number): number {
  let current = 0;
  for (let i = 1; i < 3; i++) if (observation[CURRENT_SLOT + i] > observation[CURRENT_SLOT + current]) current = i;
  const slots = logits.slice(11, 14), peak = Math.max(...slots);
  const weights = slots.map(v => Math.exp(v - peak)), total = weights.reduce((a, b) => a + b, 0);
  let best = -1;
  for (let i = 0; i < 3; i++) if (i !== current && (best < 0 || weights[i] > weights[best])) best = i;
  return weights[best] / total > cutoff ? best : current;
}

/** Version 5 keeps a little of its training exploration when it plays: aim noise and sampled keys. A swap or a
 * throw the policy makes "soon" is spread over several decisions, each with a moderate probability that greedy
 * play would never act on, so play can instead act once a key's or a slot's probability passes a cut-off. */
export function playAction(play: PlayMode, random: () => number, sampleMovement = false): SelectAction {
  let crouchTicket = 0, crouchTicks = 0;
  return (observation, logits) => {
    if (!play.sample) {
      const action = greedyAction(observation, logits);
      let { buttons, weapon } = action;
      if (play.keys) {
        buttons &= ~play.keys;
        BUTTONS.forEach((button, i) => {
          if (!(play.keys! & button)) return;
          const p = 1 / (1 + Math.exp(-logits[4 + i]));
          const cutoff = play.thresholds?.[i] ?? play.threshold;
          if (cutoff !== undefined ? p > cutoff : random() < p) buttons |= button;
        });
      }
      if (sampleMovement) {
        buttons &= ~(BTN.JUMP | BTN.DASH | BTN.CROUCH);
        // Sampling the learned key probabilities retains low-frequency traversal actions.
        // Reuse the crouch quantile briefly so a held stance lasts across decisions.
        const moving = Math.min(1, Math.hypot(Math.tanh(logits[2]), Math.tanh(logits[3])));
        const nearby = 1 - Math.min(...observation.slice(RING_START, RING_START + V5_RING));
        const activity = moving * Math.max(nearby, observation[0]);
        const temperature = 1 + .65 * activity;
        // The two traversal keys also share the actor's exploration while moving in open space.
        // Stance keeps its original calibration and all key preferences still come from its logits.
        const travelTemperature = Math.max(temperature, 1 + 2.5 * Math.max(moving, observation[0]));
        if (random() < 1 / (1 + Math.exp(-logits[5] / travelTemperature))) buttons |= BTN.JUMP;
        if (random() < 1 / (1 + Math.exp(-.72 * logits[6] / travelTemperature))) buttons |= BTN.DASH;
        if (crouchTicks === 0) { crouchTicket = random(); crouchTicks = 4; }
        crouchTicks--;
        if (crouchTicket < 1 / (1 + Math.exp(-.72 * logits[9] / temperature))) buttons |= BTN.CROUCH;
      }
      if (play.slot !== undefined) weapon = slotChoice(observation, logits, play.slot);
      return { ...action, buttons, weapon };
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
const roundSeeds = new WeakMap<object, number>();

function seatSeed(id: string) {
  let seed = 2166136261;
  for (let i = 0; i < id.length; i++) seed = Math.imul(seed ^ id.charCodeAt(i), 16777619);
  return seed >>> 0;
}

/** A pinned replay uses the same seat seed across matches. Live seats share a fresh round seed
 * and mix in their own ID so recreating a controller in the same round reproduces its draws. */
function playSeed(round: object, id: string, pinned: boolean) {
  if (pinned) return seatSeed(id);
  let salt = roundSeeds.get(round);
  if (salt === undefined) {
    salt = Math.floor(Math.random() * 4294967296);
    roundSeeds.set(round, salt);
  }
  return (salt ^ seatSeed(id)) >>> 0;
}

const RING_START = V5_FEATURES.indexOf('ring.0');
const MEMORY_SIN = V5_FEATURES.indexOf('memory.sin');
const FRONT_SIN = V5_FEATURES.indexOf('front.sin');

/** Compare the two movements proposed by the trained actor in the current view.
 * Rays, bearings and movement are all camera-relative. Only the coming decision is scored. */
function movementScore(output: ArrayLike<number>,
  observed: readonly number[],
  match: Match,
  me: PlayerState,
  contact: Vec3 | null,
  yaw: number,
  observer: ReturnType<typeof botObserver>) {
  const side = Math.tanh(output[2]), forward = Math.tanh(output[3]);
  const speed = Math.hypot(side, forward);
  if (speed < .01) return 0;
  const angle = Math.atan2(-side, forward) + Math.tanh(yaw) * .225;
  const ray = (angle / (2 * Math.PI) * V5_RING + V5_RING) % V5_RING;
  const i = Math.floor(ray), frac = ray - i;
  const clear = observed[RING_START + i] * (1 - frac) + observed[RING_START + (i + 1) % V5_RING] * frac;
  const memory = observed[MEMORY_SIN + 3];
  const alignment = (offset: number) => Math.sin(angle) * observed[offset] + Math.cos(angle) * observed[offset + 1];
  let cover = 0;
  const reach = Math.min(3, clear * 4) * Math.min(1, speed);
  const x = me.x - Math.sin(me.yaw + angle) * reach, z = me.z - Math.cos(me.yaw + angle) * reach;
  if (contact && clear > .25) {
    const eye = me.y + (output[9] > 0 ? 1.05 : 1.6);
    const middle: Vec3 = [(me.x + x) / 2, eye, (me.z + z) / 2];
    const shielded = !lineOfSight(match.map, contact, [x, eye, z]);
    const flank = Math.round(ray) + V5_RING;
    const beside = 1 - Math.min(observed[RING_START + (flank + V5_RING / 4) % V5_RING],
      observed[RING_START + (flank - V5_RING / 4) % V5_RING]);
    cover = Number(shielded) * (1 + clear * beside) + .5 * Number(!lineOfSight(match.map, contact, middle));
  }
  // Displacement across a perceived target's bearing can accompany the native aim.
  // Discount directions that the body probes say are obstructed.
  const lateral = observed[0] * clear * Math.abs(Math.sin(angle - observed[1]));
  return Math.min(1, speed) * (lateral + observer.exposureScore(match, me, x, z) + cover + clear + .5 * (memory * alignment(MEMORY_SIN) + (1 - memory) * alignment(FRONT_SIN)));
}

function observeSettings(model: NeuralPolicyModel,
  seeded: (() => number) | undefined,
  laneRandom?: () => number): ObservationSettings {
  const options = model.observe;
  if (!options) return {};
  const liveSearchFront = model.release === 8 && options.memory === 'match' && (options.lanes ?? 0) > 1;
  return {
    ...(options.lanes &&
      !liveSearchFront ? { openingLanes: options.lanes } : {}),
    ...(options.memory === 'match' ? { matchMemory: true } : {}),
    lanesPerLife: options.lanesPerLife === true ||
      liveSearchFront,
    reacquired: options.reacquired === true ||
      liveSearchFront,
    liveSearchFront,
    laneRandom: laneRandom ??
      (seeded ? undefined : Math.random)
  };
}

/** Version 5: the body, route, hearing and HUD observer, at the model's own decision interval. */
function directControlV5(model: NeuralPolicyModel,
  selectAction: SelectAction | undefined,
  seeded: (() => number) | undefined,
  laneRandom?: () => number,
  easy?: ReturnType<typeof easyCombatModifiers>) {
  const policy = createNeuralPolicy(model);
  const recoil = botGunRecoil();
  const interval = decisionTicks(model);
  // Weights of an earlier release read only the inputs that existed when they were trained.
  const inputs = featureCount(model);
  let round: object | undefined;
  let choose: SelectAction | undefined, observer: ReturnType<typeof botObserver> | undefined;
  let liveNavigation = false, rotated = false, lateralHistory = 0;
  let smokeExamples: readonly SmokeExample[] = [];
  let releaseAim: { yaw: number; pitch: number } | undefined;
  let lastContact: Vec3 | null = null, lastContactAt = -Infinity;
  let throwUntil = -1, combatContact = false;
  let draw = Math.random;
  let life = -1, next = -1, first = true;
  let action: NeuralAction = { axes: [0, 0, 0, 0], buttons: 0, weapon: 0 };
  function reset() {
    if (life === -1) return;
    easy?.reset(); combatContact = false;
    policy.reset(); observer?.reset(); lateralHistory = 0; lastContact = null; lastContactAt = -Infinity;
    life = next = -1; first = true; throwUntil = -1; releaseAim = undefined;
  }
  return {
    reset,
    /** The route plan the observer follows and its flank counts (training tools pay progress along the plan). */
    flanks: () => observer?.flanks(),
    apply(match: Match, me: PlayerState, input: Input): Input {
      if (!observer || round !== match.roundKey) {
        reset();
        round = match.roundKey;
        const random = seeded ?? seededRandom(playSeed(round, me.id, laneRandom !== undefined));
        const settings = observeSettings(model, seeded, laneRandom);
        liveNavigation = settings.liveSearchFront === true;
        smokeExamples = match.personalSmoke?.() ?? [];
        choose = selectAction ?? (model.play ? playAction(model.play, random, liveNavigation) : greedyAction);
        draw = laneRandom ?? random;
        observer = botObserver(random, { ...settings, ...(easy ? { slowNotice: 1 } : {}), routes: liveNavigation ? 0 : model.play?.routes ?? 0 });
      }
      if (life !== me.lifeId) { reset(); life = me.lifeId; }
      observer.tick(match, me);
      const deciding = match.tick >= next;
      if (deciding) {
        const observed = observer.observe(match, me);
        combatContact = observed[0] === 1;
        const features = observed.length > inputs ? observed.slice(0, inputs) : observed;
        // Only a clear perceived contact supplies a viewpoint for testing nearby cover.
        const range = observed[3] * 45, bearing = me.yaw + observed[1];
        if (observed[0] === 1) {
          lastContact = [me.x - Math.sin(bearing) * range,
          me.y + (me.crouched ? 1.05 : 1.6) + Math.tan(me.pitch + observed[2]) * range,
          me.z - Math.cos(bearing) * range];
          lastContactAt = match.tick;
        }
        const contact = match.tick - lastContactAt <= 120 ? lastContact : null;
        // Track recent side travel relative to the perceived target. An opposite-side
        // proposal becomes more attractive after a sustained strafe, while clearance
        // and cover still count when the alternative would run into an obstacle.
        const across = (me.vx * Math.cos(bearing) - me.vz * Math.sin(bearing)) / 6;
        lateralHistory = observed[0] === 1 ? .85 * lateralHistory + .15 * Math.max(-1, Math.min(1, across)) : 0;
        const logits = policy.think(features, liveNavigation ? (native, alternative) => {
          const lateralVelocity = (out: ArrayLike<number>) => Math.tanh(out[2]) * Math.cos(observed[1]) + Math.tanh(out[3]) * Math.sin(observed[1]);
          const reversal = lateralHistory * (lateralVelocity(native) - lateralVelocity(alternative));
          const advantage = 2 * reversal + movementScore(alternative,
            observed,
            match,
            me,
            contact,
            contact ? native[0] : alternative[0],
            observer!) - movementScore(native, observed, match, me, contact, native[0], observer!);
          // Break a first-decision tie without oscillating between similar controls.
          if (Math.abs(advantage) > .12) rotated = advantage > 0;
          else if (first) rotated = draw() < .5;
          return rotated;
        } : observer.reverseFrame(), liveNavigation && contact !== null);
        action = choose!(features, logits, first, observed);
        if (liveNavigation &&
          me.utilityCharges > 0 &&
          !me.utilityLock &&
          (action.buttons & BTN.THROW ||
            throwUntil >= match.tick)) {
          if (me.utility === 'smoke') releaseAim = smokeExampleFor(smokeExamples, me);
          else if (observed[0] === 1) {
            const range = observed[3] * 45;
            const pitch = fragPitch[Math.round(range)];
            if (pitch !== undefined) releaseAim = {
              yaw: wrapAngle(me.yaw + observed[1]),
              pitch: Math.max(-1.4, Math.min(1.4, pitch + me.pitch + observed[2]))
            };
            else releaseAim = undefined;
          } else releaseAim = undefined;
          if (releaseAim && throwUntil < match.tick) throwUntil = match.tick + interval * 6;
        }
        first = false;
        next = match.tick + interval;
      }
      applyNeuralAction(input, me, action, deciding);
      if (releaseAim && match.tick <= throwUntil && !me.utilityLock && me.utilityCharges > 0) {
        const yaw = wrapAngle(releaseAim.yaw - me.yaw), pitch = releaseAim.pitch - me.pitch;
        input.yaw = wrapAngle(me.yaw + Math.max(-.075, Math.min(.075, yaw)));
        input.pitch = me.pitch + Math.max(-.046, Math.min(.046, pitch));
        input.buttons &= ~(BTN.THROW | BTN.FIRE);
        if (Math.abs(yaw) <= .075 && Math.abs(pitch) <= .046) {
          input.buttons |= BTN.THROW;
          releaseAim = undefined; throwUntil = -1;
        }
      }
      easy?.apply(input, match.tick, combatContact, deciding);
      recoil(me, input);
      observer.turned(wrapAngle(input.yaw - me.yaw), input.pitch - me.pitch);
      return input;
    },
  };
}

/** Use the same observations, actuator limits and decision interval in the live game and RL rollouts. */
export function neuralBotControl(model: NeuralPolicyModel,
  selectAction?: SelectAction,
  random?: () => number,
  laneRandom?: () => number,
  easy?: ReturnType<typeof easyCombatModifiers>) {
  if (model.version === 5) return directControlV5(model, selectAction, random, laneRandom, easy);
  const select = selectAction ?? greedyAction;
  const policy = createNeuralPolicy(model);
  const recoil = model.version === 4 ? botGunRecoil() : undefined;
  let life = -1, next = -1, bearing = 0, seenAt = -Infinity;
  let prior: [number, number] = [0, 0];
  let action: NeuralAction = { axes: [0, 0, 0, 0], buttons: 0, weapon: 0 };

  function reset() {
    if (life === -1) return;
    easy?.reset();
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
        if (state.alive &&
          state.team !== me.team) contacts.push({ team: state.team, crouched: state.crouched, feet: [state.x, state.y, state.z] });
      }
      for (const decoy of match.heroes.decoys()) contacts.push({ team: decoy.team, crouched: decoy.crouched, feet: [decoy.x, decoy.y, decoy.z] });
      const observation = humanObservation(match.map,
        me,
        contacts,
        (from,
          to) => match.heroes.visible(from, to),
        prior,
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
      easy?.apply(input, match.tick, observation[0] === 1, choose);
      recoil?.(me, input);
      prior = [wrapAngle(input.yaw - me.yaw), input.pitch - me.pitch];
      return input;
    },
  };
}
