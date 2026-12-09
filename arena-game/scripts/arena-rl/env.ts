// Training-side environment for the version 5 Arena policy: match setup, opponents, privileged
// critic features and rewards. Nothing here runs in the game; the actor only ever sees
// shared/ai/botObservation.ts features.
import type { LiveExchange } from './live-exchange.ts';
import { readFileSync } from 'node:fs';
import { getMap } from '../../shared/maps/arenaMap.ts';
import { Bot, BOT_SKILL } from '../../shared/ai/bot.ts';
import { greedyAction, playAction, neuralBotControl, seededRandom, type NeuralAction } from '../../shared/ai/botNeuralControl.ts';
import { learnedTactics } from '../../shared/ai/botTactics.ts';
import tacticsModel from '../../shared/botTacticsModel.json';
import { CHARACTERS, DASH, FRAG, MATCH_TICKS, SMOKE, TEAM_CAPACITY, TICK_HZ, WEAPONS, loadoutWeapon, randomBotHero, randomBotLoadout, randomBotUtility, type Loadout, type Team, type TeamLayout } from '../../shared/content.ts';
import { navFor } from '../../shared/ai/botLocomotion.ts';
import { settleSmoke } from '../../shared/combat/grenade.ts';
import { blockedAt, groundAt, lineOfSight, type Vec3 } from '../../shared/physics/map.ts';
import { Match, type Controller } from '../../shared/match.ts';
import type { NavNode } from '../../shared/physics/nav.ts';
import { parseNeuralPolicy, type NeuralPolicyModel } from '../../shared/ai/neuralPolicy.ts';
import { forward, playerEye, type Input, type PlayerState } from '../../shared/sim.ts';

export const PRIV_SIZE = 54;
const TACTICS = learnedTactics(tacticsModel.weights, tacticsModel.margin);
const clamp = (x: number, lo = -1, hi = 1) => Math.max(lo, Math.min(hi, x));

export type OpponentSpec =
  | { kind: 'self' }
  | { kind: 'scripted'; skill: 'sparring' | 'easy' | 'normal' | 'hard' }
  | { kind: 'model'; path: string; sample?: boolean };

export interface MatchSpec {
  map: string; layout: TeamLayout; team: Team; seconds: number; clockStart: number; seed: number;
  opponent: OpponentSpec; opponentName: string;
  /** Curriculum: start both teams 4-28 m apart with a clear line, instead of at their spawns. The spread covers
   * shotgun and blade range as well as sniper range, so the held weapon is often the wrong one. */
  encounter?: boolean;
  /** Training-only spawn drill: rival waits until noticed, hit, or the opening expires. */
  stationaryOpening?: boolean;
  /** Training-only ordinary-spawn review. Both neural teams use shortest-route observations, preserving memory. */
  spawnReview?: boolean;
  /** Training-only smoke that blooms on one side after an ordinary approach. */
  midfightSmoke?: 0 | 1;
  sightlineEdge?: 'occluded' | 'visible';
  /** Curriculum: a fresh smoke at the start, with the rival just inside its near rim ('edge') or the cloud
   * across the line between the teams ('between'). Implies an encounter start. */
  smoke?: 'edge' | 'between';
  /** Curriculum: the learner's team starts in a fight where the held weapon is the wrong one: a sniper at 4-10 m,
   * a shotgun at 15-28 m, a shotgun as the spare at 3-7 m, or an empty magazine at 6-20 m. Swaps matter in only
   * a few percent of ordinary play; these starts give the policy enough of them to learn from. Implies an encounter. */
  loadout?: LoadoutStart;
  /** Curriculum: the learner's team starts just below a ledge a jump would climb (0.3-1.07 m), facing it, and the
   * rival stands on the higher level 4-14 m beyond it. Bots that never jump get stuck at such height changes. */
  ledge?: boolean;
  /** Curriculum (1v1): the teams start in sight; the rival then walks out of the learner's sight to a spot 3-10 m
   * away and waits there, so the learner has to go where it was last seen (see retreatController). */
  lostContact?: boolean;
  liveExchangeLeg?: 0 | 1;
  /** Curriculum: an encounter start 30-60 m apart, roughly facing each other with a clear line, so long-range
   * sightings (noticing a far enemy, turning to it, picking a weapon that reaches, firing) get practice. */
  far?: boolean;
  /** Distillation only: the acting policy samples its controls the way training rollouts do. */
  noisy?: boolean;
}

