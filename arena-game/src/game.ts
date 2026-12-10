import { rememberPersonalSmoke } from './player/personalSmoke.ts';
import {rayTactical} from '../shared/characters/heroes.ts';
import {predictAbility} from './player/abilityPrediction.ts';
import type { HeroLesson } from './ui/heroLesson.ts';
import { smokeAllowsGlimpse, smokeBlocks } from '../shared/combat/grenade.ts';
import { bilingual } from '../../shared-client/i18n/i18n.ts';
// Client game loop: fixed 60 Hz input ticks with local prediction of the own player, server
// reconciliation (replay unacknowledged inputs), and ~100 ms interpolation of everyone else.

import { DT, WEAPONS } from '../shared/content.ts';
import { hiddenFromView } from './rendering/edictReveal.ts';
import { humanObservation, type CombatContact } from '../shared/combat/humanCombat.ts';
import { explorationScene, visibleSmokeDepths } from '../shared/ai/exploration.ts';
import { rayPlayer, rayShield } from '../shared/combat/hit.ts';
import { tacticalArea, raycastMap, lineOfSight, type ArenaMap, type Vec3 } from '../shared/physics/map.ts';
import { type NetEvent, type PlayerSnap, type Snapshot } from '../shared/match.ts';
import type { RoomFeedback } from '../shared/protocol.ts';
import { SnapshotInterpolation, type RemotePose } from './network/snapshotInterpolation.ts';
import { BackgroundTicker } from './network/backgroundTicker.ts';
import { InputQueuePacer } from './network/inputQueuePacer.ts';
import { BTN, aimDir, applyInput, clonePlayer, playerEye, quantAngle, type Input, type PlayerState, type SimEvent } from '../shared/sim.ts';
import { remoteShotMix, sfx } from './audio/audio.ts';
import { ReloadAudioTimeline } from './weapons/reloadTimeline.ts';
import { reloadProgress } from './weapons/reloadMotion.ts';
import type { Controls } from './input/controls.ts';
import type { Hud } from './ui/hud.ts';
import { Feel } from './player/feel.ts';
import { AimState, aimSensitivity, canAimWeapon, isScopedWeapon } from './player/aim.ts';
import { type ArenaScene } from './rendering/scene.ts';
import { surfaceNormal } from './rendering/weaponFx.ts';
import type { Session } from './network/session.ts';
import {FrameGate} from './rendering/renderScheduling.ts';
import { RangeStats } from './ui/rangeStats.ts';
import { AIM_FOV } from './player/aim.ts';
import type { HumanDemo } from './player/humanDemo.ts';

type LocalShot = Extract<SimEvent, { type: 'fire' }>;
// Covers the held weapon's fast kick and its softer return. Background ticks can outlive both.
const SHOT_PRESENTATION_SECONDS = .12;

export class Game {
  lesson:HeroLesson|null=null;
  private me: PlayerState | null = null;
  private pending: Input[] = [];
  private outbox: Input[] = [];
  private seq = 0;
  private readonly interpolation = new SnapshotInterpolation();
  private readonly reloadAudio = new ReloadAudioTimeline();
  private remotes: RemotePose[] = [];
  private latest: Snapshot | null = null;
  private queuedShot: { event: LocalShot; born: number; lifeId: number } | null = null;
  private acc = 0;
  private last = performance.now();
  private background = new BackgroundTicker((seconds) => { if (this.running && !this.paused) this.advance(Math.min(.25, seconds)); });
  private smooth: Vec3 = [0, 0, 0];
  /** Last collision-resolved step, relative to the current predicted feet so it follows reconciliation. */
  private lastMovement: Vec3 | null = null;
  private readonly reticleMovement = { moving: false };
  private raf = 0;
  private running = true;
  private pausedFrames=new FrameGate(10);
  private roomRttMs: number | null = null;
  private roomRttAt = -Infinity;
  private roomRttRoute?: Session['transport'];
  private readonly inputPacer = new InputQueuePacer();
  private inputConfirmationMs: number | null = null;
  private sentAt = new Map<number, number>();
  private names = new Map<string, PlayerSnap>();
  private readonly presentedDamage = new Set<number>();
  private readonly smokeInputs = new Map<number, Extract<SimEvent, { type: 'throw' }>>();
  private readonly acceptedSmoke = new Map<number, Extract<SimEvent, { type: 'throw' }>>();
  private readonly predictedThrows = new Map<number, number>(); // input sequence → originating life
  private lastThrowGid = 0;
  private readonly map: ArenaMap;
  private feel = new Feel();
  private aim = new AimState();
  /** Frozen: no input, no simulation (offline), no animation, effects or render clock. */
  paused = false;
  /** Results screen is up (match ended, waiting for 再来一局 / 返回大厅). */
  ended = false;
  onEnded: (title: string) => void = () => {};
  onRestart: () => void = () => {};
  onRoomSnapshot?: (snapshot: Snapshot) => void;
  private streak = 0;
  private lastLook = [0, 0];
  private stepDistance=0;
  private rematchPending = false;

