import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

type Vec = [number, number, number];
type Knot = [x: number, y: number, z: number, radius: number];

// A shipped trunk is a twelve-sided cylinder. Each cap triangle has two long
// radial edges and one short rim edge. Its opposite vertex is the axis of the
// tree. Use the referenced faces, so removing a trunk also removes its forks.
function trunkAxes(geometry: THREE.BufferGeometry) {
  const p = geometry.getAttribute('position'), n = geometry.getAttribute('normal'), index = geometry.index!;
  const axes = new Map<string, { x: number; z: number; bottom: number; top: number; radius: number }>();
  const dist2 = (a: number, b: number) => (p.getX(a) - p.getX(b)) ** 2 + (p.getZ(a) - p.getZ(b)) ** 2;
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i);
    if (Math.abs(n.getY(a)) < .99) continue;
    const b = index.getX(i + 1), c = index.getX(i + 2);
    const ab = dist2(a, b), bc = dist2(b, c), ca = dist2(c, a);
    const center = ab < bc && ab < ca ? c : bc < ca ? a : b;
    const x = p.getX(center), y = p.getY(center), z = p.getZ(center);
    const key = x + ',' + z;
    const prior = axes.get(key);
    if (prior) {
      prior.bottom = Math.min(prior.bottom, y);
      prior.top = Math.max(prior.top, y);
    } else axes.set(key, { x, z, bottom: y, top: y, radius: Math.sqrt(Math.max(ab, bc, ca)) });
  }
  return axes.values();
}

/** These two batches contain upright pollarded broadleaves. Their original cap positions
 * include the final terrain adjustments. Each set of forks grows into its own canopy. */
export function addBroadleafBranches(region: 'home' | 'orleans', source: THREE.BufferGeometry) {
  const position = source.getAttribute('position'), color = source.getAttribute('color');
  if (!source.index || !position || !color || !source.getAttribute('normal')) return null;
  const positions: number[] = [], colors: number[] = [], indices: number[] = [];
  const bark = [color.getX(0), color.getY(0), color.getZ(0)];
  const tangent = new THREE.Vector3(),
    across = new THREE.Vector3(),
    forward = new THREE.Vector3(),
    up = new THREE.Vector3(0, 1, 0);

  function tube(knots: Knot[], sides: number, phase: number, flared = false) {
    const start = positions.length / 3;
    for (let k = 0; k < knots.length; k++) {
      const prev = knots[Math.max(k - 1, 0)], next = knots[Math.min(k + 1, knots.length - 1)];
      tangent.set(next[0] - prev[0], next[1] - prev[1], next[2] - prev[2]).normalize();
      // Hold a consistent cross-section at the elbow of each growing branch.
      if (flared) across.set(1, 0, 0);
      else across.crossVectors(tangent, up).normalize();
      forward.crossVectors(across, tangent).normalize();
      const [x, y, z, radius] = knots[k];
      for (let i = 0; i < sides; i++) {
        const angle = i * 2 * Math.PI / sides + phase;
        const r = radius * (flared && k === 0 && i % 2 === 0 ? 1.37 : 1);
        const u = r * Math.cos(angle), v = r * Math.sin(angle);
        positions.push(x + across.x * u + forward.x * v,
          y + across.y * u + forward.y * v,
          z + across.z * u + forward.z * v);
        const tone = .86 + .14 * Math.cos(angle - .7);
        colors.push(Math.round(bark[0] * tone * 255),
          Math.round(bark[1] * tone * 255),
          Math.round(bark[2] * tone * 255));
        if (k > 0) {
          const first = start + (k - 1) * sides + i, second = start + (k - 1) * sides + (i + 1) % sides;
          indices.push(first, first + sides, second, second, first + sides, second + sides);
        }
      }
    }
  }
  for (const { x, z, bottom, top, radius } of trunkAxes(source)) {
    const height = top - bottom;
    if (height < 5 || height > 12.1 || radius < .29 || radius > .55) continue;
    const seed = .5 + .5 * Math.sin(x * .47 + z * .83);
    tube([[x, bottom, z, radius * 1.42], [x, bottom + radius * .85, z, radius * 1.14],
    [x, bottom + radius * 3.2, z, radius * .92]], 8, seed, true);
    // The home map has a west crown, a south-east crown and the leader.
    // The riverside trees have two side crowns and a third above their fork.
    const span = region === 'home' ? 2 : 2.65;
    const limbs: Vec[] = region === 'home' ? [[-1, .86, .03], [.54, .99, .93]] : [[-1, .88, -.10], [1, .95, .05]];
    for (const [i, [dx, tip, dz]] of limbs.entries()) {
      const start: Knot = [x, bottom + Math.max(2.22, height * (.29 + i * .08 + seed * .036)), z, radius * .66];
      const bend: Knot = [x + dx * span * .54,
      bottom + height * (.61 + i * .047),
      z + dz * span * .54 + (seed - .5) * .29,
      radius * .44];
      const end: Knot = [x + dx * span, bottom + height * tip, z + dz * span, radius * .16];
      tube([start, bend, end], 6, seed);
      const twig: Knot = [bend[0] + dx * span * .16 - dz * .56,
      bottom + height * .79,
      bend[2] + dz * span * .16 + dx * .56,
      radius * .22];
      tube([[bend[0], bend[1], bend[2], radius * .32], twig,
      [twig[0] - dz * .45, bottom + height * .99, twig[2] + dx * .45, radius * .09]], 5, seed);
    }
  }
  if (!indices.length) return null;
  const branches = new THREE.BufferGeometry();
  branches.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const tones = new Uint8Array(colors);
  const branchColor = 'isInterleavedBufferAttribute' in color
    ? new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(tones, 3), 3, 0, true)
    : new THREE.Uint8BufferAttribute(tones, 3, true);
  branches.setAttribute('color', branchColor);
  branches.setIndex(indices);
  branches.computeVertexNormals();
  const result = mergeGeometries([source, branches]);
  branches.dispose();
  result?.computeBoundingBox();
  result?.computeBoundingSphere();
  return result;
}

