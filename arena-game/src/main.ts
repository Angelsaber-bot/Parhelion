import { soloDifficulty, saveSoloDifficulty } from './ui/soloDifficulty.ts';
import { heroFromWorld, worldReturnHref } from './worldLink.ts';
import {heroIcon} from './ui/heroIcon.ts';
import {mountLobbyShell,mountMultiplayerLobby,heroShell,modeShell} from './ui/lobbyShell.ts';
import { prepareWorldHeroes } from './player/worldHero.ts';
import { showWeaponThumbnail } from './ui/weaponThumbnails.ts';
import { HeroPreview } from './ui/heroPreview.ts';
import rangeThumb from './assets/maps/range.webp';
import homewardThumb from './assets/maps/homeward.jpg';
import { arenaMatchBriefing, arenaControlHints, arenaPauseLabel } from './ui/matchBriefing.ts';
import { bilingual, getLanguage, createLanguageToggle, localizeDom, localizedName, localizeText, onLanguageChange } from '../../shared-client/i18n/i18n.ts';
import { ResultsBoard, syncResultsBoardLayers } from './ui/resultsBoard.ts';
import { openRoomLoadout } from './ui/roomLoadout.ts';
import { mountRoomCard, readRoomInvitation } from './ui/roomCard.ts';
import { getMap, MAPS, mapIdOf } from '../shared/maps/arenaMap.ts';
import { CHARACTERS, PLAYABLE_HERO_INDICES, playableHero, ABILITIES, WEAPONS, weaponIndex, type TeamLayout } from '../shared/content.ts';
import { DEFAULT_PORT, PUBLIC_SERVER, RULES_VERSION, ROOM_NOT_OPEN, ROOM_CODE_IN_USE, ROOM_NO_SEAT, newRoomCode, normalizeRoomCode, type JoinOptions, type RoomAction } from '../shared/protocol.ts';
import { PEER_CODE_IN_USE, arenaShareOrigin, createPeerInvite, normalizePeerCode, peerInviteUrl, validPeerInvite } from '../shared/peerInvite.ts';
import { sfx } from './audio/audio.ts';
import { Controls } from './input/controls.ts';
import { mountGameCameraPreview } from './ui/gameCameraPreview.ts';
import { mountGestureControls } from './ui/gestureControls.ts';
import { HumanDemo } from './player/humanDemo.ts';
import { ACTIONS, SettingsStore, createSettingsPanel } from '../../shared-client/settings/settings.ts';
import '../../shared-client/settings/settings.css';
import { Game } from './game.ts';
import { Hud } from './ui/hud.ts';
import { LoadoutStore, loadoutCards, displayWeaponName, UTILITY_INFO, utilityCharges, utilityCooldownSeconds } from './ui/loadout.ts';
import { UTILITY_IDS } from '../shared/content.ts';
import {readSkinSelection,withSkinSelection} from './cosmetics/skinSelection.ts';
import {initialGraphics,mountGraphicsControl} from './rendering/graphics.ts';
import {FrameGate,worldRenderVisible} from './rendering/renderScheduling.ts';
import { ArenaScene } from './rendering/scene.ts';
import { LobbyPreload } from './rendering/lobbyPreload.ts';
import { joinOnline, startOffline, startRange, type Session } from './network/session.ts';
import { postStats } from './network/stats.ts';
import { LobbyRoomPlacement, ROOM_ROUTE_CACHE_MS } from './network/roomPlacement.ts';
import { trackTrainingUpload } from './network/trainingReceipts.ts';
import { matchPolicies, submitTraining } from './network/training.ts';
import { RANGE_MAP_ID } from '../shared/maps/trainingRange.ts';
import { GUN_IDS, MELEE_IDS, type Loadout, type UtilityId } from '../shared/content.ts';
import asterThumb from './assets/maps/aster.jpg';
import sakuraThumb from './assets/maps/sakura.jpg';
import blackflagThumb from './assets/maps/blackflag.jpg';
import frostcourtThumb from './assets/maps/frostcourt.jpg';
import camlannThumb from './assets/maps/camlann.jpg';
import lishanThumb from './assets/maps/lishan.jpg';
import suntempleThumb from './assets/maps/suntemple.jpg';
import orleansThumb from './assets/maps/orleans.jpg';

