import * as THREE from 'three';
import { mergeParts } from './merge';

/** A shutter leaf authored about its pintle. The three returned pieces belong
 * to the caller's existing paint, timber and hardware batches. Distances are metres. */
export function shutterLeaf(width: number, height: number, side: number, angle: number, boarded = false) {
  const frame: THREE.BufferGeometry[] = [], field: THREE.BufferGeometry[] = [], iron: THREE.BufferGeometry[] = [];
  const stile = Math.min(.105, width * .125), rail = .14;
  function board(parts: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number, pitch = 0) {
    parts.push(new THREE.BoxGeometry(w, h, d).rotateX(pitch).translate(side * x, y, z));
  }
  for (const x of [stile / 2, width - stile / 2]) board(frame, x, 0, 0, stile, height, .092);
  const inner = width - 2 * stile;
  for (const y of [-(height - rail) / 2, (height - rail) / 2])
    board(frame, width / 2, y, 0, inner, rail, .092);
  board(frame, width / 2, 0, 0, inner, .092, .092);
  const bay = height / 2 - rail - .046;
  for (const sign of [-1, 1]) {
    const center = sign * (bay / 2 + .046);
    if (boarded) {
      // Rebated panels shed snow. A bevel all round catches light on the raised field.
      const profile = new THREE.Shape();
      const w = inner / 2 - .036, h = bay / 2 - .04;
      profile.moveTo(-w, -h); profile.lineTo(w, -h); profile.lineTo(w, h); profile.lineTo(-w, h); profile.closePath();
      const panel = new THREE.ExtrudeGeometry(profile, { depth: .018, bevelSize: .035, bevelThickness: .022, bevelSegments: 1, steps: 1 });
      field.push(panel.translate(side * width / 2, center, -.024));
    } else {
      const blades = Math.max(3, Math.round(bay / .18));
      const pitch = bay / blades;
      for (let row = 0; row < blades; row++)
        board(field, width / 2, center - bay / 2 + (row + .5) * pitch, 0, inner + .012, pitch * 1.12, .034, -.64);
    }
    const y = sign * (height - rail) / 2;
    iron.push(new THREE.CylinderGeometry(.046, .046, .24, 8).translate(0, y, 0));
    board(iron, width * .26, y, .054, width * .52, .06, .022);
  }
  function finish(parts: THREE.BufferGeometry[]) {
    const mesh = mergeParts(parts).rotateY(-side * angle);
    for (const part of parts) part.dispose();
    return mesh;
  }
  return { frame: finish(frame), field: finish(field), iron: finish(iron) };
}