/** Stagger the crown edges in three directions to break up the identical oval lobes.
 * Adjacent facets use the same world-space displacement at a shared position.
 * The smaller clipped shrubs in the town's doorway planters keep their shape. */
export function shapeBroadleafCrowns(region: 'home' | 'orleans', source: THREE.BufferGeometry) {
  const p = source.getAttribute('position'), index = source.index;
  if (!p || !index?.count) return null;
  let tree: Uint8Array | undefined;
  if (region === 'home') {
    tree = new Uint8Array(p.count);
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i), b = index.getX(i + 1);
      const dx = p.getX(a) - p.getX(b), dy = p.getY(a) - p.getY(b), dz = p.getZ(a) - p.getZ(b);
      // The town GLB uses the same subdivisions for .5 m shrubs and 2.6–3.6 m crowns.
      if (dx * dx + dy * dy + dz * dz > .64) {
        tree[a] = tree[b] = tree[index.getX(i + 2)] = 1;
      }
    }
  }
  const result = source.clone(), out = result.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    if (tree && !tree[i]) continue;
    const y = p.getY(i), z = p.getZ(i);
    // Each displacement shears one axis. The broad lobes and smaller outer tufts
    // remain continuous across split vertices and share the original topology.
    const x = p.getX(i) + .44 * Math.sin(.78 * z + .43 * y) + .26 * Math.sin(.64 * y - .56 * z);
    const shiftedZ = z + .50 * Math.sin(.81 * x - .62 * y);
    const lift = .63 * Math.sin(.91 * x + .33 * shiftedZ) + .43 * Math.sin(.77 * shiftedZ - .46 * x);
    out.setXYZ(i, x, y + lift, shiftedZ);
  }
  result.computeVertexNormals();
  result.computeBoundingBox();
  result.computeBoundingSphere();
  return result;
}
