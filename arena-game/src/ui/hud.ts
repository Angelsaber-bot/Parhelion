import { unlimitedStepActive } from '../../shared/characters/unlimitedStep.ts';
import { playerName, type PlayerLabel } from './playerName.ts';
import { heroReadout } from './heroStatus.ts';
import { tacticalArea, type ArenaMap } from '../../shared/physics/map.ts';
import { HERO_KILL_NAMES } from '../../shared/characters/heroes.ts';
import { arenaLimitLabel } from './matchBriefing.ts';
import { bilingual, getLanguage, localizedName, localizeText } from '../../../shared-client/i18n/i18n.ts';
// DOM HUD. Reads state, never changes it.

import {
  CHARACTERS,
  DASH,
  FRAG_KILL,
  GRENADE,
  abilityFor,
  TICK_HZ,
  WEAPONS,
  type Team
} from '../../shared/content.ts';
import type { PlayerSnap, Snapshot } from '../../shared/match.ts';
import { maxSpreadSlope, type PlayerState } from '../../shared/sim.ts';
import { displayWeaponName, weaponHud } from './loadout.ts';
import { heroIcon } from './heroIcon.ts';
import { ScopeOverlay, type ScopeFrame } from './scopeOverlay.ts';

const $ = (id: string) => document.getElementById(id)!;
const TEAM_NAME: Record<Team, string> = { A: '西 · 青', B: '东 · 橙' };

export class Hud {
  private feed = $('feed');
  private banner = $('banner');
  private bannerT = 0;
  private hitT = 0;
  private lastHero = -1;
  private lastWeapon = -1;
  private lastLife = -1;
  private lastAmmo = 0;
  private equipWait = false;
  private hurtT = 0;
  private bannerText = '';
  private killer: PlayerLabel = '';
  private boardMarkup = '';
  private feedRows: {
    element: HTMLElement;
    killer: PlayerLabel;
    victim: PlayerLabel;
    weapon: number;
    head: boolean;
    kTeam: Team;
    vTeam: Team
  }[] = [];
  private pop: { head: boolean; streak: number } | null = null;
  private language = getLanguage();

  private scopeView: ScopeOverlay | null = null;
  /** Draw the scope picture for this frame (only while a scoped weapon is aimed). */
  scope(frame: ScopeFrame | null) {
    const canvas = document.getElementById('scope-canvas') as HTMLCanvasElement | null;
    if (!canvas) return;
    this.scopeView ??= new ScopeOverlay(canvas);
    if (frame) this.scopeView.draw(frame); else this.scopeView.clear();
  }
  aim(value: number, scoped: boolean) {
    const scope = $('scope');
    scope.style.opacity = String(scoped ? Math.max(0, (value - 0.7) / 0.3) : 0);
    scope.classList.toggle('hidden', !scoped || value < 0.7);
    $('crosshair').classList.toggle('ads', value > 0.8);
    $('crosshair').classList.toggle('scoped', scoped && value > 0.9);
  }

  show(on: boolean) { $('hud').classList.toggle('hidden', !on); }
  resetRound() {
    this.lastWeapon = this.lastLife = -1;
    this.equipWait = false;
    $('weapon').classList.remove('waiting', 'reloading');
    this.bannerT = this.hitT = this.hurtT = 0; this.bannerText = ''; this.pop = null;
    this.banner.textContent = ''; this.banner.classList.add('hidden');
    $('scoreA').textContent = '0'; $('scoreB').textContent = '0'; $('clock').textContent = '—';
    $('limit').textContent = ''; $('ping').textContent = ''; $('ammo').textContent = '—';
    $('mag').textContent = ''; $('wname').textContent = ''; $('hptext').textContent = '—';
    $('hpfill').style.width = '0%';
    $('spawn-protection').textContent = ''; $('spawn-protection').classList.add('hidden');
    $('wslots').querySelectorAll<HTMLElement>('.wslot').forEach((slot) => slot.classList.remove('on'));
    this.aim(0, false);
    this.feedRows.forEach((row) => row.element.remove()); this.feedRows = [];
    this.boardMarkup = ''; $('scoreboard').innerHTML = ''; $('scoreboard').classList.add('hidden');
    $('killpop').innerHTML = ''; $('killpop').classList.remove('pop');
    this.deathBy(''); $('dead').classList.add('hidden');
    $('hitmarker').style.opacity = '0'; $('hurt').style.opacity = '0';
  }