  constructor(
    private session: Session,
    private scene: ArenaScene,
    private controls: Controls,
    private hud: Hud,
    private onExit: (reason: string) => void,
    readonly humanDemo?: HumanDemo,
  ) {
    this.map = session.map;
    this.rangeStats = session.practice ? new RangeStats() : null;
    scene.telemetry?.session(session.mapId ?? session.map.data.mapId, session.practice ? 'range' : session.online ? 'online' : 'offline', scene.graphicsQuality);
    // Hud and ArenaScene are reused after returning to the lobby: clear them before
    // the first snapshot of a new session, not three seconds later at live phase.
    this.controls.clearAll(); this.controls.resultsScoreboard = false; this.controls.weapon = 0;
    this.resetAim(); this.hud.resetRound(); this.scene.clearCombatEffects();
    session.onSnapshot = (s) => this.onSnapshot(s);
    session.onDamage = events => {
      if (!this.running || this.latest?.phase !== 'live') return;
      for (const event of events) {
        // A late duplicate or a life first introduced in the upcoming snapshot needs no early UI.
        if (event.eventTick <= this.latest.tick) continue;
        const shooter = this.names.get(event.t === 'kill' ? event.killer : event.shooter);
        const victim = this.names.get(event.victim);
        if (!shooter || !victim || (event.victimLife !== undefined && victim.lifeId !== event.victimLife)) continue;
        if (event.t === 'kill' && event.victimLife !== undefined) {
          this.interpolation.confirmDeath(event.victim, event.victimLife, event.eventTick);
          if (this.me?.id === event.victim && this.me.lifeId === event.victimLife) {
            this.controls.clearGestureInput();
            this.me.alive = false;
            this.me.hp = 0;
          }
        }
        this.onEvent(event);
      }
    };
    if (session.online) {
      session.onFeedback = (feedback) => this.onFeedback(feedback);
      session.onRoomRtt = (ms) => {
        if (!this.running || !Number.isFinite(ms) || ms < 0) return;
        this.roomRttMs = ms;
        this.roomRttAt = performance.now();
        this.roomRttRoute = session.transport;
      };
    }
    session.onClose = (r) => this.stop(r);
    this.raf = requestAnimationFrame((t) => this.frame(t));
    // Online only: a background window keeps sending its moves instead of freezing its player.
    if (session.online) this.background.start();
  }

  stop(reason = '') {
    this.lesson?.dispose();this.lesson=null;
    if (!this.running) return;
    this.running = false;
    this.reloadAudio.reset();
    this.humanDemo?.flush();
    cancelAnimationFrame(this.raf);
    this.background.stop();
    this.resetAim();
    this.scene.viewmodel.clear();
    this.scene.clearCombatEffects();
    this.scene.pruneAvatars(new Set());
    this.session.close();
    this.onExit(reason);
  }

  // ---------- network ----------

  /** Each input contributes once, at the first applied-sequence receipt or state snapshot that covers it. */
  private confirmInputs(applied: number, now: number) {
    let count = 0, totalMs = 0;
    for (const [seq, sampledAt] of this.sentAt) {
      if (seq > applied) break;
      totalMs += now - sampledAt;
      count++;
      this.sentAt.delete(seq);
    }
    if (count) {
      const average = totalMs / count;
      // Give a three-input cumulative receipt three samples' weight, including its oldest input.
      const weight = 1 - Math.pow(.96, count);
      this.inputConfirmationMs = this.inputConfirmationMs === null ? average : this.inputConfirmationMs + (average - this.inputConfirmationMs) * weight;
    }
  }

  private onFeedback(feedback: RoomFeedback) {
    if (!this.running || (this.latest && feedback.tick <= this.latest.tick)) return;
    const now = performance.now();
    this.inputPacer.observe(feedback, now, this.session.hasInputQueueDepth === true);
    this.confirmInputs(feedback.seq, now);
    if (this.latest?.phase !== 'live' || !this.me?.alive || this.ended) return;
    for (const hit of feedback.events ?? []) {
      if (hit.shooter !== this.session.id && hit.victim !== this.session.id) continue;
      if (hit.eventId === undefined || !Number.isSafeInteger(hit.eventId)) continue;
      const victim = this.names.get(hit.victim);
      if (!victim || (hit.victimLife !== undefined && victim.lifeId !== hit.victimLife)) continue;
      this.onEvent(hit);
    }
  }

