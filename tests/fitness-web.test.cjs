'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {webUI,seed} = require('./helpers/web-ui.cjs');
const TODAY='2026-11-05',YESTERDAY='2026-11-04';
const EXERCISE={name:'杠铃深蹲',note:'固定动作口径'};
const MIXED=[{weight:20,reps:12},{weight:25,reps:10},{weight:30,reps:8}];
const activeEntries=ui=>(ui.model().workoutEntries || []).filter(entry=>!entry.deletedAt);
const activeExercises=ui=>(ui.model().exercises || []).filter(exercise=>!exercise.deletedAt);
const rows=ui=>[...ui.element('#tw-workout-sets').querySelectorAll('[data-workout-set]')];
const fields=(ui,selector='#tw-workout-form')=>Object.fromEntries(new ui.window.FormData(ui.element(selector)));
const open=ui=>ui.click('[data-page="fitness"]');
const library=ui=>ui.click('[data-action="fitness-view"][data-view="exercises"]');
const daily=ui=>ui.click('[data-action="fitness-view"][data-view="daily"]');
const text=ui=>ui.element('#tw-content').textContent.replace(/,/g,'');
function fill(ui,selector,values){
  for(const [name,value] of Object.entries(values)){
    const input=ui.element(selector).elements.namedItem(name);assert.ok(input,`missing ${name}`);
    input.value=String(value);
    input.dispatchEvent(new ui.window.Event('input',{bubbles:true}));
    input.dispatchEvent(new ui.window.Event('change',{bubbles:true}));
  }
}
async function fillSets(ui,sets){
  while(rows(ui).length<sets.length)await ui.click('[data-action="workout-add-set"]');
  while(rows(ui).length>sets.length)await ui.click(`[data-action="workout-remove-set"][data-index="${rows(ui).length-1}"]`);
  for(const [index,set] of sets.entries())fill(ui,'#tw-workout-form',{[`weight${index}`]:set.weight,[`reps${index}`]:set.reps});
}
function formSets(ui){const values=fields(ui);return rows(ui).map((_,i)=>({weight:Number(values[`weight${i}`]),reps:Number(values[`reps${i}`])}));}
function searchExercises(ui, select, query){
  const picker=ui.element(select).closest('[data-searchable-select]');
  const input=picker.querySelector('[data-searchable-select-input]');
  input.focus();
  input.value=query;
  input.dispatchEvent(new ui.window.Event('input',{bubbles:true}));
  return { input, status:picker.querySelector('[data-searchable-select-empty]'),
    options:[...picker.querySelectorAll('[data-searchable-select-option]')].filter(option=>!option.closest('[hidden]')) };
}
function pressSearchKey(ui,input,key){
  const event=new ui.window.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true});
  input.dispatchEvent(event);
  assert.equal(event.defaultPrevented,true);
}
async function submit(ui,selector='#tw-workout-form'){
  ui.element(selector).dispatchEvent(new ui.window.Event('submit',{bubbles:true,cancelable:true}));await ui.settle();
}
function fixture({exercises=[EXERCISE],entries=[],days=[]}={}){
  const source=seed();for(const exercise of exercises)source.run('A','exercise.create',exercise);
  const exerciseIds=source.model.exercises.map(exercise=>exercise.id);
  for(const day of days){const {owner='A',...values}=day;source.run(owner,'workout.day.set',values);}
  for(const entry of entries){const {owner='A',exerciseIndex=0,...values}=entry;source.run(owner,'workout.create',{date:TODAY,exerciseId:exerciseIds[exerciseIndex],sets:MIXED,note:'',...values});}
  return {model:source.model,exerciseIds};
}
async function record(ui){await open(ui);await ui.click('[data-action="fitness-new"]');}
async function quick(ui){await ui.click('[data-action="workout-new-exercise"]');}
async function setDayLocation(ui,location){
  await ui.click('[data-action="workout-day-location"]');
  fill(ui,'#tw-workout-day-form',{location});await submit(ui,'#tw-workout-day-form');
}
function lostResponse(type){let lose=true;return async(request,invoke)=>{const result=await invoke();if(request.command?.type===type && lose){lose=false;throw new Error('response lost');}return result;};}

test('fitness opens an old empty space and shared exercise maintenance uses trusted member identity',async t=>{
  const ui=await webUI(t);await open(ui);assert.equal(ui.element('#tw-fitness-date').value,TODAY);assert.equal(ui.commands().length,0);
  await library(ui);await ui.click('[data-action="exercise-new"]');fill(ui,'#tw-exercise-form',{name:'  杠铃深蹲  ',note:'  固定动作口径  '});await submit(ui,'#tw-exercise-form');
  assert.deepEqual(activeExercises(ui).map(({name,note,owner})=>({name,note,owner})),[{...EXERCISE,owner:'A'}]);
  assert.equal(Object.hasOwn(ui.commands()[0].payload,'owner'),false);
  const partner=await webUI(t,{model:ui.model(),actor:'B'});await open(partner);await library(partner);
  await partner.click(`[data-action="exercise-edit"][data-id="${activeExercises(ui)[0].id}"]`);fill(partner,'#tw-exercise-form',{name:'标准深蹲'});await submit(partner,'#tw-exercise-form');
  assert.equal(partner.model().exercises[0].owner,'A');assert.equal(partner.model().exercises[0].updatedBy,'B');
});

