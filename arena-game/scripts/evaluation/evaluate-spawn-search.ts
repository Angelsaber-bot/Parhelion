import { scoreSearchProgress } from '../search-progress.ts';
import { getMap } from '../../shared/maps/arenaMap.ts';
import { greedyAction, neuralBotControl, playAction } from '../../shared/ai/botNeuralControl.ts';
import { randomBotHero, randomBotLoadout, randomBotUtility, TICK_HZ } from '../../shared/content.ts';
import { humanObservation, wrapAngle } from '../../shared/combat/humanCombat.ts';
import { opponentWithLaneRandom } from '../../shared/ai/learnedOpponent.ts';
import { Match } from '../../shared/match.ts';
import { decisionTicks, type NeuralPolicyModel } from '../../shared/ai/neuralPolicy.ts';
import { trialSeed } from '../self-play-seeds.ts';

export function rng(seed: number) {
  let value = seed >>> 0;
  return () => ((value = (Math.imul(value, 1664525) + 1013904223) >>> 0) + .5) / 4294967296;
}

interface Trial { map: string; side: 'A' | 'B'; seed: number; waiting: boolean }
export function fixtures(maps: string[], seed: number, repeats: number): Trial[] {
  return maps.flatMap(map => Array.from({ length: repeats }, (_, i) => (['A', 'B'] as const).map(side => ({
    map, side, seed: trialSeed(seed, 'search-spawn', map, i), waiting: (trialSeed(seed, 'search-wait', map) + i) % 2 === 0,
  }))).flat());
}

