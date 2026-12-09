import * as THREE from 'three';
import { deckBeacon } from './regionalLamps';
import { SiteArt } from '../story/campaignSites';
import { SKY_APPROACH_DECKS } from './skyCrownApproach';

const ringRadius = 74, ringSweep = Math.PI * 2 - .9;

function instrumentHousing() {
  const hardware = new SiteArt();
  const sectors = 18, pitch = ringSweep / sectors;
  // Each cover has folded shoulders, a machined outer lip and a sloped underside visible from the valley.
  // Form the two ends against the circular backbone, then join their matching profile edges.
  const profile = [[-2.96, -1.38], [-2.96, 1.34], [-1.85, 2.8], [1.55, 3.65], [4.28, 2.66],
  [6.05, 1.16], [6.05, -.58], [4.45, -2.15], [1.65, -3.56], [-1.48, -2.92]];
  const section = new THREE.Shape(profile.map(([radial, axial]) => new THREE.Vector2(radial, axial)));
  const shell = new THREE.ExtrudeGeometry(section, { depth: 1, bevelEnabled: false });
  const positions = shell.attributes.position;
  for (let i = 0; i < positions.count; i++) {
    const radius = ringRadius + positions.getX(i), axial = positions.getY(i);
    const angle = (.5 - positions.getZ(i)) * (pitch - .024);
    positions.setXYZ(i, Math.cos(angle) * radius, Math.sin(angle) * radius, axial);
  }
  shell.computeVertexNormals();
  for (let i = 0; i < sectors; i++) {
    const angle = (i + .5) * pitch, dirX = Math.cos(angle), dirY = Math.sin(angle);
    hardware.add(shell, i % 3 === 0 ? '#94a8aa' : '#c9cec2', [0, 0, 0], [1, 1, 1], false, 'body', [0, 0, angle]);
    const point = (r: number, tangent: number, axial: number): [number, number, number] =>
      [dirX * r - dirY * tangent, dirY * r + dirX * tangent, axial];
    // Open sight frames project from the major divisions. Their paired feet bear on the casing.
    if (i % 3 === 0) {
      for (const side of [-1, 1]) {
        hardware.beam(point(78.1, side * 4.6, .25), point(85.4, side * 3.4, 1.15), .94, '#566a70', false, 'metal');
        hardware.beam(point(78.1, side * 4.6, -1.35), point(83.9, side * 3.65, .95), .58, '#a99870', false, 'metal');
      }
      hardware.box(point(85.5, 0, 1.15), [1.2, 7.6, 1.06], '#c2b085', false, 'metal', [0, 0, angle]);
      hardware.box(point(84.4, 0, 1.17), [1.55, .58, .58], '#687e81', false, 'metal', [0, 0, angle]);
    }
    // Bronze register marks are inlaid in the broad outward face; every third mark is a double.
    const lip = (ringRadius + 6.05) * Math.cos((pitch - .024) / 2);
    for (const offset of i % 3 === 0 ? [-.84, .84] : [0]) {
      hardware.box([dirX * lip - dirY * offset, dirY * lip + dirX * offset, .19],
        [.18, .5, 1.26], '#c9a36e', false, 'metal', [0, 0, angle]);
    }
  }
  shell.dispose();
  // The open observation gate exposes both ends of the conduit. Recessed sockets and gland nuts
  // close its cross-section while leaving the main opening clear.
  for (const [angle, sign] of [[0, -1], [ringSweep, 1]]) {
    const normal = new THREE.Vector3(-Math.sin(angle) * sign, Math.cos(angle) * sign, 0);
    const base = new THREE.Vector3(Math.cos(angle) * ringRadius, Math.sin(angle) * ringRadius, 0);
    const at = (depth: number, radial = 0, axial = 0): [number, number, number] => [
      base.x + normal.x * depth + radial * Math.cos(angle),
      base.y + normal.y * depth + radial * Math.sin(angle), axial];
    const sleeveRotation: [number, number, number] = [0, 0, angle + (sign < 0 ? Math.PI : 0)];
    hardware.cyl(at(.1), 3.74, .7, '#596d71', false, 'metal', sleeveRotation);
    hardware.cyl(at(.54), 3.12, .22, '#c4a273', false, 'metal', sleeveRotation);
    hardware.cyl(at(.69), 2.62, .14, '#33474f', false, 'body', sleeveRotation);
    for (const [radial, axial] of [[-1.08, -.55], [1.08, -.55], [0, 1.18]]) {
      hardware.cyl(at(.91, radial, axial), .74, .47, '#809697', false, 'metal', sleeveRotation);
    }
  }
  hardware.finish('alpha');
  hardware.root.name = 'ObservationRingHousing';
  for (const mesh of hardware.layers.values()) mesh.raycast = () => { };
  return hardware;
}

