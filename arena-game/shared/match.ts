import type { SmokeExample } from './training/utilityImitation.ts';
import { HeroSystem } from './characters/heroes.ts';
import { HERO_COMBAT, abilityFor, heroIndex } from './content.ts';
import type { HeroEvent, TacticalEntity, ReconMark } from './characters/heroState.ts';
// Authoritative match simulation. Transport-agnostic: the Colyseus room and the offline
// in-browser host both drive this same class. Owns players, input queues, hit resolution with
// lag compensation, shields, scoring, respawns and match phases.

import {
  CHARACTERS, COUNTDOWN_TICKS, END_TICKS, MATCH_TICKS, MAX_REWIND_TICKS, RESPAWN_TICKS, SCORE_LIMIT,
  MELEE_MOVE, SHIELD, SPAWN_PROTECTION_TICKS, TEAM_CAPACITY, WEAPONS, falloff, validateLoadout, loadoutWeapon, type Loadout, type Team, type TeamLayout,
  DASH, FRAG, FRAG_KILL, GRENADE, SMOKE, SNAPSHOT_EVERY, TICK_HZ, UTILITY_CHARGES, validateUtility, type UtilityId,
} from './content.ts';
import { fragReaches, settleSmoke, smokeBlocks, launchGrenade, stepGrenade, type Grenade, type Smoke } from './combat/grenade.ts';
import { RULES_VERSION } from './protocol.ts';
import { playerHitbox, rayPlayer, rayShield } from './combat/hit.ts';
import { lineOfSight, raycastMap, spawnAnchors, type ArenaMap, type MapAnchor, type Vec3 } from './physics/map.ts';
import { AIMED_BUTTONS, PRESS_BUTTONS, aimDir, applyInput, clonePlayer, newPlayer, playerEye, quant, type Input, type PlayerState, type PressAim, type SimEvent } from './sim.ts';
import { AIM_CONE, StatsCollector, type StatsPlayer } from './combat/weaponStats.ts';

export type Phase = 'waiting' | 'countdown' | 'live' | 'ended';
/** Fallback spawn facing for maps without an authored exit direction: toward the map centre. */
export const spawnYaw = (x: number, z: number) => Math.atan2(x, z);

export interface Controller {
  /** Called once per tick before inputs are consumed; returns this tick's input. */
  think(match: Match, id: string): Input;
}

export interface Shield {
  id: number;
  team: Team;
  owner: string;
  x: number; y: number; z: number; yaw: number;
  hp: number;
  life: number;
  created?: number; expires?: number;
}

interface DamageSource {
  w: number;
  cause: 'gun' | 'melee' | 'frag' | 'ability';
  shooterLife?: number;
  shotId?: number;
  gid?: number;
  castSeq?: number;
  impact?: Vec3;
}
// Older hosts omit the damage provenance. Clients can still show a generic confirmation.
type DamageReceipt = Partial<DamageSource> & { eventId?: number; eventTick?: number; victimLife?: number };

export type NetEvent = HeroEvent

  | { t: 'shot'; id: string; w: number; from: Vec3; to: Vec3[]; shotId?: number; inputSeq?: number; eventTick?: number; shooterLife?: number }
  | { t: 'meleeStart'; id: string; w: number; windup: number; yaw: number; pitch: number }
  | { t: 'meleeStrike'; id: string; w: number; from: Vec3; to: Vec3 }
  | ({ t: 'hit'; shooter: string; victim: string; dmg: number; head: boolean } & DamageReceipt)
  | ({ t: 'kill'; killer: string; victim: string; w: number; head: boolean } & DamageReceipt)
  | { t: 'shieldUp'; sid: number; owner: string }
  | { t: 'shieldBreak'; sid: number }
  // Preserve the birth heading even when later inputs change player yaw before the snapshot.
  | { t: 'spawn'; id: string; yaw?: number }
  | { t: 'phase'; phase: Phase; winner?: Team | 'draw' }
  | { t: 'fx'; id: string; kind: 'dash' | 'jump' | 'reload' }
  | { t: 'throw'; id: string; gid: number; kind: UtilityId; inputSeq?: number; ownerLife?: number }
  | { t: 'bounce'; gid: number; at: Vec3 }
  | { t: 'blast'; gid: number; owner: string; at: Vec3 }
  | { t: 'smoke'; sid: number; owner: string; at: Vec3 };

export interface PlayerInfo {
  name: string;
  team: Team;
  char: number;
  heroId?: string;
  skins: number[]; // skin index per catalog weapon
  loadout?: Loadout;
  utility?: UtilityId;
  bot: boolean;
}

/** Damage receipts can also arrive before the next full snapshot. */
export type ImmediateDamage = Extract<NetEvent, { t: 'hit' | 'kill' }> & { eventId: number; eventTick: number };

export interface PlayerSnap extends PlayerState {
  name: string;
  skins: number[];
  bot: boolean;
  kills: number;
  deaths: number;
  respawn: number;
  /** Exclusive authoritative expiry; additive field, absent on older v3 snapshots. */
  spawnProtectedUntilTick?: number;
}

export interface Snapshot {
  rulesVersion: number;
  /** True when every accepted throw echoes its input sequence and originating life. */
  throwReceipts?: true;
  /** This host consumes optional physical press edges and the aim recorded at each press. */
  inputEdges?: true;
  tick: number;
  layout: TeamLayout;
  phase: Phase;
  roomLobby?: { hostId: string; ready: string[]; slots: Record<string, number> };
  phaseT: number; // ticks left in the current phase (0 when untimed)
  score: Record<Team, number>;
  players: PlayerSnap[];
  shields: Shield[];
  /** Additive in v14: live grenades and smoke clouds. */
  grenades?: Grenade[];
  smokes?: Smoke[];
  entities?: TacticalEntity[];
  marks?: ReconMark[];
  events: NetEvent[];
}

interface Slot {
  state: PlayerState;
  info: PlayerInfo;
  queue: Input[];
  credits: number;
  /** Last input simulated, excluding queued inputs discarded between rounds. */
  lastAppliedSeq: number;
  controller?: Controller;
  kills: number;
  deaths: number;
  respawn: number;
  spawnProtectedUntilTick: number;
  /** What the victim knows from its own location and the public kill feed. */
  lastSniperLoss?: { life: number; tick: number; at: Vec3 };
  meleeReadyTick: number;
  /** yaw/pitch track the last checked heading so the hit sweeps every turn made since. */
  melee: { weapon: number; impactTick: number; yaw: number; pitch: number; struck?: boolean } | null;
}

