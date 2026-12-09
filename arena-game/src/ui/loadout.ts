import { bilingual, localizedName, localizeText } from '../../../shared-client/i18n/i18n.ts';
import {
  DEFAULT_LOADOUT,
  DEFAULT_UTILITY,
  FRAG,
  GRENADE,
  GUN_IDS,
  MELEE_IDS,
  MELEE_MOVE,
  SMOKE,
  TICK_HZ,
  UTILITY_CHARGES,
  UTILITY_IDS,
  WEAPONS,
  isLoadout,
  validateLoadout,
  weaponIndex,
  type Loadout,
  type UtilityId,
  type WeaponDef,
  type WeaponId
} from '../../shared/content.ts';

export interface LoadoutStorage { getItem(key: string): string | null; setItem(key: string, value: string): void }
export const LOADOUT_KEY = 'parhelion-loadout-v1';
function browserStorage(): LoadoutStorage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/** Local convenience only: both server transports independently validate the submitted tuple. */
export class LoadoutStore {
  private selection: Loadout = [...DEFAULT_LOADOUT];
  private utilityChoice: UtilityId = DEFAULT_UTILITY;
  saved = true;
  notice = '';
  constructor(private readonly storage: LoadoutStorage | undefined = browserStorage()) {
    try {
      const text = storage?.getItem(LOADOUT_KEY);
      if (text) {
        const raw = JSON.parse(text);
        if (raw?.version !== 1 || !isLoadout(raw.weapons)) throw new Error('version or selection');
        this.selection = validateLoadout(raw.weapons);
        if ((UTILITY_IDS as readonly unknown[]).includes(raw.utility)) this.utilityChoice = raw.utility;
      }
    } catch { this.notice = '本机配装记录无效，已使用默认的两把枪和一件近战；其他设置不受影响。'; }
  }
  get value(): Loadout { return [...this.selection]; }
  get utility(): UtilityId { return this.utilityChoice; }
  replace(weapons: Loadout, utility: UtilityId) {
    if (!isLoadout(weapons) || !(UTILITY_IDS as readonly string[]).includes(utility)) return;
    this.selection = [...weapons]; this.utilityChoice = utility; this.persist();
  }
  selectUtility(id: string): boolean {
    if (!(UTILITY_IDS as readonly string[]).includes(id)) return false;
    this.utilityChoice = id as UtilityId; this.persist(); return true;
  }
  private persist() {
    try {
      this.storage?.setItem(LOADOUT_KEY,
        JSON.stringify({ version: 1, weapons: this.selection, utility: this.utilityChoice }));
      this.saved = !!this.storage;
    } catch { this.saved = false; }
    this.notice = this.saved ? '配装已保存到本机；下一局生效。' : '配装已应用；当前浏览器无法持久保存。';
  }
  select(slot: number, id: string): 'slot' | 'type' | 'duplicate' | null {
    if (!Number.isInteger(slot) || slot < 0 || slot > 2) return 'slot';
    const allowed: readonly string[] = slot === 2 ? MELEE_IDS : GUN_IDS;
    if (!allowed.includes(id)) return 'type';
    if (slot < 2 && this.selection[1 - slot] === id) return 'duplicate';
    const next = [...this.selection]; next[slot] = id as WeaponId;
    this.selection = validateLoadout(next);
    this.persist();
    return null;
  }
}

