import { V5_FEATURES, V5_BASE_FEATURE_COUNT, V5_CLIMB_FEATURE_COUNT, V5_FEATURE_COUNT } from './botObservation.ts';
import { EXPLORATION_SCENE_SIZE } from './exploration.ts';
import { HUMAN_FEATURES } from '../combat/humanCombat.ts';
import { RULES_VERSION } from '../protocol.ts';

/** Observation width of policy versions 1-4. Version 5 adds the body, route, hearing and HUD block. */
export const NEURAL_FEATURE_COUNT = HUMAN_FEATURES.length + EXPLORATION_SCENE_SIZE;
export const NEURAL_OUTPUT_COUNT = 14;
export const NEURAL_POLICY_VERSION = 5;
/** Rules 44 changes Musashi's execution only. The released rules-43 actor has the same
 * observation schema and action meanings (including the hero ability button).
 * Keep this explicit compatibility entry; network peers still require exact rules parity. */
export const RELEASED_NEURAL_RULES_VERSION = 43;
export const DEFAULT_DECISION_TICKS = 12;
const NORM_EPSILON = 1e-5;
const MAX_MULTIPLIES = 4_000_000;

interface Linear {
  weight: number[][];
  bias: number[];
}

interface Norm {
  weight: number[];
  bias: number[];
}

interface Layer {
  norm1: Norm;
  qkv: Linear;
  attn: Linear;
  norm2: Norm;
  up: Linear;
  down: Linear;
}

export interface NeuralPolicyModel {
  version: 1 | 2 | 3 | 4 | 5;
  rulesVersion: number;
  synthetic?: true;
  controller?: 'perceptual-options-v1' | 'perceptual-options-v2' | 'learned-input-v1' | 'learned-input-v2';
  /** Version 5: simulation ticks between decisions (default 12). */
  interval?: number;
  /** Version 5: release number within the version (default 1). A newer release replaces an older one. */
  release?: number;
  /** Version 5 play mode. `sample`: axes add Gaussian noise and every key and the slot are sampled.
   * `keys`: a BTN mask sampled from the policy's own probability while everything else stays greedy
   * (an ability the policy uses "soon" has a moderate per-decision probability that greedy would never fire).
   * `threshold`: press those keys when their probability exceeds it instead of sampling (a lower greedy cut-off).
   * `thresholds`: the same cut-off per key, in the order fire, jump, dash, ability, reload, crouch, throw.
   * `slot`: switch to the likeliest other weapon slot once its probability exceeds this, else keep the current one.
   * `routes`: chance that a life plans a flank route instead of the shortest one (see ObservationSettings.routes). */
  play?: PlayMode;
  /** Version 5: observation options the release was trained with. `lanes`: a match's first approach follows one of
   * this many map routes, drawn at random (shared/ai/botObservation.ts openingLanes). `memory: 'match'`: where the enemy
   * was last seen is kept across deaths. Clients that do not know the field play the release without them. */
  observe?: ObserveOptions;
  /** Version 5: linear path from the newest observation straight to the outputs (wide and deep). */
  skip?: { weight: number[][] };
  /** Frozen residual trained on pre-contact navigation. Rows adjust yaw, strafe and advance. */
  routeHead?: { out: Linear; skip: { weight: number[][] } };
  context: number;
  width: number;
  heads: number;
  embed: Linear;
  position: number[][];
  layers: Layer[];
  norm: Norm;
  out: Linear;
}

export interface PlayMode {
  axisStd: number;
  sample: boolean;
  keys?: number;
  threshold?: number;
  thresholds?: number[];
  slot?: number;
  routes?: number
}

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const integer = (v: unknown,
  min: number,
  max: number): v is number => typeof v === 'number' &&
  Number.isInteger(v) &&
  v >= min &&
  v <= max;
const cutoff = (v: unknown): v is number => typeof v === 'number' && v > 0 && v < 1;

