import { bilingual, onLanguageChange, getLanguage } from '../../../shared-client/i18n/i18n';
import { COMPANIONS, type FirstContract, type CompanionId } from '../companions/contracts';
import { ContractServant, outfitLabel } from '../companions/servant';
import type { ModelCompanion } from '../companions/modelCompanion';
import { isModelCompanionId } from '../characters/catalog';
import { CONTRACT_SKILLS } from '../companions/contractSkills';
import { companionIllustration, companionPortrait } from './companionArt';
import './servant.css';

/** World-only controls; does not touch Arena's independent loadout/skin selectors. */
export function createServantPanel(servant: ContractServant, contract: FirstContract, onOpen: () => void, model?: ModelCompanion) {
  const launcher = document.createElement('button');
  launcher.id = 'servant-open'; launcher.type = 'button'; launcher.className = 'hud';
  const dialog = document.createElement('dialog'); dialog.id = 'servant-settings';
  const title = document.createElement('h2'), close = document.createElement('button');
  const header = document.createElement('header'); close.type = 'button'; header.append(title, close);
  const label = document.createElement('label'), labelText = document.createElement('span');
  const select = document.createElement('select'); select.id = 'servant-outfit';
  const armor = document.createElement('option'), civilian = document.createElement('option');
  armor.value = 'armor'; civilian.value = 'civilian'; select.append(armor, civilian); label.append(labelText, select);
  const state = document.createElement('p'), saved = document.createElement('p');
  state.setAttribute('role', 'status'); state.setAttribute('aria-live', 'polite');
  const actions = document.createElement('div'); actions.className = 'servant-actions';
  const summon = document.createElement('button'), retry = document.createElement('button');
  retry.id = 'servant-retry';
  summon.type = retry.type = 'button'; actions.append(summon, retry);
  const pickLabel = document.createElement('label'), pickText = document.createElement('span');
  const pick = document.createElement('select'); pick.id = 'servant-active'; pickLabel.append(pickText, pick);
  const layout = document.createElement('div'), stage = document.createElement('figure'), portrait = document.createElement('img'),
    caption = document.createElement('figcaption'), profile = document.createElement('div'), skills = document.createElement('dl'),
    roster = document.createElement('div');
  layout.className = 'companion-layout'; stage.className = 'companion-stage'; profile.className = 'companion-profile';
  roster.className = 'companion-roster'; portrait.alt = ''; portrait.decoding = 'async';
  stage.append(portrait, caption); profile.append(state, skills, pickLabel, label, saved, actions); layout.append(stage, profile);
  dialog.append(header, layout, roster); document.body.append(launcher, dialog);
  let visibleArt: CompanionId | null = null;
  let signature = '';
  function render() {
    const status = companionStatus(servant, contract, model);
    const next = [dialog.open, getLanguage(), status, servant.appearance.outfit, servant.appearance.saved, contract.roster.join(','), contract.selected, contract.companionSummoned].join('|');
    if (signature === next) return;
    signature = next;
    launcher.textContent = bilingual('从者', 'Servants');
    title.textContent = bilingual('同行从者', 'Traveling companion');
    dialog.setAttribute('aria-label', title.textContent);
    close.textContent = bilingual('关闭 ✕', 'Close ✕');
    labelText.textContent = bilingual('选择外观', 'Choose outfit');
    armor.textContent = outfitLabel('armor'); civilian.textContent = outfitLabel('civilian');
    select.value = servant.appearance.outfit;
    const showSaber = contract.selected === 'saber';
    label.hidden = !showSaber;
    saved.hidden = !showSaber || servant.appearance.saved;
    state.textContent = status;
    saved.textContent = bilingual('外观已应用；当前浏览器无法保存，下次可能恢复默认。', 'Outfit applied, but this browser cannot save the preference.');
    pickText.textContent = bilingual('当前从者', 'Active servant');
    pick.replaceChildren(...COMPANIONS.filter(s => contract.has(s.id)).map(s => { const o = document.createElement('option'); o.value = s.id; o.textContent = bilingual(s.name, s.nameEn); return o; }));
    pick.value = contract.selected ?? ''; pickLabel.hidden = !contract.anyRecruited;
    summon.disabled = !contract.anyRecruited;
    summon.textContent = contract.anyRecruited ? (contract.companionSummoned ? bilingual('收回从者', 'Recall servant') : bilingual('召唤从者', 'Summon servant')) : bilingual('先前往圣剑湖缔约', 'Form a contract at Sword Lake first');
    retry.textContent = bilingual('重试模型加载', 'Retry model loading');
    retry.hidden = !(showSaber ? servant.state === 'failed' : !!contract.following && model?.selected === contract.following && model.state === 'failed');
    if (dialog.open) {
      const id = contract.selected ?? 'saber', selected = COMPANIONS.find(entry => entry.id === id)!;
      const kit = CONTRACT_SKILLS[id];
      if (visibleArt !== id) {
        portrait.src = companionIllustration(id); visibleArt = id;
        stage.setAttribute('data-portrait', String(companionIllustration(id) === companionPortrait(id)));
      }
      caption.textContent = bilingual(selected.name, selected.nameEn);
      skills.replaceChildren();
      for (const [key, slot] of [[bilingual('战技', 'Skill'), kit.skill], [bilingual('终结技', 'Ultimate'), kit.ultimate]] as const) {
        const dt = document.createElement('dt'), dd = document.createElement('dd');
        dt.textContent = key; dd.textContent = bilingual(slot.name, slot.nameEn); skills.append(dt, dd);
      }
      // Native select stays available to keyboard and assistive technology after the roster refresh.
      if (!roster.children.length) {
        for (const entry of COMPANIONS) {
          const option = document.createElement('button'), thumb = document.createElement('img');
          option.type = 'button'; thumb.alt = ''; thumb.src = companionPortrait(entry.id); option.append(thumb);
          option.onclick = () => { if (contract.select(entry.id)) render(); };
          roster.append(option);
        }
      }
      COMPANIONS.forEach((entry, index) => {
        const option = roster.children[index] as HTMLButtonElement;
        const display = bilingual(entry.name, entry.nameEn);
        option.disabled = !contract.has(entry.id);
        option.title = option.disabled ? bilingual(`${display} · 尚未缔约`, `${display} · No pact yet`) : display;
        option.setAttribute('aria-label', option.title); option.setAttribute('aria-pressed', String(entry.id === contract.selected));
      });
    }
  }
  const visibility = () => { launcher.hidden = !!document.pointerLockElement; };
  launcher.onclick = (e) => { e.stopPropagation(); if (dialog.open) return; onOpen(); dialog.showModal(); render(); };
  close.onclick = () => dialog.close();
  pick.onchange = () => { contract.select(pick.value as CompanionId); render(); };
  select.onchange = () => { void servant.selectOutfit(select.value).then(render); render(); };
  retry.onclick = () => {
    const active = contract.following;
    if (contract.selected === 'saber') void servant.retry().then(render);
    else if (active && model?.selected === active) void model.retry().then(render);
    render();
  };
  summon.onclick = () => { contract.toggle(); render(); };
  // Native modal focus/ESC behavior; input cannot leak into gameplay or click-to-lock.
  for (const name of ['keydown', 'keyup', 'mousedown', 'mouseup', 'click', 'wheel']) dialog.addEventListener(name, e => e.stopPropagation());
  const unsubscribe = onLanguageChange(render);
  document.addEventListener('pointerlockchange', visibility); render(); visibility();
  return {
    get open() { return dialog.open; },
    render() { if (dialog.open) render(); },
    dispose() { unsubscribe(); document.removeEventListener('pointerlockchange', visibility); dialog.remove(); launcher.remove(); },
  };
}

export function companionStatus(servant: ContractServant, contract: FirstContract, model?: ModelCompanion) {
  const selected = COMPANIONS.find(entry => entry.id === contract.selected);
  if (!selected || selected.id === 'saber') return servant.status;
  let label = bilingual('已收回', 'Recalled');
  if (contract.isFollowing(selected.id)) {
    label = bilingual('同行中', 'Following');
    if (isModelCompanionId(selected.id)) {
      if (model?.selected !== selected.id || model.state === 'loading') label = bilingual('模型加载中', 'Loading model');
      else if (model.state === 'failed') label = bilingual('模型加载失败', 'Model failed to load');
      else if (model.placementPending) label = bilingual('等待可站立的位置', 'Waiting for clear ground');
    }
  }
  return `${bilingual(selected.name, selected.nameEn)} · ${label}`;
}