/** Spots below a ledge a jump would climb, per map: the standing point, the heading toward the ledge, the ledge top. */
const ledgeCache = new WeakMap<object, { x: number; y: number; z: number; yaw: number; top: number }[]>();
function ledgeSpots(m: Match) {
  let spots = ledgeCache.get(m.map);
  if (spots) return spots;
  spots = [];
  const reach = 6.2 * 6.2 / 36;
  for (const n of navFor(m).nodes) {
    if (n.links.length < 3) continue;
    for (let i = 0; i < 8; i++) {
      const yaw = i * Math.PI / 4, dx = -Math.sin(yaw), dz = -Math.cos(yaw);
      for (const ahead of [.6, 1]) {
        const x = n.x + dx * ahead, z = n.z + dz * ahead, top = groundAt(m.map, x, z, n.y, reach + .05), up = top - n.y;
        if (up <= m.map.step + .05) continue;
        if (up <= reach - .05 && !blockedAt(m.map, x, z, top)) spots.push({ x: n.x, y: n.y, z: n.z, yaw, top });
        break;
      }
    }
  }
  ledgeCache.set(m.map, spots);
  return spots;
}

function placeLedge(m: Match, mine: string[], theirs: string[], random: () => number): number | null {
  const spots = ledgeSpots(m), nodes = navFor(m).nodes;
  for (let attempt = 0; attempt < 60 && spots.length; attempt++) {
    const s = spots[Math.floor(random() * spots.length)];
    const fx = -Math.sin(s.yaw), fz = -Math.cos(s.yaw);
    const above = nodes.filter(n => Math.abs(n.y - s.top) < .35 && ((n.x - s.x) * fx + (n.z - s.z) * fz) > 3 &&
      Math.hypot(n.x - s.x, n.z - s.z) > 4 && Math.hypot(n.x - s.x, n.z - s.z) < 14);
    if (!above.length) continue;
    // Prefer a rival the learner cannot see from below, so climbing (or going round) is the way to it.
    const eye: Vec3 = [s.x, s.y + m.map.eye, s.z];
    const hidden = above.filter(n => !lineOfSight(m.map, eye, [n.x, n.y + 1.1, n.z]) && !lineOfSight(m.map, eye, [n.x, n.y + 1.6, n.z]));
    const pool = hidden.length ? hidden : above;
    const rival = pool[Math.floor(random() * pool.length)];
    mine.forEach((id, k) => {
      const p = m.player(id)!;
      Object.assign(p, { x: s.x + (k ? -fz * .9 : 0), y: s.y, z: s.z + (k ? fx * .9 : 0), vx: 0, vy: 0, vz: 0, yaw: s.yaw + (random() - .5) * .6, pitch: 0 });
      m.slots.get(id)!.spawnProtectedUntilTick = 0;
    });
    theirs.forEach((id, k) => {
      const p = m.player(id)!, n = k ? above[Math.floor(random() * above.length)] : rival;
      Object.assign(p, { x: n.x, y: n.y, z: n.z, vx: 0, vy: 0, vz: 0, yaw: s.yaw + Math.PI + (random() - .5) * 1.2, pitch: 0 });
      m.slots.get(id)!.spawnProtectedUntilTick = 0;
    });
    return s.top;
  }
  return null;
}

export type LoadoutStart = 'sniper' | 'shotgun' | 'spareShotgun' | 'empty';
const LOADOUT_RANGE: Record<LoadoutStart, [number, number]> = { sniper: [4, 10], shotgun: [15, 28], spareShotgun: [3, 7], empty: [6, 20] };

