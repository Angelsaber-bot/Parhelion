import { describe, expect, it } from 'vitest';
import { ARENA_MAP } from '../shared/maps/arenaMap.ts';
import { GUN_IDS, WEAPONS, weaponIndex } from '../shared/content.ts';
import { applyInput, BTN, newPlayer, type Input } from '../shared/sim.ts';
import { reloadBeats } from '../src/weapons/reloadMotion.ts';
import { ReloadAudioTimeline, type ReloadCue } from '../src/weapons/reloadTimeline.ts';

const input = (seq: number, buttons = 0, weapon = 0): Input =>
  ({ seq, buttons, weapon, view: 0, yaw: 0, pitch: 0, mx: 0, mz: 0 });

describe.each(GUN_IDS)('%s reload mechanics', id => {
  it.each([true, false])('matches the shared reload animation markers once (empty: %s)', empty => {
    const wi = weaponIndex(id), gun = WEAPONS[wi], beats = reloadBeats(wi);
    const player = newPlayer('self', 'A', 0, [id, id === 'lumen' ? 'halo' : 'lumen', 'blade']);
    player.alive = true; player.ammo[wi] = empty ? 0 : gun.mag - 1;
    const sounds = new ReloadAudioTimeline(), heard: [ReloadCue, number][] = [];
    for (let tick = 0; tick <= gun.reload; tick++) {
      applyInput(ARENA_MAP, player, input(tick + 1, tick === 0 ? BTN.RELOAD : 0));
      const cue = sounds.sample(player);
      if (cue) heard.push([cue, tick]);
      expect(sounds.sample(player)).toBeUndefined();
    }
    const expected: [ReloadCue, number][] = [['release', Math.ceil(beats.release * gun.reload)], ['seat', Math.ceil(beats.seat * gun.reload)]];
    if (empty || id === 'corona') expected.push(['action', Math.ceil(beats.action * gun.reload)]);
    expect(heard).toEqual(expected);
    expect(player.ammo[wi]).toBe(gun.mag);
  });
});

it('drops cancelled and stale markers, and a rewound prediction cannot replay a seated magazine', () => {
  const timeline = new ReloadAudioTimeline(), p = newPlayer('guest', 'B', 0);
  const gun = WEAPONS[0], beats = reloadBeats(0), at = (fraction: number) => gun.reload - Math.ceil(gun.reload * fraction);
  Object.assign(p, { alive: true, reload: at(beats.seat) }); p.ammo[0] = 0;
  expect(timeline.sample(p)).toBe('seat');
  p.reload += 6;
  expect(timeline.sample(p)).toBeUndefined();
  p.reload -= 6;
  expect(timeline.sample(p)).toBeUndefined();
  // Switch / die before the action. Returning to the same gun presents no old mechanics.
  p.weapon = weaponIndex('blade'); p.reload = 0; expect(timeline.sample(p)).toBeUndefined();
  p.weapon = 0; expect(timeline.sample(p)).toBeUndefined();
  p.lifeId++; p.alive = false; p.reload = at(beats.action); expect(timeline.sample(p)).toBeUndefined();
  p.alive = true; p.reload = 1;
  expect(timeline.sample(p)).toBeUndefined();
  timeline.reset();
  expect(timeline.sample(p)).toBeUndefined();
});

it('tracks each remote independently across 20 Hz snapshots and a cancelled teammate reload', () => {
  const timeline = new ReloadAudioTimeline();
  const advance = (id: string) => {
    const p = newPlayer(id, 'A', 0);
    p.alive = true; p.ammo[0] = 0;
    return p;
  };
  const local = advance('local'), remote = advance('remote'), cancelled = advance('cancelled');
  const gun = WEAPONS[0], cues = new Map([local, remote, cancelled].map(p => [p.id, [] as ReloadCue[]]));
  for (let tick = 0; tick < gun.reload; tick++) {
    for (const player of [local, remote, cancelled]) {
      player.reload = gun.reload - tick;
      if (player === cancelled && tick > gun.reload / 2) player.alive = false;
      if (player !== local && tick % 3 !== 0) continue;
      const cue = timeline.sample(player);
      if (cue) cues.get(player.id)!.push(cue);
    }
  }
  expect(cues.get(local.id)).toEqual(['release', 'seat', 'action']);
  expect(cues.get(remote.id)).toEqual(cues.get(local.id));
  expect(cues.get(cancelled.id)).toEqual(['release']);
});
