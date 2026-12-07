import { bilingual, getLanguage } from '../../../shared-client/i18n.ts';
import { CHARACTERS, PLAYABLE_HERO_INDICES, TEAM_CAPACITY } from '../../shared/content.ts';
import type { PlayerSnap, Snapshot } from '../../shared/match.ts';
import { arenaShareOrigin, normalizePeerCode, validPeerInvite } from '../../shared/peerInvite.ts';
import { normalizeRoomCode } from '../../shared/protocol.ts';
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
  let room: { code?: string; link?: string; playerId: string } | undefined;
  let snapshot: Snapshot | undefined;
  let inviting = false;

  function write(node: HTMLElement, value: string) {
    if (node.textContent !== value) node.textContent = value;
  }
  function makeSeat(player?: PlayerSnap, self = false) {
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
      name.textContent = bilingual('空位', 'Open slot');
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
    name.textContent = player.name;
    if (self) {
      const badge = document.createElement('span');
      badge.className = 'room-self';
      badge.textContent = bilingual('你', 'You');
      identity.append(badge);
    }
    const details = document.createElement('small');
    const heroName = hero?.name.split(' · ');
    details.textContent = [heroName && bilingual(heroName[0], heroName[1] ?? heroName[0]), player.bot && 'Bot'].filter(Boolean).join(' · ');
    if (details.textContent) identity.append(details);
    return seat;
  }
  function renderRoster() {
    if (!snapshot || !room) return;
    const seats = TEAM_CAPACITY[snapshot.layout];
    const humans = snapshot.players.filter(player => !player.bot).length;
    const count = `${humans}/${seats.A + seats.B}`;
    const phase = snapshot.phase === 'waiting' ? bilingual('等待对手', 'Waiting for an opponent')
      : snapshot.phase === 'countdown' ? bilingual('即将开局', 'Starting soon')
      : snapshot.phase === 'live' ? bilingual('对局进行中', 'Match in progress') : bilingual('对局结束', 'Match over');
    write(state, bilingual(`${phase} · 玩家 ${count}`, `${phase} · ${count} players`));
    waitingNote.hidden = snapshot.phase !== 'waiting';
    const key = JSON.stringify([getLanguage(), room.playerId, snapshot.layout,
      snapshot.players.map(p => [p.id, p.name, p.char, p.team, p.bot])]);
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
      const cards = members.map(player => {
        const seat = makeSeat(player, player.id === room!.playerId);
        if (joined.includes(player)) seat.classList.add('just-joined');
        return seat;
      });
      while (cards.length < seats[team]) cards.push(makeSeat());
      sides[index].replaceChildren(...cards);
    }
    roster.hidden = false;
  }
  function render() {
    card.hidden = !room;
    byId('pause').classList.toggle('inviting', inviting);
    field.textContent = inviting ? bilingual('进入战场', 'Enter battlefield') : bilingual('继续', 'Resume');
    ticket.hidden = !room?.code && !room?.link;
    codeButton.classList.toggle('hidden', !room?.code);
    codeButton.previousElementSibling?.classList.toggle('hidden', !room?.code);
    codeButton.textContent = room?.code ?? '';
    codeButton.setAttribute('aria-label', bilingual(`复制房间码 ${room?.code ?? ''}`, `Copy room code ${room?.code ?? ''}`));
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
  codeButton.onclick = () => void copy(room?.code);
  linkButton.onclick = () => void copy(room?.link);
  render();
  return {
    open(next: typeof room, inviteFirst = false) {
      room = next; inviting = !!room && inviteFirst; snapshot = undefined; rosterKey = ''; previousHumans = undefined;
      clearTimeout(announcementTimer); write(arrivals, '');
      roster.hidden = true; status.textContent = ''; manual.value = '';
      manual.classList.add('hidden'); render();
    },
    focus() { (room?.code ? codeButton : room?.link ? linkButton : field).focus(); },
    playing() { if (inviting) { inviting = false; render(); } },
    update(next: Snapshot) {
      snapshot = next;
      if (!byId('pause').classList.contains('hidden')) renderRoster();
    },
    render,
  };
}
