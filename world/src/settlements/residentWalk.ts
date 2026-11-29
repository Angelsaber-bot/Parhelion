import * as THREE from 'three';

const HIP = .79, KNEE = .425, ANKLE = .115;
const THIGH = HIP - KNEE, SHIN = KNEE - ANKLE;
const TAU = 2 * Math.PI;
// The town routes advance phase by five radians per metre. A sole travels twice
// this reach during half a cycle, cancelling the actor's forward displacement.
const REACH = Math.PI / (2*5);

function makeLeg(source: THREE.BufferGeometry, side: number, material: THREE.Material | THREE.Material[]) {
  const sourcePositions = source.getAttribute('position');
  const attributes = Object.entries(source.attributes);
  const arrays = attributes.map(() => [] as number[]);
  const indices: number[] = [], weights: number[] = [];
  // The authoring batch contains two disconnected legs, fully on opposite sides of x=0.
  for (let i = 0; i < sourcePositions.count; i++) {
    if (Math.sign(sourcePositions.getX(i)) !== side) continue;
    for (let a = 0; a < attributes.length; a++) {
      const attribute = attributes[a][1];
      for (let j = 0; j < attribute.itemSize; j++) arrays[a].push(attribute.getComponent(i,j));
    }
    const y = sourcePositions.getY(i), z = sourcePositions.getZ(i);
    const thigh = THREE.MathUtils.smoothstep(y,KNEE-.055,KNEE+.055);
    const ankleBlend = THREE.MathUtils.smoothstep(y,ANKLE-.035,ANKLE+.055);
    // Weight the toe box and outsole to the foot, keeping their profile under ankle flexion.
    const foot = (1-ankleBlend) + ankleBlend * THREE.MathUtils.smoothstep(z,.07,.14)
      * (1-THREE.MathUtils.smoothstep(y,.13,.19));
    indices.push(0,1,2,0);
    weights.push(thigh,1-thigh-foot,foot,0);
  }

  const geometry = new THREE.BufferGeometry();
  attributes.forEach(([name,attribute],i) =>
    geometry.setAttribute(name,new THREE.Float32BufferAttribute(arrays[i],attribute.itemSize)));
  geometry.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(indices,4));
  geometry.setAttribute('skinWeight',new THREE.Float32BufferAttribute(weights,4));
  const mesh = new THREE.SkinnedMesh(geometry,material);
  mesh.name = 'ResidentWalkingLeg_' + side;
  mesh.castShadow = mesh.receiveShadow = true;
  const hip = new THREE.Bone(), knee = new THREE.Bone(), ankle = new THREE.Bone();
  hip.name = 'ResidentHip_' + side;
  knee.name = 'ResidentKnee_' + side;
  ankle.name = 'ResidentAnkle_' + side;
  hip.position.set(side*.11,HIP,0);
  knee.position.y = -THIGH;
  ankle.position.y = -SHIN;
  mesh.add(hip); hip.add(knee); knee.add(ankle);
  mesh.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton([hip,knee,ankle]);
  mesh.bind(skeleton);
  geometry.addEventListener('dispose', () => skeleton.dispose());
  mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(side*.11,.42,0),.78);
  return {mesh,hip,knee,ankle};
}

/** The navigating actor owns its world-space foot point. All gait displacement is local to its bones. */
export function residentWalkRig(person: THREE.Object3D) {
  const batch = person.getObjectByName('ResidentBootsAndLegs') as THREE.Mesh;
  if (!batch?.isMesh) throw new Error('Resident has no walking legs: ' + person.name);
  const geometry = batch.geometry.index ? batch.geometry.toNonIndexed() : batch.geometry;
  const legs = [-1,1].map(side => makeLeg(geometry,side,batch.material));
  person.add(...legs.map(leg => leg.mesh));
  batch.removeFromParent();
  if (geometry !== batch.geometry) geometry.dispose();
  batch.geometry.dispose();
  const torso = person.getObjectByName('ResidentTorso')!;
  const left = person.getObjectByName('ResidentArmLeft')!;
  const right = person.getObjectByName('ResidentArmRight')!;
  const baseY = person.position.y;
  const torsoY = torso.position.y;
  const reach = REACH / person.scale.z;
  return {update(phase: number, moving: boolean, groundOffset = 0) {
    person.position.y = baseY + groundOffset;
    const cycle = ((phase % TAU) + TAU) % TAU / TAU;
    const stanceZ = reach * (1-2*((cycle*2)%1));
    // Hips rise over the supporting ankle and lower as the legs separate.
    const hipY = moving ? ANKLE + Math.sqrt((THIGH+SHIN-.004)**2 - stanceZ**2) : HIP;
    for (let i = 0; i < legs.length; i++) {
      const {hip,knee,ankle} = legs[i];
      hip.position.y = hipY;
      if (!moving) {
        hip.rotation.x = knee.rotation.x = ankle.rotation.x = 0;
        continue;
      }
      const p = (cycle + i*.5)%1;
      const swing = p >= .5;
      const t = (p*2)%1;
      const clearance = swing ? Math.sin(Math.PI*t)**2 : 0;
      // Match the supporting foot's backward velocity at both ends of its return arc.
      const z = swing ? reach * (2*t-1-2*Math.sin(TAU*t)/Math.PI) : stanceZ;
      const down = hipY - ANKLE - .115*clearance;
      const distance = Math.min(THIGH+SHIN, Math.hypot(z,down));
      const cosHip = (THIGH**2+distance**2-SHIN**2)/(2*THIGH*distance);
      const cosKnee = (distance**2-THIGH**2-SHIN**2)/(2*THIGH*SHIN);
      hip.rotation.x = -Math.atan2(z,down)-Math.acos(THREE.MathUtils.clamp(cosHip,-1,1));
      knee.rotation.x = Math.acos(THREE.MathUtils.clamp(cosKnee,-1,1));
      ankle.rotation.x = -hip.rotation.x-knee.rotation.x-.11*clearance;
    }
    const lead = moving ? Math.cos(phase) : 0;
    left.rotation.x = -.08 + lead*.23;
    right.rotation.x = -.05 - lead*.23;
    torso.position.y = torsoY + hipY - HIP;
    torso.rotation.z = moving ? Math.sin(phase)*.018 : 0;
  }};
}
