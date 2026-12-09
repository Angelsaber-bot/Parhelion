import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { Collider, Player } from '../player/player';
import { mergeParts } from '../settlements/merge';
import { EGYPT_OFFSET } from '../map/egyptPlan';
import type { Marker } from '../core/types';
import type { Localized } from '../settlements/types';
import { SiteArt } from '../story/campaignSites';
import { EGYPT_HIGH_CHANNEL, EGYPT_COLUMN_CHANNEL } from '../map/egyptRiverworksPlan';

export const EGYPT_SOLAR_BOAT = {
  lower: 'egypt_solar_boat_lower', temple: 'egypt_solar_boat_temple',
  helm: 'egypt_solar_boat_helm', arrived: 'egypt_solar_boat_arrived',
  survey: 'egypt_upper_water_survey', evidence: 'egypt_upper_water_evidence',
  shield: 'egypt_solar_boat_shield', shieldRaised: 'egypt_solar_boat_shield_raised',
} as const;
export const SOLAR_BOAT_LABELS = new Map<string, Localized>([
  [EGYPT_SOLAR_BOAT.lower, ['高渠栈台 · 呼叫或搭乘太阳舟', 'High-channel landing · Call or board the solar boat']],
  [EGYPT_SOLAR_BOAT.temple, ['神庙后场 · 太阳舟返航', 'Temple working side · Return by solar boat']],
  [EGYPT_SOLAR_BOAT.helm, ['太阳舟 · 操作舵柄', 'Solar boat · Work the tiller']],
  [EGYPT_SOLAR_BOAT.survey, ['检修观景台 · 记录逆流', 'Inspection overlook · Record the reversed flow']],
  [EGYPT_SOLAR_BOAT.shield, ['船匠侧板 · 收放掩体', 'Shipwright’s side panel · Fold or raise cover']],
]);
export type SolarBoatRoute = 'main' | 'columns';
const B = EGYPT_SOLAR_BOAT;
const DECK_Y = .62;
const HELM = new THREE.Vector3(0, DECK_Y + 1, -.92);

type HullPoint = [number, number, number];

/** Longitudinal plank courses turn up together into the two bound papyrus stems. */
function addSolarBarqueHull(art: SiteArt) {
  // z, half beam, sheer, and keel height. The boarding waist is level with the deck.
  const stations = [
    [-2.23, .042, 1.27, .94], [-2.04, .115, .92, .43], [-1.79, .55, .72, .08],
    [-1.47, 1.005, .624, -.13], [-.92, 1.035, .607, -.22], [0, 1.045, .605, -.25],
    [.92, 1.035, .607, -.22], [1.47, 1.005, .624, -.13], [1.78, .60, .74, .05],
    [2.04, .19, 1.00, .41], [2.23, .085, 1.38, .90], [2.18, .045, 1.57, 1.29],
  ];
  const courses = [
    [0, 0], [.58, .26], [.84, .53], [.97, .74], [.995, .80], [1, .94], [.985, 1],
  ];
  const paint = ['#503f38', '#72513a', '#966643', '#d7bd7e', '#376f78', '#b28b4e'];
  const point = (station: number[], course: number[], side: number): HullPoint => [
    side * station[1] * course[0], station[3] + (station[2] - station[3]) * course[1], station[0],
  ];
  function addFaces(vertices: number[], color: string) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    geo.computeVertexNormals();
    art.add(geo, color, [0, 0, 0]);
    geo.dispose();
  }
  for (let row = 0; row < paint.length; row++) {
    const faces: number[] = [];
    for (const side of [-1, 1]) for (let i = 0; i < stations.length - 1; i++) {
      const a = point(stations[i], courses[row], side), b = point(stations[i + 1], courses[row], side);
      const c = point(stations[i], courses[row + 1], side), d = point(stations[i + 1], courses[row + 1], side);
      if (side > 0) faces.push(...a, ...c, ...d, ...a, ...d, ...b);
      else faces.push(...a, ...d, ...c, ...a, ...b, ...d);
    }
    addFaces(faces, paint[row]);
  }
  const cap: number[] = [];
  const rim = courses[courses.length - 1];
  for (let i = 0; i < stations.length - 1; i++) {
    const l = point(stations[i], rim, -1), r = point(stations[i], rim, 1);
    const nextL = point(stations[i + 1], rim, -1), nextR = point(stations[i + 1], rim, 1);
    cap.push(...l, ...nextL, ...r, ...r, ...nextL, ...nextR);
  }
  // Close the cut ends of the bound stems, where the port and starboard planks meet.
  for (const [station, aft] of [[stations[0], true], [stations[stations.length - 1], false]] as const) {
    const center: HullPoint = [0, (station[2] + station[3]) / 2, station[0]];
    for (let row = 0; row < courses.length - 1; row++) for (const side of [-1, 1]) {
      const a = point(station, courses[row], side), b = point(station, courses[row + 1], side);
      if ((side > 0) === aft) cap.push(...center, ...b, ...a);
      else cap.push(...center, ...a, ...b);
    }
    const left = point(station, rim, -1), right = point(station, rim, 1);
    if (aft) cap.push(...center, ...left, ...right);
    else cap.push(...center, ...right, ...left);
  }
  addFaces(cap, '#a07a4e');
}

