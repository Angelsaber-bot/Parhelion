// Actual local/production Worker smoke. Intentionally opens temporary 1v1 clients, then leaves.
// npx tsx test/worker-smoke.ts wss://parhelion-arena.lejiazhang-us.workers.dev/arena
import { WebSocket } from 'ws';
import { ROOM_CODE_IN_USE, ROOM_NOT_OPEN, RULES_VERSION, newRoomCode, type JoinOptions } from '../shared/protocol.ts';
import { createPeerInvite, peerSignalUrl } from '../shared/peerInvite.ts';
import { CONTENT_MANIFEST } from '../shared/manifest.ts';
import { BTN } from '../shared/sim.ts';
import type { ImmediateDamage, Snapshot } from '../shared/match.ts';
import { GRENADE, loadoutWeapon, SNAPSHOT_EVERY, WEAPONS, type Loadout, type UtilityId } from '../shared/content.ts';
import { ARENA_MAP } from '../shared/maps/arenaMap.ts';
import { groundAt } from '../shared/physics/map.ts';
const url = process.argv[2] ?? 'ws://127.0.0.1:8787/arena';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sockets: WebSocket[] = [];
// A compatible handshake alone does not prove the new cosmetic catalog reached
// production. Send real appended indices and inspect the other client's snapshot.
const releaseFinishes: Record<string, string> = {
  lumen: 'stormcoil', corona: 'bastion-breaker', halo: 'petal-scabbard',
  firefly: 'hummingbird', longnight: 'void-lance',
  blade: 'frost-fang', polearm: 'storm-halberd', hammer: 'amethyst-geode',
};
const releaseSkins = WEAPONS.map(weapon => {
  const id = releaseFinishes[weapon.id];
  if (!id) return 0;
  const index = weapon.skins.findIndex(skin => skin.id === id);
  if (index < 0) throw new Error(`release finish missing from catalog: ${id}`);
  return index;
});
class JoinRejected extends Error {}

