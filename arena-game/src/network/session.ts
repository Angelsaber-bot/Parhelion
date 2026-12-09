import { personalSmoke } from '../player/personalSmoke.ts';
import {CONTENT_MANIFEST,assertContentManifest} from '../../shared/manifest.ts';
// A Session is "the server" from the game's point of view. Online it is a Colyseus room; offline
// it is the same shared Match running in the browser with bots. The game code is identical.

import { Client, ErrorCode, MatchMakeError } from '@colyseus/sdk';
import { getMap, mapIdOf } from '../../shared/maps/arenaMap.ts';
import { learnedOpponent } from '../../shared/ai/learnedOpponent.ts';
import type { ExplorationModel } from '../../shared/ai/exploration.ts';
import type { NeuralPolicyModel } from '../../shared/ai/neuralPolicy.ts';
import { randomBotHero, DT, TEAM_CAPACITY, randomBotLoadout, randomBotUtility, type Team } from '../../shared/content.ts';
import type { ArenaMap } from '../../shared/physics/map.ts';
import { Match, type ImmediateDamage, type Snapshot } from '../../shared/match.ts';
import { applyPracticeLoadout, fieldPracticePosts, getRangeMap, resetDummies, setupRange, RANGE_MAP_ID } from '../../shared/maps/trainingRange.ts';
import type { Loadout, UtilityId } from '../../shared/content.ts';
import { isWorkerUrl, normalizeRoomCode, MAX_INPUTS_PER_MESSAGE, PRIVATE_ROOM_NAME, ROOM_NAME, ROOM_NO_SEAT, RULES_VERSION, assertRulesVersion, type JoinOptions, type RoomFeedback, type RoomAction, type RoomActionResult, type ServerMessages } from '../../shared/protocol.ts';
import type { Input } from '../../shared/sim.ts';
import type { MatchRecord } from '../../shared/combat/weaponStats.ts';

export interface Session {
  readonly id: string;
  readonly online: boolean;
  readonly transport?: 'peer-host' | 'peer' | 'peer-relay';
  readonly map: ArenaMap;
  /** The room's map id when the server chose it (a private room keeps its first player's map). */
  readonly mapId?: string;
  /** Private room code, shown in the HUD so friends can join. */
  readonly roomCode?: string;
  /** Digits friends can enter to join this live P2P room. */
  readonly peerRoomCode?: string;
  /** Terminal peer failure, including one received before the game attaches its listener. */
  readonly closeReason?: string;
  /** An empty queue is omitted from receipts. Older rooms may send receipts without measuring depth. */
  readonly hasInputQueueDepth?: boolean;
  roomAction?: (action: RoomAction) => void;
  onRoomActionResult?: (result: RoomActionResult) => void;
  send(inputs: Input[]): void;
  onSnapshot: (s: Snapshot) => void;
  onDamage?: (events: ImmediateDamage[]) => void;
  onRoomRtt?: (ms: number) => void;
  onFeedback?: (feedback: RoomFeedback) => void;
  onClose: (reason: string) => void;
  close(): void;
  /** Ask for the next match after the results screen. */
  rematch(): void;
  /** Freeze the whole match (offline only; an online server keeps running). */
  setPaused(paused: boolean): void;
  /** Offline only: the in-browser authoritative match (debug/testing). */
  match?: Match;
  /** Training range only: live loadout swaps and a dummy reset. */
  practice?: PracticeControls;
  /** Offline only: a finished (or quit) round's human weapon telemetry. */
  onStats?: (record: MatchRecord) => void;
}
export interface PracticeControls {
  apply(choice: { loadout: Loadout; utility: UtilityId; skins: number[] }): boolean;
  resetDummies(): void;
}

export function sendInputBatches(inputs: Input[], send: (batch: Input[]) => void) {
  if (!inputs.length) return;
  if (inputs.length <= MAX_INPUTS_PER_MESSAGE) { send(inputs); return; }
  for (let start = 0; start < inputs.length; start += MAX_INPUTS_PER_MESSAGE) {
    send(inputs.slice(start, start + MAX_INPUTS_PER_MESSAGE));
  }
}

