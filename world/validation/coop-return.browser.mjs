// Run with Node 22.22+ against a built World: WORLD_URL=http://localhost:4173/world/ node validation/coop-return.browser.mjs
// COOP_PRODUCTION=1 uses the configured public relay; local fault injection always uses the real WorldRelayCore over WS.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { WorldRelayCore } from '../../arena-game/worker/worldRelay.ts';

const { WebSocketServer } = createRequire(new URL('../../arena-game/package.json',import.meta.url))('ws');
const base = process.env.WORLD_URL ?? 'http://127.0.0.1:4173/world/';
const production = process.env.COOP_PRODUCTION === '1';
const out = process.env.WORLD_COOP_ARTIFACTS;
if (out) await mkdir(out, {recursive:true});
const rooms = new Map(), peers = new Map(), results = [], errors = [];
let delayWelcome = 0;
const stalledCode = 'TTTTT';
const server = production ? null : new WebSocketServer({host:'127.0.0.1',port:0});
if (server) {
  await once(server,'listening');
  server.on('connection',(socket, req) => {
    const code = new URL(req.url,'http://localhost').searchParams.get('code');
    if (code === stalledCode) return;
    const room = rooms.get(code) ?? new WorldRelayCore(), id = randomUUID();
    rooms.set(code,room); peers.set(id,socket);
    const accept = () => {
      if (socket.readyState !== 1) return;
      try { room.join(id, data => socket.send(data)); }
      catch { socket.close(1000,'room full'); }
    };
    const timer = delayWelcome ? setTimeout(accept,delayWelcome) : undefined;
    if (!timer) accept();
    socket.on('message',data => room.message(id,data.toString()));
    socket.on('close',() => { clearTimeout(timer); room.leave(id); peers.delete(id); if (!room.peers.size) rooms.delete(code); });
  });
}
const browser = await chromium.launch({headless:true,channel:process.env.PLAYWRIGHT_CHANNEL || undefined,
  args:['--disable-background-timer-throttling','--disable-renderer-backgrounding']});
