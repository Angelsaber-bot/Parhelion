import * as THREE from 'three';

const up = new THREE.Vector3(0, 1, 0);
const wrist = new THREE.Vector3(0, 0, .042);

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
    const glove = new THREE.MeshStandardMaterial({ color: leather, roughness: .86 });
    const cuff = new THREE.MeshStandardMaterial({ color: trim, roughness: .64, metalness: .18 });
    this.sleeve = new THREE.Mesh(new THREE.CylinderGeometry(.041, .054, 1, 10), cloth);
    this.sleeve.name = 'Sleeve';
    const palm = new THREE.Mesh(new THREE.BoxGeometry(.072, .052, .086), glove);
    const bracelet = new THREE.Mesh(new THREE.TorusGeometry(.042, .005, 5, 12), cuff);
    bracelet.position.copy(wrist);
    this.palmContact.name = 'Palm contact';
    this.palmContact.position.set(-side * .018, .022, -.027);
    this.root.add(this.sleeve, palm, bracelet, this.palmContact);

    const knuckle = new THREE.CapsuleGeometry(.0085, .015, 2, 6);
    const fingertip = new THREE.CapsuleGeometry(.0075, .012, 2, 6);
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
    const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(.011, .026, 2, 6), glove);
    thumb.rotation.set(-.66, 0, -side * .62);
    thumb.position.set(-side * .036, .009, -.011);
    this.root.add(thumb);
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
