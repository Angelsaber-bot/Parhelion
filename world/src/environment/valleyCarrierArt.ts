import * as THREE from 'three';
import { SiteArt } from '../story/campaignSites';

const TEAL = '#4d7877', IRON = '#374c53', WOOD = '#977853', CREAM = '#d9c9a1', BRASS = '#ac925f';
export const CARRIER_CABLE_HEIGHT = 6.15;

function rolledRoof(art: SiteArt) {
  const halfWidth = 2.96, edge = 3.57;
  const height = (x: number) => edge + .36 * (1 - (x / halfWidth) ** 2);
  const sections = Array.from({ length: 13 }, (_, i) => halfWidth * (i / 6 - 1));
  function sheet(z: number, depth: number, offset: number, thickness: number, color: string) {
    const section = new THREE.Shape();
    section.moveTo(-halfWidth, edge + offset);
    for (const x of sections.slice(1)) section.lineTo(x, height(x) + offset);
    for (const x of [...sections].reverse()) section.lineTo(x, height(x) + offset - thickness);
    section.closePath();
    const geometry = new THREE.ExtrudeGeometry(section, { depth, bevelEnabled: false });
    art.add(geometry, color, [0, 0, z]);
    geometry.dispose();
  }
  sheet(-2.43, 4.86, 0, .12, TEAL);
  for (const z of [-2.44, -1.2, 0, 1.2, 2.39]) sheet(z, .06, .037, .052, IRON);
}

// The winding axle and spokes meet the existing operating point on the inboard face.
export function dressCarrier(art: SiteArt) {
  rolledRoof(art);
  for (let i = 0; i < 12; i++) {
    art.box([-2.71 + i * .493, .012, 0], [.481, .025, 4.77], i % 3 ? WOOD : '#a18564');
  }
  for (const side of [-1, 1]) {
    const x = side * 2.85;
    // Enamel kick panels below the open view from the passenger deck.
    art.box([x, .31, 0], [.077, .52, 4.76], TEAL);
    art.box([x, .56, 0], [.088, .05, 4.80], CREAM);
    for (const z of [-2.31, -.8, .8, 2.31]) {
      art.box([x, .55, z], [.11, 1.04, .085], IRON);
      art.cyl([x + side * .057, .30, z], .032, .024, BRASS, false, 'body', [0, 0, Math.PI / 2]);
    }
    art.box([side * 2.96, 3.48, 0], [.12, .19, 4.88], CREAM);
    for (const z of [-2.1, 2.1]) {
      art.beam([side * 2.60, 2.95, z], [side * 2.0, 3.50, z], .11, IRON);
      art.beam([side * 2.6, 1.02, z], [x, 1.05, z], .10, TEAL);
    }
    // All four hanger feet sit on the roof ribs. A single pivot per cable
    // follows the exact path point even as the slope or heading changes.
    const hangerX = side * 2;
    for (const z of [-1.18, 1.22]) {
      art.box([hangerX, 3.80, z], [.39, .13, .28], IRON);
      art.beam([hangerX, 3.82, z], [hangerX, CARRIER_CABLE_HEIGHT, 0], .15, IRON);
    }
    art.cyl([hangerX, CARRIER_CABLE_HEIGHT, 0], .235, .19, TEAL, false, 'metal', [0, 0, Math.PI / 2]);
    art.cyl([hangerX + side * .105, CARRIER_CABLE_HEIGHT, 0], .103, .05, BRASS, false, 'metal', [0, 0, Math.PI / 2]);
    art.box([side * 1.42, .31, 2.35], [2.80, .52, .074], TEAL);
    art.box([side * 1.42, .56, 2.35], [2.82, .05, .084], CREAM);
  }
  art.cyl([1.6, 1.17, 1.45], .082, .28, IRON, false, 'metal', [Math.PI / 2, 0, 0]);
  for (let n = 0; n < 3; n++) {
    const angle = n * Math.PI * 2 / 3;
    art.beam([1.6, 1.17, 1.45],
      [1.6 + .24 * Math.cos(angle), 1.17 + .24 * Math.sin(angle), 1.45],
      .041,
      BRASS,
      false,
      'metal');
  }
}
