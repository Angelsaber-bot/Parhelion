import { describe, expect, it, vi } from 'vitest';
import { MAX_SIGNAL_BYTES, PEER_GAME_BYTES, PEER_SIGNAL_VERSION } from '../shared/peerInvite.ts';
import worker from '../worker/index.ts';
import { PeerSignaling } from '../worker/peerSignaling.ts';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }));

function makeRoom() {
  const room = new PeerSignaling();
  const sent = [];
  const add = (id, supportsRelay = true) => room.add(id, id === 'host', 4,
    raw => sent.push({ to: id, ...JSON.parse(raw) }), () => {}, supportsRelay);
  const relay = (from, to, kind, data, now) => room.relay(from, JSON.stringify({ to, kind, data }), now);
  add('host');
  add('guest');
  sent.length = 0;
  return { room, sent, add, relay };
}

describe('private-room WebSocket fallback', () => {
  it('admits waiting guests in order within the host layout, clearing canceled and rejected seats', () => {
    vi.useFakeTimers();
    try {
      const room = new PeerSignaling(), sent = [], closed = [];
      const add = (id, host = false) => room.add(id, host, 2,
        raw => sent.push({ to: id, ...JSON.parse(raw) }), () => closed.push(id), true);
      add('cancel'); add('first'); add('second');
      expect(() => add('overflow')).toThrow('room full');
      room.remove('cancel');
      expect(vi.getTimerCount()).toBe(2);
      add('third');
      expect(sent.map(msg => msg.kind)).toEqual(Array(4).fill('waiting'));
      expect(room.relay('first', JSON.stringify({ kind:'game', to:'second', data:'unseated' }))).toBe(false);
      add('host', true);
      expect(sent.slice(4)).toEqual([
        { kind:'ready', to:'host', id:'host', host:'host' },
        { kind:'ready', to:'first', id:'first', host:'host' },
        { kind:'guest', to:'host', id:'first' },
        { kind:'error', to:'second', message:'room full' },
        { kind:'error', to:'third', message:'room full' },
      ]);
      expect(closed).toEqual(['second','third']);
      expect(vi.getTimerCount()).toBe(0);
      expect(room.relay('first', JSON.stringify({ kind:'use-relay', to:'host' }))).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it('expires an unattended invitation without keeping a guest or its timer', () => {
    vi.useFakeTimers();
    try {
      const room = new PeerSignaling(), sent = [], close = vi.fn();
      const add = (id, host) => room.add(id, host, 2, raw => sent.push(JSON.parse(raw)), close, true);
      add('early', false);
      vi.advanceTimersByTime(89_999);
      expect(close).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(close).toHaveBeenCalledOnce();
      expect(sent.at(-1)).toMatchObject({kind:'error', message:expect.stringContaining('host')});
      add('host', true); add('late', false);
      expect(sent.at(-1)).toEqual({ kind:'guest', id:'late' });
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it.each([['host', 'guest'], ['guest', 'host']])('switches from either end (%s → %s) and notifies the host first', (from, to) => {
    const { relay, sent } = makeRoom();
    expect(relay('guest', 'host', 'game', 'premature')).toBe(false);
    expect(relay(from, to, 'use-relay')).toBe(true);
    expect(relay(to, from, 'use-relay')).toBe(true);
    expect(sent).toEqual([
      { kind: 'use-relay', to: 'host', from: 'guest' },
      { kind: 'use-relay', to: 'guest', from: 'host' },
    ]);
    const join = JSON.stringify({ t: 'join', d: { name: '玩家' } });
    expect(relay('guest', 'host', 'game', join)).toBe(true);
    expect(relay('host', 'guest', 'game', '{"t":"welcome"}')).toBe(true);
    expect(sent.slice(2)).toEqual([
      { kind: 'game', to: 'host', from: 'guest', data: join },
      { kind: 'game', to: 'guest', from: 'host', data: '{"t":"welcome"}' },
    ]);
    expect(relay('host', 'guest', 'candidate', { candidate: 'late' })).toBe(false);
  });

  it('isolates guests, direct-only clients and reconnects', () => {
    const { room, relay, add, sent } = makeRoom();
    add('other'); add('legacy', false);
    expect(sent.at(-1)).toEqual({ kind: 'guest', to: 'host', id: 'legacy', directOnly: true });
    sent.length = 0;
    expect(relay('guest', 'host', 'use-relay')).toBe(true);
    for (const [from, to] of [['host','legacy'], ['legacy','host'], ['guest','other'], ['other','guest'], ['guest','guest']]) {
      expect(relay(from, to, 'use-relay')).toBe(false);
      expect(relay(from, to, 'game', 'x')).toBe(false);
    }
    expect(relay('host', 'other', 'game', 'x')).toBe(false);
    expect(relay('host', 'legacy', 'description', { type: 'offer', sdp: 'offer' })).toBe(true);
    expect(sent.filter(msg => msg.to === 'other')).toHaveLength(0);
    room.remove('guest'); add('guest');
    expect(relay('guest', 'host', 'game', 'old link')).toBe(false);
    expect(relay('guest', 'host', 'use-relay')).toBe(true);
    expect(relay('guest', 'host', 'game', 'new link')).toBe(true);
    room.remove('host');
    add('host', false); add('guest');
    expect(sent.at(-2)).toEqual({ kind: 'ready', to: 'guest', id: 'guest', host: 'host', directOnly: true });
    expect(relay('guest', 'host', 'use-relay')).toBe(false);
  });

  it('enforces byte limits on encoded data and bounded per-second bandwidth without dropping a seat', () => {
    const { relay } = makeRoom();
    const now = Date.now();
    expect(relay('host', 'guest', 'description', { type:'offer', sdp:'a'.repeat(MAX_SIGNAL_BYTES) }, now)).toBe(false);
    expect(relay('guest', 'host', 'use-relay', undefined, now)).toBe(true);
    expect(relay('guest', 'host', 'game', {}, now)).toBe(false);
    expect(relay('guest', 'host', 'game', '界'.repeat(Math.ceil(PEER_GAME_BYTES / 3)), now)).toBe(false);
    const packet = '"'.repeat(PEER_GAME_BYTES);
    expect(relay('guest', 'host', 'game', packet, now)).toBe(true);
    expect(relay('guest', 'host', 'game', packet + 'x', now)).toBe(false);
    let count = 1;
    while (count < 100 && relay('guest', 'host', 'game', packet, now)) count++;
    expect(count).toBe(32);
    expect(relay('guest', 'host', 'game', 'resumed', now + 1000)).toBe(true);
  });

  it('allows full 2v2 traffic while limiting signaling and bounding tiny game frames', () => {
    const { relay, add } = makeRoom();
    const guests = ['guest','two','three'];
    add('two'); add('three');
    const now = Date.now();
    for (const guest of guests) expect(relay(guest, 'host', 'use-relay', undefined, now)).toBe(true);
    for (let tick = 0; tick < 60; tick++) {
      for (const guest of guests) {
        expect(relay('host', guest, 'game', 'feedback', now)).toBe(true);
        expect(relay('host', guest, 'game', 'damage', now)).toBe(true);
        if (tick % 3 === 0) expect(relay('host', guest, 'game', 'snapshot', now)).toBe(true);
        expect(relay(guest, 'host', 'game', 'input', now)).toBe(true);
      }
    }
    for (let index = 0; index < 80; index++) expect(relay('host', 'guest', 'use-relay', undefined, now)).toBe(true);
    expect(relay('host', 'guest', 'use-relay', undefined, now)).toBe(false);
    expect(relay('host', 'three', 'game', 'pong', now)).toBe(true);
    for (let index = 0; index < 1000; index++) relay('guest', 'host', 'game', 'input', now);
    expect(relay('guest', 'host', 'game', 'input', now)).toBe(false);
    expect(relay('other', 'host', 'game', 'fake', now)).toBe(false);
    expect(relay('two', 'host', 'game', 'unaffected', now)).toBe(true);
    expect(relay('guest', 'host', 'game', 'input', now + 1000)).toBe(true);
  });

  it('routes current and existing direct invites to the same room and rejects unknown versions', async () => {
    const invite = 'abc12345'.repeat(4);
    const routed = [];
    const env = { WORLD: { idFromName: name => name, get: name => ({ fetch: () => {
      routed.push(name);
      return new Response();
    } }) } };
    const route = version => worker.fetch(new Request(
      'https://example.invalid/arena/p2p?seat=host&invite=' + invite + '&v=' + version,
      { headers: { Upgrade: 'websocket' } }), env);
    expect((await route('1')).status).toBe(200);
    expect((await route('2')).status).toBe(200);
    expect((await route(PEER_SIGNAL_VERSION)).status).toBe(200);
    expect((await route('99')).status).toBe(400);
    expect(routed).toEqual(Array(3).fill('arena-p2p:' + invite));
  });
});