type HistoricalPose = [number, number, number, boolean, boolean, number, number, number, boolean, number]; // x, y, z, alive, crouched
const HISTORY = 64;
const MAX_QUEUE = 30;
const MAX_CREDITS = 8; // inputs a client may "catch up" in one tick after a stall
/** A client whose clock runs a hair fast builds a backlog that adds input latency for the rest of the match (and
 * finally drops inputs at MAX_QUEUE). While more than BACKLOG inputs wait, one extra input is applied every
 * DRAIN_EVERY ticks: about 3%, ample for clock drift and far too little to be a speed advantage. */
const BACKLOG = 6, DRAIN_EVERY = 30;
/** A spawn anchor used this recently by anyone is a slightly worse pick (G01 recent-use rule). */
const SPAWN_REUSE_TICKS = 4 * TICK_HZ;

export class Match {
  tick = 0;
  readonly heroes = new HeroSystem(this);
  emit(event: NetEvent) { this.events.push(event); if(event.t==='ability')this.stats.abilityEvent(event.id,event.action,event.amount??1); }
  heroDamage(owner: string, team: Team, victim: string, damage: number, weapon: number, cast?: Pick<TacticalEntity, 'lifeId' | 'castSeq'>) {
    const attacker = this.slots.get(owner);
    this.damage(attacker ?? { state: { id: owner, team }, kills: 0 }, victim, damage, false, {
      w: weapon, cause: 'ability', shooterLife: cast?.lifeId ?? attacker?.state.lifeId, castSeq: cast?.castSeq ?? attacker?.state.ability.castSeq,
    });
  }
  /** Identity of the current round, shared by all seats and renewed at the start of live play. */
  roundKey: object = {};
  phase: Phase = 'waiting';
  /** After a match ends: false (default) holds on the results until rematch(); true restarts by itself. */
  autoRestart = false;
  phaseT = 0;
  score: Record<Team, number> = { A: 0, B: 0 };
  shields: Shield[] = [];
  grenades: Grenade[] = [];
  smokes: Smoke[] = [];
  private nextGrenade = 1;
  private nextEventId = 1;
  /** Training range only: untimed, never ends, dummies seated at fixed posts and back in a second. */
  practice: { homes: Map<string, { x: number; y: number; z: number; yaw: number }>; respawnTicks: number } | null = null;
  readonly slots = new Map<string, Slot>();
  private events: NetEvent[] = [];
  private history: Map<string, HistoricalPose>[] = [];
  private nextShield = 1;
  /** Last tick each spawn anchor was used. */
  private spawnUse = new Map<string, number>();
  /** Human-only weapon telemetry; off until a host sets `stats.meta` (never on the training range). */
  readonly stats = new StatsCollector();
  /** Offline host only: a fresh kit for every bot at the start of each rematch. Online rooms keep theirs. */
  personalSmoke?: () => readonly SmokeExample[];
  botKit: (() => { loadout: Loadout; utility: UtilityId }) | null = null;

  constructor(readonly map: ArenaMap, readonly layout: TeamLayout) {}

  // ---------- roster ----------

  teamCount(team: Team): number {
    let n = 0;
    for (const s of this.slots.values()) if (s.info.team === team) n++;
    return n;
  }

  hasRoom(team: Team): boolean {
    if (this.practice) return true;
    return this.teamCount(team) < TEAM_CAPACITY[this.layout][team];
  }

  /** Pick the team with the most free slots (A on ties). */
  autoTeam(): Team | null {
    const free = (t: Team) => TEAM_CAPACITY[this.layout][t] - this.teamCount(t);
    if (free('A') <= 0 && free('B') <= 0) return null;
    return free('A') >= free('B') ? 'A' : 'B';
  }

  addPlayer(id: string, info: PlayerInfo, controller?: Controller): void {
    if (this.slots.has(id)) throw new Error('duplicate player');
    if (!this.hasRoom(info.team)) throw new Error(`team ${info.team} is full`);
    const char = heroIndex(info.heroId, info.char);
    const skins = WEAPONS.map((w, i) => Math.max(0, Math.min(w.skins.length - 1, info.skins[i] | 0)));
    const loadout = validateLoadout(info.loadout), utility = validateUtility(info.utility);
    const slot: Slot = {
      state: newPlayer(id, info.team, char, loadout, utility),
      info: { ...info, char, skins, loadout, utility },
      queue: [], credits: 0, lastAppliedSeq: -1, controller, kills: 0, deaths: 0, respawn: 0, spawnProtectedUntilTick: 0, meleeReadyTick: 0, melee: null,
    };
    this.slots.set(id, slot);
    this.stats.join(statsPlayer(slot));
    this.spawn(slot);
    if (this.phase === 'live') slot.state.ability.readyAt = this.tick + abilityFor(char).cooldown;
  }

  /** Training range: return a seated player to its post immediately. */
  respawnNow(id: string): void { const slot = this.slots.get(id); if (slot) this.spawn(slot); }

  removePlayer(id: string): void {
    this.heroes.clearLife(id);
    this.slots.delete(id);
    this.shields = this.shields.filter((s) => s.owner !== id);
    // Grenades already thrown stay live: a frag still goes off after its thrower leaves.
  }

  /** Bots occupying slots, used to make room when a human joins a full team. */
  botOn(team: Team): string | null {
    for (const [id, s] of this.slots) if (s.info.bot && s.info.team === team) return id;
    return null;
  }

  queueInputs(id: string, inputs: Input[]): void {
    const slot = this.slots.get(id);
    if (!slot) return;
    for (const raw of inputs) {
      const inp = sanitize(raw);
      if (!inp || inp.seq <= slot.state.lastSeq) continue;
      const last = slot.queue[slot.queue.length - 1];
      if (last && inp.seq <= last.seq) continue;
      slot.queue.push(inp);
    }
    if (slot.queue.length > MAX_QUEUE) slot.queue.splice(0, slot.queue.length - MAX_QUEUE);
  }

