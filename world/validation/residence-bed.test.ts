import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildAlphaSettlement } from '../src/settlements/alpha';
import { batchSettlementVisuals } from '../src/settlements/core';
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


test('installed residence retains the dyed bed panels and both cuff stripes', () => {
  const { group } = buildAlphaSettlement();
  batchSettlementVisuals(group);
  const expected = new Set(['548681','3c6765','c8c5a0','8e83a1','665d79','d4bda6']);
  const actual = new Set<string>(), rgb = new THREE.Color();
  for (const mesh of group.children) {
    if (!(mesh instanceof THREE.Mesh) || !mesh.material.vertexColors || mesh.material.userData.craftSurface !== 'cloth') continue;
    const attr = mesh.geometry.getAttribute('color');
    assert.ok(attr, 'the installed material requires vertex colours');
    assert.equal(attr.count, mesh.geometry.getAttribute('position').count);
    for (let i = 0; i < attr.count; i++) actual.add(rgb.fromBufferAttribute(attr,i).getHexString());
  }
  assert.deepEqual(actual, expected);
});

test('batching one painted material preserves packed vertex opacity and gives unpainted parts white', () => {
  const group = new THREE.Group(), material = new THREE.MeshStandardMaterial({ vertexColors: true });
  const colored = new THREE.PlaneGeometry(1,1), plain = new THREE.PlaneGeometry(1,1);
  const rgba = new Uint8Array(colored.attributes.position.count * 4);
  for (let i=0; i<rgba.length; i+=4) rgba.set([255,160,32,100],i);
  colored.setAttribute('color',new THREE.Uint8BufferAttribute(rgba,4,true));
  group.add(new THREE.Mesh(colored,material),new THREE.Mesh(plain,material));
  batchSettlementVisuals(group);
  assert.equal(group.children.length,1);
  const attr = (group.children[0] as THREE.Mesh).geometry.getAttribute('color');
  assert.equal(attr.itemSize,4);
  assert.ok(Math.abs(attr.getW(0) - 100/255) < 1e-5);
  assert.ok(Math.abs(attr.getY(0) - 160/255) < 1e-5);
  assert.deepEqual([attr.getX(6),attr.getY(6),attr.getZ(6),attr.getW(6)],[1,1,1,1]);
});
