import type { FieldAction, FieldChapterContent } from './fieldChapters';
import { adventureActive } from './openWorldCampaign';
import { dramaBriefed } from './journeyDrama';
import { WINTER_WITHDRAWAL, winterWithdrawalReady } from './winterWithdrawal';

/** Winter W01–W05 and the W08 handover: the true light, the battery, a warm room, the empty arch,
 * the first stretcher across, and Valan giving up the key. W06/W07 stay in winterWithdrawal. */
export const WC = {
  lights: 'w01_lights',
  falseLight: 'w01_false_light',
  crossfire: 'w01_crossfire',
  wheel: 'w01_wheel',
  mark: 'w01_mark',
  camp: 'w01_camp',
  w01: 'w01_complete',
  front: 'w02_front',
  culvert: 'w02_culvert',
  granary: 'w02_granary',
  scope: 'w02_scope',
  flag: 'w02_flag',
  w02: 'w02_complete',
  sideDoor: 'w02_side_door',
  sent: 'w02_phalanx_sent',
  school: 'w03_school', beam: 'w03_beam', door: 'w03_door', cup: 'w03_cup', count: 'w03_count', w03: 'w03_complete',
  tower: 'w04_tower',
  rope: 'w04_rope',
  loop: 'w04_loop',
  drum: 'w04_drum',
  aim: 'w04_aim',
  yard: 'w04_yard',
  w04: 'w04_complete',
  seal: 'w05_seal',
  crate: 'w05_crate',
  stretcher: 'w05_stretcher',
  check: 'w05_check',
  shadows: 'w05_shadows',
  unseal: 'w05_unseal',
  order: 'w05_order',
  w05: 'w05_complete',
  broke: 'w05_broke_seal',
  key: 'w08_key', pole: 'w08_pole',
} as const;
const W = WC;
const W05_YARD = 'warm_ember_6';
const open = (d: ReadonlySet<string>) => adventureActive(d) && !d.has('winter_core') && !d.has('napoleon_contract');
// The two signal lights stand at the realm's entrance, so W01 opens with them before Mara's brief at the aid post;
// everything after waits for the brief. (Briefing first sent the player 200 m south, back north, then west.)
const before = (d: ReadonlySet<string>) => open(d) && dramaBriefed('winter', d, [W.crossfire, W.w01]);
const after = (d: ReadonlySet<string>) => adventureActive(d) && d.has('winter_core');
const a = (chapter: string,
  x: Omit<FieldAction,
    'region' | 'chapter'>): FieldAction => ({ region: 'winter', chapter, gate: before, ...x });