const MAP_THUMBS: Record<string, string> = { [RANGE_MAP_ID]:rangeThumb, homeward:homewardThumb, aster: asterThumb, sakura: sakuraThumb, blackflag: blackflagThumb, frostcourt: frostcourtThumb, camlann: camlannThumb, lishan: lishanThumb, suntemple: suntempleThumb, orleans: orleansThumb };

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);
const hash = new URLSearchParams(location.hash.slice(1));
const directInvite = hash.get('peer');
const guestInvite = validPeerInvite(directInvite) ? directInvite : normalizePeerCode(location.hash.slice(1)) ?? undefined;
const invitedRoom = normalizeRoomCode(params.get('room'));
let hostInvite: string | undefined;
const canvas = $<HTMLCanvasElement>('view');
const graphicsStorage=(()=>{try{return localStorage;}catch{return undefined;}})();
const graphicsQuality=initialGraphics(params,graphicsStorage);
const scene = new ArenaScene(canvas,graphicsQuality);
// Preserve reusable effects in the back/forward cache; release only on final page exit.
addEventListener('pagehide', (event) => { if (!event.persisted) {scene.disposeCombatEffects();heroPreview?.dispose();} });
ACTIONS.arena.find(a=>a.id==='shield')!.label='角色技能 / Hero ability';
const settings = new SettingsStore('arena');
const loadoutStore = new LoadoutStore();
const controls = new Controls(canvas, settings);
controls.force = params.has('test');
(window as unknown as { arena: unknown }).arena = { controls, scene, get game() { return game; } };
const hud = new Hud();
let game: Game | null = null;
let endTitleSource = '';
let rematchRequested = false;
let errorSource: () => string = () => '';
let pointerLockFailed = false;
const pointerLockNote = document.createElement('p'); pointerLockNote.id = 'pointer-lock-note'; pointerLockNote.className = 'muted'; pointerLockNote.hidden = true; pointerLockNote.setAttribute('role', 'status');
$('resume').before(pointerLockNote);
function renderPointerLockNote() {
  pointerLockNote.hidden = !pointerLockFailed;
  pointerLockNote.textContent = pointerLockFailed ? bilingual('浏览器未锁定鼠标。点击继续重试，或返回大厅。', 'Mouse capture was not granted. Click Continue to retry, or return to the lobby.') : '';
}
const resultsBoard = new ResultsBoard();
// The range is offline too; any other value still falls back to the plain offline lobby.
let mode: 'offline' | 'online' | 'range' = params.get('mode') === 'range' ? 'range' : (guestInvite || invitedRoom || params.get('mode') === 'online' ? 'online' : 'offline');
const playerTeam = () => mode === 'online' ? 'auto' as const : 'A' as const;
const matchMode = () => mode === 'online' ? 'online' as const : 'offline' as const;
const settingsPanel = createSettingsPanel(settings, {
  onOpen() {
    controls.blocked = true; controls.clearAll();
    if (game && !game.online) game.setPaused(true);
    if (document.pointerLockElement) document.exitPointerLock();
  },
  onClose() { controls.blocked = false; controls.clearAll(); },
});
mountGraphicsControl($('arena-settings'),graphicsQuality,quality=>{ scene.setQuality(quality); warmLobbyAssets(); },graphicsStorage);
let cameraSession: AbortController | undefined;
const gestureUI = mountGestureControls($('arena-settings'), $('hud'), (enabled, dual) => {
  if (!enabled) { stopGestureCamera(); return; }
  void openGestureCamera(dual);
}, profile => controls.setFourFingerThresholds(profile), profile => {
  controls.configureMotion(profile.motion);
  controls.configureStick(profile.stick, profile.centers);
  controls.setPoseTemplates(profile.Left, profile.Right);
  controls.setFourFingerThresholds(profile.fire);
});
const gameCameraPreview = mountGameCameraPreview(gestureUI.camera.box, $('feed'));
function stopGestureCamera() {
  gameCameraPreview.setStream(null);
  const previous = cameraSession;
  cameraSession = undefined;
  if (previous) {
    previous.abort();
    controls.setHandAim(false);
    scene.resetCameraBudget();
  }
  gestureUI.setStatus('off');
}
async function openGestureCamera(dual: boolean) {
  stopGestureCamera();
  const session = new AbortController();
  cameraSession = session;
  gestureUI.setStatus('starting');
  const fail = (error: unknown) => {
    if (cameraSession !== session) return;
    stopGestureCamera();
    gestureUI.setStatus('error', error instanceof Error ? error.name : 'model');
  };
  try {
    const { startHandTracking } = await import('./input/handTracking.ts');
    if (session.signal.aborted) return;
    controls.setHandAim(true, dual);
    let gotFrame = false;
    await startHandTracking((points, timestamp, aspect, world, left, inference) => {
      if (cameraSession !== session) return;
      gotFrame = true;
      if (dual) gestureUI.observeDual(points, left ?? null, timestamp);
      if (game && !game.ended && !settingsPanel.open) scene.observeCameraLatency(performance.now() - timestamp, points?.length === 21);
      else scene.resetCameraBudget();
      gestureUI.setStatus(points || left ? 'tracking' : 'searching');
      if (settingsPanel.open) gestureUI.setHand(points, aspect, timestamp, world, left, inference);
      if (game && !game.ended && !game.paused && game.playerAlive && !settingsPanel.open) {
        controls.handFrame(points, timestamp, aspect, world);
        controls.leftFrame(left ?? null, timestamp, aspect);
      } else controls.clearGestureInput();
    }, fail, session.signal, gestureUI.showPreview, capturedAt => {
      if (cameraSession === session && game && !game.ended && !game.paused && game.playerAlive && !settingsPanel.open) {
        controls.handCaptureStarted(capturedAt);
      }
    }, dual, gestureUI.camera.options, (track, video) => {
      gestureUI.attachCamera(track, video);
      gameCameraPreview.setStream(video.srcObject as MediaStream);
    });
    if (cameraSession === session && !gotFrame) gestureUI.setStatus('searching');
  } catch (error) { fail(error); }
}
addEventListener('pagehide', stopGestureCamera);
document.addEventListener('visibilitychange', () => { if (document.hidden && cameraSession) stopGestureCamera(); });
controls.onSettings = () => { if (!starting && !pageExited) settingsPanel.show(); };
$('settings-lobby').onclick = () => { if (!starting && !game && !pageExited) settingsPanel.show(); };
$('settings-pause').onclick = () => { if (game && !game.ended && !starting && !pageExited && !$('pause').classList.contains('hidden')) settingsPanel.show(); };
function renderControlHints() {
  const k = (action: string) => settings.label(action);
  const abilityLabel=bilingual('角色技能','Hero ability');ACTIONS.arena.find(a=>a.id==='shield')!.label=abilityLabel;
  const abilityRow=document.querySelector<HTMLElement>('#arena-settings [data-bind="shield"]')?.closest('.settings-bindings > div');
  if(abilityRow){abilityRow.setAttribute('data-no-i18n','');abilityRow.querySelector('span')!.textContent=abilityLabel;abilityRow.querySelectorAll<HTMLButtonElement>('[data-bind]').forEach(button=>button.setAttribute('aria-label',`${abilityLabel} ${button.dataset.slot==='primary'?bilingual('主按键','primary binding'):bilingual('副按键','secondary binding')}`));abilityRow.querySelector('[data-clear]')!.setAttribute('aria-label',bilingual('移除角色技能副按键','Remove hero ability secondary binding'));}
  $('control-hints').textContent = arenaControlHints(k, matchMode());
  const abilityKey=document.querySelector<HTMLElement>('#hero-detail .ability-heading > kbd');if(abilityKey)abilityKey.textContent=k('shield');
  const abilityDescription=document.querySelector<HTMLElement>('[data-ability-description]');
  if(abilityDescription){const ability=ABILITIES[abilityDescription.dataset.abilityDescription as keyof typeof ABILITIES];abilityDescription.textContent=bilingual(ability.description,ability.english).replace(/\bQ\b/g,k('shield'));}
  $('dash').querySelector('kbd')!.textContent = k('dash'); $('shield').querySelector('kbd')!.textContent = k('shield'); $('utility').querySelector('kbd')!.textContent = k('throw'); $('loadout').querySelectorAll<HTMLElement>('[data-utility-key]').forEach((el) => el.textContent = k('throw'));
  $('wslots').querySelectorAll('kbd').forEach((el, i) => el.textContent = k(`weapon${i + 1}`));
  $('loadout').querySelectorAll<HTMLElement>('[data-slot-key]').forEach((el) => el.textContent = k(`weapon${Number(el.dataset.slotKey) + 1}`));
  $('end-score-hint').textContent = bilingual('按 S 查看计分板；再次按 S 或 Esc 关闭。', 'Press S to view scores; press S again or Esc to close.');
}
function renderResultsBoard() {
  controls.resultsScoreboard = resultsBoard.open;
  syncResultsBoardLayers(resultsBoard.open, $('hud'), $('endcard'));
  $('endscores').textContent = bilingual('查看计分板 (S)', 'View scoreboard (S)');
  $<HTMLButtonElement>('rematch').disabled = rematchRequested;
  $('rematch').textContent = rematchRequested ? bilingual('正在开始新一局…', 'Starting a fresh round…') : bilingual('再来一局', 'Play again');
}
$('endscores').onclick = () => { resultsBoard.toggle(); renderResultsBoard(); };
$('scoreboard').addEventListener('click', (event) => {
  if ((event.target as Element).closest('[data-close-scores]')) { resultsBoard.close(); renderResultsBoard(); $('endscores').focus(); }
});
addEventListener('keydown', (event) => {
  const target = event.target as HTMLElement | null;
  const editing = !!target && (['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName) || target.isContentEditable);
  if (settingsPanel.open || !resultsBoard.key(event.code, event.repeat, editing, event.ctrlKey || event.metaKey || event.altKey)) return;
  event.preventDefault(); renderResultsBoard();
  if (!resultsBoard.open) $('endscores').focus();
});
settings.subscribe(renderControlHints); renderControlHints();


// ---------- lobby ----------

const saved = (() => { try { const raw = JSON.parse(localStorage.getItem('arena-lobby') ?? '{}'); return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}; } catch { return {}; } })();
const difficultySelect = $<HTMLSelectElement>('solo-difficulty');
difficultySelect.value = soloDifficulty(saved.difficulty);
difficultySelect.onchange = () => saveSoloDifficulty(localStorage, soloDifficulty(difficultySelect.value));
const trainingConsent = $<HTMLInputElement>('record-human-demo');
try { trainingConsent.checked = localStorage.getItem('arena-training-opt-in') === 'yes'; } catch { /* storage unavailable */ }
trainingConsent.onchange = () => { try { localStorage.setItem('arena-training-opt-in', trainingConsent.checked ? 'yes' : 'no'); } catch { /* storage unavailable */ } };
let char = typeof saved.heroId==='string' && CHARACTERS.some(c=>c.id===saved.heroId) ? CHARACTERS.findIndex(c=>c.id===saved.heroId) : Number.isInteger(saved.char) && CHARACTERS[saved.char] ? saved.char : 0;
char = playableHero(heroFromWorld(params) ?? char);
let practiceMap = RANGE_MAP_ID;
let mapId = mapIdOf(params.get('map') ?? saved.map);
// Opened from the World's Echo Hall: offer the way back in the lobby, pause menu and results.
const worldReturn = worldReturnHref(params);
if (worldReturn) {
  const back = $<HTMLAnchorElement>('to-world');
  back.href = worldReturn;
  back.classList.remove('hidden');
  for (const id of ['pause-world', 'end-world']) {
    const button = $(id);
    button.classList.remove('hidden');
    button.onclick = () => { game?.stop(); location.assign(worldReturn); };
  }
}
const skins = readSkinSelection(saved);
const nameInput = $<HTMLInputElement>('name');
nameInput.value = typeof saved.name === 'string' ? saved.name.trim() : '';
const nameRequired = () => bilingual('请先输入你的名字。', 'Enter your name before starting.');
nameInput.addEventListener('input', () => {
  if (errorSource === nameRequired && nameInput.value.trim()) showError('');
});
// Local/LAN pages default to the Colyseus server next to them; the public (https) site defaults to the
// Cloudflare Worker, and ignores a remembered plain ws:// address that an https page can't open anyway.
const localHost = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1)|\.local$/.test(location.hostname) || !location.hostname;
const savedServer = location.protocol === 'https:' && String(saved.server ?? '').startsWith('ws://') ? undefined : saved.server;
$<HTMLInputElement>('server').value = params.get('server') ?? savedServer ?? (localHost ? `ws://${location.hostname || 'localhost'}:${DEFAULT_PORT}` : PUBLIC_SERVER);
const roomInput = $<HTMLInputElement>('room-code');
roomInput.value = guestInvite ? normalizePeerCode(guestInvite) ?? location.href : invitedRoom ?? normalizeRoomCode(saved.room) ?? '';
const roomCard = mountRoomCard();
const roomError = $('room-error');
function renderRoomError(invalid: boolean) {
  roomInput.setAttribute('aria-invalid', String(invalid));
  roomError.hidden = !invalid;
  roomError.textContent = !invalid ? '' : bilingual('请检查邀请链接或房间码。P2P 为 6 位数字，服务器为 5 位字母或数字，不含 O、0、I、1。', 'Check the invite link or code. P2P uses 6 digits. Server codes use 5 characters (no O, 0, I or 1).');
}
roomInput.addEventListener('input', () => renderRoomError(false));
$('room-join').onclick = () => {
  const invitation = readRoomInvitation(roomInput.value, new URL(location.href));
  if (!invitation) { renderRoomError(true); roomInput.focus(); return; }
  const { transport, code } = invitation;
  if (code.length <= 6) roomInput.value = code;
  renderRoomError(false);
  if (peerMode.value !== transport) {
    peerMode.value = transport;
    peerMode.dispatchEvent(new Event('change'));
  }
  void startMatch('join', transport === 'direct' ? code : undefined);
};
roomInput.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); $('room-join').click(); }
});
$('room-new').onclick = () => {
  showMultiplayerLobby(false);
  lobbyShell.show('battlefield', true);
  renderPeerRoom();
};
$('room-quick').onclick = () => {
  roomInput.value = '';
  renderRoomError(false);
  void startMatch('quick');
};
const peerMode = $<HTMLSelectElement>('peer-mode');
const peerLink = $<HTMLInputElement>('peer-link');
const loadPeerSession = () => import('./network/peerSession.ts');
const deployAction = $('play').parentElement!;
const deployHome = deployAction.parentElement!;
if (guestInvite) peerMode.value = 'direct';
function isDirect() { return mode === 'online' && peerMode.value === 'direct'; }
function peerCode() {
  return hostInvite ??= createPeerInvite();
}
function directLink() { return peerInviteUrl(peerCode(), new URL(location.href), mapId); }

