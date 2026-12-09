import * as THREE from 'three';
import type { SiteArt } from '../story/campaignSites';

type Point = [number, number, number];

// Cross-sections turn from the underside to the crown. SiteArt copies these
// small templates into its existing colour batches, so each route shares them.
function turn(profile: number[][], sides: number) {
  return new THREE.LatheGeometry(profile.map(([r, h]) => new THREE.Vector2(r, h)), sides);
}
const streetHood = turn([[.18, -.06], [.31, -.055], [.31, -.025], [.085, .11], [0, .11]], 8);
const streetGlobe = turn([[0, -.29], [.105, -.27], [.18, -.18], [.19, -.058]], 8);
const oilCup = turn([[0, -.22],
[.08, -.22],
[.125, -.17],
[.22, -.11],
[.255, -.045],
[.252, -.016],
[.215, -.025],
[.175, -.08],
[0, -.12]],
  10);
const oil = turn([[.177, -.08], [.177, -.075], [0, -.075]], 10);
const wickFlame = turn([[0, 0], [.037, .027], [.046, .07], [.02, .135], [0, .18]], 8);
const candleFoot = turn([[0, 0], [.15, 0], [.175, .028], [.175, .062], [.13, .084], [0, .084]], 6);
const candleCover = turn([[.148, .40], [.205, .41], [.205, .434], [.088, .505], [.057, .50]], 6);
const hornPane = new THREE.CylinderGeometry(.147, .121, .295, 3, 1, true, 0, Math.PI);
const beaconSeat = turn([[.105, -.14], [.18, -.086], [.18, -.064], [.151, -.045]], 8);
const beaconLens = turn([[.152, -.046], [.167, -.009], [.148, .01], [.163, .045], [.147, .066], [.157, .096]], 8);
const beaconCap = turn([[.15, .094], [.181, .106], [.177, .134], [.064, .18], [0, .18]], 8);

export function townStreetLamp(art: SiteArt,
  x: number,
  y: number,
  z: number,
  roadX: number,
  roadZ: number,
  metal: string,
  glow: string) {
  const point = (reach: number, height: number): Point => [x + roadX * reach, y + height, z + roadZ * reach];
  // A cantilever puts the reflector over the pavement. The arm is braced back
  // to the post; the glass occupies only the opening under the pressed shade.
  art.box(point(0, .15), [.29, .3, .29], metal);
  art.box(point(0, 2.16), [.14, 4.02, .14], metal);
  art.beam(point(0, 3.65), point(.51, 4.16), .073, metal);
  art.beam(point(0, 4.14), point(.76, 4.23), .09, metal);
  art.box(point(.76, 4.15), [.105, .19, .105], metal);
  art.add(streetHood, metal, point(.76, 4.015));
  art.add(streetGlobe, glow, point(.76, 4.015), [1, 1, 1], false, 'glow');
}

export function hangingOilLamp(art: SiteArt, x: number, y: number, z: number, bronze: string) {
  // Three fine stays carry a shallow open bronze bowl from one suspension eye.
  art.add(oilCup, bronze, [x, y, z], [1, 1, 1], false, 'metal');
  art.add(oil, '#655033', [x, y, z]);
  for (let i = 0; i < 3; i++) {
    const angle = i * Math.PI * 2 / 3, dx = Math.sin(angle), dz = Math.cos(angle);
    art.beam([x + dx * .238, y - .048, z + dz * .238], [x, y + .32, z], .022, bronze, false, 'metal');
  }
  art.cyl([x, y + .325, z], .045, .074, bronze, false, 'metal');
  art.cyl([x, y - .037, z + .118], .024, .089, '#5d4937');
  art.add(wickFlame, '#efce90', [x, y - .006, z + .118], [1, 1, 1], false, 'glow');
}

export function tableCandleLantern(art: SiteArt, x: number, tableY: number, z: number, iron: string) {
  const origin: Point = [x, tableY, z];
  art.add(candleFoot, iron, origin, [1, 1, 1], false, 'metal');
  art.add(candleCover, iron, origin, [1, 1, 1], false, 'metal');
  // Three warm horn panels leave open windows onto the tallow taper. Cast
  // guards sit at the panel edges; the rings are part of the carrying handle.
  art.add(hornPane, '#b59262', [x, tableY + .243, z]);
  for (const i of [0, 2, 4]) {
    const angle = i * Math.PI / 3, dx = Math.sin(angle), dz = Math.cos(angle);
    art.beam([x + dx * .126, tableY + .063, z + dz * .126],
      [x + dx * .166, tableY + .411, z + dz * .166],
      .023,
      iron,
      false,
      'metal');
  }
  art.cyl([x, tableY + .179, z], .054, .191, '#e1c99a');
  art.add(wickFlame, '#efce90', [x, tableY + .274, z], [.65, .70, .65], false, 'glow');
  art.ring([x, tableY + .563, z], .075, .013, iron, 'metal');
}

export function deckBeacon(art: SiteArt, x: number, floor: number, z: number, glow: string) {
  const steel = '#4b4f52', head: Point = [x, floor + 1.825, z];
  art.box([x, floor + .85, z], [.18, 1.7, .18], steel);
  art.add(beaconSeat, steel, head);
  art.add(beaconLens, glow, head, [1, 1, 1], false, 'glow');
  art.add(beaconCap, steel, head);
  for (const side of [-1, 1]) art.box([x + side * .144, floor + 1.853, z], [.029, .18, .047], steel);
}
