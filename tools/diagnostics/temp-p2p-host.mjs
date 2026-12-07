import { createHash } from 'node:crypto';
const expected = {'index-Cf4lUlxz.js':'c6a1826b962a810c0122e4cdeb599da0bceacb175510967d1a57cc45442f63c9','roomPlacement-CU-r_nNA.js':'9049c576150036f21aade79dc80d7285d4a1f276dbad1e9c06ef378db1a45fe1','index-CKqh_9eT.css':'78084da132d09d1b1ae0be7c1280eb26e4097ee32a7fb2187ce428f8611468a3'};
const digest = v=>createHash('sha256').update(v).digest('hex');
async function test(host) {
 const base='https://'+host+'/arena/';
 const r=await fetch(base+'?audit=ee7e9434-'+Date.now(),{headers:{'Cache-Control':'no-cache'}});
 const h = Buffer.from(await r.arrayBuffer()); const html=h.toString('utf8');
 console.log(host,'landing',r.status,h.length,digest(h),'entry=',html.match(/assets\/index-[\w-]+\.js/)?.[0],
  'cf-email=',html.includes('/cdn-cgi/l/email-protection'),'beacon=',html.includes('beacon.min.js'));
 let valid=r.status===200;
 for (const [name,hash] of Object.entries(expected)){
  const response=await fetch(base+'assets/'+name);
  const actual=digest(Buffer.from(await response.arrayBuffer()));
  const referenced=html.includes('./assets/'+name+'"');
  console.log(host,name,'HTTP',response.status,'hash',actual,'referenced',referenced);
  valid &&= response.ok && referenced && actual===hash;
 }
 if(!valid)process.exitCode=1;
}
await Promise.all(['parheliongame.xyz','parhelion-game.pages.dev','d5dc2358.parhelion-game.pages.dev'].map(test));