export const WINTER_CHAPTER_ACTIONS: readonly FieldAction[] = [
  // W01 白雪中的回信
  a('W01',
    {
      id: W.lights,
      near: 'warm_1',
      off: [-6, -6],
      gate: open,
      label: ['雪幕 · 分辨两束信号灯', 'Snow curtain · Tell the two lights apart'],
      line: ['真灯旁有乱脚印、说话声，人在躲风口；另一束灯只沿直线走。跟上有人的那束。',
        'The true light has uneven tracks and voices, people ducking the wind. The other only moves in a straight line. Follow the one with people.']
    }),
  a('W01', {
    id: W.falseLight, near: 'disc_berezina', off: [5, 4], optional: true, after: [W.lights],
    label: ['空沟 · 跟着假灯走到底', 'Empty ditch · Follow the false light'],
    line: ['冰面发出细响，前面是死路。回头就能看见真灯，往那边走。',
      'The ice ticks underfoot; it is a dead end. Turn and the true light is in view.']
  }),
  a('W01', {
    id: W.crossfire, near: 'warm_6', off: [6, 4], kind: 'fight', after: [W.lights],
    foes: [['musketeer', ['屋檐射手', 'Eave rifleman']], ['jaeger', ['对面窗口', 'Opposite window']]],
    label: ['两屋之间 · 打退交叉火力', 'Between two houses · Break the crossfire'],
    line: ['交叉火力停了。车轮下压着一名渡工，路口还横着门梁。',
      'The crossfire stops. A ferryman is pinned under a wheel, and a fallen door beam blocks the junction.']
  }),
  a('W01', {
    id: W.wheel, near: 'warm_6', off: [-4, 6], optional: true, after: [W.crossfire],
    label: ['车轮下的渡工 · 固定车轮', 'Pinned ferryman · Chock the wheel'],
    line: ['渡工爬出来，指了一条沿沟的侧路。他以后还会帮忙搭桥。',
      'The ferryman crawls free and points out a side path along the ditch. He will help bridge later.'],
    adds: ['w01_side_path']
  }),
  a('W01', {
    id: W.mark, near: 'warm_6', off: [8, -4], after: [W.crossfire],
    label: ['路口门梁 · 标记落点后离开炮线', 'Junction beam · Mark it, then leave the gun line'],
    line: ['你退出炮线。高处一炮，门梁断成两截，路口通了。',
      'You step out of the line. One shot from above splits the beam and the junction opens.']
  }),
  a('W01', {
    id: W.camp, near: 'warm_7', off: [4, 3], after: [W.mark], adds: [W.w01],
    label: ['寒灯营 · 和玛拉说话', 'Cold Lamp camp · Speak with Mara'],
    line: ['玛拉：“我叫的是船，不是又一支军队。”拿破仑看着北面的炮台：先拿下它，就能把人送进城里暖处。',
      'Mara: “I called for boats, not another army.” Napoleon looks at the northern battery: take it, and the people can be moved into the warm city.']
  }),
  // W02 炮口朝向
  a('W02',
    {
      id: W.front,
      near: 'field_winter_range_crest',
      off: [4, -5],
      kind: 'fight',
      alt: 'w02_way',
      after: [W.w01, 'napoleon_meet'],
      foes: [['shieldbearer', ['雪影前排', 'Snow-shadow front rank']],
      ['musketeer', ['堤上炮手', 'Bank gunner']],
      ['powder', ['火药手', 'Powder hand']]],
      label: ['正面堤坡 · 与拿破仑压制炮位', 'Front slope · Suppress the guns with Napoleon'],
      line: ['正面压住了，炮位到手。被打坏的掩体留在原地，撤退时它还在。',
        'The front is suppressed and the guns are yours. The broken cover stays broken for the retreat.']
    }),
  a('W02',
    {
      id: W.culvert,
      near: 'field_winter_range_bend',
      off: [5, 3],
      alt: 'w02_way',
      after: [W.w01, 'napoleon_meet'],
      adds: [W.sideDoor],
      label: ['低处涵洞 · 从下面打开侧门', 'Low culvert · Open the side door from below'],
      line: ['侧门从里面开了，炮位暂时看不见你。这扇门以后一直是捷径。',
        'The side door opens from inside; the guns lose sight of you. It stays open as a shortcut.']
    }),
  a('W02',
    {
      id: W.granary,
      near: 'field_winter_range_bend',
      off: [-5, 5],
      optional: true,
      after: [W.w01, 'napoleon_meet'],
      label: ['倾斜粮仓 · 留下挡墙', 'Leaning granary · Keep the wall standing'],
      line: ['粮仓挡墙没被打掉。后半撤退时它仍会在这里。', 'The granary wall is spared. It will still be here during the retreat.']
    }),
  a('W02', {
    id: W.scope, near: 'field_winter_range_meet', off: [-4, 3], any: [W.front, W.culvert],
    label: ['炮镜 · 让拿破仑看地图', 'Gun sight · Let Napoleon read the map'],
    line: ['拿破仑对着旧图看了很久。瓦朗赶到，说要把军旗插上，后队好认方向。',
      'Napoleon studies the old map. Valan arrives and wants the colours planted so the rear can find the way.']
  }),
  a('W02', {
    id: W.flag, near: 'field_winter_range_meet', off: [3, 4], after: [W.scope], adds: [W.w02, W.sent],
    label: ['看瓦朗插旗', 'Watch Valan plant the colours'],
    line: ['散兵重新排成整齐队列。从炮镜里，你看见最后一支雪影方阵朝旧税关出发——瓦朗命令它维持通路。',
      'Stragglers fall back into neat ranks. Through the sight you see the last snow-shadow square march for the old customs; Valan has ordered it to hold the road.']
  }),
  // W03 火还没熄
  a('W03', {
    id: W.school, near: 'warm_winter_school', off: [6, 6], after: [W.w02],
    label: ['烧毁学校 · 看卢克烧水', 'Burned school · Find Luc boiling water'],
    line: ['黑板上还留着孩子的练字。玛拉把法军留下的枪挪出伤员睡的角落。排烟口被屋梁堵住了。',
      'Children’s handwriting is still on the board. Mara moves abandoned muskets away from where the wounded sleep. A roof beam blocks the smoke vent.']
  }),
  a('W03', {
    id: W.beam, near: 'warm_winter_school', off: [-5, 3], kind: 'shot', after: [W.school],
    label: ['排烟口 · 射断屋梁', 'Smoke vent · Shoot through the beam'],
    line: ['屋梁落下，烟终于从排烟口走了。', 'The beam drops and the smoke finally clears through the vent.']
  }),
  a('W03', {
    id: W.door, near: 'warm_winter_school', off: [4, -5], kind: 'work', seconds: 6, after: [W.school],
    label: ['冻住的侧门 · 和拿破仑一起推开', 'Frozen side door · Push it open with Napoleon'],
    line: ['侧门开了。屋里的人脱下外套，把手伸向炉子。',
      'The door gives. People inside take off their coats and hold their hands to the stove.']
  }),
  a('W03', {
    id: W.cup, near: 'warm_winter_school', off: [-3, -4], optional: true, after: [W.school],
    label: ['卢克的锅边 · 递一只空杯', 'Luc’s pot · Offer an empty cup'],
    line: ['那名伤员先不接。卢克自己喝了一口，他才接过去。',
      'The wounded man will not take it at first. Only after Luc drinks does he accept.']
  }),
  a('W03', {
    id: W.count, near: 'warm_winter_school', off: [0, 7], after: [W.beam, W.door], adds: [W.w03],
    label: ['观测设备 · 第一次清点', 'Field link · First count'],
    line: ['卢克报出看得见的药粮缺口。谷地向往来船商追加订货，货签挂上墙。瓦朗摊开撤出图：“再占一个街口才安全。”拿破仑答应亲自去确认出口。',
      'Luc reads out the medicine and food he can actually see missing. The Valley adds an order with the merchant ships; the tag goes on the wall. Valan spreads the exit map: “One more junction and we are safe.” Napoleon promises to check the exit himself.']
  }),
  // W04 凯旋门无人
  a('W04', {
    id: W.tower, near: 'disc_moscow_fire', off: [5, 5], kind: 'fight', after: [W.w03],
    foes: [['musketeer', ['门楼炮位', 'Gatehouse gun']],
    ['jaeger', ['侧面窗洞', 'Side window']],
    ['shieldbearer', ['门下守卫', 'Gate guard']]],
    label: ['门楼 · 从占下的屋顶攻进去', 'Gatehouse · Storm it from the taken rooftops'],
    line: ['门楼清空了。屋顶上还吊着帆布。', 'The gatehouse is clear. A canvas still hangs from the roof.']
  }),
  a('W04', {
    id: W.rope, near: 'disc_moscow_fire', off: [-4, 6], kind: 'shot', after: [W.tower],
    label: ['屋顶吊索 · 射断，让帆布挡住视线', 'Roof line · Cut it so the canvas blinds them'],
    line: ['帆布落下遮住敌人。拿破仑一炮打穿门栅，城门后的出口露了出来。',
      'The canvas drops over the enemy. Napoleon’s shot breaks the grille and the exit beyond the gate appears.']
  }),
  a('W04', {
    id: W.loop, near: 'warm_ember_4', off: [-5, 4], after: [W.rope],
    label: ['门外 · 看清这条路通向哪里', 'Beyond the gate · See where the road goes'],
    line: ['门外不是后方。是环城路绕回的雪原：你打坏的军车、刚开的侧门、寒灯营的信号都在那边。地图补上了这段环路。',
      'Beyond the gate is not the rear. It is the ring road looping back to the snowfield: the cart you wrecked, the side door you opened, the Cold Lamp signal. The map now shows the loop.']
  }),
  a('W04', {
    id: W.drum, near: 'warm_ember_4', off: [4, -4], kind: 'shot', after: [W.loop],
    label: ['鼓架 · 击碎，让近处队伍停下', 'Drum stand · Smash it to halt the column'],
    line: ['鼓声断了。一名士兵倒下喘气：“我知道我该转身，腿没听我。”',
      'The drumming stops. A soldier drops, gasping: “I knew I should turn. My legs did not listen.”']
  }),
  a('W04', {
    id: W.aim, near: 'warm_ember_2', off: [4, 4], after: [W.drum],
    label: ['炮镜 · 查第二轮破门炮击的射界', 'Gun sight · Check the second breaching barrage'],
    line: ['射界另一端就是寒灯营。拿破仑当场撤销炮击：“这是我们的人。”',
      'The far end of the firing line is the Cold Lamp camp. Napoleon cancels the barrage at once: “Those are our people.”']
  }),
  a('W04', {
    id: W.yard, near: 'warm_ember_2', off: [-4, 5], after: [W.aim], adds: [W.w04],
    label: ['生活侧门 · 带近处士兵离开行军方向', 'Yard door · Lead the soldiers out of the march'],
    line: ['士兵停步、转身，自己走向院里。玛拉认出排水道通磨坊路。瓦朗承认路不对，试图召回最后方阵——远处鼓声仍按原路前进。',
      'The soldiers stop, turn, and walk into the yard on their own. Mara recognises the drain to the mill road. Valan admits the route was wrong and tries to recall the last square; far away the drums keep their course.']
  }),
  // W05 先过一个人: the receiving yard is the one the W04 soldiers walk into, beside the ember fire south of the gate,
  // and the retreat order is given in the burned school's classroom. Both used to sit back at the northern aid post,
  // 250 m from W04, so the chapter ended with a walk north and back.
  a('W05', {
    id: W.seal, near: W05_YARD, off: [8, 4], after: [W.w04],
    label: ['接应院外 · 封存野战炮', 'Outside the yard · Seal the field gun'],
    line: ['封条贴上，炮口转离院门。拿破仑留在院外看守。',
      'The seal goes on and the muzzle turns from the gate. Napoleon stays outside to guard it.']
  }),
  a('W05', {
    id: W.crate, near: W05_YARD, off: [5, 8], after: [W.seal],
    label: ['交接线 · 放下空药箱', 'Handover line · Set down the empty case'],
    line: ['空药箱放在线上。院里有人走过来看了一眼，又退回去等。',
      'The empty case sits on the line. Someone from the yard looks, then steps back to wait.']
  }),
  a('W05', {
    id: W.stretcher, near: W05_YARD, off: [-5, 8], kind: 'escort', after: [W.crate],
    escort: {
      carry: true, offsets: [[0, 0], [7, 0], [8, 3], [8, 7]],
      instruction: ['抬起担架前端，和卢克绕过院墙，走到亮灯的接应垫。',
        'Lift the front handles. Walk with Luc around the yard wall to the lanternlit receiving mat.']
    },
    label: ['担架 · 和卢克抬到中途安全台', 'Stretcher · Carry it to the middle platform with Luc'],
    line: ['担架放上安全台，玛拉从院内接手。', 'The stretcher reaches the platform and Mara takes it from inside.']
  }),
  a('W05', {
    id: W.check, near: W05_YARD, off: [-8, 3], optional: true, after: [W.seal],
    label: ['检查平台 · 看炮口与封条', 'Inspection step · Check the muzzle and seal'],
    line: ['从平台上能看见：炮口朝外，封条完好。接应的人也在看同一样东西。',
      'From the step you can see it: muzzle outward, seal intact. The receivers are looking at the same thing.']
  }),
  a('W05', {
    id: W.shadows, near: W05_YARD, off: [9, -4], kind: 'fight', alt: 'w05_defend', after: [W.stretcher],
    foes: [['stalker', ['旁路雪影', 'Side-path shadow']], ['lancer', ['雪影长枪', 'Shadow lancer']]],
    label: ['旁路雪影 · 借木棚挡视线迎击', 'Side-path shadows · Use the shed and your own gun'],
    line: ['雪影退了。炮一直封着，正面装卸门还开着。',
      'The shadows fall back. The gun stayed sealed; the front loading gate is still open.']
  }),
  a('W05', {
    id: W.unseal, near: W05_YARD, off: [10, 2], alt: 'w05_defend', after: [W.stretcher], adds: [W.broke],
    label: ['解封野战炮 · 更快退敌（接应院会关上正门）', 'Break the seal · Faster, but the yard shuts its front gate'],
    line: ['一炮退敌。接应院关上了正面装卸门，物资改走侧面石阶；伤员仍按约定从窄门接应。',
      'One shot and they are gone. The yard shuts its front gate; supplies go round by the side steps, the wounded still pass the agreed narrow door.']
  }),
  a('W05', {
    id: W.order, near: 'warm_winter_school', off: [-6, -2], any: [W.shadows, W.unseal], adds: [W.w05],
    label: ['教室 · 拿破仑当面下撤退令', 'Classroom · Napoleon gives the retreat order'],
    line: ['拿破仑：“城门已经打开。现在轮到我们出去。”瓦朗要每一组人有个负责人，卢克拿出自己记的床位表。',
      'Napoleon: “The gate is open. Now it is our turn to leave.” Valan asks for a leader for every group; Luc brings out his bed list.']
  }),
  // W08 最后方阵: Valan hands over the key before the square reaches the crossing.
  a('W08',
    {
      id: W.key,
      near: 'winter_customs_square',
      off: [17, 1],
      after: [W.w05],
      gate: d => before(d) &&
        winterWithdrawalReady(d),
      label: ['税关残岗旁 · 接过瓦朗的侧门钥匙', 'Beside the ruined checkpoint · Take Valan’s side-gate key'],
      line: ['瓦朗把侧门钥匙交给玛拉。鼓声已到广场，他却把军旗解下来，叫渡工将旗杆送到缺扶手的北桥。“什么时候关门，你定。”',
        'Valan gives Mara the side-gate key. Drums reach the square. He unties his colours and sends the staff to the north bridge with the ferryman. “You decide when to close the gate.”']
    }),
  a('W08', {
    id: W.pole, near: '@-4,3.34,-492', off: [0, 0], optional: true, gate: after,
    label: ['北侧人行桥 · 把军旗杆绑进断掉的扶手', 'North footbridge · Lash the flagstaff across the gap in the rail'],
    line: ['你把旗杆架进两个断桩。拿破仑蹲下来打结，等担架过去才松手。瓦朗在身后托着旗布，这回没把它升起来。',
      'You fit the staff between the broken posts. Napoleon crouches to tie it and keeps one hand on it until the stretcher passes. Behind him Valan holds the folded colours.']
  }),
];
/** A save that already gave up the high ground before these chapters existed keeps its old route. */
export const winterChaptersRequired = (d: ReadonlySet<string>) => before(d) &&
  (d.has(W.lights) ||
    !d.has(WINTER_WITHDRAWAL.retreat));