  update(dt: number,
    me: PlayerState | null,
    snap: Snapshot | null,
    myId: string,
    scoreboard: boolean,
    ping: string,
    map?: ArenaMap) {
    if (this.language !== getLanguage()) {
      this.language = getLanguage();
      this.banner.textContent = localizeText(this.bannerText);
      this.feedRows.forEach((row) => this.renderKill(row));
      this.deathBy(this.killer);
      if (this.pop) this.renderKillPop(this.pop.head, this.pop.streak);
    }
    this.bannerT -= dt;
    if (this.bannerT <= 0) this.banner.classList.add('hidden');
    this.hitT = Math.max(0, this.hitT - dt);
    this.hurtT = Math.max(0, this.hurtT - dt);
    $('hitmarker').style.opacity = String(Math.min(1, this.hitT * 6));
    $('hurt').style.opacity = String(Math.min(0.8, this.hurtT * 2));
    // Never infer protection from locally predicted inputs or wall-clock elapsed time.
    const protection = $('spawn-protection');
    const protectedSelf = snap?.players.find((p) => p.id === myId);
    const protectionTicks = snap && protectedSelf?.alive && snap.phase !== 'ended'
      ? Math.max(0, (protectedSelf.spawnProtectedUntilTick ?? 0) - snap.tick) : 0;
    protection.classList.toggle('hidden', protectionTicks <= 0);
    const protectionSeconds = (Math.ceil(protectionTicks * 10 / TICK_HZ) / 10).toFixed(1);
    protection.textContent = protectionTicks > 0
      ? bilingual(`◇ 出生无敌 · ${protectionSeconds}s`, `◇ Spawn protected · ${protectionSeconds}s`) : '';
    if (!snap) return;

    $('scoreA').textContent = String(snap.score.A);
    $('scoreB').textContent = String(snap.score.B);
    const secs = Math.ceil(snap.phaseT / TICK_HZ);
    const training = document.body?.classList.contains('range');
    $('clock').textContent = training && snap.phase === 'live' ? '∞' :
      snap.phase === 'live' ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}` :
        snap.phase === 'countdown' ? bilingual(`开始倒计时 ${secs}`, `Starting in ${secs}`) :
          snap.phase === 'ended' ? bilingual('本局结束', 'Match over') : bilingual('等待对手…', 'Waiting for opponent…');
    $('limit').textContent = training ? bilingual('训练场 · 不限时', 'Training range · untimed') : arenaLimitLabel(snap.layout);
    const pingLabel = $('ping');
    if (pingLabel.textContent !== ping) pingLabel.textContent = ping;

    const self = snap.players.find((p) => p.id === myId);
    if (me && self) {
      if (this.lastHero !== me.char) {
        this.lastHero = me.char;
        $('ability-symbol').innerHTML = heroIcon(me.char);
      }
      const maxHp = CHARACTERS[me.char].hp;
      document.getElementById('vitals')?.classList.toggle('low', me.hp / maxHp <= 0.3);
      ($('hpfill') as HTMLElement).style.width = `${(100 * me.hp) / maxHp}%`;
      $('hptext').textContent = `${Math.ceil(me.hp)}`;
      const ammo = me.ammo[me.weapon];
      const sameLife = this.lastLife === me.lifeId;
      const swapped = sameLife && this.lastWeapon !== me.weapon;
      const fired = sameLife && !swapped && ammo < this.lastAmmo;
      if (!sameLife || !me.alive || !me.fireCd || fired) this.equipWait = false;
      if (me.alive && me.fireCd > 0 && (swapped || me.fireCd > WEAPONS[me.weapon].interval)) this.equipWait = true;
      this.lastLife = me.lifeId; this.lastWeapon = me.weapon; this.lastAmmo = ammo;
      const equipment = weaponHud(me, self.skins, this.equipWait);
      $('weapon').classList.toggle('melee', equipment.melee);
      $('weapon').classList.toggle('waiting', equipment.waiting);
      $('weapon').classList.toggle('reloading', me.reload > 0);
      if (me.reload > 0) $('weapon').style.setProperty('--reload-progress', (100 * (1 - me.reload / WEAPONS[me.weapon].reload)) + '%');
      if ($('hud').dataset.team !== me.team) $('hud').dataset.team = me.team;
      $('ammo').textContent = equipment.ammo;
      $('mag').textContent = equipment.detail;
      $('wname').textContent = equipment.name;
      $('scope').querySelector('b')!.textContent = equipment.scope;
      $('wslots').querySelectorAll<HTMLElement>('.wslot').forEach((el, i) => {
        const slot = equipment.slots[i];
        el.classList.toggle('on', slot.active);
        el.querySelector('small')!.textContent = slot.name;
        el.setAttribute('aria-label', `${el.querySelector('kbd')!.textContent} · ${slot.name}`);
      });
      const unlimited = unlimitedStepActive(me, Math.max(snap.tick, me.abilityTick));
      const dash = $('dash');
      cooldown(dash, unlimited || me.dashCharges > 0 ? 0 : me.dashCd / DASH.cooldown, unlimited || me.dashCharges > 0 ? 0 : me.dashCd);
      const dashLabel = dash.querySelector('span')!;
      const dashName = `${bilingual('冲刺', 'Dash')} ${unlimited ? '∞' : `×${me.dashCharges}`}`;
      if (dashLabel.textContent !== dashName) dashLabel.textContent = dashName;
      const ability = abilityFor(me.char),
        a = me.ability,
        remaining = Math.max(0, a.readyAt - Math.max(snap.tick, me.abilityTick));
      const readout = heroReadout(map, me, snap);
      const command = readout.returnAvailable, kind = CHARACTERS[me.char].ability;
      $('shield').classList.toggle('ability-blocked', readout.tone === 'blocked');
      $('shield').classList.toggle('ability-ready', readout.tone === 'ready');
      cooldown($('shield'), unlimited ? 1 - readout.progress : command ? 0 : remaining / ability.cooldown,
        unlimited ? Math.max(0, a.endTick - Math.max(snap.tick, me.abilityTick)) : command ? 0 : remaining);
      $('shield').querySelector('span')!.textContent = command ? (kind === 'lens' ? bilingual('转向日轮', 'Redirect sun') : bilingual('再次回位', 'Return again')) : bilingual(ability.name, ability.en);
      $('shield').title = bilingual(ability.description, ability.english).replace(/\bQ\b/g,
        $('shield').querySelector('kbd')!.textContent ||
        'Q');
      let status = document.getElementById('hero-status');
      if (!status) {
        status = document.createElement('div');
        status.id = 'hero-status';
        status.dataset.noI18n = '';
        $('hud').append(status);
      }
      const area = map ? tacticalArea(map, me.x, me.z) : undefined;
      const callout = localizedName(area?.name ?? CHARACTERS[me.char].name);
      status.dataset.tone = readout.tone; status.style.setProperty('--cast-progress', `${readout.progress * 100}%`);
      status.textContent = (readout.text ||
        callout).replace(/\bQ\b/g, $('shield').querySelector('kbd')!.textContent ||
          'Q');
      const teammate = snap.players.find(p => p.id !== myId && p.team === me.team);
      if (teammate) status.textContent += ' · ' + playerName(teammate) + ' Q ' + (!teammate.alive ? bilingual('等待复活', 'Respawning') : teammate.ability.readyAt <= snap.tick ? bilingual('就绪', 'Ready') : `${Math.ceil((teammate.ability.readyAt - snap.tick) / 60)}s`);
      const marked = snap.marks?.some(m => m.victim === myId &&
        m.lifeId === me.lifeId &&
        m.expires > snap.tick);
      if (marked) status.textContent += ' · ' + bilingual('已被扫描', 'Scanned');
      // Charges first: the dial only greys out once both grenades are spent.
      cooldown($('utility'),
        me.utilityCharges > 0 ? 0 : me.utilityCd / GRENADE.cooldown,
        me.utilityCharges > 0 ? 0 : me.utilityCd);
      const utilityName = `${me.utility === 'smoke' ? bilingual('烟雾', 'Smoke') : bilingual('手雷', 'Frag')} ×${me.utilityCharges}`;
      if ($('utility').querySelector('span')!.textContent !== utilityName) $('utility').querySelector('span')!.textContent = utilityName;
      const dead = !me.alive;
      $('dead').classList.toggle('hidden', !dead);
      if (dead) $('respawn').textContent = `${Math.ceil(self.respawn / TICK_HZ)}`;
    }

    $('scoreboard').classList.toggle('hidden', !scoreboard);
    $('scoreboard').classList.toggle('results', snap.phase === 'ended');
    if (!$('scoreboard').classList.contains('hidden')) this.renderBoard(snap, myId);
  }

  private renderBoard(snap: Snapshot, myId: string) {
    $('scoreboard').setAttribute('aria-label', bilingual('计分板', 'Scoreboard'));
    $('scoreboard').setAttribute('role', 'region');
    const rows = (team: Team) => snap.players.filter((p) => p.team === team)
      .sort((a, b) => b.kills - a.kills)
      .map((p: PlayerSnap) => `<tr class="${p.id === myId ? 'me' : ''}"><td>${esc(playerName(p))}</td><td>${localizedName(CHARACTERS[p.char].name)}</td><td>${p.kills}</td><td>${p.deaths}</td></tr>`)
      .join('');
    const markup = (snap.phase === 'ended' ? `<div class="scores-close"><button type="button" data-close-scores>${bilingual('关闭计分板 (S / Esc)', 'Close scoreboard (S / Esc)')}</button></div>` : '') + (['A', 'B'] as Team[]).map((t) =>
      `<div class="team t${t}"><h3>${localizeText(TEAM_NAME[t])} <b>${snap.score[t]}</b></h3><table><tr><th>${bilingual('玩家', 'Player')}</th><th>${bilingual('角色', 'Character')}</th><th>${bilingual('击杀', 'Kills')}</th><th>${bilingual('死亡', 'Deaths')}</th></tr>${rows(t)}</table></div>`,
    ).join('');
    // Do not replace focused close buttons every frame. Usernames stay escaped, never translated.
    if (markup !== this.boardMarkup) { $('scoreboard').innerHTML = markup; this.boardMarkup = markup; }
  }

  hit(head: boolean, kill: boolean) {
    this.hitT = kill ? 0.45 : 0.25;
    const el = $('hitmarker');
    el.classList.remove('pop');
    void el.offsetWidth;
    el.classList.add('pop');
    el.classList.toggle('head', head);
    el.classList.toggle('kill', kill);
  }

  hurt() { this.hurtT = 0.5; }

  private renderKill(row: typeof this.feedRows[number]) {
    row.element.innerHTML = `<span class="t${row.kTeam}" data-no-i18n>${esc(playerName(row.killer))}</span> <em>${HERO_KILL_NAMES[row.weapon] ? bilingual(...HERO_KILL_NAMES[row.weapon]) : row.weapon === FRAG_KILL ? bilingual('破片手雷', 'Frag grenade') : displayWeaponName(WEAPONS[row.weapon]?.id ??
      '')}${row.head ? ' ◎' : ''}</em> <span class="t${row.vTeam}" data-no-i18n>${esc(playerName(row.victim))}</span>`;
  }
  kill(killer: PlayerLabel, victim: PlayerLabel, weapon: number, head: boolean, kTeam: Team, vTeam: Team) {
    const row = { element: document.createElement('div'), killer, victim, weapon, head, kTeam, vTeam };
    this.renderKill(row); this.feed.prepend(row.element); this.feedRows.unshift(row);
    setTimeout(() => { row.element.remove(); this.feedRows = this.feedRows.filter((item) => item !== row); }, 5000);
    while (this.feedRows.length > 5) this.feedRows.pop()!.element.remove();
  }

  deathBy(killer: PlayerLabel) { this.killer = killer; $('killer').textContent = playerName(killer); }

  /** Centre-screen kill confirmation with streak name, re-triggering its pop animation. */
  private renderKillPop(head: boolean, streak: number) {
    const names = [['', ''],
    ['击杀', 'Elimination'],
    ['双杀', 'Double kill'],
    ['三杀', 'Triple kill'],
    ['四杀', 'Quadra kill'],
    ['五杀', 'Penta kill']];
    const entry = names[Math.min(streak, 5)];
    const name = entry ? bilingual(entry[0], entry[1]) : bilingual(`${streak} 连杀`, `${streak} kill streak`);
    $('killpop').innerHTML = `<b>${name}</b>${head ? `<i>${bilingual('爆头', 'Headshot')}</i>` : ''}`;
  }
  killPop(head: boolean, streak: number) {
    this.pop = { head, streak }; this.renderKillPop(head, streak);
    const el = $('killpop'); el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
  }

  reticle(weapon: number, moving: boolean, grounded: boolean, verticalFov: number) {
    const crosshair = $('crosshair');
    const slope = maxSpreadSlope(weapon, moving, grounded);
    const melee = WEAPONS[weapon].kind === 'melee';
    // One unit of tangent-plane spread projects to half the viewport height / tan(FOV/2).
    const radius = melee ? '4px' : `${(50 * slope / Math.tan(verticalFov * Math.PI / 360)).toFixed(4)}vh`;
    crosshair.style.setProperty('--spread-radius', radius);
    crosshair.classList.toggle('precise', !melee && slope === 0);
  }

  announce(text: string, secs = 2) {
    this.bannerText = text; this.banner.textContent = localizeText(text);
    this.banner.classList.remove('hidden');
    this.bannerT = secs;
  }
}

function cooldown(el: HTMLElement, frac: number, ticks: number) {
  el.style.setProperty('--cd', String(frac));
  el.classList.toggle('ready', ticks === 0);
  el.querySelector('b')!.textContent = ticks ? String(Math.ceil(ticks / TICK_HZ)) : '';
}

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export { TEAM_NAME };
