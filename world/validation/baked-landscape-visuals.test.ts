import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { NodeIO, type JSONDocument } from '@gltf-transform/core';
import * as THREE from 'three';
import { bakeQuantized, regionLoader } from '../src/rendering/glb';
import { clearProductionLandscape } from '../src/map/regionAssets';
import { bakeLandscapeVisual } from '../tools/bake-landscape-visuals';

function compressedBytes(document: JSONDocument, accessor: number) {
  const view = document.json.bufferViews![document.json.accessors![accessor].bufferView!];
  const block = view.extensions!.EXT_meshopt_compression as {byteOffset: number; byteLength: number};
  return Object.values(document.resources)[0].subarray(block.byteOffset, block.byteOffset + block.byteLength);
}

test('the release bake preserves unrelated compressed bytes and the viewer reads finished metric-space geometry', async () => {
  const source = await readFile(new URL('../public/assets/world_alpha.visual.glb', import.meta.url));
  const bytes = await bakeLandscapeVisual('alpha', source);
  const io = new NodeIO(), old = await io.binaryToJSON(source), current = await io.binaryToJSON(bytes);
  const wanted = ['Trees_Leaves', 'Rocks'];
  let untouched = 0;
  for (const [i, node] of old.json.nodes!.entries()) {
    if (node.mesh === undefined || wanted.includes(node.name!)) continue;
    assert.deepEqual(current.json.nodes![i], node);
    const mesh = old.json.meshes![node.mesh];
    assert.deepEqual(current.json.meshes![node.mesh], mesh);
    for (const prim of mesh.primitives) for (const index of [prim.indices!, ...Object.values(prim.attributes)]) {
      assert.deepEqual(compressedBytes(current, index), compressedBytes(old, index));
    }
    untouched++;
  }
  assert.ok(untouched > 40);
  const load = async (data: Uint8Array) => {
    const region = await regionLoader().parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset + data.length) as ArrayBuffer, '');
    bakeQuantized(region.scene);
    return region.scene;
  };
  const original = await load(source), released = await load(bytes);
  for (const name of wanted) {
    const before = original.getObjectByName(name) as THREE.Mesh, after = released.getObjectByName(name) as THREE.Mesh;
    const expected = clearProductionLandscape('alpha', name, before.geometry)!;
    assert.equal(after.geometry.userData.parhelionLandscapeBaked, 1);
    assert.equal(clearProductionLandscape('alpha', name, after.geometry), null);
    assert.equal(expected.index!.count, after.geometry.index!.count);
    assert.equal(expected.attributes.position.count, after.geometry.attributes.position.count);
    const a = new THREE.Vector3(), b = new THREE.Vector3();
    for (let i = 0; i < expected.attributes.position.count; i += 37) {
      a.fromBufferAttribute(expected.attributes.position, i); b.fromBufferAttribute(after.geometry.attributes.position, i);
      assert.ok(a.distanceTo(b) < .011);
      a.fromBufferAttribute(expected.attributes.normal, i).normalize(); b.fromBufferAttribute(after.geometry.attributes.normal, i).normalize();
      assert.ok(a.dot(b) > .999);
      for (let k = 0; k < 3; k++) {
        assert.equal(expected.attributes.color.getComponent(i, k), after.geometry.attributes.color.getComponent(i, k));
      }
    }
  }
  assert.strictEqual(await bakeLandscapeVisual('alpha', bytes), bytes);
});