/** Display labels are deliberately separate from stable weapon/protocol IDs and skin names. */
export function displayWeaponName(id: string): string {
  const names: Record<string, [string, string]> = {
    lumen: ['突击步枪', 'Assault Rifle AR'], corona: ['霰弹枪', 'Shotgun'], halo: ['精确射手步枪', 'Marksman Rifle DMR'],
    firefly: ['冲锋枪', 'Submachine Gun SMG'], longnight: ['狙击步枪', 'Sniper Rifle'],
    blade: ['单手剑', 'Sword'], polearm: ['长枪', 'Spear'], hammer: ['战锤', 'War Hammer'],
  };
  const name = names[id];
  return name ? bilingual(...name) : bilingual('未知武器', 'Unknown weapon');
}
const ROLES: Record<string, [string, string]> = {
  lumen: ['均衡全自动，适合中距离持续交火', 'Balanced automatic fire for sustained mid-range combat'],
  corona: ['近距离二十弹丸齐射，单发后需重新扣动扳机', 'Twenty-pellet close-range burst; pull the trigger for each shot'],
  halo: ['全自动精确射击，按住连发，适合中远距离', 'Precise full-auto fire, hold to keep shooting; for medium to long range'],
  firefly: ['高射速短程压制，远距离伤害较低', 'Rapid close-range fire with lower damage at distance'],
  longnight: ['慢速高伤狙击，强倍率瞄准，失手恢复慢', 'Slow, powerful sniper with high magnification and long recovery'],
  blade: ['快速突进斩，挥砍时转向也能砍中', 'Fast lunging slash; turning mid-swing still connects'],
  polearm: ['最远的突刺，需要准确朝向', 'Longest thrust; precise aim matters'],
  hammer: ['高伤宽弧重击，前摇和恢复较长', 'Heavy wide-arc hit with a long windup and recovery'],
};
export function weaponRole(id: string) { return ROLES[id] ? bilingual(...ROLES[id]) : ''; }
const lunge = (w: WeaponDef) => ((w.lunge ?? 0) * (w.windup ?? 0) / TICK_HZ).toFixed(1);
export function weaponStats(w: WeaponDef): string {
  if ((MELEE_IDS as readonly string[]).includes(w.id)) {
    return bilingual(
      `伤害 ${w.damage} · 距离 ${w.range}m · 突进 ${lunge(w)}m · 移速 +${Math.round((MELEE_MOVE.speedMultiplier - 1) * 100)}% · 受枪伤 -${Math.round((1 - MELEE_MOVE.gunDamageTaken) * 100)}% · 前摇 ${((w.windup ??
        0) / TICK_HZ).toFixed(2)}s · 间隔 ${(w.interval / TICK_HZ).toFixed(2)}s`,
      `Damage ${w.damage} · Range ${w.range}m · Lunge ${lunge(w)}m · Move +${Math.round((MELEE_MOVE.speedMultiplier - 1) * 100)}% · Gun damage taken -${Math.round((1 - MELEE_MOVE.gunDamageTaken) * 100)}% · Windup ${((w.windup ??
        0) / TICK_HZ).toFixed(2)}s · Interval ${(w.interval / TICK_HZ).toFixed(2)}s`);
  }
  const damage = w.pellets > 1 ? `${w.damage} × ${w.pellets}` : String(w.damage);
  return bilingual(`伤害 ${damage} · 弹匣 ${w.mag} · 间隔 ${(w.interval / TICK_HZ).toFixed(2)}s · 装填 ${(w.reload / TICK_HZ).toFixed(1)}s`,
    `Damage ${damage} · Magazine ${w.mag} · Interval ${(w.interval / TICK_HZ).toFixed(2)}s · Reload ${(w.reload / TICK_HZ).toFixed(1)}s`);
}

export const UTILITY_INFO: Record<UtilityId, { name: [string, string]; role: [string, string] }> = {
  frag: {
    name: ['破片手雷', 'Frag grenade'],
    role: [`${FRAG.fuse / TICK_HZ}s 引信，到时若仍在空中则等触地再炸。半径 ${FRAG.radius}m 内、未被实墙或楼板隔开的敌人必死；门窗和开口挡不住，护盾也挡不住，不伤队友`,
    `After a ${FRAG.fuse / TICK_HZ}s fuse, explodes on ground contact. Every enemy within ${FRAG.radius}m dies unless a solid wall or floor is in the way; doorways, windows and shields do not stop it, teammates are safe`]
  },
  smoke: {
    name: ['烟雾弹', 'Smoke grenade'],
    role: [`每条命 ${UTILITY_CHARGES.smoke} 颗（手雷 ${UTILITY_CHARGES.frag} 颗）。触地后 1 秒内涌出半径 ${SMOKE.radius}m、高 ${SMOKE.height}m 的烟幕，持续 ${SMOKE.life / TICK_HZ}s；遇墙贴墙填满、不穿墙。遮挡双方视线和名牌，子弹正常穿过。破片手雷在烟里爆炸会炸开约 ${SMOKE.hole.life / TICK_HZ}s 的空洞`,
    `${UTILITY_CHARGES.smoke} per life (frags: ${UTILITY_CHARGES.frag}). Within a second of landing it billows into a ${SMOKE.radius}m wide, ${SMOKE.height}m tall cloud for ${SMOKE.life / TICK_HZ}s that fills up against walls instead of passing through them. Hides both teams’ sight and nameplates; bullets pass at full damage. A frag going off inside blows a hole for about ${SMOKE.hole.life / TICK_HZ}s`]
  },
};
export const utilityCooldownSeconds = () => GRENADE.cooldown / TICK_HZ;
export const utilityCharges = (kind: UtilityId = 'frag') => UTILITY_CHARGES[kind];

