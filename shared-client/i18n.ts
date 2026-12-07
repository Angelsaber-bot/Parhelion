/** Runtime locale shared by Home, Arena and World. No networking or simulation dependency. */
import { TEXT_PAIRS } from './locales.js';
export type Language = 'zh' | 'en';
export interface LocaleStorage { getItem(key: string): string | null; setItem(key: string, value: string): void }
export const LANGUAGE_KEY = 'parhelion-language-v1';
export const MESSAGES = {
  language: { zh: '语言', en: 'Language' },
  languageChanged: { zh: '已切换为中文', en: 'Language changed to English' },
  controls: { zh: '操作设置', en: 'Controls' },
  loadingMap: { zh: '加载地图… {percent}%', en: 'Loading map… {percent}%' },
  unassigned: { zh: '未设置', en: 'Unassigned' },
} as const;
export type MessageKey = keyof typeof MESSAGES;
function browserStorage(): LocaleStorage | undefined { try { return typeof localStorage === 'undefined' ? undefined : localStorage; } catch { return undefined; } }
/**
 * Players start in English; Chinese is one pick away in the language menu and is remembered.
 * Without any browser storage (Node tools, the server) the Chinese source text is used as-is.
 */
export const DEFAULT_LANGUAGE: Language = 'en';
export function readLanguage(storage: LocaleStorage | undefined = browserStorage()): Language {
  if (!storage) return 'zh';
  try { const stored = storage.getItem(LANGUAGE_KEY); return stored === 'zh' || stored === 'en' ? stored : DEFAULT_LANGUAGE; } catch { return DEFAULT_LANGUAGE; }
}
let current: Language = readLanguage();
const listeners = new Set<() => void>();
export const getLanguage = (): Language => current;
export function setLanguage(language: Language, storage: LocaleStorage | undefined = browserStorage()): void {
  if (language !== 'zh' && language !== 'en') return;
  try { storage?.setItem(LANGUAGE_KEY, language); } catch { /* Private browsing: in-memory selection still works. */ }
  if (language === current) return;
  current = language;
  if (typeof document !== 'undefined') document.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en';
  listeners.forEach((fn) => fn());
}
export function onLanguageChange(fn: () => void): () => void { listeners.add(fn); return () => listeners.delete(fn); }
export const bilingual = (zh: string, en: string): string => current === 'en' ? en : zh;
/** Unknown keys are errors during development; never show a raw translation key in the UI. */
export function t(key: MessageKey, params: Record<string, string | number> = {}): string {
  const entry = Object.prototype.hasOwnProperty.call(MESSAGES, key) ? MESSAGES[key] : undefined;
  if (!entry) return bilingual('暂不可用', 'Unavailable');
  return entry[current].replace(/\{(\w+)\}/g, (_match, name: string) => String(params[name] ?? '—'));
}
const exact = new Map<string, string>(TEXT_PAIRS);
const phrases = [...TEXT_PAIRS].filter(([zh]) => /[\u3400-\u9fff]/.test(zh)).sort((a, b) => b[0].length - a[0].length);
const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const phrasePattern = new RegExp(phrases.map(([zh]) => escapeRegex(zh)).join('|'), 'g');
/** Source labels inherited in English are localized too; these are catalog/UI values, never names. */
const SOURCE_LABELS: Record<string, readonly [string, string]> = {
  'The private room connection timed out. Reopen the invitation to try again.': ['好友房连接超时，请重新打开邀请。', 'The private room connection timed out. Reopen the invitation to try again.'],
  'The private room connection closed.': ['好友房连接已关闭。', 'The private room connection closed.'],
  'The private room relay stopped draining.': ['好友房中继暂时无法传输，请重新连接。', 'The private room relay stopped draining.'],
  'The private room relay closed.': ['好友房中继已关闭。', 'The private room relay closed.'],
  'Invalid direct match handshake.': ['好友房连接验证失败。', 'Invalid direct match handshake.'],
  'Invalid direct invitation.': ['好友房邀请无效。', 'Invalid direct invitation.'],
  'The host has not opened this private room. Ask them to press Start, then reopen the invitation.': ['房主尚未开启好友房。请让房主点击开始，然后重新打开邀请。', 'The host has not opened this private room. Ask them to press Start, then reopen the invitation.'],
  'Private room signaling closed. Reopen the invitation to try again.': ['好友房连接已中断，请重新打开邀请。', 'Private room signaling closed. Reopen the invitation to try again.'],
  'Direct connection closed.': ['直连已关闭。', 'Direct connection closed.'],
  'P2P 好友直连': ['好友直连', 'Peer-to-peer match'],
  '领取 Lumen AR 与弹药': ['领取突击步枪与弹药', 'Collect an AR and ammunition'],
  '领取 Lumen AR 与弹药，去靶场试试手感': ['已领取突击步枪与弹药，可以去靶场试枪', 'AR and ammunition collected. Try them at the firing range.'],
  Dawn: ['曙光', 'Dawn'], Ember: ['余烬', 'Ember'], Sakura: ['樱花', 'Sakura'], Graphite: ['石墨', 'Graphite'], Aurora: ['极光', 'Aurora'], Solar: ['日耀', 'Solar'],
  'Lumen AR': ['突击步枪', 'Assault Rifle AR'], 'Corona SG': ['霰弹枪', 'Shotgun'], 'Halo DMR': ['精确射手步枪', 'Marksman Rifle DMR'],
  'PARHELION / CONTROLS': ['操作设置', 'Controls'], 'PARHELION / WAYFARER ARMORY': ['旅人武装', 'Wayfarer Armory'],
  'Parhelion · World Alpha 白盒': ['幻日大世界', 'Parhelion World'], 'Parhelion · 幻日谷 World Alpha': ['幻日谷', 'Parhelion Valley'],
  'Parhelion · 幻日': ['幻日', 'Parhelion'],
  'HOMEWARD 归灯回街': ['归灯回街', 'HOMEWARD Circuit'], 'ASTER 研究站': ['极光研究站', 'ASTER Research Station'],
  'CAM LANN 誓约荒原': ['誓约荒原', 'CAM LANN Oathfield'], 'BLACKFLAG 黑帆战舰': ['黑帆战舰', 'BLACKFLAG Battle Galleon'],
  'FROSTCOURT 永冬庭院': ['永冬庭院', 'FROSTCOURT Winter Courtyard'], 'SAKURA 樱庭': ['樱庭', 'SAKURA Shrine'],
  'LISHAN 骊山地宫': ['骊山地宫', 'LISHAN Buried Army'], 'SUNTEMPLE 日轮神殿': ['日轮神殿', 'SUNTEMPLE Temple of the Sun'],
  'ORLEANS 奥尔良': ['奥尔良', 'ORLEANS River Town'], Aster: ['紫菀', 'Aster'], Vega: ['织女星', 'Vega'],
};

