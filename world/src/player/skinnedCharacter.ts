import { limitRifleElbowPole } from './playerRiflePose';
import type { PlayerTerrainSupport } from './playerTerrainSupport';
/** Formal deform rig. The game owns feet position/yaw; the asset owns bind pose, UVs and anatomy. */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { addPlayerOutline, disposePlayerObject, preservePlayerMaterial, wantsPlayerOutline } from './playerMaterials';
import { makePlayerGlider, type GliderEquipment } from '../weapons/playerEquipment';
import { PlayerInertia } from './playerInertia';
import { advancePlayerStride, playerStride, samplePlayerFoot, posePlayerGroundLeg, sprintWeight } from './playerLocomotion';
import { applyRimLight } from '../../../shared-client/rendering/rimLight';

export const PLAYER_V2_URL = new URL('../../../assets/characters/player_v2/player_v2.glb', import.meta.url).href;
export const DAWN_PHYSICAL_SCALE = .7873802602519613;
type Side = 'R' | 'L';
export interface PlayerAnimationState {
  speed: number; onGround: boolean; swimming: boolean; vy: number; moveYaw: number | null;
  flying?: boolean; gliding?: boolean; aim?: number; pitch?: number; firing?: boolean;
  /** Progression ownership, not a load-state flag; omitted preserves equipped callers. */
  armed?: boolean;
  carrying?:'blanket'|'page'|null;
  /** World-space view heading (+Z forward), used only while firing; never changes the camera. */
  lookYaw?: number;
  /** Contact-timed melee overlay, root owns combat and input. */
  melee?: { phase: number; combo: number; yaw: number; style?: string };
}
interface RestBone { p: THREE.Vector3; q: THREE.Quaternion; s: THREE.Vector3; rootQ: THREE.Quaternion; rootP: THREE.Vector3; }
export interface SkinnedCharacterRig {
  kind: 'skinned-v2'; root: THREE.Group; model: THREE.Group; joints: Record<string, THREE.Object3D>;
  bones: Record<string, THREE.Bone>; meshes: THREE.Mesh[]; skeletons: THREE.Skeleton[];
  rest: Map<THREE.Bone, RestBone>; handSockets: Record<Side, THREE.Object3D>;
  glider: GliderEquipment; shoulderHeight: number; hipHeight: number;
  gunHold: { p: THREE.Vector3; q: THREE.Quaternion }; gunSling: { p: THREE.Vector3; q: THREE.Quaternion };
  gunHands: { right: THREE.Vector3; left: THREE.Vector3 };
  gunAnchors: { grip: THREE.Vector3; support: THREE.Vector3 };
  weaponArt: { physicalScale: number; required: true };
  diagnostics: { armReachError: Record<Side, number>; mode: string; disposed: boolean };
  dispose(): void;
}

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const Q = () => new THREE.Quaternion();
function basis(direction: THREE.Vector3, dorsal: THREE.Vector3) {
  const x = direction.clone().normalize();
  const y = dorsal.clone().addScaledVector(x, -dorsal.dot(x)).normalize();
  const z = x.clone().cross(y).normalize();
  return Q().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}
const gunPalm: Record<Side, THREE.Quaternion> = {
  // Finger metacarpals point along the barrel; the index is above the lower grip fingers.
  // A downward distal axis puts the index below the trigger regardless of finger curl.
  R: basis(V(0, -.12, -1), V(1, 0, 0)),
  L: basis(V(1, 0, -.15), V(0, -1, 0)),
};
const gliderPalm = basis(V(0, 1, 0), V(0, 0, -1));
// Opening keeps its gentle damping; closing has a finite, interruptible travel budget.
// Share it with rifle recovery so hands finish transferring before the frame disappears.
const GLIDER_STOW_SECONDS = .34;

export async function loadSkinnedCharacter(options: { outlines?: boolean; load?: (url: string) => Promise<{ scene: THREE.Group }> } = {}) {
  const gltf = await (options.load ?? (url => new GLTFLoader().loadAsync(url)))(PLAYER_V2_URL);
  try { return buildSkinnedCharacter(gltf.scene, options); }
  catch (error) { disposePlayerObject(gltf.scene); throw error; }
}

/** Takes ownership of a freshly loaded/cloned scene; never installs a segmented-body fallback. */
export function buildSkinnedCharacter(model: THREE.Group, options: { outlines?: boolean } = {}): SkinnedCharacterRig {
  const root = new THREE.Group(); root.name = 'Explorer'; root.userData.dynamic = true;
  const assetFrame = new THREE.Group(); assetFrame.name = 'PlayerAssetFrame'; assetFrame.rotation.y = Math.PI;
  root.add(assetFrame); assetFrame.add(model);
  const bones: Record<string, THREE.Bone> = {}, meshes: THREE.Mesh[] = [];
  const materials = new Map<THREE.Material, THREE.Material>();
  const skeletons: THREE.Skeleton[] = [];
  model.traverse(object => {
    const bone = object as THREE.Bone;
    if (bone.isBone) bones[bone.name] = bone;
    const mesh = object as THREE.SkinnedMesh;
    if (!mesh.isMesh) return;
    if (!mesh.isSkinnedMesh) throw new Error(`Player v2 contains unskinned surface: ${mesh.name}`);
    for (const name of ['position', 'normal', 'skinIndex', 'skinWeight']) if (!mesh.geometry.hasAttribute(name)) throw new Error(`Missing ${name} on ${mesh.name}`);
    const old = mesh.material;
    const convert = (m: THREE.Material) => { if (!materials.has(m)) materials.set(m, preservePlayerMaterial(m)); return materials.get(m)!; };
    mesh.material = Array.isArray(old) ? old.map(convert) : convert(old);
    const common = skeletons.find(s => s.bones.length === mesh.skeleton.bones.length && s.bones.every((b, i) => b === mesh.skeleton.bones[i] && s.boneInverses[i].equals(mesh.skeleton.boneInverses[i])));
    if (common) mesh.skeleton = common; else skeletons.push(mesh.skeleton);
    mesh.castShadow = mesh.receiveShadow = true;
    // One local hero, with authored large poses. No costly per-frame CPU vertex bounds pass,
    // and no rest-pose frustum bug while a hand/head has moved outside the bind bounds.
    mesh.frustumCulled = false;
    mesh.userData.skinnedPlayer = true; meshes.push(mesh);
  });
  if (!meshes.length) throw new Error('Player v2 has no skinned surfaces');
  materials.forEach((_replacement, original) => original.dispose());
  for (const replacement of materials.values()) applyRimLight(replacement as never);
  const required = (name: string) => { const bone = bones[name]; if (!bone) throw new Error(`Player v2 bone missing: ${name}`); return bone; };
  const joints: Record<string, THREE.Object3D> = {
    Hips: required('J_Bip_C_Hips'), Spine: required('J_Bip_C_Spine'), Chest: required('J_Bip_C_Chest'),
    UpperChest: required('J_Bip_C_UpperChest'), Neck: required('J_Bip_C_Neck'), Head: required('J_Bip_C_Head'),
  };
  for (const side of ['R', 'L'] as const) for (const [alias, source] of [
    ['Shoulder', 'Shoulder'], ['Arm', 'UpperArm'], ['Forearm', 'LowerArm'], ['Hand', 'Hand'],
    ['Thigh', 'UpperLeg'], ['Shin', 'LowerLeg'], ['Foot', 'Foot'], ['Toe', 'ToeBase'],
  ]) joints[`${alias}_${side}`] = required(`J_Bip_${side}_${source}`);
  root.updateMatrixWorld(true);
  const rest = new Map<THREE.Bone, RestBone>();
  for (const bone of Object.values(bones)) rest.set(bone, {
    p: bone.position.clone(), q: bone.quaternion.clone(), s: bone.scale.clone(),
    rootQ: bone.getWorldQuaternion(Q()), rootP: bone.getWorldPosition(V()),
  });
  const handSockets = {} as Record<Side, THREE.Object3D>;
  for (const side of ['R', 'L'] as const) {
    const hand = joints[`Hand_${side}`] as THREE.Bone;
    const middle = required(`J_Bip_${side}_Middle1`);
    const handRest = rest.get(hand)!;
    const direction = rest.get(middle)!.rootP.clone().sub(handRest.rootP).normalize();
    const dorsal = V(0, 1, 0).addScaledVector(direction, -direction.y).normalize();
    const socket = new THREE.Group(); socket.name = side === 'R' ? 'GripSocket_R' : 'SupportSocket_L';
    socket.position.copy(direction).multiplyScalar(.048).addScaledVector(dorsal, -.012).applyQuaternion(handRest.rootQ.clone().invert());
    socket.quaternion.copy(handRest.rootQ).invert().multiply(basis(direction, dorsal));
    socket.userData.anatomicalSide = side; socket.userData.surface = 'palm'; hand.add(socket); handSockets[side] = socket;
  }
  const shoulderHeight = (rest.get(joints.Arm_R as THREE.Bone)!.rootP.y + rest.get(joints.Arm_L as THREE.Bone)!.rootP.y) / 2;
  const hipHeight = rest.get(joints.Hips as THREE.Bone)!.rootP.y;
  const gun = new THREE.Group(); gun.name = 'Gun'; root.add(gun); joints.Gun = gun;
  const glider = makePlayerGlider(); root.add(glider.root); joints.Glider = glider.root;
  glider.deploy(0, 0); meshes.push(...glider.meshes);
  const rig: SkinnedCharacterRig = {
    kind: 'skinned-v2', root, model, bones, joints, meshes, skeletons, rest, handSockets, glider, shoulderHeight, hipHeight,
    gunHold: { p: V(), q: Q().setFromEuler(new THREE.Euler(-.26, Math.PI, 0, 'YXZ')) },
    gunSling: { p: V(.08, 1.14, -.23), q: Q().setFromEuler(new THREE.Euler(-1.03, Math.PI, .45, 'YXZ')) },
    gunHands: { right: V(-.21, shoulderHeight - .13, .06), left: V(-.21, shoulderHeight - .15, .32) },
    gunAnchors: { grip: V(0, -.10, .07).multiplyScalar(DAWN_PHYSICAL_SCALE), support: V(0, -.04, -.2564).multiplyScalar(DAWN_PHYSICAL_SCALE) },
    weaponArt: { physicalScale: DAWN_PHYSICAL_SCALE, required: true },
    diagnostics: { armReachError: { R: 0, L: 0 }, mode: 'ready', disposed: false },
    dispose() { if (this.diagnostics.disposed) return; this.diagnostics.disposed = true; disposePlayerObject(root); },
  };
  if (options.outlines !== false) for (const mesh of [...meshes]) if ((mesh as THREE.SkinnedMesh).isSkinnedMesh && wantsPlayerOutline(mesh)) {
    addPlayerOutline(mesh as THREE.SkinnedMesh, /head|face|skin|hair/i.test(mesh.name) ? .0015 : .0025);
  }
  new SkinnedCharacterAnimator(rig).update(0, { speed: 0, onGround: true, swimming: false, vy: 0, moveYaw: null });
  return rig;
}

