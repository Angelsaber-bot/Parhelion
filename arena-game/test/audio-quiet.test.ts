import {afterEach,expect,it,vi} from 'vitest';
import { PerspectiveCamera } from 'three';
import type { NetEvent } from '../shared/match.ts';

afterEach(()=>{vi.unstubAllGlobals();vi.resetModules();});
it.each(['?test','?low&test','?mute'])('%s never creates an audio device for any game sound',async(search)=>{
 vi.resetModules();vi.stubGlobal('location',{search});let attempts=0;
 vi.stubGlobal('AudioContext',class{constructor(){attempts++;throw Error('no real audio during tests');}});
 const {sfx}=await import('../src/rendering/audio.ts');
 sfx.unlock();for(let weapon=0;weapon<8;weapon++){sfx.shot(weapon);sfx.melee(weapon,true);sfx.melee(weapon,false);sfx.meleeHit(weapon);}
 sfx.impact(2);sfx.hit(true);sfx.hit(false);sfx.kill();sfx.hurt();sfx.dash();sfx.shield();sfx.shieldBreak();sfx.reload('seat',0);sfx.empty();
 expect(attempts).toBe(0);
});
it('ordinary play retains its audio initialization path',async()=>{
 vi.resetModules();vi.stubGlobal('location',{search:'?low'});let attempts=0;
 vi.stubGlobal('AudioContext',class{constructor(){attempts++;throw Error('no real audio during tests');}});
 const {sfx}=await import('../src/rendering/audio.ts');sfx.unlock();expect(attempts).toBe(1);
});

it('reuses the prepared noise across a firefight and schedules independently varied layers', async () => {
  vi.stubGlobal('location', { search: '' });
  const buffers: { duration: number; getChannelData: (channel: number) => Float32Array }[] = [];
  const starts: { buffer: unknown; time: number; offset: number; duration: number }[] = [];
  const envelopes: { curve: Float32Array; time: number; duration: number }[] = [];
  const panners: { value: number }[] = [];
  const param = () => ({
    value: 0,
    setValueAtTime() {},
    exponentialRampToValueAtTime() {},
    setValueCurveAtTime(curve: Float32Array, time: number, duration: number) {
      envelopes.push({ curve, time, duration });
    },
  });
  class Node {
    connect(target: Node) { return target; }
  }
  class AudioDevice {
    readonly currentTime = 10;
    readonly sampleRate = 8000;
    readonly destination = new Node();
    createDynamicsCompressor() {
      return Object.assign(new Node(), { threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() });
    }
    createGain() { return Object.assign(new Node(), { gain: param() }); }
    createBiquadFilter() { return Object.assign(new Node(), { frequency: param(), Q: param() }); }
    createStereoPanner() {
      const pan = param();
      panners.push(pan);
      return Object.assign(new Node(), { pan });
    }
    createConvolver() { return new Node(); }
    createOscillator() {
      return Object.assign(new Node(), { frequency: param(), start() {}, stop() {} });
    }
    createBuffer(channels: number, frames: number, sampleRate: number) {
      const data = Array.from({ length: channels }, () => new Float32Array(frames));
      const buffer = { duration: frames / sampleRate, getChannelData: (c: number) => data[c] };
      buffers.push(buffer);
      return buffer;
    }
    createBufferSource() {
      return new class extends Node {
        buffer: unknown;
        start(time: number, offset: number, duration: number) {
          starts.push({ buffer: this.buffer, time, offset, duration });
        }
      }();
    }
  }
  vi.stubGlobal('AudioContext', AudioDevice);
  const { sfx, remoteShotMix } = await import('../src/rendering/audio.ts');
  sfx.unlock();
  const prepared = [...buffers];
  for (let round = 0; round < 20; round++) {
    for (let weapon = 0; weapon < 5; weapon++) sfx.shot(weapon);
    sfx.footstep('wood');
    sfx.hit(false);
    sfx.blast();
    sfx.smoke();
  }
  expect(buffers.length).toBe(prepared.length);
  expect(starts.length).toBeGreaterThan(200);
  const noise = starts[0].buffer as (typeof buffers)[number];
  expect(prepared).toContain(noise);
  expect(new Set(starts.map(s => s.buffer)).size).toBe(1);
  expect(new Set(starts.map(s => s.offset)).size).toBeGreaterThan(20);
  expect(starts.some(s => s.time === 10.43)).toBe(true); // delayed shotgun pump
  expect(starts.every(s => s.offset >= 0 && s.offset + s.duration <= noise.duration)).toBe(true);
  expect(envelopes.length).toBe(starts.length);
  for (let i = 0; i < starts.length; i++) {
    expect(envelopes[i].time).toBe(starts[i].time);
    expect(envelopes[i].duration).toBe(starts[i].duration);
  }
  expect(envelopes[0].curve[0]).toBe(1);
  expect(envelopes[0].curve.at(-1)).toBe(0);
  expect(panners).toHaveLength(0);
  const remote = remoteShotMix([-8, 0, 0], new PerspectiveCamera());
  sfx.shot(0, remote);
  expect(panners.map(p => p.value)).toEqual([remote.pan]);
  const beforeReload = starts.length;
  sfx.reload('release', 0);
  sfx.reload('seat', 0, remote);
  sfx.reload('action', 1, remote);
  sfx.reload('action', 4, { ...remote, distance: 18 });
  expect(starts.slice(beforeReload).map(s => s.time)).toEqual([10, 10, 10]);
  expect(panners.map(p => p.value)).toEqual([remote.pan, remote.pan, remote.pan]);
});

