import { PUBLIC_SERVER } from './protocol.ts';

export const PEER_SIGNAL_PATH = '/arena/p2p';
export const PEER_SIGNAL_VERSION = '2';
export const MAX_SIGNAL_BYTES = 24_000;
export const PEER_GAME_BYTES = 64 * 1024;
export const ARENA_PUBLIC_ORIGIN = 'https://parheliongame.xyz';

export function arenaShareOrigin(page?: URL): string {
  if (page?.protocol === 'https:' && page.hostname.endsWith('.parhelion-game.pages.dev')) return page.origin;
  return ARENA_PUBLIC_ORIGIN;
}

export function validPeerInvite(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
}

export function createPeerInvite(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function peerInviteUrl(invite: string, page: URL, map?: string): string {
  const url = new URL('/arena/', arenaShareOrigin(page));
  if (map) url.searchParams.set('map', map);
  url.hash = new URLSearchParams({ peer: invite }).toString();
  return url.href;
}

export function peerSignalUrl(invite: string, host: boolean, capacity?: number): URL {
  const url = new URL(PEER_SIGNAL_PATH, PUBLIC_SERVER);
  url.search = new URLSearchParams({ v: PEER_SIGNAL_VERSION, invite, seat: host ? 'host' : 'guest' }).toString();
  if (host && capacity) url.searchParams.set('capacity', String(capacity));
  return url;
}