  private onSnapshot(s: Snapshot) {
    if (!this.running || (this.latest && s.tick <= this.latest.tick)) return;
    const snapshotStart = this.scene.telemetry ? performance.now() : 0;
    const previousPhase = this.latest?.phase;
    if (s.phase === 'live' && previousPhase !== 'live') this.humanDemo?.beginRound();
    if (s.phase === 'ended' && previousPhase !== 'ended') this.humanDemo?.pause();
    const resetRound = (previousPhase === 'ended' && s.phase !== 'ended') || (s.phase === 'live' && previousPhase !== 'live');
    if (resetRound) {
      this.smokeInputs.clear(); this.acceptedSmoke.clear();
      const wasEnded = this.ended;
      this.reloadAudio.reset();
      this.pending = []; this.outbox = []; this.interpolation.resetRound(); this.remotes = []; this.sentAt.clear(); this.inputConfirmationMs = null;
      this.smooth = [0, 0, 0]; this.acc = 0; this.streak = 0;
      this.background.frame(performance.now());
      this.inputPacer.reset();
      this.feel = new Feel(); this.controls.clearAll(); this.controls.resultsScoreboard = false;
      this.controls.weapon = 0; this.resetAim(); this.hud.resetRound(); this.scene.clearCombatEffects();
      this.rematchPending = false; this.ended = false; this.paused = false; this.session.setPaused(false);
      if (wasEnded) this.onRestart();
    }
    const now = performance.now();
    for (const previous of this.latest?.players ?? []) {
      if (!s.players.some(player => player.id === previous.id)) this.reloadAudio.cancel(previous.id);
    }
    this.latest = s;
    this.onRoomSnapshot?.(s);
    this.interpolation.push(s, now);
    for (const p of s.players) this.names.set(p.id, p);

    const mine = s.players.find((p) => p.id === this.session.id);
    if (mine) {
      const before = this.me;
      const next = clonePlayer(mine);
      if (this.interpolation.confirmedDead(mine)) { next.alive = false; next.hp = 0; }
      if (resetRound || before?.lifeId !== next.lifeId) this.reticleMovement.moving = false;
      this.confirmInputs(mine.lastSeq, now);
      this.pending = this.pending.filter((i) => i.seq > mine.lastSeq);
      const foes = this.foes(next);
      for (const i of this.pending) {predictAbility(this.map,next,i,s);applyInput(this.map, next, i, foes, this.reticleMovement);}
      if (!resetRound && before?.alive && next.alive && before.lifeId === next.lifeId
        && Math.hypot(before.x - next.x, before.y - next.y, before.z - next.z) < 2) {
        this.smooth[0] += before.x - next.x;
        this.smooth[1] += before.y - next.y;
        this.smooth[2] += before.z - next.z;
      } else {
        this.smooth = [0, 0, 0];
        this.lastMovement = null;
      }
      if (!this.me) { this.controls.yaw = mine.yaw; this.controls.pitch = 0; }
      if (before && before.lifeId !== mine.lifeId) {
        this.feel = new Feel();
        if (!resetRound) this.scene.viewmodel.resetMotion();
        this.resetAim();
      }
      if (before?.alive && !next.alive) this.controls.clearGestureInput();
      this.me = next;
    }
    for (const e of s.events) this.onEvent(e);
    // This snapshot includes all throw results through lastSeq. Drop rejected predictions
    // only after their matching receipts had the opportunity to suppress the local echo.
    if (mine) for (const seq of this.predictedThrows.keys()) if (seq <= mine.lastSeq) this.predictedThrows.delete(seq);
    // A late join or missed event batch still shows the current authoritative result state.
    if (s.phase === 'ended' && !this.ended) this.onEvent({ t: 'phase', phase: 'ended',
      winner: s.score.A === s.score.B ? 'draw' : s.score.A > s.score.B ? 'A' : 'B' });
    this.scene.telemetry?.snapshot(snapshotStart, s.layout);
  }

  private distance(at: readonly number[]) { const me = this.me; return me ? Math.hypot(at[0] - me.x, at[1] - me.y, at[2] - me.z) : 30; }
  /** Training range readout (null in real matches). */
  rangeStats: RangeStats | null = null;
  private rangeStatsAt = 0;

