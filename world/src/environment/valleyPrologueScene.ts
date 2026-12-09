import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { Marker } from '../core/types';
import type { Collider } from '../player/player';
import { createSettlementNpcs } from '../settlements/npcs';
import { residentWalkRig } from '../settlements/residentWalk';
import { mergeParts } from '../settlements/merge';
import type { PlacedNpcSocket, SettlementPlacement } from '../settlements/types';
import { SiteArt } from '../story/campaignSites';
import { buildOldRoomRadio } from './oldRoomRadio';
import {
  PROLOGUE_LABELS,
  VALLEY_PROLOGUE as P,
  VALLEY_SURVEY_HEIGHT,
  type ValleyPrologueStage
} from '../story/valleyPrologue';

type Point = [number, number, number];

function dressRadioDesk(art: SiteArt, court: (x: number, y: number, z: number) => Point) {
  const brass = '#ab8851', enamel = '#476760';
  for (const x of [-7.65, -6.85]) {
    art.box(court(x, 1.12, -10.978), [.745, .3, .045], '#634b3b');
    art.box(court(x, 1.12, -10.95), [.66, .226, .017], '#826955');
    for (const dx of [-.083, .083]) art.box(court(x + dx, 1.15, -10.924), [.025, .032, .051], brass, false, 'metal');
    art.box(court(x, 1.15, -10.89), [.196, .028, .031], brass, false, 'metal');
  }
  // A weighted enamel lamp arches over the ledger, leaving the radio's face in sight.
  art.cyl(court(-7.89, 1.475, -11.53), .114, .05, enamel, false, 'metal');
  art.cyl(court(-7.89, 1.512, -11.53), .055, .03, brass, false, 'metal');
  art.beam(court(-7.89, 1.521, -11.53), court(-7.92, 1.92, -11.54), .028, brass, false, 'metal');
  // The arm reaches over the front of the desk so the bulb can light the dial and the ledger.
  const shadeOrigin: Point = [-7.50, 1.89, -10.86];
  const tilt = .38;
  const axis = (height: number) => court(shadeOrigin[0] - Math.sin(tilt) * height,
    shadeOrigin[1] + Math.cos(tilt) * height, shadeOrigin[2]);
  art.beam(court(-7.92, 1.92, -11.54), axis(.12), .029, brass, false, 'metal');
  const shade = new THREE.LatheGeometry(
    [[.157, 0], [.16, .014], [.145, .03], [.09, .086], [.046, .103], [.043, .132], [0, .132]].map(([r,
      h]) => new THREE.Vector2(r, h)),
    16,
  );
  art.add(shade, enamel, axis(0), undefined, false, 'metal', [0, 0, tilt]);
  shade.dispose();
  art.cyl(axis(.004), .152, .012, '#ffe9bf', false, 'glow', [0, 0, tilt]);
  const lamp = new THREE.PointLight('#ffd9a2', 1.7, 2.4, 2);
  lamp.name = 'ResidenceRadioDeskLamp';
  lamp.position.fromArray(axis(-.036));
  art.root.add(lamp);
  art.beam(court(-7.48, 1.466, -11.36), court(-7.4, 1.466, -11.11), .017, '#a17b47');
  art.box(court(-6.84, 1.457, -11.22), [.7, .014, .45], '#59645b');
  return lamp;
}