function renderPeerRoom() {
  const active = isDirect();
  if (active) void loadPeerSession().catch(() => {});
  roomInput.placeholder = bilingual('房间码或邀请链接', 'Room code or invite link');
  renderRoomError(!roomError.hidden);
  const play = $('play');
  $('solo-difficulty-field').classList.toggle('hidden', mode !== 'offline');
  play.classList.toggle('hidden', mode === 'online');
  play.querySelector('span')!.textContent = mode === 'range' ? bilingual('开始练习', 'Start practice') : bilingual('开始战斗', 'Start match');
  const hallOpen = !$('multiplayer-lobby').hidden;
  const actionContainer = !hallOpen ? deployHome : active ? $('peer-room') : document.querySelector('.room-field')!;
  if (deployAction.parentElement !== actionContainer) {
    actionContainer.insertBefore(deployAction, hallOpen && active ? $('peer-share-row') : null);
  }
  $('peer-mode-label').textContent = bilingual('建房方式', 'Host connection');
  peerMode.options[0].text = bilingual('公网服务器', 'Public server');
  peerMode.options[1].text = bilingual('P2P 好友直连', 'P2P private match');
  $('peer-room').classList.toggle('hidden', !active);
  document.querySelector('.server-field')?.classList.toggle('hidden', active);
  $('room-quick').classList.toggle('hidden', active);
  $('peer-share-row').classList.toggle('hidden', !!guestInvite);
  $('peer-instructions').textContent = guestInvite
    ? (normalizePeerCode(guestInvite)
      ? bilingual(`已打开房间 ${guestInvite} 的邀请。`, `Invitation to room ${guestInvite}.`)
      : bilingual('已填好好友邀请。点击「加入房间」，如果房主还没开房，会等待最多 90 秒。', 'Your invite is filled in. Choose “Join room” to connect. You can wait up to 90 seconds for the host.'))
    : bilingual('开房后，把画面上的 6 位数字告诉好友。', 'Open a room, then give your friend the 6 digits on screen.');
  $('peer-share').textContent = bilingual('复制邀请', 'Copy invite');
  $('peer-fallback').textContent = bilingual('切换到服务器房', 'Switch to server room');
  peerLink.setAttribute('aria-label', bilingual('直连邀请链接', 'Direct invite link'));
  if (active && !guestInvite) peerLink.value = directLink();
}

$('peer-share').onclick = async () => {
  const target = $('peer-status');
  try {
    await navigator.clipboard.writeText(directLink());
    target.textContent = bilingual('邀请链接已复制', 'Invite link copied');
  } catch {
    peerLink.focus(); peerLink.select();
    target.textContent = bilingual('链接已选中，请复制', 'Link selected. Copy it to share.');
  }
};
$('peer-fallback').onclick = () => {
  const joining = !!guestInvite || !!normalizePeerCode(roomInput.value);
  roomInput.value = '';
  renderRoomError(false);
  $<HTMLInputElement>('server').value = PUBLIC_SERVER;
  peerMode.value = 'server'; peerMode.dispatchEvent(new Event('change'));
  (joining ? roomInput : $('room-new')).focus();
};
peerMode.onchange = () => { showError(''); renderPeerRoom(); renderMatchBriefing(); warmRoomPlacement(); };

if (['1v1', '1v2', '2v2'].includes(saved.layout)) $<HTMLSelectElement>('layout').value = saved.layout;

