import * as THREE from 'three';
import { expect, it } from 'vitest';
import { WEAPONS } from '../shared/content.ts';
import { attachGunArt } from '../src/weapons/gunArt.ts';
import { reloadBeats, reloadMotion } from '../src/weapons/reloadMotion.ts';
import { combatArt, WeaponArtPool } from '../src/weapons/weaponArt.ts';

function fallback() {
  const group = new THREE.Group(), muzzle = new THREE.Object3D();
  const mag = new THREE.Mesh(new THREE.BoxGeometry(.04, .13, .07), new THREE.MeshBasicMaterial());
  mag.name = 'Reload magazine'; mag.position.set(0, -.1, -.05); mag.rotation.x = .18;
  group.add(mag, muzzle);
  return { group, muzzle, mag };
}

for (const [index, weapon] of WEAPONS.entries()) {
  if (weapon.kind !== 'gun') continue;
  it(`${weapon.id}: every finish moves its own part, carries the same hand contact and returns exactly to rest`, async () => {
    const def = combatArt(weapon.id)!;
    for (const [skin] of weapon.skins.entries()) {
      const gun = attachGunArt(index, skin, fallback(), skin % 2 === 0, new WeaponArtPool());
      const mount = new THREE.Group(); mount.position.set(.3, .6, -1); mount.rotation.set(.2, .4, -.18);
      mount.scale.setScalar(.72); mount.add(gun.group);
      await gun.ready;
      const part = gun.group.getObjectByName(`${def.file}__${index === 1 ? 'fore_end' : 'magazine'}`)!;
      const bolt = gun.group.getObjectByName(`${def.file}__bolt`)!;
      const sight = gun.sight.clone(), muzzle = gun.muzzle.position.clone(), initial = gun.reloadContact.clone();
      const contactOnPart = part.worldToLocal(gun.group.localToWorld(initial.clone()));
      const position = part.position.clone(), rotation = part.quaternion.clone(), boltRest = bolt.position.clone();
      const checkContact = () => {
        const point = gun.group.worldToLocal(part.localToWorld(contactOnPart.clone()));
        expect(point.distanceTo(gun.reloadContact)).toBeLessThan(1e-7);
      };
      const beats = reloadBeats(index);
      if (index === 1) {
        const charge = gun.group.getObjectByName('Corona charge cell')!;
        gun.animate(0, beats.release);
        const pickup = charge.position.clone(), rotation = charge.quaternion.clone();
        gun.animate(0, beats.out);
        expect(charge.position.distanceTo(pickup)).toBeGreaterThan(.02);
        expect(charge.quaternion.angleTo(rotation)).toBeGreaterThan(.18);
      }
      gun.animate(0, beats.out);
      if (index !== 1) checkContact();
      expect(gun.reloadContact.distanceTo(initial)).toBeGreaterThan(index === 1 ? .10 : .09);
      const incoming = gun.group.getObjectByName(index === 1 ? 'Corona charge cell' : 'Incoming reload magazine')!;
      const handoff = beats.out + .05;
      gun.animate(0, handoff);
      expect(incoming.visible).toBe(true);
      if (index === 1) {
        const entry = incoming.position.clone();
        gun.animate(0, beats.seat);
        expect(incoming.position.distanceTo(entry)).toBeGreaterThan(.10);
        expect(incoming.visible).toBe(true);
      } else {
        expect(part.visible).toBe(true);
        const firstMesh = (root: THREE.Object3D) => root.getObjectByProperty('isMesh', true) as THREE.Mesh;
        expect(firstMesh(part).geometry).toBe(firstMesh(incoming).geometry);
        expect(firstMesh(part).material).toBe(firstMesh(incoming).material);
        const delta = part.getWorldPosition(new THREE.Vector3()).distanceTo(incoming.getWorldPosition(new THREE.Vector3()));
        expect(delta).toBeGreaterThan(.08);
        const halfway = gun.reloadContact.clone();
        gun.animate(0, beats.seat);
        expect(incoming.visible).toBe(false);
        gun.animate(0, handoff); // Rewind and resample after seating.
        expect(gun.reloadContact.distanceTo(halfway)).toBeLessThan(1e-9);
      }
      const partCount = gun.group.getObjectsByProperty('name', part.name)
        .filter(o => o.parent?.name === `${def.file}_ROOT`).length;
      expect(partCount).toBe(1);
      gun.animate(0, beats.seat);
      if (index !== 1) {
        checkContact();
        expect(gun.reloadContact.distanceTo(initial)).toBeLessThan(1e-8);
      }
      const cycle = beats.action - .043;
      gun.animate(0, cycle, reloadMotion(index, cycle, true));
      expect(bolt.position.distanceTo(boltRest)).toBeGreaterThan(.01);
      gun.animate(0, 0);
      expect(incoming.visible).toBe(false); expect(part.visible).toBe(true);
      expect(gun.reloadContact.distanceTo(initial)).toBeLessThan(1e-8);
      expect(part.position).toEqual(position); expect(part.quaternion.toArray()).toEqual(rotation.toArray());
      expect(bolt.position).toEqual(boltRest);
      expect(gun.sight).toEqual(sight); expect(gun.muzzle.position).toEqual(muzzle);
      gun.dispose();
    }
  }, 30000);
}

it('retains the fallback reload phase across async art replacement and resets immediately after cancellation', async () => {
  const initial = fallback(), gun = attachGunArt(0, 0, initial, true, new WeaponArtPool());
  const start = gun.reloadContact.clone(), rest = initial.mag.position.clone();
  const { out } = reloadBeats(0);
  gun.animate(0, out);
  expect(initial.mag.position.distanceTo(rest)).toBeGreaterThan(.09);
  const excursion = gun.reloadContact.clone().sub(start);
  await gun.ready;
  const posed = gun.reloadContact.clone();
  expect(initial.group.parent).toBeNull();
  gun.animate(0, 0);
  expect(posed.distanceTo(gun.reloadContact)).toBeGreaterThan(.09);
  expect(posed.clone().sub(gun.reloadContact).distanceTo(excursion)).toBeLessThan(.025);
  gun.dispose();
});
