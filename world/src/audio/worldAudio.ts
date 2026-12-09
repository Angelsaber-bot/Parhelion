import type { SkillEvent } from '../companions/contractSkills';
import type { DustSurface } from '../player/footDust';
/** Short, original synthesized World cues. No microphone, assets, music or audio timers.
 * Call unlock(nativeInputEvent) from a user gesture, and setActive(gameplayActive)
 * from the integration. A failed/blocked audio device must never interrupt gameplay.
 */
export const WORLD_AUDIO_KEY = 'parhelion-world-audio-v1';
export const WORLD_AUDIO_VOICES = 16;
const FOOT_SURFACES: Readonly<Record<DustSurface,
  {
    frequency: number;
    duration: number;
    gain: number;
    sole: number
  }>> = {
  earth: { frequency: 570, duration: .095, gain: .10, sole: 118 },
  snow: { frequency: 2150, duration: .13, gain: .070, sole: 0 },
  sand: { frequency: 1280, duration: .145, gain: .077, sole: 0 },
  ash: { frequency: 895, duration: .125, gain: .064, sole: 0 },
  stone: { frequency: 1680, duration: .046, gain: .098, sole: 215 },
  water: { frequency: 2700, duration: .18, gain: .090, sole: 365 },
};
interface Storage { getItem(key: string): string | null; setItem(key: string, value: string): void }
export interface WorldAudioOptions {
  storage?: Storage | null;
  createContext?: () => AudioContext | null;
  foreground?: () => boolean;
  /** Test/embedding injection; defaults to navigator.userActivation.isActive. */
  gesture?: () => boolean;
  listen?: boolean;
}
interface Voice { source: AudioScheduledSourceNode; nodes: AudioNode[]; clean(): void }
export class WorldAudio {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private noise: AudioBuffer | null = null;
  private footSample = 0;
  private voices = new Set<Voice>();
  private cinemaCue = '';
  private active = false;
  private disposed = false;
  private storage: Storage | null;
  private volumeValue = .35;
  private mutedValue = false;
  private unlisten: (() => void)[] = [];
  saved = true;
  constructor(private options: WorldAudioOptions = {}) {
    try {
      this.storage = options.storage === undefined ? (typeof localStorage === 'undefined' ? null : localStorage) : options.storage;
    }
    catch { this.storage = null; this.saved = false; }
    try {
      const raw = this.storage?.getItem(WORLD_AUDIO_KEY);
      const value = raw ? JSON.parse(raw) : null;
      if (value &&
        typeof value.volume === 'number' &&
        Number.isFinite(value.volume)) this.volumeValue = Math.max(0, Math.min(1, value.volume));
      if (value && typeof value.muted === 'boolean') this.mutedValue = value.muted;
    } catch { this.saved = false; }
    if (options.listen !== false && typeof window !== 'undefined' && typeof document !== 'undefined') {
      const blur = () => this.setActive(false);
      const hidden = () => { if (document.visibilityState !== 'visible') this.setActive(false); };
      window.addEventListener('blur', blur); document.addEventListener('visibilitychange', hidden);
      this.unlisten.push(() => window.removeEventListener('blur', blur),
        () => document.removeEventListener('visibilitychange', hidden));
    }
  }
  get volume() { return this.volumeValue; }
  get muted() { return this.mutedValue; }
  /** Sources, not logical effects: multi-layer cues share this strict budget. */
  get activeVoices() { return this.voices.size; }
  private foreground() {
    try {
      return this.options.foreground ? this.options.foreground() : typeof document !== 'undefined' &&
        document.visibilityState === 'visible' &&
        document.hasFocus();
    }
    catch { return false; }
  }
  unlock(event?: { isTrusted: boolean }): void {
    if (this.disposed || !this.foreground()) return;
    let gesture = event?.isTrusted === true;
    try {
      gesture ||= this.options.gesture ? this.options.gesture() : typeof navigator !== 'undefined' &&
        navigator.userActivation?.isActive === true;
    } catch {
      /* unavailable */
    }
    if (!gesture) return;
    try {
      if (!this.context) {
        const context = this.options.createContext ? this.options.createContext() : typeof AudioContext === 'undefined' ? null : new AudioContext();
        if (!context) return;
        this.context = context;
        this.master = context.createGain(); this.master.gain.value = 0;
        this.compressor = context.createDynamicsCompressor();
        this.compressor.threshold.value = -18; this.compressor.knee.value = 12; this.compressor.ratio.value = 4;
        this.compressor.attack.value = .003; this.compressor.release.value = .12;
        this.master.connect(this.compressor); this.compressor.connect(context.destination);
        // One immutable mono noise buffer reused by every transient in this context.
        this.noise = context.createBuffer(1, context.sampleRate, context.sampleRate);
        const data = this.noise.getChannelData(0); let seed = 73129;
        for (let i = 0;
          i < data.length;
          i++) {
          seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
          data[i] = (seed >>> 0) / 2147483648 - 1;
        }
      }
      if (this.context.state === 'suspended') void this.context.resume().catch(() => { });
      this.applyGain();
    } catch { this.releaseContext(); }
  }
  setActive(value: boolean) {
    if (this.disposed) return;
    const next = !!value && this.foreground(); if (next === this.active) return;
    this.active = next; this.applyGain();
    if (!this.active) {
      this.stopVoices();
      try {
        if (this.context?.state === 'running') void this.context.suspend().catch(() => {
        });
      } catch {
        /* audio is optional */
      }
    }
  }
  setVolume(value: number) {
    if (this.disposed || !Number.isFinite(value)) return;
    this.volumeValue = Math.max(0, Math.min(1, value));
    if (this.volumeValue === 0) this.stopVoices();
    this.applyGain();
    this.persist();
  }
  setMuted(value: boolean) {
    if (this.disposed) return;
    this.mutedValue = !!value;
    if (this.mutedValue) this.stopVoices();
    this.applyGain();
    this.persist();
  }
  private persist() {
    try {
      if (!this.storage) {
        this.saved = false;
        return;
      } this.storage.setItem(WORLD_AUDIO_KEY,
        JSON.stringify({ volume: this.volumeValue, muted: this.mutedValue }));
      this.saved = true;
    } catch {
      this.saved = false;
    }
  }
  private applyGain() {
    try {
      if (this.master &&
        this.context) {
        this.master.gain.cancelScheduledValues(this.context.currentTime);
        this.master.gain.setValueAtTime(this.active &&
          !this.mutedValue &&
          this.foreground() ? this.volumeValue : 0,
          this.context.currentTime);
      }
    } catch {
      /* no gameplay dependency */
    }
  }
  private playable() {
    return !this.disposed &&
      this.active &&
      !this.mutedValue &&
      this.volumeValue > 0 &&
      this.foreground() &&
      this.context?.state === 'running';
  }
  private voice(kind: 'noise' | OscillatorType,
    duration: number,
    frequency: number,
    gain: number,
    slide = 1,
    attack = .004,
    delay = 0,
    noiseOffset = 0) {
    if (!this.playable() || this.voices.size >= WORLD_AUDIO_VOICES) return;
    const context = this.context!,
      nodes: AudioNode[] = [];
    let source: AudioScheduledSourceNode | undefined,
      voice: Voice | undefined;
    try {
      const now = context.currentTime + delay;
      if (kind === 'noise') {
        const noise = context.createBufferSource(); source = noise; nodes.push(noise); noise.buffer = this.noise;
        const filter = context.createBiquadFilter();
        nodes.push(filter);
        filter.type = 'bandpass';
        filter.frequency.value = frequency;
        filter.Q.value = .7;
        noise.connect(filter);
      } else {
        const oscillator = context.createOscillator();
        source = oscillator;
        nodes.push(oscillator);
        oscillator.type = kind;
        oscillator.frequency.setValueAtTime(frequency, now);
        oscillator.frequency.exponentialRampToValueAtTime(Math.max(35, frequency * slide), now + duration);
      }
      const envelope = context.createGain(); nodes[nodes.length - 1].connect(envelope); nodes.push(envelope);
      envelope.gain.setValueAtTime(.0001, now);
      envelope.gain.exponentialRampToValueAtTime(gain, now + Math.min(duration * .8, Math.max(.004, attack)));
      envelope.gain.exponentialRampToValueAtTime(.0001, now + duration);
      envelope.connect(this.master!);
      let ended = false;
      voice = {
        source,
        nodes,
        clean: () => {
          if (ended) return;
          ended = true;
          source!.onended = null;
          for (const node of nodes) try {
            node.disconnect();
          } catch {
            /* already disconnected */
          } this.voices.delete(voice!);
        }
      };
      this.voices.add(voice); source.onended = voice.clean;
      if (kind === 'noise' && noiseOffset > 0) (source as AudioBufferSourceNode).start(now, noiseOffset);
      else source.start(now);
      source.stop(now + duration + .01);
    } catch {
      if (source) try {
        source.stop();
      } catch {
        /* may not have started */
      } if (voice) voice.clean();
      else for (const node of nodes) try {
        node.disconnect();
      } catch {
        /* best effort */
      }
    }
  }
  private stopVoices() {
    for (const voice of [...this.voices]) {
      try {
        voice.source.stop();
      } catch {
        /* ended */
      } voice.clean();
    }
  }
  footContact(surface: DustSurface, speed: number, landing = false) {
    // Leave room for immediate combat, quest and interaction cues.
    if (!this.playable() || this.voices.size >= WORLD_AUDIO_VOICES - 5 || !Number.isFinite(speed)) return;
    const profile = FOOT_SURFACES[surface];
    const weight = Math.min(1, Math.max(0, speed / (landing ? 18 : 9)));
    this.footSample = (this.footSample + 1) % 8;
    const variation = 1 + (this.footSample - 3.5) * .018;
    this.voice('noise', profile.duration * (landing ? 1.45 : 1), profile.frequency * variation,
      profile.gain * (landing ? 1 + .52 * weight : .52 + .48 * weight), 1,
      surface === 'water' || surface === 'sand' ? .015 : .004, 0, this.footSample * .08);
    if (landing || profile.sole) {
      this.voice('sine', landing ? .16 : .07, profile.sole || 105,
        landing ? .05 + weight * .10 : .028 + weight * .032, .53);
    }
  }
  shot() { this.voice('noise', .065, 2400, .18); this.voice('sine', .075, 135, .16, .45); }
  cannon() { this.voice('noise', .34, 650, .28); this.voice('sine', .38, 90, .25, .4); }
  melee() { this.voice('noise', .13, 1900, .11); this.voice('triangle', .11, 220, .035, 1.6); }
  contact() { this.voice('noise', .04, 3100, .10); this.voice('triangle', .06, 1050, .045, .75); }
  hurt() { this.voice('noise', .11, 380, .13); this.voice('sine', .13, 165, .10, .6); }
  kill() { this.voice('triangle', .16, 660, .065, 1.5); this.voice('sine', .2, 1320, .035, 1.1); }
  /** Weak-spot hit: a bright, short ping above the ordinary contact tick. */
  precise() { this.voice('triangle', .08, 1760, .05, 1.15); this.voice('sine', .11, 2640, .025, .92); }
  /** Kill chain: each link rises a step, so a long chain is heard as well as seen. */
  chain(count: number) {
    const f = 440 * Math.pow(2, Math.min(count, 7) * 2 / 12);
    this.voice('triangle', .18, f, .06, 1.25);
    this.voice('sine', .24, f * 1.5, .03, 1.02, .02);
  }
  /** Low health: a soft two-beat pulse. */
  heartbeat() { this.voice('sine', .12, 62, .09, .8); this.voice('sine', .1, 58, .06, .8, .14); }
  skill() { this.voice('triangle', .22, 330, .075, 2); this.voice('noise', .16, 1600, .06); }
  /** Cast anticipation and authored release cues; never implies that a target was hit. */
  skillEvent(event: SkillEvent) {
    if (event.type === 'guard') return;
    const ultimate = event.slot === 'ultimate';
    if (event.type === 'cast') {
      // Original sword charge: one bounded rising harmonic, not a looping music bed.
      if (ultimate && event.identity === 'saber') { this.voice('triangle', .60, 260, .065, 2.8, .38); return; }
      const pitch = event.identity === 'napoleon' ? 130 : event.identity === 'blackbeard' ? 210 : event.identity === 'musashi' ? 490 : 330;
      this.voice('triangle', ultimate ? .44 : .24, pitch, .045, ultimate ? 1.8 : 1.35); return;
    }
    switch (event.identity) {
      case 'saber':
        if (ultimate) {
          // Only an authored strike releases this three-layer cue. Air/weight/ring
          // have distinct envelopes; all share the same strict 16-source budget.
          this.voice('noise', .18, 1450, .14);
          this.voice('sine', .28, 110, .18, .4);
          this.voice('triangle', .58, 880, .045, 1.5, .012);
        } else { this.voice('noise', .23, 1100, .10); this.voice('triangle', .24, 440, .055, 2.2); }
        break;
      case 'blackbeard':
        if (ultimate) {
          // Three original broadside layers per real cannon contact: powder, body, hull ring.
          this.voice('noise', .22, 650 + event.pulse * 80, .17);
          this.voice('sine', .32, 92 - event.pulse * 6, .14, .42);
          this.voice('triangle', .20, 230, .035, .7);
        } else { this.voice('noise', .12, 2100, .16); this.voice('sine', .22, 165, .12, .45); }
        break;
      case 'napoleon':
        if (ultimate) {
          // Mounted sword impact, not artillery: steel air, hoof weight, rising blade resonance.
          this.voice('noise', .18, 980, .11);
          this.voice('sine', .24, 135, .13, .55);
          this.voice('triangle', .42, 620, .045, 1.7);
        } else { this.voice('noise', .26, 420, .11); this.voice('triangle', .22, 125, .10, .55); }
        break;
      case 'musashi':
        if (ultimate) {
          // Alternating steel sweeps; only the authored third contact earns the heavier end cut.
          const final = event.pulse === 2;
          this.voice('noise', .11, 2600 + event.pulse * 450, .10);
          this.voice('triangle', .18, 680 + event.pulse * 170, .06, event.pulse % 2 ? .72 : 1.9);
          this.voice('sine', final ? .24 : .14, final ? 160 : 210, final ? .11 : .045, .6);
        } else {
          this.voice('noise', .12, 1900 + event.pulse * 450, .095);
          this.voice('triangle', .13, 520 + event.pulse * 130, .045, 1.65);
        }
        break;
      case 'jeanne':
        this.voice('sine', ultimate ? .62 : .31, 392, .06, .997);
        this.voice('triangle', .24, 784 + event.pulse * 160, .035, .88);
        break;
      case 'ozymandias':
        this.voice('noise', .13, 1950, .075);
        this.voice('triangle', ultimate ? .46 : .29, 225, .068, 2.1 + event.pulse * .28);
        break;
      case 'qinShiHuang':
        this.voice('sine', .25, 124 + event.pulse * 36, .098, .72);
        this.voice('triangle', .34, 442 + event.pulse * 64, .035, 1.005);
        break;
      default: this.skill();
    }
  }
  /** Frame-edge cues follow presentation phases, never wall-clock timers or damage. */
  cinematicFrame(frame: { identity: string; phase: string; progress: number } | null) {
    if (!frame) { this.cinemaCue = ''; return; }
    const part = frame.phase === 'charge' && frame.progress >= .55 ? 'rise' : 'start';
    const key = `${frame.identity}:${frame.phase}:${part}`;
    if (key === this.cinemaCue) return; this.cinemaCue = key;
    if (frame.phase === 'charge') {
      const pitch = frame.identity === 'saber' ? 220 : frame.identity === 'musashi' ? 380 : frame.identity === 'blackbeard' ? 90 : 145;
      this.voice('sine',
        part === 'rise' ? 1.65 : 1.35,
        pitch,
        part === 'rise' ? .035 : .022,
        part === 'rise' ? 2.3 : 1.4,
        .6);
      if (part === 'rise') this.voice('triangle', 1.1, pitch * 2, .018, 1.75, .4);
    } else if (frame.phase === 'outro') this.voice('sine', .9, frame.identity === 'saber' ? 440 : 180, .018, .65, .08);
  }
  evade() { this.voice('noise', .17, 2600, .085); }
  /** Perfect evade: a bright rising chime with a soft whoosh under it. */
  perfectEvade() {
    this.voice('sine', .32, 880, .07, 2);
    this.voice('triangle', .24, 1760, .035, 1.5);
    this.voice('noise', .2, 4200, .05);
  }
  explore(kind: 'open' | 'pickup' | 'solve' | 'rotate' | 'fail') {
    if (kind === 'open') { this.voice('triangle', .32, 523, .08, 1.5); this.voice('sine', .55, 784, .06, 1.33, .02); }
    else if (kind === 'pickup') {
      this.voice('sine', .22, 988, .07, 1.5);
      this.voice('triangle', .3, 1319, .04, 1.2, .03);
    }
    else if (kind === 'solve') {
      this.voice('triangle', .45, 392, .08, 1.5);
      this.voice('sine', .7, 587, .07, 1.5, .06);
      this.voice('sine', .9, 784, .05, 1.5, .12);
    }
    else if (kind === 'rotate') { this.voice('noise', .08, 1800, .05); this.voice('triangle', .12, 330, .05, 1.2); }
    else this.voice('sine', .4, 330, .08, .6);
  }
  realmWarning(region: 'egypt' | 'orleans' | 'qin') {
    if (region === 'egypt') {
      this.voice('noise', .66, 365, .092, 2.9, .17);
      this.voice('sine', .55, 107, .06, .72, .14);
    } else if (region === 'orleans') {
      this.voice('noise', .24, 1270, .065, .67, .09);
      this.voice('triangle', .23, 334, .073, .73, .022);
    } else {
      this.voice('triangle', .7, 208, .06, .985, .005);
      this.voice('sine', .39, 553, .035, .985, .007);
    }
  }
  interaction() { this.voice('sine', .12, 520, .055, 1.5); }
  radioTransmission() {
    // The same carrier and closing burst identify the voice on both receivers.
    this.voice('noise', .07, 1850, .10);
    this.voice('triangle', .26, 930, .035, .94, .025, .05);
    this.voice('noise', .12, 2350, .13, 1, .006, .31);
  }
  /** One local bell strike, sharing mute, suspension and the bounded voice pool. */
  bell() {
    this.voice('sine', 2.8, 196, .055, .995, .002);
    this.voice('sine', 2.2, 196 * 2.76, .022, .998, .003);
    this.voice('sine', 1.5, 196 * 5.4, .012, .99, .002);
  }
  pipeKnocks(lower: boolean) {
    const knocks = lower ? [.01, .18, .35, .6] : [.01, .75];
    knocks.forEach((delay,
      i) => this.voice('triangle', i === knocks.length - 1 ? .27 : .11, lower ? 247 : 326, .053, .93, delay));
  }
  private releaseContext() {
    this.stopVoices();
    for (const node of [this.master, this.compressor]) try {
      node?.disconnect();
    } catch {
      /* best effort */
    } try {
      if (this.context &&
        this.context.state !== 'closed') void this.context.close().catch(() => {
        });
    } catch {
      /* unavailable */
    } this.context = null;
    this.master = null;
    this.compressor = null;
    this.noise = null;
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.active = false;
    this.releaseContext();
    for (const remove of this.unlisten) remove();
    this.unlisten = [];
  }
}