function playMode(play: unknown): PlayMode | undefined {
  if (!object(play) ||
    typeof play.sample !== 'boolean' ||
    typeof play.axisStd !== 'number' ||
    !(play.axisStd >= 0 &&
      play.axisStd <= 1)) return undefined;
  const { keys, threshold, thresholds, slot, routes } = play;
  if ((keys !== undefined && !integer(keys, 0, 127)) || (threshold !== undefined && !cutoff(threshold)) ||
    (thresholds !== undefined &&
      !(Array.isArray(thresholds) &&
        thresholds.length === 7 &&
        thresholds.every(cutoff))) ||
    (slot !== undefined &&
      !cutoff(slot)) ||
    (routes !== undefined &&
      !(typeof routes === 'number' &&
        routes >= 0 &&
        routes <= 1))) return undefined;
  return {
    axisStd: play.axisStd,
    sample: play.sample,
    ...(keys !== undefined ? { keys } : {}),
    ...(threshold !== undefined ? { threshold } : {}),
    ...(thresholds !== undefined ? { thresholds: [...thresholds] as number[] } : {}),
    ...(slot !== undefined ? { slot } : {}),
    ...(routes !== undefined ? { routes } : {})
  };
}

/** Observation width of a version 5 network: releases 1 to 3 read the inputs before the frag block. */
function v5Features(embed: unknown): number | undefined {
  if (!object(embed) || !Array.isArray(embed.weight) || !Array.isArray(embed.weight[0])) return undefined;
  const columns = embed.weight[0].length;
  return columns === V5_FEATURE_COUNT ||
    columns === V5_CLIMB_FEATURE_COUNT ||
    columns === V5_BASE_FEATURE_COUNT ? columns : undefined;
}

function vector(v: unknown, count: number): v is number[] {
  if (!Array.isArray(v) || v.length !== count) return false;
  for (const n of v) if (typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > 64) return false;
  return true;
}

function matrix(v: unknown, rows: number, cols: number): v is number[][] {
  if (!Array.isArray(v) || v.length !== rows) return false;
  for (const row of v) if (!vector(row, cols)) return false;
  return true;
}

function linear(v: unknown, rows: number, cols: number): v is Linear {
  return object(v) && vector(v.bias, rows) && matrix(v.weight, rows, cols);
}

function norm(v: unknown, size: number): v is Norm {
  return object(v) && vector(v.bias, size) && vector(v.weight, size);
}

export interface ObserveOptions {
  lanes?: number;
  memory?: 'life' | 'match';
  /** Fade the same-life route cue after a clearly seen opponent reappears in a new position. */
  reacquired?: true;
  /** Refresh the map's route proposal on respawn and retain any observed enemy memory. */
  lanesPerLife?: true;
}

function observeOptions(raw: unknown): ObserveOptions | undefined {
  if (!object(raw)) return undefined;
  const { lanes, memory, reacquired, lanesPerLife, ...rest } = raw;
  if (Object.keys(rest).length || (lanes !== undefined && !integer(lanes, 1, 4)) ||
    (memory !== undefined &&
      memory !== 'life' &&
      memory !== 'match') ||
    (reacquired !== undefined &&
      reacquired !== true) ||
    (lanesPerLife !== undefined && (lanesPerLife !== true || lanes === undefined))) return undefined;
  return {
    ...(lanes !== undefined ? { lanes: lanes as number } : {}),
    ...(memory !== undefined ? { memory: memory as 'life' | 'match' } : {}),
    ...(reacquired === true ? { reacquired } : {}), ...(lanesPerLife === true ? { lanesPerLife } : {})
  };
}

function readRouteHead(raw: unknown, width: number, features: number): NeuralPolicyModel['routeHead'] {
  if (!object(raw) ||
    !linear(raw.out, 3, width) ||
    !object(raw.skip) ||
    !matrix(raw.skip.weight, 3, features)) return undefined;
  return { out: { weight: raw.out.weight, bias: raw.out.bias }, skip: { weight: raw.skip.weight } };
}

