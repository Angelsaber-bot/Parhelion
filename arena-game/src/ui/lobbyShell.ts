import { mountTrainingStatus } from './trainingStatus.ts';
import { heroIcon } from './heroIcon.ts';
import { bilingual, localizedName } from '../../../shared-client/i18n/i18n.ts';
import { CHARACTERS, ABILITIES, type Loadout } from '../../shared/content.ts';
import { displayWeaponName } from './loadout.ts';
export type LobbyPane = 'mode' | 'battlefield' | 'heroes' | 'equipment';
const stages: LobbyPane[] = ['mode', 'battlefield', 'heroes', 'equipment'];
type SelectorPane = 'battlefield' | 'heroes';
export class LobbyNavigation {
  current: LobbyPane = 'mode';
  private origin?: { pane: LobbyPane; selector: SelectorPane; cancel?: () => void };
  constructor(private readonly render: (pane: LobbyPane, focus: boolean) => void,
    private readonly onBack?: (pane: LobbyPane) => boolean,
    private readonly onConfirm?: (pane: LobbyPane) => void) {}
  get selector() { return this.origin?.selector; }
  private navigate(pane: LobbyPane, focus = false) { this.current = pane; this.render(pane, focus); }
  show = (pane: LobbyPane, focus = false) => {
    const origin = this.origin; this.origin = undefined; origin?.cancel?.();
    this.navigate(pane, focus);
  };
  openSelector = (selector: SelectorPane, cancel?: () => void) => {
    if (this.current === selector) return;
    const previous = this.origin; this.origin = undefined; previous?.cancel?.();
    this.origin = { pane: previous?.pane ?? this.current, selector, cancel };
    this.navigate(selector, true);
  };
  confirm = (fallback: LobbyPane) => {
    const origin = this.origin; this.origin = undefined;
    this.onConfirm?.(this.current);
    this.navigate(origin?.pane ?? fallback, true);
    if (origin && typeof document !== 'undefined') document.getElementById(origin.selector === 'heroes' ? 'context-hero-button' : 'context-map-button')?.focus();
  };
  back = () => {
    const origin = this.origin;
    if (origin) {
      this.origin = undefined; origin.cancel?.(); this.navigate(origin.pane, true);
      if (typeof document !== 'undefined') document.getElementById(origin.selector === 'heroes' ? 'context-hero-button' : 'context-map-button')?.focus();
    } else if (!this.onBack?.(this.current)) this.navigate(stages[Math.max(0, stages.indexOf(this.current) - 1)], true);
  };
}
const $ = (id: string) => document.getElementById(id)!;
const roles: Record<number,
  [string,
    string]> = {
  2: ['前线反击', 'VANGUARD'],
  3: ['烟幕突击', 'BREACHER'],
  4: ['高速游击', 'DUELIST'],
  5: ['火力压制', 'ARTILLERY'],
  6: ['战线支援', 'SUPPORT'],
  7: ['扇面压制', 'SUN COMMAND'],
  8: ['区域控制', 'CONTROLLER']
};
/** Changes presentation only. Existing map/hero/loadout stores remain authoritative. */
export function mountLobbyShell(onEquipment: () => void, onBack?: (pane: LobbyPane) => boolean, onConfirm?: (pane: LobbyPane) => void) {
  mountTrainingStatus();
  const names: readonly (readonly [string,
    string])[] = [['模式', 'Mode'], ['地图', 'Battlefield'], ['从者', 'Hero'], ['枪械', 'Weapons']] as const;
  const navigation = new LobbyNavigation((pane, focus) => {
    const index = stages.indexOf(pane);
    document.querySelector<HTMLElement>('.arena-shell')!.dataset.stage = pane;
    for (const step of stages) $('pane-' + step).hidden = step !== pane;
    $('stage-name').textContent = bilingual(...names[index]);
    $('stage-back').hidden = index === 0;
    $('stage-context').hidden = index < 1;
    $('map-confirm').hidden = pane !== 'battlefield' || navigation.selector !== 'battlefield';
    for (const [id, selector] of [['context-map-button', 'battlefield'], ['context-hero-button', 'heroes']]) {
      $(id).setAttribute('aria-expanded', String(pane === selector));
      $(id).classList.toggle('is-current', pane === selector);
    }
    $('hero-confirm').hidden = pane !== 'heroes';
    renderHeroConfirm();
    document.querySelector<HTMLElement>('.arena-workspace')!.scrollTop = 0;
    document.querySelector<HTMLElement>('.lobby-main')!.scrollTop = 0;
    if (pane === 'equipment') onEquipment();
    if (focus) {
      const section = $('pane-' + pane);
      section.tabIndex = -1;
      section.focus({ preventScroll: true });
    }
  }, onBack, onConfirm);
  $('stage-back').onclick = navigation.back;
  $('hero-confirm').onclick = () => navigation.confirm('equipment');
  $('map-confirm').onclick = () => navigation.confirm('heroes');
  $('deployment-hero').onclick = () => navigation.openSelector('heroes');
  $('deployment-loadout').onclick = () => navigation.show('equipment', true);
  function renderHeroConfirm() {
    $('hero-confirm').textContent = navigation.selector === 'heroes'
      ? bilingual('确认从者 ✓', 'Confirm hero ✓')
      : bilingual('确认从者 · 选择枪械 →', 'Confirm hero · Choose weapons →');
  }
  // Avoid resetting tabs or any inputs on language changes.
  const language = () => {
    $('stage-name').textContent = bilingual(...names[stages.indexOf(navigation.current)]);
    document.querySelectorAll<HTMLElement>('[data-ui-zh][data-ui-en]').forEach(el => el.textContent = bilingual(el.dataset.uiZh!, el.dataset.uiEn!));
    renderHeroConfirm();
    document.querySelector('.arena-nav')!.setAttribute('aria-label',
      bilingual('整备区域', 'Preparation areas'));
    document.querySelector('.tabs')!.setAttribute('aria-label', bilingual('游戏模式', 'Game mode'));
    $('settings-lobby').setAttribute('aria-label', bilingual('操作设置', 'Control settings'));
    $('pane-heroes').setAttribute('aria-label', bilingual('选择从者', 'Choose a hero'));
    $('pane-equipment').setAttribute('aria-label', bilingual('选择武器', 'Choose weapons'));
    document.querySelector('.online-paths')!.setAttribute('aria-label', bilingual('房间入口', 'Room entry'));
    $('peer-link').setAttribute('aria-label', bilingual('直连邀请链接', 'Direct invitation link'));
    $('loadout').setAttribute('aria-label', bilingual('出战配装', 'Loadout'));
    document.querySelector('.arena-brand')!.setAttribute('aria-label',
      bilingual('Parhelion 首页', 'Parhelion home'));
    document.querySelector('.lobby-side')!.setAttribute('aria-label', bilingual('出战准备', 'Deployment'));
  };
  language(); navigation.show(navigation.current);
  return { show: navigation.show, language, back: navigation.back, openSelector: navigation.openSelector, confirm: navigation.confirm, get selector() { return navigation.selector; }, get current() { return navigation.current; } };
}
// Keep one set of form controls so edits, saved choices and invite links survive a round trip.
export function mountMultiplayerLobby() {
  const hall = $('multiplayer-lobby');
  const shell = document.querySelector<HTMLElement>('.arena-shell')!;
  const options = document.querySelector<HTMLElement>('.match-options')!;
  const home = document.createComment('match options');
  options.before(home);
  return (open: boolean, focus?: HTMLElement) => {
    if (hall.hidden === open) {
      if (open) $('multiplayer-settings').append(options);
      else home.after(options);
      hall.hidden = !open;
      shell.hidden = open;
      shell.inert = open;
    }
    focus?.focus();
  };
}
export function heroShell(char: number, loadout: Loadout) {
  const hero = CHARACTERS[char],
    ability = ABILITIES[hero.ability],
    name = localizedName(hero.name),
    color = `#${hero.color.toString(16).padStart(6, '0')}`;
  $('pane-heroes').style.setProperty('--hero-accent', color);
  $('deployment-hero').style.setProperty('--hero-accent', color);
  $('hero-name').textContent = name;
  $('hero-role').textContent = bilingual(...roles[char]);
  $('hero-fundamentals').textContent = bilingual(`${hero.hp} 生命 · ${hero.speed} 米／秒 · ${ability.cooldown / 60} 秒技能冷却`,
    `${hero.hp} HP · ${hero.speed} m/s · ${ability.cooldown / 60}s cooldown`);
  $('context-hero').textContent = name;
  $('context-hero-button').setAttribute('aria-label', bilingual(`更换从者：${name}`, `Change hero: ${name}`));
  ($('context-avatar') as HTMLImageElement).src = './avatars/' + hero.id + '.webp';
  $('deploy-name').textContent = name;
  $('deploy-ability').textContent = bilingual(ability.name, ability.en);
  $('deployment-hero').querySelector('.deploy-glyph')!.innerHTML = heroIcon(char);
  $('deploy-loadout').textContent = loadout.map(id => displayWeaponName(id)).join(' / ');
  $('deployment-hero').setAttribute('aria-label', bilingual(`更换从者：${name}`, `Change hero: ${name}`));
  $('deployment-loadout').setAttribute('aria-label', bilingual('修改当前配装', 'Edit loadout'));
}
export function modeShell(mode: 'offline' | 'online' | 'range') {
  $('mode-badge').textContent = mode === 'online' ? bilingual('联机对局', 'ONLINE') : mode === 'range' ? bilingual('自由训练', 'PRACTICE') : bilingual('本地人机', 'LOCAL');
  for (const button of document.querySelectorAll<HTMLButtonElement>('.tab[data-mode]')) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
}
