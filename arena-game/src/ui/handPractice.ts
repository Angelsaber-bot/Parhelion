import { motionDefaults } from '../input/experimentalMotion.ts';
import { mountGestureLab } from './gestureLab.ts';
import { bilingual as tr } from '../../../shared-client/i18n/i18n.ts';
import { MovementHand, PoseLatch, NeutralHold, stickPalm, dualDefaults, type Centers } from '../input/dualHand.ts';
import { measureAimPalm, GestureAim, handFrameTimeout, MAX_HAND_CAPTURE_AGE_MS, HAND_FRAME_TIMEOUT_MS } from '../input/gestureAim.ts';
import { tolerance, setTolerance, type Tolerance, type assessPose, calibrationSample, DEFAULT_FOUR_FINGERS, loadFourFingers, measureFourFingers, type HandPose, type PoseTemplates } from '../input/gestureFourFingers.ts';
import type { TrackedHand } from '../input/handTracking.ts';

type Side = 'Left' | 'Right';
type Step = { side: Side; pose: Exclude<HandPose,'unknown'> };
type Profile = ReturnType<typeof initialProfile>;
function initialProfile(dual = false) {
  return { motion: { ...motionDefaults }, stick: { ...dualDefaults }, centers: undefined as Centers | undefined,
    Left: {} as PoseTemplates, Right: {} as PoseTemplates, fire: dual ? DEFAULT_FOUR_FINGERS : loadFourFingers() };
}
const profileKey = (dual: boolean, camera = '') => 'arena-hand-profile-v2-' + (dual ? 'dual' : 'single') + (camera ? ':' + camera : '');
export function readCameraProfile(dual: boolean, camera = ''): Profile {
  const result = initialProfile(dual);
  try {
    const saved = JSON.parse(localStorage.getItem(profileKey(dual, camera)) ?? localStorage.getItem(profileKey(dual)) ?? 'null');
    if (!saved) return result;
    for (const side of ['Left','Right'] as const) {
      for (const pose of ['open','joined','victory','fist','thumbUp','indexUp'] as const) {
        const examples = saved[side]?.[pose];
        if (Array.isArray(examples) && examples.length === 2 && examples.every(s =>
          typeof s?.spatial === 'boolean' && Array.isArray(s.values) && s.values.length === 26 &&
          s.values.every(Number.isFinite))) result[side][pose] = examples;
      }
    }
    const c = saved.centers?.Left;
    if (c && c.x >= 0 && c.x <= 1 && c.y >= 0 && c.y <= 1 && c.size >= .025 && c.size <= .65)
      result.centers = { Left: c };
    const motion = saved.motion;
    if (motion?.movement === 'wrist' || motion?.movement === 'micro') result.motion.movement = motion.movement;
    if (motion?.aiming === 'hybrid') result.motion.aiming = 'hybrid';
    for (const [key,min,max] of [['angle',5,30],['sensitivity',.25,3],['maxSpeed',45,540],['turnZone',.15,.8]] as const) {
      const value = motion?.[key];
      if (Number.isFinite(value) && value >= min && value <= max) result.motion[key] = value;
    }
    const f = saved.fire;
    if (f && f.close >= .18 && f.close <= .48 && f.release >= f.close+.07 && f.release <= .70) result.fire = f;
    for (const [key,min,max] of [['deadZone',.012,.055],['hysteresis',.1,.65],['smoothing',0,120]] as const) {
      const value = saved.stick?.[key];
      if (Number.isFinite(value) && value >= min && value <= max) result.stick[key] = value;
    }
  } catch { /* Local storage may be unavailable. */ }
  return result;
}
export function saveCameraProfile(dual: boolean, profile: Profile, camera = '') {
  try { localStorage.setItem(profileKey(dual, camera), JSON.stringify(profile)); } catch { /* Session profile remains active. */ }
}
export type CameraProfile = Profile;
const rightSteps: Step[] = (['open','joined','fist','thumbUp'] as const).map(pose => ({ side: 'Right', pose }));
const leftSteps: Step[] = (['open','fist','victory','thumbUp','indexUp'] as const).map(pose => ({ side: 'Left', pose }));
const sideLabel = (side: Side) => side === 'Left' ? tr('左手','Left') : tr('右手','Right');

