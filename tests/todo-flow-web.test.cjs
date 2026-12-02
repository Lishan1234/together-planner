'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { webUI, seed, NOW } = require('./helpers/web-ui.cjs');

const nextForm = '#tw-todo-next-step-form';
const ownTodos = ui => (ui.model().todos || []).filter(todo => todo.owner === 'A' && !todo.deletedAt);
const ownEvents = ui => (ui.model().todoEvents || []).filter(event => event.owner === 'A');
function fill(ui, selector, values) {
  for (const [key, value] of Object.entries(values)) {
    const input = ui.element(selector).elements.namedItem(key);
    assert.ok(input, `${selector} has field ${key}`);
    input.value = String(value);
    input.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
  }
}
async function submit(ui, selector) {
  ui.element(selector).dispatchEvent(new ui.window.Event('submit', { bubbles: true, cancelable: true }));
  await ui.settle();
}
function flowSource() {
  const source = seed();
  source.run('A', 'todo.create', { title: '完成分享提纲', eventTitle: '团队分享', weight: 7, slot: 2 });
  const task = source.model.todos[0];
  source.run('A', 'todo.start', { todoId: task.id });
  source.run('B', 'todo.create', { title: '对方的任务', eventTitle: '对方的私有事件' });
  return { model: source.model, taskId: task.id, eventId: task.eventId };
}
async function finishSelected(ui) {
  await ui.click('[data-action="todo-slot"][data-slot="2"]');
  await ui.click('.tw-todo-draw-controls [data-action="todo-toggle"]');
}
function loseFirstReceipt(type) {
  let lost = false;
  return async (request, invoke) => {
    const result = await invoke();
    if (!lost && request.command?.type === type) { lost = true; throw new Error('receipt lost'); }
    return result;
  };
}

