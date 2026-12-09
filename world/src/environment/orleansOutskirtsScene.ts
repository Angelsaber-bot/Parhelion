import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { toonMaterial } from '../rendering/look';
import { EXPANSION_PLANS } from '../map/worldPlan';
import { ORLEANS_BRIDGE_MILL as BM, ORLEANS_OFFSET, ORLEANS_WINDMILL as WM } from '../map/orleansOutskirts';

type Point = [number, number, number];
const oak = '#946f48', heartwood = '#654b39', wetOak = '#715640', iron = '#4d5554';
const canvas = '#e9d9b7', mendedCanvas = '#c9b99b';

function sailWidth(t: number) {
  return 1.12 + .83 * t;
}

// The canvas bellies between its ties. The inner bay is left open for the miller to climb the lattice.
function sailcloth(panel: number): THREE.PlaneGeometry {
  const cloth = new THREE.PlaneGeometry(1, 1, 6, 4);
  const pos = cloth.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const u = pos.getX(i) + .5, alongPanel = pos.getY(i) + .5;
    const v = (panel + alongPanel) / 3;
    const t = (v * 6 + 1) / 7;
    const belly = Math.sin(u * Math.PI) * (.17 + .09 * Math.sin(Math.PI * alongPanel) + .06 * Math.sin(Math.PI * v));
    const looseHem = .1 * Math.sin(v * 6 * Math.PI) * u * u;
    pos.setXYZ(i, -.05 - u * (sailWidth(t) - .12) + looseHem,
      1.88 + (WM.sail - 2.03) * t, .105 + belly + .09 * u * t);
  }
  cloth.computeVertexNormals();
  return cloth;
}