const lobbyShell=mountLobbyShell(renderWeaponChoices, pane => {
  if (mode === 'online' && pane === 'battlefield') { enterMultiplayer(); return true; }
  return false;
}, () => {
  try { const prior = JSON.parse(localStorage.getItem('arena-lobby') ?? '{}'); localStorage.setItem('arena-lobby', JSON.stringify({ ...prior, char, heroId: CHARACTERS[char].id, map: mapId })); } catch { /* selection remains usable for this session */ }
});
$('context-map-button').onclick = () => {
  if (starting || game || pageExited) return;
  const previousMap = mapId, previousPractice = practiceMap;
  lobbyShell.openSelector('battlefield', () => { mapId = previousMap; practiceMap = previousPractice; renderMaps(); renderMatchBriefing(); warmLobbyAssets(); });
};
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && lobbyShell.selector && !starting && !game && !settingsPanel.open && !document.querySelector('dialog[open]')) { event.preventDefault(); lobbyShell.back(); }
});
$('context-hero-button').onclick = () => {
  if (starting || game || pageExited) return;
  const previous = char;
  lobbyShell.openSelector('heroes', () => { char = previous; renderChars(); });
};
const showMultiplayerLobby = mountMultiplayerLobby();
let activeSlot = 0;
let heroPreview:HeroPreview|null=null,heroPreviewFailed=false;
function renderChars() {
  const focusedHero=(document.activeElement as HTMLElement|null)?.closest<HTMLButtonElement>('#chars .char')?.dataset.i;
  let version=document.getElementById('arena-version');if(!version){version=document.createElement('small');version.id='arena-version';$('chars').before(version);}version.textContent=bilingual(`竞技场第 ${RULES_VERSION} 版`, `Arena v${RULES_VERSION}`);
  $('chars').innerHTML = PLAYABLE_HERO_INDICES.map(i => { const c=CHARACTERS[i]; const a=ABILITIES[c.ability]; return `<button class="char ${i === char ? 'on' : ''}" data-i="${i}" style="--c:#${c.color.toString(16)}" aria-pressed="${i===char}"><strong class="hero-glyph">${heroIcon(i)}<img src="./avatars/${c.id}.webp" alt="" /></strong><b>${localizedName(c.name)}</b><span>${bilingual(a.name,a.en)} · ${bilingual(`${a.cooldown/60} 秒`,`${a.cooldown/60}s`)}</span><small>${bilingual(`生命 ${c.hp} · 速度 ${c.speed}`,`HP ${c.hp} · Speed ${c.speed}`)}</small></button>`; }).join('');
  let detail=document.getElementById('hero-detail');if(!detail){detail=document.createElement('div');detail.id='hero-detail';$('chars').after(detail);}
  const selected=ABILITIES[CHARACTERS[char].ability];
  detail.innerHTML=`<div class="ability-heading"><kbd>${settings.label('shield')}</kbd><div><small>${bilingual('专属技能','SIGNATURE ABILITY')}</small><h3>${bilingual(selected.name,selected.en)}</h3></div><span>${selected.cooldown/60}<small>${bilingual('秒', 'sec')}</small></span></div><p data-ability-description="${CHARACTERS[char].ability}">${bilingual(selected.description,selected.english).replace(/\bQ\b/g,settings.label('shield'))}</p><details><summary>${bilingual('施放与枪战规则','Casting & gunplay rules')}</summary><p>${bilingual('炮弹和钩索沿准星方向发出；无限步保留方向控制；定身令落在准星处，并会自动对准准星附近的敌人。除阿尔托莉雅外，施放时可继续射击、开镜、换弹。技能跨死亡冷却，施放结束出生保护。','Cannonball and hook go along your aim; Unlimited Step keeps directional control; the edict lands where you aim and snaps to an enemy near the crosshair. Except for Artoria, casting keeps fire, aim and reload. Cooldowns survive death; casting ends spawn protection.')}</p></details>`;
  // The 3D preview needs its own WebGL context; where that cannot be created (a browser out of contexts, a
  // headless test DOM) the lobby still works and simply shows no model.
  if(!heroPreview&&!heroPreviewFailed){try{heroPreview=new HeroPreview($('hero-preview'));}catch(error){heroPreviewFailed=true;console.warn('Hero preview unavailable',error);$('hero-preview').textContent=bilingual('角色预览不可用','Hero preview unavailable');}}
  heroPreview?.choose(char,weaponIndex(loadoutStore.value[0]),skins[weaponIndex(loadoutStore.value[0])]);
  heroShell(char,loadoutStore.value);
  $('chars').querySelectorAll<HTMLButtonElement>('.char').forEach((b) => b.onclick = () => { char = Number(b.dataset.i); renderChars(); });
  if(focusedHero)$('chars').querySelector<HTMLButtonElement>(`[data-i="${focusedHero}"]`)?.focus({preventScroll:true});
}
function mapName(map: (typeof MAPS)[number]): string {
  return getLanguage() === 'en' && map.englishName ? map.englishName : localizedName(map.name);
}
function renderMaps() {
  const selectedId = mode === 'range' ? practiceMap : mapId;
  const focusedMap=(document.activeElement as HTMLElement|null)?.closest<HTMLButtonElement>('#maps .mapcard')?.dataset.id;
  $('maps').innerHTML = MAPS.map((m) =>
    `<button class="mapcard ${m.id === selectedId ? 'on' : ''}" data-id="${m.id}" aria-pressed="${m.id===selectedId}"><img src="${MAP_THUMBS[m.id] ?? ''}" alt="" /><b>${mapName(m)}</b><span>${m.id==='homeward'?bilingual('家园演练','Town exercise'):bilingual(`第 ${m.chapter} 章`, `Chapter ${m.chapter}`)} · ${getLanguage()==='en'&&m.englishBlurb?m.englishBlurb:localizeText(m.blurb)}</span></button>`).join('');
  $('maps').querySelectorAll<HTMLButtonElement>('.mapcard').forEach((b) => b.onclick = () => { if (starting || game || pageExited) return; pickMap(b.dataset.id!);
    if (lobbyShell.selector === 'battlefield') return;
    if (mode === 'online') {
      if (!isDirect()) roomInput.value = newRoomCode();
      else roomInput.value = '';
      showMultiplayerLobby(true); setOnlineEntry('host'); renderPeerRoom();
      void startMatch('create');
    } else lobbyShell.show('heroes', true); });
  if(focusedMap)$('maps').querySelector<HTMLButtonElement>(`[data-id="${focusedMap}"]`)?.focus({preventScroll:true});
  const chosenMap=MAPS.find(m=>m.id===mapId)!;
  $<HTMLImageElement>('multiplayer-map').src = MAP_THUMBS[mapId];
  $('multiplayer-map-name').textContent = mapName(chosenMap);
  $('field-count').textContent=bilingual(`${MAPS.length} 个战场`,`${MAPS.length} FIELDS`);
 $('title').textContent = mode==='range' && practiceMap===RANGE_MAP_ID?bilingual('专用靶场','Firing range'):mapName(chosenMap);
  $('range-confirm').setAttribute('aria-pressed', String(selectedId === RANGE_MAP_ID));
  $('context-map').textContent = $('title').textContent;
  $('context-map-button').setAttribute('aria-label', bilingual(`更换战场：${$('title').textContent}`, `Change battlefield: ${$('title').textContent}`));
  $<HTMLImageElement>('context-map-art').src = MAP_THUMBS[mapId];
  $('context-map-art').hidden = false;
  if (mode === 'range' && practiceMap === RANGE_MAP_ID) $<HTMLImageElement>('context-map-art').src = MAP_THUMBS[RANGE_MAP_ID] ?? MAP_THUMBS.aster;
}
let starting = false;
let pageExited = false;
const preload = new LobbyPreload(prepareWorldHeroes, renderPreloadStatus);
const botPolicies = matchPolicies();
let lobbyPolicy: { started: number; ready: Promise<void> } | undefined;
let lobbyAssets: Promise<void> | undefined;
let requestedBattlefield: { id: string; ready: Promise<void> } | undefined;
function loadBattlefield(id: string) {
  if (requestedBattlefield?.id === id) return requestedBattlefield.ready;
  const presentation = id === RANGE_MAP_ID ? undefined : getMap(id).data.presentation;
  const preset = id === RANGE_MAP_ID ? 'day' : presentation?.preset ?? MAPS.find(map => map.id === id)?.preset;
  const ready = scene.loadMap(id, preset, presentation).catch(error => {
    if (requestedBattlefield?.ready === ready) requestedBattlefield = undefined;
    throw error;
  });
  requestedBattlefield = { id, ready };
  return ready;
}
function prepareMatchAssets(id: string, loadout: Loadout, finishes: readonly number[]) {
  const weapons = loadout.map(weaponIndex), selectedSkins = finishes.slice();
  const key = JSON.stringify([id, scene.graphicsQuality, weapons, weapons.map(index => selectedSkins[index])]);
  return preload.prepare(key, () => loadBattlefield(id), () => scene.prepareLoadout(weapons, selectedSkins));
}
function prepareBotPolicy() {
  const now = performance.now();
  if (!lobbyPolicy || now - lobbyPolicy.started > 60_000) {
    lobbyPolicy = { started: now, ready: botPolicies.refresh() };
  }
  return lobbyPolicy.ready;
}
function warmLobbyAssets() {
  if (starting || game || pageExited) return;
  if (mode === 'offline') void prepareBotPolicy();
  const pending = prepareMatchAssets(mode === 'range' ? practiceMap : mapId, loadoutStore.value, skins);
  if (pending === lobbyAssets) return;
  lobbyAssets = pending;
  void pending.catch(error => {
    if (lobbyAssets !== pending || starting || pageExited) return;
    console.warn('Arena asset preload failed', error);
    showError(() => bilingual('战场资源加载失败，点击开始重试。', 'Match assets could not load. Press Start to retry.'));
  });
}
function renderPreloadStatus() {
  const text = preload.stage === 'map' ? bilingual('正在预加载战场…', 'Preloading battlefield…')
    : preload.stage === 'heroes' ? bilingual('正在预加载角色…', 'Preloading heroes…')
    : preload.stage === 'equipment' ? bilingual('正在准备装备与画面…', 'Preparing equipment and shaders…')
    : preload.stage === 'ready' ? bilingual('战场资源已就绪', 'Match assets ready')
    : bilingual('资源未能载入，点击开始重试', 'Assets could not load. Press Start to retry.');
  $('preload-status').textContent = text;
  $('preload-status').dataset.stage = preload.stage;
  if (starting) renderStartupStatus();
}
function pickMap(id: string) {
  if (pageExited || starting || game) return;
  showError('');
  mapId = mapIdOf(id);
  if (mode === 'range') practiceMap = mapId;
  if (isDirect() && !guestInvite) peerLink.value = directLink();
  renderMaps(); renderMatchBriefing();
  warmLobbyAssets();
}
function renderWeaponChoices() {
  const card = loadoutCards(loadoutStore.value, action => settings.label(action))[activeSlot];
  if ($('pane-equipment').hidden) return;
  $('weapon-slot-title').textContent = card.label;
  $('weapon-slot-hint').textContent = bilingual('选择同类武器替换当前槽位。', 'Select a weapon for this slot.');
  const list = $('weapon-choices');
  list.innerHTML = card.choices.map(choice => {
    const index = weaponIndex(choice.id), skin = WEAPONS[index].skins[skins[index]];
    return `<button class="weapon-choice" data-weapon="${choice.id}" aria-pressed="${choice.id === card.id}" ${choice.disabled ? 'disabled' : ''}><img alt=""><b>${choice.name}</b><small>${localizedName(skin.name)}</small></button>`;
  }).join('');
  for (const button of list.querySelectorAll<HTMLButtonElement>('[data-weapon]')) {
    const id = card.choices.find(choice => choice.id === button.dataset.weapon)!.id;
    showWeaponThumbnail(button.querySelector('img')!, id, skins[weaponIndex(id)]);
    button.onclick = () => {
      if (loadoutStore.select(activeSlot, id)) return;
      renderLoadout(); renderChars(); warmLobbyAssets();
      list.querySelector<HTMLButtonElement>(`[data-weapon="${id}"]`)?.focus({preventScroll:true});
      $('loadout-status').textContent = bilingual('武器已选择，可继续预览皮肤。', 'Weapon selected. Preview finishes when ready.');
    };
  }
}
const skinPaletteIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1-3.7 1.4 1.4 0 0 1 .8-2.6H17a4 4 0 0 0 4-4C21 6.5 17 3 12 3Z"/><circle cx="7.5" cy="10" r=".8"/><circle cx="11" cy="6.8" r=".8"/><circle cx="16" cy="8.3" r=".8"/></svg>';
function renderLoadout() {
  const cards = loadoutCards(loadoutStore.value, action => settings.label(action), skins);
  $('loadout').innerHTML = cards.map(card =>
    `<article class="loadout-item equipped-weapon ${activeSlot === card.slot ? 'is-selected' : ''}"><button type="button" class="loadout-select" data-slot="${card.slot}" aria-pressed="${activeSlot === card.slot}" aria-label="${bilingual('选择', 'Select')} ${card.label}: ${displayWeaponName(card.id)}"><span class="loadout-heading"><b>${card.label}</b><span class="slot-mark" aria-hidden="true">✓</span><kbd data-slot-key="${card.slot}">${card.key}</kbd></span><img class="equipped-thumbnail" alt=""><strong>${displayWeaponName(card.id)}</strong><span class="equipped-skin">${card.skinName}</span></button><button type="button" class="loadout-skin" data-slot-skin="${card.slot}" data-skin-weapon="${card.id}" aria-label="${bilingual('更换皮肤', 'Change skin')}: ${displayWeaponName(card.id)}">${skinPaletteIcon}<span>${bilingual('更换皮肤', 'Change Skin')}</span><i aria-hidden="true">›</i></button></article>`).join('');
  for (const button of $('loadout').querySelectorAll<HTMLButtonElement>('[data-slot]')) {
    const slot = Number(button.dataset.slot), card = cards[slot];
    showWeaponThumbnail(button.querySelector('img')!, card.id, card.skinIndex);
    button.onclick = () => {
      activeSlot = slot; renderLoadout();
      $('loadout').querySelector<HTMLButtonElement>(`[data-slot="${activeSlot}"]`)?.focus({ preventScroll: true });
    };
  }
  for (const button of $('loadout').querySelectorAll<HTMLButtonElement>('[data-slot-skin]')) {
    button.onclick = () => { void inspectWeapon(loadoutStore.value[Number(button.dataset.slotSkin)]); };
  }
  renderWeaponChoices();
  heroShell(char,loadoutStore.value);
  // Utility slot: one grenade per life, recharging; never one of the three weapon slots.
  const u = loadoutStore.utility, info = UTILITY_INFO[u];
  $('loadout').insertAdjacentHTML('beforeend', `<label class="loadout-item loadout-utility"><span class="loadout-heading"><b>${bilingual('道具', 'Utility')}</b><kbd data-utility-key>${settings.label('throw')}</kbd></span><select data-utility aria-label="${bilingual('道具', 'Utility')}">${UTILITY_IDS.map((id) => `<option value="${id}" ${id === u ? 'selected' : ''}>${bilingual(...UTILITY_INFO[id].name)}</option>`).join('')}</select><small>${bilingual(`${utilityCharges(u)} 次使用 · ${utilityCooldownSeconds()} 秒充能`, `${utilityCharges(u)} charges · ${utilityCooldownSeconds()}s recharge`)}</small></label>`);
  $('loadout').querySelector<HTMLSelectElement>('[data-utility]')!.title = bilingual(...info.role);
  $('loadout').querySelector<HTMLSelectElement>('[data-utility]')!.onchange = (event) => {
    loadoutStore.selectUtility((event.target as HTMLSelectElement).value); renderLoadout();
    $('loadout').querySelector<HTMLSelectElement>('[data-utility]')?.focus({preventScroll:true});
    $('loadout-status').textContent = localizeText(loadoutStore.notice);
  };
}

