import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { expect, it } from 'vitest';
import { GUN_IDS } from '../shared/content.ts';
import { newPlayer } from '../shared/sim.ts';
import { HeroHands } from '../src/rendering/heroEffects.ts';
import { attachGunArt } from '../src/weapons/gunArt.ts';
import { reloadBeats, reloadMotion } from '../src/weapons/reloadMotion.ts';
import { combatArt, WeaponArtPool } from '../src/weapons/weaponArt.ts';

async function equipped(weapon: number) {
  const art = combatArt(GUN_IDS[weapon])!;
  const bytes = await readFile(new URL('../../assets/weapons/glb/' + art.file + '.glb', import.meta.url));
  const pool = new WeaponArtPool(async () => (await new GLTFLoader().parseAsync(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '',
  )).scene);
  const gun = attachGunArt(weapon, 0, { group: new THREE.Group(), muzzle: new THREE.Object3D() }, true, pool);
  await gun.ready;
  expect(gun.group.userData.artState).toBe('ready');
  return gun;
}

function palm(root: THREE.Object3D, name: string) {
  return root.getObjectByName(name)!.getObjectByName('Palm contact')!.getWorldPosition(new THREE.Vector3());
}

it.each(GUN_IDS)('%s keeps both palms on the actual moving geometry at the contact beats', async id => {
  const weapon = GUN_IDS.indexOf(id), gun = await equipped(weapon);
  const view = new THREE.Group(), hands = new HeroHands(view);
  const player = newPlayer('hero', 'A', 5);
  player.alive = true; player.weapon = weapon;
  view.rotation.set(.4, -.8, .1);
  view.position.set(2, 1, -5);
  view.add(gun.group);
  gun.group.position.set(.13, -.15, -.45);
  gun.group.rotation.set(-.23, .38, -.44);
  gun.group.scale.setScalar(.72);
  hands.update(player, 0);
  const sample = (progress: number) => {
    const motion = reloadMotion(weapon, progress, true);
    gun.animate(0, progress, motion);
    hands.poseFirearm(gun, weapon, motion);
    return palm(hands.root, 'Support glove');
  };
  const { release, out, seat, action } = reloadBeats(weapon);
  const idle = sample(0);
  const contactAt = (point: THREE.Vector3) => gun.group.localToWorld(point.clone());
  expect(idle.distanceTo(contactAt(gun.supportContact))).toBeLessThan(1e-8);
  let atRelease = idle;
  for (const p of [release, out, seat, ...(weapon === 1 ? [action - .043] : [])]) {
    const hand = sample(p);
    expect(hand.distanceTo(contactAt(gun.reloadContact))).toBeLessThan(1e-8);
    expect(palm(hands.root, 'Grip glove').distanceTo(contactAt(gun.gripContact))).toBeLessThan(1e-8);
    if (p === release) atRelease = hand;
    if (p === out) expect(hand.distanceTo(atRelease)).toBeGreaterThan(.02);
  }
  expect(sample(1).distanceTo(idle)).toBeLessThan(1e-8);
  sample(out);
  expect(sample(0).distanceTo(idle)).toBeLessThan(1e-8);

  // The unmagnified sights remain in the player's hands without obstructing the sight picture.
  gun.group.position.set(-gun.sight.x * .72, -gun.sight.y * .72, -.34 - gun.sight.z * .72);
  gun.group.rotation.set(0, 0, 0);
  view.position.set(0, 0, 0); view.rotation.set(0, 0, 0);
  hands.update(player, 1);
  expect(hands.root.visible).toBe(weapon !== 2 && weapon !== 4);
  if (hands.root.visible) {
    sample(0);
    view.updateMatrixWorld(true);
    const sightline = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, 0, -1));
    const visibleHits = sightline.intersectObject(hands.root).filter(hit => {
      for (let o: THREE.Object3D | null = hit.object; o; o = o.parent) if (!o.visible) return false;
      return true;
    });
    expect(visibleHits.map(hit => hit.object.name || hit.object.parent?.name)).toEqual([]);
  }
  hands.dispose(); gun.dispose();
});

it('gives the pose back to a guard, melee weapon, scope or dead player immediately', async () => {
  const gun = await equipped(0), view = new THREE.Group(), hands = new HeroHands(view);
  view.add(gun.group);
  const player = newPlayer('hero', 'A', 2);
  player.alive = true;
  const out = reloadMotion(0, .5);
  hands.update(player, 0); hands.poseFirearm(gun, 0, out);
  player.ability.phase = 'guard';
  hands.update(player, 0);
  const spellHand = palm(hands.root, 'Support glove');
  hands.poseFirearm(gun, 0, out);
  expect(palm(hands.root, 'Support glove').distanceTo(spellHand)).toBeLessThan(1e-8);
  expect(hands.root.getObjectByName('Ability prop')!.visible).toBe(true);
  player.ability.phase = 'idle'; player.weapon = 5;
  hands.update(player, 0); hands.poseFirearm(gun, 5, out);
  expect(hands.root.getObjectByName('Support glove')!.position.toArray()).toEqual([-.23, -.34, -.57]);
  expect(hands.root.getObjectByName('Ability prop')!.visible).toBe(false);
  player.weapon = 4;
  hands.update(player, 1);
  expect(hands.root.visible).toBe(false);
  player.weapon = 0; hands.update(player, 0);
  expect(hands.root.visible).toBe(true);
  hands.hide();
  expect(hands.root.visible).toBe(false);
  player.alive = false; hands.update(player, 0); hands.poseFirearm(gun, 0, out);
  expect(hands.root.visible).toBe(false);
  hands.dispose(); gun.dispose();
});
