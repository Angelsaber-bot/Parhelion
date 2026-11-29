import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { addResidenceBed } from '../src/settlements/residenceBed';
import { SettlementArt } from '../src/settlements/valleyBritainArt';

test('both residence wings have a hanging hem, a filled pillow and the original solid bed footprint', () => {
  for (const side of [-1,1]) {
    const art = new SettlementArt();
    addResidenceBed(art,side,-10.8);
    art.group.updateMatrixWorld(true);
    const quilt = art.group.getObjectByName('bed_folded_quilt') as THREE.Mesh<THREE.BufferGeometry,THREE.MeshStandardMaterial>;
    const base = art.group.getObjectByName('bed_frame') as THREE.Mesh;
    const pillow = art.group.getObjectByName('bed_pillow') as THREE.Mesh;
    const bounds = new THREE.Box3().setFromObject(base), size = bounds.getSize(new THREE.Vector3());
    assert.ok(size.distanceTo(new THREE.Vector3(2.35,.3,1.35)) < .0001);
    assert.deepEqual(art.group.children.filter(m => m.userData.solid),[base]);
    const ray = new THREE.Raycaster();
    function topAt(along: number, across: number, mesh: THREE.Mesh) {
      ray.set(new THREE.Vector3(side*(10.1+along),2,-10.8+side*across),new THREE.Vector3(0,-1,0));
      const hit = ray.intersectObject(mesh, false)[0];
      assert.ok(hit);
      return hit.point.y;
    }
    const crown = topAt(-.6,0,quilt);
    assert.ok(crown > .66 && topAt(-.6,.688,quilt) < crown-.12);
    assert.ok(topAt(.79,0,pillow) > topAt(.79,.45,pillow)+.06);
    assert.ok(quilt.material.map && quilt.material.normalMap && quilt.material.vertexColors);
    assert.ok(new THREE.Box3().setFromObject(art.group.getObjectByName('bed_turned_foot')!).min.y < .001);
  }
});
