// Split the generator's map-wide merged meshes into spatial chunks so frustum culling,
// shadow culling and distance culling can skip most of the world each frame.
import * as THREE from 'three';
import type { FrameSlice } from './glb';

const TRIANGLES_PER_SLICE = 2048;

/** All pieces stay detached until the source can be replaced. The async driver closes this
 * iterator on cancellation, releasing any pieces it already built without touching the source. */
function* prepareChunks(mesh: THREE.Mesh, cell: number, triangleBudget: number): Generator<void, THREE.Mesh[]> {
  const g = mesh.geometry as THREE.BufferGeometry;
  const pos = g.getAttribute('position');
  const index = g.index;
  const tris = (index?.count ?? pos.count) / 3;
  // Integer cell keys preserve the same first-seen bucket order as "ix,iz" strings.
  const buckets = new Map<number | string, number[]>();
  for (let start = 0; start < tris; start += triangleBudget) {
    const end = Math.min(start + triangleBudget, tris);
    for (let t = start; t < end; t++) {
      const first = t * 3;
      const a = index ? index.getX(first) : first;
      const b = index ? index.getX(first + 1) : first + 1;
      const c = index ? index.getX(first + 2) : first + 2;
      const x = (pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3, z = (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3;
      const ix = Math.floor(x / cell), iz = Math.floor(z / cell);
      const key = Math.abs(ix) < 1048576 &&
        Math.abs(iz) < 1048576 ? (ix + 1048576) * 2097152 + (iz + 1048576) : `${ix},${iz}`;
      let list = buckets.get(key);
      if (!list) buckets.set(key, (list = []));
      list.push(a, b, c);
    }
    if (end - start === triangleBudget) yield;
  }

  const out: THREE.Mesh[] = [];
  const v = new THREE.Vector3();
  const vertexBudget = 2 * triangleBudget;
  let remaining = vertexBudget, attached = false;
  try {
    for (const list of buckets.values()) {
      const typedIndex = pos.count > 65535 ? new Uint32Array(list.length) : new Uint16Array(list.length);
      const box = new THREE.Box3();
      // Fill both the index and its bounds in slices. Carry the budget across short buckets as well.
      let start = 0;
      while (start < list.length) {
        const end = Math.min(start + remaining, list.length);
        for (let j = start; j < end; j++) {
          const i = list[j];
          typedIndex[j] = i;
          box.expandByPoint(v.fromBufferAttribute(pos, i));
        }
        remaining -= end - start;
        start = end;
        if (remaining === 0) { yield; remaining = vertexBudget; }
      }
      const cg = new THREE.BufferGeometry();
      for (const [name, attr] of Object.entries(g.attributes)) cg.setAttribute(name, attr);
      cg.setIndex(new THREE.BufferAttribute(typedIndex, 1));
      cg.boundingBox = box;
      cg.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
      const piece = new THREE.Mesh(cg, mesh.material);
      piece.name = mesh.name;
      piece.userData = mesh.userData;
      piece.castShadow = mesh.castShadow;
      piece.receiveShadow = mesh.receiveShadow;
      piece.position.copy(mesh.position); piece.quaternion.copy(mesh.quaternion); piece.scale.copy(mesh.scale);
      out.push(piece);
    }
    const parent = mesh.parent;
    if (parent) {
      for (const piece of out) parent.add(piece);
      parent.remove(mesh);
    }
    attached = true;
    return out;
  } finally {
    if (!attached) for (const piece of out) { piece.removeFromParent(); piece.geometry.dispose(); }
  }
}

/** Split and replace the source in one pass during boot, with no scheduler calls. */
export function chunkMesh(mesh: THREE.Mesh, cell: number): THREE.Mesh[] {
  const work = prepareChunks(mesh, cell, Infinity);
  let step = work.next();
  while (!step.done) step = work.next();
  return step.value;
}

/** Split the same geometry during play. A yielded task can cancel before any scene mutation. */
export async function chunkMeshSliced(mesh: THREE.Mesh,
  cell: number,
  slice: FrameSlice,
  signal?: AbortSignal): Promise<THREE.Mesh[]> {
  signal?.throwIfAborted();
  const work = prepareChunks(mesh, cell, TRIANGLES_PER_SLICE);
  try {
    let step = work.next();
    while (!step.done) {
      const pause = slice();
      if (pause) await pause;
      signal?.throwIfAborted();
      step = work.next();
    }
    return step.value;
  } catch (error) {
    work.return([]);
    throw error;
  }
}

/** Hides chunks (and their outlines) past a per-mesh draw distance. */
export class DistanceCuller {
  items: {
    mesh: THREE.Mesh;
    c: THREE.Vector3;
    r: number;
    max: number;
    outline: THREE.Object3D | null;
    outlineMax: number
  }[] = [];
  constructor(public outlineDist = 150) { }
  /** `outlineMax` caps this mesh's ink line closer than the shared outline distance (dense foliage). */
  add(mesh: THREE.Mesh, max: number, outlineMax = Infinity) {
    mesh.updateWorldMatrix(true, false);
    const s = (mesh.geometry as THREE.BufferGeometry).boundingSphere!;
    const c = s.center.clone().applyMatrix4(mesh.matrixWorld);
    this.items.push({
      mesh,
      c,
      r: s.radius * mesh.matrixWorld.getMaxScaleOnAxis(),
      max,
      outline: mesh.children.find((o) => o.name.endsWith('__outline')) ??
        null,
      outlineMax: Math.min(this.outlineDist, outlineMax)
    });
  }
  update(eye: THREE.Vector3, scale = 1) {
    for (const it of this.items) {
      const d2 = it.c.distanceToSquared(eye);
      // Equivalent sphere/range test without one square root per chunk per frame.
      it.mesh.visible = d2 < (it.max * scale + it.r) ** 2;
      if (it.outline) it.outline.visible = d2 < (it.outlineMax * scale + it.r) ** 2;
    }
  }
}

/** A nested dynamic ancestor/descendant must never be baked into immutable world transforms. */
export function isStaticArtEligible(root: THREE.Object3D): boolean {
  const dynamic = (object: THREE.Object3D) => object.name === 'Water' || object.name.startsWith('TGT_') ||
    ['spin', 'bob', 'dynamic', 'showWhen', 'hideWhen', 'opensWhen'].some(key => !!object.userData[key]);
  for (let ancestor: THREE.Object3D | null = root;
    ancestor;
    ancestor = ancestor.parent) if (dynamic(ancestor)) return false;
  let eligible = true;
  root.traverse(object => { if (dynamic(object)) eligible = false; });
  return eligible;
}

interface FrozenTraversal {
  root: THREE.Object3D;
  original: THREE.Object3D['updateMatrixWorld'];
  nodes: THREE.Object3D[];
}
// Weak ownership does not retain disposed scenes. Every descendant watches topology
// changes so a late dynamic child at any depth falls back to normal traversal.
const frozenOwners = new WeakMap<THREE.Object3D, FrozenTraversal>();
function restoreFrozenTraversal(state: FrozenTraversal) {
  if (state.root.updateMatrixWorld === updateFrozenMatrixWorld) state.root.updateMatrixWorld = state.original;
  state.root.removeEventListener('removed', frozenTopologyChanged);
  for (const node of state.nodes) if (frozenOwners.get(node) === state) {
    node.removeEventListener('childadded', frozenTopologyChanged);
    node.removeEventListener('childremoved', frozenTopologyChanged);
    frozenOwners.delete(node);
  }
}
function frozenTopologyChanged(event: { target?: THREE.Object3D | null }) {
  const state = event.target && frozenOwners.get(event.target);
  if (state) restoreFrozenTraversal(state);
}
function updateFrozenMatrixWorld(this: THREE.Object3D, force?: boolean) {
  const state = frozenOwners.get(this);
  // A caller may have saved/wrapped the fast method before topology invalidation.
  // Its stale reference must still behave like ordinary Three traversal.
  if (!state) { THREE.Object3D.prototype.updateMatrixWorld.call(this, force); return; }
  // Explicitly thawing the root also opts back into Three's original behavior.
  if (this.matrixAutoUpdate || this.matrixWorldAutoUpdate || this.matrixWorldNeedsUpdate) {
    restoreFrozenTraversal(state); state.original.call(this, force);
  }
  // All existing descendant matrices are immutable world-space snapshots. Visibility,
  // materials and geometry remain live; explicit updateWorldMatrix is untouched.
}

/** Only for immutable map art, after region/pivot transforms are final.
 * World transforms stay fixed even while the scene root updates lights/actors. */
export function freezeStaticArt(root: THREE.Object3D) {
  const previous = frozenOwners.get(root);
  if (previous) restoreFrozenTraversal(previous);
  root.updateWorldMatrix(true, true);
  const nodes: THREE.Object3D[] = [];
  root.traverse((object) => {
    const owner = frozenOwners.get(object);
    if (owner) restoreFrozenTraversal(owner);
    object.matrixAutoUpdate = false;
    object.matrixWorldAutoUpdate = false;
    nodes.push(object);
  });
  // Never suppress a custom matrix callback (for example a moving actor subclass).
  if (nodes.some(node => node.updateMatrixWorld !== THREE.Object3D.prototype.updateMatrixWorld)) return;
  const state: FrozenTraversal = { root, original: root.updateMatrixWorld, nodes };
  for (const node of nodes) {
    frozenOwners.set(node, state);
    node.addEventListener('childadded', frozenTopologyChanged);
    node.addEventListener('childremoved', frozenTopologyChanged);
  }
  root.addEventListener('removed', frozenTopologyChanged);
  root.updateMatrixWorld = updateFrozenMatrixWorld;
}
