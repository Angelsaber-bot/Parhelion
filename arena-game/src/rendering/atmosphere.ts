// Per-map lighting moods. A map picks one with map.json `presentation.preset`; maps without it
// (ASTER) keep the original midday look. Colours are sRGB hex; the sky shader takes linear-ish
// colours directly, as the original constants did.

export interface Atmosphere {
  background: number;
  fog: [number, number, number]; // colour, near, far
  exposure: number;
  hemi: [number, number, number]; // sky, ground, intensity
  sun: { color: number; intensity: number; pos: [number, number, number] };
  sky: {
    horizon: number;
    mid: number;
    top: number;
    sun: number;
    cloudLit: number;
    cloudShade: number;
    night: number;
    aurora?: number
  };
  particles: 'none' | 'petals' | 'motes' | 'embers' | 'snow';
  bloom: number; // UnrealBloom strength (0 = off)
  bloomThreshold: number; // linear luminance that starts to glow; daylight must stay above lit sand/plaster
  /** scene.environmentIntensity for PBR maps (default 1). Three ignores a material's own
   * envMapIntensity when lighting comes from scene.environment, so this is the real knob:
   * the room environment's diffuse fill otherwise washes out every sun shadow. */
  environment?: number;
}

export const ATMOSPHERES: Record<string, Atmosphere> = {
  homecoming: {
    background: 0xb4c5c8, fog: [0xb8c9c8, 75, 210], exposure: 1.0,
    hemi: [0xc6dde5, 0x665745, 1.2], environment: .42,
    sun: { color: 0xffd4a0, intensity: 2.8, pos: [-28, 32, 20] },
    sky: {
      horizon: 0xf1ddbc,
      mid: 0x9dbecb,
      top: 0x486b8a,
      sun: 0xffe8bd,
      cloudLit: 0xf4dfc3,
      cloudShade: 0x9baab6,
      night: 0
    },
    particles: 'none', bloom: .22, bloomThreshold: 1.5,
  },
  shrine: {
    background: 0xc9a9a7, fog: [0xd1b1a9, 65, 200], exposure: 1.0,
    hemi: [0xc7c5e4, 0x5c4b4c, 1.25], environment: .42,
    sun: { color: 0xffc28c, intensity: 2.9, pos: [-38, 24, 16] },
    sky: {
      horizon: 0xffcf9e,
      mid: 0xd6a0ae,
      top: 0x555f91,
      sun: 0xffe5bc,
      cloudLit: 0xfbdac1,
      cloudShade: 0x9989ad,
      night: .12
    },
    particles: 'petals', bloom: .3, bloomThreshold: 1.4,
  },
  seabreeze: {
    background: 0x9cbbc8, fog: [0xaac8d2, 90, 240], exposure: 1.0, hemi: [0xcbe1e8, 0x69656b, 1.7],
    sun: { color: 0xffe5bd, intensity: 2.7, pos: [-28, 36, 18] },
    sky: {
      horizon: 0xe0ded0,
      mid: 0x82b5ce,
      top: 0x467eaa,
      sun: 0xffedca,
      cloudLit: 0xf8ead6,
      cloudShade: 0xa1b2c7,
      night: 0
    },
    particles: 'none', bloom: 0.18, bloomThreshold: 1.8,
  },
  // FROSTCOURT: low winter sun from the west rakes the palace facade and throws long
  // blue shadows across the snow; amber windows and lamps carry the bloom.
  snowcourt: {
    background: 0xc8c8d8, fog: [0xc6cada, 62, 240], exposure: 0.98, hemi: [0xa4bbe0, 0x56607c, 1.15],
    sun: { color: 0xffd0a0, intensity: 3.1, pos: [-40, 15, 13] },
    sky: {
      horizon: 0xffd6b4,
      mid: 0xb9c2dc,
      top: 0x4f6898,
      sun: 0xfff2da,
      cloudLit: 0xffe7d4,
      cloudShade: 0x98a5c4,
      night: 0.08
    },
    particles: 'snow', bloom: 0.42, bloomThreshold: 1.12, environment: 0.38,
  },
  // CAM LANN: amber evening after the last battle. A low sun gives every ruin and
  // timber frame a long readable shadow; braziers and torches glow under bloom.
  oathfield: {
    background: 0xd9b58e, fog: [0xd6b38f, 58, 195], exposure: 1.0, hemi: [0xb8c7d8, 0x5e4a35, 1.15],
    sun: { color: 0xffb46c, intensity: 3.2, pos: [-40, 30, 22] },
    sky: {
      horizon: 0xffc27e,
      mid: 0xdca383,
      top: 0x3e5f8c,
      sun: 0xfff0c2,
      cloudLit: 0xffcf98,
      cloudShade: 0x8e7c8e,
      night: 0.08
    },
    particles: 'motes', bloom: 0.5, bloomThreshold: 1.15, environment: 0.45,
  },
  // LISHAN: the buried hall under Mount Li. Cold moonlight falls through the open
  // centre of the roof; bronze lamp trees carry the warm bloom along the galleries.
  tomb: {
    background: 0x0c1322, fog: [0x121b2e, 38, 150], exposure: 1.22, hemi: [0x8496cc, 0x3a3028, 1.35],
    sun: { color: 0xc3d2ff, intensity: 2.5, pos: [-12, 44, 9] },
    sky: {
      horizon: 0x25305c,
      mid: 0x141b44,
      top: 0x060a1e,
      sun: 0xe4ecff,
      cloudLit: 0x39437a,
      cloudShade: 0x171b3a,
      night: 1
    },
    particles: 'motes', bloom: 0.8, bloomThreshold: 0.82, environment: 0.5,
  },
  // SUNTEMPLE: white desert noon. Hard sun, short violet shadows under the architraves,
  // gilded capstones and the sun disc pushed just over the bloom threshold.
  sunblaze: {
    background: 0xe9d6ae, fog: [0xecd9b2, 70, 230], exposure: 0.96, hemi: [0xfff0d0, 0x8a6a4a, 1.25],
    sun: { color: 0xfff0d0, intensity: 3.6, pos: [-16, 44, 14] },
    sky: {
      horizon: 0xf7e2b6,
      mid: 0x9fd0ea,
      top: 0x2f79c8,
      sun: 0xfff8de,
      cloudLit: 0xfff6e2,
      cloudShade: 0xd9c9b0,
      night: 0
    },
    particles: 'motes', bloom: 0.4, bloomThreshold: 1.35, environment: 0.4,
  },
  // ORLEANS: a clear river morning. Soft sun from the east over the water, cool
  // shade under the bridge and the jettied houses, mist on the far bank.
  loire: {
    background: 0xcfdbe2, fog: [0xd2dde4, 62, 215], exposure: 1.0, hemi: [0xcfe3f2, 0x6b6558, 1.35],
    sun: { color: 0xffe2bd, intensity: 3.0, pos: [30, 28, 16] },
    sky: {
      horizon: 0xf6e3cf,
      mid: 0x9cc6e0,
      top: 0x3f79b8,
      sun: 0xfff3da,
      cloudLit: 0xfff5ea,
      cloudShade: 0xa9b8cc,
      night: 0
    },
    particles: 'motes', bloom: 0.36, bloomThreshold: 1.3, environment: 0.42,
  },
  day: {
    background: 0xbfdcf2, fog: [0xc4e2f6, 70, 220], exposure: 1.05, hemi: [0xd6ecff, 0x6a7088, 1.8],
    sun: { color: 0xffe7c8, intensity: 3.0, pos: [-22, 35, 18] },
    sky: {
      horizon: 0xf2f5ff,
      mid: 0x7dc4f5,
      top: 0x2b73db,
      sun: 0xfff7d9,
      cloudLit: 0xfffcf7,
      cloudShade: 0xb8c2eb,
      night: 0
    },
    particles: 'none', bloom: 0.35, bloomThreshold: 1.7,
  },
  noon: {
    background: 0xc7e6fb, fog: [0xd2ecfb, 80, 240], exposure: 0.98, hemi: [0xe2f2ff, 0x7c7a8c, 1.7],
    sun: { color: 0xfff0d2, intensity: 3.2, pos: [-14, 42, 22] },
    sky: {
      horizon: 0xf5f8ff,
      mid: 0x8ccdf7,
      top: 0x2f7fe6,
      sun: 0xfff7d9,
      cloudLit: 0xffffff,
      cloudShade: 0xc2cbee,
      night: 0
    },
    particles: 'motes', bloom: 0.35, bloomThreshold: 1.7,
  },
  dusk: {
    background: 0xf2b48c, fog: [0xf0b892, 45, 170], exposure: 1.0, hemi: [0xffc9a8, 0x5b4a6e, 1.5],
    sun: { color: 0xffa26b, intensity: 3.3, pos: [-46, 13, 10] },
    sky: {
      horizon: 0xffc58f,
      mid: 0xf28aa0,
      top: 0x5a4b9e,
      sun: 0xffe0a8,
      cloudLit: 0xffd2b0,
      cloudShade: 0x9c7aa8,
      night: 0.15
    },
    particles: 'petals', bloom: 0.55, bloomThreshold: 1.15,
  },
  aurora: {
    background: 0x1c3456, fog: [0x2c4a6e, 55, 210], exposure: 1.12, hemi: [0x9fc8ff, 0x3a3f66, 1.6],
    sun: { color: 0xbfd6ff, intensity: 2.1, pos: [-30, 18, 26] },
    sky: {
      horizon: 0x5f8fbf,
      mid: 0x1f3f74,
      top: 0x0a1433,
      sun: 0xd8ecff,
      cloudLit: 0x3c5580,
      cloudShade: 0x1c2a4c,
      night: 0.85,
      aurora: 1.8
    },
    particles: 'snow', bloom: 0.75, bloomThreshold: 0.95,
  },
  night: {
    background: 0x0d1430, fog: [0x141c3c, 30, 140], exposure: 1.15, hemi: [0x6e7fd6, 0x1a1530, 1.1],
    sun: { color: 0x9fb2ff, intensity: 1.2, pos: [24, 40, -16] },
    sky: {
      horizon: 0x2b2f6b,
      mid: 0x161d4d,
      top: 0x070b22,
      sun: 0xd8e2ff,
      cloudLit: 0x3c447c,
      cloudShade: 0x191c3c,
      night: 1
    },
    particles: 'embers', bloom: 0.95, bloomThreshold: 0.7,
  },
};

export const atmosphereFor = (preset?: string) => ATMOSPHERES[preset ?? 'day'] ?? ATMOSPHERES.day;
