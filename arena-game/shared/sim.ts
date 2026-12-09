import { expireUnlimitedStep, unlimitedStepActive } from './characters/unlimitedStep.ts';
import { freshAbility, type AbilityState } from './characters/heroState.ts';
// Shared deterministic player rules: applyInput(map, state, input) -> events.
// Runs identically on the server (authoritative) and on the client (prediction + replay).
// Anything that needs other players (hit resolution, shields in the world) is returned as an
// event and handled by Match on the server.

import {
  HERO_COMBAT,
  abilityAllowsGunplay,
  CHARACTERS,
  CROUCH,
  DASH,
  DT,
  GRENADE,
  UTILITY_CHARGES,
  MELEE_MOVE,
  MOVE,
  WEAPONS,
  loadoutWeapon,
  validateLoadout,
  validateUtility,
  type Loadout,
  type Team,
  type UtilityId
} from './content.ts';
import {
  blockedAt,
  ceilingAt,
  constrainToBounds,
  groundAt,
  recover,
  type ArenaMap,
  type Vec3
} from './physics/map.ts';

export const BTN = { FIRE: 1, JUMP: 2, DASH: 4, SHIELD: 8, RELOAD: 16, CROUCH: 32, THROW: 64 } as const;
export const AIMED_BUTTONS = [BTN.FIRE, BTN.THROW, BTN.SHIELD, BTN.DASH] as const;
export const PRESS_BUTTONS = BTN.FIRE | BTN.THROW | BTN.SHIELD | BTN.DASH | BTN.JUMP | BTN.RELOAD;
type Angles = { yaw: number; pitch: number };
export type PressAim = Partial<Record<number, Angles>>;

export interface Input {
  seq: number;
  mx: number; // strafe -1..1 (+right)
  mz: number; // forward -1..1 (+forward)
  yaw: number;
  pitch: number;
  buttons: number;
  /** Physical up-to-down transitions since the last sample, including a release/repress within a tick. */
  pressed?: number;
  /** Aimed actions can occur at different mouse angles in the same sample. */
  pressAim?: PressAim;
  weapon: number; // selected loadout slot 0..2; never a catalog ID
  view: number; // server tick of the remote frame the client was showing (lag compensation)
}

export function pressedButtons(input: Input, previous: number): number {
  return input.buttons & (~previous | ((input.pressed ?? 0) & PRESS_BUTTONS));
}

export function actionAim(input: Input, bit: number, fallback: Angles = input): Angles {
  return (input.buttons & (input.pressed ?? 0) & bit ? input.pressAim?.[bit] : undefined) ?? fallback;
}

export interface PlayerState {
  id: string;
  team: Team;
  char: number;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  yaw: number; pitch: number;
  hp: number;
  alive: boolean;
  grounded: boolean;
  crouched: boolean; // authoritative stance; remains true while standing would hit a ceiling
  weapon: number; // actual WEAPONS catalog index for rendering and damage
  weaponSlot: number;
  loadout: Loadout;
  meleeWindup: number;
  meleeYaw: number; meleePitch: number;
  ammo: number[];
  reload: number; // ticks left
  fireCd: number;
  dashCd: number; // ticks until the next charge returns
  dashCharges: number;
  dashQueue: (readonly [number, number])[]; // directions captured at each press
  dashT: number;
  dashX: number; dashZ: number;
  shieldCd: number; // compatibility HUD alias of the authoritative ability clock
  lifeId: number;
  abilityTick: number;
  ability: AbilityState;
  lastDamageTick: number;
  slowUntil: number; dashSealedUntil: number;
  /** Edict of stillness: no movement, dash or jump before rootUntil; extra damage taken before exposedUntil;
   *  shown through walls to the other team before revealedUntil. */
  rootUntil: number; exposedUntil: number; revealedUntil: number;
  /** Boarding hook: ticks of forced drag left and its velocity (m/s). */
  pullT: number; pullX: number; pullZ: number;
  utility: UtilityId;
  utilityCd: number; // ticks until the next spent charge returns
  utilityCharges: number;
  utilityLock: number; // ticks before another throw
  prevButtons: number;
  lastSeq: number;
}

