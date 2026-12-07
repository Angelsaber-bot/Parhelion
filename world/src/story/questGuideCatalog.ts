import { VALLEY_INVESTIGATIONS, VALLEY_INVESTIGATION_STEPS } from './valleyInvestigations';
import { VALLEY_COMMUNITY, VALLEY_COMMUNITY_STEPS } from './valleyCommunity';
import { FIELD_SIDE_STEPS, FIELD_SIDE_STORIES, fieldSideNext } from './fieldSideStories';
import { CULTURAL_STEPS, CULTURAL_STORIES, culturalStoryNext } from './realmCulturalStories';
import { EGYPT_GAUGE, EGYPT_GAUGE_BY_ID, EGYPT_GAUGE_STEPS, EGYPT_GAUGE_TITLE, EGYPT_WATER_RECORD, egyptGaugeNext } from './egyptGauge';
import { MODEL_CLAIM_POINTS } from '../companions/modelClaimPoints';
import { PACT_TITLE, pactOfClaim, pactStep } from './servantPacts';
import { PARALLAX, PARALLAX_LABELS, parallaxGuide } from './parallaxSurvey';
import {RESIDENT_ACTIONS} from './residentEventRules';
import {adventureActive,getAdventureGuide} from './openWorldCampaign';
import {dramaActive,JOURNEY_CAST} from './journeyDrama';
import {ADVENTURE_ACTIONS} from './adventureSites';
import { KINGDOM_GATE, gateGuide } from './kingdomGate';
import type {Layout,Marker} from '../core/types';
import type {Localized,RegionId} from '../settlements/types';
import {TEXT_PAIRS} from '../../../shared-client/locales';
import {localizedChinese} from '../../../shared-client/i18n';
import {regionAt} from '../map/regions';
import {isCampaignRegion,type WorldRegionId} from '../core/regionIdentity';
import {EXPANSION_PLANS} from '../map/worldPlan';
import {ORLEANS_WORK_ACTIONS} from '../map/orleansWorks';
import {HOME_CIVIC_ACTIONS,HOME_CIVIC,homeCivicGuide} from '../map/homeActivities';
import {HOME_ACTIONS} from '../map/homePlan';
import {ERA_IDS,ERA_STORIES,ERA_OPTIONALS,ERA_KNIGHT_DEFEATED,getEraStoryGuide,getEraBossRequirements,isEraCoreCleared} from './eraStories';
import {getValleyStoryGuide,VALLEY_STORY} from './valleyStory';
import {getCampaignClosureState,CAMPAIGN_CLOSURE} from './campaignClosure';
import {COMPACT_RELAY,COMPACT_RELAY_TITLE,getCompactRelayGuide,getCompactRelayState,type CompactRelayContext} from './compactRelayCampaign';
import { fieldChapterGuide, type FieldChapterSet } from './fieldChapters';