  private onEvent(e: NetEvent) {
    if ((e.t === 'hit' || e.t === 'kill') && e.eventId !== undefined) {
      if (this.presentedDamage.has(e.eventId)) return;
      this.presentedDamage.add(e.eventId);
      if (this.presentedDamage.size > 256) this.presentedDamage.delete(this.presentedDamage.values().next().value!);
    }
    const myId = this.session.id;
    if (this.scene.telemetry) {
      if (e.t === 'shot' && e.id === myId) this.scene.telemetry.shot({ kind: 'shot', input: e.inputSeq, shot: e.shotId, weapon: e.w, tick: e.eventTick, life: e.shooterLife });
      if ((e.t === 'hit' && e.shooter === myId) || (e.t === 'kill' && e.killer === myId)) {
        this.scene.telemetry.shot({ kind: e.t, shot: e.shotId, event: e.eventId, weapon: e.w, tick: e.eventTick, life: e.shooterLife });
      }
    }
    this.rangeStats?.event(e, myId, performance.now() / 1000);
    this.lesson?.event(e);
    switch (e.t) {
      case 'ability':
        this.scene.heroEvent(e,this.latest?.tick??0,this.latest?.players.find(p=>p.id===e.id)?.yaw??0);
        sfx.ability(e.kind,e.action,e.action==='blocked'&&(e.by===myId||e.id===myId)?0.5:this.distance(e.at));
        // Whoever hit the guard sees how much it swallowed, in blue.
        if(e.action==='blocked'&&e.by===myId&&e.amount)this.scene.damageNumber([e.at[0],e.at[1]+.5,e.at[2]],e.amount,false,false,true);
        break;
      case 'shot': {
        if (e.id === myId) break; // already shown by prediction
        const from = this.scene.muzzleOf(e.id) ?? e.from;
        const shooter=this.names.get(e.id),skinId=WEAPONS[e.w]?.skins[shooter?.skins[e.w]??0]?.id;
        const mix = remoteShotMix(e.from, this.scene.camera);
        // Distant shots keep audio; nearby shotguns show two representative rays for the full pellet burst.
        if(this.me && mix.distance < 32){
          this.scene.remoteMuzzle(from,e.w,skinId);
          e.to.slice(0,WEAPONS[e.w].pellets>1?2:1).forEach((to,i)=>{
            this.scene.skinTracer(from,to,skinId,.45,true,e.w);
            // A shot that ended on the map (not in the air or on a player) leaves its mark there.
            const dir:Vec3=[to[0]-e.from[0],to[1]-e.from[1],to[2]-e.from[2]],len=Math.hypot(...dir);
            if(i===0&&len>.5){const unit:Vec3=[dir[0]/len,dir[1]/len,dir[2]/len];if(Math.abs(raycastMap(this.map,e.from,unit,len+.05)-len)<.08)this.scene.skinImpact(to,false,skinId,surfaceNormal(this.map,to,unit));}
          });
        }
        sfx.shot(e.w, mix);
        break;
      }
      case 'meleeStart': {
        if (e.id !== myId) {
          const p = this.names.get(e.id), d = p && this.me ? Math.hypot(p.x - this.me.x, p.z - this.me.z) : 99;
          if (d < 28) sfx.melee(e.w, true, d);
        }
        break;
      }
      case 'meleeStrike': {
        const wielder=this.names.get(e.id),skinId=WEAPONS[e.w]?.skins[wielder?.skins[e.w]??0]?.id;
        if (e.id !== myId) {
          this.scene.skinSwing(e.from,e.to,skinId,e.w);
          this.scene.meleeStrike(e.id);
          const d = this.me ? Math.hypot(e.from[0] - this.me.x, e.from[2] - this.me.z) : 99;
          if (d < 28) sfx.melee(e.w, false, d);
        }
        break;
      }
      case 'hit': {
        const weapon = e.w;
        const shooter = this.names.get(e.shooter);
        const skin = weapon === undefined ? undefined : WEAPONS[weapon]?.skins[shooter?.skins[weapon] ?? 0]?.id;
        const victim = this.remotes.find(r => r.snap.id === e.victim && (e.victimLife === undefined || r.snap.lifeId === e.victimLife));
        const melee = weapon !== undefined && e.cause === 'melee';
        if (e.shooter === myId && e.victim !== myId) {
          this.hud.hit(e.head, false);
          if (melee) {
            sfx.meleeHit(weapon);
            if (this.me?.alive && this.me.weapon === weapon && this.me.lifeId === e.shooterLife) {
              this.feel.melee(weapon, true);
              this.scene.viewmodel.contact(weapon === 7 ? .13 : weapon === 6 ? .09 : .075);
            }
            if (e.impact) this.scene.meleeImpact(e.impact, weapon, skin);
          } else sfx.hit(e.head);
          if (e.cause === 'gun' && e.impact) this.scene.skinImpact(e.impact, true, skin);
          if (victim) this.scene.damageNumber([victim.pos[0], victim.pos[1] + (e.head ? 2.0 : 1.6), victim.pos[2]], e.dmg, e.head, false);
        }
        else if (e.victim !== myId && e.victim !== e.shooter && e.impact && this.distance(e.impact) < 40) {
          if (melee) this.scene.meleeImpact(e.impact, weapon, skin);
          if (e.cause === 'gun') this.scene.skinImpact(e.impact, true, skin);
        }
        if (e.victim === myId && (e.victimLife === undefined || this.me?.lifeId === e.victimLife)) {
          this.hud.hurt(); sfx.hurt(); this.feel.hurt(e.dmg, melee);
          if (melee) sfx.meleeHit(weapon);
        }
        break;
      }
      case 'throw': {
        // Grenade IDs are room-wide, monotonic and delivered in ordered snapshots.
        if (e.gid <= this.lastThrowGid) break;
        this.lastThrowGid = e.gid;
        if (e.id === myId) {
          const example = this.humanDemo?.automatic && e.inputSeq !== undefined ? this.smokeInputs.get(e.inputSeq) : undefined;
          if (example && e.kind === 'smoke') {
            this.acceptedSmoke.set(e.gid, example);
            this.smokeInputs.delete(example.seq);
          }
          if (e.inputSeq !== undefined && e.ownerLife !== undefined && this.predictedThrows.get(e.inputSeq) === e.ownerLife) break;
          if (!this.me?.alive || (e.ownerLife !== undefined && e.ownerLife !== this.me.lifeId)) break;
          this.scene.viewmodel.throwGesture();
        }
        sfx.throw();
        break;
      }
      case 'bounce': sfx.bounce(this.distance(e.at)); break;
      case 'blast': this.scene.grenadeBlast(e.at); sfx.blast(this.distance(e.at)); break;
      case 'smoke': {
        const sample = this.acceptedSmoke.get(e.sid);
        if (sample && e.owner === myId) {
          rememberPersonalSmoke(this.map.data.mapId, { origin: sample.origin, dir: sample.dir, carry: sample.carry, landing: e.at });
          this.acceptedSmoke.delete(e.sid);
        }
        this.scene.smokePop(e.at); sfx.smoke(this.distance(e.at)); break;
      }
      case 'kill': {
        const k = this.names.get(e.killer), v = this.names.get(e.victim);
        this.hud.kill(k ?? e.killer, v ?? e.victim, e.w, e.head, k?.team ?? 'A', v?.team ?? 'B');
        if (e.killer === myId && e.victim !== myId) { this.hud.hit(e.head, true); sfx.kill(e.head); this.hud.killPop(e.head, ++this.streak); }
        if (e.victim === myId && (e.victimLife === undefined || this.me?.lifeId === e.victimLife)) { this.hud.deathBy(k ?? e.killer); this.streak = 0; }
        // The killer's finish signs the kill with its own emblem where the victim fell.
        const victim = this.latest?.players.find((p) => p.id === e.victim), finish = WEAPONS[e.w]?.skins[k?.skins[e.w] ?? 0]?.id;
        if (victim && e.victim !== myId && (e.victimLife === undefined || victim.lifeId === e.victimLife)) this.scene.killFinisher([victim.x, victim.y, victim.z], finish);
        break;
      }
      case 'spawn':
        if (e.id === myId) {
          const mine = this.latest?.players.find((p) => p.id === myId);
          if (mine) {
            // The spawn event keeps the authored exit/practice heading if a later input has
            // already replaced mine.yaw in this snapshot. Older events use the snapshot yaw.
            this.controls.yaw = typeof e.yaw === 'number' && Number.isFinite(e.yaw) ? e.yaw : mine.yaw;
            this.controls.pitch = 0;
          }
          this.smooth = [0, 0, 0];
          this.lastMovement = null;
        }
        break;
      case 'shieldUp': sfx.shield(); break;
      case 'shieldBreak': sfx.shieldBreak(); break;
      case 'phase':
        if (e.phase === 'countdown') {
          this.hud.announce('准备', 2);
          if (this.ended) { this.ended = false; this.onRestart(); }
        }
        if (e.phase === 'live') this.hud.announce('开战！', 1.5);
        if (e.phase === 'waiting') this.hud.announce('等待对手加入', 2);
        if (e.phase === 'ended') {
          const mine = this.names.get(myId);
          const title = e.winner === 'draw' ? '平局' : e.winner === mine?.team ? '胜利' : '失败';
          this.hud.announce(title, 3);
          this.ended = true; this.rematchPending = false;
          this.controls.clearAll(); this.resetAim();
          this.onEnded(title);
        }
        break;
      case 'fx':
        if (e.id !== myId && e.kind === 'dash') sfx.dash();
        break;
    }
  }

