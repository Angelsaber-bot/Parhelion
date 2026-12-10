import { createHash } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import * as THREE from 'three';
import { NodeIO, type GLTF } from '@gltf-transform/core';
import { MeshoptEncoder } from 'meshoptimizer';
import { clearProductionLandscape } from '../src/map/regionAssets';
import { bakeQuantized, regionLoader } from '../src/rendering/glb';

const regions = ['alpha', 'britain', 'blacksail', 'winter', 'kyoto'];
const compression = 'EXT_meshopt_compression';
type CompressedView = { buffer: number; byteOffset?: number; byteLength: number; byteStride: number;
  count: number; mode: string; filter?: string };
const aligned = (length: number) => Math.ceil(length / 4) * 4;

function writeGLB(json: GLTF.IGLTF, binary: Uint8Array, replacements: Map<number, Uint8Array>) {
  const chunks: Uint8Array[] = [];
  let size = 0, fallbackSize = 0;
  // Retain the original compressed payload for every untouched view, including indices
  // shared by many meshes. Re-encoding those would rotate some authored triangle indices.
  for (const [i, view] of json.bufferViews!.entries()) {
    const ext = view.extensions?.[compression] as CompressedView | undefined;
    if ((ext && (view.buffer !== 1 || ext.buffer !== 0)) || (!ext && view.buffer !== 0)) {
      throw new Error('Unexpected external landscape buffer');
    }
    const data = ext ?? view;
    const start = data.byteOffset ?? 0;
    const bytes = replacements.get(i) ?? binary.subarray(start, start + data.byteLength);
    data.byteOffset = size;
    data.byteLength = bytes.byteLength;
    if (ext) {
      view.byteOffset = fallbackSize;
      fallbackSize += aligned(view.byteLength);
    }
    chunks.push(bytes, new Uint8Array(aligned(bytes.length) - bytes.length));
    size += aligned(bytes.length);
  }
  json.buffers![0].byteLength = size;
  json.buffers![1].byteLength = fallbackSize;
  const text = Buffer.from(JSON.stringify(json));
  const header = Buffer.alloc(20), binHeader = Buffer.alloc(8);
  header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4);
  header.writeUInt32LE(28 + aligned(text.length) + size, 8);
  header.writeUInt32LE(aligned(text.length), 12); header.writeUInt32LE(0x4e4f534a, 16);
  binHeader.writeUInt32LE(size, 0); binHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, text, Buffer.alloc(aligned(text.length) - text.length, 0x20), binHeader, ...chunks]);
}

function encodeSurface(json: GLTF.IGLTF, node: GLTF.INode, prim: GLTF.IMeshPrimitive,
  geometry: THREE.BufferGeometry, replacements: Map<number, Uint8Array>) {
  const p = geometry.getAttribute('position'), n = geometry.getAttribute('normal'), c = geometry.getAttribute('color');
  const index = geometry.index;
  if (!index || n.count !== p.count || c.count !== p.count) throw new Error('Incomplete landscape result');
  if (Object.keys(prim.attributes).some(key => !['POSITION', 'NORMAL', 'COLOR_0'].includes(key))) {
    // The eleven source batches contain no UVs. Future mapped branches must propagate UVs to split vertices.
    throw new Error('Additional authored vertex streams on ' + node.name);
  }
  geometry.computeBoundingBox();
  const center = geometry.boundingBox!.getCenter(new THREE.Vector3());
  const span = geometry.boundingBox!.getSize(new THREE.Vector3());
  const radius = Math.max(span.x, span.y, span.z) / 2 || 1;
  const xyz = new Int16Array(p.count * 4), normals = new Float32Array(p.count * 4), colors = new Uint8Array(p.count * 4);
  const min = [32767,32767,32767], max = [-32767,-32767,-32767];
  for (let i = 0; i < p.count; i++) for (let k = 0; k < 3; k++) {
    const j = i * 4 + k;
    xyz[j] = Math.round(32767 * (p.getComponent(i, k) - center.getComponent(k)) / radius);
    min[k] = Math.min(min[k], xyz[j]); max[k] = Math.max(max[k], xyz[j]);
    normals[j] = n.getComponent(i, k);
    colors[j] = Math.round(255 * Math.max(0, Math.min(1, c.getComponent(i, k))));
  }
  // Only this leaf uses the quantization transform. New shapes can extend beyond the old bounds.
  node.translation = center.toArray(); node.scale = [radius, radius, radius];
  delete node.rotation; delete node.matrix;

  function store(old: number, data: Uint8Array, count: number, stride: number, componentType: GLTF.AccessorComponentType,
    mode: 'ATTRIBUTES' | 'TRIANGLES', filter?: string) {
    const accessors = json.accessors!, views = json.bufferViews!;
    const source = accessors[old], viewId = source.bufferView!;
    const exclusiveView = accessors.filter(a => a.bufferView === viewId).length === 1;
    const viewIndex = exclusiveView ? viewId : views.length;
    const packed = MeshoptEncoder.encodeGltfBuffer(data, count, stride, mode);
    const ext: CompressedView = { buffer: 0, byteLength: packed.length, byteStride: stride, count, mode, filter };
    views[viewIndex] = { buffer: 1, byteLength: count * stride, target: mode === 'ATTRIBUTES' ? 34962 : 34963,
      byteStride: mode === 'ATTRIBUTES' ? stride : undefined, extensions: { [compression]: ext } };
    replacements.set(viewIndex, packed);
    accessors[old] = { ...source, bufferView: viewIndex, byteOffset: 0, count, componentType,
      min: undefined, max: undefined, normalized: mode === 'ATTRIBUTES' };
    return accessors[old];
  }

  const position = store(prim.attributes.POSITION, new Uint8Array(xyz.buffer), p.count, 8, 5122, 'ATTRIBUTES');
  position.min = min; position.max = max;
  const oct = MeshoptEncoder.encodeFilterOct(normals, p.count, 4, 8);
  store(prim.attributes.NORMAL, oct, p.count, 4, 5120, 'ATTRIBUTES', 'OCTAHEDRAL');
  store(prim.attributes.COLOR_0, colors, p.count, 4, 5121, 'ATTRIBUTES');
  const indices = p.count > 65535 ? new Uint32Array(index.array) : new Uint16Array(index.array);
  store(prim.indices!, new Uint8Array(indices.buffer), index.count, indices.BYTES_PER_ELEMENT,
    indices.BYTES_PER_ELEMENT === 4 ? 5125 : 5123, 'TRIANGLES');
}