/** Echoes travel over the live match socket, independently of input and snapshot cadence. */
export function startRoomRtt(send: (token: number) => void, sample: (ms: number) => void) {
  let token = 0, sentAt: number | undefined;
  const interval = setInterval(() => {
    token = (token + 1) & 0x7fffffff;
    sentAt = performance.now();
    send(token);
  }, 1000);
  return {
    pong(value: unknown) {
      if (value !== token || sentAt === undefined) return;
      const elapsed = performance.now() - sentAt;
      sentAt = undefined;
      sample(elapsed);
    },
    stop() { clearInterval(interval); sentAt = undefined; },
  };
}

export async function joinOnline(url: string, opts: JoinOptions, signal?: AbortSignal): Promise<Session> {
  signal?.throwIfAborted();
  // An absent false filter matches rooms of either bot policy; always send a boolean.
  opts = { ...opts, rulesVersion: RULES_VERSION, contentManifest:CONTENT_MANIFEST, immediateDamage: true, fastFeedback: true, bots: opts.bots === true };
  if (opts.room !== undefined) {
    const code = normalizeRoomCode(opts.room);
    if (!code) throw new Error('房间号应为 5 位字母或数字（不含 O、0、I、1）');
    opts.room = code;
  }
  if (isWorkerUrl(url)) return joinWorker(url, opts, signal);
  const client = new Client(url);
  if (signal) client.http.options.signal = signal;
  const matchmake = () => {
    if (opts.room && opts.roomIntent === 'join') return client.join(PRIVATE_ROOM_NAME, opts).catch(error => {
      if (error instanceof MatchMakeError && error.code === ErrorCode.MATCHMAKE_INVALID_CRITERIA) throw new Error(ROOM_NO_SEAT);
      throw error;
    });
    if (opts.room && opts.roomIntent === 'create') return client.create(PRIVATE_ROOM_NAME, opts);
    return client.joinOrCreate(opts.room ? PRIVATE_ROOM_NAME : ROOM_NAME, opts);
  };
  const room = await matchmake();
  // ArenaRoom removes disconnected players and has no allowReconnection path.
  // Do not let the SDK silently retry a session that the server cannot restore.
  room.reconnection.enabled = false;
  let closed = false, closeReason: string | undefined;
  let roomRtt: ReturnType<typeof startRoomRtt> | undefined;
  const closeRoom = () => {
    if (closed) return;
    closed = true; roomRtt?.stop(); room.reconnection.enabled = false;
    try { void room.leave().catch(() => {}); } catch { /* terminal local ownership */ }
  };
  const s: Session = {
    id: room.sessionId,
    online: true,
    map: getMap(opts.map),
    mapId: mapIdOf(opts.map),
    roomCode: opts.room,
    get closeReason() { return closeReason; },
    send: (inputs) => { if (!closed) sendInputBatches(inputs, batch => room.send('input', batch)); },
    onSnapshot: () => {},
    onClose: () => {},
    close: closeRoom,
    rematch: () => { if (!closed) room.send('rematch', true); },
    setPaused: () => {},
  };
  room.onMessage('roomActionResult', (result: RoomActionResult) => { if (!closed) s.onRoomActionResult?.(result); });
  room.onMessage('damage', (events: ImmediateDamage[]) => { if (!closed) s.onDamage?.(events); });
  room.onMessage('pong', token => roomRtt?.pong(token));
  room.onMessage('feedback', (feedback: RoomFeedback) => { if (!closed && roomRtt) s.onFeedback?.(feedback); });
  room.onMessage('snap', (snap: Snapshot) => {
    if (closed) return;
    try { assertRulesVersion(snap.rulesVersion); }
    catch (error) { closeReason = (error as Error).message; closeRoom(); s.onClose(closeReason); return; }
    s.onSnapshot(snap);
  });
  room.onLeave((code: number) => {
    if (closed) return;
    closed = true; roomRtt?.stop(); closeReason = `disconnected (${code})`; s.onClose(closeReason);
  });
  // Old servers accept unknown join fields but advertise no current rules version: fail before starting prediction.
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => { clearTimeout(timeout); signal?.removeEventListener('abort', abort); };
    const abort = () => { cleanup(); closeRoom(); reject(signal!.reason); };
    const timeout = setTimeout(() => { cleanup(); closeRoom(); reject(new Error('服务器版本握手超时，请更新客户端与服务器到同一版本。')); }, 5000);
    if (signal?.aborted) { abort(); return; }
    signal?.addEventListener('abort', abort, { once: true });
    room.onMessage('welcome', (welcome: ServerMessages['welcome']) => {
      if (closed) return;
      cleanup();
      // A private room plays its first player's map, whatever this player had selected.
      if (typeof welcome.map === 'string') Object.assign(s, { map: getMap(welcome.map), mapId: mapIdOf(welcome.map) });
      try {
        assertRulesVersion(welcome.rulesVersion);
        assertContentManifest(welcome.contentManifest);
        if (welcome.roomLobby) s.roomAction = action => { if (!closed) room.send('roomAction', action); };
        Object.assign(s, { hasInputQueueDepth: welcome.inputQueueDepth === true });
        if (welcome.fastFeedback === true) roomRtt ??= startRoomRtt(token => room.send('ping', token), ms => s.onRoomRtt?.(ms));
        resolve();
      }
      catch (error) { closeRoom(); reject(error); }
    });
    room.onLeave(() => { cleanup(); reject(new Error('服务器在版本确认前断开连接')); });
  });
  return s;
}

