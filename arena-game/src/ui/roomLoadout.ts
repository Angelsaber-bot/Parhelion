import { bilingual, localizedName } from '../../../shared-client/i18n/i18n.ts';
import { CHARACTERS, PLAYABLE_HERO_INDICES, WEAPONS, weaponIndex, UTILITY_IDS, type Loadout } from '../../shared/content.ts';
import type { PlayerSnap } from '../../shared/match.ts';
import type { RoomAction } from '../../shared/protocol.ts';
import { loadoutCards, displayWeaponName, UTILITY_INFO } from './loadout.ts';
import { showWeaponThumbnail } from './weaponThumbnails.ts';

type Choice = Extract<RoomAction, { kind: 'loadout' }>;
/** Drafts stay inside this dialog until the room authority accepts Confirm. */
export function openRoomLoadout(player: Pick<PlayerSnap, 'char' | 'loadout' | 'skins' | 'utility'>, submit: (choice: Choice) => void, inRoom = true) {
  if (document.getElementById('room-loadout-dialog')) return;
  const returnFocus = document.activeElement as HTMLElement | null;
  const dialog = document.createElement('dialog');
  dialog.id = 'room-loadout-dialog';
  dialog.setAttribute('aria-labelledby', 'room-loadout-title');
  dialog.setAttribute('data-i18n-ignore', '');
  let choice: Choice = { kind: 'loadout', char: player.char, loadout: [...player.loadout], skins: [...player.skins], utility: player.utility };
  dialog.innerHTML = `<header><div><small>${bilingual('房间整备', 'ROOM PREPARATION')}</small><h2 id="room-loadout-title">${bilingual('编辑你的配装', 'Edit your loadout')}</h2></div><button data-cancel type="button">${inRoom ? bilingual('← 返回房间', '← Back to room') : bilingual('← 返回大厅', '← Back to lobby')}</button></header><p class="muted">${inRoom ? bilingual('编辑会取消就绪。确认后应用修改。', 'Editing clears Ready. Confirm to apply your changes.') : bilingual('确认后保存你的出战配装。', 'Confirm to save your loadout for your next room.')}</p><label>${bilingual('出战从者', 'Your hero')}<select data-hero></select></label><div class="room-loadout-slots"></div><label>${bilingual('道具', 'Utility')}<select data-utility></select></label><p data-status role="status"></p><footer><button data-cancel type="button">${bilingual('取消', 'Cancel')}</button><button data-confirm class="primary" type="button">${bilingual('确认配装 ✓', 'Confirm loadout ✓')}</button></footer>`;
  const hero = dialog.querySelector<HTMLSelectElement>('[data-hero]')!;
  for (const index of PLAYABLE_HERO_INDICES) hero.add(new Option(localizedName(CHARACTERS[index].name), String(index), false, index === choice.char));
  hero.onchange = () => { choice.char = Number(hero.value); };
  const utility = dialog.querySelector<HTMLSelectElement>('[data-utility]')!;
  for (const id of UTILITY_IDS) utility.add(new Option(bilingual(...UTILITY_INFO[id].name), id, false, id === choice.utility));
  utility.onchange = () => { choice.utility = utility.value as Choice['utility']; };
  function render() {
    const slots = dialog.querySelector('.room-loadout-slots')!;
    slots.replaceChildren();
    for (const card of loadoutCards(choice.loadout, () => '')) {
      const row = document.createElement('section');
      row.className = 'room-loadout-slot';
      const label = document.createElement('label'); label.textContent = card.label;
      const select = document.createElement('select'); select.setAttribute('aria-label', card.label);
      for (const item of card.choices) { const option = new Option(item.name, item.id, false, item.id === card.id); option.disabled = item.disabled; select.add(option); }
      select.onchange = () => { const next = [...choice.loadout] as Loadout; next[card.slot] = select.value as Loadout[number]; choice.loadout = next; render(); };
      label.append(select);
      const image = document.createElement('img'); image.alt = displayWeaponName(card.id);
      showWeaponThumbnail(image, card.id, choice.skins[weaponIndex(card.id)]);
      const finish = document.createElement('button'); finish.type = 'button';
      finish.textContent = localizedName(WEAPONS[weaponIndex(card.id)].skins[choice.skins[weaponIndex(card.id)]]?.name ?? '') + ' · ' + bilingual('更换皮肤 →', 'Change finish →');
      finish.onclick = async () => {
        finish.disabled = true;
        try {
          const { openArmory } = await import('../weapons/armory.ts');
          if (!dialog.open) return;
          openArmory({ weapon: card.id, skins: choice.skins, equip: (weapon, skin) => { choice.skins[weapon] = skin; render(); return { saved: true }; } });
        } catch { dialog.querySelector('[data-status]')!.textContent = bilingual('皮肤预览暂时不可用，请重试。', 'Finish preview unavailable. Please retry.'); }
        finally { finish.disabled = false; }
      };
      row.append(label, image, finish); slots.append(row);
    }
  }
  dialog.querySelectorAll<HTMLButtonElement>('[data-cancel]').forEach(button => button.onclick = () => dialog.close());
  dialog.querySelector<HTMLButtonElement>('[data-confirm]')!.onclick = () => {
    dialog.querySelector<HTMLButtonElement>('[data-confirm]')!.disabled = true;
    dialog.querySelector('[data-status]')!.textContent = bilingual('正在确认…', 'Confirming…');
    submit(choice);
  };
  dialog.addEventListener('close', () => { dialog.remove(); if (returnFocus?.isConnected) returnFocus.focus(); }, { once: true });
  document.body.append(dialog); render(); dialog.showModal();
}
