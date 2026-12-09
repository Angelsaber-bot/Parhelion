/** Production Arena startup UI; renderer and session creation are controllable
 * async boundaries. No real sockets, WebGL or gameplay simulation are exercised. */
import test from 'node:test';
import { arenaAssetStub, arenaHeroStub } from './arenaAssetStub';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {build} from 'esbuild';
import {JSDOM} from 'jsdom';
import { WEAPONS } from '../../arena-game/shared/content';
import {worldRenderVisible} from '../../arena-game/src/rendering/renderScheduling';
const root=resolve('../arena-game');
const mocks:Record<string,string>={
 'scene.ts':`export class ArenaScene { prepareLoadout(indices,skins){window.__qa.warm.push({indices,skins})} setQuality(value){window.__qa.graphics.push(value)}loadMap(id){return window.__qa.loadMap(id)}setView(){}render(){}disposeCombatEffects(){} }`,
 'game.ts':`export class Game { constructor(session,scene,controls,hud,onExit){this.onExit=onExit;window.__qa.games++;if(window.__qa.throwGame)throw Error('view construction failed');this.session=session}stop(){this.session.close();this.onExit('')}setPaused(){} }`,
 'session.ts':`export function startRange(){throw Error('unexpected training range start')}export function startOffline(opts){window.__qa.offline++;window.__qa.offlineInputs.push(opts);return window.__qa.session(opts)}export function joinOnline(url,opts){return window.__qa.join(url,opts)}`,
 'peerSession.ts':`export function joinPeerRoom(opts,invite,hosting,signal){window.__qa.peerAttempts.push({invite,hosting,signal});return window.__qa.join(hosting?'peer-host':'peer-guest',opts)}`,
 'audio.ts':`export const sfx={unlock(){}}`, 'armory.ts':`export function openArmory(options){window.__qa.armory=options}`,
};
const bundle=build({entryPoints:[resolve(root,'src/main.ts')],bundle:true,write:false,format:'iife',define:{'import.meta.url':'"http://localhost/arena-game/src/main.ts"'},platform:'browser',target:'es2022',loader:{'.webp':'dataurl','.css':'empty'},plugins:[arenaAssetStub,arenaHeroStub,{name:'startup-boundaries',setup(b){b.onResolve({filter:/^\.\/(?:(?:rendering|network|weapons)\/)?(scene|game|session|peerSession|audio|armory)\.ts$/},a=>({path:a.path.split('/').at(-1)!,namespace:'startup-boundary'}));b.onLoad({filter:/.*/,namespace:'startup-boundary'},a=>({contents:mocks[a.path],loader:'js'}));}}]});
function deferred(){let resolve!:(value?:any)=>void,reject!:(error:Error)=>void;const promise=new Promise<any>((a,b)=>{resolve=a;reject=b});return{promise,resolve,reject};}
async function boot(saved:unknown={name:'Startup QA'},path='/'){
 const dom=new JSDOM(readFileSync(resolve(root,'index.html'),'utf8'),{url:new URL(path,'https://arena.test/').href,pretendToBeVisual:true,runScripts:'outside-only'}),w=dom.window,d=w.document;
 if(saved!==undefined)w.localStorage.setItem('arena-lobby',JSON.stringify(saved));
 const qa={graphics:[]as string[],warm:[]as {indices:number[];skins:number[]}[],armory:null as any,maps:[]as {id:string;task:ReturnType<typeof deferred>}[],joins:[]as {url:string;opts:any;task:ReturnType<typeof deferred>}[],peerAttempts:[]as {invite:string;hosting:boolean;signal:AbortSignal}[],games:0,offline:0,offlineInputs:[]as any[],closed:0,throwGame:false,
  loadMap(id:string){const task=deferred();this.maps.push({id,task});return task.promise},join(url:string,opts:any){const task=deferred();this.joins.push({url,opts,task});return task.promise},session(opts?:any){return{opts,close:()=>{qa.closed++}}}};
 (w as any).__qa=qa;w.requestAnimationFrame=()=>1;(w as any).matchMedia=()=>({matches:false,addEventListener(){},removeEventListener(){}});
 (w as any).fetch=()=>{throw Error('real network forbidden')};(w as any).WebSocket=class{constructor(){throw Error('real network forbidden')}};
 (w.HTMLCanvasElement.prototype as any).requestPointerLock=()=>Promise.resolve();
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'));};
 w.eval((await bundle).outputFiles[0].text);
 const flush=()=>new Promise<void>(done=>setImmediate(done));
 const click=(selector:string)=>{const el=d.querySelector<HTMLButtonElement>(selector);assert.ok(el,`missing ${selector}`);el.click()};
 const language=d.querySelector<HTMLSelectElement>('.parhelion-language select')!;language.value='en';language.dispatchEvent(new w.Event('change',{bubbles:true}));
 return{dom,w,d,qa,flush,click};
}
test('opens the dedicated multiplayer screen and preserves settings and preparation on return', async () => {
  const h = await boot({ name: '' });
  try {
    const hall = h.d.getElementById('multiplayer-lobby')!;
    const shell = h.d.querySelector<HTMLElement>('.arena-shell')!;
    const name = h.d.querySelector<HTMLInputElement>('#name')!;
    const layout = h.d.querySelector<HTMLSelectElement>('#layout')!;
    assert.equal(hall.hidden, true);
    assert.ok(!h.d.getElementById('online-continue')!.hidden);
    h.click('#online-continue');
    assert.equal(hall.hidden, false);
    assert.equal(shell.hidden, true);
    assert.equal(shell.inert, true);
    assert.ok(hall.contains(name) && hall.contains(layout));
    assert.equal(h.d.activeElement, name);
    name.value = 'New player';
    layout.value = '1v2';
    h.click('#online-lobby-back');
    assert.equal(hall.hidden, true);
    assert.equal(shell.hidden, false);
    assert.equal(shell.inert, false);
    assert.ok(shell.contains(name));
    assert.equal(h.d.activeElement, h.d.getElementById('pane-equipment'));
    h.click('[data-id="camlann"]');
    h.click('#online-continue');
    assert.ok(hall.contains(name));
    assert.equal(name.value, 'New player');
    assert.equal(layout.value, '1v2');
    assert.equal(h.d.getElementById('multiplayer-map-name')!.textContent, h.d.getElementById('title')!.textContent);
    h.click('#online-lobby-back');
    h.click('[data-mode="offline"]');
    assert.ok(!h.d.getElementById('online-continue')!.hidden);
    assert.ok(!h.d.getElementById('play')!.classList.contains('hidden'));
  } finally { h.dom.window.close(); }
});
test('the full-screen hall and room cover the world, then entering play resumes rendering', async () => {
  const h = await boot();
  try {
    h.click('[data-mode="online"]');
    h.click('#deployment-hero');
    assert.equal(worldRenderVisible(h.d), true);
    h.click('#online-continue');
    assert.equal(worldRenderVisible(h.d), false);
    assert.equal(h.d.getElementById('pane-heroes')!.hidden, false);
    h.click('#online-lobby-back');
    assert.equal(worldRenderVisible(h.d), true);
    h.click('#online-continue');
    h.qa.maps[0].task.resolve();
    h.click('#room-new');
    await h.flush();
    h.qa.joins[0].task.resolve({ ...h.qa.session(), id: 'host', roomCode: h.qa.joins[0].opts.room });
    await h.flush();

    assert.ok(h.d.getElementById('pause')!.classList.contains('inviting'));
    assert.equal(worldRenderVisible(h.d), false);
    h.click('#resume');
    Object.defineProperty(h.d, 'pointerLockElement', { configurable: true, value: h.d.getElementById('view') });
    h.d.dispatchEvent(new h.w.Event('pointerlockchange'));
    assert.ok(h.d.getElementById('lobby')!.classList.contains('hidden'));
    assert.equal(h.d.getElementById('multiplayer-lobby')!.hidden, false);
    assert.equal(worldRenderVisible(h.d), true);

    Object.defineProperty(h.d, 'pointerLockElement', { value: null });
    h.d.dispatchEvent(new h.w.Event('pointerlockchange'));
    assert.ok(!h.d.getElementById('pause')!.classList.contains('hidden'));
    assert.equal(worldRenderVisible(h.d), true);
    h.click('#leave');
    assert.equal(worldRenderVisible(h.d), false);
  } finally { h.dom.window.close(); }
});
test('a shared room link opens Online and joins its normalized code with Enter', async () => {
  const h = await boot(undefined, '/arena/?room=ab-cde');
  try {
    const input = h.d.querySelector<HTMLInputElement>('#room-code')!;
    assert.ok(h.d.body.classList.contains('online'));
    assert.equal(input.value, 'ABCDE');
    h.qa.maps[0].task.resolve();
    input.dispatchEvent(new h.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await h.flush();
    assert.equal(h.qa.joins.length, 1);
    assert.equal(h.qa.joins[0].opts.room, 'ABCDE');
    assert.equal(h.qa.joins[0].opts.roomIntent, 'join');
  } finally { h.dom.window.close(); }
});
test('a typed six-digit code on the ordinary Online tab joins as guest and stays separate from server codes', async () => {
  const h = await boot(undefined, '/arena/?mode=online');
  try {
    const input = h.d.querySelector<HTMLInputElement>('#room-code')!;
    const transport = h.d.querySelector<HTMLSelectElement>('#peer-mode')!;
    assert.equal(transport.value, 'server');
    h.qa.maps[0].task.resolve();
    input.value = '001234';
    input.dispatchEvent(new h.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await h.flush();
    assert.equal(transport.value, 'direct');
    assert.equal(input.value, '001234');
    assert.equal(h.qa.joins[0].url, 'peer-guest');
    assert.equal(h.qa.peerAttempts[0].invite, '001234');
    assert.equal(h.qa.joins[0].opts.room, undefined);
    assert.equal(JSON.parse(h.w.localStorage.getItem('arena-lobby')!).room, '');
    h.click('#cancel-start');
    assert.equal(h.qa.peerAttempts[0].signal.aborted, true);
    input.value = '23456';
    h.click('#room-join');
    await h.flush();
    assert.equal(h.qa.peerAttempts.length, 1);
    assert.equal(transport.value, 'server');
    assert.equal(h.qa.joins[1].opts.room, '23456');
    assert.equal(h.qa.joins[1].opts.roomIntent, 'join');
  } finally { h.dom.window.close(); }
});
test('a short P2P invitation prefills the code and joins its own room', async () => {
  const h = await boot(undefined, '/arena/#001234');
  try {
    assert.ok(h.d.body.classList.contains('online'));
    assert.equal(h.d.querySelector<HTMLInputElement>('#room-code')!.value, '001234');
    h.qa.maps[0].task.resolve();
    h.click('#play'); await h.flush();
    assert.deepEqual(h.qa.peerAttempts.map(({ invite, hosting }) => [invite, hosting]), [['001234', false]]);
  } finally { h.dom.window.close(); }
});
test('a host can read and copy the confirmed code or share a compact playable link', async () => {
  const h = await boot(undefined, '/arena/?mode=online');
  try {
    const copied: string[] = [];
    Object.defineProperty(h.w.navigator, 'clipboard', {value: {writeText: async (text: string) => {copied.push(text);}}});
    const transport = h.d.querySelector<HTMLSelectElement>('#peer-mode')!;
    transport.value = 'direct'; transport.dispatchEvent(new h.w.Event('change'));
    const early = h.d.querySelector<HTMLInputElement>('#peer-link')!.value;
    assert.match(early, /#peer=[a-f0-9]{32}$/);
    h.qa.maps[0].task.resolve();
    h.click('#room-new'); await h.flush();
    assert.equal(h.qa.peerAttempts[0].hosting, true);
    assert.match(h.qa.peerAttempts[0].invite, /^[a-f0-9]{32}$/);
    h.qa.joins[0].task.resolve({...h.qa.session(), transport:'peer-host',peerRoomCode:'001234'});
    await h.flush();
    const copy = h.d.getElementById('room-share-pause')!;
    assert.ok(!copy.classList.contains('hidden')); assert.match(copy.textContent!, /001234/);
    assert.ok(h.d.getElementById('pause')!.classList.contains('inviting'));
    assert.equal(h.d.activeElement, copy);
    h.click('#room-share-pause'); h.click('#peer-share-pause'); await h.flush();
    assert.deepEqual(copied, ['001234', 'https://parheliongame.xyz/#001234']);
  } finally { h.dom.window.close(); }
});
test('server room opens an invitation card, shows live seats and gives the guest a working link', async () => {
  const h = await boot(undefined, '/arena/?mode=online');
  try {
    const copied: string[] = [];
    Object.defineProperty(h.w.navigator, 'clipboard', { value: { writeText: async (value: string) => { copied.push(value); } } });
    h.qa.maps[0].task.resolve();
    h.click('#room-new'); await h.flush();
    const { opts, task } = h.qa.joins[0];
    assert.equal(opts.roomIntent, 'create');
    task.resolve({ ...h.qa.session(), id: 'host', roomCode: opts.room, mapId: 'aster' });
    await h.flush();
    assert.equal(h.d.activeElement, h.d.getElementById('room-share-pause'));
    assert.equal(h.d.getElementById('resume')!.textContent, 'Enter battlefield');
    const game = (h.w as any).game;
    const snap = { phase: 'waiting', layout: '1v2', players: [{ id: 'host', name: 'Max', team: 'A', char: 2, bot: false }] };
    game.onRoomSnapshot(snap);
    assert.match(h.d.getElementById('room-card-state')!.textContent!, /Waiting for an opponent · 1\/3/);
    const roster = h.d.getElementById('room-roster')!;
    const arrivals = h.d.getElementById('room-arrivals')!;
    assert.equal(arrivals.textContent, '');
    const hostSeat = roster.querySelector<HTMLElement>('[data-player-id="host"]')!;
    assert.equal(hostSeat.querySelector('.room-seat-name')!.textContent, 'Max');
    assert.equal(hostSeat.querySelector('.room-self')!.textContent, 'You');
    assert.equal(hostSeat.querySelector('img')!.getAttribute('src'), './avatars/saber.webp');
    assert.equal(roster.querySelectorAll('.room-team.tB .room-seat.empty').length, 2);
    game.onRoomSnapshot({ ...snap, tick: 2 });
    assert.equal(roster.querySelector('[data-player-id="host"]'), hostSeat);
    const joined = { ...snap, phase: 'countdown', players: [...snap.players, { id: 'guest', name: '<Guest>', team: 'B', char: 3, bot: false }] };
    game.onRoomSnapshot(joined);
    const guestSeat = roster.querySelector('[data-player-id="guest"]')!;
    assert.ok(guestSeat.classList.contains('just-joined'));
    assert.equal(arrivals.textContent, '<Guest> joined the room');
    game.onRoomSnapshot({ ...joined, tick: 4 });
    assert.equal(roster.querySelector('[data-player-id="guest"]'), guestSeat);
    assert.match(h.d.getElementById('room-card-state')!.textContent!, /Starting soon · 2\/3/);
    assert.equal(roster.querySelector('[data-player-id="guest"] .room-seat-name')!.textContent, '<Guest>');
    assert.equal(roster.querySelectorAll('.room-team.tB .room-seat.empty').length, 1);
    game.onRoomSnapshot(snap);
    assert.equal(roster.querySelector('[data-player-id="guest"]'), null);
    assert.equal(h.d.querySelector('#room-roster guest'), null);
    h.click('#peer-share-pause'); await h.flush();
    const url = new URL(copied[0]);
    assert.equal(url.origin, 'https://parheliongame.xyz');
    assert.equal(url.searchParams.get('room'), opts.room);
    const guest = await boot(undefined, '/arena/?mode=online');
    try {
      guest.d.querySelector<HTMLInputElement>('#room-code')!.value = url.href;
      guest.qa.maps[0].task.resolve();
      guest.click('#room-join'); await guest.flush();
      assert.equal(guest.qa.joins[0].opts.room, opts.room);
      assert.equal(guest.qa.joins[0].opts.roomIntent, 'join');
      guest.qa.joins[0].task.resolve({ ...guest.qa.session(), id: 'guest', roomCode: opts.room });
      await guest.flush();
      assert.ok(guest.d.getElementById('pause')!.classList.contains('inviting'));
      assert.equal(guest.d.activeElement, guest.d.getElementById('resume'));
      guest.click('#leave');
      assert.equal(guest.d.getElementById('multiplayer-lobby')!.hidden, false);
      assert.equal(guest.d.activeElement, guest.d.getElementById('multiplayer-lobby-title'));
    } finally { guest.dom.window.close(); }
  } finally { h.dom.window.close(); }
});
test('legacy P2P links can be pasted and an invited guest can create an independent room', async () => {
  const oldInvite = 'a'.repeat(32);
  const h = await boot(undefined, '/arena/#peer=' + oldInvite);
  try {
    h.qa.maps[0].task.resolve();
    const other = 'b'.repeat(32);
    const field = h.d.querySelector<HTMLInputElement>('#room-code')!;
    assert.equal(new URL(field.value).hash, '#peer=' + oldInvite);
    field.value = 'https://parheliongame.xyz/arena/#peer=' + other;
    h.click('#room-join'); await h.flush();
    assert.equal(h.qa.peerAttempts[0].invite, other);
    assert.equal(h.qa.peerAttempts[0].hosting, false);
    h.click('#cancel-start'); await h.flush();
    h.click('#room-new'); await h.flush();
    assert.equal(h.qa.peerAttempts[1].hosting, true);
    assert.notEqual(h.qa.peerAttempts[1].invite, oldInvite);
    assert.notEqual(h.qa.peerAttempts[1].invite, other);
  } finally { h.dom.window.close(); }
});
test('an invited player initially joins on auto and retains a chosen online team across mode and language changes', async () => {
  const invite = 'a'.repeat(32);
  const h = await boot(undefined, '/arena/#peer=' + invite);
  try {
    const team = h.d.querySelector<HTMLSelectElement>('#team')!;
    assert.equal(team.value, 'auto');
    h.qa.maps[0].task.resolve();
    h.click('#play');
    await h.flush();
    assert.equal(h.qa.joins[0].url, 'peer-guest');
    assert.equal(h.qa.joins[0].opts.team, 'auto');
    h.click('#cancel-start');
    team.value = 'B';
    team.dispatchEvent(new h.w.Event('change'));
    h.click('[data-mode="offline"]');
    assert.equal(team.value, 'A');
    h.click('[data-mode="online"]');
    const locale = h.d.querySelector<HTMLSelectElement>('.parhelion-language select')!;
    locale.value = 'zh';
    locale.dispatchEvent(new h.w.Event('change'));
    assert.equal(team.value, 'B');
  } finally { h.dom.window.close(); }
});
test('Join requires a code, Create generates one and Quick match discards any previous code', async () => {
  const h = await boot(undefined, '/arena/?mode=online');
  try {
    const input = h.d.querySelector<HTMLInputElement>('#room-code')!;
    h.click('#online-continue');
    h.qa.maps[0].task.resolve();
    for (const value of ['', '00000']) {
      input.value = value;
      h.click('#room-join');
      await h.flush();
      assert.equal(h.d.activeElement, input);
      assert.equal(input.getAttribute('aria-invalid'), 'true');
      assert.equal(h.qa.joins.length, 0);
    }
    h.click('#room-new');
    await h.flush();
    assert.match(h.qa.joins[0].opts.room, /^[A-HJ-NP-Z2-9]{5}$/);
    assert.equal(h.qa.joins[0].opts.room, input.value);
    h.click('#cancel-start');
    h.click('#room-quick');
    await h.flush();
    assert.equal(input.value, '');
    assert.equal(h.qa.joins[1].opts.room, undefined);
  } finally { h.dom.window.close(); }
});
test('opening the lobby prepares match assets before Start and entering uses the selected preparation',async()=>{
 const h=await boot(undefined,'/arena/?map=blackflag');
 try{
  assert.equal(h.qa.maps[0].id,'blackflag');
  assert.equal(h.qa.games,0);
  h.qa.maps[0].task.resolve();await h.flush();
  assert.equal(h.qa.warm.length,1);
  assert.equal(h.d.getElementById('preload-status')!.textContent,'Match assets ready');
  h.click('[data-id="camlann"]');assert.equal(h.qa.maps[1].id,'camlann');
  h.qa.maps[1].task.resolve();await h.flush();
  assert.equal(h.qa.warm.length,2);
  h.click('#play');await h.flush();
  assert.equal(h.qa.games,1);assert.equal(h.qa.maps.length,2);assert.equal(h.qa.warm.length,2);
 }finally{h.dom.window.close()}
});
test('Arena offers the regional same-tab return after switching maps, while a standalone visit omits it',async()=>{
 const h=await boot(undefined,'/arena/?mode=offline&map=frostcourt&from=world&station=arena_echo_winter');
 try{
  assert.equal(h.qa.maps[0].id,'frostcourt');
  h.click('[data-id="blackflag"]');
  const back=h.d.querySelector<HTMLAnchorElement>('#to-world')!;
  assert.equal(back.getAttribute('href'),'/world/?from=arena&station=arena_echo_winter');
  for(const id of ['to-world','pause-world','end-world'])assert.equal(h.d.getElementById(id)!.classList.contains('hidden'),false);
 }finally{h.dom.window.close()}
 const direct=await boot(undefined,'/arena/?mode=offline&map=frostcourt');
 try{for(const id of ['to-world','pause-world','end-world'])assert.equal(direct.d.getElementById(id)!.classList.contains('hidden'),true);}
 finally{direct.dom.window.close()}
});
test('first-time Arena players must enter a name before starting',async()=>{const h=await boot(null);let saved;try{
 const name=h.d.querySelector<HTMLInputElement>('#name')!;
 assert.equal(name.value,'');assert.equal(name.placeholder,'Enter your name');
 const locale=h.d.querySelector<HTMLSelectElement>('.parhelion-language select')!;
 locale.value='zh';locale.dispatchEvent(new h.w.Event('change',{bubbles:true}));
 assert.equal(name.placeholder,'请输入你的名字');
 h.click('#play');assert.equal(h.d.activeElement,name);assert.equal(h.d.getElementById('error')!.textContent,'请先输入你的名字。');
 locale.value='en';locale.dispatchEvent(new h.w.Event('change',{bubbles:true}));
 name.value='   ';h.click('#play');assert.equal(h.d.getElementById('error')!.textContent,'Enter your name before starting.');
 h.qa.maps[0].task.resolve();await h.flush();assert.equal(h.qa.offline,0);
 name.value='  New fighter  ';name.dispatchEvent(new h.w.Event('input',{bubbles:true}));
 assert.ok(h.d.getElementById('error')!.classList.contains('hidden'));
 h.click('#play');await h.flush();assert.equal(h.qa.offlineInputs[0].name,'New fighter');
 saved=JSON.parse(h.w.localStorage.getItem('arena-lobby')!);
}finally{h.dom.window.close()}
 const returning=await boot(saved);try{assert.equal(returning.d.querySelector<HTMLInputElement>('#name')!.value,'New fighter');}
 finally{returning.dom.window.close()}
});
test('obsolete map rejection cannot overwrite the current successful selection',async()=>{const h=await boot();try{
 h.click('[data-id="blackflag"]');h.qa.maps[1].task.resolve();await h.flush();h.qa.maps[0].task.reject(Error('old map failed'));await h.flush();
 assert.ok(h.d.getElementById('error')!.classList.contains('hidden'));
}finally{h.dom.window.close()}});
test('Start deliberately retries a failed map instead of reawaiting its rejected promise',async()=>{const h=await boot();try{
 h.qa.maps[0].task.reject(Error('temporary asset failure'));await h.flush();h.click('#play');await h.flush();
 assert.equal(h.qa.maps.length,2);h.qa.maps[1].task.resolve();await h.flush();assert.equal(h.qa.offline,1);assert.equal(h.qa.games,1);
}finally{h.dom.window.close()}});
test('online asset failure remains an asset error rather than a server-address error',async()=>{const h=await boot();try{
 h.click('[data-mode="online"]');h.click('#play');h.qa.maps[0].task.reject(Error('mesh missing'));await h.flush();
 const error=h.d.getElementById('error')!.textContent!;assert.match(error,/Map failed to load/);assert.doesNotMatch(error,/Connection failed|server address/);assert.equal(h.qa.joins.length,0);
 assert.equal((h.d.getElementById('play')as HTMLButtonElement).disabled,false);
}finally{h.dom.window.close()}});
test('failed Game construction closes the created session and restores lobby UI',async()=>{const h=await boot();try{
 h.qa.maps[0].task.resolve();await h.flush();h.qa.throwGame=true;h.click('#play');await h.flush();
 assert.equal(h.qa.closed,1);assert.ok(!h.d.getElementById('lobby')!.classList.contains('hidden'));assert.ok(h.d.getElementById('hud')!.classList.contains('hidden'));
}finally{h.dom.window.close()}});
test('cancel invalidates an online join, closes its eventual session and cannot hide a newer load',async()=>{const h=await boot();try{
 h.qa.maps[0].task.resolve();await h.flush();h.click('[data-mode="online"]');h.click('#play');await h.flush();assert.equal(h.qa.joins.length,1);
 h.click('#cancel-start');assert.equal((h.d.getElementById('play')as HTMLButtonElement).disabled,false);assert.ok(h.d.getElementById('loading')!.classList.contains('hidden'));
 h.click('#play');await h.flush();assert.equal(h.qa.joins.length,2);
 h.qa.joins[0].task.resolve(h.qa.session());await h.flush();assert.equal(h.qa.closed,1);assert.equal(h.qa.games,0);assert.ok(!h.d.getElementById('loading')!.classList.contains('hidden'));
 h.qa.joins[1].task.resolve(h.qa.session());await h.flush();assert.equal(h.qa.games,1);assert.equal(h.qa.closed,1);
}finally{h.dom.window.close()}});
test('canceling a map load never starts a session later, and its late rejection stays silent',async()=>{const h=await boot();try{
 h.click('#play');h.click('#cancel-start');h.qa.maps[0].task.reject(Error('canceled asset'));await h.flush();
 assert.equal(h.qa.offline,0);assert.equal(h.qa.games,0);assert.ok(h.d.getElementById('error')!.classList.contains('hidden'));
 h.click('#play');assert.equal(h.qa.maps.length,2);h.qa.maps[1].task.resolve();await h.flush();assert.equal(h.qa.games,1);
}finally{h.dom.window.close()}});
for(const persisted of[true,false])test(`pagehide persisted=${persisted} invalidates pending join and closes its late session`,async()=>{const h=await boot();try{
 h.qa.maps[0].task.resolve();await h.flush();h.click('[data-mode="online"]');h.click('#play');await h.flush();
 h.w.dispatchEvent(new h.w.PageTransitionEvent('pagehide',{persisted}));h.qa.joins[0].task.resolve(h.qa.session());await h.flush();
 assert.equal(h.qa.closed,1);assert.equal(h.qa.games,0);assert.equal((h.d.getElementById('play')as HTMLButtonElement).disabled,false);
 h.click('#play');await h.flush();assert.equal(h.qa.joins.length,persisted?2:1,'only BFCache page can be reused');
}finally{h.dom.window.close()}});
test('pending attempt captures mode, ignores duplicate starts, and re-localizes loading/error text',async()=>{const h=await boot();try{
 h.click('[data-mode="online"]');h.click('#play');h.click('#play');h.click('[data-mode="offline"]');
 const locale=h.d.querySelector<HTMLSelectElement>('.parhelion-language select')!;locale.value='zh';locale.dispatchEvent(new h.w.Event('change',{bubbles:true}));
 assert.equal(h.d.getElementById('loading-status')!.textContent,'加载地图…');assert.equal(h.d.getElementById('cancel-start')!.textContent,'取消并返回大厅');
 h.qa.maps[0].task.resolve();await h.flush();assert.equal(h.qa.joins.length,1);assert.equal(h.qa.offline,0);assert.equal(h.d.getElementById('loading-status')!.textContent,'正在连接服务器…');
 h.qa.joins[0].task.reject(Error('refused'));await h.flush();assert.match(h.d.getElementById('error')!.textContent!,/连接失败/);
 locale.value='en';locale.dispatchEvent(new h.w.Event('change',{bubbles:true}));assert.equal(h.d.getElementById('error')!.textContent,'refused');
}finally{h.dom.window.close()}});
test('obsolete rejected join cannot overwrite a newer active attempt or its selected server',async()=>{const h=await boot();try{
 h.qa.maps[0].task.resolve();await h.flush();h.click('[data-mode="online"]');const server=h.d.getElementById('server')as HTMLInputElement;server.value='ws://192.168.1.2:2567';h.click('#play');await h.flush();h.click('#cancel-start');
 server.value='ws://192.168.1.3:2567';h.click('#play');await h.flush();h.qa.joins[0].task.reject(Error('old timeout'));await h.flush();
 assert.equal(h.qa.joins[1].url,'ws://192.168.1.3:2567');assert.ok(h.d.getElementById('error')!.classList.contains('hidden'));assert.ok(!h.d.getElementById('loading')!.classList.contains('hidden'));
 h.qa.joins[1].task.resolve(h.qa.session());await h.flush();assert.equal(h.qa.games,1);
}finally{h.dom.window.close()}});
test('choosing a fresh map clears the old map failure rather than retaining a misleading warning',async()=>{const h=await boot();try{
 h.qa.maps[0].task.reject(Error('old asset'));await h.flush();assert.ok(!h.d.getElementById('error')!.classList.contains('hidden'));
 h.click('[data-id="blackflag"]');h.qa.maps[1].task.resolve();await h.flush();assert.ok(h.d.getElementById('error')!.classList.contains('hidden'));
}finally{h.dom.window.close()}});
test('final page exit stops an already active session once, while BFCache retains it',async()=>{const h=await boot();try{
 h.qa.maps[0].task.resolve();await h.flush();h.click('#play');await h.flush();assert.equal(h.qa.games,1);
 h.w.dispatchEvent(new h.w.PageTransitionEvent('pagehide',{persisted:true}));assert.equal(h.qa.closed,0);
 h.w.dispatchEvent(new h.w.PageTransitionEvent('pagehide',{persisted:false}));assert.equal(h.qa.closed,1);
 h.w.dispatchEvent(new h.w.PageTransitionEvent('pagehide',{persisted:false}));assert.equal(h.qa.closed,1);
}finally{h.dom.window.close()}});

for(const mode of['offline','online'])test(`production ${mode} startup snapshots actual selected loadout and options once`,async()=>{const h=await boot();try{
 const change=(selector:string,value:string)=>{const el=h.d.querySelector<HTMLSelectElement>(selector)!;assert.ok(el);el.value=value;el.dispatchEvent(new h.w.Event('change',{bubbles:true}));};
 assert.equal(h.d.querySelectorAll('#wslots .wslot').length,3);assert.ok(h.d.getElementById('loadout')!.getAttribute('aria-label'));
 const selectWeapon=(slot:number,id:string)=>{h.click('#deployment-loadout');h.click(`[data-slot="${slot}"]`);h.click(`[data-weapon="${id}"]`);assert.equal(h.d.querySelector(`[data-weapon="${id}"]`)!.getAttribute('aria-pressed'),'true');};
 selectWeapon(0,'firefly');selectWeapon(1,'halo');selectWeapon(2,'hammer');
 change('#layout','1v2');(h.d.getElementById('name')as HTMLInputElement).value='Selected fighter';
 h.click('[data-i="3"]');h.click('[data-id="blackflag"]');h.click(`[data-mode="${mode}"]`);change('#team','B');
 const server=h.d.getElementById('server')as HTMLInputElement;server.value='ws://192.168.1.44:2567';(h.d.getElementById('bots')as HTMLInputElement).checked=true;
 const skinSnapshot:Record<number,number>={};for(const [slot,i] of [[0,3],[1,2],[2,7]]){selectWeapon(slot,WEAPONS[i].id);await h.flush();assert.equal(h.qa.armory.weapon,WEAPONS[i].id);skinSnapshot[i]=WEAPONS[i].skins.length-1;assert.equal(h.qa.armory.equip(i,skinSnapshot[i]).saved,true);}
 const settings=(h.w as any).arena.controls.settings;assert.equal(settings.bind('weapon1','KeyI',true),null);assert.equal(h.d.querySelector('#wslots kbd')!.textContent,'I');
 h.click('#play');h.click('#play');assert.equal(h.qa.offline+h.qa.joins.length,0,'asset readiness remains required');
 // Simulate a queued stale edit while awaiting assets: the accepted request must own its snapshot.
 selectWeapon(0,'lumen');(h.d.getElementById('name')as HTMLInputElement).value='Later edit';server.value='ws://later.invalid:2567';
 h.qa.maps[1].task.resolve();await h.flush();
 const requests=mode==='online'?h.qa.joins.map(j=>j.opts):h.qa.offlineInputs;assert.equal(requests.length,1);
 const opts=requests[0];assert.deepEqual(Array.from(opts.loadout),['firefly','halo','hammer']);assert.equal(opts.map,'blackflag');assert.equal(opts.layout,'1v2');assert.equal(opts.team,'B');assert.equal(opts.char,3);assert.equal(opts.name,'Selected fighter');assert.equal(opts.bots,true);
 assert.deepEqual(Array.from(h.qa.warm[0].indices),[3,2,7]);assert.deepEqual(Array.from(h.qa.warm[0].skins),Array.from(opts.skins));
 for(const i of[3,2,7])assert.equal(opts.skins[i],skinSnapshot[i]); assert.equal(h.d.querySelector('#wslots kbd')!.textContent,'I');
 if(mode==='online'){assert.equal(h.qa.joins[0].url,'ws://192.168.1.44:2567');h.qa.joins[0].task.resolve(h.qa.session(opts));await h.flush();}
 assert.equal(h.qa.games,1);h.click('#play');await h.flush();assert.equal(h.qa.offline+h.qa.joins.length,1,'active game rejects another start');
 }finally{h.dom.window.close()}});

// Exercise migration through the production entry point and both save paths.
test('legacy equipped identities survive catalog curation and startup saves stable IDs',async()=>{const h=await boot({name:'Returning',skins:[6,6,5,5,6,5,5,6]});try{
 h.click('#deployment-loadout');
 assert.equal(h.d.querySelector('[data-weapon="lumen"] small')!.textContent,'Amber Apiary');
 assert.equal(h.d.querySelector('[data-weapon="corona"] small')!.textContent,'Abyssal Maw');
 h.qa.maps[0].task.resolve();await h.flush();h.click('#play');await h.flush();
 assert.deepEqual(Array.from(h.qa.offlineInputs[0].skins),[1,0,0,0,1,0,1,1]);
 const saved=JSON.parse(h.w.localStorage.getItem('arena-lobby')!);assert.equal(saved.name,'Returning');assert.ok(!('skins'in saved));assert.equal(saved.skinIds.lumen,'amber-apiary');assert.equal(saved.skinIds.blade,'prismwing');
}finally{h.dom.window.close()}});
test('workshop equipment saves IDs without erasing other lobby choices and reloads correctly',async()=>{
 const h=await boot({name:'Keep name',layout:'1v2',map:'blackflag',char:1,skins:[7,5,7,4,5,6,6,5]});let saved;try{
 h.click('#deployment-loadout');h.click('[data-weapon="lumen"]');await h.flush();assert.ok(h.qa.armory);assert.deepEqual(Array.from(h.qa.armory.skins),[0,0,0,0,0,0,0,0]);
 assert.equal(h.qa.armory.equip(7,1).saved,true);saved=JSON.parse(h.w.localStorage.getItem('arena-lobby')!);
 assert.equal(saved.name,'Keep name');assert.equal(saved.map,'blackflag');assert.equal(saved.layout,'1v2');assert.equal(saved.char,1);assert.equal(saved.skinIds.hammer,'sugar-crash');assert.ok(!('skins'in saved));
}finally{h.dom.window.close()}
 const restored=await boot(saved);try{restored.click('#deployment-loadout');restored.click('[data-weapon="lumen"]');await restored.flush();assert.equal(restored.qa.armory.skins[7],1);}finally{restored.dom.window.close()}
});

test('live graphics control preserves lobby choices, persists quality and removes the legacy low URL flag',async()=>{const h=await boot({name:'Keep graphics name',skins:[6,6,5,5,6,5,5,6]});try{
 const before=h.w.localStorage.getItem('arena-lobby');h.click('#settings-lobby');
 const quality=h.d.querySelector<HTMLSelectElement>('#arena-graphics')!;assert.ok(quality);quality.value='low';quality.dispatchEvent(new h.w.Event('change',{bubbles:true}));
 assert.deepEqual(h.qa.graphics,['low']);assert.equal(h.w.localStorage.getItem('parhelion-arena-graphics-v2'),'low');assert.equal(new URL(h.w.location.href).searchParams.has('low'),true);
 quality.value='high';quality.dispatchEvent(new h.w.Event('change',{bubbles:true}));assert.deepEqual(h.qa.graphics,['low','high']);assert.equal(new URL(h.w.location.href).searchParams.has('low'),false);assert.equal(h.w.localStorage.getItem('parhelion-arena-graphics-v2'),'high');assert.equal(h.w.localStorage.getItem('arena-lobby'),before);assert.equal((h.d.getElementById('name')as HTMLInputElement).value,'Keep graphics name');assert.equal(h.qa.offline,0);
}finally{h.dom.window.close()}});