/** Checks dimensions, rules compatibility, numeric parameters and the per-decision compute budget. */
export function parseNeuralPolicy(raw: unknown): NeuralPolicyModel | undefined {
  if (!object(raw)) return undefined;
  const {
    version,
    rulesVersion,
    synthetic,
    controller,
    context,
    width,
    heads,
    embed,
    position,
    layers,
    norm: finalNorm,
    out,
    interval,
    play,
    skip,
    release,
    observe,
    routeHead } = raw;
  if (version !== 1 &&
    version !== 2 &&
    version !== 3 &&
    version !== 4 &&
    version !== NEURAL_POLICY_VERSION) return undefined;
  const controllers = [undefined,
    undefined,
    'perceptual-options-v1',
    'perceptual-options-v2',
    'learned-input-v1',
    'learned-input-v2'] as const;
  const expectedController = controllers[version];
  if (controller !== expectedController) return undefined;
  if ((rulesVersion !== RULES_VERSION && !(version === 5 && rulesVersion === RELEASED_NEURAL_RULES_VERSION)) ||
    (synthetic !== undefined &&
      synthetic !== true) ||
    !integer(context, 1, 16) ||
    !integer(width, 2, 128) ||
    !integer(heads, 1, 8) ||
    width % heads ||
    !Array.isArray(layers) ||
    layers.length < 1 ||
    layers.length > 6) return undefined;
  if (version === 5 ? !integer(interval, 2, 24) : interval !== undefined) return undefined;
  if (release !== undefined && (version !== 5 || !integer(release, 1, 1_000_000))) return undefined;
  const mode = play === undefined ? undefined : version === 5 ? playMode(play) : undefined;
  if (play !== undefined && !mode) return undefined;
  const options = observe === undefined ? undefined : version === 5 ? observeOptions(observe) : undefined;
  if (observe !== undefined && !options) return undefined;
  const features = version === 5 ? v5Features(embed) : NEURAL_FEATURE_COUNT;
  if (features === undefined) return undefined;
  if (skip !== undefined &&
    (version !== 5 ||
      !object(skip) ||
      !matrix(skip.weight, NEURAL_OUTPUT_COUNT, features))) return undefined;

  const navigation = routeHead === undefined ? undefined : readRouteHead(routeHead, width, features);
  if (routeHead !== undefined && (version !== 5 || !navigation || features < V5_CLIMB_FEATURE_COUNT)) return undefined;

  let multiplies = context * width * (features + (context + 1) * layers.length);
  if (routeHead) multiplies += 3 * (features + width);
  for (const layer of layers) {
    if (!object(layer) ||
      !object(layer.up) ||
      !Array.isArray(layer.up.bias) ||
      !integer(layer.up.bias.length, 1, width * 4)) return undefined;
    multiplies += context * width * (4 * width + 2 * layer.up.bias.length);
  }
  if (navigation ||
    (release === 8 &&
      options?.memory === 'match' &&
      (options.lanes ??
        0) > 1)) multiplies *= 2; // A quiet opening may evaluate the same history in two map frames.
  if (multiplies > MAX_MULTIPLIES || !linear(embed, width, features) ||
    !matrix(position, context, width) ||
    !norm(finalNorm, width) ||
    !linear(out, NEURAL_OUTPUT_COUNT, width)) return undefined;

  const validatedLayers: Layer[] = [];
  for (const layer of layers) {
    const { norm1, qkv, attn, norm2, up, down } = layer;
    const ff = up.bias.length;
    if (!norm(norm1, width) || !linear(qkv, width * 3, width) || !linear(attn, width, width) ||
      !norm(norm2, width) || !linear(up, ff, width) || !linear(down, width, ff)) return undefined;
    validatedLayers.push({ norm1, qkv, attn, norm2, up, down });
  }
  return {
    version,
    rulesVersion,
    context,
    width,
    heads,
    embed,
    position,
    layers: validatedLayers,
    norm: finalNorm,
    out,
    ...(synthetic ? { synthetic } : {}), ...(expectedController ? { controller: expectedController } : {}),
    ...(version === 5 ? { interval: interval as number } : {}),
    ...(release !== undefined ? { release: release as number } : {}),
    ...(navigation ? { routeHead: navigation } : {}),
    ...(mode ? { play: mode } : {}),
    ...(options ? { observe: options } : {}),
    ...(skip ? { skip: { weight: (skip as { weight: number[][] }).weight } } : {})
  };
}

