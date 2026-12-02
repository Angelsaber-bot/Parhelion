import * as THREE from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { WEAPONS } from '../shared/content.ts';
import { newPlayer } from '../shared/sim.ts';
import { Viewmodel } from '../src/rendering/scene.ts';
import { reloadBeats } from '../src/weapons/reloadMotion.ts';

// Project every mesh's own oriented box, just as the browser capture measures it.
// Viewport coordinates start at the upper left and span zero to one at every aspect.
function screenBounds(root: THREE.Object3D, camera: THREE.PerspectiveCamera) {
  const bounds = new THREE.Box2();
  const point = new THREE.Vector3(), screen = new THREE.Vector2();
  root.traverse(mesh => {
    if (!(mesh instanceof THREE.Mesh)) return;
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    const { min, max } = mesh.geometry.boundingBox;
    for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z]) {
      point.set(x, y, z).applyMatrix4(mesh.matrixWorld).project(camera);
      bounds.expandByPoint(screen.set((1 + point.x) / 2, (1 - point.y) / 2));
    }
  });
  return bounds;
}

afterEach(() => vi.unstubAllGlobals());

it.each([0, 2, 3, 4])('weapon %i frames both magazines and the support palm through handoff on every finish', async weapon => {
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({
    createRadialGradient: () => ({ addColorStop() {} }), fillRect() {},
  }) }) });
  const vm = new Viewmodel(), player = newPlayer('operator', 'A', 5);
  player.alive = true; player.weapon = weapon;
  const { out } = reloadBeats(weapon);
  for (const skin of WEAPONS[weapon].skins.keys()) {
    vm.set(weapon, skin);
    const gun = vm.root.getObjectByName('Equipped weapon')!;
    await vi.waitFor(() => expect(gun.userData.artState).toBe('ready'));
    vm.resetMotion();
    vm.hands.update(player, 0);
    const palm = vm.hands.root.getObjectByName('Support glove')!.getObjectByName('Palm contact')!;
    const incoming = gun.getObjectByName('Incoming reload magazine')!;
    const original = incoming.parent!.children.find(part => part.name.endsWith('__magazine'))!;
    for (const aspect of [390 / 844, 1120 / 700, 16 / 9]) {
      vm.aspect = aspect;
      const camera = new THREE.PerspectiveCamera(58, aspect, .01, 10);
      const pose = (progress: number) => {
        vm.reloading = progress;
        vm.update(0);
        vm.root.updateMatrixWorld(true);
      };
      // The spare first appears below the view while the support hand holds the old part.
      pose(out - .088 + .00001);
      expect(incoming.visible).toBe(true);
      expect(screenBounds(incoming, camera).min.y).toBeGreaterThan(.99);
      for (let frame = 0; frame <= 9; frame++) {
        pose(out + frame / 90);
        const hand = palm.getWorldPosition(new THREE.Vector3()).project(camera);
        const left = screenBounds(incoming, camera).getCenter(new THREE.Vector2());
        const right = screenBounds(original, camera).getCenter(new THREE.Vector2());
        expect((1 - hand.y) / 2).toBeLessThan(.80);
        expect(Math.min(left.y, right.y)).toBeLessThan(.82);
      }
      pose(out + .05);
      const left = screenBounds(incoming, camera).getCenter(new THREE.Vector2());
      const right = screenBounds(original, camera).getCenter(new THREE.Vector2());
      expect(original.visible && incoming.visible).toBe(true);
      for (const center of [left, right]) {
        expect(center.x).toBeGreaterThan(.06);
        expect(center.x).toBeLessThan(.94);
        expect(center.y).toBeGreaterThan(.53);
        expect(center.y).toBeLessThan(.82);
      }
      expect((right.x - left.x) * aspect).toBeGreaterThan(.095); // separation in viewport heights
    }
  }
  vm.clear();
}, 30000);
