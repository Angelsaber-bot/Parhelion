import { loadPinch, type PinchThresholds } from './gesturePinch.ts';
// Browser bindings are combined per action before rising edges are recorded.
import { AIMED_BUTTONS, BTN, PRESS_BUTTONS, quantAngle, type PressAim } from '../../shared/sim.ts';
import { SettingsStore } from '../../../shared-client/settings.ts';
import { GestureAim, HAND_FRAME_TIMEOUT_MS, MAX_HAND_CAPTURE_AGE_MS, measureAimPalm } from './gestureAim.ts';
import { GestureAbility } from './gestureAbility.ts';
const BUTTONS: Record<string, number> = { jump: BTN.JUMP, dash: BTN.DASH, shield: BTN.SHIELD, reload: BTN.RELOAD, fire: BTN.FIRE, crouch: BTN.CROUCH, throw: BTN.THROW };
export class Controls {
  yaw = 0;
  pitch = 0;
  weapon = 0;
  firePressedAt = -Infinity; // browser clock, used only to age local shot effects
  sensitivity = .0022;
  aimHeld = false;
  lookScale = 1;
  scoreboard = false;
  /** One-shot cosmetic request; consumed by the game loop. */
  inspect = false;
  /** Results-only display state; S never enters the live movement binding table. */
  resultsScoreboard = false;
  blocked = false;
  private keys = new Set<string>();
  private latched = 0;
  private mouseYaw = 0;
  private mousePitch = 0;
  private pressAim?: PressAim;
  private readonly handAim = new GestureAim();
  private readonly handAbility = new GestureAbility();
  private handMode?: 'aim' | 'ability';
  private handFire = false;
  private handPress?: { bit: number; yaw: number; pitch: number };
  private lastHandFrame = -Infinity;
  private lastHandCapture = -Infinity;
  private handTimeout = HAND_FRAME_TIMEOUT_MS;
  onLockChange: (locked: boolean) => void = () => {};
  onLockError: () => void = () => {};
  private lockRequest = 0;
  private failedLockRequest = -1;
  onSettings: () => void = () => {};
  constructor(private canvas: HTMLCanvasElement, readonly settings = new SettingsStore('arena')) {
    this.handAim.thresholds = loadPinch();
    settings.subscribe(() => this.clearAll());
    addEventListener('keydown', (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) { this.clearAll(); return; }
      if (!this.locked) return;
      if (this.settings.action(e.code)) { e.preventDefault(); this.press(e.code, e.repeat, e.timeStamp); }
    });
    addEventListener('keyup', (e) => this.release(e.code));
    addEventListener('blur', () => this.clearAll());
    document.addEventListener('visibilitychange', () => this.clearAll());
    document.addEventListener('pointerlockchange', () => { this.clearAll(); this.onLockChange(this.locked); });
    document.addEventListener('pointerlockerror', () => this.lockFailed(this.lockRequest));
    canvas.addEventListener('mousedown', (e) => { if (this.locked) { e.preventDefault(); this.press(`Mouse${e.button}`, false, e.timeStamp); } });
    addEventListener('mouseup', (e) => this.release(`Mouse${e.button}`));
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('auxclick', (e) => { if (this.locked) e.preventDefault(); });
    addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      const sensitivity = this.sensitivity * this.settings.value.sensitivity * this.lookScale;
      const yaw = -e.movementX * sensitivity;
      const pitch = -e.movementY * sensitivity * (this.settings.value.invertY ? -1 : 1);
      this.mouseYaw += yaw;
      this.mousePitch += pitch;
      this.yaw += yaw;
      this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch + pitch));
    });
    addEventListener('wheel', (e) => {
      if (!this.locked) return;
      e.preventDefault();
      const binding = e.deltaY > 0 ? 'WheelDown' : 'WheelUp';
      this.press(binding, false, e.timeStamp); this.release(binding); // wheel actions are pulses, never stuck holds
    }, { passive: false });
  }
  private press(binding: string, repeat = false, eventTime = performance.now()) {
    const action = this.settings.action(binding);
    if (!action || repeat) return;
    if (action === 'settings') { this.clearAll(); this.onSettings(); return; }
    if (this.settings.isDown(this.keys, action) || (action === 'fire' && this.handFire)) { this.keys.add(binding); return; }
    this.keys.add(binding);
    const bit = BUTTONS[action] ?? 0;
    if (bit === BTN.FIRE && !(this.latched & bit)) {
      const now = performance.now();
      this.firePressedAt = eventTime >= 0 && eventTime <= now ? eventTime : now;
    }
    if (AIMED_BUTTONS.some(aimed => aimed === bit) && !(this.latched & bit)) {
      (this.pressAim ??= {})[bit] = { yaw: quantAngle(this.yaw), pitch: quantAngle(this.pitch) };
    }
    this.latched |= bit;
    if (action === 'aim') this.aimHeld = true;
    if (action === 'scoreboard') this.scoreboard = true;
    if (action === 'inspect') this.inspect = true;
    if (/^weapon[1-3]$/.test(action)) this.weapon = Number(action.slice(-1)) - 1;
    if (action === 'nextWeapon' || action === 'prevWeapon') {
      this.weapon = (this.weapon + (action === 'nextWeapon' ? 1 : 2)) % 3;
    }
  }
  private release(binding: string) {
    this.keys.delete(binding);
    const action = this.settings.action(binding);
    if (action === 'aim') this.aimHeld = this.settings.isDown(this.keys, 'aim');
    if (action === 'scoreboard') this.scoreboard = this.settings.isDown(this.keys, 'scoreboard');
  }
  /** Automated browser tests may explicitly bypass pointer lock; menus still block them. */
  force = false;
  get locked() { return !this.blocked && (this.force || document.pointerLockElement === this.canvas); }
  get adsSensitivity() { return this.settings.value.adsSensitivity; }
  setPinchThresholds(profile: PinchThresholds) { this.handAim.thresholds = profile; }
  get usingHandAim() { return this.handMode === 'aim'; }
  setHandMode(mode?: 'aim' | 'ability') {
    this.resetHand();
    this.handMode = mode;
  }
  private resetHand(reason: 'loss' | 'timeout' | 'late' = 'loss') {
    if (reason === 'loss') this.handAim.reset();
    else this.handAim.suspend(reason === 'late');
    this.handAbility.reset();
    this.handFire = false;
    this.handPress = undefined;
    this.lastHandFrame = -Infinity;
  }
  handFrame(points: readonly { x: number; y: number }[] | null, capturedAt: number, imageAspect?: number, world?: readonly {x: number; y: number; z: number}[]) {
    if (!this.handMode) return;
    if (!points || !this.locked || document.hidden || !document.hasFocus()) { this.resetHand(); return; }
    const now = performance.now();
    const latency = now - capturedAt;
    if (!Number.isFinite(latency) || latency < 0 || capturedAt <= this.lastHandCapture) {
      this.resetHand();
      return;
    }
    if (latency > MAX_HAND_CAPTURE_AGE_MS) {
      const tracked = this.handMode === 'aim' && !!measureAimPalm(points, imageAspect);
      this.lastHandCapture = capturedAt;
      this.resetHand(tracked ? 'late' : 'loss');
      return;
    }
    // Inference is single-flight. Its latency predicts the earliest arrival of the next result.
    // Expire holds from receipt, while separately rejecting old or duplicated captures above.
    this.handTimeout = Math.min(400, Math.max(HAND_FRAME_TIMEOUT_MS, latency * 1.4 + 45));
    this.lastHandCapture = capturedAt;
    this.lastHandFrame = now;
    if (this.handMode === 'aim') {
      this.handAim.update(points, now, imageAspect, world, this.handTimeout, capturedAt);
      this.sampleHandAim(now);
    } else if (this.handAbility.update(points, capturedAt, imageAspect, world, this.handTimeout)) {
      this.pressHand('shield', BTN.SHIELD);
    }
  }
  private pressHand(action: string, bit: number) {
    if (this.settings.isDown(this.keys, action) || this.handPress || (this.latched & bit)) return;
    this.handPress = { bit, yaw: quantAngle(this.yaw), pitch: quantAngle(this.pitch) };
    if (bit === BTN.FIRE) this.firePressedAt = performance.now();
  }
  private sampleHandAim(now: number) {
    const hand = this.handAim.sample(now, this.handTimeout);
    if (!hand.tracking) { this.handPress = undefined; this.handFire = false; return; }
    const scale = this.settings.value.sensitivity * this.lookScale;
    this.yaw += hand.yaw * scale;
    this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch + hand.pitch * scale * (this.settings.value.invertY ? -1 : 1)));
    this.handFire = hand.fireHeld;
    if (hand.firePressed) this.pressHand('fire', BTN.FIRE);
  }
  clearAim() { for (const binding of this.settings.bindingsFor('aim')) this.keys.delete(binding); this.aimHeld = false; }
  clearAll() { this.keys.clear(); this.latched = 0; this.firePressedAt = -Infinity; this.mouseYaw = this.mousePitch = 0; this.pressAim = undefined; this.scoreboard = false; this.inspect = false; this.clearAim(); this.resetHand(); }
  private lockFailed(request: number) {
    if (request !== this.lockRequest || this.failedLockRequest === request || this.blocked || this.locked) return;
    this.failedLockRequest = request; this.clearAll(); this.onLockError();
  }
  lock() {
    if (this.blocked) return;
    const request = ++this.lockRequest;
    try {
      // Browsers may return void or a rejecting Promise. Both failure channels
      // are cosmetic admission failures, never unhandled gameplay exceptions.
      const result = this.canvas.requestPointerLock();
      if (result && typeof result.catch === 'function') void result.catch(() => this.lockFailed(request));
    } catch { this.lockFailed(request); }
  }
  sample(): { mx: number; mz: number; buttons: number; pressed?: number; pressAim?: PressAim; mouseLook?: [number, number] } {
    if (this.blocked) { this.clearAll(); return { mx: 0, mz: 0, buttons: 0 }; }
    const down = (action: string) => this.settings.isDown(this.keys, action);
    const mz = Number(down('forward')) - Number(down('back'));
    const mx = Number(down('right')) - Number(down('left'));
    if (this.handMode) {
      if (!this.locked || document.hidden || !document.hasFocus()) this.resetHand();
      else if (this.lastHandFrame !== -Infinity) {
        const now = performance.now();
        if (now - this.lastHandFrame > this.handTimeout) this.resetHand('timeout');
        else if (this.handMode === 'aim') this.sampleHandAim(now);
      }
    }
    let buttons = this.latched | (this.handPress?.bit ?? 0);
    const pressed = buttons & PRESS_BUTTONS;
    if (this.handPress && !this.pressAim?.[this.handPress.bit]) {
      const { bit, yaw, pitch } = this.handPress;
      (this.pressAim ??= {})[bit] = { yaw, pitch };
    }
    this.handPress = undefined;
    const pressAim = this.pressAim;
    if (this.handFire) buttons |= BTN.FIRE;
    const mouseLook: [number, number] | undefined = this.mouseYaw || this.mousePitch ? [this.mouseYaw, this.mousePitch] : undefined;
    this.mouseYaw = this.mousePitch = 0;
    this.latched = 0;
    this.pressAim = undefined;
    for (const [action, bit] of Object.entries(BUTTONS)) if (down(action)) buttons |= bit;
    return { mx, mz, buttons, ...(pressed ? { pressed } : {}), ...(pressAim ? { pressAim } : {}), ...(mouseLook ? { mouseLook } : {}) };
  }
}
