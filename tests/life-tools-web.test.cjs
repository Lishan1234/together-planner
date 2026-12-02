'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {webUI,seed}=require('./helpers/web-ui.cjs');
function fill(ui,selector,values){
  for(const [key,value] of Object.entries(values)){
    const input=ui.element(selector).elements.namedItem(key);
    input.value=String(value);input.dispatchEvent(new ui.window.Event('input',{bubbles:true}));
  }
}
async function submit(ui,selector){ui.element(selector).dispatchEvent(new ui.window.Event('submit',{bubbles:true,cancelable:true}));await ui.settle();}
function lostResponse(type){let lose=true;return async(request,invoke)=>{const result=await invoke();if(request.command?.type===type && lose){lose=false;throw new Error('response lost');}return result;};}
const weights=ui=>(ui.model().weightEntries || []).filter(entry=>!entry.deletedAt);
const todos=ui=>(ui.model().todos || []).filter(entry=>!entry.deletedAt);
const timelineText=ui=>ui.element('#tw-todo-report').textContent.replace(/\s+/g,' ');

// Only the draw delay is controlled. Cloud requests and the rest of the UI
// continue using the real event loop, as in the other integration tests.
function drawClock(ui){
  const nativeSet=ui.window.setTimeout.bind(ui.window),nativeClear=ui.window.clearTimeout.bind(ui.window);
  let now=0,serial=0,scheduled=0;
  const timers=new Map();
  ui.window.setTimeout=(callback,delay,...args)=>{
    if(Number(delay)!==2000)return nativeSet(callback,delay,...args);
    const id=--serial;scheduled++;timers.set(id,{at:now+2000,callback,args});return id;
  };
  ui.window.clearTimeout=id=>{if(!timers.delete(id))nativeClear(id);};
  return {
    pending:()=>timers.size,
    scheduled:()=>scheduled,
    async advance(milliseconds){
      const target=now+milliseconds;
      for(;;){
        const next=[...timers].filter(([,timer])=>timer.at<=target).sort((a,b)=>a[1].at-b[1].at)[0];
        if(!next)break;
        const [id,timer]=next;now=timer.at;timers.delete(id);timer.callback(...timer.args);await ui.settle();
      }
      now=target;await ui.settle();
    }
  };
}
function todoSource(){
  const source=seed();
  for(const title of ['读两页书','整理书桌'])source.run('A','todo.create',{title,note:''});
  return source;
}
function filledTodoSlots(count){
  const source=seed();
  for(let slot=0;slot<count;slot++){
    if(slot>=4)source.run('A','todo.slot.add',{});
    source.run('A','todo.create',{title:`分配的任务 ${slot+1}`,slot});
  }
  return source;
}

test('weight is below daily diet, saves one value per day, updates historical trend and deletes',async t=>{
  const ui=await webUI(t);await ui.click('[data-page="diet"]');
  assert.ok(ui.query('.tw-diet').compareDocumentPosition(ui.query('.tw-weight')) & 4);
  await ui.click('[data-action="weight-add"]');fill(ui,'#tw-weight-form',{date:'2026-11-04',kg:62.5});await submit(ui,'#tw-weight-form');
  assert.equal(weights(ui).length,1);assert.equal(weights(ui)[0].kg,62.5);assert.equal(ui.element('#tw-diet-date').value,'2026-11-04');
  const id=weights(ui)[0].id;
  await ui.click(`[data-action="weight-edit"][data-id="${id}"]`);assert.equal(ui.element('#tw-weight-form [name="date"]').readOnly,true);
  fill(ui,'#tw-weight-form',{kg:63});await submit(ui,'#tw-weight-form');assert.equal(weights(ui).length,1);assert.equal(weights(ui)[0].kg,63);assert.match(ui.element('.tw-weight').textContent,/63/);
  const reopened=await webUI(t,{model:ui.model()});await reopened.click('[data-page="diet"]');assert.match(reopened.element('.tw-weight').textContent,/63/);
  await reopened.click(`[data-action="weight-delete"][data-id="${id}"]`);await submit(reopened,'#tw-weight-delete-form');assert.equal(weights(reopened).length,0);
});

test('future diet planning keeps weight measurements on today, and partner weight is read only',async t=>{
  const source=seed();source.run('B','weight.save',{date:'2026-11-05',kg:75});
  const ui=await webUI(t,{model:source.model});await ui.click('[data-page="diet"]');ui.value('#tw-diet-date','2026-11-06');
  await ui.click('[data-action="weight-add"]');assert.equal(ui.element('#tw-weight-form [name="date"]').value,'2026-11-05');
  await ui.click('[data-action="close"]');await ui.click('[data-action="diet-owner"][data-owner="B"]');
  assert.equal(ui.query('[data-action="weight-add"]'),null);assert.equal(ui.query('[data-action="weight-edit"]'),null);assert.match(ui.element('.tw-weight').textContent,/75/);
});

test('weight recovers a lost receipt without duplicate days and retains a newer draft',async t=>{
  const ui=await webUI(t,{interceptRpc:lostResponse('weight.save')});await ui.click('[data-page="diet"]');await ui.click('[data-action="weight-add"]');
  fill(ui,'#tw-weight-form',{kg:61.2});await submit(ui,'#tw-weight-form');assert.equal(weights(ui).length,1);assert.equal(ui.element('#tw-editor').hidden,false);
  fill(ui,'#tw-weight-form',{kg:61.4});await ui.click('#tw-editor [data-action="retry-save"]');
  assert.equal(weights(ui).length,1);assert.equal(ui.element('#tw-editor').hidden,false);assert.equal(ui.element('#tw-weight-form [name="kg"]').value,'61.4');
  await submit(ui,'#tw-weight-form');assert.equal(weights(ui).length,1);assert.equal(weights(ui)[0].kg,61.4);
});