export function playSpawnTrial(model: NeuralPolicyModel, opponent: NeuralPolicyModel, trial: Trial, seconds: number) {
  const game = new Match(getMap(trial.map), '1v1'), random = rng(trial.seed);
  let visible = false, acquired = false, damage = 0, received = 0, spins = 0, windows = 0, stalled = 0, contacts = 0;
  let firstSight: boolean | undefined;
  let scanTurn = 0, scanEndX = 0, scanEndZ = 0, postScanWindows = 0, postScanStalls = 0;
  let travel = 0, heading = 0, reach = 0, bestReach = 0, life = -1, originX = 0, originZ = 0;
  let startX = 0, startZ = 0, previousYaw = 0, windowRange = 0, unseen = true, frames = 0, seq = 0;
  let forwardTravel = 0, backwardTravel = 0, lateralTravel = 0, forwardRequests = 0, unseenTicks = 0, forwardInput = 0;
  const cells = new Set<string>();
  const openingRoute = new Set<string>();
  const decisions: Parameters<typeof scoreSearchProgress>[0] = [];
  const samplingRandom = model.version === 5 && (model.play?.sample || (model.play?.keys && model.play.threshold === undefined)) ? rng(trial.seed) : undefined;
  const select = model.version === 5 && model.play ? playAction(model.play, samplingRandom ?? rng(trial.seed)) : greedyAction;
  const actor = neuralBotControl(model, (obs, logits, reset) => {
    visible = !!obs[0]; acquired ||= visible;
    if (firstSight === undefined) {
      const me = game.player('pilot')!, rival = game.player('rival')!;
      // Eligibility uses the physical sightline before the noticing delay.
      firstSight = !!humanObservation(game.map, me, [{ team: rival.team, crouched: rival.crouched,
        feet: [rival.x, rival.y, rival.z] }], (a, b) => game.heroes.visible(a, b), [0, 0],
        undefined, undefined, (a, b) => game.heroes.visible(a, b, true))[0];
    }
    if (visible) contacts++;
    const action = select(obs, logits, reset);
    decisions.push({ obs, reset, axes: action.axes.slice(0, 4), reward: 0 });
    return action;
  }, samplingRandom, samplingRandom ? undefined : rng(trial.seed));
  const other = trial.side === 'A' ? 'B' : 'A';
  const kit = (team: 'A' | 'B') => ({ skins: [], bot: true, team,
    char: randomBotHero([...game.slots.values()].map(slot => slot.info), team, random),
    loadout: randomBotLoadout(random), utility: randomBotUtility(random) });
  game.addPlayer('pilot', { ...kit(trial.side), name: 'pilot' }, {
    think(match, id) {
      const me = match.player(id)!;
      const input = { seq: ++seq, view: match.tick, yaw: me.yaw, pitch: me.pitch, mx: 0, mz: 0, buttons: 0, weapon: me.weaponSlot };
      if (me.alive && match.phase === 'live') {
        actor.apply(match, me, input);
        forwardInput = input.mz;
        return input;
      }
      actor.reset(); return input;
    },
  });
  game.addPlayer('rival', { ...kit(other), name: 'rival' },
    trial.waiting ? undefined : opponentWithLaneRandom(opponent, rng(trial.seed)));
  game.phase = 'countdown'; game.phaseT = 1; game.step(); game.snapshot();
  const isLive = () => game.phase === 'live';
  // Include the actual lobby spawn heading alongside randomized starts.
  if (trial.seed % 2) for (const slot of game.slots.values()) slot.state.yaw = wrapAngle(slot.state.yaw + (random() - .5) * Math.PI * 1.8);
  for (let tick = 0; tick < seconds * TICK_HZ; tick++) {
    const me = game.player('pilot')!, x = me.x, z = me.z, previousLife = me.lifeId;
    game.step();
    for (const ev of game.snapshot().events) if (ev.t === 'hit') {
      if (ev.shooter === 'pilot') damage += ev.dmg;
      if (ev.victim === 'pilot') received += ev.dmg;
    }
    if (!me.alive) continue;
    if (!visible && previousLife === me.lifeId && isLive()) {
      unseenTicks++;
      if (forwardInput > .3) forwardRequests++;
      const dx = me.x - x, dz = me.z - z, sin = Math.sin(me.yaw), cos = Math.cos(me.yaw);
      const forward = -dx * sin - dz * cos;
      forwardTravel += forward;
      backwardTravel += Math.max(0, -forward);
      lateralTravel += Math.abs(dx * cos - dz * sin);
    }
    if (life !== me.lifeId) {
      life = me.lifeId; frames = 0; originX = me.x; originZ = me.z; previousYaw = me.yaw;
      reach = 0;
    }
    if (frames === 0) { startX = me.x; startZ = me.z; windowRange = 0; unseen = true; heading = 0; scanTurn = 0; }
    reach = Math.max(reach, Math.hypot(me.x - originX, me.z - originZ)); bestReach = Math.max(bestReach, reach);
    const cell = Math.floor(me.x / 3) + ',' + Math.floor(me.z / 3);
    cells.add(cell);
    if (tick < 8 * TICK_HZ && Math.hypot(me.x - originX, me.z - originZ) >= 3) openingRoute.add(cell);
    travel += Math.min(1, Math.hypot(me.x - x, me.z - z));
    const yawChange = wrapAngle(me.yaw - previousYaw);
    // One second of scanning followed by two seconds of measured world movement.
    if (frames < TICK_HZ) scanTurn += Math.abs(yawChange);
    if (frames === TICK_HZ - 1) { scanEndX = me.x; scanEndZ = me.z; }
    heading += yawChange; previousYaw = me.yaw;
    windowRange = Math.max(windowRange, Math.hypot(me.x - startX, me.z - startZ)); unseen &&= !visible;
    if (++frames === 3 * TICK_HZ) {
      if (unseen) {
        if (scanTurn >= Math.PI / 4) {
          postScanWindows++;
          if (Math.hypot(me.x - scanEndX, me.z - scanEndZ) < 1.5) postScanStalls++;
        }
        windows++; if (windowRange < 1.5) stalled++;
        if (windowRange < 2.5 && Math.abs(heading) > Math.PI * .65) spins++;
      }
      frames = 0;
    }
  }
  const { recovered, stayedBlocked, clearRetreatWindows } = scoreSearchProgress(decisions, game.map.data.bounds, decisionTicks(model), TICK_HZ);
  return { recovered, stayedBlocked, clearRetreatWindows, postScanWindows, postScanStalls, openingRoute, cells: cells.size, reach: bestReach, spins, stalled, windows, acquired: Number(acquired),
    contacts, damage, received, travel, forwardTravel, backwardTravel, lateralTravel, forwardRequests, unseenTicks, initiallyVisible: Number(firstSight) };
}

export function assess(model: NeuralPolicyModel, opponent: NeuralPolicyModel, trials: Trial[], seconds: number) {
  return summarizeSpawnTrials(trials, trials.map(t => playSpawnTrial(model, opponent, t, seconds)));
}