// Synchronous solver scratch: the wrist safety correction adds no per-frame allocations.
const rifleDistalScratch = new THREE.Vector3(), rifleTurnScratch = new THREE.Vector3();
const rifleRestInverseScratch = new THREE.Quaternion();

function applyLocalDelta(rig: SkinnedCharacterRig, bone: THREE.Bone, delta: THREE.Quaternion) {
  const rest = rig.rest.get(bone)!;
  // Express an anatomical/model-space delta in this imported bone's actual bind basis.
  const localDelta = rest.rootQ.clone().invert().multiply(delta).multiply(rest.rootQ);
  bone.quaternion.copy(rest.q).multiply(localDelta);
}
function setWorldQuaternion(bone: THREE.Object3D, world: THREE.Quaternion) {
  const parent = bone.parent?.getWorldQuaternion(Q()) ?? Q();
  bone.quaternion.copy(parent.invert().multiply(world)); bone.updateWorldMatrix(false, true);
}
function aimLink(bone: THREE.Bone, child: THREE.Bone, direction: THREE.Vector3) {
  const current = child.getWorldPosition(V()).sub(bone.getWorldPosition(V())).normalize();
  const q = Q().setFromUnitVectors(current, direction.clone().normalize()).multiply(bone.getWorldQuaternion(Q()));
  setWorldQuaternion(bone, q);
}