test('Todo lifecycle persists, draws unfinished items by weight, and excludes partner tasks',async t=>{
  const source=seed();source.run('B','todo.create',{title:'对方的事',note:''});
  const ui=await webUI(t,{model:source.model}),clock=drawClock(ui);await ui.click('[data-page="todos"]');assert.equal(ui.element('[data-action="todo-random"]').disabled,true);assert.doesNotMatch(ui.element('#tw-content').textContent,/对方的事/);
  for(const title of ['读两页书','整理书桌']){await ui.click('[data-action="todo-add"]');fill(ui,'#tw-todo-form',{title,note:'花十分钟'});await submit(ui,'#tw-todo-form');}
  const mine=todos(ui).filter(todo=>todo.owner==='A');assert.equal(mine.length,2);
  ui.window.Math.random=()=>0;await ui.click('[data-action="todo-random"]');await clock.advance(2000);const first=ui.element('#tw-todo-choice [data-action="todo-slot"][aria-pressed="true"][data-todo-id] .tw-todo-slot-title').textContent;
  ui.window.Math.random=()=>0.99;await ui.click('[data-action="todo-random"]');await clock.advance(2000);const second=ui.element('#tw-todo-choice [data-action="todo-slot"][aria-pressed="true"][data-todo-id] .tw-todo-slot-title').textContent;assert.notEqual(first,second);assert.equal(mine.filter(todo=>todo.completed).length,0);
  await ui.click('.tw-todo-draw-controls [data-action="todo-toggle"]');assert.equal(todos(ui).filter(todo=>todo.owner==='A' && todo.completed).length,1);
  await ui.click('[data-action="todo-random"]');await clock.advance(2000);assert.equal(ui.element('#tw-todo-choice [data-action="todo-slot"][aria-pressed="true"][data-todo-id] .tw-todo-slot-title').textContent,first);
  const item=todos(ui).find(todo=>todo.owner==='A' && !todo.completed);
  await ui.click(`[data-action="todo-edit"][data-id="${item.id}"]`);fill(ui,'#tw-todo-form',{title:'读完一章'});await submit(ui,'#tw-todo-form');
  const reopened=await webUI(t,{model:ui.model()});await reopened.click('[data-page="todos"]');assert.match(reopened.element('#tw-content').textContent,/读完一章/);
  await reopened.click(`[data-action="todo-delete"][data-id="${item.id}"]`);await submit(reopened,'#tw-todo-delete-form');assert.equal(todos(reopened).filter(todo=>todo.owner==='A' && !todo.completed).length,0);
  assert.equal(reopened.element('[data-action="todo-random"]').disabled,true);
  const done=todos(reopened).find(todo=>todo.owner==='A');await reopened.click(`[data-action="todo-toggle"][data-id="${done.id}"]`);assert.equal(todos(reopened).find(todo=>todo.id===done.id).completed,false);
});

test('Todo drawing disables immediately, waits two seconds and ignores repeated clicks',async t=>{
  const ui=await webUI(t,{model:todoSource().model}),clock=drawClock(ui);await ui.click('[data-page="todos"]');
  await ui.click('[data-action="todo-random"]');
  assert.equal(ui.element('[data-action="todo-random"]').disabled,true);
  assert.match(ui.element('[data-action="todo-random"]').textContent,/抽取中/);
  assert.equal(ui.query('#tw-todo-choice [data-action="todo-slot"][aria-pressed="true"][data-todo-id] .tw-todo-slot-title'),null);assert.equal(clock.pending(),1);
  // Native disabled clicks and a dispatched duplicate both must be harmless.
  ui.element('[data-action="todo-random"]').click();
  ui.element('[data-action="todo-random"]').dispatchEvent(new ui.window.MouseEvent('click',{bubbles:true}));await ui.settle();
  assert.equal(clock.pending(),1);assert.equal(clock.scheduled(),1);
  await clock.advance(1999);
  assert.equal(ui.query('#tw-todo-choice [data-action="todo-slot"][aria-pressed="true"][data-todo-id] .tw-todo-slot-title'),null);assert.equal(ui.element('[data-action="todo-random"]').disabled,true);
  await clock.advance(1);
  assert.ok(ui.query('#tw-todo-choice [data-action="todo-slot"][aria-pressed="true"][data-todo-id] .tw-todo-slot-title'));assert.equal(ui.element('[data-action="todo-random"]').disabled,false);
  assert.doesNotMatch(ui.element('[data-action="todo-random"]').textContent,/抽取中/);assert.equal(clock.pending(),0);
  assert.deepEqual(ui.commands().map(command=>command.type),['todo.slot.set'],'drawing persists the current task without completing it');
  assert.ok(todos(ui).every(todo=>!todo.completed));
  await ui.click('[data-action="todo-random"]');
  assert.equal(ui.query('#tw-todo-choice [data-action="todo-slot"][aria-pressed="true"][data-todo-id] .tw-todo-slot-title'),null,'the previous result is hidden during the next draw');
  await clock.advance(2000);assert.equal(clock.scheduled(),2);
});

test('Todo draw uses the latest unfinished list after a completion during loading',async t=>{
  const source=todoSource(),ui=await webUI(t,{model:source.model}),clock=drawClock(ui);await ui.click('[data-page="todos"]');
  ui.window.Math.random=()=>0;
  await ui.click('[data-action="todo-random"]');await clock.advance(1000);
  const [first,second]=source.model.todos;
  await ui.click(`[data-todo-id="${first.id}"] [data-action="todo-toggle"]`);
  assert.equal(todos(ui).find(todo=>todo.id===first.id).completed,true);
  assert.match(ui.element('[data-action="todo-random"]').textContent,/抽取中/);
  await clock.advance(1000);
  assert.equal(ui.element('#tw-todo-choice [data-action="todo-slot"][aria-pressed="true"][data-todo-id] .tw-todo-slot-title').textContent,second.title);
  assert.equal(ui.element('.tw-todo-draw-controls [data-action="todo-toggle"]').dataset.id,second.id);
  assert.equal(todos(ui).find(todo=>todo.id===second.id).completed,false);
});

test('Todo draw handles every task being completed during loading without stale results',async t=>{
  const source=todoSource(),ui=await webUI(t,{model:source.model}),clock=drawClock(ui);await ui.click('[data-page="todos"]');
  await ui.click('[data-action="todo-random"]');
  for(const todo of source.model.todos)await ui.click(`[data-todo-id="${todo.id}"] [data-action="todo-toggle"]`);
  await clock.advance(2000);
  assert.equal(ui.query('#tw-todo-choice [data-action="todo-slot"][aria-pressed="true"][data-todo-id] .tw-todo-slot-title'),null);assert.equal(ui.element('[data-action="todo-random"]').disabled,true);
  assert.doesNotMatch(ui.element('[data-action="todo-random"]').textContent,/抽取中/);assert.equal(clock.pending(),0);
});

test('leaving Todo cancels its draw and returning starts a fresh two-second wait',async t=>{
  const ui=await webUI(t,{model:todoSource().model}),clock=drawClock(ui);await ui.click('[data-page="todos"]');
  await ui.click('[data-action="todo-random"]');await clock.advance(1000);
  await ui.click('[data-page="diet"]');assert.equal(clock.pending(),0);
  await clock.advance(2000);assert.equal(ui.query('.tw-todos'),null);
  await ui.click('[data-page="todos"]');assert.equal(ui.query('#tw-todo-choice [data-action="todo-slot"][aria-pressed="true"][data-todo-id] .tw-todo-slot-title'),null);assert.equal(ui.element('[data-action="todo-random"]').disabled,false);
  await ui.click('[data-action="todo-random"]');await clock.advance(1999);assert.equal(ui.query('#tw-todo-choice [data-action="todo-slot"][aria-pressed="true"][data-todo-id] .tw-todo-slot-title'),null);
  await clock.advance(1);assert.ok(ui.query('#tw-todo-choice [data-action="todo-slot"][aria-pressed="true"][data-todo-id] .tw-todo-slot-title'));
});