test('one workout saves three different weights and reps, reopens all sets and edits one set without changing identity',async t=>{
  const data=fixture(),ui=await webUI(t,{model:data.model});await record(ui);assert.equal(rows(ui).length,1);
  assert.equal(ui.element('#tw-workout-form').elements.namedItem('weight'),null);assert.equal(ui.element('#tw-workout-form').elements.namedItem('reps'),null);
  fill(ui,'#tw-workout-form',{exerciseId:data.exerciseIds[0],note:'  今日逐组完成  '});await fillSets(ui,MIXED);await submit(ui);
  const entry=activeEntries(ui)[0];assert.equal(activeEntries(ui).length,1);assert.deepEqual(entry.sets,MIXED);assert.equal(Object.hasOwn(entry,'weight'),false);assert.equal(Object.hasOwn(entry,'reps'),false);
  assert.deepEqual(ui.commands().at(-1).payload,{date:TODAY,exerciseId:data.exerciseIds[0],sets:MIXED,note:'今日逐组完成'});assert.match(text(ui),/730/);
  const reopened=await webUI(t,{model:ui.model()});await open(reopened);await reopened.click(`[data-action="fitness-edit"][data-id="${entry.id}"]`);assert.deepEqual(formSets(reopened),MIXED);
  fill(reopened,'#tw-workout-form',{weight1:27.5,reps1:9});await submit(reopened);
  assert.equal(activeEntries(reopened).length,1);assert.equal(activeEntries(reopened)[0].id,entry.id);assert.equal(activeEntries(reopened)[0].createdAt,entry.createdAt);
  assert.deepEqual(activeEntries(reopened)[0].sets,[MIXED[0],{weight:27.5,reps:9},MIXED[2]]);
});

test('adding and removing a middle set preserves other values, order and unique form field names',async t=>{
  const data=fixture(),ui=await webUI(t,{model:data.model});await record(ui);fill(ui,'#tw-workout-form',{exerciseId:data.exerciseIds[0],note:'动态组数'});await fillSets(ui,MIXED);
  await ui.click('[data-action="workout-remove-set"][data-index="1"]');assert.deepEqual(formSets(ui),[MIXED[0],MIXED[2]]);assert.equal(fields(ui).note,'动态组数');
  await ui.click('[data-action="workout-add-set"]');fill(ui,'#tw-workout-form',{weight2:32.5,reps2:6});
  const names=[...ui.element('#tw-workout-form').elements].map(input=>input.name).filter(Boolean);assert.equal(new Set(names).size,names.length);
  await submit(ui);assert.deepEqual(activeEntries(ui)[0].sets,[MIXED[0],MIXED[2],{weight:32.5,reps:6}]);
});

test('selecting an exercise recalls its complete latest set pattern for the member without changing date or note',async t=>{
  const bench=[{weight:15,reps:15},{weight:20,reps:12}],data=fixture({exercises:[EXERCISE,{name:'Dumbbell Press',note:''},{name:'Dumbbell Row',note:''}],entries:[{date:'2026-11-01',sets:[{weight:10,reps:20}]},{date:YESTERDAY},{owner:'B',sets:[{weight:100,reps:3}]},{date:YESTERDAY,exerciseIndex:1,sets:bench}]});
  const ui=await webUI(t,{model:data.model});await record(ui);fill(ui,'#tw-workout-form',{date:TODAY,note:'保留备注',exerciseId:data.exerciseIds[0]});assert.deepEqual(formSets(ui),MIXED);
  const select=ui.element('#tw-workout-exercise');
  assert.ok(select.hidden,'the backing form select is not another visible control');
  const full=searchExercises(ui,select,'');
  assert.equal(full.input.getAttribute('role'),'combobox');
  assert.deepEqual(full.options.map(option=>option.dataset.value),data.exerciseIds);
  const noMatches=searchExercises(ui,select,'找不到的动作');
  assert.equal(select.value,data.exerciseIds[0]);
  assert.match(noMatches.status.textContent,/没有匹配/);
  assert.equal(noMatches.status.hidden,false);
  pressSearchKey(ui,noMatches.input,'Enter');
  assert.deepEqual(formSets(ui),MIXED);
  pressSearchKey(ui,noMatches.input,'Escape');
  assert.equal(noMatches.input.value,EXERCISE.name);
  assert.equal(noMatches.input.getAttribute('aria-expanded'),'false');
  const match=searchExercises(ui,select,' pReSS ');
  assert.deepEqual(match.options.map(option=>option.dataset.value),[data.exerciseIds[1]]);
  assert.equal(select.value,data.exerciseIds[0]);
  assert.equal(match.status.hidden,true);
  pressSearchKey(ui,match.input,'Enter');
  assert.equal(select.value,data.exerciseIds[1]);assert.deepEqual(formSets(ui),bench);assert.equal(fields(ui).date,TODAY);assert.equal(fields(ui).note,'保留备注');assert.equal(ui.commands().length,0);
});