function join(team: 'A' | 'auto', name: string, loadout: Loadout, version = RULES_VERSION, utility: UtilityId = 'frag', extra: Partial<JoinOptions> = {}) {
  return new Promise<{ ws: WebSocket; id: string; snaps: Snapshot[]; map: string; early: ImmediateDamage[] }>((resolve, reject) => {
    const opts: JoinOptions = { rulesVersion: version, contentManifest: CONTENT_MANIFEST, layout: '1v1', team, name, char: 0, skins: releaseSkins, map: 'aster', loadout, utility, ...extra };
    const endpoint = new URL(url);
    endpoint.searchParams.set('o', JSON.stringify(opts));
    const stage = `${name} (${opts.room ? 'private room' : 'quick match'}, ${opts.map})`;
    const ws = new WebSocket(endpoint); sockets.push(ws);
    const client = { ws, id: '', snaps: [] as Snapshot[], map: '', early: [] as ImmediateDamage[] };
    let settled = false;
    const fail = (detail: string, rejected = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(rejected ? new JoinRejected(`${stage}: ${detail}`) : new Error(`${stage}: ${detail}`));
      if (ws.readyState < WebSocket.CLOSING) ws.terminate();
    };
    const timer = setTimeout(() => fail(`join timeout (socket state ${ws.readyState})`), 10000);
    ws.on('message', data => {
      const msg = JSON.parse(data.toString());
      if (msg.t === 'welcome') {
        if (msg.d.rulesVersion !== RULES_VERSION) { fail('rules version mismatch'); return; }
        if (opts.fastFeedback && msg.d.fastFeedback !== true) { fail('Worker does not advertise fast room feedback'); return; }
        if ((msg.d.immediateDamage === true) !== (opts.immediateDamage === true)) {
          fail('early damage negotiation mismatch'); return;
        }
        clearTimeout(timer);
        settled = true;
        client.id = msg.d.id; client.map = msg.d.map; resolve(client);
      } else if (msg.t === 'damage') client.early.push(...msg.d);
      else if (msg.t === 'snap') client.snaps.push(msg.d);
      else if (msg.t === 'error') fail(String(msg.d), true);
    });
    ws.on('unexpected-response', (_request, response) => {
      const status = response.statusCode ?? 0;
      const ray = response.headers['cf-ray'];
      const prefix = `WebSocket upgrade returned HTTP ${status}${ray ? ` (Cloudflare Ray ${ray})` : ''}`;
      let preview = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { if (preview.length < 2048) preview += String(chunk).slice(0, 2048 - preview.length); });
      response.once('error', error => fail(`${prefix}: ${error.message}`));
      response.once('end', () => {
        const detail = /text\/html/i.test(response.headers['content-type'] ?? '')
          ? preview.match(/<title>([^<]+)<\/title>/i)?.[1] ?? preview.match(/error code:\s*\d+/i)?.[0]
          : preview.trim().replace(/\s+/g, ' ').slice(0, 240);
        fail(detail ? `${prefix}: ${detail}` : prefix, status === 400 || status === 426);
      });
    });
    ws.on('error', error => fail(`WebSocket error: ${error.message}`));
    ws.on('close', (code, reason) => fail(`closed before welcome (${code}${reason.length ? ` ${reason.toString()}` : ''})`));
  });
}
async function sampleRoomFeedback(ws: WebSocket, seq: number) {
  const token = Math.floor(Math.random() * 0x7fffffff);
  return new Promise<{ roomRttMs: number; inputAppliedMs: number }>((resolve, reject) => {
    let rtt: number | undefined, applied: number | undefined;
    const started = performance.now();
    const onMessage = (raw: Buffer) => {
      const elapsed = Math.round((performance.now() - started) * 10) / 10;
      const msg = JSON.parse(raw.toString());
      if (msg.t === 'pong' && msg.d === token) rtt = elapsed;
      if (msg.t === 'feedback' && msg.d.seq === seq && Number.isInteger(msg.d.tick)) applied = elapsed;
      if (rtt !== undefined && applied !== undefined) {
        clearTimeout(timer); ws.off('message', onMessage);
        resolve({ roomRttMs: rtt, inputAppliedMs: applied });
      }
    };
    const timer = setTimeout(() => {
      ws.off('message', onMessage);
      reject(new Error('Real room did not return both the echo token and applied input sequence.'));
    }, 4000);
    ws.on('message', onMessage);
    ws.send(JSON.stringify({ t: 'ping', d: token }));
    ws.send(JSON.stringify({ t: 'input', d: [{ seq, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, weapon: 0, view: 0 }] }));
  });
}
async function refused(choice: Loadout, version = RULES_VERSION, extra: Partial<JoinOptions> = {}, expected?: string) {
  try { await join('auto', 'InvalidSmoke', choice, version, 'frag', extra); }
  catch (error) {
    if (error instanceof JoinRejected && (!expected || error.message.includes(expected))) return;
    throw error;
  }
  throw new Error('server accepted an unexpected join');
}
async function verifyDirectSignaling() {
  const invite = createPeerInvite();
  const inbox = (seat: 'host' | 'guest', key = invite, version?: string) => {
    const signal = peerSignalUrl(key, seat === 'host', 3);
    if (version) signal.searchParams.set('v', version);
    const endpoint = new URL(signal.pathname + signal.search, url);
    const socket = new WebSocket(endpoint, { origin: 'https://parheliongame.xyz' });
    sockets.push(socket);
    const packets: { kind: string; id: string; host: string; from: string; code?: string; message?: string; data: string | { sdp: string } }[] = [];
    const stage = seat === 'host' ? 'host' : key === invite ? 'invitation guest' : 'room-code guest';
    let failure = '';
    socket.on('message', raw => {
      try { packets.push(JSON.parse(raw.toString())); }
      catch { failure ||= 'invalid signaling packet'; }
    });
    socket.on('unexpected-response', (request, response) => {
      failure ||= `upgrade returned HTTP ${response.statusCode}`;
      response.resume();
      request.destroy();
    });
    socket.on('error', error => {
      const code = (error as NodeJS.ErrnoException).code;
      failure ||= code && /^E[A-Z_]{2,24}$/.test(code) ? code : 'WebSocket transport error';
    });
    socket.on('close', code => { failure ||= `socket closed with code ${code}`; });
    return { socket, packets, stage, failure: () => failure };
  };
  async function packet(client: ReturnType<typeof inbox>, kind: string) {
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      const message = client.packets.find(value => value.kind === kind);
      if (message) return message;
      const rejection = client.packets.find(value => value.kind === 'error');
      let failure = client.failure();
      if (rejection) {
        // Only report known protocol reasons. URLs, room codes and peer payloads stay private.
        const reasons = ['Could not reserve a room code', 'room code is inactive', 'host already connected',
          'host is not available', 'room full', 'host did not start', 'waiting room full'];
        failure = reasons.find(reason => rejection.message?.includes(reason)) ?? 'room rejected the connection';
      }
      if (failure) throw new Error(`P2P ${client.stage} waiting for ${kind}: ${failure}`);
      await wait(30);
    }
    throw new Error(`P2P ${client.stage} timed out waiting for ${kind} (socket state ${client.socket.readyState})`);
  }
  const legacyGuest = inbox('guest', invite, '2');
  await packet(legacyGuest, 'waiting');
  const host = inbox('host');
  const hostReady = await packet(host, 'ready');
  if (typeof hostReady.code !== 'string' || !/^\d{6}$/.test(hostReady.code)) throw new Error('P2P host did not receive a six-digit room code');
  const earlyReady = await packet(legacyGuest, 'ready');
  if (earlyReady.host !== hostReady.id) throw new Error('Legacy P2P invitation did not reach its host');
  const guest = inbox('guest', hostReady.code);
  const guestReady = await packet(guest, 'ready');
  if (guestReady.host !== hostReady.id || guestReady.id === earlyReady.id) throw new Error('Six-digit code did not seat a new guest with its host');
  host.socket.send(JSON.stringify({ to: guestReady.id, kind: 'description', data: { type: 'offer', sdp: 'smoke only' } }));
  const offer = await packet(guest, 'description');
  if (offer.from !== hostReady.id || typeof offer.data !== 'object' || offer.data?.sdp !== 'smoke only') throw new Error('P2P offer did not reach intended guest');
  guest.socket.send(JSON.stringify({ kind: 'use-relay', to: hostReady.id }));
  const [atHost, atGuest] = await Promise.all([packet(host, 'use-relay'), packet(guest, 'use-relay')]);
  if (atHost.from !== guestReady.id || atGuest.from !== hostReady.id) throw new Error('P2P relay selected the wrong seats');
  const token = Math.floor(Math.random() * 0x7fffffff);
  const ping = JSON.stringify({ t: 'ping', d: token });
  guest.socket.send(JSON.stringify({ kind: 'game', to: hostReady.id, data: ping }));
  const request = await packet(host, 'game');
  if (request.from !== guestReady.id || request.data !== ping) throw new Error('Guest packet did not reach its host over relay');
  const pong = JSON.stringify({ t: 'pong', d: token });
  host.socket.send(JSON.stringify({ kind: 'game', to: guestReady.id, data: pong }));
  const response = await packet(guest, 'game');
  if (response.from !== hostReady.id || response.data !== pong) throw new Error('Host packet did not reach its guest over relay');
  const closed = new Promise<void>(resolve => guest.socket.once('close', () => resolve()));
  host.socket.close();
  await Promise.race([closed, wait(5000).then(() => { if (guest.socket.readyState !== WebSocket.CLOSED) throw new Error('P2P room did not close after the host left'); })]);
  const stale = inbox('guest', hostReady.code);
  const rejection = await packet(stale, 'error');
  if (!rejection.message || stale.packets.some(msg => msg.kind === 'waiting' || msg.kind === 'ready')) {
    throw new Error('Closed P2P room code should immediately explain why the guest cannot join');
  }
  console.log('Custom-domain private room passed: legacy invitation, six-digit join, same-seat relay round trip, and closed-code rejection.');
}