test('signing out cancels a pending Todo draw and prevents its result leaking into a new session',async t=>{
  const ui=await webUI(t,{model:todoSource().model}),clock=drawClock(ui);await ui.click('[data-page="todos"]');
  await ui.click('[data-action="todo-random"]');await clock.advance(1000);
  await ui.click('[data-action="sign-out"]');assert.equal(clock.pending(),0);assert.equal(ui.element('#tw-login').hidden,false);
  await clock.advance(2000);assert.equal(ui.query('#tw-todo-choice [data-action="todo-slot"][aria-pressed="true"][data-todo-id] .tw-todo-slot-title'),null);
  ui.value('#tw-login-form [name="identifier"]','member-a');ui.value('#tw-login-form [name="password"]','password');await submit(ui,'#tw-login-form');
  await ui.click('[data-page="todos"]');assert.equal(ui.query('#tw-todo-choice [data-action="todo-slot"][aria-pressed="true"][data-todo-id] .tw-todo-slot-title'),null);assert.equal(ui.element('[data-action="todo-random"]').disabled,false);
  assert.equal(clock.pending(),0);assert.ok(todos(ui).every(todo=>!todo.completed));
});

test('compact Todo starts on the focused card and restores the same current task after reopening',async t=>{
  const source=todoSource(),[first]=source.model.todos;
  source.run('A','todo.focus',{todoId:first.id});
  const ui=await webUI(t,{model:source.model,url:'https://planner.example.test/together/?view=todo-widget'});
  assert.equal(ui.window.document.body.classList.contains('tw-todo-widget'),true);
  assert.equal(ui.element('#tw-todo-choice [data-action="todo-slot"][aria-pressed="true"][data-todo-id] .tw-todo-slot-title').textContent,first.title);
  assert.equal(ui.query('.tw-todo-list'),null);assert.equal(ui.element('#tw-release-notice').hidden,true);
  assert.equal(ui.commands().length,0);
  const again=await webUI(t,{model:ui.model(),url:'https://planner.example.test/together/?view=todo-widget'});
  assert.equal(again.element('#tw-todo-choice [data-action="todo-slot"][aria-pressed="true"][data-todo-id] .tw-todo-slot-title').textContent,first.title);
  await again.click('.tw-todo-draw-controls [data-action="todo-toggle"]');
  assert.equal(again.query('#tw-todo-choice [data-action="todo-slot"][aria-pressed="true"][data-todo-id] .tw-todo-slot-title'),null);assert.equal(again.model().todoFocus.A,null);
});

test('a drawn current task persists to a second window and receipt recovery does not draw twice',async t=>{
  const source=todoSource(),ui=await webUI(t,{model:source.model,interceptRpc:lostResponse('todo.slot.set'),url:'https://planner.example.test/together/?view=todo-widget'}),clock=drawClock(ui);
  await ui.click('[data-action="todo-random"]');await clock.advance(2000);
  const focused=ui.model().todoFocus.A;
  assert.ok(focused.todoId);assert.equal(ui.query('#tw-todo-choice [data-action="todo-slot"][aria-pressed="true"][data-todo-id] .tw-todo-slot-title'),null);assert.equal(ui.element('#tw-retry-save').hidden,false);
  await ui.click('#tw-retry-save');assert.equal(ui.model().todoFocus.A.todoId,focused.todoId);
  assert.equal(ui.commands().filter(command=>command.type==='todo.slot.set').length,2);
  assert.equal(new Set(ui.commands().filter(command=>command.type==='todo.slot.set').map(command=>command.id)).size,1);
  const second=await webUI(t,{model:ui.model()});await second.click('[data-page="todos"]');
  assert.equal(second.element('.tw-todo-draw-controls [data-action="todo-toggle"]').dataset.id,focused.todoId);
  assert.ok(todos(ui).every(todo=>!todo.completed));
});

test('failed current-task persistence keeps the previous task and never displays an unsaved selection',async t=>{
  const source=todoSource(),[first]=source.model.todos;source.run('A','todo.focus',{todoId:first.id});
  const ui=await webUI(t,{model:source.model,interceptRpc:async(request,invoke)=>request.command?.type==='todo.slot.set'?{ok:false,error:{code:'CONFLICT',message:'newer change'}}:invoke()}),clock=drawClock(ui);
  await ui.click('[data-page="todos"]');await ui.click('[data-action="todo-random"]');await clock.advance(2000);
  assert.equal(ui.element('#tw-todo-choice [data-action="todo-slot"][aria-pressed="true"][data-todo-id] .tw-todo-slot-title').textContent,first.title);assert.equal(ui.model().todoFocus.A.todoId,first.id);
  assert.match(ui.element('#tw-feedback').textContent,/更新/);
});

test('the full Todo page manages weighted tasks and the compact window assigns them to slots',async t=>{
  const ui=await webUI(t,{url:'https://planner.example.test/together/?page=todos'});
  await ui.click('[data-action="todo-add"]');fill(ui,'#tw-todo-form',{title:'准备分享',note:'先列提纲',weight:8});await submit(ui,'#tw-todo-form');
  const todo=todos(ui)[0];assert.equal(todo.weight,8);assert.equal(todo.completed,false);
  const compact=await webUI(t,{model:ui.model(),url:'https://planner.example.test/together/?view=todo-widget'});
  assert.equal(compact.window.document.querySelectorAll('[data-action="todo-slot"]').length,4);
  await compact.click('[data-action="todo-slot"][data-slot="2"]');await compact.click('[data-action="todo-pick"]');
  assert.match(compact.element('#tw-todo-pick-form').textContent,/准备分享.*8/);compact.value('#tw-todo-pick-form [name="todoId"]',todo.id);await submit(compact,'#tw-todo-pick-form');
  assert.equal(compact.model().todoSlots.A[2].todoId,todo.id);assert.equal(compact.query('[data-action="todo-slot"][data-slot="0"][data-todo-id]'),null);
  const reopened=await webUI(t,{model:compact.model(),url:'https://planner.example.test/together/?page=todos'});
  assert.equal(reopened.element('[data-action="todo-slot"][data-slot="2"]').dataset.todoId,todo.id);
  await reopened.click('[data-action="todo-slot"][data-slot="2"]');
  await reopened.click('.tw-todo-draw-controls [data-action="todo-edit"]');fill(reopened,'#tw-todo-form',{weight:12});await submit(reopened,'#tw-todo-form');assert.equal(todos(reopened)[0].weight,12);
  await reopened.click('[data-action="todo-clear"]');assert.equal(reopened.model().todoSlots.A[2],null);assert.equal(todos(reopened)[0].completed,false);
});

