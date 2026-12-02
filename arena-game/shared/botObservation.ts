// Observation for the version 5 Arena policy ("learned-input-v2").
//
// Every value is something a player in the same seat could know: the camera view (the v4 prefix),
// body contact with nearby walls, map knowledge (which way the enemy side is), memory of where an
// enemy was last seen, mono gunshot loudness, tracers inside the field of view, the HUD (own health,
// ammo, ability and dash readiness, score, clock) and teammates. Hidden enemy positions never enter.
// A newly visible enemy is withheld for one or two decisions to model human noticing time.
import { abilityFor, CHARACTERS, DASH, MATCH_TICKS, WEAPONS, loadoutWeapon } from './content.ts';
import { addSmokeDepths, explorationScene, visibleSmokeDepths } from './exploration.ts';
import { playerHitbox, rayPlayer } from './hit.ts';
import { humanObservation, wrapAngle, type CombatContact } from './humanCombat.ts';
import { blockedAt, groundAt, insideMovementBounds, raycastMap, type ArenaMap, type Vec3 } from './map.ts';
import type { Match } from './match.ts';
import type { NavGrid, NavNode } from './nav.ts';
import { navFor } from './botLocomotion.ts';
import { aimDir, playerEye, type PlayerState } from './sim.ts';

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
] as const;
export const V5_FEATURE_COUNT = V5_FEATURES.length;

const clamp = (x: number, lo = -1, hi = 1) => Math.max(lo, Math.min(hi, x));

// ---- Map knowledge: shortest-route distance to the enemy side, shared by all bots on a map. ----
const fronts = new WeakMap<ArenaMap, Partial<Record<"A" | "B", Float64Array>>>();

