// Rollout and evaluation worker for tools/arena_rl.py. Reads one JSON command per stdin line and
// answers with one JSON line. Trajectories are written as raw little-endian arrays next to `out`.
import { writeFileSync } from 'node:fs';
import { midfightSmokePractice } from './midfight-smoke.ts';
import { exchangeDecision, LiveExchange, type ExchangeDecision } from './live-exchange.ts';
import { WaitingSearchTurn } from './waiting-search-turn.ts';
import { createInterface } from 'node:readline';
import { greedyAction, neuralBotControl, playAction, seededRandom } from '../../shared/ai/botNeuralControl.ts';
import { cameraObservation, distanceField, botObserver, V5_FEATURE_COUNT, V5_FEATURES, V5_PREFIX, V5_RING } from '../../shared/ai/botObservation.ts';
import { createNeuralPolicy, featureCount } from '../../shared/ai/neuralPolicy.ts';
import { wrapAngle } from '../../shared/combat/humanCombat.ts';

const FRONT_DISTANCE = V5_FEATURES.indexOf('front.distance');
const FRONT_COS = V5_FEATURES.indexOf('front.cos');
const FRONT_SIN = V5_FEATURES.indexOf('front.sin');
const CROSSHAIR = V5_FEATURES.indexOf('crosshair');
const MEMORY_DISTANCE = V5_FEATURES.indexOf('memory.distance'), MEMORY_RECENCY = V5_FEATURES.indexOf('memory.recency');
import { FRAG_KILL, type Team } from '../../shared/content.ts';
import { type Controller, type Match } from '../../shared/match.ts';
import { aimDir, playerEye, type Input, type PlayerState } from '../../shared/sim.ts';
import { playerHitbox } from '../../shared/combat/hit.ts';
import { lineOfSight, raycastMap, type Vec3 } from '../../shared/physics/map.ts';
import { navFor } from '../../shared/ai/botLocomotion.ts';
import {
  createMatch, DEFAULT_REWARDS, retreatController, frozenController, loadModel, nearestEnemyDistance, privileged, PRIV_SIZE, sampler,
  scriptedController, spawnReviewModel, TICK, wrongWeapon, type MatchSpec, type Rewards,
} from './env.ts';
import { respawnMemoryCredit } from './respawn-memory-credit.ts';
import { openingFork, type OpeningFork } from './opening-fork.ts';
import { teamOpeningLane } from '../../shared/ai/botObservation.ts';
import { readFileSync } from 'node:fs';

const ACT = 12;
const GAMMA = .995;
const SIGHTLINE_DISTANCE_SCALE = 80;

interface Seat {
  exchangeDecision?: ExchangeDecision;
  id: string; team: Team;
  obs: number[][]; priv: number[][]; act: number[][]; rew: number[]; flags: number[];
  lifeStart: boolean; potential: number | null; lastPos: [number, number] | null; lastMove: number;
  life: number; forkTrials: number; forkCredit: number;
  recall?: ReturnType<typeof respawnMemoryCredit>;
  openingDistance?: (me: PlayerState) => number;
  waitingTurn?: (me: PlayerState, newLife: boolean) => number;
  searchOrigin: { x: number; z: number; tick: number } | null;
  pendingTurns: { tick: number; row: number; x: number; z: number; cost: number }[];
  /** Positions at recent decisions of this life, and the tick of the last noticed contact. */
  trail: [number, number][]; contactAt: number; lastYaw: number | null; lastForward: number;
  /** Flank plans made and waypoints reached so far (the observer's running counts). */
  flanksPlanned: number; flanksReached: number;
  /** Meters left on the followed route plan at the previous decision of this life (null when none), and which plan
   * that was: progress pays only while one plan lasts, never across a hand-over from one to the other. */
  routeLeft: number | null; routePlan: 'flank' | 'lane' | null;
  /** Re-finding a lost enemy: when the last contact ended (null while in contact or before any), the last clearly seen player's
   * identity, life and position, and how many re-finds this life has been paid for. */
  lostSince: number | null; lostEnemy: Pick<PlayerState, 'id' | 'lifeId' | 'x' | 'z'> | null; refinds: number;
}

/** Snapshot the player selected by the camera. A decoy has no player identity. */
function seenEnemy(match: Match, me: PlayerState): Seat['lostEnemy'] {
  let seen: Seat['lostEnemy'] = null;
  cameraObservation(match, me, [0, 0], contact => {
    const player = contact.id === undefined ? undefined : match.player(contact.id);
    if (player) seen = { id: player.id, lifeId: player.lifeId, x: player.x, z: player.z };
  });
  return seen;
}

function newSeat(id: string, team: Team): Seat {
  return { id, team, obs: [], priv: [], act: [], rew: [], flags: [], lifeStart: true, potential: null, lastPos: null, lastMove: 0, life: -1, forkTrials: 0, forkCredit: 0, searchOrigin: null,
    pendingTurns: [], trail: [], contactAt: -1e9, lastYaw: null, lastForward: 0, flanksPlanned: 0, flanksReached: 0, routeLeft: null, routePlan: null,
    lostSince: null, lostEnemy: null, refinds: 0 };
}