it('positions a shot relative to the camera and fades continuously through 25 metres', async () => {
  const { remoteShotMix } = await import('../src/rendering/audio.ts');
  const camera = new PerspectiveCamera();
  camera.position.set(5, 2, 0);
  const right = remoteShotMix([15, 2, 0], camera);
  expect(right.pan).toBeGreaterThan(.8);
  expect(right.distance).toBeCloseTo(10);
  expect(remoteShotMix([5, 2, -10], camera).pan).toBeCloseTo(0);
  expect(remoteShotMix([5, 12, 0], camera).pan).toBeCloseTo(0);
  expect(remoteShotMix([5, 2, 0], camera)).toMatchObject({ distance: 0, pan: 0, gain: 1 });
  camera.rotation.y = Math.PI;
  expect(remoteShotMix([15, 2, 0], camera).pan).toBeCloseTo(-right.pan);
  const at = (distance: number) => remoteShotMix([5, 2, -distance], camera);
  expect(at(24.99).gain).toBeGreaterThan(at(25.01).gain);
  expect(at(24.99).gain - at(25.01).gain).toBeLessThan(.001);
  expect(at(60).gain).toBeLessThan(at(30).gain);
  expect(at(20).lowpass).toBeLessThan(at(5).lowpass);
});

it('plays a remote report at the original shot event when the visible shooter has moved', async () => {
  const { Game } = await import('../src/game.ts');
  const { sfx } = await import('../src/rendering/audio.ts');
  const sound = vi.spyOn(sfx, 'shot').mockImplementation(() => {});
  try {
    const game = Object.assign(Object.create(Game.prototype), {
      session: { id: 'me' }, me: { x: 0, y: 0, z: 0 }, names: new Map(),
      scene: { camera: new PerspectiveCamera(), muzzleOf: () => [-40, 0, 0] },
    }) as { onEvent(event: NetEvent): void };
    const event = { t: 'shot', id: 'rival', w: 0, from: [40, 0, 0], to: [] } satisfies NetEvent;
    game.onEvent(event);
    game.onEvent({ ...event, id: 'me' });
    expect(sound).toHaveBeenCalledTimes(1);
    expect(sound).toHaveBeenCalledWith(0, expect.objectContaining({ distance: 40, pan: .9 }));
  } finally { sound.mockRestore(); }
});
