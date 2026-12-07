import WebSocket from 'ws';
import { randomBytes } from 'node:crypto';
const base='wss://parhelion-arena.lejiazhang-us.workers.dev/arena/p2p';
const opened=[];
function start(seat,key,short){
  const url=new URL(base);
  url.search = new URLSearchParams({v:'2',invite:key,seat,...(seat==='host'?{short:String(short),capacity:'3'}:{})});
  const socket=new WebSocket(url,{origin:'https://parheliongame.xyz'});
  opened.push(socket);
  const messages=[];
  let failure='';
  socket.on('message',raw=>{try{messages.push(JSON.parse(raw.toString()));}catch{failure='invalid-packet'}});
  socket.on('unexpected-response',(req,res)=>{failure='HTTP-'+res.statusCode;res.resume();req.destroy()});
  socket.on('error',e=>{failure ||= /^E[A-Z_]{2,24}$/.test(e.code)?e.code:'transport-error'});
  socket.on('close',code=>{failure ||= 'close-'+code});
  return async kind=>{
    const end=Date.now()+9000;
    do {
      const ok=messages.find(m=>m.kind===kind);
      if(ok)return ok;
      const error=messages.find(m=>m.kind==='error');
      if(error)throw Error(['Could not reserve a room code','room code is inactive','host already connected','host is not available','room full','host did not start','waiting room full'].find(r=>error.message?.includes(r))??'server-rejection');
      if(failure)throw Error(failure);
      await new Promise(r=>setTimeout(r,40));
    }while(Date.now()<end);
    throw Error('timed out waiting for '+kind);
  };
}
for(const short of [0,1]){
  const invite=randomBytes(16).toString('hex');
  let stage='invitation guest first';
  try{
    const guest=start('guest',invite,short);
    await guest('waiting');
    console.log('probe',short,'invitation guest waiting');
    stage='host ready';
    const h=await start('host',invite,short)('ready');
    console.log('probe',short,'host ready','code present',typeof h.code==='string');
    stage='invitation guest ready';
    await guest('ready');
    console.log('probe',short,'invitation guest ready');
    if(short&&/^\d{6}$/.test(h.code)){
      stage='room-code guest ready';
      await start('guest',h.code,short)('ready');
      console.log('probe',short,'room-code guest ready');
    }
  }catch(e){console.log('probe failure',short,stage,e.message);}
  finally{for(const ws of opened.splice(0))ws.terminate();}
}