export function createOrleansOutskirtsScene() {
  const [ox, oz] = ORLEANS_OFFSET;
  const root = new THREE.Group();
  root.name = 'OrleansOutskirtsMachines';
  function painted(doubleSided: boolean) {
    const source = new THREE.MeshStandardMaterial({
      name: 'M_OrleansCraft', vertexColors: true,
      side: doubleSided ? THREE.DoubleSide : THREE.FrontSide
    });
    const material = toonMaterial(source);
    source.dispose();
    return material;
  }
  const wood = painted(false), cloth = painted(true);
  const cube = new THREE.BoxGeometry(1, 1, 1), pin = new THREE.CylinderGeometry(1, 1, 1, 10);
  const panels = [0, 1, 2].map(sailcloth);
  const geometryBins = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const finished: THREE.BufferGeometry[] = [];
  const transform = new THREE.Matrix4(), armFrame = new THREE.Matrix4();
  const position = new THREE.Vector3(),
    size = new THREE.Vector3(),
    rotation = new THREE.Euler(),
    turn = new THREE.Quaternion();
  function piece(shape: THREE.BufferGeometry,
    color: string,
    at: Point,
    scale: Point,
    angles: Point = [0, 0, 0],
    material = wood) {
    turn.setFromEuler(rotation.set(...angles));
    transform.compose(position.set(...at), turn, size.set(...scale)).premultiply(armFrame);
    const part = shape.clone().applyMatrix4(transform);
    const tint = new THREE.Color(color), colors = new Float32Array(part.attributes.position.count * 3);
    for (let i = 0; i < colors.length; i += 3) tint.toArray(colors, i);
    part.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    if (!geometryBins.has(material)) geometryBins.set(material, []);
    geometryBins.get(material)!.push(part);
  }
  function finish(group: THREE.Group) {
    for (const [material, parts] of geometryBins) {
      const geometry = mergeGeometries(parts);
      for (const part of parts) part.dispose();
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.userData.dynamic = true;
      group.add(mesh);
      finished.push(geometry);
    }
    geometryBins.clear();
  }

  const W = BM.wheel, sin = Math.sin(BM.yaw), cos = Math.cos(BM.yaw);
  const wheelMount = new THREE.Group();
  wheelMount.name = 'OrleansMillWheelMount';
  wheelMount.position.set(ox + BM.x + cos * W.x + sin * W.z, W.y, oz + BM.z - sin * W.x + cos * W.z);
  wheelMount.rotation.y = BM.yaw;
  root.add(wheelMount);
  const wheel = new THREE.Group();
  wheel.name = 'OrleansMillWheel';
  wheelMount.add(wheel);
  const rimRadius = W.radius - .28, halfStep = Math.PI / 16;
  for (const side of [-1, 1]) {
    const x = side * (W.width / 2 - .14);
    piece(pin, heartwood, [x, 0, 0], [.61, .34, .61], [0, 0, Math.PI / 2]);
    piece(pin, iron, [x + .2 * side, 0, 0], [.49, .12, .49], [0, 0, Math.PI / 2]);
    for (let i = 0; i < 16; i++) {
      const angle = i * 2 * halfStep, y = Math.sin(angle), z = Math.cos(angle);
      // Straight oak felloes meet at each mortised spoke. Two rails carry the paddle boards.
      const joint = angle + halfStep, chordRadius = rimRadius * Math.cos(halfStep);
      piece(cube, i % 3 === 0 ? wetOak : oak,
        [x, Math.sin(joint) * chordRadius, Math.cos(joint) * chordRadius],
        [.25, 2 * rimRadius * Math.sin(halfStep) + .025, .36], [-joint, 0, 0]);
      if (i % 2 === 0) {
        piece(cube, heartwood, [x, y * rimRadius * .5, z * rimRadius * .5],
          [.24, .29, rimRadius], [-angle, 0, 0]);
        piece(pin, iron, [x + side * .14, y * rimRadius, z * rimRadius], [.1, .09, .1], [0, 0, Math.PI / 2]);
      }
    }
  }
  for (let i = 0; i < 16; i++) {
    const angle = i * 2 * halfStep;
    const r = W.radius - .43;
    piece(cube, i % 3 === 0 ? heartwood : wetOak, [0, Math.sin(angle) * r, Math.cos(angle) * r],
      [W.width + .12, .13, .85], [-angle, 0, 0]);
  }
  piece(pin, heartwood, [0, 0, 0], [.3, W.width + 2.6, .3], [0, 0, Math.PI / 2]);
  finish(wheel);

  const tower = EXPANSION_PLANS.find(p => p.id === 'orleans')!.sites.find(s => s.id === 'windmill')!;
  const sailMount = new THREE.Group();
  sailMount.name = 'OrleansWindmillSailMount';
  sailMount.position.set(ox + WM.x + Math.sin(WM.yaw) * (WM.reach + .3), tower.position[1] + WM.hub,
    oz + WM.z + Math.cos(WM.yaw) * (WM.reach + .3));
  sailMount.rotation.y = WM.yaw;
  root.add(sailMount);
  const sails = new THREE.Group();
  sails.name = 'OrleansWindmillSails';
  sailMount.add(sails);
  piece(pin, heartwood, [0, 0, 0], [.58, .85, .58], [Math.PI / 2, 0, 0]);
  piece(pin, iron, [0, 0, .42], [.43, .15, .43], [Math.PI / 2, 0, 0]);
  for (let i = 0; i < 4; i++) {
    armFrame.makeRotationZ(i * Math.PI / 2);
    piece(cube, heartwood, [0, WM.sail / 2, 0], [.24, WM.sail, .24]);
    const run = WM.sail - 2.03, spread = sailWidth(1) - sailWidth(0);
    piece(cube, oak, [-(sailWidth(1) + sailWidth(0)) / 2, 1.88 + run / 2, 0],
      [.095, Math.hypot(run, spread), .13], [0, 0, Math.atan2(spread, run)]);
    for (let j = 0; j <= 7; j++) {
      const t = j / 7, width = sailWidth(t);
      const y = 1.88 + run * t;
      piece(cube, oak, [-width / 2, y, 0], [width + .16, .085, .12]);
      if (j % 2 === 1) {
        piece(cube, mendedCanvas, [-width + .04, y, .07], [.17, .07, .30], [0, -.22, 0]);
        piece(cube, mendedCanvas, [-.065, y, .065], [.18, .07, .21]);
      }
    }
    for (const [bay, panel] of panels.entries()) {
      const color = i % 2 === 1 && bay === 1 ? mendedCanvas : bay === 2 ? '#dfcca6' : canvas;
      piece(panel, color, [0, 0, 0], [1, 1, 1], [0, 0, 0], cloth);
    }
    for (const radius of [.78, 1.22]) {
      piece(cube, iron, [0, radius, 0], [.29, .13, .29]);
    }
  }
  finish(sails);
  for (const source of [cube, pin, ...panels]) source.dispose();

  let disposed = false;
  return {
    root, wheel, sails,
    update(dt: number, viewer: { x: number; z: number }) {
      if (disposed) return;
      root.visible = Math.hypot(viewer.x - ox, viewer.z - oz) < 900;
      if (!root.visible) return;
      dt = Number.isFinite(dt) ? Math.min(.1, Math.max(0, dt)) : 0;
      wheel.rotation.x += dt * .5;
      sails.rotation.z += dt * .42;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      root.removeFromParent();
      for (const geometry of finished) geometry.dispose();
      wood.dispose();
      cloth.dispose();
    },
  };
}
