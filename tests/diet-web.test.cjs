'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {webUI, seed} = require('./helpers/web-ui.cjs');
const {createEmptyModel} = require('../packages/domain/index.cjs');

const TODAY = '2026-11-05';
const YESTERDAY = '2026-11-04';
const TOMORROW = '2026-11-06';
const FOOD = {name:'燕麦片', unit:'克', baseAmount:100, servingAmount:40, carbs:60, protein:13, fat:7, note:''};
const activeEntries = ui => (ui.model().dietEntries || []).filter(entry => !entry.deletedAt);
const activeFoods = ui => (ui.model().foods || []).filter(food => !food.deletedAt);
const numberIn = element => Number(element.textContent.replace(/,/g, '').match(/\d+(?:\.\d+)?/)?.[0]);
const total = ui => numberIn(ui.element('#tw-diet-total'));
const macro = (ui, name) => numberIn(ui.element(`[data-diet-macro="${name}"]`));

async function openDiet(ui) {
  await ui.click('[data-page="diet"]');
}
async function foodLibrary(ui) {
  await ui.click('[data-action="diet-view"][data-view="foods"]');
}
async function daily(ui) {
  await ui.click('[data-action="diet-view"][data-view="daily"]');
}
function fill(ui, selector, values) {
  const form = ui.element(selector);
  for (const [name, value] of Object.entries(values)) {
    const input = form.elements.namedItem(name);
    assert.ok(input, `missing field ${name} in ${selector}`);
    input.value = String(value);
    input.dispatchEvent(new ui.window.Event('input', {bubbles:true}));
    input.dispatchEvent(new ui.window.Event('change', {bubbles:true}));
  }
}
async function submit(ui, selector = '#tw-diet-form') {
  ui.element(selector).dispatchEvent(new ui.window.Event('submit', {bubbles:true, cancelable:true}));
  await ui.settle();
}
function draft(ui, field, selector = '#tw-diet-form') {
  return ui.element(selector).elements.namedItem(field).value;
}
async function addFood(ui, overrides = {}) {
  await foodLibrary(ui);
  await ui.click('[data-action="food-add"]');
  fill(ui, '#tw-food-form', {...FOOD, ...overrides});
  await submit(ui, '#tw-food-form');
  return activeFoods(ui).at(-1);
}
async function addEntry(ui, foodId, overrides = {}) {
  await ui.click('[data-action="diet-add"]');
  fill(ui, '#tw-diet-form', {date:TODAY, foodId, quantity:1, note:'', ...overrides});
  await submit(ui);
}
function seeded({foods = [FOOD], entries = []} = {}) {
  const fixture = seed();
  for (const food of foods) {
    const {owner = 'A', ...values} = food;
    fixture.run(owner, 'food.create', {...FOOD, ...values});
  }
  const ids = fixture.model.foods.map(food => food.id);
  for (const entry of entries) {
    const {owner = 'A', foodIndex = 0, ...values} = entry;
    fixture.run(owner, 'diet.create', {date:TODAY, foodId:ids[foodIndex], quantity:1, note:'', ...values});
  }
  return {model:fixture.model, foodIds:ids};
}
function editableActions(ui, action) {
  return [...ui.window.document.querySelectorAll(`[data-action="${action}"]`)]
    .filter(button => !button.disabled && !button.hidden);
}