test('the webpage and floating window add slots and return to four as tasks finish',async t=>{
  const source=seed();
  for(let slot=0;slot<4;slot++){
    source.run('A','todo.create',{title:`正在进行的任务 ${slot+1}`,slot});
    source.run('A','todo.start',{todoId:source.model.todoSlots.A[slot].todoId});
  }
  source.run('A','todo.create',{title:'可抽取的任务'});
  const availableId=source.model.todos.at(-1).id;
  const firstFour=source.model.todoSlots.A;
  const web=await webUI(t,{model:source.model,url:'https://planner.example.test/together/?page=todos'});
  const slotCount=ui=>ui.window.document.querySelectorAll('#tw-todo-choice [data-action="todo-slot"]').length;
  const activeSlot=ui=>ui.element('#tw-todo-choice [data-action="todo-slot"][aria-pressed="true"]').dataset.slot;

  assert.equal(slotCount(web),4);
  await web.click('[data-action="todo-slot-add"]');
  assert.equal(slotCount(web),5);
  assert.equal(activeSlot(web),'4');
  assert.deepEqual(web.commands().map(({type,payload})=>[type,payload]),[['todo.slot.add',{}]]);
  assert.deepEqual(web.model().todoSlots.A,[...firstFour,null]);
  await web.click('[data-action="todo-pick"]');
  fill(web,'#tw-todo-quick-create-form',{title:'新增的第五项'});
  await submit(web,'#tw-todo-quick-create-form');
  const fifthId=web.model().todoSlots.A[4].todoId;
  await web.click('[data-action="todo-start"]');
  assert.ok(todos(web).find(todo=>todo.id===fifthId).startedAt);

  const compact=await webUI(t,{model:web.model(),url:'https://planner.example.test/together/?view=todo-widget'});
  const clock=drawClock(compact);
  assert.equal(slotCount(compact),5);
  assert.equal(compact.element('[data-action="todo-slot"][data-slot="4"]').dataset.todoId,fifthId);
  await compact.click('[data-action="todo-slot-add"]');
  assert.equal(slotCount(compact),6);
  assert.equal(activeSlot(compact),'5');
  await compact.click('[data-action="todo-random"]');
  await clock.advance(1999);
  assert.equal(compact.model().todoSlots.A[5],null);
  await clock.advance(1);
  assert.equal(compact.model().todoSlots.A[5].todoId,availableId);
  await compact.click('[data-action="todo-start"]');
  const sixthStartedAt=todos(compact).find(todo=>todo.id===availableId).startedAt;
  assert.ok(sixthStartedAt);

  await compact.click('[data-action="todo-slot"][data-slot="4"]');
  assert.equal(activeSlot(compact),'4');
  await compact.click('.tw-todo-draw-controls [data-action="todo-toggle"]');
  assert.equal(slotCount(compact),5);
  assert.equal(todos(compact).find(todo=>todo.id===fifthId).completed,true);
  assert.deepEqual(compact.model().todoSlots.A.slice(0,4),firstFour);
  assert.equal(compact.model().todoSlots.A[4].todoId,availableId);
  assert.equal(todos(compact).find(todo=>todo.id===availableId).startedAt,sixthStartedAt);
  const reopened=await webUI(t,{model:compact.model(),url:'https://planner.example.test/together/?page=todos'});
  assert.equal(slotCount(reopened),5);
  assert.equal(reopened.element('[data-action="todo-slot"][data-slot="4"]').dataset.todoId,availableId);

  const nextForm='#tw-todo-next-step-form';
  const reopenNext='.tw-todo-widget-footer [data-action="todo-next-reopen"]';
  await compact.click(`${nextForm} [data-action="close"]`);
  await compact.click(reopenNext);
  assert.ok(compact.query(nextForm));
  await compact.click(`${nextForm} [data-action="close"]`);
  await compact.click('[data-action="todo-slot"][data-slot="4"]');
  await compact.click('.tw-todo-draw-controls [data-action="todo-toggle"]');
  assert.equal(slotCount(compact),4);
  assert.deepEqual(compact.model().todoSlots.A,firstFour);
  assert.equal(todos(compact).find(todo=>todo.id===availableId).completed,true);

  await compact.click(`${nextForm} [data-action="close"]`);
  await compact.click(reopenNext);
  fill(compact,nextForm,{title:'稍后开始的下一步'});
  await submit(compact,nextForm);
  const next=todos(compact).find(todo=>todo.followUpOf===availableId);
  assert.equal(next?.title,'稍后开始的下一步');
  assert.equal(next.completed,false);
  assert.equal(next.startedAt,undefined);
  assert.deepEqual(compact.model().todoSlots.A,firstFour);
  assert.equal(slotCount(compact),4);
});

test('remote compaction keeps the selected task and cancels draws targeting changed slots',async t=>{
  const source=filledTodoSlots(6);
  source.run('A','todo.create',{title:'可供随机的待办'});
  const slots=source.model.todoSlots.A;
  const clearedSlot=1;
  for(const selectedSlot of [5,clearedSlot]){
    const ui=await webUI(t,{model:source.model,url:'https://planner.example.test/together/?view=todo-widget'});
    const clock=drawClock(ui);
    const selected='#tw-todo-choice [data-action="todo-slot"][aria-pressed="true"]';
    await ui.click(`[data-action="todo-slot"][data-slot="${selectedSlot}"]`);
    assert.equal(ui.element(selected).dataset.todoId,slots[selectedSlot].todoId);
    await ui.click('[data-action="todo-random"]');
    await clock.advance(1000);
    assert.equal(clock.pending(),1);

    await ui.remoteCommand('todo.slot.set',{slot:clearedSlot,todoId:null});
    ui.window.document.dispatchEvent(new ui.window.Event('visibilitychange'));
    await ui.settle(()=>!ui.query('[data-action="todo-slot"][data-slot="5"]'));
    const nextSlot=selectedSlot===clearedSlot?clearedSlot:selectedSlot-1;
    const nextTask=selectedSlot===clearedSlot?slots[clearedSlot+1]:slots[selectedSlot];
    assert.equal(ui.element(selected).dataset.slot,String(nextSlot));
    assert.equal(ui.element(selected).dataset.todoId,nextTask.todoId);
    assert.equal(clock.pending(),0);
    assert.equal(ui.element('[data-action="todo-random"]').disabled,false);
    await clock.advance(2000);
    assert.deepEqual(ui.commands(),[]);
    assert.deepEqual(ui.model().todoSlots.A,slots.filter((_,index)=>index!==clearedSlot));
  }
});