/** Public server: plain-JSON WebSocket to the Cloudflare Durable Object room (worker/index.ts). */
function joinWorker(url: string, opts: JoinOptions, signal?: AbortSignal): Promise<Session> {
  const ws = new WebSocket(`${url.trim().replace(/\/?(\?.*)?$/, '')}?o=${encodeURIComponent(JSON.stringify(opts))}`);
  return new Promise((resolve, reject) => {
    let s: Session | null = null, terminal = false, closeReason: string | undefined;
    let roomRtt: ReturnType<typeof startRoomRtt> | undefined;
    const endSocket = (notify?: string, closeCode?: number) => {
      if (terminal) return;
      terminal = true; closeReason = notify;
      clearTimeout(timeout); roomRtt?.stop();
      signal?.removeEventListener('abort', abort);
      ws.onmessage = null; ws.onerror = null; ws.onclose = null;
      try {
        if (closeCode !== undefined && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) ws.close(closeCode);
      } catch { /* terminal ownership has already ended */ }
      if (notify) s?.onClose(notify);
    };
    const failJoin = (error: unknown, peerClosed = false) => {
      if (s || terminal) return;
      endSocket(undefined, peerClosed ? undefined : 1000);
      reject(error);
    };
    const abort = () => failJoin(signal!.reason);
    const timeout = setTimeout(() => failJoin(new Error('timeout')), 10000);
    signal?.addEventListener('abort', abort, { once: true });
    ws.onmessage = (ev) => {
      if (terminal) return;
      let msg: { t: string; d: unknown };
      try { msg = JSON.parse(ev.data as string); } catch { return; }
      if (msg.t === 'snap') {
        const snap = msg.d as Snapshot;
        try { assertRulesVersion(snap.rulesVersion); }
        catch (error) { if (s) endSocket((error as Error).message, 1000); else failJoin(error); return; }
        s?.onSnapshot(snap);
      }
      else if (msg.t === 'damage' && Array.isArray(msg.d)) s?.onDamage?.(msg.d as ImmediateDamage[]);
      else if (msg.t === 'pong') roomRtt?.pong(msg.d);
      else if (msg.t === 'roomActionResult') s?.onRoomActionResult?.(msg.d as RoomActionResult);
      else if (msg.t === 'feedback' && roomRtt) s?.onFeedback?.(msg.d as RoomFeedback);
      else if (msg.t === 'welcome' && !s) {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', abort);
        const welcome = msg.d as ServerMessages['welcome'];
        try { assertRulesVersion(welcome.rulesVersion); assertContentManifest(welcome.contentManifest); }
        catch (error) { failJoin(error); return; }
        s = {
          id: welcome.id,
          online: true,
          ...(welcome.roomLobby ? { roomAction: (action: RoomAction) => { if (!terminal && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'roomAction', d: action })); } } : {}),
          hasInputQueueDepth: welcome.inputQueueDepth === true,
          // A private room plays its first player's map, whatever this player had selected.
          map: getMap(welcome.map ?? opts.map),
          mapId: mapIdOf(welcome.map ?? opts.map),
          roomCode: opts.room,
          get closeReason() { return closeReason; },
          send: (inputs) => {
            if (terminal || ws.readyState !== WebSocket.OPEN) return;
            sendInputBatches(inputs, batch => ws.send(JSON.stringify({ t: 'input', d: batch })));
          },
          onSnapshot: () => {},
          onClose: () => {},
          close: () => endSocket(undefined, 1000),
          rematch: () => { if (!terminal && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'rematch' })); },
          setPaused: () => {},
        };
        if (welcome.fastFeedback === true) roomRtt = startRoomRtt(token => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'ping', d: token }));
        }, ms => s?.onRoomRtt?.(ms));
        resolve(s);
      } else if (msg.t === 'error' && !s) failJoin(new Error(String(msg.d)));
    };
    ws.onerror = () => { if (!s) failJoin(new Error('无法连接服务器')); };
    ws.onclose = (ev) => {
      if (s) endSocket(`disconnected (${ev.code})`);
      else failJoin(new Error(`连接被关闭 (${ev.code})`), true);
    };
  });
}