test('history exercise search keeps the active filter until a matching exercise is selected',async t=>{
  const data=fixture({exercises:[EXERCISE,{name:'Bench Press',note:''}],entries:[{},{exerciseIndex:1}]});
  const ui=await webUI(t,{model:data.model});await open(ui);
  await ui.click(`[data-action="fitness-history"][data-exercise-id="${data.exerciseIds[0]}"]`);
  const selector='#tw-fitness-exercise-filter';
  const match=searchExercises(ui,selector,'BENCH');
  assert.equal(ui.element(selector).value,data.exerciseIds[0]);
  assert.ok(ui.query(`[data-workout-entry="${data.model.workoutEntries[0].id}"]`));
  const option=match.options.find(option=>option.dataset.value===data.exerciseIds[1]);
  assert.ok(option);
  await ui.click(option);
  assert.equal(ui.element(selector).value,data.exerciseIds[1]);
  assert.equal(ui.query(`[data-workout-entry="${data.model.workoutEntries[0].id}"]`),null);
  assert.ok(ui.query(`[data-workout-entry="${data.model.workoutEntries[1].id}"]`));
  assert.deepEqual(ui.commands(),[]);
});

test('daily and full historical records isolate members and calculate peak and volume across individual sets',async t=>{
  const data=fixture({entries:[{},{date:'2026-10-01',sets:[{weight:35,reps:5}]},{owner:'B',sets:[{weight:100,reps:3},{weight:110,reps:2}]}]}),ui=await webUI(t,{model:data.model});await open(ui);
  assert.equal(ui.window.document.querySelectorAll('[data-workout-entry]').length,1);assert.match(text(ui),/730/);
  await ui.click(`[data-action="fitness-history"][data-exercise-id="${data.exerciseIds[0]}"]`);assert.equal(ui.window.document.querySelectorAll('[data-workout-entry]').length,2);assert.match(ui.element('.tw-fitness-peak').textContent,/35/);assert.doesNotMatch(ui.element('.tw-fitness-peak').textContent,/110/);assert.match(text(ui),/2026[-.\/]10[-.\/]01/);
  await daily(ui);ui.value('#tw-fitness-date','2026-10-01');assert.match(text(ui),/35/);await ui.click('[data-action="fitness-today"]');
  assert.equal(ui.query('[data-action="fitness-owner"]'),null);
  const forged=ui.window.document.createElement('button');forged.dataset.action='fitness-owner';forged.dataset.owner='B';ui.element('#tw-content').append(forged);await ui.click(forged);forged.remove();
  assert.match(text(ui),/730/);assert.equal(ui.query(`[data-workout-entry="${data.model.workoutEntries[2].id}"]`),null);
  const partner=await webUI(t,{model:data.model,actor:'B'});await open(partner);assert.match(text(partner),/520/);
  assert.equal(partner.window.document.querySelectorAll('[data-workout-entry]').length,1);assert.equal(partner.query('[data-action="fitness-owner"]'),null);
  assert.equal(ui.commands().length,0);
});

test('renaming and removing an exercise preserves historical sets and permits correcting an existing workout',async t=>{
  const data=fixture({exercises:[EXERCISE,{name:'引体向上',note:''}],entries:[{date:'2026-10-01',sets:[{weight:10,reps:15}]},{}]}),id=data.exerciseIds[0],entryId=data.model.workoutEntries.at(-1).id,ui=await webUI(t,{model:data.model});await open(ui);await library(ui);
  await ui.click(`[data-action="exercise-edit"][data-id="${id}"]`);fill(ui,'#tw-exercise-form',{name:'高杠深蹲'});await submit(ui,'#tw-exercise-form');assert.deepEqual(ui.model().workoutEntries.map(entry=>entry.exerciseSnapshot.name),['杠铃深蹲','杠铃深蹲']);
  await ui.click(`[data-action="fitness-history"][data-exercise-id="${id}"]`);assert.match(text(ui),/2026[-.\/]10[-.\/]01/);await library(ui);await ui.click(`[data-action="exercise-delete"][data-id="${id}"]`);await submit(ui,'#tw-exercise-delete-form');assert.ok(ui.model().exercises[0].deletedAt);
  await daily(ui);await ui.click(`[data-action="fitness-edit"][data-id="${entryId}"]`);assert.deepEqual(formSets(ui),MIXED);fill(ui,'#tw-workout-form',{reps2:9});await submit(ui);assert.deepEqual(activeEntries(ui).find(entry=>entry.id===entryId).sets,[MIXED[0],MIXED[1],{weight:30,reps:9}]);
  await ui.click('[data-action="fitness-new"]');assert.equal([...ui.element('#tw-workout-form [name="exerciseId"]').options].some(option=>option.value===id && !option.disabled),false);await ui.click('#tw-editor [data-action="close"]');await ui.click(`[data-action="fitness-delete"][data-id="${entryId}"]`);await submit(ui,'#tw-workout-delete-form');assert.equal(activeEntries(ui).length,1);
});

