import * as THREE from 'three';
import { EGYPT_TEMPLE } from '../map/egyptPlan';
import type { SiteArt } from '../story/campaignSites';

type P = [number, number, number];
const limestone = '#deccaa', shadowStone = '#a38460', faience = '#497e7d', lapis = '#36546a', gold = '#c59d60';

// The unit shaft and bell share eight ridges, like a tied bundle of papyrus stems.
// Rings give the stone a subtle swelling shaft and a concave capital in silhouette.
function reedProfile(rings: readonly [number, number, number][]) {
  const vertices: number[] = [], indices: number[] = [], slices = 24;
  for (const [y, radius, ridge] of rings) {
    for (let k = 0; k < slices; k++) {
      const angle = k * Math.PI * 2 / slices, r = radius + (k % 3 === 0 ? ridge : 0);
      vertices.push(r * Math.cos(angle), y, r * Math.sin(angle));
    }
  }
  for (let row = 0; row < rings.length - 1; row++) for (let k = 0; k < slices; k++) {
    const a = row * slices + k, b = row * slices + (k + 1) % slices;
    indices.push(a, a + slices, b + slices, a, b + slices, b);
  }
  const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geo.setIndex(indices); geo.computeVertexNormals(); return geo;
}
const stalk = reedProfile([[.055, 1.0, .06], [.16, 1.02, .15], [.59, 1.02, .11], [.755, 1.0, .035]]);
const bell = reedProfile([[.77, 1.05, .04], [.795, 1.05, .07], [.845, 1.14, .12],
[.91, 1.60, .13], [.945, 1.82, .07], [.96, 1.85, .04]]);

export function papyrusCapital(art: SiteArt, x: number, y: number, z: number, r: number, h: number) {
  const scale: P = [r, h, r];
  art.add(stalk, limestone, [x, y, z], scale);
  art.cyl([x, y + h * .033, z], r * 1.32, h * .066, shadowStone);
  art.cyl([x, y + h * .751, z], r * 1.09, h * .03, lapis);
  art.cyl([x, y + h * .772, z], r * 1.10, h * .013, gold);
  art.add(bell, faience, [x, y, z], scale);
  art.cyl([x, y + h * .962, z], r * 1.89, h * .012, gold);
  art.box([x, y + h * .983, z], [r * 2.74, h * .045, r * 2.74], limestone);
}

function corniceSection(width: number, depth: number) {
  const xyz: number[] = [], index: number[] = [];
  for (const [out, y] of [[0, 0], [.025, .10], [.12, .28], [.31, .45], [.32, .57]]) {
    const a = width / 2 + out, b = depth / 2 + out;
    xyz.push(-a, y, -b, -a, y, b, a, y, b, a, y, -b);
  }
  for (let level = 0; level < 4; level++) for (let k = 0; k < 4; k++) {
    const a = level * 4 + k, b = level * 4 + (k + 1) % 4;
    index.push(a, b, b + 4, a, b + 4, a + 4);
  }
  index.push(16, 17, 18, 16, 18, 19);
  const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
  geo.setIndex(index); const stone = geo.toNonIndexed(); stone.computeVertexNormals(); geo.dispose(); return stone;
}
const waterCornice = corniceSection(8.85, 4.4);
const lanternCornice = corniceSection(5.9, 2.5);

export function waterPorticoRoof(art: SiteArt, p: readonly number[], yaw: number, raised: boolean) {
  const [x, y, z] = p, rot: P = [0, yaw, 0];
  const stone = (dy: number, dims: P, color: string) => art.box([x, y + dy, z], dims, color, false, 'body', rot);
  stone(5.78, [8.75, .35, 4.30], shadowStone);
  stone(5.98, [8.87, .12, 4.44], lapis);
  art.add(waterCornice, limestone, [x, y + 6.04, z], [1, 1, 1], false, 'body', rot);
  if (raised) {
    // The approaching boat sees light between the lower roof and its raised centre.
    for (const side of [-1, 1]) {
      const dx = 2.56 * side;
      art.box([x + Math.cos(yaw) * dx, y + 6.95, z - Math.sin(yaw) * dx],
        [.57, .71, 2.30],
        shadowStone,
        false,
        'body',
        rot);
    }
    stone(7.32, [5.94, .17, 2.5], faience);
    art.add(lanternCornice, limestone, [x, y + 7.4, z], [1, .67, 1], false, 'body', rot);
  }
}

function carving(outline: [number, number][], depth: number, side: number) {
  const shape = new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(side * x, y)));
  shape.closePath();
  return new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, steps: 1 });
}

/** Fired-colour inlays on the front of the existing inner gate, above the open processional axis. */
export function sunGateRelief(art: SiteArt) {
  const { pylon, terrace } = EGYPT_TEMPLE;
  const x = (pylon.towers[0][1] + pylon.towers[1][0]) / 2, y = terrace[4] + 10.8;
  const z = pylon.z + pylon.depth / 2 - .11;
  art.box([x, y, z - .18], [9.55, 2.12, .47], limestone);
  art.box([x, y, z + .07], [9.12, 1.78, .08], lapis);
  for (const s of [-1, 1]) {
    const wing = carving([[.38, .23], [1.35, .40], [2.75, .40], [4.20, .79], [4.04, .37],
    [3.65, .02], [2.42, -.38], [1.28, -.52], [.50, -.29]], .09, s);
    const feather = carving([[0, 0], [.24, .08], [.07, -.20], [-.42, -.44], [-.31, -.21]], .045, s);
    art.add(wing, gold, [x, y, z + .12]);
    for (let i = 0; i < 8; i++) {
      const t = i / 7;
      const px = x + s * (.98 + 2.87 * t), py = y - .02 + .33 * t + .18 * t * t;
      art.add(feather, i % 3 === 0 ? '#659492' : '#537883', [px, py, z + .216]);
    }
    wing.dispose(); feather.dispose();
    // Two jambs return against the baked stone cheeks, leaving the eight-metre passage free.
    const jx = x + s * 4.5;
    art.box([jx, y - 5.72, z - .08], [.72, 10.14, .70], shadowStone);
    art.box([jx, y - 5.50, z + .27], [.42, 9.62, .05], limestone);
    for (const h of [-9.95, -2.0, -1.48]) {
      art.box([jx, y + h, z - .03], [.8, .12, .76], h === -2 ? gold : faience);
    }
  }
  const bezel = new THREE.LatheGeometry([
    new THREE.Vector2(.51, .12), new THREE.Vector2(.64, .12), new THREE.Vector2(.685, .17),
    new THREE.Vector2(.67, .24), new THREE.Vector2(.55, .275), new THREE.Vector2(.50, .24),
  ], 24);
  const enamel = new THREE.LatheGeometry([
    new THREE.Vector2(.54, .248), new THREE.Vector2(.46, .296), new THREE.Vector2(.29, .326),
    new THREE.Vector2(0, .345),
  ], 24);
  const hub: P = [x, y + .04, z], turn: P = [Math.PI / 2, 0, 0];
  art.add(bezel, gold, hub, [1, 1, 1], false, 'metal', turn);
  art.add(enamel, '#a54f36', hub, [1, 1, 1], false, 'body', turn);
  bezel.dispose(); enamel.dispose();
}
