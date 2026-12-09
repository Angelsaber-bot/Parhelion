import { afterEach, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { WEAPONS } from '../shared/content.ts';
import { Match } from '../shared/match.ts';
import { getRangeMap, setupRange } from '../shared/maps/trainingRange.ts';
import { ArenaScene } from '../src/rendering/scene.ts';

afterEach(() => vi.unstubAllGlobals());

function triangles(root: THREE.Object3D) {
  let count = 0;
  root.traverseVisible(o => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh) count += (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3;
  });
  return count;
}

it('keeps the equipped remote skin and muzzle while switching only the far-distance draw geometry', async () => {
  const ctx = { clearRect() {}, fillRect() {}, fillText() {} };
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });
  const match = new Match(getRangeMap(), '1v1');
  setupRange(match);
  const p = match.snapshot().players.find(it => it.weapon === 0)!;
  const state = { scene: new THREE.Scene(), avatars: new Map(), camera: new THREE.PerspectiveCamera(78, 1, .15, 260),
    cameraBudget: { limited: false }, renderer: { domElement: { height: 168 } }, smokes: [], lastAnim: 0 };
  const scene = state as unknown as ArenaScene;
  const draw = (depth: number, x = 0) => ArenaScene.prototype.syncAvatar.call(scene, p, [x,0,-depth], 0,0,false);
  draw(20);
  const avatar = state.avatars.get(p.id)!;
  await avatar.presentation.ready;
  const mount = avatar.gun as THREE.Group;
  const muzzle = avatar.muzzle as THREE.Object3D;
  const full = avatar.presentation.group as THREE.Group;
  expect(full.userData.artState).toBe('ready');
  expect(triangles(mount)).toBeGreaterThan(18000);
  const before = muzzle.getWorldPosition(new THREE.Vector3());
  state.cameraBudget.limited = true;
  draw(20);
  const distant = mount.getObjectByName('Distant weapon')!;
  expect(distant.visible).toBe(true);
  expect(full.visible).toBe(false);
  expect(triangles(mount)).toBeLessThan(350);
  expect(muzzle.getWorldPosition(new THREE.Vector3()).distanceTo(before)).toBeLessThan(.005);
  draw(3);
  expect(distant.visible).toBe(false);
  expect(full.visible).toBe(true);
  draw(20);
  expect(mount.getObjectByName('Distant weapon')).toBe(distant);
  draw(7.8, 6); // More than 8 metres radially, prominent at this view depth.
  expect(full.visible).toBe(true);
  state.camera.fov = 16;
  state.camera.updateProjectionMatrix();
  draw(20);
  expect(full.visible).toBe(true);
  state.camera.fov = 78;
  state.camera.updateProjectionMatrix();
  state.cameraBudget.limited = false;
  draw(20);
  expect(full.visible).toBe(true);
  expect(avatar.muzzle).toBe(muzzle);
  const mesh = distant.children.find(o => (o as THREE.Mesh).isMesh) as THREE.Mesh;
  const dispose = vi.spyOn(mesh.geometry, 'dispose');
  p.skins[0] = 1;
  draw(20);
  await avatar.presentation.ready;
  expect(dispose).toHaveBeenCalledOnce();
  expect(mount.parent).toBeNull();
  expect(avatar.gun.getObjectByName('Distant weapon')).toBeUndefined();
  state.cameraBudget.limited = true;
  draw(20);
  const second = avatar.distantGun.children.find((o: THREE.Mesh) => o.isMesh);
  const secondDispose = vi.spyOn(second.geometry, 'dispose');
  // All equipped classes retain their finish colours and remote muzzle on a detail switch.
  const length: number[] = [];
  for (const [index, weapon] of WEAPONS.entries()) {
    p.weapon = index;
    p.skins[index] = 1;
    draw(40);
    await avatar.presentation.ready;
    const proxy = avatar.distantGun as THREE.Group;
    const colors = proxy.children.map(o => ((o as THREE.Mesh).material as THREE.MeshToonMaterial).color.getHex());
    expect(colors).toContain(weapon.skins[1].body);
    expect(colors).toContain(weapon.skins[1].accent);
    expect(triangles(proxy)).toBeGreaterThan(0);
    expect(triangles(proxy)).toBeLessThan(1100);
    const size = new THREE.Box3().setFromObject(proxy).getSize(new THREE.Vector3());
    length.push(size.length());
    const attachment = avatar.muzzle;
    draw(2);
    expect(avatar.muzzle).toBe(attachment);
    expect(avatar.presentation.group.visible).toBe(true);
  }
  expect(length[3]).toBeLessThan(length[0]); // SMG and carbine
  expect(length[2]).toBeLessThan(length[4]); // DMR and sniper
  expect(length[6]).toBeGreaterThan(length[5]); // polearm and blade
  avatar.dispose(state.scene);
  expect(secondDispose).toHaveBeenCalledOnce();
});
