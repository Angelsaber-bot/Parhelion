import type { FieldAction, FieldChapterContent } from './fieldChapters';
import { ADVENTURE, adventureActive } from './openWorldCampaign';
import { harborReliefReady } from './harborRelief';
import { dramaBriefed } from './journeyDrama';
/** Mirrors FLAGSHIP_NAV in flagshipNavigation (kept as literals so story rules do not import scene code). */
const FLAGSHIP_NAV = { shared: 'map_flagship_shared_pilot', fixed: 'map_flagship_fixed_harbor' } as const;

/** Black Sail B01–B03 and B05–B09 around the existing B04 relief run, flagship lift and lanes. */
export const BC = {
  observe: 'b01_observe',
  cut: 'b01_cut',
  patrol: 'b01_patrol',
  tug: 'b01_tug',
  frame: 'b01_frame',
  safehouse: 'b01_safehouse',
  b01: 'b01_complete',
  hook: 'b02_hook',
  hold: 'b02_hold',
  tugPlan: 'b02_tug_plan',
  landPlan: 'b02_land_plan',
  flag: 'b02_flag',
  landPatrol: 'b02_land_patrol',
  sent: 'b02_workers_safe',
  mira: 'b02_mira',
  b02: 'b02_complete',
  watch: 'b03_watch',
  chest: 'b03_chest',
  inspect: 'b03_inspect',
  repair: 'b03_repair',
  storm: 'b03_storm',
  plan: 'b03_plan',
  b03: 'b03_complete',
  start: 'b05_start',
  holdFight: 'b05_hold',
  crew: 'b05_crew',
  boat: 'b05_boat',
  trial: 'b05_trial',
  reef: 'b05_reef',
  b05: 'b05_complete',
  read: 'b06_read',
  snipers: 'b06_snipers',
  rigging: 'b06_rigging',
  treasure: 'b06_treasure',
  mast: 'b06_mast',
  cannon: 'b06_cannon',
  tow: 'b06_tow',
  b06: 'b06_complete',
  hooks: 'b07_hooks',
  foremast: 'b07_foremast',
  board: 'b07_board',
  inner: 'b07_inner',
  outer: 'b07_outer',
  b07: 'b07_complete',
  boarded: 'b08_boarded', handover: 'b08_handover', supplies: 'b08_supplies', b08: 'b08_complete',
  walk: 'b09_walk', cast: 'b09_cast', sign: 'b09_sign', b09: 'b09_complete',
} as const;
const B = BC;
const before = (d: ReadonlySet<string>) => adventureActive(d) &&
  !d.has('sea_core') &&
  !d.has('blackbeard_contract') &&
  dramaBriefed('blacksail', d, [B.observe, B.cut, B.b01]);
const after = (d: ReadonlySet<string>) => adventureActive(d) && d.has('sea_core');
const a = (chapter: string,
  x: Omit<FieldAction,
    'region' | 'chapter'>): FieldAction => ({ region: 'blacksail', chapter, gate: before, ...x });