test('per-set forms accept zero weight and reject future dates, fractional reps and incomplete added rows',async t=>{
  const data=fixture(),ui=await webUI(t,{model:data.model});await record(ui);fill(ui,'#tw-workout-form',{exerciseId:data.exerciseIds[0]});await fillSets(ui,[{weight:0,reps:12},{weight:0,reps:10}]);await submit(ui);assert.deepEqual(activeEntries(ui)[0].sets,[{weight:0,reps:12},{weight:0,reps:10}]);
  await ui.click('[data-action="fitness-new"]');fill(ui,'#tw-workout-form',{exerciseId:data.exerciseIds[0],date:'2026-11-06'});await fillSets(ui,[{weight:10,reps:12}]);await submit(ui);assert.equal(activeEntries(ui).length,1);
  fill(ui,'#tw-workout-form',{date:TODAY,reps0:1.5});await submit(ui);assert.equal(activeEntries(ui).length,1);fill(ui,'#tw-workout-form',{reps0:12});await ui.click('[data-action="workout-add-set"]');fill(ui,'#tw-workout-form',{weight1:'',reps1:''});await submit(ui);assert.equal(activeEntries(ui).length,1);assert.equal(ui.commands().filter(command=>command.type==='workout.create').length,1);
});

test('a conflicting workout save preserves all dynamic rows for a deliberate retry',async t=>{
  let conflict=true;const data=fixture(),ui=await webUI(t,{model:data.model,interceptRpc:(request,invoke)=>{if(request.command?.type==='workout.create' && conflict){conflict=false;return {ok:false,error:{code:'CONFLICT',message:'有更新'}};}return invoke();}});
  await record(ui);fill(ui,'#tw-workout-form',{exerciseId:data.exerciseIds[0],note:'等我核对'});await fillSets(ui,MIXED);const before=fields(ui);await submit(ui);assert.equal(activeEntries(ui).length,0);assert.equal(rows(ui).length,3);assert.deepEqual(fields(ui),before);await submit(ui);assert.deepEqual(activeEntries(ui)[0].sets,MIXED);
});

test('lost workout receipts reconcile once and retain later changes and newly added set drafts',async t=>{
  const data=fixture(),ui=await webUI(t,{model:data.model,interceptRpc:lostResponse('workout.create')});await record(ui);fill(ui,'#tw-workout-form',{exerciseId:data.exerciseIds[0],note:'第一条已保存'});await fillSets(ui,[{weight:20,reps:12}]);await submit(ui);assert.equal(activeEntries(ui).length,1);
  await fillSets(ui,MIXED);fill(ui,'#tw-workout-form',{weight0:22.5,note:'新增两组的下一条草稿'});const before=fields(ui);await ui.click('#tw-editor-notice [data-action="retry-save"]');const commands=ui.commands().filter(command=>command.type==='workout.create');assert.equal(commands[0].id,commands[1].id);assert.equal(activeEntries(ui).length,1);assert.deepEqual(fields(ui),before);await submit(ui);assert.equal(activeEntries(ui).length,2);assert.deepEqual(activeEntries(ui)[1].sets,[{weight:22.5,reps:12},MIXED[1],MIXED[2]]);
});

test('quick exercise creation returns every set and selects the saved exercise',async t=>{
  const data=fixture({days:[{date:YESTERDAY,location:'补记健身房'}]}),ui=await webUI(t,{model:data.model});await record(ui);fill(ui,'#tw-workout-form',{date:YESTERDAY,note:'新动作草稿'});await fillSets(ui,MIXED);const before=fields(ui);await quick(ui);fill(ui,'#tw-exercise-form',{name:'哑铃侧平举',note:'双侧各完成'});await submit(ui,'#tw-exercise-form');const command=ui.commands().find(command=>command.type==='exercise.create'),exerciseId=`exercise:${command.id}`;
  assert.deepEqual(fields(ui),{...before,exerciseId});assert.deepEqual(formSets(ui),MIXED);assert.match(ui.element('#tw-workout-day-location').textContent,/补记健身房/);await submit(ui);assert.equal(activeEntries(ui)[0].exerciseId,exerciseId);assert.deepEqual(activeEntries(ui)[0].sets,MIXED);assert.equal(activeEntries(ui)[0].date,YESTERDAY);assert.equal(activeEntries(ui)[0].location,'补记健身房');
});