class Heap {
  ids: number[] = []; keys: number[] = [];
  push(id: number, key: number) {
    let i = this.ids.length; this.ids.push(id); this.keys.push(key);
    while (i > 0) { const p = (i - 1) >> 1; if (this.keys[p] <= key) break; this.ids[i] = this.ids[p]; this.keys[i] = this.keys[p]; i = p; }
    this.ids[i] = id; this.keys[i] = key;
  }
  pop(): [number, number] {
    const id = this.ids[0], key = this.keys[0], lastId = this.ids.pop()!, lastKey = this.keys.pop()!;
    if (this.ids.length) {
      let i = 0; const n = this.ids.length;
      for (;;) {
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
function distanceField(nav: NavGrid, sources: readonly NavNode[]): Float64Array {
  // Float64: a float32 store rounds up and would re-relax the same node forever.
  const dist = new Float64Array(nav.nodes.length).fill(Infinity);
  // Reverse links: the field must give the cost of walking *to* the sources.
  const reverse: { from: number; cost: number }[][] = nav.nodes.map(() => []);
  for (const node of nav.nodes) node.links.forEach((to, i) => reverse[to].push({ from: node.id, cost: node.costs[i] }));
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

export function enemyFront(map: ArenaMap, team: "A" | "B"): Float64Array {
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

/** Follow the field downhill for a few cells; returns the lookahead point and the remaining route length. */
function descend(nav: NavGrid, field: Float64Array, start: NavNode): { x: number; z: number; distance: number } | null {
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
export function walkable(map: ArenaMap, x: number, y: number, z: number, dx: number, dz: number, range = V5_RING_RANGE): number {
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
}

/** Stateful per-seat observer. Call tick() every simulation tick and observe() on decision ticks. */
export function botObserver(random: () => number, settings: ObservationSettings = {}) {
  const slow = settings.slowNotice ?? .5;
  let life = -1;
  // Noticing: contact must persist over decisions before the policy sees it.
  let pending = 0, noticed = false, lostAt = -Infinity;
  // Last seen bearing for the v4 scene block, and a remembered position for the memory route.
  let bearing = 0, seenAt = -Infinity;
  let memory: { x: number; y: number; z: number; at: number } | null = null;
  let memoryPath: NavNode[] | null = null, memoryPathAt = -Infinity;
  // Hearing and tracers.
  const ammo = new Map<string, { weapon: number; count: number }>();
  let loudness = 0, near = 0, heardAt = -Infinity;
  let tracerAt = -Infinity, tracerYaw = 0, tracerPitch = 0;
  let hp = -1, hurtAt = -Infinity, hurtAmount = 0;
  let lastTarget: { yaw: number; pitch: number; tick: number } | null = null;
  let prior: [number, number] = [0, 0];

  function reset() {
    life = -1; pending = 0; noticed = false; lostAt = -Infinity;
    bearing = 0; seenAt = -Infinity; memory = null; memoryPath = null; memoryPathAt = -Infinity;
    loudness = 0; near = 0; heardAt = -Infinity; tracerAt = -Infinity; hp = -1; hurtAt = -Infinity; hurtAmount = 0;
    lastTarget = null; prior = [0, 0];
  }

  function contacts(match: Match, me: PlayerState): CombatContact[] {
    const list: CombatContact[] = [];
    for (const { state } of match.slots.values()) {
      if (state.alive && state.team !== me.team) list.push({ team: state.team, crouched: state.crouched, feet: [state.x, state.y, state.z] });
    }
    for (const decoy of match.heroes.decoys()) list.push({ team: decoy.team, crouched: decoy.crouched, feet: [decoy.x, decoy.y, decoy.z] });
    return list;
  }

  /** Runs every tick: tracks sounds, tracers and damage, which are brief events. */
  function tick(match: Match, me: PlayerState) {
    if (life !== me.lifeId) { reset(); life = me.lifeId; }
    if (hp >= 0 && me.hp < hp) { hurtAt = match.tick; hurtAmount = Math.min(1, hurtAmount * .5 + (hp - me.hp) / CHARACTERS[me.char].hp); }
    hp = me.hp;
    const eye: Vec3 = [me.x, me.y + playerEye(match.map, me), me.z];
    const hfov = Math.atan(Math.tan(39 * Math.PI / 180) * 16 / 9);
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
      // A muzzle flash and tracer inside the camera's view within 32 m show where it came from.
      if (d < TRACER_RANGE) {
        const yaw = wrapAngle(Math.atan2(-(p.x - me.x), -(p.z - me.z)) - me.yaw);
        const pitch = Math.atan2(p.y + 1.3 - eye[1], Math.hypot(p.x - me.x, p.z - me.z)) - me.pitch;
        if (Math.abs(yaw) <= hfov && Math.abs(pitch) <= 39 * Math.PI / 180) {
          tracerAt = match.tick; tracerYaw = Math.round(yaw / .15) * .15; tracerPitch = Math.round(pitch / .15) * .15;
          if (!memory || match.tick - memory.at > 30) memory = { x: Math.round(p.x / 2) * 2, y: p.y, z: Math.round(p.z / 2) * 2, at: match.tick };
        }
      }
    }
  }

  function routeTo(match: Match, me: PlayerState, nav: NavGrid, start: NavNode | null): number[] {
    if (!memory || !start) return [0, 0, 0, 0];
    const age = match.tick - memory.at;
    if (age > MEMORY_TICKS || Math.hypot(memory.x - me.x, memory.z - me.z) < 1.5) { memory = null; memoryPath = null; return [0, 0, 0, 0]; }
    let path = memoryPath;
    const off = path && path.length ? Math.min(...path.slice(0, 8).map(n => Math.hypot(n.x - me.x, n.z - me.z))) : Infinity;
    if (!path || match.tick - memoryPathAt > 90 || off > 2.5) {
      const goal = nav.nearest(memory.x, memory.y, memory.z);
      path = goal ? nav.path(start, goal, 6000) : null;
      memoryPath = path; memoryPathAt = match.tick;
    }
    if (!path || !path.length) return [0, 0, 0, 1 - age / MEMORY_TICKS];
    // Drop nodes already passed, then look a few cells ahead.
    let index = 0, best = Infinity;
    for (let i = 0; i < Math.min(path.length, 12); i++) {
      const d = Math.hypot(path[i].x - me.x, path[i].z - me.z);
      if (d < best) { best = d; index = i; }
    }
    path.splice(0, index);
    const ahead = path[Math.min(path.length - 1, ROUTE_LOOKAHEAD)];
    const rel = wrapAngle(Math.atan2(-(ahead.x - me.x), -(ahead.z - me.z)) - me.yaw);
    return [Math.sin(rel), Math.cos(rel), clamp(path.length * .5 / 60, 0, 1), 1 - age / MEMORY_TICKS];
  }

  /** Builds the full feature vector. Call once per decision, after tick(). */
  function observe(match: Match, me: PlayerState): number[] {
    const map = match.map;
    const visible = contacts(match, me);
    const obs = humanObservation(map, me, visible, (from, to) => match.heroes.visible(from, to), prior,
      undefined, undefined, (from, to) => match.heroes.visible(from, to, true));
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
    let targetRate: [number, number] = [0, 0];
    if (obs[0]) {
      bearing = me.yaw + obs[1]; seenAt = match.tick;
      const worldYaw = me.yaw + obs[1], worldPitch = me.pitch + obs[2];
      if (lastTarget && match.tick > lastTarget.tick) {
        const dt = (match.tick - lastTarget.tick) / 60;
        targetRate = [clamp(wrapAngle(worldYaw - lastTarget.yaw) / dt / 3), clamp((worldPitch - lastTarget.pitch) / dt / 3)];
      }
      lastTarget = { yaw: worldYaw, pitch: worldPitch, tick: match.tick };
      if (obs[0] === 1) {
        // A clear sighting: remember roughly where the enemy stood.
        const distance = obs[3] * 45;
        memory = { x: me.x - Math.sin(worldYaw) * distance, y: me.y, z: me.z - Math.cos(worldYaw) * distance, at: match.tick };
        memoryPath = null;
      }
    } else lastTarget = null;
    const scene = explorationScene(map, me, [bearing, match.tick - seenAt]);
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
    const front = start && descend(nav, enemyFront(map, me.team), start);
    if (front) {
      const rel = wrapAngle(Math.atan2(-(front.x - me.x), -(front.z - me.z)) - me.yaw);
      features.push(Math.sin(rel), Math.cos(rel), clamp(front.distance / 80, 0, 1));
    } else features.push(0, 0, 0);
    features.push(...routeTo(match, me, nav, start));
    // Hearing and tracers decay over half a second.
    const heard = match.tick - heardAt < HEARING_TICKS;
    features.push(heard ? loudness * (1 - (match.tick - heardAt) / HEARING_TICKS) : 0, heard ? near : 0);
    const traced = match.tick - tracerAt < HEARING_TICKS;
    features.push(traced ? 1 - (match.tick - tracerAt) / HEARING_TICKS : 0, traced ? clamp(tracerYaw) : 0, traced ? clamp(tracerPitch) : 0);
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
      me.dashCharges / DASH.charges, Number(me.utilityCharges > 0 && me.utilityLock <= 0), Number(me.utility === 'smoke'));
    for (let slot = 0; slot < 3; slot++) {
      const weapon = WEAPONS[loadoutWeapon(me.loadout, slot)];
      features.push(Number(weapon.kind === 'melee'), Number(!!weapon.auto),
        weapon.kind === 'melee' ? clamp(weapon.range / 4, 0, 1) : clamp(weapon.falloffStart / 80, 0, 1),
        weapon.kind === 'melee' ? 1 : clamp((me.ammo[loadoutWeapon(me.loadout, slot)] ?? 0) / Math.max(1, weapon.mag), 0, 1));
    }
    for (let slot = 0; slot < 3; slot++) features.push(Number(me.weaponSlot === slot));
    // Crosshair over a clearly visible enemy (the reticle a player sees).
    let crosshair = 0;
    if (noticed && obs[0] === 1) {
      const dir = aimDir(me.yaw, me.pitch);
      const wall = raycastMap(map, eye, dir, 80);
      for (const { state: p } of match.slots.values()) {
        if (!p.alive || p.team === me.team) continue;
        const hit = rayPlayer(eye, dir, p.x, p.y, p.z, p.crouched);
        if (hit && hit.t < wall && match.heroes.visible(eye, [p.x, p.y + playerHitbox(p.crouched).headY * .6, p.z])) { crosshair = 1; break; }
      }
    }
    features.push(crosshair, targetRate[0], targetRate[1]);
    const enemies = [...match.slots.values()].filter(s => s.info.team !== me.team);
    const other = me.team === 'A' ? 'B' : 'A';
    features.push(clamp(1 - match.phaseT / MATCH_TICKS, 0, 1), clamp((match.score[me.team] - match.score[other]) / 5),
      enemies.length ? enemies.filter(s => s.state.alive).length / enemies.length : 0,
      Number((match.slots.get(me.id)?.spawnProtectedUntilTick ?? 0) > match.tick));
    return features;
  }

  return {
    reset, tick, observe,
    /** The camera turn applied since the previous tick feeds the v4 prefix, as for humans. */
    turned(yaw: number, pitch: number) { prior = [yaw, pitch]; },
  };
}

export const abilityRange = (char: number) => abilityFor(char).range;
