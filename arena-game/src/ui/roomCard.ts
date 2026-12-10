import { playerName } from './playerName.ts';
import { bilingual, getLanguage, localizedName } from '../../../shared-client/i18n/i18n.ts';
import { CHARACTERS, PLAYABLE_HERO_INDICES, TICK_HZ, TEAM_CAPACITY } from '../../shared/content.ts';
import type { PlayerSnap, Snapshot } from '../../shared/match.ts';
import { arenaShareOrigin, normalizePeerCode, validPeerInvite } from '../../shared/peerInvite.ts';
import { normalizeRoomCode } from '../../shared/protocol.ts';
import { openRoomLoadout } from './roomLoadout.ts';
import { displayWeaponName } from './loadout.ts';
import { WEAPONS, weaponIndex } from '../../shared/content.ts';
import { MAPS } from '../../shared/maps/arenaMap.ts';
import { getLanguage as language } from '../../../shared-client/i18n/i18n.ts';
import type { RoomAction, RoomActionResult } from '../../shared/protocol.ts';
import { heroIcon } from './heroIcon.ts';

/** Extract room identity only. An invitation never changes the recipient's server settings. */
export function readRoomInvitation(value: string, page: URL) {
  let peer = normalizePeerCode(value);
  let server = normalizeRoomCode(value);
  if (!peer && !server) {
    let url: URL;
    try { url = new URL(value); } catch { return null; }
    const publicSite = url.origin === arenaShareOrigin(url) || url.origin === 'https://parhelion-game.pages.dev';
    if ((!publicSite && url.origin !== page.origin) || !['/', '/arena', '/arena/'].includes(url.pathname)) return null;
    const token = new URLSearchParams(url.hash.slice(1)).get('peer');
    peer = validPeerInvite(token) ? token : normalizePeerCode(url.hash.slice(1));
    server = normalizeRoomCode(url.searchParams.get('room'));
  }
  if (peer) return { transport: 'direct' as const, code: peer };
  if (server) return { transport: 'server' as const, code: server };
  return null;
}

