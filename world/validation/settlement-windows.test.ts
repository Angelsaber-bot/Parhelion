import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { buildAlphaSettlement } from '../src/settlements/alpha';
import { batchSettlementVisuals } from '../src/settlements/core';
import { buildBritainSettlement } from '../src/settlements/britain';
import { buildWinterSettlement } from '../src/settlements/winter';

test('all twelve residence windows have one recessed, light-transmitting pane visible from both sides', () => {
  const {group} = buildAlphaSettlement();
  batchSettlementVisuals(group);
  const openings = [
    ...[-11,-5.5,5.5,11].map(x => [x,2.5,-1,0]),
    ...[-10.5,10.5].map(x => [x,2.55,-13,Math.PI]),
    ...[-1,1].flatMap(side => [-10.5,-6.5,-3].map(z => [side*14,2.35,z,side*Math.PI/2])),
  ];
  for (const [x,y,z,yaw] of openings) {
    const outward = new THREE.Vector3(Math.sin(yaw),0,Math.cos(yaw));
    const along = new THREE.Vector3(Math.cos(yaw),0,-Math.sin(yaw));
    const center = new THREE.Vector3(x,y-.16,z).addScaledVector(along,.34);
    for (const side of [-1,1]) {
      const ray = new THREE.Raycaster(center.clone().addScaledVector(outward,side*.38), outward.clone().multiplyScalar(-side), .001, .76);
      const hits = ray.intersectObject(group,true);
      assert.equal(hits.length,1);
      const hit = hits[0], mesh = hit.object as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
      assert.ok(mesh.material.transparent && mesh.material.opacity < .5 && !mesh.material.depthWrite && !mesh.castShadow);
      assert.ok(Math.abs(hit.point.clone().sub(center).dot(outward) + .09) < .001);
    }
  }
});

test('shutters in the residence, forge and aid house project from their hinge into the courtyard', () => {
  const specs = [
    {group:buildAlphaSettlement().group, x:5.5,y:2.5,hinge:1.26,z:-.78},
    {group:buildBritainSettlement().group, x:-5.8,y:2.4,hinge:.70,z:6.25},
    {group:buildWinterSettlement().group, x:-4,y:2.1,hinge:1.065,z:4.36},
  ];
  for (const {group,x,y,hinge,z} of specs) {
    group.updateMatrixWorld(true);
    for (const side of [-1,1]) {
      const depth = (offset: number) => new THREE.Raycaster(
        new THREE.Vector3(x+side*(hinge+offset),y,z+1.2), new THREE.Vector3(0,0,-1), .001, 1.3
      ).intersectObject(group,true)[0]?.point.z;
      const root = depth(.11), tip = depth(.46);
      assert.ok(root !== undefined && tip !== undefined && tip-root > .10);
    }
  }
});
