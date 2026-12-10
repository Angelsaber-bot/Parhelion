import { bilingual, onLanguageChange } from '../../../shared-client/i18n/i18n';
import { resolutionMode, type ResolutionMode } from './renderQuality';
const KEY = 'parhelion-world-resolution-v1';
export function readResolutionMode(params: URLSearchParams): ResolutionMode {
  if (params.has('resolution')) return resolutionMode(params.get('resolution'));
  try { return resolutionMode(localStorage.getItem(KEY)); } catch { return 'balanced'; }
}
/** Lives inside the existing controls dialog; input capture and close/blur behavior stay unchanged. */
export function attachRenderSettings(mode: ResolutionMode, quality: string, change: (mode: ResolutionMode) => void) {
  const host = document.querySelector('#world-settings .settings-sliders');
  if (!host) return;
  const group = document.createElement('div'); group.className = 'settings-sliders'; group.dataset.sheet = 'display';
  const label = document.createElement('label'), title = document.createElement('span');
  const select = document.createElement('select'); select.id = 'world-resolution';
  for (const value of ['crisp', 'balanced', 'adaptive']) {
    const option = document.createElement('option');
    option.value = value;
    select.append(option);
  }
  select.value = mode; label.append(title, select);
  const note = document.createElement('p'); note.className = 'settings-note';
  const effectsLabel = document.createElement('label'), effectsText = document.createElement('span');
  const effects = document.createElement('select'); effects.id = 'world-effects-quality';
  for (const value of ['low', 'med', 'high']) {
    const option = document.createElement('option');
    option.value = value;
    effects.append(option);
  }
  effects.value = quality; effectsLabel.append(effectsText, effects);
  const reload = document.createElement('button'); reload.type = 'button';
  reload.onclick = () => {
    const url = new URL(location.href);
    url.searchParams.set('q', effects.value);
    location.assign(url.href);
  };
  const render = () => {
    title.textContent = bilingual('渲染清晰度', 'Render resolution');
    const labels = [bilingual('原生清晰：最高 2×（较高 显卡 成本）', 'Native crisp: up to 2× (higher GPU cost)'),
    bilingual('均衡（默认）：固定最高 1.25×', 'Balanced (default): fixed, up to 1.25×'),
    bilingual('自适应：1×–2×（主动选择）', 'Adaptive: 1×–2× (opt-in)')];
    Array.from(select.options).forEach((option, i) => option.textContent = labels[i]);
    effectsText.textContent = bilingual('特效质量', 'Effects quality');
    const names = [bilingual('低', 'Low'),
    bilingual('标准', 'Standard'),
    bilingual('高：环境遮蔽与更密草地', 'High: ambient occlusion and denser grass')];
    Array.from(effects.options).forEach((option, i) => option.textContent = names[i]);
    reload.textContent = bilingual('应用特效并重新加载', 'Apply effects and reload');
    note.textContent = bilingual('分辨率立即生效。低特效最高为 1 倍分辨率。更改特效需要重新载入，请先保存旅程。',
      'Resolution changes immediately. Low effects use up to 1× resolution. Save your journey before reloading to apply effects.');
  };
  select.onchange = () => {
    const value = resolutionMode(select.value);
    try {
      localStorage.setItem(KEY, value);
    } catch {
      /* session-only if storage unavailable */
    } const url = new URL(location.href);
    url.searchParams.set('resolution', value);
    history.replaceState(history.state, '', url.href);
    change(value);
  };
  group.append(label, effectsLabel, reload, note); host.after(group); render(); onLanguageChange(render);
}