function giveLoadout(m: Match, id: string, start: LoadoutStart, random: () => number) {
  const p = m.player(id)!, slot = m.slots.get(id)!;
  const pick = <T,>(xs: readonly T[]) => xs[Math.min(xs.length - 1, Math.floor(random() * xs.length))];
  const melee = p.loadout[2];
  const loadout: Loadout = start === 'sniper' ? ['longnight', pick(['lumen', 'halo', 'firefly', 'corona'] as const), melee]
    : start === 'shotgun' ? ['corona', pick(['lumen', 'halo', 'firefly', 'longnight'] as const), melee]
    : start === 'spareShotgun' ? [pick(['lumen', 'halo', 'firefly', 'longnight'] as const), 'corona', melee]
    : [p.loadout[0], p.loadout[1], melee];
  p.loadout = loadout; slot.info.loadout = [...loadout] as Loadout;
  Object.assign(p, { weaponSlot: 0, weapon: loadoutWeapon(loadout, 0), reload: 0, ammo: WEAPONS.map(w => w.mag) });
  if (start === 'empty') p.ammo[p.weapon] = 0;
}

export interface Rewards {
  kill: number; death: number; team: number; dealt: number; taken: number; win: number;
  approach: number; aim: number; onTarget: number; stuck: number;
  /** Annealed exploration bonus for the ability and, unless throwBonus is set, the throw (logit units). */
  keyBonus: number;
  /** Annealed exploration bonus for a fitting throw (logit units); defaults to keyBonus. */
  throwBonus?: number;
  /** Annealed exploration bonus for jumping while a climbable ledge is ahead and the body is not moving forward. */
  jumpBonus?: number;
  /** Cost per point of damage from one's own frag (defaults to `taken`). */
  selfHarm?: number;
  /** Ledge drill: potential for standing on the ledge's upper level (climbing it pays once, falling back costs it). */
  climb?: number;
  /** Reward per 80 m walked along the route plan the route input follows: this life's flank route (through its
   * waypoint toward the enemy side) or a non-shortest opening lane. It is not a potential: what it paid stays paid
   * when the plan ends, so walking the plan before contact is worth more than the shortest route. The approach
   * potential is suspended meanwhile. */
  route?: number;
  /** Maximum extra reward for entering the distinct part of the drawn opening lane. */
  openingFork?: number;
  /** Paid once when a life reaches its planned flank waypoint before noticing an enemy. */
  flank?: number;
  /** Annealed exploration bonus for a weapon slot that plausibly suits the moment better (logit units). */
  slotBonus: number;
  /** Potential-based shaping on the held weapon: -weapon while an enemy is noticed and the held weapon is one a
   * player would put away (see wrongWeapon), so a swap to a fitting weapon pays at once and a swap away from one
   * costs at once. As potential shaping it leaves the optimal policy unchanged (Ng et al., 1999). */
  weapon?: number;
  /** Behaviour costs while searching (no enemy noticed for a second): turning faster than 1.5 rad/s without subsequent contact or displacement,
   * looping (3 s of travel that went nowhere), walking into a wall, and going long without any contact. */
  spin: number; loop: number; wall: number; idle: number;
  /** Potential-based shaping toward where the enemy was last seen, while it is out of sight: -pursuit times the
   * route length along the memory input. Losing sight costs, closing in and finding the enemy again pay. */
  pursuit?: number;
  /** Paid for finding an enemy again after losing it: once per loss and at most twice a life, only after a full
   * second without any contact, and only if the enemy moved 2 m or more meanwhile (peeking or turning away does not
   * pay). Unlike pursuit shaping it is not handed back, so going after a lost enemy can beat waiting. */
  refind?: number;
  /** One capped 1v1 reward per learning seat for returning to a prior life's visible contact. */
  respawnRefind?: number;
}
export const DEFAULT_REWARDS: Rewards = { kill: 1, death: 1, team: .3, dealt: .003, taken: .002, win: 1, approach: .3, aim: .4, onTarget: .02, stuck: .01, keyBonus: 0,
  slotBonus: 0, spin: 0, loop: 0, wall: 0, idle: 0 };

/** Curriculum sparring partner: the rule-based bot's movement with very slow, inaccurate shooting. */
const SPARRING = { reaction: 90, aimRate: .03, aimError: .12, fireCone: .03, settle: .4, lag: 12, burst: [4, 8] as [number, number],
  pause: [60, 120] as [number, number], head: 0, moveErr: .05 };

