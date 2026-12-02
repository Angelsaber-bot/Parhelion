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
  const prepare=s.prepareLoadout.bind(s);
  let warm=Promise.resolve();
  s.prepareLoadout=(indices,skins)=>warm=warm.then(()=>prepare(indices,skins));
  window.qaPrepared=async()=>{await warm;await s.viewmodel.presentation.ready;};
  window.qaStep=(n=1)=>{for(let k=0;k<n;k++){
   g.advance(1/60);
   const snap=g.session.match.stepSnapshot(g.session.onDamage);
   if(snap)g.session.onSnapshot(snap);
   g.interpolation.advance(1/60,performance.now());g.draw(1/60);
  }};
  window.qaState=()=>{const vm=s.viewmodel,p=g.session.match.player(g.session.id);return{key:vm.key,slot:p.weaponSlot,weapon:p.weapon,ammo:p.ammo[p.weapon],allAmmo:[...p.ammo],remaining:p.reload,progress:vm.reloading,rig:vm.gun?.userData?.artState||null,renderCalls:s.renderer.info.render.calls}};
  window.qaRender=()=>{
   render(true);
   const state=window.qaState(),vm=s.viewmodel, held=vm.presentation;
   const glove=(name)=>vm.hands.root.getObjectByName(name)?.getObjectByName('Palm contact');
   const hand=(name)=>glove(name)?.getWorldPosition(held.sight.clone());
   const socket=(name)=>held.group.localToWorld(held[name].clone());
   const project=(v)=>{const q=v.clone().project(s.vmCamera);return [(q.x+1)*innerWidth/2,(1-q.y)*innerHeight/2];};
   const rect=(node)=>{
    if(!node)return null;
    let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
    node.traverse(mesh=>{
     if(!mesh.geometry)return;
     mesh.geometry.computeBoundingBox();const box=mesh.geometry.boundingBox;
     for(const x of [box.min.x,box.max.x])for(const y of [box.min.y,box.max.y])for(const z of [box.min.z,box.max.z]){
      const p=project(mesh.localToWorld(held.sight.clone().set(x,y,z)));
      x0=Math.min(x0,p[0]);y0=Math.min(y0,p[1]);x1=Math.max(x1,p[0]);y1=Math.max(y1,p[1]);
     }
    });
    return{visible:node.visible,name:node.name,bounds:[x0,y0,x1,y1]};
   };
   const incoming=vm.gun.getObjectByName('Incoming reload magazine'),cell=vm.gun.getObjectByName('Corona charge cell');
   const original=incoming?.parent.children.find(child=>child!==incoming&&/magazine/i.test(child.name));
   state.parts={incoming:rect(incoming),original:rect(original),cell:rect(cell)};
   const support=hand('Support glove'),grip=hand('Grip glove');
   if(support&&grip&&held.reloadContact){
    const target=socket('reloadContact');
    state.contact={supportPixels:project(support),partPixels:project(target),gripPixels:project(grip),
     graspGap:support.distanceTo(target),restGap:support.distanceTo(socket('supportContact')),gripGap:grip.distanceTo(socket('gripContact'))};
   }
   return state;
  };
  window.qaKey=(code,n=1)=>{window.dispatchEvent(new KeyboardEvent('keydown',{code,bubbles:true}));window.qaStep(n);window.dispatchEvent(new KeyboardEvent('keyup',{code,bubbles:true}));};
  window.qaFire=()=>{s.renderer.domElement.dispatchEvent(new MouseEvent('mousedown',{button:0,bubbles:true}));window.qaStep();window.dispatchEvent(new MouseEvent('mouseup',{button:0,bubbles:true}));};
 });
 async function state(){return page.evaluate(()=>window.qaState())}
 async function step(n){return page.evaluate(n=>window.qaStep(n),n)}
 async function key(code){return page.evaluate(code=>window.qaKey(code),code)}
 async function fire(){return page.evaluate(()=>window.qaFire())}
 async function snap(row,tag){
  const pose=await page.evaluate(()=>window.qaRender());assert.equal(pose.rig,'ready',row.gun+' '+tag+' art');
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
   await page.evaluate(async({index,skin})=>{const select=document.querySelector('[data-range-skin="'+index+'"]');select.value=String(skin);select.dispatchEvent(new Event('change',{bubbles:true}));window.qaStep(45);await window.qaPrepared();window.qaStep(15);},{index,skin});
   const idle=await snap(row,'ready');assert.equal(idle.key,index+':'+skin);assert.ok(idle.ammo>1);
   await fire();await step(84);let fired=await state();assert.equal(fired.ammo,idle.ammo-1);
   await key('KeyR');assert.ok((await state()).remaining>0);
   for(const [tag,progress] of [['reach',.14],['extract',.34],['exchange',[.455,.435,.485,.405,.505][index]],['carry',.52],['seat',.72],['return',.89]]){await phase(progress);await snap(row,tag);}
   await step(60);let full=await snap(row,'recovered');assert.equal(full.ammo,idle.ammo);assert.equal(full.remaining,0);assert.equal(full.progress??0,0);
   await fire();await step(84);await key('KeyR');await phase(.40);await key('Digit2');await step(34);await page.evaluate(()=>window.qaPrepared());await step(2);
   const interrupt=await snap(row,'interrupted');assert.equal(interrupt.slot,1);assert.equal(interrupt.remaining,0);assert.equal(interrupt.allAmmo[index],idle.ammo-1);
   await key('Digit1');await step(35);await page.evaluate(()=>window.qaPrepared());await step(2);const returned=await snap(row,'returned');assert.equal(returned.slot,0);assert.equal(returned.ammo,idle.ammo-1);assert.equal(returned.progress??0,0);
   await key('KeyR');await step(210);assert.equal((await state()).ammo,idle.ammo);
   if(skin===skins[0].skin){
    await page.evaluate(index=>{
     for(let k=0;k<3000;k++){
      const p=window.arena.game.session.match.player(window.arena.game.session.id);
      if(p.ammo[index]===0&&p.reload>0)return;
      if(p.fireCd===0&&p.ammo[index]>0)window.qaFire();else window.qaStep();
     }
     throw Error('empty magazine not reached');
    },index);
    await phase([.797,.787,.837,.737,.847][index]);const empty=await snap(row,'empty-action');assert.equal(empty.ammo,0);
    await step(80);const rearmed=await snap(row,'empty-recovered');assert.equal(rearmed.ammo,idle.ammo);
   }
   console.log('QA_RELOAD',gun,skin,name,'samples',row.samples.length);
   await writeFile(folder+'/measurements.json',JSON.stringify({source:process.env.QA_SOURCE,results,errors},null,2));
  }
 }
 assert.deepEqual(errors,[]);
}finally{await browser.close();}