export type SimEvent =
  | { type: 'fire'; weapon: number; origin: Vec3; dirs: Vec3[]; view: number; seq: number }
  | { type: 'meleeStart'; weapon: number; yaw: number; pitch: number }
  | { type: 'meleeStrike'; weapon: number; origin: Vec3; dir: Vec3 }
  | { type: 'shield'; x: number; y: number; z: number; yaw: number }
  | { type: 'throw'; seq: number; utility: UtilityId; origin: Vec3; dir: Vec3; carry: [number, number] }
  | { type: 'dash' }
  | { type: 'reload' }
  | { type: 'jump' }
  | { type: 'land' };

const Q = 4096;
export const quant = (v: number) => Math.round(v * Q) / Q;
export const quantAngle = (v: number) => Math.round(v * 10000) / 10000;

export function newPlayer(id: string,
  team: Team,
  char: number,
  choice?: Loadout,
  utilityChoice?: UtilityId): PlayerState {
  const loadout = validateLoadout(choice), utility = validateUtility(utilityChoice);
  return {
    id, team, char,
    x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, yaw: 0, pitch: 0,
    hp: CHARACTERS[char].hp, alive: false, grounded: true, crouched: false,
    weapon: loadoutWeapon(loadout, 0),
    weaponSlot: 0,
    loadout,
    meleeWindup: 0,
    meleeYaw: 0,
    meleePitch: 0,
    ammo: WEAPONS.map((w) => w.mag),
    reload: 0,
    fireCd: 0,
    dashCd: 0, dashCharges: DASH.charges, dashQueue: [], dashT: 0, dashX: 0, dashZ: 0,
    lifeId: 0,
    abilityTick: 0,
    ability: freshAbility(),
    lastDamageTick: -10000,
    slowUntil: 0,
    dashSealedUntil: 0,
    rootUntil: 0,
    exposedUntil: 0,
    revealedUntil: 0,
    pullT: 0,
    pullX: 0,
    pullZ: 0,
    shieldCd: 0,
    utility,
    utilityCd: 0,
    utilityCharges: UTILITY_CHARGES[utility],
    utilityLock: 0,
    prevButtons: 0,
    lastSeq: -1,
  };
}

export function playerHeight(m: ArenaMap, p: Pick<PlayerState, 'crouched'>): number {
  return p.crouched ? Math.min(m.height, CROUCH.height) : m.height;
}
export function playerEye(m: ArenaMap, p: Pick<PlayerState, 'crouched'>): number {
  return p.crouched ? Math.min(m.eye, CROUCH.eye) : m.eye;
}

export function clonePlayer(p: PlayerState): PlayerState {
  return {
    ...p,
    ability: {
      ...p.ability,
      dodgeTarget: p.ability.dodgeTarget ? [...p.ability.dodgeTarget] : undefined,
      target: p.ability.target ? [...p.ability.target] : undefined
    },
    ammo: p.ammo.slice(),
    loadout: [...p.loadout],
    dashQueue: p.dashQueue.slice()
  };
}

/** Forward unit vector for yaw (Three.js camera convention: yaw 0 looks down -Z). */
export function forward(yaw: number): [number, number] {
  return [-Math.sin(yaw), -Math.cos(yaw)];
}

export function aimDir(yaw: number, pitch: number): Vec3 {
  const c = Math.cos(pitch);
  return [-Math.sin(yaw) * c, Math.sin(pitch), -Math.cos(yaw) * c];
}

