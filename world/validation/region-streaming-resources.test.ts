import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RegionVisualStreaming } from '../src/map/regionVisualStreaming';

test('the streamed valley keeps bark and rock finishes private while sharing their filtered atlas', async t => {
  const valley = readFileSync(new URL('../public/assets/world_alpha.visual.glb', import.meta.url));
  t.mock.method(globalThis, 'fetch', async () => new Response(new Uint8Array(valley)));
  const parent = new THREE.Group();
  const stream = new RegionVisualStreaming({ parent, outlines: false, lowQuality: false });
  try {
    assert.ok(await stream.ensure('alpha'));
    const atlases = new Set<THREE.Texture>();
    for (const [meshName, finish] of [['Trees_Trunks', 'bark'], ['Rocks', 'rock'], ['Trees_Leaves', 'leaves']]) {
      const mesh = parent.getObjectByName(meshName) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshToonMaterial>;
      assert.ok(mesh);
      assert.ok(mesh.material.customProgramCacheKey().endsWith('/nature-' + finish));
      const shader = { ...THREE.ShaderLib.toon, uniforms: THREE.UniformsUtils.clone(THREE.ShaderLib.toon.uniforms) };
      mesh.material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
      const atlas = shader.uniforms.uNaturalSurface.value as THREE.DataTexture;
      assert.ok(atlas.generateMipmaps);
      atlases.add(atlas);
    }
    assert.equal(atlases.size, 1);
    const camp = parent.getObjectByName('Camp') as THREE.Mesh;
    assert.ok(camp);
    assert.doesNotMatch((camp.material as THREE.Material).customProgramCacheKey(), /nature-/);
  } finally { stream.dispose(); }
});

test('the optical mount and its powered ring follow the streamed valley across departures', async t => {
  const valley = readFileSync(new URL('../public/assets/world_alpha.visual.glb', import.meta.url));
  t.mock.method(globalThis, 'fetch', async (url: string) =>
    new Response(url.includes('world_alpha') ? new Uint8Array(valley) : regionGlb()));
  let clock = 0;
  const parent = new THREE.Group();
  const stream = new RegionVisualStreaming({ parent, outlines: false, lowQuality: false, now: () => clock });
  try {
    assert.equal(await stream.ensure('alpha'), true);
    const mount = parent.getObjectByName('TowerOpticalMount') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    const halo = parent.getObjectByName('Tower_Halo') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
    assert.ok(mount && halo);
    assert.equal(stream.towerHalo, halo.material);
    assert.ok(mount.castShadow && mount.receiveShadow);
    assert.ok(mount.position.distanceTo(new THREE.Vector3(0, 58, -162)) < .02);
    const bounds = new THREE.Box3().setFromObject(mount);
    assert.ok(bounds.max.x >= 26 && bounds.min.x <= -26, 'the mount reaches both side prisms');
    assert.ok(bounds.min.y > 36, 'the original pedestrian deck remains clear');
    const gradient = mount.material.lightMap as THREE.DataTexture;
    assert.ok(gradient?.isDataTexture && gradient.channel === 1);
    const gold = new THREE.Color().fromBufferAttribute(halo.geometry.getAttribute('color'), 0);
    assert.deepEqual(Array.from(gradient.image.data), [0, 0, 0, 255,
      ...gold.toArray().map(channel => Math.round(channel * 255)), 255]);
    const { position, normal, uv1 } = mount.geometry.attributes;
    let litInnerRim = 0, shadedOuterRim = 0;
    for (let i = 0; i < position.count; i++) {
      const x = position.getX(i), y = position.getY(i), radius = Math.hypot(x, y);
      const radialNormal = (x * normal.getX(i) + y * normal.getY(i)) / radius;
      if (y > 3 && radius > 17.5 && radius < 17.8 && radialNormal < -.95) {
        assert.ok(uv1.getX(i) > .45, 'inside rim catches light from the outer ring');
        litInnerRim++;
      }
      if (y > 3 && radius > 18.4 && radialNormal > .95) {
        assert.equal(uv1.getX(i), .25, 'away-facing metal samples the black end of the ramp');
        shadedOuterRim++;
      }
    }
    assert.ok(litInnerRim > 0 && shadedOuterRim > 0);
    const standby = mount.material.lightMapIntensity;
    halo.material.color.setScalar(1);
    Reflect.apply(mount.onBeforeRender, mount, []);
    const powered = mount.material.lightMapIntensity;
    assert.ok(powered > standby * 2);
    halo.material.color.setScalar(.7);
    Reflect.apply(mount.onBeforeRender, mount, []);
    assert.ok(Math.abs(mount.material.lightMapIntensity - powered * .7) < 1e-8);
    let releases = 0, textureReleases = 0;
    mount.geometry.addEventListener('dispose', () => releases++);
    gradient.addEventListener('dispose', () => textureReleases++);
    clock = 20;
    const away = new THREE.Vector3(600, 0, -720);
    stream.update(away, away);
    await stream.ensure('blacksail');
    assert.equal(stream.towerHalo, undefined);
    assert.equal(parent.getObjectByName('TowerOpticalMount'), undefined);
    assert.equal(releases, 1);
    assert.equal(textureReleases, 1);
    assert.equal(await stream.ensure('alpha'), true);
    assert.ok(stream.towerHalo && stream.towerHalo !== halo.material);
    const replacement = parent.getObjectByName('TowerOpticalMount') as typeof mount;
    assert.ok(replacement.material.lightMap && replacement.material.lightMap !== gradient);
  } finally {
    stream.dispose();
  }
});

