'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {webUI, seed} = require('./helpers/web-ui.cjs');

const TODAY = '2026-11-05';
const FOOD = {name:'原有食材', unit:'克', baseAmount:100, servingAmount:40, carbs:60, protein:13, fat:7, note:''};
function fixture(withEntry = false) {
  const source = seed();
  source.run('A', 'food.create', FOOD);
  const foodId = source.model.foods[0].id;
  if(withEntry)source.run('A', 'diet.create', {date:TODAY,foodId,quantity:1,note:'原有记录'});
  return source.model;
}
function values(ui, selector) { return Object.fromEntries(new ui.window.FormData(ui.element(selector))); }
function fill(ui, selector, next) {
  const form = ui.element(selector);
  for(const [key,value] of Object.entries(next)){
    const input = form.elements.namedItem(key);
    assert.ok(input, `missing ${key}`);input.value=String(value);
    input.dispatchEvent(new ui.window.Event('input',{bubbles:true}));
  }
}
async function submit(ui, selector) {
  ui.element(selector).dispatchEvent(new ui.window.Event('submit',{bubbles:true,cancelable:true}));
  await ui.settle();
}
async function record(ui) {
  await ui.click('[data-page="diet"]');
  await ui.click('[data-action="diet-add"]');
}
function foodCommands(ui) { return ui.commands().filter(command=>command.type==='food.create'); }

test('quick food creation returns to the complete record draft and selects the actual created food', async t => {
  const ui=await webUI(t,{model:fixture()});
  await record(ui);
  fill(ui,'#tw-diet-form',{date:'2026-11-06',quantity:2.5,note:'记录草稿\n保留备注'});
  const before=values(ui,'#tw-diet-form');
  await ui.click('[data-action="diet-new-food"]');
  assert.equal(ui.query('#tw-diet-form'),null);
  fill(ui,'#tw-food-form',{...FOOD,name:'快速新建牛奶',unit:'毫升',servingAmount:250});
  await submit(ui,'#tw-food-form');
  const created=ui.model().foods.find(food=>food.id===`food:${foodCommands(ui)[0].id}`);
  assert.equal(created.name,'快速新建牛奶');
  assert.deepEqual(values(ui,'#tw-diet-form'),{...before,foodId:created.id});
  await submit(ui,'#tw-diet-form');
  assert.equal(ui.model().dietEntries.length,1);
  assert.deepEqual({foodId:ui.model().dietEntries[0].foodId,date:ui.model().dietEntries[0].date,quantity:ui.model().dietEntries[0].quantity,note:ui.model().dietEntries[0].note},
    {foodId:created.id,date:'2026-11-06',quantity:2.5,note:'记录草稿\n保留备注'});
});