const modelCache = new Map<string, NeuralPolicyModel>();
export function loadModel(path: string): NeuralPolicyModel {
  let model = modelCache.get(path);
  if (!model) {
    const parsed = parseNeuralPolicy(JSON.parse(readFileSync(path, 'utf8')));
    if (!parsed) throw Error('Incompatible Arena policy ' + path);
    modelCache.set(path, model = parsed);
  }
  return model;
}

/** A per-match training view of the model. Never mutate the cached model: following matches and the exported
 * release must keep their opening lanes. Only the route observation changes; the weights and actions do not. */
export function spawnReviewModel(model: NeuralPolicyModel, review: boolean): NeuralPolicyModel {
  if (!review || !model.observe?.lanes) return model;
  const { lanes: _lanes, lanesPerLife: _lanesPerLife, ...observe } = model.observe;
  return { ...model, observe: Object.keys(observe).length ? observe : undefined };
}

/** Training-time transform of the logits before sampling (tools/arena_rl.py mirrors it). An additive,
 * annealed bonus makes the policy try what a moment plausibly calls for, so self-play can find out whether it pays:
 * the ability when it is ready and an enemy is noticed; a frag when one is ready and the enemy is 7-20 m away
 * (past its own blast); a smoke when hurt below half health; and a weapon slot that suits the moment better
 * (the other gun when the held one is empty, or when the range is wrong for a sniper or a shotgun). Additive, so
 * gradients reach the policy's own logits (a clamped floor passes none); the trainer anneals the bonuses to 0,
 * and play never applies them. Only the actor's own observation is read. */
const ABILITY_READY = 76, UTILITY_READY = 79, UTILITY_SMOKE = 80, SLOTS = 81, CURRENT = 93, CLIMB = 112;
type GunKind = 'melee' | 'shotgun' | 'sniper' | 'rifle';
function gunKind(obs: readonly number[], slot: number): GunKind {
  const at = SLOTS + 4 * slot;
  if (obs[at] > 0) return 'melee';
  if (obs[at + 1] > 0) return 'rifle';
  return obs[at + 2] < .1 ? 'shotgun' : obs[at + 2] > .9 ? 'sniper' : 'rifle';
}
export function explorationLogits(raw: readonly number[], obs: readonly number[], bonus = 0, slotBonus = 0, throwBonus = bonus,
  jumpBonus = 0): number[] {
  const logits = raw.slice();
  // A ledge a jump would climb straight ahead or 45 degrees either side, and hardly any forward speed.
  if (jumpBonus && Math.max(obs[CLIMB + 7], obs[CLIMB], obs[CLIMB + 1]) > 0 && Math.abs(obs[6]) < .15) logits[5] += jumpBonus;
  const contact = obs[0] > 0, distance = obs[3] * 45;
  if (contact) {
    if (bonus && obs[ABILITY_READY] > 0) logits[7] += bonus;
    if (throwBonus && obs[UTILITY_READY] > 0 && (obs[UTILITY_SMOKE] > 0 ? obs[5] < .5 && distance >= 5 : distance >= 7 && distance <= 20)) logits[10] += throwBonus;
  }
  if (slotBonus) {
    let current = 0;
    for (let i = 1; i < 3; i++) if (obs[CURRENT + i] > obs[CURRENT + current]) current = i;
    const held = gunKind(obs, current);
    for (let slot = 0; slot < 3; slot++) {
      const kind = gunKind(obs, slot);
      if (slot === current || kind === 'melee' || !(obs[SLOTS + 4 * slot + 3] > 0)) continue;
      const better = held === 'melee' ? !contact || distance > 4
        : !(obs[8] > 0) ||
          (contact && ((held === 'sniper' && distance < 12 && kind !== 'sniper') || (held === 'shotgun' && distance > 12 && kind !== 'shotgun') ||
            (kind === 'shotgun' && distance < 6 && held !== 'shotgun') || (kind === 'sniper' && distance > 28 && held !== 'sniper')));
      if (better) logits[11 + slot] += slotBonus;
    }
  }
  return logits;
}

