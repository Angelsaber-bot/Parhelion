import { describe, expect, it } from 'vitest';
import { RoomCore } from '../shared/room.ts';
import { CONTENT_MANIFEST } from '../shared/manifest.ts';
import { RULES_VERSION } from '../shared/protocol.ts';
import { DEFAULT_LOADOUT, WEAPONS } from '../shared/content.ts';

const opts = (char = 2) => ({ char, lobby: true, team: 'auto' as const, rulesVersion: RULES_VERSION, contentManifest: CONTENT_MANIFEST });
const snapshot = (room: RoomCore) => { let snap = room.step(); while (!snap) snap = room.step(); return snap; };
describe('private room preparation', () => {
  it('holds the match until all humans ready and only the host starts; snapshots keep advancing', () => {
    const room = new RoomCore({ layout: '1v1', lobby: true });
    expect(room.join('host', opts()).roomLobby).toBe(true);
    room.join('guest', opts(3));
    expect(snapshot(room).roomLobby?.hostId).toBe('host');
    const tick = snapshot(room).tick;
    expect(snapshot(room).tick).toBeGreaterThan(tick);
    expect(room.match.phase).toBe('waiting');
    room.rematch(); expect(snapshot(room).roomLobby).toBeDefined();
    expect(room.roomAction('host', { kind: 'start' }).ok).toBe(false);
    room.roomAction('host', { kind: 'ready', ready: true });
    room.roomAction('guest', { kind: 'ready', ready: true });
    expect(room.roomAction('guest', { kind: 'start' }).ok).toBe(false);
    expect(room.roomAction('host', { kind: 'start' }).ok).toBe(true);
    expect(snapshot(room).roomLobby).toBeUndefined();
    expect(room.match.phase).toBe('countdown');
    expect(room.roomAction('host', { kind: 'ready', ready: false }).ok).toBe(false);
  });
  it('validates own loadout edits, resets readiness, and retains the room map', () => {
    const room = new RoomCore({ layout: '2v2', map: 'sakura', lobby: true });
    room.join('host', opts()); room.join('guest', opts(3));
    room.roomAction('host', { kind: 'ready', ready: true });
    const choice = { kind: 'loadout', char: 4, loadout: [...DEFAULT_LOADOUT], skins: WEAPONS.map(() => 1), utility: 'smoke' };
    expect(room.roomAction('outsider', choice).ok).toBe(false);
    expect(room.roomAction('host', { ...choice, loadout: ['blade', 'blade', 'blade'] }).ok).toBe(false);
    expect(room.roomAction('host', { ...choice, skins: [-1] }).ok).toBe(false);
    expect(room.roomAction('host', choice).ok).toBe(true);
    const snap = snapshot(room), self = snap.players.find(p => p.id === 'host')!;
    expect(self.char).toBe(4); expect(self.utility).toBe('smoke'); expect(self.skins).toEqual(choice.skins);
    expect(snap.roomLobby?.ready).not.toContain('host'); expect(room.mapId).toBe('sakura');
  });
  it('moves into available larger-room slots, rejects occupied/invalid slots, and transfers host authority', () => {
    const room = new RoomCore({ layout: '2v2', lobby: true });
    room.join('host', opts()); room.join('guest', opts(3)); room.join('third', opts(4));
    const snap = snapshot(room), positions = snap.roomLobby!.slots;
    const empty = [0, 1, 2, 3].find(n => !Object.values(positions).includes(n))!;
    room.roomAction('third', { kind: 'ready', ready: true });
    expect(room.roomAction('third', { kind: 'slot', slot: positions.host }).ok).toBe(false);
    expect(room.roomAction('third', { kind: 'slot', slot: empty }).ok).toBe(true);
    expect(snapshot(room).roomLobby?.slots.third).toBe(empty);
    expect(snapshot(room).roomLobby?.ready).not.toContain('third');
    expect(room.roomAction('third', { kind: 'slot', slot: -1 }).ok).toBe(false);
    room.leave('host'); expect(snapshot(room).roomLobby?.hostId).toBe('guest');
    expect(room.roomAction('host', { kind: 'start' }).ok).toBe(false);
  });
  it('keeps legacy and quick matches automatic', () => {
    const room = new RoomCore({ layout: '1v1' });
    expect(room.join('host', opts()).roomLobby).toBeUndefined(); room.join('guest', opts(3));
    expect(snapshot(room).roomLobby).toBeUndefined(); expect(room.match.phase).toBe('countdown');
  });
});