export const WINTER_CHAPTERS: FieldChapterContent = {
  set: {
    region: 'winter',
    title: ['永冬之城 · 让人先过去', 'Winter City · Let the People Through'],
    actions: WINTER_CHAPTER_ACTIONS
  },
  props: [
    {
      at: W.mark,
      off: [0, .5, -3],
      size: [5, .6, .6],
      color: 0x4d3b2b,
      rot: [0, 0, .08],
      moved: { when: W.mark, off: [1.5, .3, -3], rot: [0, .7, 1.4] }
    },
    {
      at: W.wheel,
      off: [1, .6, 0],
      size: [.25, 1.2, 1.2],
      color: 0x5a4632,
      rot: [0, 0, .4],
      moved: { when: W.wheel, off: [1, .6, 0] }
    },
    { at: W.scope, off: [1, 1.1, 0], size: [.3, .3, 1.2], color: 0x3d3a35 },
    {
      at: W.flag,
      off: [1.5, 2.4, 0],
      size: [.08, 4.8, .08],
      color: 0x5b4632,
      show: d => d.has(W.flag) &&
        !d.has(W.key) &&
        !d.has('winter_core')
    },
    {
      at: W.flag,
      off: [2.2, 4.2, 0],
      size: [1.4, .9, .04],
      color: 0x3354a0,
      show: d => d.has(W.flag) &&
        !d.has(W.key) &&
        !d.has('winter_core')
    },
    { at: W.beam, off: [0, 4.5, 0], size: [.4, .4, 3.5], color: 0x4a3828, target: W.beam },
    { at: W.beam, off: [0, .25, 1], size: [.4, .4, 3.5], color: 0x3a2c20, rot: [0, .5, 0], show: d => d.has(W.beam) },
    {
      at: W.door,
      off: [0, 1.2, -1.2],
      size: [1.6, 2.4, .2],
      color: 0x8fa3b0,
      moved: { when: W.door, off: [-.9, 1.2, -.4], rot: [0, 1.4, 0] },
      glide: W.door
    },
    { at: W.rope, off: [0, 6, 0], size: [.12, 3, .12], color: 0xb8a67c, target: W.rope },
    {
      at: W.rope,
      off: [0, 3, 2],
      size: [4, 3, .06],
      color: 0xb5a98a,
      moved: { when: W.rope, off: [0, .5, 4], rot: [-1.3, 0, 0] }
    },
    { at: W.drum, off: [0, 1.1, 0], size: [.9, .9, .9], color: 0x8b2d2a, target: W.drum },
    { at: W.aim, off: [1, 1.1, 0], size: [.3, .3, 1.2], color: 0x3d3a35 },
    {
      at: W.seal,
      off: [2, .7, 0],
      size: [1, .9, 2.2],
      color: 0x3b3d3a,
      rot: [0, .2, 0],
      moved: { when: W.seal, off: [2, .7, 0], rot: [0, Math.PI, 0] }
    },
    {
      at: W.seal,
      off: [2, 1.25, -.3],
      size: [.5, .05, .5],
      color: 0xe9e2c8,
      show: d => d.has(W.seal) &&
        !d.has(W.broke)
    },
    { at: W.crate, off: [0, .3, 1], size: [.8, .55, .55], color: 0x8a6a42, show: d => d.has(W.crate) },
    {
      at: W.stretcher,
      off: [0, .13, -.98],
      size: [.7, .15, 2.32],
      color: 0xc9bfa5,
      model: 'stretcher',
      show: d => d.has(W.w04) ||
        d.has(W.crate) ||
        d.has(W.stretcher)
    },
    {
      at: W.stretcher,
      off: [0, 0, 0],
      size: [2.3, 1.4, 2.7],
      color: 0x947351,
      model: 'receiving-mat',
      show: d => d.has(W.w04) ||
        d.has(W.crate) ||
        d.has(W.stretcher)
    },
  ],
  actors: [
    {
      id: 'w_luc',
      role: ['卢克', 'Luc'],
      coat: 0x496272,
      escort: { action: W.stretcher, right: 0, forward: -2.18, grips: true },
      place: d => d.has(W.w04) || d.has(W.crate) || d.has(W.stretcher) ? [W.stretcher, 0, -2.18] : null
    },
    {
      id: 'w_valan', role: ['瓦朗 · 副官', 'Valan · Adjutant'], coat: 0x2f3f6a,
      place: d => d.has('winter_core') ? [W.pole, -2, .4] : d.has(W.w05) ? [W.key, 2, 1] : d.has(W.w04) ? [W.order, 2, 1] : d.has(W.w03) ? [W.yard, 2, 0] : d.has(W.w02) ? [W.count, 2, 1] : d.has(W.scope) ? [W.flag, 1, 1] : null
    },
    {
      id: 'w_ferryman', role: ['渡工', 'Ferryman'], coat: 0x6c5a44,
      place: d => d.has(W.w04) ? [W.stretcher, 2, -1] : d.has(W.wheel) ? [W.camp, 2, 2] : d.has(W.camp) ? [W.camp, -2, 2] : d.has(W.crossfire) ? [W.wheel, 0, 1] : null
    },
    {
      id: 'w_soldier', role: ['掉队的士兵', 'Straggling soldier'], coat: 0x40506e,
      place: d => d.has(W.yard) ? [W.yard, 2, 2] : d.has(W.drum) ? [W.drum, 1, 2] : null
    },
    {
      id: 'w_receiver', role: ['接应院居民', 'Yard receiver'], coat: 0x7a4a3a,
      place: d => d.has(W.stretcher) ? [W.stretcher, 1, 7] : d.has(W.w04) ? [W.crate, 0, 4] : null
    },
  ],
};
