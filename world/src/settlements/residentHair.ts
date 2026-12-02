import * as THREE from 'three';
import type { PortraitPart, PortraitProfile, ResidentLook } from './residentPortrait';
import type { RegionId } from './types';

const parting: Record<RegionId, number> = { alpha: -.46, britain: .54, blacksail: -.68, winter: .29, kyoto: -.24 };
const sideLength: Record<RegionId, number> = { alpha: .15, britain: .085, blacksail: .23, winter: .075, kyoto: .22 };
const section = [[0,1], [.72,.48], [1,0], [.43,-.6], [-.57,-.6], [-1,0], [-.68,.52]];
const blend = THREE.MathUtils.lerp;

/** Form a broad hair mass first, then comb its forelocks and temples around
 * that surface. The back cuts and headwear attach to the same crown. */
export function residentHairMass(region: RegionId, profile: PortraitProfile, look?: ResidentLook) {
  const parts: PortraitPart[] = [];
  const part = look ? look.part * .53 - .08 : parting[region];
  const width = .157 * profile.width, height = .181, depth = .157;
  const light = new THREE.Color(profile.light), dark = new THREE.Color(profile.hair);
  const tone = (mix: number) => dark.clone().lerp(light, mix).getHex();
  function scalp(angle: number, theta: number, lift = 0) {
    const ring = Math.sin(theta);
    const n = new THREE.Vector3(ring*Math.sin(angle)/width, Math.cos(theta)/height,
      ring*Math.cos(angle)/depth).normalize();
    const crownSweep = Math.max(0, 1-theta/1.35);
    const p = new THREE.Vector3(width*ring*Math.sin(angle) + part*.034*crownSweep,
      .020 + height*Math.cos(theta), -.004 + depth*ring*Math.cos(angle));
    return { p: p.addScaledVector(n,lift), n };
  }
  function skin(points: THREE.Vector3[], triangles: number[], lightNormals: THREE.Vector3[], color: number, smooth: number) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(points.flatMap(p=>p.toArray()),3));
    g.setIndex(triangles); g.computeVertexNormals();
    const normals = g.getAttribute('normal'), normal = new THREE.Vector3();
    for (let i=0;i<normals.count;i++) {
      normal.fromBufferAttribute(normals,i);
      // The broad outward faces follow the crown's light; part edges and undersides keep their own shade.
      const target = lightNormals[i], alignment = Math.max(0,normal.dot(target));
      normal.lerp(target, smooth*alignment).normalize();
      normals.setXYZ(i,normal.x,normal.y,normal.z);
    }
    parts.push({g,c:color});
  }
  const angles = 34, rows = 8, crown = scalp(0,0);
  const points = [crown.p], normals = [crown.n], triangles: number[] = [];
  for (let row=1;row<=rows;row++) for (let i=0;i<angles;i++) {
    const a = 2*Math.PI*i/angles, front = Math.cos(a), s = Math.sin(a);
    // Expose the eyebrows and sweep behind the ear, dropping as far as the nape at the back.
    const ear = .047*Math.exp(-((front+.10)**2)/.064);
    const hairline = .018+.089*front+ear - .009*Math.abs(s);
    const limit = Math.acos((hairline-.020)/height);
    const theta = limit*row/rows;
    const groove = .0022*Math.cos(8*a+.66*theta)*Math.sin(theta)**2;
    const v = scalp(a,theta,groove);
    points.push(v.p); normals.push(v.n);
    const b = 1+(row-1)*angles+i, c = 1+(row-1)*angles+(i+1)%angles;
    if (row===1) triangles.push(0,b,c);
    else triangles.push(b-angles,b,c-angles,c-angles,b,c);
  }
  // Turn the hairline under against the skin. It remains solid when the camera looks up from below.
  const hem = 1+(rows-1)*angles;
  for (let i=0;i<angles;i++) {
    const a=hem+i,b=hem+(i+1)%angles;
    points.push(points[a].clone().addScaledVector(normals[a],-.016));
    normals.push(normals[a].clone());
    triangles.push(a,a+angles,b,b,a+angles,b+angles);
  }
  skin(points,triangles,normals,tone(.09),.67);

  function lock(sample: (t:number)=>{p:THREE.Vector3;n:THREE.Vector3}, breadth: number, thickness: number, color: number, steps=8) {
    const positions: THREE.Vector3[] = [], shading: THREE.Vector3[] = [], faces: number[] = [];
    const count = section.length;
    for (let i=0;i<=steps;i++) {
      const t = i/steps, {p,n} = sample(t);
      const tangent = sample(Math.min(1,t+.012)).p.sub(sample(Math.max(0,t-.012)).p).normalize();
      const across = new THREE.Vector3().crossVectors(n,tangent).normalize();
      across.applyAxisAngle(tangent, .17 * Math.sin(Math.PI * t));
      const up = new THREE.Vector3().crossVectors(tangent,across).normalize();
      const taper = (1-.94*t**2.1) * (.64+.36*Math.sin(Math.PI*Math.min(1,t*1.5)));
      for (const [j,[w,h]] of section.entries()) {
        positions.push(p.clone().addScaledVector(across,w*breadth*taper).addScaledVector(up,h*thickness*taper));
        shading.push(n);
        if (i<steps) {
          const a=i*count+j,b=i*count+(j+1)%count;
          faces.push(a,a+count,b,b,a+count,b+count);
        }
      }
    }
    for (let j=1;j<count-1;j++) {
      const end=steps*count;
      faces.push(0,j,j+1,end,end+j+1,end+j);
    }
    skin(positions,faces,shading,color,.38);
  }
  const fringe = look?.fringe ?? (region==='britain' ? 5 : 7);
  for (let i=0;i<fringe;i++) {
    const f = i/(fringe-1), endAngle = blend(-1.26,1.26,f);
    const dir = endAngle < part ? -1 : 1;
    const rootAngle = blend(part,endAngle,.22) - dir*.12;
    const separation = Math.min(1,Math.abs(part-endAngle));
    const tipY = .078 - .043*separation - .017*Math.abs(2*f-1) +
      .010*Math.sin(i*2.0+.3) - ((look?.fringeDrop ?? .038)-.038)*.52;
    const endTheta = Math.acos((tipY-.020)/height);
    const leading = i === 1 || i === fringe - 2;
    lock(t=>{
      const wave = Math.sin(Math.PI*t);
      const a=blend(rootAngle,endAngle,t*(2-t)) + dir*(leading ? .34 : .22)*wave;
      const theta=blend(.48+.06*Math.cos(i*1.9),endTheta,t);
      return scalp(a,theta,.003+(leading ? .027 : .015)*wave+.006*t);
    }, (leading ? .031 : .024) + .004*separation, leading ? .013 : .009, tone([.27,.68,.16,.48,.30][i%5]));
  }
  for (const side of [-1,1]) for (let i=0;i<2;i++) {
    const length = (look?.side ?? sideLength[region]) * (i===0 ? 1 : .76);
    const a = side*(i===0 ? 1.18 : 2.00);
    // A lock continues around the cheek past the widest point of the skull.
    // Its lower section falls towards the collar instead of turning back under the chin.
    const start=scalp(a,.82,.005).p, bend=scalp(a,1.44,.016).p;
    const sweep = new THREE.CatmullRomCurve3([start,bend,
      new THREE.Vector3(side*(width+.004),-.025,i===0 ? .057 : -.076),
      new THREE.Vector3(side*(width-.019+i*.004),-length,i===0 ? .061 : -.081)]);
    lock(t=>({p:sweep.getPoint(t),n:new THREE.Vector3(side,.14*(1-t),.18-i*.43).normalize()}),
      i===0?.021:.029, i===0?.010:.013, tone(i===0?.48:.23));
  }
  if (look?.back==='braid') {
    const center = (t:number) => new THREE.Vector3(.012*t,-.025-.31*t,-.144-.038*Math.sin(t*Math.PI*.76));
    for (let strand=0;strand<3;strand++) {
      lock(t=>{
        const phase=2*Math.PI*(strand/3+1.65*t);
        const outward=new THREE.Vector3(Math.cos(phase),0,Math.sin(phase));
        return {p:center(t).addScaledVector(outward,.018*(1-.63*t)),n:outward};
      }, .018,.015,tone(strand*.19),16);
    }
    const tie = center(.84);
    parts.push({g:new THREE.CylinderGeometry(.020,.019,.012,12),c:tone(.65),p:[tie.x,tie.y,tie.z],s:[1,1,.86]});
  }
  return parts;
}