/** The ordinary player capsule walks the moving deck and can jump to either bank. */
export function createEgyptSolarBoat() {
  const root = new THREE.Group(); root.name = 'EgyptSolarBoatRoute';
  const vessel = new THREE.Group(); vessel.name = 'EgyptSolarBoat'; root.add(vessel);
  const art = new SiteArt(), brass = '#bd9b52', blue = '#487d85', wood = '#98724b';
  addSolarBarqueHull(art);
  art.box([0, DECK_Y - .06, 0], [1.96, .12, 2.9], wood, true);
  for (const x of [-.92, .92]) {
    for (const z of [-1.25, -.48, .48, 1.25]) {
      art.box([x, .93, z], [.08, .62, .08], '#885f3e', true);
      art.cyl([x, 1.19, z], .064, .09, '#cfac68');
    }
    for (const side of [-1, 1]) {
      art.beam([x, 1.22, side * .48], [x, 1.22, side * 1.25], .08, '#88603f', true);
      art.beam([x, 1.06, side * .48], [x, .99, side * .86], .030, '#cab183');
      art.beam([x, .99, side * .86], [x, 1.06, side * 1.25], .030, '#cab183');
    }
  }
  // The bound stern and a gilt solar disk distinguish the boat at either end of the canal.
  for (const [z, height] of [[-2.17, 1.13], [2.19, 1.40]]) {
    for (const dy of [-.06, .02]) art.box([0, height + dy, z], [.22, .042, .13], '#ddc38a');
  }
  art.cyl([0, 1.69, 2.18], .23, .065, '#cf9b55', false, 'metal', [Math.PI / 2, 0, 0]);
  art.cyl([0, 1.69, 2.18], .165, .076, '#a85c39', false, 'body', [Math.PI / 2, 0, 0]);
  art.box([0, .82, -1.2], [.62, .4, .36], '#c8b085', true);
  art.beam([0, .96, -1.28], [.27, 1.09, -.61], .09, brass);
  // A steering oar hangs outboard of the port quarter, clear of the open boarding waist.
  art.beam([-.48, 1.19, -1.08], [-1.05, .32, -1.78], .077, '#69503a');
  const blade = new THREE.LatheGeometry([
    new THREE.Vector2(0, 0), new THREE.Vector2(.055, .05), new THREE.Vector2(.16, .29),
    new THREE.Vector2(.185, .50), new THREE.Vector2(.115, .61), new THREE.Vector2(0, .64),
  ], 8);
  const bladeAxis = new THREE.Vector3(-.30, -.45, -.38).normalize();
  const bladeEuler = new THREE.Euler().setFromQuaternion(new THREE.Quaternion().setFromUnitVectors(THREE.Object3D.DEFAULT_UP, bladeAxis));
  art.add(blade,
    '#ad8250',
    [-.98, .46, -1.67],
    [1, 1, .26],
    false,
    'body',
    [bladeEuler.x, bladeEuler.y, bladeEuler.z]);
  blade.dispose();
  art.beam([-.95, .79, -1.30], [-.78, .79, -1.48], .10, brass);
  art.box([0, .96, 1.29], [1.48, .69, .16], brass, true);
  for (const direction of [-1, 1]) {
    const z = 1.29 + direction * .086;
    art.box([0, 1.00, z], [1.32, .49, .025], blue);
    for (const side of [-1, 1]) {
      art.beam([side * .05, .84, z + direction * .018], [side * .49, .98, z + direction * .018], .044, '#e2ce95');
      art.beam([side * .05, .84, z + direction * .018], [side * .36, 1.14, z + direction * .018], .039, '#cda857');
    }
    art.beam([0, .84, z + direction * .018], [0, 1.16, z + direction * .018], .055, '#e2ce95');
  }
  const geometry = mergeParts(art.solids);
  art.solids.forEach(solid => solid.dispose()); art.solids.length = 0;
  const collider: Collider = { name: 'COL_EgyptSolarBoat', bvh: new MeshBVH(geometry), enabled: true };
  const base = Float32Array.from(geometry.attributes.position.array);
  art.finish('alpha'); vessel.add(art.root);
  const shield = new SiteArt();
  shield.box([0, .62, 0], [.12, 1.24, 1.8], wood, true);
  for (const z of [-.76, .76]) shield.box([-.075, .62, z], [.035, 1.24, .09], brass);
  shield.ring([-.1, .25, -.57], .09, .025, brass, 'metal', [0, Math.PI / 2, 0]);
  const shieldGeometry = mergeParts(shield.solids);
  shield.solids.forEach(solid => solid.dispose()); shield.solids.length = 0;
  const shieldBase = Float32Array.from(shieldGeometry.attributes.position.array);
  const shieldCollider: Collider = { name: 'COL_EgyptSolarBoatShield', bvh: new MeshBVH(shieldGeometry), enabled: false };
  shield.finish('alpha'); shield.root.name = 'EgyptSolarBoatRepairedShield'; shield.root.visible = false;
  shield.root.position.set(1.04, DECK_Y, .15); vessel.add(shield.root);
  let repairedShield = false, raisedShield = false;
  const landmarks = new SiteArt();
  const landingLocal = [[-17, 24.3, 86.5], [-1.8, 36.3, -146]] as const;
  for (const [x, y, z] of landingLocal) {
    const mast = x + 1.7, foot = z + 1.1;
    landmarks.cyl([mast, y + .09, foot], .27, .18, '#ba9664');
    landmarks.cyl([mast, y + 1.11, foot], .13, 1.95, '#a07a50');
    for (const dy of [.30, 1.68, 1.94]) landmarks.cyl([mast, y + dy, foot], .16, .07, blue);
    // An unfurled papyrus capital carries a bent arm and a suspended landing light.
    const capital = new THREE.LatheGeometry([
      new THREE.Vector2(.13, 0), new THREE.Vector2(.17, .16), new THREE.Vector2(.34, .35), new THREE.Vector2(.33, .41),
    ], 10);
    landmarks.add(capital, '#60968a', [mast, y + 1.94, foot]); capital.dispose();
    landmarks.cyl([mast, y + 2.37, foot], .34, .07, brass);
    landmarks.beam([mast, y + 2.43, foot], [mast - .72, y + 2.43, foot], .1, wood);
    landmarks.beam([mast, y + 1.86, foot], [mast - .49, y + 2.43, foot], .07, wood);
    landmarks.beam([mast - .65, y + 2.41, foot], [mast - .65, y + 2.21, foot], .04, brass);
    landmarks.lantern(mast - .65, y + 1.87, foot);
  }
  const frame = new THREE.Matrix4().makeRotationY(Math.PI); frame.setPosition(EGYPT_OFFSET[0], 0, EGYPT_OFFSET[1]);
  landmarks.relocate(frame); landmarks.finish('alpha'); root.add(landmarks.root);
  const routes = {
    main: EGYPT_HIGH_CHANNEL.map(p => new THREE.Vector3(...p).applyMatrix4(frame)),
    columns: EGYPT_COLUMN_CHANNEL.map(p => new THREE.Vector3(...p).applyMatrix4(frame)),
  };
  const landings = landingLocal.map(p => new THREE.Vector3(...p).applyMatrix4(frame));
  const markers: Marker[] = [
    ...landings.map((p,
      i): Marker => {
      const id = i ? B.temple : B.lower;
      return {
        id,
        type: 'interact',
        p: [p.x, p.y + 1.1, p.z],
        radius: 2.8,
        label: SOLAR_BOAT_LABELS.get(id)![0]
      };
    }),
    { id: B.helm, type: 'interact', p: [0, 0, 0], radius: 2.45, label: SOLAR_BOAT_LABELS.get(B.helm)![0] },
    {
      id: B.survey,
      type: 'interact',
      p: new THREE.Vector3(4.1, 37.4, -146).applyMatrix4(frame).toArray(),
      radius: 2.4,
      label: SOLAR_BOAT_LABELS.get(B.survey)![0]
    },
    { id: B.shield, type: 'interact', p: [0, 0, 0], radius: 1.15, label: SOLAR_BOAT_LABELS.get(B.shield)![0] },
  ];
  type Side = 0 | 1;
  type Leg = {
    to: Side;
    route: SolarBoatRoute | null;
    path: THREE.Vector3[];
    section: number;
    distance: number;
    called: boolean;
    atFork: boolean; mooring: boolean; idle: number
  };
  let dock: Side = 0, leg: Leg | null = null;
  let arrival: { point: THREE.Vector3; side: Side; route: SolarBoatRoute } | null = null;
  const seat = new THREE.Vector3(), forward = new THREE.Vector3(), deckFoot = new THREE.Vector3();
  const heading = new THREE.Quaternion(), inverse = new THREE.Quaternion(), scratch = new THREE.Vector3();
  function placeShield() {
    shield.root.visible = repairedShield;
    // Fold against the outside hull, away from the player's feet and the tiller.
    shield.root.rotation.z = raisedShield ? 0 : Math.PI;
    shieldCollider.enabled = repairedShield && raisedShield && root.visible;
    markers[4].p = scratch.set(.45, DECK_Y + .75, .85).applyQuaternion(vessel.quaternion).add(vessel.position).toArray();
    if (!shieldCollider.enabled) return;
    const positions = shieldGeometry.attributes.position;
    for (let i = 0; i < positions.count; i++) {
      scratch.fromArray(shieldBase, i * 3).add(shield.root.position).applyQuaternion(vessel.quaternion).add(vessel.position);
      positions.setXYZ(i, scratch.x, scratch.y, scratch.z);
    }
    positions.needsUpdate = true; shieldCollider.bvh.refit();
  }
  function aboard(player: Pick<Player, 'pos' | 'flying' | 'swimming' | 'gliding'>) {
    if (player.flying || player.swimming || player.gliding) return false;
    scratch.copy(player.pos).sub(vessel.position).applyQuaternion(inverse);
    return Math.abs(scratch.x) <= 1.08 && Math.abs(scratch.z) <= 1.51 && Math.abs(scratch.y - DECK_Y) < .17;
  }
  function place(a: THREE.Vector3, b: THREE.Vector3, t: number, dt: number) {
    vessel.position.copy(a).lerp(b, t); forward.copy(b).sub(a); forward.y = 0;
    heading.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, Math.atan2(forward.x, forward.z));
    if (dt === 0) vessel.quaternion.copy(heading);
    else vessel.quaternion.slerp(heading, 1 - Math.exp(-dt * 5));
    inverse.copy(vessel.quaternion).invert();
    seat.copy(vessel.position); seat.y += DECK_Y;
    markers[2].p = scratch.copy(HELM).applyQuaternion(vessel.quaternion).add(vessel.position).toArray();
    const positions = geometry.attributes.position;
    for (let i = 0; i < positions.count; i++) {
      scratch.fromArray(base, i * 3).applyQuaternion(vessel.quaternion).add(vessel.position);
      positions.setXYZ(i, scratch.x, scratch.y, scratch.z);
    }
    collider.bvh.refit();
    positions.needsUpdate = true;
    placeShield();
  }
  function reset() {
    dock = 0; leg = null; arrival = null;
    place(routes.main[0], routes.main[1], 0, 0);
  }
  function pathFromDock(route: SolarBoatRoute) {
    return dock === 0 ? routes[route].slice() : routes[route].slice().reverse();
  }
  function chooseRoute(route: SolarBoatRoute) {
    if (!leg?.atFork) return false;
    leg.route = route; leg.path = pathFromDock(route); leg.atFork = false; leg.idle = 0;
    return true;
  }
  reset();
  return {
    root, collider, shieldCollider, markers, seat, aboard, reset, chooseRoute,
    showRepairedShield(repaired: boolean,
      raised = false) {
      repairedShield = repaired;
      raisedShield = raised;
      placeShield();
    },
    get sailing() { return !!leg; },
    get moored() { return !!leg?.mooring; },
    get atFork() { return !!leg?.atFork; },
    get dock() { return leg ? null : dock; },
    get arrival() { const result = arrival; arrival = null; return result; },
    board(side: Side): 'busy' | 'called' | 'boarding' {
      if (leg) return 'busy';
      const called = dock !== side;
      const path = pathFromDock('main');
      leg = {
        to: dock === 0 ? 1 : 0, route: called ? 'main' : null, path, section: 0, distance: 0,
        called, atFork: false, mooring: false, idle: 0
      };
      arrival = null;
      place(path[0], path[1], 0, 0);
      return called ? 'called' : 'boarding';
    },
    workHelm() {
      if (!leg || leg.atFork) return false;
      leg.mooring = !leg.mooring;
      return leg.mooring;
    },
    update(dt: number, player: Pick<Player, 'pos' | 'vel' | 'onGround' | 'flying' | 'swimming' | 'gliding'>) {
      root.visible = Math.hypot(player.pos.x - EGYPT_OFFSET[0], player.pos.z - EGYPT_OFFSET[1] - 30) < 440;
      collider.enabled = root.visible;
      shieldCollider.enabled = root.visible && repairedShield && raisedShield;
      if (!leg || dt <= 0) return;
      const carrying = aboard(player) && player.vel.y <= .5;
      if (leg.mooring || leg.atFork) {
        leg.idle = carrying ? 0 : leg.idle + dt;
        // An unattended boat clears the channel. The landing can call it back.
        if (leg.idle < 2) return;
        if (leg.atFork) chooseRoute('main');
        leg.mooring = false; leg.idle = 0;
      }
      if (carrying) deckFoot.copy(player.pos).sub(vessel.position).applyQuaternion(inverse);
      const speed = leg.called ? 7 : !leg.route || dock === 1 ? 4.5 : leg.route === 'main' ? 2.55 : 1.85;
      leg.distance += dt * speed;
      while (leg.section < leg.path.length - 1) {
        const a = leg.path[leg.section], b = leg.path[leg.section + 1], length = a.distanceTo(b);
        if (leg.distance < length) { place(a, b, leg.distance / length, dt); break; }
        leg.distance -= length; leg.section++;
        if (leg.section === 1 && !leg.route) {
          place(a, b, 1, dt);
          leg.distance = 0; leg.atFork = true; break;
        }
        if (leg.section === leg.path.length - 1) {
          place(a, b, 1, 0); dock = leg.to;
          if (carrying && leg.route) arrival = { point: landings[dock].clone(), side: dock, route: leg.route };
          leg = null; break;
        }
      }
      if (carrying) player.pos.copy(deckFoot.applyQuaternion(vessel.quaternion).add(vessel.position));
    },
    dispose() {
      collider.enabled = false; shieldCollider.enabled = false; geometry.dispose(); shieldGeometry.dispose();
      for (const a of [art, landmarks, shield]) {
        for (const mesh of a.layers.values()) mesh.geometry.dispose();
        Object.values(a.materials).forEach(m => m.dispose());
      }
      root.removeFromParent();
    },
  };
}