test('a picker opened before remote compaction preserves its draft without replacing the moved task',async t=>{
  const source=filledTodoSlots(5);
  const slots=source.model.todoSlots.A;
  const ui=await webUI(t,{model:source.model,url:'https://planner.example.test/together/?view=todo-widget'});
  const quickForm='#tw-todo-quick-create-form';
  const title='准备稍后选择的待办';
  await ui.click('[data-action="todo-slot"][data-slot="3"]');
  await ui.click('[data-action="todo-pick"]');
  fill(ui,quickForm,{title});

  await ui.remoteCommand('todo.setCompleted',{todoId:slots[1].todoId,completed:true});
  ui.window.document.dispatchEvent(new ui.window.Event('visibilitychange'));
  await ui.settle(()=>ui.query('[data-action="todo-slot"][data-slot="3"]')?.dataset.todoId===slots[4].todoId);
  await submit(ui,quickForm);
  assert.equal(ui.element(`${quickForm} [name="title"]`).value,title);
  assert.match(ui.element('#tw-form-error').textContent,/另一窗口更新/);
  assert.deepEqual(ui.commands(),[]);
  assert.deepEqual(ui.model().todoSlots.A,slots.filter((_,index)=>index!==1));
});

test('retrying a lost add-slot receipt keeps exactly one new slot and selects it',async t=>{
  const ui=await webUI(t,{interceptRpc:lostResponse('todo.slot.add'),url:'https://planner.example.test/together/?view=todo-widget'});
  await ui.click('[data-action="todo-slot-add"]');
  assert.equal(ui.model().todoSlots.A.length,5);
  assert.equal(ui.query('[data-action="todo-slot"][data-slot="4"]'),null);
  assert.equal(ui.element('#tw-retry-save').hidden,false);

  await ui.click('#tw-retry-save');
  const additions=ui.commands().filter(command=>command.type==='todo.slot.add');
  assert.equal(additions.length,2);
  assert.equal(additions[0].id,additions[1].id);
  assert.deepEqual(ui.model().todoSlots.A,[null,null,null,null,null]);
  assert.equal(ui.element('[data-action="todo-slot"][data-slot="4"]').getAttribute('aria-pressed'),'true');
  assert.equal(ui.query('[data-action="todo-slot"][data-slot="5"]'),null);
  assert.equal(ui.element('#tw-retry-save').hidden,true);
});

test('weighted random fills only the chosen slot and excludes tasks occupied by the other three',async t=>{
  const source=seed();for(const [title,weight] of [['正在写作',100],['正在阅读',100],['整理',1],['散步',9]])source.run('A','todo.create',{title,weight});
  const [a,b,c,d]=source.model.todos;source.run('A','todo.slot.set',{slot:0,todoId:a.id});source.run('A','todo.slot.set',{slot:1,todoId:b.id});
  const ui=await webUI(t,{model:source.model,url:'https://planner.example.test/together/?view=todo-widget'}),clock=drawClock(ui);
  await ui.click('[data-action="todo-slot"][data-slot="2"]');ui.window.Math.random=()=>0.15;
  await ui.click('[data-action="todo-random"]');await clock.advance(2000);
  assert.deepEqual(ui.model().todoSlots.A.map(ref=>ref?.todoId || null),[a.id,b.id,d.id,null]);
  await ui.click('[data-action="todo-pick"]');const choices=[...ui.element('#tw-todo-pick-form [name="todoId"]').options].map(option=>option.value);
  assert.ok(choices.includes(c.id) && choices.includes(d.id));assert.ok(!choices.includes(a.id) && !choices.includes(b.id));await ui.click('[data-action="close"]');
  await ui.click('[data-action="todo-slot"][data-slot="3"]');await ui.click('[data-action="todo-random"]');await clock.advance(1000);
  await ui.click('[data-action="todo-slot"][data-slot="0"]');assert.equal(clock.pending(),0);await clock.advance(2000);assert.equal(ui.model().todoSlots.A[3],null);
});

test('an empty picker can create a task directly into the selected slot on the page or floating window',async t=>{
  for(const route of ['page=todos','view=todo-widget']){
    const ui=await webUI(t,{url:`https://planner.example.test/together/?${route}`});
    await ui.click('[data-action="todo-slot"][data-slot="2"]');
    assert.equal(ui.element('[data-action="todo-random"]').disabled,true);
    await ui.click('[data-action="todo-pick"]');
    assert.equal(ui.query('#tw-todo-pick-form'),null);
    assert.equal(ui.window.document.activeElement,ui.element('#tw-todo-quick-create-form input'));
    fill(ui,'#tw-todo-quick-create-form',{title:'  复盘上午的进度  '});await submit(ui,'#tw-todo-quick-create-form');
    const [todo]=todos(ui);
    assert.equal(todo.title,'复盘上午的进度');assert.equal(todo.weight,1);assert.equal(todo.startedAt,undefined);
    assert.deepEqual(ui.model().todoSlots.A.map(ref=>ref?.todoId || null),[null,null,todo.id,null]);
    assert.deepEqual(ui.commands().map(command=>[command.type,command.payload]),[['todo.create',{title:'复盘上午的进度',slot:2}]]);
    assert.equal(ui.element('#tw-editor').hidden,true);
  }
});

test('picker keeps quick-create drafts on outside clicks and when recovering the earlier create',async t=>{
  const ui=await webUI(t,{model:todoSource().model,interceptRpc:lostResponse('todo.create'),url:'https://planner.example.test/together/?view=todo-widget'});
  await ui.click('[data-action="todo-pick"]');
  assert.ok(ui.query('#tw-todo-pick-form select'));
  fill(ui,'#tw-todo-quick-create-form',{title:'第一次输入'});
  await ui.click('[data-action="todo-slot"][data-slot="1"]');
  assert.equal(ui.element('#tw-editor').hidden,false);
  assert.equal(ui.element('#tw-todo-quick-create-form input').value,'第一次输入');
  await submit(ui,'#tw-todo-quick-create-form');
  fill(ui,'#tw-todo-quick-create-form',{title:'另一条待办'});
  await ui.click('#tw-editor [data-action="retry-save"]');
  assert.equal(ui.element('#tw-editor').hidden,false);
  assert.equal(ui.element('#tw-todo-quick-create-form input').value,'另一条待办');
  assert.equal(todos(ui).filter(todo=>todo.title==='第一次输入').length,1);
  await submit(ui,'#tw-todo-quick-create-form');
  assert.equal(todos(ui).find(todo=>todo.id===ui.model().todoSlots.A[0].todoId).title,'另一条待办');
});

