import * as THREE from 'three';
import { mergeParts } from './merge';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

/** Small authored architectural kit. Repeated pieces share geometry/materials and are batched. */
export class SettlementArt {
  group = new THREE.Group();
  private mats = new Map<string, THREE.MeshStandardMaterial>();
  private boxGeo = new THREE.BoxGeometry(1, 1, 1);
  private cylinderGeo = new THREE.CylinderGeometry(1, 1, 1, 12);
  mat(color: string, metal = 0, glow = 0) {
    const key = `${color}/${metal}/${glow}`;
    if (!this.mats.has(key)) this.mats.set(key, new THREE.MeshStandardMaterial({
      color, roughness: metal ? .48 : .83, metalness: metal,
      emissive: glow ? color : '#000000', emissiveIntensity: glow,
    }));
    return this.mats.get(key)!;
  }
  mesh(name: string, geometry: THREE.BufferGeometry, material: THREE.Material, p: number[], scale: number[], solid = false) {
    const m = new THREE.Mesh(geometry, material);
    m.name = name; m.position.set(p[0], p[1], p[2]); m.scale.set(scale[0], scale[1], scale[2]);
    m.castShadow = true; m.receiveShadow = true; m.userData.solid = solid;
    this.group.add(m); return m;
  }
  box(name: string, p: number[], size: number[], color: string, solid = false, metal = 0, glow = 0) {
    return this.mesh(name, this.boxGeo, this.mat(color, metal, glow), p, size, solid);
  }
  /** Soft upholstery, eased timber and dressed-stone edges, kept in static batches. */
  rounded(name: string, p: number[], size: [number,number,number], radius: number, color: string, solid = false) {
    return this.mesh(name, new RoundedBoxGeometry(...size, 2, radius), this.mat(color), p, [1,1,1], solid);
  }
  /** A real wall opening, with continuous piers, sill and head rather than glass on an opaque wall. */
  windowWall(name: string, axis: 'x'|'z', x: number, z: number, length: number, height: number, color: string,
    openings: readonly {center:number;width:number;bottom:number;top:number}[]) {
    const sorted=[...openings].sort((a,b)=>a.center-b.center);
    const part=(along:number,y:number,w:number,h:number)=>{
      if(w<=0||h<=0)return;
      this.box(name, [x+(axis==='x'?along:0),y,z+(axis==='z'?along:0)], axis==='x'?[w,h,.34]:[.34,h,w],color,true);
    };
    let edge=-length/2;
    for(const o of sorted){
      part((edge+o.center-o.width/2)/2,height/2,o.center-o.width/2-edge,height);
      part(o.center,o.bottom/2,o.width,o.bottom);
      part(o.center,(o.top+height)/2,o.width,height-o.top);
      edge=o.center+o.width/2;
    }
    part((edge+length/2)/2,height/2,length/2-edge,height);
  }
  cyl(name: string, p: number[], radius: number, h: number, color: string, solid = false, metal = 0) {
    return this.mesh(name, this.cylinderGeo, this.mat(color, metal), p, [radius, h, radius], solid);
  }
  beam(name: string, a: number[], b: number[], width: number, color: string, solid = false) {
    const from = new THREE.Vector3(...a as [number, number, number]);
    const to = new THREE.Vector3(...b as [number, number, number]);
    const m = this.box(name, from.clone().add(to).multiplyScalar(.5).toArray(), [width, from.distanceTo(to), width], color, solid);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.sub(from).normalize());
    return m;
  }
  room(name: string, x: number, z: number, w: number, d: number, h: number, color: string, door = 3.2) {
    this.box(`${name}_floor`, [x, -.13, z], [w, .26, d], '#b8b2a3', true);
    this.box(`${name}_back`, [x, h / 2, z - d / 2], [w, h, .34], color, true);
    for (const side of [-1, 1]) {
      this.box(`${name}_side`, [x + side * w / 2, h / 2, z], [.34, h, d], color, true);
      this.box(`${name}_front_pier`, [x + side * (w + door) / 4, h / 2, z + d / 2], [(w - door) / 2, h, .34], color, true);
    }
    this.box(`${name}_door_lintel`, [x, h - .3, z + d / 2], [door, .6, .36], color, true);
  }
  gable(name: string, x: number, z: number, w: number, d: number, y: number, rise: number, color: string, trim: string) {
    const half = w / 2, angle = Math.atan2(rise, half), length = Math.hypot(half, rise);
    for (const s of [-1, 1]) {
      const roof = this.box(`${name}_roof`, [x + s * half / 2, y + rise / 2, z], [length + .25, .22, d], color, true);
      roof.rotation.z = -s * angle;
      for (const edge of [-1, 1]) this.beam(`${name}_bargeboard`, [x, y + rise + .06, z + edge * d / 2], [x + s * half, y + .06, z + edge * d / 2], .18, trim);
      this.box(`${name}_eave`, [x + s * half, y, z], [.2, .24, d + .12], trim);
      for (let j = 1; j <= 4; j++) {
        const q = j / 5;
        this.box(`${name}_roof_seam`, [x + s * half * q, y + rise * (1 - q) + .13, z], [.045, .045, d], trim);
      }
    }
    this.box(`${name}_ridge`, [x, y + rise + .14, z], [.28, .28, d + .3], trim);
  }
  /** Closed attic wall follows the roof's actual pitch, including its overhang.
   * Stop just inside the lower roof slab so no daylight seam remains. */
  attic(name: string, x: number, z: number, wallWidth: number, roofWidth: number, eave: number, rise: number, color: string, bottom = -.06) {
    const half = wallWidth / 2, shoulder = rise * (1 - wallWidth / roofWidth) - .1;
    const shape = new THREE.Shape();
    shape.moveTo(-half, bottom); shape.lineTo(half, bottom);
    shape.lineTo(half, shoulder); shape.lineTo(0, rise - .1); shape.lineTo(-half, shoulder); shape.closePath();
    const g = new THREE.ExtrudeGeometry(shape, { depth: .18, bevelEnabled: false });
    g.translate(0, 0, -.09);
    return this.mesh(name, g, this.mat(color), [x, eave, z], [1, 1, 1], true);
  }
  window(name: string, x: number, y: number, z: number, w: number, h: number, frame: string, glass: string, yaw = 0) {
    const cos = Math.cos(yaw), sin = Math.sin(yaw);
    const place = (u: number, v: number, depth: number) => [x + u*cos + depth*sin, y+v, z - u*sin + depth*cos];
    const trim = (id: string, u: number, v: number, out: number, width: number, height: number, depth: number) =>
      this.box(name + id, place(u,v,out), [width,height,depth], frame).rotation.y = yaw;
    // Glazing sits towards the room, behind the plaster reveal. Use one plane to
    // avoid drawing both sides of a transparent box across an occupied interior.
    const pane = this.mat(glass, .05);
    pane.transparent = true; pane.opacity = .25; pane.depthWrite = false; pane.side = THREE.DoubleSide;
    this.mesh(name + '_pane', new THREE.PlaneGeometry(w,h), pane, place(0,0,-.09), [1,1,1]).rotation.y = yaw;
    for (const side of [-1, 1]) {
      trim('_jamb', side*(w/2-.055),0,.025, .11,h,.32);
      trim('_rail', 0,side*(h/2-.055),.025, w-.22,.11,.32);
      trim('_casement', side*(w/2-.137),0,-.045, .055,h-.22,.075);
    }
    trim('_meeting_stile',0,0,-.034,.08,h-.22,.083);
    trim('_transom',0,h*.19,-.033,w-.22,.072,.086);
    trim('_lintel',0,h/2+.074,.155,w+.35,.15,.25);

    // Sloping sill with a projecting drip edge, returned into the masonry.
    const profile = new THREE.Shape();
    profile.moveTo(-.15,.025); profile.lineTo(.37,-.035); profile.lineTo(.37,-.10);
    profile.lineTo(.30,-.10); profile.lineTo(.27,-.15); profile.lineTo(-.15,-.15); profile.closePath();
    const sill = new THREE.ExtrudeGeometry(profile,{depth:w+.38,bevelEnabled:false});
    sill.translate(0,0,-(w+.38)/2).rotateY(-Math.PI/2);
    this.mesh(name + '_sill',sill,this.mat('#d1c9b7'),place(0,-h/2,0),[1,1,1]).rotation.y = yaw;
  }
  table(name: string, x: number, z: number, w: number, d: number, wood: string, y = 0) {
    this.box(`${name}_top`, [x, y + .9, z], [w, .18, d], wood, true);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) this.box(`${name}_leg`, [x + sx * (w / 2 - .2), y + .4, z + sz * (d / 2 - .15)], [.14, .8, .14], wood);
  }
  barrel(name: string, x: number, z: number, color: string, y = 0) {
    this.cyl(name, [x, y + .48, z], .42, .96, color, true);
    for (const yy of [.16, .75]) this.cyl(`${name}_hoop`, [x, y + yy, z], .435, .075, '#515965', false, .55);
    for (let k = 0; k < 8; k++) {
      const angle = k * Math.PI / 4;
      this.box(`${name}_stave`, [x + Math.cos(angle) * .42, y + .47, z + Math.sin(angle) * .42], [.025, .8, .025], '#45372b');
    }
  }
  finish(name: string) {
    // Batch static render geometry by material AND collision classification. No per-frame geometry work.
    const buckets = new Map<string, { geo: THREE.BufferGeometry[]; mat: THREE.Material; solid: boolean }>();
    this.group.updateMatrixWorld(true);
    for (const obj of this.group.children) {
      const m = obj as THREE.Mesh;
      const mat = m.material as THREE.Material;
      const key = `${mat.uuid}/${m.userData.solid ? 1 : 0}`;
      if (!buckets.has(key)) buckets.set(key, { geo: [], mat, solid: !!m.userData.solid });
      const geo = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
      buckets.get(key)!.geo.push(geo.applyMatrix4(m.matrix));
    }
    const group = new THREE.Group(); group.name = name;
    for (const {geo, mat, solid} of buckets.values()) {
      const geometry = mergeParts(geo, false);
      for (const g of geo) g.dispose();
      const m = new THREE.Mesh(geometry, mat); m.name = `${name}_${solid ? 'structure' : 'craft'}_${group.children.length}`;
      m.userData.solid = solid; m.castShadow = !mat.transparent; m.receiveShadow = true; group.add(m);
    }
    return group;
  }
}
