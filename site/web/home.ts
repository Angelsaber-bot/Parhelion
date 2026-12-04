import { createLanguageToggle, localizeDom, onLanguageChange } from '../../shared-client/i18n';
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
  const refresh = () => localizeDom(document);
  refresh();
  onLanguageChange(refresh);
  mountStarterDownload();
}
