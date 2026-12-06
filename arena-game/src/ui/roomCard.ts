import { bilingual } from '../../../shared-client/i18n.ts';
import { TEAM_CAPACITY } from '../../shared/content.ts';
import type { Snapshot } from '../../shared/match.ts';
import { arenaShareOrigin, normalizePeerCode, validPeerInvite } from '../../shared/peerInvite.ts';
import { normalizeRoomCode } from '../../shared/protocol.ts';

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
  const sides = roster.querySelectorAll<HTMLElement>('.room-team span');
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
  function renderRoster() {
    if (!snapshot || !room) return;
    const seats = TEAM_CAPACITY[snapshot.layout];
    const humans = snapshot.players.filter(player => !player.bot).length;
    const count = `${humans}/${seats.A + seats.B}`;
    const phase = snapshot.phase === 'waiting' ? bilingual('等待对手', 'Waiting for an opponent')
      : snapshot.phase === 'countdown' ? bilingual('即将开局', 'Starting soon')
      : snapshot.phase === 'live' ? bilingual('对局进行中', 'Match in progress') : bilingual('对局结束', 'Match over');
    write(state, bilingual(`${phase} · 玩家 ${count}`, `${phase} · ${count} players`));
    for (const [index, team] of (['A', 'B'] as const).entries()) {
      const names = snapshot.players.filter(player => player.team === team).map(player =>
        player.id === room!.playerId ? bilingual(`${player.name}（你）`, `${player.name} (you)`) : player.name);
      while (names.length < seats[team]) names.push(bilingual('空位', 'Open slot'));
      write(sides[index], names.join(' · '));
    }
    roster.hidden = false;
  }
  function render() {
    card.hidden = !room;
    byId('pause').classList.toggle('inviting', inviting);
    field.textContent = inviting ? bilingual('进入战场', 'Enter battlefield') : bilingual('继续', 'Resume');
    codeButton.classList.toggle('hidden', !room?.code);
    codeButton.previousElementSibling?.classList.toggle('hidden', !room?.code);
    codeButton.textContent = room?.code ?? '';
    codeButton.setAttribute('aria-label', bilingual(`复制房间码 ${room?.code ?? ''}`, `Copy room code ${room?.code ?? ''}`));
    codeButton.dataset.action = bilingual('复制', 'Copy');
    linkButton.classList.toggle('hidden', !room?.link);
    linkButton.textContent = bilingual('复制邀请链接', 'Copy invite link');
    if (room && !snapshot) state.textContent = bilingual('房间已连接', 'Room connected');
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
      room = next; inviting = !!room && inviteFirst; snapshot = undefined;
      roster.hidden = true; status.textContent = ''; manual.value = '';
      manual.classList.add('hidden'); render();
    },
    focus() { (room?.code ? codeButton : linkButton).focus(); },
    playing() { if (inviting) { inviting = false; render(); } },
    update(next: Snapshot) {
      snapshot = next;
      if (!byId('pause').classList.contains('hidden')) renderRoster();
    },
    render,
  };
}
