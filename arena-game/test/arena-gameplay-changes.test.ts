import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { HeroDemo } from '../src/ui/heroDemo.ts';
import { predictAbility } from '../src/player/abilityPrediction.ts';
import { heroReadout } from '../src/ui/heroStatus.ts';
import { soloDifficulty, saveSoloDifficulty } from '../src/ui/soloDifficulty.ts';
import { bundledOpponent, learnedOpponent } from '../shared/ai/learnedOpponent.ts';
import { neuralBotControl } from '../shared/ai/botNeuralControl.ts';
import { easyCombatModifiers } from '../shared/ai/easyDifficulty.ts';
import { BOT_SKILL } from '../shared/ai/bot.ts';
import { DASH, HERO_COMBAT, abilityFor } from '../shared/content.ts';
import { BTN, applyInput, clonePlayer, type Input } from '../shared/sim.ts';
import { startUnlimitedStep, unlimitedStepActive } from '../shared/characters/unlimitedStep.ts';
import { RULES_VERSION, assertRulesVersion } from '../shared/protocol.ts';
import { buildMap } from '../shared/physics/map.ts';
import { parseNeuralPolicy } from '../shared/ai/neuralPolicy.ts';
import { RoomCore } from '../shared/room.ts';
import { setLanguage } from '../../shared-client/i18n/i18n.ts';

const fixture = () => new HeroDemo(4).match;
function send(m: ReturnType<typeof fixture>, buttons = 0, extra: Partial<Input> = {}) {
  const p = m.player('hero')!;
  const input: Input = { seq: p.lastSeq + 1, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons, weapon: 0, view: m.tick, ...extra };
  m.queueInputs('hero', [input]); m.step(); return input;
}
afterEach(() => { vi.restoreAllMocks(); });

describe('Solo difficulty on the released learned actor', () => {
  it('Hard and the existing default produce the exact original neural controls', () => {
    vi.spyOn(Math, 'random').mockReturnValue(.37);
    const m = fixture(), actor = neuralBotControl(bundledOpponent), hard = learnedOpponent(undefined, 'hard'), current = learnedOpponent();
    const p = m.player('hero')!;
    for (let n = 1; n <= 120; n++) {
      const base = { seq: n, view: m.tick, yaw: p.yaw, pitch: p.pitch, mx: 0, mz: 0, buttons: 0, weapon: p.weaponSlot };
      const original = actor.apply(m, p, base);
      expect(hard.think(m, 'hero')).toEqual(original);
      expect(current.think(m, 'hero')).toEqual(original);
      m.queueInputs('hero', [original]); m.step();
    }
  });
  it('Easy reuses existing skill values for reaction and aim, reduces combat movement and advanced actions', () => {
    const motor = easyCombatModifiers(BOT_SKILL.easy, BOT_SKILL.normal);
    let fires = 0, tactics = 0, yaw = 0;
    for (let tick = 0; tick < 90; tick++) {
      const input = { seq: tick, view: tick, yaw, pitch: 0, mx: 1, mz: 1, buttons: BTN.FIRE | BTN.SHIELD | BTN.DASH | BTN.JUMP | BTN.THROW | BTN.RELOAD, weapon: 0 };
      const result = motor.apply(input, tick, true, true); yaw = result.yaw;
      expect(result.mx).toBe(.8); expect(result.mz).toBe(.72);
      expect(result.buttons & BTN.RELOAD).toBe(BTN.RELOAD);
      if (result.buttons & BTN.FIRE) fires++;
      if (result.buttons & BTN.SHIELD) tactics++;
      expect(Math.abs(yaw)).toBeLessThan(.05);
    }
    expect(fires).toBe(90 - (BOT_SKILL.easy.reaction - BOT_SKILL.normal.reaction));
    expect(tactics).toBe(30);
    const search = { seq: 91, view: 91, yaw: 1, pitch: .2, mx: -.7, mz: 1, buttons: BTN.DASH | BTN.JUMP, weapon: 1 };
    expect(motor.apply({ ...search }, 91, false, true)).toEqual(search);
    motor.reset();
    expect(motor.apply({ ...search, buttons: BTN.FIRE }, 92, true, true).buttons & BTN.FIRE).toBe(0);
  });
  it('defaults to Hard, persists only Easy/Hard, preserves other settings and hides the selector outside Solo', () => {
    for (const value of [undefined, null, 'normal', 'invalid', 'hard']) expect(soloDifficulty(value)).toBe('hard');
    let record = JSON.stringify({ name: 'Player', room: 'TEST' });
    const storage = { getItem: () => record, setItem: (_: string, value: string) => { record = value; } };
    saveSoloDifficulty(storage, 'easy'); expect(JSON.parse(record)).toEqual({ name: 'Player', room: 'TEST', difficulty: 'easy' });
    expect(soloDifficulty(JSON.parse(record).difficulty)).toBe('easy');
    saveSoloDifficulty(storage, 'hard'); expect(JSON.parse(record).difficulty).toBe('hard');
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    expect(html).not.toContain('data-level=');
    expect(html).not.toContain('id="team"');
    const field = html.slice(html.indexOf('<label id="solo-difficulty-field"'), html.indexOf('<details class="onlineOnly server-field"'));
    expect(field).toContain('data-ui-en="Easy"'); expect(field).toContain('data-ui-zh="困难"'); expect(field).not.toContain('normal');
    const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    expect(main).toContain("$('solo-difficulty-field').classList.toggle('hidden', mode !== 'offline')");
    expect(main).toContain('startOffline(opts, soloDifficulty(difficultySelect.value)');
  });
});