test('the compact window starts an assigned task and the full page previews, edits and copies a grouped report',async t=>{
  const source=todoSource(),[task]=source.model.todos;
  const compact=await webUI(t,{model:source.model,url:'https://planner.example.test/together/?view=todo-widget'});
  assert.equal(compact.query('[data-action="todo-start"]'),null);
  assert.equal(compact.query('#tw-todo-report'),null);
  await compact.click('[data-action="todo-pick"]');compact.value('#tw-todo-pick-form [name="todoId"]',task.id);await submit(compact,'#tw-todo-pick-form');
  assert.equal(todos(compact)[0].startedAt,undefined);
  await compact.click('[data-action="todo-start"]');
  assert.equal(todos(compact)[0].startedAt,'2026-11-05T04:00:00.000Z');
  assert.match(compact.element('[data-action="todo-slot"][data-slot="0"] time').textContent,/12:00 开始/);
  assert.equal(compact.element('[data-action="todo-random"]').disabled,true);
  assert.equal(compact.element('[data-action="todo-pick"]').disabled,true);
  assert.equal(compact.query('[data-action="todo-start"]'),null);
  const slots=compact.model().todoSlots;
  await compact.click('[data-action="todo-adjust-start"]');
  assert.equal(compact.element('#tw-todo-start-time-form [name="date"]').value,'2026-11-05');
  assert.equal(compact.element('#tw-todo-start-time-form [name="time"]').value,'12:00');
  fill(compact,'#tw-todo-start-time-form',{time:'12:01'});await submit(compact,'#tw-todo-start-time-form');
  assert.match(compact.element('#tw-editor-notice').textContent,/晚于当前时间/);
  fill(compact,'#tw-todo-start-time-form',{time:'11:25'});await submit(compact,'#tw-todo-start-time-form');
  assert.equal(compact.element('#tw-editor').hidden,true);
  assert.equal(todos(compact)[0].startedAt,'2026-11-05T03:25:00.000Z');
  assert.deepEqual(compact.model().todoSlots,slots);
  assert.match(compact.element('[data-action="todo-slot"][data-slot="0"] time').textContent,/11:25 开始/);

  const full=await webUI(t,{model:compact.model(),url:'https://planner.example.test/together/?page=todos'});
  assert.equal(full.query('[data-action="todo-clear"]'),null);
  assert.equal(full.query(`.tw-todo-item [data-id="${task.id}"][data-action="todo-delete"]`),null);
  assert.match(timelineText(full),/11:25 起.*读两页书.*进行中/);
  await full.click('.tw-todo-draw-controls [data-action="todo-toggle"]');
  assert.equal(full.model().todoSlots.A[0],null);
  assert.match(timelineText(full),/11:25 – 12:00.*读两页书.*已完成/);
  await full.click('.tw-todo-completed [data-action="todo-adjust-start"]');
  fill(full,'#tw-todo-start-time-form',{time:'12:15'});await submit(full,'#tw-todo-start-time-form');
  assert.match(full.element('#tw-form-error').textContent,/不能晚于完成时间/);
  fill(full,'#tw-todo-start-time-form',{date:'2026-11-04',time:'23:45'});await submit(full,'#tw-todo-start-time-form');
  assert.match(timelineText(full),/12:00.*读两页书.*已完成.*2026-11-04 23:45 开始/);

  const commandsBeforeReport=full.commands();
  await full.click('[data-action="todo-report-generate"]');
  const body=full.element('#tw-todo-report-body');
  const appendix=full.element('#tw-todo-report-appendix');
  const includeDetails=full.element('#tw-todo-report-include-details');
  assert.equal(full.element('#tw-editor').hidden,false);
  assert.equal(body.readOnly,false);
  assert.equal(body.value,full.element('#tw-todo-report-text').value);
  assert.match(body.value,/^2026-11-05 工作日报\n/);
  assert.match(body.value,/全天记录耗时 · 12 小时/);
  assert.match(body.value,/工作进展\n\n其他事项 · 12 小时\n- 已完成｜读两页书/);
  assert.doesNotMatch(body.value,/时间明细|23:45/);
  assert.equal(includeDetails.checked,false);
  assert.ok(appendix.closest('[hidden]'));

  await full.click('[data-action="todo-report-copy"]');
  const fallback=full.element('#tw-todo-report-copy-fallback');
  assert.equal(fallback.closest('[hidden]'),null);
  assert.equal(fallback.value,body.value);
  assert.deepEqual([fallback.selectionStart,fallback.selectionEnd],[0,fallback.value.length]);

  const copied=[];
  Object.defineProperty(full.window.navigator,'clipboard',{value:{writeText:async value=>{copied.push(value);}}});
  const editedBody=body.value.replace('读两页书','读两页书，整理了两条摘录');
  body.value=editedBody;body.dispatchEvent(new full.window.Event('input',{bubbles:true}));
  await full.click('[data-action="todo-report-copy"]');
  assert.deepEqual(copied,[editedBody]);
  assert.equal(full.element('#tw-todo-report-copy-status').textContent,'已复制日报。');

  await full.click('#tw-todo-report-include-details');
  assert.equal(appendix.closest('[hidden]'),null);
  assert.equal(appendix.readOnly,false);
  assert.match(appendix.value,/^时间明细\n- 12:00  读两页书（已完成 · 2026-11-04 23:45 开始）/);
  appendix.value+='\n- 核对时段';appendix.dispatchEvent(new full.window.Event('input',{bubbles:true}));
  await full.click('[data-action="todo-report-copy"]');
  assert.deepEqual(copied,[editedBody,`${editedBody}\n\n${appendix.value}`]);
  await full.click('#tw-todo-report-include-details');
  assert.ok(appendix.closest('[hidden]'));
  await full.click('[data-action="todo-report-copy"]');
  assert.equal(copied.at(-1),editedBody);
  assert.deepEqual(full.commands(),commandsBeforeReport);
});

