import * as THREE from 'three';
import { LOOKBACK_CHANNEL } from '../map/valleyFoundationPlan';
import { applyCraftSurface, scaleCraftUvs } from '../settlements/craftSurface';
import { SiteArt } from '../story/campaignSites';

type Ground = (x: number, z: number) => number;
const stone = ['#998d78', '#b6a58c', '#a5957e', '#c2b297'];
const gateStone = ['#a5967f', '#b5a58e', '#ad9e86', '#beae95'];
const oak = '#644a37', iron = '#485652', copper = '#bd915d';
const sheet = ['#426c6c', '#517976', '#52746f', '#476964'];

type Masonry = Map<string, number[]>;
const joint = .018;
const mortar = '#7f786a';
function rectangle(z: number, y: number, width: number, height: number) {
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u,
    v]) => new THREE.Vector2(-z + u * width / 2, y + v * height / 2));
}

/** Each cut stone has a dressed margin, chipped arrises, and shallow chisel strokes.
 * U points toward -Z and V is vertical, so the same face construction follows radial arch joints. */
function dressedStone(faces: Masonry, quad: THREE.Vector2[], x: number, depth: number, tint: string, seed: number) {
  let state = seed + 1;
  const noise = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
  const base = new THREE.Color(tint);
  const tone = (factor: number) => '#' + base.clone().multiplyScalar(factor).getHexString();
  const center = quad.reduce((sum, p) => sum.add(p), new THREE.Vector2()).multiplyScalar(.25);
  const rim: THREE.Vector2[] = [];
  const chippedCorner = seed % 4;
  quad.forEach((p, i) => {
    for (const neighbor of [quad[(i + 3) % 4], quad[(i + 1) % 4]]) {
      const chip = (i === chippedCorner ? .054 : .009) + noise() * .023;
      rim.push(p.clone().lerp(neighbor, chip / p.distanceTo(neighbor)));
    }
  });
  const world = (p: THREE.Vector2, dx: number) => new THREE.Vector3(x + dx, p.y, -p.x);
  function tri(c: string, a: THREE.Vector3, b: THREE.Vector3, d: THREE.Vector3) {
    let points = faces.get(c);
    if (!points) faces.set(c, points = []);
    points.push(a.x, a.y, a.z, b.x, b.y, b.z, d.x, d.y, d.z);
  }
  const shoulder = depth / 2 - .024;
  for (let i = 0; i < rim.length; i++) {
    const a = rim[i], b = rim[(i + 1) % rim.length];
    const lo = world(a, -shoulder), hi = world(a, shoulder);
    const endLo = world(b, -shoulder), endHi = world(b, shoulder);
    tri(tint, lo, endLo, hi); tri(tint, endLo, endHi, hi);
  }
  for (const sign of [-1, 1]) {
    const faceX = sign * depth / 2;
    const edge = rim.map(p => p.clone().addScaledVector(center.clone().sub(p).normalize(), .012 + noise() * .016));
    const cut = tone(.94), centerPoint = world(center, faceX + sign * .002);
    const facet = (c: string, a: THREE.Vector3, b: THREE.Vector3, d: THREE.Vector3) =>
      sign > 0 ? tri(c, a, b, d) : tri(c, a, d, b);
    for (let i = 0; i < edge.length; i++) {
      const j = (i + 1) % edge.length, a = world(edge[i], faceX), b = world(edge[j], faceX);
      const outerA = world(rim[i], sign * shoulder), outerB = world(rim[j], sign * shoulder);
      facet(i % 2 === 0 ? cut : tint, outerA, outerB, a); facet(cut, outerB, b, a);
      facet(tone([1, .991, 1.004, .997][(i + seed) % 4]), a, b, centerPoint);
    }
    // Interrupted diagonal strokes sit a few millimetres proud of the flat face.
    // Their alternating light/dark lips stay legible in the approach and reverse view.
    const uv = (u: number, v: number) => quad[0].clone().lerp(quad[1], u)
      .lerp(quad[3].clone().lerp(quad[2], u), v);
    const groups = depth > .95 ? 2 : 1;
    for (let cluster = 0; cluster < groups; cluster++) {
      const startU = .11 + cluster * .43 + noise() * .14, startV = .24 + noise() * .37;
      const uAxis = quad[0].distanceTo(quad[1]), vAxis = quad[0].distanceTo(quad[3]);
      const step = Math.min(.032 / uAxis, .04), width = .006 / uAxis;
      for (let n = 0; n < 4; n++) {
        const u = startU + n * step, v = startV + noise() * .045;
        const du = (.032 + noise() * .024) / uAxis, dv = (.03 + noise() * .046) / vAxis;
        const a = world(uv(u, v), faceX + sign * .003), b = world(uv(u + du, v + dv), faceX + sign * .003);
        const middle = uv(u + du * .52, v + dv * .54);
        const tip = world(middle, faceX + sign * .0045);
        facet(tone(.82), a, tip, world(uv(u + du * .52 - width, v + dv * .54), faceX + sign * .003));
        facet(tone(1.065), a, world(uv(u + du * .52 + width, v + dv * .54), faceX + sign * .003), b);
      }
    }
  }
}

