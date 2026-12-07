import {createHash} from 'node:crypto';
const expected={"index-DPBN9mey.js":"ddccc3c8af99562ce860d01b515cf2ab431381e987f1e8190cb73daff585db24","roomPlacement-Cn3B1RKk.js":"1c325ab984b5fa4d59d13c9573953941ce3afee9d9455a89c9a1e5f5cb7ff0ab","index-CKqh_9eT.css":"78084da132d09d1b1ae0be7c1280eb26e4097ee32a7fb2187ce428f8611468a3"};
for(const url of ['https://parheliongame.xyz/arena/','https://parhelion-game.pages.dev/arena/']){
 const landing=await fetch(url+'?verify=a3811e380e3045ee523bce6a881304f465d37b04',{headers:{'cache-control':'no-cache'},redirect:'manual'});
 const html=await landing.text();
 let ok=landing.status===200;
 for (const [file,digest] of Object.entries(expected)){
  const referenced=html.includes('./assets/'+file+'"');
  const asset=await fetch(url+'assets/'+file,{redirect:'manual'});
  const actual=createHash('sha256').update(Buffer.from(await asset.arrayBuffer())).digest('hex');
  console.log(new URL(url).hostname,file,'landing references:',referenced,'asset http:',asset.status,'sha256 matches:',actual===digest);
  ok &&= referenced&&asset.ok&&actual===digest;
 }
 if(!ok)process.exitCode=1;
}