/** `rand` picks the bots' kits: every legal loadout, re-rolled for each rematch. */
export function startOffline(opts: JoinOptions, difficulty: 'easy' | 'normal' | 'hard', rand: () => number = Math.random,
  _exploration?: ExplorationModel, neural?: NeuralPolicyModel, usePersonalSmoke = false): Session {
  const match = new Match(getMap(opts.map), opts.layout);
  const team: Team = opts.team === 'B' ? 'B' : 'A';
  const id = 'you';
  match.addPlayer(id, { name: opts.name || 'You', team, char: opts.char, heroId:opts.heroId, skins: opts.skins, loadout: opts.loadout, utility: opts.utility, bot: false });
  const kit = () => ({ loadout: randomBotLoadout(rand), utility: randomBotUtility(rand) });
  let seed = 7;
  for (const t of ['A', 'B'] as Team[]) {
    for (let i = match.teamCount(t); i < TEAM_CAPACITY[opts.layout][t]; i++) {
      const n = seed++, k = kit();
      const bot = learnedOpponent(neural, difficulty === 'easy' ? 'easy' : 'hard');
      match.addPlayer(`bot-${n}`, { name: `Bot ${n - 6}`, team: t, char: randomBotHero([...match.slots.values()].map(s => ({ team: s.info.team, char: s.state.char })), t, rand), skins: [n % 2, n % 2, n % 2], loadout: k.loadout, utility: k.utility, bot: true }, bot);
    }
  }
  if (usePersonalSmoke) match.personalSmoke = () => personalSmoke(match.map.data.mapId);
  match.botKit = kit;
  match.stats.meta = { source: 'offline', botSkill: difficulty, host: typeof location === 'undefined' ? undefined : location.hostname };
  return runLocal(match, id);
}

/** Offline training range: you, the range map and its dummies. */
export function startRange(opts: JoinOptions): Session {
  const field = opts.map && opts.map !== RANGE_MAP_ID ? getMap(opts.map) : null;
  const match = new Match(field ?? getRangeMap(), '1v1');
  setupRange(match, field ? fieldPracticePosts(field) : undefined);
  const id = 'you';
  match.addPlayer(id, { name: opts.name || 'You', team: 'A', char: opts.char, heroId:opts.heroId, skins: opts.skins, loadout: opts.loadout, utility: opts.utility, bot: false });
  const s = runLocal(match, id);
  s.practice = { apply: (choice) => applyPracticeLoadout(match, id, choice), resetDummies: () => resetDummies(match) };
  return s;
}

function runLocal(match: Match, id: string): Session {
  let last = performance.now(), acc = 0, paused = false;
  const s: Session = {
    id,
    online: false,
    map: match.map,
    send: (inputs) => match.queueInputs(id, inputs),
    onSnapshot: () => {},
    onClose: () => {},
    close: () => { clearInterval(timer); match.flushStats(); deliver(); },
    rematch: () => match.rematch(),
    setPaused: (p) => { paused = p; last = performance.now(); acc = 0; },
    match,
  };
  const deliver = () => { for (const r of match.stats.drain()) { try { s.onStats?.(r); } catch { /* telemetry never breaks play */ } } };
  const timer = setInterval(() => {
    if (paused) return;
    const now = performance.now();
    acc = Math.min(acc + (now - last) / 1000, 0.25);
    last = now;
    while (acc >= DT) {
      acc -= DT;
      const snap = match.stepSnapshot(s.onDamage);
      if (snap) s.onSnapshot(snap);
    }
    deliver();
  }, 4);
  return s;
}
