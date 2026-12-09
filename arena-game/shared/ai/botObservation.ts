// Observation for the version 5 Arena policy ("learned-input-v2").
//
// Every value is something a player in the same seat could know: the camera view (the v4 prefix),
// body contact with nearby walls, map knowledge (which way the enemy side is), memory of where an
// enemy was last seen, mono gunshot loudness, tracers inside the field of view, the HUD (own health,
// ammo, ability and dash readiness, score, clock) and teammates. Hidden enemy positions never enter.
// A newly visible enemy is withheld for one or two decisions to model human noticing time.
// Newer releases append a frag a player would notice (one in view and in the open, or one that lands at their feet),
// each loadout slot's damage per second at the current fight range, and ledges a jump would climb.
//
// Aim perception (every version 5 policy): a clear target is seen with a human-like error instead of exactly. The
// error starts larger on a new sighting (a flick), settles while the target is tracked, and grows with how fast the
// target crosses the view. The reference point is the upper chest, so precise play lands body shots, not heads.
import {
  abilityFor,
  CHARACTERS,
  DASH,
  FRAG,
  MATCH_TICKS,
  RESPAWN_TICKS,
  WEAPONS,
  falloff,
  loadoutWeapon
} from '../content.ts';
import { addSmokeDepths, explorationScene, visibleSmokeDepths, SCENE_DEPTH_OFFSET } from './exploration.ts';
import { playerHitbox } from '../combat/hit.ts';
import { humanObservation, wrapAngle, type CombatContact } from '../combat/humanCombat.ts';
import {
  blockedAt,
  groundAt,
  insideMovementBounds,
  lineOfSight,
  raycastMap,
  type ArenaMap,
  type Vec3
} from '../physics/map.ts';
import type { Match } from '../match.ts';
import type { NavGrid, NavNode } from '../physics/nav.ts';
import { navFor } from './botLocomotion.ts';
import { aimDir, playerEye, type PlayerState } from '../sim.ts';

export const V5_PREFIX = 30;
export const V5_RING = 16;
export const V5_RING_RANGE = 4;
const RING_STEP = .5;
const FAN = [-1.05, -.26, .26, 1.05];
const FAN_RANGE = 24;
const HEARING_TICKS = 30;
const TRACER_RANGE = 32;
const MEMORY_TICKS = 10 * 60;
const ROUTE_LOOKAHEAD = 6;
/** A grenade is small: past this it is hard to pick out. Closer than FRAG_HEARD it is heard wherever you look. */
const FRAG_SIGHT = 24;
const FRAG_HEARD = 4;
const FRAG_SCALE = 12;
/** Fight range assumed for the weapon comparison when no enemy is in view or remembered. */
const TYPICAL_RANGE = 20;
const DPS_SCALE = 600;
/** A jump lifts the feet about 1.07 m (MOVE.jump 6.2 m/s against gravity 18). */
const JUMP_REACH = 6.2 * 6.2 / (2 * 18);
/** Aim perception error, in radians. `flick` (plus `flickScale` of the angle to the target) on a new sighting;
 * while tracking it keeps `keep` of itself per decision and is pulled toward `track` plus `motion` per rad/s of the
 * target's angular speed. `chest`: metres from the neck point down to the upper chest (standing, crouched). */
export const AIM_PERCEPTION = { flick: .015, flickScale: .08, track: .005, motion: .06, keep: .7, chest: [.15, .03] as const };

/** Damage per second a weapon deals to a standing body at this range: falloff, the share of its spread cone that
 * covers a body (0.36 m), and its rate of fire. Melee counts only within reach. Public weapon knowledge. */
export function weaponDps(weapon: (typeof WEAPONS)[number], distance: number): number {
  if (weapon.kind === 'melee') return distance <= (weapon.range ?? 0) ? weapon.damage * 60 / weapon.interval : 0;
  const cone = weapon.spread * distance, cover = cone > .36 ? (.36 / cone) ** 2 : 1;
  return weapon.damage * weapon.pellets * falloff(weapon, distance) * cover * 60 / weapon.interval;
}

export const V5_FEATURES = [
  // 0-29: the v4 observation (camera contact, own state, scene rays and last-seen bearing)
  ...Array.from({ length: V5_PREFIX }, (_, i) => `v4.${i}`),
  ...Array.from({ length: V5_RING }, (_, i) => `ring.${i}`),
  ...FAN.map((_, i) => `fan.${i}`),
  'front.sin', 'front.cos', 'front.distance',
  'memory.sin', 'memory.cos', 'memory.distance', 'memory.recency',
  'shot.loudness', 'shot.near', 'tracer.recency', 'tracer.yaw', 'tracer.pitch',
  'hurt',
  'mate.alive', 'mate.sin', 'mate.cos', 'mate.distance',
  ...Array.from({ length: CHARACTERS.length }, (_, i) => `hero.${i}`),
  'ability.ready', 'ability.active', 'dash.charges', 'utility.ready', 'utility.smoke',
  ...[0, 1, 2].flatMap(slot => [`slot${slot}.melee`, `slot${slot}.auto`, `slot${slot}.range`, `slot${slot}.ammo`]),
  'slot.0', 'slot.1', 'slot.2',
  'crosshair', 'target.yawRate', 'target.pitchRate',
  'clock', 'score', 'enemies', 'protected',
  // Release 4: the nearest live frag that could hurt this player (an enemy's, or their own).
  'frag.noticed', 'frag.sin', 'frag.cos', 'frag.distance', 'frag.recency', 'frag.mine',
  // Release 4: each loadout slot's damage per second against a body at the current fight range (a player's own
  // weapon knowledge: falloff, spread and rate of fire), so comparing the held weapon with the others is direct.
  'slot0.dps', 'slot1.dps', 'slot2.dps',
  // Release 5: a ledge within a metre that a jump would climb (above the automatic step, within jump reach, with
  // room above it), in eight directions around the camera heading: its height, or 0.
  ...Array.from({ length: 8 }, (_, i) => `climb.${i}`),
  'smoke.rightDepth', 'smoke.centerDepth', 'smoke.leftDepth',
  'lost.sin', 'lost.cos', 'priorLife.sin', 'priorLife.cos', 'lost.age',
] as const;
export const V5_CLIMB_FEATURE_COUNT = V5_FEATURES.indexOf('smoke.rightDepth');
export const V5_FEATURE_COUNT = V5_FEATURES.length;
/** Inputs of version 5 releases 1 to 3, which end before the frag block. Such weights still run on this observer. */
export const V5_BASE_FEATURE_COUNT = V5_FEATURES.indexOf('frag.noticed');

const clamp = (x: number, lo = -1, hi = 1) => Math.max(lo, Math.min(hi, x));