/** Deterministic per-shot hash in [0,1), so spread is identical on client and server. */
function hash01(a: number, b: number): number {
  let h = (a * 374761393 + b * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const PELLET_RING_JITTER = .15;

function spreadSlope(wi: number, moving: boolean, grounded: boolean) {
  const w = WEAPONS[wi];
  return w.spread + (moving || !grounded ? w.spreadMove : 0);
}

/** Maximum lateral displacement per unit forward distance, including outer pellet jitter. */
export function maxSpreadSlope(wi: number, moving: boolean, grounded: boolean) {
  return spreadSlope(wi, moving, grounded) * (WEAPONS[wi].pellets > 1 ? 1 + PELLET_RING_JITTER : 1);
}

export function spreadDirs(p: PlayerState, seq: number, wi: number, moving: boolean, aim: Angles = p): Vec3[] {
  const w = WEAPONS[wi];
  const cone = spreadSlope(wi, moving, p.grounded);
  const base = aimDir(aim.yaw, aim.pitch);
  // basis perpendicular to the aim direction
  const right: Vec3 = [Math.cos(aim.yaw), 0, -Math.sin(aim.yaw)];
  const up: Vec3 = [
    base[1] * right[2] - base[2] * right[1],
    base[2] * right[0] - base[0] * right[2],
    base[0] * right[1] - base[1] * right[0],
  ];
  const dirs: Vec3[] = [];
  for (let i = 0; i < w.pellets; i++) {
    let ox = 0, oy = 0;
    if (cone > 0) {
      // shotgun: fixed ring pattern with a little jitter; others: uniform disc
      let r: number, a: number;
      if (w.pellets > 1) {
        r = i === 0 ? 0 : cone * (i <= 4 ? 0.5 : 1) * (1 - PELLET_RING_JITTER + 2 * PELLET_RING_JITTER * hash01(seq, i));
        a = (i % 4) * (Math.PI / 2) + (i > 4 ? Math.PI / 4 : 0) + 0.3 * hash01(seq, i + 31);
      } else {
        r = cone * Math.sqrt(hash01(seq, i + 7));
        a = 2 * Math.PI * hash01(seq, i + 13);
      }
      ox = Math.cos(a) * r; oy = Math.sin(a) * r;
    }
    const d: Vec3 = [
      base[0] + right[0] * ox + up[0] * oy,
      base[1] + right[1] * ox + up[1] * oy,
      base[2] + right[2] * ox + up[2] * oy,
    ];
    const l = Math.hypot(d[0], d[1], d[2]);
    dirs.push([d[0] / l, d[1] / l, d[2] / l]);
  }
  return dirs;
}

/** Test both the current capsule and the height of an automatic step beneath a low ceiling. */
export function canSlideTo(m: ArenaMap, p: PlayerState, x: number, z: number): boolean {
  const height = playerHeight(m, p);
  if (blockedAt(m, x, z, p.y, height)) return false;
  if (p.grounded && p.vy <= 0) {
    const ground = groundAt(m, x, z, p.y);
    if (ground > p.y && blockedAt(m, x, z, ground, height)) return false;
  }
  return true;
}

/** Move horizontally by (dx,dz) with axis-separated sliding, stepping onto low ledges and ramps. */
function slide(m: ArenaMap, p: PlayerState, dx: number, dz: number): void {
  const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) / MOVE.substep));
  const sx = dx / n, sz = dz / n;
  for (let i = 0; i < n; i++) {
    if (sx !== 0) {
      const x = Math.max(m.movementBounds.minX, Math.min(m.movementBounds.maxX, p.x + sx));
      if (x !== p.x + sx) p.vx = 0;
      if (canSlideTo(m, p, x, p.z)) { p.x = x; snapToStep(m, p); } else p.vx = 0;
    }
    if (sz !== 0) {
      const z = Math.max(m.movementBounds.minZ, Math.min(m.movementBounds.maxZ, p.z + sz));
      if (z !== p.z + sz) p.vz = 0;
      if (canSlideTo(m, p, p.x, z)) { p.z = z; snapToStep(m, p); } else p.vz = 0;
    }
  }
}

function snapToStep(m: ArenaMap, p: PlayerState): void {
  if (p.vy > 0) return;
  const g = groundAt(m, p.x, p.z, p.y);
  // walk up steps / ramps, and stay glued when walking down a ramp
  if (g > p.y - 0.3 && p.grounded) { p.y = g; p.vy = 0; }
}