export function createValleyPrologueScene(residence: SettlementPlacement,
  ground: (x: number,
    z: number) => number | null) {
  const [ox, oy, oz] = residence.position;
  const court = (x: number, y: number, z: number): Point => [ox + x, oy + y, oz + z];
  const floor = (x: number, z: number): Point => [x, ground(x, z) ?? 10, z];
  const [bx, by, bz] = floor(-47, 244);
  const bay = (x: number, y: number, z: number): Point => [bx + x, by + y, bz + z];
  const radio = floor(-63, 234);
  const repair = floor(-68, 247);
  const workerInside = bay(0, .04, -.95);
  const workerSafe = bay(0, .04, 4.1);
  const cartStart = court(7.3, .025, 3.8);
  const cartEnd = court(7.3, .025, 8.9);
  const art = new SiteArt();
  const slate = '#394d59', cream = '#ccd1c6', amber = '#eca64d', steel = '#75848a', dark = '#253540';
  const wood = '#7c6551';
  const roomRadio = (x: number, y: number, z: number) => court(-6.84 + x, 1.61 + y, -11.22 + z);
  art.box(court(-7.25, .29, -9.85), [2.65, .58, 3.5], wood, true);
  for (let i = 0; i < 3; i++) {
    const height = .17 * (3 - i);
    art.box(court(-7.25, height / 2, -7.88 + .44 * i), [2.62, height, .46], wood, true);
  }
  art.box(court(-7.25, .97, -11.3), [1.7, .78, .62], wood, true);
  art.box(court(-7.25, 1.39, -11.3), [1.82, .12, .73], cream);
  const deskLamp = dressRadioDesk(art, court);
  art.paper(ox - 7.75, oy + 1.458, oz - 11.25, .43, .32);
  const oldRadio = buildOldRoomRadio();
  oldRadio.root.position.fromArray(roomRadio(0, 0, 0));
  art.root.add(oldRadio.root);
  const [mx, my, mz] = repair;
  art.box([mx, my + .46, mz - .77], [1.22, .91, .49], wood);
  art.box([mx, my + .94, mz - .77], [1.44, .14, .69], slate);
  art.box([mx, my + 1.1, mz - .73], [.55, .26, .32], amber);
  // A paired pennant is readable over the bench clutter from either direction on the valley road.
  art.beam([mx - .88, my, mz - .88], [mx - .88, my + 4.9, mz - .88], .09, steel);
  for (const h of [4.65, 4.03]) {
    art.beam([mx - .88, my + h, mz - .88], [mx - .48, my + h, mz - 2.01], .045, dark);
    art.box([mx - .68, my + h - .18, mz - 1.445], [1.17, .34, .045], '#f4eddb', false, 'body', [0, 1.23, 0]);
  }

  for (const dx of [-.46, .46]) {
    art.box(court(7.3 + dx, .043, 6.6), [.065, .065, 7.15], steel, false, 'metal');
    art.box(court(7.3 + dx, .13, 10.15), [.18, .22, .18], slate);
  }
  art.box(court(7.3, .068, 9.45), [1.3, .11, .3], amber);
  art.box(court(7.3, .32, 9.45), [1.3, .38, .15], amber, false, 'resolved');
  art.box(court(8.25, .51, 9.45), [.18, 1, .24], slate, true);
  art.box(court(8.25, 1.05, 9.45), [.32, .14, .28], amber);

  const [rx, ry, rz] = radio;
  art.box([rx, ry + .51, rz - .65], [1.1, 1.02, .58], slate, true);
  art.box([rx, ry + 1.08, rz - .65], [1.22, .18, .65], cream);
  art.box([rx - .19, ry + 1.22, rz - .65], [.54, .14, .34], dark);
  art.box([rx - .19, ry + 1.296, rz - .66], [.41, .018, .16], amber);
  art.beam([rx + .42, ry + 1.1, rz - .85], [rx + .48, ry + 2.1, rz - .87], .04, steel);

  // The grated front lets the player see the worker and platform. The solid
  // return walls hide the bypass pin until the player comes around the east side.
  for (const x of [-3, 3]) {
    art.box(bay(x, 1.25, -.85), [.22, 2.5, 6.1], slate, true);
    art.box(bay(x, 2.58, -.85), [.34, .16, 6.2], cream);
  }
  art.box(bay(0, 1.25, -3.9), [6.2, 2.5, .22], slate, true);
  // The outside of the bay is what you see first when you round the workshop: ribbed, panelled plate with
  // a kick plinth, a hand rail and a service hatch instead of three blank slabs. Nothing here is solid, and
  // nothing is striped amber: the shear pin stays the only yellow-and-black thing on the east side.
  const plate = '#86a3af', plateLow = '#5b7682';
  art.box(bay(0, 2.58, -3.9), [6.54, .16, .34], cream);
  art.box(bay(0, .14, -4.04), [6.4, .28, .1], dark);
  art.box(bay(0, 1.3, -4.06), [6.2, .07, .06], steel, false, 'metal');
  for (let i = 0; i < 6; i++) {
    const x = -3 + i * 1.2;
    art.box(bay(x, 1.38, -4.045), [.1, 2.2, .09], steel, false, 'metal');
    if (i === 5) break;
    art.box(bay(x + .6, 1.86, -4.02), [1, .86, .03], plate);
    if (i !== 3) art.box(bay(x + .6, .8, -4.02), [1, .8, .03], plateLow);
  }
  art.box(bay(1.2, .86, -4.03), [.96, 1.12, .05], plate);
  art.box(bay(1.2, 1.45, -4.04), [1.04, .06, .07], cream);
  art.box(bay(1.52, .9, -4.07), [.06, .2, .04], steel, false, 'metal');
  art.box(bay(-1.8, 1.9, -4.045), [.72, .3, .03], cream);
  for (const [dy,
    w] of [[.06, .5], [-.05, .34]] as const) art.box(bay(-1.8 - (.5 - w) / 2, 1.9 + dy, -4.065), [w, .045, .012], dark);
  for (const side of [-1, 1]) {
    art.box(bay(side * 3.14, .14, -.85), [.1, .28, 6.2], dark);
    art.box(bay(side * 3.16, 1.3, -.85), [.06, .07, 6.1], steel, false, 'metal');
    const ribs = [-3.75, -2.6, -.55, .5, 1.55];
    for (const z of ribs) art.box(bay(side * 3.145, 1.38, z), [.09, 2.2, .1], steel, false, 'metal');
    for (let i = 0; i < ribs.length - 1; i++) {
      const z = (ribs[i] + ribs[i + 1]) / 2, span = ribs[i + 1] - ribs[i] - .2;
      art.box(bay(side * 3.12, 1.86, z), [.03, .86, span], plate);
      if (!(side === 1 &&
        i === 1)) art.box(bay(side * 3.12, .8, z), [.03, .8, span], plateLow); // the pin housing keeps its own panel
    }
  }
  for (const side of [-1, 1]) {
    for (const x of [1.17, 1.57, 1.97, 2.37, 2.77]) art.box(bay(x * side, 1.18, 2.2), [.075, 2.36, .12], steel, true);
    art.box(bay(side * 1.98, .48, 2.2), [2.08, .96, .14], slate, true);
    art.box(bay(side * 1.98, 2.39, 2.2), [2.14, .11, .18], cream);
  }
  art.box(bay(0, 2.42, 2.2), [1.94, .18, .2], slate);
  art.box(bay(-1.72, .57, 2.55), [.57, 1.14, .34], slate, true);
  art.box(bay(-1.72, 1.16, 2.58), [.34, .1, .2], '#d17552');
  art.box(bay(1.73, .57, 2.55), [.48, 1.14, .36], slate, true);
  art.box(bay(1.73, 1.16, 2.55), [.32, .1, .23], amber);
  art.box(bay(3.12, 1.25, -1.65), [.15, .91, .84], dark);
  for (const z of [-1.93, -1.37]) art.box(bay(3.22, 1.25, z), [.12, .8, .09], amber);
  art.box(bay(2.64, .56, 4.4), [1.6, 1.12, .63], slate, true);
  art.box(bay(2.64, 1.13, 4.4), [1.73, .09, .78], cream);
  art.paper(bx + 2.62, by + 1.18, bz + 4.4, .62, .4);
  art.box(bay(0, .035, 3.77), [1.72, .05, .15], amber);
  art.box(bay(0, .04, 2.21), [1.82, .065, .18], cream, false, 'choiceA');
  art.box(bay(0, 2.57, 2.31), [.44, .12, .14], '#ca6852', false, 'briefed');
  art.box(bay(0, 2.57, 2.31), [.44, .12, .14], '#7ab991', false, 'choiceA');
  art.finish('alpha');
  art.root.name = 'ValleyPrologue';

  const cartArt = new SiteArt();
  cartArt.box([0, .36, 0], [1.15, .18, 1.45], slate);
  cartArt.box([-.18, .55, -.12], [.53, .21, .58], amber);
  cartArt.box([.22, .52, .34], [.4, .15, .49], steel);
  cartArt.beam([-.5, .35, -.66], [-.5, .93, -.83], .06, steel);
  cartArt.beam([.5, .35, -.66], [.5, .93, -.83], .06, steel);
  cartArt.beam([-.5, .93, -.83], [.5, .93, -.83], .06, dark);
  for (const dx of [-.5, .5]) for (const dz of [-.5, .5]) {
    cartArt.cyl([dx, .17, dz], .16, .12, dark, false, 'body', [0, 0, Math.PI / 2]);
  }
  cartArt.finish('alpha');
  const cart = cartArt.root;
  cart.name = 'PrologueToolCart';
  art.root.add(cart);

  const material = new THREE.MeshStandardMaterial({ color: slate, roughness: .75 });
  const pinMaterial = new THREE.MeshStandardMaterial({ color: amber, emissive: amber, emissiveIntensity: .28 });
  const platform = new THREE.Mesh(new THREE.BoxGeometry(4.75, .25, 1.4), material);
  platform.name = 'PrologueServicePlatform';
  platform.position.fromArray(bay(0, 1.2, -2.8));
  const gate = new THREE.Group();
  gate.name = 'PrologueEscapeGate';
  gate.position.fromArray(bay(0, 0, 2.2));
  const barGeometry = new THREE.BoxGeometry(.08, 2.35, .12);
  for (const x of [-.86, -.57, -.29, 0, .29, .57, .86]) {
    const bar = new THREE.Mesh(barGeometry, material);
    bar.position.set(x, 1.175, 0);
    gate.add(bar);
  }
  const rail = new THREE.Mesh(new THREE.BoxGeometry(1.82, .12, .16), material);
  rail.position.y = 1.43;
  gate.add(rail);
  const pin = new THREE.Mesh(new THREE.BoxGeometry(.26, .52, .27), pinMaterial);
  pin.name = 'TGT_ValleyProloguePin';
  pin.userData.target = P.pin;
  pin.position.fromArray(bay(3.36, 1.25, -1.65));
  art.root.add(platform, gate, pin);

  const solid = mergeParts(art.solids);
  art.solids.forEach(geometry => geometry.dispose());
  const gateSolid = new THREE.BoxGeometry(1.82, 2.36, .16).translate(...bay(0, 1.18, 2.2));
  const gateCollider: Collider = { name: 'VALLEY_PrologueEscapeGate', bvh: new MeshBVH(gateSolid), enabled: true };
  const colliders: Collider[] = [{ name: 'VALLEY_PrologueFixtures', bvh: new MeshBVH(solid), enabled: true }, gateCollider];

  const ERRAND_REACH = 2.25;
  function marker(id: keyof typeof PROLOGUE_LABELS, p: Point, radius = 1.85): Marker {
    return { id, type: 'interact', label: PROLOGUE_LABELS[id][0], p, radius };
  }
  // The everyday errands answer from a comfortable step away (reach is measured from the feet to a panel at
  // chest height, so 1.85 only left about 1.5 m on the ground). The rescue controls keep the tight reach.
  const cartReturn = marker(P.cartReturn, [...cartStart], ERRAND_REACH);
  const markers = [marker(P.room, roomRadio(0, -.11, .67), ERRAND_REACH),
  marker(P.workshop, [mx, my + .91, mz], ERRAND_REACH),
  marker(P.cartStop, court(8.25, 1.08, 9.77), ERRAND_REACH), cartReturn,
  marker(P.radio, [rx, ry + 1.1, rz], ERRAND_REACH), marker(P.survey, bay(0, VALLEY_SURVEY_HEIGHT, 3.5)),
  marker(P.breaker, bay(-1.72, 1.13, 2.89)), marker(P.ratchet, bay(1.73, 1.13, 2.92)),
  marker(P.record, bay(2.64, 1.12, 4.81), 1.95)];
  const targets = [pin];
  const spawn: Marker = { id: 'valley_prologue_spawn', type: 'spawn', label: '归灯镇 · 外勤员房间', p: court(-7.25, .58, -9.18) };
  const courtyardSpawn: Marker = { id: 'valley_prologue_court_spawn', type: 'spawn', label: '归灯镇 · 生活馆', p: court(.4, .05, 5) };
  const radioSpawn: Marker = { id: 'valley_prologue_field_spawn', type: 'spawn', label: '工坊北侧', p: [rx - 2, ry, rz + 1] };
  const npcs: PlacedNpcSocket[] = [
    {
      id: P.apprentice, region: 'alpha', role: ['阿舟', 'Azhou'], position: court(9.9, .025, 5.7), yaw: -1.3,
      appearance: { coat: 0x688e99, trim: 0x334c63 },
      lines: [['屋顶那条信号线是我自己接的。你回来记得试试。', 'I wired the rooftop signal line myself. Try it when you get back.']]
    },
    {
      id: P.worker, region: 'alpha', role: ['顾桥', 'Gu Qiao'], position: workerInside, yaw: 0,
      appearance: { coat: 0xb69352, trim: 0x465360 },
      lines: [['电锁松开以后，先撑住平台。我能自己走。', 'Once the lock releases, brace the platform. I can walk out.']]
    },
  ];

  // 07 escorts the injured worker alongside the fence while the other route
  // stays playable. The jointed cast shares the game's resident walk rig.
  const firstActor = 'prologue_first_worker', officerActor = 'prologue_patrol_07';
  const firstPath = [floor(bx - 4.05, bz - 1.4), floor(bx - 4.85, bz + 1.45), floor(bx - 4.3, bz + 5.28)];
  const cast = createSettlementNpcs([
    {
      id: officerActor, region: 'alpha', role: ['巡护官 07', 'Patrol Officer 07'], position: firstPath[0], yaw: .15,
      appearance: { coat: 0x3b5260, trim: 0x75858b, accent: 0xec9b51 }, lines: []
    },
    {
      id: firstActor,
      region: 'alpha',
      role: ['检修工陈芮', 'Service worker Chen Rui'],
      position: [firstPath[0][0] + .64, firstPath[0][1], firstPath[0][2]],
      yaw: .18,
      appearance: { coat: 0xaa7547, trim: 0x493a35, accent: 0xe6bc63 }, lines: []
    },
  ]);
  art.root.add(cast.group);
  const officer = cast.group.getObjectByName('Resident_' + officerActor)!;
  const firstWorker = cast.group.getObjectByName('Resident_' + firstActor)!;
  const officerGait = residentWalkRig(officer), workerGait = residentWalkRig(firstWorker);
  const supportArm = officer.getObjectByName('ResidentArmRight')!;
  const workerTorso = firstWorker.getObjectByName('ResidentTorso')!;
  const visorMaterial = new THREE.MeshStandardMaterial({ color: '#38434d', metalness: .65, roughness: .42 });
  const visorGlow = new THREE.MeshStandardMaterial({ color: '#f2af5b', emissive: '#f39542', emissiveIntensity: .8 });
  const visor = new THREE.Mesh(new THREE.BoxGeometry(.28, .112, .12), visorMaterial);
  visor.position.set(0, .022, .105);
  const slit = new THREE.Mesh(new THREE.BoxGeometry(.215, .02, .01), visorGlow);
  slit.position.z = .066;
  visor.add(slit);
  officer.getObjectByName('ResidentHead')!.add(visor);
  const firstA = new THREE.Vector3(...firstPath[0]),
    firstB = new THREE.Vector3(...firstPath[1]),
    firstC = new THREE.Vector3(...firstPath[2]);
  const firstPoint = new THREE.Vector3(), firstAhead = new THREE.Vector3();
  let firstEscape = 0, firstObserved = false;

  let stage: ValleyPrologueStage = 'room';
  let cartTravel = 0, platformDrop = 0, escape = 0;
  let cartStopped = false, workerMoved = false;
  function placeCart() {
    cart.position.set(cartStart[0], cartStart[1], THREE.MathUtils.lerp(cartStart[2], cartEnd[2], cartTravel));
    cartReturn.p[0] = cart.position.x - .88;
    cartReturn.p[1] = cart.position.y + .58;
    cartReturn.p[2] = cart.position.z;
  }
  function apply(next: ValleyPrologueStage, done: ReadonlySet<string>, initial = false) {
    const previous = stage;
    stage = next;
    firstObserved = done.has(P.survey);
    if (done.has(P.firstSafe) || done.has(P.record)) firstEscape = 1;
    if (!firstObserved) firstEscape = 0;
    cast.group.visible = firstObserved && next !== 'legacy';
    if (next === 'room' || next === 'briefing') { cartTravel = 0; platformDrop = 0; escape = 0; }
    if (initial && next === 'cart') cartTravel = 1;
    cartStopped = done.has(P.cartStop);
    if (next !== 'cart') cartTravel = cartStopped ? .94 : 0;
    if (initial && (next === 'secure' || next === 'record' || next === 'complete')) platformDrop = 1;
    if (next === 'record' && previous === 'secure') platformDrop = 1;
    if (initial && (next === 'record' || next === 'complete')) escape = 1;
    pin.visible = next === 'release';
    gateCollider.enabled = next !== 'record' && next !== 'complete' && next !== 'legacy';
    gate.visible = gateCollider.enabled;
    art.layers.get('resolved')!.visible = cartStopped;
    art.layers.get('briefed')!.visible = next === 'release' || next === 'secure';
    art.layers.get('choiceA')!.visible = next === 'record' || next === 'complete';
    oldRadio.root.visible = next === 'room';
    placeCart();
    platform.rotation.z = platformDrop * -.16;
    art.root.updateMatrixWorld(true);
  }
  const activeMarkers: Partial<Record<ValleyPrologueStage, readonly string[]>> = {
    room: [P.room], workshop: [P.workshop], cart: [P.cartStop, P.cartReturn], radio: [P.radio], survey: [P.survey],
    release: [P.breaker], secure: [P.ratchet], record: [P.record],
  };
  const markerIds = new Set<string>(markers.map(marker => marker.id));
  function update(dt: number,
    poseWorker: (id: string,
      position: Point,
      yaw: number) => boolean,
    player: THREE.Vector3) {
    deskLamp.visible = player.distanceToSquared(deskLamp.position) < 18 * 18;
    const wasClear = firstEscape >= 1;
    if (firstObserved && Math.hypot(player.x - bx, player.z - bz) < 24 && Math.abs(player.y - by) < 5)
      firstEscape = Math.min(1, firstEscape + dt / 3.2);
    if (cast.group.visible) {
      const t = firstEscape < .45 ? firstEscape / .45 : (firstEscape - .45) / .55;
      const a = firstEscape < .45 ? firstA : firstB, b = firstEscape < .45 ? firstB : firstC;
      firstPoint.copy(a).lerp(b, t);
      const yaw = Math.atan2(b.x - a.x, b.z - a.z);
      const moving = firstEscape > 0 && firstEscape < 1;
      cast.update(dt, player);
      officer.position.x = firstPoint.x; officer.position.z = firstPoint.z;
      firstAhead.set(firstPoint.x + .64, firstPoint.y, firstPoint.z + .23);
      firstWorker.position.x = firstAhead.x; firstWorker.position.z = firstAhead.z;
      officer.rotation.y = moving ? yaw : .29;
      firstWorker.rotation.y = moving ? yaw : .14;
      officer.visible = firstWorker.visible = Math.hypot(player.x - bx, player.z - bz) < 56 &&
        Math.abs(player.y - by) < 30;
      officerGait.update(firstEscape * 24, moving, firstPoint.y - firstA.y);
      workerGait.update(firstEscape * 24 - .35, moving, firstPoint.y - firstA.y);
      supportArm.rotation.z = moving ? .72 : .15;
      workerTorso.rotation.z = moving ? -.14 : 0;
    }
    if ((stage === 'room' ||
      stage === 'briefing') &&
      workerMoved) {
      poseWorker(P.worker, workerInside, 0);
      workerMoved = false;
    }
    if (stage === 'cart' && cartTravel < 1) { cartTravel = Math.min(1, cartTravel + dt / 4.5); placeCart(); }
    if (stage === 'secure' &&
      platformDrop < 1) {
      platformDrop = Math.min(1, platformDrop + dt / 2);
      platform.rotation.z = platformDrop * -.16;
    }
    if ((stage === 'record' || stage === 'complete') && (!workerMoved || escape < 1)) {
      escape = Math.min(1, escape + dt / 2.8);
      const position: Point = [workerInside[0], workerInside[1], THREE.MathUtils.lerp(workerInside[2], workerSafe[2], escape)];
      poseWorker(P.worker, position, 0);
      workerMoved = true;
    }
    return !wasClear && firstEscape >= 1;
  }
  return {
    root: art.root, colliders, markers, targets, npcs, spawn, courtyardSpawn, radioSpawn, apply, update,
    workerClear: () => escape >= 1 && firstEscape >= 1,
    ownsMarker: (id: string) => markerIds.has(id),
    markerActive: (id: string) => activeMarkers[stage]?.includes(id) ?? false,
    dispose() {
      deskLamp.dispose();
      cast.dispose(); visorMaterial.dispose(); visorGlow.dispose();
      const geometries = new Set<THREE.BufferGeometry>([solid, gateSolid]);
      art.root.traverse(node => { if (node instanceof THREE.Mesh) geometries.add(node.geometry); });
      geometries.forEach(geometry => geometry.dispose());
      [...Object.values(art.materials),
      ...Object.values(cartArt.materials),
      ...Object.values(oldRadio.materials),
        material,
        pinMaterial].forEach(value => value.dispose());
      colliders.forEach(collider => { collider.enabled = false; });
      art.root.removeFromParent();
    },
  };
}
