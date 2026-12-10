import assert from 'node:assert/strict';
import test from 'node:test';
import { WORLD_PROGRESS_KEY, WorldProgress } from '../src/core/progress';
import { FirstContract } from '../src/companions/contracts';
import { PersonalWorldJournal, WORLD_RETURN_KEY, type PersonalWorldAnchor } from '../src/coop/personalWorld';
import { COOP_HANDSHAKE_MS, CoopSession, type CoopSocket } from '../src/coop/coopSession';

function memory() {
  const records = new Map<string, string>();
  return { records, getItem: (k: string) => records.get(k) ?? null, setItem: (k: string, v: string) => { records.set(k, v); },
    removeItem: (k: string) => { records.delete(k); } };
}
function wire(handler = () => {}) {
  const sockets: CoopSocket[] = [];
  const session = new CoopSession({ partnerState: handler }, () => {
    const socket = { readyState: 1, onclose: null, onerror: null, onopen: null, onmessage: null, send() {}, close() {} };
    sockets.push(socket); return socket;
  });
  const message = (msg: unknown, socket = sockets.at(-1)!) => socket.onmessage?.({ data: JSON.stringify(msg) });
  const welcome = (host: boolean, peers: string[]) => message({ t: 'welcome', d: {id:'self',host,peers} });
  return { session, sockets, message, welcome };
}
const state = { p: [0,2,0], f: 0, v: 0, hp: 80, max: 100, gun: 'lumen', mel: 'blade',
  g: 1, sw: 0, gl: 0, a: 0, pi: 0, fi: 0, ar: 1 };

test('a visitor never gets ownership of an empty or closed room; host creation refuses occupied codes', () => {
  const {session,welcome} = wire();
  session.connect('ABCDE','visit'); welcome(true,[]);
  assert.equal(session.status,'error'); assert.equal(session.host,false);
  session.connect('ABCDE','host'); welcome(false,['somebody']);
  assert.equal(session.status,'error'); assert.equal(session.host,false);
});

test('only the paired socket and current partner can deliver a pose, even after room switching', () => {
  let poses = 0;
  const {session,sockets,welcome,message} = wire(() => { poses++; });
  session.connect('ABCDE','visit'); welcome(false,['host-a']);
  const stale = sockets[0].onmessage!;
  message({t:'state',from:'host-a',d:state}); assert.equal(poses,1);
  session.connect('FGHJK','visit'); welcome(false,['host-b']);
  stale({data:JSON.stringify({t:'state',from:'host-a',d:state})});
  message({t:'state',from:'host-a',d:state}); assert.equal(poses,1);
  message({t:'state',from:'host-b',d:state}); assert.equal(poses,2);
  session.leave(); stale({data:JSON.stringify({t:'host',d:{id:'self'}})});
  assert.equal(session.host,false); assert.equal(session.status,'idle');
});

test('bounded connection timeout retires its socket; reconnect accepts only the original host', t => {
  t.mock.timers.enable({ apis: ['setTimeout','setInterval','Date'] });
  const {session,sockets,welcome} = wire();
  session.connect('ABCDE','visit'); const late=sockets[0].onmessage!;
  t.mock.timers.tick(COOP_HANDSHAKE_MS); assert.equal(session.status,'error');
  late({data:JSON.stringify({t:'welcome',d:{id:'self',host:true,peers:[]}})}); assert.equal(session.status,'error');
  session.connect('ABCDE','visit'); welcome(false,['original']);
  sockets.at(-1)!.onclose?.({code:1006}); assert.equal(session.status,'reconnecting');
  t.mock.timers.tick(500); welcome(false,['original']); assert.equal(session.status,'paired');
  sockets.at(-1)!.onclose?.({code:1006}); t.mock.timers.tick(500); welcome(false,['replacement']);
  assert.equal(session.status,'closed'); assert.equal(session.host,false);
  t.mock.timers.tick(60000); assert.equal(sockets.length,4,'no unattended retry loop');
});