const placement = new LobbyRoomPlacement();
const serverInput = $<HTMLInputElement>('server');
let routeRefresh = 0, routeGeneration = 0;
function warmRoomPlacement() {
  const generation = ++routeGeneration;
  clearTimeout(routeRefresh);
  if (mode !== 'online' || isDirect() || game || pageExited || document.hidden || starting) { placement.stop(); return; }
  const server = serverInput.value.trim();
  void placement.warm(server).then(() => {
    if (generation !== routeGeneration || game || pageExited || mode !== 'online' || serverInput.value.trim() !== server) return;
    renderMatchBriefing();
    const route = placement.current(server);
    if (route) routeRefresh = window.setTimeout(warmRoomPlacement, Math.max(1000, route.measuredAt + ROOM_ROUTE_CACHE_MS + 1 - Date.now()));
  });
}
serverInput.addEventListener('change', warmRoomPlacement);
document.addEventListener('visibilitychange', warmRoomPlacement);
window.addEventListener('pageshow', event => { if (event.persisted) warmRoomPlacement(); });
const network = (navigator as Navigator & { connection?: EventTarget }).connection;
const networkChanged = () => { placement.networkChanged(); warmRoomPlacement(); };
network?.addEventListener('change', networkChanged);
window.addEventListener('online', networkChanged);
window.addEventListener('offline', () => { placement.networkChanged(); renderMatchBriefing(); });

function renderMatchBriefing() {
  const briefing = arenaMatchBriefing({ layout: $<HTMLSelectElement>('layout').value as TeamLayout,
    team: playerTeam(), mode: matchMode(), bots: $<HTMLInputElement>('bots').checked });
  $('match-rules').textContent = briefing.rules;
  $('match-teams').textContent = briefing.teams;
  const route = mode === 'online' && placement.current(serverInput.value);
  const region = route && ({ auto: bilingual('自动', 'automatic'), wnam: bilingual('北美西部', 'western North America'), enam: bilingual('北美东部', 'eastern North America') })[route.placement];
  $('match-connection').textContent = route
    ? briefing.connection + bilingual(` · 新房线路建议 ${region}（探测 ${Math.round(route.medianMs[route.placement]!)} ms）`,
      ` · New room preference ${region} (probe ${Math.round(route.medianMs[route.placement]!)} ms)`)
    : briefing.connection;
  if (isDirect()) $('match-connection').textContent = bilingual('好友房间由房主设备运行。优先直连，必要时自动中转。', 'The host runs the match. Connections use a direct link when available and relay automatically when needed.');
  $('pause-title').textContent = mode === 'range' ? bilingual('训练场', 'Training range') : arenaPauseLabel(matchMode());
  if (mode === 'range') {
    $('match-rules').textContent = bilingual('训练场：假人不会还击，倒下 1 秒后回到原位。有 10/20/30/45 米固定靶、横移靶、掩体探头靶、护盾靶、手雷坑和近战靶。', 'Training range: dummies never shoot back and return to their posts a second after they fall. Static targets at 10/20/30/45 m, strafing, peeking and shield dummies, a grenade pit and melee dummies.');
    if (practiceMap !== RANGE_MAP_ID) $('match-rules').textContent = bilingual('地图练习：在目标点和主要通道寻找固定靶与横移靶。','Field practice: find stationary and moving targets around objectives and key routes.');
    $('match-teams').textContent = bilingual('按 Esc 打开训练场菜单，随时更换武器、皮肤和道具；左上角显示命中率、秒伤和击杀用时。', 'Press Esc for the range menu to swap weapons, finishes and utility at any time; accuracy, DPS and time-to-kill show top left.');
    $('match-connection').textContent = bilingual('离线 · 不计战绩', 'Offline · not ranked');
  }
}
for (const id of ['layout', 'bots']) $(id).addEventListener('change', renderMatchBriefing);

