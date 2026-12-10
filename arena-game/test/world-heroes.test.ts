import {describe,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import * as THREE from 'three';
import {GLTFLoader,type GLTF} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {ArenaCharacter,decodeWorldHero,WORLD_HERO_ASSETS,prepareWorldUVs} from '../src/player/worldHero.ts';
import {abilityAllowsGunplay,PLAYABLE_HERO_INDICES} from '../shared/content.ts';
import {reloadMotion} from '../src/weapons/reloadMotion.ts';
const assets:Record<number,string[]>={
  2:['artoria_refined/runtime_revision2/armor/artoria_armor.glb.gz'],3:['blackbeard/remaster_v2/Blackbeard_Captain_Remaster.glb.gz'],4:['musashi/remaster_v2/Musashi_Runtime.glb.gz'],5:['napoleon/remaster_v2/Napoleon_WhiteHorse_Remaster.glb.gz'],6:['jeanne/final_20261110/runtime.part1.bin','jeanne/final_20261110/runtime.part2.bin'],7:['ozymandias/final_20261110/runtime.glb.gz'],8:['qin-shi-huang/final_20261110/runtime.glb.gz']};
async function read(char:number):Promise<GLTF>{
 const data=await decodeWorldHero(assets[char].map(path=>new Uint8Array(readFileSync(new URL('../../assets/characters/'+path,import.meta.url)))));
 // Geometry, hierarchy and animation are real; image decoding is deliberately not a GPU test.
 const loader=new GLTFLoader();loader.register(()=>({name:'TEST_TEXTURE',loadTexture:async()=>new THREE.DataTexture(new Uint8Array([255,255,255,255]),1,1)}));
 const gltf=await loader.parseAsync(data,'');prepareWorldUVs(gltf.scene);if(char===5)gltf.animations=(await read(3)).animations;return gltf;
}
function checkSupportHand(visual: ArenaCharacter, left: THREE.Object3D, right: THREE.Object3D) {
 const position = (obj: THREE.Object3D) => obj.getWorldPosition(new THREE.Vector3());
 const weapon = new THREE.Group();
 weapon.position.set(.16,-.08,-.32);
 weapon.scale.setScalar(1.15);
 visual.aim.add(weapon);
 visual.root.rotation.y = .7;
 visual.aim.rotation.x = -.2;
 visual.update(0,0,0);
 visual.melee(0,0,0);
 const start = position(left), rightGrip = position(right), muzzle = position(weapon);
 const contact = start.clone().lerp(position(left.parent!), .58);
 const gun = {group: weapon, reloadContact: weapon.worldToLocal(contact.clone())};
 const pose = reloadMotion(0,.48,true);
 visual.reload(pose,gun);
 expect(position(left).distanceTo(contact)).toBeLessThan(start.distanceTo(contact) * .55);
 expect(position(right).distanceTo(rightGrip)).toBeLessThan(1e-6);
 expect(position(weapon).distanceTo(muzzle)).toBeLessThan(1e-6);

 // Changing weapon or ending the reload returns the ordinary support pose in one frame.
 visual.update(0,0,0); visual.melee(0,0,0);
 expect(position(left).distanceTo(start)).toBeLessThan(.001);
 visual.melee(.6,0,5);
 const inSwing = position(left);
 visual.reload(pose,gun);
 expect(position(left).distanceTo(inSwing)).toBeLessThan(1e-6);
 visual.melee(0,0,0);
 if (!abilityAllowsGunplay(visual.char)) {
   visual.ability('guard','windup'); visual.update(0,0,0);
   const casting = position(left);
   visual.reload(pose,gun);
   expect(position(left).distanceTo(casting)).toBeLessThan(1e-6);
 }
 visual.ability('guard','idle'); weapon.removeFromParent();
}

describe('original World characters in Arena',()=>{
 for (const char of [0,1]) it(`poses the support glove for legacy rig ${char} without moving its weapon grip`,()=>{
   const visual = new ArenaCharacter(char,0xffffff);
   try { checkSupportHand(visual,visual.root.getObjectByName('Hand_L')!,visual.root.getObjectByName('Hand_R')!); }
   finally { visual.dispose(); }
 });
 for(const char of PLAYABLE_HERO_INDICES)it(`loads and independently animates real World character ${char}`,async()=>{
  const source=await read(char),visual=new ArenaCharacter(char,0xffffff,async()=>source),other=new ArenaCharacter(char,0xffffff,async()=>source);
  visual.root.position.set(10,2.6,-4);await Promise.all([visual.ready,other.ready]);
  expect(visual.state).toBe('ready');expect(visual.root.userData.source).toBe('World');
  const bones:THREE.Bone[]=[];visual.root.traverse(o=>{if(o instanceof THREE.Bone)bones.push(o);});expect(bones.length).toBeGreaterThan(12);
  for(let frame=0;frame<120;frame++){visual.update(1/60,frame<60?5.2:0,0,frame>90);visual.root.updateMatrixWorld(true);for(const bone of bones)expect(bone.matrixWorld.elements.every(Number.isFinite)).toBe(true);}
  visual.update(0,0,0);const head=bones.find(b=>/^(mixamorig)?head$/i.test(b.name));expect(head,`head: ${bones.map(b=>b.name)}`).toBeTruthy();
  const height=visual.root.worldToLocal(head!.getWorldPosition(new THREE.Vector3())).y;expect(height).toBeGreaterThan(1);expect(height).toBeLessThan(1.85);
  const mesh=(root:THREE.Object3D)=>{let found:THREE.SkinnedMesh|undefined;root.traverse(o=>{if(o instanceof THREE.SkinnedMesh&&!found)found=o;});return found!;};
  expect(mesh(visual.root).geometry).toBe(mesh(other.root).geometry);expect(mesh(visual.root).skeleton).not.toBe(mesh(other.root).skeleton);
  const lit=(mesh(visual.root).material as THREE.Material);if(lit.type!=='MeshBasicMaterial')expect(lit.userData.rimLight,'heroes carry the rim light').toBe(true);
  expect(source.animations.some(a=>a.name===WORLD_HERO_ASSETS[char].run)).toBe(true);
  const wrist = (side: 'left'|'right') => bones.find(b => {
    const name = b.name.toLowerCase().replace(/mixamorig|[\s:_.-]/g,'');
    return name === side+'hand' || name === 'hand'+side[0];
  })!;
  checkSupportHand(visual,wrist('left'),wrist('right'));
  visual.dispose();other.update(1/60,5.2,0);expect(other.state).toBe('ready');other.dispose();
 },30000);
 for (const char of [6,7,8]) it(`keeps regional weapon contacts within reach when crouched and swinging (${char})`,async()=>{
   const source=await read(char), visual=new ArenaCharacter(char,0xffffff,async()=>source);
   try {
     await visual.ready;
     const group=new THREE.Group();group.position.set(.16,-.08,-.32);group.scale.setScalar(1.15);visual.aim.add(group);
     const gun={group,gripContact:new THREE.Vector3(0,-.1,.07),supportContact:new THREE.Vector3(0,-.045,-.18)};
     const hand=visual.root.getObjectByName('Hand_R')!;
     const leftLegBone = (part: string) => {
       let match: THREE.Bone | undefined;
       visual.root.traverse(node => {
         if (node instanceof THREE.Bone && node.name.toLowerCase().replace(/[^a-z]/g, '') === part + 'l') match = node;
       });
       if (!match) throw new Error(`Missing left ${part} bone`);
       return match;
     };
     const thigh = leftLegBone('thigh'), shin = leftLegBone('shin'), foot = leftLegBone('foot');
     const position = (node: THREE.Object3D) => node.getWorldPosition(new THREE.Vector3());
     const shinLength = position(shin).distanceTo(position(foot)), hipHeight = position(thigh).y;
     const distance=()=>hand.getWorldPosition(new THREE.Vector3()).distanceTo(group.localToWorld(gun.gripContact.clone()));
     for(let i=0;i<30;i++){visual.update(1/60,0,0,true);visual.fitWeapon(gun);}
     expect(position(shin).distanceTo(position(foot))).toBeCloseTo(shinLength, 4);
     expect(position(thigh).y).toBeLessThan(hipHeight - .3);
     let clothWeight = 0;
     visual.root.traverse(node => {
       const mesh = node as THREE.Mesh, index = mesh.morphTargetDictionary?.Arena_Crouch;
       if (index !== undefined) clothWeight = Math.max(clothWeight, mesh.morphTargetInfluences![index]);
     });
     expect(clothWeight).toBeGreaterThan(.98);
     expect(visual.aim.position.y).toBeLessThan(1.05);
     expect(distance()).toBeLessThan(.18);
     visual.melee(.6,0,5);group.position.set(.19,.05,-.20);group.rotation.x=.85;
     visual.update(1/60,0,0,true);visual.fitWeapon(gun);
     expect(distance()).toBeLessThan(.18);
     if(char===6){
       const banner=visual.root.getObjectByName('Banner')!,chest=visual.root.getObjectByName('Chest')!;
       const carried=()=>chest.worldToLocal(banner.getWorldPosition(new THREE.Vector3()));
       const anchor=carried();group.position.x-=.12;
       visual.update(1/60,0,0,true);visual.fitWeapon(gun);
       expect(carried().distanceTo(anchor)).toBeLessThan(1e-5);
     }
   } finally {visual.dispose();}
 });
 it('the edict reveal overlays share geometry and skeleton, draw over walls and clean up',async()=>{
  const source=await read(8),visual=new ArenaCharacter(8,0xffffff,async()=>source);await visual.ready;
  expect(visual.revealMeshes).toHaveLength(0);visual.reveal(0);expect(visual.revealMeshes).toHaveLength(0);
  visual.reveal(1);const overlays=[...visual.revealMeshes];expect(overlays.length).toBeGreaterThan(0);
  for(const overlay of overlays){const mesh=overlay.userData.xraySource as THREE.Mesh,material=overlay.material as THREE.MeshBasicMaterial;
   expect(overlay.geometry).toBe(mesh.geometry);expect(overlay.parent).toBe(mesh.parent);expect(material.depthTest).toBe(false);expect(material.depthWrite).toBe(false);
   if((mesh as THREE.SkinnedMesh).isSkinnedMesh)expect((overlay as THREE.SkinnedMesh).skeleton).toBe((mesh as THREE.SkinnedMesh).skeleton);expect(overlay.visible).toBe(mesh.visible);}
  visual.reveal(1);expect(visual.revealMeshes).toHaveLength(overlays.length);
  visual.reveal(0);expect(overlays.every(o=>!o.visible)).toBe(true);
  visual.dispose();expect(overlays.every(o=>!o.parent)).toBe(true);
  const legacy=new ArenaCharacter(0,0xffffff);legacy.reveal(.5);expect(legacy.revealMeshes.length).toBeGreaterThan(0);legacy.dispose();
 },30000);
 it('declares and binds the fifth UV set used by Jeanne metal maps',async()=>{
  const source=await read(6);let checked=0;
  source.scene.traverse(object=>{const mesh=object as THREE.Mesh;if(!mesh.isMesh)return;for(const mat of Array.isArray(mesh.material)?mesh.material:[mesh.material]){const material=mat as THREE.MeshStandardMaterial;if(material.normalMap?.channel!==4)continue;checked++;expect(mesh.geometry.getAttribute('uv4')).toBe(mesh.geometry.getAttribute('texcoord_4'));const shader={vertexShader:'void main(){}'} as Parameters<THREE.Material['onBeforeCompile']>[0];material.onBeforeCompile(shader,{} as THREE.WebGLRenderer);expect(shader.vertexShader).toContain('attribute vec2 uv4;');}});expect(checked).toBeGreaterThan(0);
 });
 it('does not install a disposed asynchronous preview',async()=>{let resolve!:(g:GLTF)=>void;const visual=new ArenaCharacter(2,0,()=>new Promise(r=>resolve=r));visual.dispose();resolve({scene:new THREE.Group(),animations:[]} as unknown as GLTF);await visual.ready;expect(visual.root.userData.source).toBeUndefined();});
});
