'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {webUI} = require('./helpers/web-ui.cjs');
const {createEmptyModel, applyCommand} = require('../packages/domain/index.cjs');

function draft(ui, content) {
  const input=ui.element('#tw-requirement-form textarea');
  input.value=content;
  input.dispatchEvent(new ui.window.Event('input',{bubbles:true}));
}
async function submit(ui) {
  ui.element('#tw-requirement-form').dispatchEvent(new ui.window.Event('submit',{bubbles:true,cancelable:true}));
  await ui.settle();
}

test('web requirement pool has one input and persists content, trusted person and time across sessions', async t => {
  const ui=await webUI(t);
  await ui.click('[data-action="open-requirements"]');
  assert.equal(ui.query('#tw-requirement-form').elements.length,2);
  assert.match(ui.query('#tw-requirements-list').textContent,/还没有收集到需求/);
  draft(ui,'  想加一个搜索\n按关键字找日程。  ');
  await submit(ui);
  assert.equal(ui.model().requirements.length,1);
  assert.deepEqual(ui.commands()[0].payload,{content:'想加一个搜索\n按关键字找日程。'});
  assert.equal(ui.model().requirements[0].author,'A');
  assert.equal(ui.query('#tw-requirement-form textarea').value,'');
  assert.match(ui.query('#tw-requirements-list').textContent,/Liza/);
  assert.match(ui.query('#tw-requirements-list time').textContent,/12:00/);
  const partner=await webUI(t,{model:ui.model(),actor:'B'});
  await partner.click('[data-action="open-requirements"]');
  assert.match(partner.query('#tw-requirements-list').textContent,/想加一个搜索.*Liza/s);
});

test('web requirement list renders plain text, preserves paragraphs and sorts newest first',async t=>{
  let model=createEmptyModel();
  model=applyCommand(model,'A',{id:'first',type:'requirement.create',payload:{content:'较早的想法'}},{now:'2026-11-05T02:00:00Z'});
  model=applyCommand(model,'B',{id:'second',type:'requirement.create',payload:{content:'<img src=x onerror=alert(1)>\n再补一句'}},{now:'2026-11-05T04:00:00Z'});
  const ui=await webUI(t,{model});await ui.click('[data-action="open-requirements"]');
  assert.equal(ui.query('.tw-requirement').dataset.requirement,'requirement:second');
  assert.equal(ui.query('.tw-requirement img'),null);
  assert.match(ui.query('.tw-requirement p').textContent,/<img.*\n再补一句/);
});

test('web requirements reject blank text and keep drafts through close, refresh and conflict',async t=>{
  let conflict=true;
  const ui=await webUI(t,{interceptRpc:(request,invoke)=>{
    if(request.command?.type==='requirement.create' && conflict){conflict=false;return {ok:false,error:{code:'CONFLICT',message:'有更新'}};}
    return invoke();
  }});
  await ui.click('[data-action="open-requirements"]');draft(ui,'  \n  ');await submit(ui);
  assert.equal(ui.commands().length,0);
  draft(ui,'保留我的草稿');await ui.click('[data-action="close"]');await ui.click('[data-action="open-requirements"]');
  assert.equal(ui.query('#tw-requirement-form textarea').value,'保留我的草稿');
  await submit(ui);assert.equal(ui.model().requirements.length,0);
  assert.equal(ui.query('#tw-requirement-form textarea').value,'保留我的草稿');
  assert.match(ui.query('#tw-editor-notice').textContent,/重新操作/);
  await submit(ui);assert.equal(ui.model().requirements.length,1);
});

test('lost web save response can be reconciled once without erasing a newer draft',async t=>{
  let loseResponse=true;
  const ui=await webUI(t,{interceptRpc:async(request,invoke)=>{
    const result=await invoke();
    if(request.command?.type==='requirement.create' && loseResponse){loseResponse=false;throw new Error('response lost');}
    return result;
  }});
  await ui.click('[data-action="open-requirements"]');draft(ui,'已经保存但回执丢失');await submit(ui);
  assert.equal(ui.model().requirements.length,1);
  assert.equal(ui.query('#tw-requirement-form textarea').value,'已经保存但回执丢失');
  draft(ui,'下一条还没保存');await ui.click('#tw-editor-notice [data-action="retry-save"]');
  assert.equal(ui.model().requirements.length,1);
  assert.equal(ui.query('#tw-requirement-form textarea').value,'下一条还没保存');
  assert.equal(ui.commands()[0].id,ui.commands()[1].id);
  await submit(ui);assert.equal(ui.model().requirements.length,2);
});

test('requirement draft never crosses an account sign-out boundary',async t=>{
  const ui=await webUI(t);await ui.click('[data-action="open-requirements"]');draft(ui,'仅属于当前账号的草稿');
  await ui.click('[data-action="close"]');await ui.click('[data-action="sign-out"]');
  assert.equal(ui.query('#tw-editor').hidden,true);
  ui.value('#tw-login-form [name="identifier"]','member-a');ui.value('#tw-login-form [name="password"]','password');
  ui.element('#tw-login-form').dispatchEvent(new ui.window.Event('submit',{bubbles:true,cancelable:true}));await ui.settle();
  await ui.click('[data-action="open-requirements"]');assert.equal(ui.query('#tw-requirement-form textarea').value,'');
});
