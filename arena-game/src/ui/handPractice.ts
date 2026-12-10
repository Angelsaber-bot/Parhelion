import { bilingual as tr } from '../../../shared-client/i18n/i18n.ts';
import { MovementHand, dualDefaults, type Centers } from '../input/dualHand.ts';
import { measureAimPalm, GestureAim, HAND_FRAME_TIMEOUT_MS } from '../input/gestureAim.ts';
import { classifyPose, loadFourFingers, measureFourFingers, poseSignature, type HandPose, type PoseTemplates } from '../input/gestureFourFingers.ts';
import type { TrackedHand } from '../input/handTracking.ts';

type Side = 'Left' | 'Right';
type Step = { side: Side; pose: HandPose };
type Profile = ReturnType<typeof initialProfile>;
function initialProfile() {
  return { stick: { ...dualDefaults }, centers: undefined as Centers | undefined,
    Left: {} as PoseTemplates, Right: {} as PoseTemplates, fire: loadFourFingers() };
}
export type CameraProfile = Profile;
const rightSteps: Step[] = (['open','joined','fist','thumbUp'] as const).map(pose => ({ side: 'Right', pose }));
const leftSteps: Step[] = (['open','fist','victory','thumbUp','indexUp'] as const).map(pose => ({ side: 'Left', pose }));
const sideLabel = (side: Side) => side === 'Left' ? tr('左手','Left') : tr('右手','Right');

export function poseLabel(pose: HandPose) {
  switch (pose) {
    case 'open': return tr('张开手掌', 'Open palm');
    case 'joined': return tr('四指并拢', 'Four fingers together');
    case 'fist': return tr('握拳', 'Closed fist');
    case 'victory': return tr('胜利手势', 'V sign');
    case 'thumbUp': return tr('竖起拇指', 'Thumbs up');
    case 'indexUp': return tr('食指朝上', 'Index up');
    case 'unknown': return tr('未识别', 'Unrecognized');
  }
}