function setMode(m: typeof mode) {
  if (starting || game || pageExited) return;
  showError('');
  mode = m; modeShell(m);
  warmLobbyAssets();
  warmRoomPlacement();
  document.querySelectorAll<HTMLButtonElement>('.tab').forEach((t) => t.classList.toggle('on', t.dataset.mode === m));
  document.body.classList.toggle('online', m === 'online');
  document.body.classList.toggle('range', m === 'range');
  renderMaps(); // refreshes the title for the chosen mode
  renderPeerRoom(); renderMatchBriefing(); renderControlHints();
}
type OnlineEntry = 'choice' | 'join' | 'host';
let onlineEntry: OnlineEntry = 'choice';
function setOnlineEntry(entry: OnlineEntry) {
  onlineEntry = entry;
  $('multiplayer-lobby').dataset.entry = entry;
  $('online-summary').textContent = bilingual('当前从者：', 'Your hero: ') + localizedName(CHARACTERS[char].name) + ' · ' + loadoutStore.value.map(displayWeaponName).join(' / ');
}
function rememberRoomLoadout(choice: Extract<RoomAction, {kind: 'loadout'}>) {
  char = choice.char; skins.splice(0, skins.length, ...choice.skins); loadoutStore.replace(choice.loadout, choice.utility);
  try { const prior = JSON.parse(localStorage.getItem('arena-lobby') ?? '{}'); localStorage.setItem('arena-lobby', JSON.stringify(withSkinSelection({ ...prior, char, heroId: CHARACTERS[char].id }, skins))); } catch { /* session selection still applies */ }
  renderChars(); renderLoadout(); setOnlineEntry(onlineEntry);
}
$('online-edit').onclick = () => openRoomLoadout({ char, loadout: loadoutStore.value, skins, utility: loadoutStore.utility }, choice => {
  rememberRoomLoadout(choice); document.querySelector<HTMLDialogElement>('#room-loadout-dialog')?.close();
}, false);
$('online-quick').onclick = () => { setOnlineEntry('host'); peerMode.value = 'server'; renderPeerRoom(); $('room-quick').click(); };
function confirmRoomExit(message: string, leave: () => void) {
  const dialog = $<HTMLDialogElement>('arena-confirm');
  if (dialog.open) return;
  const session = game;
  $('confirm-message').textContent = message;
  dialog.returnValue = 'cancel';
  dialog.onclose = () => { if (dialog.returnValue === 'leave' && game === session) leave(); };
  dialog.showModal();
}
$('room-map-change').onclick = () => {
  if (!game) return;
  confirmRoomExit(bilingual('离开房间以更换地图？好友需要使用新房间码重新加入。', 'Leave to change the map? Friends will need the new room code.'), () => {
    game?.stop(); showMultiplayerLobby(false); lobbyShell.show('battlefield', true); renderPeerRoom();
  });
};
$('online-host').onclick = () => { setOnlineEntry('host'); $('room-new').click(); };
$('online-join').onclick = () => { setOnlineEntry('join'); renderPeerRoom(); roomInput.focus(); };
function arenaBack() {
  if (starting || pageExited) return;
  const dialog = [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].at(-1);
  if (dialog) { dialog.close(); return; }
  if (game) {
    const question = mode === 'online' ? bilingual('离开当前房间，返回联机大厅？', 'Leave this room and return to multiplayer?')
      : bilingual('结束本次对局，返回大厅？', 'End this session and return to the lobby?');
    confirmRoomExit(question, () => game?.stop());
    return;
  }
  if (!$('multiplayer-lobby').hidden) {
    if (onlineEntry !== 'choice') { setOnlineEntry('choice'); $('online-join').focus(); }
    else { showMultiplayerLobby(false); lobbyShell.show('mode', true); renderPeerRoom(); }
  } else lobbyShell.back();
}
$('online-home').onclick = () => location.assign('/');
$('room-home').onclick = arenaBack;
function enterMultiplayer() {
  let entryFocus = $('multiplayer-lobby-title');
  if (!window.matchMedia('(max-width: 700px)').matches) {
    if (!nameInput.value.trim()) entryFocus = nameInput;
    else if (guestInvite || invitedRoom) entryFocus = roomInput;
  }
  setOnlineEntry(guestInvite || invitedRoom ? 'join' : 'choice');
  showMultiplayerLobby(true, entryFocus);
  renderPeerRoom(); renderMatchBriefing(); renderControlHints();
}
$('range-confirm').onclick = () => {
  practiceMap = RANGE_MAP_ID;
  renderMaps(); renderMatchBriefing(); warmLobbyAssets();
  if (lobbyShell.selector === 'battlefield') lobbyShell.confirm('heroes');
  else lobbyShell.show('heroes', true);
};
$('online-continue').onclick = enterMultiplayer;
$('online-lobby-back').onclick = arenaBack;
document.querySelectorAll<HTMLButtonElement>('.tab[data-mode]').forEach(button => {
  button.onclick = () => {
    setMode(button.dataset.mode as typeof mode);
    if (mode === 'online') enterMultiplayer();
    else lobbyShell.show('battlefield', true);
  };
});
async function inspectWeapon(id: string) {
  const generation = attemptGeneration;
  const eligible = () => !starting && !game && !pageExited && generation === attemptGeneration;
  if (!eligible()) return;
  try { const armory = await import('./weapons/armory.ts'); if (eligible()) armory.openArmory({weapon:id,skins,equip:(weapon,skin)=>{skins[weapon]=skin;renderLoadout();renderChars();warmLobbyAssets();try{const prior=JSON.parse(localStorage.getItem('arena-lobby')??'{}');localStorage.setItem('arena-lobby',JSON.stringify(withSkinSelection(prior,skins)));return{saved:true};}catch{return{saved:false};}}}); }
  catch (error) { console.error('Arena armory failed to open',error); if (eligible()) showError(() => bilingual('皮肤工坊暂时无法打开。页面可能已更新，请刷新后重试。', 'The skin workshop could not open. The page may have updated; refresh and try again.')); }
};
renderChars();
renderLoadout();
if (loadoutStore.notice) $('loadout-status').textContent = localizeText(loadoutStore.notice);
setMode(mode);
if (guestInvite || invitedRoom) enterMultiplayer();
else if (params.get('mode') === 'online') enterMultiplayer();
else if (params.get('mode') === 'range') lobbyShell.show('battlefield');

function connectionError(message: string, fallback: string) {
  const detail = localizeText(message);
  const wrongLanguage = getLanguage() === 'zh' ? /[a-z]{2,}/i : /\p{Script=Han}/u;
  return !detail || wrongLanguage.test(detail) ? fallback : detail;
}
function showError(message: string | (() => string), retry?: () => void) {
  errorSource = typeof message === 'function' ? message : () => localizeText(message);
  const text = errorSource(); $('error').textContent = text;
  $('arena-alert').hidden = !text;
  $('retry-start').hidden = !retry;
  $('retry-start').onclick = retry ?? null;
}

$('dismiss-error').onclick = () => showError('');

