import { mountCameraSelector } from './cameraSelector.ts';
import { candidateText, mountHandPractice, poseLabel, type CameraProfile } from './handPractice.ts';
import type { TrackedHand } from '../input/handTracking.ts';
import { DEFAULT_FOUR_FINGERS, loadFourFingers, FourFingerCalibration, measureFourFingers, type FourFingerThresholds, type HandPoint, type HandPose } from '../input/gestureFourFingers.ts';
import { GestureAim, GESTURE_ADS_LOSS_MS, handFrameTimeout, MAX_HAND_CAPTURE_AGE_MS } from '../input/gestureAim.ts';
import { bilingual, onLanguageChange } from '../../../shared-client/i18n/i18n.ts';
import './gestureControls.css';

export type GestureStatus = 'off' | 'starting' | 'searching' | 'tracking' | 'error';
type PracticeResult = 'ready' | 'firing' | 'released' | 'delayed' | 'fist' | 'victory' | 'thumbUp';

const poses = ['open', 'joined', 'fist', 'victory', 'thumbUp'] as const;
function adsLabel(enabled: boolean) {
  return enabled ? bilingual('开镜已开启', 'ADS on') : bilingual('开镜已关闭', 'ADS off');
}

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

export function mountGestureControls(dialog: HTMLElement, hud: HTMLElement, onToggle: (enabled: boolean, dual: boolean) => void, onCalibrated: (profile: FourFingerThresholds) => void, onProfile?: (profile: CameraProfile) => void) {
  const panel = document.createElement('section');
  panel.className = 'gesture-settings';
  panel.dataset.noI18n = '';
  panel.setAttribute('aria-labelledby', 'gesture-heading');
  const title = document.createElement('h3');
  title.id = 'gesture-heading';
  const toggle = document.createElement('button');
  toggle.id = 'gesture-camera-toggle';
  toggle.type = 'button';
  toggle.setAttribute('aria-describedby', 'gesture-instructions gesture-privacy');
  let dual = false;
  const studio = mountHandPractice(profile => {
    practiceAim.thresholds = profile.fire;
    practiceAim.templates = profile.Right;
    onProfile?.(profile);
    render();
  });
  const selector = document.createElement('div');
  selector.className = 'gesture-modes';
  selector.setAttribute('role', 'group');
  const modes = ['keyboard', 'right', 'dual'] as const;
  const buttons = modes.map(mode => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.mode = mode;
    button.onclick = () => {
      if (active() && mode === (dual ? 'dual' : 'right')) return;
      dual = mode === 'dual';
      studio.setMode(dual);
      onToggle(mode !== 'keyboard', dual);
      render();
    };
    selector.append(button);
    return button;
  });
  const instructions = document.createElement('p');
  const guideText = document.createElement('div');
  guideText.id = 'gesture-instructions';
  const bindings = document.createElement('dl');
  bindings.className = 'gesture-bindings';
  bindings.id = 'gesture-bindings';
  const rows = poses.map(pose => {
    const name = document.createElement('dt'), action = document.createElement('dd');
    bindings.append(name, action);
    return { pose, name, action };
  });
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
  const calibration = new FourFingerCalibration();
  const practiceAim = new GestureAim();
  practiceAim.thresholds = loadFourFingers();
  let calibrated = practiceAim.thresholds.close !== DEFAULT_FOUR_FINGERS.close || practiceAim.thresholds.release !== DEFAULT_FOUR_FINGERS.release;
  let result: PracticeResult = 'ready';
  const calibrate = document.createElement('button');
  calibrate.type = 'button';
  const hints = document.createElement('figcaption');
  const practiceLabel = document.createElement('strong');
  const practice = document.createElement('output');
  practice.className = 'gesture-practice';
  hints.append(practiceLabel, practice, caption, calibrate);
  guide.append(frame, hints);
  guideText.append(instructions, bindings);
  const camera = mountCameraSelector(() => { if (active()) onToggle(true, dual); });
  panel.append(title, toggle, selector, camera.box, guideText, privacy, guide, studio.box, feedback);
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
  document.getElementById('gesture-range-entry')?.append(shortcut);
  shortcut.onclick = () => {
    document.getElementById('settings-lobby')?.click();
    if (dialog.hasAttribute('open')) toggle.focus();
  };

  let status: GestureStatus = 'off';
  let detail = '';
  const active = () => status === 'starting' || status === 'searching' || status === 'tracking';
  let practiceADS = false, lastPracticeHand = -Infinity;
  let practiceExpires = Infinity;
  let livePose: HandPose = 'unknown', liveADS = false;
  const renderPractice = () => {
    practiceLabel.textContent = bilingual('试做手势', 'Try a gesture');
    practice.hidden = dual || calibration.phase !== 'idle' || status !== 'tracking';
    const note = result === 'delayed' ? bilingual('识别延迟', 'Tracking delayed')
      : result === 'firing' ? bilingual('四指并拢 · 已识别开火', 'Four fingers together · Fire recognized')
      : poseLabel(practiceAim.pose);
    const text = note + ' · ' + adsLabel(practiceADS) + candidateText(practiceAim.assessment);
    for (const { pose, name } of rows) name.classList.toggle('recognized', !practice.hidden && pose === practiceAim.pose);
    practice.dataset.result = result;
    if (practice.textContent !== text) practice.textContent = text;
  };
  const resetPractice = () => {
    practiceAim.reset();
    practiceExpires = Infinity;
    result = 'ready';
  };
  const render = () => {
    title.textContent = bilingual('控制方式', 'Control mode');
    selector.setAttribute('aria-label', title.textContent);
    const labels = [bilingual('键盘和鼠标','Keyboard & mouse'), bilingual('键盘和右手','Keyboard & right hand'), bilingual('双手 · 实验性','Dual hands · Experimental')];
    buttons.forEach((button, i) => {
      button.textContent = labels[i];
      button.setAttribute('aria-pressed', String(i === (active() ? (dual ? 2 : 1) : 0)));
    });
    if (active() && !studio.box.parentElement) feedback.before(studio.box);
    if (!active()) studio.box.remove();
    studio.render();
    calibrate.hidden = practiceLabel.hidden = practice.hidden = dual;
    instructions.textContent = bilingual(
      '先张开右手入镜。轻移掌心微调准星，停手即停。默认灵敏度下，横扫约 28% 的画面宽度可转身约 180°。手移出画面后再张开放回，可重设起点。',
      'Start with your right palm open. Use small movements to fine-tune your aim. At default hip-fire sensitivity, swiping sideways across about 28% of the view turns you roughly 180°. Hold still to stop turning. Move your hand out of view and back in with your palm open to set a new starting point.',
    );
    if (dual) instructions.textContent = bilingual(
      '左手自然张掌停稳后，以所选摇杆移动。四指伸直并拢、拇指分开即可急停；再次张掌停稳可重设中位。握拳冲刺，V 字切换开镜，竖拇指换枪，单独竖食指施放英雄技能。右手控制瞄准、开火、投掷和装填。',
      'Rest your open left palm to center the selected joystick. Join four straight fingers with your thumb apart to stop. Spread and hold to recenter. Make a fist to dash, a V to toggle ADS, thumbs up to switch guns, or point your index up to use your hero ability. Aim, fire, throw and reload with your right hand.');
    if (studio.motion.aiming === 'hybrid') instructions.textContent = (dual ? instructions.textContent+' ' : '') +
      bilingual('右手自然张掌停稳，轻移微调；横移超过阈值后保持即可连续转向，回中停止。','Rest your open right palm, move slightly for fine aim, or hold beyond the horizontal threshold to keep turning. Return to center to stop.');
    if (dual && studio.motion.movement === 'wrist') instructions.textContent += bilingual(' 自然掌向为中位，将掌面轻倾向目标方向。',' Rest at your natural wrist angle, then tilt the palm toward the desired direction.');
    const functions = [
      bilingual('五指伸直分开，移动掌心瞄准，立即停火。', 'Spread all five fingers to aim and stop firing.'),
      bilingual('拇指分开，其余四指伸直并拢，保持开火。移动掌心仍可瞄准。', 'Keep your thumb apart and bring your four straight fingers together to fire. Fine-tune or swipe while firing.'),
      bilingual('四指卷入掌心，拇指收拢。稳住后投出已装备的手雷或烟雾弹。', 'Curl four fingers and fold your thumb. Hold steady to throw the equipped grenade or smoke.'),
      bilingual('食指和中指伸直分开，其余两指收起。切换开镜，再做一次退出。', 'Spread your index and middle fingers and curl the ring and little fingers. Toggle ADS and repeat to exit.'),
      bilingual('拇指朝上，其余四指收起。装填一次。', 'Point your thumb upward and curl the other fingers to reload once.'),
    ];
    rows.forEach(({ pose, name, action }, i) => {
      name.textContent = poseLabel(pose);
      name.hidden = action.hidden = dual && pose === 'victory';
      action.textContent = functions[i];
    });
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
      searching: bilingual('请张开右手，在想作为瞄准起点的位置入镜。', 'Show your open right hand where you want to start aiming.'),
      tracking: bilingual('已跟踪右手。', 'Right hand tracked.'),
      error: cameraProblem(detail),
    };
    feedback.hidden = status === 'off';
    feedback.textContent = dual && status === 'tracking' ? bilingual('双手练习','Dual-hand practice')
      : dual && status === 'searching' ? bilingual('双掌自然张开入镜。','Show both open palms at rest.') : messages[status];
    guide.hidden = status !== 'searching' && status !== 'tracking';
    if (status !== 'tracking') clearHand();
    calibrate.disabled = status !== 'tracking' && calibration.phase === 'idle';
    calibrate.textContent = calibration.phase === 'idle' ? bilingual('校准四指开火', 'Calibrate four-finger fire') : bilingual('取消校准', 'Cancel calibration');
    caption.textContent = calibration.phase === 'spread' ? bilingual('校准 1/2 · 张开右手，五指分开，保持半秒。', 'Calibration 1/2 · Spread your right hand wide and hold for half a second.')
      : calibration.phase === 'joined' ? bilingual('校准 2/2 · 食指到小指伸直并拢，保持半秒。', 'Calibration 2/2 · Hold your four fingers straight and together for half a second.')
      : calibrated ? bilingual('四指开火已校准。', 'Four-finger fire is calibrated.') : '';
    caption.hidden = dual || !caption.textContent;
    practiceLabel.hidden = dual || status !== 'tracking' || calibration.phase !== 'idle';
    renderPractice();
    renderHUD();
  };
  let leftPose: HandPose = 'unknown', direction = '•', fps = 0, latency = 0, nearEdge = false, lastCapture = -Infinity;
  const renderHUD = () => {
    indicator.hidden = status === 'off';
    indicator.dataset.state = status;
    if (dual && status === 'tracking') {
      indicator.textContent = bilingual('左手','Left') + ' · ' + poseLabel(leftPose) + ' ' + direction + ' / ' +
        bilingual('右手','Right') + ' · ' + poseLabel(livePose) + ' / ' + adsLabel(liveADS) + ' / ' +
        Math.round(fps) + ' FPS · ' + latency + ' ms' + (nearEdge && studio.boundary.checked ? bilingual(' · 将手移回画面内',' · Move inward') : '');
      return;
    }
    indicator.textContent = status === 'error' ? bilingual('手势已停止 · Esc 打开菜单', 'Gestures stopped · Esc for menu')
      : status === 'searching' ? (dual ? bilingual('双掌张开入镜', 'Show open palms') : bilingual('张开右手入镜', 'Show your open right hand')) + ' · ' + adsLabel(liveADS)
      : status === 'tracking' ? poseLabel(livePose) + ' · ' + adsLabel(liveADS)
      : status === 'starting' ? bilingual('手势识别启动中…', 'Starting hand tracking…') : '';
  };
  calibrate.onclick = () => {
    resetPractice();
    if (calibration.phase === 'idle') calibration.start();
    else calibration.cancel();
    render();
  };
  toggle.onclick = () => { if (!active()) studio.setMode(dual); onToggle(!active(), dual); };
  const clearDot = () => { studio.clear(); clearHand(); calibration.cancel(); resetPractice(); practiceADS = false; render(); };
  dialog.addEventListener('close', clearDot);
  render();
  const unsubscribe = onLanguageChange(render);
  return {
    camera,
    attachCamera(track: MediaStreamTrack, video: HTMLVideoElement) {
      studio.setCamera(camera.attach(track, video));
      calibrated = practiceAim.thresholds.close !== DEFAULT_FOUR_FINGERS.close || practiceAim.thresholds.release !== DEFAULT_FOUR_FINGERS.release;
    },
    setStatus(next: GestureStatus, reason = '') {
      if (status === next && detail === reason) return;
      if (next !== 'tracking') resetPractice();
      if (next === 'off' || next === 'error') {
        camera.clear(); clearHand(); studio.clear(); lastCapture = -Infinity; fps = 0; nearEdge = false;
        calibration.cancel();
        practiceADS = false;
        lastPracticeHand = -Infinity;
      }
      status = next;
      detail = reason;
      render();
    },
    observeDual(points: readonly HandPoint[] | null, left: TrackedHand | null, timestamp: number) {
      const dt = timestamp - lastCapture;
      if (dt > 0 && dt < 1000) fps = fps ? .8 * fps + .2 * 1000 / dt : 1000 / dt;
      lastCapture = timestamp;
      latency = Math.round(performance.now() - timestamp);
      nearEdge = [points, left?.points].some(hand => hand?.some(p => p.x < .045 || p.x > .955 || p.y < .045 || p.y > .955));
      renderHUD();
    },
    updateLive(pose: HandPose, ads: boolean, now: number, left: HandPose = 'unknown', stick = '•') {
      studio.expire(now);
      if (now > practiceExpires) {
        resetPractice();
        result = 'delayed';
        renderPractice();
      }
      if (practiceADS && now - lastPracticeHand >= GESTURE_ADS_LOSS_MS) { practiceADS = false; renderPractice(); }
      if (pose === livePose && ads === liveADS && leftPose === left && direction === stick) return;
      leftPose = left; direction = stick;
      livePose = pose;
      liveADS = ads;
      renderHUD();
    },
    showPreview(video: HTMLVideoElement) {
      video.setAttribute('aria-hidden', 'true');
      frame.prepend(video);
      video.addEventListener('loadedmetadata', () => {
        if (video.videoHeight) frame.style.aspectRatio = String(video.videoWidth / video.videoHeight);
      }, { once: true });
    },
    setHand(points: readonly HandPoint[] | null, aspect: number, timestamp: number, world?: readonly {x: number; y: number; z: number}[], left?: TrackedHand | null, inference?: number) {
      if (guide.hidden || !dialog.hasAttribute('open')) return;
      const now = performance.now(), latency = now - timestamp;
      const fresh = Number.isFinite(latency) && latency >= 0 && latency <= MAX_HAND_CAPTURE_AGE_MS;
      studio.frame(left ?? null, points ? {points: [...points], world: world && [...world]} : null, timestamp, aspect, inference);
      if (!dual && calibration.phase !== 'idle') {
        const phase = calibration.phase;
        const profile = calibration.sample(points && fresh ? measureFourFingers(points, aspect, world) : undefined, timestamp);
        if (profile) { calibrated = true; practiceAim.thresholds = profile; studio.setFire(profile); onCalibrated(profile); }
        if (phase !== calibration.phase) render();
      } else if (!dual && points && status === 'tracking') {
        const previous = result;
        if (!fresh) {
          resetPractice();
          result = 'delayed';
        } else {
          const timeout = handFrameTimeout(latency);
          practiceExpires = now + timeout;
          practiceAim.update(points, now, aspect, world, timeout, timestamp);
          const hand = practiceAim.sample(now, timeout);
          if (practiceAim.measuredHand) lastPracticeHand = now;
          if (practiceAim.takeAction() === 'victory') practiceADS = !practiceADS;
          if (practiceAim.pose === 'fist' || practiceAim.pose === 'victory' || practiceAim.pose === 'thumbUp') result = practiceAim.pose;
          else if (hand.fireHeld) result = 'firing';
          else if (!hand.tracking || previous === 'delayed') result = 'ready';
          else result = previous === 'firing' ? 'released' : 'ready';
        }
        renderPractice();
      }
      if (pen === undefined) pen = skeleton.getContext('2d');
      if (!pen) return;
      const height = Math.round(skeleton.width / aspect);
      if (height > 0 && height < 2048 && skeleton.height !== height) skeleton.height = height;
      frame.style.aspectRatio = String(skeleton.width / skeleton.height);
      clearHand();
      for (const [color, hand] of [['#85e5d0',points], ['#ffc584',left?.points]] as const) {
        if (hand?.length !== 21) continue;
        const xy = hand.map(p => [(1 - p.x) * skeleton.width, p.y * skeleton.height]);
        pen.strokeStyle = color;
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
        pen.fillStyle = color;
        for (const i of [4,8,12,16,20]) {
          pen.beginPath();
          pen.arc(xy[i][0], xy[i][1], 3.5, 0, Math.PI * 2);
          pen.fill();
        }
      }
      if (dual && studio.centers) {
        for (const side of ['Left','Right'] as const) {
          const center = studio.centers[side];
          if (!center) continue;
          pen.strokeStyle = side === 'Left' ? '#ffc584' : '#85e5d0';
          pen.beginPath();
          pen.arc((1 - center.x) * skeleton.width, center.y * skeleton.height, 6, 0, 2 * Math.PI);
          pen.stroke();
        }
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
