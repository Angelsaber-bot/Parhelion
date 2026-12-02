import * as THREE from 'three';
import type { KyotoWinterArt } from './kyotoWinterArt';

/** A bound stack of field blankets: the two webbing rings compress the
 * wrapped cloth, while the underside stays level on the cart or chest. */
export function addWinterSupplyBale(art: KyotoWinterArt, foot: [number, number, number],
    size: [number, number, number], linen: THREE.MeshStandardMaterial, webbing: THREE.MeshStandardMaterial, solid = false) {
  const stations = [-.5, -.45, -.31, -.29, -.25, -.23, 0, .23, .25, .29, .31, .45, .5];
  const profile = [[0,-.39], [0,.39], [.16,.49], [.64,.50], [.88,.45], [.98,.25],
    [1,0], [.96,-.27], [.86,-.46], [.62,-.50], [.15,-.49]];
  const positions: number[] = [], uv: number[] = [], faces: number[] = [], straps: number[] = [];
  for (const [i, x] of stations.entries()) {
    const tied = i === 3 || i === 4 || i === 8 || i === 9;
    const end = Math.max(0, (Math.abs(x) - .45) / .05);
    const crown = 1 - .14 * end - (tied ? .085 : 0), girth = 1 - .065 * end - (tied ? .055 : 0);
    for (const [j, [y, z]] of profile.entries()) {
      positions.push(size[0] * x, size[1] * y * crown, size[2] * z * girth);
      uv.push(x + .5, j / profile.length);
      if (i === stations.length - 1) continue;
      const k = (j + 1) % profile.length, a = i * profile.length;
      const triangles = i === 3 || i === 8 ? straps : faces;
      triangles.push(a+j, a+profile.length+j, a+profile.length+k, a+j, a+profile.length+k, a+k);
    }
  }
  const last = (stations.length - 1) * profile.length;
  for (let j = 1; j + 1 < profile.length; j++) faces.push(0, j, j+1, last, last+j+1, last+j);
  const mesh = new THREE.BufferGeometry();
  mesh.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  mesh.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  mesh.setIndex([...faces, ...straps]);
  mesh.computeVertexNormals();
  const belt = mesh.clone();
  mesh.setIndex(faces); belt.setIndex(straps);
  art.geo(mesh, linen, ...foot, 0, 0, 0, solid);
  art.geo(belt, webbing, ...foot, 0, 0, 0, solid);
}