function learningController(path: string, axisStd: number[], seat: Seat, seed: number, rewards: Rewards,
  drill: { ledgeTop: number | null } = { ledgeTop: null }, spawnReview = false, watchExchange = false): Controller {
  const model = spawnReviewModel(loadModel(path), spawnReview);
  const random = seededRandom(seed);
  if (rewards.respawnRefind && model.observe?.memory === 'match') seat.recall = respawnMemoryCredit(rewards.respawnRefind);
  let fork: OpeningFork | null = null;
  let previousRouteCorrection: number | undefined;
  let current: { match: Match; me: PlayerState } | null = null;
  const select = sampler(axisStd, random, (logits, _action, raw) => {
    const { match, me } = current!;
    const obsRow = lastObs!;
    if (watchExchange) seat.exchangeDecision = exchangeDecision(match, me, obsRow, logits);
    if (seat.life !== me.lifeId) {
      seat.life = me.lifeId; seat.lifeStart = true; seat.potential = null; seat.lastPos = null;
      seat.searchOrigin = null; seat.pendingTurns.length = 0; seat.trail = []; seat.contactAt = match.tick; seat.lastYaw = null;
      seat.routeLeft = null; seat.routePlan = null; seat.lostSince = null; seat.lostEnemy = null; seat.refinds = 0;
    }
    if (seat.waitingTurn) {
      // Observe before applying the new input so the earned turn belongs to the previous decision.
      const gain = seat.waitingTurn(me, seat.lifeStart);
      if (gain > 0) seat.rew[seat.rew.length - 1] += .15 * rewards.kill * gain;
    }
    if (seat.recall) {
      const gain = seat.recall.step(match.tick, me, obsRow, obsRow[MEMORY_RECENCY] > 0);
      if (gain && !seat.lifeStart && seat.rew.length) seat.rew[seat.rew.length - 1] += gain;
    }
    const enemy = obsRow[0] === 1 ? seenEnemy(match, me) : null;
    // A full second with no contact at all, and the enemy has moved since it was last seen: finding it again pays.
    const refound = !!rewards.refind && obsRow[0] > 0 && seat.lostSince !== null && match.tick - seat.lostSince >= TICK &&
      seat.refinds < 2 && !!enemy && !!seat.lostEnemy && enemy.id === seat.lostEnemy.id &&
      enemy.lifeId === seat.lostEnemy.lifeId && Math.hypot(enemy.x - seat.lostEnemy.x, enemy.z - seat.lostEnemy.z) >= 2;
    if (obsRow[0] > 0) { seat.lostSince = null; seat.lostEnemy = enemy; }
    else if (seat.lostEnemy && seat.lostSince === null) seat.lostSince = match.tick;
    if (obsRow[0] > 0) {
      seat.contactAt = match.tick;
      seat.pendingTurns.length = 0;
      seat.searchOrigin = null;
    }
    // Shaping and stuck penalties belong to the previous decision of the same life.
    // Potential-based shaping (Ng et al., 1999): closing distance to an enemy and closing the angle
    // between the crosshair and a noticed contact. Neither changes which policy is optimal.
    const aimError = obsRow[0] > 0 ? Math.min(1, Math.hypot(obsRow[1], obsRow[2]) / .5) : 1;
    const nearest = nearestEnemyDistance(match, me);
    const misfit = rewards.weapon && obsRow[0] > 0 && wrongWeapon(me, nearest) ? 1 : 0;
    const climbed = drill.ledgeTop !== null && rewards.climb && me.grounded && me.y > drill.ledgeTop - .15 ? rewards.climb : 0;
    const plan = 'flanks' in actor ? actor.flanks() : undefined;
    // The route plan the route input follows now (a flank, or a non-shortest opening lane), when progress on it pays.
    // The approach potential is suspended meanwhile: the straight line to the nearest enemy would pull back toward the
    // shortest route. Progress along the plan is paid below instead.
    // The old length-difference reward can pay for cutting a detour off the route. A separate bounded credit
    // is earned only inside the drawn branch. The seat never receives its location as an observation or action.
    if (rewards.openingFork && plan?.plan === 'lane') {
      if (seat.lifeStart) {
        fork = openingFork(match.map, me.team, me, model.observe?.lanes ?? 0, teamOpeningLane(match, me.team) ?? 0);
        if (fork) seat.forkTrials++;
      } else if (fork && seat.rew.length) {
        const gain = fork.advance(me);
        seat.forkCredit += gain;
        seat.rew[seat.rew.length - 1] += rewards.openingFork * gain;
      }
    } else fork = null;
    const following = rewards.route ? plan?.plan ?? null : null;
    const approach = following ? 0 : -rewards.approach * Math.min(nearest, 50) / 50;
    // Pursuit: while the enemy is out of sight and remembered, the route length to where it was last seen.
    const pursuit = rewards.pursuit && !obsRow[0] && obsRow[MEMORY_RECENCY] > 0 ? obsRow[MEMORY_DISTANCE] : 0;
    const phi = approach - rewards.aim * aimError - (rewards.weapon ?? 0) * misfit + climbed - (rewards.pursuit ?? 0) * pursuit;
    if (plan) {
      // Reaching a planned flank waypoint pays once: following the plan, not only the shortest route, is the task.
      if (rewards.flank && plan.reached > seat.flanksReached && seat.rew.length) seat.rew[seat.rew.length - 1] += rewards.flank;
      seat.flanksPlanned = plan.planned; seat.flanksReached = plan.reached;
    }
    // In a hidden stationary drill, approaching through a wall can increase the reward
    // while taking the walkable detour decreases it. Replace the straight-line component
    // only for transitions whose two endpoints both belong to the drill (and not while following a route plan,
    // which has no straight-line component to replace).
    const route = obsRow[0] || following ? undefined : seat.openingDistance?.(me);
    const correction = route !== undefined && Number.isFinite(route)
      ? rewards.approach * (Math.min(nearest, 50) / 50 - Math.min(1, route)) : undefined;
    if (!seat.lifeStart && seat.rew.length) {
      const k = seat.rew.length - 1;
      if (seat.potential !== null) seat.rew[k] += GAMMA * phi - seat.potential;
      if (correction !== undefined && previousRouteCorrection !== undefined)
        seat.rew[k] += GAMMA * correction - previousRouteCorrection;
      // Progress along the followed route plan, per 80 m walked. Unlike a potential, it is not handed back when the
      // plan ends (an enemy noticed, the waypoint reached, the opening over), so walking the plan before contact beats
      // the shortest route.
      if (following && seat.routePlan === following && seat.routeLeft !== null)
        seat.rew[k] += rewards.route! * (seat.routeLeft - plan!.left) / 80;
      // The decision that brought a lost enemy back into view.
      if (refound) { seat.rew[k] += rewards.refind!; seat.refinds++; }
      const stalled = seat.lastPos && seat.lastMove > .5 && Math.hypot(me.x - seat.lastPos[0], me.z - seat.lastPos[1]) < .15;
      if (stalled) seat.rew[k] -= rewards.stuck;
      // Searching behaviour: no enemy noticed for a second.
      if (match.tick - seat.contactAt > TICK) {
        // A search can stall while strafing into cover with a clear forward ray.
        if (stalled) {
          const lateral = Math.tanh(seat.act[k][2]);
          const angle = Math.atan2(-lateral, seat.lastForward);
          const sector = (Math.round(angle * V5_RING / (2 * Math.PI)) + V5_RING) % V5_RING;
          if (obsRow[V5_PREFIX + sector] === 0) seat.rew[k] -= rewards.wall;
        }
        // The path/net loop metric misses a search that never gets moving. Charge once
        // per three seconds confined within the same 1.5 m radius, including wall rubbing.
        const origin = seat.searchOrigin;
        if (!origin || Math.hypot(me.x - origin.x, me.z - origin.z) >= 1.5) {
          seat.searchOrigin = { x: me.x, z: me.z, tick: match.tick };
        } else if (match.tick - origin.tick >= 3 * TICK) {
          seat.rew[k] -= rewards.loop;
          seat.searchOrigin = { x: me.x, z: me.z, tick: match.tick };
        }
        // Judge a search turn after the next two seconds of movement. Seeing an opponent
        // or starting a new life clears pending turns before this point.
        while (seat.pendingTurns.length && match.tick - seat.pendingTurns[0].tick >= 2 * TICK) {
          const turn = seat.pendingTurns.shift()!;
          if (Math.hypot(me.x - turn.x, me.z - turn.z) < 1.5) seat.rew[turn.row] -= turn.cost;
        }
        if (seat.lastYaw !== null && rewards.spin > 0) {
          const turned = Math.abs(Math.atan2(Math.sin(me.yaw - seat.lastYaw), Math.cos(me.yaw - seat.lastYaw)));
          if (turned > .15) seat.pendingTurns.push({ tick: match.tick, row: k, x: me.x, z: me.z,
            cost: rewards.spin * (turned - .15) });
        }
        if (seat.trail.length >= 30) {
          let path = 0;
          for (let i = 1; i < seat.trail.length; i++) path += Math.hypot(seat.trail[i][0] - seat.trail[i - 1][0], seat.trail[i][1] - seat.trail[i - 1][1]);
          const net = Math.hypot(me.x - seat.trail[0][0], me.z - seat.trail[0][1]);
          if (path >= 4 && net < .35 * path) seat.rew[k] -= rewards.loop;
        }
        if (match.tick - seat.contactAt > 5 * TICK) seat.rew[k] -= rewards.idle;
      } else if (seat.lastForward > .5 && raycastMap(match.map, [me.x, me.y + .5, me.z], aimDir(me.yaw, 0), 1) < .5) {
        seat.rew[k] -= rewards.wall;
      }
    }
    seat.trail.push([me.x, me.z]);
    if (seat.trail.length > 30) seat.trail.shift();
    seat.lastYaw = me.yaw;
    seat.lastForward = Math.tanh(raw[3]);
    // Holding the crosshair on a noticed enemy (the reticle a player sees) earns a little each decision.
    if (obsRow[CROSSHAIR] > 0 && seat.rew.length && !seat.lifeStart) seat.rew[seat.rew.length - 1] += rewards.onTarget;
    previousRouteCorrection = correction;
    seat.potential = phi;
    seat.routeLeft = following ? plan!.left : null; seat.routePlan = following;
    seat.obs.push(obsRow);
    seat.priv.push(privileged(match, me));
    seat.act.push(raw);
    seat.rew.push(0);
    seat.flags.push(seat.lifeStart ? 1 : 0);
    seat.lifeStart = false;
    seat.lastPos = [me.x, me.z];
    seat.lastMove = Math.hypot(Math.tanh(raw[2]), Math.tanh(raw[3]));
  }, rewards.keyBonus, rewards.slotBonus, rewards.throwBonus ?? rewards.keyBonus, rewards.jumpBonus ?? 0);
  let lastObs: number[] | null = null;
  const actor = neuralBotControl(model, (obs, logits, first) => { lastObs = obs; return select(obs, logits); }, random);
  let seq = 0;
  return { think(match, id) {
    const me = match.player(id)!;
    const input: Input = { seq: ++seq, view: match.tick, yaw: me.yaw, pitch: me.pitch, mx: 0, mz: 0, buttons: 0, weapon: me.weaponSlot };
    if (me.alive && match.phase === 'live') { current = { match, me }; return actor.apply(match, me, input); }
    actor.reset();
    return input;
  } };
}