  // ---------- loop ----------

  get online() { return this.session.online; }
  get playerAlive() { return !!this.me?.alive; }

  setPaused(p: boolean) {
    if (this.paused === p) return;
    this.paused = p;
    if (p) {
      this.controls.clearGestureInput();
      this.resetAim();
      this.humanDemo?.pause();
    }
    this.session.setPaused(p);
    this.acc = 0;
    this.lastMovement = null;
    this.background.frame(performance.now());
    this.inputPacer.reset();
  }

  private resetAim() {
    this.queuedShot = null;
    this.aim.reset(); this.controls.clearAim(); this.controls.lookScale = 1; this.scene.viewmodel.aim = 0; this.hud.aim(0, false);
    this.scene.camera.fov = 78; this.scene.camera.updateProjectionMatrix();
  }

  /** From the results screen: start the next match. */
  rematch() {
    if (!this.ended || this.rematchPending) return false;
    this.rematchPending = true;
    this.session.rematch();
    return true;
  }

  private frame(t: number) {
    if (!this.running) return;
    this.raf = requestAnimationFrame((tt) => this.frame(tt));
    const real = Math.max(0, (t - this.last) / 1000);
    const dt = Math.min(0.1, real);
    this.last = t;
    const inputSeconds = this.background.frame(t);
    if (this.paused) {
      // keep the last frame on screen; nothing moves, nothing ticks
      this.scene.telemetry?.pause();
      if(this.pausedFrames.allow(t))this.scene.render(!!this.me?.alive);
      return;
    }

    this.scene.telemetry?.begin();
    this.advance(Math.min(0.1, inputSeconds));
    this.scene.telemetry?.stage('advance');

    this.interpolation.advance(real, performance.now());

    const k = Math.exp(-dt * 12);
    this.smooth = [this.smooth[0] * k, this.smooth[1] * k, this.smooth[2] * k];
    this.draw(dt);
    this.scene.telemetry?.end();
  }

  /** Fixed-step input clock, from animation frames or (in a background window) the worker heartbeat. */
  private advance(seconds: number) {
    const now = performance.now();
    if (this.controls.usingHandAim) this.controls.updateHandLook(now);
    const inputSeconds = this.session.online ? this.inputPacer.scaleElapsed(seconds, now) : seconds;
    this.acc = Math.min(this.acc + inputSeconds, DT * 6);
    while (this.acc >= DT) {
      this.acc -= DT;
      this.tickInput(now - this.acc * 1000, now);
    }
    if (this.outbox.length) { this.session.send(this.outbox); this.outbox = []; }
  }

  private tickInput(tickTime: number, now = performance.now()) {
    if (this.latest?.roomLobby) return;
    const c = this.controls;
    const s = c.sample(now);
    const active = c.locked && !this.ended;
    const inp: Input = {
      seq: ++this.seq,
      mx: active ? s.mx : 0,
      mz: active ? s.mz : 0,
      yaw: quantAngle(c.yaw),
      pitch: quantAngle(c.pitch),
      buttons: active ? s.buttons : 0,
      ...(active && s.pressed && (!this.session.online || this.latest?.inputEdges)
        ? { pressed: s.pressed, pressAim: s.pressAim } : {}),
      weapon: c.weapon,
      view: Math.round(this.interpolation.displayedTick * 100) / 100,
    };
    if (this.session.online) {
      this.sentAt.set(inp.seq, performance.now());
      if (this.sentAt.size > 600) this.sentAt.delete(this.sentAt.keys().next().value!);
      // Deliver the sampled controls before prediction, training capture and the next catch-up tick.
      this.session.send([inp]);
    } else this.outbox.push(inp);
    if (inp.pressed && (inp.pressed & BTN.FIRE)) this.scene.telemetry?.shot({ kind: 'press', input: inp.seq, view: inp.view, life: this.me?.lifeId });
    if (this.humanDemo && active && this.me?.alive && (this.humanDemo.automatic || WEAPONS[this.me.weapon].kind === 'gun') && this.latest?.phase === 'live' && document.visibilityState === 'visible' && document.hasFocus()) {
      this.recordHumanDemo(this.humanDemo, this.me, inp, this.latest, c.usingHandAim ? undefined : s.mouseLook ?? [0, 0]);
    }
    if (this.me) {
      const me = this.me;
      const { x, y, z, weapon, reload } = me;
      predictAbility(this.map, me, inp, this.latest);
      const events = applyInput(this.map, me, inp, this.foes(me), this.reticleMovement);
      if (weapon !== me.weapon || (reload > 0 && me.reload === 0)) this.reloadAudio.cancel(me.id);
      const movement: Vec3 = [me.x - x, me.y - y, me.z - z];
      this.lastMovement = me.alive && Math.hypot(...movement) < 2 ? movement : null;
      for (const event of events) this.onLocal(event, tickTime);
    }
    this.pending.push(inp);
    if (this.pending.length > 240) this.pending.shift();
  }

