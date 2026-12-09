/**
 * Qin Empire: one complete Mount Li with the palace on its southern spur and a
 * buried city that grows out of the mountain's interior. Shared by the
 * generator (terrain/architecture), the runtime army-order mechanism and tests.
 * All coordinates are region-local; the frame rotates 180° at [-720, -720].
 */
export type QinPoint = readonly [number, number, number];
export const QIN_OFFSET = [-720, -720] as const;
/** Qin is turned half a circle: authored (x,z) sits at QIN_OFFSET + (-x,-z). */
export const QIN_FRAME = { offset: QIN_OFFSET, rotated: true } as const;
/** Qin authored (x,z) → world, and back (a half turn is its own inverse). */
export const qinToWorld = (x: number, z: number): [number, number] => [QIN_OFFSET[0] - x, QIN_OFFSET[1] - z];
export const worldToQin = (x: number, z: number): [number, number] => [QIN_OFFSET[0] - x, QIN_OFFSET[1] - z];

/** Crest polylines [x, crestHeight, z]. Heights fall away as broad Gaussian flanks. */
export const QIN_RIDGES: readonly { id: string; points: QinPoint[] }[] = [
  // 骊山主脊: north-west spur, the col where the palace spur branches, the summit and the eastern ridge.
  {
    id: 'lishan',
    points: [[-225, 30, -15],
    [-155, 50, -74],
    [-85, 73, -118],
    [-15, 96, -140],
    [60, 113, -120],
    [130, 150, -104],
    [190, 124, -72],
    [250, 84, -44],
    [300, 48, -24]]
  },
  // 宫城支脊: from the col down past the watch tower and palace to the pass.
  {
    id: 'palace-spur',
    points: [[60, 113, -120],
    [84, 105, -96],
    [98, 95, -72],
    [100, 88, -50],
    [90, 84, -32],
    [30, 74, 8],
    [-25, 58, 44],
    [-74, 52, 56]]
  },
  // 宫后山屏: the mountain closes behind the palace terrace like a screen.
  { id: 'palace-backdrop', points: [[60, 113, -120], [35, 100, -82], [0, 84, -56], [-42, 62, -36]] },
  // 宫前台地: the broad southern shoulder carrying the outer court.
  { id: 'palace-shoulder', points: [[-5, 60, 74], [55, 67, 68], [118, 62, 60]] },
  // 南岭: low southern hills framing the post-road valley.
  {
    id: 'south-hills',
    points: [[-170, 36, 205], [-112, 46, 128], [-74, 52, 106], [-40, 46, 150], [30, 40, 176], [95, 34, 170]]
  },
];

/** 骊水: a mountain stream from the pass, through the town, along the post road. */
export const QIN_STREAM: readonly QinPoint[] = [[-28, 29, 74],
[-70, 25.5, 64],
[-110, 23, 64],
[-152, 21, 74],
[-188, 20, 78],
[-232, 19, 92],
[-282, 18, 128],
[-322, 17.2, 162]];

export const QIN_LEVELS = { town: 22, pass: 27, court: 58, terrace: 70, pavilion: 82, foundry: 46, army: 28, royal: 10 } as const;

/** Flattened surface pads [x, y, z, radius] (radius = fully flat core). */
export const QIN_PADS: readonly (readonly [number, number, number, number])[] = [
  [-185, 22, 100, 46],   // 集镇主街与小巷
  [-222, 24, 58, 14],    // 窑场
  [-128, 22.6, 124, 12], // 铸造棚
  [-212, 22, 138, 12],   // 简牍库
  [-128, 28, -42, 18],   // 石料场
];

/** Rammed-earth palace platforms: [x0, x1, z0, z1, topY]. */
export const QIN_PALACE = {
  court: [8, 72, 44, 90, 58] as const,
  terrace: [2, 104, -42, 16, 70] as const,
  pavilion: [80, 100, -42, -22, 82] as const,
  hall: [22, 58, -12, 6] as const,
  gate: [40, 58, 86] as const,
};

/**
 * Underground rooms and straight corridors. Corridors are axis-aligned and end on a
 * room wall or at a portal facing the surface; their floors are straight ramps.
 */