/** Sample from the training distribution: Gaussian axes (pre-tanh), Bernoulli keys, categorical slot. */
export function sampler(axisStd: readonly number[], random: () => number, record?: (logits: number[], action: NeuralAction, raw: number[]) => void, bonus = 0,
  slotBonus = 0, throwBonus = bonus, jumpBonus = 0) {
  const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  const BUTTONS = [1, 2, 4, 8, 16, 32, 64];
  return (obs: number[], rawLogits: number[]): NeuralAction => {
    const logits = explorationLogits(rawLogits, obs, bonus, slotBonus, throwBonus, jumpBonus);
    const axes = logits.slice(0, 4).map((mean, i) => mean + axisStd[i] * normal());
    const keys: number[] = [];
    let buttons = 0;
    for (let i = 0; i < 7; i++) {
      const on = random() < 1 / (1 + Math.exp(-logits[4 + i]));
      keys.push(Number(on));
      if (on) buttons |= BUTTONS[i];
    }
    const slots = logits.slice(11, 14), peak = Math.max(...slots);
    const weights = slots.map(v => Math.exp(v - peak)), total = weights.reduce((a, b) => a + b, 0);
    let ticket = random() * total, weapon = 0;
    while (weapon < 2 && ticket >= weights[weapon]) { ticket -= weights[weapon]; weapon++; }
    const action = { axes, buttons, weapon };
    record?.(logits, action, [...axes, ...keys, weapon]);
    return action;
  };
}

export function scriptedController(skill: 'sparring' | 'easy' | 'normal' | 'hard', seed: number): Controller {
  return new Bot(seed, skill === 'sparring' ? SPARRING : BOT_SKILL[skill], TACTICS);
}

/** A frozen neural opponent, as it plays in the game (greedy unless the model asks to sample). */
export function frozenController(model: NeuralPolicyModel, seed: number, sample = false, axisStd?: number[], exchange?: LiveExchange): Controller {
  const random = seededRandom(seed);
  const choose = sample && axisStd ? sampler(axisStd, random) : model.play ? playAction(model.play, random) : greedyAction;
  let tick = 0, seatId = '';
  const actor = neuralBotControl(model, exchange && axisStd ? (obs, logits, reset) => {
    const action = choose(obs, logits, reset);
    const movement = exchange.movement(seatId, tick, logits, axisStd);
    return movement ? { ...action, axes: [action.axes[0], action.axes[1], ...movement] } : action;
  } : sample && axisStd ? choose : undefined, random);
  let seq = 0;
  return { think(match, id) {
    const me = match.player(id)!;
    const input: Input = { seq: ++seq, view: match.tick, yaw: me.yaw, pitch: me.pitch, mx: 0, mz: 0, buttons: 0, weapon: me.weaponSlot };
    tick = match.tick; seatId = id;
    if (me.alive && match.phase === 'live') return actor.apply(match, me, input);
    actor.reset();
    return input;
  } };
}