/** Actual elbow/wrist positions and bind axes; no .27/.28 metre or local −Y assumptions. */
export function solvePlayerArm(rig: SkinnedCharacterRig, side: Side, palmPoint: THREE.Vector3, palmOrientation: THREE.Quaternion, relaxed = 0, neutralWrist = 0, gripAlignment = 0, bladeDirection?: THREE.Vector3, riflePole = 0, poleHint?: THREE.Vector3, poleWeight = 0) {
  const upper = rig.joints[`Arm_${side}`] as THREE.Bone, lower = rig.joints[`Forearm_${side}`] as THREE.Bone, hand = rig.joints[`Hand_${side}`] as THREE.Bone;
  const socket = rig.handSockets[side];
  const handRest = rig.rest.get(hand)!, lowerRest = rig.rest.get(lower)!;
  const shoulder = upper.getWorldPosition(V());
  const length1 = rig.rest.get(upper)!.rootP.distanceTo(lowerRest.rootP);
  const length2 = lowerRest.rootP.distanceTo(handRest.rootP);
  const sign = side === 'R' ? -1 : 1;
  const rootQ = rig.root.getWorldQuaternion(Q());
  const originalPalm = palmOrientation.clone(), resolvedPalm = originalPalm.clone();
  const freeDorsal = V(sign, 0, 0).applyQuaternion(rootQ);
  let handQ = Q(), elbow = V(), reachable = V();
  const solve = () => {
    handQ = resolvedPalm.clone().multiply(socket.quaternion.clone().invert());
    const target = palmPoint.clone().sub(socket.position.clone().applyQuaternion(handQ));
    const delta = target.sub(shoulder), requestedDistance = delta.length();
    const distance = THREE.MathUtils.clamp(requestedDistance, Math.abs(length1 - length2) + .0001, length1 + length2 - .0001);
    const axis = delta.normalize();
    // Transport an outward reference around the reach axis. Interpolating two raw
    // downward poles can pass through that axis and flip the elbow at partial ADS.
    const pole = V(sign, 0, 0).applyQuaternion(rootQ);
    pole.addScaledVector(axis, -pole.dot(axis));
    if (pole.lengthSq() < 1e-8) {
      pole.copy(V(0, 0, 1).applyQuaternion(rootQ)); pole.addScaledVector(axis, -pole.dot(axis));
    }
    // The elbow stays posterior to the shoulder–wrist line during free swing;
    // the forearm (not the elbow point) flexes forward. A held carry stays outside the stock with
    // comfortable wrist flex rather than forcing a straight line through its frame.
    pole.normalize().applyAxisAngle(axis, sign * (-.9 - .45 * relaxed * (1 - gripAlignment) - .80 * relaxed * gripAlignment));
    // A stroke can ask for its own elbow direction (a swimmer's high elbow points at the sky).
    if (poleHint && poleWeight > 0) {
      const hint = poleHint.clone().addScaledVector(axis, -poleHint.dot(axis));
      if (hint.lengthSq() > 1e-8) { pole.lerp(hint.normalize(), Math.min(1, poleWeight)); if (pole.lengthSq() > 1e-8) pole.normalize(); }
    }
    if (gripAlignment > 0) {
      // Select the elbow around its IK circle with the grip's metacarpal direction in
      // mind. A positional-only pole can keep the palm attached but kink the wrist.
      const gripPole = V(-1, 0, 0).applyQuaternion(resolvedPalm);
      gripPole.addScaledVector(axis, -gripPole.dot(axis));
      if (gripPole.lengthSq() > 1e-8) {
        gripPole.normalize();
        const turn = Math.atan2(axis.dot(pole.clone().cross(gripPole)), pole.dot(gripPole));
        pole.applyAxisAngle(axis, Math.sin(turn) * .65 * gripAlignment * (1 - relaxed));
      }
    }
    // ADS may settle the right elbow below the stock without moving either
    // endpoint. Default zero preserves free hands, melee and all other callers.
    const along = (length1 * length1 - length2 * length2 + distance * distance) / (2 * distance);
    const height = Math.sqrt(Math.max(0, length1 * length1 - along * along));
    if (side === 'R' && riflePole !== 0) {
      const middle = rig.rest.get(rig.bones.J_Bip_R_Middle1);
      if (middle) {
        const distal = rifleDistalScratch.copy(middle.rootP).sub(handRest.rootP);
        const anatomicalLength = distal.lengthSq();
        distal.normalize().applyQuaternion(rifleRestInverseScratch.copy(handRest.rootQ).invert()).applyQuaternion(handQ);
        const requested = sign * riflePole * gripAlignment * (1 - relaxed);
        const angle = anatomicalLength > 1e-12 ? limitRifleElbowPole(requested, (distance - along) * distal.dot(axis),
          distal.dot(pole), distal.dot(rifleTurnScratch.crossVectors(axis, pole)), height, length2) : 0;
        if (angle !== 0) pole.applyAxisAngle(axis, angle);
      }
    }
    elbow = shoulder.clone().addScaledVector(axis, along).addScaledVector(pole, height);
    reachable = shoulder.clone().addScaledVector(axis, distance);
  };
  // A free hand continues the solved forearm, not a world-down pendulum. The palm
  // socket is offset from the wrist, so close this small IK/orientation coupling before
  // posing bones. Equipment orientation still owns every fully contacted hand.
  for (let i = 0; i < (neutralWrist > 0 ? 5 : 1); i++) {
    solve();
    if (neutralWrist > 0) {
      const distal = reachable.clone().sub(elbow).normalize();
      const dorsal = bladeDirection
        ? bladeDirection.clone().cross(distal).normalize()
        : freeDorsal.clone().addScaledVector(distal, -freeDorsal.dot(distal)).normalize();
      // Free hands use 4° palmar flexion; sword grip uses 11.5° controlled ulnar
      // deviation. Neither inherits the former 32–44° wrist kink.
      const relaxedAxis = bladeDirection
        ? distal.clone().multiplyScalar(Math.cos(.20)).addScaledVector(distal.clone().cross(dorsal).normalize(), -Math.sin(.20))
        : distal.clone().multiplyScalar(Math.cos(.07)).addScaledVector(dorsal, -Math.sin(.07));
      resolvedPalm.copy(originalPalm).slerp(basis(relaxedAxis, dorsal), neutralWrist);
    }
  }
  solve();
  aimLink(upper, lower, elbow.clone().sub(shoulder));
  aimLink(lower, hand, reachable.clone().sub(elbow));
  const forearmAxis = reachable.clone().sub(elbow).normalize();
  const bindDorsal = V(0, 1, 0).applyQuaternion(handRest.rootQ.clone().multiply(socket.quaternion))
    .applyQuaternion(lowerRest.rootQ.clone().invert());
  const desiredDorsal = V(0, 1, 0).applyQuaternion(resolvedPalm);
  const rollError = () => {
    const from = bindDorsal.clone().applyQuaternion(lower.getWorldQuaternion(Q()));
    from.addScaledVector(forearmAxis, -from.dot(forearmAxis)).normalize();
    const to = desiredDorsal.clone().addScaledVector(forearmAxis, -desiredDorsal.dot(forearmAxis)).normalize();
    return Math.atan2(forearmAxis.dot(from.clone().cross(to)), from.dot(to));
  };
  // Upper-arm twist is owned by the anatomical elbow hinge, not wrist roll.
  // In the imported T-pose the front (+Z in character space) is the biceps/flexion
  // side of BOTH mirrored arms. Transport that authored direction into the solved
  // upper-arm plane, then align it to positive forearm flexion. Pronation remains
  // in the lower arm, so palm contact does not invert the elbow/sleeve anatomy.
  const upperAxis = elbow.clone().sub(shoulder).normalize();
  const bindFlex = V(0, 0, 1).applyQuaternion(rig.rest.get(upper)!.rootQ.clone().invert());
  const flexFrom = bindFlex.applyQuaternion(upper.getWorldQuaternion(Q()));
  flexFrom.addScaledVector(upperAxis, -flexFrom.dot(upperAxis)).normalize();
  const flexTo = forearmAxis.clone().addScaledVector(upperAxis, -forearmAxis.dot(upperAxis)).normalize();
  const hingeRoll = Math.atan2(upperAxis.dot(flexFrom.clone().cross(flexTo)), flexFrom.dot(flexTo));
  setWorldQuaternion(upper, Q().setFromAxisAngle(upperAxis, hingeRoll).multiply(upper.getWorldQuaternion(Q())));
  aimLink(lower, hand, forearmAxis);
  setWorldQuaternion(lower, Q().setFromAxisAngle(forearmAxis, rollError()).multiply(lower.getWorldQuaternion(Q())));
  setWorldQuaternion(hand, handQ);
  rig.diagnostics.armReachError[side] = socket.getWorldPosition(V()).distanceTo(palmPoint);
}

/** Main-hand target (root space) and weapon axis for the two-handed Arena melee weapons.
 * Polearm: chambered thrust, wide reverse sweep, lunging thrust. Hammer: diagonal chop,
 * rising reverse swing, overhead slam with a visible wind-up. Contact frames stay those of
 * MELEE_BEATS (phase ≈ .38–.43), so the arcs cross the target exactly when damage lands. */
/** How far up the polearm shaft the left (lead) hand grips, metres from the right hand. */
export const POLEARM_LEAD = .24;
/** The hammer's left hand sits just below the right on the handle. */
export const HAMMER_SUPPORT = -.10;
export function twoHandedArm(style: 'polearm' | 'hammer', cut: number, phase: number, shoulderY: number) {
  const now = twoHandedArc(style, cut, phase, shoulderY);
  // A queued beat starts where the previous one ended, never from its own wind-up pose.
  const enter = cut > 0 ? THREE.MathUtils.smoothstep(phase, 0, .2) : 1;
  if (enter >= 1) return now;
  const prev = twoHandedArc(style, cut - 1, 1, shoulderY);
  return { point: prev.point.lerp(now.point, enter), dir: prev.dir.lerp(now.dir, enter).normalize() };
}
function twoHandedArc(style: 'polearm' | 'hammer', cut: number, phase: number, shoulderY: number) {
  const ss = THREE.MathUtils.smoothstep, lerp = THREE.MathUtils.lerp;
  if (style === 'polearm') {
    // The right hand is the rear grip at the hip; the left leads on the shaft (POLEARM_LEAD ahead).
    if (cut === 1) {
      const a = ss(phase, .18, .58), angle = -(a - .5) * 1.9, side = Math.sin(angle);
      return { point: V(.02 - .13 * side, shoulderY - .28, .14 - .04 * Math.abs(side)), dir: V(side, .08, Math.cos(angle)).normalize() };
    }
    const lunge = cut === 2, s = ss(phase, lunge ? .24 : .16, lunge ? .46 : .40) * (1 - .45 * ss(phase, .7, 1)), chamber = ss(phase, 0, lunge ? .22 : .16) * (1 - ss(phase, lunge ? .24 : .16, lunge ? .46 : .40));
    return { point: V(-.15 + .04 * s, shoulderY - .27 + .03 * chamber + .05 * s, .02 - (lunge ? .09 : .05) * chamber + (lunge ? .20 : .13) * s),
      dir: V(.28 - .12 * s, .12 * chamber + (lunge ? .02 : .05) * (1 - chamber), 1).normalize() };
  }
  if (cut === 2) {
    const wind = ss(phase, 0, .30), s = ss(phase, .28, .50);
    const y = lerp(lerp(shoulderY - .30, shoulderY + .20, wind), shoulderY - .40, s), z = lerp(lerp(.10, .02, wind), .35, s);
    // Pitch of the haft from straight up, so the head travels an even arc over the top.
    const pitch = lerp(lerp(1.28, -.75, wind), 2.1, s);
    const dir = V(0, Math.cos(pitch), Math.sin(pitch));
    return { point: V(-.10 + .05 * s, y, z), dir };
  }
  if (cut === 1) {
    const s = ss(phase, .18, .46);
    return { point: V(.08 - .38 * s, shoulderY - .46 + .30 * s, .26 + .06 * Math.sin(s * Math.PI)), dir: V(.45, -.35, 1).lerp(V(-.55, .55, .75), s).normalize() };
  }
  const s = ss(phase, .16, .44), raise = ss(phase, 0, .16) * (1 - s);
  return { point: V(-.28 + .30 * s, shoulderY - .20 + .18 * raise - .20 * s, .14 + .12 * s), dir: V(-.35, .85, .35).lerp(V(.30, -.40, 1), s).normalize() };
}