function teamStats() { return { kills: 0, deaths: 0, dealt: 0, taken: 0, shots: 0, hits: 0, heads: 0 }; }

function visibleFromNav(match: Match, target: PlayerState) {
  const chest: Vec3 = [target.x, target.y + 1.1, target.z];
  return navFor(match).nodes.filter(n => lineOfSight(match.map, [n.x, n.y + match.map.eye, n.z], chest));
}

const waitingFields = new WeakMap<ReturnType<typeof navFor>, Map<string, Float64Array>>();

// On ordinary stationary starts the route points toward the opposing spawns. Check whether a
// step toward them moves away from every sightline to the actual waiting rival.
function waitingSightlineField(match: Match, target: PlayerState) {
  const nav = navFor(match);
  let fields = waitingFields.get(nav);
  if (!fields) waitingFields.set(nav, fields = new Map());
  const key = [target.x, target.y, target.z].join(',');
  let field = fields.get(key);
  if (!field) {
    field = distanceField(nav, visibleFromNav(match, target));
    fields.set(key, field);
  }
  return (me: PlayerState) => {
    const node = nav.nearest(me.x, me.y, me.z);
    return node ? field[node.id] : Infinity;
  };
}

// Prepare the stationary Frostcourt drill. The walkable route is available only to the trainer.
function prepareSightlineDrill(match: Match, target: PlayerState, pilot: PlayerState, spec: MatchSpec) {
  const nav = navFor(match);
  const visible = visibleFromNav(match, target);
  // Bit zero selects the initial yaw. Use other bits to select the drill independently.
  const drill = spec.sightlineEdge ? 2 : (spec.seed >>> 1) % 8;
  let startKind = 'spawn';
  // Most trials begin at spawn. Practice the missed turn separately after the pilot reaches an opening.
  if (!spec.ledge && !spec.encounter && drill % 4 === 0) {
    const openings = visible.filter(n => {
      const range = Math.hypot(n.x - target.x, n.z - target.z);
      return range >= 4 && range <= 24 && n.links.length >= 4 && Math.abs(n.y - target.y) < 1;
    });
    if (openings.length) {
      const random = seededRandom(spec.seed);
      const opening = openings[Math.floor(random() * openings.length)];
      // Practice a turn just outside the horizontal field of view on half the seeds.
      // The other half retain the full rear search, with the same draws on both seats.
      const nearTurn = (spec.seed & 128) !== 0;
      startKind = nearTurn ? 'near-turn' : 'visible-turn';
      const bearing = Math.atan2(opening.x - target.x, opening.z - target.z);
      const turn = (random() < .5 ? -1 : 1) * ((nearTurn ? 60 : 120) + 40 * random()) * Math.PI / 180;
      Object.assign(pilot, { x: opening.x, y: opening.y, z: opening.z, yaw: wrapAngle(bearing - turn),
        pitch: 0, vx: 0, vy: 0, vz: 0, grounded: true });
    }
  }
  const field = distanceField(nav, visible);
  // A single clear ray at a corner can disappear before the next noticing decision.
  // Score progress to an opening that remains visible from the neighboring walkable cells.
  let rewardField = field;
  const clear = new Set(visible.map(node => node.id));
  if (!spec.ledge && !spec.encounter) {
    const interior = visible.filter(node => node.links.length >= 4 && node.links.every(id => clear.has(id)));
    if (interior.length) {
      const interiorField = distanceField(nav, interior);
      const start = nav.nearest(pilot.x, pilot.y, pilot.z);
      if (start && Number.isFinite(interiorField[start.id])) rewardField = interiorField;
    }
  }
  // Full-spawn searches often pass within 1–3 walkable meters of sight without crossing the corner.
  // Sample those blind approaches around the waiting rival, including routes off the shortest spawn path.
  if (!spec.ledge && !spec.encounter && drill === 3) {
    const head: Vec3 = [target.x, target.y + playerHitbox(target.crouched).headY, target.z];
    const corners = nav.nodes.filter(n => field[n.id] >= 1 && field[n.id] <= 3 &&
      Number.isFinite(rewardField[n.id]) && Math.hypot(n.x - target.x, n.z - target.z) <= 15 &&
      !lineOfSight(match.map, [n.x, n.y + match.map.eye, n.z], head));
    if (corners.length) {
      const corner = corners[Math.floor(seededRandom(spec.seed)() * corners.length)];
      Object.assign(pilot, { x: corner.x, y: corner.y, z: corner.z, vx: 0, vy: 0, vz: 0, grounded: true });
      startKind = 'blind-corner';
    }
  }
  // On a separate subset, start on the last few meters of the route to a stable sightline.
  if (!spec.ledge && !spec.encounter && drill === 2) {
    const spawn = nav.nearest(pilot.x, pilot.y, pilot.z);
    const remaining = 5 * seededRandom(spec.seed)();
    if (spawn && Number.isFinite(rewardField[spawn.id]) && rewardField[spawn.id] > remaining) {
      let node = spawn;
      let start: typeof node | undefined;
      const practiceEdge = spec.sightlineEdge !== undefined || (spec.seed & 16) !== 0;
      const startOccluded = spec.sightlineEdge ? spec.sightlineEdge === 'occluded' : (spec.seed & 32) === 0;
      while (true) {
        if (!start && rewardField[node.id] <= remaining) start = node;
        if (start && !practiceEdge) break;
        const next = node.links.find((id, i) => Math.abs(rewardField[id] + node.costs[i] - rewardField[node.id]) < 1e-6);
        if (next === undefined) break;
        // Sample both sides of the first sightline in the final five meters.
        // Routes with no transition retain their usual sampled start.
        if (practiceEdge && rewardField[node.id] <= 5 && !clear.has(node.id) && clear.has(next)) {
          const exit = nav.nodes[next];
          start = startOccluded ? node : exit;
          // At half the scheduled crossings, start facing along the walkable link.
          // Other starts still require finding the turn from the original heading.
          if (spec.sightlineEdge && (spec.seed & 64) !== 0) {
            const heading = Math.atan2(node.x - exit.x, node.z - exit.z);
            const jitter = (seededRandom(spec.seed ^ 23981)() - .5) * .8;
            pilot.yaw = wrapAngle(heading + jitter);
          }
          startKind = clear.has(start.id) ? 'edge-visible' : 'edge-occluded';
          break;
        }
        node = nav.nodes[next];
      }
      if (start) {
        if (startKind === 'spawn') startKind = 'short-approach';
        Object.assign(pilot, { x: start.x, y: start.y, z: start.z, vx: 0, vy: 0, vz: 0, grounded: true });
      }
    }
  }
  const distance = (me: PlayerState) => {
    const node = nav.nearest(me.x, me.y, me.z);
    return node ? rewardField[node.id] / SIGHTLINE_DISTANCE_SCALE : Infinity;
  };
  return { distance, startKind };
}