/** Privileged state for the critic only: true enemy positions, health and who can see whom. */
export function privileged(match: Match, me: PlayerState): number[] {
  const out: number[] = [];
  const [fx, fz] = forward(me.yaw);
  const local = (x: number, z: number) => {
    const dx = x - me.x, dz = z - me.z;
    // right = (-fz, fx) in this game's convention; forward = (fx, fz)
    return [clamp((dx * fx + dz * fz) / 40), clamp((dx * -fz + dz * fx) / 40)];
  };
  const { min, max } = match.map.data.bounds;
  const weapon = WEAPONS[me.weapon];
  out.push(me.hp / CHARACTERS[me.char].hp, clamp(2 * (me.x - min[0]) / Math.max(1, max[0] - min[0]) - 1),
    clamp(2 * (me.y - min[1]) / Math.max(1, max[1] - min[1]) - 1), clamp(2 * (me.z - min[2]) / Math.max(1, max[2] - min[2]) - 1),
    Math.sin(me.yaw), Math.cos(me.yaw), clamp(me.vx / 8), clamp(me.vz / 8),
    (me.ammo[me.weapon] ?? 0) / Math.max(1, weapon.mag), me.dashCharges / DASH.charges,
    Number(me.ability.phase === 'idle' && me.ability.readyAt <= match.tick), me.utilityCharges / 3);
  const eye: Vec3 = [me.x, me.y + playerEye(match.map, me), me.z];
  const enemies = [...match.slots.values()].map(s => s.state).filter(p => p.team !== me.team)
    .sort((a, b) => Number(b.alive) - Number(a.alive) || Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z));
  for (let i = 0; i < 2; i++) {
    const p = enemies[i];
    if (!p || !p.alive) { out.push(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0); continue; }
    const theirEye: Vec3 = [p.x, p.y + playerEye(match.map, p), p.z];
    const seesMe = match.heroes.visible(theirEye, [me.x, me.y + 1.1, me.z]);
    const iSee = match.heroes.visible(eye, [p.x, p.y + 1.1, p.z]);
    const toMe = Math.atan2(-(me.x - p.x), -(me.z - p.z));
    const facing = Math.cos(toMe - p.yaw);
    const theirWeapon = WEAPONS[p.weapon];
    out.push(1, ...local(p.x, p.z), clamp((p.y - me.y) / 10), clamp(Math.hypot(p.x - me.x, p.z - me.z) / 50, 0, 1),
      p.hp / CHARACTERS[p.char].hp, Number(iSee), Number(seesMe), facing,
      Number(theirWeapon.kind === 'melee'), (p.ammo[p.weapon] ?? 0) / Math.max(1, theirWeapon.mag),
      Number(p.ability.phase === 'idle' && p.ability.readyAt <= match.tick));
  }
  let mate: PlayerState | undefined;
  for (const { state } of match.slots.values()) if (state !== me && state.team === me.team) mate = state;
  if (mate?.alive) out.push(1, ...local(mate.x, mate.z), mate.hp / CHARACTERS[mate.char].hp);
  else out.push(0, 0, 0, 0);
  const other = me.team === 'A' ? 'B' : 'A';
  const alive = (team: Team) => [...match.slots.values()].filter(s => s.info.team === team && s.state.alive).length;
  const lineToNearest = enemies[0]?.alive ? Number(lineOfSight(match.map, eye, [enemies[0].x, enemies[0].y + 1.1, enemies[0].z])) : 0;
  out.push(clamp((match.score[me.team] - match.score[other]) / 6), clamp(match.phaseT / MATCH_TICKS, 0, 1),
    alive(me.team) / 2, alive(other) / 2, lineToNearest, Number(me.alive));
  // Live frags: how close the nearest of mine lies to each enemy (and how soon it goes off), whether each enemy
  // still carries a frag, and the frag that can hurt me soonest. A good throw is then worth something at once.
  const frags = match.grenades.filter(g => g.kind === 'frag');
  const nearest = (x: number, z: number, own: boolean) => {
    let best: (typeof frags)[number] | null = null, distance = Infinity;
    for (const g of frags) {
      if (own ? g.owner !== me.id : g.team === me.team && g.owner !== me.id) continue;
      const d = Math.hypot(g.x - x, g.z - z);
      if (d < distance) { distance = d; best = g; }
    }
    return best ? [clamp(distance / 12, 0, 1), best.fuse / FRAG.fuse] : [1, 0];
  };
  for (let i = 0; i < 2; i++) {
    const p = enemies[i];
    if (!p || !p.alive) { out.push(1, 0, 0); continue; }
    out.push(...nearest(p.x, p.z, true), Number(p.utility === 'frag' && p.utilityCharges > 0));
  }
  out.push(...nearest(me.x, me.z, false));
  if (out.length !== PRIV_SIZE) throw Error(`privileged size ${out.length}`);
  return out;
}

const kindOf = (weapon: number) => WEAPONS[weapon].kind === 'melee' ? 'melee' : WEAPONS[weapon].id === 'corona' ? 'shotgun'
  : WEAPONS[weapon].id === 'longnight' ? 'sniper' : 'rifle';

/** In a fight at this range, is the held weapon one a player would put away for the other? A sniper inside 10 m
 * or a shotgun past 15 m when the spare gun is different, an empty gun while the spare is loaded, or a melee
 * weapon past 5 m while a gun has ammo. Training rewards and the behaviour audit use the same test. */