  player(id: string): PlayerState | undefined {
    return this.slots.get(id)?.state;
  }

  // ---------- simulation ----------

  step(): void {
    this.tick++;
    this.shields=this.shields.filter(s=>s.hp>0&&s.life>0&&(s.expires===undefined||s.expires>this.tick));
    this.heroes.begin();
    const previous = new Map([...this.slots].filter(([,s])=>s.state.alive).map(([id,s])=>[id,[s.state.x,s.state.y,s.state.z] as Vec3]));
    for (const [id, slot] of this.slots) {
      if (slot.controller) slot.queue.push(slot.controller.think(this, id));
      slot.credits = Math.min(slot.credits + 1, MAX_CREDITS);
      if (slot.queue.length > BACKLOG && this.tick % DRAIN_EVERY === 0) slot.credits++;
      while (slot.credits >= 1 && slot.queue.length) {
        const inp = slot.queue.shift()!;
        slot.credits--;
        this.heroes.input(slot.state, inp);
        const events = applyInput(this.map, slot.state, inp, this.foesOf(slot.state));
        slot.lastAppliedSeq = slot.state.lastSeq;
        // A swap cancels the armed hit immediately, even if a catch-up batch swaps back.
        if (slot.melee && slot.melee.weapon !== slot.state.weapon) slot.melee = null;
        for (const ev of events) this.handle(slot, ev);
      }
    }

    // Attack timing belongs to the authoritative world clock, not input packet counts.
    // Delayed/catch-up inputs cannot compress the visible telegraph or restart recovery.
    for (const slot of this.slots.values()) {
      const p = slot.state;
      if (!p.alive || (slot.melee && slot.melee.weapon !== p.weapon)) slot.melee = null;
      p.meleeWindup = slot.melee ? Math.max(0, slot.melee.impactTick - this.tick) : 0;
      p.fireCd = Math.max(p.fireCd, slot.meleeReadyTick - this.tick);
      if (slot.melee && slot.melee.impactTick <= this.tick) {
        // A short active window: whatever the attacker turns onto still gets hit, at most once.
        const attack = slot.melee;
        if (this.resolveMelee(slot, attack) || this.tick >= attack.impactTick + MELEE_MOVE.activeTicks) slot.melee = null;
      }
    }

    if (this.stats.on && this.phase === 'live') {
      for (const slot of this.slots.values()) if (slot.state.alive && !slot.info.bot) this.stats.held(slot.state.id, slot.state.weapon);
    }
    for (const slot of this.slots.values()) {
      if (!slot.state.alive && slot.respawn > 0 && --slot.respawn === 0) this.spawn(slot);
    }
    for (const sh of this.shields) sh.life=sh.expires===undefined?sh.life-1:Math.max(0,sh.expires-this.tick);
    this.shields = this.shields.filter((s) => s.life > 0 && s.hp > 0);
    this.stepGrenades();
    this.heroes.effects(previous);
    this.heroes.heal();

    this.stepPhase();
    this.record();
  }

  private stepPhase(): void {
    if (this.practice) {
      if (this.phase !== 'live') {
        // Going live re-seats everyone, so the client receives its spawn (and facing) like a real match.
        this.phase = 'live'; this.phaseT = 0; this.events.push({ t: 'phase', phase: 'live' });
        for (const slot of this.slots.values()) this.spawn(slot);
      }
      return;
    }
    const bothTeams = this.teamCount('A') > 0 && this.teamCount('B') > 0;
    if (!bothTeams && this.phase !== 'waiting') { this.setPhase('waiting', 0); return; }
    switch (this.phase) {
      case 'waiting':
        if (bothTeams) this.setPhase('countdown', COUNTDOWN_TICKS);
        break;
      case 'countdown':
        if (--this.phaseT <= 0) this.startLive();
        break;
      case 'live': {
        const limit = SCORE_LIMIT[this.layout];
        if (--this.phaseT <= 0 || this.score.A >= limit || this.score.B >= limit) {
          const w = this.score.A === this.score.B ? 'draw' : this.score.A > this.score.B ? 'A' : 'B';
          this.setPhase('ended', this.autoRestart ? END_TICKS : 0, w);
        }
        break;
      }
      case 'ended':
        if (this.autoRestart && --this.phaseT <= 0) this.setPhase('countdown', COUNTDOWN_TICKS);
        break;
    }
  }

  /** Start the next match from the results screen (a player chose 再来一局). */
  rematch(): void {
    if (this.phase === 'ended') this.setPhase('countdown', COUNTDOWN_TICKS);
  }

  private setPhase(phase: Phase, ticks: number, winner?: Team | 'draw'): void {
    if (this.phase === 'live' && phase !== 'live') {
      this.stats.end(this.tick, phase === 'ended' ? 'finished' : 'abandoned', winner ?? null, this.score, this.map.data.mapId, this.layout);
    }
    if (this.phase === 'ended' && phase !== 'ended') { this.rerollBots(); this.resetRound(); }
    this.phase = phase;
    this.phaseT = ticks;
    this.events.push({ t: 'phase', phase, winner });
  }

  private rerollBots(): void {
    if (!this.botKit) return;
    for (const s of this.slots.values()) {
      if (!s.info.bot) continue;
      const kit = this.botKit();
      s.info.loadout = kit.loadout; s.info.utility = kit.utility;
      s.state.loadout = [...kit.loadout] as Loadout; s.state.utility = kit.utility;
    }
  }

  private resetRound(): void {
    // Keep world tick and acknowledged sequence monotonic, but never replay a prior round.
    this.events = []; this.history = [];
    this.heroes.reset();
    this.score = { A: 0, B: 0 };
    this.shields = []; this.grenades = []; this.smokes = [];
    for (const s of this.slots.values()) {
      s.kills = 0;
      s.deaths = 0;
      s.lastSniperLoss = undefined;
      s.state.lastSeq = Math.max(s.state.lastSeq, s.queue.at(-1)?.seq ?? 0);
      s.queue = []; s.credits = 0;
      this.spawn(s);
    }
  }

  private startLive(): void {
    this.roundKey = {};
    this.resetRound();
    this.setPhase('live', MATCH_TICKS);
    this.stats.begin(this.tick, [...this.slots.values()].map(statsPlayer));
  }