// ---- Map knowledge: shortest-route distance to the enemy side, shared by all bots on a map. ----
const fronts = new WeakMap<ArenaMap, Partial<Record<'A' | 'B', Float64Array>>>();

class Heap {
  ids: number[] = []; keys: number[] = [];
  push(id: number, key: number) {
    let i = this.ids.length; this.ids.push(id); this.keys.push(key);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p] <= key) break;
      this.ids[i] = this.ids[p];
      this.keys[i] = this.keys[p];
      i = p;
    }
    this.ids[i] = id; this.keys[i] = key;
  }
  pop(): [number, number] {
    const id = this.ids[0], key = this.keys[0], lastId = this.ids.pop()!, lastKey = this.keys.pop()!;
    if (this.ids.length) {
      let i = 0; const n = this.ids.length;
      for (; ;) {
        const l = 2 * i + 1, r = l + 1; let m = i, mk = lastKey;
        if (l < n && this.keys[l] < mk) { m = l; mk = this.keys[l]; }
        if (r < n && this.keys[r] < mk) { m = r; mk = this.keys[r]; }
        if (m === i) break;
        this.ids[i] = this.ids[m]; this.keys[i] = this.keys[m]; i = m;
      }
      this.ids[i] = lastId; this.keys[i] = lastKey;
    }
    return [id, key];
  }
  get size() { return this.ids.length; }
}

/** Multi-source Dijkstra over the walkable grid, run backwards so every node knows its route length. */
export function distanceField(nav: NavGrid, sources: readonly NavNode[]): Float64Array {
  // Float64: a float32 store rounds up and would re-relax the same node forever.
  const dist = new Float64Array(nav.nodes.length).fill(Infinity);
  // Reverse links: the field must give the cost of walking *to* the sources.
  const reverse: { from: number; cost: number }[][] = nav.nodes.map(() => []);
  for (const node of nav.nodes) node.links.forEach((to,
    i) => reverse[to].push({ from: node.id, cost: node.costs[i] }));
  const heap = new Heap();
  for (const s of sources) { dist[s.id] = 0; heap.push(s.id, 0); }
  while (heap.size) {
    const [id, d] = heap.pop();
    if (d > dist[id]) continue;
    for (const { from, cost } of reverse[id]) {
      const nd = d + cost;
      if (nd < dist[from]) { dist[from] = nd; heap.push(from, nd); }
    }
  }
  return dist;
}

export function enemyFront(map: ArenaMap, team: 'A' | 'B'): Float64Array {
  let entry = fronts.get(map);
  if (!entry) fronts.set(map, entry = {});
  const cached = entry[team];
  if (cached) return cached;
  const nav = navFor({ map });
  const side = team === 'A' ? 'east' : 'west';
  const sources = map.data.anchors.filter(a => a.kind === 'spawn' && a.team === side)
    .map(a => nav.nearest(a.position[0], a.position[1], a.position[2])).filter((n): n is NavNode => !!n);
  const field = distanceField(nav, sources);
  entry[team] = field;
  return field;
}

// ---- Opening lanes: other routes to the enemy side, for the first approach of a match. ----
// Lane 0 is the shortest route (enemyFront). Each later lane is a distance field in which walking through the
// corridors of the earlier lanes costs more, so following it takes another way where the map has one. Players know
// a map's routes; which one a bot opens with is chosen at random, and from then on the policy decides.
const LANE_PENALTY = 6, LANE_WIDTH = 3.5, LANE_KEEP_CLEAR = 6, LANE_DETOUR = 1.6, LANE_DISTINCT = .6;
interface Lanes {
  fields: Float64Array[];
  /** Per lane: whether it is a real alternative from each own spawn anchor (distinct and not a long detour). */
  fromSpawn: boolean[][];
  /** Per lane: whether it is no long detour from each own spawn anchor (a teammate may follow it). */
  walkable: boolean[][];
  /** Whether this proposal takes the lower-z group of available corridors from this spawn. */
  reverseFrame: boolean[][];
  spawns: NavNode[];
}
/** The opening lane each team drew in a match: teammates follow one route instead of splitting up. */
const teamLanes = new WeakMap<object, Partial<Record<'A' | 'B', number>>>();
/** The opening lane a team drew in this match, if any (tests and diagnostics). */
export const teamOpeningLane = (match: Match, team: 'A' | 'B') => teamLanes.get(match.roundKey)?.[team];
// A squad which returns within one respawn delay can share a proposal. Each seat claims a wave once.
type RespawnLane = { lane: number; at: number; seats: Set<string> };
const respawnLanes = new WeakMap<object, Partial<Record<'A' | 'B', RespawnLane>>>();
// A rematch reuses the room's Match object, while independent rooms keep independent suggestions.
const previousRoundOpening = new WeakMap<Match, Partial<Record<'A' | 'B', number>>>();

function drawApproach(choices: number[], previous: number | undefined, random: () => number): number {
  // All valid approaches remain available. Give a recently suggested lane half the usual weight.
  const tickets = previous === undefined ? choices : choices.flatMap(lane => lane === previous ? [lane] : [lane, lane]);
  return tickets[Math.floor(random() * tickets.length)] ?? 0;
}

const laneCache = new WeakMap<ArenaMap, Partial<Record<'A' | 'B', Lanes>>>();

function laneField(nav: NavGrid, sources: readonly NavNode[], penalty: Float64Array | null): Float64Array {
  if (!penalty) return distanceField(nav, sources);
  const dist = new Float64Array(nav.nodes.length).fill(Infinity);
  const reverse: { from: number; cost: number }[][] = nav.nodes.map(() => []);
  for (const node of nav.nodes) node.links.forEach((to,
    i) => reverse[to].push({ from: node.id, cost: node.costs[i] * penalty[to] }));
  const heap = new Heap();
  for (const s of sources) { dist[s.id] = 0; heap.push(s.id, 0); }
  while (heap.size) {
    const [id, d] = heap.pop();
    if (d > dist[id]) continue;
    for (const { from, cost } of reverse[id]) {
      const nd = d + cost;
      if (nd < dist[from]) { dist[from] = nd; heap.push(from, nd); }
    }
  }
  return dist;
}

/** The nodes walked from `start` down a field to its sources, and the walking length (unpenalised). */
export function lanePath(nav: NavGrid, field: Float64Array, start: NavNode): { nodes: NavNode[]; length: number } {
  const nodes = [start];
  let node = start, length = 0;
  for (let step = 0; step < 4000 && field[node.id] > 0; step++) {
    let best = node, bestD = field[node.id], cost = 0;
    node.links.forEach((id,
      i) => {
      if (field[id] < bestD) {
        bestD = field[id];
        best = nav.nodes[id];
        cost = node.costs[i];
      }
    });
    if (best === node) break;
    node = best; length += cost; nodes.push(node);
  }
  return { nodes, length };
}

