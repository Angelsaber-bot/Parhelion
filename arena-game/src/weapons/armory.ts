import { bilingual, localizeDom, localizedName, onLanguageChange } from '../../../shared-client/i18n/i18n.ts';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { WEAPON_ART, weaponArtPool, type ArtHandle, type ArtInstance } from './weaponArt.ts';
import { WEAPONS } from '../../shared/content.ts';
import { displayWeaponName } from '../ui/loadout.ts';
import {finishOf,FINISH_DETAILS,updateFinishClock} from '../cosmetics/weaponFinishes.ts';
import {signatureOf,signaturesFor,signatureModelOf} from '../../shared/characters/signatureSkins.ts';
import {lightWeaponScene} from './weaponLighting.ts';
import {spinSignatureParts} from '../cosmetics/signatureMotion.ts';
import {ArenaCombatEffects} from '../rendering/combatEffects.ts';
import {skinEffect} from '../cosmetics/skinEffects.ts';
import {FrameGate} from '../rendering/renderScheduling.ts';

/** Created only on demand, one selected GLB at a time; closing releases renderer + model resources. */
export function openArmory(options:{weapon?:string;skins?:readonly number[];equip?:(weapon:number,skin:number)=>{saved:boolean}}={}) {
  if (document.getElementById('armory-dialog')) return;
  const returnFocus = document.activeElement as HTMLElement | null;
  const dialog = document.createElement('dialog'); dialog.id = 'armory-dialog';dialog.setAttribute('data-i18n-ignore','');dialog.setAttribute('aria-labelledby','armory-title');
  dialog.innerHTML = `<header><div><small>${bilingual('武器皮肤', 'WEAPON SKINS')}</small><h2 id="armory-title">${options.weapon ? displayWeaponName(options.weapon) : bilingual('皮肤工坊', 'Skin workshop')}</h2></div><button id="armory-close" type="button">${bilingual('← 返回','← Back')}</button></header>
    <div class="armory-layout"><nav aria-label="${bilingual('武器选择', 'Weapon selection')}">${WEAPON_ART.map((a) => `<button data-art="${a.id}"><b>${displayWeaponName(a.combat ?? '')}</b><span>${bilingual('可装备作战', 'Combat-ready')}</span></button>`).join('')}</nav>
    <section class="art-inspector"><div class="art-preview"><canvas aria-label="${bilingual('可旋转的三维武器模型', 'Rotatable 3D weapon model')}"></canvas><button id="art-view-reset" type="button">${bilingual('复位视角', 'Reset view')}</button></div><div class="art-collection"><h3 id="art-title"></h3><small id="art-selection-state" role="status"></small><p id="art-info"></p><div id="art-finishes" aria-label="${bilingual('皮肤收藏', 'Skin collection')}"></div><button id="art-fx" type="button">${bilingual('试播特效', 'Preview effects')}</button><p id="art-status" role="status"></p><button id="art-retry" type="button" hidden>${bilingual('重试加载', 'Retry')}</button><p id="art-hint" class="muted">${bilingual('拖动旋转 · 滚轮缩放 · Esc 取消', 'Drag to rotate · Scroll to zoom · Esc to cancel')}</p></div></section></div>
    <footer class="armory-actions"><button id="armory-cancel" type="button">${bilingual('取消', 'Cancel')}</button><button id="art-equip" class="primary" type="button" ${options.equip ? '' : 'hidden'}>${bilingual('确认皮肤 ✓', 'Confirm Skin ✓')}</button></footer>`;
  if (options.weapon) {
    dialog.classList.add('weapon-inspector');
    dialog.querySelector('nav')!.hidden = true;
  }
  dialog.addEventListener('close', () => {
    const target = returnFocus?.isConnected ? returnFocus : document.querySelector<HTMLElement>(`#room-loadout-dialog [data-confirm], #loadout [data-skin-weapon="${options.weapon ?? ''}"]`);
    target?.focus();
  }, { once: true });
  dialog.querySelector<HTMLButtonElement>('#armory-cancel')!.onclick = () => dialog.close();
  document.body.append(dialog); localizeDom(dialog); dialog.showModal();
  const canvas = dialog.querySelector('canvas')!;
  let renderer: THREE.WebGLRenderer;
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true }); }
  catch (error) {
    dialog.querySelector('#art-status')!.textContent = bilingual('三维预览暂不可用。请关闭工坊后重试。', '3D preview unavailable. Close the workshop and try again.');
    (dialog.querySelector('#art-equip') as HTMLElement).hidden = true;
    (dialog.querySelector('#art-fx') as HTMLElement).hidden = true;
    dialog.querySelector('#armory-close')!.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => dialog.remove(), { once: true }); return;
  }
  renderer.setPixelRatio(Math.min(Math.max(1,devicePixelRatio),1.25)); renderer.toneMapping = THREE.NeutralToneMapping;renderer.toneMappingExposure=.98;
  const scene = new THREE.Scene(); scene.background = new THREE.Color(0x101a29);
  const glowCanvas=document.createElement('canvas');glowCanvas.width=glowCanvas.height=64;
  const glowContext=glowCanvas.getContext('2d')!;
  const gradient=glowContext.createRadialGradient(32,32,0,32,32,32);gradient.addColorStop(0,'white');gradient.addColorStop(.25,'#ffffffcc');gradient.addColorStop(1,'#ffffff00');glowContext.fillStyle=gradient;glowContext.fillRect(0,0,64,64);
  const glowTexture=new THREE.CanvasTexture(glowCanvas),effects=new ArenaCombatEffects(scene,glowTexture,'low');
  let fxStart=new THREE.Vector3(),fxEnd=new THREE.Vector3(),fxId='',fxMelee=false,fxTime=-Infinity,frameTime=0;
  const fxButton=dialog.querySelector<HTMLButtonElement>('#art-fx')!;
  fxButton.onclick=()=>{
    const time=performance.now();if(time-fxTime<450||dialog.getAttribute('aria-busy')==='true')return;fxTime=time;
    const style=skinEffect(fxId);if(!style)return;
    const from=fxStart.toArray() as [number,number,number],to=fxEnd.toArray() as [number,number,number];
    effects.tracer(from,to,style.color,.8,style);
    effects.burst(from,style.color,.04,.045,0);
    for(let i=0;i<2;i++)effects.burst(to,i%2?style.color:style.secondary,fxMelee?.055:.04,.12,1.5);
  };
  const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
  const controls = new OrbitControls(camera, canvas); controls.enableDamping = true; controls.enablePan = false;
  const pmrem = new THREE.PMREMGenerator(renderer), room = new RoomEnvironment();
  const env = pmrem.fromScene(room); scene.environment = env.texture; room.dispose(); pmrem.dispose();
  lightWeaponScene(scene);
  let handle: ArtHandle | null = null, closed = false, serial = 0, selected = WEAPON_ART.find(art => art.combat === options.weapon)?.id ?? 'dawn';
  let framedModel='',framedDistance=0;
  let statusText: [string, string] = ['', ''];
  // Enter on the weapon's unique art, without changing the equipped skin.
  // Saved equipment only changes on the explicit Equip action below.
  const equippedSkins=WEAPONS.map((w,i)=>w.skins[options.skins?.[i]??-1]?options.skins![i]:0);
  const selectedSkins=[...equippedSkins];
  const equip=dialog.querySelector<HTMLButtonElement>('#art-equip')!;equip.hidden=!options.equip;
  const setStatus = (zh: string, en: string) => { statusText = [zh, en]; dialog.querySelector('#art-status')!.textContent = bilingual(zh, en); };
  const renderDetails = () => {
    dialog.querySelector('h2')!.textContent=options.weapon ? displayWeaponName(options.weapon) : bilingual('皮肤工坊','Skin workshop');
    dialog.querySelector('nav')!.setAttribute('aria-label',bilingual('武器选择','Weapon selection'));
    dialog.querySelector('#armory-close')!.textContent=bilingual('← 返回','← Back');
    dialog.querySelector('#armory-close')!.setAttribute('aria-label',bilingual('关闭皮肤工坊','Close skin workshop'));
    dialog.querySelector('header small')!.textContent=bilingual('武器皮肤','WEAPON SKINS');
    dialog.querySelector('#armory-cancel')!.textContent=bilingual('取消','Cancel');
    fxButton.textContent=bilingual('试播特效','Preview effects');
    dialog.querySelector('#art-hint')!.textContent=bilingual('拖动旋转 · 滚轮缩放 · Esc 取消','Drag to rotate · Scroll to zoom · Esc to cancel');
    dialog.querySelector('#art-retry')!.textContent=bilingual('重试加载','Retry');
    dialog.querySelector('#art-view-reset')!.textContent=bilingual('复位视角','Reset view');
    dialog.querySelector('#art-finishes')!.setAttribute('aria-label',bilingual('皮肤主题','Finish collection'));
    canvas.setAttribute('aria-label',bilingual('可旋转的三维武器模型','Rotatable 3D weapon model'));

    const def = WEAPON_ART.find((a) => a.id === selected)!;
    const weapon=WEAPONS.find(w=>w.id===def.combat)!,index=WEAPONS.indexOf(weapon),skin=weapon.skins[selectedSkins[index]],finish=finishOf(skin.id);
    dialog.style.setProperty('--preview-accent', '#' + skin.accent.toString(16).padStart(6, '0'));
    (scene.background as THREE.Color).setHex(0x13202c).lerp(new THREE.Color(skin.body), .18);
    dialog.querySelector('#art-title')!.textContent=finish?bilingual(FINISH_DETAILS[finish].zh,FINISH_DETAILS[finish].en):localizedName(skin.name);
    dialog.querySelector('#art-info')!.textContent=displayWeaponName(weapon.id)+' · '+(finish?bilingual(...FINISH_DETAILS[finish].description):bilingual('原装材质与配色。','Original materials and colorway.'));
    const focused=(document.activeElement as HTMLElement|null)?.dataset.finish;
    const buttons=weapon.skins.map((item,i)=>{const button=document.createElement('button');button.type='button';button.dataset.finish=String(i);button.dataset.finishId=item.id;button.className='finish-card';button.classList.toggle('on',i===selectedSkins[index]);button.setAttribute('aria-pressed',String(i===selectedSkins[index]));button.style.setProperty('--finish-body','#'+item.body.toString(16).padStart(6,'0'));button.style.setProperty('--finish-light','#'+item.accent.toString(16).padStart(6,'0'));const paint=document.createElement('i');paint.setAttribute('aria-hidden','true');const name=document.createElement('span'),theme=finishOf(item.id);name.textContent=theme?bilingual(FINISH_DETAILS[theme].zh,FINISH_DETAILS[theme].en):localizedName(item.name);button.append(paint,name);button.classList.toggle('is-equipped',i===equippedSkins[index]);if(signatureOf(item.id)){button.classList.add('signature-card');const tag=document.createElement('small'),remodeled=!!signatureModelOf(item.id);tag.textContent=i===equippedSkins[index]?bilingual('已装备','Equipped'):remodeled?bilingual('新外形','New model'):bilingual('专属设计','Weapon exclusive');tag.classList.toggle('is-equipped',i===equippedSkins[index]);tag.classList.toggle('is-model',remodeled);button.append(tag);}else if(i===equippedSkins[index]){const tag=document.createElement('small');tag.className='is-equipped';tag.textContent=bilingual('已装备 ✓','Equipped ✓');button.append(tag);}button.onclick=()=>{selectedSkins[index]=i;void select(selected,true);};return button;});
    dialog.querySelector('#art-finishes')!.replaceChildren(...buttons);
    (dialog.querySelector('#art-finishes') as HTMLElement).style.setProperty('--finish-count',String(buttons.length));
    if(focused)dialog.querySelector<HTMLButtonElement>(`[data-finish="${focused}"]`)?.focus();
    equip.textContent=bilingual('确认皮肤 ✓','Confirm Skin ✓');
    equip.dataset.confirmed=String(selectedSkins[index]===equippedSkins[index]);
    dialog.querySelector('#art-selection-state')!.textContent=selectedSkins[index]===equippedSkins[index] ? bilingual('当前装备 ✓','Currently equipped ✓') : bilingual('预览中 · 确认后应用','Previewing · Confirm to apply');
    dialog.querySelector('#art-status')!.textContent = bilingual(...statusText);
    dialog.querySelectorAll<HTMLButtonElement>('[data-art]').forEach((button) => {
      const def = WEAPON_ART.find((a) => a.id === button.dataset.art)!;
      button.querySelector('b')!.textContent = displayWeaponName(def.combat ?? '');
      const count=signaturesFor(def.combat).length;
      button.querySelector('span')!.textContent = bilingual(`${count} 款专属`,`${count} exclusive finishes`);
    });
    localizeDom(dialog);
  };
  const unsubscribeLanguage = onLanguageChange(renderDetails);
  let shown:ArtInstance|null=null;
  const select = async (id: string,preserveView=false) => {
    if(closed||!dialog.isConnected)return;
    const def = WEAPON_ART.find((a) => a.id === id)!; selected = id;
    const ticket = ++serial;effects.clear(); handle?.release();dialog.setAttribute('aria-busy','true');equip.disabled=true;
    const retry = dialog.querySelector<HTMLButtonElement>('#art-retry')!;
    retry.hidden = true; setStatus('正在加载所选模型…', 'Loading the selected model…');
    renderDetails();
    dialog.querySelectorAll<HTMLButtonElement>('[data-art]').forEach((b) => { const on = b.dataset.art === id; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    const weapon=WEAPONS.find(w=>w.id===def.combat)!,colors=weapon.skins[selectedSkins[WEAPONS.indexOf(weapon)]],modelKey=signatureModelOf(colors.id)??def.id;
    const current = handle = weaponArtPool.acquire(def,colors);
    try {
      const instance = await current.ready;
      if (!instance || closed || ticket !== serial) return;
      const box = new THREE.Box3().setFromObject(instance.root), size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
      instance.root.position.sub(center); scene.add(instance.root);instance.root.updateMatrixWorld(true);shown=instance;
      fxId=colors.id;fxMelee=weapon.kind==='melee';
      fxStart=instance.root.localToWorld(new THREE.Vector3(...(def.muzzle??[.25,0,0])));
      fxEnd=fxStart.clone().add(new THREE.Vector3(fxMelee?.45:.65,fxMelee?.25:0,0));
      const radius = size.length() / 2;
      const tangent=Math.tan(THREE.MathUtils.degToRad(camera.fov/2));
      const aspect=Math.max(.5,canvas.clientWidth/Math.max(1,canvas.clientHeight));
      const distance=Math.max(size.x/(2*tangent*aspect),size.y/(2*tangent))*1.16+size.z;
      controls.minDistance = radius * .55; controls.maxDistance = Math.max(distance*3,radius*4);
      if(!preserveView||framedDistance<=0){const damping=controls.enableDamping;controls.enableDamping=false;controls.update();camera.position.set(distance*.38,distance*.24,distance);controls.target.set(0,0,0);controls.update();controls.saveState();controls.enableDamping=damping;}
      else {
        // A replacement silhouette can be much smaller than the original GLB.
        // Preserve orbit/relative zoom while fitting the new structure to the view.
        if(framedModel!==modelKey&&framedDistance>0){const damping=controls.enableDamping;controls.enableDamping=false;controls.update();camera.position.sub(controls.target).multiplyScalar(distance/framedDistance).add(controls.target);controls.position0.set(distance*.38,distance*.24,distance);controls.target0.set(0,0,0);controls.enableDamping=damping;}
        controls.update();
      }
      framedModel=modelKey;framedDistance=distance;
      dialog.setAttribute('aria-busy','false');equip.disabled=false;setStatus('','');
    } catch (error) {
      current.release();
      if (!closed && ticket === serial) { dialog.setAttribute('aria-busy','false');setStatus(`模型加载失败，可重试：${String(error)}`, `Model failed to load; retry is available: ${String(error)}`); retry.hidden = false; }
    }
  };
  dialog.querySelectorAll<HTMLButtonElement>('[data-art]').forEach((b) => b.onclick = () => void select(b.dataset.art!));
  dialog.querySelector<HTMLButtonElement>('#art-retry')!.onclick = () => void select(selected);
  dialog.querySelector<HTMLButtonElement>('#armory-close')!.onclick = () => dialog.close();
  dialog.querySelector<HTMLButtonElement>('#art-view-reset')!.onclick=()=>{const damping=controls.enableDamping;controls.enableDamping=false;controls.update();controls.reset();controls.enableDamping=damping;};
  equip.onclick=()=>{if(closed||equip.disabled||!options.equip)return;const index=WEAPONS.findIndex(w=>w.id===WEAPON_ART.find(a=>a.id===selected)!.combat);const result=options.equip(index,selectedSkins[index]);equippedSkins[index]=selectedSkins[index];renderDetails();setStatus(result.saved?'已装备，已保存。':'已装备，本机保存失败；本次游戏仍可使用。',result.saved?'Equipped and saved.':'Equipped; local save failed. Available for this session.');if(options.weapon)dialog.close();};
  const pageExit=(event:PageTransitionEvent)=>{if(!event.persisted)dialog.close();};addEventListener('pagehide',pageExit);
  const observer = new ResizeObserver(() => {
    const w = Math.max(1, canvas.clientWidth), h = Math.max(1, canvas.clientHeight);
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  }); observer.observe(canvas);
  const previewFrames=new FrameGate(30);
  renderer.setAnimationLoop(now => { if(document.visibilityState==='hidden'||!previewFrames.allow(now))return;if(shown?.root.parent===scene)spinSignatureParts(shown.parts,now/1000);effects.update(Math.min(.1,Math.max(0,(now-frameTime)/1000)));frameTime=now;updateFinishClock(now/1000);controls.update(); renderer.render(scene, camera); });
  dialog.addEventListener('close', () => {
    closed = true;removeEventListener('pagehide',pageExit);unsubscribeLanguage(); ++serial; handle?.release(); observer.disconnect(); controls.dispose();
    renderer.setAnimationLoop(null);effects.dispose();glowTexture.dispose(); env.dispose(); renderer.dispose(); renderer.forceContextLoss(); dialog.remove();
  }, { once: true });
  void select(selected);
}
