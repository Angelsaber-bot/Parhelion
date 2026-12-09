import { CONTENT_MANIFEST, assertContentManifest } from './manifest.ts';
// Transport-agnostic Arena room: seating, bots, inputs, stepping. The local Colyseus room
// (server/ArenaRoom.ts) and the public Cloudflare Durable Object (worker/index.ts) both wrap it,
// so online rules are identical wherever the server runs.

import { getMap, mapIdOf } from './maps/arenaMap.ts';
import { learnedOpponent } from './ai/learnedOpponent.ts';
import type { NeuralPolicyModel } from './ai/neuralPolicy.ts';
import {
  CHARACTERS,
  randomBotHero,
  abilityFor,
  heroIndex,
  TEAM_CAPACITY,
  botLoadout,
  botUtility,
  validateLoadout,
  validateUtility,
  isLoadout, WEAPONS, UTILITY_IDS, PLAYABLE_HERO_INDICES,
  type Team,
  type TeamLayout
} from './content.ts';
import { Match, type ImmediateDamage, type Snapshot } from './match.ts';
import {
  LAYOUTS,
  MAX_INPUTS_PER_MESSAGE,
  RULES_VERSION,
  assertRulesVersion,
  type JoinOptions,
  type RoomActionResult,
  type RoomFeedback,
  type ServerMessages
} from './protocol.ts';
import type { StatsSource } from './combat/weaponStats.ts';

let botSeed = 1;

export class RoomCore {
  private readonly feedbackPeers = new Map<string, number>();
  readonly damageSubscribers = new Set<string>();
  readonly match: Match;
  readonly layout: TeamLayout;
  readonly mapId: string;
  readonly fillBots: boolean;
  readonly capacity: number;
  private lobbyOpen = false;
  private lobbyTick = 0;
  private readonly ready = new Set<string>();
  private readonly positions = new Map<string, number>();
  private hostId = '';

  /** `statsSource` turns on human-only weapon telemetry for the room's matches. */
  constructor(options: Partial<JoinOptions>, statsSource?: StatsSource, private readonly neural?: NeuralPolicyModel) {
    this.layout = LAYOUTS.includes(options.layout as TeamLayout) ? options.layout as TeamLayout : '1v1';
    this.mapId = mapIdOf(options.map);
    this.match = new Match(getMap(this.mapId), this.layout);
    this.fillBots = !!options.bots;
    this.lobbyOpen = options.lobby === true;
    const cap = TEAM_CAPACITY[this.layout];
    this.capacity = cap.A + cap.B;
    if (statsSource) this.match.stats.meta = { source: statsSource, botSkill: this.fillBots ? 'normal' : 'none' };
    if (this.fillBots) this.topUpBots();
  }