test('cancelling quick creation preserves the record draft and temporarily retains the unsaved food draft', async t => {
  const ui=await webUI(t,{model:fixture()});
  await record(ui);
  fill(ui,'#tw-diet-form',{date:'2026-11-06',quantity:0.75,note:'取消后也保留'});
  const before=values(ui,'#tw-diet-form');
  await ui.click('[data-action="diet-new-food"]');
  fill(ui,'#tw-food-form',{name:'尚未保存的食材',protein:20.5});
  await ui.click('#tw-editor [data-action="close"]');
  assert.deepEqual(values(ui,'#tw-diet-form'),before);
  assert.equal(foodCommands(ui).length,0);
  await ui.click('[data-action="diet-new-food"]');
  assert.equal(values(ui,'#tw-food-form').name,'尚未保存的食材');
  assert.equal(values(ui,'#tw-food-form').protein,'20.5');
  ui.element('#tw-food-form').dispatchEvent(new ui.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  assert.deepEqual(values(ui,'#tw-diet-form'),before);
  assert.equal(ui.model().foods.length,1);
});

test('quick creation from an existing record keeps entry identity and update baseline', async t => {
  const model=fixture(true),entryId=model.dietEntries[0].id;
  const ui=await webUI(t,{model});
  await ui.click('[data-page="diet"]');
  await ui.click('[data-action="diet-edit"]');
  fill(ui,'#tw-diet-form',{date:'2026-11-06',quantity:3,note:'修改记录草稿'});
  const before=values(ui,'#tw-diet-form');
  await ui.click('[data-action="diet-new-food"]');
  fill(ui,'#tw-food-form',{...FOOD,name:'替换食材'});
  await submit(ui,'#tw-food-form');
  assert.equal(values(ui,'#tw-diet-form').entryId,before.entryId);
  await submit(ui,'#tw-diet-form');
  assert.equal(ui.model().dietEntries.length,1);
  assert.equal(ui.model().dietEntries[0].id,entryId);
  assert.equal(ui.model().dietEntries[0].foodId,`food:${foodCommands(ui)[0].id}`);
  assert.equal(ui.model().dietEntries[0].quantity,3);
  assert.equal(ui.model().dietEntries[0].note,'修改记录草稿');
  assert.equal(ui.commands().at(-1).type,'diet.update');
});

test('quick creation works from an empty library while ordinary food-add keeps its existing flow', async t => {
  const ui=await webUI(t);
  await record(ui);
  assert.ok(ui.query('#tw-food-form'),'empty-library recording opens food creation');
  await ui.click('[data-action="diet-return-record"]');
  assert.equal(values(ui,'#tw-diet-form').date,TODAY);
  assert.equal(values(ui,'#tw-diet-form').quantity,'1');
  await ui.click('[data-action="diet-new-food"]');
  fill(ui,'#tw-food-form',FOOD);
  await submit(ui,'#tw-food-form');
  assert.ok(values(ui,'#tw-diet-form').foodId);
  await ui.click('#tw-editor [data-action="close"]');
  await ui.click('[data-action="diet-view"][data-view="foods"]');
  await ui.click('[data-action="food-add"]');
  assert.equal(ui.query('[data-action="diet-return-record"]'),null);
  fill(ui,'#tw-food-form',{...FOOD,name:'普通库中新建'});
  await submit(ui,'#tw-food-form');
  assert.equal(ui.element('#tw-editor').hidden,true);
  assert.equal(ui.query('#tw-diet-form'),null);
  assert.equal(ui.model().foods.length,2);
});

test('lost quick-create receipts reuse the original command and return without creating a duplicate', async t => {
  let lose=true;
  const ui=await webUI(t,{model:fixture(),interceptRpc:async(request,invoke)=>{
    const result=await invoke();
    if(request.command?.type==='food.create' && lose){lose=false;throw new Error('response lost');}
    return result;
  }});
  await record(ui);fill(ui,'#tw-diet-form',{date:'2026-11-06',quantity:2,note:'核对后返回'});
  const before=values(ui,'#tw-diet-form');
  await ui.click('[data-action="diet-new-food"]');
  fill(ui,'#tw-food-form',{...FOOD,name:'已保存待核对'});
  await submit(ui,'#tw-food-form');
  assert.equal(ui.model().foods.length,2);
  await ui.click('[data-action="diet-return-record"]');
  assert.ok(ui.query('#tw-food-form'),'unknown save must be reconciled before leaving its context');
  await ui.click('#tw-editor-notice [data-action="retry-save"]');
  const commands=foodCommands(ui);
  assert.equal(commands.length,2);
  assert.equal(commands[0].id,commands[1].id);
  assert.deepEqual(values(ui,'#tw-diet-form'),{...before,foodId:`food:${commands[0].id}`});
  assert.equal(ui.model().foods.length,2);
});

test('resubmitting an unchanged pending quick-create form selects food from the original request ID', async t => {
  let lose=true;
  const ui=await webUI(t,{model:fixture(),interceptRpc:async(request,invoke)=>{
    const result=await invoke();if(request.command?.type==='food.create' && lose){lose=false;throw new Error('lost');}return result;
  }});
  await record(ui);await ui.click('[data-action="diet-new-food"]');
  fill(ui,'#tw-food-form',{...FOOD,name:'重复提交核对'});
  await submit(ui,'#tw-food-form');await submit(ui,'#tw-food-form');
  const commands=foodCommands(ui);
  assert.equal(commands[0].id,commands[1].id);
  assert.equal(values(ui,'#tw-diet-form').foodId,`food:${commands[0].id}`);
  assert.equal(ui.model().foods.length,2);
});

test('receipt reconciliation preserves newer food input and leaves an explicit return to the record', async t => {
  let lose=true;
  const ui=await webUI(t,{model:fixture(),interceptRpc:async(request,invoke)=>{
    const result=await invoke();if(request.command?.type==='food.create' && lose){lose=false;throw new Error('lost');}return result;
  }});
  await record(ui);fill(ui,'#tw-diet-form',{quantity:1.75,note:'原始记录草稿'});
  const before=values(ui,'#tw-diet-form');
  await ui.click('[data-action="diet-new-food"]');
  fill(ui,'#tw-food-form',{...FOOD,name:'第一项已保存'});
  await submit(ui,'#tw-food-form');
  fill(ui,'#tw-food-form',{name:'第二项未保存',carbs:30});
  await submit(ui,'#tw-food-form');
  assert.equal(foodCommands(ui).length,1,'different input remains blocked behind the unknown save');
  await ui.click('#tw-editor-notice [data-action="retry-save"]');
  assert.equal(values(ui,'#tw-food-form').name,'第二项未保存');
  assert.ok(ui.query('[data-action="diet-return-record"]'));
  const firstId=`food:${foodCommands(ui)[0].id}`;
  await ui.click('[data-action="diet-return-record"]');
  assert.deepEqual(values(ui,'#tw-diet-form'),{...before,foodId:firstId});
  await ui.click('[data-action="diet-new-food"]');
  assert.equal(values(ui,'#tw-food-form').name,'第二项未保存');
  assert.equal(values(ui,'#tw-food-form').carbs,'30');
  await submit(ui,'#tw-food-form');
  assert.equal(ui.model().foods.length,3);
  assert.equal(values(ui,'#tw-diet-form').foodId,`food:${foodCommands(ui).at(-1).id}`);
});

test('account gating clears nested quick-create and record drafts before a new login', async t => {
  let deny=false;
  const ui=await webUI(t,{model:fixture(),interceptRpc:(request,invoke)=>{
    if(deny && request.action==='bootstrap')return {ok:false,error:{code:'FORBIDDEN',message:'账号已切换'}};
    return invoke();
  }});
  await record(ui);fill(ui,'#tw-diet-form',{quantity:2.5,note:'旧账号的记录草稿'});
  await ui.click('[data-action="diet-new-food"]');
  fill(ui,'#tw-food-form',{name:'旧账号的食材草稿'});
  deny=true;ui.window.document.dispatchEvent(new ui.window.Event('visibilitychange'));await ui.settle();
  assert.equal(ui.element('#tw-login').hidden,false);
  assert.equal(ui.element('#tw-editor').hidden,true);
  deny=false;
  ui.value('#tw-login-form [name="identifier"]','member-a');
  ui.value('#tw-login-form [name="password"]','password');
  await submit(ui,'#tw-login-form');
  await record(ui);assert.equal(values(ui,'#tw-diet-form').quantity,'1');
  assert.equal(values(ui,'#tw-diet-form').note,'');
  await ui.click('[data-action="diet-new-food"]');
  assert.equal(values(ui,'#tw-food-form').name,'');
  await ui.click('[data-action="diet-return-record"]');
  assert.equal(values(ui,'#tw-diet-form').note,'');
});