/** A segmental stone arch carries an open, cross-gabled housing for the copper signal wheel. */
export function buildLookbackGate(art: SiteArt, ground: Ground) {
  const x = -263, center = -27.6, piers = [center - 6, center + 6];
  const lintel = Math.max(...piers.map(z => ground(x, z))) + 5.15;
  const crown = lintel - .45, radius = 10.1, arc = Math.asin(5.62 / radius);
  const pedestalTop = crown - radius * (1 - Math.cos(arc)) + .11;

  const faces: Masonry = new Map();
  let block = 0;
  for (const z of piers) {
    const base = ground(x, z);
    // The buried core keeps the original pier contact and collision footprint.
    art.box([x, (base + lintel) / 2, z], [1.18, lintel - base, 1.18], '#706b5d', true);
    // Keep the broad footing as the original solid; only its dressed surface is irregular.
    const footing = new THREE.BoxGeometry(1.65, .56, 1.65).toNonIndexed().translate(x, base + .27, z);
    art.solids.push(new THREE.BufferGeometry().setAttribute('position', footing.getAttribute('position')));
    footing.dispose();
    dressedStone(faces, rectangle(z, base + .27, 1.65, .56), x, 1.65, '#988b76', ++block);
    art.box([x, (base + lintel) / 2, z], [1.268, lintel - base, 1.268], mortar);
    const course = (lintel - base - .55) / 9;
    for (let row = 0; row < 9; row++) {
      const y = base + .55 + (row + .5) * course;
      const cut = row % 2 ? .23 : -.19;
      for (const [a, b] of [[-.65, cut - joint / 2], [cut + joint / 2, .65]]) {
        const offset = (a + b) / 2, len = b - a;
        const outline = rectangle(z + (row % 2 ? 0 : offset), y, row % 2 ? 1.30 : len, course - joint);
        dressedStone(faces, outline, x + (row % 2 ? offset : 0), row % 2 ? len : 1.30,
          gateStone[(row * 7 + (a < -.6 ? 0 : 2) + Math.floor(row / 3) + piers.indexOf(z)) % 4], ++block);
      }
    }
    dressedStone(faces, rectangle(z, pedestalTop, 1.66, .25), x, 1.67, gateStone[3], ++block);
    dressedStone(faces, rectangle(z, lintel - .11, 1.55, .24), x, 1.60, gateStone[0], ++block);
  }

  // Cut each voussoir radially. The bevel catches grazing light on both faces.
  // In shape space the horizontal dimension becomes world Z after rotation.
  function archPoint(r: number, angle: number) {
    return new THREE.Vector2(r * Math.sin(angle), r * Math.cos(angle) - radius);
  }
  const blocks = 17;
  const bed = new THREE.Shape();
  for (let i = 0; i <= blocks; i++) {
    const p = archPoint(radius + .025, -arc + 2 * arc * i / blocks);
    if (i === 0) bed.moveTo(p.x, p.y); else bed.lineTo(p.x, p.y);
  }
  for (let i = blocks; i >= 0; i--) {
    const p = archPoint(radius + .46, -arc + 2 * arc * i / blocks);
    bed.lineTo(p.x, p.y);
  }
  const bedding = new THREE.ExtrudeGeometry(bed, { depth: 1.105, bevelEnabled: false });
  art.add(bedding, mortar, [x - 1.105 / 2, crown, center], [1, 1, 1], false, 'body', [0, Math.PI / 2, 0]);
  bedding.dispose();
  for (let i = 0; i < blocks; i++) {
    const keystone = i === 8, gap = joint / (2 * radius);
    const a = -arc + i / blocks * 2 * arc + gap, b = -arc + (i + 1) / blocks * 2 * arc - gap;
    const inside = keystone ? radius - .12 : radius, outside = radius + (keystone ? .66 : .49);
    const origin = new THREE.Vector2(-center, crown);
    const outline = [archPoint(inside, a), archPoint(inside, b), archPoint(outside, b), archPoint(outside, a)].map(p => p.add(origin));
    dressedStone(faces,
      outline,
      x,
      keystone ? 1.29 : 1.15,
      keystone ? '#cdbda0' : gateStone[(i * 3 + Math.floor(i / 3)) % 4],
      ++block);
  }
  // One stone draw for both piers and the whole arch. Keep grain to physical scale
  // on faces and reveals; the remaining body draw also contains untreated wood.
  const positions: number[] = [], colors: number[] = [];
  for (const [shade, points] of faces) {
    const color = new THREE.Color(shade);
    for (let i = 0; i < points.length; i += 3) {
      positions.push(points[i], points[i + 1], points[i + 2]);
      colors.push(color.r, color.g, color.b);
    }
  }
  const stoneGeometry = new THREE.BufferGeometry()
    .setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    .setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  stoneGeometry.computeVertexNormals();
  scaleCraftUvs(stoneGeometry, 'stone');
  const stoneMaterial = applyCraftSurface(art.materials.body.clone(), 'stone');
  const masonry = new THREE.Mesh(stoneGeometry, stoneMaterial);
  masonry.name = 'LookbackGateMasonry';
  masonry.receiveShadow = true;
  art.root.add(masonry);
  // The site owns the mesh and its private material. The craft textures are shared.
  art.materials.body.addEventListener('dispose', () => { stoneGeometry.dispose(); stoneMaterial.dispose(); });
  for (const dz of [-4.6, -3.3, 3.3, 4.6]) {
    const topOfArch = crown - radius + Math.sqrt((radius + .49) ** 2 - dz ** 2);
    art.box([x, (topOfArch + lintel) / 2, center + dz], [.40, lintel - topOfArch + .04, .28], oak);
  }
  art.box([x, lintel + .14, center], [1.25, .30, 14.05], oak);

  const eave = lintel + .33, ridge = eave + .87, halfRoof = 1.53;
  const wingPitch = Math.atan2(ridge - eave, halfRoof);
  // The wings terminate at the lantern walls. Their battens drain downslope.
  for (const end of [-1, 1]) {
    for (const side of [-1, 1]) {
      for (let bay = 0; bay < 6; bay++) {
        const z = center + end * (1.6 + (bay + .5) * .94);
        art.box([x + side * halfRoof / 2, (ridge + eave) / 2, z],
          [Math.hypot(halfRoof, ridge - eave), .12, .94], sheet[bay % 4], false, 'metal', [0, 0, -side * wingPitch]);
        art.beam([x, ridge + .064, z + end * .46],
          [x + side * halfRoof, eave + .064, z + end * .46],
          .047,
          '#76918a',
          false,
          'metal');
      }
      art.box([x + side * halfRoof, eave - .065, center + end * 4.42], [.15, .20, 5.66], oak);
    }
    for (const dz of [1.68, 3.70, 5.96, 7.15]) {
      const z = center + end * dz;
      art.box([x, eave - .11, z], [3.12, .18, .16], oak);
      for (const side of [-1, 1]) art.beam([x, ridge - .05, z], [x + side * halfRoof, eave - .09, z], .15, oak);
    }
    art.box([x, ridge + .05, center + end * 4.42], [.17, .14, 5.66], '#708b81', false, 'metal');
  }

  const housing = 1.58, lip = 1.94, sill = lintel + .28;
  const shoulders = ridge + .40, peak = shoulders + 1.05;
  for (const dz of [-housing, housing]) {
    art.box([x, sill, center + dz], [2.76, .24, .26], oak);
    art.box([x, shoulders - .06, center + dz], [3.38, .16, .16], oak);
  }
  art.cyl([x, sill + .86, center], .09, 2.40, iron, false, 'metal', [0, 0, Math.PI / 2]);
  for (const side of [-1, 1]) {
    const frameX = x + side * 1.18;
    art.box([frameX, sill, center], [.20, .20, housing * 2 + .16], oak);
    for (const dz of [-housing, housing]) {
      art.box([frameX, (sill + shoulders) / 2, center + dz], [.22, shoulders - sill, .22], oak);
      art.beam([frameX, shoulders - .12, center + dz], [frameX, peak - .12, center], .18, oak);
    }
    art.beam([frameX, sill, center], [frameX, peak - .13, center], .11, iron, false, 'metal');
    const hub = sill + .86;
    art.ring([frameX, hub, center], .59, .065, copper, 'metal', [0, Math.PI / 2, 0]);
    for (const dz of [-.84, .84])
      art.beam([frameX, hub, center + dz], [frameX, sill + .05, center + Math.sign(dz) * housing], .13, oak);
    art.box([frameX, hub, center], [.17, .10, housing * 2], iron, false, 'metal');
    art.cyl([frameX, hub, center], .19, .24, copper, false, 'metal', [0, 0, Math.PI / 2]);
  }
  const slope = Math.atan2(peak - shoulders, housing);
  const tip = peak - lip * Math.tan(slope);
  for (const side of [-1, 1]) {
    art.box([x, (peak + tip) / 2, center + side * lip / 2],
      [3.83, .15, Math.hypot(lip, peak - tip)], '#476c67', false, 'metal', [side * slope, 0, 0]);
    for (const dx of [-1.87, -.60, .60, 1.87])
      art.beam([x + dx, peak + .079, center],
        [x + dx, tip + .079, center + side * lip],
        .065,
        '#80948a',
        false,
        'metal');
    art.box([x, tip - .035, center + side * lip], [3.9, .15, .17], oak);
  }
  art.box([x, peak + .09, center], [3.94, .13, .18], copper, false, 'metal');
}