test('reconciling a lost workout update preserves later edited and added sets and advances the baseline',async t=>{
  const data=fixture({entries:[{}]}),entryId=data.model.workoutEntries[0].id,ui=await webUI(t,{model:data.model,interceptRpc:lostResponse('workout.update')});await open(ui);await ui.click(`[data-action="fitness-edit"][data-id="${entryId}"]`);fill(ui,'#tw-workout-form',{weight1:27.5});await submit(ui);assert.equal(activeEntries(ui)[0].sets[1].weight,27.5);
  await ui.click('[data-action="workout-add-set"]');fill(ui,'#tw-workout-form',{weight0:22.5,weight3:35,reps3:5});const before=fields(ui);await ui.click('#tw-editor-notice [data-action="retry-save"]');assert.deepEqual(fields(ui),before);await submit(ui);assert.equal(activeEntries(ui).length,1);assert.deepEqual(activeEntries(ui)[0].sets,[{weight:22.5,reps:12},{weight:27.5,reps:10},MIXED[2],{weight:35,reps:5}]);
});

test('an open workout protects its set draft from page switches and sign-out clears it',async t=>{
  const data=fixture(),ui=await webUI(t,{model:data.model});await record(ui);await fillSets(ui,MIXED);fill(ui,'#tw-workout-form',{note:'仅属于当前账号'});await ui.click('[data-page="diet"]');assert.equal(fields(ui).note,'仅属于当前账号');assert.deepEqual(formSets(ui),MIXED);await ui.click('#tw-editor [data-action="close"]');await ui.click('[data-action="sign-out"]');assert.equal(ui.element('#tw-login').hidden,false);
  ui.value('#tw-login-form [name="identifier"]','member-a');ui.value('#tw-login-form [name="password"]','password');await submit(ui,'#tw-login-form');await record(ui);assert.equal(fields(ui).note,'');assert.equal(rows(ui).length,1);assert.equal(activeEntries(ui).length,0);
});

test('an empty library opens quick creation and cancellation restores all workout set rows and nested action draft',async t=>{
  const ui=await webUI(t);await record(ui);assert.ok(ui.query('#tw-exercise-form'));await ui.click('[data-action="workout-return-record"]');assert.equal(fields(ui).date,TODAY);await fillSets(ui,MIXED);fill(ui,'#tw-workout-form',{date:YESTERDAY,note:'草稿保留\n第二行'});const before=fields(ui);await quick(ui);fill(ui,'#tw-exercise-form',{name:'尚未保存动作',note:'器械档位 3'});await ui.click('#tw-editor [data-action="close"]');assert.deepEqual(fields(ui),before);assert.equal(activeExercises(ui).length,0);
  await quick(ui);assert.deepEqual(fields(ui,'#tw-exercise-form'),{name:'尚未保存动作',note:'器械档位 3'});ui.element('#tw-exercise-form').dispatchEvent(new ui.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));assert.deepEqual(fields(ui),before);assert.equal(ui.commands().length,0);
});

test('quick creation from an existing workout preserves identity, all sets and its update baseline',async t=>{
  const data=fixture({entries:[{}]}),entryId=data.model.workoutEntries[0].id,ui=await webUI(t,{model:data.model});await open(ui);await ui.click(`[data-action="fitness-edit"][data-id="${entryId}"]`);fill(ui,'#tw-workout-form',{date:YESTERDAY,weight1:27.5,note:'修改的训练'});await ui.click('[data-action="workout-add-set"]');fill(ui,'#tw-workout-form',{weight3:35,reps3:6});const before=fields(ui);await quick(ui);fill(ui,'#tw-exercise-form',{name:'替换动作',note:'另一器械'});await submit(ui,'#tw-exercise-form');const command=ui.commands().find(command=>command.type==='exercise.create');assert.deepEqual(fields(ui),{...before,exerciseId:`exercise:${command.id}`});await submit(ui);
  assert.equal(activeEntries(ui).length,1);assert.equal(activeEntries(ui)[0].id,entryId);assert.equal(activeEntries(ui)[0].date,YESTERDAY);assert.deepEqual(activeEntries(ui)[0].sets,[MIXED[0],{weight:27.5,reps:10},MIXED[2],{weight:35,reps:6}]);assert.equal(ui.commands().at(-1).type,'workout.update');
});

test('lost quick-create receipts reconcile before returning and restore all sets with the original saved action',async t=>{
  const data=fixture(),ui=await webUI(t,{model:data.model,interceptRpc:lostResponse('exercise.create')});await record(ui);await fillSets(ui,MIXED);fill(ui,'#tw-workout-form',{date:YESTERDAY,note:'等待核对返回'});const before=fields(ui);await quick(ui);fill(ui,'#tw-exercise-form',{name:'保存后回执丢失',note:''});await submit(ui,'#tw-exercise-form');assert.equal(activeExercises(ui).length,2);await ui.click('[data-action="workout-return-record"]');assert.ok(ui.query('#tw-exercise-form'));await ui.click('#tw-editor-notice [data-action="retry-save"]');const commands=ui.commands().filter(command=>command.type==='exercise.create');assert.equal(commands.length,2);assert.equal(commands[0].id,commands[1].id);assert.deepEqual(fields(ui),{...before,exerciseId:`exercise:${commands[0].id}`});assert.equal(rows(ui).length,3);assert.equal(activeExercises(ui).length,2);
});