/** The Sky Crown's far-view identity from the finale design: a dark sun with a narrow bright rim at the
 * instrument's centre, a thick observation ring with one obvious gap, numbering running along the
 * structure, and warm low lights in the backlit maintenance layer. All visual; nothing here collides.
 * After the handover the sun's core warms and its rim widens. */
export function createSkyCrownLandmarks(instrument: [number, number, number] = [220, 264, 158]) {
  const root = new THREE.Group(); root.name = 'SkyCrownLandmarks';
  const geometries: THREE.BufferGeometry[] = [], materials: THREE.Material[] = [];
  const mesh = (g: THREE.BufferGeometry,
    m: THREE.Material) => {
    geometries.push(g);
    materials.push(m);
    const x = new THREE.Mesh(g, m);
    x.raycast = () => {
    };
    root.add(x);
    return x;
  };
  const coreMat = new THREE.MeshStandardMaterial({ color: 0x15161c, roughness: .9, emissive: 0x000000 });
  const core = mesh(new THREE.SphereGeometry(16, 40, 24), coreMat);
  core.position.set(...instrument);
  core.name = 'DarkSunCore';
  const rimMat = new THREE.MeshBasicMaterial({
    color: 0xfff1c4,
    transparent: true,
    opacity: .55,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false
  });
  const rim = mesh(new THREE.SphereGeometry(17.1, 40, 24), rimMat);
  rim.position.set(...instrument);
  rim.name = 'DarkSunRim';
  // The observation ring: thick, nearly level (above every deck), open by ~50° toward the approach.
  const ringMat = new THREE.MeshStandardMaterial({ color: 0xc9ccc8, roughness: .55, metalness: .35 });
  const ring = mesh(new THREE.TorusGeometry(ringRadius, 2.55, 12, 108, ringSweep), ringMat);
  ring.name = 'ObservationRing';
  ring.position.set(...instrument); ring.rotation.set(Math.PI / 2 - .18, 0, 2.2);
  const housing = instrumentHousing();
  ring.add(housing.root);
  // Numbering and warm duty lights on the decks themselves.
  const art = new SiteArt(), lamp = '#ffc983', plate = '#d8d2c2', ink = '#2f3438';
  const decks = Object.values(SKY_APPROACH_DECKS);
  decks.forEach((d, n) => {
    for (const side of [-1, 1]) {
      const px = d.p[0] + side * (d.w / 2 - .6), pz = d.p[2] - d.d / 2 + .5;
      art.box([px, d.p[1] + 1.6, pz], [1.6, .9, .06], plate);
      for (let k = 0;
        k <= n;
        k++) art.box([px - .6 + (k % 6) * .24, d.p[1] + 1.82 - Math.floor(k / 6) * .3, pz + .04],
          [.12, .22, .02],
          ink);
    }
  });
  for (const key of ['service', 'archive'] as const) {
    const d = SKY_APPROACH_DECKS[key];
    for (let x = -d.w / 2 + 3; x <= d.w / 2 - 3; x += 6) for (const side of [-1, 1]) {
      deckBeacon(art, d.p[0] + x, d.p[1], d.p[2] + side * (d.d / 2 - .4), lamp);
    }
  }
  art.finish('alpha'); art.root.name = 'SkyCrownNumberingAndDutyLights'; root.add(art.root);
  let lastState = -1;
  return {
    root,
    apply(handedOver: boolean) {
      const state = handedOver ? 1 : 0; if (state === lastState) return; lastState = state;
      coreMat.color.setHex(handedOver ? 0x7a5a2a : 0x15161c);
      coreMat.emissive.setHex(handedOver ? 0x5a3a10 : 0x000000);
      rim.scale.setScalar(handedOver ? 1.06 : 1); rimMat.opacity = handedOver ? .7 : .55;
    },
    dispose() {
      root.removeFromParent();
      geometries.forEach(g => g.dispose());
      materials.forEach(m => m.dispose());
      for (const batch of [housing, art]) {
        for (const mesh of batch.layers.values()) mesh.geometry.dispose();
        for (const material of Object.values(batch.materials)) material.dispose();
      }
    },
  };
}
