import test from 'node:test';import assert from 'node:assert/strict';import {JSDOM} from 'jsdom';
import {createArenaTrainingPanel} from '../src/ui/arenaTrainingPanel';import {setLanguage} from '../../shared-client/i18n';
import {echoHallHref} from '../src/story/echoHall';
test('practice entry is regional, save-gated, explicit and invalid after close/dispose',()=>{
 const dom=new JSDOM('<body><button id="open">open</button></body>',{url:'https://example.test/world/',pretendToBeVisual:true});
 const old=new Map(['document','HTMLElement'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));for(const k of old.keys())Object.defineProperty(globalThis,k,{configurable:true,value:(dom.window as any)[k]});
 dom.window.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','');};dom.window.HTMLDialogElement.prototype.close=function(){this.removeAttribute('open');this.dispatchEvent(new dom.window.Event('close'));};
 let allowed=true,saved=false,saves=0;const panel=createArenaTrainingPanel({destination:()=>['樱庭','Sakura Courtyard'],href:sameTab=>echoHallHref(null,'kyoto',sameTab),worldKey:a=>`W-${a}`,arenaKey:a=>`A-${a}`,canOpen:()=>allowed,beforeLeave:()=>{saves++;return saved;}});
 try{const d=dom.window.document;d.getElementById('open')!.focus();assert.equal(panel.show(),true);assert.match(panel.root.textContent!,/W-nextWeapon/);assert.match(panel.root.textContent!,/A-reload/);
 const link=d.querySelector<HTMLAnchorElement>('#arena-training-new-tab')!;assert.equal(link.href,'https://example.test/arena/?mode=offline&map=sakura');assert.equal(link.target,'_blank');assert.match(link.rel,/noopener/);
 const fallback=d.querySelector<HTMLAnchorElement>('#arena-training-same-tab')!;assert.equal(fallback.target,'');assert.equal(new URL(fallback.href).searchParams.get('station'),'arena_echo_kyoto');
 const click=()=>{const e=new dom.window.MouseEvent('click',{bubbles:true,cancelable:true});link.dispatchEvent(e);return e.defaultPrevented;};assert.equal(click(),true);assert.equal(saves,1);assert.match(panel.root.textContent!,/未离开/);
 saved=true;assert.equal(click(),false);assert.equal(saves,2);setLanguage('en');assert.match(panel.root.textContent!,/Controls are saved separately/);assert.match(panel.root.textContent!,/Save and open in this tab/);assert.doesNotMatch(panel.root.querySelector('[role=status]')!.textContent!,/\p{Script=Han}/u);
 panel.hide();assert.equal(d.activeElement,d.getElementById('open'));assert.equal(click(),true);assert.equal(saves,2);allowed=false;assert.equal(panel.show(),false);panel.dispose();assert.equal(click(),true);
 }finally{panel.dispose();setLanguage('zh');dom.window.close();for(const[k,v]of old){if(v)Object.defineProperty(globalThis,k,v);else Reflect.deleteProperty(globalThis,k);}}
});