test('unchanged pending quick-create resubmission reconciles the original request and restores the set draft',async t=>{
  const data=fixture(),ui=await webUI(t,{model:data.model,interceptRpc:lostResponse('exercise.create')});await record(ui);await fillSets(ui,MIXED);await quick(ui);fill(ui,'#tw-exercise-form',{name:'重复提交核对动作',note:''});await submit(ui,'#tw-exercise-form');await submit(ui,'#tw-exercise-form');const commands=ui.commands().filter(command=>command.type==='exercise.create');assert.equal(commands.length,2);assert.equal(commands[0].id,commands[1].id);assert.equal(fields(ui).exerciseId,`exercise:${commands[0].id}`);assert.deepEqual(formSets(ui),MIXED);assert.equal(activeExercises(ui).length,2);
});

test('quick-create reconciliation retains a newer action draft and returns to unchanged dynamic workout rows',async t=>{
  const data=fixture(),ui=await webUI(t,{model:data.model,interceptRpc:lostResponse('exercise.create')});await record(ui);await fillSets(ui,MIXED);fill(ui,'#tw-workout-form',{date:YESTERDAY,note:'原始训练草稿'});const before=fields(ui);await quick(ui);fill(ui,'#tw-exercise-form',{name:'第一项已保存',note:'档位1'});await submit(ui,'#tw-exercise-form');fill(ui,'#tw-exercise-form',{name:'第二项未保存',note:'档位2'});await submit(ui,'#tw-exercise-form');assert.equal(ui.commands().filter(command=>command.type==='exercise.create').length,1);await ui.click('#tw-editor-notice [data-action="retry-save"]');assert.equal(fields(ui,'#tw-exercise-form').name,'第二项未保存');await ui.click('[data-action="workout-return-record"]');const first=ui.commands().find(command=>command.type==='exercise.create');assert.deepEqual(fields(ui),{...before,exerciseId:`exercise:${first.id}`});await quick(ui);assert.deepEqual(fields(ui,'#tw-exercise-form'),{name:'第二项未保存',note:'档位2'});await submit(ui,'#tw-exercise-form');const created=ui.commands().filter(command=>command.type==='exercise.create');assert.equal(activeExercises(ui).length,3);assert.equal(fields(ui).exerciseId,`exercise:${created.at(-1).id}`);assert.deepEqual(formSets(ui),MIXED);
});

test('account gating clears nested workout rows and exercise drafts before a new login',async t=>{
  let deny=false;const data=fixture(),ui=await webUI(t,{model:data.model,interceptRpc:(request,invoke)=>deny && request.action==='bootstrap'?{ok:false,error:{code:'FORBIDDEN',message:'账号已切换'}}:invoke()});await record(ui);await fillSets(ui,MIXED);fill(ui,'#tw-workout-form',{note:'旧账号训练草稿'});await quick(ui);fill(ui,'#tw-exercise-form',{name:'旧账号动作草稿',note:'旧备注'});deny=true;ui.window.document.dispatchEvent(new ui.window.Event('visibilitychange'));await ui.settle();assert.equal(ui.element('#tw-login').hidden,false);assert.equal(ui.element('#tw-editor').hidden,true);deny=false;
  ui.value('#tw-login-form [name="identifier"]','member-a');ui.value('#tw-login-form [name="password"]','password');await submit(ui,'#tw-login-form');await record(ui);assert.equal(fields(ui).note,'');assert.equal(rows(ui).length,1);await quick(ui);assert.deepEqual(fields(ui,'#tw-exercise-form'),{name:'',note:''});await ui.click('[data-action="workout-return-record"]');assert.equal(fields(ui).note,'');assert.equal(rows(ui).length,1);
});

test('removing a set at the hundred-set limit reenables adding one and keeps the full ordered workout',async t=>{
  const sets=Array.from({length:100},(_,index)=>({weight:index+1,reps:1}));
  const data=fixture({entries:[{sets}]}),entryId=data.model.workoutEntries[0].id,ui=await webUI(t,{model:data.model});
  await open(ui);await ui.click(`[data-action="fitness-edit"][data-id="${entryId}"]`);
  assert.equal(rows(ui).length,100);assert.equal(ui.element('[data-action="workout-add-set"]').disabled,true);
  await ui.click('[data-action="workout-remove-set"][data-index="99"]');
  assert.equal(rows(ui).length,99);assert.equal(ui.element('[data-action="workout-add-set"]').disabled,false);
  await ui.click('[data-action="workout-add-set"]');
  assert.equal(rows(ui).length,100);assert.equal(ui.element('[data-action="workout-add-set"]').disabled,true);
  fill(ui,'#tw-workout-form',{weight99:100,reps99:1});await submit(ui);
  assert.deepEqual(activeEntries(ui)[0].sets,sets);
});