export function wrongWeapon(me: PlayerState, distance: number): boolean {
  const held = kindOf(me.weapon), other = loadoutWeapon(me.loadout, me.weaponSlot === 0 ? 1 : 0), spare = kindOf(other);
  if (held === 'melee') return distance > 5 && [0, 1].some(slot => (me.ammo[loadoutWeapon(me.loadout, slot)] ?? 0) > 0);
  if (!((me.ammo[other] ?? 0) > 0)) return false;
  return (me.ammo[me.weapon] ?? 0) === 0 || (held === 'sniper' && distance < 10 && spare !== 'sniper') ||
    (held === 'shotgun' && distance > 15 && spare !== 'shotgun');
}

export function nearestEnemyDistance(match: Match, me: PlayerState): number {
  let best = 50;
  for (const { state: p } of match.slots.values()) if (p.alive && p.team !== me.team) best = Math.min(best, Math.hypot(p.x - me.x, p.y - me.y, p.z - me.z));
  return best;
}

/** Build a match and seat everyone. Returns the ids on the learner's team and on the other team. */
export function createMatch(spec: MatchSpec, controllers: (id: string, team: Team, seed: number) => Controller) {
  const m = new Match(getMap(spec.map), spec.layout);
  const random = seededRandom(spec.seed);
  const ids: Record<Team, string[]> = { A: [], B: [] };
  for (const team of ['A', 'B'] as Team[]) for (let i = 0; i < TEAM_CAPACITY[spec.layout][team]; i++) {
    const id = team + i;
    const char = randomBotHero([...m.slots.values()].map(s => s.info), team, random);
    m.addPlayer(id, { name: id, team, bot: true, char, skins: [], loadout: randomBotLoadout(random), utility: randomBotUtility(random) },
      controllers(id, team, Math.floor(random() * 2 ** 31)));
    ids[team].push(id);
  }
  m.phase = 'countdown'; m.phaseT = 1;
  m.step(); m.snapshot();
  m.phaseT = Math.max(TICK_HZ, Math.min(MATCH_TICKS, Math.round(spec.clockStart)));
  const other = ids[spec.team === 'A' ? 'B' : 'A'];
  const ledgeTop = spec.ledge ? placeLedge(m, ids[spec.team], other, random) : null;
  if (ledgeTop === null && (spec.encounter || spec.smoke || spec.loadout))
    placeEncounter(m, ids[spec.team], other, random, spec.smoke, spec.loadout, spec.far);
  if (spec.loadout) for (const id of ids[spec.team]) giveLoadout(m, id, spec.loadout, random);
  const retreat = spec.lostContact && spec.layout === '1v1' && ledgeTop === null ? hidePath(m, ids[spec.team][0], other[0], random) : null;
  return { match: m, ids, random, ledgeTop, retreat };
}

/** Lost-contact drill: a walk for the rival to a spot 3-10 m away (at most 14 m of route) that the learner cannot see. */
export function hidePath(m: Match, pilotId: string, rivalId: string, random: () => number): NavNode[] | null {
  const nav = navFor(m), pilot = m.player(pilotId)!, rival = m.player(rivalId)!;
  const eye: Vec3 = [pilot.x, pilot.y + m.map.eye, pilot.z];
  const from = nav.nearest(rival.x, rival.y, rival.z);
  if (!from) return null;
  const hidden = nav.nodes.filter(n => {
    const d = Math.hypot(n.x - rival.x, n.z - rival.z);
    return d >= 3 && d <= 10 && Math.abs(n.y - rival.y) < 1.5 && n.links.length >= 3 &&
      !lineOfSight(m.map, eye, [n.x, n.y + 1.1, n.z]) && !lineOfSight(m.map, eye, [n.x, n.y + 1.6, n.z]);
  });
  for (let attempt = 0; attempt < 12 && hidden.length; attempt++) {
    const path = nav.path(from, hidden[Math.floor(random() * hidden.length)], 4000);
    if (!path || path.length < 2) continue;
    let length = 0;
    for (let i = 1; i < path.length; i++) length += Math.hypot(path[i].x - path[i - 1].x, path[i].z - path[i - 1].z);
    if (length <= 14) return path;
  }
  return null;
}