export function openingLanes(map: ArenaMap, team: 'A' | 'B', count: number): Lanes {
  let entry = laneCache.get(map);
  if (!entry) laneCache.set(map, entry = {});
  const cached = entry[team];
  if (cached && cached.fields.length >= Math.min(count, 4)) return cached;
  const nav = navFor({ map });
  const anchorsOf = (side: string) => map.data.anchors.filter(a => a.kind === 'spawn' && a.team === side)
    .map(a => nav.nearest(a.position[0], a.position[1], a.position[2])).filter((n): n is NavNode => !!n);
  const spawns = anchorsOf(team === 'A' ? 'west' : 'east'), targets = anchorsOf(team === 'A' ? 'east' : 'west');
  const shortest = enemyFront(map, team);
  const fields = [shortest], fromSpawn = [spawns.map(() => true)], walkable = [spawns.map(() => true)];
  const paths = [spawns.map(s => lanePath(nav, shortest, s))];
  const penalty = new Float64Array(nav.nodes.length).fill(1);
  const near = (n: NavNode,
    list: readonly NavNode[],
    r: number) => list.some(s => Math.hypot(s.x - n.x, s.z - n.z) < r);
  const cellKey = (x: number, z: number) => (Math.floor(x) + 4096) * 8192 + Math.floor(z) + 4096;
  for (let lane = 1; lane < Math.min(count, 4); lane++) {
    // Make the corridors of every lane so far expensive, except around the spawns that every route has to use.
    const corridor = new Set<number>();
    const reach = Math.ceil(LANE_WIDTH);
    for (const p of paths[lane - 1]) for (const n of p.nodes) {
      for (let dx = -reach; dx <= reach; dx++) for (let dz = -reach; dz <= reach; dz++) {
        if (dx * dx + dz * dz <= LANE_WIDTH * LANE_WIDTH) corridor.add(cellKey(n.x + dx, n.z + dz));
      }
    }
    for (const node of nav.nodes) {
      if (!corridor.has(cellKey(node.x, node.z))) continue;
      if (near(node, spawns, LANE_KEEP_CLEAR) || near(node, targets, LANE_KEEP_CLEAR)) continue;
      penalty[node.id] = LANE_PENALTY;
    }
    const field = laneField(nav, targets, penalty);
    const lanePaths = spawns.map(s => lanePath(nav, field, s));
    // A lane counts from a spawn when it is not much longer than the shortest route and mostly avoids earlier lanes.
    walkable.push(spawns.map((_s,
      i) => lanePaths[i].nodes.length > 0 &&
      lanePaths[i].length <= LANE_DETOUR * Math.max(1, paths[0][i].length)));
    fromSpawn.push(spawns.map((s, i) => {
      const own = lanePaths[i], base = paths[0][i];
      if (!own.nodes.length || own.length > LANE_DETOUR * Math.max(1, base.length)) return false;
      const away = own.nodes.filter(n => !near(n, spawns, LANE_KEEP_CLEAR) && !near(n, targets, LANE_KEEP_CLEAR));
      if (!away.length) return false;
      const shared = away.filter(n => paths.some(earlier => near(n, earlier[i].nodes, 2))).length;
      return shared / away.length < LANE_DISTINCT;
    }));
    fields.push(field); paths.push(lanePaths);
  }
  // Measure where each route runs relative to the line between its endpoints on the spawn half.
  // Encoding opposite flanks in opposite equivalent map frames prevents a frozen actor's
  // absolute-map preference from sending both plans down the same side. All local geometry stays intact.
  const offsets = paths.map(bySpawn => bySpawn.map(({ nodes }) => {
    const start = nodes[0], end = nodes[nodes.length - 1];
    const dx = end.x - start.x;
    let lateral = 0;
    for (let j = 1; j < Math.floor(nodes.length / 2); j++) {
      const at = nodes[j], t = dx ? (at.x - start.x) / dx : 0;
      lateral += at.z - (start.z + t * (end.z - start.z));
    }
    return lateral / nodes.length;
  }));
  const midpoints = spawns.map((_, i) => {
    const choices = offsets.filter((_, j) => fromSpawn[j][i]).map(lane => lane[i]);
    return (Math.min(...choices) + Math.max(...choices)) / 2;
  });
  const reverseFrame = offsets.map(bySpawn => bySpawn.map((offset, i) => offset < midpoints[i]));
  return entry[team] = { fields, fromSpawn, walkable, spawns, reverseFrame };
}

/** Follow the field downhill for a few cells; returns the lookahead point and the remaining route length. */
function descend(nav: NavGrid,
  field: Float64Array,
  start: NavNode): {
    x: number;
    z: number;
    distance: number
  } | null {
  if (!Number.isFinite(field[start.id])) return null;
  let node = start;
  for (let step = 0; step < ROUTE_LOOKAHEAD; step++) {
    let best = node, bestD = field[node.id];
    for (const id of node.links) if (field[id] < bestD) { bestD = field[id]; best = nav.nodes[id]; }
    if (best === node) break;
    node = best;
  }
  return { x: node.x, z: node.z, distance: field[start.id] };
}

/** How far the player could walk in a direction before a wall or the movement bounds stop it. */
export function walkable(map: ArenaMap,
  x: number,
  y: number,
  z: number,
  dx: number,
  dz: number,
  range = V5_RING_RANGE): number {
  let h = y;
  for (let travelled = RING_STEP; travelled <= range + 1e-6; travelled += RING_STEP) {
    const nx = x + dx * travelled, nz = z + dz * travelled;
    if (!insideMovementBounds(map, nx, nz)) return travelled - RING_STEP;
    const ground = groundAt(map, nx, nz, h);
    if (ground < -50) return travelled - RING_STEP;
    if (blockedAt(map, nx, nz, Math.max(ground, h - 3.5))) return travelled - RING_STEP;
    h = Math.max(ground, h - 3.5);
  }
  return range;
}

export interface ObservationSettings {
  /** Probability that a new contact needs a second extra decision to be noticed. */
  slowNotice?: number;
  /** Aim perception error (default on). Tests of exact geometry turn it off. */
  aimError?: boolean;
  /** Opening lanes: a match's first approach follows one of this many routes, picked at random (see openingLanes).
   * The opening ends with the first information about the enemy (noticed, heard close by, a tracer, a hit) or the
   * first death. With lanesPerLife enabled each respawn can draw a fresh approach. */
  openingLanes?: number;
  /** Offer another map route before new contact on a later life. Last-sighting memory stays available. */
  lanesPerLife?: boolean;
  /** Remember where the enemy was last seen across deaths, for MATCH_MEMORY_TICKS, instead of within one life. */
  matchMemory?: boolean;
  /** Encode short-lived confidence after a previously observed rival reappears in a different place. */
  reacquired?: boolean;
  liveSearchFront?: boolean;
  /** Draws the opening lane. Defaults to the observer's own random; the live game passes Math.random. */
  laneRandom?: () => number;
  /** Chance that a life plans a flank: its route to the enemy side first passes a waypoint off every shortest route
   * (a 10-50% longer path). The route inputs lead there until it is reached or an enemy is noticed. A training
   * curriculum for following the route input; releases play with 0. */
  routes?: number;
}