  /** Close the running round's telemetry early (the host is shutting down or the player quit). */
  flushStats(): void {
    if (this.phase === 'live') this.stats.end(this.tick, 'abandoned', null, this.score, this.map.data.mapId, this.layout);
  }

  /**
   * Choose a spawn anchor (map design report G01, 2026-11). Candidates a live enemy can see, a
   * live enemy frag is about to cover, or a teammate is standing on are threats; the pick has the
   * fewest threats, then the most room to the nearest enemy, then a pocket the team has not used
   * in the last few seconds. When every candidate is threatened this still returns the least
   * exposed one, so maps keep real cover in their spawn pockets rather than relying on this.
   */
  private pickSpawn(slot: Slot): MapAnchor {
    const team = slot.state.team;
    const anchors = spawnAnchors(this.map, team);
    const enemies = [...this.slots.values()].filter((s) => s.info.team !== team && s.state.alive);
    const mates = [...this.slots.values()].filter((s) => s !== slot && s.info.team === team && s.state.alive);
    let best = anchors[0];
    let bestScore = -Infinity;
    for (const a of anchors) {
      const [ax, ay, az] = a.position;
      let threats = 0;
      for (const m of mates) if (Math.hypot(m.state.x - ax, m.state.z - az) < 1.2) threats += 4;
      for (const e of enemies) {
        const from: Vec3 = [e.state.x, e.state.y + playerEye(this.map, e.state), e.state.z];
        if (lineOfSight(this.map, from, [ax, ay + this.map.eye, az]) || lineOfSight(this.map, from, [ax, ay + 1, az])) threats++;
      }
      for (const g of this.grenades) {
        if (g.kind === 'frag' && g.team !== team && Math.hypot(g.x - ax, g.y - ay, g.z - az) <= FRAG.radius + 1.5) threats++;
      }
      for (const e of this.heroes.entities) if (e.team !== team && (e.kind === 'barrage' || e.kind === 'edict') && Math.hypot(e.x-ax,e.z-az)<4) threats+=2;
      let nearest = 40, total = 0;
      for (const e of enemies) {
        const d = Math.min(40, Math.hypot(e.state.x - ax, e.state.z - az));
        nearest = Math.min(nearest, d); total += d;
      }
      const used = this.spawnUse.get(a.id);
      const recent = used !== undefined && this.tick - used < SPAWN_REUSE_TICKS ? 3 : 0;
      const score = -threats * 1000 + nearest + total * 0.1 - recent;
      if (score > bestScore) { bestScore = score; best = a; }
    }
    this.spawnUse.set(best.id, this.tick);
    return best;
  }

  private spawn(slot: Slot): void {
    const p = slot.state;
    this.heroes.clearLife(p.id); p.lifeId++;
    const anchor = this.pickSpawn(slot);
    const [x, y, z] = anchor.position;
    Object.assign(p, {
      x, y, z, vx: 0, vy: 0, vz: 0,
      yaw: typeof anchor.facingYaw === 'number' && Number.isFinite(anchor.facingYaw) ? anchor.facingYaw : spawnYaw(x, z),
      pitch: 0, hp: CHARACTERS[p.char].hp, alive: true, grounded: true, crouched: false, prevButtons: 0,
      weapon: loadoutWeapon(p.loadout, 0), weaponSlot: 0, meleeWindup: 0, meleeYaw: 0, meleePitch: 0,
      ammo: WEAPONS.map((w) => w.mag), reload: 0, fireCd: 0,
      dashCd: 0, dashCharges: DASH.charges, dashQueue: [], dashT: 0, rootUntil: 0, exposedUntil: 0, revealedUntil: 0, pullT: 0, pullX: 0, pullZ: 0,
      shieldCd: Math.max(0,p.ability.readyAt-this.tick), abilityTick:this.tick, lastDamageTick:-10000, utilityCd: 0, utilityCharges: UTILITY_CHARGES[p.utility], utilityLock: 0,
    });
    const home = this.practice?.homes.get(p.id);
    if (home) Object.assign(p, { x: home.x, y: home.y, z: home.z, yaw: home.yaw });
    slot.spawnProtectedUntilTick = home ? this.tick : this.tick + SPAWN_PROTECTION_TICKS;
    slot.respawn = 0; slot.melee = null; slot.meleeReadyTick = 0;
    this.stats.forgetVictim(p.id);
    this.events.push({ t: 'spawn', id: p.id, yaw: p.yaw });
  }

  private handle(slot: Slot, ev: SimEvent): void {
    const id = slot.state.id;
    switch (ev.type) {
      case 'fire': this.endProtection(slot); this.resolveFire(slot, ev); break;
      case 'meleeStart': {
        const w = WEAPONS[ev.weapon];
        if (slot.melee || this.tick < slot.meleeReadyTick || this.phase === 'ended') {
          slot.state.meleeWindup = slot.melee ? Math.max(0, slot.melee.impactTick - this.tick) : 0;
          break;
        }
        slot.meleeReadyTick = this.tick + w.interval;
        this.endProtection(slot);
        if (!slot.info.bot) this.stats.swing(id, ev.weapon);
        slot.melee = { weapon: ev.weapon, impactTick: this.tick + w.windup!, yaw: ev.yaw, pitch: ev.pitch };
        this.events.push({ t: 'meleeStart', id, w: ev.weapon, windup: w.windup!, yaw: ev.yaw, pitch: ev.pitch });
        break;
      }
      // Predicted timing is useful locally; authoritative impacts are fixed-step scheduled above.
      case 'meleeStrike': break;
      case 'shield':
        this.shields.push({
          id: this.nextShield, team: slot.state.team, owner: id,
          x: ev.x, y: ev.y, z: ev.z, yaw: ev.yaw, hp: SHIELD.hp, life: SHIELD.life,
        });
        this.events.push({ t: 'shieldUp', sid: this.nextShield++, owner: id });
        break;
      case 'throw': {
        if (this.phase === 'ended') break;
        if (ev.utility === 'frag') this.endProtection(slot);
        const g = launchGrenade(this.map, this.nextGrenade++, id, slot.state.team, ev.utility, ev.origin, ev.dir, ev.carry);
        g.ownerLife = slot.state.lifeId;
        this.grenades.push(g);
        this.events.push({ t: 'throw', id, gid: g.id, kind: g.kind, inputSeq: ev.seq, ownerLife: g.ownerLife });
        break;
      }
      case 'dash': case 'jump': case 'reload':
        this.events.push({ t: 'fx', id, kind: ev.type });
        break;
    }
  }