/** A hit flinch: the torso snaps away from the blow in 70 ms and settles over ~0.3 s. */
export const FLINCH = Object.freeze({ attack: .07, settle: .31, back: .26, side: .16, twist: .1 });
export function flinchWeight(t: number) {
  if (!(t >= 0) || t >= FLINCH.attack + FLINCH.settle) return 0;
  return t < FLINCH.attack ? Math.sin(t / FLINCH.attack * Math.PI / 2) : (1 - (t - FLINCH.attack) / FLINCH.settle) ** 2;
}
export class SkinnedCharacterAnimator {
  facing = 0;
  private flinchT = Infinity; private flinchRel = 0; private flinchK = 0;
  /** React to a blow arriving from world heading `fromYaw` (+Z forward); `strength` 0–1. */
  flinch(fromYaw: number, strength = 1) {
    if (!Number.isFinite(fromYaw)) return;
    this.flinchT = 0; this.flinchK = THREE.MathUtils.clamp(strength, 0, 1);
    this.flinchRel = Math.atan2(Math.sin(fromYaw - this.facing), Math.cos(fromYaw - this.facing));
  }
  private phase = 0; private time = 0; private air = 0; private glide = 0; private ready = 1; private bank = 0; private fireAim = 0; private adsPose = 0; private carry = 0; private strideSpeed = 0; private residentCarry=0;
  private jumpLead = 1;
  /** Water: `swim` eases the body in and out of the water; `crawl` blends treading into the front crawl. */
  private swim = 0; private crawl = 0; private stroke = 0;
  private readonly inertia = new PlayerInertia();
  private readonly inertiaInput = { onGround: true, swimming: false, gliding: false, flying: false, vy: 0, speed: 0, turnRate: 0, turnDecay: 12, lockedUpperBody: false };
  private meleePose: PlayerAnimationState['melee'];
  private meleeRelease = 0;
  private lastState: PlayerAnimationState = { speed: 0, onGround: true, swimming: false, vy: 0, moveYaw: null };
  constructor(public rig: SkinnedCharacterRig, public terrainSupport?: PlayerTerrainSupport) {}
  /** Full new-game/reset boundary, not a normal equipment/locomotion transition. */
  reset(armed = true, facing = 0) {
    this.terrainSupport?.reset();
    this.phase = this.time = this.air = this.glide = this.bank = this.fireAim = this.adsPose = this.carry = this.strideSpeed = this.residentCarry = 0;
    this.inertia.reset();this.jumpLead=1;this.swim=this.crawl=this.stroke=0;
    this.ready = armed ? 1 : 0; this.facing = facing; this.meleePose = undefined; this.meleeRelease = 0;
    this.update(0, { speed: 0, onGround: true, swimming: false, vy: 0, moveYaw: null, armed });
  }
  /** A weapon swap re-draws from the back sling: the ready blend restarts low and eases back up
   * (about half a second). A shot still takes the rifle pose immediately. */
  drawWeapon() { if (this.ready > .08) this.ready = .08; }
  /** Match the actual targeting camera, even when input fires before RAF or after free-look. */
  prepareShot(look: THREE.Vector3) {
    if (!look.toArray().every(Number.isFinite) || look.lengthSq() < 1e-12) return;
    const direction = look.clone().normalize();
    const pitch = Math.asin(THREE.MathUtils.clamp(direction.y, -1, 1));
    const lookYaw = Math.atan2(direction.x, direction.z);
    this.update(0, { ...this.lastState, melee: undefined, pitch, lookYaw, firing: true });
  }
  update(dt: number, state: PlayerAnimationState) {
    if (this.rig.diagnostics.disposed) return;
    this.lastState = { ...state };
    dt = Number.isFinite(dt) ? THREE.MathUtils.clamp(dt, 0, .1) : 0;
    this.residentCarry=THREE.MathUtils.damp(this.residentCarry,state.carrying&&!state.swimming&&!state.gliding&&!state.flying?1:0,12,dt);
    const rig = this.rig, J = rig.joints;
    const armed = state.armed !== false, firing = armed && !!state.firing && !state.melee;
    if (state.melee) { this.meleePose = { ...state.melee }; this.meleeRelease = state.melee.combo > 0 ? 1 : THREE.MathUtils.clamp(state.melee.phase / .18, 0, 1); }
    else { this.meleeRelease = Math.max(0, this.meleeRelease - dt / .18); }
    // A real shot / glider / swim immediately owns its original pose. Ordinary recovery
    // transfers back over 180ms, instead of popping the hands back to the rifle.
    if (firing || state.gliding || state.swimming) this.meleeRelease = 0;
    const meleePose = state.melee ?? (this.meleeRelease > 0 ? this.meleePose : undefined);
    const meleePhase = meleePose ? THREE.MathUtils.clamp(meleePose.phase, 0, 1) : 0;
    const meleeCut = meleePose?.combo ?? 0;
    // Keep the grip through queued beat boundaries: cut 0 ends where cut 1 starts.
    const meleeWeight = meleePose ? state.melee ? meleeCut > 0 ? 1 : Math.min(1, meleePhase / .18) : this.meleeRelease : 0;
    const meleeStroke = THREE.MathUtils.smoothstep(meleePhase, meleeCut === 2 ? .20 : .18, meleeCut === 2 ? .52 : .55);
    rig.root.userData.meleeGripReady = meleeWeight > .98;
    // Two-handed Arena weapons own their own arcs; the blade keeps the accepted one-handed combo.
    const meleeStyle = meleePose?.style === 'polearm' || meleePose?.style === 'hammer' ? meleePose.style : null;
    J.Gun.visible = armed && !(state.swimming && this.crawl > .35);
    const speed = Number.isFinite(state.speed) ? Math.max(0, state.speed) : 0;
    // Filter visual gait only; starts/stops must not jerk the shoulders/held weapon while
    // the actual player controller keeps its existing immediate movement response.
    const stride = advancePlayerStride(this.strideSpeed, speed, dt);
    this.strideSpeed = stride.speed;
    // Water: tread in place, front crawl once moving. One stroke cycle (both arms) is ~1.1 s at
    // swimming speed; the flutter kick beats three times per arm cycle (six-beat crawl).
    this.swim = state.swimming ? THREE.MathUtils.damp(this.swim, 1, 6, dt) : this.swim < 1e-4 ? 0 : THREE.MathUtils.damp(this.swim, 0, 9, dt);
    this.crawl = state.swimming ? THREE.MathUtils.damp(this.crawl, THREE.MathUtils.smoothstep(speed, .4, 2.4), 4, dt) : this.swim > 0 ? this.crawl : 0;
    this.stroke = this.swim > 0 ? this.stroke + dt * Math.PI * 2 * (.5 + .11 * Math.min(speed, 6)) * Math.max(.25, this.crawl) : 0;
    const ads = armed && Number.isFinite(state.aim) ? THREE.MathUtils.clamp(state.aim!, 0, 1) : 0;
    const pitch = Number.isFinite(state.pitch) ? THREE.MathUtils.clamp(state.pitch!, -1.5, 1.5) : 0;
    // Shot presentation is independent of ADS input/FOV. Raise immediately for an eligible shot,
    // then ease back to low ready / the glider without inventing a firing cooldown or camera change.
    this.fireAim = !armed ? 0 : firing ? 1 : THREE.MathUtils.damp(this.fireAim, 0, 8, dt);
    // Visual shoulder/hand easing only. The actual ADS value/FOV stays in ShoulderAim;
    // prepareShot/fire still overrides this immediately before the real muzzle is queried.
    this.adsPose = !armed ? 0 : THREE.MathUtils.damp(this.adsPose, ads, 14, dt);
    const aim = Math.max(this.adsPose, this.fireAim);
    const extreme = THREE.MathUtils.smoothstep(Math.abs(pitch), .65, 1.30);
    const previousFacing = this.facing;
    if (state.melee && Number.isFinite(state.melee.yaw)) {
      this.facing = state.melee.yaw;
    } else if (firing && Number.isFinite(state.lookYaw)) {
      // dt=0 must still align an input-event shot. A 12*dt movement lerp would leave it sideways.
      this.facing += Math.atan2(Math.sin(state.lookYaw! - this.facing), Math.cos(state.lookYaw! - this.facing));
    } else if (state.moveYaw !== null && Number.isFinite(state.moveYaw)) {
      const delta = Math.atan2(Math.sin(state.moveYaw - this.facing), Math.cos(state.moveYaw - this.facing));
      this.facing += delta * (1 - Math.exp(-12 * dt));
    }
    rig.root.rotation.y = this.facing;
    this.time += dt;
    // No hidden idle treadmill: stop the stride phase as visual speed settles.
    this.phase += stride.phase;
    if(state.onGround&&!state.swimming)this.jumpLead=Math.cos(this.phase)>=0?1:-1;
    this.air = THREE.MathUtils.damp(this.air, state.onGround || state.swimming ? 0 : 1, 10, dt);
    const stowing = !state.gliding && this.glide > 0;
    this.glide = state.gliding ? THREE.MathUtils.damp(this.glide, 1, 7, dt)
      : Math.max(0, this.glide - dt / GLIDER_STOW_SECONDS);
    const needsRifle = armed && (!state.swimming && !state.gliding || ads > .001 || firing);
    // Existing gameplay permits firing while swimming/gliding. The first shot cannot wait for an
    // invented draw cooldown or come from a back-slung rifle: immediate contact pose on fire.
    this.ready = !armed ? 0 : firing ? 1 : stowing && needsRifle
      ? Math.min(1, this.ready + dt / GLIDER_STOW_SECONDS)
      : THREE.MathUtils.damp(this.ready, needsRifle ? 1 : 0, 3.5, dt);
    const turnRate = dt > 0 ? (this.facing - previousFacing) / dt : 0;
    const inertiaInput=this.inertiaInput;inertiaInput.onGround=state.onGround;inertiaInput.swimming=state.swimming;
    inertiaInput.gliding=!!state.gliding;inertiaInput.flying=!!state.flying;inertiaInput.vy=state.vy;
    inertiaInput.speed=speed;inertiaInput.turnRate=turnRate;inertiaInput.lockedUpperBody=firing || ads > .001 || meleeWeight > 0;
    const weightTransfer = this.inertia.update(dt, inertiaInput);
    this.bank = THREE.MathUtils.damp(this.bank, state.gliding ? THREE.MathUtils.clamp(-turnRate * .045, -.12, .12) : 0, 5, dt);
    const sprint = sprintWeight(this.strideSpeed) * (state.onGround && !state.swimming ? 1 : 1 - this.air);
    const g = this.glide, r = this.ready, run = THREE.MathUtils.clamp(this.strideSpeed / 9, 0, 1), move = THREE.MathUtils.clamp(this.strideSpeed / 2, 0, 1), swing = Math.sin(this.phase);
    const carryTarget = state.onGround && !state.swimming && !state.gliding ? THREE.MathUtils.clamp(speed / 2, 0, 1) * (1 - aim) : 0;
    this.carry = aim >= .999 ? 0 : THREE.MathUtils.damp(this.carry, carryTarget, 6, dt);
    // Ordinary travel is a one-handed muzzle-down carry, not a shouldered combat stance.
    // ADS blends back to two hands; firing takes ownership immediately, including
    // prepareShot's dt=0 input-event path. Neither changes camera or combat timing.
    const carry = this.carry * (1 - g);
    for (const [bone, rest] of rig.rest) { bone.position.copy(rest.p); bone.quaternion.copy(rest.q); bone.scale.copy(rest.s); }
    const rotation = (name: string, x: number, y = 0, z = 0) => applyLocalDelta(rig, J[name] as THREE.Bone, Q().setFromEuler(new THREE.Euler(x, y, z)));
    const hip = J.Hips as THREE.Bone, hipRest = rig.rest.get(hip)!;
    const sw = this.swim, cr = this.crawl * sw;
    // Stroke clock per arm: the right arm pulls through the first 62% of its cycle under water,
    // then recovers over the surface. The body rolls towards the pulling arm.
    const strokeAlpha = (offset: number) => { const u = (((this.stroke + offset) / (Math.PI * 2)) % 1 + 1) % 1; return u < .62 ? Math.PI * u / .62 : Math.PI * (1 + (u - .62) / .38); };
    const roll = Math.sin(strokeAlpha(0)) - Math.sin(strokeAlpha(Math.PI));
    const breath = THREE.MathUtils.smoothstep(Math.sin(this.stroke * .5), .55, .95);
    // Treading water keeps the head and shoulders up; the crawl floats the body flat at the surface.
    const hipOffset = V(0, (-.045 + Math.cos(this.phase * 2) * (.008 - .03 * sprint)) * move * (1 - this.air) * (1 - g) + Math.sin(this.time * 2.2) * .004 * (1 - move)
      + sw * THREE.MathUtils.lerp(-.2 + Math.sin(this.time * 3.1) * .025, 1.0 - rig.hipHeight, this.crawl), 0);
    // The pelvis loads over planted feet; no root/controller translation and no altered
    // foot targets. Existing leg IK supplies real knee flexion instead of sliding shoes.
    const meleeGround = meleeWeight * (1 - this.air) * (1 - g) * (state.swimming ? 0 : 1) * (1 - move * .3);
    const heavy = meleeCut === 2;
    const heavyBlend = heavy ? THREE.MathUtils.smoothstep(meleePhase, 0, .18) : 0;
    const load = Math.sin(Math.PI * THREE.MathUtils.clamp(meleePhase / .82, 0, 1));
    // The support legs absorb a measured landing; root/capsule height is untouched.
    hipOffset.y -= weightTransfer.compression * (1 - g) * (1 - meleeWeight);
    hipOffset.x += weightTransfer.turn * .16 * (1 - this.air);
    hipOffset.y -= meleeGround * (.035 + heavyBlend * .02 + load * (.04 + heavyBlend * .025));
    hipOffset.x += meleeGround * (meleeStroke - .5) * (.06 - heavyBlend * .035) * (meleeCut === 1 ? -1 : 1);
    hipOffset.z += meleeGround * (.015 + Math.sin(meleeStroke * Math.PI) * (heavy ? .035 : .02));
    // Polearm thrusts carry the pelvis onto the lead foot; the hammer sinks under its strike and
    // rocks back to load the overhead slam. Feet stay planted (leg IK), the controller root never moves.
    const styleStrike = meleeStyle === 'hammer' ? THREE.MathUtils.smoothstep(meleePhase, meleeCut === 2 ? .30 : .18, meleeCut === 2 ? .50 : .46) : meleeStroke;
    const styleSettle = 1 - THREE.MathUtils.smoothstep(meleePhase, .72, 1);
    const slamWind = meleeStyle === 'hammer' && meleeCut === 2 ? THREE.MathUtils.smoothstep(meleePhase, 0, .30) * (1 - styleStrike) : 0;
    if (meleeStyle === 'polearm') {
      const lunge = meleeGround * styleStrike * styleSettle * (meleeCut === 2 ? .085 : meleeCut === 0 ? .045 : .02);
      hipOffset.z += lunge; hipOffset.y -= lunge * .45;
    } else if (meleeStyle === 'hammer') {
      hipOffset.y -= meleeGround * styleStrike * styleSettle * (meleeCut === 2 ? .055 : .025);
      hipOffset.z -= meleeGround * slamWind * .03;
    }
    const styleLean = !meleeStyle ? 0 : meleeGround * (meleeStyle === 'hammer'
      ? -slamWind * .10 + styleStrike * styleSettle * (meleeCut === 2 ? .24 : .10)
      : styleStrike * styleSettle * (meleeCut === 1 ? .03 : .09));
    // The cut starts in the hips: a deeper coil before contact, unwinding through it.
    const meleeTwist = meleeGround * (meleeStroke - .5) * (1.0 - heavyBlend * .55) * (meleeCut === 1 ? -1 : 1);
    const meleeLean = (meleeStyle ? meleeGround * .05 + styleLean : meleeGround * (heavy ? THREE.MathUtils.lerp(.065, -.06 + meleeStroke * .30, heavyBlend) : .065 + Math.sin(meleeStroke * Math.PI) * .055));
    const parentRestQ = hip.parent ? hip.parent.getWorldQuaternion(Q()) : Q();
    const rootQ = rig.root.getWorldQuaternion(Q());
    hip.position.copy(hipRest.p).add(hipOffset.applyQuaternion(rootQ).applyQuaternion(parentRestQ.invert()));
    const bodyLean = ((run * .15 + sprint * .17) * (1 - aim) * (1 - g)) + sw * .12 * (1 - this.crawl) + g * .17
      + (weightTransfer.compression * 1.3 + (weightTransfer.descent * .035 + weightTransfer.gather * .06) * this.air) * (1 - aim) * (1 - g);
    rotation('Hips', meleeLean * .2 + cr * 1.36, -swing * (.035 + .035 * sprint) * move * (1 - aim) * (1 - g) * (1 - sw) + meleeTwist * .35 + cr * roll * .26, this.bank * .25 - weightTransfer.turn * .35);
    // Hit flinch (model space: +x leans forward, +z rolls toward −X, +y turns toward +X).
    this.flinchT += dt;
    const fw = flinchWeight(this.flinchT) * this.flinchK, fBack = -Math.cos(this.flinchRel) * fw * FLINCH.back, fSide = Math.sin(this.flinchRel) * fw * FLINCH.side, fTwist = -Math.sin(this.flinchRel) * fw * FLINCH.twist;
    rotation('Spine', bodyLean * .25 + meleeLean * .25 + fBack * .4, swing * (.025 + .05 * sprint) * move * (1 - aim) + meleeTwist * .2 + fTwist * .4, -weightTransfer.turn * .3 + fSide * .4);
    rotation('Chest', bodyLean * .35 + meleeLean * .35 - cr * .06 + fBack * .6, meleeTwist * .5 + cr * roll * .2 + swing * .06 * sprint * move * (1 - aim) + fTwist * .6, -weightTransfer.turn * .35 + fSide * .6);
    rotation('UpperChest', bodyLean * .40 + meleeLean * .2, meleeTwist * .15);
    // A small real clavicle protraction keeps the support arm reachable at steep cross-body aim.
    rotation('Shoulder_L', 0, -(.24 + .08 * aim * extreme) * r * (1 - carry) + Math.cos(this.phase) * .025 * move * (armed ? carry : 1 - g));
    rotation('Shoulder_R', 0, .05 * r * (1 - carry) + Math.cos(this.phase) * .025 * move * (!armed ? 1 - g : 0));
    // Camera may look almost vertically; a human neck must not inherit that entire rotation.
    rotation('Neck', -bodyLean * .30 - meleeLean * .25 + THREE.MathUtils.clamp(-pitch * .18, -.20, .20) * aim - cr * .42 + fBack * .5, -cr * roll * .12 - meleeTwist * .35); // eyes stay on the target while the body coils
    rotation('Head', -bodyLean * .55 - meleeLean * .4 + THREE.MathUtils.clamp(-pitch * .55, -.65, .65) * aim + Math.sin(this.time * 1.1) * .008 * (1 - aim) - cr * .5, -cr * (roll * .18 + breath * .75), weightTransfer.turn * .55);
    const thighAngles: Record<Side, number> = { R: 0, L: 0 };
    for (const [side, sign] of [['L', 1], ['R', -1]] as const) {
      const phase = this.phase + (side === 'L' ? 0 : Math.PI);
      // Supported gait owns the alternating foot cycle. Once airborne, continuing
      // that treadmill causes bicycle legs; gather the takeoff-leading knee instead,
      // then extend toward contact according to measured vertical velocity.
      const airBlend=state.flying?0:this.air,leading=sign===this.jumpLead;
      const airThigh=-.16-weightTransfer.gather*(leading?.46:.20)+weightTransfer.descent*.07;
      const airKnee=.38+weightTransfer.gather*(leading?.66:.34)-weightTransfer.descent*.14;
      let thigh=THREE.MathUtils.lerp(-Math.sin(phase)*(.32+run*.45)*move,airThigh,airBlend);
      let knee=THREE.MathUtils.lerp(Math.max(0,Math.sin(phase+.9))*(.25+run*.8)*move,airKnee,airBlend);
      if(state.flying){thigh-=this.air*.38;knee+=this.air*.65;}
      if (sw > 0) {
        // Crawl: a quick, narrow flutter from the hip with soft knees. Treading: an eggbeater.
        const kick = this.stroke * 3 + (side === 'L' ? 0 : Math.PI), tread = this.time * 3.1 + (side === 'L' ? 0 : Math.PI);
        const waterThigh = THREE.MathUtils.lerp(-.52 + Math.sin(tread) * .2, Math.sin(kick) * .2, this.crawl);
        const waterKnee = THREE.MathUtils.lerp(1.0 + Math.cos(tread) * .26, .14 + Math.max(0, Math.sin(kick + .7)) * .24, this.crawl);
        thigh = THREE.MathUtils.lerp(thigh, waterThigh, sw); knee = THREE.MathUtils.lerp(knee, waterKnee, sw);
      }
      thigh = THREE.MathUtils.lerp(thigh, .23 + Math.sin(this.time * 2.5 + sign) * .025, g);
      knee = THREE.MathUtils.lerp(knee, .43 + Math.sin(this.time * 2.5 + sign) * .025, g);
      thighAngles[side] = thigh;
      rotation(`Thigh_${side}`, thigh, 0, sign * .025 * g);
      rotation(`Shin_${side}`, knee);
      rotation(`Foot_${side}`, -.10 * g - knee * .13 + airBlend * (weightTransfer.ascent * (leading?.18:.25) - weightTransfer.descent*.04) + sw * (.25 + this.crawl * .85));
      rotation(`Toe_${side}`, -.035 * g);
    }
    rig.root.updateMatrixWorld(true);
    // Solve planted feet from the imported limb lengths rather than assuming generic bones.
    // Airborne/jump/glider poses still own the legs as the grounded weight fades out.
    // A confirmed support contact owns the feet immediately: easing an airborne leg
    // beneath a landing-compressed pelvis would put the soles through the floor.
    this.terrainSupport?.begin(dt, state, Boolean(meleePose));
    const groundWeight = state.swimming ? 0 : state.onGround ? 1 : (1 - this.air) * (1 - g);
    for (const side of ['L', 'R'] as const) {
      const foot = J[`Foot_${side}`] as THREE.Bone;
      const sample = samplePlayerFoot(this.phase + (side === 'R' ? Math.PI : 0), this.strideSpeed);
      const target = rig.rest.get(foot)!.rootP.clone();
      target.z += sample.z * move; target.y += sample.y * move;
      this.terrainSupport?.prepare(side, target, sample.y * move, sample.swing * move, sample.contact);
      posePlayerGroundLeg(rig, side, target, groundWeight, sample.swing * move);
      this.terrainSupport?.finish(side);
      // Cloth follows the solved thigh, not the superseded airborne sinusoid.
      const thigh = J[`Thigh_${side}`].getWorldPosition(V()), knee = J[`Shin_${side}`].getWorldPosition(V());
      const direction = knee.sub(thigh).applyQuaternion(rootQ.clone().invert());
      thighAngles[side] = THREE.MathUtils.lerp(thighAngles[side], Math.atan2(-direction.z, -direction.y), groundWeight);
    }
    // Bone-driven uniform, immutable vertex buffers. Missing optional panel bones are harmless.
    for (const bone of Object.values(rig.bones)) if (/^Uniform(Front|Back)/.test(bone.name)) {
      const isRight = /_R/.test(bone.name), isBack = /Back/.test(bone.name), tip = /Tip|tip|2/.test(bone.name);
      // Source Blender +X/front maps to canonical −X after the proper Yπ conversion.
      // Front panels clear only forward thighs; rear panels clear only trailing thighs.
      const thigh = thighAngles[isRight ? 'R' : 'L'];
      const follow = isBack ? Math.max(0, thigh) : Math.min(0, thigh);
      const secondary = Math.sin(this.time * 4 + (isRight ? 1 : 0)) * .008 * move;
      // Artist-tested chain response: a 35° forward thigh needs ~26° panel base and −6°
      // tip counter-bend, preserving a hanging hem instead of a rigid upward flap.
      const panelGain = tip ? -.17 : isBack ? .68 : .75;
      applyLocalDelta(rig, bone, Q().setFromAxisAngle(V(1, 0, 0), THREE.MathUtils.clamp(follow * panelGain + g * (isBack ? .035 : -.02) + secondary, -.84, .78)));
    }
    rig.glider.deploy(g, this.bank);
    rig.root.updateMatrixWorld(true);
    const qReady = rig.gunHold.q;
    const qAim = Q().setFromEuler(new THREE.Euler(pitch, Math.PI, 0, 'YXZ'));
    // Cant the receiver away from the sleeve and point the barrel outside the leading knee.
    const qCarry = Q().setFromEuler(new THREE.Euler(-1.08 + swing * .025, Math.PI - .40, -.65, 'YXZ'));
    const gunQ = qReady.clone().slerp(qCarry, carry).slerp(qAim, aim);
    const shoulderY = (J.Arm_R.getWorldPosition(V()).y + J.Arm_L.getWorldPosition(V()).y) / 2 - rig.root.position.y;
    const readyGrip = V(-.21, shoulderY - .13, .06);
    const carryGrip = V(-.30 + Math.cos(this.phase) * (.006 + .012 * sprint), shoulderY - .44 + Math.cos(this.phase * 2) * (.006 + .008 * sprint), .15 + swing * (.018 + .03 * sprint));
    readyGrip.lerp(carryGrip, carry);
    // At steep angles the stock/barrel rotates past the face. Move the complete gun outside the
    // head silhouette, not through it; camera range, barrel direction and rifle size stay intact.
    const aimGrip = V(-.21 - .025 * extreme, shoulderY - .10 + Math.max(0, -Math.sin(pitch)) * .12, .10 + .04 * extreme);
    const grip = readyGrip.lerp(aimGrip, aim);
    const holdPosition = grip.clone().sub(rig.gunAnchors.grip.clone().applyQuaternion(gunQ));
    rig.gunHold.p.copy(holdPosition);
    const mountWeight = THREE.MathUtils.smoothstep(r, .05, .50);
    J.Gun.position.lerpVectors(rig.gunSling.p, holdPosition, mountWeight);
    J.Gun.quaternion.slerpQuaternions(rig.gunSling.q, gunQ, mountWeight);
    J.Gun.position.lerp(rig.gunSling.p, meleeWeight);
    J.Gun.quaternion.slerp(rig.gunSling.q, meleeWeight);
    rig.root.updateMatrixWorld(true);
    const heldGunWorldQ = rootQ.clone().multiply(gunQ), gliderWorldQ = J.Glider.getWorldQuaternion(Q());
    const handGunWeight = THREE.MathUtils.smoothstep(r, .20, .95);
    const styleArm = meleeStyle && meleeWeight > 0 ? twoHandedArm(meleeStyle, meleeCut, meleePhase, shoulderY) : null;
    for (const [side, sign] of [['R', -1], ['L', 1]] as const) {
      const freePoint = V(sign * .25, .99, .04);
      if (side === 'L' || !armed) {
        const stride = this.phase + (side === 'R' ? Math.PI : 0);
        // The hand trails the opposite-leg swing slightly. A shorter elbow-to-hip reach
        // bends the elbow naturally (especially running), instead of straight-arm paddling.
        const armSwing = -Math.cos(stride + Math.PI * (.5 - playerStride(this.strideSpeed).stance) - .18);
        // A sprint pumps the arms: elbows bent, the hand driving up towards the chest and back past the hip.
        freePoint.lerp(V(sign * (.25 + .01 * run - .015 * sprint), shoulderY - .485 + run * .04 + Math.max(0, armSwing) * (.025 + .03 * sprint) * move,
          .035 + armSwing * (.12 + .055 * run + .02 * sprint) * move), armed ? carry : 1);
      }
      if (!state.swimming && !state.flying) {
        const airAct = this.air * (1 - g) * (1 - aim) * (1 - meleeWeight);
        // Free arms balance the jump; equipment-contact IK still owns held hands.
        freePoint.y += airAct * (.19 * weightTransfer.gather + .04 * weightTransfer.descent);
        freePoint.z += airAct * (.17 * weightTransfer.gather - .025 * weightTransfer.descent);
        freePoint.x += sign * airAct * .025 * weightTransfer.descent;
      }
      let swimPalm: THREE.Quaternion | null = null, swimPole: THREE.Vector3 | undefined;
      if (sw > 0) {
        // Treading sculls flat hands in and out at chest height. The crawl reaches long in front
        // of the head, pulls down and back under the chest to the hip, then recovers over the
        // water with a high, bent elbow.
        const t = this.time * 3.4 + sign;
        const tread = V(sign * (.30 + .09 * Math.sin(t)), shoulderY - .30, .22 + .07 * Math.cos(t));
        const shoulder = rig.root.worldToLocal(J[`Arm_${side}`].getWorldPosition(V()));
        const alpha = strokeAlpha(side === 'R' ? 0 : Math.PI), under = Math.sin(alpha);
        const reach = V(shoulder.x + sign * (.02 + .16 * Math.max(0, -under)), shoulder.y - .08 - .38 * Math.max(0, under) + .1 * Math.max(0, -under), shoulder.z + .14 + .5 * Math.cos(alpha));
        freePoint.lerp(tread.lerp(reach, this.crawl), sw);
        const line = reach.clone().sub(shoulder).normalize(), pull = THREE.MathUtils.smoothstep(under, -.2, .3);
        const crawlPalm = basis(line, V(0, 1, .6).lerp(V(sign * .5, 1, -.2), 1 - pull));
        swimPalm = basis(V(sign * .35, -.05, 1), V(0, 1, 0)).slerp(crawlPalm, this.crawl);
        swimPole = V(sign * .5, 1, -.1).applyQuaternion(rootQ);
      }
      if (meleeWeight > 0) {
        // Targets remain inside measured arm reach; IK preserves anatomical elbow poles.
        const cut = meleeStroke;
        const bladePoint = side === 'R'
          ? V(meleeCut === 1 ? -.04 - cut * .31 : -.35 + cut * .31,
              shoulderY - .39 + (meleeCut === 2 ? .02 * (1 - heavyBlend) + .64 * Math.sin(Math.min(1, meleePhase / .20) * Math.PI / 2) * Math.pow(1 - cut, 1.4) : .02), .23 + Math.sin(cut * Math.PI) * .035 + (heavy ? cut * .07 : 0))
          // the free hand guards in front, then draws back and out to balance the cut
          : V(.26 + Math.sin(cut * Math.PI) * .07, shoulderY - .24 - .06 * Math.sin(cut * Math.PI) + (heavy ? .10 * heavyBlend * (1 - cut) : 0), .2 - .2 * cut * (1 - heavyBlend * .5));
        freePoint.lerp(side === 'R' && styleArm ? styleArm.point : bladePoint, meleeWeight);
      }
      if(this.residentCarry>0)freePoint.lerp(V(sign*.29,shoulderY-.42,.46),this.residentCarry);
      const palmPoint = rig.root.localToWorld(freePoint);
      // The support hand closes on the real shaft of the solved main-hand weapon: leading on the
      // polearm, just below the main hand on the hammer handle.
      let shaftDirection: THREE.Vector3 | undefined;
      if (side === 'L' && styleArm) {
        rig.root.updateMatrixWorld(true);
        const socket = rig.handSockets.R;
        const shaft = socket.localToWorld(V(0, -.03, meleeStyle === 'polearm' ? POLEARM_LEAD : HAMMER_SUPPORT));
        shaftDirection = socket.localToWorld(V(0, -.03, 1)).sub(socket.localToWorld(V(0, -.03, 0))).normalize();
        palmPoint.lerp(shaft, meleeWeight);
      }
      const freePalm = basis(V(0, -1, 0), V(sign, 0, 0));
      if (swimPalm) freePalm.slerp(swimPalm, sw);
      if (side === 'R' && meleeWeight > 0) freePalm.slerp(basis(V(.12,-.8,.35), V(-1,0,.15)), meleeWeight);
      const handQ = rootQ.clone().multiply(freePalm);
      // While the frame is still deployed, transfer directly between its real grips and the
      // forward held-rifle pose. Never chase the gun through its back-sling path with a hand.
      // Water/unarmed travel has no rifle to receive the hands. Release across the close, not
      // holding the frame until its final few pixels and snapping to the swim stroke.
      const glideContact = stowing && (state.swimming || !armed) ? THREE.MathUtils.smoothstep(g, 0, 1) : g > .02 ? 1 : g / .02;
      palmPoint.lerp(rig.glider.grips[side].getWorldPosition(V()), glideContact);
      handQ.slerp(gliderWorldQ.clone().multiply(gliderPalm), glideContact);
      const anchor = side === 'R' ? rig.gunAnchors.grip : rig.gunAnchors.support;
      const heldAnchor = anchor.clone().applyQuaternion(gunQ).add(holdPosition);
      const contact = handGunWeight * (side === 'L' ? 1 - carry : 1) * (1 - meleeWeight);
      palmPoint.lerp(rig.root.localToWorld(heldAnchor), contact);
      handQ.slerp(heldGunWorldQ.clone().multiply(gunPalm[side]), contact);
      // Finish neutral alignment near release. Re-solving a half-contacted palm
      // against its own blended forearm creates an unstable orientation feedback loop.
      const neutralWrist = meleeWeight > 0 ? meleeWeight : state.swimming ? 0 : THREE.MathUtils.smoothstep((1 - glideContact) * (1 - contact), .75, 1);
      // A sword grip must roll around the forearm, not inherit the free-hand dorsal
      // axis (which pointed the old blade almost vertically into the ground).
      const cutArc = THREE.MathUtils.smoothstep(meleePhase, meleeCut === 2 ? .20 : .18, meleeCut === 2 ? .58 : .60);
      const slashAngle = (cutArc - .5) * 2.25 * (meleeCut === 1 ? -1 : 1);
      const bladeDirection = shaftDirection ?? (side === 'R' && meleeWeight > 0
        ? styleArm ? styleArm.dir.clone().applyQuaternion(rootQ) : (meleeCut === 2 ? V(Math.sin(slashAngle) * (1 - heavyBlend * .4), .12 + heavyBlend * (.23 - .5 * cutArc), Math.cos(slashAngle)) : V(Math.sin(slashAngle), .12 - .3 * Math.sin(cutArc * Math.PI), Math.cos(slashAngle))).normalize().applyQuaternion(rootQ)
        : undefined);
      // Use the already-damped ADS state, not immediate fireAim: hip-fire must
      // not acquire a new elbow pop. Downward pitch retains its authored pole.
      const riflePole = -THREE.MathUtils.smoothstep(this.adsPose, 0, .8) * THREE.MathUtils.smoothstep(pitch, -.5, 0);
      solvePlayerArm(rig, side, palmPoint, handQ, armed ? carry : 1 - g, neutralWrist, contact, bladeDirection, riflePole, swimPole, cr * (1 - contact));
      if (side === 'R' && styleArm) {
        // The sword grip leaves its blade canted up and out from the requested line, which suits a
        // one-handed cut but would point a spear at the sky. Long hafts lay the wrist onto their
        // authored line (at most ~55°), so thrusts land level and the slam comes straight down.
        rig.root.updateMatrixWorld(true);
        const socket = rig.handSockets.R, origin = socket.getWorldPosition(V());
        const actual = socket.localToWorld(V(0, 0, 1)).sub(origin).normalize();
        const fix = Q().setFromUnitVectors(actual, styleArm.dir.clone().applyQuaternion(rootQ).normalize());
        const angle = 2 * Math.acos(Math.min(1, Math.abs(fix.w)));
        const limited = angle > .95 ? Q().slerp(fix, .95 / angle) : fix;
        const hand = J.Hand_R as THREE.Bone;
        setWorldQuaternion(hand, Q().slerp(limited, meleeWeight).multiply(hand.getWorldQuaternion(Q())));
      }
      const grips = side === 'R' || styleArm ? meleeWeight : 0;
      this.poseFingers(side, Math.max(this.residentCarry*.28,contact, grips), glideContact * (1 - contact), grips);
    }
    rig.diagnostics.mode = meleeWeight > .5 ? 'melee' : r > .99 ? aim > .5 ? 'aim' : 'ready' : g > .99 && r < .01 ? 'glide' : state.swimming ? 'swim' : !armed ? 'unarmed' : 'transition';
    rig.root.updateMatrixWorld(true);
    rig.skeletons.forEach(s => s.update());
  }
  private poseFingers(side: Side, rifle: number, glide: number, melee = 0) {
    const rig = this.rig;
    const hand = rig.joints[`Hand_${side}`] as THREE.Bone;
    const handRest = rig.rest.get(hand)!;
    const middle = rig.bones[`J_Bip_${side}_Middle1`];
    const distal = rig.rest.get(middle)!.rootP.clone().sub(handRest.rootP).normalize();
    const curlAxis = distal.clone().cross(V(0, 1, 0)).negate().normalize();
    for (const finger of ['Index', 'Middle', 'Ring', 'Little', 'Thumb']) for (let segment = 1; segment <= 3; segment++) {
      const bone = rig.bones[`J_Bip_${side}_${finger}${segment}`]; if (!bone) continue;
      const rest = rig.rest.get(bone)!;
      const base = [.12, .18, .12][segment - 1];
      const gun = finger === 'Thumb' ? [.50, .75, .55][segment - 1] : side === 'R' && finger === 'Index' ? [.32, .60, .40][segment - 1] : [.72, 1.05, .68][segment - 1];
      const hang = finger === 'Thumb' ? [.60, .85, .60][segment - 1] : [.82, 1.15, .72][segment - 1];
      const sword = finger === 'Thumb' ? [.50, .75, .55][segment - 1] : [.72, 1.05, .68][segment - 1];
      const angle = base + (gun - base) * rifle + (hang - base) * glide + (sword - gun) * melee;
      const axis = curlAxis.clone().applyQuaternion(rest.rootQ.clone().invert());
      bone.quaternion.copy(rest.q).multiply(Q().setFromAxisAngle(axis, angle));
      if (finger === 'Thumb' && segment === 1) {
        // Thumb CMC opposition/adduction has a different axis from finger flexion. The original
        // thumb points sideways in the T-pose; more ordinary finger curl alone leaves it abducted.
        const oppositionAxis = V(0, 1, 0).applyQuaternion(rest.rootQ.clone().invert());
        const opposition = (side === 'R' ? -1 : 1) * (.10 + .65 * rifle + .75 * glide);
        bone.quaternion.multiply(Q().setFromAxisAngle(oppositionAxis, opposition));
      }
    }
  }
}
