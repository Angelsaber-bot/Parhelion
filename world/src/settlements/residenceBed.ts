import * as THREE from 'three';
import type { SettlementArt } from './valleyBritainArt';
import { applyCraftSurface } from './craftSurface';

type Patch = (u: number, v: number) => THREE.Vector3;

/** Two sewn faces, with a closed hem following their actual edges. */
function sewnPanel(columns: number, rows: number, top: Patch, bottom: Patch, dye?: (u: number, v: number) => THREE.Color) {
  const positions: number[] = [], uvs: number[] = [], colors: number[] = [], indices: number[] = [];
  const stride = rows + 1, layer = (columns + 1) * stride;
  for (const face of [top, bottom]) {
    for (let i = 0; i <= columns; i++) for (let j = 0; j <= rows; j++) {
      const u = i / columns, v = j / rows;
      positions.push(...face(u,v).toArray());
      uvs.push(u, v);
      if (dye) colors.push(...dye(u,v).toArray());
      if (i && j) {
        const d = positions.length / 3 - 1, c = d - 1, b = d - stride, a = b - 1;
        if (face === top) indices.push(a,b,c, b,d,c);
        else indices.push(a,c,b, b,c,d);
      }
    }
  }
  const rim: number[] = [];
  for (let j = 0; j < rows; j++) rim.push(j);
  for (let i = 0; i < columns; i++) rim.push(i * stride + rows);
  for (let j = rows; j > 0; j--) rim.push(columns * stride + j);
  for (let i = columns; i > 0; i--) rim.push(i * stride);
  for (let i = 0; i < rim.length; i++) {
    const a = rim[i], b = rim[(i + 1) % rim.length];
    indices.push(a,a + layer,b, b,a + layer,b + layer);
  }
  const g = new THREE.BufferGeometry();
  g.setIndex(indices);
  g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  g.setAttribute('uv',new THREE.Float32BufferAttribute(uvs,2));
  if (dye) g.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
  g.computeVertexNormals();
  return g;
}

function quilt(side: number) {
  const tau = Math.PI * 2;
  const fabric = new THREE.Color(side < 0 ? '#548681' : '#8e83a1');
  const binding = new THREE.Color(side < 0 ? '#3c6765' : '#665d79');
  const stripe = new THREE.Color(side < 0 ? '#c8c5a0' : '#d4bda6');
  // Cloth panels follow the mattress edge into the free-hanging corners. The
  // channels gather the foot, while the doubled-back cuff rolls near the pillow.
  const top = (u: number, v: number) => {
    const width = (v * 2 - 1) * .91;
    const edge = Math.max(0, Math.abs(width) - .58);
    const foot = Math.max(0, .25 - u * 1.91);
    const x = .48 - Math.min((1 - u) * 1.91,1.66) - .06 * (1 - Math.exp(-foot / .07));
    const z = Math.sign(width) * (Math.min(Math.abs(width), .58) + .115 * (1 - Math.exp(-edge / .09)));
    const seam = (1 - Math.cos(tau * u * 5)) * (1 - Math.cos(tau * v * 6)) / 4;
    const drape = Math.min(1, (foot + edge) * 3);
    const ripple = Math.sin(5.6 * tau * u + .65 * Math.sin(v * 7)) * edge * .064;
    const turn = Math.exp(-((u - .873) ** 2) / .001) * .041;
    return new THREE.Vector3(x - foot * .11 * Math.cos(v * 14),
      .679 + .042 * seam + turn - edge * .79 - foot * .78 + .014 * drape * Math.cos(5 * tau * u + v * 2),
      z + Math.sign(width) * ripple);
  };
  const bottom = (u: number, v: number) => { const p = top(u,v); p.y -= .017; return p; };
  const dye = (u: number, v: number) => {
    if (u <= 1/40 || v <= 1/32 || v >= 31/32 || u >= .975) return binding;
    if (u === .825 || u === .9) return stripe;
    return fabric;
  };
  return sewnPanel(40,32,top,bottom,dye);
}

