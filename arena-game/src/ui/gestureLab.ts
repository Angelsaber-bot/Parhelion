import { bilingual as tr } from '../../../shared-client/i18n/i18n.ts';
import type { MotionSettings } from '../input/experimentalMotion.ts';
import type { HandPose } from '../input/gestureFourFingers.ts';
import type { Center } from '../input/dualHand.ts';

type Cue = { dir: string; yaw?: number; fire?: boolean; tactical?: HandPose; hold?: number };
const tasks: { name: [string,string]; cues: Cue[] }[] = [
  { name: ['起步并停在目标','Start and stop at target'], cues: [{dir:'↑'}] },
  { name: ['前后及横移','Forward, back and strafe'], cues: ['↑','↓','←','→'].map(dir => ({dir})) },
  { name: ['快速换向','Rapid reversals'], cues: ['←','→','←','→'].map(dir => ({dir,hold:250})) },
  { name: ['对角移动','Diagonal movement'], cues: ['↗','↙','↖','↘'].map(dir => ({dir})) },
  { name: ['移动中瞄准开火','Aim and fire while moving'], cues: [{dir:'→',fire:true,yaw:12}] },
  { name: ['右转 180°','Turn right 180°'], cues: [{dir:'•',yaw:180}] },
  { name: ['右转 360°','Turn right 360°'], cues: [{dir:'•',yaw:360}] },
  { name: ['移动中做战术手势','Tactical gestures while moving'], cues: (['fist','victory','thumbUp','indexUp'] as const).map(tactical => ({dir:'↑',tactical})) },
];
const stop: Cue = {dir:'•',hold:650};
type Sample = { t: number; now: number; aspect: number; inference?: number; palms: (Center | undefined)[];
  mx: number; mz: number; yaw: number; fire: boolean; fireEdge: boolean; poses: HandPose[]; actions: (HandPose | undefined)[] };
