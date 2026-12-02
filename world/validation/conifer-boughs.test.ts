import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { carveConiferBoughs } from '../src/environment/coniferBoughs';
import { bakeQuantized, regionLoader } from '../src/rendering/glb';

const regions = [['alpha', 339], ['britain', 404], ['blacksail', 211], ['winter', 645], ['kyoto', 737]] as const;

for (const [region, trees] of regions) {
  test(region + ' production pine tiers preserve the mixed foliage batch and bound every new index', async () => {
    const file = readFileSync(new URL('../public/assets/world_' + region + '.visual.glb', import.meta.url));
    const gltf = await regionLoader().parseAsync(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength), '');
    bakeQuantized(gltf.scene);
    const geo = (name: string) => (gltf.scene.getObjectByName(name) as THREE.Mesh).geometry;
    const source = geo('Trees_Leaves'), grown = carveConiferBoughs(source, false)!;
    assert.ok(grown);
    // Each original pine had four nine-sided cones. Each detailed pine has 30
    // folded sprays, 17 returned edges, and three branching supports with nine faces each.
    assert.equal(grown.index!.count - source.index!.count, trees * (30 * 4 + 17 + 27 - 36) * 3);
    const p = grown.getAttribute('position'), n = grown.getAttribute('normal');
    assert.equal(grown.getAttribute('color').count, p.count);
    assert.equal(n.count, p.count);
    assert.equal(grown.index!.array instanceof Uint32Array, p.count > 65535);
    const v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) assert.ok(grown.boundingBox!.containsPoint(v.fromBufferAttribute(p, i)));
    for (const i of grown.index!.array) assert.ok(i < p.count);
    // No replacement is generated for the other retained foliage triangles in the result.
    assert.equal(carveConiferBoughs(grown, false), null);
    if (region === 'winter') {
      const original = geo('Bushes'), snow = carveConiferBoughs(original, true)!;
      assert.equal(snow.index!.count - original.index!.count, trees * (21 * 4 - 3 * 12) * 3);
      // Sample every added pad centre. It must follow the bough beneath, including
      // the snow and needle assets' independent position quantization.
      const bvh = new MeshBVH(grown), drift: number[] = [];
      const samples = snow.getAttribute('position');
      for (let i = original.getAttribute('position').count + 4; i < samples.count; i += 5) {
        v.fromBufferAttribute(samples, i);
        drift.push(bvh.closestPointToPoint(v)!.distance);
      }
      assert.equal(drift.length, trees * 21);
      drift.sort((a, b) => a - b);
      assert.ok(drift[Math.floor(drift.length * .99)] < .17, '99% of the snow has a bough within 17 cm');
      snow.dispose();
    }
    const removed = source.clone();
    removed.setIndex([]);
    assert.equal(carveConiferBoughs(removed, false), null);
    removed.dispose();
    grown.dispose();
  });
}
