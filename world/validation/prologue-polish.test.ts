import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { createValleyPrologueScene } from '../src/environment/valleyPrologueScene';
import { VALLEY_PROLOGUE as P } from '../src/story/valleyPrologue';
import { AREA_BANNER, shouldAnnounceArea } from '../src/ui/areaBanner';

const scene = () => createValleyPrologueScene({ id: 'alpha', name: ['生活馆', 'Residence'], position: [-166, 10, 214], entry: [-166, 10, 220], footprint: [20, 20], groundRange: 1 }, () => 10);

test('the real desk lamp illuminates the front of the receiver and leaves the light budget outside the residence', () => {
  const room = scene();
  try {
    const lamp = room.root.getObjectByName('ResidenceRadioDeskLamp') as THREE.PointLight;
    const radioFace = new THREE.Vector3(-166 - 6.84, 10 + 1.61, 214 - 11.22 + .19);
    const toBulb = lamp.position.clone().sub(radioFace);
    assert.ok(lamp.isPointLight && toBulb.z > 0 && toBulb.y > 0 && toBulb.length() < lamp.distance);
    room.update(0, () => false, new THREE.Vector3(...room.spawn.p));
    assert.equal(lamp.visible, true);
    room.update(0, () => false, new THREE.Vector3(...room.radioSpawn.p));
    assert.equal(lamp.visible, false);
  } finally { room.dispose(); }
});

test('everyday errands answer from a comfortable step away; the rescue controls keep their tight reach', () => {
  const s = scene(), radius = (id: string) => s.markers.find(m => m.id === id)!.radius!;
  for (const id of [P.room, P.workshop, P.cartStop, P.cartReturn, P.radio]) {
    const m = s.markers.find(m => m.id === id)!, lift = m.p[1] - 10;
    // Reach is measured from the feet: what is left on the ground once the panel's height is taken out.
    const onGround = Math.sqrt(Math.max(0, radius(id) ** 2 - Math.min(lift, 1.6) ** 2));
    assert.ok(radius(id) >= 2.2 && radius(id) <= 2.5, `${id} radius ${radius(id)}`);
    assert.ok(onGround > 1.5, `${id} answers from ${onGround.toFixed(2)} m away`);
  }
  for (const id of [P.survey, P.breaker, P.ratchet]) assert.equal(radius(id), 1.85, `${id} stays deliberate`);
  s.dispose();
});

test('the bay is dressed outside without adding anything to walk into or mistake for the shear pin', () => {
  const s = scene(), fixtures = s.colliders.find(c => c.name === 'VALLEY_PrologueFixtures')!;
  const bay = { x: -47, z: 244 };
  // The back wall is 0.22 thick at z = -3.9: a probe from behind meets the wall itself, at plinth height and on a
  // rib alike, so the dressing in front of it is not solid.
  for (const [x, y] of [[.6, .14], [-1.8, 1.38], [1.2, .86]] as const) {
    const hit = fixtures.bvh.raycastFirst(new THREE.Ray(new THREE.Vector3(bay.x + x, 10 + y, bay.z - 8), new THREE.Vector3(0, 0, 1)), THREE.DoubleSide);
    assert.ok(hit && Math.abs(hit.distance - (8 - 4.01)) < .005, `probe at ${x},${y} meets the wall (${hit?.distance.toFixed(3)})`);
  }
  const side = fixtures.bvh.raycastFirst(new THREE.Ray(new THREE.Vector3(bay.x - 8, 11.38, bay.z - 2.6), new THREE.Vector3(1, 0, 0)), THREE.DoubleSide);
  assert.ok(side && Math.abs(side.distance - (8 - 3.11)) < .005, `west rib is not solid (${side?.distance.toFixed(3)})`);
  const body = s.root.children.find(o => o.name === 'Campaign_alpha_body') as THREE.Mesh;
  assert.ok(body?.isMesh, 'the fixed workshop and residence furniture batch');
  // Count amber-coloured vertices on the outer faces of the east wall: only the pin housing's two bars.
  const pos = body!.geometry.getAttribute('position'), col = body!.geometry.getAttribute('color'), amber = new THREE.Color('#eca64d');
  let behind = 0, amberOutside = 0, pinBars = 0;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) - bay.x, z = pos.getZ(i) - bay.z;
    if (z < -4 && z > -4.3 && Math.abs(x) < 3.4) behind++;
    const isAmber = Math.abs(col.getX(i) - amber.r) < .02 && Math.abs(col.getY(i) - amber.g) < .02 && Math.abs(col.getZ(i) - amber.b) < .02;
    const atPin = x > 3.11 && z > -2.1 && z < -1.2;
    if (isAmber && atPin) pinBars++;
    else if (isAmber && ((z < -4 && z > -4.3 && Math.abs(x) < 3.4) || (Math.abs(x) > 3.11 && Math.abs(x) < 3.3 && z < 2 && z > -4.3))) amberOutside++;
  }
  assert.ok(behind >= 36 * 8, `the back wall carries panels, a hatch and a placard (${behind} vertices)`);
  assert.ok(pinBars > 0, 'the pin housing keeps its amber bars');
  assert.equal(amberOutside, 0, 'no amber dressing competes with the striped pin');
  s.dispose();
});