const direction = (x: number,z: number) => [['↙','↓','↘'],['←','•','→'],['↖','↑','↗']][z+1][x+1];
function metrics() {
  return { activationLatencyMs: [] as number[], stopLatencyMs: [] as number[], unintendedMovementMs: 0,
    directionErrors: 0, stopOvershootInputSeconds: 0, yawOvershootDegrees: 0, accidentalActions: 0,
    posePairs: {} as Record<string,number>, interruptions: [0,0], travelPalmWidths: [0,0],
    frames: 0, inferenceMs: 0, inferenceSamples: 0, captureToResultMs: 0, inferenceFps: 0 };
}
export function mountGestureLab(getSettings: () => MotionSettings, labelPose: (pose: HandPose) => string) {
  const box = document.createElement('fieldset'), title = document.createElement('legend');
  const select = document.createElement('select'), start = document.createElement('button'), save = document.createElement('button');
  const cueText = document.createElement('output'), progress = document.createElement('progress');
  start.type = save.type = 'button'; progress.max = 1;
  box.className = 'gesture-lab';
  const options = tasks.map(() => select.appendChild(document.createElement('option')));
  box.append(title,select,start,save,cueText,progress);
  const results: object[] = [];
  let active = false, step = 0, goal = tasks[0], began = 0, cued = 0, hold = 0, yaw = 0;
  let matched = false, performed = false, prevDir = '', last: Sample | undefined, firstCapture = 0;
  let summary = '', data = metrics(), settings = getSettings();
  const cue = () => goal.cues[step] ?? stop;
  function render() {
    title.textContent = tr('V3 对比实验','V3 comparison lab');
    options.forEach((o,i) => o.textContent = tr(...tasks[i].name));
    select.setAttribute('aria-label',title.textContent);
    select.disabled = active;
    start.textContent = active ? tr('结束本次','End trial') : tr('开始任务','Start trial');
    save.textContent = tr('导出实验 JSON','Export trials JSON'); save.disabled = !results.length;
    progress.hidden = !active;
    if (!active) { cueText.textContent = summary; return; }
    updateCue();
  }
  function updateCue() {
    const c = cue();
    cueText.textContent = (step >= goal.cues.length ? tr('停在目标并保持','Stop at target and hold') :
      [c.dir,c.yaw && tr('向右转','Turn right')+' '+Math.round(yaw)+' / '+c.yaw+'°',
        c.fire && tr('保持开火','Hold fire'),c.tactical && tr('先张掌，再做','Open first, then')+' '+labelPose(c.tactical)].filter(Boolean).join(' · '));
    progress.value = c.yaw ? Math.max(0,yaw/c.yaw) : Math.min(1,hold/(c.hold ?? 850));
  }
  function finish(completed = false) {
    if (!active) return;
    active = false;
    if (data.frames) data.captureToResultMs /= data.frames;
    if (data.inferenceSamples) data.inferenceMs /= data.inferenceSamples;
    results.push({ task: goal.name[1], settings, completed, stepsReached: step, durationMs: performance.now()-began, ...data });
    summary = (completed ? tr('完成','Completed') : tr('已结束','Ended'))+' · '+data.directionErrors+tr(' 次方向错误',' direction errors')+
      ' · '+data.accidentalActions+tr(' 次意外动作',' accidental actions')+' · '+Math.round(data.inferenceFps)+' FPS';
    render();
  }
  start.onclick = () => {
    if (active) { finish(); return; }
    active = true; goal = tasks[select.selectedIndex]; step = hold = yaw = 0;
    settings = {...getSettings()}; data = metrics(); last = undefined;
    matched = performed = false; prevDir = ''; began = cued = performance.now(); render();
  };
  save.onclick = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ version:3, trials:results },null,2)],{type:'application/json'}));
    const a = document.createElement('a'); a.href = url; a.download = 'arena-gesture-v3.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(url),1000);
  };
  function frame(s: Sample) {
    if (!active || s.t < began) return;
    const gap = last ? s.t-last.t : 0, dt = gap > 0 && gap <= 180 ? gap : 0;
    if (!data.frames) firstCapture = s.t;
    data.frames++; data.captureToResultMs += s.now-s.t;
    if (s.inference !== undefined) { data.inferenceMs += s.inference; data.inferenceSamples++; }
    if (s.t > firstCapture) data.inferenceFps = (data.frames-1)*1000/(s.t-firstCapture);
    const c = cue(), dir = direction(s.mx,s.mz);
    s.palms.forEach((p,i) => {
      const prior = last?.palms[i];
      if (prior && (!p || gap > 180)) data.interruptions[i]++;
      if (p && prior && dt) data.travelPalmWidths[i] += Math.hypot(p.x-prior.x,(p.y-prior.y)/s.aspect)/((p.size+prior.size)/2);
      if (p) {
        const expected = i===1 && c.fire ? 'joined' : i===0 && c===stop ? 'open|joined' : i===0 && c.tactical ? c.tactical : 'open';
        const key = (i===0?'Left':'Right')+'/'+expected+'/'+s.poses[i];
        data.posePairs[key] = (data.posePairs[key] ?? 0)+1;
      }
    });
    if (dir !== '•' && dir !== c.dir) {
      data.unintendedMovementMs += dt;
      if (dir !== prevDir) data.directionErrors++;
      if (c === stop) data.stopOvershootInputSeconds += dt/1000;
    }
    prevDir = dir;
    if (!matched && dir===c.dir && s.palms[0]) {
      if (c === stop) data.stopLatencyMs.push(s.now-cued);
      else if (dir!=='•') data.activationLatencyMs.push(s.now-cued);
      matched = true;
    }
    for (const [side,action] of s.actions.entries()) if (action) {
      if (side===0 && c.tactical===action && dir===c.dir) performed = true;
      else data.accidentalActions++;
    }
    if (s.fireEdge && !c.fire) data.accidentalActions++;
    const eligible = dir===c.dir && s.palms.every(Boolean) && (!c.fire || s.fire);
    if (eligible && c.yaw) yaw -= s.yaw*180/Math.PI;
    if (c === stop && goal.cues.at(-1)?.yaw) {
      yaw -= s.yaw*180/Math.PI;
      data.yawOvershootDegrees = Math.max(data.yawOvershootDegrees,yaw-goal.cues.at(-1)!.yaw!);
    }
    hold = eligible && (c !== stop || Math.abs(s.yaw)<.001) ? hold+dt : 0;
    last = s;
    if (eligible && (c.yaw ? yaw>=c.yaw : c.tactical ? performed : hold >= (c.hold ?? 850))) {
      if (c===stop) { finish(true); return; }
      step++; cued = s.now; hold = 0; matched = performed = false; prevDir = '';
    }
    updateCue();
  }
  return {box,render,frame,finish,get active() { return active; }};
}
