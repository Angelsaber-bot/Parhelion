import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Collider } from '../player/player';
import type { Marker } from '../core/types';
import { QIN_LIFT, qinToWorld } from '../map/qinPlan';

export const QIN_LIFT_LABEL: readonly [string, string] = ['升降机关 · 起落竖井', 'Lift · raise or lower the shaft cage'];
export const QIN_LIFT_MARKERS = [QIN_LIFT.markers.top, QIN_LIFT.markers.bottom];

/**
 * 升降机关: a timber cage on bronze chains running between the ridge headframe and the
 * garrison avenue. Its floor is a moving collider (geometry shifted, BVH refitted), so a
 * player standing on it is carried. A bar closes the shaft mouth whenever the cage is away.
 */
export function createQinLift(convert: (m: THREE.Material) => THREE.Material = m => m) {
  // Qin stands turned half a circle: the authored north (boarding) side faces world south (+z).
  const [X, Z] = qinToWorld(QIN_LIFT.x, QIN_LIFT.z), N = 1, H = QIN_LIFT.half - .15;
  const root = new THREE.Group(); root.name = 'QinLift';
  const material = convert(new THREE.MeshStandardMaterial({ name: 'M_QinCraft', vertexColors: true, roughness: .8 }));
  const parts: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, color: string, m: THREE.Matrix4) => {
    const p = g.toNonIndexed().applyMatrix4(m);
    g.dispose();
    p.deleteAttribute('uv');
    const c = new THREE.Color(color),
      a = new Float32Array(p.attributes.position.count * 3);
    for (let i = 0;
      i < a.length;
      i += 3) {
      a[i] = c.r;
      a[i + 1] = c.g;
      a[i + 2] = c.b;
    } p.setAttribute('color', new THREE.BufferAttribute(a, 3));
    parts.push(p);
  };
  const box = (x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    color: string) => add(new THREE.BoxGeometry(w, h, d), color, new THREE.Matrix4().makeTranslation(x, y, z));
  const beam = (a: [number,
    number,
    number],
    b: [number,
      number,
      number],
    width: number,
    depth: number,
    color: string) => {
    const start = new THREE.Vector3(...a), end = new THREE.Vector3(...b);
    const delta = end.clone().sub(start);
    const rotation = new THREE.Quaternion().setFromUnitVectors(THREE.Object3D.DEFAULT_UP, delta.clone().normalize());
    add(new THREE.BoxGeometry(width, delta.length(), depth), color,
      new THREE.Matrix4().compose(start.lerp(end, .5), rotation, new THREE.Vector3(1, 1, 1)));
  };
  const timber = '#5c4532', sapwood = '#8c6c4b', lacquer = '#7e2c24', red = '#a63a2c';
  const patina = '#5f7c66', brass = '#a8854a', black = '#201e1d';
  // Full-width boarding openings face the two landings. Only the side walls carry lattice.
  const post = H - .15;
  box(0, -.23, 0, H * 2, .34, H * 2, timber);
  const plank = H * 2 / 9;
  for (let i = 0; i < 9; i++) box(-H + plank * (i + .5), -.035, 0, plank - .014, .07, H * 2, i % 3 ? sapwood : timber);
  for (const side of [-1, 1]) {
    const x = side * post;
    box(x, .81, 0, .14, .18, post * 2, lacquer);
    box(x, 1.10, 0, .17, .10, post * 2, red);
    box(x, .28, 0, .14, .12, post * 2, lacquer);
    for (let bay = 0; bay < 4; bay++) {
      const start = -post + bay * post / 2, end = start + post / 2, middle = (start + end) / 2;
      beam([x, .31, start], [x, .77, middle], .075, .075, sapwood);
      beam([x, .77, middle], [x, .31, end], .075, .075, sapwood);
    }
    for (const front of [-1, 1]) {
      const z = front * post;
      box(x, 1.29, z, .21, 2.58, .21, red);
      box(x, .14, z, .29, .28, .29, patina);
      box(x, 2.19, z, .34, .16, .34, black);
      box(x, 2.33, z, .4, .12, .48, lacquer);
      beam([x, 1.87, z], [x, 2.49, z - front * .56], .12, .13, timber);
      beam([x, 1.87, z], [x - side * .56, 2.49, z], .12, .13, timber);
    }
    box(x, 2.53, 0, .27, .23, H * 2, lacquer);
    box(0, 2.53, side * post, H * 2, .23, .27, lacquer);
    box(0, 2.657, side * post, H * 2, .045, .29, brass);
  }
  // Spaced overhead timbers reveal the travelling lines and admit light into the shaft.
  for (const x of [-post / 2, 0, post / 2]) box(x, 2.52, 0, .13, .18, post * 2, timber);
  for (const z of [-.5, .5]) {
    box(0, 2.68, z, post * 2 + .24, .17, .17, sapwood);
    for (const x of [-.5, .5]) box(x, 2.74, z, .22, .10, .21, patina);
  }
  const cageGeo = mergeGeometries(parts)!; parts.forEach(p => p.dispose()); cageGeo.computeVertexNormals();
  const cage = new THREE.Mesh(cageGeo, material);
  cage.name = 'QinLiftCage';
  cage.castShadow = cage.receiveShadow = true;
  cage.frustumCulled = false;
  root.add(cage);
  // four bronze chains from the cage roof to the sheave, stretched to the cage's height each frame
  parts.length = 0;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) add(new THREE.CylinderGeometry(.04, .04, 1, 5),
    '#a8854a',
    new THREE.Matrix4().makeTranslation(sx * .5, .5, sz * .5));
  const chainGeo = mergeGeometries(parts)!;
  parts.forEach(p => p.dispose());
  parts.length = 0;
  chainGeo.computeVertexNormals();
  const chains = new THREE.Mesh(chainGeo, material);
  chains.name = 'QinLiftChains';
  chains.frustumCulled = false;
  root.add(chains);
  // sheave wheel on the headframe, turned by travel
  // Two timber cheeks form the rope groove. Bronze bands hold the keyed axle and spokes.
  for (const face of [-1, 1]) {
    const cheek = new THREE.TorusGeometry(1.34, .095, 6, 24).rotateY(Math.PI / 2);
    add(cheek, timber, new THREE.Matrix4().makeTranslation(face * .12, 0, 0));
    const rim = new THREE.TorusGeometry(1.31, .042, 5, 24).rotateY(Math.PI / 2);
    add(rim, brass, new THREE.Matrix4().makeTranslation(face * .196, 0, 0));
  }
  for (let k = 0; k < 8; k++) {
    const a = k * Math.PI / 4;
    beam([0, .22 * Math.cos(a), .22 * Math.sin(a)], [0, 1.35 * Math.cos(a), 1.35 * Math.sin(a)], .15, .12, sapwood);
  }
  add(new THREE.CylinderGeometry(.27, .27, .52, 8), lacquer, new THREE.Matrix4().makeRotationZ(Math.PI / 2));
  add(new THREE.CylinderGeometry(.13, .13, 1.4, 8), patina, new THREE.Matrix4().makeRotationZ(Math.PI / 2));
  const wheelGeo = mergeGeometries(parts)!; parts.forEach(p => p.dispose()); parts.length = 0;
  const wheel = new THREE.Mesh(wheelGeo, material);
  wheel.name = 'QinLiftSheave';
  wheel.position.set(X, QIN_LIFT.top + 9.9, Z);
  root.add(wheel);
  // A lacquer-faced drop bar plugs the mouth when the cage leaves the ridge.
  const barWidth = QIN_LIFT.half * 2 + .4, barZ = Z + N * (QIN_LIFT.half + .15);
  box(0, .94, 0, barWidth, .32, .20, lacquer);
  box(0, .19, 0, barWidth, .23, .18, timber);
  for (const x of [-.46, -.23, 0, .23, .46].map(fraction => fraction * barWidth)) {
    box(x, .52, 0, .14, .60, .15, red);
    box(x, .94, 0, .21, .35, .23, patina);
  }
  const barGeo = mergeGeometries(parts)!; parts.forEach(p => p.dispose()); parts.length = 0;
  const bar = new THREE.Mesh(barGeo, material); bar.name = 'QinLiftBar';
  bar.position.set(X, QIN_LIFT.top, barZ); root.add(bar);
  const barSolid = new THREE.BoxGeometry(barWidth, 1.1, .2).translate(X, QIN_LIFT.top + .55, barZ);
  // collision: the cage floor (moving) and the mouth bar (switched)
  const floorBase = new THREE.BoxGeometry(H * 2, .4, H * 2); floorBase.translate(X, -.2, Z);
  const floorGeo = floorBase.clone(), basePositions = (floorBase.attributes.position.array as Float32Array).slice();
  const floorBvh = new MeshBVH(floorGeo);
  const floorCollider: Collider = { name: 'COL_QinLiftCage', bvh: floorBvh, enabled: true };
  const barCollider: Collider = { name: 'COL_QinLiftBar', bvh: new MeshBVH(barSolid), enabled: false };
  const markers: Marker[] = [
    {
      id: QIN_LIFT.markers.top,
      type: 'interact',
      label: QIN_LIFT_LABEL[0],
      p: [X, QIN_LIFT.top + 1.2, Z + N * (QIN_LIFT.half + .6)],
      radius: 3.4
    },
    {
      id: QIN_LIFT.markers.bottom,
      type: 'interact',
      label: QIN_LIFT_LABEL[0],
      p: [X, QIN_LIFT.bottom + 1.2, Z - N * (QIN_LIFT.half + .4)],
      radius: 3.4
    },
  ];
  let y: number = QIN_LIFT.top, target: number = QIN_LIFT.top, disposed = false;
  const setY = (value: number) => {
    y = value;
    cage.position.set(X, y, Z);
    chains.position.set(X, y + 2.75, Z);
    chains.scale.y = Math.max(.1, QIN_LIFT.top + 9.6 - (y + 2.75));
    const pos = floorGeo.attributes.position.array as Float32Array;
    for (let i = 0;
      i < pos.length;
      i += 3) {
      pos[i] = basePositions[i];
      pos[i + 1] = basePositions[i + 1] + y;
      pos[i + 2] = basePositions[i + 2];
    }
    floorGeo.attributes.position.needsUpdate = true; floorBvh.refit();
    barCollider.enabled = Math.abs(y - QIN_LIFT.top) > .05; bar.visible = barCollider.enabled;
  };
  setY(QIN_LIFT.top);
  const inShaft = (p: {
    x: number;
    z: number
  }) => Math.abs(p.x - X) < QIN_LIFT.half + .2 &&
    Math.abs(p.z - Z) < QIN_LIFT.half + .2;
  return {
    root, markers, colliders: [floorCollider, barCollider],
    get y() { return y; }, get moving() { return Math.abs(target - y) > 1e-3; },
    get atTop() { return Math.abs(y - QIN_LIFT.top) < 1e-3 && !this.moving; },
    /** Send the cage to the other end (or call it). Returns the destination, or null when refused. */
    operate(): 'top' | 'bottom' | null {
      if (disposed || Math.abs(target - y) > 1e-3) return null;
      target = Math.abs(y - QIN_LIFT.top) < 1e-3 ? QIN_LIFT.bottom : QIN_LIFT.top;
      return target === QIN_LIFT.top ? 'top' : 'bottom';
    },
    /** Moves the cage; a body standing in the shaft below a descending cage halts it. */
    update(dt: number, player?: { x: number; y: number; z: number }) {
      if (disposed) return;
      if (Math.abs(target - y) > 1e-3) {
        const dir = Math.sign(target - y),
          dist = Math.abs(target - y),
          ease = Math.min(1, .25 + dist / 3),
          step = Math.min(dist, QIN_LIFT.speed * ease * Math.min(dt, .05));
        if (dir < 0 && player && inShaft(player) && player.y < y - .5 && player.y > y - 3.2) return;
        setY(y + dir * step);
      }
      wheel.rotation.x = -y * .7;
    },
    inShaft,
    dispose() {
      if (disposed) return;
      disposed = true;
      floorCollider.enabled = false;
      barCollider.enabled = false;
      root.removeFromParent();
      [cageGeo, chainGeo, wheelGeo, barGeo, barSolid, floorBase, floorGeo].forEach(g => g.dispose());
      material.dispose();
    },
  };
}
