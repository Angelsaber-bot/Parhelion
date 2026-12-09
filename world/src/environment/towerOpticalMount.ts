import * as THREE from 'three';
import { mergeParts } from '../settlements/merge';

interface PoweredGlass {
  geometry: THREE.BufferGeometry;
  material: THREE.MeshBasicMaterial;
}

/** Find the glass visible over each face's horizon, in the instrument's local frame. */
function glassBounce() {
  // Dimensions of the two toroids and elongated octahedra in tools/gen/structures.ts.
  const rings = [[17, .8], [12, .35]] as const;
  const prismFace = new THREE.Triangle(
    new THREE.Vector3(2.4, 0, 0), new THREE.Vector3(0, 3.84, 0), new THREE.Vector3(0, 0, 2.4));
  const point = new THREE.Vector3(), normal = new THREE.Vector3(), probe = new THREE.Vector3();
  const nearest = new THREE.Vector3(), octant = new THREE.Vector3(), onPrism = new THREE.Vector3();
  const reach = 2.8, probeHeight = .9;
  return (part: THREE.BufferGeometry) => {
    const positions = part.getAttribute('position'), normals = part.getAttribute('normal');
    const uv = new Float32Array(positions.count * 2);
    for (let i = 0; i < positions.count; i++) {
      point.fromBufferAttribute(positions, i);
      normal.fromBufferAttribute(normals, i);
      probe.copy(point).addScaledVector(normal, probeHeight);
      const radial = Math.hypot(probe.x, probe.y);
      let nearestDistance = Infinity;
      for (const [radius, tube] of rings) {
        const offAxis = radial - radius;
        const fromCore = Math.hypot(offAxis, probe.z);
        const distance = Math.abs(fromCore - tube);
        if (distance >= nearestDistance) continue;
        const crossSection = tube / Math.max(.0001, fromCore);
        const inPlane = (radius + offAxis * crossSection) / Math.max(.0001, radial);
        nearest.set(probe.x * inPlane, probe.y * inPlane, probe.z * crossSection);
        nearestDistance = distance;
      }
      // An octahedron is symmetric in all eight octants. Only one face can be nearest.
      const side = Math.sign(probe.x), prismX = Math.abs(probe.x) - 26;
      if (Math.abs(prismX) < 2.4 + reach + probeHeight) {
        octant.set(Math.abs(prismX), Math.abs(probe.y), Math.abs(probe.z));
        prismFace.closestPointToPoint(octant, onPrism);
        if (onPrism.distanceToSquared(octant) < nearestDistance * nearestDistance) {
          nearest.set(side * (26 + (prismX < 0 ? -onPrism.x : onPrism.x)),
            probe.y < 0 ? -onPrism.y : onPrism.y, probe.z < 0 ? -onPrism.z : onPrism.z);
        }
      }
      const direction = nearest.sub(point), distance = direction.length();
      const facing = Math.max(0, normal.dot(direction)) / Math.max(.12, distance);
      const weight = facing * (1 - THREE.MathUtils.smoothstep(distance, .1, reach));
      // Linear filtering between the black and gold texel centres.
      uv[i * 2] = .25 + .5 * weight;
      uv[i * 2 + 1] = .5;
    }
    part.setAttribute('uv1', new THREE.BufferAttribute(uv, 2));
  };
}