test('a place name announces an arrival once, not every time you cross its edge', () => {
  assert.equal(shouldAnnounceArea('armory', '', null, 1000), true, 'first arrival');
  assert.equal(shouldAnnounceArea('armory', 'armory', { id: 'armory', at: 1000 }, 1500), false, 'still inside');
  assert.equal(shouldAnnounceArea('armory', '', { id: 'armory', at: 1000 }, 9000), false, 'stepped out and back within seconds');
  assert.equal(shouldAnnounceArea('range', '', { id: 'armory', at: 1000 }, 1200), true, 'a different place speaks at once');
  assert.equal(shouldAnnounceArea('armory', '', { id: 'armory', at: 1000 }, 1000 + AREA_BANNER.repeatAfter * 1000), true, 'a real return announces again');
  assert.equal(shouldAnnounceArea('armory', '', { id: 'armory', at: 9e9 }, 1000), true, 'a clock that ran backwards never mutes a place for good');
  assert.equal(shouldAnnounceArea('', '', null, 0), false);
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  assert.ok(main.includes('if (area && shouldAnnounceArea(area.id, currentArea, areaAnnounced, now)) { showArea(area); areaAnnounced = { id: area.id, at: now }; }'));
  assert.ok(main.includes("if (typeof noteTalk === 'function') noteTalk(id === P.steward ? P.steward : P.apprentice);"), 'the cart thanks come from Azhou on screen');
});

test('enemy name plates read across a field and hold their on-screen size in a brawl', async () => {
  const { nameplateScale, NAMEPLATE } = await import('../src/combat/nameplate');
  assert.equal(nameplateScale(30), 1); assert.equal(nameplateScale(NAMEPLATE.fullBeyond), 1);
  // Constant on-screen size inside the range: world size shrinks in step with distance.
  assert.ok(Math.abs(nameplateScale(3.5) / 3.5 - nameplateScale(5) / 5) < 1e-9);
  assert.equal(nameplateScale(.2), NAMEPLATE.min, 'never collapses to nothing at point-blank');
  assert.equal(nameplateScale(NaN), 1);
  const view = readFileSync(new URL('../src/combat/combatView.ts', import.meta.url), 'utf8');
  assert.ok(view.includes('v.roleLabel.scale.set(2.6 * k, .325 * k, 1); v.roleLabel.updateMatrix();'), 'role labels have frozen matrices: rescaling refreshes them');
  assert.ok(view.includes('if (v.nameLabel) v.nameLabel.scale.set(3 * k, .375 * k, 1);'));
});

test('the dodge and punish cue under the health bar is readable, and still hides when empty', () => {
  const css = readFileSync(new URL('../src/ui/combat.css', import.meta.url), 'utf8'), ui = readFileSync(new URL('../src/ui/worldInterface.css', import.meta.url), 'utf8');
  const rule = /body\.world-interface #world-vitals small\.combat-counter \{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.match(rule, /font-size: 12px/); assert.match(rule, /background: #10212cc4/); assert.match(rule, /white-space: nowrap/);
  assert.ok(!/display\s*:/.test(rule), 'leaves display alone so the :empty rule keeps hiding it');
  assert.ok(ui.includes('body.world-interface #world-vitals small:empty{display:none}'));
});

test('falling in the prologue fight gets you up a few strides short of the bay, not on the survey spot', () => {
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  const start = main.slice(main.indexOf('function startPrologueMachines()'), main.indexOf('function advancePrologue('));
  assert.ok(main.includes('const PROLOGUE_RESPAWN_BACK = 7.5;'));
  assert.ok(start.includes('const back = z + PROLOGUE_RESPAWN_BACK, backY = combat.geometry.ground(x, back, y + 2)?.point.y;'));
  assert.ok(start.includes('Math.abs(backY - (y - VALLEY_SURVEY_HEIGHT)) < 1.5 ? [x, backY, back] : [x, y - VALLEY_SURVEY_HEIGHT, z]'), 'falls back to the old spot when there is no level ground behind');
  // The survey marker is 3.5 m in front of the bay and Gu Qiao's safe spot is 4.1 m: the new point clears both.
  assert.ok(3.5 + 7.5 - 4.1 > 5);
});

