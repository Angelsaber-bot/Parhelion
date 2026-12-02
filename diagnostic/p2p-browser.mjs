import { chromium } from 'playwright';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';

const transport = await readFile(new URL('./peerTransport.mjs', import.meta.url));
const server = createServer((req,res)=>{
  if(req.url==='/peerTransport.mjs') {
    res.setHeader('Content-Type','text/javascript'); res.end(transport);
  } else { res.setHeader('Content-Type','text/html'); res.end('<!doctype html><title>Arena transport test</title>'); }
});
server.listen(0,'127.0.0.1');
await once(server,'listening');
const origin = 'http://127.0.0.1:'+server.address().port;
const browser = await chromium.launch({ executablePath: process.env.ARENA_QA_CHROME || undefined });
const context = await browser.newContext();
const host = await context.newPage();
const guest = await context.newPage();
let stage = 'open two real browser contexts';
try {
  const moduleUrl = origin + '/peerTransport.mjs';
  await Promise.all([host,guest].map(page => page.goto(origin, {waitUntil:'domcontentloaded', timeout:15_000})));
  const invite = randomBytes(16).toString('hex');
  const options = { layout:'1v1', map:'aster', bots:false, char:0, skins:[], loadout:['lumen','corona','blade'], utility:'smoke' };
  async function seat(page, hosting) {
    return page.evaluate(async ({ moduleUrl, invite, options, hosting }) => {
      const { joinPeerRoom } = await import(moduleUrl);
      const session = await joinPeerRoom({ ...options, team: hosting?'A':'B', name:hosting?'HostQA':'GuestQA' },
        invite, hosting, AbortSignal.timeout(40_000));
      window._testPeer = { session, latest:null, rtt:null, acknowledged:0 };
      session.onSnapshot = data => { window._testPeer.latest = data; };
      session.onRoomRtt = ms => { window._testPeer.rtt = ms; };
      session.onFeedback = data => { window._testPeer.acknowledged = Math.max(window._testPeer.acknowledged, data.seq); };
      return { id:session.id, source:session.transport };
    }, { moduleUrl, invite, options, hosting });
  }
  stage = 'seat the host through the public signaling Worker';
  const a = await seat(host, true);
  assert.equal(a.source,'peer-host');
  stage = 'establish a direct Chromium DataChannel to the host';
  const b = await seat(guest, false);
  assert.equal(b.source,'peer');
  stage = 'verify shared authoritative live match, RTT and applied input';
  await guest.waitForFunction(({ a, b }) => {
    const s=window._testPeer;
    return s.rtt!==null && s.latest?.phase==='live' && s.latest.players.some(p=>p.id===a) && s.latest.players.some(p=>p.id===b);
  }, {a:a.id,b:b.id}, {timeout:14_000});
  await guest.evaluate(()=>window._testPeer.session.send([{seq:1,mx:1,mz:0,yaw:0,pitch:0,buttons:0,weapon:0,view:0}]));
  await guest.waitForFunction(()=>window._testPeer.acknowledged===1, null, {timeout:7000});
  console.log('Established P2P, shared live match and authoritative input confirmation. Same runner network; not a school RTT comparison.');
} catch (error) {
  console.error('Failed stage: ' + stage);
  console.error(String(error.message).replace(/#peer=[a-f0-9]{32}/g,'#peer=[hidden]').slice(0,900));
  process.exitCode=1;
} finally {
  for (const page of [host, guest]) await page.evaluate(()=>window._testPeer?.session.close()).catch(()=>{});
  await browser.close();
  server.close();
}
