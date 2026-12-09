import { Vector3, type Camera } from 'three';
import type { Vec3 } from '../../shared/physics/map.ts';
import type { ReloadCue } from '../weapons/reloadTimeline.ts';

// Synthesized sound set (no audio assets yet). Shots are layered the way mature shooters build
// them: a sharp transient, a filtered noise body, a low thump you feel, and a reverb tail; the
// shotgun adds a pump. Everything runs through one compressor so stacked shots stay punchy.
// Automated/browser verification is silent by default. A plain ?mute also
// allows quiet manual checks without changing normal play or saved settings.
const audioParams = typeof location === 'undefined' ? null : new URLSearchParams(location.search);
const quietRun = audioParams?.has('test') || audioParams?.has('mute');
let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let verb: ConvolverNode | null = null;
let noiseBed: AudioBuffer | null = null;
const noiseDecay = Float32Array.from({ length: 64 }, (_, i) => (1 - i / 63) ** 2.2);

function ac(): AudioContext | null {
  if (quietRun) return null;
  if (!ctx) {
    try { ctx = new AudioContext(); } catch { return null; }
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.knee.value = 10; comp.ratio.value = 5; comp.attack.value = 0.002; comp.release.value = 0.15;
    master = ctx.createGain();
    master.gain.value = 0.9;
    master.connect(comp).connect(ctx.destination);
    // Prepare the noise once when the lobby unlocks audio. Each effect plays a different slice.
    noiseBed = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const white = noiseBed.getChannelData(0);
    for (let i = 0; i < white.length; i++) white[i] = Math.random() * 2 - 1;
    // short open-air reverb: decaying stereo noise impulse
    verb = ctx.createConvolver();
    const len = Math.floor(ctx.sampleRate * 1.1);
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3;
    }
    verb.buffer = ir;
    const wet = ctx.createGain();
    wet.gain.value = 0.22;
    verb.connect(wet).connect(master);
  }
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

const listenerSpace = new Vector3();

/** Place a shot in the camera's coordinate system at the time we hear it. */
export function remoteShotMix(origin: Vec3, camera: Camera) {
  camera.worldToLocal(listenerSpace.set(...origin));
  const distance = listenerSpace.length();
  return {
    distance,
    pan: .9 * listenerSpace.x / Math.max(1, distance),
    gain: 1 / (1 + distance / 16),
    lowpass: Math.max(1400, 12000 - distance * 260),
  };
}

interface Opt { delay?: number; send?: number; lowpass?: number; target?: AudioNode }

function positionedLayers(a: AudioContext, remote: ReturnType<typeof remoteShotMix> | undefined, send: number): Opt {
  if (!remote) return { send };
  const filter = a.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = remote.lowpass;
  const panner = a.createStereoPanner();
  panner.pan.value = remote.pan;
  filter.connect(panner);
  out(a, panner, { send });
  return { target: filter };
}

function out(a: AudioContext, node: AudioNode, o: Opt) {
  let last = node;
  if (o.lowpass) {
    const lp = a.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = o.lowpass;
    last.connect(lp);
    last = lp;
  }
  last.connect(o.target ?? master!);
  if (o.send) {
    const s = a.createGain();
    s.gain.value = o.send;
    last.connect(s).connect(verb!);
  }
}

function noise(dur: number, freq: number, gain: number, q = 1, o: Opt = {}, type: BiquadFilterType = 'bandpass') {
  const a = ac();
  if (!a || !noiseBed) return;
  const start = a.currentTime + (o.delay ?? 0);
  const src = a.createBufferSource();
  src.buffer = noiseBed;
  const envelope = a.createGain();
  envelope.gain.setValueCurveAtTime(noiseDecay, start, dur);
  const f = a.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  const g = a.createGain();
  g.gain.value = gain;
  src.connect(envelope).connect(f).connect(g);
  out(a, g, o);
  const offset = Math.random() * (noiseBed.duration - dur);
  src.start(start, offset, dur);
}