test('start time receipt recovery leaves a changed draft open and rejects a newer remote start time',async t=>{
  const source=todoSource(),[task]=source.model.todos;
  source.run('A','todo.slot.set',{slot:0,todoId:task.id});source.run('A','todo.start',{todoId:task.id});
  const ui=await webUI(t,{model:source.model,interceptRpc:lostResponse('todo.adjustStart'),url:'https://planner.example.test/together/?view=todo-widget'});
  await ui.click('[data-action="todo-adjust-start"]');
  fill(ui,'#tw-todo-start-time-form',{time:'11:20'});await submit(ui,'#tw-todo-start-time-form');
  fill(ui,'#tw-todo-start-time-form',{time:'11:10'});await ui.click('#tw-editor [data-action="retry-save"]');
  assert.equal(ui.element('#tw-editor').hidden,false);
  assert.equal(ui.element('#tw-todo-start-time-form [name="time"]').value,'11:10');
  await submit(ui,'#tw-todo-start-time-form');
  assert.equal(todos(ui)[0].startedAt,'2026-11-05T03:10:00.000Z');
  await ui.click('[data-action="todo-adjust-start"]');
  fill(ui,'#tw-todo-start-time-form',{time:'11:00'});
  await ui.remoteCommand('todo.adjustStart',{todoId:task.id,startedAt:'2026-11-05T02:45:00.000Z'});
  ui.window.document.dispatchEvent(new ui.window.Event('visibilitychange'));
  await ui.settle(()=>ui.element('#tw-todo-choice time').textContent==='10:45 开始');
  await submit(ui,'#tw-todo-start-time-form');
  assert.match(ui.element('#tw-form-error').textContent,/已在另一窗口更新/);
  assert.equal(todos(ui)[0].startedAt,'2026-11-05T02:45:00.000Z');
  assert.equal(ui.element('#tw-todo-start-time-form [name="time"]').value,'11:00');
});

test('the automatically visible timeline uses the actual date and time of a backfilled completion',async t=>{
  const ui=await webUI(t,{url:'https://planner.example.test/together/?page=todos'});
  const form='#tw-todo-record-completed-form';
  assert.equal(ui.element('#tw-todo-report').hidden,false);
  await ui.click('[data-action="todo-record-completed"]');
  assert.equal(ui.element(`${form} [name="endDate"]`).value,'2026-11-05');
  fill(ui,form,{title:'上午整理需求',startTime:'10:30',endTime:'10:00'});await submit(ui,form);
  assert.match(ui.element('#tw-form-error').textContent,/晚于完成时间/);
  assert.equal(todos(ui).length,0);
  fill(ui,form,{startTime:'09:20'});await submit(ui,form);
  assert.equal(ui.element('#tw-editor').hidden,true);
  assert.deepEqual(todos(ui).map(todo=>[todo.startedAt,todo.completedAt,todo.completed]),[['2026-11-05T01:20:00.000Z','2026-11-05T02:00:00.000Z',true]]);
  assert.match(timelineText(ui),/09:20 – 10:00.*上午整理需求.*已完成/);

  await ui.click('[data-action="todo-record-completed"]');
  fill(ui,form,{title:'昨天做的事',endDate:'2026-11-04',endTime:'15:10'});await submit(ui,form);
  assert.equal(todos(ui).at(-1).startedAt,undefined);
  assert.doesNotMatch(timelineText(ui),/昨天做的事/);
  assert.equal(ui.model().todoSlots,undefined);
  assert.equal(ui.model().todoFocus,undefined);
});

test('an event swimlane can show task details and switch to the chronological timeline without changing the grouped report',async t=>{
  const source=seed();
  source.run('A','todo.recordCompleted',{title:'整理上线清单',eventTitle:'版本发布',startedAt:'2026-11-05T01:00:00.000Z',completedAt:'2026-11-05T02:00:00.000Z'});
  const ui=await webUI(t,{model:source.model,url:'https://planner.example.test/together/?page=todos'});
  await ui.click('[data-action="todo-lane-detail"]');
  assert.equal(ui.element('#tw-todo-lane-detail').hidden,false);
  assert.match(ui.element('#tw-todo-lane-detail').textContent,/整理上线清单.*09:00.*10:00/);
  await ui.click('[data-action="todo-report-view"][data-view="details"]');
  assert.equal(ui.query('.tw-todo-lanes-scroll'),null);
  assert.equal(ui.element('#tw-todo-report .tw-todo-event-tag').textContent,'版本发布');
  assert.match(ui.element('#tw-todo-report-text').value,/版本发布 · 1 小时\n- 已完成｜整理上线清单/);
  assert.match(ui.element('#tw-todo-report-details').value,/09:00 – 10:00  整理上线清单［版本发布］/);
  await ui.click('[data-action="todo-report-view"][data-view="lanes"]');
  const scroll=ui.element('.tw-todo-lanes-scroll');scroll.scrollTop=120;scroll.scrollLeft=40;
  await ui.remoteCommand('reflection.create',{content:'来自另一个窗口'});
  ui.window.document.dispatchEvent(new ui.window.Event('visibilitychange'));
  await ui.settle(()=>ui.element('.tw-todo-lanes-scroll')!==scroll);
  const refreshed=ui.element('.tw-todo-lanes-scroll');
  assert.deepEqual([refreshed.scrollTop,refreshed.scrollLeft],[120,40]);
});

test('quick notes from the compact window show in web history and in the copyable daily report',async t=>{
  const compact=await webUI(t,{url:'https://planner.example.test/together/?view=todo-widget'});
  fill(compact,'#tw-reflection-form',{content:'  写下来才看清问题。  '});
  await submit(compact,'#tw-reflection-form');
  assert.equal(compact.model().reflections[0].content,'写下来才看清问题。');
  assert.equal(compact.element('#tw-reflection-text').value,'');
  assert.equal(compact.query('.tw-reflection-rows'),null);
  assert.match(compact.element('#tw-feedback').textContent,/已保存/);

  const full=await webUI(t,{model:compact.model(),url:'https://planner.example.test/together/?page=todos'});
  assert.equal(full.element('.tw-reflections li p').textContent,'写下来才看清问题。');
  fill(full,'#tw-reflection-form',{content:'先做一件小事。\n再看下一步。'});await submit(full,'#tw-reflection-form');
  assert.equal(full.element('.tw-reflections li p').textContent,'先做一件小事。\n再看下一步。');
  let copied;
  Object.defineProperty(full.window.navigator,'clipboard',{value:{writeText:async value=>{copied=value;}}});
  await full.click('[data-action="todo-report-generate"]');
  await full.click('[data-action="todo-report-copy"]');
  assert.match(copied,/随手记\n- 写下来才看清问题。\n- 先做一件小事。\n {2}再看下一步。/);
  assert.doesNotMatch(copied,/时间明细/);
});

