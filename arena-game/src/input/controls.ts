import type { MotionSettings } from './experimentalMotion.ts';
import { MovementHand, PoseLatch, type Centers, type StickSettings } from './dualHand.ts';
import type { TrackedHand } from './handTracking.ts';
import { matchPose, loadFourFingers, measureFourFingers, type PoseTemplates, type FourFingerThresholds } from './gestureFourFingers.ts';
// Browser bindings are combined per action before rising edges are recorded.
import { AIMED_BUTTONS, BTN, PRESS_BUTTONS, quantAngle, type PressAim } from '../../shared/sim.ts';
import { SettingsStore } from '../../../shared-client/settings/settings.ts';
import { GestureAim, GESTURE_ADS_LOSS_MS, handFrameTimeout, HAND_FRAME_TIMEOUT_MS, MAX_HAND_CAPTURE_AGE_MS } from './gestureAim.ts';
const BUTTONS: Record<string,
  number> = {
  jump: BTN.JUMP,
  dash: BTN.DASH,
  shield: BTN.SHIELD,
  reload: BTN.RELOAD,
  fire: BTN.FIRE,
  crouch: BTN.CROUCH,
  throw: BTN.THROW
};
const MAX_NEXT_CAPTURE_DELAY_MS = 100;
export class Controls {
  yaw = 0;
  pitch = 0;
  weapon = 0;
  firePressedAt = -Infinity; // browser clock, used only to age local shot effects
  sensitivity = .0022;
  private dual = false;
  private readonly movementHand = new MovementHand();
  private readonly rightLatch = new PoseLatch();
  private leftExpires = -Infinity;
  private leftCapture = -Infinity;
  private inputSince = -Infinity;
  private leftActions = 0;
  private leftSwitch = false;
  private leftPressAim?: PressAim;
  private handADS = false;
  get aimHeld() { return this.handADS || this.settings.isDown(this.keys, 'aim'); }
  get leftPose() { return this.movementHand.pose; }
  get stickDirection() {
    const { mx, mz } = this.movementHand;
    return (mz > 0 ? '↑' : mz < 0 ? '↓' : '') + (mx > 0 ? '→' : mx < 0 ? '←' : '') || '•';
  }
  get gesturePose() { return this.handAim.pose; }
  private lastSeenHand = -Infinity;
  private handActions = 0;
  private throwAim?: { yaw: number; pitch: number };
  lookScale = 1;
  scoreboard = false;
  /** One-shot cosmetic request; consumed by the game loop. */
  inspect = false;
  /** Results-only display state; S never enters the live movement binding table. */
  resultsScoreboard = false;
  blocked = false;
  private keys = new Set<string>();
  private latched = 0;
  private wheelAt = -Infinity;
  private wheelDistance = 0;
  private wheelUsed = false;
  private wheelDetent = false;
  private mouseYaw = 0;
  private mousePitch = 0;
  private pressAim?: PressAim;
  private readonly handAim = new GestureAim();
  private handAimEnabled = false;
  private handFire = false;
  // Only the unpresented portion of the latest measured turn, in radians.
  private handTurn?: { yaw: number; pitch: number; at: number; until: number };
  private handPress?: { yaw: number; pitch: number };
  private lastHandFrame = -Infinity;
  private lastOpenReceipt = -Infinity;
  private lastHandCapture = -Infinity;
  private pendingHandCapture = -Infinity;
  private handTimeout = HAND_FRAME_TIMEOUT_MS;
  onLockChange: (locked: boolean) => void = () => { };
  onLockError: () => void = () => { };
  private lockRequest = 0;
  private failedLockRequest = -1;
  onSettings: () => void = () => { };
  constructor(private canvas: HTMLCanvasElement, readonly settings = new SettingsStore('arena')) {
    this.handAim.thresholds = loadFourFingers();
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
    canvas.addEventListener('mousedown',
      (e) => {
        if (this.locked) {
          e.preventDefault();
          this.press(`Mouse${e.button}`, false, e.timeStamp);
        }
      });
    addEventListener('mouseup', (e) => this.release(`Mouse${e.button}`));
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('auxclick', (e) => { if (this.locked) e.preventDefault(); });
    addEventListener('mousemove', (e) => {
      if (!this.locked || !(e.movementX || e.movementY)) return;
      this.handTurn = undefined;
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
      const mode = e.deltaMode, dy = e.deltaY;
      if (e.ctrlKey || !dy || Math.abs(e.deltaX) > Math.abs(dy)) return;
      const binding = dy > 0 ? 'WheelDown' : 'WheelUp';
      const action = this.settings.action(binding);
      if (mode === 0 && (action === 'nextWeapon' || action === 'prevWeapon' || /^weapon[1-3]$/.test(action ?? ''))) {
        // Pixel-mode trackpads send a stream of input followed by a decaying tail.
        // A conventional Chromium wheel commonly sends discrete 100px steps instead.
        const gap = e.timeStamp - this.wheelAt;
        const detent = Math.abs(dy) === 100 && !e.deltaX;
        if (gap >= 180 || (detent && this.wheelDetent && gap >= 35)) {
          this.wheelDistance = 0;
          this.wheelUsed = false;
        }
        this.wheelAt = e.timeStamp;
        this.wheelDetent = detent;
        this.wheelDistance = Math.sign(this.wheelDistance) === Math.sign(dy) ? this.wheelDistance + dy : dy;
        if (this.wheelUsed || Math.abs(this.wheelDistance) < 32) return;
        this.wheelUsed = true;
      }
      this.press(binding, false, e.timeStamp); this.release(binding); // wheel actions are pulses, never stuck holds
    }, { passive: false });
  }
  private press(binding: string, repeat = false, eventTime = performance.now()) {
    const action = this.settings.action(binding);
    if (!action || repeat) return;
    if (action === 'settings') { this.clearAll(); this.onSettings(); return; }
    if (this.settings.isDown(this.keys, action) ||
      (action === 'fire' &&
        this.handFire)) {
      this.keys.add(binding);
      return;
    }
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
    if (action === 'scoreboard') this.scoreboard = this.settings.isDown(this.keys, 'scoreboard');
  }
  /** Automated browser tests may explicitly bypass pointer lock; menus still block them. */
  force = false;
  get locked() { return !this.blocked && (this.force || document.pointerLockElement === this.canvas); }
  get adsSensitivity() { return this.settings.value.adsSensitivity; }
  setFourFingerThresholds(profile: FourFingerThresholds) { this.handAim.thresholds = profile; }
  get usingHandAim() { return this.handAimEnabled; }
  setPoseTemplates(left: PoseTemplates, right: PoseTemplates) {
    this.movementHand.templates = left;
    this.handAim.templates = right;
  }
  configureMotion(settings: MotionSettings) {
    if (this.movementHand.motion.movement !== settings.movement) this.resetLeft();
    if (this.handAim.motion.aiming !== settings.aiming) this.resetHand();
    this.handAim.motion = this.movementHand.motion = { ...settings };
  }
  configureStick(settings: StickSettings, centers?: Centers) {
    if (this.movementHand.calibrated !== centers?.Left) { this.resetLeft(); this.movementHand.clearCalibrationOverride(); }
    this.movementHand.settings = settings;
    this.movementHand.calibrated = centers?.Left;
  }
  private resetLeft() {
    this.movementHand.reset();
    this.leftActions = 0;
    this.leftSwitch = false;
    this.leftPressAim = undefined;
    this.leftExpires = -Infinity;
  }
  leftFrame(hand: TrackedHand | null, captured: number, aspect: number) {
    if (!this.dual) return;
    const now = performance.now();
    if (!hand || !this.locked || document.hidden || !document.hasFocus() || !Number.isFinite(captured) ||
        captured < this.inputSince || captured <= this.leftCapture || now - captured > HAND_FRAME_TIMEOUT_MS || captured > now) {
      if (Number.isFinite(captured) && captured <= now) this.leftCapture = Math.max(this.leftCapture,captured);
      this.resetLeft();
      return;
    }
    if (now > this.leftExpires) this.resetLeft();
    this.leftCapture = captured;
    this.leftExpires = now + HAND_FRAME_TIMEOUT_MS;
    const action = this.movementHand.update(hand, captured, aspect);
    if (this.movementHand.pose === 'joined') {
      this.leftActions = 0; this.leftSwitch = false; this.leftPressAim = undefined;
    }
    if (action === 'victory') this.handADS = !this.handADS;
    if (action === 'thumbUp') this.leftSwitch = true;
    const bit = action === 'fist' ? BTN.DASH : action === 'indexUp' ? BTN.SHIELD : 0;
    if (bit) {
      this.leftActions |= bit;
      (this.leftPressAim ??= {})[bit] = { yaw: quantAngle(this.yaw), pitch: quantAngle(this.pitch) };
    }
  }
  setHandAim(enabled: boolean, dual = false) {
    this.clearGestureInput();
    this.handAimEnabled = enabled;
    this.dual = enabled && dual;
  }
  private resetHand(reason: 'loss' | 'timeout' | 'late' = 'loss') {
    this.rightLatch.reset();
    if (reason === 'loss' || this.dual) {
      this.handAim.reset();
      this.lastOpenReceipt = -Infinity;
    } else this.handAim.suspend(reason === 'late');
    this.handActions = 0;
    this.throwAim = undefined;
    this.handFire = false;
    this.handPress = undefined;
    this.handTurn = undefined;
    this.lastHandFrame = -Infinity;
    this.pendingHandCapture = -Infinity;
  }
  /** A frame already captured can finish inference after the previous frame's predicted interval. */
  handCaptureStarted(capturedAt: number) {
    if (!this.handAimEnabled || !this.locked || document.hidden || !document.hasFocus()) return;
    const now = performance.now();
    const delay = capturedAt - this.lastHandFrame;
    if (!Number.isFinite(capturedAt) || capturedAt <= this.lastHandCapture || capturedAt > now ||
      delay < 0 || delay > MAX_NEXT_CAPTURE_DELAY_MS || now - this.lastHandFrame > this.handTimeout ||
      this.pendingHandCapture !== -Infinity) return;
    this.pendingHandCapture = capturedAt;
  }
  handFrame(points: readonly {
    x: number;
    y: number
  }[] | null,
    capturedAt: number,
    imageAspect?: number,
    world?: readonly {
      x: number;
      y: number;
      z: number
    }[]) {
    if (!this.handAimEnabled) return;
    this.expireGestureADS(performance.now());
    const now = performance.now();
    if (!points || capturedAt < this.inputSince || !this.locked || document.hidden || !document.hasFocus()) {
      if (Number.isFinite(capturedAt) && capturedAt <= now) this.lastHandCapture = Math.max(this.lastHandCapture,capturedAt);
      this.resetHand(); return;
    }
    const latency = now - capturedAt;
    if (!Number.isFinite(latency) || latency < 0 || capturedAt <= this.lastHandCapture) {
      this.resetHand();
      return;
    }
    if (this.dual && latency > HAND_FRAME_TIMEOUT_MS) { this.lastHandCapture = capturedAt; this.resetHand(); return; }
    const late = latency > MAX_HAND_CAPTURE_AGE_MS;
    const receiptGap = now - this.lastHandFrame;
    const pendingResult = !this.dual && !late && this.pendingHandCapture === capturedAt;
    const verifyPalm = pendingResult && receiptGap > this.handTimeout;
    this.pendingHandCapture = -Infinity;
    const consecutive = receiptGap <= this.handTimeout || pendingResult;
    // The next image can be captured immediately after the previous result, yet its
    // inference can take longer than the previous hold timeout. Trust that timing
    // only for an open-to-open stroke; the estimator also checks palm identity.
    const captureDelay = capturedAt - this.lastOpenReceipt;
    const capturedContinuously = !consecutive && captureDelay >= 0 && captureDelay <= MAX_NEXT_CAPTURE_DELAY_MS;
    if (late || capturedContinuously) {
      const pose = measureFourFingers(points, imageAspect ?? 4 / 3, world);
      const openPalm = matchPose(pose, this.handAim.thresholds, this.handAim.templates) === 'open';
      this.resetHand(openPalm ? 'late' : 'loss');
      if (late) {
        if (openPalm) this.handAim.noteLateOpen(points, capturedAt, imageAspect);
        this.lastHandCapture = capturedAt;
        return;
      }
    } else if (!consecutive && Number.isFinite(this.lastHandFrame)) {
      this.resetHand('timeout');
    }
    const interval = consecutive && this.handAim.motion.aiming === 'relative' ? Math.min(32, (capturedAt - this.lastHandCapture) * .75) : 0;
    // The prior prediction governs this arrival. The new prediction governs the next one.
    const acceptedGap = pendingResult ? Math.max(this.handTimeout, receiptGap) : this.handTimeout;
    this.handTimeout = this.dual ? HAND_FRAME_TIMEOUT_MS : handFrameTimeout(latency);
    this.lastHandCapture = capturedAt;
    this.lastHandFrame = now;
    this.handAim.update(points, now, imageAspect, world, acceptedGap, capturedAt, verifyPalm);
    const hand = this.handAim.sample(now, this.handTimeout);
    this.lastOpenReceipt = this.handAim.openPalm ? now : -Infinity;
    if (this.handAim.measuredHand) this.lastSeenHand = now;
    const singleAction = this.handAim.takeAction();
    const observed = this.handAim.observedPose;
    const rightPose = observed === 'fist' || observed === 'thumbUp' || observed === 'open' ? observed : 'unknown';
    const action = this.dual ? this.rightLatch.update(rightPose, capturedAt) : singleAction;
    if (!hand.tracking) {
      if (!this.handAim.measuredHand) this.resetHand();
      this.handTurn = this.handPress = undefined;
      this.handFire = false;
      return;
    }

    this.updateHandLook(now);
    if (hand.yaw || hand.pitch) {
      const scale = this.settings.value.sensitivity * this.lookScale;
      const yaw = hand.yaw * scale, pitch = hand.pitch * scale * (this.settings.value.invertY ? -1 : 1);
      // Preserve unfinished movement only along axes still moving in the same direction.
      const prior = this.handTurn;
      const remainingYaw = prior && prior.yaw * yaw > 0 ? prior.yaw : 0;
      const remainingPitch = prior && prior.pitch * pitch > 0 ? prior.pitch : 0;
      const immediate = interval > 0 ? .25 : 1;
      this.yaw += yaw * immediate;
      this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch + pitch * immediate));
      this.handTurn = interval > 0 ? {
        yaw: remainingYaw + yaw * (1 - immediate), pitch: remainingPitch + pitch * (1 - immediate),
        at: now, until: now + interval,
      } : undefined;
    } else this.handTurn = undefined;
    if (!this.dual && action === 'victory') this.handADS = !this.handADS;
    if (action === 'thumbUp') this.handActions |= BTN.RELOAD;
    if (action === 'fist') {
      this.handActions |= BTN.THROW;
      this.throwAim = { yaw: quantAngle(this.yaw), pitch: quantAngle(this.pitch) };
    }
    this.handFire = hand.fireHeld;
    if (!hand.fireHeld) this.handPress = undefined;
    if (hand.firePressed &&
      !this.handPress &&
      !(this.latched & BTN.FIRE) &&
      !this.settings.isDown(this.keys, 'fire')) {
      this.handPress = { yaw: quantAngle(this.yaw), pitch: quantAngle(this.pitch) };
      this.firePressedAt = now;
    }
  }
  /** Render frames and simulation ticks share this clock and the same aim angles. */
  updateHandLook(now = performance.now()) {
    if (!this.handAimEnabled) return;
    if (!this.locked || document.hidden || !document.hasFocus()) { this.clearGestureInput(); return; }
    if (this.dual && now > this.leftExpires && Number.isFinite(this.leftExpires)) this.resetLeft();
    this.expireGestureADS(now);
    if (this.lastHandFrame === -Infinity) return;
    const expired = this.dual || this.pendingHandCapture === -Infinity
      ? now - this.lastHandFrame > this.handTimeout
      : now - this.pendingHandCapture > MAX_HAND_CAPTURE_AGE_MS;
    if (expired) {
      this.resetHand('timeout');
      return;
    }
    const turn = this.handTurn;
    if (!turn || now <= turn.at) return;
    const part = Math.min(1, (now - turn.at) / (turn.until - turn.at));
    this.yaw += turn.yaw * part;
    this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch + turn.pitch * part));
    if (part === 1) this.handTurn = undefined;
    else {
      turn.yaw *= 1 - part;
      turn.pitch *= 1 - part;
      turn.at = now;
    }
  }
  clearGestureInput() {
    this.inputSince = performance.now();
    this.resetLeft();
    this.resetHand();
    this.handADS = false;
    this.lastSeenHand = -Infinity;
  }
  private expireGestureADS(now: number) {
    if (!this.dual && now - this.lastSeenHand >= GESTURE_ADS_LOSS_MS) this.handADS = false;
  }
  clearAim() {
    for (const binding of this.settings.bindingsFor('aim')) this.keys.delete(binding);
    this.handADS = false;
  }
  clearAll() {
    this.wheelAt = -Infinity;
    this.keys.clear();
    this.latched = 0;
    this.firePressedAt = -Infinity;
    this.mouseYaw = this.mousePitch = 0;
    this.pressAim = undefined;
    this.scoreboard = false;
    this.inspect = false;
    this.clearAim();
    this.clearGestureInput();
  }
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
  sample(now = performance.now()): {
    mx: number;
    mz: number;
    buttons: number;
    pressed?: number;
    pressAim?: PressAim;
    mouseLook?: [number,
      number]
  } {
    if (this.blocked) { this.clearAll(); return { mx: 0, mz: 0, buttons: 0 }; }
    const down = (action: string) => this.settings.isDown(this.keys, action);
    const mz = Number(down('forward')) - Number(down('back'));
    const mx = Number(down('right')) - Number(down('left'));
    this.updateHandLook(now);
    if (this.leftSwitch) this.weapon = this.weapon === 0 ? 1 : 0;
    this.leftSwitch = false;
    if (this.leftPressAim) this.pressAim = { ...this.leftPressAim, ...this.pressAim };
    this.leftPressAim = undefined;
    let buttons = this.leftActions | this.latched | this.handActions | (this.handPress ? BTN.FIRE : 0);
    this.leftActions = 0;
    const pressed = buttons & PRESS_BUTTONS;
    if (this.handPress && !this.pressAim?.[BTN.FIRE]) {
      (this.pressAim ??= {})[BTN.FIRE] = this.handPress;
    }
    this.handPress = undefined;
    if (this.throwAim && !this.pressAim?.[BTN.THROW]) (this.pressAim ??= {})[BTN.THROW] = this.throwAim;
    this.handActions = 0;
    this.throwAim = undefined;
    const pressAim = this.pressAim;
    if (this.handFire) buttons |= BTN.FIRE;
    const mouseLook: [number,
      number] | undefined = this.mouseYaw ||
        this.mousePitch ? [this.mouseYaw, this.mousePitch] : undefined;
    this.mouseYaw = this.mousePitch = 0;
    this.latched = 0;
    this.pressAim = undefined;
    for (const [action, bit] of Object.entries(BUTTONS)) if (down(action)) buttons |= bit;
    return {
      mx: mx || this.movementHand.mx,
      mz: mz || this.movementHand.mz,
      buttons,
      ...(pressed ? { pressed } : {}),
      ...(pressAim ? { pressAim } : {}),
      ...(mouseLook ? { mouseLook } : {})
    };
  }
}