/** Bearing frame around the valley tower's optical rings, in metres from their common axis. */
export function createTowerOpticalMount(halo?: PoweredGlass) {
  const parts: THREE.BufferGeometry[] = [];
  const bakeBounce = halo && glassBounce();
  const enamel = '#36606a', bronze = '#ae8052', brass = '#d6ac67', iron = '#35434c';
  function add(geometry: THREE.BufferGeometry, finish: string) {
    const color = new THREE.Color(finish);
    const vertexColors = new Float32Array(geometry.attributes.position.count * 3);
    for (let i = 0; i < vertexColors.length; i += 3) color.toArray(vertexColors, i);
    geometry.setAttribute('color', new THREE.BufferAttribute(vertexColors, 3));
    bakeBounce?.(geometry);
    parts.push(geometry);
  }

  // Cast cheeks flare from the central mast to the two bearings. Their open centres keep
  // the sky visible through the instrument even when seen straight on from the valley.
  for (const side of [-1, 1]) {
    const cheek = new THREE.Shape();
    cheek.moveTo(side * 2.7, -20);
    cheek.bezierCurveTo(side * 9, -18.5, side * 18, -9, side * 18.5, -.45);
    cheek.quadraticCurveTo(side * 17, 2.7, side * 15.5, -.35);
    cheek.bezierCurveTo(side * 14.6, -6, side * 8, -13, side * 2.7, -14.1);
    cheek.closePath();
    const window = new THREE.Path();
    window.moveTo(side * 6.4, -16.6);
    window.quadraticCurveTo(side * 13, -12.7, side * 16, -5.3);
    window.quadraticCurveTo(side * 12.4, -11.5, side * 6.4, -15.35);
    window.closePath();
    cheek.holes.push(window);
    const casting = new THREE.ExtrudeGeometry(cheek, {
      depth: 1.65, bevelEnabled: true,
      bevelThickness: .14, bevelSize: .12, bevelSegments: 2, curveSegments: 12
    });
    add(casting.translate(0, 0, -1.9), enamel);

    // Axles meet the luminous torus at its horizontal diameter. Concentric turned faces
    // pick up the scene light separately from the casting and the self-lit glass.
    for (const [radius, length, z, finish] of [
      [1.83, 2.7, -.6, iron], [1.50, .48, .86, bronze], [1.03, .3, 1.18, brass],
      [.55, .16, 1.39, iron], [1.42, .28, -2.06, bronze],
    ] as const) {
      add(new THREE.CylinderGeometry(radius, radius, length, 24).rotateX(Math.PI / 2)
        .translate(side * 17, 0, z), finish);
    }
    // Slotted horizontal arm terminates inside the side prism, forming its cradle.
    const arm = new THREE.Shape();
    arm.moveTo(side * 17, -1.25);
    arm.lineTo(side * 23.8, -.68);
    arm.lineTo(side * 26.1, -2.25);
    arm.lineTo(side * 27.4, -.9);
    arm.lineTo(side * 26.3, -3.28);
    arm.lineTo(side * 24.8, -3.1);
    arm.lineTo(side * 22.9, -1.72);
    arm.lineTo(side * 17, -2.25);
    arm.closePath();
    add(new THREE.ExtrudeGeometry(arm, {
      depth: .76, bevelThickness: .09, bevelSize: .08,
      bevelSegments: 1
    }).translate(0, 0, -1.01), bronze);
  }

  // The scale sits just outside the glass. Leave four breaks at the cardinal points so
  // its enamel backing and brass lip can be read separately from the uninterrupted light.
  for (let sector = 0; sector < 4; sector++) {
    const arc = Math.PI * .42, start = sector * Math.PI / 2 + .125;
    const scale = new THREE.Shape();
    scale.absarc(0, 0, 18.46, start, start + arc, false);
    scale.absarc(0, 0, 17.69, start + arc, start, true);
    scale.closePath();
    add(new THREE.ExtrudeGeometry(scale, {
      depth: .62, bevelThickness: .06, bevelSize: .06,
      bevelSegments: 1, curveSegments: 24
    }).translate(0, 0, -.5), enamel);
    add(new THREE.TorusGeometry(18.44, .13, 6, 30, arc).rotateZ(start).translate(0, 0, .13), bronze);
    for (let i = 0; i <= 8; i++) {
      const angle = start + arc * i / 8, major = i % 4 === 0;
      add(new THREE.BoxGeometry(major ? .64 : .31, major ? .20 : .12, .16)
        .translate(major ? 18.03 : 18.22, 0, .22).rotateZ(angle), brass);
    }
  }
  const geometry = mergeParts(parts);
  parts.forEach(part => part.dispose());
  geometry.computeBoundingSphere();
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .47, metalness: .28 });
  const mount = new THREE.Mesh(geometry, material);
  if (halo) {
    const glassColors = halo.geometry.getAttribute('color');
    const tint = glassColors ? new THREE.Color().fromBufferAttribute(glassColors, 0) : new THREE.Color();
    const gradient = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255,
      Math.round(tint.r * 255), Math.round(tint.g * 255), Math.round(tint.b * 255), 255]), 2, 1);
    gradient.channel = 1;
    gradient.magFilter = gradient.minFilter = THREE.LinearFilter;
    gradient.colorSpace = THREE.LinearSRGBColorSpace;
    gradient.needsUpdate = true;
    material.lightMap = gradient;
    material.addEventListener('dispose', () => gradient.dispose());
    const updateBounce = () => { material.lightMapIntensity = 4 * halo.material.color.r; };
    updateBounce();
    mount.onBeforeRender = updateBounce;
  }
  mount.name = 'TowerOpticalMount';
  mount.castShadow = mount.receiveShadow = true;
  return mount;
}