  private recordHumanDemo(demo: HumanDemo, me: PlayerState, input: Input, frame: Snapshot, mouseLook?: [number, number]) {
    const contacts: CombatContact[] = this.remotes.filter(r => r.snap.alive).map(r => ({ team: r.snap.team, crouched: r.snap.crouched, feet: r.pos }));
    for (const effect of frame.entities ?? []) {
      if (effect.kind === 'decoy') contacts.push({ team: effect.team, crouched: false, feet: [effect.x, effect.y, effect.z] });
    }
    const canSee = (from: Vec3, to: Vec3, thinGlimpse = false) => {
      if (!lineOfSight(this.map, from, to)) return false;
      const smokes = frame.smokes ?? [];
      if (smokeBlocks(smokes, from, to) && !(thinGlimpse && smokeAllowsGlimpse(smokes, from, to))) return false;
      const dx = to[0] - from[0], dy = to[1] - from[1], dz = to[2] - from[2];
      const distance = Math.hypot(dx, dy, dz);
      if (distance < .001) return true;
      const ray: Vec3 = [dx / distance, dy / distance, dz / distance];
      return !frame.shields.some(s => s.hp > 0 && s.life > 0 && rayShield(from, ray, s.x, s.y, s.z, s.yaw) < distance);
    };
    const { fov, aspect } = this.scene.camera;
    demo.record(me, input, previous => humanObservation(this.map, me, contacts, canSee, previous, fov * Math.PI / 180, aspect,
      (a, b) => canSee(a, b, true)),
      lastContact => explorationScene(this.map, me, lastContact),
      () => visibleSmokeDepths(this.map, me, frame.smokes ?? [], frame.shields, Math.atan(Math.tan(fov * Math.PI / 360) * aspect)), mouseLook);
  }

  /** Latest authoritative enemy positions, so a predicted melee lunge stops where the server's does. */
  private foes(me: PlayerState) {
    return this.latest?.players.filter((p) => p.alive && p.team !== me.team) ?? [];
  }

  private onLocal(e: SimEvent, tickTime: number) {
    switch (e.type) {
      case 'throw':
        if (this.humanDemo?.automatic && e.utility === 'smoke') {
          this.smokeInputs.set(e.seq, e);
          if (this.smokeInputs.size > 32) this.smokeInputs.delete(this.smokeInputs.keys().next().value!);
        }
        if (this.me && this.latest?.throwReceipts && !this.ended && this.latest.phase !== 'ended') {
          this.predictedThrows.set(e.seq, this.me.lifeId);
          this.scene.viewmodel.throwGesture();
          sfx.throw();
        }
        break;
      case 'fire':
        this.scene.telemetry?.shot({ kind: 'predicted', input: e.seq, weapon: e.weapon, life: this.me?.lifeId, view: e.view });
        // Each accepted input changes the next tick's aim. Only the newest shot can be presented
        // on this display frame, even when the simulation catches up several ticks at once.
        this.feel.kickAim(this.controls, e.weapon);
        this.queuedShot = { event: e, born: Math.max(tickTime, this.controls.firePressedAt), lifeId: this.me!.lifeId };
        break;
      case 'meleeStart': sfx.melee(e.weapon, true); break;
      case 'meleeStrike':
        this.scene.viewmodel.strike(); sfx.melee(e.weapon, false); this.feel.melee(e.weapon, false);
        this.scene.ownSwing(e.weapon, WEAPONS[e.weapon]?.skins[this.names.get(this.session.id)?.skins[e.weapon] ?? 0]?.id);
        break;
      case 'dash': sfx.dash(); break;
    }
  }

  private presentShot(shot: LocalShot, age: number) {
    this.scene.telemetry?.shot({ kind: 'presented', input: shot.seq, weapon: shot.weapon, life: this.me?.lifeId, view: shot.view });
    const start = this.scene.localMuzzle();
    const weapon = WEAPONS[shot.weapon];
    const skinId = weapon.skins[this.names.get(this.session.id)?.skins[shot.weapon] ?? 0]?.id;
    const aiming = this.scene.viewmodel.aim >= .3;
    sfx.shot(shot.weapon);
    this.scene.muzzleFlash(start, shot.weapon === 1 ? 1.4 : 1, skinId);
    // Only the representative visual rays need client intersections. The match handles every pellet.
    let nearestSurface = Infinity;
    for (const dir of shot.dirs.slice(0, weapon.pellets > 1 ? 2 : 1)) {
      let distance = Math.min(weapon.range, raycastMap(this.map, shot.origin, dir, weapon.range));
      const mapDistance = distance;
      for (const shield of this.latest?.shields ?? []) {
        distance = Math.min(distance, rayShield(shot.origin, dir, shield.x, shield.y, shield.z, shield.yaw));
      }
      for (const entity of this.latest?.entities ?? []) {
        const hit = rayTactical(shot.origin, dir, entity);
        if (hit) distance = Math.min(distance, hit.t);
      }
      for (const remote of this.remotes) {
        if (remote.snap.team === this.me?.team || !remote.snap.alive) continue;
        const hit = rayPlayer(shot.origin, dir, ...remote.pos, remote.snap.crouched);
        if (hit) distance = Math.min(distance, hit.t);
      }
      const end: Vec3 = [shot.origin[0] + dir[0] * distance, shot.origin[1] + dir[1] * distance, shot.origin[2] + dir[2] * distance];
      this.scene.skinTracer(start, end, skinId, weapon.pellets > 1 ? .38 : .65, !aiming, shot.weapon, aiming, age);
      if (distance === mapDistance && distance < weapon.range) {
        this.scene.skinImpact(end, false, skinId, surfaceNormal(this.map, end, dir));
        nearestSurface = Math.min(nearestSurface, distance);
      }
    }
    if (Number.isFinite(nearestSurface) && Math.random() < .6) sfx.impact(nearestSurface);
  }

