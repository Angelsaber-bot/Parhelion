// Region GLBs ship meshopt-compressed and quantized (EXT_meshopt_compression + KHR_mesh_quantization),
// which keeps each file far under the 25 MiB per-file limit of Cloudflare Pages.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

export function regionLoader() {
  return new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
}

/**
 * Bake transformed attributes to float while retaining normalized byte colors, and fold dequantization
 * transform into the geometry, so meshes are in region space with identity transforms again
 * (chunking, pivots and the terrain grid all expect that).
 */
export function bakeQuantized(root: THREE.Object3D) {
  for (const mesh of unshareGeometries(root)) bakeQuantizedMesh(mesh);
  root.updateMatrixWorld(true);
}
const VERTEX_BLOCK = 2048;
const identity = new THREE.Matrix4();
const uninterrupted: FrameSlice = () => undefined;

/** During travel even one forest batch can have hundreds of thousands of vertices.
 * Boot still uses the straight-through Three.js bake. */
export async function bakeQuantizedSliced(root: THREE.Object3D, slice: FrameSlice, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (slice === uninterrupted) { bakeQuantized(root); return; }
  for (const mesh of unshareGeometries(root)) {
    const g = mesh.geometry, p = g.getAttribute('position'), n = g.getAttribute('normal');
    if (p?.itemSize === 3 && p.count >= VERTEX_BLOCK && (!n || (n.itemSize === 3 && n.count === p.count))
        && !g.hasAttribute('tangent') && !Object.keys(g.morphAttributes).length) {
      for (const _ of bakeStaticBlocks(mesh)) {
        const pause = slice(); if (pause) await pause;
        signal?.throwIfAborted();
      }
    } else {
      bakeQuantizedMesh(mesh);
      const pause = slice(); if (pause) await pause;
      signal?.throwIfAborted();
    }
  }
  root.updateMatrixWorld(true);
}
/** Identical quantized meshes (same-shaped gates, targets) can share one geometry: give each its own
 * copy before baking, or the shared one would take every node's transform in turn. */
function unshareGeometries(root: THREE.Object3D) {
  const seen = new Set<THREE.BufferGeometry>(), meshes: THREE.Mesh[] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    if (seen.has(m.geometry)) m.geometry = m.geometry.clone();
    seen.add(m.geometry); meshes.push(m);
  });
  return meshes;
}
type Attribute = THREE.BufferAttribute | THREE.InterleavedBufferAttribute;

function keepStorage(name: string, attr: Attribute) {
  // Keep normalized byte colors (including interleaved RGBA), and existing float attributes.
  return (name === 'color' && attr.normalized && attr.array instanceof Uint8Array) ||
    (attr.array instanceof Float32Array && !attr.normalized);
}

function bakeQuantizedMesh(m: THREE.Mesh) {
  const g = m.geometry as THREE.BufferGeometry;
  for (const [name, attr] of Object.entries(g.attributes) as [string, THREE.BufferAttribute][]) {
    if (keepStorage(name, attr)) continue;
    const out = new Float32Array(attr.count * attr.itemSize);
    for (let i = 0; i < attr.count; i++) for (let c = 0; c < attr.itemSize; c++) out[i * attr.itemSize + c] = attr.getComponent(i, c);
    g.setAttribute(name, new THREE.BufferAttribute(out, attr.itemSize));
  }
  m.updateMatrix();
  if (!m.matrix.equals(identity)) {
    g.applyMatrix4(m.matrix);
    m.position.set(0, 0, 0); m.quaternion.identity(); m.scale.set(1, 1, 1);
    m.updateMatrix();
  }
  g.computeBoundingBox(); g.computeBoundingSphere();
}

/** Match the intermediate float attribute used by the one-shot path before applying transforms. */
function readVector(attr: Attribute) {
  const data = attr.array, interleaved = attr as THREE.InterleavedBufferAttribute;
  if (attr.normalized && (data instanceof Int16Array || data instanceof Int8Array)) {
    const divisor = data instanceof Int16Array ? 32767 : 127;
    const stride = interleaved.isInterleavedBufferAttribute ? interleaved.data.stride : attr.itemSize;
    const offset = interleaved.isInterleavedBufferAttribute ? interleaved.offset : 0;
    return (v: THREE.Vector3, i: number) => {
      const j = offset + i * stride;
      return v.set(Math.fround(Math.max(-1, data[j] / divisor)), Math.fround(Math.max(-1, data[j+1] / divisor)),
        Math.fround(Math.max(-1, data[j+2] / divisor)));
    };
  }
  return (v: THREE.Vector3, i: number) =>
    v.set(Math.fround(attr.getComponent(i,0)), Math.fround(attr.getComponent(i,1)), Math.fround(attr.getComponent(i,2)));
}

