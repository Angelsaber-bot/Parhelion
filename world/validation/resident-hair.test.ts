import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createResidentPortrait, RESIDENT_PORTRAITS } from '../src/settlements/residentPortrait';
import { residentHairMass } from '../src/settlements/residentHair';

test('the solid crown covers the forehead at and above the widest upper head ring', () => {
  const side = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  for (const region of Object.keys(RESIDENT_PORTRAITS) as (keyof typeof RESIDENT_PORTRAITS)[]) {
    const portrait = createResidentPortrait(region);
    const hair = residentHairMass(region, RESIDENT_PORTRAITS[region]);
    const face = new THREE.Mesh(portrait.head[0].g, side), crown = new THREE.Mesh(hair[0].g, side);
    for (const height of [.116, .128, .138, .15, .165, .172]) for (let j = -8; j <= 8; j++) {
      const angle = j * Math.PI / 20, out = new THREE.Vector3(Math.sin(angle),0,Math.cos(angle));
      const ray = new THREE.Raycaster(out.clone().multiplyScalar(.4).setY(height), out.negate());
      const headHit = ray.intersectObject(face)[0], hairHit = ray.intersectObject(crown)[0];
      assert.ok(headHit && hairHit && headHit.distance - hairHit.distance > .001,
        `${region} y=${height} angle=${angle} hair must cover skin`);
    }
    portrait.dispose();
    hair.forEach(part => part.g.dispose());
  }
  side.dispose();
});