test('removing only a trailing identical set still protects the unsaved draft from an outside click',async t=>{
  const same={weight:20,reps:10},data=fixture({entries:[{sets:[same,same,same]}]}),entryId=data.model.workoutEntries[0].id,ui=await webUI(t,{model:data.model});
  await open(ui);await ui.click(`[data-action="fitness-edit"][data-id="${entryId}"]`);
  await ui.click('[data-action="workout-remove-set"][data-index="2"]');
  await ui.click('#tw-content');
  assert.equal(ui.element('#tw-editor').hidden,false);
  assert.equal(rows(ui).length,2);
  assert.match(ui.element('#tw-editor-notice').textContent,/还没保存/);
  assert.equal(activeEntries(ui)[0].sets.length,3,'outside click cannot commit the removed set');
  await submit(ui);assert.deepEqual(activeEntries(ui)[0].sets,[same,same]);
});

test('one daily location applies to every action and changing or clearing it preserves all completed sets',async t=>{
  const data=fixture({exercises:[EXERCISE,{name:'卧推',note:''}]}),ui=await webUI(t,{model:data.model});
  await open(ui);assert.match(ui.element('#tw-fitness-day-location').textContent,/未(?:设置|标记)/);
  await setDayLocation(ui,'  公司健身房  ');
  assert.equal(ui.model().workoutDays.length,1);assert.equal(ui.model().workoutDays[0].location,'公司健身房');
  assert.equal((ui.model().workoutEntries || []).length,0,'a blank training day can have its location set before any action');
  const patterns=[MIXED,[{weight:15,reps:12},{weight:20,reps:8}]];
  for(const [index,exerciseId] of data.exerciseIds.entries()){
    await ui.click('[data-action="fitness-new"]');
    assert.equal(ui.element('#tw-workout-form').elements.namedItem('location'),null);
    assert.match(ui.element('#tw-workout-day-location').textContent,/公司健身房/);
    fill(ui,'#tw-workout-form',{exerciseId});await fillSets(ui,patterns[index]);await submit(ui);
  }
  assert.deepEqual(activeEntries(ui).map(entry=>entry.location),['公司健身房','公司健身房']);
  const before=activeEntries(ui).map(entry=>({id:entry.id,sets:entry.sets,createdAt:entry.createdAt}));
  await setDayLocation(ui,'  家附近  ');
  assert.equal(ui.model().workoutDays.length,1);assert.deepEqual(activeEntries(ui).map(entry=>entry.location),['家附近','家附近']);
  assert.deepEqual(activeEntries(ui).map(entry=>({id:entry.id,sets:entry.sets,createdAt:entry.createdAt})),before);
  await ui.click(`[data-action="fitness-repeat"][data-id="${before[0].id}"]`);
  assert.match(ui.element('#tw-workout-day-location').textContent,/家附近/);assert.deepEqual(formSets(ui),MIXED);
  await ui.click('#tw-editor [data-action="close"]');
  await setDayLocation(ui,'');assert.equal(ui.model().workoutDays[0].location,'');
  assert.deepEqual(activeEntries(ui).map(entry=>entry.location),['','']);
  assert.deepEqual(activeEntries(ui).map(entry=>entry.sets),patterns);
});

test('different dates keep independent locations and action date changes recall only the target day location',async t=>{
  const company=[{weight:20,reps:12},{weight:25,reps:10}],home=[{weight:45,reps:8}];
  const data=fixture({days:[{date:'2026-11-01',location:'公司'},{date:YESTERDAY,location:'家附近'},{date:TODAY,location:'公司'}],entries:[
    {date:'2026-11-01',sets:company},{date:YESTERDAY,sets:home}
  ]}),ui=await webUI(t,{model:data.model});
  await open(ui);assert.match(ui.element('#tw-fitness-day-location').textContent,/公司/);
  ui.value('#tw-fitness-date',YESTERDAY);assert.match(ui.element('#tw-fitness-day-location').textContent,/家附近/);
  await setDayLocation(ui,'家附近（旧日补记）');
  assert.equal(ui.model().workoutDays.find(day=>day.date===TODAY).location,'公司');
  await ui.click('[data-action="fitness-today"]');
  await ui.click('[data-action="fitness-new"]');fill(ui,'#tw-workout-form',{exerciseId:data.exerciseIds[0],note:'按日期参考地点'});
  assert.deepEqual(formSets(ui),company);assert.match(ui.element('#tw-workout-day-location').textContent,/公司/);
  fill(ui,'#tw-workout-form',{date:YESTERDAY});
  assert.deepEqual(formSets(ui),home);assert.match(ui.element('#tw-workout-day-location').textContent,/家附近（旧日补记）/);
  fill(ui,'#tw-workout-form',{date:'2026-11-03'});
  assert.match(ui.element('#tw-workout-day-location').textContent,/未(?:设置|标记)/);
  assert.equal(rows(ui).length,1);assert.equal(fields(ui).weight0,'');assert.equal(fields(ui).reps0,'');
  assert.equal(ui.query('#tw-workout-preview .tw-fitness-sets-table'),null);
  fill(ui,'#tw-workout-form',{date:YESTERDAY});assert.deepEqual(formSets(ui),home);await submit(ui);
  const saved=activeEntries(ui).at(-1);assert.equal(saved.date,YESTERDAY);assert.equal(saved.location,'家附近（旧日补记）');
  assert.equal(ui.commands().at(-1).payload.location,undefined);
});

