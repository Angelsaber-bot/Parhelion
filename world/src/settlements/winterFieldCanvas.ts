import * as THREE from 'three';
import type { KyotoWinterArt } from './kyotoWinterArt';

export const canopyPitch = .095;
export const canopyHeight = (z: number) => 3.7 - Math.tan(canopyPitch) * (z + 4.5);

const purlins = [4, 6.5, 9, 11.5, 14];
const bearers = [-12, -7, -2, 3];
function slack(position: number, first: number, last: number, spacing: number) {
  if (position < first || position > last) return Math.min(1, Math.abs(position - THREE.MathUtils.clamp(position, first, last)));
  const t = ((position - first) % spacing) / spacing;
  return 4 * t * (1 - t);
}

/** A single pitched tarpaulin sags between its bearers. The seams, snow and
 * front valance share its measured surface all the way to the free edge. */
export function dressWinterFieldCanopy(a: KyotoWinterArt, linen: THREE.MeshStandardMaterial,
    blue: THREE.MeshStandardMaterial, snow: THREE.MeshStandardMaterial) {
  const xs = [3.3, ...purlins.flatMap(x => x < 14 ? [x, x + .625, x + 1.25, x + 1.875] : [x]), 14.7];
  const stripes = [-11, -8, -5, -2, 1];
  const zs = [...new Set([-12.75, -12.4, -11.85, 3.75, ...stripes.flatMap(z => [z, z + .10]),
    ...bearers.flatMap(z => z < 3 ? [z, z + 1.25, z + 2.5, z + 3.75] : [z])])].sort((l, r) => l - r);
  const height = (x: number, z: number) => canopyHeight(z) - .145 *
    slack(x, 4, 14, 2.5) * slack(z, -12, 3, 5);

  // Cut a closed sheet. Its sculpted bearing surface also serves as collision.
  function panel(rows: number[], thickness: number, lift: number, mat: THREE.MeshStandardMaterial, solid = false) {
    const mesh = new THREE.BoxGeometry(1, 1, 1, xs.length - 1, 1, rows.length - 1);
    const pos = mesh.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      const x = xs[Math.round((pos.getX(i) + .5) * (xs.length - 1))];
      const z = rows[Math.round((pos.getZ(i) + .5) * (rows.length - 1))];
      pos.setXYZ(i, x, height(x, z) + lift + pos.getY(i) * thickness, z);
    }
    mesh.computeVertexNormals();
    a.geo(mesh, mat, 0, 0, 0, 0, 0, 0, solid);
  }
  panel(zs, .042, 0, linen, true);
  for (const z of stripes) panel([z, z + .10], .009, .025, blue);

  // The back hem catches a shallow drift that thins unevenly down the pitch.
  const drift = new THREE.BoxGeometry(11.4, .11, .9, xs.length - 1, 1, 3);
  const pos = drift.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = xs[Math.round((pos.getX(i) / 11.4 + .5) * (xs.length - 1))];
    const t = pos.getZ(i) / .9 + .5;
    const length = .61 + .19 * Math.sin(x * 1.24) + .11 * Math.sin(x * 2.17);
    const z = -12.72 + t * length;
    pos.setXYZ(i, x, height(x, z) + .024 + (pos.getY(i) + .055) * (1 - .87 * t), z);
  }
  drift.computeVertexNormals();
  a.geo(drift, snow, 0, 0, 0);

  const skirt = new THREE.BoxGeometry(11.4, .38, .035, 48, 1, 1);
  const hem = skirt.getAttribute('position');
  for (let i = 0; i < hem.count; i++) {
    const u = hem.getX(i) / 11.4 + .5, x = 3.3 + 11.4 * u;
    const free = hem.getY(i) < 0 ? 1 : 0, fold = Math.cos(u * Math.PI * 24);
    hem.setXYZ(i, x, height(x, 3.75) + .018 - free * (.42 - .10 * fold),
      3.75 + hem.getZ(i) + free * (.045 - .052 * fold));
  }
  skirt.computeVertexNormals();
  a.geo(skirt, linen, 0, 0, 0);
  for (const x of [xs[0], xs[xs.length - 1]]) {
    const edge = new THREE.CatmullRomCurve3(zs.map(z => new THREE.Vector3(x, height(x, z), z)));
    a.geo(new THREE.TubeGeometry(edge, zs.length * 2, .036, 5, false), linen, 0, 0, 0);
  }
}
