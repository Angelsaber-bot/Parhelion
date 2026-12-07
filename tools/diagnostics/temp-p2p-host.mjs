const endpoint='https://parhelion-arena.lejiazhang-us.workers.dev/training';
const r=await fetch(endpoint+'/status?build=b4104ac',{redirect:'manual',headers:{'Cache-Control':'no-cache'}});
const s=await r.json().catch(()=>({}));
console.log('public status',r.status,'error', ['storage_limit','status_unavailable'].includes(s.error)?s.error:'none','paused',s.backgroundTrainingPaused===true,'model digest present',/^[0-9a-f]{64}$/.test(s.neural?.digest));
if(r.ok&&/^[0-9a-f]{64}$/.test(s.neural?.digest)){
  const m=await fetch(endpoint+'/neural?version='+s.neural.digest,{redirect:'manual',headers:{'Cache-Control':'no-cache'}});
  const size=(await m.arrayBuffer()).byteLength;
  console.log('neural artifact',m.status,'bytes',size);
}
for(const endpoint of ['https://parheliongame.xyz/arena/','https://parhelion-game.pages.dev/arena/']){
  const p=await fetch(endpoint+'?build=b4104ac',{redirect:'manual'});
  const text=await p.text();const assets=[...text.matchAll(/assets\/(index[-.][a-zA-Z0-9_-]+\.js)/g)].map(m=>m[1]);
  console.log(new URL(endpoint).hostname,p.status,'assets',assets);
}