test('conflicting daily location saves preserve the selected day and location draft for retry',async t=>{
  let conflict=true;
  const data=fixture(),ui=await webUI(t,{model:data.model,interceptRpc:(request,invoke)=>{
    if(request.command?.type==='workout.day.set' && conflict){conflict=false;return {ok:false,error:{code:'CONFLICT',message:'有更新'}};}
    return invoke();
  }});
  await open(ui);ui.value('#tw-fitness-date',YESTERDAY);await ui.click('[data-action="workout-day-location"]');
  fill(ui,'#tw-workout-day-form',{location:'  旧日健身房  '});const before=fields(ui,'#tw-workout-day-form');
  assert.equal(before.date,YESTERDAY);await submit(ui,'#tw-workout-day-form');
  assert.deepEqual(fields(ui,'#tw-workout-day-form'),before);assert.equal((ui.model().workoutDays || []).length,0);
  await submit(ui,'#tw-workout-day-form');
  assert.equal(ui.model().workoutDays[0].date,YESTERDAY);assert.equal(ui.model().workoutDays[0].location,'旧日健身房');
  assert.equal(ui.element('#tw-fitness-date').value,YESTERDAY);
});

test('lost daily location receipts reconcile once while retaining a newer draft and keeping all action sets',async t=>{
  const data=fixture({entries:[{}]}),ui=await webUI(t,{model:data.model,interceptRpc:lostResponse('workout.day.set')});
  await open(ui);await ui.click('[data-action="workout-day-location"]');
  fill(ui,'#tw-workout-day-form',{location:'公司'});await submit(ui,'#tw-workout-day-form');
  assert.equal(ui.model().workoutDays[0].location,'公司');assert.equal(activeEntries(ui)[0].location,'公司');
  fill(ui,'#tw-workout-day-form',{location:'家附近的新草稿'});const before=fields(ui,'#tw-workout-day-form');
  await ui.click('#tw-editor-notice [data-action="retry-save"]');
  const reconciled=ui.commands().filter(command=>command.type==='workout.day.set');assert.equal(reconciled.length,2);assert.equal(reconciled[0].id,reconciled[1].id);
  assert.deepEqual(fields(ui,'#tw-workout-day-form'),before);assert.equal(ui.model().workoutDays.length,1);
  await submit(ui,'#tw-workout-day-form');assert.equal(ui.model().workoutDays[0].location,'家附近的新草稿');
  assert.equal(activeEntries(ui)[0].location,'家附近的新草稿');assert.deepEqual(activeEntries(ui)[0].sets,MIXED);
});

test('private history location filters distinguish all, exact quoted names and unmarked legacy records',async t=>{
  const location='一号"馆',data=fixture({entries:[
    {date:YESTERDAY,location},
    {date:TODAY,location:'二号馆',sets:[{weight:80,reps:4}]},
    {date:TODAY,sets:[{weight:5,reps:20}]},
    {owner:'B',date:TODAY,location,sets:[{weight:120,reps:3}]},
    {owner:'B',date:TODAY,location:'对方私密馆',sets:[{weight:128,reps:2}]}
  ]});
  delete data.model.workoutEntries[2].location;
  const firstId=data.model.workoutEntries[0].id,ui=await webUI(t,{model:data.model});await open(ui);
  ui.value('#tw-fitness-date',YESTERDAY);
  const historyButton=ui.element(`[data-workout-entry="${firstId}"] [data-action="fitness-history"]`);
  assert.equal(historyButton.dataset.locationFilter,JSON.stringify(location));
  await ui.click(historyButton);
  assert.equal(ui.element('#tw-fitness-location-filter').value,JSON.stringify(location));
  assert.equal(ui.window.document.querySelectorAll('[data-workout-entry]').length,1);
  assert.match(ui.element('.tw-fitness-peak').textContent,/30/);
  assert.equal(ui.query('[data-action="fitness-owner"]'),null);
  assert.equal(ui.element('#tw-fitness-location-filter').textContent.includes('对方私密馆'),false);
  const forged=ui.window.document.createElement('button');forged.dataset.action='fitness-owner';forged.dataset.owner='B';ui.element('#tw-content').append(forged);await ui.click(forged);forged.remove();
  assert.equal(ui.element('#tw-fitness-location-filter').value,JSON.stringify(location));
  assert.equal(ui.window.document.querySelectorAll('[data-workout-entry]').length,1);
  assert.match(ui.element('.tw-fitness-peak').textContent,/30/);
  ui.value('#tw-fitness-location-filter','""');
  assert.equal(ui.window.document.querySelectorAll('[data-workout-entry]').length,1);
  assert.match(ui.element('.tw-fitness-peak').textContent,/5/);
  ui.value('#tw-fitness-location-filter','');
  assert.equal(ui.window.document.querySelectorAll('[data-workout-entry]').length,3);
  assert.match(ui.element('.tw-fitness-peak').textContent,/80/);
  assert.equal(ui.commands().length,0);
});
