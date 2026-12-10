import { bilingual, getLanguage, onLanguageChange } from '../../../shared-client/i18n/i18n';
import { installSettingsNavigation } from './settingsNavigation';
import { wandererPortrait } from './companionArt';
import { interfaceIcon, type InterfaceIcon } from './interfaceIcons';
import type { atlasProgress } from '../exploration/mapIcons';

interface InterfaceOptions {
  start: HTMLElement;
  entryLabel(): string;
  region(): string;
  atlas(): ReturnType<typeof atlasProgress>;
  showEquipment(): void;
  clearInput(): void;
  mapBinding(code: string): boolean;
  label(action: string): string;
  subscribe(listener: () => void): () => unknown;
}
export function installWorldInterface(options: InterfaceOptions) {
  const { start } = options;
  const disposeSettingsNavigation = installSettingsNavigation(document.getElementById('world-settings')!);
  const get = (id: string) => document.getElementById(id)!;
  const button = (id: string) => { const el = document.createElement('button'); el.type = 'button'; el.id = id; return el; };
  const panel = document.createElement('section');
  panel.className = 'world-menu';
  const brand = document.createElement('header'), home = document.createElement('a');
  brand.className = 'world-menu-brand';
  home.href = '/'; home.className = 'world-wordmark';
  const title = start.querySelector('h1')!, edition = start.querySelector('p:not(#loading)')!;
  const mark = document.createElement('img');
  mark.src = new URL('../../../site/web/assets/mark.svg', import.meta.url).href; mark.alt = ''; mark.width = mark.height = 48;
  home.append(mark, title);
  brand.append(edition, home);
  const loading = get('loading'); loading.setAttribute('role', 'status');
  const enter = button('world-enter'); enter.disabled = true;
  const navigation = document.createElement('nav'); navigation.className = 'world-menu-navigation';
  const more = get('world-more-journey'), dragEntry = get('world-drag-controls');
  const atlasOpen = button('world-map-open'), equipment = button('world-equipment-open');
  const navButtons: [HTMLElement, InterfaceIcon][] = [
    [get('world-quest-journal-open'), 'quests'], [atlasOpen, 'map'],
    [get('servant-open'), 'servants'], [equipment, 'equipment'],
    [get('world-travel-open'), 'travel'], [get('settings-open'), 'settings'],
  ];
  for (const [el, icon] of navButtons) {
    const slot = document.createElement('div'); slot.className = 'world-menu-slot';
    slot.append(interfaceIcon(icon), el); navigation.append(slot);
  }
  const claimsOpen = document.getElementById('world-servant-claims-open');
  more.append(get('world-adventure-continue'));
  if (claimsOpen) more.append(claimsOpen);
  const coopOpen = document.getElementById('world-coop-open');
  const coopSlot = document.createElement('div');
  if (coopOpen) {
    coopSlot.className = 'world-menu-slot world-menu-coop-slot';
    coopOpen.classList.add('world-menu-coop');
    coopSlot.append(interfaceIcon('coop'), coopOpen);
  }
  const locale = document.querySelector<HTMLElement>('body > .parhelion-language');
  const bottom = document.createElement('div'); bottom.className = 'world-menu-bottom';
  if (locale) bottom.append(locale);
  const place = document.createElement('aside'), placeLabel = document.createElement('small'), placeName = document.createElement('strong');
  place.className = 'world-menu-place'; place.append(placeLabel, placeName);
  const footer = document.createElement('div'); footer.id = 'world-shortcuts'; footer.className = 'hud';
  panel.append(brand, loading, enter, dragEntry, navigation, ...(coopOpen ? [coopSlot] : []), more, bottom);
  start.append(panel, place); document.body.append(footer);
  // Only the explicit entry action bubbles through the rail to the native pointer-lock handler.
  panel.addEventListener('click', event => { if (event.target !== enter) event.stopPropagation(); });
  equipment.onclick = event => { event.stopPropagation(); options.showEquipment(); };

  const map = get('bigmap'), mapSide = document.createElement('aside'), mapTitle = document.createElement('h2'),
    mapRegion = document.createElement('p'), legend = document.createElement('ul'), back = button('world-map-back');
  mapSide.className = 'world-map-key'; mapTitle.id = 'world-map-title';
  map.setAttribute('role', 'dialog'); map.setAttribute('aria-labelledby', mapTitle.id); map.setAttribute('aria-modal', 'true');
  const exploration = document.createElement('details'), explorationTitle = document.createElement('summary'),
    progress = document.createElement('dl'), station = document.createElement('small'),
    commissions = document.createElement('details'), commissionTitle = document.createElement('summary'),
    commissionList = document.createElement('ol');
  exploration.open = true;
  exploration.append(explorationTitle, progress, station); commissions.append(commissionTitle, commissionList);
  mapSide.append(mapTitle, mapRegion, legend, exploration, commissions, back); map.append(mapSide);
  let menuMap = false;
  atlasOpen.onclick = event => {
    event.stopPropagation(); options.clearInput(); menuMap = true; map.classList.add('open'); back.focus();
  };
  function closeMap() {
    options.clearInput(); map.classList.remove('open');
    if (menuMap) { menuMap = false; atlasOpen.focus(); }
  }
  back.onclick = closeMap;
  const mapKey = (event: KeyboardEvent) => {
    if (!map.classList.contains('open') || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'Tab') {
      const stops = [...mapSide.querySelectorAll<HTMLElement>('summary,button')];
      const current = stops.indexOf(document.activeElement as HTMLElement);
      const next = event.shiftKey ? (current <= 0 ? stops.length - 1 : current - 1) : (current + 1) % stops.length;
      event.preventDefault(); stops[next].focus();
    }
    if (menuMap) {
      if (event.key === 'Escape' || options.mapBinding(event.code)) { event.preventDefault(); closeMap(); }
      event.stopPropagation();
    }
  };
  document.addEventListener('keydown', mapKey, true);
  const portrait = document.createElement('img');
  portrait.className = 'vitals-portrait'; portrait.alt = ''; portrait.src = wandererPortrait; portrait.decoding = 'async';
  get('world-vitals').append(portrait);
  const explorerName = document.createElement('strong'); explorerName.className = 'vitals-name'; get('world-vitals').append(explorerName);
  const icons: Element[] = [];
  for (const row of document.querySelectorAll<HTMLElement>('#world-action-bar [data-action]')) {
    const icon = interfaceIcon(row.dataset.action as InterfaceIcon, 'world-action-icon'); row.prepend(icon); icons.push(icon);
  }
  get('toast').setAttribute('role', 'status');
  document.body.classList.add('world-interface');
  document.body.classList.toggle('world-debug', new URLSearchParams(location.search).has('stats'));
  let disposed = false, lastMenu = '', lastAtlas = '';
  const refreshPlace = () => {
    if (start.classList.contains('hidden') && !map.classList.contains('open')) return;
    const name = options.region();
    if (placeName.textContent !== name) { placeName.textContent = name; mapRegion.textContent = name; }
    if (map.classList.contains('open')) {
      const info = options.atlas(), signature = JSON.stringify(info);
      if (signature === lastAtlas) return;
      lastAtlas = signature;
      explorationTitle.textContent = bilingual('地区探索', 'Exploration');
      progress.replaceChildren(...info.exploration.flatMap(([name, percent]) => {
        const label = document.createElement('dt'), value = document.createElement('dd');
        label.textContent = name; value.textContent = percent; return [label, value];
      }));
      station.textContent = info.station; commissionTitle.textContent = info.commissionTitle;
      commissionList.replaceChildren(...info.commissions.map(line => { const li = document.createElement('li'); li.textContent = line; return li; }));
    }
  };
  const observer = new MutationObserver(refreshPlace);
  observer.observe(start, { attributes: true, attributeFilter: ['class'] });
  observer.observe(map, { attributes: true, attributeFilter: ['class'] });
  const render = () => {
    if (disposed) return;
    refreshPlace();
    const entry = options.entryLabel();
    const menuKey = [getLanguage(), entry, options.label('map'), options.label('help'), options.label('settings')].join('|');
    if (menuKey === lastMenu) return;
    lastMenu = menuKey; enter.textContent = entry;
    home.setAttribute('aria-label', bilingual('幻日首页', 'Parhelion home'));
    panel.setAttribute('aria-label', bilingual('游戏菜单', 'Game menu'));
    navigation.setAttribute('aria-label', bilingual('旅途菜单', 'Journey menu'));
    mapTitle.textContent = bilingual('世界地图', 'World map'); back.textContent = bilingual('返回', 'Back');
    const labels: Record<string, [string, string]> = {
      'world-quest-journal-open': ['任务指引', 'Quests'], 'world-map-open': ['世界地图', 'World map'],
      'world-servant-claims-open': ['从者契约', 'Servant pacts'], 'world-travel-open': ['据点旅行', 'Travel'],
      'settings-open': ['设置', 'Settings'], 'world-equipment-open': ['装备', 'Equipment'],
      'world-adventure-continue': ['追踪当前主线', 'Track current story'], 'world-arena-training-open': ['竞技训练', 'Arena practice'],
      'world-campaign-journal-open': ['居民纪事与续篇', 'Chronicles & continuation'], 'world-compact-relay-track': ['突破演练', 'Breach exercise'],
    };
    for (const [id, label] of Object.entries(labels)) { const el = document.getElementById(id); if (el) el.textContent = bilingual(...label); }
    more.querySelector('summary')!.textContent = bilingual('更多旅途选项', 'More journey options');
    placeLabel.textContent = bilingual('所在地区', 'Current region');
    explorerName.textContent = bilingual('旅人', 'Wanderer');
    const legendLabels = [['你的位置', 'Your position'], ['追踪目标', 'Tracked objective'], ['同行旅人', 'Co-op partner']] as const;
    legend.replaceChildren(...legendLabels.map(([zh, en]) => { const li = document.createElement('li'); li.textContent = bilingual(zh, en); return li; }));
    const hints = [['map', bilingual('地图', 'Map')], ['help', bilingual('操作', 'Controls')], ['settings', bilingual('设置', 'Settings')]];
    footer.replaceChildren(...hints.map(([action, name]) => {
      const item = document.createElement('span'), key = document.createElement('kbd');
      key.textContent = options.label(action); item.append(key, ' ' + name); return item;
    }));
  };
  render(); const localeOff = onLanguageChange(render), settingsOff = options.subscribe(render);
  return {
    ready() { enter.disabled = false; },
    dispose() {
      if (disposed) return;
      disposed = true; observer.disconnect(); disposeSettingsNavigation();
      document.removeEventListener('keydown', mapKey, true);
      localeOff(); settingsOff(); footer.remove(); enter.remove(); place.remove(); mapSide.remove(); portrait.remove(); explorerName.remove();
      panel.replaceWith(...panel.childNodes); icons.forEach(icon => icon.remove());
      document.body.classList.remove('world-interface', 'world-debug');
    },
  };
}
