import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { combatArt, weaponArtPool } from '../weapons/weaponArt.ts';
import { lightWeaponScene } from '../weapons/weaponLighting.ts';
import { WEAPONS, weaponIndex, type WeaponId } from '../../shared/content.ts';

const thumbnails = new Map<string, string>();
let renderer: THREE.WebGLRenderer | undefined;
let scene: THREE.Scene;
let queue = Promise.resolve();

export function showWeaponThumbnail(image: HTMLImageElement, id: WeaponId, skinIndex: number) {
  const skin = WEAPONS[weaponIndex(id)].skins[skinIndex];
  const key = id + '/' + skin.id;
  const draw = async () => {
    if (!image.isConnected) return;
    const cached = thumbnails.get(key);
    if (cached) { image.src = cached; return; }
    const art = combatArt(id);
    if (!art) return;
    if (!renderer) {
      renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
      renderer.setSize(400, 160);
      renderer.toneMapping = THREE.NeutralToneMapping;
      scene = new THREE.Scene();
      const generator = new THREE.PMREMGenerator(renderer), room = new RoomEnvironment();
      scene.environment = generator.fromScene(room).texture;
      room.dispose(); generator.dispose();
      lightWeaponScene(scene);
    }
    const handle = weaponArtPool.acquire(art, skin);
    try {
      const model = await handle.ready;
      if (!model) return;
      scene.add(model.root);
      model.root.rotation.y = -.18;
      model.root.rotation.x = .12;
      const box = new THREE.Box3().setFromObject(model.root);
      const center = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
      const height = Math.max(size.y, size.x / 2.5) * .58;
      const camera = new THREE.OrthographicCamera(-height * 2.5, height * 2.5, height, -height, .01, 100);
      camera.position.copy(center); camera.position.z += size.z + 5;
      renderer.render(scene, camera);
      const url = renderer.domElement.toDataURL('image/png');
      thumbnails.set(key, url);
      if (image.isConnected) image.src = url;
    } finally { handle.release(); }
  };
  queue = queue.then(draw).catch(() => { /* The labelled selection stays available without a preview. */ });
}
