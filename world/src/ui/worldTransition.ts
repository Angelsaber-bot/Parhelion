import { bilingual, onLanguageChange } from '../../../shared-client/i18n/i18n';

type Line = readonly [string, string];
const titles = {
  startup: ['进入大世界', 'Enter World'],
  joining: ['拜访好友世界', 'Visit a friend’s World'],
  hosting: ['开放个人世界', 'Open your World'],
  returning: ['回到个人世界', 'Return to your World'],
  reconnecting: ['重新连接', 'Reconnecting'],
  travel: ['前往据点', 'Settlement travel'],
  respawn: ['返回安全地点', 'Return to safety'],
  arena: ['前往竞技场', 'Enter Arena'],
} as const;

const stages = {
  startup: ['读取个人存档', 'Reading your save'],
  joining: ['正在连接房主', 'Finding the host'],
  hosting: ['正在准备房间', 'Opening the room'],
  returning: ['正在恢复旅程', 'Restoring your journey'],
  reconnecting: ['等待同伴回应', 'Waiting for your companion'],
  travel: ['正在准备目的地', 'Preparing your destination'],
  respawn: ['正在准备接应点', 'Preparing the rally point'],
  arena: ['正在打开竞技场', 'Opening Arena'],
} as const;

let owner = 0;
let unsubscribe: (() => void) | undefined;

export const worldTransition = {
  begin(kind: keyof typeof titles, detail: Line = stages[kind]) {
    const generation = ++owner;
    unsubscribe?.();
    const root = document.getElementById('world-transition')!;
    const title = root.querySelector<HTMLElement>('.transition-title')!;
    const stage = root.querySelector<HTMLElement>('.transition-stage')!;
    const meter = root.querySelector<HTMLProgressElement>('progress')!;
    const retry = root.querySelector<HTMLButtonElement>('.transition-retry')!;
    const home = root.querySelector<HTMLAnchorElement>('.transition-home')!;
    let line = detail;
    let failed = false;
    let closed = false;
    const current = () => owner === generation && !closed;
    const render = () => {
      root.querySelector('.transition-brand span')!.textContent = bilingual('幻日', 'PARHELION');
      title.textContent = bilingual(...(titles[kind] as Line));
      stage.textContent = bilingual(...line);
      retry.textContent = bilingual('重试', 'Retry');
      home.textContent = bilingual('返回主页', 'Homepage');
      meter.setAttribute('aria-label', stage.textContent);
      meter.hidden = failed;
    };
    root.hidden = false;
    root.dataset.phase = kind;
    root.removeAttribute('data-error');
    root.setAttribute('aria-busy', 'true');
    meter.removeAttribute('value');
    retry.hidden = home.hidden = true;
    retry.onclick = null;
    // Native room dialogs stay operable during the handshake (including manual invites).
    // Everywhere else a covered world must not receive shortcuts or offscreen tab focus.
    const keys = (event: KeyboardEvent) => {
      if (!current() || root.hidden || document.querySelector('dialog[open]') || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 'Tab') {
        event.preventDefault(); event.stopImmediatePropagation();
        const actions = [retry, home].filter(action => !action.hidden);
        if (actions.length) {
          const index = actions.findIndex(action => action === document.activeElement);
          actions[(index + (event.shiftKey ? -1 : 1) + actions.length) % actions.length].focus();
        }
      } else if (!root.contains(event.target as Node)) {
        event.preventDefault(); event.stopImmediatePropagation();
      }
    };
    document.addEventListener('keydown', keys, true);
    const unsubscribeLocale = onLanguageChange(render);
    unsubscribe = () => { document.removeEventListener('keydown', keys, true); unsubscribeLocale(); };
    render();
    return {
      stage(next: Line, counts?: readonly [number, number]) {
        if (!current() || failed) return;
        line = next;
        if (counts && counts[1] > 0) {
          meter.max = counts[1]; meter.value = Math.min(counts[0], counts[1]);
        } else meter.removeAttribute('value');
        render();
      },
      resume(next: Line) {
        if (!current() || !failed) return;
        failed = false; line = next;
        root.removeAttribute('data-error');
        root.setAttribute('aria-busy', 'true');
        retry.hidden = home.hidden = true;
        retry.onclick = null; meter.removeAttribute('value');
        render();
      },
      finish() {
        if (!current()) return;
        closed = true;
        root.hidden = true;
        root.removeAttribute('aria-busy');
        retry.onclick = null;
        unsubscribe?.(); unsubscribe = undefined;
      },
      fail(message: Line, onRetry?: () => void) {
        if (!current()) return;
        failed = true; line = message;
        root.dataset.error = 'true';
        root.setAttribute('aria-busy', 'false');
        retry.hidden = !onRetry; home.hidden = false;
        retry.onclick = () => { if (current()) onRetry?.(); };
        render();
        (onRetry ? retry : home).focus({ preventScroll: true });
      },
    };
  },
};
