import * as THREE from 'three';
import { SiteArt } from '../story/campaignSites';
import { HOMEWARD_STOP_PAVING } from '../map/homePlan';

type Point = [number, number, number];
const IRON = '#3e5355', VERDIGRIS = '#648079', BRASS = '#b89a60', TIMBER = '#765b42';
const CREAM = '#e4d9bc', INK = '#485e63';

function returnLamp(art: SiteArt, x: number, y: number, z: number) {
  // One turned profile carries the load from a flared foot to the hexagonal light.
  const profile = [[.38, 0], [.38, .10], [.29, .14], [.29, .26], [.23, .30],
    [.21, .76], [.25, .81], [.25, .90], [.16, .96], [.10, 3.95], [.16, 4.02], [.16, 4.13],
    [.12, 4.16], [.13, 4.45], [.31, 4.57], [.32, 4.63]];
  const shaft = new THREE.LatheGeometry(profile.map(([r, h]) => new THREE.Vector2(r, h)), 16);
  art.add(shaft, IRON, [x, y, z]);
  shaft.dispose();
  art.cyl([x, y + .37, z], .19, .82, IRON, true);
  art.cyl([x, y + 2.35, z], .095, 3.9, IRON, true);
  art.cyl([x, y + .84, z], .255, .06, BRASS);
  const shell = (bottom: number, top: number, radiusBottom: number, radiusTop: number, color: string, lit = false) => {
    const g = new THREE.CylinderGeometry(radiusTop, radiusBottom, top - bottom, 6, 1, false);
    art.add(g, color, [x, y + (bottom + top) / 2, z], undefined, false, lit ? 'glow' : 'body');
    g.dispose();
  };
  shell(4.57, 4.71, .28, .48, BRASS);
  shell(4.71, 5.35, .425, .55, '#ffda98', true);
  shell(5.35, 5.45, .60, .61, VERDIGRIS);
  shell(5.45, 5.73, .62, .245, IRON);
  shell(5.71, 5.83, .25, .235, VERDIGRIS);
  shell(5.83, 6.03, .28, .06, BRASS);
  for (let i = 0; i < 6; i++) {
    const angle = i * Math.PI / 3, sx = Math.sin(angle), sz = Math.cos(angle);
    art.beam([x + sx * .43, y + 4.67, z + sz * .43], [x + sx * .555, y + 5.39, z + sz * .555], .048, IRON);
    art.beam([x + sx * .56, y + 5.45, z + sz * .56], [x + sx * .23, y + 5.73, z + sz * .23], .032, VERDIGRIS);
  }
}

function departureBoard(art: SiteArt, x: number, y: number, z: number, ground: (x: number, z: number) => number) {
  const at = (dx: number, h: number, dz: number): Point => [x + dx, y + h, z + dz];
  for (const side of [-1, 1]) {
    const postX = x + side * 1.04, bottom = ground(postX, z) - .04;
    art.box([postX, (bottom + y + 2.15) / 2, z], [.15, y + 2.15 - bottom, .19], TIMBER, true);
    art.box([postX, bottom + .17, z], [.23, .34, .26], IRON);
    art.beam(at(side * 1.04, 1.90, .015), at(side * 1.04, 2.13, .29), .07, TIMBER);
  }
  art.box(at(0, 1.33, 0), [2.12, 1.42, .135], '#554c40', true);
  art.box(at(0, 1.34, .082), [1.97, 1.26, .035], '#a39472');
  for (const side of [-1, 1]) {
    const cx = side * .475;
    art.box(at(cx, 1.345, .104), [.87, 1.12, .022], CREAM);
    art.box(at(cx, 1.79, .119), [.87, .22, .017], side < 0 ? INK : '#a26749');
    // Solid records on the left and dashed forecasts on the right mirror the story prompt.
    for (let row = 0; row < 4; row++) {
      const h = 1.54 - row * .19;
      art.cyl(at(cx - .312, h, .127), .032, .02, side < 0 ? VERDIGRIS : '#b08356', false, 'body', [Math.PI / 2, 0, 0]);
      const length = .37 + (row % 3) * .04;
      if (side < 0) art.box(at(cx, h, .123), [length, .025, .016], INK);
      else for (const offset of [-.11, .11]) art.box(at(cx + offset, h, .123), [length * .42, .025, .016], INK);
    }
    for (const dx of [-.36, .36]) art.cyl(at(cx + dx, 1.835, .142), .022, .021, BRASS, false, 'body', [Math.PI / 2, 0, 0]);
  }
  const pitch = .28;
  for (const side of [-1, 1]) {
    art.box(at(0, 2.185, side * .216), [2.52, .09, .46], VERDIGRIS, false, 'body', [side * pitch, 0, 0]);
    art.box(at(0, 2.112, side * .438), [2.55, .078, .055], IRON);
  }
  art.box(at(0, 2.28, 0), [2.57, .062, .11], BRASS);
  art.box(at(0, .645, .085), [2.31, .115, .245], TIMBER);
}