/** A flank waypoint for a life that starts at `start`: part way across, off every shortest route, at most 50% longer. */
function pickFlank(nav: NavGrid, front: Float64Array, start: NavNode, random: () => number): NavNode | null {
  const total = front[start.id];
  if (!Number.isFinite(total) || total < 20) return null;
  const fromStart = distanceField(nav, [start]);
  const options = nav.nodes.filter(n => n.links.length >= 3 && front[n.id] > .25 * total && front[n.id] < .7 * total &&
    fromStart[n.id] + front[n.id] > 1.1 * total && fromStart[n.id] + front[n.id] < 1.5 * total);
  return options.length ? options[Math.floor(random() * options.length)] : null;
}

const MATCH_MEMORY_TICKS = 30 * 60;

/** Select the camera contact with exactly the same visibility, ranking and decoy rules as the actor.
 * An optional training observer can inspect its identity without adding an input or drawing randomness. */
export function cameraObservation(match: Match,
  me: PlayerState,
  prior: readonly [number,
    number],
  selected?: (contact: CombatContact) => void) {
  const contacts: CombatContact[] = [];
  for (const { state } of match.slots.values()) {
    if (state.alive &&
      state.team !== me.team) contacts.push({ id: state.id, team: state.team, crouched: state.crouched, feet: [state.x, state.y, state.z] });
  }
  for (const decoy of match.heroes.decoys()) contacts.push({ team: decoy.team, crouched: decoy.crouched, feet: [decoy.x, decoy.y, decoy.z] });
  return humanObservation(match.map, me, contacts, (from, to) => match.heroes.visible(from, to), prior,
    undefined, undefined, (from, to) => match.heroes.visible(from, to, true), selected);
}