export function summarizeSpawnTrials(trials: Trial[], rows: ReturnType<typeof playSpawnTrial>[]) {
  const mean = (key: Exclude<keyof typeof rows[number], 'openingRoute'>) => rows.reduce((total, r) => total + r[key], 0) / rows.length;
  const waiting = rows.filter((row, i) => trials[i].waiting && row.initiallyVisible === 0);
  const stationaryBySpawn: Record<string, Partial<Record<Trial['side'], { trials: number; found: number }>>> = {};
  for (const [i, trial] of trials.entries()) {
    if (!trial.waiting) continue;
    const bySide = stationaryBySpawn[trial.map] ??= {};
    const count = bySide[trial.side] ??= { trials: 0, found: 0 };
    if (rows[i].initiallyVisible === 0) {
      count.trials++;
      count.found += rows[i].acquired;
    }
  }
  const stats = {
    stationaryBySpawn,
    cells: mean('cells'), reach: mean('reach'), spins: mean('spins'), stalled: mean('stalled'), windows: mean('windows'),
    acquired: mean('acquired'), contacts: mean('contacts'), damage: mean('damage'), received: mean('received'), travel: mean('travel'),
    recoveryTrials: rows.reduce((n, r) => n + r.recovered + r.stayedBlocked, 0),
    recoveries: rows.reduce((n, r) => n + r.recovered, 0),
    clearRetreatWindows: rows.reduce((n, r) => n + r.clearRetreatWindows, 0),
    postScanWindows: rows.reduce((n, r) => n + r.postScanWindows, 0),
    postScanStalls: rows.reduce((n, r) => n + r.postScanStalls, 0),
    waitingTrials: waiting.length,
    waitingAcquired: waiting.reduce((n, r) => n + r.acquired, 0) / Math.max(1, waiting.length),
    forwardMetersPerSecond: TICK_HZ * mean('forwardTravel') / Math.max(1, mean('unseenTicks')),
    backwardMetersPerSecond: TICK_HZ * mean('backwardTravel') / Math.max(1, mean('unseenTicks')),
    lateralMetersPerSecond: TICK_HZ * mean('lateralTravel') / Math.max(1, mean('unseenTicks')),
    forwardRequestFraction: mean('forwardRequests') / Math.max(1, mean('unseenTicks')),
  };
  const score = stats.cells * .25 + stats.reach * .12 + stats.acquired * 6 + Math.min(40, stats.contacts) * .35 +
    stats.damage * .085 - stats.received * .035 - stats.spins * 5 - stats.stalled * 2.5 +
    4 * stats.forwardMetersPerSecond + 8 * stats.waitingAcquired;
  // Pair distinct starts on the same map and side. Two empty routes are equally repetitive.
  let shared = 0, pairs = 0;
  for (let i = 0; i < trials.length; i++) {
    for (let j = i + 1; j < trials.length; j++) {
      if (trials[i].map !== trials[j].map || trials[i].side !== trials[j].side) continue;
      const a = rows[i].openingRoute, b = rows[j].openingRoute;
      const union = new Set([...a, ...b]);
      shared += union.size ? [...a].filter(cell => b.has(cell)).length / union.size : 1;
      pairs++;
    }
  }
  return { score, ...stats, openingPairs: pairs, openingOverlap: pairs ? shared / pairs : null };
}

type SpawnSearchStats = Pick<ReturnType<typeof assess>,
  'windows' | 'waitingTrials' | 'forwardMetersPerSecond' | 'reach' | 'stalled' | 'waitingAcquired'>;

/** The exact release checks, with the values and boundaries needed to diagnose a rejected candidate.
 * Per-map comparisons are diagnostic only; the release gate uses the pooled campaign statistics. */
export function compareSpawnSearch(pilot: SpawnSearchStats, rival: SpawnSearchStats) {
  // The tolerance is one discovery in identical fixtures. Compare whole trials at the boundary.
  const found = (stats: SpawnSearchStats) => Math.round(stats.waitingAcquired * stats.waitingTrials);
  const forwardMinimum = Math.max(0, rival.forwardMetersPerSecond - .1 * Math.abs(rival.forwardMetersPerSecond));
  const reachMinimum = .9 * rival.reach;
  const candidateStalls = pilot.stalled / pilot.windows, incumbentStalls = rival.stalled / rival.windows;
  const stallMaximum = incumbentStalls + .05;
  // Missing eligible windows remain failed checks; use null in the JSON instead of non-finite numbers.
  const finite = (value: number) => Number.isFinite(value) ? value : null;
  const checks = {
    searchWindows: { candidate: pilot.windows, incumbent: rival.windows, minimumExclusive: 0,
      passed: pilot.windows > 0 && rival.windows > 0 },
    waitingTrials: { candidate: pilot.waitingTrials, incumbent: rival.waitingTrials, minimumExclusive: 0, mustMatch: true,
      passed: pilot.waitingTrials > 0 && pilot.waitingTrials === rival.waitingTrials },
    forwardMetersPerSecond: { candidate: pilot.forwardMetersPerSecond, incumbent: rival.forwardMetersPerSecond,
      minimum: forwardMinimum, passed: pilot.forwardMetersPerSecond >= forwardMinimum },
    reachMeters: { candidate: pilot.reach, incumbent: rival.reach,
      minimum: reachMinimum, passed: pilot.reach >= reachMinimum },
    lowDisplacementFraction: { candidate: finite(candidateStalls), incumbent: finite(incumbentStalls),
      maximum: finite(stallMaximum), passed: candidateStalls <= stallMaximum },
    stationaryFound: { candidate: found(pilot), incumbent: found(rival), minimum: found(rival) - 1,
      candidateRate: pilot.waitingAcquired, requiresPositiveRate: true,
      passed: pilot.waitingAcquired > 0 && found(pilot) + 1 >= found(rival) },
  };
  const failed = Object.entries(checks).filter(([, check]) => !check.passed).map(([name]) => name);
  return { passed: failed.length === 0, failed, checks };
}

export function passesSpawnSearch(pilot: SpawnSearchStats, rival: SpawnSearchStats) {
  return compareSpawnSearch(pilot, rival).passed;
}
