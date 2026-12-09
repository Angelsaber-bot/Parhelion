// Run with node --import tsx scripts/audit-spawn-contact.ts candidate.json incumbent.json seed [seed...] [--december-matches]
// Both models may also be gzip-compressed checkpoints. Each campaign reuses identical fixtures for both actors.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { MAPS } from '../shared/maps/arenaMap.ts';
import { parseNeuralPolicy } from '../shared/ai/neuralPolicy.ts';
import { passesCloseMovingDamage, passesCloseStationaryDamage } from './evaluation/evaluate-self-play.ts';
import { closeContact, decemberContactReferences } from './evaluation/evaluate-close-contact.ts';
import { compareSpawnSearch, fixtures, playSpawnTrial, summarizeSpawnTrials } from './evaluation/evaluate-spawn-search.ts';
import { evaluateWallEscape } from './evaluation/evaluate-wall-escape.ts';

function loadActor(path: string) {
  const raw = readFileSync(path);
  const bytes = raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw;
  const model = parseNeuralPolicy(JSON.parse(bytes.toString('utf8')));
  if (!model || model.synthetic || model.version < 4) throw new Error(`Expected a compatible direct-input policy in ${path}`);
  return { model, sha256: createHash('sha256').update(bytes).digest('hex') };
}

function summarizeSpawn(result: ReturnType<typeof summarizeSpawnTrials>, trials: number) {
  // assess reports mean window counts per trial. Recover counts so campaigns can be pooled.
  const windows = Math.round(result.windows * trials);
  const lowDisplacementWindows = Math.round(result.stalled * trials);
  const stationaryTrials = result.waitingTrials;
  const stationaryFound = Math.round(result.waitingAcquired * stationaryTrials);
  return {
    netForwardMetersPerSecond: result.forwardMetersPerSecond,
    meanMaxReachMeters: result.reach,
    lowDisplacementWindows, windows, lowDisplacementFraction: windows ? lowDisplacementWindows / windows : null,
    postScanStalls: result.postScanStalls, postScanWindows: result.postScanWindows,
    postScanStallFraction: result.postScanWindows ? result.postScanStalls / result.postScanWindows : null,
    wallRecoveries: result.recoveries, wallRecoveryTrials: result.recoveryTrials,
    wallRecoveryFraction: result.recoveryTrials ? result.recoveries / result.recoveryTrials : null,
    stationaryFound, stationaryTrials, stationaryDiscoveryFraction: stationaryTrials ? stationaryFound / stationaryTrials : null,
  };
}

function summarizeContact(hits: { byHalfSecond: number; byTwoSeconds: number }, trials: number) {
  return { ...hits, fractionByHalfSecond: hits.byHalfSecond / trials, fractionByTwoSeconds: hits.byTwoSeconds / trials };
}

function summarizeMatch(reference: ReturnType<typeof closeContact>[number]['reference']) {
  return {
    map: reference.map, at: reference.at, humanScore: reference.humanScore, botScore: reference.botScore,
    pilotLoadout: reference.kit, targetLoadout: reference.targetKit, targetUtility: reference.targetUtility,
  };
}

const [candidatePath, incumbentPath, ...args] = process.argv.slice(2);
const recent = args.includes('--december-matches');
const seedArgs = args.filter(arg => arg !== '--december-matches');
if (!seedArgs.length) throw new Error('Usage: audit-spawn-contact.ts candidate.json incumbent.json seed [seed...]');
const seeds = seedArgs.map(arg => {
  const seed = Number(arg);
  if (!/^\d+$/.test(arg) || !Number.isSafeInteger(seed) || seed >= 2 ** 31) throw new Error(`Invalid campaign seed: ${arg}`);
  return seed;
});
if (new Set(seeds).size !== seeds.length) throw new Error('Campaign seeds must be distinct');

const candidate = loadActor(candidatePath), incumbent = loadActor(incumbentPath);
const seconds = 30, repeats = 10;
const matchReferences = new Map<string, ReturnType<typeof summarizeMatch>>();
const campaigns = seeds.map(seed => {
  const trials = fixtures(MAPS.map(map => map.id), seed, repeats);
  const measure = (model: typeof incumbent.model) => trials.map(t => playSpawnTrial(model, incumbent.model, t, seconds));
  const mine = measure(candidate.model), theirs = measure(incumbent.model);
  // Pool the raw trials before comparison. Averaging per-map speeds would weight unequal unseen durations incorrectly.
  const candidateStats = summarizeSpawnTrials(trials, mine), incumbentStats = summarizeSpawnTrials(trials, theirs);
  const spawnSummary = {
    trials: trials.length,
    candidate: summarizeSpawn(candidateStats, trials.length), incumbent: summarizeSpawn(incumbentStats, trials.length),
    comparison: compareSpawnSearch(candidateStats, incumbentStats),
  };
  const spawn = MAPS.flatMap(({ id: map }) => (['A', 'B'] as const).map(side => {
    const indices = trials.flatMap((t, i) => t.map === map && t.side === side ? [i] : []);
    const group = indices.map(i => trials[i]);
    const summarize = (rows: typeof mine) => summarizeSpawnTrials(group, indices.map(i => rows[i]));
    const candidate = summarize(mine), incumbent = summarize(theirs);
    return { map, side, trials: group.length,
      candidate: summarizeSpawn(candidate, group.length), incumbent: summarizeSpawn(incumbent, group.length),
      comparison: compareSpawnSearch(candidate, incumbent) };
  }));
  const encounters = closeContact(candidate.model, incumbent.model, seed, 8, recent ? decemberContactReferences : undefined);
  const gates = {
    spawnSearchProgress: spawnSummary.comparison.passed,
    closeMovingDamage: passesCloseMovingDamage(encounters),
    closeStationaryDamage: passesCloseStationaryDamage(encounters),
  };
  const close = encounters.map(row => {
    const reference = summarizeMatch(row.reference);
    matchReferences.set(reference.map, reference);
    return {
      map: row.map, moving: row.moving, trials: row.trials,
      candidate: summarizeContact(row.candidate, row.trials), incumbent: summarizeContact(row.incumbent, row.trials),
      directions: row.directions.map(direction => ({
        mx: direction.mx, trials: direction.trials,
        candidate: summarizeContact(direction.candidate, direction.trials),
        incumbent: summarizeContact(direction.incumbent, direction.trials),
      })),
    };
  });
  const wallEscape = MAPS.flatMap(({ id }) => (['A', 'B'] as const).map(side =>
    evaluateWallEscape(id, side, seed, repeats, candidate.model, incumbent.model)));
  return { seed, spawnSummary, spawn, close, wallEscape, gates };
});
console.log(JSON.stringify({ candidate: candidate.sha256, incumbent: incumbent.sha256, seconds, repeats, campaigns, matchReferences: [...matchReferences.values()] }));