export type QuestCategory='main'|'side'|'discovery';
export type QuestPoint=[number,number,number];
export interface QuestGuide {
 title:Localized; text:Localized; targetId:string; targetKind:'marker'|'npc'|'enemy';
 region:WorldRegionId; position:QuestPoint; targetLabel:Localized; prerequisite?:Localized;
}
export interface QuestEntry {
 id:string; region:WorldRegionId; category:QuestCategory; title:Localized;
 complete:boolean; guide:QuestGuide|null; unavailable?:Localized;
 /** Only an actually earned permanent service may remain trackable after completion. */
 trackWhenComplete?:boolean; trackLabel?:Localized;
}
export interface QuestGuideContext { dryCrossing?:boolean; mounted?:boolean; compactRelay?:CompactRelayContext; homeCarrying?:boolean; }
export interface QuestCatalogInput {
 markers:readonly Marker[];
 objectives:readonly {region:string;objective:Layout['objective']}[];
 npcs:readonly {id:string;region:RegionId;position:QuestPoint;label?:Localized}[];
 enemies?:readonly {id:string;region:RegionId;position:QuestPoint;label:Localized}[];
 fieldChapters?: readonly FieldChapterSet[];
}
const translations=new Map<string,string>(TEXT_PAIRS);
const pair=(text:string):Localized=>{
 const numbered=/^(.*?)( \d+)$/.exec(text);
 const english = translations.get(text) ?? (numbered && translations.has(numbered[1]) ? translations.get(numbered[1])! + numbered[2] : undefined);
 return [localizedChinese(text), english ?? (/\p{Script=Han}/u.test(text) ? 'Follow the marked objective' : text)];
};
const specialLabels=new Map<string,Localized>([
 ...Array.from(VALLEY_COMMUNITY_STEPS, ([id, step]): [string, Localized] => [id, step.label]),
 ...Array.from(VALLEY_INVESTIGATION_STEPS, ([id, step]): [string, Localized] => [id, step.label]),
 ...Array.from(FIELD_SIDE_STEPS, ([id, step]): [string, Localized] => [id, step.label]),
 ...Array.from(CULTURAL_STEPS, ([id, step]): [string, Localized] => [id, step.label]),
 ...EGYPT_GAUGE_STEPS.map(step => [step.id, [...step.label]] as [string, Localized]),
 ...MODEL_CLAIM_POINTS.map(point=>[point.marker.id,point.label] as [string,Localized]),
 ...HOME_CIVIC_ACTIONS.map(a=>[a.id,a.label] as [string,Localized]),
 ...HOME_ACTIONS.map(a=>[a.id,[a.label[0],a.label[1]]] as [string,Localized]),
 ...ORLEANS_WORK_ACTIONS.map(a=>[a.id,a.label] as [string,Localized]),
 ...EXPANSION_PLANS.flatMap(plan=>plan.sites.map(site=>[`${plan.id}_${site.id}`,[site.name,site.nameEn]] as [string,Localized])),
 ['orleans_belfry_view',['钟楼三面眺廊','Belfry viewing gallery']],
 ...PARALLAX_LABELS.map(([id,label])=>[id,label] as [string,Localized]),
 ...RESIDENT_ACTIONS.map(a=>[a.id,a.label] as [string,Localized]),
 ...ADVENTURE_ACTIONS.map(a=>[a.id,a.label] as [string,Localized]),
 [KINGDOM_GATE.entry,['城门告示 · 打开归路','Gate notice · Open the Way Home']],
 [KINGDOM_GATE.latch,['金色旧锁','Gold latch']],
 [KINGDOM_GATE.winch,['城门绞盘','Gate winch']],
 [KINGDOM_GATE.service,['归人补给点','Returners’ supply point']],
 [COMPACT_RELAY.entry,['突破演练入口','Breach exercise entrance']],
 [COMPACT_RELAY.controller,['训练联络控制柜','Training relay cabinet']],
 [COMPACT_RELAY.deployment,['前沿部署板','Forward deployment board']],
 [VALLEY_STORY.npc,['驻地记录员','Residence Archivist']],
 [VALLEY_STORY.discovery,['检修侧门手动锁扣','Maintenance side-door latch']],
 ...ERA_IDS.map(region=>[ERA_OPTIONALS[region].id,ERA_OPTIONALS[region].label] as [string,Localized]),
]);
const REGIONS:readonly RegionId[]=['alpha','britain','blacksail','winter','kyoto'];
export const QUEST_REGION_NAMES:Record<WorldRegionId,Localized>={alpha:['幻日谷','Parhelion Valley'],home:['主角城镇','Home Town'],britain:['落日王国','Sunset Kingdom'],blacksail:['黑帆尽头','Black Sail’s End'],winter:['永冬之城','Winter City'],kyoto:['业火京都','Kyoto Ablaze'],orleans:['奥尔良','Orleans'],egypt:['古埃及','Solar Egypt'],qin:['秦帝国','Qin Empire']};
const OPTIONAL_CHAINS:readonly {id:string;region:RegionId;title:Localized;flags:readonly string[]}[]=[
 {id:'oath-camp',region:'britain',title:['可选 · 誓约营地碎片','Optional · Oath camp fragment'],flags:['camp_dummy_1','camp_dummy_2','camp_dummy_3','shard_camp']},
 {id:'oath-tower',region:'britain',title:['可选 · 王座碎片','Optional · Throne fragment'],flags:['shard_tower']},
 {id:'oath-table',region:'britain',title:['可选 · 圆桌三盏火与碎片','Optional · Three hearths and the Round Table fragment'],flags:['hall_brazier_1','hall_brazier_2','hall_brazier_3','shard_table']},
 {id:'sea-powder',region:'blacksail',title:['可选 · 火药碎片','Optional · Powder fragment'],flags:['shard_powder']},
 {id:'sea-compass',region:'blacksail',title:['可选 · 罗盘碎片','Optional · Compass fragment'],flags:['shard_compass']},
 {id:'sea-treasure',region:'blacksail',title:['可选 · 三张藏宝图与宝藏','Optional · Three map pieces and the treasure'],flags:['map_piece_1','map_piece_2','map_piece_3','shard_treasure']},
 {id:'winter-eagle',region:'winter',title:['可选 · 鹰旗碎片','Optional · Eagle fragment'],flags:['shard_eagle']},
 {id:'winter-bell',region:'winter',title:['可选 · 钟声碎片','Optional · Bell fragment'],flags:['shard_bell']},
 {id:'winter-frost',region:'winter',title:['可选 · 霜封与霜晶碎片','Optional · Frost seals and crystal fragment'],flags:['frost_seal_1','frost_seal_2','frost_seal_3','shard_frost']},
 {id:'kyoto-gold',region:'kyoto',title:['可选 · 金阁碎片','Optional · Golden Pavilion fragment'],flags:['shard_kinkaku']},
 {id:'kyoto-stage',region:'kyoto',title:['可选 · 清水舞台碎片','Optional · Kiyomizu stage fragment'],flags:['shard_kiyomizu']},
 {id:'kyoto-banner',region:'kyoto',title:['可选 · 桔梗碎片','Optional · Bellflower fragment'],flags:['shard_kikyo']},
];
const unavailable:Localized=['目标暂不可定位；任务记录未改变。','Target is currently unavailable; no quest progress has changed.'];
/** Read-only projection of real saved facts. It never starts combat, grants travel,
 * claims proximity completion, or revives obsolete shard prerequisites. */
