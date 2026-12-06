import { DEFAULT_FINGER_GUN, loadFingerGun, FingerGunCalibration, measureFingerGun, saveFingerGun, type FingerGunThresholds, type HandPoint } from '../player/gestureFingerGun.ts';
import { GestureAim, handFrameTimeout, MAX_HAND_CAPTURE_AGE_MS } from '../player/gestureAim.ts';
import { GestureAbility } from '../player/gestureAbility.ts';
import { bilingual, onLanguageChange } from '../../../shared-client/i18n.ts';
import './gestureControls.css';

export type GestureStatus = 'off' | 'starting' | 'searching' | 'tracking' | 'error';
export type GestureMode = 'aim' | 'ability';
type PracticeResult = 'ready' | 'firing' | 'released' | 'cast' | 'delayed';

const modeKey = 'arena-camera-mode-v1';

function cameraProblem(reason: string) {
  switch (reason) {
    case 'NotAllowedError':
    case 'SecurityError':
      return bilingual('请在浏览器的网站权限中允许摄像头，然后重试。', 'Allow camera access in your browser’s site settings, then retry.');
    case 'NotFoundError':
    case 'OverconstrainedError':
      return bilingual('未找到可用摄像头。请连接摄像头后重试。', 'No camera was found. Connect a camera and retry.');
    case 'NotReadableError':
    case 'AbortError':
      return bilingual('无法读取摄像头。请检查摄像头是否被其他应用占用后重试。', 'The camera could not be read. Check whether another app is using it, then retry.');
    case 'unsupported':
      return bilingual('此浏览器环境无法访问摄像头。请通过 HTTPS 或 localhost 打开 Arena。', 'Camera access is unavailable here. Open Arena over HTTPS or localhost in a supported browser.');
    case 'model':
      return bilingual('手部识别模型未能加载。请重新加载 Arena 后重试。', 'The hand-tracking model could not load. Reload Arena and retry.');
    default:
      return bilingual('手势识别已停止。请检查摄像头后重试。', 'Hand tracking stopped. Check your camera and retry.');
  }
}

