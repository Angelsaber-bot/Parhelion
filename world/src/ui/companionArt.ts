import type { CompanionId } from '../companions/contracts';

export const wandererPortrait = new URL('../../assets/portraits/wanderer.webp', import.meta.url).href;

// Each portrait depicts the same authored companion in both game modes.
// Static URLs let Vite fingerprint the files without fetching a showroom on entry.
const portraits: Record<CompanionId, string> = {
  saber: new URL('../../../arena-game/public/avatars/saber.webp?no-inline', import.meta.url).href,
  blackbeard: new URL('../../../arena-game/public/avatars/blackbeard.webp?no-inline', import.meta.url).href,
  napoleon: new URL('../../../arena-game/public/avatars/napoleon.webp?no-inline', import.meta.url).href,
  musashi: new URL('../../../arena-game/public/avatars/musashi.webp?no-inline', import.meta.url).href,
  jeanne: new URL('../../../arena-game/public/avatars/jeanne.webp?no-inline', import.meta.url).href,
  ozymandias: new URL('../../../arena-game/public/avatars/ozymandias.webp?no-inline', import.meta.url).href,
  qinShiHuang: new URL('../../../arena-game/public/avatars/qin.webp?no-inline', import.meta.url).href,
};
export const companionPortrait = (id: CompanionId) => portraits[id];
const illustrations: Partial<Record<CompanionId, string>> = {
  saber: new URL('../../assets/cinematics/saber-cut-in-v2.webp', import.meta.url).href,
  blackbeard: new URL('../../assets/cinematics/blackbeard-cut-in-v2.webp', import.meta.url).href,
  napoleon: new URL('../../assets/cinematics/napoleon-cut-in-v2.webp', import.meta.url).href,
  musashi: new URL('../../assets/cinematics/musashi-cut-in-v2.webp', import.meta.url).href,
};
export const companionIllustration = (id: CompanionId) => illustrations[id] ?? portraits[id];
