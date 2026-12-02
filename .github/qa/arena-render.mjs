import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
const browser = await chromium.launch({executablePath: process.env.CHROME_BIN, headless:true,args:['--no-sandbox','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage','--ignore-gpu-blocklist','--enable-webgl']});
try {
 const page = await browser.newPage({viewport:{width:960,height:540}});
 page.on('pageerror', e=>console.error('PAGE ERROR',String(e)));
 const base=process.env.QA_URL;
 await page.goto(base+'?mode=range&test&autostart&perf',{waitUntil:'domcontentloaded',timeout:45000});
 await page.waitForFunction(()=>window.arena?.game && document.getElementById('hptext')?.textContent.trim()==='200' && Number(document.getElementById('arena-perf')?.dataset.samples)>=20,{},{timeout:120000});
 const initial=await page.evaluate(()=>({hp:document.getElementById('hptext').textContent.trim(),ammo:document.getElementById('ammo').textContent.trim(),limit:document.getElementById('limit').textContent,phase:window.arena.game.latest?.phase,training:!!window.arena.game.humanDemo,stats:{...document.getElementById('arena-perf').dataset},contextLost:window.arena.scene.renderer.getContext().isContextLost()}));
 assert.equal(initial.training,false);
 assert.equal(initial.contextLost,false);
 await page.waitForFunction(()=>window.arena.game.latest?.phase==='live');
 await page.mouse.move(480,270);await page.mouse.down();await page.waitForTimeout(600);await page.mouse.up();
 await page.waitForFunction(before=>document.getElementById('ammo').textContent.trim()!==before,initial.ammo,{timeout:12000});
 const image = await page.screenshot({path:process.env.QA_OUTPUT});
 const result=await page.evaluate(()=>({hp:document.getElementById('hptext').textContent,ammo:document.getElementById('ammo').textContent.trim(),stages:document.getElementById('arena-perf').dataset,canvas:[document.getElementById('view').width,document.getElementById('view').height],calls:window.arena.scene.renderer.info.render.calls,bundles:Array.from(document.scripts,s=>s.src).filter(Boolean)}));
 assert.ok(image.length>10000);assert.ok(result.calls>0);
 console.log('ARENA-RENDER',process.env.QA_LABEL,JSON.stringify({hp:initial.hp,initialAmmo:initial.ammo,ammo:result.ammo,limit:initial.limit,phase:initial.phase,training:initial.training,canvas:result.canvas,calls:result.calls,screenshotBytes:image.length,bundles:result.bundles,fps:result.stages.fps,samples:result.stages.samples,shots:result.stages.shots}));
} finally {await browser.close();}
