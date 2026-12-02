import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { fractureBoulders } from '../src/environment/fracturedBoulders';

test('an oblique hard-edged rock keeps its crown, footing and outward winding after carving', () => {
  const primitive = new THREE.DodecahedronGeometry(1, 0);
  primitive.deleteAttribute('uv');
  primitive.scale(2.7, 1.3, 2).rotateX(.28).rotateY(1.72).translate(238.18, 14.37, -142.93);
  const source = mergeVertices(primitive);
  source.setAttribute('color', new THREE.Uint8BufferAttribute(new Uint8Array(source.attributes.position.count * 3).fill(108), 3, true));
  source.computeBoundingBox();
  const original = new MeshBVH(source.clone());
  const out = fractureBoulders('alpha', source)!;
  assert.ok(out && out.index!.count > source.index!.count);
  assert.equal(out.boundingBox!.min.y, source.boundingBox!.min.y);
  assert.equal(out.boundingBox!.max.y, source.boundingBox!.max.y);
  const point = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), normal = new THREE.Vector3();
  for (let i = 0; i < out.attributes.position.count; i++)
    assert.ok(original.closestPointToPoint(point.fromBufferAttribute(out.attributes.position, i))!.distance < .26);
  const index = out.index!, p = out.attributes.position;
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i);
    point.fromBufferAttribute(p, a);
    b.fromBufferAttribute(p, index.getX(i + 1)).sub(point);
    c.fromBufferAttribute(p, index.getX(i + 2)).sub(point);
    normal.fromBufferAttribute(out.attributes.normal, a);
    assert.ok(b.cross(c).dot(normal) > 0, 'the winding must agree with its rendered normal at float precision');
  }
  assert.equal(source.index!.count, 108);
  const cleared = source.clone();
  cleared.setIndex([]);
  assert.equal(fractureBoulders('alpha', cleared), null);
  for (const g of [primitive, source, out, cleared, original.geometry]) g.dispose();
});
