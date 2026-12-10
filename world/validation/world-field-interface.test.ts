import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { setLanguage } from '../../shared-client/i18n/i18n';
import { createEquipmentPanel } from '../src/ui/equipmentPanel';
import { installSettingsNavigation } from '../src/ui/settingsNavigation';
import { WORLD_GUNS, type WorldGunId } from '../src/weapons/worldArsenal';

function documentFixture(markup = '') {
  const dom = new JSDOM('<!doctype html><body>' + markup + '</body>');
  dom.window.HTMLDialogElement.prototype.showModal = function() { this.open = true; };
  dom.window.HTMLDialogElement.prototype.close = function() { this.open = false; };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: dom.window.document });
  return { document: dom.window.document, close() {
    setLanguage('zh'); dom.window.close();
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
  } };
}

test('the field equipment rack previews unearned items and rechecks live unlocks before equipping', () => {
  const fixture = documentFixture();
  let armed = false, gun: WorldGunId = 'lumen';
  const done = new Set<string>(), calls: string[] = [];
  const panel = createEquipmentPanel({ armed: () => armed, done, gun: () => gun, melee: () => 'blade',
    equipGun: id => { calls.push(id); gun = id; return true; }, equipMelee: () => false });
  try {
    setLanguage('en'); panel.show();
    const root = fixture.document.querySelector<HTMLDialogElement>('#world-equipment')!;
    const list = [...root.querySelectorAll<HTMLButtonElement>('.equipment-list button')];
    const action = root.querySelector<HTMLButtonElement>('section button')!;
    assert.equal(root.open, true); assert.equal(action.disabled, true);
    assert.match(root.querySelector('[role="status"]')!.textContent!, /valley armory/);
    list[1].click(); assert.equal(action.disabled, true); assert.equal(list[1].getAttribute('aria-pressed'), 'true');
    const flag = WORLD_GUNS[1].unlock!.flag; done.add(flag); armed = true; list[1].click(); assert.equal(action.disabled, false);
    done.delete(flag); action.click(); assert.deepEqual(calls, [], 'a stale button cannot equip an unearned weapon');
    done.add(flag); list[1].click(); action.click(); assert.deepEqual(calls, ['firefly']); assert.equal(action.disabled, true);
    assert.equal(list[1].dataset.equipped, 'true');
    setLanguage('zh'); assert.equal(action.textContent, '已装备'); assert.equal(fixture.document.activeElement, root.querySelector('header button'));
  } finally { panel.dispose(); fixture.close(); }
});

test('settings navigation keeps original binding and save controls and localizes each visible tab', () => {
  const fixture = documentFixture('<dialog><header><h2></h2></header><div class="settings-sliders"><input data-normal></div><div class="settings-bindings"><button>W</button></div><section id="world-progress-status" class="settings-sliders"></section></dialog>');
  const dialog = fixture.document.querySelector('dialog')!, binding = dialog.querySelector('.settings-bindings button');
  const dispose = installSettingsNavigation(dialog);
  try {
    dialog.querySelector<HTMLButtonElement>('[data-settings-page="controls"]')!.click();
    assert.equal(dialog.dataset.activeSheet, 'controls');
    assert.equal(dialog.querySelector('[data-sheet="controls"] button'), binding, 'existing handlers and control identity survive navigation');
    setLanguage('en'); assert.equal(dialog.querySelector('h2')!.textContent, 'Settings');
    const save = dialog.querySelector<HTMLButtonElement>('[data-settings-page="save"]')!;
    assert.equal(save.textContent, 'Journey save'); save.click(); assert.equal(dialog.dataset.activeSheet, 'save');
    setLanguage('zh'); assert.equal(save.textContent, '旅程存档'); assert.equal(save.getAttribute('aria-pressed'), 'true');
  } finally { dispose(); fixture.close(); }
});
