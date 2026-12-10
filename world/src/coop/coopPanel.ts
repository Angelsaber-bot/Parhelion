import { bilingual, onLanguageChange } from '../../../shared-client/i18n/i18n';
import { COMPANIONS, type CompanionId } from '../companions/contracts';
import { companionPortrait, wandererPortrait } from '../ui/companionArt';
import { connectionNotice } from './connectionNotice';
import { newRoomCode, normalizeRoomCode } from './coopProtocol';
import type { CoopIntent, CoopOwnership, CoopStatus } from './coopSession';

type Copy = [string, string];
export interface CoopPanelOptions {
  status(): {
    status: CoopStatus; detail?: string; ownership: CoopOwnership; code: string | null; host: boolean;
    partner: string; partnerCompanion?: string; companion: CompanionId | null;
  };
  join(code: string, intent: CoopIntent): void;
  leave(): void;
  toPartner(): string | null;
  canOpen(): boolean;
}

const STATUS_TEXT: Record<CoopStatus, Copy> = {
  idle: ['个人世界', 'Personal World'], connecting: ['正在连接', 'Connecting'],
  waiting: ['等待队友', 'Waiting for a guest'], paired: ['已连接', 'Connected'],
  reconnecting: ['正在重新连接', 'Reconnecting'], closed: ['连接已结束', 'Session ended'],
  error: ['连接失败，请检查房间码后重试', 'Connection failed. Check the code and try again.'],
};

export function inviteLink(code: string, href = location.href) {
  const url = new URL(href);
  const relay = url.searchParams.get('coop');
  url.search = '';
  if (relay) url.searchParams.set('coop', relay);
  url.hash = '';
  url.searchParams.set('room', code);
  return url.toString();
}

const NAME_KEY = 'parhelion.world.coop.name.v1';
function readName() {
  try { return (localStorage.getItem(NAME_KEY) || '').trim().slice(0, 24); }
  catch { return ''; }
}
function button(id: string) {
  const el = document.createElement('button');
  el.type = 'button'; el.id = 'world-coop-' + id;
  return el;
}

function memberRow() {
  const root = document.createElement('li'), portrait = document.createElement('img');
  const identity = document.createElement('div'), name = document.createElement('strong');
  const detail = document.createElement('small'), role = document.createElement('span');
  portrait.alt = ''; portrait.loading = 'lazy'; portrait.width = portrait.height = 54;
  identity.append(name, detail); root.append(portrait, identity, role);
  return {
    root,
    render(label: string, badge: string, active?: string | null, vacant = false) {
      name.textContent = label; role.textContent = badge; role.hidden = !badge;
      root.classList.toggle('vacant', vacant);
      const servant = COMPANIONS.find(person => person.id === active);
      detail.textContent = servant ? bilingual(servant.name + '同行', 'With ' + servant.nameEn) : '';
      detail.hidden = !servant;
      portrait.hidden = vacant;
      if (!vacant) {
        const src = servant ? companionPortrait(servant.id) : wandererPortrait;
        if (portrait.getAttribute('src') !== src) portrait.src = src;
      }
    },
  };
}

