import { describe, expect, it, vi } from 'vitest';
import { LobbyNavigation, type LobbyPane } from '../src/ui/lobbyShell.ts';
import { LoadoutStore, loadoutCards } from '../src/ui/loadout.ts';
import { WEAPONS, weaponIndex } from '../shared/content.ts';
import { readSkinSelection, withSkinSelection } from '../src/cosmetics/skinSelection.ts';

for (const mode of ['Solo', 'Practice']) describe(`${mode} context navigation`, () => {
  it.each(['battlefield', 'heroes'] as const)('returns from %s to equipment after confirmation without resetting gear', selector => {
    const screens: LobbyPane[] = [], commit = vi.fn(), cancel = vi.fn();
    const nav = new LobbyNavigation(pane => screens.push(pane), undefined, commit);
    const store = new LoadoutStore(undefined); store.select(0, 'longnight');
    const skins = WEAPONS.map(() => 1), before = store.value;
    nav.show('equipment'); nav.openSelector(selector, cancel);
    expect(nav.current).toBe(selector); expect(nav.selector).toBe(selector);
    nav.confirm('heroes');
    expect(screens).toEqual(['equipment', selector, 'equipment']);
    expect(commit).toHaveBeenCalledExactlyOnceWith(selector); expect(cancel).not.toHaveBeenCalled();
    expect(store.value).toEqual(before);
    expect(loadoutCards(store.value, () => '', skins)[0].skinIndex).toBe(1);
  });
  it('Back cancels a context draft and returns to its exact parent before ordinary back behavior', () => {
    const cancel = vi.fn(), hostNavigation = vi.fn(() => false), commit = vi.fn();
    const nav = new LobbyNavigation(() => {}, hostNavigation, commit);
    nav.show('heroes'); nav.openSelector('battlefield', cancel); nav.back();
    expect(nav.current).toBe('heroes'); expect(cancel).toHaveBeenCalledOnce();
    expect(commit).not.toHaveBeenCalled(); expect(hostNavigation).not.toHaveBeenCalled();
    nav.back(); expect(nav.current).toBe('battlefield'); expect(hostNavigation).toHaveBeenCalledWith('heroes');
  });
  it('switches context selectors without losing the original screen or committing the discarded draft', () => {
    const cancelMap = vi.fn(), cancelHero = vi.fn();
    const nav = new LobbyNavigation(() => {});
    nav.show('equipment'); nav.openSelector('battlefield', cancelMap); nav.openSelector('heroes', cancelHero);
    expect(cancelMap).toHaveBeenCalledOnce(); expect(nav.current).toBe('heroes');
    nav.confirm('equipment'); expect(nav.current).toBe('equipment'); expect(cancelHero).not.toHaveBeenCalled();
  });
});
it('equipped-card skin names follow catalog weapons when the loadout order changes and survive persistence', () => {
  const skins = WEAPONS.map((w, i) => i % w.skins.length);
  const saved = readSkinSelection(withSkinSelection({}, skins));
  const cards = loadoutCards(['longnight', 'lumen', 'polearm'], () => '', saved);
  for (const card of cards) {
    expect(card.skinIndex).toBe(skins[weaponIndex(card.id)]);
    expect(card.skinName).toBeTruthy();
  }
  expect(cards.map(card => card.id)).toEqual(['longnight', 'lumen', 'polearm']);
  expect(loadoutCards(['longnight', 'lumen', 'polearm'], () => '', [-1, 999])[0].skinIndex).toBe(0);
});