test('reflection drafts keep text and selection during refresh and survive retrying an earlier note',async t=>{
  const ui=await webUI(t,{interceptRpc:lostResponse('reflection.create'),url:'https://planner.example.test/together/?page=todos'});
  fill(ui,'#tw-reflection-form',{content:'第一次记录'});await submit(ui,'#tw-reflection-form');
  assert.equal(ui.element('#tw-reflection-text').value,'第一次记录');
  assert.equal(ui.element('#tw-retry-save').hidden,false);
  fill(ui,'#tw-reflection-form',{content:'新的草稿'});
  const before=ui.element('#tw-reflection-text');before.focus();before.setSelectionRange(1,3);
  await ui.remoteCommand('reflection.create',{content:'来自另外一个窗口'});
  ui.window.document.dispatchEvent(new ui.window.Event('visibilitychange'));
  await ui.settle(()=>ui.element('#tw-reflection-text')!==before);
  const after=ui.element('#tw-reflection-text');
  assert.equal(after.value,'新的草稿');assert.equal(ui.window.document.activeElement,after);
  assert.deepEqual([after.selectionStart,after.selectionEnd],[1,3]);
  await ui.click('#tw-retry-save');
  assert.equal(ui.element('#tw-reflection-text').value,'新的草稿');
  assert.equal(ui.model().reflections.filter(entry=>entry.content==='第一次记录').length,1);
  await submit(ui,'#tw-reflection-form');
  assert.equal(ui.model().reflections.at(-1).content,'新的草稿');
  assert.equal(ui.element('#tw-reflection-text').value,'');
});

test('desktop window opens only through an explicit application link excluding private URL fields',async t=>{
  const ui=await webUI(t,{url:'https://planner.example.test/together/?page=todos&private=unused#private-fragment'}),opened=[];
  ui.window.open=(url,target)=>{opened.push({url,target});return null;};
  assert.equal(ui.element('[data-page="todos"]').textContent,'任务管理器');
  assert.equal(opened.length,0);assert.equal(ui.window.document.body.classList.contains('tw-todo-widget'),false);
  const link=ui.element('[data-action="todo-widget-link"]');assert.equal(link.tagName,'A');assert.equal(link.getAttribute('role'),'button');
  const protocol=new URL(link.href);assert.equal(protocol.protocol,'togethertodo:');assert.equal(protocol.hostname,'open');
  assert.equal(protocol.searchParams.get('url'),'https://planner.example.test/together/?view=todo-widget');assert.doesNotMatch(link.href,/private|token|actor/);
  assert.equal(ui.query('.tw-todo-list')!==null,true);assert.equal(opened.length,0);
});

test('the local preview opens the demo app without claiming the production link',async t=>{
  const ui=await webUI(t,{url:'http://127.0.0.1:4173/?page=todos'});
  const link=new URL(ui.element('[data-action="todo-widget-link"]').href);
  assert.equal(link.protocol,'togethertodo-demo:');
  assert.equal(link.searchParams.get('url'),'http://127.0.0.1:4173/?view=todo-widget');
});

test('Todo receipt retry is idempotent and changed drafts survive the retry',async t=>{
  const ui=await webUI(t,{interceptRpc:lostResponse('todo.update')});await ui.click('[data-page="todos"]');await ui.click('[data-action="todo-add"]');fill(ui,'#tw-todo-form',{title:'散步',note:''});await submit(ui,'#tw-todo-form');
  const id=todos(ui)[0].id;await ui.click(`[data-action="todo-edit"][data-id="${id}"]`);fill(ui,'#tw-todo-form',{title:'散步十分钟'});await submit(ui,'#tw-todo-form');
  fill(ui,'#tw-todo-form',{title:'散步二十分钟'});await ui.click('#tw-editor [data-action="retry-save"]');assert.equal(ui.element('#tw-editor').hidden,false);
  assert.equal(ui.element('#tw-todo-form [name="title"]').value,'散步二十分钟');await submit(ui,'#tw-todo-form');assert.equal(todos(ui)[0].title,'散步二十分钟');assert.equal(todos(ui).length,1);
});

test('receipt recovery does not permit a stale Todo draft to overwrite a later device update',async t=>{
  const source=seed();source.run('A','todo.create',{title:'原事项',note:''});const id=source.model.todos[0].id;
  const ui=await webUI(t,{model:source.model,interceptRpc:lostResponse('todo.update')});await ui.click('[data-page="todos"]');await ui.click(`[data-action="todo-edit"][data-id="${id}"]`);
  fill(ui,'#tw-todo-form',{title:'第一次修改'});await submit(ui,'#tw-todo-form');fill(ui,'#tw-todo-form',{title:'未提交的新草稿'});
  await ui.remoteCommand('todo.update',{todoId:id,title:'另一设备最新内容',note:''});await ui.click('#tw-editor [data-action="retry-save"]');await submit(ui,'#tw-todo-form');
  assert.equal(todos(ui)[0].title,'另一设备最新内容');assert.match(ui.element('#tw-form-error').textContent,/已更新/);assert.equal(ui.element('#tw-todo-form [name="title"]').value,'未提交的新草稿');
});

test('a Todo receipt cannot make a changed event association look unchanged to an open editor',async t=>{
  const source=seed();
  source.run('A','todo.create',{title:'原事项',eventTitle:'原事件'});
  source.run('A','todo.create',{title:'示例事项',eventTitle:'新事件'});
  const [todo]=source.model.todos,newEvent=source.model.todoEvents.at(-1);
  const ui=await webUI(t,{model:source.model,interceptRpc:lostResponse('todo.update'),url:'https://planner.example.test/together/?page=todos'});
  await ui.click(`[data-action="todo-edit"][data-id="${todo.id}"]`);
  fill(ui,'#tw-todo-form',{title:'已提交的标题'});await submit(ui,'#tw-todo-form');
  fill(ui,'#tw-todo-form',{title:'新的草稿'});
  await ui.remoteCommand('todo.update',{todoId:todo.id,title:'已提交的标题',eventId:newEvent.id});
  await ui.click('#tw-editor [data-action="retry-save"]');await submit(ui,'#tw-todo-form');
  assert.equal(todos(ui).find(task=>task.id===todo.id).eventId,newEvent.id);
  assert.match(ui.element('#tw-form-error').textContent,/已更新/);
  assert.equal(ui.element('#tw-todo-form [name="title"]').value,'新的草稿');
});

test('weight receipt recovery keeps the original conflict baseline for a changed draft date',async t=>{
  const ui=await webUI(t,{interceptRpc:lostResponse('weight.save')});await ui.click('[data-page="diet"]');await ui.click('[data-action="weight-add"]');
  fill(ui,'#tw-weight-form',{date:'2026-11-05',kg:60});await submit(ui,'#tw-weight-form');fill(ui,'#tw-weight-form',{date:'2026-11-04',kg:61});
  await ui.remoteCommand('weight.save',{date:'2026-11-04',kg:65});await ui.click('#tw-editor [data-action="retry-save"]');await submit(ui,'#tw-weight-form');
  assert.equal(weights(ui).find(entry=>entry.date==='2026-11-04').kg,65);assert.match(ui.element('#tw-form-error').textContent,/已更新/);assert.equal(ui.element('#tw-weight-form [name="kg"]').value,'61');
});