function tone(freq: number, dur: number, gain: number, type: OscillatorType = 'sine', slide = 1, o: Opt = {}) {
  const a = ac();
  if (!a) return;
  const t0 = a.currentTime + (o.delay ?? 0);
  const osc = a.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  osc.frequency.exponentialRampToValueAtTime(Math.max(20, freq * slide), t0 + dur);
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain, t0 + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g);
  out(a, g, o);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

export const sfx = {
  ability(kind:string,action:string,dist=0) {
    const base:Record<string,number>={barrier:540,anchor:760,guard:420,curtain:160,decoy:920,barrage:110,prayer:660,lens:1040,edict:330};
    const v=Math.max(0,1-dist/26)*.09;if(!v)return;
    if(action==='blocked'){tone(1320,.07,v*1.6,'triangle',.7);tone(880,.12,v*1.2,'sine',.8);noise(.05,5200,v*1.4,.8);return;}
    const f=base[kind]??440;
    tone(action==='break'?f*.55:f,action==='accepted'?.18:.12,v,'sine',action==='cancel'?.55:1.2);
    if(action==='pulse'||action==='trigger')noise(.12,kind==='barrage'?180:1800,v*.7);
  },
  unlock: () => ac(),
  /** Local shots play in the centre. Remote layers share a single filter and stereo position. */
  shot(weapon: number, remote?: ReturnType<typeof remoteShotMix>) {
    const a = ac();
    if (!a) return;
    const v = remote?.gain ?? 1;
    const o = positionedLayers(a, remote, .5);
    if (weapon === 0) { // Lumen AR: tight crack + punchy body
      noise(0.018, 4200, 0.55 * v, 0.7, o);
      noise(0.09, 1300, 0.6 * v, 0.9, o);
      tone(140, 0.07, 0.5 * v, 'sine', 0.4, o);
    } else if (weapon === 1) { // Corona SG: big boom, chest thump, then the pump
      noise(0.03, 3000, 0.6 * v, 0.6, o);
      noise(0.28, 800, 1.0 * v, 0.5, o, 'lowpass');
      tone(95, 0.22, 0.9 * v, 'sine', 0.35, o);
      tone(55, 0.3, 0.5 * v, 'triangle', 0.6, o);
      if (!remote) {
        noise(0.04, 2200, 0.25, 3, { delay: 0.32 });
        noise(0.05, 1500, 0.3, 3, { delay: 0.43 });
      }
    } else if (weapon === 3) { // Firefly: lighter, rapid mechanical crack
      noise(0.014, 5400, 0.4 * v, 0.7, o); noise(0.055, 1800, 0.4 * v, 1, o);
      tone(190, 0.045, 0.3 * v, 'sine', 0.45, o);
    } else if (weapon === 4) { // Longnight: slow, heavy report with bolt return
      noise(0.025, 4800, 0.85 * v, 0.6, o); noise(0.3, 1100, 0.9 * v, 0.7, o);
      tone(80, 0.28, 0.95 * v, 'sine', 0.35, o);
      if (!remote) noise(0.05, 2000, 0.24, 3, { delay: 0.5 });
    } else { // Halo DMR: whip crack, metallic ring, heavy thump
      noise(0.03, 5200, 0.7 * v, 0.6, o);
      noise(0.16, 1600, 0.65 * v, 0.8, o);
      tone(540, 0.26, 0.16 * v, 'triangle', 0.5, o);
      tone(110, 0.16, 0.65 * v, 'sine', 0.4, o);
    }
  },
  melee(weapon: number, windup: boolean, dist = 0) {
    const gain = Math.max(.06, .35 * (1 - dist / 28));
    if (windup) { tone(weapon === 7 ? 170 : 320, .16, gain * .45, 'triangle', 1.25); }
    else { noise(weapon === 7 ? .22 : .12, weapon === 7 ? 700 : 2200, gain, .6); }
  },
  /** Melee contact: the swing sound alone reads as a miss, this is what a connected hit sounds like. */
  meleeHit(weapon: number) {
    if (weapon === 7) { // hammer: deep body blow, crunch, low boom tail
      tone(68, .32, .7, 'sine', .45); noise(.08, 900, .65, .8); noise(.3, 260, .55, .7, { send: .35 }, 'lowpass');
    } else if (weapon === 6) { // spear: sharp punch-through
      tone(150, .14, .5, 'sine', .5); noise(.05, 3200, .5, 1.2); tone(1250, .1, .1, 'triangle', .6);
    } else { // sword: bright cut with a short ring
      noise(.07, 4600, .55, 1); tone(110, .12, .45, 'sine', .5); tone(1700, .18, .12, 'triangle', .75, { send: .3 });
    }
  },
  impact(dist: number) { noise(0.05, 2400, Math.max(0.05, 0.22 - dist / 200), 2, { lowpass: 5000 }); },
  hit(head: boolean) {
    if (head) { tone(1900, 0.16, 0.22, 'sine'); tone(2850, 0.12, 0.1, 'sine'); noise(0.02, 6000, 0.2, 1); }
    else { tone(2300, 0.035, 0.16, 'square', 0.9); noise(0.015, 5000, 0.18, 1); }
  },
  kill(head = false) {
    tone(70, 0.25, 0.5, 'sine', 0.5);
    tone(880, 0.12, 0.2, 'triangle', 1.2, { send: 0.4 });
    tone(1320, 0.18, 0.2, 'triangle', 1.15, { delay: 0.08, send: 0.4 });
    if (head) tone(1980, 0.3, 0.16, 'sine', 1, { delay: 0.16, send: 0.6 });
  },
  hurt() { tone(160, 0.15, 0.25, 'sawtooth', 0.6); noise(0.06, 400, 0.3, 1); },
  footstep(surface:'stone'|'wood'|'metal',crouched=false) {
    const v=crouched?.025:.065;
    noise(.045,surface==='wood'?650:surface==='metal'?2800:1800,v,1.1);
    tone(surface==='wood'?140:surface==='metal'?620:95,.06,v*.6,'triangle',.7);
  },
  dash() { noise(0.2, 3000, 0.25, 0.4, { send: 0.3 }); },
  shield() { tone(420, 0.35, 0.18, 'sine', 2, { send: 0.5 }); },
  shieldBreak() { noise(0.3, 2500, 0.4, 2, { send: 0.6 }); tone(900, 0.25, 0.12, 'triangle', 0.3); },
  reload(cue: ReloadCue, weapon: number, remote?: ReturnType<typeof remoteShotMix>) {
    if (remote && remote.distance >= 18) return;
    const a = ac();
    if (!a) return;
    const gain = remote ? .5 * remote.gain * (1 - remote.distance / 18) ** 2 : 1;
    const pitch = [1, .72, 1.1, 1.25, .82][weapon] ?? 1;
    const output = positionedLayers(a, remote, .08);
    if (cue === 'release') {
      noise(.035, 2200 * pitch, .16 * gain, 2.8, output);
      tone(450 * pitch, .025, .04 * gain, 'triangle', .65, output);
    } else if (cue === 'seat') {
      noise(.052, 950 * pitch, .22 * gain, 1.6, output);
      tone(170 * pitch, .065, .09 * gain, 'sine', .5, output);
    } else {
      noise(weapon === 1 ? .11 : .065, 1700 * pitch, .19 * gain, 1.4, output);
      tone(660 * pitch, .035, .045 * gain, 'triangle', .7, output);
    }
  },
  empty() { tone(300, 0.04, 0.08, 'square'); },
  throw() { noise(0.12, 1600, 0.16, 0.8); tone(520, 0.06, 0.05, 'triangle', 1.6, { delay: 0.04 }); },
  bounce(dist = 0) { if (dist < 35) tone(1300 + Math.random() * 400, 0.05, Math.max(0.02, 0.12 - dist / 300), 'triangle', 0.7); },
  blast(dist = 0) { const k = Math.max(0.08, 1 - dist / 60); noise(0.9, 180, 0.9 * k, 0.7, { send: 0.5, lowpass: 2600 }, 'lowpass'); noise(0.25, 1200, 0.45 * k, 0.8); tone(70, 0.6, 0.5 * k, 'sine', 0.5); },
  smoke(dist = 0) { const k = Math.max(0.1, 1 - dist / 50); noise(1.2, 900, 0.35 * k, 0.5, { send: 0.3 }, 'lowpass'); tone(260, 0.1, 0.08 * k, 'square', 0.7); },
};