  /** Seat a human; throws 'Room is full' when every seat holds a human. */
  join(id: string, options: Partial<JoinOptions>): ServerMessages['welcome'] {
    assertRulesVersion(options.rulesVersion); assertContentManifest(options.contentManifest);
    const loadout = validateLoadout(options.loadout), utility = validateUtility(options.utility);
    const char = heroIndex(options.heroId, options.char ?? 2);
    const m = this.match;
    if (m.slots.has(id)) throw new Error('Player already seated');
    let team: Team | null = !this.lobbyOpen && (options.team === 'A' || options.team === 'B') ? options.team : null;
    // Decide and validate the complete seat change before touching a running match.
    if (!team || (!m.hasRoom(team) && !m.botOn(team))) {
      // Bots yield their seats. Balance the humans, including when both teams already have bots.
      const free = { ...TEAM_CAPACITY[this.layout] };
      const heroTaken = { A: false, B: false };
      for (const slot of m.slots.values()) {
        if (slot.info.bot) continue;
        free[slot.info.team]--;
        if (this.layout === '2v2' && slot.state.char === char) heroTaken[slot.info.team] = true;
      }
      if (!free.A && !free.B) throw new Error('Room is full');
      const preferred = free.A === free.B ? (this.lobbyOpen && Math.random() < .5 ? 'B' : 'A') : free.A > free.B ? 'A' : 'B';
      const other = preferred === 'A' ? 'B' : 'A';
      team = heroTaken[preferred] && free[other] > 0 && !heroTaken[other] ? other : preferred;
    }
    if (!team) throw new Error('Room is full');
    const duplicate = this.layout === '2v2' ? [...m.slots.values()].find(s => s.info.team === team &&
      s.state.char === char) : undefined;
    if (duplicate && !duplicate.info.bot) throw new Error('同队已有此角色，请选择另一名 / Hero already selected by teammate');
    const evict = m.hasRoom(team) ? null : duplicate?.state.id ?? m.botOn(team);
    if (!m.hasRoom(team) && !evict) throw new Error('Room is full');
    if (evict) { m.removePlayer(evict); this.positions.delete(evict); }
    if (duplicate && duplicate.state.id !== evict) {
      const free = randomBotHero([...[...m.slots.values()].filter(s => s !== duplicate).map(s => ({ team: s.info.team, char: s.state.char })),
      { team, char }],
        team);
      m.heroes.clearLife(duplicate.state.id); duplicate.state.lifeId++;
      duplicate.state.char = duplicate.info.char = free; duplicate.info.heroId = CHARACTERS[free].id;
      duplicate.state.ability.readyAt = m.tick + abilityFor(free).cooldown;
    }
    m.addPlayer(id, {
      name: String(options.name ?? 'Player').slice(0, 16) || 'Player',
      team,
      char, heroId: CHARACTERS[char].id,
      skins: Array.isArray(options.skins) ? options.skins.map(Number) : [],
      bot: false, loadout, utility,
    });
    if (!this.hostId) this.hostId = id;
    this.assignPosition(id, team);
    if (this.lobbyOpen && options.lobby !== true) this.ready.add(id);
    if (options.fastFeedback === true) this.feedbackPeers.set(id, -1);
    if (options.immediateDamage === true) this.damageSubscribers.add(id);
    return {
      id, tick: m.tick, map: this.mapId, ...(this.lobbyOpen ? { roomLobby: true as const } : {}), rulesVersion: RULES_VERSION, contentManifest: CONTENT_MANIFEST,
      ...(this.feedbackPeers.has(id) ? { fastFeedback: true, inputQueueDepth: true } : {}),
      ...(this.damageSubscribers.has(id) ? { immediateDamage: true } : {})
    };
  }

  leave(id: string) {
    this.damageSubscribers.delete(id);
    this.feedbackPeers.delete(id);
    // The last human leaving closes the round's telemetry before a bot takes the seat.
    const m = this.match, slot = m.slots.get(id);
    if (slot && !slot.info.bot && ![...m.slots.values()].some((s) => s !== slot && !s.info.bot)) m.flushStats();
    m.removePlayer(id);
    this.ready.delete(id); this.positions.delete(id);
    if (this.hostId === id) this.hostId = [...m.slots.values()].find(s => !s.info.bot)?.state.id ?? '';
    if (this.fillBots) this.topUpBots();
  }

  input(id: string, inputs: unknown) {
    if (!this.lobbyOpen && Array.isArray(inputs)) this.match.queueInputs(id, inputs.slice(0, MAX_INPUTS_PER_MESSAGE));
  }

  private assignPosition(id: string, team: 'A' | 'B') {
    const cap = TEAM_CAPACITY[this.layout], start = team === 'A' ? 0 : cap.A;
    const used = new Set(this.positions.values());
    for (let n = start; n < start + cap[team]; n++) if (!used.has(n)) { this.positions.set(id, n); break; }
  }

