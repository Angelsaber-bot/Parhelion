import {mountTrainingStatus} from './trainingStatus.ts';
import {heroIcon} from './heroIcon.ts';
import {bilingual} from '../../../shared-client/i18n.ts';
import {CHARACTERS,ABILITIES,type Loadout} from '../../shared/content.ts';
import {displayWeaponName} from './loadout.ts';
export type LobbyPane='mode'|'battlefield'|'heroes'|'equipment';
const $=(id:string)=>document.getElementById(id)!;
const roles:Record<number,[string,string]>={2:['前线反击','VANGUARD'],3:['烟幕突击','BREACHER'],4:['高速游击','DUELIST'],5:['火力压制','ARTILLERY'],6:['战线支援','SUPPORT'],7:['扇面压制','SUN COMMAND'],8:['区域控制','CONTROLLER']};
/** Changes presentation only. Existing map/hero/loadout stores remain authoritative. */
export function mountLobbyShell(onEquipment: () => void){
  mountTrainingStatus();
  const stages: LobbyPane[] = ['mode', 'battlefield', 'heroes', 'equipment'];
  const names: readonly (readonly [string,string])[] = [['模式','Mode'], ['地图','Battlefield'], ['从者','Hero'], ['枪械','Weapons']] as const;
  let current: LobbyPane = 'mode';
  const show = (pane: LobbyPane, focus = false) => {
    current = pane;
    const index = stages.indexOf(pane);
    document.querySelector<HTMLElement>('.arena-shell')!.dataset.stage = pane;
    for (const step of stages) $('pane-' + step).hidden = step !== pane;
    $('stage-name').textContent = bilingual(...names[index]);
    $('stage-back').hidden = index === 0;
    $('stage-context').hidden = index < 2;
    $('context-avatar').hidden = $('context-hero').hidden = index !== 3;
    $('hero-confirm').hidden = pane !== 'heroes';
    document.querySelector<HTMLElement>('.arena-workspace')!.scrollTop = 0;
    document.querySelector<HTMLElement>('.lobby-main')!.scrollTop = 0;
    if (pane === 'equipment') onEquipment();
    if (focus) {
      const section = $('pane-' + pane);
      section.tabIndex = -1;
      section.focus({preventScroll:true});
    }
  };
  $('stage-back').onclick = () => show(stages[Math.max(0, stages.indexOf(current)-1)], true);
  $('hero-confirm').onclick = () => show('equipment', true);
  $('deployment-hero').onclick = () => show('heroes', true);
  $('deployment-loadout').onclick = () => show('equipment', true);
  // Avoid resetting tabs or any inputs on language changes.
  const language=()=>{$('stage-name').textContent=bilingual(...names[stages.indexOf(current)]);document.querySelectorAll<HTMLElement>('[data-ui-zh][data-ui-en]').forEach(el=>el.textContent=bilingual(el.dataset.uiZh!,el.dataset.uiEn!));document.querySelector('.arena-nav')!.setAttribute('aria-label',bilingual('整备区域','Preparation areas'));document.querySelector('.tabs')!.setAttribute('aria-label',bilingual('游戏模式','Game mode'));$('settings-lobby').setAttribute('aria-label',bilingual('操作设置','Control settings'));$('loadout').setAttribute('aria-label',bilingual('出战配装','Loadout'));document.querySelector('.arena-brand')!.setAttribute('aria-label',bilingual('Parhelion 首页','Parhelion home'));document.querySelector('.lobby-side')!.setAttribute('aria-label',bilingual('出战准备','Deployment'));};
  language();show(current);
  return {show,language};
}
// Keep one set of form controls so edits, saved choices and invite links survive a round trip.
export function mountMultiplayerLobby() {
  const hall = $('multiplayer-lobby');
  const shell = document.querySelector<HTMLElement>('.arena-shell')!;
  const options = document.querySelector<HTMLElement>('.match-options')!;
  const home = document.createComment('match options');
  options.before(home);
  return (open: boolean, focus?: HTMLElement) => {
    if (hall.hidden === open) {
      if (open) $('multiplayer-settings').append(options);
      else home.after(options);
      hall.hidden = !open;
      shell.hidden = open;
      shell.inert = open;
    }
    focus?.focus();
  };
}
export function heroShell(char:number,loadout:Loadout){
  const hero=CHARACTERS[char],ability=ABILITIES[hero.ability],name=bilingual(hero.name.split(' · ')[0],hero.name.split(' · ')[1]??hero.name),color=`#${hero.color.toString(16).padStart(6,'0')}`;
  $('pane-heroes').style.setProperty('--hero-accent',color);$('deployment-hero').style.setProperty('--hero-accent',color);
  $('hero-name').textContent=name;$('hero-role').textContent=bilingual(...roles[char]);$('hero-fundamentals').textContent=bilingual(`${hero.hp} 生命 · ${hero.speed} m/s · ${ability.cooldown/60}s 技能冷却`,`${hero.hp} HP · ${hero.speed} m/s · ${ability.cooldown/60}s cooldown`);
  $('context-hero').textContent=name; ($('context-avatar') as HTMLImageElement).src='./avatars/'+hero.id+'.webp';
  $('deploy-name').textContent=name;$('deploy-ability').textContent=bilingual(ability.name,ability.en);$('deployment-hero').querySelector('.deploy-glyph')!.innerHTML=heroIcon(char);
  $('deploy-loadout').textContent=loadout.map(id=>displayWeaponName(id)).join(' / ');
  $('deployment-hero').setAttribute('aria-label',bilingual(`更换从者：${name}`,`Change hero: ${name}`));$('deployment-loadout').setAttribute('aria-label',bilingual('修改当前配装','Edit loadout'));
}
export function modeShell(mode:'offline'|'online'|'range'){
  $('mode-badge').textContent=mode==='online'?bilingual('联机对局','ONLINE'):mode==='range'?bilingual('自由训练','PRACTICE'):bilingual('本地人机','LOCAL');
  for(const button of document.querySelectorAll<HTMLButtonElement>('.tab[data-mode]'))button.setAttribute('aria-pressed',String(button.dataset.mode===mode));
}