/** Fixed guide rails on masonry seats. The two moving walkways occupy the clear space between them. */
export function buildLookbackBearings(art: SiteArt, ground: Ground) {
  const c = LOOKBACK_CHANNEL;
  const west = c.x - c.halfWidth - c.bank - .45, east = c.x + c.halfWidth + c.bank + .45;
  for (const z of [-31.55, -23.8]) {
    const westTop = ground(west, z) + .09, eastTop = ground(east, z) + .09;
    const level = (x: number) => THREE.MathUtils.lerp(westTop, eastTop, (x - west) / (east - west));
    for (const x of [west, east]) {
      const y = level(x);
      art.box([x, y - .41, z], [.81, .84, .80], stone[0]);
      art.box([x, y - .14, z], [.92, .22, .92], stone[3]);
    }
    art.beam([west, westTop, z], [east, eastTop, z], .20, iron, false, 'metal');
    art.beam([west, westTop + 1.03, z], [east, eastTop + 1.03, z], .14, oak, true);
    for (let bay = 0; bay <= 4; bay++) {
      const x = THREE.MathUtils.lerp(west, east, bay / 4), y = level(x);
      art.box([x, y + .49, z], [.16, 1.03, .16], iron, true, 'metal');
      if (bay < 4) {
        const next = x + (east - west) / 4;
        art.beam([x, y + .18, z], [next, level(next) + .80, z], .085, iron, false, 'metal');
      }
    }
  }
}