/** Lost-contact drill rival: stands still for `showTicks` so it is noticed, walks `path` out of sight, then waits
 * facing back the way it came. It never fires; the match hands the seat back to its own controller later. */
export function retreatController(path: readonly NavNode[], showTicks: number): Controller {
  let index = 0, seq = 0, started = -1;
  return { think(match, id) {
    const me = match.player(id)!;
    if (started < 0) started = match.tick;
    const input: Input = { seq: ++seq, view: match.tick, yaw: me.yaw, pitch: 0, mx: 0, mz: 0, buttons: 0, weapon: me.weaponSlot };
    if (!me.alive || match.tick - started < showTicks) return input;
    while (index < path.length - 1 && Math.hypot(path[index].x - me.x, path[index].z - me.z) < .6) index++;
    const node = path[index];
    if (index === path.length - 1 && Math.hypot(node.x - me.x, node.z - me.z) < .5) {
      const back = path[Math.max(0, path.length - 3)];
      input.yaw = Math.atan2(-(back.x - me.x), -(back.z - me.z));
      return input;
    }
    input.yaw = Math.atan2(-(node.x - me.x), -(node.z - me.z));
    input.mz = 1;
    return input;
  } };
}

/** Put the two teams within sight of each other at a random spot. Facing is only roughly toward the rival. */
function placeEncounter(m: Match, mine: string[], theirs: string[], random: () => number, smoke?: 'edge' | 'between', loadout?: LoadoutStart,
  far?: boolean) {
  const [closest, farthest] = loadout ? LOADOUT_RANGE[loadout] : smoke ? [6, 22] : far ? [30, 60] : [4, 28];
  const nav = navFor(m), nodes = nav.nodes.filter(n => n.links.length >= 4);
  const eye = (n: { x: number; y: number; z: number }): Vec3 => [n.x, n.y + m.map.eye, n.z];
  for (let attempt = 0; attempt < 400; attempt++) {
    const a = nodes[Math.floor(random() * nodes.length)];
    const b = nodes[Math.floor(random() * nodes.length)];
    const d = Math.hypot(a.x - b.x, a.z - b.z);
    if (d < closest || d > farthest || Math.abs(a.y - b.y) > 1.5 || !lineOfSight(m.map, eye(a), eye(b))) continue;
    const near = (c: typeof a) => {
      for (let k = 0; k < 40; k++) {
        const n = nodes[Math.floor(random() * nodes.length)];
        const dd = Math.hypot(n.x - c.x, n.z - c.z);
        if (dd > 1.2 && dd < 4 && Math.abs(n.y - c.y) < .6) return n;
      }
      return c;
    };
    const place = (ids: string[], at: typeof a, toward: typeof a, spread: number) => ids.forEach((id, i) => {
      const n = i === 0 ? at : near(at);
      const p = m.player(id)!;
      const yaw = Math.atan2(-(toward.x - n.x), -(toward.z - n.z)) + (random() * 2 - 1) * spread;
      Object.assign(p, { x: n.x, y: n.y, z: n.z, vx: 0, vy: 0, vz: 0, yaw, pitch: 0 });
      m.slots.get(id)!.spawnProtectedUntilTick = 0;
    });
    place(mine, a, b, Math.PI / 3);
    place(theirs, b, a, Math.PI / 2);
    if (smoke) {
      // Centre behind the rival (rival just inside the near rim) or across the middle of the line.
      const ux = (b.x - a.x) / d, uz = (b.z - a.z) / d;
      const c = smoke === 'edge' ? { x: b.x + ux * SMOKE.radius * (.75 + .2 * random()), z: b.z + uz * SMOKE.radius * (.75 + .2 * random()) }
        : { x: (a.x + b.x) / 2 + (random() - .5) * 2, z: (a.z + b.z) / 2 + (random() - .5) * 2 };
      const node = nav.nearest(c.x, (a.y + b.y) / 2, c.z);
      if (node) m.smokes.push(settleSmoke(m.map, { id: -1, owner: theirs[0], x: node.x, y: node.y, z: node.z, life: SMOKE.life - SMOKE.bloom }));
    }
    return;
  }
}

export const TICK = TICK_HZ;
export { loadoutWeapon };