export interface QinRoom { id: string; x0: number; x1: number; z0: number; z1: number; floor: number; height: number }
export interface QinCorridor {
  id: string;
  a: QinPoint;
  b: QinPoint;
  width: number;
  height: number;
  portal?: 'a' | 'b'
}
export const QIN_ROOMS: readonly QinRoom[] = [
  { id: 'palace-landing', x0: 35.5, x1: 44.5, z0: -77, z1: -68, floor: 62, height: 7 },
  { id: 'foundry', x0: 100, x1: 160, z0: -130, z1: -62, floor: 46, height: 11 },
  { id: 'army', x0: -60, x1: 30, z0: -160, z1: -100, floor: 28, height: 11 },
  { id: 'quarry-landing', x0: -129.5, x1: -120.5, z0: -119.5, z1: -110.5, floor: 28, height: 7 },
  { id: 'deep-landing', x0: -21.5, x1: -12.5, z0: -194.5, z1: -185.5, floor: 19, height: 7 },
  { id: 'royal', x0: 31, x1: 79, z0: -202, z1: -154, floor: 10, height: 29 },
  // 陪葬坑 opening off the royal city: bronze chariots (east), stone armour (south), bronze waterfowl (north).
  { id: 'chariot-pit', x0: 87, x1: 125, z0: -187, z1: -165, floor: 10, height: 8 },
  { id: 'armour-pit', x0: 36, x1: 74, z0: -146, z1: -128, floor: 10, height: 7 },
  { id: 'waterfowl-pit', x0: 34, x1: 76, z0: -234, z1: -210, floor: 10, height: 8 },
  { id: 'quiet-room', x0: -95, x1: -77, z0: -174, z1: -150, floor: 28, height: 5.5 },
  { id: 'west-service-turn', x0: -129.5, x1: -120.5, z0: -168.5, z1: -159.5, floor: 28, height: 5.5 },
  { id: 'north-service-turn', x0: -129.5, x1: -120.5, z0: -224.5, z1: -215.5, floor: 28, height: 5.5 },
  // North edge stops at -195.8 so the 2.4 m shell (-193.4) stays clear of the royal-descent ramp (z -193.15..-186.85).
  { id: 'command-landing', x0: 16, x1: 28, z0: -204, z1: -195.8, floor: 10, height: 6 },
  { id: 'command-hall', x0: -10, x1: 22, z0: -244, z1: -208, floor: 10, height: 13 },
];
export const QIN_CORRIDORS: readonly QinCorridor[] = [
  // 斜道: palace rear court into the mountain, then down to the foundry.
  { id: 'palace-incline', a: [40, 70, -42], b: [40, 62, -68], width: 7, height: 6, portal: 'a' },
  { id: 'foundry-gallery', a: [44.5, 62, -72.5], b: [100, 46, -72.5], width: 7, height: 6 },
  // 运俑轨道: rail incline from the foundry down to the terracotta garrison.
  { id: 'rail-incline', a: [100, 46, -115], b: [30, 28, -115], width: 8, height: 7 },
  // 检修道: low maintenance tunnel from the town quarry.
  { id: 'maintenance-south', a: [-125, 28, -56], b: [-125, 28, -110.5], width: 6, height: 5.5, portal: 'a' },
  { id: 'maintenance-east', a: [-120.5, 28, -115], b: [-60, 28, -115], width: 6, height: 5.5 },
  // 斜井: from the garrison's middle file down to the buried royal city.
  { id: 'deep-shaft', a: [-17, 28, -160], b: [-17, 19, -185.5], width: 6, height: 6 },
  { id: 'royal-gallery', a: [-12.5, 19, -190], b: [31, 10, -190], width: 6, height: 6 },
  { id: 'chariot-door', a: [79, 10, -176], b: [87, 10, -176], width: 6, height: 6 },
  { id: 'armour-door', a: [55, 10, -154], b: [55, 10, -146], width: 6, height: 6 },
  { id: 'waterfowl-door', a: [55, 10, -202], b: [55, 10, -210], width: 6, height: 6 },
  // Human-scale rest room bypasses the west rank and reconnects to the quarry.
  { id: 'quiet-east', a: [-77, 28, -156], b: [-60, 28, -156], width: 3.2, height: 4 },
  { id: 'quiet-west', a: [-120.5, 28, -164], b: [-95, 28, -164], width: 3.2, height: 4 },
  { id: 'west-service', a: [-125, 28, -159.5], b: [-125, 28, -119.5], width: 3.6, height: 4.5 },
  { id: 'command-entry', a: [28, 10, -198], b: [31, 10, -198], width: 4.2, height: 5 },
  { id: 'command-stair', a: [19, 10, -204], b: [19, 10, -208], width: 4.2, height: 5 },
  // A return circuit opened from the command hall, without a teleport or a
  // wall-crossing corridor. Each bend has its own explicitly connected room.
  { id: 'command-return', a: [-120.5, 28, -220], b: [-10, 10, -220], width: 4.2, height: 5 },
  { id: 'north-service', a: [-125, 28, -215.5], b: [-125, 28, -168.5], width: 3.6, height: 4.5 },
];