try {
  await verifyDirectSignaling();
  const choice: Loadout = ['firefly', 'longnight', 'hammer'];
  // A fresh private room: strangers' quick-match games can never land in it. The second player picked
  // another map and must still join the first player's room and map.
  const code = newRoomCode();
  await refused(choice, RULES_VERSION, { room: code, roomIntent: 'join' }, ROOM_NOT_OPEN);
  const a = await join('A', 'SmokeA', choice, RULES_VERSION, 'frag', { room: code, roomIntent: 'create', immediateDamage: true, fastFeedback: true });
  await refused(choice, RULES_VERSION, { room: code, roomIntent: 'create' }, ROOM_CODE_IN_USE);
  const b = await join('auto', 'SmokeB', ['halo', 'corona', 'polearm'], RULES_VERSION, 'smoke', { room: code, roomIntent: 'join', map: 'sakura', fastFeedback: true });
  await wait(500);
  const first = a.snaps.at(-1)!;
  if (!first?.players.some((p) => p.id === b.id)) throw new Error(`private room ${code}: clients are not in the same room`);
  if (a.map !== 'aster' || b.map !== 'aster') throw new Error(`private room ${code}: the second player did not get the room's map (${b.map})`);
  for (const [snapshots, remoteId] of [[a.snaps, b.id], [b.snaps, a.id]] as const) {
    const remote = snapshots.at(-1)?.players.find(player => player.id === remoteId);
    if (!remote || JSON.stringify(remote.skins) !== JSON.stringify(releaseSkins)) throw new Error('new finish indices were lost or clamped in the remote snapshot');
  }
  let seq = 0;
  for (const slot of [0, 1, 2]) {
    a.ws.send(JSON.stringify({ t: 'input', d: [{ seq: ++seq, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: BTN.CROUCH, weapon: slot, view: 0 }] }));
    // Poll the other client's view instead of a fixed wait: edge latency varies between runs.
    const ok = (q: Snapshot['players'][number] | undefined) => !!q && q.crouched && q.weaponSlot === slot && q.weapon === loadoutWeapon(choice, slot);
    for (let t = 0; t < 30 && !ok(b.snaps.at(-1)!.players.find((p) => p.id === a.id)); t++) await wait(100);
    const p = b.snaps.at(-1)!.players.find((p) => p.id === a.id)!;
    if (!p.crouched || p.weaponSlot !== slot || p.weapon !== loadoutWeapon(choice, slot) || JSON.stringify(p.loadout) !== JSON.stringify(choice)) throw new Error('remote selected loadout/crouch snapshot mismatch');
  }
  a.ws.send(JSON.stringify({ t: 'input', d: Array.from({ length: 20 }, () => ({ seq: ++seq, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, weapon: 2, view: 0 })) }));
  await wait(450); // let the normal 15-input equip recovery finish before starting the strike
  a.ws.send(JSON.stringify({ t: 'input', d: [{ seq: ++seq, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: BTN.FIRE, weapon: 2, view: 0 }] }));
  await wait(850); // hammer windup is 500ms; scheduled impact must occur with no extra packets
  const events = b.snaps.flatMap((s) => s.events);
  if (!events.some((e) => e.t === 'meleeStart' && e.id === a.id && e.w === 7) || !events.some((e) => e.t === 'meleeStrike' && e.id === a.id && e.w === 7)) throw new Error('authoritative melee telegraph/impact missing');
  // Going live respawns everyone: measure movement only after the countdown, or a late respawn reads as no movement.
  for (let t = 0; t < 60 && b.snaps.at(-1)!.phase !== 'live'; t++) await wait(100);
  await wait(250);
  const before = b.snaps.at(-1)!.players.find((p) => p.id === a.id)!;
  for (let batch = 0; batch < 6; batch++) {
    a.ws.send(JSON.stringify({ t: 'input', d: Array.from({ length: 10 }, () => ({ seq: ++seq, mx: 0, mz: 1, yaw: 0, pitch: 0, buttons: BTN.CROUCH, weapon: 0, view: 0 })) })); await wait(170);
  }
  await wait(250);
  const after = b.snaps.at(-1)!.players.find((p) => p.id === a.id)!;
  if (!after.crouched || Math.hypot(after.x - before.x, after.z - before.z) < .1) throw new Error('movement or crouch missing remotely');
  // Both throws travel through the real room; peers must see flight and effects on supported ground.
  for (const [client, inputSeq] of [[a, ++seq], [b, 1]] as const) {
    client.ws.send(JSON.stringify({ t: 'input', d: [{ seq: inputSeq, mx: 0, mz: 0, yaw: 0, pitch: 1.45, buttons: BTN.THROW, weapon: 0, view: 0 }] }));
  }
  for (const [thrower, peer, kind, effect] of [[a, b, 'frag', 'blast'], [b, a, 'smoke', 'smoke']] as const) {
    const deadline = Date.now() + 7000;
    for (;;) {
      const events = peer.snaps.flatMap(s => s.events);
      const release = events.find(e => (e.t === 'blast' || e.t === 'smoke') && e.t === effect && e.owner === thrower.id);
      if (release && (release.t === 'blast' || release.t === 'smoke')) {
        const [x, y, z] = release.at;
        if (Math.abs(y - groundAt(ARENA_MAP, x, z, y, 0) - GRENADE.radius) > .005) throw new Error(`${kind} triggered without ground contact at ${release.at}`);
        if (!events.some(e => e.t === 'throw' && e.id === thrower.id && e.kind === kind)) throw new Error(`${kind} throw missing remotely`);
        if (!peer.snaps.some(s => s.grenades?.some(g => g.owner === thrower.id && g.kind === kind))) throw new Error(`${kind} flight missing remotely`);
        break;
      }
      if (Date.now() >= deadline) throw new Error(`grounded ${kind} effect missing remotely`);
      await wait(100);
    }
  }
  const latency = await Promise.all([sampleRoomFeedback(a.ws, ++seq), sampleRoomFeedback(b.ws, 2)]);
  console.log('Live private 1v1 room echo and executed input (one sample per seat):', JSON.stringify(latency));
  const expectedReceipts = a.snaps.flatMap(s => s.events)
    .filter((e): e is ImmediateDamage => (e.t === 'hit' || e.t === 'kill') && e.eventId !== undefined &&
      e.eventTick !== undefined && e.eventTick % SNAPSHOT_EVERY !== 0);
  const earlyIds = new Set(a.early.map(e => e.eventId));
  if (b.early.length || earlyIds.size !== a.early.length || expectedReceipts.some(e => !earlyIds.has(e.eventId))) {
    throw new Error('early damage stream did not match the negotiated seats and snapshot receipts');
  }
  console.log(`Early damage negotiation passed; matched ${expectedReceipts.length} between-snapshot receipts.`);
  a.ws.close(); b.ws.close(); await wait(250);
  await refused(choice, RULES_VERSION, { room: code, roomIntent: 'join' }, ROOM_NOT_OPEN);
  // Quick match: two players asking for the same game meet in one room.
  const qa = await join('A', 'QuickA', choice, RULES_VERSION, 'frag', { layout: '2v2', map: 'frostcourt' }), qb = await join('auto', 'QuickB', choice, RULES_VERSION, 'frag', { layout: '2v2', map: 'frostcourt' });
  await wait(500);
  if (!qa.snaps.at(-1)?.players.some((p) => p.id === qb.id)) throw new Error('quick match: clients are not in the same room');
  qa.ws.close(); qb.ws.close(); await wait(250);
  await refused(['lumen', 'corona', 'blade'], RULES_VERSION, { room: 'ABCD0' });
  await refused(['lumen', 'lumen', 'blade']);
  await refused(['lumen', 'corona', 'admin'] as unknown as Loadout);
  await refused(['lumen', 'corona', 'blade'], 2);
  await refused(['lumen', 'corona', 'blade'], RULES_VERSION - 1);
  console.log(`OK: v${RULES_VERSION} private room (map from its first player), quick match, finish indices, two-client slot/loadout/crouch/movement, scheduled melee, grounded frag and smoke, forged/duplicate/old-version/bad-code rejection`);
} finally { for (const ws of sockets) if (ws.readyState < WebSocket.CLOSING) ws.close(); }