const saveKey = 'parhelion.world.progress.v2', returnKey = 'parhelion.world.visit-return.v1';
const maxWait = {timeout:120000};
const ready = p => p.waitForFunction(() => window.__world?.ready && document.querySelector('#world-transition')?.hidden,null,maxWait);
const status = (p,s) => p.waitForFunction(s => window.__world.coop.session.status===s,s,maxWait);
const owner = (p,s) => p.waitForFunction(s => window.__world.coop.ownership===s && document.querySelector('#world-transition')?.hidden,s,maxWait);
const bytes = (p,key) => p.evaluate(key => localStorage.getItem(key),key);
const personal = p => p.evaluate(() => {
  const {player,contract} = window.__world;
  return {pos:player.pos.toArray(),yaw:player.yaw,pitch:player.pitch,character:contract.selected,flying:player.flying};
});
const samePose = (got,want) => {
  assert.ok(got.pos.every((n,i) => Math.abs(n-want.pos[i]) < .012),JSON.stringify({actual:got.pos,expected:want.pos}));
  for (const k of ['yaw','pitch','character','flying']) assert.equal(got[k],want[k],k);
};
async function position(p,region,dx=0,flying=true) {
  await p.evaluate(({region,dx,flying}) => {
    const w=window.__world, stop=w.travelStops.find(s => s.region===region && !s.requiredCompletionFlag);
    const [x,y,z]=stop.position;
    w.player.flying=flying; w.player.teleport(x+dx,y+.12,z, region==='alpha' ? .6 : -.9); w.player.pitch=.215;
  },{region,dx,flying});
  await p.waitForFunction(({region,flying}) => window.__world.regionVisuals.ready(region) &&
    (flying || window.__world.player.onGround),{region,flying},maxWait);
  return personal(p);
}
async function load(language) {
  const context = await browser.newContext({viewport:{width:1280,height:720}});
  await context.addInitScript(({key,language}) => {
    if (sessionStorage.getItem('fixture-initialized')) return;
    sessionStorage.setItem('fixture-initialized','1');
    localStorage.setItem('parhelion-language-v1',language);
    localStorage.setItem(key,JSON.stringify({done:['saber_contract','musashi_contract','armory_rack'],found:['travel_alpha'],camp:'alpha'}));
  },{key:saveKey,language});
  const p=await context.newPage();
  p.on('pageerror',e=>errors.push(e.message));
  const url=new URL(base); url.searchParams.set('q','low');
  if (server) url.searchParams.set('coop','ws://127.0.0.1:'+server.address().port+'/world');
  await p.goto(url.href,{waitUntil:'domcontentloaded',...maxWait}); await ready(p);
  return p;
}
const shot = async (p,name) => { if (out) await p.screenshot({path:join(out,name+'.png'), timeout:60000}); };
async function menu(p) {
  if (!await p.locator('#world-coop').evaluate(e=>e.open)) await p.locator('#world-coop-open').click();
}
async function visit(guest,code,viaMenu=false) {
  if (viaMenu) {
    await menu(guest); await guest.locator('#world-coop-input').fill(code);
    await guest.locator('#world-coop-join').click();
  } else await guest.evaluate(code=>window.__world.coop.join(code,'visit'),code);
}
async function leave(p) { await p.evaluate(()=>window.__world.coop.leave()); await owner(p,'personal'); }
const record = (name,details={}) => { results.push({name,...details}); console.log(JSON.stringify(results.at(-1))); };
try {
  const host=await load('en'), guest=await load('zh');
  const b=await position(host,'alpha',0), a=await position(guest,'alpha',6);
  await host.evaluate(()=>window.__world.contract.select('musashi'));
  await guest.evaluate(()=>window.__world.contract.select('saber'));
  const hostHome=await personal(host), guestHome=await personal(guest);
  await menu(host); await host.locator('#world-coop-create').click(); await status(host,'waiting');
  const code=await host.evaluate(()=>window.__world.coop.session.code);
  await menu(host); await shot(host,'world-room-host');
  await menu(guest); await shot(guest,'world-room-join');
  if (!production) delayWelcome=600;
  await visit(guest,code,true);
  if (out && !production) await shot(guest,'world-joining');
  await owner(guest,'visiting'); await status(host,'paired');
  const joinMs=await guest.evaluate(()=>performance.getEntriesByName('world:coop-join').at(-1)?.duration);
  delayWelcome=0;
  await menu(guest); await shot(guest,'world-room-visiting');
  await guest.locator('#world-coop-close').click();
  await guest.locator('#world-enter').click();
  await guest.waitForFunction(()=>document.pointerLockElement===document.getElementById('view'),null,maxWait);
  const start=await personal(guest); await guest.keyboard.down('w');
  try {
    await guest.waitForFunction(pos=>Math.hypot(window.__world.player.pos.x-pos[0],window.__world.player.pos.z-pos[2])>.6,start.pos,maxWait);
  } finally { await guest.keyboard.up('w'); }
  await guest.evaluate(()=>document.exitPointerLock());
  const c=await personal(guest);
  await guest.evaluate(()=>{ const w=window.__world; w.contract.select('musashi'); w.worldProgress.camp='winter'; w.found.add('travel_winter'); w.worldProgress.save(); });
  const during=JSON.parse(await bytes(guest,saveKey));
  assert.equal(during.camp,'alpha'); assert.ok(during.found.includes('travel_winter'));
  await menu(guest); await guest.locator('#world-coop-leave').click(); await owner(guest,'personal');
  const returnMs=await guest.evaluate(()=>performance.getEntriesByName('world:coop-return').at(-1)?.duration);
  samePose(await personal(guest),guestHome); samePose(await personal(host),hostHome);
  assert.equal(await guest.evaluate(k=>sessionStorage.getItem(k),returnKey),null);
  record('A → host → physical walk C → A; B unaffected, guest earns discovery',{a:a.pos,b:b.pos,c:c.pos,joinMs,returnMs,injectedHandshakeDelayMs:production?0:600});

  if (production || process.env.WORLD_COOP_SMOKE === '1') {
    await leave(host);
    record('private room closed');
  } else {
    const before=await bytes(guest,saveKey);
    await visit(guest,'FQZKX'); await status(guest,'error'); await owner(guest,'personal');
    samePose(await personal(guest),guestHome); assert.equal(await bytes(guest,saveKey),before);
    record('failed room does not move or save');
    await visit(guest,stalledCode); await status(guest,'error'); await owner(guest,'personal');
    samePose(await personal(guest),guestHome); assert.equal(await bytes(guest,saveKey),before);
    record('real WebSocket handshake timeout');

    const otherHome=await position(guest,'britain',0,false);
    await visit(guest,code); await owner(guest,'visiting'); await position(guest,'alpha',8);
    const id=await guest.evaluate(()=>window.__world.coop.session.id);
    peers.get(id).terminate();
    await guest.waitForFunction(old=>window.__world.coop.session.paired && window.__world.coop.session.id!==old,id,maxWait);
    await owner(guest,'visiting'); record('guest socket dropped; authenticated original host rejoined');
    // Visit a third region until the guest's original art is evicted. Hold its real transfer for a
    // screenshot, fail that transfer, then retry through the actual recovery control.
    await position(guest,'winter');
    assert.equal(await guest.evaluate(()=>window.__world.regionVisuals.ready('britain')),false);
    const originalArt='**/world_britain.visual.glb*';
    let release, notify;
    const requestStarted=new Promise(resolve=>{notify=resolve;});
    const releaseRequest=new Promise(resolve=>{release=resolve;});
    const failFirst=async route=>{notify();await releaseRequest;await route.fulfill({status:503,body:''});};
    await guest.route(originalArt,failFirst,{times:1});
    await guest.evaluate(()=>window.__world.coop.leave());
    try {
      await Promise.race([requestStarted,guest.waitForFunction(()=>window.__world.regionVisuals.diagnostics.pending.includes('britain'),null,maxWait)]);
      await shot(guest,'world-returning');
    } finally { release(); }
    await guest.locator('#world-transition[data-error] .transition-retry').click();
    await owner(guest,'personal'); samePose(await personal(guest),otherHome); samePose(await personal(host),hostHome);
    record('evicted home region, failed asset transfer and successful retry');
    record('grounded return across two streamed regions');

    await visit(guest,code); await owner(guest,'visiting'); await position(guest,'alpha',8);
    await guest.reload({waitUntil:'domcontentloaded',...maxWait}); await ready(guest); await owner(guest,'personal');
    samePose(await personal(guest),otherHome); assert.equal(JSON.parse(await bytes(guest,saveKey)).camp,'alpha');
    await status(host,'waiting'); record('browser refresh recovered home scene, companion and pose');
    await visit(guest,code); await owner(guest,'visiting');
    await guest.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
    assert.ok(await guest.evaluate(key=>sessionStorage.getItem(key),returnKey));
    assert.equal(await guest.evaluate(()=>window.__world.coop.ownership),'returning');
    await guest.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
    await owner(guest,'personal'); samePose(await personal(guest),otherHome);
    record('persisted pagehide keeps the return journal until pageshow');
    await visit(guest,code); await owner(guest,'visiting'); await position(guest,'alpha',8);
    // A switch to an unoccupied room must first return home, even when its subsequent join fails.
    await visit(guest,'FWKZM'); await status(guest,'error'); await owner(guest,'personal');
    samePose(await personal(guest),otherHome); record('room switch preserves original return anchor');
    await visit(guest,code); await owner(guest,'visiting'); await position(guest,'alpha',8);
    await host.evaluate(()=>window.__world.coop.leave()); await owner(guest,'personal');
    samePose(await personal(guest),otherHome); samePose(await personal(host),hostHome);
    assert.equal(await guest.evaluate(k=>sessionStorage.getItem(k),returnKey),null);
    record('host departure restores guest; no relay promotion or drift');
  }
  assert.deepEqual(errors,[]); record('no uncaught browser errors');
} finally {
  if (out) await writeFile(join(out,'coop-results.json'),JSON.stringify({base,production,results,errors},null,2));
  await browser.close();
  if (server) { for(const s of server.clients) s.terminate(); await new Promise(r=>server.close(r)); }
}
