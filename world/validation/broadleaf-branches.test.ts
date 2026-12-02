import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { clearProductionLandscape } from '../src/map/regionAssets';
import { bakeQuantized, regionLoader } from '../src/rendering/glb';

for (const [region, count] of [['home', 14], ['orleans', 89]] as const) {
  test(region + ' broadleaf forks meet the shipped crowns and generate only for live trunks', async () => {
    const file = readFileSync(new URL('../public/assets/world_' + region + '.visual.glb', import.meta.url));
    const { scene } = await regionLoader().parseAsync(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength), '');
    bakeQuantized(scene);
    const mesh = scene.getObjectByName(region + '_Trees_Trunks') as THREE.Mesh;
    const leaves = scene.getObjectByName(region + '_Trees_Leaves') as THREE.Mesh;
    const reshaped = clearProductionLandscape(region, leaves.name, leaves.geometry)!;
    const crown = new MeshBVH(reshaped);
    const beforeNormal = leaves.geometry.getAttribute('normal'), afterNormal = reshaped.getAttribute('normal');
    assert.equal(reshaped.index!.count, leaves.geometry.index!.count);
    const before = new THREE.Vector3(), after = new THREE.Vector3();
    for (let i = 0; i < beforeNormal.count; i++) {
      before.fromBufferAttribute(beforeNormal, i);
      after.fromBufferAttribute(afterNormal, i);
      assert.ok(before.dot(after) > .35, 'the leaf faces keep their outward orientation');
    }
    const source = mesh.geometry, result = clearProductionLandscape(region, mesh.name, source)!;
    const oldCount = source.getAttribute('position').count, p = result.getAttribute('position');
    assert.equal(p.count - oldCount, count * 90);
    assert.equal(result.index!.count - source.index!.count, count * 120 * 3);
    const axis = new THREE.Vector3(0, 1, 0), tip = new THREE.Vector3(), vertex = new THREE.Vector3();
    for (let tree = 0; tree < count; tree++) {
      // Each bole is followed by two six-sided limbs, each with a five-sided fork.
      const first = oldCount + tree * 90 + 24;
      for (const arm of [first, first + 33]) {
        for (const [start, sides] of [[arm + 12, 6], [arm + 28, 5]]) {
          tip.set(0, 0, 0);
          for (let i = 0; i < sides; i++) tip.add(vertex.fromBufferAttribute(p, start + i));
          tip.divideScalar(sides);
          assert.ok(crown.raycastFirst(new THREE.Ray(tip, axis), THREE.DoubleSide), 'tip reaches the canopy above');
          assert.ok(crown.raycastFirst(new THREE.Ray(tip, axis.clone().negate()), THREE.DoubleSide), 'tip lies inside a leaf mass');
        }
      }
    }
    const removed = source.clone();
    removed.setIndex([]);
    assert.equal(clearProductionLandscape(region, mesh.name, removed), null);
    reshaped.dispose();
    result.dispose();
    removed.dispose();
  });
}