/** Stateful per-seat observer. Call tick() every simulation tick and observe() on decision ticks. */
export function botObserver(random: () => number, settings: ObservationSettings = {}) {
  const slow = settings.slowNotice ?? .5, aimNoise = settings.aimError ?? true, flankChance = settings.routes ?? 0;
  const memoryTicks = settings.matchMemory ? MATCH_MEMORY_TICKS : MEMORY_TICKS;
  // This life's flank plan: undecided (undefined), none (null), or a waypoint and the route field toward it.
  let flank: { node: NavNode; field: Float64Array } | null | undefined;
  // Flank plans made and waypoints reached over this observer's lifetime (training rewards a reached waypoint).
  let flanksPlanned = 0, flanksReached = 0;
  // Meters left on the active flank route: to the waypoint, then from it to the enemy side.
  let flankLeft = 0;
  // While the route input follows a non-shortest opening lane (and no flank): its walking metres left at the last
  // decision (null when none).
  let laneLeft: number | null = null;
  let reverseOpeningFrame = false;
  const footsteps: { life: number; tick: number; at: Vec3 }[] = [];
  let danger: { tick: number; field: Float64Array; costs: Float64Array } | undefined;
  let activeExposure: typeof danger;
  let round: object | undefined;
  let life = -1;
  // Retain the approach across controller resets within the same life. Lane -1 means undrawn.
  let opening = (settings.openingLanes ?? 0) > 1, lane = -1, firstLife = -1, approachLife = -1;
  let duelKills = 0;
  let previousDuelLane: number | undefined;
  // Noticing: contact must persist over decisions before the policy sees it.
  let pending = 0, noticed = false, lostAt = -Infinity;
  // Last seen bearing for the v4 scene block, and a remembered position for the memory route.
  let bearing = 0, seenAt = -Infinity;
  let memory: { x: number; y: number; z: number; at: number; lifeId: number } | null = null;
  let previousClear: { id: string; x: number; z: number; at: number } | undefined;
  let relocated = false;
  let memoryPath: NavNode[] | null = null, memoryPathAt = -Infinity;
  // Hearing and tracers.
  const ammo = new Map<string, { weapon: number; count: number }>();
  let loudness = 0, near = 0, heardAt = -Infinity;
  let tracerAt = -Infinity, tracerYaw = 0, tracerPitch = 0;
  let hp = -1, hurtAt = -Infinity, hurtAmount = 0;
  let lastTarget: { yaw: number; pitch: number; tick: number } | null = null;
  let prior: [number, number] = [0, 0];
  // Frags this player has noticed: where each was last seen. One that went off is gone (the blast is plain to all).
  const frags = new Map<number, { x: number; z: number; at: number; mine: boolean }>();
  // Aim perception: the current error, and the true direction of the tracked target at the previous decision.
  let aimError: [number, number] = [0, 0];
  let tracked: { yaw: number; pitch: number; tick: number } | null = null;
  const gauss = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());

  function reset() {
    previousClear = undefined; relocated = false;
    life = -1; pending = 0; noticed = false; lostAt = -Infinity;
    bearing = 0; seenAt = -Infinity; memoryPath = null; memoryPathAt = -Infinity;
    if (!settings.matchMemory) memory = null;
    loudness = 0; near = 0; heardAt = -Infinity; tracerAt = -Infinity; hp = -1; hurtAt = -Infinity; hurtAmount = 0;
    lastTarget = null;
    prior = [0, 0];
    frags.clear();
    aimError = [0, 0];
    tracked = null;
    flank = undefined;
    laneLeft = null;
  }

  /** Perceive a clear target the way a player does (see AIM_PERCEPTION). Changes obs[1] and obs[2] in place. */
  function perceiveAim(match: Match, me: PlayerState, obs: number[]) {
    const distance = Math.max(1, obs[3] * 45);
    obs[2] -= AIM_PERCEPTION.chest[obs[4] ? 1 : 0] / distance;
    const yaw = me.yaw + obs[1], pitch = me.pitch + obs[2], a = AIM_PERCEPTION;
    if (!aimNoise) return;
    if (!tracked) {
      const spread = a.flick + a.flickScale * Math.hypot(obs[1], obs[2]);
      aimError = [spread * gauss(), spread * gauss()];
    } else {
      const dt = Math.max(1, match.tick - tracked.tick) / 60;
      const speed = Math.hypot(wrapAngle(yaw - tracked.yaw), pitch - tracked.pitch) / dt;
      const spread = (a.track + a.motion * speed) * Math.sqrt(1 - a.keep * a.keep);
      aimError = [a.keep * aimError[0] + spread * gauss(), a.keep * aimError[1] + spread * gauss()];
    }
    tracked = { yaw, pitch, tick: match.tick };
    obs[1] = wrapAngle(obs[1] + aimError[0]);
    obs[2] += aimError[1];
  }

  /** Ledges a jump would climb, in eight directions around the camera heading (height in metres / JUMP_REACH). */
  function climbFeatures(map: ArenaMap, me: PlayerState): number[] {
    const out: number[] = [];
    for (let i = 0; i < 8; i++) {
      const angle = me.yaw + i * Math.PI / 4, dx = -Math.sin(angle), dz = -Math.cos(angle);
      let rise = 0;
      for (const ahead of [.45, .8, 1.1]) {
        const x = me.x + dx * ahead, z = me.z + dz * ahead;
        const top = groundAt(map, x, z, me.y, JUMP_REACH + .05);
        const up = top - me.y;
        if (up <= map.step + .02) continue;
        if (up <= JUMP_REACH + .05 && !blockedAt(map, x, z, top)) rise = up;
        break;
      }
      out.push(clamp(rise / JUMP_REACH, 0, 1));
    }
    return out;
  }

  /** A live frag is noticed in the camera's view with a clear line to it, or heard landing within a few metres.
   * A teammate's frag cannot hurt this player and is ignored. */
  function watchFrags(match: Match, me: PlayerState, eye: Vec3, hfov: number) {
    const live = new Set<number>();
    for (const g of match.grenades) {
      if (g.kind !== 'frag' || (g.team === me.team && g.owner !== me.id)) continue;
      live.add(g.id);
      const dx = g.x - me.x, dz = g.z - me.z, d = Math.hypot(dx, dz);
      let noticed = d <= FRAG_HEARD;
      if (!noticed && d <= FRAG_SIGHT) {
        const yaw = wrapAngle(Math.atan2(-dx, -dz) - me.yaw);
        const pitch = Math.atan2(g.y - eye[1], d) - me.pitch;
        noticed = Math.abs(yaw) <= hfov &&
          Math.abs(pitch) <= 39 * Math.PI / 180 &&
          match.heroes.visible(eye, [g.x, g.y, g.z]);
      }
      if (noticed) frags.set(g.id, { x: g.x, z: g.z, at: match.tick, mine: g.owner === me.id });
    }
    for (const id of frags.keys()) if (!live.has(id)) frags.delete(id);
  }

  /** The nearest noticed frag, relative to the camera. */
  function fragFeatures(match: Match, me: PlayerState): number[] {
    let best: { x: number; z: number; at: number; mine: boolean } | null = null, bestD = Infinity;
    for (const f of frags.values()) {
      const d = Math.hypot(f.x - me.x, f.z - me.z);
      if (d < bestD) { bestD = d; best = f; }
    }
    if (!best) return [0, 0, 0, 0, 0, 0];
    const rel = wrapAngle(Math.atan2(-(best.x - me.x), -(best.z - me.z)) - me.yaw);
    return [1,
      Math.sin(rel),
      Math.cos(rel),
      clamp(bestD / FRAG_SCALE, 0, 1),
      clamp(1 - (match.tick - best.at) / FRAG.fuse, 0, 1),
      Number(best.mine)];
  }

  /** Runs every tick: tracks sounds, tracers and damage, which are brief events. */
  function tick(match: Match, me: PlayerState) {
    if (round !== match.roundKey) {
      round = match.roundKey;
      footsteps.length = 0; danger = activeExposure = undefined;
      firstLife = approachLife = -1;
      duelKills = 0;
      previousDuelLane = undefined;
      opening = (settings.openingLanes ?? 0) > 1;
      lane = -1;
      memory = null;
      ammo.clear();
      flanksPlanned = flanksReached = 0;
      life = -1;
    }
    if (life !== me.lifeId) { reset(); life = me.lifeId; }
    if (firstLife < 0) firstLife = me.lifeId;
    if (approachLife !== me.lifeId) {
      if (me.lifeId !== firstLife) opening = !!settings.lanesPerLife && (settings.openingLanes ?? 0) > 1;
      previousDuelLane = undefined;
      approachLife = me.lifeId;
      lane = -1;
    }
    if (settings.liveSearchFront && match.layout === '1v1') {
      // A confirmed duel elimination invalidates the last sighting. The bot
      // can read its own score, but cannot see the opponent's new spawn.
      const kills = match.slots.get(me.id)?.kills ?? 0;
      if (kills > duelKills) {
        previousDuelLane = lane;
        opening = true;
        lane = -1;
        memory = null;
        memoryPath = null;
        previousClear = undefined;
        relocated = false;
        bearing = 0;
        seenAt = -Infinity;
        flank = null;
      }
      duelKills = kills;
    }
    if (hp >= 0 && me.hp < hp) {
      hurtAt = match.tick; hurtAmount = Math.min(1, hurtAmount * .5 + (hp - me.hp) / CHARACTERS[me.char].hp);
      opening = false;
    }
    hp = me.hp;
    const eye: Vec3 = [me.x, me.y + playerEye(match.map, me), me.z];
    const hfov = Math.atan(Math.tan(39 * Math.PI / 180) * 16 / 9);
    watchFrags(match, me, eye, hfov);
    for (const { state: p } of match.slots.values()) {
      if (p.team === me.team) continue;
      const weapon = p.weapon, count = p.ammo[weapon] ?? 0;
      const before = ammo.get(p.id);
      ammo.set(p.id, { weapon, count });
      if (!p.alive || !before || before.weapon !== weapon || count >= before.count) continue;
      // Mono audio: only how loud (how far) the shot was.
      const d = Math.hypot(p.x - me.x, p.y - me.y, p.z - me.z);
      const level = d < 25 ? Math.max(.25, 1 - d / 40) : .18;
      if (level >= loudness || match.tick - heardAt > 6) { loudness = level; near = Number(d < 25); }
      heardAt = match.tick;
      // Mono audio supplies urgency but cannot identify a corridor.
      if (d < 25 && !settings.liveSearchFront) opening = false;
      // The source gives a bearing only when the camera can see the firing origin.
      if (d < TRACER_RANGE) {
        const origin: Vec3 = [p.x, p.y + playerEye(match.map, p), p.z];
        const yaw = wrapAngle(Math.atan2(-(p.x - me.x), -(p.z - me.z)) - me.yaw);
        const pitch = Math.atan2(origin[1] - eye[1], Math.hypot(p.x - me.x, p.z - me.z)) - me.pitch;
        if (Math.abs(yaw) <= hfov && Math.abs(pitch) <= 39 * Math.PI / 180 && match.heroes.visible(eye, origin)) {
          tracerAt = match.tick;
          tracerYaw = me.yaw + Math.round(yaw / .15) * .15;
          tracerPitch = me.pitch + Math.round(pitch / .15) * .15;
          opening = false;
          if (!memory || match.tick > memory.at) {
            // A later visible muzzle flash can come from another corridor between two camera decisions.
            const x = Math.round(p.x / 2) * 2, z = Math.round(p.z / 2) * 2;
            if (!memory || memory.x !== x || memory.y !== p.y || memory.z !== z) memoryPath = null;
            memory = { lifeId: me.lifeId, x, y: p.y, z, at: match.tick };
          }
        }
      }
    }
  }

  /** The proposed approach while it lasts, then the shortest route toward the enemy side. */
  function routeField(match: Match, me: PlayerState): Float64Array {
    const shortest = enemyFront(match.map, me.team);
    if (!opening || (settings.openingLanes ?? 0) < 2) return shortest;
    const lanes = openingLanes(match.map, me.team, settings.openingLanes!);
    if (lane < 0) {
      // Team members share a proposal when their spawn can reach it without a long detour.
      let spawn = 0, best = Infinity;
      lanes.spawns.forEach((s,
        i) => {
        const d = Math.hypot(s.x - me.x, s.z - me.z);
        if (d < best) {
          best = d;
          spawn = i;
        }
      });
      let drawn = teamLanes.get(match.roundKey);
      if (!drawn) teamLanes.set(match.roundKey, drawn = {});
      const team = me.team as 'A' | 'B', shared = drawn[team];
      const choices = lanes.fields.map((_, i) => i).filter(i => lanes.fromSpawn[i][spawn]);
      if (previousDuelLane !== undefined) {
        lane = drawApproach(choices, previousDuelLane, settings.laneRandom ?? random);
        previousDuelLane = undefined;
      } else if (settings.lanesPerLife && me.lifeId !== firstLife) {
        let waves = respawnLanes.get(match.roundKey);
        if (!waves) respawnLanes.set(match.roundKey, waves = {});
        const previous = waves[team];
        if (previous && match.tick - previous.at <= RESPAWN_TICKS && !previous.seats.has(me.id)) {
          previous.seats.add(me.id);
          lane = lanes.walkable[previous.lane]?.[spawn] ? previous.lane : 0;
        } else {
          const recent = previous?.lane ?? shared;
          lane = drawApproach(choices, recent, settings.laneRandom ?? random);
          waves[team] = { lane, at: match.tick, seats: new Set([me.id]) };
        }
      } else if (shared !== undefined) lane = lanes.walkable[shared]?.[spawn] ? shared : 0;
      else {
        let previous = previousRoundOpening.get(match);
        lane = drawn[team] = drawApproach(choices,
          settings.lanesPerLife ? previous?.[team] : undefined,
          settings.laneRandom ??
          random);
        if (settings.lanesPerLife) {
          if (!previous) previousRoundOpening.set(match, previous = {});
          previous[team] = lane;
        }
      }
      reverseOpeningFrame = !!lanes.reverseFrame[lane]?.[spawn];
    }
    return lanes.fields[lane] ?? shortest;
  }

  /** Price the exposed approach from the victim's own recent footsteps. A different
   * floor or the other side of a wall should remain available. Rebuild only on a new loss. */
  function rememberedExposure(match: Match, me: PlayerState, nav: NavGrid, shortest: Float64Array) {
    if (!settings.liveSearchFront) return;
    const loss = match.slots.get(me.id)?.lastSniperLoss;
    if (loss && loss.life < me.lifeId && match.tick - loss.tick < 45 * 60 && danger?.tick !== loss.tick) {
      const sites = footsteps.filter(p => p.life === loss.life && loss.tick - p.tick <= 180).map(p => p.at);
      sites.push(loss.at);
      const costs = new Float64Array(nav.nodes.length).fill(1);
      for (const node of nav.nodes) {
        for (const [x, y, z] of sites) {
          const d = Math.hypot(node.x - x, node.z - z);
          if (d >= 7 || Math.abs(node.y - y) > 2) continue;
          if (lineOfSight(match.map, [node.x, node.y + 1, node.z], [x, y + 1, z])) {
            costs[node.id] = Math.max(costs[node.id], 1 + 12 * (1 - d / 7));
          }
        }
      }
      const goals = nav.nodes.filter(n => shortest[n.id] === 0);
      danger = { tick: loss.tick, field: laneField(nav, goals, costs), costs };
    }
    const last = footsteps.at(-1);
    if (!last || last.life !== me.lifeId || match.tick - last.tick >= 30) {
      footsteps.push({ life: me.lifeId, tick: match.tick, at: [me.x, me.y, me.z] });
      if (footsteps.length > 8) footsteps.shift();
    }
    return loss && danger && match.tick - loss.tick < 45 * 60 ? danger.field : undefined;
  }

  function routeTo(match: Match, me: PlayerState, nav: NavGrid, start: NavNode | null): number[] {
    if (!memory || !start) return [0, 0, 0, 0];
    const age = match.tick - memory.at;
    if (age > memoryTicks ||
      Math.hypot(memory.x - me.x, memory.y - me.y, memory.z - me.z) < 1.5) {
      memory = null;
      memoryPath = null;
      return [0, 0, 0, 0];
    }
    let path = memoryPath;
    const off = path &&
      path.length ? Math.min(...path.slice(0, 8).map(n => Math.hypot(n.x - me.x, n.z - me.z))) : Infinity;
    if (!path || match.tick - memoryPathAt > 90 || off > 2.5) {
      const goal = nav.nearest(memory.x, memory.y, memory.z);
      path = goal ? nav.path(start, goal, 6000) : null;
      memoryPath = path; memoryPathAt = match.tick;
    }
    if (!path || !path.length) return [0, 0, 0, 1 - age / memoryTicks];
    // Drop nodes already passed, then look a few cells ahead.
    let index = 0, best = Infinity;
    for (let i = 0; i < Math.min(path.length, 12); i++) {
      const d = Math.hypot(path[i].x - me.x, path[i].z - me.z);
      if (d < best) { best = d; index = i; }
    }
    path.splice(0, index);
    const ahead = path[Math.min(path.length - 1, ROUTE_LOOKAHEAD)];
    const rel = wrapAngle(Math.atan2(-(ahead.x - me.x), -(ahead.z - me.z)) - me.yaw);
    return [Math.sin(rel), Math.cos(rel), clamp(path.length * .5 / 60, 0, 1), 1 - age / memoryTicks];
  }

  /** Builds the full feature vector. Call once per decision, after tick(). */
  function observe(match: Match, me: PlayerState): number[] {
    const map = match.map;
    let visibleId: string | undefined;
    const obs = cameraObservation(match,
      me,
      prior,
      settings.reacquired ? target => {
        visibleId = target.id;
      } : undefined);
    // Noticing time: hide a new contact for one decision (sometimes two). A contact lost under a
    // second ago is re-acquired at once, since attention is already on it.
    if (obs[0]) {
      if (!noticed) {
        if (match.tick - lostAt < 60) noticed = true;
        else if (++pending > (random() < slow ? 2 : 1)) noticed = true;
      }
    } else {
      if (noticed) lostAt = match.tick;
      noticed = false; pending = 0;
    }
    if (obs[0] && !noticed) for (let i = 0; i < 5; i++) obs[i] = 0;
    if (noticed) opening = false;
    // After a quiet interval the live policy can use its map proposal again.
    // Sight, damage and visible tracers interrupt search immediately.
    else if (settings.liveSearchFront && !opening &&
      match.tick - Math.max(seenAt, hurtAt, tracerAt) > RESPAWN_TICKS) {
      opening = true;
    }
    if (obs[0] === 1) perceiveAim(match, me, obs);
    else tracked = null;
    let targetRate: [number, number] = [0, 0];
    if (obs[0]) {
      bearing = me.yaw + obs[1]; seenAt = match.tick;
      const worldYaw = me.yaw + obs[1], worldPitch = me.pitch + obs[2];
      if (lastTarget && match.tick > lastTarget.tick) {
        const dt = (match.tick - lastTarget.tick) / 60;
        targetRate = [clamp(wrapAngle(worldYaw - lastTarget.yaw) / dt / 3),
        clamp((worldPitch - lastTarget.pitch) / dt / 3)];
      }
      lastTarget = { yaw: worldYaw, pitch: worldPitch, tick: match.tick };
      if (obs[0] === 1) {
        // A clear sighting: remember roughly where the enemy stood.
        const distance = obs[3] * 45;
        // Project the perceived camera ray back to feet height, including its tracking error.
        // The same horizontal coordinate can be walkable both on a deck and underneath it.
        const crouched = !!obs[4];
        const aimHeight = (playerHitbox(crouched).headY + (crouched ? .65 : 1.1)) / 2;
        const rayPitch = worldPitch + AIM_PERCEPTION.chest[crouched ? 1 : 0] / Math.max(1, distance);
        const feet = me.y + playerEye(map, me) + Math.tan(rayPitch) * distance - aimHeight;
        memory = {
          lifeId: me.lifeId,
          x: me.x - Math.sin(worldYaw) * distance,
          y: Math.round(feet * 2) / 2,
          z: me.z - Math.cos(worldYaw) * distance,
          at: match.tick
        };
        if (settings.reacquired) {
          // Compare only clear looks at the same identifiable rival, separated by a gap in sight.
          if (!previousClear ||
            previousClear.id !== visibleId ||
            match.tick - previousClear.at > 600) relocated = false;
          else if (match.tick - previousClear.at >= 18) relocated = Math.hypot(memory.x - previousClear.x, memory.z - previousClear.z) >= 3;
          previousClear = visibleId ? { id: visibleId, x: memory.x, z: memory.z, at: match.tick } : undefined;
        }
        memoryPath = null;
      }
    } else lastTarget = null;
    const knownBearing = settings.liveSearchFront && !obs[0] && relocated && memory?.at === seenAt &&
      memory?.lifeId === me.lifeId ? Math.atan2(me.x - memory.x, me.z - memory.z) : bearing;
    const scene = explorationScene(map, me, [knownBearing, match.tick - seenAt]);
    addSmokeDepths(scene, visibleSmokeDepths(map, me, match.smokes, match.shields));

    const features = [...obs, ...scene];
    // Body contact ring, relative to the camera heading.
    for (let i = 0; i < V5_RING; i++) {
      const angle = me.yaw + i * 2 * Math.PI / V5_RING;
      features.push(walkable(map, me.x, me.y, me.z, -Math.sin(angle), -Math.cos(angle)) / V5_RING_RANGE);
    }
    const eye: Vec3 = [me.x, me.y + playerEye(map, me), me.z];
    for (const offset of FAN) {
      const ray = aimDir(me.yaw + offset, 0);
      features.push(Math.min(FAN_RANGE, raycastMap(map, eye, ray, FAN_RANGE)) / FAN_RANGE);
    }
    // Map knowledge: the route toward the enemy side, then toward the remembered enemy.
    const nav = navFor(match);
    const start = nav.nearest(me.x, me.y, me.z);
    const shortest = enemyFront(map, me.team);
    // The approach proposal and remembered target remain separate inputs to the policy.
    const dangerField = rememberedExposure(match, me, nav, shortest);
    const avoidingExposure = !obs[0] && !!dangerField;
    activeExposure = avoidingExposure ? danger : undefined;
    const field = avoidingExposure ? dangerField : routeField(match, me);
    if (flank === undefined) {
      flank = null;
      if (flankChance > 0 && start && random() < flankChance) {
        const node = pickFlank(nav, shortest, start, random);
        if (node) { flank = { node, field: distanceField(nav, [node]) }; flanksPlanned++; }
      }
    }
    // A flank is given up once reached or once an enemy is noticed.
    if (flank && start && (obs[0] > 0 || flank.field[start.id] < 3)) {
      if (!(obs[0] > 0)) flanksReached++;
      flank = null;
    }
    const via = flank && start ? descend(nav, flank.field, start) : null;
    if (via) flankLeft = via.distance + shortest[flank!.node.id];
    // A lane's field also counts the extra cost of the corridors it avoids: while a lane leads (and no flank), its
    // route is reported in walking metres, as the shortest route and a flank are.
    laneLeft = !avoidingExposure &&
      !flank &&
      start &&
      field !== shortest &&
      Number.isFinite(field[start.id]) ? lanePath(nav, field, start).length : null;
    const ahead = via ?? (start && descend(nav, field, start));
    const front = ahead &&
    {
      ...ahead,
      distance: via ? flankLeft : avoidingExposure &&
        start ? shortest[start.id] : laneLeft ??
      ahead.distance
    };
    const remembered = routeTo(match, me, nav, start);
    // A changed, recently seen search area is the front while that same rival is out of sight.
    // As on an approach from spawn, these three inputs describe the known, walkable route.
    // The actor still chooses its own movement, facing, weapon and actions.
    const relocatedFront = settings.liveSearchFront && !obs[0] && relocated && memory?.at === seenAt &&
      memory?.lifeId === me.lifeId && match.tick - seenAt <= 360 && (remembered[0] !== 0 || remembered[1] !== 0);
    if (relocatedFront && memory) {
      const known = nav.nearest(memory.x, memory.y, memory.z);
      const onward = known && Number.isFinite(shortest[known.id]) ? shortest[known.id] : 0;
      features.push(remembered[0], remembered[1], clamp((remembered[2] * 60 + onward) / 80, 0, 1));
    }
    else if (front) {
      const rel = wrapAngle(Math.atan2(-(front.x - me.x), -(front.z - me.z)) - me.yaw);
      features.push(Math.sin(rel), Math.cos(rel), clamp(front.distance / 80, 0, 1));
    } else features.push(0, 0, 0);
    features.push(...remembered);
    // Hearing and tracers decay over half a second.
    const heard = match.tick - heardAt < HEARING_TICKS;
    features.push(heard ? loudness * (1 - (match.tick - heardAt) / HEARING_TICKS) : 0, heard ? near : 0);
    const traced = match.tick - tracerAt < HEARING_TICKS;
    features.push(traced ? 1 - (match.tick - tracerAt) / HEARING_TICKS : 0,
      traced ? clamp(wrapAngle(tracerYaw - me.yaw)) : 0,
      traced ? clamp(tracerPitch - me.pitch) : 0);
    features.push(match.tick - hurtAt < HEARING_TICKS ? hurtAmount : 0);
    // Teammate: shown on screen and on the HUD.
    let mate: PlayerState | undefined;
    for (const { state } of match.slots.values()) if (state !== me && state.team === me.team) mate = state;
    if (mate?.alive) {
      const rel = wrapAngle(Math.atan2(-(mate.x - me.x), -(mate.z - me.z)) - me.yaw);
      features.push(1, Math.sin(rel), Math.cos(rel), clamp(Math.hypot(mate.x - me.x, mate.z - me.z) / 40, 0, 1));
    } else features.push(0, 0, 0, 0);
    for (let i = 0; i < CHARACTERS.length; i++) features.push(Number(me.char === i));
    const ability = me.ability;
    features.push(Number(ability.phase === 'idle' && ability.readyAt <= match.tick), Number(ability.phase !== 'idle'),
      me.dashCharges / DASH.charges,
      Number(me.utilityCharges > 0 &&
        me.utilityLock <= 0),
      Number(me.utility === 'smoke'));
    for (let slot = 0; slot < 3; slot++) {
      const weapon = WEAPONS[loadoutWeapon(me.loadout, slot)];
      features.push(Number(weapon.kind === 'melee'), Number(!!weapon.auto),
        weapon.kind === 'melee' ? clamp(weapon.range / 4, 0, 1) : clamp(weapon.falloffStart / 80, 0, 1),
        weapon.kind === 'melee' ? 1 : clamp((me.ammo[loadoutWeapon(me.loadout, slot)] ??
          0) / Math.max(1, weapon.mag), 0, 1));
    }
    for (let slot = 0; slot < 3; slot++) features.push(Number(me.weaponSlot === slot));
    // Crosshair over the enemy as the player judges it: the perceived target (aim perception error included) inside
    // the body's outline around the upper-chest point. A player fires on that judgement, so a misjudged flick misses.
    let crosshair = 0;
    if (noticed && obs[0] === 1) {
      const distance = Math.max(1, obs[3] * 45), [up, down] = obs[4] ? [.38, .62] : [.56, .95];
      crosshair = Number(Math.abs(obs[1]) <= .36 / distance && obs[2] >= -up / distance && obs[2] <= down / distance);
    }
    features.push(crosshair, targetRate[0], targetRate[1]);
    const enemies = [...match.slots.values()].filter(s => s.info.team !== me.team);
    const other = me.team === 'A' ? 'B' : 'A';
    features.push(clamp(1 - match.phaseT / MATCH_TICKS, 0, 1), clamp((match.score[me.team] - match.score[other]) / 5),
      enemies.length ? enemies.filter(s => s.state.alive).length / enemies.length : 0,
      Number((match.slots.get(me.id)?.spawnProtectedUntilTick ?? 0) > match.tick));
    features.push(...fragFeatures(match, me));
    // The range to compare weapons at: the enemy in view, else where one was last seen, else a typical fight range.
    const range = obs[0] ? obs[3] * 45 : memory ? Math.hypot(memory.x - me.x, memory.z - me.z) : TYPICAL_RANGE;
    for (let slot = 0;
      slot < 3;
      slot++) features.push(clamp(weaponDps(WEAPONS[loadoutWeapon(me.loadout, slot)], range) / DPS_SCALE, 0, 1));
    features.push(...climbFeatures(map, me));
    // These are the same three camera rays as the scene prefix, separated from wall depth.
    // A shield or wall in front of a cloud keeps that cloud out of the observation.
    for (let ray = 0; ray < 3; ray++) features.push(Math.max(0, -scene[SCENE_DEPTH_OFFSET + ray]));
    const blind = obs[0] === 0 && memory !== null && (remembered[0] !== 0 || remembered[1] !== 0);
    const priorLife = blind && memory!.lifeId !== me.lifeId;
    let confidence = Number(blind && !priorLife);
    if (settings.reacquired && confidence) {
      confidence = relocated && memory!.at === seenAt ? Math.max(0, 1 - (match.tick - seenAt) / 180) : 0;
    }
    features.push(confidence * remembered[0], confidence * remembered[1],
      priorLife ? remembered[0] : 0, priorLife ? remembered[1] : 0, blind ? 1 - remembered[3] : 0);
    return features;
  }

  return {
    reset, tick, observe,
    reverseFrame: () => opening && reverseOpeningFrame,
    /** Evaluate the learned proposal a few steps ahead against the victim's own risk map. */
    exposureScore(match: Match, me: PlayerState, x: number, z: number) {
      if (!activeExposure) return 0;
      const nav = navFor(match), here = nav.nearest(me.x, me.y, me.z), there = nav.nearest(x, me.y, z);
      if (!here || !there) return 0;
      const progress = activeExposure.field[here.id] - activeExposure.field[there.id];
      if (!Number.isFinite(progress)) return 0;
      return clamp(progress / 4) - (activeExposure.costs[there.id] - 1) / 6;
    },
    /** The camera turn applied since the previous tick feeds the v4 prefix, as for humans. */
    turned(yaw: number, pitch: number) { prior = [yaw, pitch]; },
    /** The route plan the route input follows now: a flank, a non-shortest opening lane, or none. `left` is the
     * walking distance still to go on it in metres (0 when none), the distance the route input reads. `active`,
     * `planned` and `reached` count this life's flank and the flank plans and reached waypoints so far. */
    flanks() {
      const plan: 'flank' | 'lane' | null = flank ? 'flank' : laneLeft !== null ? 'lane' : null;
      return {
        active: !!flank,
        plan,
        left: flank ? flankLeft : laneLeft ??
          0,
        planned: flanksPlanned,
        reached: flanksReached
      };
    },
  };
}

export const abilityRange = (char: number) => abilityFor(char).range;
