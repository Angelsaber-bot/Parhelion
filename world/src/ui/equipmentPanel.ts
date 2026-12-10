import { bilingual, onLanguageChange } from '../../../shared-client/i18n/i18n';
import { WORLD_GUNS, WORLD_MELEE, type WorldGunId, type WorldMeleeId } from '../weapons/worldArsenal';

type Armament = typeof WORLD_GUNS[number] | typeof WORLD_MELEE[number];
interface EquipmentOptions {
  armed(): boolean;
  done: ReadonlySet<string>;
  gun(): WorldGunId;
  melee(): WorldMeleeId;
  equipGun(id: WorldGunId): boolean;
  equipMelee(id: WorldMeleeId): boolean;
}

/** Reads the existing arsenal/unlock catalogue; the simulation still validates every equip. */
export function createEquipmentPanel(options: EquipmentOptions) {
  const root = document.createElement('dialog');
  root.id = 'world-equipment';
  root.setAttribute('aria-labelledby', 'world-equipment-heading');
  const header = document.createElement('header'), title = document.createElement('h2'), back = document.createElement('button');
  title.id = 'world-equipment-heading';
  back.type = 'button';
  header.append(title, back);
  const rack = document.createElement('div'), list = document.createElement('div'), detail = document.createElement('section');
  rack.className = 'equipment-rack';
  list.className = 'equipment-list';
  const image = document.createElement('div'), kind = document.createElement('small'), name = document.createElement('h3'),
    role = document.createElement('p'), status = document.createElement('p'), equip = document.createElement('button');
  image.className = 'armament-art';
  status.setAttribute('role', 'status');
  equip.type = 'button';
  detail.append(image, kind, name, role, status, equip);
  rack.append(list, detail); root.append(header, rack); document.body.append(root);
  const all: readonly Armament[] = [...WORLD_GUNS, ...WORLD_MELEE];
  let selected = 0;
  function isOwned(item: Armament) { return options.armed() && (!item.unlock || options.done.has(item.unlock.flag)); }
  function isEquipped(item: Armament) { return isOwned(item) && (item.id === options.gun() || item.id === options.melee()); }
  const buttons = all.map((item, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.addEventListener('click', () => { selected = index; render(); });
    list.append(button);
    return button;
  });
  function render() {
    title.textContent = bilingual('装备', 'Equipment'); back.textContent = bilingual('返回', 'Back');
    list.setAttribute('aria-label', bilingual('武器架', 'Weapon rack'));
    all.forEach((item, index) => {
      const button = buttons[index];
      button.textContent = bilingual(...item.name);
      button.setAttribute('aria-pressed', String(selected === index));
      button.dataset.owned = String(isOwned(item));
      button.dataset.equipped = String(isEquipped(item));
    });
    const item = all[selected];
    image.style.backgroundPosition = `${selected % 2 * 100}% ${Math.floor(selected / 2) * 100 / 3}%`;
    kind.textContent = 'pellets' in item ? bilingual('远程武器', 'Firearm') : bilingual('近战武器', 'Melee weapon');
    name.textContent = bilingual(...item.name); role.textContent = bilingual(...item.role);
    status.textContent = !options.armed() ? bilingual('前往幻日谷工坊的武器架领取起始装备。', 'Collect your starting equipment at the valley armory.')
      : !isOwned(item) && item.unlock ? bilingual(...item.unlock.how) : '';
    equip.disabled = !isOwned(item) || isEquipped(item);
    equip.textContent = isEquipped(item) ? bilingual('已装备', 'Equipped') : isOwned(item) ? bilingual('装备武器', 'Equip weapon') : bilingual('尚未获得', 'Unobtained');
  }
  equip.onclick = () => {
    const item = all[selected];
    if (!root.open || !isOwned(item) || isEquipped(item)) return;
    if ('pellets' in item) options.equipGun(item.id); else options.equipMelee(item.id);
    render();
  };
  back.onclick = () => root.close();
  for (const type of ['click', 'mousedown', 'keydown', 'keyup', 'wheel']) root.addEventListener(type, event => event.stopPropagation());
  const off = onLanguageChange(() => { if (root.open) render(); });
  return {
    show() {
      if (root.open) return;
      selected = Math.max(0, all.findIndex(item => item.id === options.gun()));
      image.style.backgroundImage = `url("${new URL('../../assets/interface/arsenal.webp', import.meta.url).href}")`;
      render(); root.showModal(); back.focus();
    },
    dispose() { off(); root.remove(); },
  };
}