export const BLACKSAIL_CHAPTER_ACTIONS: readonly FieldAction[] = [
  // B01 下水之前
  a('B01',
    {
      id: B.observe,
      near: 'disc_gallows',
      off: [-6, 8],
      label: ['吊装码头 · 看清绞盘、吊箱和巡逻', 'Crane dock · Read the winch, hanging crates and patrol'],
      line: ['药箱封条被撕了，熟悉的补给船员被赶向拍卖棚。找到被扣的补给船。',
        'The medicine seals are torn and the supply crew are herded toward the auction shed. Find the impounded supply boat.']
    }),
  a('B01', {
    id: B.cut, near: 'disc_gallows', off: [-10, 12], kind: 'shot', alt: 'b01_way', after: [B.observe],
    label: ['吊箱绳 · 切绳让货箱挡住海兵', 'Crate line · Drop the crate on the marines'],
    line: ['货箱砸进货道，海兵被隔在另一边。', 'The crate lands in the lane and cuts the marines off.']
  }),
  a('B01', {
    id: B.patrol, near: 'disc_gallows', off: [-4, 14], kind: 'fight', alt: 'b01_way', after: [B.observe],
    foes: [['musketeer', ['码头海兵', 'Dock marine']], ['lancer', ['货梯巡逻', 'Lift patrol']]],
    label: ['货梯 · 击退巡逻', 'Cargo lift · Drive off the patrol'],
    line: ['巡逻退开，货梯能走了。', 'The patrol falls back; the lift is clear.']
  }),
  a('B01', {
    id: B.tug, near: 'field_workboat_inspect', off: [-6, 0], any: [B.cut, B.patrol],
    label: ['仓顶 · 接住黑胡子甩来的拖船缆', 'Warehouse roof · Catch Blackbeard’s tow line'],
    line: ['黑胡子从仓顶落下，把缆绳甩给你：“抢药？老本行。”他给的是逃路，不是替你打完所有人。',
      'Blackbeard drops from the roof and throws you the line: “Stealing medicine? Old trade.” He offers a way out, not a fight won for you.']
  }),
  a('B01', {
    id: B.frame, near: 'adventure_harbor_relief_crossing', off: [-6, 6], kind: 'shot', after: [B.tug],
    label: ['桥下悬吊木架 · 射断，断开追兵的路', 'Hanging frame under the bridge · Shoot it to cut the pursuit'],
    line: ['木架砸在桥面，追兵的路线断开。拖船穿过桥下。',
      'The frame crashes onto the bridge and splits the pursuit. The tug slips under.']
  }),
  a('B01', {
    id: B.safehouse, near: 'disc_tavern_cellar', off: [-4, -3], after: [B.frame], adds: [B.b01],
    label: ['港口安全屋 · 开始追踪补给船员', 'Harbor safehouse · Track the supply crew'],
    line: ['大部分药粮在旗舰上，船员分散在港内。海务厅知道有人闯进来了，但不知道计划。',
      'Most of the supplies are on the flagship; the crew are scattered through the port. The harbor office knows someone got in, not what they plan.']
  }),
  // B02 船员不是战利品
  a('B02', {
    id: B.hook, near: 'field_wages_bench', off: [6, 4], kind: 'shot', alt: 'b02_way', after: [B.b01],
    label: ['梁架吊钩 · 射断，解开查封的承重绞盘', 'Rafter hook · Shoot it to free the seized winch'],
    line: ['吊钩落下，米拉的承重绞盘从查封里脱出来。', 'The hook drops and Mira’s load winch is free of the seizure.']
  }),
  a('B02', {
    id: B.hold, near: 'field_wages_bench', off: [8, -4], kind: 'fight', alt: 'b02_way', after: [B.b01],
    foes: [['musketeer', ['查封队', 'Seizure squad']], ['stalker', ['棚外打手', 'Shed bruiser']]],
    label: ['棚外 · 顶住一波短交火', 'Outside the shed · Hold one short firefight'],
    line: ['查封队退了，米拉自己把绞盘拆出来。她先要求送走两名不愿参战的工人。',
      'The seizure squad withdraws and Mira frees the winch herself. First she wants two workers who will not fight sent away.']
  }),
  a('B02',
    {
      id: B.tugPlan,
      near: 'field_wages_bench',
      off: [-6, 6],
      pick: 'b02_send',
      lock: B.sent,
      any: [B.hook, B.hold],
      label: ['把拖船交给两名工人', 'Give the tug to the two workers'],
      line: ['拖船归工人。黑胡子：“等船抢到手再说？”——不，现在。之后少一条水路捷径。',
        'The tug goes to the workers. Blackbeard: “Wait until we have the ship?” Not this time. You lose a water shortcut later.']
    }),
  a('B02',
    {
      id: B.landPlan,
      near: 'field_wages_divert',
      off: [-4, 4],
      pick: 'b02_send',
      lock: B.sent,
      any: [B.hook, B.hold],
      label: ['走私陆路 · 送工人去安全区', 'Smuggler’s path · Walk the workers to safety'],
      line: ['工人走陆路。路上有一段巡逻要你打断。', 'The workers take the land route. A patrol on the way needs breaking.']
    }),
  a('B02', {
    id: B.flag, near: 'field_wages_bench', off: [-9, 8], alt: 'b02_go', after: [B.tugPlan], adds: [B.sent],
    label: ['拖船 · 亲手摘下黑旗', 'The tug · Take down the black flag yourself'],
    line: ['黑旗摘下，工人才放心把拖船开走。', 'With the black flag down, the workers trust the tug enough to leave.']
  }),
  a('B02',
    {
      id: B.landPatrol,
      near: 'field_wages_divert',
      off: [-8, 8],
      kind: 'fight',
      alt: 'b02_go',
      after: [B.landPlan],
      adds: [B.sent],
      foes: [['lancer', ['陆路巡逻', 'Land patrol']], ['musketeer', ['巡逻射手', 'Patrol rifleman']]],
      label: ['陆路巡逻 · 打断它', 'Land patrol · Break it up'],
      line: ['巡逻散了，两名工人从走私路走到安全区。', 'The patrol breaks and the two workers reach safety along the smuggler’s path.']
    }),
  a('B02', {
    id: B.mira, near: 'field_wages_return', off: [3, -6], after: [B.sent], adds: [B.b02],
    label: ['米拉 · 守住自己的工位', 'Mira · Take her own station'],
    line: ['米拉把绞盘装回去，推开棚门：“上索道高台。旗号上白下蓝，看他们把药送进哪扇门。”',
      'Mira sets the winch back in its cradle and opens the shed. “Up to the cable lookout. White over blue. See which gate takes the medicine.”']
  }),
  // B03 看懂一场拍卖
  a('B03', {
    id: B.watch, near: 'disc_harbor_signal_deck', after: [B.b02],
    label: ['索道高台 · 辨认旧海关上白下蓝的旗号', 'Cable lookout · Sight white over blue at customs'],
    line: ['旧海关侧门挂着同样的旗号。药箱从那里进，抬箱的人却被留在门外。顺着检修路下坡，到侧门看拍卖单。',
      'The customs side gate flies the same two flags. Medicine goes through. The people who carried it stay outside. Follow the maintenance track down to read the auction list.']
  }),
  a('B03', {
    id: B.chest, near: 'disc_harbor_old_customs', off: [2, 0], after: [B.watch],
    label: ['拍卖台 · 那只金牙骷髅箱', 'Auction stand · The gold-tooth skull chest'],
    line: ['拍卖单把药和抬箱工分作两个批号。黑胡子指着金牙骷髅箱：“我的。”米拉把印着人名的半张单子折进他手里。',
      'The medicine and its carriers have separate lot numbers. Blackbeard taps the gold-tooth chest. “Mine.” Mira folds the half bearing the workers’ names into his hand.']
  }),
  a('B03',
    {
      id: B.inspect,
      near: 'disc_harbor_old_customs',
      off: [8, -4],
      pick: 'b03_route',
      lock: B.start,
      after: [B.chest],
      label: ['验货路线 · 追回原封条，随货梯进入', 'Inspector route · Recover the seal, ride the lift'],
      line: ['先到药舱；同伴要从另一个固定入口会合。',
        'You reach the medicine hold first; your companion joins from another fixed entrance.']
    }),
  a('B03',
    {
      id: B.repair,
      near: 'field_wages_bench',
      off: [10, -6],
      pick: 'b03_route',
      lock: B.start,
      after: [B.chest],
      label: ['维修路线 · 和米拉确定船体裂缝', 'Repair route · Find the hull crack with Mira'],
      line: ['维修滑道直达船骨，但没有甲板高处的视野。', 'The repair slip reaches the keel directly, without a view from the deck.']
    }),
  a('B03', {
    id: B.storm, near: 'disc_harbor_ropeway', off: [4, 4], pick: 'b03_route', lock: B.start, after: [B.chest],
    label: ['强登路线 · 调转吊臂搭板桥', 'Assault route · Swing the boom into a gangway'],
    line: ['同伴全程在侧，但第一场战斗的敌人更有准备。',
      'Your companion stays alongside, but the first fight is better prepared against you.']
  }),
  a('B03',
    {
      id: B.plan,
      near: 'disc_harbor_old_customs',
      off: [0, 9],
      any: [B.inspect, B.repair, B.storm],
      adds: [B.b03],
      label: ['计划桌 · 确认进旗舰的路', 'Plan table · Confirm the way aboard'],
      line: ['入口定了。真正点下“开始夺船”之前仍可换路；先把药送走。',
        'The way in is set. You can still change it until you start the heist. First, get the medicine out.']
    }),
  // B05 无人替你升旗 (after the existing B04 relief run)
  a('B05',
    {
      id: B.start,
      near: 'adventure_harbor_exit',
      off: [-6, 4],
      after: [B.b03],
      gate: d => before(d) &&
        harborReliefReady(d),
      label: ['开始夺船 · 从选定的入口登舰', 'Start the heist · Board by the chosen way'],
      line: ['计划提交。各自的入口不同，中段都汇进同一个三层货舱。',
        'The plan is committed. Each entrance differs; all meet in the same three-level hold.']
    }),
  a('B05', {
    id: B.holdFight, near: 'adventure_harbor_records', off: [-5, 4], kind: 'fight', after: [B.start],
    foes: [['musketeer', ['上层走廊射手', 'Upper gallery rifleman']],
    ['breaker', ['货舱重卫', 'Hold breaker']],
    ['stalker', ['舱底打手', 'Bilge bruiser']]],
    label: ['三层货舱 · 压住或穿过', 'Three-level hold · Suppress or push through'],
    line: ['货舱安静下来。被扣的人混在药品、木料和拍卖清单里——木匠、炮手、厨师都在。',
      'The hold goes quiet. The detained are listed among medicine, timber and auction lots: a carpenter, a gunner, a cook.']
  }),
  a('B05', {
    id: B.crew, near: 'adventure_harbor_records', off: [4, 5], after: [B.holdFight],
    label: ['解开被扣船员', 'Free the detained crew'],
    line: ['黑胡子把旧旗递给米拉：“叫弟兄们回到岗位。”她没接。两个人直接走向小艇。',
      'Blackbeard holds out the old flag to Mira: “Call the lads back to their posts.” She does not take it. Two of them walk straight to the boat.']
  }),
  a('B05', {
    id: B.boat, near: 'adventure_harbor_alarm', off: [-5, -3], after: [B.crew],
    label: ['小艇 · 先解开绳让他们走', 'The skiff · Untie it and let them go'],
    line: ['小艇离开。另一个人说愿意帮忙，但打完就走。黑胡子这才明白，拿回船不等于拿回船员。',
      'The skiff pulls away. Another says he will help, then leave. Blackbeard finally sees that taking the ship back is not taking the crew back.']
  }),
  a('B05', {
    id: B.trial, near: 'adventure_harbor_rigging', off: [5, 4], kind: 'work', seconds: 8, after: [B.boat],
    label: ['灯塔校准夹与牵引绞盘 · 坞内试航', 'Lighthouse clamp and tow winch · Dock trial'],
    line: ['旗舰沿导向索前后浮移，舰尾越过薄雾边缘，空试航艇跟着光带越界又被拉回。',
      'The flagship slides along its guide line, its stern past the mist edge; the empty trial boat follows the light out and is pulled back.']
  }),
  a('B05', {
    id: B.reef, near: 'adventure_harbor_exit', off: [6, -4], after: [B.trial], adds: [B.b05],
    label: ['试验礁座 · 拉艇绳验证窄口', 'Trial reef seat · Pull the boat line through the narrows'],
    line: ['固定船骨接上礁座，窄口一直畅通。梅瑞克在上层看见了，升起吊装架锁住旗舰，放出追船。',
      'With the hull seated on the reef, the narrows stay open. Meyrick saw it all from above; he raises the crane to lock the flagship and sends the chasers.']
  }),
  // B06 计划留在码头
  a('B06', {
    id: B.read, near: 'adventure_flagship_bearing', off: [-6, 4], after: [B.b05],
    label: ['吊臂平台 · 先读承重结构', 'Crane platform · Read the load path'],
    line: ['一处承重、一个锁扣：改变其中一个，再释放另一个。', 'One load path and one lock: change the first, then release the second.']
  }),
  a('B06', {
    id: B.snipers, near: 'adventure_flagship_bearing', off: [-8, -4], kind: 'fight', after: [B.read],
    foes: [['jaeger', ['高处狙击海兵', 'High marine sniper']], ['musketeer', ['吊臂射手', 'Crane rifleman']]],
    label: ['两名狙击海兵 · 清掉高处', 'Two marine snipers · Clear the high ground'],
    line: ['高处清了。最后一批补给船员正过侧舷，小艇出口被半落的吊桥压住。黑胡子自己撑住了外侧绞盘。',
      'The heights are clear. The last supply crew are crossing the side; the boat exit is pinned by a half-fallen bridge. Blackbeard holds the outer winch himself.']
  }),
  a('B06', {
    id: B.rigging, near: 'adventure_flagship_winch', off: [-6, 3], kind: 'shot', after: [B.snipers],
    label: ['侧舷 · 射断卡住吊桥的索具', 'Ship’s side · Shoot the jammed rigging'],
    line: ['吊桥松开，船员从小艇出口出去了。黑胡子却被挂在唯一的回船滑索上——他那只私藏箱也挂在那里。',
      'The bridge frees and the crew get out. Blackbeard is left on the only line back to the ship, his private chest hanging beside him.']
  }),
  a('B06', {
    id: B.treasure, near: 'adventure_flagship_collar', off: [-5, -3], kind: 'shot', after: [B.rigging],
    label: ['“割！是钱，不是人！” · 断掉宝箱索', '“Cut it! It’s money, not people!” · Cut the chest line'],
    line: ['宝箱落海，索道升起，黑胡子沿滑索回到船上。他失去的是私财和面子。',
      'The chest drops into the sea, the line lifts, and Blackbeard slides back aboard. He has lost his money and his pride.']
  }),
  a('B06',
    {
      id: B.mast,
      near: 'adventure_flagship_winch',
      off: [-8, -2],
      kind: 'work',
      seconds: 6,
      alt: 'b06_way',
      after: [B.treasure],
      label: ['转动绞盘 · 让旧桅杆落成斜桥', 'Turn the winch · Lower the old mast as a ramp'],
      line: ['旧桅杆斜着落下，成了回旗舰的桥。', 'The old mast tilts down into a bridge back to the flagship.']
    }),
  a('B06', {
    id: B.cannon, near: 'adventure_flagship_collar', off: [-8, 2], alt: 'b06_way', after: [B.treasure],
    label: ['炮口转向支架 · 更短但更危险的落点', 'Turn the gun on the bracket · Shorter, riskier drop'],
    line: ['一炮打断支架。落点更短，但甲板掩体少了一截。', 'One shot breaks the bracket. The drop is shorter, with less deck cover.']
  }),
  a('B06',
    {
      id: B.tow,
      near: 'adventure_harbor_exit',
      off: [0, -8],
      kind: 'shot',
      any: [B.mast, B.cannon],
      adds: [B.b06],
      label: ['最后一根拖曳缆 · 射断甩开追兵', 'Last tow cable · Shoot it to break away'],
      line: ['旗舰整个落进水里，浪拍上码头。最后一根缆断开，追兵被甩在后面。',
        'The whole flagship drops into the water and the wave slaps the pier. The last cable parts and the pursuers fall behind.']
    }),
  // B07 全港都看得见
  a('B07', {
    id: B.hooks, near: 'disc_flagship', off: [-4, 6], kind: 'shot', alt: 'b07_first', after: [B.b06],
    label: ['左舷 · 射断追船的登船钩', 'Port side · Shoot the boarding hooks'],
    line: ['登船钩断了，左船只能在远处换位。下一波从船尾上来。',
      'The hooks are cut; the port chaser has to reposition. The next wave comes over the stern.']
  }),
  a('B07', {
    id: B.foremast, near: 'disc_flagship', off: [4, 6], alt: 'b07_first', after: [B.b06],
    label: ['右舷侧炮 · 打断追船前桅', 'Starboard gun · Bring down the chaser’s foremast'],
    line: ['前桅倒下挡住左船炮口，追船撞上悬空残骸。现在可以短暂登上它。',
      'The foremast falls across the port chaser’s guns, and the chaser slams into floating wreckage. You can briefly board it now.']
  }),
  a('B07', {
    id: B.board, near: 'disc_flagship', off: [0, 10], kind: 'fight', optional: true, after: [B.foremast],
    foes: [['lancer', ['追船水手', 'Chaser deckhand']], ['powder', ['追船炮手', 'Chaser gunner']]],
    label: ['撞停的追船 · 短暂登船取修船工具', 'The stalled chaser · Board it for repair tools'],
    line: ['你带回一箱修船工具，后面的信号也断了。', 'You bring back a box of repair tools and cut its signal behind.']
  }),
  a('B07',
    {
      id: B.inner,
      near: 'map_flagship_inner_lane',
      off: [-3, -3],
      alt: 'b07_lane',
      any: [B.hooks, B.foremast],
      adds: [B.b07],
      label: ['礁口内线 · 短，但两侧都有炮线', 'Inner reef lane · Short, with guns on both sides'],
      line: ['内线穿过两侧炮线。甲板挨了几下，内舱还能走。',
        'The inner lane runs between both batteries. The deck takes hits; the inner passage still works.']
    }),
  a('B07',
    {
      id: B.outer,
      near: 'map_flagship_outer_lane',
      off: [3, 3],
      alt: 'b07_lane',
      any: [B.hooks, B.foremast],
      adds: [B.b07],
      label: ['礁口外线 · 长，有间歇的高桅障碍', 'Outer reef lane · Longer, with mast hazards'],
      line: ['外线绕开炮台，躲过一根倒桅。航段结束。',
        'The outer lane avoids the batteries and dodges a falling mast. The run is over.']
    }),
  // B08 最后一个船长
  a('B08', {
    id: B.boarded, near: 'sea_core', off: [5, -4], kind: 'fight', after: [B.b07],
    foes: [['lancer', ['梅瑞克的接舷兵', 'Meyrick’s boarder']],
    ['musketeer', ['快艇射手', 'Cutter rifleman']],
    ['shieldbearer', ['指挥台卫兵', 'Command-deck guard']]],
    label: ['接舷 · 挡住梅瑞克的快艇挂钩', 'Boarding · Stop Meyrick’s grapples'],
    line: ['接舷兵被推下船舷。梅瑞克亲自登上指挥台：“你也只想当唯一的船长。”',
      'The boarders go over the side. Meyrick climbs to the command deck himself: “You only want to be the one captain too.”']
  }),
  a('B08', {
    id: B.handover, near: 'sea_core', off: [-4, 4], gate: after,
    label: ['指挥台 · 黑胡子把旗杆掷给米拉', 'Command deck · Blackbeard throws the pole to Mira'],
    line: ['黑胡子把旗杆掷给米拉，让她继续操舵。梅瑞克的手下有一半放下了武器。',
      'Blackbeard tosses the pole to Mira and lets her keep the helm. Half of Meyrick’s crew lower their weapons.']
  }),
  a('B08',
    {
      id: B.supplies,
      near: 'adventure_harbor_records',
      off: [0, -6],
      gate: after,
      after: [B.handover],
      adds: [B.b08],
      label: ['剩余补给 · 当面交接', 'Remaining supplies · Hand them over in person'],
      line: ['剩下的主线补给搬上谷地的船。船怎么用，不会动这些补给。',
        'The remaining supplies go aboard for the Valley. Whatever the ship becomes, these stay safe.']
    }),
  // B09 这条海路属于谁
  a('B09', {
    id: B.walk, near: 'map_flagship_fixed_harbor', off: [-5, 3], gate: after, after: [B.b08],
    label: ['内港 · 走一圈，听船员说完', 'Inner harbor · Walk the ship, hear the crew out'],
    line: ['米拉摆出两种方案，埃利讲清各自的代价。黑胡子第一次没有抢话。到公开班次台做决定。',
      'Mira lays out two plans and Eli explains what each costs. For once Blackbeard does not cut in. Decide at the public schedule board.']
  }),
  a('B09',
    {
      id: B.cast,
      near: 'adventure_harbor_exit',
      off: [-3, -6],
      gate: after,
      alt: 'b09_end',
      after: [B.walk, FLAGSHIP_NAV.shared],
      adds: [B.b09],
      label: ['最后一根缆绳 · 让民船跟着出港', 'The last mooring line · Let the town boats follow'],
      line: ['你解开最后一根缆。下一班民船跟着旗舰出港，船上没有黑胡子。排班表钉在码头上。',
        'You cast off the last line. The next town boat follows the flagship out, without Blackbeard aboard. The schedule is nailed to the pier.']
    }),
  a('B09',
    {
      id: B.sign,
      near: 'adventure_harbor_rigging',
      off: [-4, -6],
      gate: after,
      alt: 'b09_end',
      after: [B.walk, FLAGSHIP_NAV.fixed],
      adds: [B.b09],
      label: ['船首旧牌 · 挂到公共码头入口', 'The old bow plate · Hang it at the public pier'],
      line: ['旧船名挂到新码头入口。完整船骨守住常开的窄口，小船自己进出。远岛重载要等新船。',
        'The old name hangs over the new pier. The hull holds the narrows open and small boats come and go. Heavy runs to far islands wait for new ships.']
    }),
];
/** A save already past the flagship records before these chapters existed keeps its old route. */
export const blacksailChaptersRequired = (d: ReadonlySet<string>) => before(d) &&
  (d.has(B.observe) ||
    !d.has(ADVENTURE.records));
