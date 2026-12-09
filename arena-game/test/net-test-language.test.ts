import { afterEach, expect, it, vi } from 'vitest';
import { setLanguage } from '../../shared-client/i18n/i18n.ts';
import { probeErrorText } from '../src/network/probeErrorText.ts';

afterEach(() => { setLanguage('zh'); vi.unstubAllGlobals(); });

it('translates test errors, disconnect codes and version mismatches in either language', () => {
  const left = new Error('The other seat left before the live measurement finished.');
  setLanguage('zh');
  expect(probeErrorText(left)).toBe('另一台设备在测速完成前离开了房间。');
  expect(probeErrorText('disconnected (1006)')).toContain('断开（1006）');
  expect(probeErrorText('unknown transport exception')).not.toMatch(/[a-z]/i);
  setLanguage('en');
  expect(probeErrorText(left)).toBe(left.message);
  expect(probeErrorText('连接被关闭 (1006)')).toContain('closed (1006)');
  expect(probeErrorText('角色或地图内容版本不匹配，请刷新 / Arena content mismatch; refresh both clients')).toContain('Refresh');
});

it('keeps the invited room and refreshes visible instructions, validation and table headings when switching language', async () => {
  class Element {
    value = ''; textContent = ''; hidden = false; options: Element[] = []; children: Element[] = []; dataset = {};
    addEventListener() {}
    setAttribute() {}
    append(...nodes: Element[]) { this.children.push(...nodes); }
    replaceChildren() { this.children = []; }
    focus() {}
    onclick?: () => Promise<void>;
  }
  const elements = new Map<string, Element>();
  const get = (id: string) => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id)!;
  };
  const document = { getElementById: get, createElement: () => new Element(), documentElement: { lang: '' }, addEventListener() {}, title: '' };
  vi.stubGlobal('document', document);
  vi.stubGlobal('window', { addEventListener() {} });
  vi.stubGlobal('location', new URL('https://example.test/arena/net-test/?room=AZDEF'));
  setLanguage('en');
  await import('../src/network/netTestPage.ts');
  expect(get('language').children).toHaveLength(1);
  expect(get('code').value).toBe('AZDEF');
  expect(get('title').textContent).toBe('Online latency test');
  expect(get('seat').value).toBe('B');
  setLanguage('zh');
  expect(get('back').textContent).toBe('返回竞技场');
  expect(document.title).toBe('竞技场 · 联机延迟测试');
  expect(get('code').value).toBe('AZDEF');
  expect(get('columns').children).toHaveLength(1);
  expect(get('columns').children[0].children[0].textContent).toBe('指标');
  get('code').value = '';
  await get('start').onclick!();
  expect(get('status').textContent).toContain('五位房间号');
  setLanguage('en');
  expect(get('status').textContent).toContain('five-character room code');
  expect(get('columns').children).toHaveLength(1);
});