describe('Musashi Unlimited Step authority and prediction', () => {
  it('is active for exactly 300 ticks then cools down for exactly 420 ticks, including without packets', () => {
    const m = fixture(), p = m.player('hero')!; send(m, BTN.SHIELD);
    const start = m.tick, end = start + 300;
    expect(p.ability.phase).toBe('active'); expect(p.ability.endTick).toBe(end); expect(p.ability.readyAt).toBe(start + 720);
    while (m.tick < end - 1) m.step();
    expect(unlimitedStepActive(p, m.tick)).toBe(true); send(m, BTN.SHIELD);
    expect(m.tick).toBe(end); expect(p.ability.phase).toBe('idle'); expect(p.shieldCd).toBe(420); expect(p.ability.castSeq).toBe(1);
    while (m.tick < start + 719) m.step();
    expect(p.shieldCd).toBe(1); send(m); send(m, BTN.SHIELD);
    expect(p.ability.castSeq).toBe(2); expect(abilityFor(4).cooldown).toBe(420);
  });
  it('chains more dashes than ordinary charges, preserves direction and uses 1.5x distance without damage', () => {
    const m = fixture(), p = m.player('hero')!, target = m.player('target')!;
    Object.assign(p, { dashCharges: 0, dashCd: 123 }); send(m, BTN.SHIELD);
    let starts = 0;
    for (let n = 0; n < DASH.ticks * 7; n++) {
      const before = p.dashT; send(m, n % 2 === 0 ? BTN.DASH : 0, { mx: n < DASH.ticks * 3 ? 1 : -1 });
      if (before === 0 && p.dashT > 0) starts++;
    }
    expect(starts).toBeGreaterThan(3); expect(p.dashCharges).toBe(0); expect(p.dashCd).toBe(123); expect(target.hp).toBe(200);
    const ordinary = clonePlayer(p), active = clonePlayer(p);
    for (const v of [ordinary, active]) Object.assign(v, { x: 0, z: 0, vx: 0, vz: 0, dashT: 0, dashQueue: [], prevButtons: 0, dashCharges: 1, lastSeq: 0, abilityTick: 0 });
    ordinary.ability.phase = 'idle'; startUnlimitedStep(active, 0, 0);
    for (let n = 1; n <= DASH.ticks; n++) {
      const input = { seq: n, view: n, yaw: 0, pitch: 0, mx: 1, mz: 0, buttons: n === 1 ? BTN.DASH : 0, weapon: 0 };
      applyInput(m.map, ordinary, input); applyInput(m.map, active, input);
    }
    // Compare dash displacement excluding the common walking displacement on its final tick.
    const walk = 5.2 / 60;
    expect(active.x - walk).toBeCloseTo((ordinary.x - walk) * 1.5, 2);
    expect(active.z).toBe(0); expect(HERO_COMBAT.decoy.distanceMultiplier).toBe(1.5);
  });
  it('restores charges and paused recharge without queued free dashes, and remains vulnerable', () => {
    const m = fixture(), p = m.player('hero')!;
    Object.assign(p, { dashCharges: 1, dashCd: 150 }); send(m, BTN.SHIELD);
    while (m.tick < p.ability.endTick - 1) m.step();
    p.dashQueue = [[1, 0]]; p.dashT = 3;
    send(m); expect(p.dashT).toBe(0); expect(p.dashQueue).toEqual([]); expect(p.dashCharges).toBe(1); expect(p.dashCd).toBe(149);
    send(m, BTN.DASH); expect(p.dashCharges).toBe(0);
    m.heroDamage('target', 'B', 'hero', 20, 0); expect(p.hp).toBe(80);
  });
  it('death preserves the full cycle, never reactivates on respawn, and rematch clears cooldown', () => {
    for (const delay of [10, 310]) {
      const m = fixture(), p = m.player('hero')!; send(m, BTN.SHIELD); const ready = p.ability.readyAt;
      for (let n = 0; n < delay; n++) m.step();
      m.heroDamage('target', 'B', 'hero', 999, 0); expect(p.alive).toBe(false); expect(p.ability.readyAt).toBe(ready);
      for (let n = 0; n < 181; n++) m.step();
      expect(p.alive).toBe(true); expect(p.ability.phase).toBe('idle'); expect(p.ability.readyAt).toBe(ready);
      send(m, BTN.SHIELD); expect(p.ability.castSeq).toBe(1);
      m.phase = 'ended'; m.rematch(); expect(p.ability.readyAt).toBe(0);
    }
  });
  it('predicts the same activation, dash, expiration and cooldown state as authoritative ticks', () => {
    const m = fixture(); let predicted = clonePlayer(m.player('hero')!);
    for (let n = 0; n < 735; n++) {
      const buttons = n === 0 || n === 40 || n === 719 || n === 720 ? BTN.SHIELD : n % 18 === 0 ? BTN.DASH : n % 47 === 0 ? BTN.FIRE : 0;
      const input = { seq: n + 1, view: m.tick, mx: n % 120 < 60 ? 1 : -1, mz: 0, yaw: 0, pitch: 0, buttons, weapon: 0 };
      predictAbility(m.map, predicted, input, m.snapshot()); applyInput(m.map, predicted, input);
      m.queueInputs('hero', [input]); m.step();
      const server = m.player('hero')!;
      for (const key of ['x', 'z', 'dashT', 'dashCharges', 'dashCd', 'shieldCd'] as const) expect(predicted[key], `${n}: ${key}`).toBe(server[key]);
      expect(predicted.ability.phase).toBe(server.ability.phase); expect(predicted.ability.readyAt).toBe(server.ability.readyAt);
    }
  });
  it("keeps wall collision and gunplay, and accepts the neural actor's existing ability action", () => {
    const m = fixture(), p = m.player('hero')!;
    const wall = buildMap({ ...m.map.data, objects: [...m.map.data.objects,
      { id: 'wall', type: 'box', position: [2, 1, 0], size: [.2, 4, 40], collision: true, material: '', role: 'wall' }] });
    startUnlimitedStep(p, 0, 0);
    for (let n = 1; n < 80; n++) applyInput(wall, p, { seq: n, view: n, mx: 1, mz: 0, yaw: .3, pitch: .2, buttons: n % 2 ? BTN.DASH : 0, weapon: 0 });
    expect(p.x).toBeLessThan(2 - wall.radius); expect(p.yaw).toBe(.3); expect(p.pitch).toBe(.2);
    p.ammo[p.weapon]--;
    const events = applyInput(wall, p, { seq: 80, view: 80, mx: 0, mz: 0, yaw: .3, pitch: .2, buttons: BTN.RELOAD, weapon: 0 });
    expect(events.some(e => e.type === 'reload')).toBe(true); expect(p.reload).toBeGreaterThan(0);
    const aiMatch = fixture(), ai = aiMatch.player('hero')!;
    const actor = neuralBotControl(bundledOpponent, () => ({ axes: [0, 0, 1, 0], buttons: BTN.SHIELD | BTN.DASH, weapon: 0 }), () => .37);
    for (let n = 1; n <= 100; n++) {
      const output = actor.apply(aiMatch, ai, { seq: n, view: aiMatch.tick, yaw: ai.yaw, pitch: ai.pitch, mx: 0, mz: 0, buttons: 0, weapon: 0 });
      aiMatch.queueInputs('hero', [output]); aiMatch.step();
    }
    expect(ai.ability.phase).toBe('active'); expect(ai.ability.castSeq).toBe(1); expect(ai.dashCharges).toBe(DASH.charges);
  });
  it('uses identical rules through the shared local-server, Worker and P2P room authority', () => {
    const core = new RoomCore({ map: 'homeward', layout: '1v1' });
    core.join('hero', { rulesVersion: RULES_VERSION, char: 4, team: 'A' });
    core.join('target', { rulesVersion: RULES_VERSION, char: 0, team: 'B' });
    const m = core.match; m.phase = 'live'; m.phaseT = 10000;
    const predicted = clonePlayer(m.player('hero')!);
    for (let n = 1; n <= 725; n++) {
      const input = { seq: n, view: m.tick, yaw: 0, pitch: 0, mx: 0, mz: 0, buttons: n === 1 || n === 721 ? BTN.SHIELD : n < 300 && n % 18 === 0 ? BTN.DASH : 0, weapon: 0 };
      predictAbility(m.map, predicted, input, m.snapshot()); applyInput(m.map, predicted, input);
      core.input('hero', [input]); core.step();
      const authoritative = m.player('hero')!;
      expect(predicted.ability.phase).toBe(authoritative.ability.phase);
      expect(predicted.ability.readyAt).toBe(authoritative.ability.readyAt);
      expect(predicted.dashCharges).toBe(authoritative.dashCharges); expect(predicted.z).toBe(authoritative.z);
    }
    expect(predicted.ability.castSeq).toBe(2);
    expect(parseNeuralPolicy(bundledOpponent)).toBeDefined();
    expect(parseNeuralPolicy({ ...bundledOpponent, rulesVersion: 42 })).toBeUndefined();
    expect(parseNeuralPolicy({ ...bundledOpponent, rulesVersion: RULES_VERSION + 1 })).toBeUndefined();
  });
  it('localizes active and cooldown HUD and rejects the previous rules version', () => {
    const m = fixture(), p = m.player('hero')!; send(m, BTN.SHIELD);
    setLanguage('en'); expect(heroReadout(m.map, p, m.snapshot()).text).toContain('Unlimited Step');
    setLanguage('zh'); expect(heroReadout(m.map, p, m.snapshot()).text).toContain('无限步');
    setLanguage('en'); expect(() => assertRulesVersion(RULES_VERSION - 1)).toThrow();
    const core = new RoomCore({ map: 'homeward', layout: '1v1' });
    expect(() => core.join('stale', { rulesVersion: RULES_VERSION - 1, char: 4 })).toThrow();
    core.join('current', { rulesVersion: RULES_VERSION, char: 4 }); expect(core.match.player('current')!.char).toBe(4);
  });
});