function play(spec: MatchSpec, policy: { path: string; axisStd: number[] } | null, rewards: Rewards,
  learner: { kind: 'train' } | { kind: 'eval'; path: string; sample: boolean }) {
  const seats = new Map<string, Seat>();
  // A bounded slice of training rehearses the ordinary spawn observation used by the spawn audit. All other
  // rollouts retain the candidate's lanes; evaluation always uses the supplied release unchanged.
  const spawnReview = learner.kind === 'train' && spec.spawnReview === true;
  // Only ordinary, lane-enabled spawn starts train the fork. Encounter drills have relocated players.
  if (spec.encounter || spawnReview) rewards = { ...rewards, openingFork: 0 };
  if (spec.layout !== '1v1') rewards = { ...rewards, respawnRefind: 0 };
  const opponentModel = spec.opponent.kind === 'model' ? spawnReviewModel(loadModel(spec.opponent.path), spawnReview) : null;
  const opponentStd = spec.opponent.kind === 'model' && spec.opponent.sample && policy ? policy.axisStd : undefined;
  // Filled once the match is placed: the learners' controllers read it when they score climbing.
  const drill: { ledgeTop: number | null } = { ledgeTop: null };
  const pilotId = spec.team + '0';
  const exchange = learner.kind === 'train' && spec.liveExchangeLeg !== undefined && (spec.layout === '1v1' || spec.layout === '2v2') && spec.opponent.kind === 'model'
    ? new LiveExchange(spec.liveExchangeLeg, spec.seed, pilotId) : undefined;
  const { match: m, ids, ledgeTop, retreat } = createMatch(spec, (id, team, seed) => {
    const mine = team === spec.team;
    if (learner.kind === 'eval' && mine) {
      const model = loadModel(learner.path);
      return frozenController(model, seed, learner.sample && !!policy, policy?.axisStd);
    }
    if (mine || spec.opponent.kind === 'self') {
      const seat = newSeat(id, team);
      seats.set(id, seat);
      return learningController(policy!.path, policy!.axisStd, seat, seed, rewards, drill, spawnReview, !!exchange && id === pilotId);
    }
    if (spec.opponent.kind === 'scripted') return scriptedController(spec.opponent.skill, seed);
    return frozenController(opponentModel!, seed, !!opponentStd, exchange ? policy!.axisStd : opponentStd, exchange);
  });
  drill.ledgeTop = ledgeTop;
  const teamOf = (id: string): Team | undefined => ids.A.includes(id) ? 'A' : ids.B.includes(id) ? 'B' : undefined;
  const stats = { A: teamStats(), B: teamStats() };
  const other: Team = spec.team === 'A' ? 'B' : 'A';
  const waiting = learner.kind === 'train' && spec.stationaryOpening && spec.layout === '1v1' && spec.opponent.kind !== 'self'
    ? m.slots.get(ids[other][0]) : undefined;
  const pilot = seats.get(ids[spec.team][0]);
  const closeDuel = pilot && spec.layout === '1v1' && spec.encounter && !spec.smoke && !spec.ledge &&
    !spec.lostContact && !spec.far && !waiting && spec.opponent.kind !== 'self';
  const rivalController = waiting?.controller;
  const start = m.tick;
  const waitLimit = Math.min(30, spec.seconds / 2) * TICK;
  let stationaryOpeningTicks = 0;
  let bestRouteDistance: number | undefined;
  let bestClearAlignment = 0;
  let scoredDecisions = 0;
  if (waiting) {
    waiting.controller = undefined;
    // Half the mirrored waiting drills start with the learner looking off the spawn heading.
    // Use the same angular offset on both sides without consuming any action or equipment RNG.
    if (spec.seed % 2) {
      const me = m.player(ids[spec.team][0])!;
      const offset = (seededRandom(spec.seed)() - .5) * Math.PI * 1.8;
      me.yaw = wrapAngle(me.yaw + offset);
    }
  }
  // Lost-contact drill: the rival shows itself for 0.6-1.2 s, walks out of the learner's sight and waits there until it
  // is found again, hit or killed, or 12 s have passed; then its own controller takes over.
  const hiding = learner.kind === 'train' && retreat && spec.opponent.kind !== 'self' ? m.slots.get(ids[other][0]) : undefined;
  const hidingController = hiding?.controller;
  let lostSince: number | null = null;
  if (hiding) hiding.controller = retreatController(retreat!, Math.round((.6 + .6 * seededRandom(spec.seed ^ 0x5bd1e995)()) * TICK));
  const sightline = waiting && spec.map === 'frostcourt'
    ? prepareSightlineDrill(m, waiting.state, m.player(ids[spec.team][0])!, spec) : undefined;
  const sightlineDistance = sightline?.distance;
  const waitingDistance = waiting && !sightline && !spec.ledge && !spec.encounter && !spec.smoke && !spec.loadout
    ? waitingSightlineField(m, waiting.state) : undefined;
  if (waitingDistance && waiting && pilot) {
    let turn = new WaitingSearchTurn();
    pilot.waitingTurn = (me, newLife) => {
      if (newLife) turn = new WaitingSearchTurn();
      const target = waiting.state;
      const clear = m.heroes.visible([me.x, me.y + playerEye(m.map, me), me.z], [target.x, target.y + 1.1, target.z]);
      return turn.step(me.yaw, clear ? Math.atan2(me.x - target.x, me.z - target.z) : undefined);
    };
  }
  let lastWaitingDistance: number | undefined;
  let noticedWhileWaiting = false;
  if (pilot && !spec.ledge && !spec.encounter) pilot.openingDistance = sightlineDistance;
  const end = m.tick + spec.seconds * TICK;
  let lastScore = { ...m.score };
  let seen = 0, liveTicks = 0, moving = 0, stuck = 0, abilities = 0, throws = 0, swaps = 0;
  let frags = 0, smokes = 0, fragKills = 0, fragDeaths = 0, selfHarm = 0;
  const lastSlot = new Map<string, number>();
  const prevPos = new Map<string, [number, number, number]>();
  const stepSmoke = learner.kind === 'train' && spec.midfightSmoke !== undefined && !spec.encounter && !waiting
    ? midfightSmokePractice(m, m.player(ids[spec.team][0])!, ids[other][0], spec.midfightSmoke, spec.seed) : undefined;
  let midfightSmokePlaced = false;
  while (m.phase === 'live' && m.tick < end) {
    if (stepSmoke?.()) midfightSmokePlaced = true;
    m.step();
    const events = m.snapshot().events;
    for (const e of events) {
      if (e.t === 'throw' && teamOf(e.id) === spec.team) { throws++; if (e.kind === 'frag') frags++; else smokes++; }
      if (e.t === 'ability' && e.action === 'accepted' && teamOf(e.id) === spec.team) abilities++;
      if (e.t === 'shot') { const t = teamOf(e.id); if (t) stats[t].shots++; }
      // A frag's blast also hurts its thrower: that counts as damage taken.
      if (e.t === 'hit' && e.shooter === e.victim) {
        if (teamOf(e.victim) === spec.team) selfHarm += e.dmg;
        const victim = seats.get(e.victim);
        if (victim?.rew.length) victim.rew[victim.rew.length - 1] -= (rewards.selfHarm ?? rewards.taken) * e.dmg;
      }
      if (e.t === 'hit' && e.shooter !== e.victim) {
        const ts = teamOf(e.shooter), tv = teamOf(e.victim);
        if (ts && tv && ts !== tv) {
          // In an ordinary close encounter, credit the first damaging hit on a crossing rival.
          // Measure transverse speed in the world so a turn of the shooter's camera cannot earn it.
          if (closeDuel && ts === spec.team && e.dmg > 0 && stats[ts].dealt === 0 && m.tick - start <= TICK / 2 && pilot.rew.length) {
            const me = m.player(e.shooter)!, target = m.player(e.victim)!;
            const dx = target.x - me.x, dz = target.z - me.z;
            const range = Math.hypot(dx, dz);
            if (range > 0 && range <= 12 && Math.abs(dx * target.vz - dz * target.vx) > range) {
              pilot.rew[pilot.rew.length - 1] += .08 * rewards.kill;
            }
          }
          exchange?.hit(e.shooter, e.victim, e.dmg);
          stats[ts].hits++; stats[ts].dealt += e.dmg; if (e.head) stats[ts].heads++; stats[tv].taken += e.dmg;
          const shooter = seats.get(e.shooter), victim = seats.get(e.victim);
          if (shooter?.rew.length) shooter.rew[shooter.rew.length - 1] += rewards.dealt * e.dmg;
          if (victim?.rew.length) victim.rew[victim.rew.length - 1] -= rewards.taken * e.dmg;
        }
      }
      if (e.t === 'kill') {
        const tk = teamOf(e.killer), tv = teamOf(e.victim);
        if (tk && tv && tk !== tv) {
          stats[tk].kills++; stats[tv].deaths++;
          if (e.w === FRAG_KILL) { if (tk === spec.team) fragKills++; else fragDeaths++; }
          const killer = seats.get(e.killer), victim = seats.get(e.victim);
          if (killer?.rew.length) killer.rew[killer.rew.length - 1] += rewards.kill;
          if (victim?.rew.length) victim.rew[victim.rew.length - 1] -= rewards.death;
        }
      }
    }
    if (exchange && pilot) exchange.afterStep(m.tick, m.player(pilotId)!, id => m.player(id), pilot.exchangeDecision);
    if (waiting && !waiting.controller) {
      stationaryOpeningTicks = m.tick - start;
      // Give the learner feedback on detours around walls before the first contact.
      // Only a new nearest point on the walkable route counts; pacing cannot earn it twice.
      if (pilot && pilot.obs.length > scoredDecisions) {
        scoredDecisions = pilot.obs.length;
        const row = pilot.obs[scoredDecisions - 1];
        const me = m.player(ids[spec.team][0])!;
        if (pilot.flags[scoredDecisions - 1] & 1) {
          bestRouteDistance = undefined;
          lastWaitingDistance = undefined;
          bestClearAlignment = 0;
        }
        // On the Frostcourt spawn drill, reaching a sightline often leaves the camera facing the wall.
        // Credit only new best headings toward the unobstructed target, once per life.
        if (sightlineDistance && !spec.ledge) {
          const target = waiting.state;
          const eye: Vec3 = [me.x, me.y + playerEye(m.map, me), me.z];
          if (m.heroes.visible(eye, [target.x, target.y + 1.1, target.z])) {
            const direction = Math.atan2(me.x - target.x, me.z - target.z);
            const alignment = 1 - Math.abs(wrapAngle(direction - me.yaw)) / Math.PI;
            if (alignment > bestClearAlignment) {
              if (!(pilot.flags[scoredDecisions - 1] & 1) && scoredDecisions >= 2) {
                pilot.rew[scoredDecisions - 2] += .15 * rewards.kill * (alignment - bestClearAlignment);
              }
              bestClearAlignment = alignment;
            }
          }
        }
        const distance = sightlineDistance ? sightlineDistance(me)
          : (row[FRONT_SIN] || row[FRONT_COS]) ? row[FRONT_DISTANCE] : Infinity;
        const toSight = waitingDistance?.(me);
        const movedAway = toSight !== undefined && Number.isFinite(toSight) &&
          lastWaitingDistance !== undefined && toSight > lastWaitingDistance + 1e-6;
        lastWaitingDistance = toSight;
        if (Number.isFinite(distance)) {
          if (bestRouteDistance === undefined) bestRouteDistance = distance;
          else if (distance < bestRouteDistance) {
            // Consume the route record even when its progress cannot earn search credit.
            const gain = movedAway ? 0 : bestRouteDistance - distance;
            pilot.rew[scoredDecisions - 2] += rewards.approach * gain;
            // While searching from spawn, distinguish advancing along the route from
            // strafing the same distance with the camera facing away. Credit only
            // new route progress backed by measured forward travel in this life.
            const previous = pilot.trail.at(-2), current = pilot.trail.at(-1);
            if (!row[0] && !spec.encounter && !spec.ledge && (!sightline || sightline.startKind === 'spawn') && previous && current && pilot.lastYaw !== null) {
              const forward = -(current[0] - previous[0]) * Math.sin(pilot.lastYaw) -
                (current[1] - previous[1]) * Math.cos(pilot.lastYaw);
              const forwardGain = Math.min(gain, Math.max(0, forward) / SIGHTLINE_DISTANCE_SCALE);
              pilot.rew[scoredDecisions - 2] += .5 * rewards.approach * forwardGain;
            }
            // Full-spawn searches often cover the route but stop just outside the opening.
            // Pay for each of the last five walkable meters once per life, up to one third
            // of the approach reward. Crossing the same corner twice earns no extra credit.
            if (pilot.openingDistance) {
              const finalStretch = 5 / SIGHTLINE_DISTANCE_SCALE;
              const advance = Math.min(bestRouteDistance, finalStretch) - distance;
              if (advance > 0) pilot.rew[scoredDecisions - 2] += rewards.approach * advance / (3 * finalStretch);
            }
            bestRouteDistance = distance;
          }
        }
      }
      const noticed = (pilot?.obs.at(-1)?.[0] ?? 0) > 0;
      noticedWhileWaiting ||= noticed;
      if (noticed && pilot && stationaryOpeningTicks >= TICK && pilot.rew.length >= 2 && !(pilot.flags.at(-1)! & 1)) {
        // Credit the decision that brought the waiting opponent into view, once per opening.
        pilot.rew[pilot.rew.length - 2] += .15 * rewards.kill;
      }
      if (noticed || stats[other].taken > 0 || stationaryOpeningTicks >= waitLimit) {
        if (pilot) {
          pilot.openingDistance = undefined;
          pilot.waitingTurn = undefined;
        }
        waiting.controller = rivalController;
      }
    }
    if (hiding && hiding.controller !== hidingController) {
      const noticed = (pilot?.obs.at(-1)?.[0] ?? 0) > 0;
      // The seat starts this clock only after a contact in the current life. A first sighting or a brief flicker cannot end the drill.
      const reacquired = noticed && pilot?.flags.at(-1) === 0 && lostSince !== null && m.tick - lostSince >= TICK;
      lostSince = pilot?.lostSince ?? null;
      if (reacquired || stats[other].taken > 0 || !hiding.state.alive || m.tick - start >= 12 * TICK)
        hiding.controller = hidingController;
    }
    if (m.score.A !== lastScore.A || m.score.B !== lastScore.B) {
      for (const seat of seats.values()) {
        if (!seat.rew.length) continue;
        const other: Team = seat.team === 'A' ? 'B' : 'A';
        seat.rew[seat.rew.length - 1] += rewards.team * ((m.score[seat.team] - lastScore[seat.team]) - (m.score[other] - lastScore[other]));
      }
      lastScore = { ...m.score };
    }
    // Behaviour counters for the learner's team.
    for (const id of ids[spec.team]) {
      const p = m.player(id)!;
      if (!p.alive) { prevPos.delete(id); continue; }
      liveTicks++;
      if (lastSlot.has(id) && lastSlot.get(id) !== p.weaponSlot) swaps++;
      lastSlot.set(id, p.weaponSlot);
      const prev = prevPos.get(id);
      if (prev && prev[2] === p.lifeId) {
        const speed = Math.hypot(p.vx, p.vz);
        if (speed > .5 || Math.hypot(p.x - prev[0], p.z - prev[1]) > 0) moving++;
        else stuck++;
      }
      prevPos.set(id, [p.x, p.z, p.lifeId]);
    }
    void seen;
  }
  const ended = m.phase !== 'live';
  const margin = m.score[spec.team] - m.score[other];
  for (const seat of seats.values()) {
    if (!seat.rew.length) continue;
    const k = seat.rew.length - 1;
    if (ended) {
      const mine = m.score[seat.team], theirs = m.score[seat.team === 'A' ? 'B' : 'A'];
      seat.rew[k] += rewards.win * Math.sign(mine - theirs);
      seat.flags[k] |= 2;
    } else seat.flags[k] |= 4;
  }
  return { seats: [...seats.values()], result: { map: spec.map, layout: spec.layout, team: spec.team, opponent: spec.opponentName,
    ...(spawnReview ? { spawnReview: true } : {}),
    ...(exchange ? { liveExchange: { ...exchange.report, leg: spec.liveExchangeLeg } } : {}),
    ...(waiting ? { stationaryOpeningTicks } : {}),
    ...(stepSmoke ? { midfightSmokePlaced } : {}),
    ...(sightline && !spec.encounter && !spec.ledge ? { sightlineStart: sightline.startKind, noticedWhileWaiting } : {}),
    recallRespawns: [...seats.values()].reduce((n, s) => n + (s.recall?.stats.respawns ?? 0), 0),
    recallOpportunities: [...seats.values()].reduce((n, s) => n + (s.recall?.stats.opportunities ?? 0), 0),
    recallPaid: [...seats.values()].reduce((n, s) => n + (s.recall?.stats.paid ?? 0), 0),
    recallReward: [...seats.values()].reduce((n, s) => n + (s.recall?.stats.reward ?? 0), 0),
    forkTrials: [...seats.values()].reduce((n, s) => n + s.forkTrials, 0),
    forkCredit: [...seats.values()].reduce((n, s) => n + s.forkCredit, 0),
    margin, ended, score: m.score, ticks: liveTicks, stuck, moving, abilities, throws, swaps,
    frags, smokes, fragKills, fragDeaths, selfHarm,
    flanks: [...seats.values()].filter(s => teamOf(s.id) === spec.team).reduce((n, s) => n + s.flanksPlanned, 0),
    flanksReached: [...seats.values()].filter(s => teamOf(s.id) === spec.team).reduce((n, s) => n + s.flanksReached, 0),
    mine: stats[spec.team], theirs: stats[other] } };
}

