// Rigid cosmetic parts use gun-local distances so GLB pivots and sculpted finishes
// follow the same screen-space choreography. No model geometry is cloned or replaced.
import * as THREE from 'three';
import { reloadBeats, type ReloadMotion } from './reloadMotion.ts';

interface MagazinePath {
  left: number; drop: number; towards: number; tilt: number; roll: number;
}

const MAGAZINE_PATHS: Partial<Record<number, MagazinePath>> = {
  0: { left: .058, drop: .116, towards: .032, tilt: .15, roll: -.22 },
  2: { left: .048, drop: .105, towards: .058, tilt: .32, roll: -.12 },
  3: { left: .080, drop: .089, towards: .023, tilt: .10, roll: -.37 },
  4: { left: .063, drop: .127, towards: .042, tilt: .23, roll: -.18 },
};

/** Bounds in the held gun's unscaled coordinate system, independent of every ancestor. */
function boundsInGun(part: THREE.Object3D, gunInverse: THREE.Matrix4) {
  const bounds = new THREE.Box3(), box = new THREE.Box3(), toGun = new THREE.Matrix4();
  part.traverse(child => {
    if (!(child instanceof THREE.Mesh)) return;
    const geometry = child.geometry as THREE.BufferGeometry;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    if (geometry.boundingBox) {
      toGun.multiplyMatrices(gunInverse, child.matrixWorld);
      bounds.union(box.copy(geometry.boundingBox).applyMatrix4(toGun));
    }
  });
  return bounds;
}

class MovingPart {
  private readonly basePosition: THREE.Vector3;
  private readonly baseRotation: THREE.Quaternion;
  private readonly baseScale: THREE.Vector3;
  private readonly restInGun: THREE.Matrix4;
  private readonly gunToParent: THREE.Matrix4;
  private readonly pivot = new THREE.Vector3();
  private readonly restContact = new THREE.Vector3();
  private readonly change = new THREE.Matrix4();
  private readonly result = new THREE.Matrix4();
  private readonly offset = new THREE.Vector3();
  private readonly rotation = new THREE.Euler();
  private posed = false;
  readonly contact = new THREE.Vector3();

  constructor(private part: THREE.Object3D, gunInverse: THREE.Matrix4, findGrip: boolean, reference?: MovingPart) {
    const parentToGun = new THREE.Matrix4().multiplyMatrices(gunInverse, part.parent!.matrixWorld);
    this.gunToParent = parentToGun.clone().invert();
    this.restInGun = new THREE.Matrix4().multiplyMatrices(parentToGun, part.matrix);
    this.basePosition = part.position.clone();
    this.baseRotation = part.quaternion.clone();
    this.baseScale = part.scale.clone();
    this.pivot.setFromMatrixPosition(this.restInGun);
    this.restContact.copy(this.pivot);
    const bounds = findGrip ? boundsInGun(part, gunInverse) : null;
    if (bounds && !bounds.isEmpty()) {
      bounds.getCenter(this.pivot);
      this.restContact.set(bounds.min.x, bounds.min.y + (bounds.max.y - bounds.min.y) * .44, this.pivot.z);
      // Intersect once at bind time. A tapered or curved skin can sit well inside its box.
      const gunWorld = gunInverse.clone().invert();
      const origin = this.restContact.clone(); origin.x -= .02;
      const ray = new THREE.Raycaster(origin.applyMatrix4(gunWorld),
        new THREE.Vector3(1, 0, 0).transformDirection(gunWorld));
      const hit = ray.intersectObject(part)[0];
      if (hit) this.restContact.copy(hit.point).applyMatrix4(gunInverse);
    }
    if (reference) { this.pivot.copy(reference.pivot); this.restContact.copy(reference.restContact); }
    this.contact.copy(this.restContact);
  }