test('the slot picker searches eligible todos without disrupting Chinese input or draft selections', async t => {
  const source = seed();
  source.run('A', 'todo.create', { title: '整理资料', weight: 5 });
  source.run('A', 'todo.create', { title: '周报 Draft 材料', weight: 3 });
  const [unrelated, matching] = source.model.todos.map(todo => todo.id);
  source.run('A', 'todo.create', { title: '周报 Draft 已经占格', slot: 1 });
  source.run('A', 'todo.recordCompleted', { title: '周报 Draft 已完成', completedAt: '2026-11-05T02:00:00.000Z' });
  source.run('B', 'todo.create', { title: '周报 Draft 对方待办' });

  for (const route of ['page=todos', 'view=todo-widget']) {
    const ui = await webUI(t, { model: source.model, url: `https://planner.example.test/together/?${route}` });
    await ui.click('[data-action="todo-slot"][data-slot="0"]');
    await ui.click('[data-action="todo-pick"]');
    const search = ui.element('#tw-todo-pick-form [data-searchable-select-input]');
    const select = ui.element('#tw-todo-picker-choices');
    const quick = ui.element('#tw-todo-quick-create-form [name="title"]');
    const choices = () => [...ui.element('#tw-todo-picker-choices-list').querySelectorAll('[data-searchable-select-option]')].map(option => option.dataset.value);
    const key = name => {
      const event = new ui.window.KeyboardEvent('keydown', { key: name, cancelable: true, bubbles: true });
      search.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const type = (value, composing = false) => {
      search.value = value;
      search.dispatchEvent(new ui.window.InputEvent('input', { bubbles: true, isComposing: composing }));
    };
    assert.equal(ui.element('#tw-todo-pick-form').querySelectorAll('input:not([type="hidden"])').length, 1);
    assert.equal(select.hidden, true);
    assert.equal(ui.window.document.activeElement, search);
    if (search.getAttribute('aria-expanded') !== 'true') await ui.click(search);
    assert.deepEqual(choices(), [unrelated, matching]);
    quick.value = '保留的快速新建草稿';

    search.dispatchEvent(new ui.window.CompositionEvent('compositionstart', { bubbles: true }));
    type('zhoub', true);
    assert.deepEqual(choices(), [unrelated, matching]);
    search.value = ' 周 报　ＤＲＡＦＴ ';
    search.dispatchEvent(new ui.window.CompositionEvent('compositionend', { bubbles: true }));
    assert.deepEqual(choices(), [matching]);
    assert.equal(ui.element('#tw-todo-pick-form [data-searchable-select-input]'), search);
    assert.equal(select.value, '');

    key('ArrowDown');
    assert.equal(key('Enter'), true);
    assert.equal(ui.window.document.activeElement, search);
    assert.equal(select.value, matching);
    assert.deepEqual(ui.commands(), []);

    type('没有这个结果');
    assert.deepEqual(choices(), []);
    assert.match(ui.element('#tw-todo-pick-form [data-searchable-select-empty]').textContent, /没有匹配的待办/);
    assert.equal(select.value, matching);
    assert.equal(quick.value, '保留的快速新建草稿');
    assert.deepEqual(ui.commands(), []);

    type('');
    assert.deepEqual(choices(), [unrelated, matching]);
    assert.equal(select.value, matching);
    key('Escape');
    assert.equal(ui.element('#tw-editor').hidden, false);
    assert.equal(search.getAttribute('aria-expanded'), 'false');
    assert.match(search.value, /周报 Draft 材料/);
    await ui.click('#tw-todo-pick-form [type="submit"]');
    assert.equal(ui.model().todoSlots.A[0].todoId, matching);
    assert.deepEqual(ui.commands().map(command => command.type), ['todo.slot.set']);
  }
});

test('slot reordering stays inside each displayed state on the website and widget', async t => {
  for (const route of ['page=todos', 'view=todo-widget']) {
    const source = seed();
    const titles = ['暂停一', '计时一', '暂停二', '尚未开始', '暂停三', '计时二'];
    for (const [slot, title] of titles.entries()) {
      if (slot >= 4) source.run('A', 'todo.slot.add', {});
      source.run('A', 'todo.create', { title, slot });
    }
    source.run('A', 'todo.slot.add', {});
    const [first, active, second, pending, third, nextActive] = source.model.todos.map(task => task.id);
    for (const todoId of [active, nextActive]) source.run('A', 'todo.start', { todoId });
    for (const todoId of [first, second, third]) {
      source.run('A', 'todo.start', { todoId });
      source.run('A', 'todo.pause', { todoId });
    }
    const ui = await webUI(t, { model: source.model, url: `https://planner.example.test/together/?${route}` });
    const card = index => ui.element(`[data-action="todo-slot"][data-slot="${index}"]`);
    const handle = index => ui.element(`[data-todo-drag-handle][data-slot="${index}"]`);
    const cell = index => ui.element(`[data-slot-cell="${index}"]`);
    const slots = () => ui.model().todoSlots.A.map(ref => ref?.todoId || null);
    const rendered = () => [...ui.window.document.querySelectorAll('#tw-todo-choice [data-slot-cell]')];
    const order = () => rendered().map(item => Number(item.dataset.slotCell));
    const keyboard = (index, key) => handle(index).dispatchEvent(new ui.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    let targetSlot = 1;
    ui.window.document.elementFromPoint = x => x > 100 ? card(targetSlot) : null;
    const original = ownTodos(ui).find(todo => todo.id === first);
    const originalSlots = [first, active, second, pending, third, nextActive, null];

    await ui.click(card(0));
    assert.deepEqual(order(), [1, 5, 0, 2, 4, 3, 6]);
    assert.deepEqual(rendered().map(item => Number(item.dataset.slotPosition)), [0, 1, 2, 3, 4, 5, 6]);
    assert.equal(cell(0).dataset.slotGroup, cell(2).dataset.slotGroup);
    assert.notEqual(cell(0).dataset.slotGroup, cell(1).dataset.slotGroup);
    assert.notEqual(cell(0).dataset.slotGroup, cell(6).dataset.slotGroup);
    assert.equal(cell(3).dataset.slotGroup, cell(6).dataset.slotGroup);
    assert.equal(ui.query('#tw-todo-choice .tw-todo-slot-number'), null);
    assert.match(card(0).getAttribute('aria-label'), /^第 3 格，暂停一/);
    assert.equal(handle(0).getAttribute('aria-label'), '拖动第 3 格');
    assert.deepEqual(slots(), originalSlots);

    ui.pointer(handle(0), 'pointerdown', { x: 10, y: 10 });
    ui.pointer(handle(0), 'pointermove', { x: 110, y: 30 });
    assert.ok(!cell(1).classList.contains('is-drop-target'));
    ui.pointer(handle(0), 'pointerup', { x: 110, y: 30 });
    keyboard(2, 'ArrowUp');
    await ui.settle();
    assert.deepEqual(ui.commands(), [], 'pointer and keyboard cannot move a slot into another state');
    assert.deepEqual(slots(), originalSlots);

    targetSlot = 2;
    ui.pointer(handle(0), 'pointerdown', { x: 10, y: 10 });
    ui.pointer(handle(0), 'pointermove', { x: 110, y: 30 });
    assert.ok(cell(0).classList.contains('is-drag-source'));
    assert.ok(cell(2).classList.contains('is-drop-target'));
    ui.pointer(handle(0), 'pointercancel', { x: 110, y: 30 });
    assert.ok(!ui.query('.is-reordering'));
    assert.deepEqual(ui.commands(), []);

    ui.pointer(handle(0), 'pointerdown', { x: 10, y: 10 });
    ui.pointer(handle(0), 'pointermove', { x: 110, y: 30 });
    ui.pointer(handle(0), 'pointerup', { x: 110, y: 30 });
    await ui.settle(() => card(2).dataset.todoId === first);
    assert.deepEqual(slots(), [active, second, first, pending, third, nextActive, null]);
    assert.deepEqual(order(), [0, 5, 1, 2, 4, 3, 6]);
    assert.equal(card(2).getAttribute('aria-pressed'), 'true');
    assert.equal(ui.window.document.activeElement, handle(2));
    assert.equal(ui.element('#tw-feedback').textContent, '已调整格子顺序。');
    assert.ok(ui.query('[data-action="todo-resume"]'));
    assert.deepEqual(ownTodos(ui).find(todo => todo.id === first), original);

    keyboard(2, 'ArrowLeft');
    await ui.settle(() => card(1).dataset.todoId === first);
    assert.deepEqual(slots(), [active, first, second, pending, third, nextActive, null]);
    assert.equal(card(1).getAttribute('aria-pressed'), 'true');
    assert.match(card(1).getAttribute('aria-label'), /^第 3 格，暂停一/);
    assert.equal(ui.window.document.activeElement, handle(1));
    assert.deepEqual(ui.commands().map(command => command.payload), [{ from: 0, to: 2 }, { from: 2, to: 1 }]);
  }
});

test('a selected task pauses and resumes on the website and floating window without freeing its slot', async t => {
  for (const route of ['page=todos', 'view=todo-widget']) {
    const source = flowSource();
    const ui = await webUI(t, { model: source.model, url: `https://planner.example.test/together/?${route}` });
    const slot = '[data-action="todo-slot"][data-slot="2"]';
    const pause = '[data-action="todo-pause"]', resume = '[data-action="todo-resume"]';
    const order = () => [...ui.window.document.querySelectorAll('#tw-todo-choice [data-slot-cell]')].map(cell => Number(cell.dataset.slotCell));
    const accessibleSlot = () => ui.element(slot).getAttribute('aria-label');
    const originalSlots = ui.model().todoSlots;
    assert.deepEqual(order(), [2, 0, 1, 3]);
    assert.match(accessibleSlot(), /^第 1 格，完成分享提纲/);
    assert.equal(ui.element(slot).getAttribute('aria-pressed'), 'true');
    assert.equal(ui.element(pause).dataset.id, source.taskId);
    await ui.click('[data-action="todo-slot"][data-slot="0"]');
    assert.equal(ui.query(pause), null);
    await ui.click('[data-action="todo-pick"]');
    assert.match(ui.element('#tw-editor-title').textContent, /选择待办/);
    assert.doesNotMatch(ui.element('#tw-editor-title').textContent, /第\s*\d+\s*格/);
    await ui.click('#tw-editor .tw-editor-top [data-action="close"]');
    await ui.click(slot);
    const originalStart = ownTodos(ui)[0].startedAt;
    await ui.click(pause);
    assert.equal(ui.element(slot).querySelector('.tw-todo-slot-paused').textContent, '已暂停');
    assert.equal(ui.element(slot).querySelector('time').dateTime, originalStart);
    assert.equal(ui.element(slot).getAttribute('aria-pressed'), 'true');
    assert.deepEqual(order(), [2, 0, 1, 3]);
    assert.match(accessibleSlot(), /^第 1 格，完成分享提纲/);
    assert.equal(ui.window.document.activeElement, ui.element(resume));
    assert.equal(ui.element('[data-action="todo-pick"]').disabled, true);
    assert.equal(ui.query('[data-action="todo-clear"]'), null);
    assert.deepEqual(ui.model().todoSlots, originalSlots);
    assert.equal(ui.model().todoSlots.A[2].todoId, source.taskId);
    assert.deepEqual(ownTodos(ui)[0].pausePeriods, [{ startAt: new Date(NOW).toISOString() }]);
    await ui.click(resume);
    assert.equal(ui.query(resume), null);
    assert.equal(ui.query('.tw-todo-slot-paused'), null);
    assert.equal(ui.window.document.activeElement, ui.element(pause));
    assert.deepEqual(order(), [2, 0, 1, 3]);
    assert.match(accessibleSlot(), /^第 1 格，完成分享提纲/);
    assert.equal(ui.element(slot).getAttribute('aria-pressed'), 'true');
    assert.deepEqual(ui.model().todoSlots, originalSlots);
    assert.equal(ownTodos(ui)[0].startedAt, originalStart);
    assert.deepEqual(ownTodos(ui)[0].pausePeriods, [{ startAt: new Date(NOW).toISOString(), endAt: new Date(NOW).toISOString() }]);
    assert.deepEqual(ui.commands().map(command => command.type), ['todo.pause', 'todo.resume']);
  }
});

test('a pause survives lost receipts and reload, and a paused task can complete with its next step', async t => {
  const source = flowSource(), url = 'https://planner.example.test/together/?view=todo-widget';
  const ui = await webUI(t, { model: source.model, url, interceptRpc: loseFirstReceipt('todo.pause') });
  await ui.click('[data-action="todo-slot"][data-slot="2"]');
  await ui.click('[data-action="todo-pause"]');
  assert.equal(ui.element('#tw-retry-save').hidden, false);
  await ui.click('[data-action="todo-pause"]');
  assert.equal(ui.commands().length, 1, 'the unresolved command uses the existing retry control');
  await ui.click('#tw-retry-save');
  assert.equal(ui.commands()[0].id, ui.commands()[1].id);
  assert.ok(ui.query('[data-action="todo-resume"]'));

  const reopened = await webUI(t, { model: ui.model(), url });
  await reopened.click('[data-action="todo-slot"][data-slot="2"]');
  assert.ok(reopened.query('[data-action="todo-resume"]'));
  await reopened.click('.tw-todo-draw-controls [data-action="todo-toggle"]');
  const completed = ownTodos(reopened)[0];
  assert.equal(completed.completed, true);
  assert.equal(completed.pausePeriods.length, 1);
  assert.equal(completed.pausePeriods[0].endAt, completed.completedAt);
  assert.equal(reopened.model().todoSlots.A[2], null);
  assert.equal(reopened.element(`${nextForm} [name="eventId"]`).value, source.eventId);
});

test('the time editor corrects an open pause and both times of a closed pause on the website and widget', async t => {
  const pauseForm = '#tw-todo-pause-time-form';
  for (const route of ['page=todos', 'view=todo-widget']) {
    const source = seed();
    source.run('A', 'todo.create', { title: '整理跨天记录', slot: 0 });
    const todoId = source.model.todos[0].id, startedAt = '2026-11-04T15:20:10.000Z';
    source.run('A', 'todo.start', { todoId });
    source.run('A', 'todo.adjustStart', { todoId, startedAt });
    const ui = await webUI(t, { model: source.model, url: `https://planner.example.test/together/?${route}` });
    const openPauseTime = async () => {
      await ui.click('.tw-todo-draw-controls [data-action="todo-adjust-start"]');
      await ui.click('[data-action="todo-adjust-pause"][data-index="0"]');
    };
    await ui.click('[data-action="todo-pause"]');
    await openPauseTime();
    assert.equal(ui.query(`${pauseForm} [name="endTime"]`), null);
    fill(ui, pauseForm, { startDate: '2026-11-04', startTime: '23:35' });
    await submit(ui, pauseForm);
    assert.deepEqual(ownTodos(ui)[0].pausePeriods, [{ startAt: '2026-11-04T15:35:00.000Z' }]);
    assert.ok(ui.query('[data-action="todo-resume"]'));

    await ui.click('[data-action="todo-resume"]');
    await openPauseTime();
    assert.equal(ui.element(`${pauseForm} [name="endDate"]`).value, '2026-11-05');
    fill(ui, pauseForm, { startTime: '23:40', endDate: '2026-11-04', endTime: '23:30' });
    await submit(ui, pauseForm);
    assert.match(ui.element('#tw-form-error').textContent, /继续时间不能早于暂停时间/);
    fill(ui, pauseForm, { endTime: '23:52' });
    await submit(ui, pauseForm);
    assert.equal(ui.element('#tw-editor').hidden, true);
    assert.deepEqual(ownTodos(ui)[0].pausePeriods, [{ startAt: '2026-11-04T15:40:00.000Z', endAt: '2026-11-04T15:52:00.000Z' }]);
    assert.equal(ownTodos(ui)[0].startedAt, startedAt);

    await ui.click('.tw-todo-draw-controls [data-action="todo-adjust-start"]');
    assert.equal(ui.element('.tw-todo-short-pauses').open, false);
    assert.equal(ui.query('.tw-todo-time-history > ul'), null);
    await ui.click('.tw-todo-short-pauses > summary');
    await ui.click('.tw-todo-short-pauses [data-action="todo-adjust-pause"][data-index="0"]');
    fill(ui, pauseForm, { endDate: '2026-11-05', endTime: '00:11' });
    await submit(ui, pauseForm);
    await ui.click('.tw-todo-draw-controls [data-action="todo-adjust-start"]');
    assert.equal(ui.query('.tw-todo-short-pauses'), null);
    assert.ok(ui.query('.tw-todo-time-history > ul [data-action="todo-adjust-pause"][data-index="0"]'));
    assert.deepEqual(ui.commands().map(command => command.type), ['todo.pause', 'todo.adjustPause', 'todo.resume', 'todo.adjustPause', 'todo.adjustPause']);
  }
});

function adjacentPauseSource(){
  const source=seed();
  source.run('A','todo.create',{title:'整理跨午夜时间',eventTitle:'历史时间',slot:0});
  const todoId=source.model.todos[0].id;
  source.run('A','todo.start',{todoId});
  source.run('A','todo.adjustStart',{todoId,startedAt:'2026-11-04T15:00:00.000Z'});
  source.run('A','todo.create',{title:'其它待办',slot:1});
  const model=source.model;
  model.todos[0].pausePeriods=[{startAt:'2026-11-04T15:30:00.000Z',endAt:'2026-11-04T16:00:01.123Z'},
    {startAt:'2026-11-04T16:00:02.456Z'}];
  return {model,todoId};
}

test('pause history confirms the exact gap, protects time drafts and reconciles a lost merge receipt on web and widget', async t => {
  const {model,todoId}=adjacentPauseSource();
  const start='#tw-todo-start-time-form',operation='#tw-todo-pause-operation-form';
  const merge='[data-action="todo-merge-pauses"][data-index="0"]';
  for(const route of ['page=todos','view=todo-widget']){
    const ui=await webUI(t,{model,url:`https://planner.example.test/together/?${route}`,interceptRpc:loseFirstReceipt('todo.mergePauses')});
    await ui.click('[data-action="todo-adjust-start"]');
    fill(ui,start,{time:'22:45'});
    await ui.click(merge);
    assert.equal(ui.query(operation),null);
    assert.equal(ui.element(`${start} [name="time"]`).value,'22:45');
    assert.match(ui.element('#tw-editor-notice').textContent,/还没保存/);
    fill(ui,start,{time:'23:00'});

    await ui.click(merge);
    const back=ui.element(`${operation} [data-action="todo-time-back"]`);
    assert.equal(ui.window.document.activeElement,back);
    assert.match(ui.element(`${operation} [data-todo-pause-impact]`).textContent,
      /2026-11-05 00:00:01\.123 至 2026-11-05 00:00:02\.456.*改为暂停/);
    assert.deepEqual(ui.commands(),[]);
    await ui.click(back);
    assert.equal(ui.window.document.activeElement,ui.element(merge));
    assert.deepEqual(ownTodos(ui)[0].pausePeriods,model.todos[0].pausePeriods);

    await ui.click(merge);
    await submit(ui,operation);
    const retry=`#tw-editor-notice [data-action="retry-save"]`;
    assert.ok(ui.query(retry));
    await submit(ui,operation);
    assert.equal(ui.commands().length,1,'a second confirm waits for the original receipt');
    await ui.click(retry);
    assert.deepEqual(ownTodos(ui)[0].pausePeriods,[{startAt:model.todos[0].pausePeriods[0].startAt}]);
    assert.equal(ui.query(operation),null);
    assert.ok(ui.query(start));
    assert.equal(ui.query(merge),null);
    assert.deepEqual(ui.commands().map(command=>[command.type,command.payload]),[
      ['todo.mergePauses',{todoId,index:0}],['todo.mergePauses',{todoId,index:0}],
    ]);
    assert.equal(ui.commands()[0].id,ui.commands()[1].id);

    await ui.click('[data-action="todo-remove-pause"][data-index="0"]');
    assert.match(ui.element(`${operation} [data-todo-pause-impact]`).textContent,/重新计入工作.*继续计时/);
    await submit(ui,operation);
    assert.equal(ownTodos(ui)[0].pausePeriods,undefined);
    assert.ok(ui.query('[data-action="todo-pause"]'));
    assert.deepEqual(ownTodos(ui)[1],model.todos[1]);
    assert.deepEqual(ui.model().todoSlots,model.todoSlots);
    assert.deepEqual(ui.commands().at(-1).payload,{todoId,index:0});
  }
});

test('pause history refuses a stale confirmation after another window changes the selected pause pair', async t => {
  const {model,todoId}=adjacentPauseSource();
  const ui=await webUI(t,{model,url:'https://planner.example.test/together/?page=todos'});
  await ui.click('[data-action="todo-adjust-start"]');
  await ui.click('[data-action="todo-merge-pauses"][data-index="0"]');
  await ui.remoteCommand('todo.removePause',{todoId,index:1});
  ui.window.document.dispatchEvent(new ui.window.Event('visibilitychange'));
  await ui.settle(()=>Boolean(ui.query('[data-action="todo-pause"]')));
  await submit(ui,'#tw-todo-pause-operation-form');
  assert.match(ui.element('#tw-form-error').textContent,/暂停记录已更新/);
  assert.deepEqual(ui.commands(),[]);
  assert.deepEqual(ownTodos(ui)[0].pausePeriods,[model.todos[0].pausePeriods[0]]);
  await ui.click('#tw-todo-pause-operation-form [data-action="todo-time-back"]');
  assert.equal(ui.query('[data-action="todo-merge-pauses"]'),null);
  assert.equal(ui.element('[data-action="todo-remove-pause"]').dataset.index,'0');
});

test('historical completed todos can remove ignored and counted pauses without changing completion', async t => {
  const source=seed(),date='2026-11-04';
  source.run('A','todo.recordCompleted',{title:'整理之前的历史',startedAt:`${date}T01:00:00.000Z`,completedAt:`${date}T04:00:00.000Z`});
  const model=source.model,task=model.todos[0];
  task.pausePeriods=[{startAt:`${date}T01:10:00.000Z`,endAt:`${date}T01:20:00.000Z`},
    {startAt:`${date}T02:00:00.000Z`,endAt:`${date}T03:00:00.000Z`}];
  const ui=await webUI(t,{model,url:'https://planner.example.test/together/?page=todos'});
  await ui.click('[data-action="todo-report-day"][data-offset="-1"]');
  await ui.click('.tw-todo-completed [data-action="todo-adjust-start"]');
  assert.equal(ui.query('[data-action="todo-merge-pauses"]'),null);
  const operation='#tw-todo-pause-operation-form';
  await ui.click('.tw-todo-short-pauses [data-action="todo-remove-pause"]');
  assert.match(ui.element(`${operation} [data-todo-pause-impact]`).textContent,/工作耗时不变/);
  await submit(ui,operation);
  assert.deepEqual(ownTodos(ui)[0].pausePeriods,[task.pausePeriods[1]]);
  assert.match(ui.element('#tw-todo-report-text').value,/全天记录耗时 · 2 小时/);

  await ui.click('[data-action="todo-remove-pause"]');
  assert.match(ui.element(`${operation} [data-todo-pause-impact]`).textContent,/重新计入工作耗时/);
  await submit(ui,operation);
  assert.match(ui.element('#tw-todo-report-text').value,/全天记录耗时 · 3 小时/);
  const saved=ownTodos(ui)[0];
  assert.equal(saved.startedAt,task.startedAt);
  assert.equal(saved.completedAt,task.completedAt);
  assert.equal(saved.completed,true);
  assert.equal(saved.pausePeriods,undefined);
});

test('a historical report includes my calendar and confirmed shared plans even with no tasks that day', async t => {
  const source=seed(), date='2026-11-04';
  source.run('A','personal.create',{title:'我的早间计划',date,start:'08:30',end:'09:30'});
  source.run('B','personal.create',{title:'对方单独的安排',date,start:'09:30',end:'10:30'});
  source.run('A','schedule.offer',{title:'共同回顾',date,start:'10:30',end:'11:30'});
  const round=source.model.rounds.at(-1);
  source.run('B','time.confirm',{roundId:round.id,proposalId:round.proposal.id});
  source.run('A','schedule.offer',{title:'待回应的邀请',date,start:'13:00',end:'14:00'});
  const ui=await webUI(t,{model:source.model,url:'https://planner.example.test/together/?page=todos'});
  assert.equal(ui.query('[data-action="todo-report-generate"]'),null);
  await ui.click('[data-action="todo-report-day"][data-offset="-1"]');
  let copied;
  Object.defineProperty(ui.window.navigator,'clipboard',{value:{async writeText(text){copied=text;}}});
  await ui.click('[data-action="todo-report-generate"]');
  await ui.click('[data-action="todo-report-copy"]');
  assert.match(copied,/当天安排\n- 08:30–09:30｜我的安排｜我的早间计划\n- 10:30–11:30｜共同安排｜共同回顾/);
  assert.doesNotMatch(copied,/对方单独的安排|待回应的邀请|记录耗时/);
  assert.equal(ui.window.document.querySelectorAll('.tw-todo-report-schedule li').length,2);
  assert.deepEqual(ui.commands(),[]);
});

test('the timeline rest control clocks out, persists across reload, and is separate from rest editing', async t => {
  const route = 'https://planner.example.test/together/?page=todos';
  const start = '[data-action="todo-clock-out"]', finish = '[data-action="todo-clock-in"]';
  const ui = await webUI(t, { url: route });
  assert.equal(ui.element(start).textContent, '下工');
  await ui.click('[data-action="todo-report-day"][data-offset="-1"]');
  await ui.click(start);
  assert.equal(ui.model().todoOffDuty.A, new Date(NOW).toISOString());
  assert.equal(ui.element('#tw-todo-report').dataset.date, '2026-11-04');
  assert.equal(ui.element(finish).textContent, '上工');
  assert.equal(ui.window.document.activeElement, ui.element(finish));
  assert.equal(ui.model().todoBreaks, undefined);
  assert.deepEqual(ui.commands().map(command => command.type), ['todo.break.clockOut']);

  const reopened = await webUI(t, { model: ui.model(), url: route });
  await reopened.click('[data-action="todo-break-toggle"]');
  assert.ok(!reopened.query(finish) || reopened.element(finish).disabled, 'the open rest stays separate from an editable draft');
  await reopened.click('[data-action="todo-break-cancel"]');
  assert.equal(reopened.element(finish).textContent, '上工');
  const widget = await webUI(t, { model: ui.model(), url: 'https://planner.example.test/together/?view=todo-widget', browserNow: () => Date.parse(NOW) });
  assert.equal(widget.element(finish).textContent, '上工');
  assert.equal(widget.element('.tw-todo-clock-status').textContent, '下工于 12:00');
  assert.equal(widget.query('#tw-todo-report,[data-action="todo-break-toggle"]'), null);
  assert.deepEqual(widget.commands(), []);
});

test('the desktop widget clocks out and in through the same private state as the task manager', async t => {
  const source = flowSource();
  const otherClockOut = '2026-11-05T01:00:00.000Z';
  const model = { ...source.model, todoOffDuty: { B: otherClockOut } };
  const widgetUrl = 'https://planner.example.test/together/?view=todo-widget';
  const managerUrl = 'https://planner.example.test/together/?page=todos';
  const browserNow = () => Date.parse(NOW);
  const start = '#tw-todo-clock-control [data-action="todo-clock-out"]';
  const finish = '#tw-todo-clock-control [data-action="todo-clock-in"]';
  const status = '.tw-todo-clock-status';
  const widget = await webUI(t, { model, url: widgetUrl, browserNow });
  const assertNormalControls = () => {
    assert.equal(widget.element('#tw-todo-clock-control').parentElement, widget.element('.tw-todo-draw-compact .tw-todo-slot-tools'));
    assert.equal(widget.element('[data-action="todo-slot-add"]').textContent, '增加格子');
    assert.equal(widget.element('[data-action="todo-slot"][data-slot="2"]').dataset.todoId, source.taskId);
    assert.equal(widget.element('[data-action="todo-manage"]').textContent, '任务管理器');
    assert.equal(widget.query('#tw-todo-report,[data-action="todo-break-toggle"]'), null);
  };
  assertNormalControls();
  assert.equal(widget.element(start).textContent, '下工');
  assert.equal(widget.query(status), null);
  assert.deepEqual(widget.commands(), []);

  await widget.click(start);
  const clockedOut = widget.model();
  const startedAt = new Date(NOW).toISOString();
  assert.deepEqual(clockedOut.todoOffDuty, { A: startedAt, B: otherClockOut });
  assert.equal(widget.query(start), null);
  assert.equal(widget.element(finish).textContent, '上工');
  assert.equal(widget.window.document.activeElement, widget.element(finish));
  assert.equal(widget.element(status).textContent, '下工于 12:00');
  assert.equal(widget.element(`${status} time`).dateTime, startedAt);
  assertNormalControls();

  const manager = await webUI(t, { model: clockedOut, url: managerUrl, browserNow });
  const reopened = await webUI(t, { model: clockedOut, url: widgetUrl, browserNow });
  for (const surface of [manager, reopened]) {
    assert.equal(surface.element(finish).textContent, '上工');
    assert.equal(surface.element(status).textContent, '下工于 12:00');
    assert.deepEqual(surface.commands(), []);
  }

  await widget.click(finish);
  const clockedIn = widget.model();
  assert.deepEqual(clockedIn.todoOffDuty, { B: otherClockOut });
  assert.equal(widget.query(finish), null);
  assert.equal(widget.element(start).textContent, '下工');
  assert.equal(widget.window.document.activeElement, widget.element(start));
  assert.equal(widget.query(status), null);
  assertNormalControls();
  assert.deepEqual(clockedIn.todos, model.todos);
  assert.deepEqual(clockedIn.todoSlots, model.todoSlots);
  assert.equal(clockedIn.todoBreaks, undefined, 'an immediate clock-in has no elapsed minute to store');
  assert.deepEqual(widget.commands().map(({ type, payload }) => [type, payload]), [
    ['todo.break.clockOut', {}], ['todo.break.clockIn', {}],
  ]);

  const resumed = await webUI(t, { model: clockedIn, url: managerUrl, browserNow });
  assert.equal(resumed.element(start).textContent, '下工');
  assert.equal(resumed.query(status), null);
  assert.deepEqual(resumed.commands(), []);
});

test('clocking in saves a normal rest period once and restores the control after retrying a lost receipt', async t => {
  const source = seed();
  source.run('A', 'todo.break.add', { date: '2026-11-05', start: '10:00', end: '10:30' });
  const model = { ...source.model, todoOffDuty: { A: '2026-11-05T02:15:30.000Z' } };
  const url = 'https://planner.example.test/together/?page=todos';
  const ui = await webUI(t, { model, url, interceptRpc: loseFirstReceipt('todo.break.clockIn') });
  await ui.click('[data-action="todo-clock-in"]');
  assert.equal(ui.element('#tw-retry-save').hidden, false);
  await ui.click('#tw-retry-save');
  assert.ok(ui.query('[data-action="todo-clock-out"]'));
  assert.equal(ui.model().todoOffDuty?.A, undefined);
  assert.deepEqual(ui.model().todoBreaks.map(({ start, end }) => [start, end]), [['10:00', '10:30'], ['10:15', '12:00']]);
  assert.equal(ui.commands()[0].id, ui.commands()[1].id);
  assert.match(ui.element('.tw-todo-break-summary').textContent, /10:00–12:00/);

  await ui.click('[data-action="todo-break-toggle"]');
  assert.equal(ui.element('[data-break-field="start"]').value, '10:00');
  assert.equal(ui.element('[data-break-field="end"]').value, '12:00');
});

test('configured rest switches the control at its boundaries and clocking in ends only the active rest', async t => {
  const source = seed(), date = '2026-11-05';
  source.run('A', 'todo.break.add', { date, start: '11:30', end: '12:30' });
  source.run('A', 'todo.break.add', { date, start: '13:00', end: '14:00' });
  const clockIn = '[data-action="todo-clock-in"]', clockOut = '[data-action="todo-clock-out"]';
  for (const [route, panel] of [['page=todos', '#tw-todo-report'], ['view=todo-widget', '.tw-todo-draw-compact']]) {
    let now = Date.parse(`${date}T11:29:59+08:00`);
    const ui = await webUI(t, { model: source.model, url: `https://planner.example.test/together/?${route}`, browserNow: () => now });
    const surface = ui.element(panel);
    const advance = time => {
      now = Date.parse(`${date}T${time}+08:00`);
      ui.window.document.dispatchEvent(new ui.window.Event('visibilitychange'));
    };
    assert.ok(ui.query(clockOut));
    ui.element(clockOut).focus();
    advance('11:30:00');
    assert.equal(ui.element(panel), surface);
    assert.equal(ui.element('.tw-todo-clock-status').textContent, '当前休息至 12:30');
    assert.equal(ui.window.document.activeElement, ui.element(clockIn));
    advance('12:30:00');
    assert.ok(ui.query(clockOut));
    assert.equal(ui.query('.tw-todo-clock-status'), null);
    assert.deepEqual(ui.commands(), []);

    advance('12:00:00');
    await ui.click(clockIn);
    assert.ok(ui.query(clockOut));
    assert.equal(ui.model().todoOffDuty, undefined);
    const rows = ui.model().todoBreaks;
    assert.deepEqual(rows.map(({ start, end }) => [start, end]), [['11:30', '12:00'], ['13:00', '14:00']]);
    assert.equal(rows[1].id, source.model.todoBreaks[1].id);
    assert.deepEqual(ui.commands().map(command => command.type), ['todo.break.clockIn']);
  }
});

function eventReviewSource() {
  const source = seed();
  const record = (title, date, start, end, event) => source.run('A', 'todo.recordCompleted', {
    title, startedAt: new Date(`${date}T${start}:00+08:00`).toISOString(),
    completedAt: new Date(`${date}T${end}:00+08:00`).toISOString(), ...event
  });
  record('完成方案提纲', '2026-11-05', '09:00', '11:00', { eventTitle: '项目复盘' });
  const eventId = source.model.todoEvents[0].id;
  record('同步项目背景', '2026-11-05', '10:00', '12:00', { eventId });
  record('整理上周资料', '2026-10-30', '10:00', '11:00', { eventId });
  source.run('A', 'todo.create', { title: '收集下一轮反馈', eventId, weight: 8 });
  source.run('A', 'todo.break.add', { date: '2026-11-05', start: '10:15', end: '10:45' });
  source.run('B', 'todo.create', { title: '对方任务', eventTitle: '对方私有事件' });
  return { model: source.model, eventId };
}

test('event management provides weekly stats and the linked task list without exposing partner events', async t => {
  const source = eventReviewSource(), url = 'https://planner.example.test/together/?page=todos';
  const ui = await webUI(t, { model: source.model, url });
  await ui.click('[data-action="todo-events-show"]');
  assert.equal(ui.window.document.activeElement, ui.element('#tw-todo-events-heading'));
  const toggle = '[data-action="todo-event-open"]';
  assert.match(ui.element(toggle).textContent, /项目复盘[\s\S]*2 小时 30 分钟[\s\S]*2 件[\s\S]*1 件/);
  assert.doesNotMatch(ui.element('.tw-todo-events').textContent, /对方私有事件/);
  await ui.click(toggle);
  assert.equal(ui.element(toggle).getAttribute('aria-expanded'), 'true');
  assert.match(ui.element('.tw-todo-events-linked').textContent, /收集下一轮反馈/);
  assert.match(ui.element('.tw-todo-events-linked').textContent, /完成方案提纲/);
  await ui.click('[data-action="todo-event-week"][data-offset="-1"]');
  assert.equal(ui.element('#tw-todo-event-week-date').value, '2026-10-26');
  assert.match(ui.element(toggle).textContent, /1 小时[\s\S]*1 件/);
  assert.match(ui.element('.tw-todo-events-linked').textContent, /整理上周资料/);
  await ui.click('[data-action="todo-event-back"]');
  assert.ok(ui.query('.tw-todo-draw'));
  assert.equal(ui.query('.tw-todo-events'), null);
  assert.deepEqual(ui.commands(), []);

  const direct = await webUI(t, { model: source.model, url: `${url}&view=todo-events` });
  assert.ok(direct.query('#tw-todo-events-heading'));
  const widget = await webUI(t, { model: source.model, url: 'https://planner.example.test/together/?view=todo-widget' });
  assert.equal(widget.query('[data-action="todo-events-show"]'), null);
});

test('deleting an event keeps weekly history and tasks, including after a lost receipt', async t => {
  const source = eventReviewSource();
  const ui = await webUI(t, { model: source.model, url: 'https://planner.example.test/together/?page=todos&view=todo-events',
    interceptRpc: loseFirstReceipt('todo.event.delete') });
  await ui.click('[data-action="todo-event-open"]');
  await ui.click('[data-action="todo-event-delete"]');
  assert.match(ui.element('#tw-todo-event-delete-form').textContent, /项目复盘[\s\S]*历史统计会保留/);
  await submit(ui, '#tw-todo-event-delete-form');
  assert.equal(ui.element('#tw-retry-save').hidden, false);
  await ui.click('#tw-editor [data-action="retry-save"]');
  assert.equal(ui.element('#tw-editor').hidden, true);
  assert.equal(ui.model().todoEvents.find(event => event.id === source.eventId).deletedAt, new Date(NOW).toISOString());
  assert.deepEqual(ui.model().todos, source.model.todos);
  assert.equal(ui.commands()[0].id, ui.commands()[1].id);

  const archived = '.tw-todo-events-archived';
  assert.equal(ui.element(archived).open, false);
  await ui.click(`${archived} [data-action="todo-event-open"]`);
  assert.equal(ui.element(archived).open, true);
  assert.match(ui.element(archived).textContent, /项目复盘[\s\S]*2 小时 30 分钟/);
  assert.ok(ui.query(`${archived} .tw-todo-events-linked`));
  assert.equal(ui.query('[data-action="todo-event-delete"]'), null);

  await ui.click('[data-action="todo-event-back"]');
  await ui.click('.tw-todos-heading-actions [data-action="todo-add"]');
  assert.doesNotMatch(ui.element('#tw-todo-form [name="eventId"]').textContent, /项目复盘/);
  await ui.click('#tw-todo-form [data-action="close"]');
  const pending = ownTodos(ui).find(todo => !todo.completed);
  await ui.click(`[data-action="todo-edit"][data-id="${pending.id}"]`);
  assert.equal(ui.element('#tw-todo-form [name="eventId"]').value, source.eventId);
});

function eventHierarchySource() {
  const source = seed();
  const record = (title, date, start, end, event) => source.run('A', 'todo.recordCompleted', {
    title, startedAt: new Date(`${date}T${start}:00+08:00`).toISOString(),
    completedAt: new Date(`${date}T${end}:00+08:00`).toISOString(), ...event
  });
  record('确认项目安排', '2026-11-05', '09:00', '11:00', { eventTitle: '项目总览' });
  record('执行发布检查', '2026-11-05', '10:00', '12:00', { eventTitle: '发布验证' });
  const [parentId, childId] = source.model.todoEvents.map(event => event.id);
  record('已完成的上周检查', '2026-10-30', '10:00', '11:00', { eventId: childId });
  const historicalId = source.model.todos.at(-1).id;
  source.run('A', 'todo.create', { title: '核对测试清单', eventId: childId, slot: 1, weight: 8, note: '请保留这段备注。' });
  const runningId = source.model.todos.at(-1).id;
  source.run('A', 'todo.start', { todoId: runningId });
  source.run('A', 'todo.pause', { todoId: runningId });
  source.run('A', 'todo.create', { title: '下一轮的测试事项', eventTitle: '回归检查' });
  const lowerId = source.model.todoEvents.at(-1).id;
  source.run('A', 'todo.event.setParent', { eventId: lowerId, parentId: childId });
  source.run('A', 'todo.break.add', { date: '2026-11-05', start: '10:15', end: '10:45' });
  return { model: source.model, parentId, childId, lowerId, runningId, historicalId };
}

const eventToggle = id => `.tw-todo-events-toggle[data-id="${id}"]`;
function eventEntries(ui, id) {
  const panelId = ui.element(eventToggle(id)).getAttribute('aria-controls');
  const panel = ui.window.document.getElementById(panelId);
  assert.ok(panel);
  return ui.element(panel.querySelector('.tw-todo-events-entries'));
}
async function expandEvent(ui, id) {
  const card = ui.element(eventToggle(id));
  if (card.getAttribute('aria-expanded') === 'false') await ui.click(card);
}

test('event management sets and clears a parent, filters out descendants, and rolls up the week', async t => {
  const source = eventHierarchySource();
  const ui = await webUI(t, { model: source.model, url: 'https://planner.example.test/together/?page=todos&view=todo-events' });
  const toggle = eventToggle;
  const editParent = `[data-action="todo-event-parent"][data-id="${source.childId}"]`;
  const form = '#tw-todo-event-parent-form';
  await ui.click(toggle(source.childId));
  await ui.click(editParent);
  const select = ui.element(`${form} [name="parentId"]`);
  assert.ok([...select.options].some(option => option.value === source.parentId));
  assert.ok([...select.options].every(option => ![source.childId, source.lowerId].includes(option.value)));
  ui.value(`${form} [name="parentId"]`, source.parentId);
  await submit(ui, form);
  assert.equal(ui.model().todoEvents.find(event => event.id === source.childId).parentId, source.parentId);
  assert.equal(ui.element(toggle(source.parentId)).getAttribute('aria-expanded'), 'true');
  assert.ok(eventEntries(ui, source.parentId).contains(ui.element(toggle(source.childId))));
  assert.match(ui.element(toggle(source.parentId)).textContent, /统计含子事件[\s\S]*2 小时 30 分钟[\s\S]*2 件[\s\S]*2 件/);
  await expandEvent(ui, source.childId);
  assert.equal(ui.element(toggle(source.childId)).getAttribute('aria-expanded'), 'true');
  assert.match(eventEntries(ui, source.childId).textContent, /核对测试清单/);
  assert.equal(ui.query('.tw-todo-events-child-link,[data-action="todo-event-fold-children"]'), null);
  await ui.click(editParent);
  ui.value(`${form} [name="parentId"]`, '');
  await submit(ui, form);
  assert.equal(ui.model().todoEvents.find(event => event.id === source.childId).parentId, undefined);
  assert.equal(eventEntries(ui, source.parentId).contains(ui.element(toggle(source.childId))), false);
  assert.deepEqual(ui.commands().map(command => command.payload.parentId), [source.parentId, null]);
});

function eventBranchSource() {
  const source = seed();
  for (const [title, eventTitle] of [
    ['原有父事件任务', '项目总览'], ['原有子事件任务', '发布验证'], ['孙事件任务', '回归检查'], ['独立任务', '独立分组'],
  ]) source.run('A', 'todo.create', { title, eventTitle });
  const [parent, child, grandchild, independent] = source.model.todoEvents;
  source.run('A', 'todo.event.setParent', { eventId: child.id, parentId: parent.id });
  source.run('A', 'todo.event.setParent', { eventId: grandchild.id, parentId: child.id });
  return { model: source.model, parent, child, grandchild, independent };
}

test('ending an event preserves existing links and active descendants while preventing new associations', async t => {
  const source = eventBranchSource();
  const { parent, child, independent } = source;
  const linkedTask = source.model.todos.find(todo => todo.eventId === parent.id);
  const ui = await webUI(t, {
    model: source.model, url: 'https://planner.example.test/together/?page=todos&view=todo-events',
    interceptRpc: loseFirstReceipt('todo.event.setEnded'),
  });
  const toggle = id => `.tw-todo-events-toggle[data-id="${id}"]`;
  const status = `[data-action="todo-event-status"][data-id="${parent.id}"]`;
  const currentEvent = id => ownEvents(ui).find(event => event.id === id);
  const choices = selector => [...ui.element(selector).options].map(option => option.value);

  await ui.click(toggle(parent.id));
  await ui.click(status);
  assert.equal(currentEvent(parent.id).endedAt, new Date(NOW).toISOString());
  assert.equal(ui.element('#tw-retry-save').hidden, false);
  await ui.click('#tw-retry-save');
  assert.equal(ui.element('#tw-retry-save').hidden, true);
  assert.equal(ui.commands()[0].id, ui.commands()[1].id);
  assert.match(ui.element(toggle(parent.id)).textContent, /已结束/);
  assert.doesNotMatch(ui.element(toggle(child.id)).textContent, /已结束/);
  assert.equal(currentEvent(child.id).endedAt, undefined);
  assert.equal(currentEvent(child.id).parentId, parent.id);
  assert.ok(ui.element(toggle(parent.id)).closest('li').contains(ui.element(toggle(child.id))));

  const newEventForm = '#tw-todo-event-create-form';
  await ui.click('[data-action="todo-event-add"]');
  const parents = choices(`${newEventForm} [name="parentId"]`);
  assert.ok(!parents.includes(parent.id));
  assert.ok(parents.includes(child.id));
  await ui.click(`${newEventForm} [data-action="close"]`);

  const editForm = '#tw-todo-event-rename-form';
  await ui.click(`[data-action="todo-event-todo-rename"][data-id="${linkedTask.id}"]`);
  const existing = ui.element(`${editForm} [name="eventId"]`);
  assert.equal(existing.value, '+keep');
  assert.match(ui.element(editForm).textContent, /当前关联[：:]\s*项目总览（已结束）/);
  assert.ok(!choices(existing).includes(parent.id));
  fill(ui, editForm, { title: '已结束事件的原任务改名' });
  await submit(ui, editForm);
  const saved = ownTodos(ui).find(todo => todo.id === linkedTask.id);
  assert.equal(saved.title, '已结束事件的原任务改名');
  assert.equal(saved.eventId, parent.id);

  await ui.click('[data-action="todo-event-back"]');
  await ui.click('.tw-todos-heading-actions [data-action="todo-add"]');
  const newTaskForm = '#tw-todo-form';
  const available = choices(`${newTaskForm} [name="eventId"]`);
  assert.ok(!available.includes(parent.id));
  assert.ok(available.includes(child.id) && available.includes(independent.id));
  await ui.click(`${newTaskForm} [data-action="close"]`);

  await ui.click('[data-action="todo-events-show"]');
  if (ui.element(toggle(parent.id)).getAttribute('aria-expanded') === 'false') await ui.click(toggle(parent.id));
  await ui.click(status);
  assert.equal(currentEvent(parent.id).endedAt, undefined);
  assert.doesNotMatch(ui.element(toggle(parent.id)).textContent, /已结束/);
  await ui.click('[data-action="todo-event-back"]');
  await ui.click('.tw-todos-heading-actions [data-action="todo-add"]');
  assert.ok(choices(`${newTaskForm} [name="eventId"]`).includes(parent.id));
  assert.deepEqual(ui.commands().filter(command => command.type === 'todo.event.setEnded').map(command => command.payload), [
    { eventId: parent.id, ended: true }, { eventId: parent.id, ended: true }, { eventId: parent.id, ended: false },
  ]);
});

test('one event disclosure shows direct tasks and child cards together and remembers nested choices', async t => {
  const source = eventBranchSource();
  const { parent, child, grandchild, independent } = source;
  const ui = await webUI(t, { model: source.model, url: 'https://planner.example.test/together/?page=todos&view=todo-events' });
  const toggle = eventToggle;
  const expanded = id => ui.element(toggle(id)).getAttribute('aria-expanded');
  const exposed = selector => {
    const node = ui.query(selector);
    return Boolean(node && !node.closest('[hidden],details:not([open])'));
  };
  const parentTask = source.model.todos.find(todo => todo.eventId === parent.id);
  const taskControl = `[data-action="todo-event-todo-rename"][data-id="${parentTask.id}"]`;
  assert.equal(ui.query('[data-action="todo-event-fold-children"]'), null);
  assert.equal(expanded(parent.id), 'false');
  assert.equal(exposed(toggle(child.id)), false);
  assert.equal(exposed(taskControl), false);
  await ui.click(toggle(parent.id));
  assert.equal(expanded(parent.id), 'true');
  assert.equal(expanded(child.id), 'false');
  const entries = eventEntries(ui, parent.id);
  assert.equal(ui.element(toggle(child.id)).closest('li').parentElement, entries);
  assert.equal(ui.element(taskControl).closest('li').parentElement, entries);
  assert.equal(exposed(toggle(grandchild.id)), false);

  await ui.click(toggle(child.id));
  await ui.click(toggle(independent.id));
  assert.equal(expanded(parent.id), 'true');
  assert.equal(expanded(child.id), 'true');
  assert.equal(expanded(independent.id), 'true');
  assert.equal(exposed(toggle(grandchild.id)), true);
  await ui.click(toggle(parent.id));
  assert.equal(expanded(parent.id), 'false');
  assert.equal(exposed(toggle(child.id)), false);
  assert.equal(exposed(taskControl), false);
  assert.equal(expanded(independent.id), 'true');

  await ui.click('[data-action="todo-event-week"][data-offset="-1"]');
  assert.equal(expanded(parent.id), 'false');
  assert.equal(exposed(toggle(grandchild.id)), false);
  assert.equal(expanded(independent.id), 'true');
  await ui.click(toggle(parent.id));
  assert.equal(expanded(child.id), 'true');
  assert.equal(exposed(toggle(grandchild.id)), true);
  assert.deepEqual(ui.commands(), []);
});

test('expanded event contents group completed, started and unstarted items by their relevant dates across weeks', async t => {
  const source = seed();
  const [parent] = source.run('A', 'todo.event.create', { title: '项目交付' }).todoEvents;
  const model = source.run('A', 'todo.event.create', { title: '交付检查', parentId: parent.id });
  const [, child] = model.todoEvents;
  child.createdAt = '2026-10-31T01:15:00.000Z';
  const completedAt = '2026-10-30T08:45:00.000Z';
  const startedAt = '2026-10-25T01:00:00.000Z';
  const createdAt = '2026-11-03T02:00:00.000Z';
  const task = (id, title, properties) => ({
    id, title, owner: 'A', eventId: parent.id, completed: false, createdAt, updatedAt: NOW, note: '', weight: 1, ...properties,
  });
  const unknown = task('unknown', '无日期的旧事项', { createdAt: undefined });
  const laterDone = task('later-done', '上周启动本周完成', {
    completed: true, startedAt: '2026-10-27T01:00:00.000Z', completedAt: '2026-11-04T07:00:00.000Z',
  });
  const laterActive = task('later-active', '最近开始的事项', {
    createdAt: '2026-11-01T01:00:00.000Z', startedAt: '2026-11-02T01:00:00.000Z',
  });
  const firstPending = task('first-pending-tie', '同刻录入乙', {});
  const unknownDone = task('unknown-done', '缺少完成时间的旧事项', {
    completed: true, startedAt: '2026-10-24T01:00:00.000Z',
  });
  const paused = task('paused', '已暂停的事项', {
    createdAt: '2026-10-24T01:00:00.000Z', startedAt, pausePeriods: [{ startAt: '2026-10-25T02:30:00.000Z' }],
  });
  const earlyDone = task('early-done', '上周完成的补录', { completed: true, completedAt });
  const nested = task('nested', '子事件内的工作', { eventId: child.id });
  const initialPending = task('initial-pending', '在子事件之前创建的待办', { createdAt: '2026-10-29T01:00:00.000Z' });
  const earlyActive = task('early-active', '同时开始的事项', {
    createdAt: '2026-10-23T01:00:00.000Z', startedAt, weight: 10,
  });
  const secondPending = task('second-pending-tie', '同刻录入甲', { weight: 10 });
  const sameDone = task('same-done', '同时完成的事项', { completed: true, completedAt });
  model.todos = [unknown, laterDone, laterActive, firstPending, unknownDone, paused, earlyDone, nested, initialPending, earlyActive, secondPending, sameDone];

  const ui = await webUI(t, { model, url: 'https://planner.example.test/together/?page=todos&view=todo-events' });
  await expandEvent(ui, parent.id);
  const entries = () => [...eventEntries(ui, parent.id).children];
  const entryIds = () => entries().map(entry =>
    entry.dataset.eventTodoId ?? entry.querySelector('.tw-todo-events-toggle')?.dataset.id);
  const order = [earlyDone, sameDone, laterDone, unknownDone, paused, earlyActive, laterActive, initialPending, child,
    firstPending, secondPending, unknown].map(item => item.id);
  assert.deepEqual(entryIds(), order);
  assert.deepEqual(entries().map(entry => {
    const stamp = entry.querySelector('time.tw-todo-event-entry-time');
    return stamp && [stamp.dateTime, stamp.textContent];
  }), [
    [completedAt, '2026-10-30 16:45 完成'],
    [completedAt, '2026-10-30 16:45 完成'],
    [laterDone.completedAt, '2026-11-04 15:00 完成'],
    null,
    [startedAt, '2026-10-25 09:00 开始'],
    [startedAt, '2026-10-25 09:00 开始'],
    [laterActive.startedAt, '2026-11-02 09:00 开始'],
    [initialPending.createdAt, '2026-10-29 09:00 创建'],
    [child.createdAt, '2026-10-31 09:15 创建'],
    [createdAt, '2026-11-03 10:00 创建'],
    [createdAt, '2026-11-03 10:00 创建'],
    null,
  ]);
  assert.equal(eventEntries(ui, parent.id).querySelector('.tw-todo-events-other-weeks'), null);

  await expandEvent(ui, child.id);
  assert.equal(eventEntries(ui, child.id).firstElementChild.dataset.eventTodoId, nested.id);
  assert.deepEqual(entryIds(), order);
  await ui.click('[data-action="todo-event-week"][data-offset="-1"]');
  assert.equal(ui.element('#tw-todo-event-week-date').value, '2026-10-26');
  const previousOrder = [earlyDone, sameDone, unknownDone, paused, earlyActive, laterDone, initialPending, child,
    laterActive, unknown].map(item => item.id);
  assert.deepEqual(entryIds(), previousOrder);
  assert.match(ui.element('[data-event-todo-id="later-done"]').textContent, /进行中.*2026-10-27 09:00 开始/s);
  assert.match(ui.element('[data-event-todo-id="later-active"]').textContent, /待开始.*2026-11-01 09:00 创建/s);
  assert.equal(eventEntries(ui, child.id).querySelector('[data-event-todo-id="nested"]'), null);
});

test('event details keep historical backfills and exclude newer linked meetings and unlinked intake', async t => {
  const source = seed();
  const model = source.run('A', 'todo.event.create', { title: '发布检查' });
  const [event] = model.todoEvents;
  const oldDate = '2026-11-01T12:00:00.000Z';
  const monday = '2026-11-01T16:00:00.000Z';
  const todo = (id, fields) => ({ id, title: id, owner: 'A', note: '', completed: false, completedAt: null,
    createdAt: monday, updatedAt: NOW, ...fields });
  const meeting = (id, fields) => ({ id, title: id, owner: 'A', description: '', createdAt: monday, updatedAt: NOW, ...fields });
  model.todos = [
    todo('new-linked', { eventId: event.id }),
    todo('new-unlinked', {}),
    todo('older-unlinked-backlog', { createdAt: oldDate }),
    todo('logged-later', { completed: true, completedAt: oldDate }),
  ];
  model.todoMeetings = [
    meeting('new-linked-meeting', { eventId: event.id }),
    meeting('new-unlinked-meeting', {}),
    meeting('logged-later-meeting', { eventId: event.id, completedAt: oldDate,
      meetingTime: { startAt: '2026-11-01T11:00:00.000Z', endAt: oldDate } }),
    meeting('across-boundary-meeting', { eventId: event.id, completedAt: '2026-11-01T17:00:00.000Z',
      meetingTime: { startAt: '2026-11-01T15:00:00.000Z', endAt: '2026-11-01T17:00:00.000Z' } }),
  ];
  const ui = await webUI(t, { model, url: 'https://planner.example.test/together/?page=todos&view=todo-events', browserNow: () => Date.parse(NOW) });
  await expandEvent(ui, event.id);
  await expandEvent(ui, '+ungrouped');
  assert.ok(eventEntries(ui, event.id).querySelector('[data-meeting-id="new-linked-meeting"]'));
  assert.ok(eventEntries(ui, '+ungrouped').querySelector('[data-meeting-id="new-unlinked-meeting"]'));
  assert.match(ui.element(eventToggle('+ungrouped')).textContent, /全部待办.*当前未完成/s);

  await ui.click('[data-action="todo-event-week"][data-offset="-1"]');
  for (const id of [event.id, '+ungrouped']) assert.doesNotMatch(eventEntries(ui, id).textContent, /new-(?:linked|unlinked)/);
  assert.match(eventEntries(ui, event.id).querySelector('[data-meeting-id="logged-later-meeting"]').textContent, /已完成.*2026-11-01 20:00 完成/s);
  assert.match(eventEntries(ui, event.id).querySelector('[data-meeting-id="across-boundary-meeting"]').textContent, /待完成.*2026-11-01 23:00 开始/s);
  assert.match(ui.element(eventToggle(event.id)).textContent, /所选周净耗时\s*2 小时.*待推进\s*0 件/s);
  assert.match(ui.element(eventToggle('+ungrouped')).textContent, /待办总数\s*2 件.*所选周完成\s*1 件.*待推进\s*1 件/s);
  assert.match(eventEntries(ui, '+ungrouped').querySelector('[data-event-todo-id="older-unlinked-backlog"]').textContent, /待开始/);
  assert.match(eventEntries(ui, '+ungrouped').querySelector('[data-event-todo-id="logged-later"]').textContent, /已完成/);
  assert.deepEqual(ui.commands(), []);
});

test('events ended in an earlier week can reopen from the ended list and leave active descendants visible', async t => {
  const { model, parent, child, grandchild } = eventBranchSource();
  const endingWeek = '2026-10-26';
  const previousSunday = '2026-11-01T15:50:00.000Z';
  Object.assign(model.todoEvents.find(event => event.id === child.id), {
    createdAt: '2026-10-29T04:00:00.000Z', endedAt: previousSunday,
  });
  const ui = await webUI(t, { model, url: 'https://planner.example.test/together/?page=todos&view=todo-events' });
  const closed = '.tw-todo-events-ended-list';
  const toggle = id => `.tw-todo-events-toggle[data-id="${id}"]`;
  const active = () => ui.element(toggle(grandchild.id));
  const parentBranch = () => ui.element(toggle(parent.id)).closest('li');

  assert.equal(ui.element(closed).open, false);
  assert.ok(ui.query(`${closed} ${toggle(child.id)}`));
  assert.equal(ui.element(toggle(child.id)).closest('article').querySelector('.tw-todo-events-metrics'), null);
  await expandEvent(ui, parent.id);
  assert.equal(active().closest(closed), null);
  assert.ok(parentBranch().contains(active()));

  await ui.click('[data-action="todo-event-week"][data-offset="-1"]');
  assert.equal(ui.element('#tw-todo-event-week-date').value, endingWeek);
  assert.equal(ui.query(`${closed} ${toggle(child.id)}`), null);
  assert.ok(ui.element(toggle(child.id)).closest('article').querySelector('.tw-todo-events-metrics'));
  await expandEvent(ui, child.id);
  assert.ok(ui.element(toggle(child.id)).closest('li').contains(active()));

  await ui.click('[data-action="todo-event-week-current"]');
  await expandEvent(ui, child.id);
  assert.equal(ui.element(closed).open, true);
  await ui.click(`${closed} [data-action="todo-event-status"][data-id="${child.id}"]`);
  assert.equal(ownEvents(ui).find(event => event.id === child.id).endedAt, undefined);
  assert.equal(ui.query(`${closed} ${toggle(child.id)}`), null);
  assert.ok(ui.element(toggle(child.id)).closest('li').contains(active()));
});

test('completed history keeps chosen date disclosures across week changes and remains read-only', async t => {
  const source = seed();
  source.run('A', 'todo.recordCompleted', { title: '昨天完成的事项', completedAt: '2026-11-04T15:59:59.000Z' });
  source.run('A', 'todo.recordCompleted', { title: '今天完成的事项', completedAt: '2026-11-04T16:00:00.000Z' });
  const [older, today] = source.model.todos;
  const ui = await webUI(t, {
    model: source.model, url: 'https://planner.example.test/together/?page=todos',
    browserNow: () => Date.parse(NOW),
  });
  const history = '.tw-todo-events-completed';
  const day = date => ui.element(`${history} details[data-completed-day="${date}"]`);
  const ids = root => [...root.querySelectorAll('article[data-todo-id]')].map(item => item.dataset.todoId);
  const latest = '2026-11-05', previous = '2026-11-04';

  assert.ok(ui.query(`.tw-todo-completed [data-todo-id="${today.id}"]`));
  assert.equal(ui.query(`.tw-todo-completed [data-todo-id="${older.id}"]`), null);
  await ui.click('[data-action="todo-events-show"]');
  assert.equal(ui.element(history).open, false);
  ui.element(`${history} > summary`).click();
  assert.equal(ui.element(history).open, true);
  assert.equal(day(latest).open, true);
  assert.equal(day(previous).open, false);
  day(latest).querySelector('summary').click();
  day(previous).querySelector('summary').click();
  assert.equal(day(latest).open, false);
  assert.equal(day(previous).open, true);
  await ui.click('[data-action="todo-event-week"][data-offset="-1"]');
  assert.equal(ui.element('#tw-todo-event-week-date').value, '2026-10-26');
  assert.equal(ui.element(history).open, true);
  assert.equal(day(latest).open, false);
  assert.equal(day(previous).open, true);
  assert.deepEqual(ids(day(latest)), [today.id]);
  assert.deepEqual(ids(day(previous)), [older.id]);
  assert.equal(ui.element(history).querySelector('article button,article summary'), null);
  day(previous).querySelector('summary').click();
  await ui.click('[data-action="todo-event-week-current"]');
  assert.equal(day(latest).open, false);
  assert.equal(day(previous).open, false);
  assert.deepEqual(ui.commands(), []);
  await ui.click('[data-action="todo-event-back"]');
  assert.ok(ui.query(`.tw-todo-completed [data-todo-id="${today.id}"] [data-action="todo-edit"]`));
  assert.equal(ui.query(`.tw-todo-completed [data-todo-id="${older.id}"]`), null);
});

test('event management creates a child directly and changes its parent from a collapsed card', async t => {
  const source = seed();
  source.run('A', 'todo.create', { title: '第一组现有任务', eventTitle: '第一组' });
  source.run('A', 'todo.create', { title: '第二组现有任务', eventTitle: '第二组' });
  source.run('A', 'todo.create', { title: '第三组现有任务', eventTitle: '第三组' });
  source.run('B', 'todo.create', { title: '私有任务', eventTitle: '另一位成员的事件' });
  const [first, second, third, partner] = source.model.todoEvents;
  source.run('A', 'todo.event.rename', { eventId: first.id, title: first.title, tag: 'life' });
  const ui = await webUI(t, {
    model: source.model, url: 'https://planner.example.test/together/?page=todos&view=todo-events',
  });
  const toggle = id => `.tw-todo-events-toggle[data-id="${id}"]`;
  const addForm = '#tw-todo-event-create-form';
  const parentForm = '#tw-todo-event-parent-form';

  await ui.click('.tw-todo-events > header [data-action="todo-event-add"]');
  const choices = [...ui.element(`${addForm} [name="parentId"]`).options].map(choice => choice.value);
  assert.ok(choices.includes(first.id) && choices.includes(second.id));
  assert.ok(!choices.includes(partner.id));
  fill(ui, addForm, { title: '直接新建的事件', tag: 'sport' });
  ui.value(`${addForm} [name="parentId"]`, first.id);
  assert.equal(ui.element(`${addForm} [name="tag"]`).disabled, true);
  assert.equal(ui.element(`${addForm} [data-todo-inherited-event-tag]`).textContent, '沿用上级标签 · 生活');
  await submit(ui, addForm);
  const child = ownEvents(ui).find(event => event.title === '直接新建的事件');
  assert.equal(child.parentId, first.id);
  assert.equal(child.tag, undefined);
  assert.ok(ui.element(toggle(first.id)).closest('li').contains(ui.element(toggle(child.id))));
  assert.equal(ui.element(`${toggle(child.id)} [data-todo-event-tag]`).textContent, '生活');
  assert.ok(!ownTodos(ui).some(todo => todo.eventId === child.id), 'direct creation does not need a task');

  if (ui.element(toggle(child.id)).getAttribute('aria-expanded') === 'true') await ui.click(toggle(child.id));
  assert.equal(ui.element(toggle(child.id)).getAttribute('aria-expanded'), 'false');
  await ui.click(`[data-action="todo-event-parent"][data-id="${child.id}"]`);
  const parentSelect = ui.element(`${parentForm} [name="parentId"]`);
  assert.equal(parentSelect.value, first.id);
  const search = ui.element(`${parentForm} [data-todo-event-parent-search]`);
  search.value = '第二组';
  search.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
  const filtered = [...parentSelect.options].map(option => option.value);
  assert.ok(filtered.includes(second.id));
  assert.ok(!filtered.includes(third.id));
  assert.equal(parentSelect.value, first.id, 'filtering preserves the current choice');
  assert.match(ui.element(`${parentForm} [data-todo-event-parent-results]`).textContent, /找到 1 个事件/);
  ui.value(`${parentForm} [name="parentId"]`, second.id);
  await submit(ui, parentForm);
  assert.equal(ownEvents(ui).find(event => event.id === child.id).parentId, second.id);
  assert.ok(ui.element(toggle(second.id)).closest('li').contains(ui.element(toggle(child.id))));
  assert.equal(ui.query(`${toggle(child.id)} [data-todo-event-tag]`), null);
  assert.deepEqual(ui.commands().map(command => [command.type, command.payload]), [
    ['todo.event.create', { title: '直接新建的事件', parentId: first.id }],
    ['todo.event.setParent', { eventId: child.id, parentId: second.id }],
  ]);
});

test('event management saves root tags and immediately recategorizes child records in the weekly report', async t => {
  const source = seed();
  source.run('A', 'todo.event.create', { title: '摄影练习' });
  const [parent] = source.model.todoEvents;
  source.run('A', 'todo.event.create', { title: '夜景', parentId: parent.id });
  const [, child] = source.model.todoEvents;
  source.run('A', 'todo.recordCompleted', { title: '对比三组曝光参数', eventId: child.id, completedAt: new Date(NOW).toISOString() });
  const ui = await webUI(t, { model: source.model, url: 'https://planner.example.test/together/?page=todos&view=todo-events',
    interceptRpc: loseFirstReceipt('todo.event.rename') });
  const createForm = '#tw-todo-event-create-form';
  const editForm = '#tw-todo-event-name-form';
  const tagField = `${editForm} [name="tag"]`;
  const marker = id => `${eventToggle(id)} [data-todo-event-tag]`;
  const editEvent = id => `[data-action="todo-event-rename"][data-id="${id}"]`;

  await ui.click('[data-action="todo-event-add"]');
  fill(ui, createForm, { title: '跑步计划', tag: 'sport' });
  await submit(ui, createForm);
  const sport = ownEvents(ui).find(event => event.title === '跑步计划');
  assert.equal(sport.tag, 'sport');
  assert.equal(ui.element(marker(sport.id)).textContent, '运动');

  await expandEvent(ui, parent.id);
  await ui.click(editEvent(parent.id));
  assert.equal(ui.element(tagField).value, '');
  ui.value(tagField, 'life');
  await submit(ui, editForm);
  assert.equal(ui.element('#tw-retry-save').hidden, false);
  ui.value(tagField, 'learning');
  await ui.click('#tw-editor [data-action="retry-save"]');
  assert.equal(ui.element(tagField).value, 'learning');
  await submit(ui, editForm);
  assert.equal(ownEvents(ui).find(event => event.id === parent.id).tag, 'learning');
  assert.equal(ui.element(marker(parent.id)).textContent, '学习');
  assert.equal(ui.element(marker(child.id)).textContent, '学习');

  await expandEvent(ui, child.id);
  await ui.click(editEvent(child.id));
  assert.equal(ui.query(tagField), null);
  assert.match(ui.element(editForm).textContent, /沿用上级标签 · 学习/);
  await ui.click(`${editForm} [data-action="close"]`);
  await ui.click(editEvent(parent.id));
  ui.value(tagField, '');
  await submit(ui, editForm);
  assert.equal(ownEvents(ui).find(event => event.id === parent.id).tag, undefined);
  assert.equal(ui.query(marker(child.id)), null);

  await ui.click(editEvent(parent.id));
  ui.value(tagField, 'organizing');
  await submit(ui, editForm);
  await ui.click('[data-page="weekly-report"]');
  assert.match(ui.element('[data-weekly-section="organizing"]').textContent, /摄影练习 \/ 夜景.*对比三组曝光参数/s);
  assert.doesNotMatch(ui.element('[data-weekly-section="work"]').textContent, /对比三组曝光参数/);
});

test('event creation retry focuses the saved event by command ID after its original title is reused', async t => {
  const ui = await webUI(t, {
    url: 'https://planner.example.test/together/?page=todos&view=todo-events',
    interceptRpc: loseFirstReceipt('todo.event.create'),
  });
  const form = '#tw-todo-event-create-form';
  const toggle = id => `.tw-todo-events-toggle[data-id="${id}"]`;
  await ui.click('[data-action="todo-event-add"]');
  fill(ui, form, { title: '原有事件名称' });
  await submit(ui, form);
  assert.equal(ui.element('#tw-editor').hidden, false);
  const [create] = ui.commands();
  const [original] = ownEvents(ui);
  assert.equal(original.id, `todo-event:${create.id}`);
  await ui.remoteCommand('todo.event.rename', { eventId: original.id, title: '已由另一窗口改名' });
  await ui.remoteCommand('todo.event.create', { title: original.title });
  const replacement = ownEvents(ui).find(event => event.title === original.title);
  assert.notEqual(replacement.id, original.id);

  await ui.click('#tw-editor [data-action="retry-save"]');
  assert.equal(ui.element('#tw-editor').hidden, true);
  assert.equal(ui.element('#tw-retry-save').hidden, true);
  assert.equal(ui.commands().length, 2);
  assert.equal(ui.commands()[1].id, create.id);
  assert.equal(ownEvents(ui).length, 2);
  const renamed = ui.element(toggle(original.id));
  assert.equal(renamed.getAttribute('aria-expanded'), 'true');
  assert.equal(ui.element(toggle(replacement.id)).getAttribute('aria-expanded'), 'false');
  assert.equal(ui.window.document.activeElement, renamed);
});

test('event task renaming preserves task fields, retry drafts, and access to prior weeks', async t => {
  const source = eventHierarchySource();
  const ui = await webUI(t, { model: source.model, url: 'https://planner.example.test/together/?page=todos&view=todo-events',
    interceptRpc: loseFirstReceipt('todo.rename') });
  const form = '#tw-todo-event-rename-form';
  const rename = id => `[data-action="todo-event-todo-rename"][data-id="${id}"]`;
  await ui.click(`.tw-todo-events-toggle[data-id="${source.childId}"]`);
  const original = ownTodos(ui).find(todo => todo.id === source.runningId);
  await ui.click(rename(source.runningId));
  fill(ui, form, { title: '更新测试清单' });
  await submit(ui, form);
  assert.equal(ui.element('#tw-retry-save').hidden, false);
  fill(ui, form, { title: '更新完整测试清单' });
  await ui.click('#tw-editor [data-action="retry-save"]');
  assert.equal(ui.element(`${form} [name="title"]`).value, '更新完整测试清单');
  await submit(ui, form);
  assert.deepEqual(ownTodos(ui).find(todo => todo.id === source.runningId), { ...original, title: '更新完整测试清单' });
  assert.deepEqual(ui.model().todoSlots, source.model.todoSlots);
  assert.equal(ui.commands()[0].id, ui.commands()[1].id);

  const historicalEdit = rename(source.historicalId);
  const historicalRow = ui.element(historicalEdit).closest('li');
  assert.equal(historicalRow.parentElement, eventEntries(ui, source.childId));
  assert.equal(historicalRow.closest('details,[hidden]'), null);
  await ui.click(historicalEdit);
  fill(ui, form, { title: '上周检查已完成' });
  await submit(ui, form);
  assert.equal(ui.window.document.activeElement, ui.element(historicalEdit));
  assert.equal(ownTodos(ui).find(todo => todo.id === source.historicalId).title, '上周检查已完成');
});

test('renaming an event updates its existing hierarchy and recovers an interrupted save', async t => {
  const source = eventHierarchySource();
  const ui = await webUI(t, { model: source.model, url: 'https://planner.example.test/together/?page=todos&view=todo-events',
    interceptRpc: loseFirstReceipt('todo.event.rename') });
  const form = '#tw-todo-event-name-form';
  const toggle = `.tw-todo-events-toggle[data-id="${source.childId}"]`;
  const rename = `[data-action="todo-event-rename"][data-id="${source.childId}"]`;
  await ui.click(toggle);
  await ui.click(rename);
  assert.equal(ui.element(`${form} [name="title"]`).value, '发布验证');
  fill(ui, form, { title: '调整发布验证' });
  await submit(ui, form);
  assert.equal(ui.element('#tw-retry-save').hidden, false);
  fill(ui, form, { title: '完整发布验证' });
  await ui.click('#tw-editor [data-action="retry-save"]');
  assert.equal(ui.element(`${form} [name="title"]`).value, '完整发布验证');
  await submit(ui, form);
  assert.deepEqual(ownEvents(ui), source.model.todoEvents.map(event =>
    event.id === source.childId ? { ...event, title: '完整发布验证' } : event));
  assert.deepEqual(ui.model().todos, source.model.todos);
  assert.match(ui.element(toggle).textContent, /完整发布验证[\s\S]*统计含子事件/);
  assert.equal(ui.window.document.activeElement, ui.element(rename));

  await ui.click(rename);
  fill(ui, form, { title: '项目总览' });
  await submit(ui, form);
  assert.match(ui.element('#tw-editor-notice').textContent, /同名/);
  await ui.click(`${form} [data-action="close"]`);
  await ui.click('[data-action="todo-event-back"]');
  await ui.click('.tw-todos-heading-actions [data-action="todo-add"]');
  assert.match(ui.element('#tw-todo-form [name="eventId"]').textContent, /完整发布验证 \/ 回归检查/);
});

test('editing a task from event management moves it or clears its group while retaining time and status', async t => {
  const source = eventHierarchySource();
  const ui = await webUI(t, { model: source.model, url: 'https://planner.example.test/together/?page=todos&view=todo-events',
    interceptRpc: loseFirstReceipt('todo.rename') });
  const form = '#tw-todo-event-rename-form';
  const select = `${form} [name="eventId"]`;
  const toggle = id => `.tw-todo-events-toggle[data-id="${id}"]`;
  const edit = id => `[data-action="todo-event-todo-rename"][data-id="${id}"]`;
  const original = ownTodos(ui).find(todo => todo.id === source.runningId);
  await ui.click(toggle(source.childId));
  await ui.click(edit(source.runningId));
  assert.equal(ui.element(select).value, source.childId);
  ui.value(select, source.parentId);
  await submit(ui, form);
  assert.equal(ui.element('#tw-retry-save').hidden, false);
  fill(ui, form, { title: '归到项目总览的测试清单' });
  await ui.click('#tw-editor [data-action="retry-save"]');
  assert.equal(ui.element(select).value, source.parentId);
  await submit(ui, form);
  assert.deepEqual(ownTodos(ui).find(todo => todo.id === source.runningId),
    { ...original, title: '归到项目总览的测试清单', eventId: source.parentId });
  assert.deepEqual(ui.model().todoSlots, source.model.todoSlots);
  assert.equal(eventEntries(ui, source.childId).querySelector(edit(source.runningId)), null);
  assert.equal(ui.commands()[0].id, ui.commands()[1].id);
  await expandEvent(ui, source.parentId);
  assert.ok(eventEntries(ui, source.parentId).querySelector(edit(source.runningId)));

  const historical = ownTodos(ui).find(todo => todo.id === source.historicalId);
  await expandEvent(ui, source.childId);
  await ui.click(edit(source.historicalId));
  ui.value(select, '');
  await submit(ui, form);
  const { eventId, ...unlinked } = historical;
  assert.deepEqual(ownTodos(ui).find(todo => todo.id === source.historicalId), unlinked);
  assert.equal(eventEntries(ui, source.childId).querySelector(edit(source.historicalId)), null);
  const ungrouped = ui.element('.tw-todo-events-ungrouped [data-action="todo-event-open"]');
  if (ungrouped.getAttribute('aria-expanded') === 'false') await ui.click(ungrouped);
  await ui.click(edit(source.historicalId));
  assert.equal(ui.element(select).value, '');
  const createOption = ui.element(`${select} [data-todo-new-event]`);
  ui.value(select, createOption.value);
  ui.element(select).dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  fill(ui, form, { eventTitle: '历史记录整理' });
  await submit(ui, form);
  const newEvent = ownEvents(ui).find(event => event.title === '历史记录整理');
  assert.ok(newEvent);
  assert.deepEqual(ownTodos(ui).find(todo => todo.id === source.historicalId), { ...unlinked, eventId: newEvent.id });
});

test('finishing a selected task commits completion before offering the inherited event, and skipping keeps it completed', async t => {
  for (const route of ['page=todos', 'view=todo-widget']) {
    const source = flowSource(), ui = await webUI(t, { model: source.model, url: `https://planner.example.test/together/?${route}` });
    await finishSelected(ui);
    const completed = ownTodos(ui).find(todo => todo.id === source.taskId);
    assert.equal(completed.completed, true);
    assert.equal(completed.completedAt, new Date(NOW).toISOString());
    assert.equal(ui.model().todoSlots.A[2], null);
    assert.equal(ui.element(`${nextForm} [name="eventId"]`).value, source.eventId);
    assert.doesNotMatch(ui.element(nextForm).textContent, /对方的私有事件/);
    assert.equal(ui.element('#tw-editor').hidden, false);
    await ui.click(`${nextForm} [data-action="close"]`);
    assert.equal(ui.element('#tw-editor').hidden, true);
    if (route === 'view=todo-widget') {
      await ui.click('[data-action="todo-next-reopen"]');
      assert.equal(ui.element(`${nextForm} [name="eventId"]`).value, source.eventId);
      await ui.click(`${nextForm} [data-action="close"]`);
    }
    assert.equal(ownTodos(ui).find(todo => todo.id === source.taskId).completed, true);
    assert.equal(ownTodos(ui).length, 1);
    assert.deepEqual(ui.commands().map(command => command.type), ['todo.setCompleted']);
    const reopened = await webUI(t, { model: ui.model(), url: 'https://planner.example.test/together/?page=todos' });
    assert.equal(ownTodos(reopened)[0].completed, true);
    assert.equal(reopened.model().todoSlots.A[2], null);
  }
});

test('creating a next step inherits the event, fills the original free slot and waits for an explicit start', async t => {
  for (const route of ['page=todos', 'view=todo-widget']) {
    const source = flowSource(), ui = await webUI(t, { model: source.model, url: `https://planner.example.test/together/?${route}` });
    await finishSelected(ui);
    fill(ui, nextForm, { title: '  整理演示图片  ' });
    await submit(ui, nextForm);
    const next = ownTodos(ui).find(todo => todo.id !== source.taskId);
    assert.ok(next);
    assert.equal(next.title, '整理演示图片');
    assert.equal(next.eventId, source.eventId);
    assert.equal(next.followUpOf, source.taskId);
    assert.equal(next.completed, false);
    assert.equal(next.startedAt, undefined);
    assert.equal(ui.model().todoSlots.A[2].todoId, next.id);
    assert.equal(ownTodos(ui).find(todo => todo.id === source.taskId).completed, true);
    assert.equal(ownEvents(ui).length, 1, 'inheriting a group does not create another event');
    assert.equal(ui.element('#tw-editor').hidden, true);
    assert.equal(ui.query('[data-action="todo-next-reopen"]'), null);
    assert.deepEqual(ui.commands().map(command => command.type), ['todo.setCompleted', 'todo.create']);
    assert.equal(ui.commands()[1].payload.followUpOf, source.taskId);
    if (route === 'page=todos') {
      const report = ui.element('#tw-todo-report-text').value;
      assert.match(report, /团队分享[^\n]*\n- 已完成｜完成分享提纲\n- 下一步｜整理演示图片/);
      assert.doesNotMatch(ui.element('#tw-todo-report-details').value, /整理演示图片/);
    }
    assert.ok(ui.query('.tw-todo-draw-controls [data-action="todo-start"]'));
  }
});

test('a next step never replaces a task assigned to its former slot by another window', async t => {
  const source = flowSource(), ui = await webUI(t, { model: source.model, url: 'https://planner.example.test/together/?page=todos' });
  await finishSelected(ui);
  fill(ui, nextForm, { title: '稍后继续写讲稿' });
  const remote = await ui.remoteCommand('todo.create', { title: '另一窗口已放入的任务', slot: 2 });
  const occupied = remote.data.model.todos.find(todo => todo.title === '另一窗口已放入的任务');
  ui.window.document.dispatchEvent(new ui.window.Event('visibilitychange'));
  await ui.settle(() => ui.query('[data-action="todo-slot"][data-slot="2"]')?.dataset.todoId === occupied.id);
  assert.equal(ui.element(`${nextForm} [name="title"]`).value, '稍后继续写讲稿');
  await submit(ui, nextForm);
  const next = ownTodos(ui).find(todo => todo.title === '稍后继续写讲稿');
  assert.ok(next);
  assert.equal(next.eventId, source.eventId);
  assert.equal(next.startedAt, undefined);
  assert.equal(ui.model().todoSlots.A[2].todoId, occupied.id);
  assert.ok(ui.model().todoSlots.A.every(ref => ref?.todoId !== next.id));
  assert.equal(ownTodos(ui).find(todo => todo.id === source.taskId).completed, true);
});

test('recovering a lost completion receipt opens the next step without repeating or undoing completion', async t => {
  const source = flowSource(), ui = await webUI(t, { model: source.model, url: 'https://planner.example.test/together/?view=todo-widget', interceptRpc: loseFirstReceipt('todo.setCompleted') });
  await finishSelected(ui);
  assert.equal(ownTodos(ui).find(todo => todo.id === source.taskId).completed, true);
  assert.equal(ui.query(nextForm), null, 'the follow-up waits until the original save is confirmed');
  assert.equal(ui.element('#tw-retry-save').hidden, false);
  await ui.click('#tw-retry-save');
  assert.equal(ui.element(`${nextForm} [name="eventId"]`).value, source.eventId);
  const completions = ui.commands().filter(command => command.type === 'todo.setCompleted');
  assert.equal(completions.length, 2);
  assert.equal(completions[0].id, completions[1].id);
  await ui.click(`${nextForm} [data-action="close"]`);
  assert.equal(ownTodos(ui).find(todo => todo.id === source.taskId).completed, true);
  assert.equal(ownTodos(ui).length, 1);
});

test('invalid next-step event input leaves the completed task intact and creates no partial event or task', async t => {
  const source = flowSource(), ui = await webUI(t, { model: source.model, url: 'https://planner.example.test/together/?page=todos' });
  await finishSelected(ui);
  ui.value(`${nextForm} [name="eventId"]`, '+new');
  fill(ui, nextForm, { title: '下一项', eventTitle: '   ' });
  await submit(ui, nextForm);
  assert.equal(ownTodos(ui).find(todo => todo.id === source.taskId).completed, true);
  assert.equal(ownTodos(ui).length, 1);
  assert.equal(ownEvents(ui).length, 1);
  assert.equal(ui.element('#tw-editor').hidden, false);
  assert.equal(ui.element(`${nextForm} [name="title"]`).value, '下一项');
  assert.match(ui.element('#tw-form-error').textContent, /事件名称/);
  assert.deepEqual(ui.commands().map(command => command.type), ['todo.setCompleted']);
});

test('the regular Todo form creates an event inline, reuses an existing event and explicitly clears an association', async t => {
  const source = seed();
  source.run('B', 'todo.create', { title: '对方任务', eventTitle: '对方私有事件' });
  const ui = await webUI(t, { model: source.model, url: 'https://planner.example.test/together/?page=todos' });
  await ui.click('[data-action="todo-add"]');
  assert.doesNotMatch(ui.element('#tw-todo-form [name="eventId"]').textContent, /对方私有事件/);
  ui.value('#tw-todo-form [name="eventId"]', '+new');
  assert.equal(ui.element('#tw-todo-form [name="eventTitle"]').disabled, false);
  fill(ui, '#tw-todo-form', { title: '先准备提纲', eventTitle: '  一场分享  ', weight: 9 });
  await submit(ui, '#tw-todo-form');
  const event = ownEvents(ui)[0], first = ownTodos(ui)[0];
  assert.equal(event.title, '一场分享');
  assert.equal(first.eventId, event.id);
  await ui.click('[data-action="todo-add"]');
  ui.value('#tw-todo-form [name="eventId"]', event.id);
  assert.equal(ui.element('#tw-todo-form [name="eventTitle"]').disabled, true);
  fill(ui, '#tw-todo-form', { title: '收集资料', weight: 3 });
  await submit(ui, '#tw-todo-form');
  const second = ownTodos(ui).find(todo => todo.id !== first.id);
  assert.equal(second.eventId, event.id);
  assert.equal(ownEvents(ui).length, 1);
  await ui.click(`[data-action="todo-edit"][data-id="${second.id}"]`);
  assert.equal(ui.element('#tw-todo-form [name="eventId"]').value, event.id);
  ui.value('#tw-todo-form [name="eventId"]', '');
  await submit(ui, '#tw-todo-form');
  const cleared = ownTodos(ui).find(todo => todo.id === second.id);
  assert.equal(Object.hasOwn(cleared, 'eventId'), false);
  assert.equal(cleared.weight, 3);
  assert.equal(ownTodos(ui).find(todo => todo.id === first.id).eventId, event.id);
  assert.equal(ownEvents(ui).length, 1, 'clearing an association does not remove the event');
});

test('quick creation and historical completed entries can both associate with an event', async t => {
  const ui = await webUI(t, { url: 'https://planner.example.test/together/?page=todos' });
  await ui.click('[data-action="todo-slot"][data-slot="1"]');
  await ui.click('[data-action="todo-pick"]');
  ui.value('#tw-todo-quick-create-form [name="eventId"]', '+new');
  fill(ui, '#tw-todo-quick-create-form', { title: '快捷归组的待办', eventTitle: '发布检查' });
  await submit(ui, '#tw-todo-quick-create-form');
  const event = ownEvents(ui)[0], quick = ownTodos(ui)[0];
  assert.equal(quick.eventId, event.id);
  assert.equal(quick.startedAt, undefined);
  assert.equal(ui.model().todoSlots.A[1].todoId, quick.id);
  await ui.click('[data-action="todo-record-completed"]');
  ui.value('#tw-todo-record-completed-form [name="eventId"]', event.id);
  fill(ui, '#tw-todo-record-completed-form', { title: '已完成的预先检查', endDate: '2026-11-05', endTime: '11:00' });
  await submit(ui, '#tw-todo-record-completed-form');
  const completed = ownTodos(ui).find(todo => todo.title === '已完成的预先检查');
  assert.ok(completed);
  assert.equal(completed.completed, true);
  assert.equal(completed.eventId, event.id);
  assert.equal(completed.startedAt, undefined);
  assert.equal(ownEvents(ui).length, 1);
  assert.equal(ui.model().todoSlots.A[1].todoId, quick.id);
});

test('timeline date navigation updates completed tasks, the copied report and the historical backfill date', async t => {
  const source = seed();
  for (const [title, completedAt] of [
    ['今天的任务', '2026-11-05T02:00:00.000Z'],
    ['昨天的任务', '2026-11-04T01:00:00.000Z'],
    ['更早的任务', '2026-11-01T02:00:00.000Z'],
  ]) {
    source.run('A', 'todo.recordCompleted', { title, completedAt });
  }
  const ui = await webUI(t, { model: source.model, url: 'https://planner.example.test/together/?page=todos' });
  const date = '#tw-todo-report-date';
  const report = '#tw-todo-report-text';
  const backfill = '#tw-todo-record-completed-form';
  const previous = '[data-action="todo-report-day"][data-offset="-1"]';
  const next = '[data-action="todo-report-day"][data-offset="1"]';
  const completed = () => [...ui.element('.tw-todo-completed').querySelectorAll('article h4')].map(title => title.textContent);
  const doneHeading = () => ui.element('#tw-todo-completed-heading').textContent;
  const copied = [];
  Object.defineProperty(ui.window.navigator, 'clipboard', { value: { async writeText(text) { copied.push(text); } } });

  assert.equal(ui.element(date).value, '2026-11-05');
  assert.match(ui.element(report).value, /今天的任务/);
  assert.match(doneHeading(), /^今日已完成/);
  assert.deepEqual(completed(), ['今天的任务']);
  await ui.click(previous);
  assert.equal(ui.element(date).value, '2026-11-04');
  assert.match(doneHeading(), /^2026-11-04 已完成/);
  assert.deepEqual(completed(), ['昨天的任务']);
  await ui.click('[data-action="todo-report-generate"]');
  await ui.click('[data-action="todo-report-copy"]');
  assert.deepEqual(copied, [ui.element(report).value]);
  assert.match(copied[0], /^2026-11-04 工作日报/);
  assert.match(copied[0], /昨天的任务/);
  assert.doesNotMatch(copied[0], /今天的任务|更早的任务/);
  await ui.click('#tw-editor [data-action="close"]');
  await ui.click(next);
  assert.equal(ui.element(date).value, '2026-11-05');
  assert.match(doneHeading(), /^今日已完成/);
  assert.deepEqual(completed(), ['今天的任务']);

  ui.value(date, '2026-11-01');
  assert.equal(ui.element(date).value, '2026-11-01');
  assert.match(ui.element(report).value, /更早的任务/);
  assert.deepEqual(completed(), ['更早的任务']);
  ui.value(date, '2026-11-06');
  assert.equal(ui.element(date).value, '2026-11-01');
  await ui.click('[data-action="todo-record-completed"]');
  for (const field of ['startDate', 'endDate']) {
    const input = ui.element(backfill).elements.namedItem(field);
    assert.equal(input.value, '2026-11-01');
    assert.equal(input.max, '2026-11-05');
  }
  assert.deepEqual(ui.commands(), []);

  fill(ui, backfill, { title: '补录更早的任务', endTime: '11:00' });
  await submit(ui, backfill);
  assert.equal(ui.element(date).value, '2026-11-01');
  assert.match(ui.element(report).value, /补录更早的任务/);
  assert.deepEqual(completed(), ['补录更早的任务', '更早的任务']);
  const [command] = ui.commands();
  assert.equal(ui.commands().length, 1);
  assert.equal(command.type, 'todo.recordCompleted');
  assert.equal(command.payload.completedAt, '2026-11-01T03:00:00.000Z');
  await ui.click('[data-action="todo-report-today"]');
  assert.equal(ui.element(date).value, '2026-11-05');
  assert.doesNotMatch(ui.element(report).value, /补录更早的任务/);
  assert.equal(ui.commands().length, 1);
});

test('historical swimlane drags stay editable until one save merges touching breaks and deducts them once', async t => {
  const source = seed();
  for (const [title, startedAt, completedAt] of [
    ['整理发布材料', '2026-11-04T03:00:00.000Z', '2026-11-04T05:00:00.000Z'],
    ['核对发布内容', '2026-11-04T03:30:00.000Z', '2026-11-04T06:00:00.000Z'],
  ]) source.run('A', 'todo.recordCompleted', { title, startedAt, completedAt, eventTitle: '发布准备' });
  const ui = await webUI(t, { model: source.model, url: 'https://planner.example.test/together/?page=todos' });
  const toggle = '[data-action="todo-break-toggle"]';
  const save = '[data-action="todo-break-save"]';
  const field = (index, edge) => `[data-index="${index}"][data-break-field="${edge}"]`;
  const reportText = () => ui.element('#tw-todo-report-text').value;
  const summary = () => ui.element('.tw-todo-time-summary').textContent;
  ui.value('#tw-todo-report-date', '2026-11-04');
  assert.match(summary(), /发布准备3 小时/);
  await ui.click(toggle);
  assert.equal(ui.query(toggle), null);
  assert.equal(ui.element(save).disabled, true);
  function drag(from, to, preview) {
    const grid = ui.element('.tw-todo-lanes-grid.is-break-selecting');
    const track = grid.querySelector('.tw-todo-lane-track');
    const layer = grid.querySelector('.tw-todo-break-layer');
    const draft = grid.querySelector('.tw-todo-break-draft');
    const rangeStart = Number(grid.dataset.rangeStart);
    const height = Number(grid.dataset.rangeEnd) - rangeStart;
    const top = 120;
    layer.getBoundingClientRect = () => ({ top, bottom: top + height, height });
    const point = minute => ({ x: 160, y: top + minute - rangeStart });
    ui.pointer(track, 'pointerdown', point(from));
    ui.pointer(grid, 'pointermove', point(to));
    assert.equal(draft.hidden, false);
    assert.equal(draft.textContent, preview);
    assert.deepEqual(ui.commands(), [], 'the preview does not write during the drag');
    ui.pointer(grid, 'pointerup', point(to));
  }

  drag(11 * 60 + 45, 11 * 60 + 25, '11:25 – 11:45');
  drag(12 * 60 + 10, 12 * 60 + 30, '12:10 – 12:30');
  assert.equal(ui.element(field(0, 'start')).value, '11:25');
  assert.equal(ui.element(field(0, 'end')).value, '11:45');
  assert.equal(ui.element(field(1, 'start')).value, '12:10');
  assert.equal(ui.element(field(1, 'end')).value, '12:30');
  ui.value(field(0, 'start'), '11:20');
  ui.value(field(0, 'end'), '11:00');
  assert.equal(ui.element(save).disabled, true);
  ui.value(field(0, 'end'), '12:10');
  assert.equal(ui.element(save).disabled, false);
  assert.deepEqual(ui.commands(), [], 'dropping and adjusting the selections still keeps them unsaved');
  assert.equal((ui.model().todoBreaks || []).length, 0);
  assert.match(summary(), /发布准备3 小时/);

  await ui.click(save);
  const [add] = ui.commands();
  assert.equal(ui.commands().length, 1);
  assert.equal(add.type, 'todo.break.setDay');
  assert.deepEqual(add.payload, {
    date: '2026-11-04', expectedIds: [], ranges: [
      { start: '11:20', end: '12:10' }, { start: '12:10', end: '12:30' },
    ],
  });
  const [saved] = ui.model().todoBreaks;
  assert.equal(ui.model().todoBreaks.length, 1);
  assert.equal(saved.owner, 'A');
  assert.equal(saved.start, '11:20');
  assert.equal(saved.end, '12:30');
  assert.equal(ui.query('.tw-todo-lane-break'), null, 'saved rest is a cut, not a shaded column');
  assert.equal(ui.element('.tw-todo-break-cut').textContent.trim(), '休息 11:20–12:30');
  assert.match(ui.element('.tw-todo-break-list').textContent, /11:20–12:30/);
  assert.equal(ui.element(toggle).getAttribute('aria-pressed'), 'false');
  assert.match(summary(), /发布准备1 小时 50 分钟/);
  assert.match(reportText(), /全天记录耗时 · 1 小时 50 分钟/);
  assert.match(ui.element('#tw-todo-report-details').value,/休息时段\n- 11:20–12:30/);

  await ui.click(toggle);
  await ui.click('[data-action="todo-break-remove"][data-index="0"]');
  assert.equal(ui.commands().length, 1, 'removing a saved break is staged until the next save');
  await ui.click(save);
  const [, undo] = ui.commands();
  assert.equal(undo.type, 'todo.break.setDay');
  assert.deepEqual(undo.payload, { date: '2026-11-04', expectedIds: [saved.id], ranges: [] });
  assert.deepEqual(ui.model().todoBreaks, []);
  assert.equal(ui.query('.tw-todo-break-cut'), null);
  assert.match(reportText(), /全天记录耗时 · 3 小时/);
});

test('a tab can record a break until midnight on an empty date and confirm a lost save receipt without duplication', async t => {
  const ui = await webUI(t, { url: 'https://planner.example.test/together/?page=todos', interceptRpc: loseFirstReceipt('todo.break.setDay') });
  const day = '#tw-todo-report-date';
  const toggle = '[data-action="todo-break-toggle"]';
  const form = '#tw-todo-break-form';
  ui.value(day, '2026-11-04');
  await ui.click(toggle);
  assert.ok(ui.query('.tw-todo-lanes-grid.is-break-selecting'));
  await ui.click('[data-action="todo-break-form"]');
  fill(ui, form, { start: '23:40' });
  await ui.click(`${form} [name="midnight"]`);
  assert.equal(ui.element(`${form} [name="end"]`).disabled, true);
  await submit(ui, form);
  assert.deepEqual(ui.commands(), []);
  assert.equal(ui.element('[data-break-field="end"][data-index="0"]').value, '24:00');
  await ui.click('[data-action="todo-break-save"]');
  assert.equal(ui.element('#tw-retry-save').hidden, false);
  assert.equal(ui.model().todoBreaks.length, 1);
  await ui.click('#tw-retry-save');

  const requests = ui.commands();
  assert.equal(requests.length, 2);
  assert.equal(requests[0].id, requests[1].id);
  assert.deepEqual(requests[1].payload, {
    date: '2026-11-04', expectedIds: [], ranges: [{ start: '23:40', end: '24:00' }],
  });
  assert.equal(ui.model().todoBreaks.length, 1);
  assert.equal(ui.element('#tw-retry-save').hidden, true);
  assert.equal(ui.element('#tw-editor').hidden, true);
  assert.equal(ui.element(toggle).getAttribute('aria-pressed'), 'false');
  assert.match(ui.element('.tw-todo-break-list').textContent, /23:40–24:00/);

  await ui.click('[data-action="todo-report-today"]');
  assert.equal(ui.query('.tw-todo-break-cut'), null);
  ui.value(day, '2026-11-04');
  assert.ok(ui.query('.tw-todo-break-cut'));
});

test('refresh keeps unsaved times visible and a stale break draft cannot replace the newer saved intervals', async t => {
  const source = seed();
  const date = '2026-11-05';
  source.run('A', 'todo.break.add', { date, start: '10:00', end: '11:00' });
  const [initial] = source.model.todoBreaks;
  const ui = await webUI(t, { model: source.model, url: 'https://planner.example.test/together/?page=todos' });
  const toggle = '[data-action="todo-break-toggle"]';
  const start = '[data-break-field="start"][data-index="0"]';
  await ui.click(toggle);
  ui.value(start, '10:15');

  const inputBeforeRefresh = ui.element(start);
  const remoteRange = { start: '10:30', end: '11:30' };
  await ui.remoteCommand('todo.break.setDay', { date, expectedIds: [initial.id], ranges: [remoteRange] });
  ui.window.document.dispatchEvent(new ui.window.Event('visibilitychange'));
  await ui.settle(() => ui.element(start) !== inputBeforeRefresh);
  assert.equal(ui.element(start).value, '10:15');

  await ui.click('[data-action="todo-break-save"]');
  const [saved] = ui.model().todoBreaks;
  assert.equal(saved.start, remoteRange.start);
  assert.equal(saved.end, remoteRange.end);
  assert.equal(ui.element(start).value, '10:15');
  assert.match(ui.element('#tw-todo-break-edit-status').textContent, /另一窗口调整/);
  await ui.click('[data-action="todo-break-cancel"]');
  await ui.click(toggle);
  assert.equal(ui.element(start).value, remoteRange.start);
});