/** Kickstarting data: a frozen earlier policy's outputs for what a version 5 student would see.
 *
 * A version 5 teacher is recorded at its own decisions, with the observation it decided on: a second observer would
 * draw its own aim-perception error and observe on another tick (each seat decides on its own phase), so its rows
 * would pair inputs with outputs meant for a different view. With `noise`, the acting policy samples its controls
 * as training rollouts do (Gaussian axes, Bernoulli keys, categorical slot), so the rows also cover the states a
 * learner's own exploration leads to (DART, Laskey et al. 2017). With a `studentPath`, the student acts and the
 * teacher labels the observations the student meets (DAgger, Ross et al. 2011). */
function distill(spec: MatchSpec, teacherPath: string, interval: number, noise?: number[], studentPath?: string) {
  const teacher = loadModel(teacherPath);
  const rows: { obs: number[]; logits: number[]; start: boolean }[] = [];
  const { match: m } = createMatch(spec, (id, team, seed) => {
    if (team !== spec.team) {
      if (spec.opponent.kind === 'scripted') return scriptedController(spec.opponent.skill, seed);
      return frozenController(spec.opponent.kind === 'model' ? loadModel(spec.opponent.path) : teacher, seed);
    }
    const random = seededRandom(seed);
    if (teacher.version === 5) {
      const student = studentPath ? loadModel(studentPath) : null;
      const pilot = student ?? teacher;
      // The labelling teacher keeps its own context window over the same observations the pilot reads.
      const labels = student ? createNeuralPolicy(teacher) : null;
      const teacherInputs = featureCount(teacher);
      const act = noise ? sampler(noise, random) : pilot.play ? playAction(pilot.play, random) : greedyAction;
      const actor = neuralBotControl(pilot, (obs, out, first, full) => {
        const seen = [...(full ?? obs)];
        if (first) labels?.reset();
        const label = labels ? labels.think(seen.slice(0, teacherInputs)) : out;
        rows.push({ obs: seen, logits: [...label], start: first });
        return act(obs, out, first);
      }, random);
      let seq = 0;
      return { think(match, pid) {
        const me = match.player(pid)!;
        const input: Input = { seq: ++seq, view: match.tick, yaw: me.yaw, pitch: me.pitch, mx: 0, mz: 0, buttons: 0, weapon: me.weaponSlot };
        if (!(me.alive && match.phase === 'live')) { actor.reset(); return input; }
        return actor.apply(match, me, input);
      } };
    }
    let logits: number[] = Array(14).fill(0);
    // The teacher acts the way it plays in the game (its key and slot cut-offs), so the recorded states include its
    // throws, jumps and swaps; the student learns from its logits.
    const act = teacher.play ? playAction(teacher.play, random) : greedyAction;
    const actor = neuralBotControl(teacher, (obs, out, first) => { logits = out; return act(obs, out, first); }, random);
    const observer = botObserver(random);
    let life = -1, next = 0, seq = 0, start = true;
    return { think(match, pid) {
      const me = match.player(pid)!;
      const input: Input = { seq: ++seq, view: match.tick, yaw: me.yaw, pitch: me.pitch, mx: 0, mz: 0, buttons: 0, weapon: me.weaponSlot };
      if (!(me.alive && match.phase === 'live')) { actor.reset(); observer.reset(); life = -1; return input; }
      if (life !== me.lifeId) { life = me.lifeId; next = match.tick; start = true; observer.reset(); }
      observer.tick(match, me);
      const features = match.tick >= next ? observer.observe(match, me) : null;
      actor.apply(match, me, input);
      if (features) {
        rows.push({ obs: features, logits: logits.slice(), start });
        start = false;
        next = match.tick + interval;
      }
      observer.turned(wrapAngle(input.yaw - me.yaw), input.pitch - me.pitch);
      return input;
    } };
  });
  const end = m.tick + spec.seconds * TICK;
  while (m.phase === 'live' && m.tick < end) { m.step(); m.snapshot(); }
  return rows;
}