export function createQuestGuideCatalog(input:QuestCatalogInput){
 const markers=new Map(input.markers.map(m=>[m.id,m]));
 const npcs=new Map(input.npcs.map(n=>[n.id,n]));
 const enemies=new Map((input.enemies??[]).map(n=>[n.id,n]));
 const objectives=new Map(input.objectives.map(o=>[o.region,o.objective]));
 const fieldChapters = new Map(input.fieldChapters?.map(set => [set.region, set]));
 const fieldActions = new Map(input.fieldChapters?.flatMap(set => set.actions.map(action => [action.id, action] as const)));
 const point=(id:string):Pick<QuestGuide,'targetKind'|'region'|'position'|'targetLabel'>|null=>{
  const npc=npcs.get(id);if(npc&&!npc.position.every(Number.isFinite))return null;if(npc)return{targetKind:'npc',region:npc.region,position:[...npc.position],targetLabel:npc.label??specialLabels.get(id)??pair(id)};
  const enemy=enemies.get(id);if(enemy&&!enemy.position.every(Number.isFinite))return null;if(enemy)return{targetKind:'enemy',region:enemy.region,position:[...enemy.position],targetLabel:enemy.label};
  const marker=markers.get(id);if(marker&&!marker.p.every(Number.isFinite))return null;const region=marker&&regionAt(marker.p[0],marker.p[2]).id;return marker&&region&&(isCampaignRegion(region)||MODEL_CLAIM_POINTS.some(point=>point.marker.id===id)||marker.type==='discovery'||EGYPT_GAUGE_BY_ID.has(id)||FIELD_SIDE_STEPS.has(id)||CULTURAL_STEPS.has(id)||ORLEANS_WORK_ACTIONS.some(a=>a.id===id)||HOME_CIVIC_ACTIONS.some(a=>a.id===id)||HOME_ACTIONS.some(a=>a.id===id))?{targetKind:'marker',region,position:[...marker.p],targetLabel:fieldActions.get(id)?.label??specialLabels.get(id)??pair(marker.label)}:null;
 };
 const instruction=(id:string):Localized=>{
  const marker=markers.get(id),label=specialLabels.get(id)??(marker?pair(marker.label):pair(id));
  if(id.startsWith('ghost_boat_'))return['留在要塞炮位，用大炮击破这艘幽灵艇；不要游向目标。','Stay at the fort cannon and destroy this ghost boat; do not swim to it.'];
  if(marker?.type==='objective')return[`瞄准并射击：${label[0]}。`,`Aim and shoot: ${label[1]}.`];
  if(marker?.type==='discovery')return[`靠近探索地点：${label[0]}；到达范围后自动记录。`,`Approach the discovery: ${label[1]}; entering its radius records it automatically.`];
  return[`到现场站稳，交互：${label[0]}。`,`Stand at the site and interact: ${label[1]}.`];
 };
 const guide=(title:Localized,text:Localized,id:string,done:ReadonlySet<string>,context:QuestGuideContext={},seen=new Set<string>()):QuestGuide|null=>{
  if(seen.has(id))return null;seen.add(id);
  const marker=markers.get(id);
  const requires=marker?(getEraBossRequirements(id,done)??marker.requires??[]):[];
  const missing=requires.find(flag=>!done.has(flag));
  if(missing){const next=guide(title,instruction(missing),missing,done,context,seen);return next?{...next,prerequisite:[`先完成前置，才能操作「${pair(marker!.label)[0]}」。`,`Complete this prerequisite before using “${pair(marker!.label)[1]}”.`]}:null;}
  if(marker?.type==='objective'&&!done.has('armory_rack')){
   const next=guide(title,['先到枪械工坊领取武器，再回来射击目标。','Collect equipment at the armory before shooting the target.'],'armory_rack',done,context,seen);
   return next?{...next,prerequisite:['射击需要先领取装备。','Shooting requires equipment first.']}:null;
  }
  if(id.startsWith('ghost_boat_')&&!context.mounted){
   const next=guide(title,['到要塞大炮交互进入炮位，再瞄准幽灵艇；步枪无法代替重炮。','Interact with the fort cannon, then aim at the ghost boats; a rifle cannot replace the cannon.'],'fort_cannon',done,context,seen);
   return next?{...next,prerequisite:['幽灵艇必须用要塞大炮击破。','Ghost boats require the fort cannon.']}:null;
  }
  const target=point(id);return target?{title,text:[...text],targetId:id,...target}:null;
 };
 const build=(done:ReadonlySet<string>,found:ReadonlySet<string>,context:QuestGuideContext={}):QuestEntry[]=>{
  const entries:QuestEntry[]=[];
  const add=(id:string,region:WorldRegionId,category:QuestCategory,title:Localized,complete:boolean,next:QuestGuide|null)=>entries.push({id,region,category,title,complete,guide:complete?null:next,...(!complete&&!next?{unavailable}: {})});
  const inAdventure = adventureActive(done);
  const activeAdventureGuide = (region: RegionId) => {
   const set = fieldChapters.get(region);
   const action = set && fieldChapterGuide(set, done);
   if (action && markers.has(action.id)) {
    const title: Localized = [`${action.chapter} · ${set.title[0]}`, `${action.chapter} · ${set.title[1]}`];
    return { title, text: action.label, targetId: action.id };
   }
   return getAdventureGuide(region, done);
  };
  for(const region of REGIONS){
   if(region==='alpha'){
    const objective=objectives.get(region),title:Localized=['幻日谷 · 重启幻日塔','Parhelion Valley · Restart the tower'];
    if(inAdventure){
     const adventure = activeAdventureGuide(region);
     add('main:alpha',region,'main',adventure?.title??['让明天继续','Let Tomorrow Continue'],!adventure,adventure?guide(adventure.title,adventure.text,adventure.targetId,done,context):null);
     continue;
    }
    const intro=getValleyStoryGuide(done),step=objective?.steps.find(s=>s.done.some(id=>!done.has(id)));
    const id=step?.done.find(id=>!done.has(id));
    add('main:alpha',region,'main',title,!!objective&&!intro&&!step,intro?guide(title,intro.text,intro.targetId,done,context):id?guide(title,pair(step!.text),id,done,context):null);
   }else{
    const adventure = inAdventure ? activeAdventureGuide(region) : null;
    const next = inAdventure ? adventure : getEraStoryGuide(region,done);
    const title = adventure?.title ?? (dramaActive(done) ? JOURNEY_CAST[region].chapter : ERA_STORIES[region].title);
    add(`main:${region}`,region,'main',title,!next,next?guide(title,next.text,next.targetId,done,context):null);
   }
  }
  // Jeanne, Ozymandias and Qin Shi Huang join through contract arcs of their own (servantPacts.ts), on the main line.
  for(const claim of MODEL_CLAIM_POINTS){
   const pact=pactOfClaim(claim.marker.id);
   if(!pact||!markers.has(claim.marker.id))continue;
   const step=pactStep(pact,done),complete=!step,title=PACT_TITLE[pact];
   const next=step?.target?guide(title,step.text,step.target,done,context):null;
   entries.push({id:`main:pact-${pact}`,region:claim.region,category:'main',title,
    complete,guide:complete?null:next,...(!next&&!complete?{unavailable:step!.text}:{})});
  }
  if (done.has(EGYPT_WATER_RECORD) && markers.has(EGYPT_GAUGE.trace)) {
   const step = egyptGaugeNext(done);
   add('side:egypt-second-mark', 'egypt', 'side', EGYPT_GAUGE_TITLE, done.has(EGYPT_GAUGE.report),
    step ? guide(EGYPT_GAUGE_TITLE, [...step.hint], step.id, done, context) : null);
  }
  for (const quest of VALLEY_COMMUNITY) {
   if ((quest.opensWith && !done.has(quest.opensWith)) || !quest.steps.every(step => markers.has(step.id))) continue;
   const next = quest.steps.find(step => !done.has(step.id));
   add(`side:${quest.id}`, 'alpha', 'side', quest.title, done.has(quest.terminal),
    next ? guide(quest.title, next.label, next.id, done, context) : null);
  }
  for (const chain of VALLEY_INVESTIGATIONS) {
   if (!chain.steps.every(step => markers.has(step.id))) continue;
   const next = chain.steps.find(step => !done.has(step.id));
   add(`side:${chain.id}`, 'alpha', 'side', chain.title, !next,
    next ? guide(chain.title, next.label, next.id, done, context) : null);
  }
  for (const story of FIELD_SIDE_STORIES) {
   if (!story.available(done) || !story.steps.every(step => markers.has(step.id))) continue;
   const step = fieldSideNext(story, done);
   add(`side:${story.id}`, story.region, 'side', story.title, done.has(story.steps.at(-1)!.id),
    step ? guide(story.title, step.hint, step.id, done, context) : null);
  }
  for (const story of CULTURAL_STORIES) {
   if (!done.has(story.opensWith) || !markers.has(story.steps[0].id)) continue;
   const step = culturalStoryNext(story, done);
   add(`side:${story.id}`, story.region, 'side', story.title, !step,
    step ? guide(story.title, step.hint, step.id, done, context) : null);
  }
  for(const action of ORLEANS_WORK_ACTIONS){if(markers.has(action.id))add(`side:${action.id}`,'orleans','side',action.label,done.has(action.flag),guide(action.label,action.hint,action.id,done,context));}
  if(markers.has('home_notice')){
   const title:Localized=['归乡镇 · 把日子接起来','Homeward Town · Everyday Connections'];
   add('side:home-civic','home','side',title,done.has(HOME_CIVIC.complete),guide(title,['到广场接下四件小事，逐项完成后亲自回报。','Accept the four town jobs at the square and report after completing them.'],homeCivicGuide(done,context.homeCarrying),done,context));
   for(const action of HOME_CIVIC_ACTIONS.filter(a=>a.flag)){if(markers.has(action.id))add(`side:${action.id}`,'home','side',action.label,done.has(action.flag!),guide(action.label,action.hint,action.id,done,context));}
   if(done.has('saber_contract')){const label:Localized=['归乡公馆 · 欢迎阿尔托莉雅回家','Homeward House · Welcome Saber Home'];const id=done.has('home_saber_invited')?'home_saber_talk':'home_register';add('side:home-saber','home','side',label,done.has('home_saber_welcome'),guide(label,['在公馆登记入住，收回同行召唤后亲自与阿尔托莉雅交谈。','Invite Saber at the guest book, recall her as a companion, then welcome her in person.'],id,done,context));}
  }
  if(markers.has(PARALLAX.board)){const next=parallaxGuide(done);add(PARALLAX.quest,'alpha','side',PARALLAX.title,done.has(PARALLAX.complete),next?guide(PARALLAX.title,next.text,next.targetId,done,context):null);}
  const gateNext=gateGuide(done),gateTitle:Localized=['王城 · 打开归路','Kingdom · Open the Way Home'];
  add('side:kingdom-gate','britain','side',gateTitle,done.has(KINGDOM_GATE.rescued),gateNext?guide(gateTitle,gateNext.text,gateNext.targetId,done,context):null);
  for(const action of ADVENTURE_ACTIONS.filter(a=>a.id==='adventure_kingdom_abbey'||a.id==='adventure_kyoto_water'||a.id.startsWith('adventure_home_'))){const complete=!!action.flag&&done.has(action.flag);add(`side:${action.id}`,action.region,'side',action.label,complete,guide(action.label,action.hint??['到现场操作，改变通路或使用已经恢复的服务。','Work at the site to change a route or use a restored service.'],action.id,done,context));}
  const horseTitle:Localized=['闲游 · 白马去哪了','Leisure · Where is the white horse?'];
  add('side:horse-search','winter','side',horseTitle,done.has('resident_winter_horse_found'),guide(horseTitle,['沿营地蹄印找到吃草的白马；不会更换同行从者。','Follow the camp hoofprints to the grazing horse; your companion stays selected.'],done.has('resident_winter_horse_trail')?'resident_winter_horse':'resident_winter_hoofprints',done,context));
  const crossingTitle:Localized=['闲游 · 不湿鞋过河','Leisure · A dry-shoe crossing'];
  add('side:dry-shoes','kyoto','side',crossingTitle,done.has('resident_kyoto_dry_shoes'),guide(crossingTitle,['从西岸起点发起挑战，沿跳石或借风到对岸，再在终点交互。离开河道或落水即可重来。','Start on the west bank, cross by stones or glide, then interact at the finish. Restart if you leave the stretch or touch water.'],context.dryCrossing?'resident_kyoto_cross_finish':'resident_kyoto_cross_start',done,context));
  const compact=getCompactRelayState(done,context.compactRelay),compactGuide=getCompactRelayGuide(done,context.compactRelay);
  const compactTarget=guide(compactGuide.title,compactGuide.text,compactGuide.targetId,done,context);
  entries.push({id:'main:compact-relay',region:'alpha',category:'main',title:COMPACT_RELAY_TITLE,complete:compact.complete,guide:compactTarget,
   ...(compact.complete?{trackWhenComplete:true,trackLabel:compact.active?['追踪本场演练','Track this exercise'] as Localized:['前往部署板','Go to deployment board'] as Localized}:{}),
   ...(!compactTarget?{unavailable}: {})});
  const valley=getValleyStoryGuide(done),valleyTitle:Localized=['生活馆记录员 · 留一盏灯','Residence Archivist · A Light to Return To'];
  add('side:valley-record','alpha','side',valleyTitle,!valley,valley?guide(valleyTitle,valley.text,valley.targetId,done,context):null);
  // The maintenance note is an interactable done flag, not a found discovery.
  const noteTitle:Localized=['可选 · 观测所检修路线笔记','Optional · Observatory maintenance route note'];
  add('side:valley-note','alpha','side',noteTitle,done.has(VALLEY_STORY.discovery),guide(noteTitle,instruction(VALLEY_STORY.discovery),VALLEY_STORY.discovery,done,context));
  for(const region of ERA_IDS){const def=ERA_OPTIONALS[region];add(`side:${def.id}`,region,'side',def.label,done.has(def.id),guide(def.label,instruction(def.id),def.id,done,context));}
  const knightTitle:Localized=['可选试炼 · 失誓骑士','Optional Trial · Oathless Knight'];
  const knightReady=done.has(ERA_OPTIONALS.britain.id);
  add('side:oath-knight','britain','side',knightTitle,done.has(ERA_KNIGHT_DEFEATED),guide(knightTitle,knightReady?['迎战失誓骑士；避开横扫，等收剑后反击。未出现时回铭牌交互接下试炼。','Face the Oathless Knight; evade the sweep and punish recovery. If absent, interact with the memorial to start the trial.']:['先擦亮旧誓铭牌，现场交互接下试炼。','Restore the oath memorial and interact there to start the trial.'],knightReady&&enemies.has('elite_oath_knight')?'elite_oath_knight':ERA_OPTIONALS.britain.id,done,context));
  for(const chain of OPTIONAL_CHAINS){
   // A collected reward is authoritative even if an old save lacks its setup flags.
   const complete=done.has(chain.flags[chain.flags.length-1]);const id=chain.flags.find(id=>!done.has(id));
   // Preserve authored approach hints for a genuine single-step destination
   // (e.g. the Golden Pavilion stepping stones). Do not repeat already-finished
   // multi-step instructions or copy obsolete main-story prerequisite chains.
   const approach=objectives.get(chain.region)?.steps.find(step=>step.done.length===1&&step.done[0]===id);
   add(`side:${chain.id}`,chain.region,'side',chain.title,complete,id?guide(chain.title,approach?pair(approach.text):instruction(id),id,done,context):null);
  }
  const closure=getCampaignClosureState(done),closureTitle:Localized=['可选收束 · 灯火相连','Optional Epilogue · Lights Connected'];
  const missingEra=ERA_IDS.find(region=>!isEraCoreCleared(ERA_STORIES[region].core,done));
  let closing:QuestGuide|null=null;
  if(closure.stage==='ready')closing=guide(closureTitle,['回观测所终端，记录四处时层的旅程。','Return to the Observatory terminal to record the four-era journey.'],CAMPAIGN_CLOSURE.terminal,done,context);
  else if(missingEra){const next=getEraStoryGuide(missingEra,done);if(next)closing=guide(closureTitle,next.text,next.targetId,done,context);if(closing)closing.prerequisite=['先完成四处时层的核心，再回观测所记录。','Resolve all four era cores before recording the journey at the Observatory.'];}
  add('side:closure','alpha','side',closureTitle,closure.stage==='recorded',closing);
  for(const marker of input.markers.filter(m=>m.type==='discovery')){const region=regionAt(marker.p[0],marker.p[2]).id;const title=specialLabels.get(marker.id)??pair(marker.label);add(`discovery:${marker.id}`,region,'discovery',title,found.has(marker.id),guide(title,instruction(marker.id),marker.id,done,context));}
  return entries;
 };
 return{list:build,resolve(id:string,done:ReadonlySet<string>,found:ReadonlySet<string>,context:QuestGuideContext={}){return build(done,found,context).find(entry=>entry.id===id)?.guide??null;}};
}