export function mountGestureControls(dialog: HTMLElement, hud: HTMLElement, onToggle: (enabled: boolean, mode: GestureMode) => void, onCalibrated: (profile: FingerGunThresholds) => void) {
  const panel = document.createElement('section');
  panel.className = 'gesture-settings';
  panel.dataset.noI18n = '';
  panel.setAttribute('aria-labelledby', 'gesture-heading');
  const title = document.createElement('h3');
  title.id = 'gesture-heading';
  const mode = document.createElement('select');
  mode.id = 'gesture-mode';
  mode.setAttribute('aria-labelledby', title.id);
  const aimOption = document.createElement('option');
  aimOption.value = 'aim';
  const abilityOption = document.createElement('option');
  abilityOption.value = 'ability';
  mode.append(aimOption, abilityOption);
  try { if (localStorage.getItem(modeKey) === 'ability') mode.value = 'ability'; } catch { /* Session-only settings. */ }
  const toggle = document.createElement('button');
  toggle.id = 'gesture-camera-toggle';
  toggle.type = 'button';
  toggle.setAttribute('aria-describedby', 'gesture-instructions gesture-privacy');
  const instructions = document.createElement('p');
  instructions.id = 'gesture-instructions';
  const privacy = document.createElement('p');
  privacy.id = 'gesture-privacy';
  const feedback = document.createElement('p');
  feedback.className = 'gesture-feedback';
  feedback.setAttribute('role', 'status');
  const guide = document.createElement('figure');
  guide.className = 'gesture-guide';
  const frame = document.createElement('div');
  frame.className = 'gesture-frame';
  frame.setAttribute('aria-hidden', 'true');
  const skeleton = document.createElement('canvas');
  skeleton.width = 260;
  skeleton.height = 195;
  frame.append(skeleton);
  let pen: CanvasRenderingContext2D | null | undefined;
  const fingers = [[0,1,2,3,4],[0,5,6,7,8],[5,9,10,11,12],[9,13,14,15,16],[13,17,18,19,20],[17,0]];
  const clearHand = () => pen?.clearRect(0, 0, skeleton.width, skeleton.height);
  const caption = document.createElement('p');
  caption.setAttribute('role', 'status');
  const calibration = new FingerGunCalibration();
  const practiceAim = new GestureAim();
  practiceAim.thresholds = loadFingerGun();
  const practiceAbility = new GestureAbility();
  let calibrated = practiceAim.thresholds.close !== DEFAULT_FINGER_GUN.close || practiceAim.thresholds.release !== DEFAULT_FINGER_GUN.release;
  let result: PracticeResult = 'ready';
  let lastCast = -Infinity;
  const calibrate = document.createElement('button');
  calibrate.type = 'button';
  const hints = document.createElement('figcaption');
  const practiceLabel = document.createElement('strong');
  const practice = document.createElement('output');
  practice.className = 'gesture-practice';
  hints.append(practiceLabel, practice, caption, calibrate);
  guide.append(frame, hints);
  panel.append(title, mode, toggle, instructions, privacy, guide, feedback);
  const sliders = dialog.querySelector('.settings-sliders');
  if (sliders) sliders.before(panel);
  else dialog.append(panel);

  const indicator = document.createElement('div');
  indicator.className = 'gesture-hud';
  indicator.dataset.noI18n = '';
  indicator.hidden = true;
  hud.append(indicator);

  const shortcut = document.createElement('button');
  shortcut.className = 'gesture-range-setup';
  shortcut.dataset.noI18n = '';
  shortcut.type = 'button';
  const rangeIntro = document.querySelector('.range-intro');
  rangeIntro?.append(shortcut);
  shortcut.onclick = () => {
    document.getElementById('settings-lobby')?.click();
    if (dialog.hasAttribute('open')) (mode.disabled ? toggle : mode).focus();
  };

  let status: GestureStatus = 'off';
  let detail = '';
  const active = () => status === 'starting' || status === 'searching' || status === 'tracking';
  const selected = (): GestureMode => mode.value === 'ability' ? 'ability' : 'aim';
  const renderPractice = () => {
    practiceLabel.textContent = bilingual('试做手势', 'Try a gesture');
    practice.hidden = calibration.phase !== 'idle' || status !== 'tracking';
    const text = result === 'firing' ? bilingual('已识别开火。分开食指和中指即可停火。', 'Fire recognized. Spread your index and middle fingers to stop.')
      : result === 'released' ? bilingual('已停火。再次并拢双指可重试。', 'Fire stopped. Bring the two fingers together to try again.')
      : result === 'cast' ? bilingual('已识别技能。收拢手指可重试。', 'Ability recognized. Relax your fingers to repeat.')
      : result === 'delayed' ? bilingual('识别画面有延迟，请等画面跟上再试。', 'Tracking is delayed. Try again when the preview catches up.')
      : selected() === 'aim' ? bilingual('先张开右手，再收起无名指和小指，伸直并拢食指和中指试开火。', 'Start with an open right hand. Curl your ring and little fingers, then point with your index and middle fingers together.')
      : bilingual('先收拢左手手指，再摊掌停留片刻。', 'Relax your left fingers, then open your palm and hold briefly.');
    practice.dataset.result = result;
    if (practice.textContent !== text) practice.textContent = text;
  };
  const resetPractice = () => {
    practiceAim.reset();
    practiceAbility.reset();
    result = 'ready';
    lastCast = -Infinity;
  };
  const render = () => {
    const aim = selected() === 'aim';
    title.textContent = bilingual('摄像头手势控制', 'Camera gestures');
    mode.disabled = active();
    aimOption.textContent = bilingual('右手瞄准与开火', 'Right hand · aim and fire');
    abilityOption.textContent = bilingual('左手释放角色技能', 'Left hand · hero ability');
    instructions.textContent = aim ? bilingual(
      '左手用移动键走位。先张开右手，掌心移得越远，视角转得越多。手停，视角就停。想换起点时，把手移出画面再放回。收起无名指和小指，伸直并拢食指和中指开火。分开双指停火。',
      'Move with your keyboard. Start with an open right hand. Move your palm farther to turn farther. Hold still to stop turning. Move your hand out of view and back in to set a new starting point. Curl your ring and little fingers, then point with your index and middle fingers together to fire. Spread them to stop.',
    ) : bilingual(
      '鼠标瞄准和开火。先让摄像头看到放松的左手，再摊开手掌稍作停留，朝准星方向施放角色技能。下一次施放前先收拢手指。',
      'Aim and fire with your mouse. Show your relaxed left hand, then open your palm and hold briefly to use your hero ability. Relax your fingers before the next cast.',
    );
    privacy.textContent = bilingual('摄像头画面仅在本机处理。在此试做手势不会触发对局操作。', 'Camera images stay on this device. Gestures in this panel are practice inputs.');
    shortcut.textContent = bilingual('设置摄像头手势', 'Set up camera gestures');
    toggle.textContent = status === 'starting' ? bilingual('取消启动', 'Cancel start')
      : active() ? bilingual('关闭摄像头', 'Turn off camera')
      : status === 'error' ? bilingual('重新启用摄像头', 'Retry camera')
      : bilingual('启用摄像头', 'Enable camera');
    panel.dataset.state = status;
    const messages: Record<GestureStatus, string> = {
      off: '',
      starting: bilingual('正在启动手势识别。若浏览器询问，请允许使用摄像头。', 'Starting hand tracking. Allow camera access if prompted.'),
      searching: aim ? bilingual('请张开右手，在想作为瞄准起点的位置入镜。', 'Show your open right hand where you want to start aiming.')
        : bilingual('请将收拢手指的左手放入画面。', 'Show your left hand with your fingers relaxed.'),
      tracking: bilingual('已跟踪操作手。', 'Control hand tracked.'),
      error: cameraProblem(detail),
    };
    feedback.hidden = status === 'off';
    feedback.textContent = messages[status];
    guide.hidden = status !== 'searching' && status !== 'tracking';
    if (status !== 'tracking') clearHand();
    calibrate.hidden = !aim;
    calibrate.disabled = status !== 'tracking' && calibration.phase === 'idle';
    calibrate.textContent = calibration.phase === 'idle' ? bilingual('校准双指开火', 'Calibrate two-finger fire') : bilingual('取消校准', 'Cancel calibration');
    caption.textContent = calibration.phase === 'spread' ? bilingual('校准 1/2 · 收起无名指和小指，食指和中指伸成 V 字，保持半秒。', 'Calibration 1/2 · Curl your ring and little fingers. Make a V with your index and middle fingers and hold for half a second.')
      : calibration.phase === 'joined' ? bilingual('校准 2/2 · 保持手指伸直，把 V 字合拢，保持半秒。', 'Calibration 2/2 · Bring the V together. Keep both fingers straight and hold for half a second.')
      : aim && calibrated ? bilingual('双指开火已校准。', 'Two-finger fire is calibrated.') : '';
    caption.hidden = !caption.textContent;
    practiceLabel.hidden = status !== 'tracking' || calibration.phase !== 'idle';
    renderPractice();
    indicator.hidden = status === 'off';
    indicator.dataset.state = status;
    indicator.textContent = status === 'error' ? bilingual('手势已停止 · Esc 打开菜单', 'Gestures stopped · Esc for menu')
      : status === 'searching' ? aim ? bilingual('张开右手入镜，设置瞄准起点', 'Show your open right hand to set the aim origin') : bilingual('请将放松的左手放入画面', 'Show your relaxed left hand')
      : status === 'tracking' ? aim ? bilingual('手势瞄准中', 'Hand aiming') : bilingual('左手技能手势', 'Left-hand ability')
      : status === 'starting' ? bilingual('手势识别启动中…', 'Starting hand tracking…') : '';
  };
  calibrate.onclick = () => {
    resetPractice();
    if (calibration.phase === 'idle') calibration.start();
    else calibration.cancel();
    render();
  };
  mode.onchange = () => {
    try { localStorage.setItem(modeKey, selected()); } catch { /* The active selection still works. */ }
    resetPractice();
    render();
  };
  toggle.onclick = () => onToggle(!active(), selected());
  const clearDot = () => { clearHand(); calibration.cancel(); resetPractice(); render(); };
  dialog.addEventListener('close', clearDot);
  render();
  const unsubscribe = onLanguageChange(render);
  return {
    setStatus(next: GestureStatus, reason = '') {
      if (status === next && detail === reason) return;
      if (next !== 'tracking') resetPractice();
      if (next === 'off' || next === 'error') calibration.cancel();
      status = next;
      detail = reason;
      render();
    },
    showPreview(video: HTMLVideoElement) {
      video.setAttribute('aria-hidden', 'true');
      frame.prepend(video);
      video.addEventListener('loadedmetadata', () => {
        if (video.videoHeight) frame.style.aspectRatio = String(video.videoWidth / video.videoHeight);
      }, { once: true });
    },
    setHand(points: readonly HandPoint[] | null, aspect: number, timestamp: number, world?: readonly {x: number; y: number; z: number}[]) {
      if (guide.hidden || !dialog.hasAttribute('open')) return;
      if (calibration.phase !== 'idle') {
        const phase = calibration.phase;
        const profile = calibration.sample(points ? measureFingerGun(points, aspect, world) : undefined, timestamp);
        if (profile) { calibrated = true; practiceAim.thresholds = profile; onCalibrated(profile); saveFingerGun(profile); }
        if (phase !== calibration.phase) render();
      } else if (points && status === 'tracking') {
        const now = performance.now(), latency = now - timestamp;
        const previous = result;
        if (!Number.isFinite(latency) || latency < 0 || latency > MAX_HAND_CAPTURE_AGE_MS) {
          resetPractice();
          result = 'delayed';
        } else {
          const timeout = handFrameTimeout(latency);
          if (selected() === 'aim') {
            practiceAim.update(points, now, aspect, world, timeout, timestamp);
            const hand = practiceAim.sample(now, timeout);
            if (hand.fireHeld) result = 'firing';
            else if (!hand.tracking || previous === 'delayed') result = 'ready';
            else if (previous === 'firing') result = 'released';
          } else {
            if (practiceAbility.update(points, timestamp, aspect, world, timeout)) lastCast = timestamp;
            result = timestamp - lastCast < 1000 ? 'cast' : 'ready';
          }
        }
        if (result !== previous) renderPractice();
      }
      if (pen === undefined) pen = skeleton.getContext('2d');
      if (!pen) return;
      const height = Math.round(skeleton.width / aspect);
      if (height > 0 && height < 2048 && skeleton.height !== height) skeleton.height = height;
      frame.style.aspectRatio = String(skeleton.width / skeleton.height);
      clearHand();
      if (points?.length !== 21) return;
      const xy = points.map(p => [(1 - p.x) * skeleton.width, p.y * skeleton.height]);
      pen.strokeStyle = '#85e5d0';
      pen.lineWidth = 2.5;
      for (const finger of fingers) {
        pen.beginPath();
        pen.moveTo(xy[finger[0]][0], xy[finger[0]][1]);
        for (let n = 1; n < finger.length; n++) {
          const [x, y] = xy[finger[n]];
          pen.lineTo(x, y);
        }
        pen.stroke();
      }
      pen.fillStyle = '#fff4ce';
      for (const i of [4,8,12,16,20]) {
        pen.beginPath();
        pen.arc(xy[i][0], xy[i][1], 3.5, 0, Math.PI * 2);
        pen.fill();
      }
    },
    dispose() {
      dialog.removeEventListener('close', clearDot);
      unsubscribe();
      panel.remove();
      indicator.remove();
      shortcut.remove();
    },
  };
}