test('food searches preserve drafts and merging spelling duplicates transfers existing diary references', async t => {
  const bread = {unit:'克', baseAmount:100, servingAmount:120, carbs:48.3, protein:7.6, fat:2};
  const {model, foodIds:[sourceId, targetId, otherId]} = seeded({
    foods:[{...bread, name:'便利蜂 红豆奶香土司'}, {...bread, name:'便利蜂 红豆奶香吐司'}, {name:'CAFÉ 燕麦片'}],
    entries:[{foodIndex:0, quantity:0.5}, {foodIndex:1, owner:'B'}],
  });
  const ui = await webUI(t, {model});
  await openDiet(ui);
  await foodLibrary(ui);
  const librarySearch = ui.element('#tw-food-search');
  librarySearch.focus();
  librarySearch.value='红豆奶香 吐司';
  librarySearch.dispatchEvent(new ui.window.InputEvent('input', {bubbles:true, isComposing:true}));
  assert.equal(ui.element('#tw-food-results').querySelectorAll('tr[data-food-id]').length, 3);
  librarySearch.dispatchEvent(new ui.window.CompositionEvent('compositionend', {bubbles:true}));
  assert.equal(ui.element('#tw-food-search'), librarySearch);
  assert.equal(ui.window.document.activeElement, librarySearch);
  assert.equal(ui.element('#tw-food-results').querySelectorAll('tr[data-food-id]').length, 2);
  assert.equal(ui.commands().length, 0);

  await ui.click(`[data-action="food-merge"][data-id="${sourceId}"]`);
  const mergeForm = '#tw-food-merge-form';
  assert.equal(draft(ui, 'targetFoodId', mergeForm), targetId);
  await submit(ui, mergeForm);
  assert.deepEqual(ui.commands().map(command=>[command.type,command.payload]), [['food.merge',{sourceFoodId:sourceId,targetFoodId:targetId}]]);
  assert.deepEqual(activeFoods(ui).map(food=>food.id), [targetId,otherId]);
  assert.deepEqual(activeEntries(ui).map(entry=>[entry.id,entry.foodId,entry.quantity]), model.dietEntries.map(entry=>[entry.id,targetId,entry.quantity]));
  assert.match(ui.element('#tw-food-results').textContent, /便利蜂 红豆奶香吐司/);

  await daily(ui);
  await ui.click('[data-action="diet-add"]');
  const chooser=ui.element('#tw-diet-form [name="foodId"]');
  const search=ui.element('#tw-diet-form [role="combobox"]');
  assert.equal(ui.element('#tw-diet-form').querySelectorAll('[role="combobox"]').length,1);
  assert.equal(chooser.hidden,true);
  fill(ui, '#tw-diet-form', {quantity:2,note:'保留草稿'});
  search.focus();
  search.value='ＣＡＦÉ燕 麦';
  search.dispatchEvent(new ui.window.Event('input',{bubbles:true}));
  const option=ui.element('#tw-diet-form [role="listbox"] [role="option"]');
  assert.match(option.textContent,/CAFÉ 燕麦片/);
  assert.equal(chooser.value,targetId);
  assert.equal(draft(ui,'quantity'),'2');
  assert.equal(draft(ui,'note'),'保留草稿');
  search.dispatchEvent(new ui.window.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  assert.equal(chooser.value,otherId);
  assert.match(search.value,/CAFÉ 燕麦片/);
  assert.equal(search.getAttribute('aria-expanded'),'false');
  assert.equal(ui.commands().length,1);
});

// The authenticated client, service, and domain run against an isolated
// in-memory space. These scenarios never contact the production cloud.
test('diet opens an old empty space with zero nutrition and a separate shared food library', async t => {
  const model = createEmptyModel();
  delete model.foods;
  delete model.dietEntries;
  const ui = await webUI(t, {model});
  await openDiet(ui);
  assert.equal(ui.element('#tw-diet-date').value, TODAY);
  assert.equal(total(ui), 0);
  for (const name of ['carbs', 'protein', 'fat']) assert.equal(macro(ui, name), 0);
  assert.equal(ui.query('article[data-diet-entry]'), null);
  assert.equal(ui.query('[data-meal]'), null, 'daily food intake has no meal grouping');
  await foodLibrary(ui);
  assert.equal(ui.query('[data-food-id]'), null);
  assert.ok(ui.query('[data-action="food-add"]'));
  assert.equal(ui.commands().length, 0);
});

test('food maintenance and daily serving counts calculate macros and calories without manual calorie inputs', async t => {
  const ui = await webUI(t);
  await openDiet(ui);
  const food = await addFood(ui, {name:'  燕麦片  ', note:'  原味  '});
  assert.deepEqual({name:food.name, unit:food.unit, baseAmount:food.baseAmount, servingAmount:food.servingAmount,
    carbs:food.carbs, protein:food.protein, fat:food.fat, note:food.note, owner:food.owner},
  {...FOOD, note:'原味', owner:'A'});
  assert.equal(ui.commands()[0].type, 'food.create');
  assert.equal(Object.hasOwn(ui.commands()[0].payload, 'owner'), false);
  assert.equal(Object.hasOwn(ui.commands()[0].payload, 'calories'), false);
  await daily(ui);
  await ui.click('[data-action="diet-add"]');
  const form = ui.element('#tw-diet-form');
  for (const name of ['meal', 'calories', 'calorieMode', 'calorieValue']) assert.equal(form.elements.namedItem(name), null);
  fill(ui, '#tw-diet-form', {foodId:food.id, quantity:1.5, note:'  实际食用  '});
  await submit(ui);
  const entry = activeEntries(ui)[0];
  assert.equal(entry.owner, 'A');
  assert.equal(entry.date, TODAY);
  assert.equal(entry.foodId, food.id);
  assert.equal(entry.quantity, 1.5);
  assert.equal(entry.note, '实际食用');
  assert.equal(total(ui), 213);
  assert.equal(macro(ui, 'carbs'), 36);
  assert.equal(macro(ui, 'protein'), 7.8);
  assert.equal(macro(ui, 'fat'), 4.2);
  assert.match(ui.element('article[data-diet-entry]').textContent, /燕麦片/);
  assert.deepEqual(ui.commands().at(-1).payload, {date:TODAY, foodId:food.id, quantity:1.5, note:'实际食用'});

  await ui.click(`[data-action="diet-edit"][data-id="${entry.id}"]`);
  assert.equal(draft(ui, 'foodId'), food.id);
  fill(ui, '#tw-diet-form', {quantity:2});
  await submit(ui);
  assert.equal(activeEntries(ui).length, 1);
  assert.equal(activeEntries(ui)[0].quantity, 2);
  assert.equal(total(ui), 284);
  assert.equal(macro(ui, 'carbs'), 48);
  assert.equal(macro(ui, 'protein'), 10.4);
  assert.equal(macro(ui, 'fat'), 5.6);
});

test('shared food updates recalculate current and historical intake for both people', async t => {
  const fixture=seeded({entries:[{quantity:1},{date:YESTERDAY,quantity:2},{owner:'B',quantity:3}]}),foodId=fixture.foodIds[0];
  const ui=await webUI(t,{model:fixture.model});await openDiet(ui);assert.equal(total(ui),142);
  await foodLibrary(ui);await ui.click(`[data-action="food-edit"][data-id="${foodId}"]`);
  fill(ui,'#tw-food-form',{carbs:100,protein:0,fat:0});await submit(ui,'#tw-food-form');
  await daily(ui);assert.equal(total(ui),160);ui.value('#tw-diet-date',YESTERDAY);assert.equal(total(ui),320);assert.equal(macro(ui,'carbs'),80);
  const partner=await webUI(t,{model:ui.model(),actor:'B'});await openDiet(partner);assert.equal(total(partner),480);
  await foodLibrary(partner);await partner.click(`[data-action="food-edit"][data-id="${foodId}"]`);
  fill(partner,'#tw-food-form',{servingAmount:50});await submit(partner,'#tw-food-form');
  assert.equal(partner.model().foods[0].owner,'A');assert.equal(partner.model().foods[0].updatedBy,'B');
  await daily(partner);assert.equal(total(partner),600);
  const original=await webUI(t,{model:partner.model()});await openDiet(original);assert.equal(total(original),200);
  original.value('#tw-diet-date',YESTERDAY);assert.equal(total(original),400);
});

test('soft deleting shared food prevents new selection but retains and permits adjusting old intake', async t => {
  const fixture = seeded({foods:[FOOD, {name:'牛奶', unit:'毫升', servingAmount:250, carbs:5, protein:3, fat:3}], entries:[{}]});
  const [foodId, otherFoodId] = fixture.foodIds;
  const ui = await webUI(t, {model:fixture.model});
  await openDiet(ui);
  await foodLibrary(ui);
  await ui.click(`[data-action="food-delete"][data-id="${foodId}"]`);
  await submit(ui, '#tw-food-delete-form');
  assert.ok(ui.model().foods.find(food => food.id === foodId).deletedAt);
  await daily(ui);
  assert.equal(total(ui), 142);
  assert.match(ui.element('article[data-diet-entry]').textContent, /燕麦片/);
  const entryId = activeEntries(ui)[0].id;
  await ui.click(`[data-action="diet-edit"][data-id="${entryId}"]`);
  assert.equal(draft(ui, 'foodId'), foodId);
  fill(ui, '#tw-diet-form', {quantity:3});
  await submit(ui);
  assert.equal(activeEntries(ui)[0].quantity, 3);
  assert.equal(total(ui), 426);
  await ui.click('[data-action="diet-add"]');
  const select = ui.element('#tw-diet-form [name="foodId"]');
  assert.equal([...select.options].some(option => option.value === foodId && !option.disabled), false);
  assert.equal([...select.options].some(option => option.value === otherFoodId && !option.disabled), true);
  await ui.click('[data-action="close"]');
  await ui.click(`[data-action="diet-delete"][data-id="${entryId}"]`);
  await submit(ui, '#tw-diet-delete-form');
  assert.equal(total(ui), 0);
  assert.equal(activeEntries(ui).length, 0);
  assert.ok(ui.model().dietEntries[0].deletedAt);
});

test('daily intake is private to edit while shared food maintenance is available to either member', async t => {
  const fixture=seeded({entries:[{},{owner:'B',quantity:2},{date:YESTERDAY,quantity:3}]}),ui=await webUI(t,{model:fixture.model});
  await openDiet(ui);assert.equal(total(ui),142);await ui.click('[data-action="diet-owner"][data-owner="B"]');assert.equal(total(ui),284);
  for(const action of ['diet-add','diet-edit','diet-delete'])assert.equal(editableActions(ui,action).length,0);
  ui.value('#tw-diet-date',YESTERDAY);assert.equal(total(ui),0);await ui.click('[data-action="diet-owner"][data-owner="A"]');assert.equal(total(ui),426);
  await ui.click('[data-action="diet-day"][data-offset="1"]');assert.equal(ui.element('#tw-diet-date').value,TODAY);assert.equal(total(ui),142);
  await ui.click('[data-action="diet-day"][data-offset="-1"]');await ui.click('[data-action="diet-today"]');assert.equal(ui.element('#tw-diet-date').value,TODAY);
  await foodLibrary(ui);assert.ok(ui.query(`[data-action="food-edit"][data-id="${fixture.foodIds[0]}"]`));assert.equal(ui.commands().length,0);
});

test('zero-macro food is valid and food names and notes render as plain text in both views', async t => {
  const ui = await webUI(t);
  await openDiet(ui);
  const food = await addFood(ui, {name:'<img src=x onerror=alert(1)>', carbs:0, protein:0, fat:0, note:'<script>alert(2)</script>'});
  const foodRow = ui.element(`[data-food-id="${food.id}"]`);
  assert.match(foodRow.textContent, /<img src=x onerror=alert\(1\)>/);
  assert.equal(foodRow.querySelector('img,script'), null);
  await daily(ui);
  await addEntry(ui, food.id, {note:'<script>alert(3)</script>\n无糖饮料'});
  const row = ui.element('article[data-diet-entry]');
  assert.match(row.textContent, /<img src=x onerror=alert\(1\)>/);
  assert.match(row.textContent, /<script>alert\(3\)<\/script>/);
  assert.equal(row.querySelector('img,script'), null);
  assert.equal(total(ui), 0);
  for (const name of ['carbs', 'protein', 'fat']) assert.equal(macro(ui, name), 0);
});

test('food and intake forms reject invalid amounts, macro precision, and invalid calendar dates before saving', async t => {
  const ui = await webUI(t);
  await openDiet(ui);
  await foodLibrary(ui);
  await ui.click('[data-action="food-add"]');
  fill(ui, '#tw-food-form', {...FOOD, baseAmount:0});
  await submit(ui, '#tw-food-form');
  assert.equal(ui.commands().length, 0);
  fill(ui, '#tw-food-form', {baseAmount:100, carbs:-1});
  await submit(ui, '#tw-food-form');
  assert.equal(ui.commands().length, 0);
  fill(ui, '#tw-food-form', {carbs:1.1234});
  await submit(ui, '#tw-food-form');
  assert.equal(ui.commands().length, 0);
  fill(ui, '#tw-food-form', {carbs:60.125});
  await submit(ui, '#tw-food-form');
  assert.equal(activeFoods(ui).length, 1);
  await daily(ui);
  await ui.click('[data-action="diet-add"]');
  fill(ui, '#tw-diet-form', {foodId:activeFoods(ui)[0].id, quantity:0});
  await submit(ui);
  assert.equal(activeEntries(ui).length, 0);
  fill(ui, '#tw-diet-form', {quantity:1, date:'2200-01-01'});
  await submit(ui);
  assert.equal(activeEntries(ui).length, 0);
  assert.equal(ui.commands().filter(command => command.type === 'diet.create').length, 0);
});

test('a conflicting intake save preserves the selected food and serving count for a deliberate retry', async t => {
  let conflict = true;
  const fixture = seeded();
  const ui = await webUI(t, {model:fixture.model, interceptRpc:(request, invoke) => {
    if (request.command?.type === 'diet.create' && conflict) {
      conflict = false;
      return {ok:false, error:{code:'CONFLICT', message:'有更新'}};
    }
    return invoke();
  }});
  await openDiet(ui);
  await ui.click('[data-action="diet-add"]');
  fill(ui, '#tw-diet-form', {foodId:fixture.foodIds[0], quantity:1.25, note:'还没保存'});
  await submit(ui);
  assert.equal(activeEntries(ui).length, 0);
  assert.equal(draft(ui, 'foodId'), fixture.foodIds[0]);
  assert.equal(draft(ui, 'quantity'), '1.25');
  assert.equal(draft(ui, 'note'), '还没保存');
  await submit(ui);
  assert.equal(activeEntries(ui).length, 1);
  assert.equal(activeEntries(ui)[0].quantity, 1.25);
});

test('lost intake creation receipts reconcile once without erasing a newer serving draft', async t => {
  let loseResponse = true;
  const fixture = seeded();
  const ui = await webUI(t, {model:fixture.model, interceptRpc:async (request, invoke) => {
    const result = await invoke();
    if (request.command?.type === 'diet.create' && loseResponse) {
      loseResponse = false;
      throw new Error('response lost');
    }
    return result;
  }});
  await openDiet(ui);
  await ui.click('[data-action="diet-add"]');
  fill(ui, '#tw-diet-form', {foodId:fixture.foodIds[0], quantity:1, note:'第一条已保存'});
  await submit(ui);
  assert.equal(activeEntries(ui).length, 1);
  fill(ui, '#tw-diet-form', {quantity:2, note:'下一条未保存'});
  await ui.click('#tw-editor-notice [data-action="retry-save"]');
  assert.equal(activeEntries(ui).length, 1);
  assert.equal(draft(ui, 'quantity'), '2');
  assert.equal(draft(ui, 'note'), '下一条未保存');
  const commands = ui.commands().filter(command => command.type === 'diet.create');
  assert.equal(commands[0].id, commands[1].id);
  await submit(ui);
  assert.equal(activeEntries(ui).length, 2);
  assert.deepEqual(activeEntries(ui).map(entry => entry.quantity), [1, 2]);
  assert.equal(total(ui), 426);
});

test('lost intake update receipts preserve a newer quantity edit that can still be saved', async t => {
  let loseResponse = true;
  const fixture = seeded({entries:[{}]});
  const ui = await webUI(t, {model:fixture.model, interceptRpc:async (request, invoke) => {
    const result = await invoke();
    if (request.command?.type === 'diet.update' && loseResponse) {
      loseResponse = false;
      throw new Error('update response lost');
    }
    return result;
  }});
  await openDiet(ui);
  const entryId = activeEntries(ui)[0].id;
  await ui.click(`[data-action="diet-edit"][data-id="${entryId}"]`);
  fill(ui, '#tw-diet-form', {quantity:2});
  await submit(ui);
  assert.equal(activeEntries(ui)[0].quantity, 2);
  fill(ui, '#tw-diet-form', {quantity:3});
  await ui.click('#tw-editor-notice [data-action="retry-save"]');
  assert.equal(draft(ui, 'quantity'), '3');
  const commands = ui.commands().filter(command => command.type === 'diet.update');
  assert.equal(commands[0].id, commands[1].id);
  await submit(ui);
  assert.equal(activeEntries(ui)[0].quantity, 3);
  assert.equal(total(ui), 426);
});

test('lost shared-food update receipts preserve a newer macro draft and allow saving it', async t => {
  let loseResponse = true;
  const fixture = seeded({entries:[{}]});
  const foodId = fixture.foodIds[0];
  const ui = await webUI(t, {model:fixture.model, interceptRpc:async (request, invoke) => {
    const result = await invoke();
    if (request.command?.type === 'food.update' && loseResponse) {
      loseResponse = false;
      throw new Error('food response lost');
    }
    return result;
  }});
  await openDiet(ui);
  await foodLibrary(ui);
  await ui.click(`[data-action="food-edit"][data-id="${foodId}"]`);
  fill(ui, '#tw-food-form', {carbs:70});
  await submit(ui, '#tw-food-form');
  assert.equal(ui.model().foods[0].carbs, 70);
  fill(ui, '#tw-food-form', {carbs:80});
  await ui.click('#tw-editor-notice [data-action="retry-save"]');
  assert.equal(draft(ui, 'carbs', '#tw-food-form'), '80');
  const commands = ui.commands().filter(command => command.type === 'food.update');
  assert.equal(commands[0].id, commands[1].id);
  await submit(ui, '#tw-food-form');
  assert.equal(ui.model().foods[0].carbs, 80);
  await daily(ui);
  assert.equal(total(ui), 174);
});

test('lost intake deletion receipts reconcile without repeating the deletion or retaining its row', async t => {
  let loseResponse = true;
  const fixture = seeded({entries:[{}]});
  const ui = await webUI(t, {model:fixture.model, interceptRpc:async (request, invoke) => {
    const result = await invoke();
    if (request.command?.type === 'diet.delete' && loseResponse) {
      loseResponse = false;
      throw new Error('delete response lost');
    }
    return result;
  }});
  await openDiet(ui);
  const entryId = activeEntries(ui)[0].id;
  await ui.click(`[data-action="diet-delete"][data-id="${entryId}"]`);
  await submit(ui, '#tw-diet-delete-form');
  assert.equal(activeEntries(ui).length, 0);
  await ui.click('#tw-editor-notice [data-action="retry-save"]');
  const commands = ui.commands().filter(command => command.type === 'diet.delete');
  assert.equal(commands[0].id, commands[1].id);
  assert.equal(ui.model().dietEntries.length, 1);
  assert.equal(ui.query(`article[data-diet-entry="${entryId}"]`), null);
  assert.equal(ui.element('#tw-editor').hidden, true);
  assert.equal(total(ui), 0);
});

test('an open intake draft is protected from page switches and cleared on account sign-out', async t => {
  const fixture = seeded();
  const ui = await webUI(t, {model:fixture.model});
  await openDiet(ui);
  await ui.click('[data-action="diet-add"]');
  fill(ui, '#tw-diet-form', {foodId:fixture.foodIds[0], quantity:2, note:'只属于当前账号'});
  await ui.click('[data-page="planner"]');
  assert.equal(draft(ui, 'note'), '只属于当前账号');
  assert.equal(ui.element('#tw-editor').hidden, false);
  await ui.click('[data-action="close"]');
  await ui.click('[data-action="sign-out"]');
  assert.equal(ui.element('#tw-login').hidden, false);
  assert.equal(ui.element('#tw-editor').hidden, true);
  ui.value('#tw-login-form [name="identifier"]', 'member-a');
  ui.value('#tw-login-form [name="password"]', 'password');
  ui.element('#tw-login-form').dispatchEvent(new ui.window.Event('submit', {bubbles:true, cancelable:true}));
  await ui.settle();
  await openDiet(ui);
  await ui.click('[data-action="diet-add"]');
  assert.equal(draft(ui, 'note'), '');
  assert.equal(activeEntries(ui).length, 0);
});

test('midnight refresh preserves future selection and the open future draft without restoring a today limit', async t => {
  const fixture = seeded();
  const ui = await webUI(t, {model:fixture.model});
  await openDiet(ui);
  const revision = ui.model().revision;
  ui.value('#tw-diet-date', '2026-11-07');
  await ui.click('[data-action="diet-add"]');
  fill(ui, '#tw-diet-form', {quantity:2, note:'提前安排'});
  assert.equal(ui.element('#tw-diet-date').max, '2199-12-31');
  ui.window.PlannerView.shanghaiToday = () => TOMORROW;
  ui.window.document.dispatchEvent(new ui.window.Event('visibilitychange'));
  await ui.settle();
  assert.equal(ui.model().revision, revision);
  assert.equal(ui.element('#tw-diet-date').value, '2026-11-07');
  assert.equal(draft(ui, 'date'), '2026-11-07');
  assert.equal(draft(ui, 'quantity'), '2');
  assert.equal(draft(ui, 'note'), '提前安排');
  assert.equal(ui.element('#tw-diet-form [name="date"]').max, '2199-12-31');
  assert.equal(ui.element('#tw-diet-form').checkValidity(), true);
  await ui.click('[data-action="close"]');
  await ui.click('[data-action="diet-today"]');
  assert.equal(ui.element('#tw-diet-date').value, TOMORROW);
  await ui.click('[data-action="diet-add"]');
  assert.equal(draft(ui, 'date'), TOMORROW);
  assert.equal(ui.commands().length, 0);
});

async function goalLibrary(ui) {
  await ui.click('[data-action="diet-view"][data-view="goals"]');
}
async function addGoal(ui, overrides = {}) {
  await goalLibrary(ui);
  await ui.click('[data-action="goal-add"]');
  fill(ui, '#tw-goal-form', {name:'轻量日', calories:1800, carbs:180, protein:100, fat:60, ...overrides});
  await submit(ui, '#tw-goal-form');
  return ui.model().dietGoals.filter(goal => !goal.deletedAt).at(-1);
}
async function selectGoal(ui, goalId) {
  ui.value('#tw-diet-goal', goalId || '');
  await ui.settle();
}
function progress(ui, nutrient) {
  const metric = ui.element(`[data-diet-progress="${nutrient}"]`);
  const detail = metric.querySelector('[role="progressbar"]')?.getAttribute('aria-valuetext') || '';
  return `${metric.textContent} ${detail}`.replace(/,/g, '').replace(/\s/g, '');
}
function goalModel() {
  const fixture = seed();
  fixture.run('A', 'food.create', FOOD);
  const foodId = fixture.model.foods[0].id;
  fixture.run('A', 'diet.create', {date:TODAY, foodId, quantity:1, note:''});
  fixture.run('A', 'diet.goal.create', {name:'轻量日', calories:1800, carbs:180, protein:100, fat:60});
  fixture.run('A', 'diet.goal.create', {name:'活动日', calories:2300, carbs:280, protein:130, fat:70});
  return fixture;
}

test('multiple nutrition presets can be maintained, selected for a day, switched, and cleared', async t => {
  const fixture = seeded({entries:[{}]});
  const ui = await webUI(t, {model:fixture.model});
  await openDiet(ui);
  const first = await addGoal(ui);
  const second = await addGoal(ui, {name:'活动日', calories:2300, carbs:280, protein:130, fat:70});
  assert.equal(ui.model().dietGoals.length, 2);
  assert.equal(first.owner, 'A');
  assert.equal(second.owner, 'A');
  await daily(ui);
  await selectGoal(ui, first.id);
  assert.equal(ui.element('#tw-diet-goal').value, first.id);
  assert.match(progress(ui, 'calories'), /1800/);
  assert.match(progress(ui, 'calories'), /142/);
  assert.match(progress(ui, 'calories'), /1658/);
  assert.match(progress(ui, 'carbs'), /180/);
  assert.match(progress(ui, 'carbs'), /156/);
  await selectGoal(ui, second.id);
  assert.match(progress(ui, 'calories'), /2300/);
  assert.match(progress(ui, 'calories'), /2158/);
  const selections = ui.commands().filter(command => command.type === 'diet.goal.select');
  assert.deepEqual(selections.map(command => command.payload), [{date:TODAY, goalId:first.id}, {date:TODAY, goalId:second.id}]);
  await selectGoal(ui, null);
  assert.equal(ui.element('#tw-diet-goal').value, '');
  assert.deepEqual(ui.commands().at(-1).payload, {date:TODAY, goalId:null});
});

test('each date retains its selected goal snapshot after a preset changes or is removed', async t => {
  const fixture = goalModel();
  const [first, second] = fixture.model.dietGoals;
  const ui = await webUI(t, {model:fixture.model});
  await openDiet(ui);
  await selectGoal(ui, first.id);
  ui.value('#tw-diet-date', YESTERDAY);
  await selectGoal(ui, second.id);
  assert.match(progress(ui, 'calories'), /2300/);
  await goalLibrary(ui);
  await ui.click(`[data-action="goal-edit"][data-id="${second.id}"]`);
  fill(ui, '#tw-goal-form', {name:'活动日更新', calories:2500, carbs:300});
  await submit(ui, '#tw-goal-form');
  assert.equal(ui.model().dietGoals.find(goal => goal.id === second.id).calories, 2500);
  await daily(ui);
  assert.equal(ui.element('#tw-diet-date').value, YESTERDAY);
  assert.match(progress(ui, 'calories'), /2300/);
  assert.doesNotMatch(progress(ui, 'calories'), /2500/);
  await ui.click('[data-action="diet-today"]');
  assert.match(progress(ui, 'calories'), /1800/);
  await goalLibrary(ui);
  await ui.click(`[data-action="goal-delete"][data-id="${second.id}"]`);
  await submit(ui, '#tw-goal-delete-form');
  assert.ok(ui.model().dietGoals.find(goal => goal.id === second.id).deletedAt);
  await daily(ui);
  ui.value('#tw-diet-date', YESTERDAY);
  assert.match(progress(ui, 'calories'), /2300/);
  assert.equal(ui.element('#tw-diet-goal').value, second.id);
  await ui.click('[data-action="diet-today"]');
  assert.equal(ui.element('#tw-diet-goal').value, first.id);
});

test('the other person can view a selected daily goal and progress but cannot change it or edit its preset', async t => {
  const fixture=goalModel(),first=fixture.model.dietGoals[0];fixture.run('A','diet.goal.select',{date:TODAY,goalId:first.id});
  const ui=await webUI(t,{model:fixture.model,actor:'B'});await openDiet(ui);await ui.click('[data-action="diet-owner"][data-owner="A"]');
  assert.match(progress(ui,'calories'),/1800/);assert.match(progress(ui,'calories'),/142/);
  const picker=ui.query('#tw-diet-goal');assert.ok(!picker || picker.disabled || picker.hidden);await goalLibrary(ui);
  for(const action of ['goal-edit','goal-delete'])assert.equal([...ui.window.document.querySelectorAll(`[data-action="${action}"][data-id="${first.id}"]`)].filter(button=>!button.disabled && !button.hidden).length,0);
  assert.equal(ui.commands().length,0);
});

test('goal selection with a lost receipt is reconciled once, and zero macro targets show stable excess values', async t => {
  const fixture = goalModel();
  fixture.run('A', 'diet.goal.create', {name:'仅热量目标', calories:100, carbs:0, protein:0, fat:0});
  const target = fixture.model.dietGoals.at(-1);
  let loseResponse = true;
  const ui = await webUI(t, {model:fixture.model, interceptRpc:async (request, invoke) => {
    const result = await invoke();
    if (request.command?.type === 'diet.goal.select' && loseResponse) {
      loseResponse = false;
      throw new Error('goal selection response lost');
    }
    return result;
  }});
  await openDiet(ui);
  await selectGoal(ui, target.id);
  assert.equal(ui.model().dietDayGoals.filter(selection => selection.owner === 'A' && selection.date === TODAY).length, 1);
  await ui.click('#tw-retry-save');
  const selections = ui.commands().filter(command => command.type === 'diet.goal.select');
  assert.equal(selections.length, 2);
  assert.equal(selections[0].id, selections[1].id);
  assert.equal(ui.element('#tw-diet-goal').value, target.id);
  assert.match(progress(ui, 'calories'), /超出/);
  assert.match(progress(ui, 'calories'), /42/);
  for (const name of ['calories', 'carbs', 'protein', 'fat']) {
    const text = progress(ui, name);
    assert.match(text, /超出/);
    assert.doesNotMatch(text, /NaN|Infinity|undefined/);
  }
  assert.match(progress(ui, 'carbs'), /24/);
  await selectGoal(ui, null);
  assert.equal(ui.element('#tw-diet-goal').value, '');
  assert.doesNotMatch(ui.element('#tw-content').textContent, /NaN|Infinity/);
});

test('tomorrow and later goals and food plans persist independently from today and remain shared read-only', async t => {
  const fixture = goalModel();
  const [todayGoal, tomorrowGoal] = fixture.model.dietGoals;
  const foodId = fixture.model.foods[0].id;
  const ui = await webUI(t, {model:fixture.model});
  await openDiet(ui);
  await selectGoal(ui, todayGoal.id);
  assert.equal(total(ui), 142);
  assert.equal(ui.element('[data-action="diet-day"][data-offset="1"]').disabled, false);
  await ui.click('[data-action="diet-day"][data-offset="1"]');
  assert.equal(ui.element('#tw-diet-date').value, TOMORROW);
  assert.match(ui.element('#tw-diet-heading').textContent, /饮食计划/);
  assert.equal(ui.element('#tw-diet-goal').value, '');
  assert.equal(total(ui), 0);
  await selectGoal(ui, tomorrowGoal.id);
  await ui.click('[data-action="diet-add"]');
  assert.equal(draft(ui, 'date'), TOMORROW);
  fill(ui, '#tw-diet-form', {foodId, quantity:2, note:'明天提前安排'});
  assert.equal(ui.element('#tw-diet-form').checkValidity(), true);
  await submit(ui);
  assert.equal(total(ui), 284);
  assert.equal(macro(ui, 'carbs'), 48);
  assert.equal(macro(ui, 'protein'), 10.4);
  assert.equal(macro(ui, 'fat'), 5.6);
  assert.match(progress(ui, 'calories'), /2300/);
  assert.match(progress(ui, 'calories'), /已安排/);
  assert.doesNotMatch(progress(ui, 'calories'), /已摄入/);
  assert.deepEqual(ui.commands().filter(command => command.type === 'diet.goal.select').map(command => command.payload), [
    {date:TODAY, goalId:todayGoal.id}, {date:TOMORROW, goalId:tomorrowGoal.id}
  ]);
  await ui.click('[data-action="diet-today"]');
  assert.equal(total(ui), 142);
  assert.equal(ui.element('#tw-diet-goal').value, todayGoal.id);
  assert.match(progress(ui, 'calories'), /1800/);
  ui.value('#tw-diet-date', '2026-12-31');
  await selectGoal(ui, todayGoal.id);
  await addEntry(ui, foodId, {date:'2026-12-31', quantity:0.5, note:'以后也能预设'});
  assert.equal(ui.element('#tw-diet-date').value, '2026-12-31');
  assert.equal(total(ui), 71);

  const reopened = await webUI(t, {model:ui.model()});
  await openDiet(reopened);
  assert.equal(total(reopened), 142);
  reopened.value('#tw-diet-date', TOMORROW);
  assert.equal(total(reopened), 284);
  assert.equal(reopened.element('#tw-diet-goal').value, tomorrowGoal.id);
  await selectGoal(reopened, null);
  assert.equal(reopened.model().dietDayGoals.some(goal => goal.date === TOMORROW), false);
  await reopened.click('[data-action="diet-today"]');
  assert.equal(reopened.element('#tw-diet-goal').value, todayGoal.id);
  reopened.value('#tw-diet-date', '2026-12-31');
  assert.equal(total(reopened), 71);
  assert.equal(reopened.element('#tw-diet-goal').value, todayGoal.id);

  const partner=await webUI(t,{model:ui.model(),actor:'B'});await openDiet(partner);
  await partner.click('[data-action="diet-owner"][data-owner="A"]');partner.value('#tw-diet-date',TOMORROW);
  assert.equal(total(partner),284);assert.equal(partner.element('#tw-diet-goal').value,tomorrowGoal.id);assert.equal(partner.element('#tw-diet-goal').disabled,true);
  for(const action of ['diet-add','diet-edit','diet-delete'])assert.equal(editableActions(partner,action).length,0);
  assert.equal(partner.commands().length,0);
});