/** Inputs the network reads. A version 5 network may end before the observer's newest blocks (releases 1 to 3). */
export const featureCount = (model: Pick<NeuralPolicyModel, 'version' | 'embed'>) =>
  model.version === 5 ? model.embed.weight[0].length : NEURAL_FEATURE_COUNT;
export const decisionTicks = (model: Pick<NeuralPolicyModel, 'interval'>) => model.interval ?? DEFAULT_DECISION_TICKS;

type Vector = Float64Array;

interface PackedLinear {
  weight: Vector;
  bias: number[];
  columns: number;
}

function pack(source: Linear): PackedLinear {
  const columns = source.weight[0].length;
  const weight = new Float64Array(source.weight.length * columns);
  for (let row = 0; row < source.weight.length; row++) weight.set(source.weight[row], row * columns);
  return { weight, bias: source.bias, columns };
}

function compile(model: NeuralPolicyModel) {
  return {
    skip: model.skip ? pack({ weight: model.skip.weight, bias: Array(NEURAL_OUTPUT_COUNT).fill(0) }) : undefined,
    routeHead: model.routeHead && {
      out: pack(model.routeHead.out), skip: pack({ weight: model.routeHead.skip.weight, bias: [0, 0, 0] }),
    },
    embed: pack(model.embed),
    layers: model.layers.map(layer => ({
      ...layer, qkv: pack(layer.qkv), attn: pack(layer.attn), up: pack(layer.up), down: pack(layer.down),
    })),
    out: pack(model.out),
  };
}

const compiledPolicies = new WeakMap<NeuralPolicyModel, ReturnType<typeof compile>>();

function multiply(matrix: PackedLinear, input: Vector, output: Vector) {
  const { weight, bias, columns } = matrix;
  for (let row = 0, offset = 0; row < bias.length; row++, offset += columns) {
    let sum = bias[row];
    for (let col = 0; col < columns; col++) sum += weight[offset + col] * input[col];
    output[row] = sum;
  }
}

function normalize(parameters: Norm, input: Vector, output: Vector) {
  let mean = 0;
  for (let i = 0; i < input.length; i++) mean += input[i];
  mean /= input.length;
  let variance = 0;
  for (let i = 0; i < input.length; i++) variance += (input[i] - mean) ** 2;
  const den = Math.sqrt(variance / input.length + NORM_EPSILON);
  for (let i = 0;
    i < input.length;
    i++) output[i] = (input[i] - mean) / den * parameters.weight[i] + parameters.bias[i];
}

function attend(qkv: Vector[], at: number, width: number, headWidth: number, scores: Vector, output: Vector) {
  const query = qkv[at], scale = 1 / Math.sqrt(headWidth);
  for (let start = 0; start < width; start += headWidth) {
    const end = start + headWidth;
    let peak = -Infinity;
    for (let token = 0; token <= at; token++) {
      const key = qkv[token];
      let score = 0;
      for (let i = start; i < end; i++) score += query[i] * key[width + i];
      scores[token] = score * scale;
      peak = Math.max(peak, scores[token]);
    }
    let total = 0;
    for (let token = 0; token <= at; token++) {
      scores[token] = Math.exp(scores[token] - peak);
      total += scores[token];
    }
    for (let i = start; i < end; i++) {
      let weighted = 0;
      for (let token = 0; token <= at; token++) weighted += scores[token] * qkv[token][2 * width + i];
      output[i] = weighted / total;
    }
  }
}