export function mountRoomCard() {
  const byId = (id: string) => document.getElementById(id)!;
  const card = byId('room-card');
  const state = byId('room-card-state');
  const roster = byId('room-roster');
  const sides = roster.querySelectorAll<HTMLUListElement>('.room-team ul');
  const waitingNote = byId('room-wait-note');
  const ticket = card.querySelector<HTMLElement>('.room-ticket')!;
  let rosterKey = '';
  let previousHumans: Set<string> | undefined;
  let announcementTimer: ReturnType<typeof setTimeout> | undefined;
  const arrivals = byId('room-arrivals');
  const codeButton = byId('room-share-pause');
  const linkButton = byId('peer-share-pause');
  const status = byId('room-copy-status');
  const manual = byId('manual-share') as HTMLInputElement;
  const field = byId('resume');
  let room: { code?: string; link?: string; playerId: string; mapId?: string; action?: (action: RoomAction) => void; remember?: (choice: Extract<RoomAction, {kind: 'loadout'}>) => void } | undefined;
  let pending: RoomAction | undefined;
  let pendingTimer: ReturnType<typeof setTimeout> | undefined;
  let snapshot: Snapshot | undefined;
  let inviting = false;

  function write(node: HTMLElement, value: string) {
    if (node.textContent !== value) node.textContent = value;
  }
  function makeSeat(player?: PlayerSnap, self = false, position = 0) {
    const seat = document.createElement('li');
    seat.className = 'room-seat';
    const avatar = document.createElement('span');
    avatar.className = 'room-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    const identity = document.createElement('div');
    const name = document.createElement('strong');
    name.className = 'room-seat-name';
    seat.append(avatar, identity);
    identity.append(name);
    if (!player) {
      seat.classList.add('empty');
      avatar.textContent = '+';
      name.textContent = bilingual('等待玩家加入', 'Waiting for a player');
      if (snapshot?.roomLobby && room?.action && TEAM_CAPACITY[snapshot.layout].A + TEAM_CAPACITY[snapshot.layout].B >= 3) {
        const move = document.createElement('button'); move.type = 'button';
        move.textContent = bilingual('移至此位', 'Move here'); move.disabled = !!pending;
        move.setAttribute('aria-label', bilingual(`移至位置 ${position + 1}`, `Move to slot ${position + 1}`));
        move.onclick = () => send({ kind: 'slot', slot: position });
        identity.append(move);
      }
      return seat;
    }
    seat.dataset.playerId = player.id;
    const hero = CHARACTERS[player.char];
    if (hero && (PLAYABLE_HERO_INDICES as readonly number[]).includes(player.char)) {
      avatar.style.setProperty('--hero-tint', '#' + hero.color.toString(16).padStart(6, '0'));
      avatar.innerHTML = heroIcon(player.char);
      const image = document.createElement('img');
      image.alt = '';
      image.width = image.height = 48;
      image.addEventListener('error', () => image.remove(), { once: true });
      image.src = './avatars/' + hero.id + '.webp';
      avatar.append(image);
    } else {
      avatar.textContent = [...player.name.trim()][0] || '•';
    }
    name.textContent = playerName(player);
    if (self) {
      const badge = document.createElement('span');
      badge.className = 'room-self';
      badge.textContent = bilingual('你', 'You');
      identity.append(badge);
    }
    const details = document.createElement('small');
    details.textContent = hero ? localizedName(hero.name) : '';
    if (details.textContent) identity.append(details);
    const kit = document.createElement('small'); kit.className = 'room-kit';
    kit.textContent = player.loadout.map(id => {
      const weapon = WEAPONS[weaponIndex(id)], skin = weapon.skins[player.skins[weaponIndex(id)]] ?? weapon.skins[0];
      return displayWeaponName(id) + ' · ' + localizedName(skin.name);
    }).join(' / ');
    identity.append(kit);
    if (snapshot?.roomLobby) {
      seat.dataset.host = String(snapshot.roomLobby.hostId === player.id);
      seat.dataset.ready = String(snapshot.roomLobby.ready.includes(player.id) || player.bot);
      const badge = document.createElement('small'); badge.className = 'room-ready-state';
      badge.textContent = (snapshot.roomLobby.hostId === player.id ? bilingual('房主 · ', 'Host · ') : '') +
        (snapshot.roomLobby.ready.includes(player.id) || player.bot ? bilingual('已就绪 ✓', 'Ready ✓') : bilingual('准备中', 'Preparing'));
      identity.append(badge);
    }
    seat.classList.toggle('is-self', self);
    return seat;
  }
  function renderRoster() {
    if (!snapshot || !room) return;
    const seats = TEAM_CAPACITY[snapshot.layout];
    const humans = snapshot.players.filter(player => !player.bot).length;
    const count = `${humans}/${seats.A + seats.B}`;
    const phase = snapshot.roomLobby ? bilingual('房间整备中', 'Room preparation') : snapshot.phase === 'waiting' ? bilingual('等待对手', 'Waiting for an opponent')
      : snapshot.phase === 'countdown' ? bilingual(`开局倒计时 ${Math.ceil(snapshot.phaseT / TICK_HZ)}`, `Starting in ${Math.ceil(snapshot.phaseT / TICK_HZ)}`)
        : snapshot.phase === 'live' ? bilingual('对局进行中', 'Match in progress') : bilingual('对局结束', 'Match over');
    write(state, bilingual(`${phase} · 玩家 ${count}`, `${phase} · ${count} players`));
    waitingNote.hidden = snapshot.phase !== 'waiting';
    waitingNote.textContent = snapshot.roomLobby
      ? bilingual('自动分队。确认配装并就绪，由房主开始。更换位置或配装后需重新就绪。', 'Teams are assigned automatically. Confirm your loadout and Ready up; the host starts the match. Slot or loadout changes clear Ready.')
      : bilingual('双方入场后自动倒计时。', 'The countdown begins when both teams have a player.');
    const preparing = !!snapshot.roomLobby && !!room.action;
    byId('room-map-change').hidden = !preparing || snapshot.roomLobby?.hostId !== room.playerId;
    byId('room-controls').hidden = !preparing;
    (field as HTMLButtonElement).disabled = preparing;
    field.hidden = preparing;
    (byId('room-edit') as HTMLButtonElement).disabled = !!pending;
    (byId('room-ready') as HTMLButtonElement).disabled = !!pending;
    byId('room-edit').textContent = bilingual('编辑从者与配装', 'Edit hero & loadout');
    const isReady = !!snapshot.roomLobby?.ready.includes(room.playerId);
    byId('room-ready').textContent = isReady ? bilingual('取消就绪', 'Cancel Ready') : bilingual('准备就绪 ✓', 'Ready up ✓');
    byId('room-ready').setAttribute('aria-pressed', String(isReady));
    const start = byId('room-start') as HTMLButtonElement;
    start.hidden = snapshot.roomLobby?.hostId !== room.playerId;
    start.textContent = bilingual('开始对局 →', 'Start match →');
    start.disabled = !!pending || !snapshot.players.some(p => p.team === 'A') || !snapshot.players.some(p => p.team === 'B') || snapshot.players.some(p => !p.bot && !snapshot!.roomLobby?.ready.includes(p.id));
    for (const [index, team] of ['A', 'B'].entries()) byId('room-team-' + team.toLowerCase()).textContent = snapshot.layout === '1v1'
      ? bilingual(`玩家 ${index + 1}`, `Player ${index + 1}`) : bilingual(`${team} 队`, `Team ${team}`);
    const key = JSON.stringify([getLanguage(), room.playerId, snapshot.layout,
    snapshot.roomLobby, !!pending, snapshot.players.map(p => [p.id, p.name, p.char, p.team, p.bot, p.loadout, p.skins])]);
    if (key === rosterKey) return;
    rosterKey = key;
    const players = snapshot.players.filter(p => !p.bot);
    const joined = previousHumans ? players.filter(p => p.id !== room!.playerId && !previousHumans!.has(p.id)) : [];
    previousHumans = new Set(players.map(p => p.id));
    if (joined.length) {
      const names = joined.map(p => p.name).join(bilingual('、', ', '));
      write(arrivals, bilingual(`${names} 已加入房间`, `${names} joined the room`));
      clearTimeout(announcementTimer);
      announcementTimer = setTimeout(() => write(arrivals, ''), 4000);
    }
    for (const [index, team] of (['A', 'B'] as const).entries()) {
      const members = snapshot.players.filter(player => player.team === team);
      const start = team === 'A' ? 0 : seats.A;
      const cards = Array.from({ length: seats[team] }, (_, offset) => {
        const position = start + offset;
        const player = snapshot!.roomLobby
          ? members.find(p => snapshot!.roomLobby!.slots[p.id] === position)
          : members[offset];
        const seat = makeSeat(player, player?.id === room!.playerId, position);
        if (player && joined.includes(player)) seat.classList.add('just-joined');
        return seat;
      });
      sides[index].replaceChildren(...cards);
    }
    roster.hidden = false;
  }
  function render() {
    card.hidden = !room;
    byId('room-home').hidden = !room;
    if (!room) { field.hidden = false; (field as HTMLButtonElement).disabled = false; byId('room-controls').hidden = true; }
    const map = MAPS.find(m => m.id === room?.mapId);
    byId('room-map-summary').textContent = map ? bilingual('战场 · ', 'BATTLEFIELD · ') + (language() === 'en' && map.englishName ? map.englishName : localizedName(map.name)) : '';
    byId('pause').classList.toggle('inviting', inviting);
    field.textContent = inviting ? bilingual('进入战场', 'Enter battlefield') : bilingual('继续', 'Resume');
    ticket.hidden = !room?.code && !room?.link;
    codeButton.classList.toggle('hidden', !room?.code);
    codeButton.previousElementSibling?.classList.toggle('hidden', !room?.code);
    codeButton.textContent = room?.code ?? '';
    codeButton.setAttribute('aria-label',
      bilingual(`复制房间码 ${room?.code ??
        ''}`, `Copy room code ${room?.code ??
        ''}`));
    codeButton.dataset.action = bilingual('复制', 'Copy');
    linkButton.classList.toggle('hidden', !room?.link);
    linkButton.textContent = bilingual('复制邀请链接', 'Copy invite link');
    if (!snapshot) {
      waitingNote.hidden = true;
      if (room) write(state, bilingual('正在同步队伍…', 'Syncing teams…'));
    }
    if (room && snapshot) renderRoster();
  }
  async function copy(value: string | undefined) {
    if (!value || !room) return;
    const source = room;
    try {
      await navigator.clipboard.writeText(value);
      if (source !== room) return;
      status.textContent = value === room.code ? bilingual('房间码已复制', 'Room code copied') : bilingual('邀请链接已复制', 'Invite link copied');
      manual.classList.add('hidden');
    } catch {
      if (source !== room) return;
      const message = bilingual('已选中，请手动复制。', 'Selected. Copy it to share.');
      status.textContent = message;
      manual.value = value; manual.setAttribute('aria-label', message);
      manual.classList.remove('hidden'); manual.focus(); manual.select();
    }
  }
  function result(value: RoomActionResult) {
    if (!pending) return;
    clearTimeout(pendingTimer);
    const action = pending; pending = undefined;
    const editor = document.querySelector<HTMLDialogElement>('#room-loadout-dialog');
    if (value.ok && action.kind === 'loadout') { room?.remember?.(action); editor?.close(); }
    const message = value.ok ? bilingual('房间已更新 ✓', 'Room updated ✓') : (value.message ? value.message.split(' / ')[language() === 'en' ? 1 : 0] ?? value.message : bilingual('操作失败，请重试。', 'Could not update. Try again.'));
    byId('room-action-status').textContent = message;
    if (editor) {
      editor.querySelector('[data-status]')!.textContent = message;
      editor.querySelector<HTMLButtonElement>('[data-confirm]')!.disabled = false;
    }
    rosterKey = ''; render();
  }
  function send(action: RoomAction) {
    if (!room?.action) return;
    if (pending) {
      const editor = document.querySelector<HTMLDialogElement>('#room-loadout-dialog');
      if (editor) { editor.querySelector<HTMLButtonElement>('[data-confirm]')!.disabled = false; editor.querySelector('[data-status]')!.textContent = bilingual('正在同步房间，请稍后重试。', 'The room is syncing. Please try again shortly.'); }
      return;
    }
    pending = action; byId('room-action-status').textContent = bilingual('正在同步…', 'Syncing…');
    pendingTimer = setTimeout(() => result({ ok: false, message: '房间暂未回应，请重试 / Room did not respond. Try again.' }), 8000);
    renderRoster(); room.action(action);
  }
  byId('room-edit').onclick = () => {
    const self = snapshot?.players.find(p => p.id === room?.playerId);
    if (self && snapshot?.roomLobby) {
      if (snapshot.roomLobby.ready.includes(self.id)) send({ kind: 'ready', ready: false });
      openRoomLoadout(self, send);
    }
  };
  byId('room-ready').onclick = () => send({ kind: 'ready', ready: !snapshot?.roomLobby?.ready.includes(room!.playerId) });
  byId('room-start').onclick = () => send({ kind: 'start' });
  codeButton.onclick = () => void copy(room?.code);
  linkButton.onclick = () => void copy(room?.link);
  render();
  return {
    open(next: typeof room, inviteFirst = false) {
      clearTimeout(pendingTimer); pending = undefined; byId('room-action-status').textContent = '';
      document.querySelector<HTMLDialogElement>('#armory-dialog')?.close();
      document.querySelector<HTMLDialogElement>('#room-loadout-dialog')?.close();
      room = next; inviting = !!room && inviteFirst; snapshot = undefined; rosterKey = ''; previousHumans = undefined;
      clearTimeout(announcementTimer); write(arrivals, '');
      roster.hidden = true; status.textContent = ''; manual.value = '';
      manual.classList.add('hidden'); render();
    },
    focus() { (room?.code ? codeButton : room?.link ? linkButton : field).focus(); },
    playing() { if (inviting) { inviting = false; render(); } },
    update(next: Snapshot) {
      snapshot = next;
      if (!next.roomLobby && document.getElementById('room-loadout-dialog')) {
        document.querySelector<HTMLDialogElement>('#armory-dialog')?.close();
        document.querySelector<HTMLDialogElement>('#room-loadout-dialog')?.close();
      }
      if (!byId('pause').classList.contains('hidden')) renderRoster();
    },
    result,
    render,
  };
}
