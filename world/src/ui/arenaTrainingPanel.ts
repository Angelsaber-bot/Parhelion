import { arenaTrainingBriefing, type BridgeText } from '../story/arenaTrainingBridge';
import { bilingual, onLanguageChange } from '../../../shared-client/i18n';
export interface ArenaTrainingPanelOptions {
  destination(): BridgeText;
  href(sameTab: boolean): string;
  worldKey(action: string): string;
  arenaKey(action: string): string;
  canOpen(): boolean;
  beforeLeave(): boolean;
}
/** Explicit user navigation only. Never imports World stats into Arena. */
export function createArenaTrainingPanel(options: ArenaTrainingPanelOptions) {
  const root = document.createElement('dialog'); root.id = 'world-arena-training';
  Object.assign(root.style, { maxWidth:'640px', width:'min(90vw,640px)', maxHeight:'85vh', overflow:'auto', border:'1px solid #8194a2', borderRadius:'10px', padding:'22px', background:'#182a36', color:'#edf4f7' });
  let disposed=false, previous:HTMLElement|null=null;
  const title=document.createElement('h2'),intro=document.createElement('p'),rows=document.createElement('div'),practice=document.createElement('ol'),warning=document.createElement('p'),fairness=document.createElement('p'),status=document.createElement('p'),links=document.createElement('div'),close=document.createElement('button');
  title.id='world-arena-training-title';root.setAttribute('aria-labelledby',title.id);
  status.setAttribute('role','status');warning.style.color='#ffd69e';
  const launch=document.createElement('a');launch.target='_blank';launch.rel='noopener noreferrer';launch.id='arena-training-new-tab';
  const fallback=document.createElement('a');fallback.id='arena-training-same-tab';fallback.style.display='block';fallback.style.marginTop='14px';
  let message: BridgeText = ['', ''];
  links.append(launch,fallback);root.append(title,intro,rows,practice,warning,fairness,status,links,close);document.body.append(root);
  function render(){
    const info=arenaTrainingBriefing(options.worldKey,options.arenaKey);
    status.textContent=bilingual(...message);
    launch.href=options.href(false);
    fallback.href=options.href(true);
    title.textContent=bilingual(...info.title)+' · '+bilingual(...options.destination());intro.textContent=bilingual(...info.introduction);
    rows.replaceChildren(...info.rows.map(row=>{const p=document.createElement('p');p.textContent=`${bilingual(...row.title)} — ${bilingual('世界','World')} · ${bilingual(...row.world)} / ${bilingual('竞技场','Arena')} · ${bilingual(...row.arena)}`;return p;}));
    practice.replaceChildren(...info.practice.map(line=>{const li=document.createElement('li');li.textContent=bilingual(...line);return li;}));
    warning.textContent=bilingual(...info.warning);fairness.textContent=bilingual(...info.fairness);
    launch.textContent=bilingual('保存并在新标签页打开竞技场','Save and open Arena in a new tab');
    fallback.textContent=bilingual('保存并在本页打开','Save and open in this tab');
    close.textContent=bilingual('返回世界','Return to World');
  }
  function admit(event:MouseEvent){
    if(disposed||!root.open||!options.beforeLeave()){
      event.preventDefault();
      message=['进度未能保存，未离开。请重试保存或导出备份。','Could not save progress. Retry saving or export a backup.'];
    }else{
      message=event.currentTarget===fallback?['进度已保存，正在前往竞技场。','Progress saved. Opening Arena.']:['进度已保存。','Progress saved.'];
    }
    status.textContent=bilingual(...message);
  }
  launch.addEventListener('click',admit);fallback.addEventListener('click',admit);
  close.onclick=()=>root.close();root.addEventListener('close',()=>{if(previous?.isConnected)previous.focus();});
  const unsubscribe=onLanguageChange(()=>{if(root.open)render();});
  return{root,get open(){return root.open;},show(){if(disposed||!options.canOpen())return false;previous=document.activeElement instanceof HTMLElement?document.activeElement:null;message=['',''];render();root.showModal();close.focus();return true;},hide(){if(root.open)root.close();},dispose(){if(disposed)return;disposed=true;unsubscribe();root.close();root.remove();}};
}
