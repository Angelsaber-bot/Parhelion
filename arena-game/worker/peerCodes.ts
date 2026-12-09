export const PEER_ROOM_LIFETIME_MS = 2 * 60 * 60 * 1000;
export const INACTIVE_PEER_CODE = '房间码无效或房间已关闭，请向房主确认。 / This room code is inactive. Check it with your host.';

export function randomCode(): string {
  const [value] = crypto.getRandomValues(new Uint32Array(1));
  return String(value % 1_000_000).padStart(6, '0');
}

/** A lease belongs to one open host socket, even if its long invitation is reused for the next match. */
export class PeerCodeDirectory {
  constructor(private readonly sql: SqlStorage) {
    sql.exec('CREATE TABLE IF NOT EXISTS peer_codes (code TEXT PRIMARY KEY, invite TEXT NOT NULL, host TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL)');
    sql.exec('CREATE INDEX IF NOT EXISTS peer_codes_expiry ON peer_codes(expires)');
  }

  reserve(invite: string, host: string, now = Date.now(), nextCode: () => string | null = randomCode): string {
    this.sql.exec('DELETE FROM peer_codes WHERE expires <= ?', now);
    const previous = this.sql.exec<{ code: string }>('SELECT code FROM peer_codes WHERE invite = ? AND host = ?',
      invite,
      host).toArray()[0];
    if (previous) return previous.code;
    for (let attempt = 0; attempt < 16; attempt++) {
      const code = nextCode();
      if (!code) continue;
      const inserted = this.sql.exec('INSERT OR IGNORE INTO peer_codes (code, invite, host, expires) VALUES (?, ?, ?, ?) RETURNING code',
        code,
        invite,
        host,
        now + PEER_ROOM_LIFETIME_MS);
      if (inserted.toArray().length) return code;
    }
    throw new Error('Could not reserve a room code. Please try opening the room again.');
  }

  resolve(code: string, now = Date.now()) {
    return this.sql.exec<{
      invite: string;
      host: string
    }>('SELECT invite, host FROM peer_codes WHERE code = ? AND expires > ?',
      code,
      now).toArray()[0] ??
      null;
  }
}