  /** Other players' positions as the shooter saw them (interpolated history, clamped). */
  private rewound(view: number): Map<string, HistoricalPose> {
    const now = new Map<string, HistoricalPose>();
    for (const [id, s] of this.slots) now.set(id, [s.state.x, s.state.y, s.state.z, s.state.alive, s.state.crouched, s.state.lifeId, s.state.yaw, s.state.pitch, s.state.ability.phase==='guard', s.state.ability.castSeq]);
    const v = Math.max(this.tick - MAX_REWIND_TICKS, Math.min(this.tick - 1, view));
    if (!(v < this.tick - 1) || !Number.isFinite(v)) return now;
    const a = this.history[Math.floor(v) % HISTORY], b = this.history[Math.ceil(v) % HISTORY];
    if (!a || !b) return now;
    const f = v - Math.floor(v);
    const out = new Map<string, HistoricalPose>();
    for (const [id, cur] of now) {
      const pa = a.get(id), pb = b.get(id);
      if (!pa || !pb || !cur[3]) { out.set(id, cur); continue; }
      if (pa[5] !== cur[5] || pb[5] !== cur[5]) { out.set(id, [...cur.slice(0,3),false,...cur.slice(4)] as HistoricalPose); continue; }
      out.set(id, [pa[0] + (pb[0] - pa[0]) * f, pa[1] + (pb[1] - pa[1]) * f, pa[2] + (pb[2] - pa[2]) * f, cur[3], f < 0.5 ? pa[4] : pb[4], cur[5], pa[6], pa[7], pa[8], pa[9]]);
    }
    return out;
  }

  private resolveFire(slot: Slot, ev: Extract<SimEvent, { type: 'fire' }>): void {
    const shooter = slot.state;
    const w = WEAPONS[ev.weapon];
    const pos = this.rewound(ev.view);
    const ends: Vec3[] = [];
    const damage = new Map<string, { dmg: number; head: boolean; t: number; impact: Vec3 }>();
    const human = this.stats.on && !slot.info.bot;
    const aim = human ? this.aimedDistance(shooter, ev.origin, ev.dirs, pos) : null;
    let pelletHits = 0, shieldHit = false;
    for (const d of ev.dirs) {
      let best = raycastMap(this.map, ev.origin, d, w.range);
      if (best === Infinity) best = w.range;
      let target: { kind: 'player'; id: string; head: boolean } | { kind: 'shield'; sh: Shield } | null = null;
      for (const sh of this.shields) {
        if (sh.hp <= 0 || sh.life <= 0 || (sh.created !== undefined && sh.created > Math.max(this.tick-MAX_REWIND_TICKS,ev.view))) continue;
        const t = rayShield(ev.origin, d, sh.x, sh.y, sh.z, sh.yaw);
        if (t < best) { best = t; target = { kind: 'shield', sh }; }
      }
      for (const [id, s] of this.slots) {
        if (id === shooter.id || s.info.team === shooter.team) continue;
        const p = pos.get(id)!;
        if (!p[3]) continue;
        const h = rayPlayer(ev.origin, d, p[0], p[1], p[2], p[4]);
        if (h && h.t < best) { best = h.t; target = { kind: 'player', id, head: h.head }; }
      }
      const device = this.heroes.shoot(ev.origin,d,best,t=>w.damage*falloff(w,t));
      if(device<best) {best=device; target=null;}
      const end: Vec3 = [quant(ev.origin[0] + d[0] * best), quant(ev.origin[1] + d[1] * best), quant(ev.origin[2] + d[2] * best)];
      ends.push(end);
      if (!target) continue;
      let dmg = w.damage * falloff(w, best);
      if (target.kind === 'shield') {
        shieldHit = true;
        this.damageShield(target.sh, dmg);
      } else {
        pelletHits++;
        const acc = damage.get(target.id) ?? { dmg: 0, head: false, t: best, impact: end };
        acc.dmg += dmg * (target.head ? w.headMul : 1);
        acc.head ||= target.head;
        if (best < acc.t) { acc.t = best; acc.impact = end; }
        damage.set(target.id, acc);
      }
    }
    const shotId = this.nextEventId++;
    this.events.push({ t: 'shot', id: shooter.id, w: ev.weapon, from: ev.origin.map(quant) as Vec3, to: ends,
      shotId, inputSeq: ev.seq, eventTick: this.tick, shooterLife: shooter.lifeId });
    if (human) {
      let hitDist: number | null = null, head = false;
      for (const v of damage.values()) { hitDist = Math.min(hitDist ?? Infinity, v.t); head ||= v.head; }
      this.stats.shot(shooter.id, ev.weapon, { pellets: ev.dirs.length, pelletHits, head, shield: shieldHit, hitDist, aimDist: aim!.dist, enemyAlive: aim!.enemyAlive });
    }
    if (this.phase === 'ended') return;
    for (const [vid, { dmg, head, t, impact }] of damage) {
      const v=this.player(vid)!,h=pos.get(vid)!;
      const raw=this.spawnProtected(vid)?0:this.heroes.absorb(v,dmg,ev.origin,{x:h[0],y:h[1],z:h[2],life:h[5],yaw:h[6],pitch:h[7],guard:h[8],guardSeq:h[9]},shooter.id);
      this.damage(slot, vid, Math.round(raw), head, { w: ev.weapon, cause: 'gun', shooterLife: shooter.lifeId, shotId, impact }, t);
    }
  }

