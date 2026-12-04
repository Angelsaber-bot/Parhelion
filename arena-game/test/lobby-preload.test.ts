import { describe, expect, it, vi } from 'vitest';
import { LobbyPreload } from '../src/rendering/lobbyPreload.ts';

function gate() {
  let open!: () => void;
  const ready = new Promise<void>(resolve => { open = resolve; });
  return { ready, open };
}

describe('Arena lobby asset preparation', () => {
  it('starts map and roster in the lobby and shares in-flight and completed work with Start', async () => {
    const roster = gate(), map = gate(), gpu = gate();
    const heroes = vi.fn(() => roster.ready), loadMap = vi.fn(() => map.ready), equipment = vi.fn(() => gpu.ready);
    const preload = new LobbyPreload(heroes, () => {});
    const lobby = preload.prepare('arena', loadMap, equipment);
    expect(loadMap).toHaveBeenCalledOnce();
    expect(heroes).toHaveBeenCalledOnce();
    expect(preload.prepare('arena', loadMap, equipment)).toBe(lobby);
    map.open();
    await map.ready;
    expect(preload.stage).toBe('heroes');
    roster.open();
    await vi.waitFor(() => expect(preload.compiling).toBe(true));
    gpu.open();
    await lobby;
    expect(preload.stage).toBe('ready');
    expect(preload.prepare('arena', loadMap, equipment)).toBe(lobby);
    expect(equipment).toHaveBeenCalledOnce();
  });

  it('finishes active GPU work before the newest selection and skips intervening choices', async () => {
    const firstGpu = gate(), firstEntered = gate(), current = vi.fn(async () => {});
    const load = vi.fn(async () => {}), obsolete = vi.fn(async () => {});
    const heroes = vi.fn(async () => {});
    const preload = new LobbyPreload(heroes, () => {});
    const first = preload.prepare('arena', load, () => { firstEntered.open(); return firstGpu.ready; });
    await firstEntered.ready;
    const skipped = preload.prepare('old-finish', load, obsolete);
    const range = preload.prepare('range', load, current);
    await Promise.resolve();
    expect(current).not.toHaveBeenCalled();
    firstGpu.open();
    await Promise.all([first, skipped, range]);
    expect(obsolete).not.toHaveBeenCalled();
    expect(current).toHaveBeenCalledOnce();
    expect(heroes).toHaveBeenCalledOnce();
    expect(preload.stage).toBe('ready');
  });

  it('retries failed assets and renders the selected map again after a private match changed it', async () => {
    const heroes = vi.fn<() => Promise<void>>().mockRejectedValueOnce(Error('offline')).mockResolvedValue(undefined);
    const map = vi.fn(async () => {}), gear = vi.fn(async () => {});
    const preload = new LobbyPreload(heroes, () => {});
    await expect(preload.prepare('arena', map, gear)).rejects.toThrow('offline');
    expect(preload.stage).toBe('failed');
    await preload.prepare('arena', map, gear);
    preload.invalidate();
    await preload.prepare('arena', map, gear);
    expect(heroes).toHaveBeenCalledTimes(2);
    expect(map).toHaveBeenCalledTimes(3);
    expect(gear).toHaveBeenCalledTimes(2);
    expect(preload.stage).toBe('ready');
  });
});
