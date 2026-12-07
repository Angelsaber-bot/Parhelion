import { PUBLIC_SERVER } from './protocol.ts';

export const PEER_SIGNAL_PATH = '/arena/p2p';
export const PEER_SIGNAL_VERSION = '3';
const DIRECT_INVITE_PREFIX = 'a3eac0de';
export const PEER_CODE_IN_USE = 'This room code is already in use. Please create a new invitation.';
export const MAX_SIGNAL_BYTES = 24_000;
export const PEER_GAME_BYTES = 64 * 1024;
export const ARENA_PUBLIC_ORIGIN = 'https://parheliongame.xyz';

export function arenaShareOrigin(page?: URL): string {
  if (page?.protocol === 'https:' && page.hostname.endsWith('.parhelion-game.pages.dev')) return page.origin;
  return ARENA_PUBLIC_ORIGIN;
}

export function normalizePeerCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^(?:[0-9]{6}|[0-9]{3}[ -][0-9]{3})$/.test(trimmed)) return null;
  return trimmed.replace(/[ -]/, '');
}

export function validPeerInvite(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[a-f0-9]{32}|[0-9]{6})$/.test(value);
}

// Keep the 32-hex format understood by earlier clients. The tag distinguishes
// new invitations from existing links without depending on the guest software.
export function directPeerInvite(invite: string): boolean {
  return invite.length === 32 && invite.startsWith(DIRECT_INVITE_PREFIX);
}

/** The full invitation still identifies its creator. Only the routing bucket is six digits.
 * Called after validation on the Worker. Both forms address one Durable Object directly. */
export function peerRoomCode(invite: string): string {
  return normalizePeerCode(invite) ?? String(parseInt(invite.slice(8, 16), 16) % 1_000_000).padStart(6, '0');
}

export function createPeerInvite(): string {
  return DIRECT_INVITE_PREFIX + Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function peerInviteUrl(invite: string, page: URL, map?: string): string {
  const code = normalizePeerCode(invite);
  const url = new URL(code ? '/' : '/arena/', arenaShareOrigin(page));
  if (map) url.searchParams.set('map', map);
  if (code) {
    url.hash = code;
    return url.href;
  }
  url.hash = new URLSearchParams({ peer: invite }).toString();
  return url.href;
}

export function peerSignalUrl(invite: string, host: boolean, capacity?: number): URL {
  const url = new URL(PEER_SIGNAL_PATH, PUBLIC_SERVER);
  url.search = new URLSearchParams({ v: PEER_SIGNAL_VERSION, invite, seat: host ? 'host' : 'guest' }).toString();
  if (host) {
    url.searchParams.set('short', '1');
    if (capacity) url.searchParams.set('capacity', String(capacity));
  }
  return url;
}