test('missing heartbeats end a silent visit even if the underlying socket never closes', t => {
  t.mock.timers.enable({ apis: ['setTimeout','setInterval','Date'] });
  const {session,welcome} = wire();
  session.connect('ABCDE','visit'); welcome(false,['original']);
  for(let i=0;i<5;i++)t.mock.timers.tick(10000);
  assert.equal(session.status,'reconnecting');
  t.mock.timers.tick(500); t.mock.timers.tick(COOP_HANDSHAKE_MS);
  assert.equal(session.status,'error');
});

test('guest checkpoints and companion selection never reach the personal slots; earned flags do', () => {
  const storage = memory(), progress = new WorldProgress(storage);
  progress.camp='alpha'; progress.done.add('saber_contract'); progress.done.add('musashi_contract'); progress.save();
  const contract = new FirstContract(progress.done, storage);
  contract.select('saber'); const chosen = contract.selection;
  progress.beginVisit(); contract.beginVisit();
  progress.camp='winter'; progress.found.add('travel_winter'); progress.done.add('winter_core'); contract.select('musashi');
  assert.equal(progress.camp,'winter'); assert.equal(contract.selected,'musashi'); assert.ok(progress.save());
  const reload = new WorldProgress(storage);
  assert.equal(reload.camp,'alpha'); assert.equal(new FirstContract(reload.done,storage).selected,'saber');
  assert.ok(reload.done.has('winter_core')); assert.ok(reload.found.has('travel_winter'));
  progress.endVisit(); contract.restoreSelection(chosen); assert.equal(progress.camp,'alpha'); assert.equal(contract.selected,'saber');
});

test('refresh journal restores only the personal scene and a compatible save lineage', () => {
  const storage = memory(), journal = new PersonalWorldJournal(storage);
  const home: PersonalWorldAnchor = { version:1,world:'joined-eras',layoutVersion:5,region:'britain',pos:[-740,2,20],
    velocity:[0,0,0],yaw:1,pitch:.2,facing:2,ground:true,swimming:false,flying:false,gliding:false,
    camera:{pos:[-742,4,21],rotation:[0,0,0,1],distance:3.6,thirdPerson:true},
    character:{chosen:'saber',active:true},spawn:{type:'spawn',id:'camp',label:'Camp',p:[-720,1,0]},
    ammo:16,health:90,progress:{slot:WORLD_PROGRESS_KEY,camp:'alpha',done:['armory_rack'],found:[]} };
  const world={id:home.world,version:home.layoutVersion}, done=new Set(home.progress.done), found=new Set<string>();
  assert.ok(journal.record(home)); assert.deepEqual(journal.read(world,done,found),home);
  assert.equal(journal.read({...world,id:'other'},done,found),null);
  assert.equal(journal.read(world,new Set(),found),null);
  storage.setItem(WORLD_RETURN_KEY,JSON.stringify({...home,pos:[1e100,0,0]}));
  assert.equal(journal.read(world,done,found),null); journal.clear(); assert.equal(storage.getItem(WORLD_RETURN_KEY),null);
});

test('ordinary guest reward saves retain existing slot metadata and explicit replacement clears it', () => {
  const storage=memory();
  storage.setItem(WORLD_PROGRESS_KEY,JSON.stringify({ done:['old'], found:[], camp:'alpha', revision:8, slot:{owner:'local'} }));
  const progress=new WorldProgress(storage); progress.beginVisit(); progress.camp='britain'; progress.done.add('reward'); progress.save();
  const updated=JSON.parse(storage.getItem(WORLD_PROGRESS_KEY)!);
  assert.deepEqual(updated.slot,{owner:'local'}); assert.equal(updated.revision,8); assert.equal(updated.camp,'alpha');
  assert.equal(JSON.parse(progress.exportSnapshot()).slot,undefined);
  assert.deepEqual(progress.committedFacts(),{done:['old','reward'],found:[]});
  progress.reset(); assert.deepEqual(JSON.parse(storage.getItem(WORLD_PROGRESS_KEY)!),{done:[],found:[]});
});