export function candidateText(result?: ReturnType<typeof assessPose>) {
  return result ? ' · ' + tr('候选','Candidate') + ' ' + poseLabel(result.candidate) + ' ' + result.score.toFixed(2) : '';
}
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
  let camera = '';
  let profiles = { single: readCameraProfile(false), dual: readCameraProfile(true) };
  const quick = document.createElement('details'), summary = document.createElement('summary');
  quick.append(summary);
  const centerButton = document.createElement('button');
  centerButton.type = 'button';
  const neutral = new NeutralHold();
  let recenter = false;
  let reference: { view: number[]; size: number } | undefined;
  type Geometry = NonNullable<ReturnType<typeof measureFourFingers>>;
  const movement = new MovementHand(), aim = new GestureAim();
  let dual = false, profile = profiles.single;
  let steps: Step[] = [], index = -1, complete = false;
  let samples: { sig: Geometry['signature']; view: number[]; size: number; gap: number }[] = [];
  let draft = initialProfile(), openGap = 0;
  let seen = -Infinity, began = 0, fps = 0, ads = false;
  let expires = -Infinity;
  let latest: TrackedHand | null = null, sampleAspect = 1;
  const rightLatch = new PoseLatch();
  const lab = mountGestureLab(() => ({...profile.motion,...profile.stick}),poseLabel);
  const modes = document.createElement('div');
  modes.className = 'stick-settings';
  function selector(key: 'movement' | 'aiming', names: [string,string], choices: [string,string,string][]) {
    const label = document.createElement('label'), name = document.createElement('span'), select = document.createElement('select');
    const options = choices.map(([value,zh,en]) => {
      const option = document.createElement('option'); option.value = value; select.append(option);
      return {option,zh,en};
    });
    select.onchange = () => {
      const value = select.value;
      if (key === 'movement' && (value === 'displacement' || value === 'wrist' || value === 'micro')) profile.motion.movement = value;
      if (key === 'aiming' && (value === 'relative' || value === 'hybrid')) profile.motion.aiming = value;
      clear(); apply(); saveCameraProfile(dual,profile,camera); render();
    };
    label.append(name,select); modes.append(label);
    return () => {
      name.textContent = tr(...names); select.value = profile.motion[key];
      label.hidden = key==='movement' && !dual;
      options.forEach(({option,zh,en}) => option.textContent = tr(zh,en));
    };
  }
  const toleranceLabel = document.createElement('label'), toleranceName = document.createElement('span');
  const levels = document.createElement('select');
  const choices = [['strict','严格','Strict'],['balanced','均衡','Balanced'],['relaxed','宽松','Relaxed']] as const;
  for (const [value] of choices) {
    const option = document.createElement('option'); option.value = value; levels.append(option);
  }
  levels.onchange = () => { setTolerance(levels.value as Tolerance); clear(); apply(); render(); };
  toleranceLabel.append(toleranceName,levels); modes.append(toleranceLabel);
  const selectors = [
    () => {
      toleranceName.textContent = tr('手势容错','Gesture tolerance');
      choices.forEach(([,zh,en],i) => levels.options[i].textContent = tr(zh,en));
      levels.value = tolerance;
    },
    selector('movement',['左手移动','Left movement'],[['displacement','位移','Displacement'],['wrist','腕部倾斜','Wrist tilt'],['micro','混合微位移','Hybrid micro-displacement']]),
    selector('aiming',['右手瞄准','Right aim'],[['relative','相对瞄准','Relative'],['hybrid','混合转向','Hybrid turn']]),
  ];
  const motionRanges = ([
    ['angle',5,30,1,'腕部死区 °','Wrist dead zone °'],
    ['sensitivity',.25,3,.05,'微调灵敏度','Fine sensitivity'],
    ['turnZone',.15,.8,.05,'转向阈值（掌宽）','Turn threshold (palm widths)'],
    ['maxSpeed',45,540,5,'最大转速 °/s','Max turn °/s'],
  ] as const).map(([key,min,max,step,zh,en]) => {
    const label = document.createElement('label'), name = document.createElement('span'), slider = document.createElement('input');
    slider.type = 'range'; slider.min = String(min); slider.max = String(max); slider.step = String(step);
    slider.oninput = () => { lab.finish(); profile.motion[key] = slider.valueAsNumber; apply(); saveCameraProfile(dual,profile,camera); render(); };
    label.append(name,slider); modes.append(label);
    return () => {
      label.hidden = key==='angle' ? !dual || profile.motion.movement!=='wrist' : profile.motion.aiming!=='hybrid';
      slider.value = String(profile.motion[key]); name.textContent = tr(zh,en)+' '+slider.value;
    };
  });
  const ranges = ([
    ['deadZone', .012, .055, .001, '死区', 'Dead zone'],
    ['hysteresis', .1, .65, .05, '迟滞', 'Hysteresis'],
    ['smoothing', 0, 120, 5, '平滑', 'Smoothing'],
  ] as const).map(([key, min, max, step, zh, en]) => {
    const label = document.createElement('label'), name = document.createElement('span'), slider = document.createElement('input');
    slider.type = 'range'; slider.min = String(min); slider.max = String(max); slider.step = String(step);
    slider.oninput = () => { lab.finish(); profile.stick[key] = slider.valueAsNumber; movement.settings = profile.stick; saveCameraProfile(dual,profile,camera); onProfile(profile); render(); };
    label.append(name, slider); knobs.append(label);
    return { key, zh, en, name, slider };
  });
  const allSteps = () => dual ? [...leftSteps,...rightSteps] : [...rightSteps,{side:'Right',pose:'victory'} as const];
  function begin(selected: Step[]) {
    lab.finish(); steps = selected; index = 0; draft = { ...profile, Left: { ...profile.Left }, Right: { ...profile.Right } }; complete = false;
    reference = undefined; samples = []; latest = null; openGap = 0;
    recenter = false; neutral.reset(); quick.open = false; render();
  }
  centerButton.onclick = () => {
    lab.finish(); index = -1; samples = []; neutral.reset(); recenter = !recenter; render();
  };
  const shortcuts = [...leftSteps,...rightSteps,{side:'Right',pose:'victory'} as const].map(step => {
    const button = document.createElement('button');
    button.type = 'button'; button.onclick = () => begin([step]); quick.append(button);
    return {step,button};
  });
  box.append(live, modes, knobs, lab.box, edgeLabel, centerButton, start, quick, prompt, download);
  function apply() {
    movement.motion = aim.motion = { ...profile.motion };
    movement.settings = profile.stick;
    if (movement.calibrated !== profile.centers?.Left) movement.clearCalibrationOverride();
    movement.calibrated = profile.centers?.Left;
    movement.templates = profile.Left;
    aim.templates = profile.Right;
    aim.thresholds = profile.fire;
    onProfile(profile);
  }
  function clear() {
    lab.finish(); rightLatch.reset();
    index = -1; samples = []; latest = null; reference = undefined; recenter = false; neutral.reset();
    movement.reset(); aim.reset(); ads = false; seen = -Infinity; fps = 0; live.textContent = '';
  }
  function render() {
    selectors.forEach(update => update()); motionRanges.forEach(update => update());
    lab.box.hidden = !dual || index >= 0 || recenter; lab.render();
    knobs.hidden = edgeLabel.hidden = live.hidden = !dual;
    for (const { key, zh, en, name, slider } of ranges) {
      slider.value = String(profile.stick[key]);
      name.textContent = tr(zh, en) + ' ' + (key === 'smoothing' ? profile.stick[key] + ' ms' : Math.round(profile.stick[key] * 1000) / 10 + '%');
    }
    edgeText.textContent = tr(' 边缘提示', ' Edge guidance');
    start.textContent = index < 0 ? tr('引导校准所有姿势', 'Calibrate all poses') : tr('取消校准', 'Cancel calibration');
    centerButton.hidden = !dual;
    centerButton.textContent = recenter ? tr('取消回中','Cancel recenter') : tr('重设左手中位','Recenter left hand');
    summary.textContent = tr('单独校准一个手势','Recalibrate one pose');
    for (const {step,button} of shortcuts) {
      button.hidden = !allSteps().some(s => s.side === step.side && s.pose === step.pose);
      button.textContent = sideLabel(step.side)+' · '+poseLabel(step.pose);
    }
    const step = steps[index];
    prompt.textContent = step ? (index + 1) + '/' + steps.length + ' · ' + sideLabel(step.side) + ' · ' + poseLabel(step.pose) +
      (reference ? tr(' · 轻转手腕，前后挪一点，再保持半秒。',' · Turn slightly and move closer or farther, then hold again.')
        : tr(' · 在舒适位置保持半秒。',' · Hold at a comfortable position for half a second.')) : recenter
        ? tr('左手在新的中位自然张开并停稳。','Rest your open left hand at the new center.') : complete ? tr('姿势校准已完成。','Pose calibration complete.') : '';
    prompt.hidden = !prompt.textContent;
    download.hidden = !step;
    download.disabled = !latest;
    download.textContent = tr('导出当前标签的关键点', 'Export landmarks with this label');
  }
  start.onclick = () => {
    if (index < 0) { begin(allSteps()); return; }
    clear(); render();
  };
  download.onclick = () => {
    const step = steps[index];
    if (!step || !latest || performance.now() > expires) return;
    const blob = new Blob([JSON.stringify({ version: 1, ...step, aspect: sampleAspect, ...latest })], { type: 'application/json' });
    const url = URL.createObjectURL(blob), link = document.createElement('a');
    link.href = url; link.download = 'arena-' + step.side + '-' + step.pose + '.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  function frame(left: TrackedHand | null, right: TrackedHand | null, t: number, aspect: number, inference?: number) {
    const age = performance.now() - t;
    const dt = t - seen;
    const maxAge = dual ? HAND_FRAME_TIMEOUT_MS : MAX_HAND_CAPTURE_AGE_MS;
    const fresh = Number.isFinite(age) && age >= 0 && age <= maxAge && dt > 0;
    if (!fresh || t > expires) {
      movement.reset(); aim.reset(); rightLatch.reset(); neutral.reset(); samples = []; fps = 0;
    }
    if (!fresh) left = right = null;
    expires = fresh ? performance.now() + (dual ? HAND_FRAME_TIMEOUT_MS : handFrameTimeout(age)) : -Infinity;
    if (dt > 0 && dt < 1000) fps = fps ? .8 * fps + .2 * 1000 / dt : 1000 / dt;
    seen = t;
    if (dual) {
      const leftAction = movement.update(left, t, aspect);
      if (leftAction === 'victory') ads = !ads;
      aim.update(right?.points ?? null, t, aspect, right?.world);
      const sample = aim.sample(t);
      const observed = aim.observedPose;
      if (!right) rightLatch.reset();
      const rightAction = right && rightLatch.update(observed==='open' || observed==='fist' || observed==='thumbUp' ? observed : 'unknown',t);
      if (lab.active) lab.frame({ t,now:performance.now(),aspect,inference,
        palms:[left,right].map(hand => hand ? stickPalm(hand,aspect) : undefined),
        mx:movement.mx,mz:movement.mz,yaw:sample.yaw,fire:sample.fireHeld,fireEdge:sample.firePressed,
        poses:[movement.pose,aim.pose],actions:[leftAction,rightAction || undefined] });
      const direction = (movement.mz > 0 ? '↑' : movement.mz < 0 ? '↓' : '') + (movement.mx > 0 ? '→' : movement.mx < 0 ? '←' : '');
      const edge = boundary.checked && [left, right].some(hand => hand?.points.some(p => p.x < .045 || p.x > .955 || p.y < .045 || p.y > .955));
      live.textContent = sideLabel('Left') + ' · ' + (left ? poseLabel(movement.pose)+candidateText(movement.assessment) : '—') + ' ' + (direction || '•') + '  /  ' +
        sideLabel('Right') + ' · ' + (right ? poseLabel(aim.pose)+candidateText(aim.assessment) : '—') + '  /  ' + (ads ? tr('开镜','ADS on') : tr('腰射','ADS off')) +
        '  /  ' + Math.round(fps) + ' FPS · ' + Math.round(age) + ' ms' + (edge ? tr(' · 将手移回画面内',' · Move inward') : '');
    }
    const step = steps[index];
    const centerStep = step?.pose === 'open' && step.side === 'Left' && steps.length > 1 && !reference;
    let center;
    if (recenter || centerStep) {
      const anchor = left && stickPalm(left,aspect);
      const geometry = centerStep && left && measureFourFingers(left.points,aspect,left.world);
      const open = geometry ? calibrationSample(geometry,'open',draft.Left,draft.fire) : movement.pose === 'open';
      if (anchor && open) center = neutral.sample(anchor,t,aspect);
      else neutral.reset();
      if (recenter && center) {
        profile.centers = { Left: center }; recenter = false; movement.reset();
        saveCameraProfile(dual,profile,camera); apply(); render();
      }
    }
    if (!step) return;
    if (centerStep && !center) { samples = []; return; }
    latest = step.side === 'Left' ? left : right;
    sampleAspect = aspect; download.disabled = !latest;
    const palm = latest && measureAimPalm(latest.points, aspect);
    const geometry = latest && measureFourFingers(latest.points, aspect, latest.world);
    if (!palm || !geometry || !calibrationSample(geometry,step.pose,draft[step.side],draft.fire)) { samples = []; return; }
    const { signature: sig, view } = geometry;
    const viewDelta = (v: number[]) => Math.hypot(...view.map((n,i) => n-v[i]));
    if (reference && (viewDelta(reference.view) < .16 || Math.abs(palm.size/reference.size-1) < .09)) { samples = []; return; }
    const first = samples[0];
    if (first && (first.sig.spatial !== sig.spatial || viewDelta(first.view) > .20 ||
      Math.abs(palm.size/first.size-1) > .10 ||
      Math.hypot(...sig.values.map((v,i) => v-first.sig.values[i])) > .50)) samples = [];
    if (!samples.length) began = t;
    samples.push({ sig, view, size: palm.size, gap: geometry.gap });
    if (t-began < 450 || samples.length < 4) return;
    const mean = (get: (s: typeof samples[number]) => number) => samples.reduce((sum,s) => sum+get(s),0)/samples.length;
    const example = { spatial: sig.spatial, values: sig.values.map((_,i) => mean(s => s.sig.values[i])) };
    if (!reference) {
      if (centerStep && !center) return;
      if (center) draft.centers = { Left: center };
      draft[step.side][step.pose] = [example];
      reference = {view, size: palm.size}; samples = []; render(); return;
    }
    const examples = draft[step.side][step.pose]!;
    examples.push(example);
    if (step.side === 'Right' && step.pose === 'open') openGap = mean(s => s.gap);
    if (step.pose === 'joined' && openGap > mean(s => s.gap)+.14) {
      const gap = mean(s => s.gap), range = openGap-gap;
      const close = Math.min(.48,Math.max(.18,gap+.22*range));
      draft.fire = { close, release: Math.min(.70,Math.max(close+.08,gap+.52*range)) };
    }
    reference = undefined; samples = []; latest = null;
    if (++index === steps.length) {
      Object.assign(profile, draft);
      complete = true; index = -1; saveCameraProfile(dual,profile,camera); apply();
    }
    render();
  }
  return { box, frame, render, clear, boundary, get motion() { return profile.motion; }, get centers() { return profile.centers; },
    setCamera(id: string) {
      if (camera === id) return;
      clear(); camera = id;
      profiles = { single: readCameraProfile(false,id), dual: readCameraProfile(true,id) };
      profile = dual ? profiles.dual : profiles.single;
      complete = !!profile.Right.open;
      apply(); render();
    },
    setMode(isDual: boolean) {
      clear(); dual = isDual; profile = dual ? profiles.dual : profiles.single; complete = !!profile.Right.open;
      apply(); render();
    },
    setFire(fire: Profile['fire']) { profile.fire = fire; aim.thresholds = fire; saveCameraProfile(dual,profile,camera); },
    expire(now: number) {
      if (Number.isFinite(seen) && now > expires) {
        movement.reset(); aim.reset(); rightLatch.reset(); neutral.reset(); samples = []; latest = null; download.disabled = true; seen = -Infinity;
        live.textContent = tr('等待手部追踪','Waiting for hands');
      }
    },
  };
}
