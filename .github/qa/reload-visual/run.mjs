import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const folder=process.env.QA_OUT, base=process.env.QA_URL;
await mkdir(folder,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN,headless:true,args:['--no-sandbox','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage','--ignore-gpu-blocklist','--enable-webgl']});
const results=[];
try {
 const page=await browser.newPage({viewport:{width:1120,height:700},deviceScaleFactor:1});
 const errors=[];page.on('pageerror',e=>errors.push(String(e)));
 await page.goto(base+'/?mode=range&test&autostart',{waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>window.arena?.game?.latest?.phase==='live'&&window.arena.game.me?.alive&&document.querySelector('[data-range-slot="0"]'),null,{timeout:120000});
 await page.evaluate(()=>{
  const {game:g,scene:s,controls:c}=window.arena;
  if(!g.session.practice||g.humanDemo||s.renderer.getContext().isContextLost()||!c.locked)throw Error('range bootstrap');
  g.session.setPaused(true);cancelAnimationFrame(g.raf);g.background.stop();
  const render=s.render.bind(s);s.render=()=>{};
  window.qaStep=(n=1)=>{for(let k=0;k<n;k++){
   g.advance(1/60);
   const snap=g.session.match.stepSnapshot(g.session.onDamage);
   if(snap)g.session.onSnapshot(snap);
   g.interpolation.advance(1/60,performance.now());g.draw(1/60);
  }};
  window.qaState=()=>{const vm=s.viewmodel,p=g.session.match.player(g.session.id);return{key:vm.key,slot:p.weaponSlot,weapon:p.weapon,ammo:p.ammo[p.weapon],allAmmo:[...p.ammo],remaining:p.reload,progress:vm.reloading,rig:vm.gun?.userData?.artState||null,renderCalls:s.renderer.info.render.calls}};
  window.qaRender=()=>{render(true);return window.qaState()};
  window.qaKey=(code,n=1)=>{window.dispatchEvent(new KeyboardEvent('keydown',{code,bubbles:true}));window.qaStep(n);window.dispatchEvent(new KeyboardEvent('keyup',{code,bubbles:true}));};
  window.qaFire=()=>{s.renderer.domElement.dispatchEvent(new MouseEvent('mousedown',{button:0,bubbles:true}));window.qaStep();window.dispatchEvent(new MouseEvent('mouseup',{button:0,bubbles:true}));};
 });
 async function state(){return page.evaluate(()=>window.qaState())}
 async function step(n){return page.evaluate(n=>window.qaStep(n),n)}
 async function key(code){return page.evaluate(code=>window.qaKey(code),code)}
 async function fire(){return page.evaluate(()=>window.qaFire())}
 async function snap(row,tag){
  const pose=await page.evaluate(()=>window.qaRender());
  await page.screenshot({path:folder+'/'+row.gun+'-'+row.skin+'-'+tag+'.jpg',type:'jpeg',quality:90});
  row.samples.push({tag,...pose});return pose;
 }
 async function phase(target){
  return page.evaluate(p=>{for(let i=0;i<225;i++){
   const now=window.qaState();if(now.progress>=p&&now.remaining>0)return now;
   window.qaStep();
  }throw Error('reload phase missed '+p+' '+JSON.stringify(window.qaState()));},target);
 }
 const guns=['lumen','corona','halo','firefly','longnight'];
 for(const [index,gun] of guns.entries()){
  const skins=await page.evaluate(async({index,gun})=>{
   const select=(selector,val)=>{const item=document.querySelector(selector);item.value=val;item.dispatchEvent(new Event('change',{bubbles:true}));};
   const secondary=document.querySelector('[data-range-slot="1"]');
   if(secondary.value===gun)select('[data-range-slot="1"]',Array.from(secondary.options).find(x=>!x.disabled&&x.value!==gun&&x.value!==document.querySelector('[data-range-slot="0"]').value).value);
   select('[data-range-slot="0"]',gun);
   const items=Array.from(document.querySelector('[data-range-skin="'+index+'"]').options);
   if(items.length<2)throw Error('two finishes not available');
   return [items[0],items[items.length-1]].map(i=>({skin:Number(i.value),name:i.textContent}));
  },{index,gun});
  for(const {skin,name} of skins){
   const row={gun,skin,name,samples:[]};results.push(row);
   await page.evaluate(async({index,skin})=>{const select=document.querySelector('[data-range-skin="'+index+'"]');select.value=String(skin);select.dispatchEvent(new Event('change',{bubbles:true}));window.qaStep(45);const {game:g,scene:s}=window.arena, own=g.session.match.slots.get(g.session.id);await s.prepareLoadout([index],own.info.skins);window.qaStep(15);},{index,skin});
   const idle=await snap(row,'ready');assert.equal(idle.key,index+':'+skin);assert.ok(idle.ammo>1);
   await fire();await step(84);let fired=await state();assert.equal(fired.ammo,idle.ammo-1);
   await key('KeyR');assert.ok((await state()).remaining>0);
   for(const [tag,progress] of [['reach',.14],['extract',.34],['carry',.52],['seat',.72],['return',.89]]){await phase(progress);await snap(row,tag);}
   await step(60);let full=await snap(row,'recovered');assert.equal(full.ammo,idle.ammo);assert.equal(full.remaining,0);assert.equal(full.progress,0);
   await fire();await step(84);await key('KeyR');await phase(.40);await key('Digit2');await step(34);
   const interrupt=await snap(row,'interrupted');assert.equal(interrupt.slot,1);assert.equal(interrupt.remaining,0);assert.equal(interrupt.allAmmo[index],idle.ammo-1);
   await key('Digit1');await step(35);const returned=await snap(row,'returned');assert.equal(returned.slot,0);assert.equal(returned.ammo,idle.ammo-1);assert.equal(returned.progress,0);
   await key('KeyR');await step(210);assert.equal((await state()).ammo,idle.ammo);
   console.log('QA_RELOAD',gun,skin,name,'samples',row.samples.length);
   await writeFile(folder+'/measurements.json',JSON.stringify({source:process.env.QA_SOURCE,results,errors},null,2));
  }
 }
 assert.deepEqual(errors,[]);
}finally{await browser.close();}
