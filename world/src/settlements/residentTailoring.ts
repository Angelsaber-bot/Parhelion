import * as THREE from 'three';
import type {PortraitPart as Part} from './residentPortrait';

/** Shoulder, ribcage, waist and skirt have their own volumes, not a single cone. */
export const tailoredTorso=new THREE.LatheGeometry([
 [.208,-.23],[.212,-.18],[.181,-.08],[.187,.035],[.205,.14],[.19,.21],[.135,.245],
].map(([r,y])=>new THREE.Vector2(r,y)),14);

const box=new THREE.BoxGeometry(1,1,1),stud=new THREE.OctahedronGeometry(1,0);
/** Low-contrast piping and functional fasteners survive the existing six batches. */
export function tailoringParts(coat:number,trim:number,accent:number,region:string,craft:boolean):Part[]{
 const parts:Part[]=[];
 if(region!=='kyoto')for(const sign of[-1,1]){
  parts.push({g:box,c:trim,p:[sign*.085,.168,.141],s:[.03,.18,.014],r:[0,0,-sign*.35]},
   {g:box,c:trim,p:[sign*.13,-.07,.143],s:[.075,.012,.014]},
   {g:box,c:coat,p:[sign*.13,-.102,.147],s:[.07,.06,.009]});
 }
 if(craft){
  // Leather apron follows the torso; separate waist and bib explain how it is worn.
  const apron=new THREE.CylinderGeometry(.203,.226,.34,10,2,true,-.68,1.36);
  apron.scale(1,1,.73);parts.push({g:apron,c:trim,p:[0,-.18,.023]});
  for(const sign of[-1,1])parts.push({g:box,c:trim,p:[sign*.075,.14,.158],s:[.018,.22,.012],r:[0,0,-sign*.22]},
   {g:stud,c:accent,p:[sign*.087,.05,.174],s:[.008,.008,.005]});
  parts.push({g:box,c:coat,p:[0,-.19,.19],s:[.14,.085,.012]});
 }
 return parts;
}

export function bootLacing(sign:number,trim:number):Part[]{
 const parts:Part[]=[];
 for(let i=0;i<4;i++)for(const s of[-1,1]){
  parts.push({g:stud,c:trim,p:[sign*.11+s*.024,.15+i*.026,.075],s:[.007,.007,.005]},
   {g:box,c:0x998169,p:[sign*.11,.15+i*.026,.079],s:[.054,.006,.005],r:[0,0,s*.27]});
 }
 return parts;
}

function turnedSection(rings: number[][]) {
  return new THREE.LatheGeometry(rings.map(([radius, height]) => new THREE.Vector2(radius, height)), 10);
}

// Loose thigh, compressed cloth above the boot, a narrow ankle and a flared leather opening.
const trouser = turnedSection([
  [.065,.305],[.075,.338],[.086,.36],[.077,.374],[.082,.40],[.078,.43],
  [.083,.47],[.089,.54],[.098,.65],[.103,.74],[.09,.84],
]);
const shaft = turnedSection([
  [.064,.09],[.059,.13],[.066,.169],[.062,.185],[.068,.212],[.073,.275],
  [.079,.312],[.081,.327],[.084,.333],[.078,.34],
]);
const cuff = turnedSection([[.082,.313],[.087,.317],[.088,.335],[.084,.34]]);

// The forefoot widens at the ball and rounds into the toe; the heel is narrower.
const soleOutline = new THREE.Shape();
soleOutline.moveTo(-.053,.078);
soleOutline.quadraticCurveTo(-.075,.075,-.074,.023);
soleOutline.quadraticCurveTo(-.066,-.031,-.078,-.087);
soleOutline.quadraticCurveTo(-.093,-.176,-.061,-.202);
soleOutline.quadraticCurveTo(0,-.23,.061,-.202);
soleOutline.quadraticCurveTo(.093,-.176,.078,-.087);
soleOutline.quadraticCurveTo(.066,-.031,.074,.023);
soleOutline.quadraticCurveTo(.075,.075,.053,.078);
soleOutline.closePath();
const outsole = new THREE.ExtrudeGeometry(soleOutline, {
  depth: .021, bevelEnabled: true, bevelSize: .003, bevelThickness: .003,
  bevelSegments: 1, curveSegments: 2,
}).rotateX(-Math.PI/2);

const vamp = new THREE.BufferGeometry();
{
  const vertices: number[] = [], indices: number[] = [];
  const sections = [
    [-.076,.049,.103],[-.052,.067,.135],[.006,.068,.158],[.048,.064,.144],
    [.085,.072,.108],[.142,.079,.084],[.183,.069,.069],[.208,.044,.053],[.218,.002,.039],
  ];
  const sides = 10;
  for (const [z, width, height] of sections) {
    for (let j = 0; j < sides; j++) {
      const a = j * Math.PI * 2 / sides;
      vertices.push(width * Math.cos(a), .018 + (height - .018) * (.5 + .5 * Math.sin(a)), z);
    }
  }
  for (let i = 0; i < sections.length - 1; i++) for (let j = 0; j < sides; j++) {
    const a = i * sides + j, b = i * sides + (j + 1) % sides;
    indices.push(a,b,a+sides,b,b+sides,a+sides);
  }
  // End caps close the toe and heel when the foot clears the ground.
  for(let j=1;j<sides-1;j++) {
    const end = (sections.length-1)*sides;
    indices.push(0,j+1,j,end,end+j,end+j+1);
  }
  vamp.setIndex(indices);
  vamp.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));
  vamp.setAttribute('uv',new THREE.Float32BufferAttribute(new Float32Array(vertices.length/3*2),2));
  vamp.computeVertexNormals();
}

export function residentLegParts(accent: number): Part[] {
  return [-1,1].flatMap((side): Part[] => {
    const x = side*.11;
    return [
      {g:trouser,c:0x343b44,p:[x,0,0],s:[1,1,1.08]},
      {g:shaft,c:0x46362d,p:[x,0,0],s:[1,1,1.17]},
      {g:cuff,c:0x5c493b,p:[x,0,0],s:[1,1,1.17]},
      {g:outsole,c:0x262428,p:[x,.003,0]},
      {g:vamp,c:0x42332c,p:[x,0,0]},
      ...bootLacing(side,accent),
    ];
  });
}