function writeTrajectories(out: string, seats: Seat[]) {
  const rows = seats.reduce((n, s) => n + s.rew.length, 0);
  const obs = new Float32Array(rows * V5_FEATURE_COUNT), priv = new Float32Array(rows * PRIV_SIZE);
  const act = new Float32Array(rows * ACT), rew = new Float32Array(rows), flags = new Uint8Array(rows);
  let r = 0;
  for (const seat of seats) for (let i = 0; i < seat.rew.length; i++, r++) {
    obs.set(seat.obs[i], r * V5_FEATURE_COUNT); priv.set(seat.priv[i], r * PRIV_SIZE); act.set(seat.act[i], r * ACT);
    rew[r] = seat.rew[i]; flags[r] = seat.flags[i];
  }
  writeFileSync(out + '.obs', Buffer.from(obs.buffer)); writeFileSync(out + '.priv', Buffer.from(priv.buffer));
  writeFileSync(out + '.act', Buffer.from(act.buffer)); writeFileSync(out + '.rew', Buffer.from(rew.buffer));
  writeFileSync(out + '.flags', Buffer.from(flags.buffer));
  return rows;
}

interface Command {
  cmd: 'collect' | 'eval' | 'info' | 'distill';
  teacher?: string; interval?: number; student?: string;
  policy?: string; axisStd?: number[]; matches?: MatchSpec[]; out?: string; rewards?: Partial<Rewards>;
  sample?: boolean;
}