function platformBench(art: SiteArt, x: number, y: number, z: number, ground: (x: number, z: number) => number) {
  const at = (dx: number, h: number, dz: number): Point => [x + dx, y + h, z + dz];
  for (const side of [-1, 1]) {
    const dx = side * .79;
    for (const end of [-1, 1]) {
      const footZ = z + end * .23, foot = ground(x + dx, footZ);
      art.beam([x + dx, foot, footZ], at(dx, .43, end * .16), .074, IRON);
    }
    art.box(at(dx, .42, 0), [.10, .09, .55], VERDIGRIS);
    art.beam(at(dx, .42, -.19), at(dx, .97, -.28), .068, IRON);
  }
  art.beam(at(-.79, .28, 0), at(.79, .28, 0), .067, IRON);
  for (const row of [-1, 0, 1]) art.box(at(0, .49, row * .17), [2.10, .066, .157], row ? '#9b7451' : '#a88158', true);
  for (const h of [.72, .90]) art.box(at(0, h, -.21 - (h - .42) * .17), [2.10, .15, .068], '#906b48', false, 'body', [-.17, 0, 0]);
}

export function buildHomewardTimetable(art: SiteArt, ground: (x: number, z: number) => number) {
  const x = 660, z = 79, y = ground(x, z);
  // Staggered setts follow the terrain under the furniture. Each colour joins
  // the existing body mesh; the terrain remains the walking surface here.
  const palette = ['#b5ac9a', '#aca899', '#b1a895', '#a49f91', '#827e70'];
  const faces = palette.map((): number[] => []);
  function layFace(l: number, r: number, a: number, b: number, height: number, tone: number) {
    const nearLeft = [l, ground(l, a) + height, a], farLeft = [l, ground(l, b) + height, b];
    const nearRight = [r, ground(r, a) + height, a], farRight = [r, ground(r, b) + height, b];
    faces[tone].push(...nearLeft, ...farLeft, ...nearRight, ...farLeft, ...farRight, ...nearRight);
  }
  for (const [left, back, right, front] of HOMEWARD_STOP_PAVING) {
    const rows = Math.round((front - back) / .62), depth = (front - back) / rows;
    for (let row = 0; row < rows; row++) {
      const a = back + depth * row + .008, b = a + depth - .016;
      const offset = (row % 2) * .5, columns = Math.ceil((right - left) / 1.12 - offset);
      for (let col = row % 2 ? -1 : 0; col < columns; col++) {
        const edge = left + (col + offset) * 1.12;
        const l = Math.max(left, edge) + .009, r = Math.min(right, edge + 1.12) - .009;
        if (r <= l) continue;
        const tone = Math.abs(col * 7 + row * 11 + Math.floor(col / 3)) % 4;
        layFace(l - .009, r + .009, a - .008, b + .008, .054, 4);
        layFace(l, r, a, b, .071, tone);
      }
    }
  }
  faces.forEach((positions, tone) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    art.add(geometry, palette[tone], [0, 0, 0]);
    geometry.dispose();
  });
  returnLamp(art, x, ground(x, z - 1.4), z - 1.4);
  departureBoard(art, x + 2, y, z - .6, ground);
  platformBench(art, x - 2.5, y, z + .6, ground);
  // Leave a walking aisle between the platform and the west wall of the café.
  const deckX = x - 3.5, deckZ = z + 4, deckY = ground(deckX, deckZ);
  art.box([deckX, deckY + .12, deckZ], [4, .24, 2.5], '#787973', true);
  const stone = ['#afa897', '#b8b09c', '#a59f91', '#b4ac98'];
  for (let row = 0; row < 3; row++) {
    const joints = row === 1 ? [-2, -1.48, -.5, .48, 1.47, 2] : [-2, -1, 0, 1, 2];
    for (let i = 1; i < joints.length; i++) {
      const left = joints[i - 1], right = joints[i];
      art.box([deckX + (left + right) / 2, deckY + .246, deckZ - .82 + row * .82],
        [right - left - .018, .022, .802], stone[(i + row * 2) % stone.length]);
    }
  }
  // Cast brass strips set into the outer course mark the boarding edge.
  for (const dx of [-1.5, -.5, .5, 1.5]) {
    art.box([deckX + dx, deckY + .259, deckZ + .96], [.94, .012, .062], BRASS);
  }
}