function regionGlb(triangles = 1, nodes = 1) {
  const positions = new Float32Array(triangles * 9);
  for (let i = 0; i < triangles; i++) {
    const x = Math.floor(i / 1000) * 64;
    positions.set([x, 0, 0, x + 1, 0, 0, x, 1, 0], i * 9);
  }
  const json = new TextEncoder().encode(JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: Array.from({ length: nodes }, (_, i) => i) }],
    nodes: Array.from({ length: nodes }, (_, i) => ({ mesh: 0, name: `Art_${i}`, extras: { outline: true } })),
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: positions.byteLength }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: positions.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: positions.length / 3, type: 'VEC3', min: [0, 0, 0], max: [Math.floor((triangles - 1) / 1000) * 64 + 1, 1, 0] }],
  }));
  const padded = (json.length + 3) & ~3;
  const buffer = new ArrayBuffer(12 + 8 + padded + 8 + positions.byteLength), view = new DataView(buffer);
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, buffer.byteLength, true);
  view.setUint32(12, padded, true); view.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(buffer, 20, padded).fill(32); new Uint8Array(buffer, 20, json.length).set(json);
  view.setUint32(20 + padded, positions.byteLength, true); view.setUint32(24 + padded, 0x004e4942, true);
  new Uint8Array(buffer, 28 + padded).set(new Uint8Array(positions.buffer));
  return buffer;
}

function captureResources(t: TestContext) {
  const geometries = new Map<THREE.BufferGeometry, number>(), materials = new Map<THREE.Material, number>();
  const decoded: { meshes: THREE.Mesh[]; materials: Set<THREE.Material>; geometries: Set<THREE.BufferGeometry> }[] = [];
  const parse = GLTFLoader.prototype.parseAsync, disposeGeometry = THREE.BufferGeometry.prototype.dispose, disposeMaterial = THREE.Material.prototype.dispose;
  t.mock.method(GLTFLoader.prototype, 'parseAsync', async function(this: GLTFLoader, ...args: Parameters<typeof parse>) {
    const gltf = await parse.apply(this, args), meshes: THREE.Mesh[] = [];
    gltf.scene.traverse(object => { if ((object as THREE.Mesh).isMesh) meshes.push(object as THREE.Mesh); });
    decoded.push({ meshes, materials: new Set(meshes.flatMap(mesh => Array.isArray(mesh.material) ? mesh.material : [mesh.material])), geometries: new Set(meshes.map(mesh => mesh.geometry)) });
    return gltf;
  });
  t.mock.method(THREE.BufferGeometry.prototype, 'dispose', function(this: THREE.BufferGeometry) { geometries.set(this, (geometries.get(this) ?? 0) + 1); disposeGeometry.call(this); });
  t.mock.method(THREE.Material.prototype, 'dispose', function(this: THREE.Material) { materials.set(this, (materials.get(this) ?? 0) + 1); disposeMaterial.call(this); });
  return { decoded, geometries, materials };
}

test('cancelling shader warm-up releases detached source art and preserves resident shared outlines', async t => {
  const resources = captureResources(t);
  t.mock.method(globalThis, 'fetch', async () => new Response(regionGlb(5001)));
  const parent = new THREE.Group();
  const resident = new RegionVisualStreaming({ parent, outlines: true, lowQuality: true, eager: true });
  let finish!: () => void, entered!: () => void;
  const warming = new Promise<void>(resolve => { entered = resolve; });
  const cancelled = new RegionVisualStreaming({ parent, outlines: true, lowQuality: true, warm: () => { entered(); return new Promise<void>(resolve => { finish = resolve; }); } });
  try {
    assert.equal(await resident.ensure('alpha'), true);
    const shared = new Set<THREE.Material>();
    parent.traverse(object => { if (object.name.endsWith('__outline')) shared.add((object as THREE.Mesh).material as THREE.Material); });
    assert.ok(shared.size > 0);
    const pending = cancelled.ensure('britain'); await warming;
    const decoded = resources.decoded[1];
    // Chunking detached these original meshes; traversing the installed tree alone cannot release them.
    assert.equal(decoded.meshes[0].parent, null);
    cancelled.dispose(); finish();
    assert.equal(await pending, false);
    for (const geometry of decoded.geometries) assert.equal(resources.geometries.get(geometry), 1, 'detached source geometry is released once');
    for (const material of decoded.materials) assert.equal(resources.materials.get(material), 1, 'replaced source material is released once');
    for (const material of shared) assert.equal(resources.materials.get(material), undefined, 'another region still owns its outline use');
    assert.equal(parent.children.length, 1);
    assert.equal(cancelled.diagnostics.disposedGeometries, 7, 'one original plus six chunk geometries');
    assert.equal(cancelled.diagnostics.disposedMaterials, 2, 'source and converted material only');
  } finally { cancelled.dispose(); resident.dispose(); }
});

test('preparation failure releases unprocessed meshes and cloned geometry, then permits retry', async t => {
  const resources = captureResources(t);
  t.mock.method(globalThis, 'fetch', async () => new Response(regionGlb(1, 2)));
  let fail = true;
  const parent = new THREE.Group();
  const stream = new RegionVisualStreaming({ parent, outlines: true, lowQuality: true, carve: () => { if (fail) throw Error('carve failed'); return null; } });
  try {
    assert.equal(await stream.ensure('alpha'), false);
    const decoded = resources.decoded[0];
    for (const mesh of decoded.meshes) assert.equal(resources.geometries.get(mesh.geometry), 1, 'all baked mesh geometry is released even before processing begins');
    for (const material of decoded.materials) assert.equal(resources.materials.get(material), 1);
    assert.equal(parent.children.length, 0);
    assert.deepEqual(stream.diagnostics.pending, []);
    fail = false;
    assert.equal(await stream.retry('alpha'), true);
    assert.equal(parent.children.length, 1);
  } finally { stream.dispose(); }
});
