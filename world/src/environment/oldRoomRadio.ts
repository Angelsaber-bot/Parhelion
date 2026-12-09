import * as THREE from 'three';
import { SiteArt } from '../story/campaignSites';

type Point = [number, number, number];
type Layer = 'body' | 'metal';

function roundedFace(width: number, height: number, radius: number) {
  const x = width / 2, y = height / 2, r = radius;
  const shape = new THREE.Shape();
  shape.moveTo(-x + r, -y);
  shape.lineTo(x - r, -y); shape.quadraticCurveTo(x, -y, x, -y + r);
  shape.lineTo(x, y - r); shape.quadraticCurveTo(x, y, x - r, y);
  shape.lineTo(-x + r, y); shape.quadraticCurveTo(-x, y, -x, y - r);
  shape.lineTo(-x, -y + r); shape.quadraticCurveTo(-x, -y, -x + r, -y);
  return shape;
}

/** A portable receiver with a Bakelite cabinet and pressed brass fittings. */
export function buildOldRoomRadio() {
  const art = new SiteArt();
  const cabinet = '#596b61', heel = '#394d44', trim = '#b59c6e', shadow = '#413d32';
  const ivory = '#d7c6a1', leather = '#714c36', charcoal = '#38372f';
  const front: Point = [Math.PI / 2, 0, 0];
  function stamp(shape: THREE.Shape,
    position: Point,
    depth: number,
    bevel: number,
    color: string,
    layer: Layer = 'body') {
    const part = new THREE.ExtrudeGeometry(shape, {
      depth, curveSegments: 5, bevelEnabled: bevel > 0, bevelSegments: 2, bevelSize: bevel, bevelThickness: bevel,
    });
    art.add(part, color, position, undefined, false, layer);
    part.dispose();
  }
  function turned(profile: number[][], position: Point, color: string, layer: Layer) {
    const part = new THREE.LatheGeometry(profile.map(([radius, z]) => new THREE.Vector2(radius, z)), 36);
    art.add(part, color, position, undefined, false, layer, front);
    part.dispose();
  }
  function rod(from: Point, to: Point, r0: number, r1: number, color: string) {
    const a = new THREE.Vector3(...from), b = new THREE.Vector3(...to);
    const axis = b.clone().sub(a);
    const geometry = new THREE.CylinderGeometry(r1, r0, axis.length(), 10);
    geometry.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis.normalize()));
    art.add(geometry, color, a.lerp(b, .5).toArray(), undefined, false, 'metal');
    geometry.dispose();
  }

  // Narrower rear moulding and recessed parting line break up the chunky case.
  stamp(roundedFace(.555, .237, .046), [0, .018, -.149], .137, .011, heel);
  stamp(roundedFace(.578, .247, .047), [0, .018, -.014], .012, .005, shadow);
  stamp(roundedFace(.586, .25, .052), [0, .018, .003], .124, .012, cabinet);
  stamp(roundedFace(.571, .239, .047), [0, .018, .138], .012, .004, trim, 'metal');
  stamp(roundedFace(.557, .226, .043), [0, .018, .153], .009, .003, ivory);
  for (const x of [-.214, .214]) for (const z of [-.093, .094]) {
    art.cyl([x, -.129, z], .027, .034, charcoal);
  }
  stamp(roundedFace(.369, .102, .013), [0, -.022, -.164], .008, .003, '#47584d');
  for (let i = 0; i < 7; i++) art.box([-.15 + i * .05, .077, -.159], [.027, .004, .007], shadow);

  // The cloth-covered cone sits behind a rolled rim. Each stamped louvre
  // bows forward, leaving a true opening and a dark contact shadow at its ends.
  const sx = -.128, sy = .016, sz = .166;
  turned([[.105, .002], [.101, .004], [.091, .005], [.083, .002], [.037, -.003], [.0001, 0]],
    [sx, sy, sz + .005], '#454337', 'body');
  turned([[.103, -.002], [.108, .003], [.108, .011], [.103, .016], [.097, .016], [.095, .01], [.095, .001]],
    [sx, sy, sz], trim, 'metal');
  for (let n = -4; n <= 4; n++) {
    const y = n * .0205, half = Math.sqrt(.1 ** 2 - y * y);
    const cross = [[-.003, .006], [-.003, .011], [.002, .014], [.004, .011], [.004, .006]];
    const vertices: number[] = [], index: number[] = [];
    for (let i = 0; i <= 8; i++) {
      const u = i / 8, bulge = .009 * (1 - (2 * u - 1) ** 2);
      for (const [dy, dz] of cross) vertices.push((u * 2 - 1) * half, dy + y, dz + bulge);
    }
    for (let i = 0; i < 8; i++) for (let j = 0; j < cross.length; j++) {
      const a = i * cross.length + j, b = i * cross.length + (j + 1) % cross.length;
      index.push(a, a + cross.length, b, b, a + cross.length, b + cross.length);
    }
    const blade = new THREE.BufferGeometry();
    blade.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    blade.setIndex(index); blade.computeVertexNormals();
    art.add(blade, n % 3 ? '#ad9066' : '#9d815c', [sx, sy, sz], undefined, false, 'metal');
    blade.dispose();
  }

  // Paper tuning scale with two graduated bands and a separate vermilion needle.
  stamp(roundedFace(.22, .077, .011), [.117, .063, .165], .008, .003, '#897252', 'metal');
  stamp(roundedFace(.205, .062, .006), [.117, .063, .177], .001, 0, '#bda26e');
  art.box([.117, .06, .18], [.19, .002, .001], shadow);
  for (let i = 0; i <= 24; i++) {
    const x = .024 + i * .0077, length = i % 4 === 0 ? .014 : .006;
    art.box([x, .062 + length / 2, .18], [.0019, length, .001], charcoal);
    if (i % 2 === 0) art.box([x, .053, .18], [.002, i % 6 === 0 ? .009 : .004, .001], '#815e45');
  }
  art.box([.14, .065, .182], [.004, .046, .002], '#9c3325');
  for (const [x, radius, pointer] of [[.061, .028, -.52], [.177, .038, .66]]) {
    const y = -.037;
    turned([[.0001, 0], [radius + .005, 0], [radius + .005, .006], [radius, .009],
    [radius * .95, .023], [radius * .79, .028], [.0001, .028]], [x, y, .166], charcoal, 'body');
    turned([[radius * .71, .027], [radius * .73, .029], [radius * .64, .03], [.0001, .03]],
      [x, y, .166], '#b3996b', 'metal');
    art.beam([x, y, .198], [x + Math.sin(pointer) * radius * .74, y + Math.cos(pointer) * radius * .74, .198],
      .003, '#514335');
  }

  // A leather strap grows out of the two pivot saddles. The opening below
  // its padded grip is wide enough for fingers; the patched aerial clears it.
  const strap = new THREE.Shape();
  strap.moveTo(-.222, .142); strap.lineTo(-.216, .237);
  strap.quadraticCurveTo(-.213, .28, -.164, .285); strap.quadraticCurveTo(0, .304, .164, .285);
  strap.quadraticCurveTo(.213, .28, .216, .237); strap.lineTo(.222, .142); strap.lineTo(.202, .142);
  strap.lineTo(.194, .232); strap.quadraticCurveTo(.191, .257, .159, .26);
  strap.quadraticCurveTo(0, .277, -.159, .26); strap.quadraticCurveTo(-.191, .257, -.194, .232);
  strap.lineTo(-.202, .142); strap.closePath();
  stamp(strap, [0, 0, -.017], .029, .0025, leather);
  for (const x of [-.211, .211]) {
    art.box([x, .145, -.002], [.04, .014, .048], trim, false, 'metal');
    art.cyl([x, .16, .003], .018, .041, leather, false, 'body', front);
    art.cyl([x, .16, .025], .009, .006, trim, false, 'metal', front);
  }
  const pivot: Point = [-.231, .145, -.084];
  art.cyl(pivot, .019, .022, trim, false, 'metal');
  const sleeve: Point = [-.277, .342, -.129], tip: Point = [-.325, .55, -.176];
  rod(pivot, sleeve, .0085, .007, '#8a8e81');
  rod(sleeve, tip, .0055, .0037, '#aeb4a8');
  rod([-.268, .304, -.12], [-.273, .326, -.125], .0099, .0098, '#837454');
  art.cyl(tip, .006, .011, charcoal);
  art.finish('alpha');
  art.root.name = 'PrologueOldRoomRadio';
  art.layers.get('body')!.name = 'OldRoomRadioCabinet';
  art.layers.get('metal')!.name = 'OldRoomRadioHardware';
  for (const mesh of art.layers.values()) mesh.castShadow = true;
  return art;
}