export async function bakeLandscapeVisual(region: string, input: Uint8Array) {
  await MeshoptEncoder.ready;
  const { json, resources } = await new NodeIO().binaryToJSON(input);
  if (json.buffers?.length !== 2 || !json.extensionsRequired?.includes(compression)) throw new Error('Expected a meshopt region GLB');
  const glb = input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength) as ArrayBuffer;
  const {scene} = await regionLoader().parseAsync(glb, '');
  scene.updateMatrixWorld(true);
  const replacements = new Map<number, Uint8Array>();
  const wanted = new Set(['Trees_Leaves', region === 'britain' ? 'Rocks_Sandstone' : 'Rocks']);
  if (region === 'winter') wanted.add('Bushes');
  let changed = false;
  for (const node of json.nodes!) {
    const name = node.name ?? '';
    if (!wanted.delete(name)) continue;
    const carrier = scene.getObjectByName(name) as THREE.Mesh;
    const mesh = json.meshes![node.mesh!];
    if (!carrier?.isMesh || !carrier.parent!.matrixWorld.equals(new THREE.Matrix4()) || mesh.primitives.length !== 1 ||
      node.children?.length || node.skin !== undefined || mesh.primitives[0].targets?.length ||
      json.nodes!.some(n => n !== node && n.mesh === node.mesh)) throw new Error('Unexpected landscape hierarchy on ' + name);
    const prim = mesh.primitives[0];
    if (prim.extras?.parhelionLandscapeBaked === 1) continue;
    const indices = new Set([prim.indices, ...Object.values(prim.attributes)]);
    if (json.meshes!.some(m => m.primitives.some(q => q !== prim &&
      [q.indices, ...Object.values(q.attributes)].some(id => indices.has(id))))) {
      throw new Error('Shared landscape attribute on ' + name);
    }
    // Use the same loader and metric-space bake that precede runtime clearance and shaping.
    bakeQuantized(carrier);
    const result = clearProductionLandscape(region, name, carrier.geometry);
    if (result) encodeSurface(json, node, prim, result, replacements);
    prim.extras = { ...prim.extras, parhelionLandscapeBaked: 1 };
    if (result !== carrier.geometry) result?.dispose();
    changed = true;
  }
  if (wanted.size) throw new Error(region + ' missing ' + [...wanted].join(', '));
  return changed ? writeGLB(json, Object.values(resources)[0], replacements) : input;
}

export async function bakeLandscapeAssets(directory: string) {
  const manifestPath = join(directory, 'world-stream.manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  for (const region of regions) {
    const path = join(directory, 'world_' + region + '.visual.glb');
    const output = await bakeLandscapeVisual(region, await readFile(path));
    if (output.byteLength >= 25 * 1024 * 1024) throw new Error(region + ' exceeds the Pages asset limit');
    await writeFile(path + '.tmp', output);
    await rename(path + '.tmp', path);
    manifest[region].visual = output.byteLength;
    const hash = createHash('sha256').update(output).digest('hex').slice(0, 12);
    console.log('world_' + region + '.visual.glb', output.byteLength, 'bytes, sha256', hash);
  }
  for (const region of Object.keys(manifest)) {
    const core = join(directory, 'world_' + region + '.core.glb');
    await writeFile(core + '.gz', gzipSync(await readFile(core), { level: 9 }));
  }
  await writeFile(manifestPath + '.tmp', JSON.stringify(manifest, null, 2) + '\n');
  await rename(manifestPath + '.tmp', manifestPath);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await bakeLandscapeAssets(process.argv[2]);
}