  /** Telemetry only: distance to the visible enemy nearest the aim line, inside AIM_CONE. */
  private aimedDistance(shooter: PlayerState, origin: Vec3, dirs: Vec3[], pos: Map<string, HistoricalPose>): { dist: number | null; enemyAlive: boolean } {
    const aim = dirs[0];
    let best: number | null = null, bestCos = Math.cos(AIM_CONE), enemyAlive = false;
    for (const [id, s] of this.slots) {
      if (id === shooter.id || s.info.team === shooter.team) continue;
      const p = pos.get(id);
      if (!p || !p[3]) continue;
      enemyAlive = true;
      if (!aim) continue;
      const h = playerHitbox(p[4]);
      const chest: Vec3 = [p[0], p[1] + (h.bodyBottom + h.bodyTop) / 2, p[2]];
      const d: Vec3 = [chest[0] - origin[0], chest[1] - origin[1], chest[2] - origin[2]];
      const len = Math.hypot(d[0], d[1], d[2]);
      if (len < 1e-6) continue;
      const cos = (d[0] * aim[0] + d[1] * aim[1] + d[2] * aim[2]) / len;
      if (cos < bestCos || !lineOfSight(this.map, origin, chest) || smokeBlocks(this.smokes,origin,chest)) continue;
      bestCos = cos; best = len;
    }
    return { dist: best, enemyAlive };
  }

  /** One current-time contact in a 3D arc swept from the last checked heading to the current one.
   *  Walls and hostile shields block every candidate. Returns true once something is struck. */
  private resolveMelee(slot: Slot, attack: NonNullable<Slot['melee']>): boolean {
    const p = slot.state, w = WEAPONS[attack.weapon];
    const origin: Vec3 = [p.x, p.y + playerEye(this.map, p), p.z];
    let turn = p.yaw - attack.yaw;
    turn = Math.atan2(Math.sin(turn), Math.cos(turn));
    const steps = Math.min(12, Math.ceil(Math.max(Math.abs(turn), Math.abs(p.pitch - attack.pitch)) / .3));
    const aims: Vec3[] = [];
    for (let i = steps; i >= 0; i--) {
      const k = steps ? i / steps : 1; // current heading first, then back along the turn
      aims.push(aimDir(attack.yaw + turn * k, attack.pitch + (p.pitch - attack.pitch) * k));
    }
    attack.yaw = p.yaw; attack.pitch = p.pitch;
    let nearest = w.range, victim: string | null = null, shield: Shield | null = null;
    let end = origin.map((v, i) => v + aims[0][i] * w.range) as Vec3;
    for (const aim of aims) {
      // Only one victim per swing; distance to the contacted hit volume, not its centre.
      for (const [id, other] of this.slots) {
        const target = other.state;
        if (!target.alive || target.team === p.team || id === p.id) continue;
        const h = playerHitbox(target.crouched);
        // Sample the whole standing/crouched body, so a level swing still connects with a target
        // whose chest sits below the eye line at close range.
        const points: Vec3[] = [
          [target.x, target.y + h.headY, target.z],
          [target.x, target.y + h.bodyTop - .1, target.z],
          [target.x, target.y + (h.bodyBottom + h.bodyTop) * .5, target.z],
          [target.x, target.y + h.bodyBottom + .1, target.z],
        ];
        for (const point of points) {
          const delta = point.map((v, i) => v - origin[i]) as Vec3;
          const length = Math.hypot(...delta);
          if (length < 1e-6) continue;
          const dir = delta.map((v) => v / length) as Vec3;
          // The arc is measured to the edge of the body, not only its centre line.
          const reach = w.arc! + Math.atan2(h.bodyRadius, length);
          if (dir.reduce((dot, v, i) => dot + v * aim[i], 0) < Math.cos(Math.min(reach, Math.PI / 2))) continue;
          const hit = rayPlayer(origin, dir, target.x, target.y, target.z, target.crouched);
          if (!hit || hit.t > nearest || hit.t > w.range) continue;
          if (raycastMap(this.map, origin, dir, hit.t + .001) <= hit.t + .001) continue;
          // Shields stop bullets, not blades: a swing reaches the player behind one.
          if (hit.t < nearest) {
            nearest = hit.t; victim = id; shield = null;
            end = origin.map((v, i) => v + dir[i] * hit.t) as Vec3;
          }
        }
      }
      // With nobody in reach, a directly aimed shield can still be struck (and broken).
      if (!victim) for (const sh of this.shields) {
        if (sh.hp <= 0) continue;
        const t = rayShield(origin, aim, sh.x, sh.y, sh.z, sh.yaw);
        if (t < nearest && raycastMap(this.map, origin, aim, t + .001) > t + .001) {
          nearest = t; victim = null; shield = sh;
          end = origin.map((v, i) => v + aim[i] * t) as Vec3;
        }
      }
      if (victim || shield) break; // the most recent heading that connects wins
    }
    // The swing is shown once at impact; a later contact inside the active window only adds the hit.
    if (!attack.struck) this.heroes.melee(p,w.range,w.arc!,w.damage);
    if (!attack.struck) this.events.push({ t: 'meleeStrike', id: p.id, w: attack.weapon, from: origin.map(quant) as Vec3, to: end.map(quant) as Vec3 });
    attack.struck = true;
    if (this.phase === 'ended') return !!(victim || shield);
    const human = !slot.info.bot;
    if (shield) {
      if (human) this.stats.swingHit(p.id, attack.weapon, 'shield');
      this.damageShield(shield, w.damage);
      return true;
    }
    if (victim) {
      if (human) this.stats.swingHit(p.id, attack.weapon, 'player');
      this.damage(slot, victim, this.spawnProtected(victim)?0:this.heroes.absorb(this.player(victim)!,w.damage,origin,undefined,p.id), false,
        { w: attack.weapon, cause: 'melee', shooterLife: p.lifeId, impact: end.map(quant) as Vec3 }, nearest);
      return true;
    }
    return false;
  }

  private foesOf(p: PlayerState): PlayerState[] {
    const out: PlayerState[] = [];
    for (const other of this.slots.values()) if (other.state.alive && other.state.team !== p.team) out.push(other.state);
    return out;
  }

  /** G02 (2026-11 map report): spawn immunity ends the moment its owner attacks — a shot that
   *  actually leaves the barrel, an accepted melee windup, or a frag leaving the hand. Moving,
   *  reloading, dry trigger pulls, shields and smoke keep it. */
  private endProtection(slot: Slot): void {
    if (slot.spawnProtectedUntilTick > this.tick) slot.spawnProtectedUntilTick = this.tick;
  }

  spawnProtected(id: string): boolean {
    const slot = this.slots.get(id);
    return !!slot?.state.alive && this.tick < slot.spawnProtectedUntilTick;
  }

