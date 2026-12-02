import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const up = new THREE.Vector3(0, 1, 0);
const wrist = new THREE.Vector3(0, 0, .042);

/** Bake colors into the rigid pieces so the cuff, thumb and palm render together. */
function colorLeather(geometry: THREE.BufferGeometry, leather: THREE.Color, joint?: THREE.Color) {
  const positions = geometry.getAttribute('position');
  const colors = new Float32Array(3 * positions.count);
  const color = leather.clone();
  if (joint) geometry.computeBoundingBox();
  const bounds = geometry.boundingBox;
  for (let i = 0; i < positions.count; i++) {
    if (joint && bounds) {
      const along = (positions.getY(i) - bounds.min.y) / (bounds.max.y - bounds.min.y);
      color.lerpColors(joint, leather, THREE.MathUtils.smoothstep(along, .22, .55));
    }
    color.toArray(colors, i * 3);
  }
  return geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

function palmGeometry(side: number, leather: THREE.Color, gusset: THREE.Color, trim: number) {
  const palm = new RoundedBoxGeometry(.072, .048, .086, 2, .014);
  const positions = palm.getAttribute('position');
  for (let i = 0; i < positions.count; i++) {
    const heel = Math.max(0, positions.getZ(i) / .043);
    positions.setX(i, positions.getX(i) * (1 - .18 * heel) + side * .002 * heel);
  }
  const gripPad = new RoundedBoxGeometry(.051, .010, .059, 1, .004)
    .rotateY(side * .16).translate(-side * .006, .022, -.002);
  const thumb = colorLeather(new THREE.CapsuleGeometry(.011, .026, 3, 8), leather, gusset)
    .rotateZ(-side * .62).rotateX(-.66).translate(-side * .036, .009, -.011);
  const cuff = new THREE.CylinderGeometry(.040, .037, .020, 18)
    .rotateX(Math.PI / 2).translate(0, 0, .038);
  const piping = new THREE.TorusGeometry(.038, .002, 5, 18).translate(0, 0, .034);
  const pieces = [
    colorLeather(palm, leather), colorLeather(gripPad, gusset), thumb,
    colorLeather(cuff, gusset), colorLeather(piping, new THREE.Color(trim).multiplyScalar(.68)),
  ];
  const triangles = pieces.map(piece => piece.index ? piece.toNonIndexed() : piece);
  const result = mergeGeometries(triangles, false);
  for (const piece of new Set([...pieces, ...triangles])) piece.dispose();
  return result;
}

/** Palm contact and fingertips move with the prop, while the sleeve still leads back to the player. */
export class FirstPersonGlove {
  readonly root = new THREE.Group();
  private readonly palmContact = new THREE.Object3D();
  private readonly sleeve: THREE.Mesh;
  private readonly fingers: { base: THREE.Group; tip: THREE.Mesh }[] = [];
  private readonly localElbow = new THREE.Vector3();
  private readonly offset = new THREE.Vector3();
  private readonly rotation = new THREE.Euler();
  private readonly inverse = new THREE.Quaternion();
  private readonly elbow: THREE.Vector3;

  constructor(private readonly support: boolean, coat: string, leather: string, trim: number) {
    const side = support ? -1 : 1;
    this.root.name = support ? 'Support glove' : 'Grip glove';
    this.elbow = new THREE.Vector3(side * .27, -.39, -.12);
    const cloth = new THREE.MeshStandardMaterial({ color: coat, roughness: 1 });
    const glove = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .87 });
    const tint = new THREE.Color(leather);
    // Preserve the hero's leather hue while keeping pale gloves readable on a sunlit floor.
    const luminance = .2126 * tint.r + .7152 * tint.g + .0722 * tint.b;
    if (luminance > .29) tint.multiplyScalar(.29 / luminance);
    const gusset = tint.clone().multiplyScalar(.21).lerp(new THREE.Color(0x182630), .27);
    this.sleeve = new THREE.Mesh(new THREE.CylinderGeometry(.041, .054, 1, 10), cloth);
    this.sleeve.name = 'Sleeve';
    const palm = new THREE.Mesh(palmGeometry(side, tint, gusset, trim), glove);
    palm.name = 'Glove leather and cuff';
    this.palmContact.name = 'Palm contact';
    this.palmContact.position.set(-side * .018, .022, -.027);
    this.root.add(this.sleeve, palm, this.palmContact);

    const knuckle = colorLeather(new THREE.CapsuleGeometry(.0085, .015, 3, 7), tint, gusset);
    const fingertip = colorLeather(new THREE.CapsuleGeometry(.0075, .012, 3, 7), tint, gusset);
    for (let finger = 0; finger < 4; finger++) {
      const base = new THREE.Group();
      base.name = 'Finger ' + finger;
      base.position.set(-side * (1.5 - finger) * .017, .003, -.036 + (finger === 3 ? .006 : 0));
      const proximal = new THREE.Mesh(knuckle, glove);
      proximal.rotation.x = -Math.PI / 2;
      proximal.position.z = -.012;
      const tip = new THREE.Mesh(fingertip, glove);
      base.add(proximal, tip);
      this.root.add(base);
      this.fingers.push({ base, tip });
    }
    this.loosen();
  }

  /** Original short sleeve framing for ability, bare-hand and melee poses. */
  loosen() {
    this.sleeve.position.set(0, 0, .145);
    this.sleeve.rotation.set(-Math.PI / 2, 0, 0);
    this.sleeve.scale.y = .21;
    this.curl(.15);
  }

  private curl(amount: number) {
    for (let i = 0; i < this.fingers.length; i++) {
      const { base, tip } = this.fingers[i];
      const bend = amount * (!this.support && i === 0 ? .5 : 1);
      base.rotation.x = .13 + bend * .55;
      const distal = .22 + bend * .88;
      tip.rotation.x = distal - Math.PI / 2;
      tip.position.set(0, Math.sin(distal) * .01, -.025 - Math.cos(distal) * .01);
    }
  }

  hold(point: THREE.Vector3, gunRotation: THREE.Quaternion, pitch: number, yaw: number, roll: number, curl: number) {
    this.rotation.set(pitch, yaw, roll, 'YXZ');
    this.root.quaternion.setFromEuler(this.rotation).premultiply(gunRotation);
    this.offset.copy(this.palmContact.position).applyQuaternion(this.root.quaternion);
    this.root.position.copy(point).sub(this.offset);
    this.curl(curl);

    // Express the elbow in wrist space so turning the palm never turns the whole forearm.
    this.inverse.copy(this.root.quaternion).invert();
    this.localElbow.copy(this.elbow).sub(this.root.position).applyQuaternion(this.inverse);
    this.sleeve.position.copy(this.localElbow).lerp(wrist, .5);
    this.offset.copy(wrist).sub(this.localElbow);
    this.sleeve.scale.y = this.offset.length();
    this.sleeve.quaternion.setFromUnitVectors(up, this.offset.normalize());
  }
}