type StartPhase = 'map' | 'assets' | 'join' | 'game';
let attemptGeneration = 0;
let activeStart: { id: number; phase: StartPhase; mode: typeof mode; closeSession: () => void; waitingForHost?: boolean; returnFocus: HTMLElement } | null = null;
function renderStartupStatus() {
  const phase = activeStart?.phase;
  const progress = $<HTMLProgressElement>('loading-progress');
  if (phase === 'assets' && preload.stage !== 'failed') {
    progress.value = { map: 0, heroes: 1, equipment: 2, ready: 3 }[preload.stage];
  } else progress.removeAttribute('value');
  $('loading-status').textContent = activeStart?.waitingForHost ? bilingual('正在等房主开房，房主进入后会自动加入…', 'Waiting for the host to open the room. You’ll join automatically…')
    : phase === 'join' && isDirect() ? bilingual('正在连接房间…', 'Connecting to room…')
    : phase === 'join' && activeStart?.mode === 'online' ? bilingual('正在连接服务器…', 'Connecting to server…')
    : phase === 'join' ? bilingual('正在准备对局…','Preparing match…')
    : phase === 'assets' ? $('preload-status').textContent : phase === 'game' ? bilingual('正在准备对局…', 'Preparing match…') : bilingual('加载地图…', 'Loading map…');
  $('cancel-start').textContent = bilingual('取消并返回大厅', 'Cancel and return to lobby');
}
function renderDeployment(id: string) {
  const field = MAPS.find(item => item.id === id);
  $('loading-field').textContent = field ? mapName(field) : bilingual('专用靶场', 'Firing range');
  $<HTMLImageElement>('loading-art').src = MAP_THUMBS[id] ?? MAP_THUMBS.aster;
  $<HTMLImageElement>('loading-avatar').src = './avatars/' + CHARACTERS[char].id + '.webp';
  $('loading-hero').textContent = localizedName(CHARACTERS[char].name);
  $('loading-kit').textContent = loadoutStore.value.map(displayWeaponName).join(' / ');
}
function restoreStartUi() {
  starting = false; $('lobby').inert = false;
  controls.blocked = settingsPanel.open; controls.clearAll();
  $<HTMLButtonElement>('play').disabled = false; $('loading').classList.add('hidden');
}
function cancelStart() {
  const cancelled = activeStart;
  if (!cancelled) return;
  ++attemptGeneration; activeStart = null;
  lobbyAssets = undefined;
  cancelled.closeSession();
  restoreStartUi(); cancelled.returnFocus.focus();
}
$('cancel-start').onclick = cancelStart;
addEventListener('keydown', event => { if (starting && event.code === 'Escape') { event.preventDefault(); cancelStart(); } });
addEventListener('pagehide', event => {
  cancelStart();
  ++routeGeneration; clearTimeout(routeRefresh); placement.stop();
  if (!event.persisted) { pageExited = true; preload.invalidate(); game?.stop(); game = null; }
});
$('play').onclick = () => void startMatch();
async function startMatch(action?: 'create' | 'join' | 'quick', typedPeerCode?: string) {
  if (starting || game || pageExited || settingsPanel.open || (document.getElementById('armory-dialog') as HTMLDialogElement|null)?.open) return;
  const name = nameInput.value.trim() || (mode === 'online' ? bilingual('玩家', 'Player') : '');
  if (!name) {
    showError(nameRequired);
    nameInput.focus();
    return;
  }
  const roomText = roomInput.value.trim(), roomCode = normalizeRoomCode(roomText);
  const usePeer = isDirect();
  const peerGuest = action === 'create' ? undefined : typedPeerCode ?? guestInvite;
  const roomIntent = action ?? (usePeer && !peerGuest ? 'create' : 'join');
  const peerInvite = usePeer ? peerGuest ?? peerCode() : undefined;
  if (mode === 'online' && !usePeer && roomText && !roomCode) {
    renderRoomError(true);
    roomInput.focus();
    return;
  }
  const selectedBattlefield = mode === 'range' ? practiceMap : mapId;
  const selectedLoadout = loadoutStore.value, selectedUtility = loadoutStore.utility, selectedSkins = skins.slice();
  let ownedSession: Session | null = null;
  const peerAbort = new AbortController();
  const closeOwned = () => { peerAbort.abort(); const session = ownedSession; ownedSession = null; try { session?.close(); } catch { /* best effort for a failed/stale startup */ } };
  const returnFocus = action === 'join' ? roomInput : action === 'create' ? $('room-new')
    : action === 'quick' ? $('room-quick') : $('play').classList.contains('hidden') ? $('room-join') : $('play');
  const attempt = { id: ++attemptGeneration, phase: 'map' as StartPhase, mode, closeSession: closeOwned, returnFocus };
  activeStart = attempt; starting = true; lobbyAssets = undefined; $('lobby').inert = true;
  controls.blocked = true; controls.clearAll();
  $<HTMLButtonElement>('play').disabled = true;
  renderDeployment(selectedBattlefield);
  showError(''); renderStartupStatus(); $('loading').classList.remove('hidden'); $('cancel-start').focus();
  const opts: JoinOptions = {
    layout: $<HTMLSelectElement>('layout').value as TeamLayout,
    team: playerTeam(),
    lobby: mode === 'online' && roomIntent !== 'quick',
    name,
    char, heroId:CHARACTERS[char].id, skins: selectedSkins, loadout: selectedLoadout, utility: selectedUtility, map: selectedBattlefield,
    bots: $<HTMLInputElement>('bots').checked || undefined,
  };
  const server = $<HTMLInputElement>('server').value.trim();
  if (attempt.mode === 'online' && !usePeer && roomCode && roomIntent !== 'quick') {
    opts.room = roomCode;
    opts.roomIntent = roomIntent;
  }
  const recordDemo = !usePeer && attempt.mode !== 'range' && trainingConsent.checked;
  const current = () => activeStart?.id === attempt.id && !pageExited;
  try { localStorage.setItem('arena-lobby', JSON.stringify(withSkinSelection({ name: opts.name, layout: opts.layout, difficulty: soloDifficulty(difficultySelect.value), char, heroId:CHARACTERS[char].id, server, map: mapId, room: opts.room ?? '' },skins))); } catch { /* private mode */ }
  try {
    sfx.unlock();
    const release = attempt.mode === 'offline' ? prepareBotPolicy() : undefined;
    // Reuse the lobby load when it owns this battlefield. A previous range or
    // private room can instead have replaced the displayed map.
    if (action !== 'join') {
      await loadBattlefield(selectedBattlefield);
      if (!current()) return;
      attempt.phase = 'assets'; renderStartupStatus();
      await prepareMatchAssets(selectedBattlefield, selectedLoadout, selectedSkins);
      if (!current()) return;
    }
    attempt.phase = 'join'; renderStartupStatus();
    const { neural } = release ? await botPolicies.forMatch(release) : {};
    if (!current()) return;
    if (attempt.mode === 'online' && !usePeer) {
      const route = placement.current(server);
      if (route && route.placement !== 'auto') opts.roomPlacement = route.placement;
    }
    if (usePeer) {
      const { joinPeerRoom } = await loadPeerSession();
      if (!current()) return;
      ownedSession = await joinPeerRoom(opts, peerInvite!, !peerGuest, peerAbort.signal, waiting => {
        if (activeStart?.id !== attempt.id) return;
        activeStart.waitingForHost = waiting;
        renderStartupStatus();
      });
    } else {
      ownedSession = attempt.mode === 'online' ? await joinOnline(server, opts, peerAbort.signal) : attempt.mode === 'range' ? startRange(opts) : startOffline(opts, soloDifficulty(difficultySelect.value), Math.random, undefined, neural, recordDemo);
    }
    if (attempt.mode === 'offline' && !localHost) ownedSession.onStats = postStats;
    if (!current()) { closeOwned(); return; }
    // A private room plays the map its first player chose: show that one.
    if (ownedSession.mapId && ownedSession.mapId !== (selectedBattlefield)) {
      renderDeployment(ownedSession.mapId);
      attempt.phase = 'map'; renderStartupStatus();
      preload.invalidate();
      await loadBattlefield(ownedSession.mapId);
      if (!current()) { closeOwned(); return; }
    }
    if (action === 'join') {
      attempt.phase = 'assets'; renderStartupStatus();
      await prepareMatchAssets(ownedSession.mapId ?? selectedBattlefield, selectedLoadout, selectedSkins);
      if (!current()) { closeOwned(); return; }
    }
    if (ownedSession.closeReason) {
      attempt.phase = 'join';
      throw new Error(ownedSession.closeReason);
    }
    attempt.phase = 'game'; renderStartupStatus();
    const session = ownedSession;
    const roomCodeToShare = session.peerRoomCode ?? session.roomCode;
    const page = new URL(location.href);
    let link: string | undefined;
    if (usePeer && peerInvite) {
      link = peerInviteUrl(session.peerRoomCode ?? peerInvite, page, session.peerRoomCode ? undefined : session.mapId ?? selectedBattlefield);
    } else if (session.roomCode && server === PUBLIC_SERVER) {
      const invitation = new URL('/arena/', arenaShareOrigin(page));
      invitation.searchParams.set('room', session.roomCode);
      invitation.searchParams.set('map', session.mapId ?? selectedBattlefield);
      link = invitation.href;
    }
    const inMultiplayerRoom = attempt.mode === 'online';
    roomCard.open(inMultiplayerRoom ? { code: roomCodeToShare, link, playerId: session.id, mapId: session.mapId ?? selectedBattlefield, action: session.roomAction, remember: rememberRoomLoadout } : undefined, inMultiplayerRoom);
    roomPreparing = inMultiplayerRoom && !!session.roomAction;
    rangeSession = session.practice ? session : null;
    if (rangeSession) { rangeChoice = { loadout: selectedLoadout, utility: selectedUtility, skins: selectedSkins }; renderRangePanel(); }
    const receipt = $('training-receipt');
    if (recordDemo) receipt.classList.add('hidden');
    game = new Game(session, scene, controls, hud, (reason) => backToLobby(reason), recordDemo ? new HumanDemo(session.mapId ?? mapId, (batch, startedAt) => {
      const acknowledge = trackTrainingUpload(batch.capture, batch.map, startedAt, batch.sequence);
      submitTraining(batch, status => {
        acknowledge(status);
        receipt.textContent = status === 202 ? bilingual('训练数据已收到', 'Training data received')
          : status === 400 ? bilingual('训练数据提交失败，请刷新 Arena 后重试', 'Training upload rejected. Refresh Arena and try again.')
          : bilingual('训练数据暂时未能上传', 'Training data could not be uploaded');
        receipt.classList.toggle('hidden', !trainingConsent.checked);
      });
    }) : undefined);
    if (inMultiplayerRoom) {
      session.onRoomActionResult = roomCard.result;
      game.onRoomSnapshot = snapshot => { roomCard.update(snapshot); roomPreparing = !!snapshot.roomLobby; };
    }
    ownedSession = null; // Game now owns exactly one session.
    $('lobby').classList.add('hidden'); hud.show(true);
    game.onEnded = (title) => {
      game?.humanDemo?.pause();
      rematchRequested = false; resultsBoard.setEnded(true); renderResultsBoard();
      endTitleSource = title; $('endtitle').textContent = localizeText(endTitleSource);
      $('pause').classList.add('hidden');
      $('endcard').classList.remove('hidden');
      if (document.pointerLockElement) document.exitPointerLock();
    };
    game.onRestart = () => { rematchRequested = false; resultsBoard.setEnded(false); renderResultsBoard(); $('endcard').classList.add('hidden'); controls.lock(); };
    (window as unknown as { game: unknown; session: unknown }).game = game;
    (window as unknown as { session: unknown }).session = session;

    controls.blocked = false;
    controls.onLockChange(inMultiplayerRoom ? false : controls.locked);
    if (inMultiplayerRoom) {
      if (roomIntent === 'create') roomCard.focus();
      else $('resume').focus();
    } else controls.lock();
  } catch (e) {
    closeOwned();
    if (!current()) return;
    if (game) { game.stop(); game = null; }
    roomCard.open(undefined);
    $('lobby').classList.remove('hidden'); hud.show(false);
    const message = String((e as Error)?.message ?? e), phase = attempt.phase;
    if (phase === 'join' && usePeer && message === PEER_CODE_IN_USE) {
      if (peerGuest) {
        showError(() => bilingual('此邀请已失效，请向房主索取新链接。', 'This invitation is inactive. Ask the host for a new link.'));
      } else {
        // The old link may have already been shared. Only a fresh invitation can be retried safely.
        hostInvite = undefined;
        renderPeerRoom();
        $('peer-status').textContent = '';
        showError(() => bilingual('房间码已占用。请点击「创建房间」重试，然后把新邀请发给好友。', 'That code is in use. Choose Create room again, then share the new invitation.'));
      }
      return;
    }
    console.warn('Arena startup failed', phase, e);
    showError(() => phase === 'map'
      ? bilingual('地图加载失败。请重试，或另选地图。', 'Map failed to load. Retry or choose another battlefield.')
      : phase === 'join' && usePeer
        ? connectionError(message, bilingual('好友房间连接失败。请确认房主仍在房间内，然后重试。', 'Could not connect to the private room. Check that the host is still in the room and retry.'))
      : phase === 'join' && message.includes(ROOM_NOT_OPEN) ? bilingual('这个房间还未开放。请向房主确认房间码。', ROOM_NOT_OPEN)
      : phase === 'join' && message.includes(ROOM_CODE_IN_USE) ? bilingual('这个房间码已被使用，点击「创建房间」换一个新码。', ROOM_CODE_IN_USE)
      : phase === 'join' && message.includes(ROOM_NO_SEAT) ? bilingual('没有可加入的空位，请向房主确认房间码和人数。', ROOM_NO_SEAT)
      : phase === 'join' && attempt.mode === 'online'
        ? connectionError(message, bilingual('连接失败，请检查服务器地址后重试。', 'Connection failed. Check the server address and retry.'))
        : bilingual('无法开始对局，请在大厅重试。', 'Could not start the match. Retry from the lobby.'),
      () => { if (action === 'join') $('room-join').click(); else void startMatch(action, typedPeerCode); });
  } finally {
    if (current()) { activeStart = null; restoreStartUi(); }
  }
}