export function mountHandPractice(onProfile: (profile: Profile) => void) {
  const box = document.createElement('section');
  box.className = 'hand-studio';
  const live = document.createElement('output');
  const knobs = document.createElement('div');
  knobs.className = 'stick-settings';
  const start = document.createElement('button'), download = document.createElement('button');
  start.type = download.type = 'button';
  const prompt = document.createElement('p');
  const edgeLabel = document.createElement('label'), boundary = document.createElement('input');
  boundary.type = 'checkbox';
  boundary.checked = true;
  const edgeText = document.createTextNode('');
  edgeLabel.append(boundary, edgeText);
  const profiles = { single: initialProfile(), dual: initialProfile() };
  const movement = new MovementHand(), aim = new GestureAim();
  let dual = false, profile = profiles.single;
  let steps: Step[] = [], index = -1, complete = false;
  let samples: { sig: NonNullable<ReturnType<typeof poseSignature>>; x: number; y: number; gap: number }[] = [];
  let draft = initialProfile(), openGap = 0;
  let seen = -Infinity, began = 0, fps = 0, ads = false;
  let latest: TrackedHand | null = null, sampleAspect = 1;
  const ranges = ([
    ['deadZone', .012, .055, .001, '死区', 'Dead zone'],
    ['hysteresis', .1, .65, .05, '迟滞', 'Hysteresis'],
    ['smoothing', 0, 120, 5, '平滑', 'Smoothing'],
  ] as const).map(([key, min, max, step, zh, en]) => {
    const label = document.createElement('label'), name = document.createElement('span'), slider = document.createElement('input');
    slider.type = 'range'; slider.min = String(min); slider.max = String(max); slider.step = String(step);
    slider.oninput = () => { profile.stick[key] = slider.valueAsNumber; movement.settings = profile.stick; onProfile(profile); render(); };
    label.append(name, slider); knobs.append(label);
    return { key, zh, en, name, slider };
  });
  box.append(live, knobs, edgeLabel, start, prompt, download);
  function apply() {
    movement.settings = profile.stick;
    movement.calibrated = profile.centers?.Left;
    movement.templates = profile.Left;
    aim.templates = profile.Right;
    aim.thresholds = profile.fire;
    onProfile(profile);
  }
  function clear() {
    index = -1; samples = []; latest = null;
    movement.reset(); aim.reset(); ads = false; seen = -Infinity; fps = 0; live.textContent = '';
  }
  function render() {
    knobs.hidden = edgeLabel.hidden = live.hidden = !dual;
    for (const { key, zh, en, name, slider } of ranges) {
      slider.value = String(profile.stick[key]);
      name.textContent = tr(zh, en) + ' ' + (key === 'smoothing' ? profile.stick[key] + ' ms' : Math.round(profile.stick[key] * 1000) / 10 + '%');
    }
    edgeText.textContent = tr(' 边缘提示', ' Edge guidance');
    start.textContent = index < 0 ? tr('引导校准所有姿势', 'Calibrate all poses') : tr('取消校准', 'Cancel calibration');
    const step = steps[index];
    prompt.textContent = step ? (index + 1) + '/' + steps.length + ' · ' + sideLabel(step.side) + ' · ' + poseLabel(step.pose) +
      (dual && index === 0 ? tr(' · 双掌自然张开放在舒适位置，保持半秒。', ' · Hold both palms open at their resting positions for half a second.')
        : tr(' · 保持半秒。', ' · Hold for half a second.')) : complete ? tr('姿势校准已完成。','Pose calibration complete.') : '';
    prompt.hidden = !prompt.textContent;
    download.hidden = !step;
    download.disabled = !latest;
    download.textContent = tr('导出当前标签的关键点', 'Export landmarks with this label');
  }
  start.onclick = () => {
    if (index >= 0) { index = -1; }
    else {
      steps = dual ? [...leftSteps, ...rightSteps] : [...rightSteps, { side: 'Right', pose: 'victory' }];
      index = 0; draft = initialProfile(); complete = false;
    }
    latest = null; samples = []; render();
  };
  download.onclick = () => {
    const step = steps[index];
    if (!step || !latest || performance.now() - seen > HAND_FRAME_TIMEOUT_MS) return;
    const blob = new Blob([JSON.stringify({ version: 1, ...step, aspect: sampleAspect, ...latest })], { type: 'application/json' });
    const url = URL.createObjectURL(blob), link = document.createElement('a');
    link.href = url; link.download = 'arena-' + step.side + '-' + step.pose + '.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  function frame(left: TrackedHand | null, right: TrackedHand | null, t: number, aspect: number) {
    const age = performance.now() - t;
    const dt = t - seen;
    if (dt > HAND_FRAME_TIMEOUT_MS || dt <= 0 || age < 0 || age > HAND_FRAME_TIMEOUT_MS) {
      movement.reset(); aim.reset(); samples = []; fps = 0;
    }
    if (age > HAND_FRAME_TIMEOUT_MS || age < 0) left = right = null;
    if (dt > 0 && dt < 1000) fps = fps ? .8 * fps + .2 * 1000 / dt : 1000 / dt;
    seen = t;
    if (dual) {
      if (movement.update(left, t, aspect) === 'victory') ads = !ads;
      aim.update(right?.points ?? null, t, aspect, right?.world);
      const direction = (movement.mz > 0 ? '↑' : movement.mz < 0 ? '↓' : '') + (movement.mx > 0 ? '→' : movement.mx < 0 ? '←' : '');
      const edge = boundary.checked && [left, right].some(hand => hand?.points.some(p => p.x < .045 || p.x > .955 || p.y < .045 || p.y > .955));
      live.textContent = sideLabel('Left') + ' · ' + (left ? poseLabel(movement.pose) : '—') + ' ' + (direction || '•') + '  /  ' +
        sideLabel('Right') + ' · ' + (right ? poseLabel(aim.pose) : '—') + '  /  ' + (ads ? tr('开镜','ADS on') : tr('腰射','ADS off')) +
        '  /  ' + Math.round(fps) + ' FPS · ' + Math.round(age) + ' ms' + (edge ? tr(' · 将手移回画面内',' · Move inward') : '');
    }
    const step = steps[index];
    if (!step) return;
    latest = step.side === 'Left' ? left : right;
    sampleAspect = aspect;
    download.disabled = !latest;
    const palm = latest && measureAimPalm(latest.points, aspect);
    const sig = latest && poseSignature(latest.points, aspect, latest.world);
    const geometry = latest && measureFourFingers(latest.points, aspect, latest.world);
    const pose = classifyPose(geometry || undefined, profile.fire);
    const otherPalm = right && measureAimPalm(right.points, aspect);
    const centering = dual && index === 0;
    const valid = step.pose === 'joined' ? geometry?.fingersReady && geometry.thumbApart && geometry.gap < Math.min(.48, openGap - .14) : pose === step.pose;
    if (!valid || !palm || !sig || !geometry || (centering && (!otherPalm || !right ||
        classifyPose(measureFourFingers(right.points, aspect, right.world), profile.fire) !== 'open'))) { samples = []; return; }
    if (samples[0] && (Math.hypot(palm.x - samples[0].x, (palm.y - samples[0].y) / aspect) > .028 || samples[0].sig.spatial !== sig.spatial)) samples = [];
    if (!samples.length) began = t;
    samples.push({ sig, x: palm.x, y: palm.y, gap: geometry.gap });
    if (t - began < 500 || samples.length < 4) return;
    const mean = (value: (s: typeof samples[number]) => number) => samples.reduce((sum, s) => sum + value(s), 0) / samples.length;
    draft[step.side][step.pose] = { spatial: sig.spatial, values: sig.values.map((_, i) => mean(s => s.sig.values[i])) };
    if (centering && otherPalm) draft.centers = { Left: { x: mean(s => s.x), y: mean(s => s.y) }, Right: { x: otherPalm.x, y: otherPalm.y } };
    if (step.side === 'Right' && step.pose === 'open') openGap = mean(s => s.gap);
    if (step.pose === 'joined') {
      const gap = mean(s => s.gap), range = openGap - gap;
      const close = Math.min(.48, Math.max(.18, gap + .22 * range));
      draft.fire = { close, release: Math.min(.70, Math.max(close + .08, gap + .52 * range)) };
    }
    samples = []; latest = null;
    if (++index === steps.length) {
      Object.assign(profile, { Left: draft.Left, Right: draft.Right, centers: draft.centers, fire: draft.fire });
      complete = true; index = -1; apply();
    }
    render();
  }
  return { box, frame, render, clear, boundary, get centers() { return profile.centers; },
    setMode(isDual: boolean) {
      clear(); dual = isDual; profile = dual ? profiles.dual : profiles.single; complete = !!profile.Right.open;
      apply(); render();
    },
    setFire(fire: Profile['fire']) { profile.fire = fire; aim.thresholds = fire; },
    expire(now: number) {
      if (Number.isFinite(seen) && now - seen > HAND_FRAME_TIMEOUT_MS) {
        movement.reset(); aim.reset(); samples = []; latest = null; download.disabled = true; seen = -Infinity;
        live.textContent = tr('等待手部追踪','Waiting for hands');
      }
    },
  };
}
