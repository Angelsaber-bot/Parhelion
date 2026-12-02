import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { bakeQuantized, bakeQuantizedSliced, frameSlicer } from '../src/rendering/glb';

function landscape(marked: boolean, uniform: boolean) {
  const n = 8205, packed = new Int16Array(n*4), normals = new Int8Array(n*3);
  const paint = new Uint8Array(n*5), uv = new Uint16Array(n*2);
  for (let i=0;i<n;i++) {
    packed.set([i%11, i%9===0?-32768:(i*23)%32767, ((i*577)%65532)-32768, (i%457)-228],i*4);
    normals.set([i%2?-128:127, i%4?89:0, i%3?59:0],i*3);
    paint.set([0, i%256, 157, 65, i%2?255:127],i*5);
    uv.set([i%32767,i%91],i*2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(packed,4),3,1,true));
  g.setAttribute('normal',new THREE.BufferAttribute(normals,3,true));
  g.setAttribute('color',new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(paint,5),4,1,true));
  g.setAttribute('uv',new THREE.BufferAttribute(uv,2,true));
  g.setIndex(new THREE.BufferAttribute(Uint16Array.from({length:n},(_,i)=>n-i-1),1));
  if (marked) g.userData.parhelionLandscapeBaked = 1;
  const mesh = new THREE.Mesh(g);
  mesh.position.set(63.21,-5.4,109.3);
  if (uniform) mesh.scale.setScalar(327.5);
  else { mesh.rotation.set(.43,-.92,.1); mesh.scale.set(14,-.7,3.2); }
  mesh.updateMatrixWorld(true);
  g.computeBoundingBox(); g.computeBoundingSphere();
  return mesh;
}

function expectSame(actual:THREE.Mesh,expected:THREE.Mesh) {
  for (const [name,a] of Object.entries(actual.geometry.attributes)) {
    const b=expected.geometry.getAttribute(name);
    assert.equal(a.itemSize,b.itemSize,name);
    assert.equal(a.normalized,b.normalized,name);
    assert.deepEqual(a.array,b.array,name);
  }
  assert.ok(actual.matrix.equals(expected.matrix));
  assert.ok(actual.matrixWorld.equals(expected.matrixWorld));
  assert.deepEqual(actual.geometry.boundingBox,expected.geometry.boundingBox);
  assert.deepEqual(actual.geometry.boundingSphere,expected.geometry.boundingSphere);
}

test('large static batches yield within the mesh and match the synchronous bake',async()=>{
  for (const [marked,uniform] of [[true,true],[false,false]]) {
    const expected = landscape(marked,uniform), actual = landscape(marked,uniform);
    const color=actual.geometry.getAttribute('color'), index=actual.geometry.index;
    let checks=0;
    bakeQuantized(expected);
    await bakeQuantizedSliced(actual,()=>{ checks++; return Promise.resolve(); });
    assert.ok(checks>6,'time checkpoints inside vertex conversion, extra UV decoding and radius scan');
    expectSame(actual,expected);
    assert.equal(actual.geometry.getAttribute('color'),color);
    assert.equal(actual.geometry.index,index);
  }
});

test('cancelling after a vertex block leaves the source mesh usable for a fresh attempt',async()=>{
  const mesh=landscape(true,true), expected=landscape(true,true), controller=new AbortController();
  const original=mesh.geometry.getAttribute('position'), transform=mesh.matrix.clone();
  let checks=0;
  await assert.rejects(bakeQuantizedSliced(mesh,()=>{
    checks++;
    return Promise.resolve().then(()=>{if(checks===2) controller.abort();});
  },controller.signal),{name:'AbortError'});
  assert.equal(checks,2);
  assert.equal(mesh.geometry.getAttribute('position'),original);
  assert.ok(mesh.matrix.equals(transform));
  await bakeQuantizedSliced(mesh,frameSlicer(0));
  bakeQuantized(expected); expectSame(mesh,expected);
});

test('legacy morph bounds and tangents retain the native Three.js bake',async()=>{
  const actual=landscape(false,false), expected=landscape(false,false);
  for (const mesh of [actual,expected]) {
    const n=mesh.geometry.getAttribute('position').count;
    const morph=new Float32Array(n*3), tangent=new Float32Array(n*4);
    for (let i=0;i<n;i++) { morph.set([3,0,-1],i*3); tangent.set([1,0,0,-1],i*4); }
    mesh.geometry.setAttribute('tangent',new THREE.BufferAttribute(tangent,4));
    mesh.geometry.morphTargetsRelative=true;
    mesh.geometry.morphAttributes.position=[new THREE.BufferAttribute(morph,3)];
  }
  let checks=0;
  await bakeQuantizedSliced(actual,()=>{checks++; return undefined;});
  bakeQuantized(expected); expectSame(actual,expected);
  assert.equal(checks,1);
});