// ---------- training range menu (inside the pause card) ----------
let rangeSession: Session | null = null;
let rangeChoice: { loadout: Loadout; utility: UtilityId; skins: number[] } = { loadout: loadoutStore.value, utility: loadoutStore.utility, skins: skins.slice() };
function renderRangePanel() {
  const panel = $('range-panel');
  if (!rangeSession) { panel.innerHTML = ''; return; }
  const c = rangeChoice, option = (value: string, label: string, on: boolean, disabled = false) => `<option value="${value}" ${on ? 'selected' : ''} ${disabled ? 'disabled' : ''}>${label}</option>`;
  const slotSelect = (slot: number) => `<label>${slot === 2 ? bilingual('近战', 'Melee') : bilingual(`枪械 ${slot + 1}`, `Gun ${slot + 1}`)}<select data-range-slot="${slot}">${(slot === 2 ? MELEE_IDS : GUN_IDS).map((id) => option(id, displayWeaponName(id), c.loadout[slot] === id, slot < 2 && c.loadout[1 - slot] === id)).join('')}</select></label>`;
  const skinSelect = (slot: number) => { const i = weaponIndex(c.loadout[slot]), w = WEAPONS[i]; return `<label>${displayWeaponName(w.id)}<select data-range-skin="${i}">${w.skins.map((s, j) => option(String(j), localizedName(s.name), c.skins[i] === j)).join('')}</select></label>`; };
  panel.innerHTML = `<div class="range-row">${slotSelect(0)}${slotSelect(1)}</div><div class="range-row">${slotSelect(2)}<label>${bilingual('道具', 'Utility')}<select data-range-utility>${UTILITY_IDS.map((id) => option(id, bilingual(...UTILITY_INFO[id].name), c.utility === id)).join('')}</select></label></div>`
    + `<div class="range-row">${skinSelect(0)}${skinSelect(1)}</div><div class="range-row">${skinSelect(2)}<span></span></div>`
    + `<div class="range-row"><button type="button" data-range-reset>${bilingual('重置假人', 'Reset dummies')}</button><button type="button" data-range-stats>${bilingual('清零数据', 'Clear stats')}</button></div>`;
  const apply = () => { if (rangeSession?.practice?.apply(rangeChoice)) void prepareMatchAssets(practiceMap, rangeChoice.loadout, rangeChoice.skins).catch(() => {}); renderRangePanel(); };
  panel.querySelectorAll<HTMLSelectElement>('[data-range-slot]').forEach((s) => s.onchange = () => { const next = [...c.loadout] as Loadout; next[Number(s.dataset.rangeSlot)] = s.value as never; if (next[0] !== next[1]) { rangeChoice = { ...c, loadout: next }; apply(); } else renderRangePanel(); });
  panel.querySelectorAll<HTMLSelectElement>('[data-range-skin]').forEach((s) => s.onchange = () => { const next = c.skins.slice(); next[Number(s.dataset.rangeSkin)] = Number(s.value); rangeChoice = { ...c, skins: next }; apply(); });
  panel.querySelector<HTMLSelectElement>('[data-range-utility]')!.onchange = (e) => { rangeChoice = { ...c, utility: (e.target as HTMLSelectElement).value as UtilityId }; apply(); };
  panel.querySelector<HTMLButtonElement>('[data-range-reset]')!.onclick = () => rangeSession?.practice?.resetDummies();
  panel.querySelector<HTMLButtonElement>('[data-range-stats]')!.onclick = () => game?.rangeStats?.reset();
}

function backToLobby(reason: string) {
  gameCameraPreview.setPlaying(false);
  controls.clearGestureInput();
  $<HTMLDialogElement>('arena-confirm').close('cancel');
  roomCard.open(undefined);
  hostInvite = undefined;
  renderPeerRoom();
  rangeSession = null; renderRangePanel();
  pointerLockFailed = false; renderPointerLockNote();
  game = null; rematchRequested = false; resultsBoard.setEnded(false); renderResultsBoard();
  hud.show(false);
  $('pause').classList.add('hidden');
  $('endcard').classList.add('hidden');
  $('lobby').classList.remove('hidden');
  if (document.pointerLockElement) document.exitPointerLock();
  roomPreparing = false;
  if (mode === 'online' && !pageExited) {
    setOnlineEntry('choice');
    showMultiplayerLobby(true, $('multiplayer-lobby-title'));
    renderPeerRoom();
  }
  if (reason) showError(() => connectionError(reason, bilingual('对局连接已断开。', 'The match connection closed.')));
  lobbyPolicy = undefined;
  warmLobbyAssets();
  warmRoomPlacement();
}

let roomPreparing = false;
controls.onLockChange = (locked) => {
  if (locked && roomPreparing) { if (document.pointerLockElement) document.exitPointerLock(); return; }
  if (!game || game.ended || pageExited || settingsPanel.open) {
    // A browser can grant an earlier request after Leave or a modal opens.
    // Physical capture must not outlive the gameplay session that requested it.
    if (document.pointerLockElement === canvas) document.exitPointerLock();
    return;
  }
  if (locked) { roomCard.playing(); pointerLockFailed = false; renderPointerLockNote(); }
  $('pause').classList.toggle('hidden', locked);
  // offline: Esc freezes everything (bots, bullets, clock, effects); online the server keeps going
  game.setPaused(!locked && !game.online);
};
controls.onLockError = () => {
  if (!game || game.ended || pageExited || settingsPanel.open || (document.getElementById('armory-dialog') as HTMLDialogElement|null)?.open) return;
  pointerLockFailed = true; renderPointerLockNote(); controls.onLockChange(false);
};
$('resume').onclick = () => { if (game && !roomPreparing && !game.ended && !pageExited && !settingsPanel.open) controls.lock(); };
canvas.addEventListener('click', () => { if (game && !roomPreparing && !game.ended && !controls.locked && !settingsPanel.open) controls.lock(); });
$('rematch').onclick = () => { if (game?.rematch()) { rematchRequested = true; renderResultsBoard(); } };
$('endleave').onclick = () => game?.stop();
$('leave').onclick = arenaBack;

const languageToggle = createLanguageToggle($('lobby-language'));
document.addEventListener('pointerlockchange', () => { languageToggle.hidden = !!document.pointerLockElement; });
const renderNamePlaceholder = () => { nameInput.placeholder = bilingual('请输入你的名字', 'Enter your name'); };
renderNamePlaceholder();
localizeDom(document.body);
onLanguageChange(() => {
  lobbyShell.language(); modeShell(mode); renderNamePlaceholder();
  renderPreloadStatus();
  renderPeerRoom(); roomCard.render(); renderRangePanel();
  renderChars(); renderMaps(); renderLoadout(); renderControlHints(); renderResultsBoard(); renderMatchBriefing(); renderStartupStatus(); renderPointerLockNote();
  if (loadoutStore.notice) $('loadout-status').textContent = localizeText(loadoutStore.notice);
  $('endtitle').textContent = localizeText(endTitleSource);
  $('error').textContent = errorSource();
  localizeDom(document.body);
});

// idle render behind the lobby
const lobbyFrames=new FrameGate(24);
function idle(t: number) {
  if (cameraSession) gameCameraPreview.setPlaying(!!game && !game.ended && !game.paused && !settingsPanel.open);
  if (cameraSession) gestureUI.updateLive(controls.gesturePose, controls.aimHeld, t, controls.leftPose, controls.stickDirection);
  if (!game && !(cameraSession && settingsPanel.open) && !preload.compiling && worldRenderVisible(document) && lobbyFrames.allow(t)) {
    const a = t / 9000, [bx, , bz] = getMap(mapId).data.bounds.max;
    scene.setView(Math.sin(a) * bx * 0.83, 18, Math.cos(a) * bz * 0.86, a, -0.5);
    scene.render(false);
  }
  requestAnimationFrame(idle);
}
idle(0);

if (params.has('autostart')) {
  if (controls.force && !nameInput.value) nameInput.value = 'Test Player';
  $('play').click();
}
