import * as THREE from 'three';
import type { SettlementArt } from './valleyBritainArt';

type Point = [number, number];

/** A four-colour print of the instrument above the valley, mounted in both sleeping wings. */
export function addValleyTravelPrint(art: SettlementArt, side: number) {
  // XY is the page; layers are laid down like successive passes of ink on the same sheet.
  const x = side * 5.23, y = 2, z = -8.5, width = .595;
  const ink = '#344c69', sage = '#82a9a1', gold = '#b89c67', teal = '#619493';
  const face = (geometry: THREE.BufferGeometry, color: string, layer: number) => {
    geometry.rotateY(side * Math.PI / 2);
    art.mesh('travel_sketch_ink', geometry, art.mat(color), [x + side * layer * .0007, y, z], [1, 1, 1]);
  };
  function silhouette(points: Point[], color: string, layer: number) {
    const shape = new THREE.Shape(points.map(([u,v]) => new THREE.Vector2(u,v)));
    face(new THREE.ShapeGeometry(shape), color, layer);
  }
  function ridge(points: Point[], color: string, layer: number) {
    silhouette([[-width,-.35], ...points, [width,-.35]], color, layer);
  }
  ridge([[-width,-.11],[-.42,.017],[-.30,-.036],[-.16,.105],[-.07,.055],
    [.12,.15],[.27,.035],[.38,.09],[width,-.029]], sage, 1);
  ridge([[-width,-.19],[-.42,-.12],[-.28,-.14],[-.10,-.03],[.08,-.085],
    [.22,-.045],[.39,-.115],[width,-.095]], teal, 2);
  const axis = -.10, height = .177;
  for (const radius of [.105,.155]) {
    const rim = new THREE.RingGeometry(radius-.007,radius,40);
    face(rim.translate(axis,height,0), gold, 3);
  }
  for (const s of [-1,1]) {
    const tip = axis+s*.228;
    silhouette([[axis+s*.02,.02],[axis+s*.11,.083],[axis+s*.15,height],
      [axis+s*.142,.116],[axis+s*.105,.047],[axis+s*.02,-.01]], ink, 4);
    silhouette([[axis+s*.148,.173],[tip,.169],[tip,.16],[axis+s*.148,.161]], ink, 4);
    silhouette([[tip-.015,height],[tip,height+.036],[tip+.015,height],[tip,height-.029]], gold, 5);
  }
  silhouette([[axis-.053,-.095],[axis-.031,.16],[axis-.018,.209],[axis,.26],
    [axis+.018,.209],[axis+.031,.16],[axis+.053,-.095]], ink, 5);
  for (const h of [.002,.061,.122,.177]) {
    const half=.040-h*.11;
    silhouette([[axis-half,h],[axis+half,h+.004],[axis+half,h+.011],[axis-half,h+.007]], gold, 6);
  }
  ridge([[-width,-.28],[-.43,-.247],[-.31,-.178],[-.17,-.102],[.025,-.079],
    [.19,-.13],[.34,-.201],[width,-.15]], ink, 7);
  silhouette([[-.32,-.35],[-.12,-.249],[.007,-.204],[-.09,-.157],[-.096,-.111],
    [-.070,-.149],[.064,-.201],[-.045,-.254],[-.17,-.35]], sage, 8);
}