// These spellings occur in authored quest and menu copy. Keep handles, bindings and URLs outside this API.
const chineseTerms = new Map(Object.entries({
  'Saber 职阶': '剑士职阶', 'Rider 职阶': '骑兵职阶', Saber: '阿尔托莉雅', Servant: '从者', Parhelion: '幻日', Arena: '竞技场', World: '大世界',
  Boss: '首领', Bot: '人机', NPC: '角色', HP: '生命', DPS: '秒伤', FPS: '帧率', GPU: '图形处理器',
  DPR: '像素比', PBR: '物理材质', AI: '人工智能', AR: '突击步枪', DMR: '精确射手步枪', SMG: '冲锋枪',
  '突击步枪 AR': '突击步枪', '精确射手步枪 DMR': '精确射手步枪', '冲锋枪 SMG': '冲锋枪',
  '单机 vs Bot': '单机人机对战', 'm/s': '米／秒', 'Lv.': '等级', 'P2P': '好友直连',
  'Esc': '退出键', '左 Shift': '左上档键', '右 Shift': '右上档键', 'Shift': '上档键', 'Tab': '制表键', 'Enter': '回车键',
}).map(([key, value]) => [key.toLowerCase(), value]));
const chineseTermPattern = new RegExp(
  '(?:https?|wss?)://[^\\s<>「」（），。]+|(?<![A-Za-z_])(?:' + [...chineseTerms.keys()].sort((a, b) => b.length - a.length).map(escapeRegex).join('|') + ')(?![A-Za-z_])', 'gi',
);
export function localizedChinese(source: string): string {
  return source.replace(/（占位）/g, '').replace(/（Boss 占位）/g, '（首领）')
    .replace(chineseTermPattern, term => chineseTerms.get(term.toLowerCase()) ?? term);
}