  private draw(dt: number) {
    if(this.latest)this.lesson?.update(this.latest,this.me);
    this.remotes = this.interpolation.sample(this.session.id);
    if (this.latest) { this.scene.syncHeroes(this.latest,this.session.id,this.map,this.me?{...this.me,yaw:this.controls.yaw,pitch:this.controls.pitch}:null); this.scene.syncShields(this.latest.shields); this.scene.syncGrenades(this.latest.grenades ?? [], this.latest.smokes ?? [], this.interpolation.ageSeconds(performance.now())); }

    const me = this.me;
    const queued = this.queuedShot;
    this.queuedShot = null;
    const shotAge = queued ? Math.max(0, (performance.now() - queued.born) / 1000) : Infinity;
    const shot = queued && me?.alive && !this.ended && queued.lifeId === me.lifeId &&
      queued.event.weapon === me.weapon && shotAge < SHOT_PRESENTATION_SECONDS ? queued.event : null;
    if (me) {
      const activeAim = canAimWeapon(me.weapon) && me.alive && this.controls.locked && document.visibilityState === 'visible' && document.hasFocus() && !this.ended;
      const aim = this.aim.update(dt, this.controls.aimHeld && me.reload <= 0, activeAim, me.weapon);
      if (this.controls.inspect) { this.controls.inspect = false; if (me.alive && !this.ended) this.scene.viewmodel.inspect(); }
      this.controls.lookScale = aimSensitivity(this.aim.fov(me.weapon), this.controls.adsSensitivity, aim);
      this.hud.aim(aim, isScopedWeapon(me.weapon));
      // Scope picture only: lens, reticle and readouts. It never moves the aim.
      if (isScopedWeapon(me.weapon) && aim > .7 && me.alive) {
        const eyeAt: Vec3 = [me.x, me.y + playerEye(this.map, me), me.z], dir = aimDir(this.controls.yaw, this.controls.pitch);
        let range = raycastMap(this.map, eyeAt, dir, 400);
        for (const { snap, pos: [x, y, z] } of this.remotes) {
          if (!snap.alive || smokeBlocks(this.latest?.smokes ?? [], eyeAt, [x, y + 1, z])) continue;
          const hit = rayPlayer(eyeAt, dir, x, y, z, snap.crouched);
          if (hit && hit.t < range) range = hit.t;
        }
        const skin = WEAPONS[me.weapon]?.skins[this.names.get(this.session.id)?.skins[me.weapon] ?? 0];
        this.hud.scope({ open: (aim - .7) / .3, kind: me.weapon === 4 ? 'sniper' : 'dmr', accent: skin?.accent ?? 0xff4a3a, range: Number.isFinite(range) ? range : null,
          zoom: Math.tan(78 * Math.PI / 360) / Math.tan((AIM_FOV[me.weapon] ?? 78) * Math.PI / 360), label: me.weapon === 4 ? bilingual('长夜 · 密位分划', 'LONGNIGHT · MIL-DOT') : bilingual('光环 · 弹道分划', 'HALO · BDC'), theme: skin?.id, time: performance.now() / 1000 });
      } else this.hud.scope(null);
      const eye = me.alive ? playerEye(this.map, me) : 0.5; // drop the camera when dead
      if(me.alive&&me.grounded&&this.controls.locked){this.stepDistance+=Math.hypot(me.vx,me.vz)*dt;if(this.stepDistance>1.6){this.stepDistance=0;sfx.footstep(tacticalArea(this.map,me.x,me.z)?.surface??'stone',me.crouched);}}else this.stepDistance=0;
      this.feel.update(dt, this.controls);
      if (shot) this.feel.fire(shot.weapon, shotAge);
      const [op, oy, roll] = this.feel.offsets();
      // Cover one resolved physics step across its render frames. Mouse look and shot origins stay current.
      const remainder = this.lastMovement ? 1 - this.acc / DT : 0;
      const x = me.x + this.smooth[0] - (this.lastMovement?.[0] ?? 0) * remainder;
      const y = me.y + this.smooth[1] - (this.lastMovement?.[1] ?? 0) * remainder;
      const z = me.z + this.smooth[2] - (this.lastMovement?.[2] ?? 0) * remainder;
      this.scene.setView(x, y + eye, z, this.controls.yaw + oy * (1 - aim), this.controls.pitch + op * (1 - aim), roll * (1 - aim), this.aim.fov(me.weapon) - 78 + this.feel.fov * (1 - aim));
      this.scene.viewmodel.look(this.controls.yaw - this.lastLook[0], this.controls.pitch - this.lastLook[1]);
      this.lastLook = [this.controls.yaw, this.controls.pitch];
      this.hud.reticle(me.weapon, this.reticleMovement.moving, me.grounded, this.scene.camera.fov);
      const snapMe = this.latest?.players.find((p) => p.id === this.session.id);
      const vm = this.scene.viewmodel;
      vm.set(me.weapon, snapMe?.skins[me.weapon] ?? 0);
      const w = WEAPONS[me.weapon];
      vm.hands.update(me,aim);
      vm.aim = aim;
      if (shot) vm.fire(shotAge);
      vm.meleeWindup = me.meleeWindup;
      vm.reloading = me.alive && !this.ended ? reloadProgress(me.reload, w.reload, this.acc / DT) : null;
      vm.reloadEmpty = me.ammo[me.weapon] === 0;
      if (this.latest?.phase === 'live') {
        const cue = this.reloadAudio.sample(me);
        if (cue && document.visibilityState === 'visible') sfx.reload(cue, me.weapon);
      }
      vm.moving = me.grounded ? Math.min(1, Math.hypot(me.vx, me.vz) / 5) : 0;
    }
    // Resolve avatar labels against this frame's camera and smoke snapshot.
    const ids = new Set<string>();
    for (const r of this.remotes) {
      ids.add(r.snap.id);
      const ally = r.snap.team === this.me?.team, revealed = !ally && r.snap.alive && (r.snap.revealedUntil ?? 0) > (this.latest?.tick ?? 0);
      const eye = this.scene.camera.position;
      this.scene.syncAvatar(r.snap, r.pos, r.yaw, r.pitch, ally, revealed && hiddenFromView(this.map, [eye.x, eye.y, eye.z], r.pos, r.snap.crouched, this.latest?.smokes ?? []) ? 1 : 0);
      if (this.latest?.phase === 'live') {
        const cue = this.reloadAudio.sample(r.snap);
        if (cue && document.visibilityState === 'visible') sfx.reload(cue, r.snap.weapon, remoteShotMix(r.pos, this.scene.camera));
      }
    }
    for(const e of this.latest?.entities??[])if(e.kind==='decoy') {
      const owner=this.latest!.players.find(p=>p.id===e.owner);if(!owner)continue;
      const fake={...owner,id:`echo-${e.id}`,x:e.x,y:e.y,z:e.z,hp:e.shownHp,alive:true,weapon:e.weapon,reload:0,char:e.char,ability:{...owner.ability,phase:'idle' as const},name:e.team===this.me?.team?`${e.name} ◇`:e.name};
      ids.add(fake.id);this.scene.syncAvatar(fake,[e.x,e.y,e.z],e.yaw,0,fake.team===this.me?.team);
    }
    this.scene.endAvatars();
    this.scene.pruneAvatars(ids);
    this.scene.update(dt);
    if (shot) this.presentShot(shot, shotAge); // the current frame now has its camera and muzzle transforms
    this.scene.telemetry?.stage('scene');
    this.scene.render(!!me?.alive);
    this.scene.telemetry?.stage('render');
    if (this.humanDemo && me?.alive && this.controls.locked && this.latest?.phase === 'live' && document.visibilityState === 'visible' && document.hasFocus()) {
      this.humanDemo.captureView(this.scene.renderer.domElement);
    }
    this.scene.telemetry?.stage('capture');
    if (this.rangeStats && performance.now() - this.rangeStatsAt > 200) { this.rangeStatsAt = performance.now(); const panel = document.getElementById('range-stats'); if (panel) panel.innerHTML = this.rangeStats.render(performance.now() / 1000); }
    const showScores = this.ended ? this.controls.resultsScoreboard : this.controls.scoreboard;
    this.hud.update(dt, me, this.latest, this.session.id, showScores, this.networkLabel(showScores), this.map);
  }

