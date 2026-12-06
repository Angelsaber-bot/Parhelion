import { PinchCalibration, pinchRatio, savePinch, type PinchThresholds, type HandPoint } from '../player/gesturePinch.ts';
import { bilingual, onLanguageChange } from '../../../shared-client/i18n.ts';
import './gestureControls.css';

export type GestureStatus = 'off' | 'starting' | 'searching' | 'tracking' | 'error';
export type GestureMode = 'aim' | 'ability';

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

export function mountGestureControls(dialog: HTMLElement, hud: HTMLElement, onToggle: (enabled: boolean, mode: GestureMode) => void, onCalibrated: (profile: PinchThresholds) => void) {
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
  const pen = skeleton.getContext('2d');
  const fingers = [[0,1,2,3,4],[0,5,6,7,8],[5,9,10,11,12],[9,13,14,15,16],[13,17,18,19,20],[17,0]];
  const clearHand = () => pen?.clearRect(0, 0, skeleton.width, skeleton.height);
  const caption = document.createElement('p');
  caption.setAttribute('role', 'status');
  const calibration = new PinchCalibration();
  let calibrated = false;
  const calibrate = document.createElement('button');
  calibrate.type = 'button';
  const hints = document.createElement('div');
  hints.append(caption, calibrate);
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
  const render = () => {
    const aim = selected() === 'aim';
    title.textContent = bilingual('摄像头手势控制', 'Camera gestures');
    mode.disabled = active();
    aimOption.textContent = bilingual('右手瞄准与开火', 'Right hand · aim and fire');
    abilityOption.textContent = bilingual('左手释放角色技能', 'Left hand · hero ability');
    instructions.textContent = aim ? bilingual(
      '左手用移动键走位。张开右手移动掌心来瞄准，停在识别区域边缘可持续转向。拇指和食指捏合开火，松开停火。',
      'Move with your keyboard. Open your right hand and move your palm to aim. Hold at the edge to keep turning. Pinch thumb and index finger to fire, then release to stop.',
    ) : bilingual(
      '鼠标瞄准和开火。先让摄像头看到放松的左手，再摊开手掌稍作停留，朝准星方向施放角色技能。下一次施放前先收拢手指。',
      'Aim and fire with your mouse. Show your relaxed left hand, then open your palm and hold briefly to use your hero ability. Relax your fingers before the next cast.',
    );
    privacy.textContent = bilingual('摄像头画面仅在本机处理。', 'Camera images are processed on this device.');
    shortcut.textContent = bilingual('设置摄像头手势', 'Set up camera gestures');
    toggle.textContent = status === 'starting' ? bilingual('取消启动', 'Cancel start')
      : active() ? bilingual('关闭摄像头', 'Turn off camera')
      : status === 'error' ? bilingual('重新启用摄像头', 'Retry camera')
      : bilingual('启用摄像头', 'Enable camera');
    panel.dataset.state = status;
    const messages: Record<GestureStatus, string> = {
      off: '',
      starting: bilingual('正在启动手势识别。若浏览器询问，请允许使用摄像头。', 'Starting hand tracking. Allow camera access if prompted.'),
      searching: aim ? bilingual('请将右手放入画面中央，张开拇指与食指。', 'Show your right hand in the center of the frame, with thumb and index finger apart.')
        : bilingual('请将收拢手指的左手放入画面。', 'Show your left hand with your fingers relaxed.'),
      tracking: aim ? bilingual('已识别右手。', 'Right hand detected.') : bilingual('已识别左手。', 'Left hand detected.'),
      error: cameraProblem(detail),
    };
    feedback.hidden = status === 'off';
    feedback.textContent = messages[status];
    guide.hidden = status !== 'searching' && status !== 'tracking';
    if (status !== 'tracking') clearHand();
    calibrate.hidden = !aim;
    calibrate.textContent = calibration.phase === 'idle' ? bilingual('校准捏合', 'Calibrate pinch') : bilingual('取消校准', 'Cancel calibration');
    caption.textContent = calibration.phase === 'open' ? bilingual('张开拇指与食指，保持半秒。', 'Spread your thumb and index finger. Hold for half a second.')
      : calibration.phase === 'pinch' ? bilingual('轻捏拇指与食指，保持半秒。', 'Touch thumb to index finger. Hold for half a second.')
      : aim && calibrated ? bilingual('捏合已校准。', 'Pinch calibrated.')
      : bilingual('先单独举起操作手，确认指尖骨架跟随你的动作。', 'Raise just your control hand. Check that the fingertips follow your movements.');
    indicator.hidden = status === 'off';
    indicator.dataset.state = status;
    indicator.textContent = status === 'error' ? bilingual('手势已停止 · Esc 打开菜单', 'Gestures stopped · Esc for menu')
      : status === 'searching' ? aim ? bilingual('请张开右手并放入画面中央', 'Center your open right hand') : bilingual('请将放松的左手放入画面', 'Show your relaxed left hand')
      : status === 'tracking' ? aim ? bilingual('手势瞄准中', 'Hand aiming') : bilingual('左手技能手势', 'Left-hand ability')
      : status === 'starting' ? bilingual('手势识别启动中…', 'Starting hand tracking…') : '';
  };
  calibrate.onclick = () => {
    if (calibration.phase === 'idle') calibration.start();
    else calibration.cancel();
    render();
  };
  mode.onchange = render;
  toggle.onclick = () => onToggle(!active(), selected());
  const clearDot = () => { clearHand(); calibration.cancel(); render(); };
  dialog.addEventListener('close', clearDot);
  render();
  const unsubscribe = onLanguageChange(render);
  return {
    setStatus(next: GestureStatus, reason = '') {
      if (status === next && detail === reason) return;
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
    setHand(points: readonly HandPoint[] | null, aspect: number, timestamp: number, world?: readonly HandPoint[]) {
      if (guide.hidden || !dialog.hasAttribute('open') || !pen) return;
      if (calibration.phase !== 'idle') {
        const phase = calibration.phase;
        const profile = calibration.sample(points ? pinchRatio(points, aspect, world) : NaN, timestamp);
        if (profile) { calibrated = true; onCalibrated(profile); savePinch(profile); }
        if (phase !== calibration.phase) render();
      }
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
        finger.forEach((i, n) => n ? pen.lineTo(xy[i][0], xy[i][1]) : pen.moveTo(xy[i][0], xy[i][1]));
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