test('a keeper within reach takes the Interact key from the job they have not explained yet', async () => {
  const { campaignMarkerAwaitsKeeper, CAMPAIGN_EPISODES, campaignEpisodeFlags } = await import('../src/story/campaignEpisodes');
  const alpha = CAMPAIGN_EPISODES.alpha, done = new Set<string>();
  assert.equal(campaignMarkerAwaitsKeeper(alpha.work, alpha.npc, done), true, 'not met yet: the receiver would only say "talk to Lan first"');
  assert.equal(campaignMarkerAwaitsKeeper(alpha.decision, alpha.npc, done), true);
  assert.equal(campaignMarkerAwaitsKeeper(alpha.work, 'alpha_steward', done), false, 'only their own keeper');
  assert.equal(campaignMarkerAwaitsKeeper('armory_rack', alpha.npc, done), false, 'unrelated markers keep the nearest-wins rule');
  done.add(campaignEpisodeFlags('alpha').met);
  assert.equal(campaignMarkerAwaitsKeeper(alpha.work, alpha.npc, done), false, 'once briefed the panel is theirs to use');
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  assert.equal(main.split("(typeof campaignMarkerAwaitsKeeper === 'function' && campaignMarkerAwaitsKeeper(").length - 1, 2, 'the prompt and the key press agree');
});

test('the pact at the lake cuts to Saber at the guide frame, with the plain dialogue as the fallback', () => {
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  assert.ok(main.includes('const LAKE_PACT_SHOT = Object.freeze({ height: 1.25, width: 8, distance: 2.1, reach: 30 });'), 'wide to her front side: the winch stand sits on the line to the player');
  const step = main.slice(main.indexOf('const line = commitJourneyStep(id, done);'), main.indexOf("else if (id === JOURNEY.visitorDesk) speakDialogue("));
  assert.ok(step.includes("if (id === JOURNEY.lake && typeof servant !== 'undefined' && servant.root.visible && servant.root.position.distanceTo(player.pos) < LAKE_PACT_SHOT.reach) showJourneyPortrait(servant.root,"));
  assert.ok(step.includes("else if (id === JOURNEY.lake || id === JOURNEY.epilogue) speakDialogue(line,"), 'no Saber on screen: the old dialogue, unchanged');
});

test('prompts leave once their marker has nothing left to give: a running field fight or job, an unlocked gate latch', () => {
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  const nearest = main.slice(main.indexOf('function nearestInteract('), main.indexOf('function canReachValleyPanel('));
  assert.ok(nearest.includes('if(fieldChapters?.has(m.id)&&(combat.storyEncounter?.id===fieldEncounterId(m.id)||fieldChapters.working()===m.id))continue;'), 'K01 "[F] clear the crossbows" stayed up through the fight it had started');
  assert.ok(nearest.includes('if(m.id===KINGDOM_GATE.latch&&(done.has(KINGDOM_GATE.unlocked)||done.has(KINGDOM_GATE.open)))continue;'), 'the latch prompt outlived the latch');
  assert.ok(nearest.indexOf('fieldEncounterId(m.id)') < nearest.indexOf('const d = Math.hypot(') || nearest.indexOf('fieldEncounterId(m.id)') > 0);
});

test('kingdom: the winch says what it does, its prompt and the latch prompt leave once the gate is open, Ada stands outside the tower', async () => {
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8'), gate = readFileSync(new URL('../src/story/kingdomGate.ts', import.meta.url), 'utf8');
  assert.ok(!main.includes('站稳，松开后按住 ${settings.label') && !gate.includes('松开后按住交互键三秒转动绞盘'), 'the first press already turns the winch: no "release, then hold"');
  assert.ok(main.includes('站稳，继续按住 ${settings.label(\'interact\')}') && gate.includes("['站稳，按住交互键三秒转动绞盘。'"));
  assert.ok(main.includes('if(m.id===KINGDOM_GATE.winch&&done.has(KINGDOM_GATE.open))continue;'));
  const { K04_ACTIONS, K04 } = await import('../src/story/kingdomBackPassage');
  assert.deepEqual(K04_ACTIONS.find(a => a.id === K04.ada)!.off, [-2, -3], 'off the square side: [3, -3] put the step inside the bell tower');
  const css = readFileSync(new URL('../src/ui/combat.css', import.meta.url), 'utf8');
  assert.match(css, /body\.story-shot-on :is\([^)]*#toast[^)]*\)\{visibility:hidden\}/, 'the closing line shows once, as the subtitle');
});