/** Positions of living enemies, used only to stop a melee lunge at contact instead of passing through. */
export type Foe = { x: number; y: number; z: number };
function lungeBlocked(p: PlayerState, fx: number, fz: number, foes: readonly Foe[]): boolean {
  const stop = Math.min(1.6, WEAPONS[p.weapon].range * .55);
  return foes.some((f) => {
    const dx = f.x - p.x, dz = f.z - p.z;
    return Math.abs(f.y - p.y) < 2 && Math.hypot(dx, dz) < stop && dx * fx + dz * fz > -.2;
  });
}

export function applyInput(m: ArenaMap,
  p: PlayerState,
  inp: Input,
  foes: readonly Foe[] = [],
  movementSample?: { moving: boolean }): SimEvent[] {
  const events: SimEvent[] = [];
  if (inp.seq <= p.lastSeq) return events;
  p.lastSeq = inp.seq;
  p.yaw = inp.yaw;
  p.pitch = Math.max(-1.45, Math.min(1.45, inp.pitch));
  const pressed = pressedButtons(inp, p.prevButtons);
  p.prevButtons = inp.buttons;

  if (p.fireCd > 0) p.fireCd--;
  expireUnlimitedStep(p, p.abilityTick + 1);
  const unlimited = unlimitedStepActive(p, p.abilityTick + 1);
  if (!unlimited && p.dashCd > 0 && --p.dashCd === 0) {
    p.dashCharges++;
    if (p.dashCharges < DASH.charges) p.dashCd = DASH.cooldown;
  }
  p.abilityTick++;
  p.shieldCd = Math.max(0, p.ability.readyAt - p.abilityTick);
  if (p.utilityLock > 0) p.utilityLock--;
  // One spent charge returns per cooldown, then the next starts recharging.
  const carry = UTILITY_CHARGES[p.utility] ?? GRENADE.charges;
  if (p.utilityCharges < carry &&
    p.utilityCd > 0 &&
    --p.utilityCd === 0 &&
    ++p.utilityCharges < carry) p.utilityCd = GRENADE.cooldown;
  if (!p.alive) { p.meleeWindup = 0; return events; }

  const locked = !abilityAllowsGunplay(p.char) && p.abilityTick < p.ability.lockUntil;
  const guard = p.ability.phase === 'guard' ||
    (p.ability.phase === 'windup' &&
      CHARACTERS[p.char].ability === 'guard');
  const channel = p.ability.phase === 'channel';
  if (locked) inp = {
    ...inp,
    buttons: inp.buttons & ~(BTN.FIRE | BTN.RELOAD | BTN.THROW | (guard ||
      p.ability.phase === 'return' ? BTN.DASH | BTN.JUMP : 0)),
    weapon: p.weaponSlot
  };
  if (p.ability.phase === 'return') inp = { ...inp, mx: 0, mz: 0, buttons: inp.buttons & ~(BTN.DASH | BTN.JUMP) };
  // Rooted or being dragged by a hook: no steering, dash or jump (shooting stays available).
  const held = p.rootUntil > p.abilityTick || p.pullT > 0;
  if (held) { inp = { ...inp, mx: 0, mz: 0, buttons: inp.buttons & ~(BTN.DASH | BTN.JUMP) }; p.dashQueue.length = 0; }
  // --- movement ---
  const wantsCrouch = !!(inp.buttons & BTN.CROUCH);
  if (wantsCrouch) p.crouched = true;
  else if (p.crouched && !blockedAt(m, p.x, p.z, p.y, m.height)) p.crouched = false;
  // Full dash speed cannot be carried into the short collision stance.
  if (p.crouched) {
    p.dashT = 0;
    p.dashQueue.length = 0;
  }
  const height = playerHeight(m, p);
  const char = CHARACTERS[p.char];
  const speed = char.speed * (p.crouched ? CROUCH.speedMultiplier : 1)
    * (WEAPONS[p.weapon]?.kind === 'melee' ? MELEE_MOVE.speedMultiplier : 1)
    * (guard ? .8 : channel ? .65 : 1) * (p.slowUntil > p.abilityTick ? HERO_COMBAT.edict.speed : 1);
  let mx = Math.max(-1, Math.min(1, inp.mx)), mz = Math.max(-1, Math.min(1, inp.mz));
  const len = Math.hypot(mx, mz);
  if (len > 1) { mx /= len; mz /= len; }
  const [fx, fz] = forward(p.yaw);
  const wishX = (fx * mz + -fz * mx) * speed; // right = (cos yaw, -sin yaw) = (-fz, fx)
  const wishZ = (fz * mz + fx * mx) * speed;
  const moving = len > 0.01;
  if (movementSample) movementSample.moving = moving;

  if (!p.crouched) {
    if (p.dashSealedUntil <= p.abilityTick && inp.buttons & pressed & BTN.DASH && p.dashQueue.length < (unlimited ? 1 : p.dashCharges)) {
      const [dashFX, dashFZ] = forward(actionAim(inp, BTN.DASH).yaw);
      const dx = moving ? (dashFX * mz - dashFZ * mx) * speed : dashFX;
      const dz = moving ? (dashFZ * mz + dashFX * mx) * speed : dashFZ;
      const length = Math.hypot(dx, dz);
      p.dashQueue.push([dx / length, dz / length]);
    }
    if (p.dashSealedUntil <= p.abilityTick && p.dashT === 0 && p.dashQueue.length > 0) {
      [p.dashX, p.dashZ] = p.dashQueue.shift()!;
      p.dashT = DASH.ticks;
      if (!unlimited) {
        p.dashCharges--;
        if (p.dashCd === 0) p.dashCd = DASH.cooldown;
      }
      events.push({ type: 'dash' });
    }
  }

  if (p.pullT > 0) {
    p.pullT--;
    p.dashT = 0;
    p.vx = p.pullX; p.vz = p.pullZ;
  } else if (p.pullX || p.pullZ) {
    // The drag is over: drop its speed so an airborne catch does not keep sliding.
    p.pullX = p.pullZ = 0; p.vx = wishX; p.vz = wishZ;
  } else if (p.dashT > 0) {
    p.dashT--;
    p.vx = p.dashX * DASH.speed * (unlimited ? HERO_COMBAT.decoy.distanceMultiplier : 1);
    p.vz = p.dashZ * DASH.speed * (unlimited ? HERO_COMBAT.decoy.distanceMultiplier : 1);
    if (p.vy < 0) p.vy = 0; // dashes stay level in the air
    if (p.dashT === 0) { p.vx = wishX; p.vz = wishZ; }
  } else if (p.meleeWindup > 0 && WEAPONS[p.weapon]?.lunge && !p.crouched && !lungeBlocked(p, fx, fz, foes)) {
    // Melee lunge: committed forward drive along the current view, so turning steers it.
    const lunge = WEAPONS[p.weapon].lunge!;
    p.vx = fx * lunge + wishX * .3; p.vz = fz * lunge + wishZ * .3;
  } else if (p.grounded) {
    p.vx = wishX; p.vz = wishZ;
  } else {
    const k = Math.min(1, MOVE.airControl * DT);
    p.vx += (wishX - p.vx) * k;
    p.vz += (wishZ - p.vz) * k;
  }

  if (p.crouched) {
    const horizontal = Math.hypot(p.vx, p.vz);
    if (horizontal > speed) { p.vx *= speed / horizontal; p.vz *= speed / horizontal; }
  }

  if (inp.buttons & pressed & BTN.JUMP && p.grounded) {
    p.vy = MOVE.jump;
    p.grounded = false;
    events.push({ type: 'jump' });
  }

  recover(m, p, height);
  constrainToBounds(m, p);
  slide(m, p, p.vx * DT, p.vz * DT);

  if (p.dashT === 0 || p.vy > 0) p.vy -= MOVE.gravity * DT;
  let ny = p.y + p.vy * DT;
  if (p.vy > 0) {
    const c = ceilingAt(m, p.x, p.z, p.y, height);
    if (ny + height > c) { ny = c - height; p.vy = 0; }
  }
  const g = groundAt(m, p.x, p.z, Math.max(p.y, ny));
  const wasGrounded = p.grounded;
  if (ny <= g) {
    ny = g; p.vy = 0; p.grounded = true;
    if (!wasGrounded) events.push({ type: 'land' });
  } else {
    p.grounded = false;
  }
  p.y = ny;
  recover(m, p, height);
  constrainToBounds(m, p);

  if (locked) { p.x = quant(p.x); p.y = quant(p.y); p.z = quant(p.z); return events; }

  // Utility: the grenade itself is a server projectile; the shared rule only spends the charge.
  if (pressed & BTN.THROW && p.utilityCharges > 0 && p.utilityLock === 0 && p.meleeWindup === 0) {
    p.utilityCharges--; p.utilityLock = GRENADE.throwGap;
    if (p.utilityCd === 0) p.utilityCd = GRENADE.cooldown;
    p.fireCd = Math.max(p.fireCd, GRENADE.throwLock);
    const aim = actionAim(inp, BTN.THROW, p);
    events.push({
      type: 'throw',
      seq: inp.seq,
      utility: p.utility,
      origin: [quant(p.x), quant(p.y + playerEye(m, p) - .12), quant(p.z)],
      dir: aimDir(aim.yaw, aim.pitch),
      carry: [quant(p.vx), quant(p.vz)]
    });
  }

  // --- weapons: input selects a slot, only the server-approved loadout resolves to an ID ---
  const slot = Number.isInteger(inp.weapon) && inp.weapon >= 0 && inp.weapon < 3 ? inp.weapon : p.weaponSlot;
  const wi = loadoutWeapon(p.loadout, slot);
  if (wi !== p.weapon || slot !== p.weaponSlot) {
    p.weapon = wi; p.weaponSlot = slot;
    p.reload = 0; p.meleeWindup = 0;
    p.fireCd = Math.max(p.fireCd, 15); // 0.25 s swap; never resets an existing attack cooldown
  }
  const w = WEAPONS[p.weapon];
  if (w.kind === 'melee') {
    p.reload = 0;
    if (p.meleeWindup > 0) {
      if (--p.meleeWindup === 0) events.push({
        type: 'meleeStrike', weapon: p.weapon,
        origin: [p.x, p.y + playerEye(m, p), p.z], dir: aimDir(p.yaw, p.pitch)
      });
    } else if (pressed & BTN.FIRE && p.fireCd === 0) {
      p.fireCd = w.interval; p.meleeWindup = w.windup!;
      const aim = actionAim(inp, BTN.FIRE, p);
      p.meleeYaw = aim.yaw; p.meleePitch = aim.pitch;
      events.push({ type: 'meleeStart', weapon: p.weapon, yaw: p.meleeYaw, pitch: p.meleePitch });
    }
  } else if (p.reload > 0) {
    p.reload--;
    if (p.reload === 0) p.ammo[p.weapon] = w.mag;
  } else if ((pressed & BTN.RELOAD && p.ammo[p.weapon] < w.mag) || p.ammo[p.weapon] === 0) {
    p.reload = w.reload;
    events.push({ type: 'reload' });
  } else if (inp.buttons & BTN.FIRE && p.fireCd === 0 && (w.auto || pressed & BTN.FIRE)) {
    p.ammo[p.weapon]--;
    p.fireCd = w.interval;
    events.push({
      type: 'fire', weapon: p.weapon, seq: inp.seq, view: inp.view,
      origin: [p.x, p.y + playerEye(m, p), p.z],
      dirs: spreadDirs(p, inp.seq, p.weapon, moving, actionAim(inp, BTN.FIRE, p)),
    });
  }

  p.x = quant(p.x); p.y = quant(p.y); p.z = quant(p.z);
  p.vx = quant(p.vx); p.vy = quant(p.vy); p.vz = quant(p.vz);
  return events;
}