function handle(command: Command) {
  if (command.cmd === 'info') return { features: V5_FEATURE_COUNT, priv: PRIV_SIZE, act: ACT };
  if (command.cmd === 'distill') {
    const rows = (command.matches ?? []).flatMap(spec => distill(spec, command.teacher!, command.interval ?? 6,
      spec.noisy ? command.axisStd ?? [.05, .05, .3, .3] : undefined, command.student));
    const obs = new Float32Array(rows.length * V5_FEATURE_COUNT), logits = new Float32Array(rows.length * 14), flags = new Uint8Array(rows.length);
    rows.forEach((r, i) => { obs.set(r.obs, i * V5_FEATURE_COUNT); logits.set(r.logits, i * 14); flags[i] = r.start ? 1 : 0; });
    writeFileSync(command.out + '.obs', Buffer.from(obs.buffer));
    writeFileSync(command.out + '.logits', Buffer.from(logits.buffer));
    writeFileSync(command.out + '.flags', Buffer.from(flags.buffer));
    return { rows: rows.length, results: [] };
  }
  const rewards = { ...DEFAULT_REWARDS, ...command.rewards };
  const policy = command.policy ? { path: command.policy, axisStd: command.axisStd ?? [.5, .5, .5, .5] } : null;
  if (command.policy) {
    // Reload weights from disk each command: the learner rewrites the same file every update.
    const raw = JSON.parse(readFileSync(command.policy, 'utf8'));
    void raw;
  }
  const results = [];
  const allSeats: Seat[] = [];
  for (const spec of command.matches ?? []) {
    const learner = command.cmd === 'eval' ? { kind: 'eval' as const, path: command.policy!, sample: !!command.sample } : { kind: 'train' as const };
    const { seats, result } = play(spec, policy, rewards, learner);
    allSeats.push(...seats);
    results.push(result);
  }
  const rows = command.cmd === 'collect' ? writeTrajectories(command.out!, allSeats) : 0;
  return { rows, results };
}

const rl = createInterface({ input: process.stdin });
rl.on('line', line => {
  if (!line.trim()) return;
  let reply;
  try { reply = { ok: true, ...handle(JSON.parse(line)) }; }
  catch (error) { reply = { ok: false, error: error instanceof Error ? error.stack ?? error.message : String(error) }; }
  process.stdout.write(JSON.stringify(reply) + '\n');
});