function pillow() {
  // Two cut rectangles meet in a thin flanged seam. Fullness pulls the middle
  // of each hem inward and leaves the four corners of the case loose.
  const point = (u: number, v: number, upper: boolean) => {
    const x = 2 * u - 1, z = 2 * v - 1;
    const fill = Math.pow(Math.max(0, (1 - x*x) * (1 - z*z)), .58);
    const wrinkles = .009 * Math.cos(v * 28 + x * 3) * Math.abs(x)**3 * (1-z*z);
    const dent = .026 * Math.exp(-7*((x-.1)**2 + (z+.22)**2));
    return new THREE.Vector3(.79 + x * (.237 + .03*z*z),
      upper ? .679 + .147*fill + wrinkles - dent : .663 - .016*fill,
      z * (.47 + .021*x*x) + x*.035);
  };
  return sewnPanel(12,18,(u,v)=>point(u,v,true),(u,v)=>point(u,v,false));
}

function mattressWelt() {
  const points: THREE.Vector3[] = [], r = .105;
  for (let corner = 0; corner < 4; corner++) {
    const angle = corner * Math.PI / 2;
    const x = Math.cos(angle + Math.PI / 4) > 0 ? 1.11 - r : -1.11 + r;
    const z = Math.sin(angle + Math.PI / 4) > 0 ? .633 - r : -.633 + r;
    for(let j = 0; j <= 4; j++) points.push(new THREE.Vector3(x + r*Math.cos(angle+j*Math.PI/8), .603,z + r*Math.sin(angle+j*Math.PI/8)));
  }
  const path = new THREE.CurvePath<THREE.Vector3>();
  for (let i = 0; i < points.length; i++) path.add(new THREE.LineCurve3(points[i],points[(i+1)%points.length]));
  return new THREE.TubeGeometry(path,96,.009,5,true);
}

export function addResidenceBed(a: SettlementArt, side: number, z: number) {
  const x = side * 10.1, wood = '#8d6951', ink = '#314353', brass = '#b89c67';
  const at = (along: number, y: number, across: number) => [x + side*along,y,z + side*across];
  const place = (name: string, g: THREE.BufferGeometry, m: THREE.Material) => {
    a.mesh(name,g,m,[x,0,z],[1,1,1]).rotation.y = side < 0 ? Math.PI : 0;
  };
  // Keep the existing collision and walking height under the fitted mattress.
  a.rounded('bed_frame',at(0,.29,0),[2.35,.30,1.35],.045,ink,true);
  a.rounded('bed_mattress',at(0,.53,0),[2.25,.23,1.29],.09,'#f1ece2');
  place('bed_ticking_welt',mattressWelt(),a.mat('#c9c9be'));
  const textile = applyCraftSurface(a.mat('#fffffe'),'cloth');
  textile.vertexColors = true;
  place('bed_folded_quilt',quilt(side),textile);
  place('bed_pillow',pillow(),applyCraftSurface(a.mat('#fff7e5'),'cloth'));
  for(const end of [-1,1]) for(const across of [-1,1]){
    const post = new THREE.LatheGeometry([[.064,0],[.065,.045],[.05,.065],[.055,.16],[.075,.27],[.075,.4]].map(([r,y])=>new THREE.Vector2(r,y)),8);
    a.mesh('bed_turned_foot',post,a.mat(wood),at(end*1.08,0,across*.58),[1,1,1]);
  }
  for(const across of [-1,1]){
    a.rounded('bed_joined_side_rail',at(0,.286,across*.665),[2.2,.155,.048],.017,wood);
    for(const end of [-1,1]) a.rounded('bed_pegged_corner',at(end*1.055,.28,across*.695),[.035,.041,.016],.007,brass);
    a.rounded('bed_head_post',at(1.23,.655,across*.67),[.105,1.31,.105],.021,wood);
  }
  const head = new THREE.Shape();
  head.moveTo(-.65,.39); head.lineTo(.65,.39); head.lineTo(.65,1.13);
  head.bezierCurveTo(.48,1.135,.28,1.28,0,1.28);
  head.bezierCurveTo(-.28,1.28,-.48,1.135,-.65,1.13); head.closePath();
  const panel = new THREE.ExtrudeGeometry(head,{depth:.068,bevelSize:.012,bevelThickness:.012,bevelSegments:2,curveSegments:8});
  panel.rotateY(-Math.PI/2).translate(1.25,0,0);
  place('bed_carved_headboard',panel,a.mat(wood));
  for(const h of [.49,1.025]) a.rounded('bed_headboard_bead',at(1.173,h,0),[.036,.043,1.28],.012,ink);
}