export function loadoutCards(loadout: Loadout, keyLabel: (action: string) => string, skins: readonly number[] = []) {
  return loadout.map((id, slot) => {
    const weapon = WEAPONS[weaponIndex(id)];
    const skinIndex = weapon.skins[skins[weaponIndex(id)]] ? skins[weaponIndex(id)] : 0;
    return {
      skinIndex, skinName: localizedName(weapon.skins[skinIndex].name),
      slot,
      id,
      weapon,
      key: keyLabel(`weapon${slot + 1}`),
      label: slot === 2 ? bilingual('近战', 'Melee') : bilingual(`枪械 ${slot + 1}`, `Gun ${slot + 1}`),
      role: weaponRole(id), stats: weaponStats(weapon),
      choices: (slot === 2 ? MELEE_IDS : GUN_IDS).map((choice) => ({
        id: choice, name: displayWeaponName(choice),
        disabled: slot < 2 && loadout[1 - slot] === choice,
      })),
    };
  });
}

/** Current runtime indices are weapon-indexed, never loadout-slot-indexed.
 * Persisted legacy positions must first pass through readSkinSelection. */
export function sanitizedSkins(raw: unknown): number[] {
  return WEAPONS.map((w, i) => {
    const n: unknown = Array.isArray(raw) ? raw[i] : undefined;
    return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < w.skins.length ? n : 0;
  });
}

/** Pure presentation derived from authoritative/predicted state, easy to exercise without WebGL. */
export function weaponHud(state: {
  weapon: number; weaponSlot: number; loadout: Loadout; ammo: number[];
  reload: number; fireCd: number; meleeWindup: number;
}, skins: number[], waitingToFire = false) {
  const w = WEAPONS[state.weapon];
  const melee = w.kind === 'melee';
  const windup = state.meleeWindup / TICK_HZ;
  const cooldown = state.fireCd / TICK_HZ;
  const fireWait = state.fireCd > 0 && (waitingToFire || !w.auto);
  const seconds = (ticks: number) => (Math.ceil(ticks * 10 / TICK_HZ) / 10).toFixed(1);
  let gunDetail = `/ ${w.mag}`;
  if (state.reload > 0) gunDetail = `${seconds(state.reload)}s`;
  else if (fireWait) gunDetail = bilingual(`开火等待 ${seconds(state.fireCd)}s`, `Ready in ${seconds(state.fireCd)}s`);
  return {
    melee,
    waiting: !melee && (state.reload > 0 || fireWait),
    ammo: melee ? localizeText(windup > 0 ? '蓄势' : cooldown > 0 ? '恢复' : '就绪') : state.reload > 0 ? localizeText('装填中') : String(state.ammo[state.weapon]),
    detail: melee ? (windup > 0 ? bilingual(`${windup.toFixed(1)}s · 攻击已起手`, `${windup.toFixed(1)}s · Windup`) : cooldown > 0 ? `${cooldown.toFixed(1)}s` : bilingual(`${w.range}m · 近战`, `${w.range}m · Melee`)) : gunDetail,
    name: displayWeaponName(w.id),
    scope: w.id === 'longnight' ? bilingual('狙击镜', 'SNIPER SCOPE') : bilingual('精确射手瞄镜', 'DMR'),
    slots: state.loadout.map((id, slot) => ({ name: displayWeaponName(id), active: slot === state.weaponSlot })),
  };
}