const ROUTE_DISTANCE = V5_FEATURES.indexOf('front.distance');
const MEMORY_RECENCY = V5_FEATURES.indexOf('memory.recency');
const CONTACT_INPUTS = (['shot.loudness', 'tracer.recency', 'hurt', 'frag.noticed'] as const)
  .map(name => V5_FEATURES.indexOf(name));
const ROUTE_AXES = [0, 2, 3];

/** Executes the exported PyTorch block on a fixed, right-aligned causal history. */
export function createNeuralPolicy(model: NeuralPolicyModel) {
  let packed = compiledPolicies.get(model);
  if (!packed) {
    packed = compile(model);
    compiledPolicies.set(model, packed);
  }
  const { embed, layers, out, skip, routeHead } = packed;
  const routeDeep = new Float64Array(3), routeDirect = new Float64Array(3);
  const direct = new Float64Array(NEURAL_OUTPUT_COUNT);
  const { context, width, heads, position } = model;
  const headWidth = width / heads;
  const features = featureCount(model);
  const observations = Array.from({ length: context }, () => new Float64Array(features));
  const padding = new Float64Array(features);
  const tokens = Array.from({ length: context }, () => new Float64Array(width));
  const qkv = Array.from({ length: context }, () => new Float64Array(width * 3));
  const normal = new Float64Array(width), mixed = new Float64Array(width), result = new Float64Array(width);
  const ff = new Float64Array(Math.max(...layers.map(layer => layer.up.bias.length)));
  const scores = new Float64Array(context), logits = new Float64Array(NEURAL_OUTPUT_COUNT);
  let cursor = 0, count = 0;

  const rotated = new Float64Array(features);
  // Map position and absolute camera heading are the only world-frame values in the scene.
  // A half turn through the map centre preserves every camera-relative observation and control.
  const worldPose = [18, 20, 21, 22]; // Normalized x, z, sin(yaw), cos(yaw).
  // Reflect a full history about world x=0. World x and sin(yaw) change sign,
  // as do signed horizontal camera readings. Ordered sensor arrays swap sides.
  const reflectedSigns: number[] = [1, 7, 16, 18, 21, 28];
  for (const name of ['front.sin',
    'memory.sin',
    'mate.sin',
    'tracer.yaw',
    'target.yawRate',
    'frag.sin',
    'lost.sin',
    'priorLife.sin'] as const) {
    const index = V5_FEATURES.indexOf(name);
    if (index < features) reflectedSigns.push(index);
  }
  const reflectedPairs: [number, number][] = [[24, 26]];
  for (const [prefix, count, circular] of [['ring', 16, true], ['fan', 4, false], ['climb', 8, true]] as const) {
    const start = V5_FEATURES.indexOf(`${prefix}.0`);
    for (let i = circular ? 1 : 0; i < count / 2; i++) {
      const other = start + count - i - Number(!circular);
      if (other < features) reflectedPairs.push([start + i, other]);
    }
  }
  const smoke = V5_FEATURES.indexOf('smoke.rightDepth');
  if (smoke + 2 < features) reflectedPairs.push([smoke, smoke + 2]);
  let reflectSides = false;
  function frame(input: Float64Array, reverseMap: boolean) {
    if (!reverseMap) return input;
    rotated.set(input);
    if (reflectSides) {
      for (const index of reflectedSigns) rotated[index] = -input[index];
      for (const [a, b] of reflectedPairs) { rotated[a] = input[b]; rotated[b] = input[a]; }
    } else for (const index of worldPose) rotated[index] = -rotated[index];
    return rotated;
  }

  function evaluate(reverseMap: boolean, quiet: boolean) {
    for (let at = 0; at < context; at++) {
      const fromOldest = at - context + count;
      const input = fromOldest < 0 ? padding : observations[(cursor - count + fromOldest + context) % context];
      const token = tokens[at];
      multiply(embed, frame(input, reverseMap), token);
      for (let i = 0; i < width; i++) token[i] += position[at][i];
    }
    for (let depth = 0; depth < layers.length; depth++) {
      const layer = layers[depth];
      for (let at = 0; at < context; at++) {
        normalize(layer.norm1, tokens[at], normal);
        multiply(layer.qkv, normal, qkv[at]);
      }
      const lastOnly = depth === layers.length - 1;
      for (let at = lastOnly ? context - 1 : 0; at < context; at++) {
        const token = tokens[at];
        attend(qkv, at, width, headWidth, scores, mixed);
        multiply(layer.attn, mixed, result);
        for (let i = 0; i < width; i++) token[i] += result[i];

        normalize(layer.norm2, token, normal);
        multiply(layer.up, normal, ff);
        for (let i = 0; i < layer.up.bias.length; i++) ff[i] = Math.max(0, ff[i]);
        multiply(layer.down, ff, result);
        for (let i = 0; i < width; i++) token[i] += result[i];
      }
    }
    normalize(model.norm, tokens[context - 1], normal);
    multiply(out, normal, logits);
    const latest = frame(observations[(cursor - 1 + context) % context], reverseMap);
    if (skip) {
      multiply(skip, latest, direct);
      for (let i = 0; i < logits.length; i++) logits[i] += direct[i];
    }
    if (routeHead && quiet) {
      multiply(routeHead.out, normal, routeDeep);
      multiply(routeHead.skip, latest, routeDirect);
      for (let i = 0; i < ROUTE_AXES.length; i++) logits[ROUTE_AXES[i]] += routeDeep[i] + routeDirect[i];
    }
  }

  return {
    reset() { cursor = count = 0; },
    think(observation: readonly number[],
      reverseOpeningFrame: boolean | ((native: readonly number[],
        rotated: Float64Array) => boolean) = false,
      mirrorMovement = false): number[] {
      if (!vector(observation, features)) throw new TypeError(`Expected ${features} finite Arena observations`);
      observations[cursor].set(observation);
      cursor = (cursor + 1) % context;
      count = Math.min(count + 1, context);
      const quiet = (!!routeHead ||
        (model.release === 8 &&
          model.observe?.memory === 'match' &&
          (model.observe.lanes ??
            0) > 1)) &&
        observation[0] === 0 &&
        observation[ROUTE_DISTANCE] > .1 &&
        CONTACT_INPUTS.every(index => observation[index] === 0);
      // An active opening ends at fresh contact. A sighting carried across death
      // still informs the actor, but must not disable its alternative approach.
      const routeQuiet = quiet && observation[MEMORY_RECENCY] === 0;
      evaluate(false, routeQuiet);
      const actions = Array.from(logits);
      if ((quiet || typeof reverseOpeningFrame === 'function') && reverseOpeningFrame) {
        // Replay the same raw history in one coordinate frame. The next contact still reads its
        // original history, and weapon, pitch, buttons and abilities keep their original logits.
        reflectSides = mirrorMovement;
        evaluate(true, routeQuiet);
        if (reflectSides) { logits[0] *= -1; logits[2] *= -1; }
        if (reverseOpeningFrame === true || reverseOpeningFrame(actions, logits)) {
          for (const axis of ROUTE_AXES) if ((quiet && !reflectSides) || axis !== 0) actions[axis] = logits[axis];
          if (typeof reverseOpeningFrame === 'function') {
            // Locomotion buttons belong to the same learned movement as strafe and forward.
            for (const index of [5, 6, 9]) actions[index] = logits[index];
          }
        }
      }
      return actions;
    },
  };
}
