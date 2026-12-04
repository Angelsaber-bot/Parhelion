import { describe, expect, it } from 'vitest';
import { createPeerInvite, peerInviteUrl, validPeerInvite } from '../shared/peerInvite.ts';
import { PeerSignaling } from '../worker/peerSignaling.ts';

describe('private Arena signaling', () => {
  it('keeps a random invitation in the URL fragment and points LAN invites at the public game', () => {
    const invite = createPeerInvite();
    expect(validPeerInvite(invite)).toBe(true);
    for (const origin of ['https://parheliongame.xyz', 'https://parhelion-game.pages.dev', 'http://localhost:4173']) {
      const link = new URL(peerInviteUrl(invite, new URL('/arena/?other=123', origin)));
      expect(link.href).toBe('https://parheliongame.xyz/arena/#peer=' + invite);
    }
    const warmup = new URL(peerInviteUrl(invite, new URL('https://parheliongame.xyz'), 'sakura'));
    expect(warmup.search).toBe('?map=sakura');
    expect(warmup.hash).toBe('#peer=' + invite);
  });

  it('requires a host and forwards only roles, SDP and ICE between the host and a chosen guest', () => {
    const relay = new PeerSignaling();
    const hosts: unknown[] = [], guests: unknown[] = [], other: unknown[] = [];
    const add = (id: string, host: boolean, packets: unknown[], close = () => {}) =>
      relay.add(id, host, 3, value => packets.push(JSON.parse(value)), close);
    expect(() => add('guest', false, guests)).toThrow('host is not available');
    add('host', true, hosts);
    add('guest', false, guests);
    add('other', false, other);
    expect(() => add('overflow', false, [])).toThrow('room full');
    expect(() => add('pretender', true, [])).toThrow('host already connected');
    expect(hosts).toContainEqual({ kind: 'guest', id: 'guest' });
    const offer = { type: 'offer', sdp: 'test SDP' };
    expect(relay.relay('host', JSON.stringify({ kind: 'description', to: 'guest', data: offer }))).toBe(true);
    expect(guests.at(-1)).toEqual({ kind: 'description', from: 'host', data: offer });
    expect(relay.relay('guest', JSON.stringify({ kind: 'description', to: 'host', data: offer }))).toBe(false);
    expect(relay.relay('guest', JSON.stringify({ kind: 'candidate', to: 'other', data: { candidate: 'candidate:test' } }))).toBe(false);
    expect(relay.relay('guest', JSON.stringify({ kind: 'candidate', to: 'host', data: { candidate: 'candidate:test' } }))).toBe(true);
    expect(hosts.at(-1)).toEqual({ kind: 'candidate', from: 'guest', data: { candidate: 'candidate:test' } });
    expect(relay.relay('host', JSON.stringify({ kind: 'input', to: 'guest', data: [] }))).toBe(false);
    expect(relay.relay('host', 'a'.repeat(25_000))).toBe(false);
    expect(other).toHaveLength(1);
  });

  it('allows guests to reconnect and ends the room when the host leaves', () => {
    const relay = new PeerSignaling();
    const closing = new Set<string>();
    const add = (id: string, host: boolean) => relay.add(id, host, 2, () => {}, () => closing.add(id));
    add('host', true); add('guest', false);
    relay.remove('guest');
    add('other', false);
    relay.remove('host');
    expect(closing).toEqual(new Set(['other']));
    expect(() => add('guest', false)).toThrow('host is not available');
  });
});