  pose(x: number, y: number, z: number, tilt = 0, roll = 0) {
    if (!(x || y || z || tilt || roll)) {
      if (this.posed) {
        this.part.position.copy(this.basePosition);
        this.part.quaternion.copy(this.baseRotation);
        this.part.scale.copy(this.baseScale);
        this.contact.copy(this.restContact);
        this.posed = false;
      }
      return;
    }
    this.posed = true;
    this.change.makeRotationFromEuler(this.rotation.set(tilt, 0, roll));
    // Translate the rotation pivot back to its own position before adding the path.
    this.offset.copy(this.pivot).applyMatrix4(this.change).multiplyScalar(-1).add(this.pivot);
    this.offset.x += x; this.offset.y += y; this.offset.z += z;
    this.change.setPosition(this.offset);
    this.contact.copy(this.restContact).applyMatrix4(this.change);
    this.result.multiplyMatrices(this.gunToParent, this.change).multiply(this.restInGun);
    this.result.decompose(this.part.position, this.part.quaternion, this.part.scale);
  }
}

function smooth(from: number, to: number, value: number) {
  const t = THREE.MathUtils.clamp((value - from) / (to - from), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Side socket on the receiver. Probe each skin near the grip rather than using an asset-root pivot. */
function cellSocket(gun: THREE.Group, body: THREE.Object3D, grip: THREE.Vector3, support: THREE.Vector3) {
  const socket = grip.clone().lerp(support, .48);
  socket.y = support.y + .035;
  const inverse = gun.matrixWorld.clone().invert();
  const dir = new THREE.Vector3(1, 0, 0).transformDirection(gun.matrixWorld);
  for (const dy of [0, .025, .05, -.02]) {
    const origin = new THREE.Vector3(-.55, socket.y + dy, socket.z).applyMatrix4(gun.matrixWorld);
    const surface = new THREE.Raycaster(origin, dir).intersectObject(body)[0];
    if (surface) return socket.copy(surface.point).applyMatrix4(inverse);
  }
  socket.x = -.04;
  return socket;
}

/** A hexagonal charge with a luminous spine and dark terminal bands. Its socket is on the weapon skin. */
function makeCharge(gun: THREE.Group, accent: number) {
  const root = new THREE.Group(); root.name = 'Corona charge cell'; root.visible = false;
  const bright = new THREE.MeshStandardMaterial({ color: accent, emissive: accent, emissiveIntensity: .75, roughness: .3, metalness: .25 });
  const trim = new THREE.MeshStandardMaterial({ color: 0x3d434b, roughness: .4, metalness: .65 });
  const prism = new THREE.CylinderGeometry(.025, .025, .091, 6);
  const band = new THREE.CylinderGeometry(.028, .028, .013, 6);
  const core = new THREE.Mesh(prism, bright); core.rotation.z = -Math.PI / 2; root.add(core);
  for (const x of [-.038, .028]) {
    const edge = new THREE.Mesh(band, trim); edge.rotation.z = -Math.PI / 2; edge.position.x = x; root.add(edge);
  }
  gun.add(root);
  return {
    root,
    dispose() {
      root.removeFromParent();
      prism.dispose();
      band.dispose();
      bright.dispose();
      trim.dispose();
    }
  };
}

export function bindHeldReloadParts(gun: THREE.Group, weapon: number, parts: Record<string, THREE.Object3D>,
  contact: THREE.Vector3, grip: THREE.Vector3, support: THREE.Vector3, accent: number, body: THREE.Object3D) {
  gun.updateWorldMatrix(true, true);
  const inverse = gun.matrixWorld.clone().invert();
  const bind = (part: THREE.Object3D | undefined,
    findGrip = false) => part ? new MovingPart(part, inverse, findGrip) : null;
  const original = parts.magazine;
  const magazine = bind(original, weapon !== 1), foreEnd = bind(parts.fore_end, weapon === 1), bolt = bind(parts.bolt);
  const path = MAGAZINE_PATHS[weapon];
  // The incoming part shares its skin geometry and materials with the original. Both are visible
  // only in flight. Once seated there is exactly one installed part, including after cancellation.
  const spare = magazine ? original.clone(true) : null;
  if (spare) {
    spare.name = 'Incoming reload magazine'; spare.visible = false;
    original.parent!.add(spare); spare.updateWorldMatrix(true, false);
  }
  const replacement = spare && magazine ? new MovingPart(spare, inverse, false, magazine) : null;
  const charge = weapon === 1 && foreEnd ? makeCharge(gun, accent) : null;
  const socket = charge ? cellSocket(gun, body, grip, support) : null;
  const cellGrip = new THREE.Vector3(), beats = reloadBeats(weapon);
  const grasped = weapon === 1 ? foreEnd : magazine;
  if (grasped) contact.copy(grasped.contact);
  return {
    animate(kick: number, motion?: Readonly<ReloadMotion>) {
      const travel = motion?.travel ?? 0, cycle = motion?.cycle ?? 0, exchange = motion?.exchange ?? 0;
      if (magazine && path && spare && replacement) {
        const progress = motion?.progress ?? 0;
        const exchanging = travel > 0 && exchange > 0;
        const out = exchanging ? 1 : travel, swept = out * out;
        // Let the old part move sideways in the palm before it falls away.
        // Its drop begins as the new part starts its own return to the socket.
        const shift = exchanging ? exchange : 0;
        const release = exchanging ? smooth(beats.out + .065, beats.seat - .014, progress) : 0;
        const fall = release * release;
        magazine.pose(-(path.left + .022) * swept + shift * .112,
          -path.drop * .78 * out + shift * .072 - fall * .43,
          path.towards * swept - shift * .066,
          path.tilt * swept + shift * .23 + fall * .68,
          path.roll * swept + shift * .42 + fall * .86);
        original.visible = !exchanging || release < .99;
        spare.visible = progress > beats.out - .088 && progress < beats.seat;
        if (spare.visible) {
          // The spare enters from below the support arm while the old magazine is
          // still in its hand. At handoff the two silhouettes are side by side.
          const entry = 1 - smooth(beats.out - .088, beats.out + .052, progress);
          const insertion = exchanging ? travel : 1, arc = insertion * insertion;
          replacement.pose(-(path.left + .092 + entry * .10) * arc, -(path.drop * .46 + entry * .41) * insertion,
            (path.towards * .45 - .025 + entry * .055) * arc,
            (path.tilt - .42) * arc,
            (-path.roll + entry * .36) * arc);
        }
        contact.copy(magazine.contact);
        if (exchanging) contact.lerp(replacement.contact, smooth(.10, .78, exchange));
      }
      const recoil = Math.min(1, Math.max(0, kick));
      const boltTravel = weapon === 4 ? .064 : weapon === 2 ? .045 : .032;
      bolt?.pose(0, 0, recoil * .029 + cycle * boltTravel);
      foreEnd?.pose(0, 0, recoil * .06 + (weapon === 1 ? cycle * .076 : 0));
      if (charge && socket && foreEnd) {
        const progress = motion?.progress ?? 0;
        charge.root.visible = progress > .045 && progress < beats.seat + .025;
        const pickup = smooth(.045, beats.release, progress);
        const turn = smooth(beats.release, beats.out, progress);
        const insert = smooth(beats.out, beats.seat + .025, progress);
        const outside = 1 - insert;
        charge.root.position.set(socket.x + .038 - outside * (.233 + .085 * (1 - pickup) - .022 * turn),
          socket.y - outside * (.105 + .20 * (1 - pickup) - .041 * turn),
          socket.z + outside * (.078 + .04 * (1 - pickup) - .018 * turn));
        charge.root.rotation.set(0, outside * (-.28 + .16 * turn), outside * (.48 - .29 * turn));
        cellGrip.set(-.016, -.018, 0).applyQuaternion(charge.root.quaternion).add(charge.root.position);
        contact.copy(foreEnd.contact).lerp(cellGrip,
          smooth(.035, beats.release, progress) * (1 - smooth(beats.seat, beats.action - .05, progress)));
      }
    },
    dispose() {
      spare?.removeFromParent(); // The skin owns the borrowed geometry/materials.
      charge?.dispose();
    },
  };
}