/** Prepare each mesh privately so a cancelled request can discard it without applying a transform twice. */
function* bakeStaticBlocks(mesh: THREE.Mesh) {
  const g = mesh.geometry, position = g.getAttribute('position'), normal = g.getAttribute('normal');
  mesh.updateMatrix();
  const transform = !mesh.matrix.equals(identity), normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrix);
  const readPosition = readVector(position), readNormal = normal && readVector(normal);
  const xyz = new Float32Array(position.count * 3), normals = normal && (transform || !keepStorage('normal', normal))
    ? new Float32Array(normal.count * 3) : undefined;
  const updates = new Map<string, THREE.BufferAttribute>(), box = new THREE.Box3(), v = new THREE.Vector3();
  for (let start=0; start<position.count; start+=VERTEX_BLOCK) {
    const end = Math.min(position.count,start+VERTEX_BLOCK);
    for (let i=start; i<end; i++) {
      readPosition(v,i);
      if (transform) v.applyMatrix4(mesh.matrix);
      v.toArray(xyz,3*i);
      box.expandByPoint(v.fromArray(xyz,3*i));
      if (normals && readNormal) {
        readNormal(v,i);
        if (transform) v.applyNormalMatrix(normalMatrix);
        v.toArray(normals,3*i);
      }
    }
    yield;
  }
  if (transform || !keepStorage('position',position)) updates.set('position',new THREE.BufferAttribute(xyz,3));
  if (normals) updates.set('normal',new THREE.BufferAttribute(normals,3));
  for (const [name,attr] of Object.entries(g.attributes)) {
    if (name==='position' || name==='normal' || keepStorage(name,attr)) continue;
    const values = new Float32Array(attr.count * attr.itemSize);
    for (let start=0; start<attr.count; start+=VERTEX_BLOCK) {
      const end = Math.min(attr.count,start+VERTEX_BLOCK);
      for (let i=start; i<end; i++) for (let c=0; c<attr.itemSize; c++) values[i*attr.itemSize+c] = attr.getComponent(i,c);
      yield;
    }
    updates.set(name,new THREE.BufferAttribute(values,attr.itemSize));
  }
  const center = box.getCenter(new THREE.Vector3());
  let maxRadiusSquared = 0;
  for (let start=0; start<position.count; start+=VERTEX_BLOCK) {
    const end = Math.min(position.count,start+VERTEX_BLOCK);
    for (let i=start; i<end; i++) maxRadiusSquared = Math.max(maxRadiusSquared,center.distanceToSquared(v.fromArray(xyz,3*i)));
    yield;
  }
  for (const [name,attr] of updates) g.setAttribute(name,attr);
  (g.boundingBox ??= new THREE.Box3()).copy(box);
  (g.boundingSphere ??= new THREE.Sphere()).set(center,Math.sqrt(maxRadiusSquared));
  if (transform) {
    mesh.position.set(0,0,0); mesh.quaternion.identity(); mesh.scale.set(1,1,1); mesh.updateMatrix();
  }
}

/** A pause to await when the slice's budget is spent, or undefined to keep going in the same task. */
export type FrameSlice = () => Promise<void> | undefined;
/** Yields to the event loop (so a frame can be drawn) once a stretch of main-thread work passes `budgetMs`.
 * Within budget it returns undefined, so callers continue synchronously (no microtask hop); a budget of 0
 * never yields. setTimeout keeps it independent of animation frames (hidden tabs, test hosts). */
export function frameSlicer(budgetMs: number, now: () => number = () => performance.now()): FrameSlice {
  if (!(budgetMs > 0)) return uninterrupted;
  let start = now();
  return () => {
    if (now() - start < budgetMs) return undefined;
    return new Promise<void>(resolve => setTimeout(resolve, 0)).then(() => { start = now(); });
  };
}
