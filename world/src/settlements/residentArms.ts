import * as THREE from 'three';
import type { PortraitPart } from './residentPortrait';

export type ResidentHandPose = 'relaxed' | 'page' | 'grip' | 'net';
type Ring = [x: number, y: number, z: number, width: number, depth: number];
type ArmModel = { sleeve: THREE.BufferGeometry; cuff: THREE.BufferGeometry; skin: THREE.BufferGeometry[] };
const models = new Map<string, ArmModel>();

// Elliptical sections follow the bent centreline, including the return curl at a fingertip.
function contour(rings: Ring[], sides: number, side: number, acrossZ = false) {
  const points = rings.map(([x,y,z]) => new THREE.Vector3(side*x,y,z));
  const positions: number[] = [], uvs: number[] = [], indices: number[] = [];
  for (const [i, p] of points.entries()) {
    const t = points[Math.min(points.length-1,i+1)].clone().sub(points[Math.max(0,i-1)]).normalize();
    const u = acrossZ ? new THREE.Vector3(0,0,1) : new THREE.Vector3(1,0,0);
    u.addScaledVector(t,-u.dot(t)).normalize();
    const v = new THREE.Vector3().crossVectors(t,u);
    for (let j=0; j<sides; j++) {
      const angle = j * Math.PI * 2 / sides;
      positions.push(...p.clone().addScaledVector(u,Math.cos(angle)*rings[i][3])
        .addScaledVector(v,Math.sin(angle)*rings[i][4]).toArray());
      uvs.push(j / sides, i / (rings.length-1));
      if (i+1 === points.length) continue;
      const a = i*sides+j, b = i*sides+(j+1)%sides;
      indices.push(a,b,a+sides,b,b+sides,a+sides);
    }
  }
  const end = (points.length-1)*sides;
  for (let j=1; j<sides-1; j++) indices.push(0,j+1,j,end,end+j,end+j+1);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  g.setAttribute('uv',new THREE.Float32BufferAttribute(uvs,2));
  g.setIndex(indices); g.computeVertexNormals(); return g;
}

function buildArm(side: number, pose: ResidentHandPose): ArmModel {
  const tool = pose === 'grip' || pose === 'net', wristX = tool ? .061 : .04;
  const wristZ = pose === 'net' ? .14 : .053;
  const sleeve = contour([
    [.007,.026,-.003,.031,.035], [.015,.010,-.002,.072,.069], [.023,-.044,0,.085,.079],
    [.030,-.12,-.004,.077,.072], [.038,-.226,-.009,.061,.059],
    [.043,-.258,-.011,.067,.064], [.042,-.276,-.002,.058,.055],
    [.041,-.296,.003,.065,.060], [.044,-.332,wristZ*.32,.061,.057],
    [wristX,-.439,wristZ*.88,.043,.045], [wristX,-.467,wristZ,.045,.046],
  ],10,side);
  const cuff = contour([
    [wristX,-.437,wristZ*.88,.045,.047], [wristX,-.443,wristZ*.91,.048,.049],
    [wristX,-.468,wristZ,.046,.047], [wristX,-.476,wristZ+.002,.042,.044],
  ],10,side);
  const x = tool ? .066 : .04, z = wristZ;
  const skin = [contour([
    [wristX,-.456,z-.002,.028,.029], [x,-.482,z+.002,.030,.026],
    [x,-.506,z+.004,.040,.025], [x,-.533,z+.005,.042,.023], [x,-.549,z+.008,.034,.018],
  ],10,side,tool)];

  for (const [i, length] of [.053,.062,.057,.046].entries()) {
    const offset = (i-1.5)*.019, thick = i===3 ? .008 : .0095;
    let finger: Ring[];
    if (tool) {
      const baseZ = z+.005+offset;
      if (pose === 'net') {
        const y = -.502-i*.016, shaftZ = .19+(y+.5)*.54;
        finger = [[x,y,baseZ,.012,thick], [.067,y-.005,shaftZ+.003,.011,thick],
          [.057,y-.007,shaftZ+.019,.010,thick], [.037,y-.007,shaftZ+.018,.009,thick],
          [.029,y-.004,shaftZ+.010,.004,.004]];
      } else {
        finger = [[x,-.53,baseZ,.012,thick], [.060,-.547,baseZ,.011,thick],
          [.042,-.550,baseZ+.002,.010,thick], [.025,-.540,baseZ+.003,.009,thick],
          [.025,-.523,baseZ+.003,.004,.004]];
      }
    } else {
      const fx = x+offset, page = pose==='page';
      finger = [[fx,-.54,z+.005,.012,thick], [fx,-.56,z+.010,.011,thick],
        [fx,-.548-length*.70,z+(page?.034:.017),.010,thick],
        [fx,-.547-length*(page?.42:1),z+(page?.059:.027),.008,thick],
        [fx,-.547-length*(page?.06:1.04),z+(page?.069:.036),.004,.004]];
    }
    skin.push(contour(finger,6,side,pose==='grip'));
  }
  const thumb: Ring[] = tool
    ? [[x,-.495,z+.013,.018,.017],[.051,-.506,z+.027,.016,.015],
       [.036,-.510,z+.038,.013,.012],[.030,-.521,z+.035,.007,.007]]
    : [[.018,-.507,z+.006,.019,.017],[.004,-.522,z+.019,.016,.014],
       [-.005,-.539,z+.029,.013,.012],[-.002,-.552,z+.038,.007,.007]];
  skin.push(contour(thumb,7,side));
  return {sleeve,cuff,skin};
}

export function residentArmParts(side: number, pose: ResidentHandPose, coat: number, trim: number, skin: number): PortraitPart[] {
  const key = side + pose;
  let model = models.get(key);
  if (!model) { model = buildArm(side,pose); models.set(key,model); }
  return [{g:model.sleeve,c:coat},{g:model.cuff,c:trim},...model.skin.map(g=>({g,c:skin}))];
}