/** Only for catalog names whose two sides are translations. Ordinary subtitles and player names stay intact. */
export function localizedName(source: string): string {
  const halves = source.split(/\s+·\s+/);
  if (halves.length === 2) {
    const chinese = halves.findIndex(half => /[\u3400-\u9fff]/.test(half));
    if (chinese !== -1 && !/[\u3400-\u9fff]/.test(halves[1 - chinese]) && /[A-Za-z]/.test(halves[1 - chinese]))
      return current === 'zh' ? localizedChinese(halves[chinese]) : halves[1 - chinese];
  }
  return localizeText(source);
}
/** Translate authored content only. User names, server URLs, input values and network IDs must not pass here. */
export function localizeText(source: string): string {
  const trimmed = source.trim();
  const label = Object.prototype.hasOwnProperty.call(SOURCE_LABELS, trimmed) ? SOURCE_LABELS[trimmed] : undefined;
  if (label) return source.replace(trimmed, bilingual(label[0], label[1]));
  if (current === 'zh') return localizedChinese(source);
  const translated = exact.get(trimmed);
  if (translated !== undefined) return source.replace(trimmed, translated);
  // Controlled phrases cover counters, key labels and concatenated authored HUD strings.
  // One pass avoids translating a replacement again or damaging Latin identifiers.
  return source.replace(phrasePattern, (match) => exact.get(match) ?? match);
}
const textSources = new WeakMap<Text, { source: string; output: string }>();
const attrSources = new WeakMap<Element, Map<string, { source: string; output: string }>>();
const EXCLUDED = 'script,style,noscript,input,textarea,[data-i18n-ignore],[data-no-i18n],#scoreboard,#feed,#killer,#name';
/** Explicit authored DOM localization; deliberately no MutationObserver or input-value rewriting. */
export function localizeDom(root: ParentNode): void {
  if (typeof document === 'undefined') return;
  const walker = document.createTreeWalker(root as Node, NodeFilter.SHOW_TEXT);
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const text = node as Text;
    if (!text.parentElement || text.parentElement.closest(EXCLUDED)) continue;
    const old = textSources.get(text);
    const source = old && old.output === text.data ? old.source : text.data;
    const output = localizeText(source);
    textSources.set(text, { source, output });
    if (text.data !== output) text.data = output;
  }
  const nodes: Element[] = [...root.querySelectorAll('[aria-label],[title],[alt],[placeholder]')];
  if (root instanceof Element) nodes.push(root);
  for (const el of nodes) {
    if (el.closest('[data-i18n-ignore],[data-no-i18n],#scoreboard,#feed,#killer,#name')) continue;
    const sources = attrSources.get(el) ?? new Map<string, { source: string; output: string }>();
    for (const attr of ['aria-label', 'title', 'alt', 'placeholder']) {
      const value = el.getAttribute(attr); if (value === null) continue;
      const old = sources.get(attr), source = old && old.output === value ? old.source : value;
      const output = localizeText(source); sources.set(attr, { source, output }); el.setAttribute(attr, output);
    }
    attrSources.set(el, sources);
  }
}
/** A native accessible select; safe to mount inside a settings dialog or a page header. */
export function createLanguageToggle(parent: HTMLElement = document.body): HTMLElement {
  const label = document.createElement('label'); label.className = 'parhelion-language'; label.dataset.i18nIgnore = '';
  const title = document.createElement('span');
  const select = document.createElement('select');
  const options = (['zh', 'en'] as const).map(value => {
    const option = document.createElement('option'); option.value = value; select.append(option); return option;
  });
  const update = () => {
    title.textContent = t('language');
    select.setAttribute('aria-label', t('language'));
    options[0].textContent = bilingual('中文', 'Chinese');
    options[1].textContent = bilingual('英语', 'English');
    select.value = current;
  };
  select.addEventListener('change', () => setLanguage(select.value as Language));
  label.addEventListener('pointerdown', (event) => event.stopPropagation());
  label.addEventListener('click', (event) => event.stopPropagation());
  label.addEventListener('keydown', (event) => event.stopPropagation());
  label.append(title, select); parent.append(label); update();
  onLanguageChange(update);
  return label;
}
if (typeof document !== 'undefined') document.documentElement.lang = current === 'zh' ? 'zh-CN' : 'en';
if (typeof window !== 'undefined') window.addEventListener('storage', (event) => {
  if (event.key !== LANGUAGE_KEY) return;
  const next = event.newValue === 'zh' ? 'zh' : event.newValue === 'en' ? 'en' : DEFAULT_LANGUAGE;
  if (next !== current) setLanguage(next);
});
