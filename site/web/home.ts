import { bilingual, createLanguageToggle, onLanguageChange } from '../../shared-client/i18n/i18n';
import { mountStarterDownload } from './starter';

function openPeerInvite() {
  if (!/^#\d{6}$/.test(location.hash)) return false;
  const arena = new URL('/arena/', location.href);
  const map = new URLSearchParams(location.search).get('map');
  if (map) arena.searchParams.set('map', map);
  arena.hash = location.hash;
  location.replace(arena.href);
  return true;
}

window.addEventListener('hashchange', openPeerInvite);
if (!openPeerInvite()) {
  const nav = document.querySelector<HTMLElement>('.topbar-links') ?? document.querySelector<HTMLElement>('nav') ?? document.body;
  createLanguageToggle(nav);
  const labels = [...document.querySelectorAll<HTMLElement>('[data-en]')].map(element => ({
    element, zh: element.textContent ?? '', en: element.dataset.en!,
  }));
  const refresh = () => {
    for (const { element, zh, en } of labels) element.textContent = bilingual(zh, en);
    document.querySelector('meta[name="description"]')?.setAttribute('content',
      bilingual('幻日：竞技场对战与开放世界冒险。', 'Parhelion: Arena battles and an open-world adventure.'));
    document.querySelector('.topbar')?.setAttribute('aria-label', bilingual('站点导航', 'Site navigation'));
    document.querySelector('.brand')?.setAttribute('aria-label', bilingual('幻日首页', 'Parhelion home'));
  };
  refresh();
  onLanguageChange(refresh);
  mountStarterDownload();
}