export const BLACKSAIL_CHAPTERS: FieldChapterContent = {
  set: {
    region: 'blacksail',
    title: ['黑帆尽头 · 为愿意出海的人夺回航路', 'Black Sail · Take the Sea Road Back for Those Who Sail'],
    actions: BLACKSAIL_CHAPTER_ACTIONS
  },
  props: [
    { at: B.cut, off: [0, 5.5, 0], size: [.1, 2.4, .1], color: 0xb7a578, target: B.cut },
    {
      at: B.cut,
      off: [0, 3.5, 0],
      size: [1.4, 1.2, 1.4],
      color: 0x7c5c38,
      moved: { when: B.cut, off: [0, .6, 2], rot: [0, .4, 0] }
    },
    { at: B.frame, off: [0, 4.5, 0], size: [3, .35, .35], color: 0x5b4229, target: B.frame },
    {
      at: B.frame,
      off: [0, .3, 1.5],
      size: [3, .35, .35],
      color: 0x4a3622,
      rot: [0, .8, 0],
      show: d => d.has(B.frame)
    },
    {
      at: B.tug,
      off: [2.5, -.4, 3],
      size: [1.8, .7, 4.5],
      color: 0x6e5238,
      show: d => !d.has(B.tugPlan) ||
        !d.has(B.sent)
    },
    { at: B.hook, off: [0, 4.2, 0], size: [.35, .5, .35], color: 0x7f7a70, target: B.hook },
    { at: B.flag, off: [0, 2.6, 0], size: [.07, 3.2, .07], color: 0x5b4632 },
    { at: B.flag, off: [.6, 3.7, 0], size: [1.1, .7, .03], color: 0x111111, show: d => !d.has(B.flag) },
    { at: B.watch, off: [1, 1, 0], size: [1.4, .1, .9], color: 0xd8c8a0, show: d => d.has(B.watch) },
    { at: B.chest, off: [1.5, .45, 0], size: [.9, .6, .6], color: 0x6b4a1e },
    { at: B.chest, off: [1.5, .78, 0], size: [.25, .12, .05], color: 0xe6c35a },
    { at: B.plan, off: [1, .85, 0], size: [1.8, .1, 1.1], color: 0x7a5a38 },
    {
      at: B.boat,
      off: [2.5, -.5, 0],
      size: [1.4, .6, 3.6],
      color: 0x6e5238,
      moved: { when: B.boat, off: [10, -.5, 6], rot: [0, .5, 0] }
    },
    { at: B.trial, off: [1.4, .6, 0], size: [.9, .9, .9], color: 0x5e5a52 },
    { at: B.rigging, off: [0, 5, 0], size: [.12, 2.6, .12], color: 0xb7a578, target: B.rigging },
    { at: B.treasure, off: [0, 4.6, 0], size: [.1, 1.8, .1], color: 0xb7a578, target: B.treasure },
    {
      at: B.treasure,
      off: [0, 3.4, 0],
      size: [.9, .6, .6],
      color: 0x6b4a1e,
      moved: { when: B.treasure, off: [0, -3, 3] }
    },
    {
      at: B.mast,
      off: [0, 4, -2],
      size: [.5, 8, .5],
      color: 0x5a4430,
      moved: { when: B.mast, off: [0, 1.6, -4], rot: [1.2, 0, 0] },
      glide: B.mast
    },
    { at: B.tow, off: [0, 2.2, 0], size: [.14, .14, 6], color: 0xb7a578, target: B.tow },
    { at: B.hooks, off: [-1.5, 1.3, 0], size: [.3, .5, .3], color: 0x6f6b62, target: B.hooks },
    // B07 chase: port chaser on grapples, starboard chaser with its foremast; both ride beside the flagship.
    {
      at: B.hooks,
      off: [-10, -.4, 0],
      size: [3.2, 1.6, 10],
      color: 0x2e2a26,
      model: 'chaser',
      show: d => d.has(B.b06) &&
        !d.has(B.b07),
      moved: { when: B.hooks, off: [-20, -.4, 9], rot: [0, .35, 0] }
    },
    {
      at: B.hooks,
      off: [-5.5, .9, 0],
      size: [8, .06, .06],
      color: 0xb7a578,
      show: d => d.has(B.b06) &&
        !d.has(B.hooks) &&
        !d.has(B.b07)
    },
    {
      at: B.foremast,
      off: [10, -.4, 0],
      size: [3.2, 1.6, 10],
      color: 0x2e2a26,
      model: 'chaser',
      show: d => d.has(B.b06) &&
        !d.has(B.b07),
      moved: { when: B.foremast, off: [13, -.6, 7], rot: [.08, -.3, .12] }
    },
    {
      at: B.foremast,
      off: [10, 4.2, 2],
      size: [.35, 8, .35],
      color: 0x5a4430,
      show: d => d.has(B.b06) &&
        !d.has(B.b07),
      moved: { when: B.foremast, off: [12, 1.2, 7], rot: [0, 0, 1.25] }
    },
    {
      at: B.board,
      off: [9, 2, 10],
      size: [4, 2.5, 3],
      color: 0x4a4038,
      show: d => d.has(B.foremast) &&
        !d.has(B.b07)
    },
    { at: B.cast, off: [1, .4, 0], size: [.25, .8, .25], color: 0x4a3a2a },
    { at: B.sign, off: [0, 3, -1], size: [2.4, .6, .1], color: 0x7a5a38, show: d => d.has(B.sign) },
  ],
  actors: [
    {
      id: 'b_supply_crew', role: ['补给船员 · 木匠', 'Supply crew · Carpenter'], coat: 0x6a5a48,
      place: d => d.has(B.b09) ? [B.walk, 2, 2] : d.has(B.crew) ? [B.boat, 2, -1] : d.has(B.holdFight) ? [B.crew, 1, 1] : d.has(B.b02) &&
        !d.has(B.start) ? [B.chest, -4, 0] : d.has(B.observe) &&
          !d.has(B.b01) ? [B.observe, 3, 3] : null
    },
    {
      id: 'b_worker_a', role: ['修船棚工人', 'Shipyard worker'], coat: 0x7d6a50,
      place: d => d.has(B.sent) ? (d.has(B.tugPlan) ? [B.flag, 4, 3] : [B.landPatrol, 3, 4]) : d.has(B.b01) ? [B.tugPlan, 1, 2] : null
    },
    {
      id: 'b_auction_clerk', role: ['拍卖验货员', 'Auction inspector'], coat: 0x2f3a4a,
      place: d => d.has(B.b02) && !d.has(B.start) ? [B.inspect, 1, 2] : null
    },
    {
      id: 'b_town_pilot', role: ['港民 · 小船船主', 'Harbor resident · Small-boat owner'], coat: 0x3d6a6a,
      place: d => d.has(B.b09) ? (d.has(B.cast) ? [B.cast, 2, 2] : [B.sign, 2, 2]) : d.has(B.walk) ? [B.walk, -2, 2] : null
    },
  ],
};
