import { bilingual, onLanguageChange } from '../../../shared-client/i18n/i18n';

/** Organize the shared control editor and World-specific sections without moving their controls
 * or replacing focusable elements while a binding is being captured. */
export function installSettingsNavigation(dialog: HTMLElement) {
  const header = dialog.querySelector('header')!;
  const nav = document.createElement('nav'); nav.className = 'world-settings-navigation';
  const pages = { display: ['画面与声音', 'Display & sound'], controls: ['操作', 'Controls'], save: ['旅程存档', 'Journey save'] } as const;
  for (const el of dialog.querySelectorAll<HTMLElement>(':scope > .settings-sliders,:scope > .settings-bindings,:scope > .settings-actions,:scope > [data-migration],:scope > [data-status]')) {
    el.dataset.sheet = el.id === 'world-progress-status' ? 'save' :
      el.matches('.settings-bindings,.settings-actions,[data-migration],[data-status]') || el.querySelector('[data-normal]') ? 'controls' : 'display';
  }
  for (const id of Object.keys(pages) as (keyof typeof pages)[]) {
    const tab = document.createElement('button'); tab.type = 'button'; tab.dataset.settingsPage = id;
    tab.setAttribute('aria-pressed', String(id === 'display'));
    tab.onclick = () => {
      dialog.dataset.activeSheet = id; dialog.scrollTop = 0;
      for (const other of nav.querySelectorAll('button')) other.setAttribute('aria-pressed', String(other === tab));
    };
    nav.append(tab);
  }
  header.after(nav); dialog.dataset.activeSheet = 'display';
  function render() {
    header.querySelector('h2')!.textContent = bilingual('设置', 'Settings');
    nav.setAttribute('aria-label', bilingual('设置分类', 'Settings categories'));
    for (const button of nav.querySelectorAll<HTMLButtonElement>('[data-settings-page]')) {
      const [zh, en] = pages[button.dataset.settingsPage as keyof typeof pages];
      button.textContent = bilingual(zh, en);
    }
  }
  render(); const off = onLanguageChange(render);
  return () => { off(); nav.remove(); delete dialog.dataset.activeSheet; };
}