export function createCoopPanel(options: CoopPanelOptions) {
  const root = document.createElement('dialog'); root.id = 'world-coop'; root.dataset.i18nIgnore = '';
  const header = document.createElement('header'), scope = document.createElement('p'), title = document.createElement('h2');
  const close = button('close'); close.className = 'coop-back'; close.autofocus = true;
  title.id = 'world-coop-title'; root.setAttribute('aria-labelledby', title.id);
  header.append(scope, title, close);

  const body = document.createElement('div'); body.className = 'coop-body';
  const party = document.createElement('section'), label = document.createElement('h3'), count = document.createElement('span');
  const heading = document.createElement('div'); heading.className = 'coop-heading'; heading.append(label, count);
  const roster = document.createElement('ol'); roster.className = 'coop-roster';
  const own = memberRow(), other = memberRow(); roster.append(own.root, other.root);
  const nameLabel = document.createElement('label'), nameCaption = document.createElement('span'), name = document.createElement('input');
  let displayName = readName();
  name.maxLength = 24; name.value = displayName; name.autocomplete = 'off'; name.id = 'world-coop-name';
  nameLabel.append(nameCaption, name); party.append(heading, roster, nameLabel);

  const actions = document.createElement('section'); actions.className = 'coop-actions';
  const actionTitle = document.createElement('h3'), status = document.createElement('p');
  status.id = 'world-coop-status'; status.setAttribute('role', 'status');
  const connecting = document.createElement('progress'); connecting.className = 'coop-connecting';
  const create = button('create'), join = button('join'), input = document.createElement('input');
  const joinRow = document.createElement('form'), joinLabel = document.createElement('label'), joinFields = document.createElement('div');
  input.id = 'world-coop-input'; input.maxLength = 8; input.autocomplete = 'off'; input.spellcheck = false;
  input.setAttribute('autocapitalize', 'characters'); joinLabel.htmlFor = input.id; join.type = 'submit';
  joinFields.append(input, join); joinRow.append(joinLabel, joinFields);

  const share = document.createElement('div'); share.className = 'coop-share';
  const code = document.createElement('strong'), codeTitle = document.createElement('small');
  code.id = 'world-coop-code';
  const copy = button('copy'), copyCode = button('copy-code'), copies = document.createElement('div');
  copies.append(copyCode, copy); share.append(codeTitle, code, copies);
  const manual = document.createElement('input'); manual.readOnly = true; manual.hidden = true;
  const travel = button('to-partner'), leave = button('leave'), note = document.createElement('p');
  note.setAttribute('role', 'status'); note.className = 'coop-feedback';
  actions.append(actionTitle, status, connecting, create, joinRow, share, manual, travel, leave, note); body.append(party, actions);
  const rules = document.createElement('footer');
  root.append(header, body, rules); document.body.append(root);

  const hud = document.createElement('div'); hud.id = 'world-party-status'; hud.className = 'hud';
  hud.dataset.i18nIgnore = ''; hud.hidden = true; document.body.append(hud);
  let message: Copy | null = null, disposed = false, generation = 0;
  function render() {
    const s = options.status(), paired = s.status === 'paired';
    const pending = s.status === 'connecting' || s.status === 'reconnecting';
    const returning = s.ownership === 'returning';
    const live = paired || s.status === 'waiting' || pending || returning;
    const hosting = s.ownership === 'hosting' || (paired && s.host);
    const visiting = s.ownership === 'visiting';
    const world = returning ? bilingual('返回个人世界', 'Returning to your World')
      : visiting ? bilingual('正在做客', 'Visiting a World')
      : hosting ? bilingual('我的房间', 'Hosting your World') : bilingual('我的世界', 'Your World');
    hud.hidden = !live;
    const hudText = pending ? bilingual(...STATUS_TEXT[s.status]) : world + (paired ? ' · ' + s.partner : '');
    if (!hud.hidden && hud.textContent !== hudText) hud.textContent = hudText;
    if (!root.open) return;
    scope.textContent = world;
    title.textContent = bilingual('双人同行', 'World co-op');
    close.textContent = bilingual('返回', 'Back');
    label.textContent = bilingual('队伍成员', 'Party'); count.textContent = (paired ? '2' : '1') + ' / 2';
    nameCaption.textContent = bilingual('你的显示名称', 'Your display name'); name.placeholder = bilingual('旅行者', 'Traveler');
    own.render(displayName || name.placeholder, visiting ? bilingual('访客 · 你', 'Guest · You') :
      hosting ? bilingual('房主 · 你', 'Host · You') : bilingual('你', 'You'), s.companion);
    other.render(paired ? s.partner : bilingual('空位', 'Open seat'), paired ? (hosting ? bilingual('访客','Guest') : bilingual('房主','Host')) : '', s.partnerCompanion, !paired);
    actionTitle.textContent = live ? bilingual('当前房间', 'Current room') : bilingual('与好友同行', 'Play with a friend');
    status.textContent = returning ? world : (s.detail && (s.status === 'error' || s.status === 'closed'))
      ? connectionNotice(s.detail) : bilingual(...STATUS_TEXT[s.status]);
    status.dataset.state = s.status; status.hidden = s.status === 'idle';
    connecting.hidden = !pending; connecting.setAttribute('aria-label', status.textContent);
    create.textContent = bilingual('创建房间', 'Host a room'); create.hidden = live;
    joinRow.hidden = live; joinLabel.textContent = bilingual('好友的房间码', 'Friend’s room code');
    input.placeholder = bilingual('五位房间码', '5-letter code'); join.textContent = bilingual('加入', 'Join');
    share.hidden = !(live && !pending && !returning && s.code); code.textContent = s.code ?? '';
    codeTitle.textContent = bilingual('房间码', 'Room code');
    copyCode.textContent = bilingual('复制房间码', 'Copy code'); copy.textContent = bilingual('复制邀请链接', 'Copy invite');
    travel.hidden = !paired || returning; travel.textContent = bilingual('传送至队友', 'Travel to partner');
    leave.hidden = !live || returning;
    leave.textContent = pending ? bilingual('取消连接', 'Cancel connection') : hosting ? bilingual('关闭房间', 'Close room') : bilingual('回到个人世界', 'Return to my World');
    note.textContent = message ? bilingual(...message) : ''; note.hidden = !message;
    rules.textContent = bilingual('任务与解锁进度各自保存。结束访问后，你会回到出发的位置。', 'Each player keeps their quest progress and unlocks. Return to the spot where you left your own World.');
  }
  function connect(code: string, intent: CoopIntent) {
    generation++; message = null; manual.hidden = true;
    options.join(code, intent); render();
  }
  create.onclick = () => connect(newRoomCode(), 'host');
  joinRow.onsubmit = event => {
    event.preventDefault(); const room = normalizeRoomCode(input.value);
    if (!room) {
      message = ['请输入五位房间码，不能含有 I、O、0 或 1。', 'Enter a five-character code without I, O, 0 or 1.'];
      input.setAttribute('aria-invalid', 'true'); render(); input.focus(); return;
    }
    connect(room, 'visit');
  };
  input.oninput = () => { input.removeAttribute('aria-invalid'); message = null; render(); };
  name.onchange = () => {
    displayName = name.value.trim(); name.value = displayName;
    try { localStorage.setItem(NAME_KEY, displayName); } catch { /* Session name still applies. */ }
    render();
  };
  async function copyValue(link: boolean) {
    const s = options.status(); if (!s.code) return;
    const value = link ? inviteLink(s.code) : s.code, epoch = generation;
    try {
      await navigator.clipboard.writeText(value);
      if (disposed || epoch !== generation || options.status().code !== s.code) return;
      message = link ? ['邀请链接已复制', 'Invite link copied'] : ['房间码已复制', 'Room code copied'];
    } catch {
      if (disposed || epoch !== generation || options.status().code !== s.code) return;
      manual.hidden = false; manual.value = value; manual.setAttribute('aria-label', bilingual('复制邀请', 'Copy invitation'));
      manual.focus(); manual.select();
      message = ['请复制选中的文字', 'Copy the selected text'];
    }
    render();
  }
  copy.onclick = () => void copyValue(true); copyCode.onclick = () => void copyValue(false);
  travel.onclick = () => { const why = options.toPartner(); if (why) { message = [why, why]; render(); } else root.close(); };
  leave.onclick = () => { generation++; manual.hidden = true; message = null; options.leave(); render(); };
  close.onclick = () => root.close();
  root.addEventListener('close', () => { generation++; manual.hidden = true; message = null; });
  for (const type of ['click','mousedown','keydown','keyup','wheel']) root.addEventListener(type, event => event.stopPropagation());
  const unsubscribe = onLanguageChange(() => { message = null; render(); });
  return {
    root, render,
    get name() { return displayName; },
    get open() { return root.open; },
    show() { if (!options.canOpen() || disposed || root.open) return false; root.showModal(); render(); return true; },
    close() { if (root.open) root.close(); },
    dispose() { disposed = true; unsubscribe(); root.remove(); hud.remove(); },
  };
}