  damageShield(shield: Shield, dmg: number): void {
    // The same authoritative clock protects both the player and their deployed shield.
    if (shield.hp <= 0) return;
    shield.hp -= dmg;
    if (shield.hp <= 0) this.events.push({ t: 'shieldBreak', sid: shield.id });
  }

  private damage(from: Pick<Slot, 'kills'> & { state: { id: string; team: Team } }, victimId: string, dmg: number, head: boolean, source: DamageSource, dist: number | null = null): void {
    // Warmup/countdown shots may be visible, but cannot pre-populate the next round's score.
    if (this.phase !== 'live') return;
    const v = this.slots.get(victimId);
    if (!v || !v.state.alive || dmg <= 0 || this.spawnProtected(victimId)) return;
    const weapon = source.w;
    if (WEAPONS[weapon]?.kind === 'gun' && WEAPONS[v.state.weapon]?.kind === 'melee') dmg = Math.max(1, Math.round(dmg * MELEE_MOVE.gunDamageTaken));
    if (WEAPONS[weapon]?.kind === 'gun' && this.heroes.protectedByBanner(v.state)) dmg = Math.max(1, Math.round(dmg * HERO_COMBAT.prayer.resist));
    if (v.state.exposedUntil > this.tick) dmg = Math.round(dmg * HERO_COMBAT.edict.vulnerable);
    this.heroes.damaged(v.state);
    const applied = Math.min(v.state.hp, dmg);
    v.state.hp = Math.max(0, v.state.hp - dmg);
    this.stats.damage(from.state.id, victimId, weapon, applied, head, v.state.hp <= 0, this.tick, dist);
    const receipt = { ...source, eventTick: this.tick, victimLife: v.state.lifeId };
    this.events.push({ t: 'hit', shooter: from.state.id, victim: victimId, dmg, head, ...receipt, eventId: this.nextEventId++ });
    if (v.state.hp > 0) return;
    if (v.info.bot && source.cause === 'gun' && WEAPONS[weapon]?.id === 'longnight') {
      v.lastSniperLoss = { life: v.state.lifeId, tick: this.tick, at: [v.state.x, v.state.y, v.state.z] };
    }
    v.state.alive = false;
    this.heroes.clearLife(victimId);
    v.state.dashT = 0; v.state.dashQueue.length = 0; v.state.meleeWindup = 0; v.melee = null;
    v.respawn = this.practice?.homes.has(victimId) ? this.practice.respawnTicks : RESPAWN_TICKS;
    v.deaths++;
    from.kills++;
    if (this.phase === 'live') this.score[from.state.team]++;
    this.events.push({ t: 'kill', killer: from.state.id, victim: victimId, head, ...receipt, eventId: this.nextEventId++ });
  }

  /** Flight, fuses, frag blasts and smoke clouds; all on the authoritative tick. */
  private stepGrenades(): void {
    const live: Grenade[] = [];
    for (const g of this.grenades) {
      const { loud, landed } = stepGrenade(this.map, g);
      if (loud) this.events.push({ t: 'bounce', gid: g.id, at: [g.x, g.y, g.z] });
      if (g.kind === 'smoke' && landed) {
        this.smokes.push(settleSmoke(this.map, { id: g.id, owner: g.owner, x: g.x, y: quant(g.y - GRENADE.radius), z: g.z, life: SMOKE.life }));
        this.events.push({ t: 'smoke', sid: g.id, owner: g.owner, at: [g.x, g.y, g.z] });
        continue;
      }
      if (g.kind === 'frag') {
        g.fuse = Math.max(0, g.fuse - 1);
        if (g.fuse === 0 && landed) { this.blast(g); continue; }
      }
      if (g.y < this.map.data.bounds.min[1] - 2) continue;
      live.push(g);
    }
    this.grenades = live;
    for (const s of this.smokes) { s.life--; if(s.delay && s.delay>0)s.delay--; if (s.hole && --s.hole.life <= 0) delete s.hole; }
    this.smokes = this.smokes.filter((s) => s.life > 0);
  }

  /** A frag kills every enemy it reaches within its radius, spares teammates and spawn-protected
   *  players, and the thrower takes a non-lethal share. G03 (2026-11 map report): solid walls and
   *  floors shelter — a body is reached only through open air (doorways, windows, open edges),
   *  tested at several points on the body so a corner or a raised arm still counts. Deployed
   *  shields still do not shelter. */
  private blast(g: Grenade): void {
    const at: Vec3 = [g.x, g.y + .15, g.z];
    this.events.push({ t: 'blast', gid: g.id, owner: g.owner, at: [g.x, g.y, g.z] });
    // The blast throws open any cloud it goes off in or beside (CS2-style), for a few seconds.
    for (const s of this.smokes) if (!s.box && Math.hypot(s.x - at[0], s.z - at[2]) < SMOKE.radius * SMOKE.stretch + SMOKE.hole.radius * .5 && Math.abs(s.y - at[1]) < SMOKE.height)
      s.hole = { x: quant(at[0]), y: quant(at[1] + 1), z: quant(at[2]), life: SMOKE.hole.life };
    if (this.phase !== 'live') return;
    // A thrower who already left still owns the blast: it kills, credited to their team.
    const owner = this.slots.get(g.owner) ?? { state: { id: g.owner, team: g.team }, kills: 0 };
    const source: DamageSource = { w: FRAG_KILL, cause: 'frag', shooterLife: g.ownerLife, gid: g.id };
    for (const [id, s] of this.slots) {
      const p = s.state;
      if (!p.alive || (p.team === g.team && id !== g.owner)) continue;
      const h = playerHitbox(p.crouched);
      let best = Infinity;
      const hx = p.x - at[0], hz = p.z - at[2], hl = Math.hypot(hx, hz) || 1;
      const sideX = -hz / hl * h.bodyRadius * .9, sideZ = hx / hl * h.bodyRadius * .9;
      const mid = (h.bodyBottom + h.bodyTop) / 2;
      const samples: Vec3[] = [
        [p.x, p.y + h.bodyBottom + .1, p.z], [p.x, p.y + mid, p.z], [p.x, p.y + h.headY, p.z],
        [p.x + sideX, p.y + mid, p.z + sideZ], [p.x - sideX, p.y + mid, p.z - sideZ],
      ];
      for (const point of samples) {
        const d: Vec3 = [point[0] - at[0], point[1] - at[1], point[2] - at[2]], len = Math.hypot(...d);
        if (len > FRAG.radius + h.bodyRadius) continue;
        if (len > 1e-6 && raycastMap(this.map, at, [d[0] / len, d[1] / len, d[2] / len], len) !== Infinity) continue; // a wall or floor is in the way
        best = Math.min(best, Math.max(0, len - h.bodyRadius));
      }
      if (!fragReaches(best)) continue;
      if (!this.spawnProtected(id)) {
        // The blast throws people away from it and off their feet, harder the closer they were.
        const k = 1 - .6 * best / FRAG.radius, dx = p.x - at[0], dz = p.z - at[2], len = Math.hypot(dx, dz) || 1;
        p.vx = quant(p.vx + (len > .05 ? dx / len : 1) * FRAG.knockback * k); p.vz = quant(p.vz + (len > .05 ? dz / len : 0) * FRAG.knockback * k);
        p.vy = quant(Math.max(p.vy, FRAG.lift * k)); p.grounded = false; p.dashT = 0; p.dashQueue.length = 0;
      }
      if (id === g.owner) {
        if (this.spawnProtected(id)) continue;
        const self = Math.min(p.hp - 1, FRAG.selfDamage);
        if (self > 0) {
          this.heroes.damaged(p); p.hp -= self;
          this.events.push({ t: 'hit', shooter: id, victim: id, dmg: self, head: false, ...source,
            victimLife: p.lifeId, eventTick: this.tick, eventId: this.nextEventId++ });
        }
      } else this.damage(owner, id, p.hp, false, source); // reached = dead
    }
    this.heroes.blast(at,FRAG.radius);
    // Enemy shields caught in the radius are blown apart too.
    for (const sh of this.shields) if (sh.hp > 0 && Math.hypot(sh.x - at[0], sh.y + SHIELD.height / 2 - at[1], sh.z - at[2]) <= FRAG.radius) this.damageShield(sh, SHIELD.hp);
  }

