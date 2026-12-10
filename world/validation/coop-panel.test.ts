import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { setLanguage } from '../../shared-client/i18n/i18n';
import { createCoopPanel, inviteLink, type CoopPanelOptions } from '../src/coop/coopPanel';

test('invites retain a chosen relay and room but do not distribute personal start overrides', () => {
  const u = new URL(inviteLink('ABCDE','https://world.test/world/?region=kyoto&coop=wss://example.test/world&stats#scene'));
  assert.equal(u.pathname,'/world/');
  assert.deepEqual([...u.searchParams],[['coop','wss://example.test/world'],['room','ABCDE']]);
  assert.equal(u.hash,'');
});

test('the room panel dispatches distinct intents, preserves input across status updates and isolates names', () => {
  const dom = new JSDOM('<body></body>', { url: 'https://world.test' });
  const doc = dom.window.document;
  const old = Object.getOwnPropertyDescriptor(globalThis,'document');
  Object.defineProperty(globalThis,'document',{ configurable:true,value:doc });
  let status: ReturnType<CoopPanelOptions['status']> = {status:'idle',ownership:'personal',host:false,partner:'Partner',code:null,companion:null};
  const attempts: [string,string][] = [];
  const panel = createCoopPanel({status:()=>status,canOpen:()=>true,toPartner:()=>null,join:(code,intent)=>attempts.push([code,intent]),leave(){}});
  const button = (id:string) => doc.querySelector<HTMLButtonElement>('#world-coop-'+id)!;
  try {
    setLanguage('en'); panel.root.setAttribute('open',''); panel.render();
    button('create').click();
    assert.match(attempts[0][0],/^[A-HJ-NP-Z2-9]{5}$/); assert.equal(attempts[0][1],'host');
    const input = doc.querySelector<HTMLInputElement>('#world-coop-input')!, form = input.closest('form')!;
    const submit = () => form.dispatchEvent(new dom.window.Event('submit',{cancelable:true}));
    input.value = '0'; submit(); assert.equal(attempts.length,1); assert.equal(input.getAttribute('aria-invalid'),'true');
    input.value = 'abc-de'; input.dispatchEvent(new dom.window.Event('input')); submit(); assert.deepEqual(attempts[1],['ABCDE','visit']);
    status = {...status,status:'paired',ownership:'visiting',partner:'<img onerror=bad>',code:'ABCDE'};
    panel.render(); assert.equal(input.value,'abc-de'); assert.equal(form.hidden,true);
    assert.equal(panel.root.querySelectorAll('img[onerror]').length,0);
    assert.equal(panel.root.querySelector('.coop-roster li:last-child strong')?.textContent,status.partner);
    assert.equal(button('leave').textContent,'Return to my World');
    setLanguage('zh'); assert.equal(button('leave').textContent,'回到个人世界');
    status = {...status,status:'closed',ownership:'personal'}; panel.render();
    assert.equal(form.hidden,false); assert.equal(doc.querySelector<HTMLElement>('#world-party-status')?.hidden,true);
  } finally {
    panel.dispose(); dom.window.close();
    if (old) Object.defineProperty(globalThis,'document',old); else Reflect.deleteProperty(globalThis,'document');
  }
});