  private networkLabel(detailed: boolean) {
    if (!this.session.online) return '';
    const transport = this.session.transport;
    const route = transport === 'peer-host' ? bilingual('直连房主', 'P2P host')
      : transport === 'peer' ? bilingual('好友直连', 'Direct')
      : transport === 'peer-relay' ? bilingual('好友房中继', 'Private relay')
      : bilingual('服务器', 'Server');
    // The host runs the match locally. Only guests have a round-trip path to its authority.
    const latency = transport === 'peer-host' ? route : route + ' · ' + (this.roomRttMs === null ||
      this.roomRttRoute !== transport || performance.now() - this.roomRttAt > 4_000
      ? bilingual('测量延迟中…', 'Measuring ping…')
      : bilingual(`延迟 ${Math.round(this.roomRttMs)} 毫秒`, `Ping ${Math.round(this.roomRttMs)} ms`));
    if (!detailed) return latency;
    const code = this.session.peerRoomCode ?? this.session.roomCode;
    const room = code ? bilingual(`房间 ${code} · `, `Room ${code} · `) : '';
    const ack = this.inputConfirmationMs === null ? '—' : Math.round(this.inputConfirmationMs);
    const gap = Math.round(this.interpolation.arrivalGapMs);
    const depth = this.inputPacer.depth ?? '—';
    return room + latency + '\n' + bilingual(
      `输入确认 ${ack} 毫秒 · 输入队列 ${depth} · 快照间隔 ${gap} 毫秒`,
      `Input ACK ${ack} ms · Queued inputs ${depth} · Snapshot gap ${gap} ms`,
    );
  }
}