/**
 * 骊山陵园 on the plain north of the mountain, over the buried city: a three-tier rammed
 * mound inside a walled inner city and outer city, gate towers on every side (三出阙 on
 * the east, the ceremonial axis), the sleeping hall north-west of the mound and rows of
 * companion tombs. Platform tops are absolute heights so discovery sites stay exact.
 */
export const QIN_MAUSOLEUM = {
  // 覆斗形: each tier batters in by .55 m per metre of rise; ledges step in 2 m to the next tier.
  mound: { x: 55, z: -266, tiers: [[30, 12], [21.4, 10], [13.9, 9]] as const }, // [half-width at the foot, rise]
  inner: [-12, 122, -326, -214] as const,
  outer: [-44, 154, -344, -200] as const,
  gateGap: 9,
  sleepingHall: { x: 12, z: -309, w: 30, d: 18, top: 36 },
  sideHalls: [{ x: 66, z: -310, w: 20, d: 12, top: 35 }, { x: 98, z: -310, w: 16, d: 12, top: 35 }],
  companions: { z: -335, x0: -30, x1: 140, count: 9 },
  spiritWay: { z: -270, x0: 154, x1: 236 },
};

/**
 * 军令机关: two rows of turntable ranks across the garrison hall. A rank lying along
 * the hall's depth seals its row; turned crosswise it leaves 10 m aisles. Phase A
 * (守陵阵) seals the east row; phase B (让道阵) opens it and the deep-shaft gate but
 * seals the west row behind the player. Any zone has a lever, so no state traps.
 */
export const QIN_ARMY = {
  flag: 'qin_army_order_b',
  rows: [
    { id: 'g1', x: 0, openIn: 'b' as const },
    { id: 'g2', x: -35, openIn: 'a' as const },
  ],
  shaftGate: { x: -17, z: -159, width: 7, height: 6, openIn: 'b' as const },
  rankCenters: [-152.5, -137.5, -122.5, -107.5],
  rankLength: 15.6, rankWidth: 5,
  levers: [
    { id: 'qin_order_east', p: [16, 28, -152] as QinPoint, zone: 'east' as const },
    { id: 'qin_order_middle', p: [-17, 28, -104] as QinPoint, zone: 'middle' as const },
    { id: 'qin_order_west', p: [-50, 28, -152] as QinPoint, zone: 'west' as const },
  ],
};

/**
 * 升降机关: a lift shaft from a headframe beside the ridge path straight down into the
 * garrison's central avenue (the skylight), so the middle file can be entered from above.
 */
export const QIN_LIFT = {
  x: -17, z: -130, half: 2.5, bottom: 28, top: 95.2,
  deck: [-21, -13, -136.5, -125.6] as const,
  markers: { top: 'qin_lift_top', bottom: 'qin_lift_bottom' },
  speed: 4,
};

export function qinDistanceToPolyline(x: number, z: number, line: readonly QinPoint[]): { d: number; y: number } {
  let best = { d: Infinity, y: line[0][1] };
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], dx = b[0] - a[0], dz = b[2] - a[2];
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / (dx * dx + dz * dz || 1)));
    const d = Math.hypot(x - a[0] - dx * t, z - a[2] - dz * t);
    if (d < best.d) best = { d, y: a[1] + (b[1] - a[1]) * t };
  }
  return best;
}