  /** Only the authenticated sender can edit their own preparation. Gameplay never accepts these edits. */
  roomAction(id: string, raw: unknown): RoomActionResult {
    const m = this.match, slot = m.slots.get(id);
    const fail = (message: string): RoomActionResult => ({ ok: false, message });
    if (!slot || slot.info.bot || !this.lobbyOpen) return fail('房间已锁定 / The room is locked.');
    if (!raw || typeof raw !== 'object') return fail('无效操作 / Invalid room action.');
    const action = raw as Record<string, unknown>;
    if (action.kind === 'ready' && typeof action.ready === 'boolean') {
      if (action.ready) this.ready.add(id); else this.ready.delete(id);
    } else if (action.kind === 'start') {
      if (id !== this.hostId) return fail('仅房主可开始 / Only the host can start.');
      const humans = [...m.slots.values()].filter(s => !s.info.bot);
      if (!m.teamCount('A') || !m.teamCount('B') || humans.some(s => !this.ready.has(s.state.id)))
        return fail('等待双方就绪 / Both teams must be present and every player ready.');
      this.lobbyOpen = false;
    } else if (action.kind === 'slot') {
      const n = action.slot;
      if (this.capacity < 3 || !Number.isInteger(n) || Number(n) < 0 || Number(n) >= this.capacity || [...this.positions.values()].includes(Number(n)))
        return fail('此位置不可用 / That slot is unavailable.');
      const team = Number(n) < TEAM_CAPACITY[this.layout].A ? 'A' : 'B';
      if (team !== slot.info.team && (!m.hasRoom(team) || (this.layout === '2v2' && [...m.slots.values()].some(s => s.info.team === team && s.state.char === slot.state.char))))
        return fail('队伍已满或从者重复 / Team is full or already has this hero.');
      slot.info.team = slot.state.team = team; this.positions.set(id, Number(n));
      m.respawnNow(id); this.ready.delete(id);
    } else if (action.kind === 'loadout') {
      const char = Number(action.char);
      if (!(PLAYABLE_HERO_INDICES as readonly number[]).includes(char) || !isLoadout(action.loadout) ||
          !(UTILITY_IDS as readonly unknown[]).includes(action.utility) || !Array.isArray(action.skins) ||
          action.skins.length !== WEAPONS.length || action.skins.some((s, i) => !Number.isInteger(s) || s < 0 || s >= WEAPONS[i].skins.length))
        return fail('无效配装 / Invalid loadout.');
      if (this.layout === '2v2' && [...m.slots.values()].some(s => s !== slot && s.info.team === slot.info.team && s.state.char === char))
        return fail('同队已有此从者 / A teammate already selected this hero.');
      const loadout = validateLoadout(action.loadout), utility = validateUtility(action.utility);
      slot.state.char = slot.info.char = char; slot.info.heroId = CHARACTERS[char].id;
      slot.info.loadout = loadout; slot.state.loadout = [...loadout];
      slot.info.utility = slot.state.utility = utility; slot.info.skins = [...action.skins] as number[];
      m.respawnNow(id); this.ready.delete(id);
    } else return fail('无效操作 / Invalid room action.');
    return { ok: true };
  }

  acceptsPing(id: string, token: unknown): token is number {
    return this.feedbackPeers.has(id) && Number.isSafeInteger(token);
  }

  rematch() { if (!this.lobbyOpen) this.match.rematch(); }

  /** Advance one tick; returns a snapshot on broadcast ticks. */
  step(sendFeedback?: (id: string,
    feedback: RoomFeedback) => void,
    onDamage?: (events: ImmediateDamage[]) => void): Snapshot | null {
    if (this.lobbyOpen) {
      this.match.tick++;
      if (++this.lobbyTick % 3) return null;
      return { ...this.match.snapshot(), roomLobby: { hostId: this.hostId, ready: [...this.ready], slots: Object.fromEntries(this.positions) } };
    }
    const publishDamage = this.damageSubscribers.size ? onDamage : undefined;
    return this.match.stepSnapshot(publishDamage, sendFeedback && this.feedbackPeers.size ? events => {
      const tick = this.match.tick;
      for (const [id, lastSentSeq] of this.feedbackPeers) {
        const slot = this.match.slots.get(id)!;
        const seq = slot.lastAppliedSeq;
        let hits: RoomFeedback['events'];
        // A client that also negotiated richer damage receipts already gets all hits and kills this tick.
        if (!publishDamage || !this.damageSubscribers.has(id)) {
          for (const event of events) {
            if (event.t === 'hit' && event.eventTick === tick && event.shooter === id) (hits ??= []).push(event);
          }
        }
        if (seq !== lastSentSeq || hits) {
          this.feedbackPeers.set(id, seq);
          const feedback: RoomFeedback = { seq, tick };
          if (slot.queue.length) feedback.queuedInputs = slot.queue.length;
          if (hits) feedback.events = hits;
          sendFeedback(id, feedback);
        }
      }
    } : undefined);
  }

  private topUpBots() {
    const m = this.match;
    for (const team of ['A', 'B'] as Team[]) {
      while (m.hasRoom(team)) {
        const n = botSeed++;
        m.addPlayer(`bot-${n}`,
          {
            name: `Bot ${n}`,
            team,
            char: randomBotHero([...m.slots.values()].map(s => ({ team: s.info.team, char: s.state.char })), team),
            skins: [n % 2, n % 2, n % 2],
            loadout: botLoadout(n),
            utility: botUtility(n),
            bot: true
          },
          learnedOpponent(this.neural));
        this.assignPosition(`bot-${n}`, team);
      }
    }
  }
}