  private record(): void {
    const frame = new Map<string, HistoricalPose>();
    for (const [id, s] of this.slots) frame.set(id, [s.state.x, s.state.y, s.state.z, s.state.alive, s.state.crouched, s.state.lifeId, s.state.yaw, s.state.pitch, s.state.ability.phase==='guard', s.state.ability.castSeq]);
    this.history[this.tick % HISTORY] = frame;
  }

  /** All three hosts publish the same fixed-step stream. Full snapshots retain every receipt. */
  stepSnapshot(onDamage?: (events: ImmediateDamage[]) => void, afterStep?: (events: readonly NetEvent[]) => void): Snapshot | null {
    this.step();
    afterStep?.(this.events);
    if (this.tick % SNAPSHOT_EVERY === 0) return this.snapshot();
    if (onDamage && this.events.length) {
      const receipts = this.events.filter((e): e is ImmediateDamage =>
        (e.t === 'hit' || e.t === 'kill') && e.eventId !== undefined && e.eventTick === this.tick);
      if (receipts.length) onDamage(receipts);
    }
    return null;
  }

  /** Full snapshot; drains pending events. */
  snapshot(): Snapshot {
    const players: PlayerSnap[] = [];
    for (const s of this.slots.values()) {
      players.push({
        ...clonePlayer(s.state), name: s.info.name, skins: s.info.skins, bot: s.info.bot,
        kills: s.kills, deaths: s.deaths, respawn: s.respawn, spawnProtectedUntilTick: s.spawnProtectedUntilTick,
      });
    }
    const events = this.events;
    this.events = [];
    return {
      rulesVersion: RULES_VERSION, throwReceipts: true, inputEdges: true, tick: this.tick, layout: this.layout, phase: this.phase, phaseT: this.phaseT,
      score: { ...this.score }, players, shields: this.shields.map((s) => ({ ...s })),
      entities: this.heroes.entities.map(e=>({...e})), marks: this.heroes.marks.map(e=>({...e})),
      grenades: this.grenades.map((g) => ({ ...g })), smokes: this.smokes.map((s) => ({ ...s })), events,
    };
  }
}

function statsPlayer(s: Slot): StatsPlayer {
  return { id: s.state.id, team: s.info.team, char: s.state.char, loadout: s.state.loadout, utility: s.info.utility ?? 'frag', bot: s.info.bot };
}

const num = (v: unknown, lo: number, hi: number): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : null;

/** Never trust client inputs: clamp every field. */
export function sanitize(raw: unknown): Input | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const seq = num(r.seq, 0, 2 ** 31);
  const yaw = num(r.yaw, -1e4, 1e4), pitch = num(r.pitch, -1.5, 1.5);
  if (seq === null || yaw === null || pitch === null) return null;
  const buttons = ((num(r.buttons, 0, 2 ** 31 - 1) ?? 0) | 0) & 255;
  const edgeBits = r.pressed;
  const pressed = typeof edgeBits === 'number' && Number.isInteger(edgeBits) && edgeBits >= 0 && edgeBits <= 255
    ? edgeBits & PRESS_BUTTONS & buttons : 0;
  let pressAim: PressAim | undefined;
  if (pressed && r.pressAim && typeof r.pressAim === 'object') {
    for (const bit of AIMED_BUTTONS) {
      if (!(pressed & bit)) continue;
      const pair = (r.pressAim as Record<number, Partial<Input> | null>)[bit];
      const clickYaw = num(pair?.yaw, -1e4, 1e4), clickPitch = num(pair?.pitch, -1.45, 1.45);
      if (clickYaw !== null && clickPitch !== null) (pressAim ??= {})[bit] = { yaw: clickYaw, pitch: clickPitch };
    }
  }
  return {
    seq: Math.floor(seq),
    mx: Math.round(num(r.mx, -1, 1) ?? 0),
    mz: Math.round(num(r.mz, -1, 1) ?? 0),
    yaw, pitch,
    buttons,
    ...(pressed ? { pressed } : {}),
    ...(pressAim ? { pressAim } : {}),
    weapon: typeof r.weapon === 'number' && Number.isInteger(r.weapon) && r.weapon >= 0 && r.weapon < 3 ? r.weapon : -1,
    view: num(r.view, 0, 2 ** 31) ?? 0,
  };
}
