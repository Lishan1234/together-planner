'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { webUI, seed, NOW } = require('./helpers/web-ui.cjs');

const webURL = 'https://planner.example.test/together/?page=todos';
const widgetURL = 'https://planner.example.test/together/?view=todo-widget';
const formSelector = '#tw-todo-communication-form';
const descriptionSelector = `${formSelector} [name="description"]`;
const meetingTimeForm = '#tw-todo-meeting-time-form';
const meetingForm = '#tw-todo-meeting-form';
const skipMeetingTime = `${meetingTimeForm} [data-action="close"]`;
const meetingTimeControl = id => `[data-action="todo-meeting-time"][data-id="${id}"]`;
const nextStepForm = '#tw-todo-meeting-follow-ups-form';
const nextStepRow = index => `${nextStepForm} [data-meeting-follow-up-row="${index}"]`;
const nextStepSlot = index => `${nextStepRow(index)} [name="putInSlot-${index}"]`;
const addNextStep = `${nextStepForm} [data-action="todo-meeting-follow-up-add"]`;
const meetingHeading = '#tw-todo-meetings-heading';
const completedSection = '.tw-todos > .tw-todo-completed';
const meetingDeleteForm = '#tw-todo-meeting-delete-form';
const convert = '[data-action="todo-to-meeting"]';
const communicationControl = (action, id) => `[data-action="todo-communication-${action}"][data-id="${id}"]`;
const meetingControl = (action, id) => `[data-action="todo-meeting-${action}"][data-id="${id}"]`;
const task = (ui, id) => ui.model().todos.find(todo => todo.id === id);
const meeting = (ui, id) => ui.model().todoMeetings?.find(record => record.id === id);
const slot = index => `[data-action="todo-slot"][data-slot="${index}"]`;

function enterDescription(ui, description) {
  const input = ui.element(descriptionSelector);
  input.value = description;
  input.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
}

async function submitCommunication(ui) {
  ui.element(formSelector).dispatchEvent(new ui.window.Event('submit', { bubbles: true, cancelable: true }));
  await ui.settle();
}

function fillMeetingTime(ui, values) {
  for (const [name, value] of Object.entries(values)) {
    const input = ui.element(`${meetingTimeForm} [name="${name}"]`);
    input.value = value;
    input.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
  }
}

async function submitForm(ui, selector) {
  ui.element(selector).dispatchEvent(new ui.window.Event('submit', { bubbles: true, cancelable: true }));
  await ui.settle();
}

function fillNextStep(ui, index, title, eventId, eventTitle) {
  ui.element(`${nextStepRow(index)} [name="title-${index}"]`).value = title;
  if (eventId === undefined) return;
  const select = ui.element(`${nextStepRow(index)} [name="eventId-${index}"]`);
  select.value = eventId;
  select.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  if (eventTitle !== undefined) ui.element(`${nextStepRow(index)} [name="eventTitle-${index}"]`).value = eventTitle;
}

function loseFirstConversion() {
  let lost = false;
  return async (request, invoke) => {
    const response = await invoke();
    if (!lost && request.command?.type === 'todo.meeting.convert') {
      lost = true;
      throw new Error('meeting receipt lost');
    }
    return response;
  };
}

test('converting selected work frees its slot and immediately offers optional meeting time', async t => {
  const source = seed();
  source.run('A', 'todo.create', { title: '整理分享材料', note: '保留原备注', eventTitle: '团队分享', weight: 7, slot: 2 });
  const { id, eventId } = source.model.todos[0];
  source.run('A', 'todo.start', { todoId: id });
  const startedAt = '2026-11-05T03:00:00.000Z';
  source.run('A', 'todo.adjustStart', { todoId: id, startedAt });
  const ui = await webUI(t, { model: source.model, url: webURL, browserNow: () => Date.parse(NOW) });

  await ui.click(slot(2));
  await ui.click(`.tw-todo-draw-controls ${convert}`);
  assert.equal(ui.element(descriptionSelector).tagName, 'TEXTAREA');
  assert.match(ui.element(`${formSelector} button[type="submit"]`).textContent.trim(), /转(?:为)?会议/);
  assert.equal(ui.element(descriptionSelector).required, true);
  const description = '确认受众\n梳理 <候选议题>';
  enterDescription(ui, description);
  await submitCommunication(ui);

  assert.equal(ui.element('#tw-editor').hidden, false);
  assert.equal(ui.query(formSelector), null);
  assert.match(ui.element(meetingTimeForm).textContent, /北京时间/);
  assert.equal(ui.element(skipMeetingTime).textContent, '稍后填写');
  assert.equal(ui.query(nextStepForm), null);
  assert.equal(ui.query('[data-action="todo-next-reopen"]'), null);
  assert.deepEqual(ui.commands().map(command => [command.type, command.payload]), [
    ['todo.meeting.convert', { todoId: id, description }],
  ]);
  const saved = task(ui, id);
  assert.equal(saved.completed, true);
  assert.equal(saved.completedAt, new Date(NOW).toISOString());
  assert.equal(saved.startedAt, startedAt);
  assert.equal(saved.eventId, eventId);
  assert.equal(saved.note, '保留原备注');
  assert.equal(saved.weight, 7);
  const meetingId = saved.meetingId;
  assert.equal(meetingId, `todo-meeting:${ui.commands()[0].id}`);
  assert.equal(saved.communication, undefined);
  assert.deepEqual(meeting(ui, meetingId), { id: meetingId, owner: 'A', title: saved.title, description, eventId,
    createdAt: saved.completedAt, updatedAt: saved.completedAt, sourceTodoId: id });
  assert.equal(ui.model().todoSlots.A[2], null);
  assert.equal(ui.element(slot(2)).hasAttribute('data-todo-id'), false);
  assert.equal(ui.model().todos.length, 1, 'the completed preparation task is retained');

  const meetings = ui.element(meetingHeading).closest('section');
  assert.ok(meetings.querySelector(meetingControl('edit', meetingId)));
  assert.equal(ui.element(meetingTimeControl(meetingId)).textContent, '标注会议时间');
  assert.match(meetings.textContent, /梳理 <候选议题>/);
  assert.match(meetings.textContent, /未标注会议时间/);
  await ui.click(skipMeetingTime);
  assert.equal(ui.element('#tw-editor').hidden, true);
  assert.equal(ui.query(meetingTimeForm), null);
  assert.equal(ui.commands().length, 1);
  assert.equal(meeting(ui, meetingId).meetingTime, undefined);
  const report = ui.element('#tw-todo-report-text').value;
  assert.equal((report.match(/整理分享材料/g) || []).length, 1);
  assert.match(report, /全天记录耗时 · 1 小时/);
  assert.doesNotMatch(report, /候选议题|确认受众/);
});

test('standalone meeting creation keeps slots free and its pending card offers direct event association', async t => {
  const ui = await webUI(t, { url: webURL, browserNow: () => Date.parse(NOW) });
  await ui.click('[data-action="todo-meeting-add"]');
  assert.equal(ui.element(`${meetingForm} [name="description"]`).required, false);
  ui.element(`${meetingForm} [name="title"]`).value = '独立复盘会议';
  await submitForm(ui, meetingForm);
  const first = ui.commands()[0];
  const meetingId = `todo-meeting:${first.id}`;
  assert.equal(first.type, 'todo.meeting.create');
  assert.deepEqual(first.payload, { title: '独立复盘会议', description: '' });
  assert.equal(meeting(ui, meetingId).sourceTodoId, undefined);
  assert.equal(ui.element(skipMeetingTime).textContent, '稍后填写');
  assert.equal(ui.query(meetingForm), null);
  assert.deepEqual(ui.model().todos || [], []);
  assert.equal(ui.query('[data-action="todo-slot"][data-todo-id]'), null);
  await ui.click(skipMeetingTime);
  assert.equal(ui.commands().length, 1);

  const row = `#tw-todo-meetings [data-meeting-id="${meetingId}"]`;
  const shortcut = `${row} ${meetingControl('edit', meetingId)}[data-meeting-event-shortcut]`;
  assert.equal(ui.element(shortcut).textContent, '关联事件');
  assert.equal(ui.element(shortcut).getAttribute('aria-label'), '关联事件：独立复盘会议');
  assert.equal(ui.query(`${row} .tw-todo-event-tag`), null);
  await ui.click(shortcut);
  const option = ui.element(`${meetingForm} [name="eventId"]`);
  assert.equal(ui.window.document.activeElement, option);
  option.value = '+new';
  option.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  ui.element(`${meetingForm} [name="eventTitle"]`).value = '复盘与跟进';
  ui.element(`${meetingForm} [name="description"]`).value = '同步总结';
  await submitForm(ui, meetingForm);
  assert.equal(ui.query(meetingTimeForm), null, 'ordinary edits do not prompt for time again');
  assert.equal(ui.model().todoMeetings.length, 1);
  const eventId = ui.model().todoEvents.find(event => event.title === '复盘与跟进').id;
  assert.equal(meeting(ui, meetingId).eventId, eventId);
  assert.equal(meeting(ui, meetingId).description, '同步总结');
  assert.equal(ui.element(`${row} .tw-todo-event-tag`).textContent, '复盘与跟进');
  assert.equal(ui.query(shortcut), null);
  assert.ok(ui.query(`${row} ${meetingControl('edit', meetingId)}`));
});

test('a converted task row opens its live meeting and both records follow an explicitly edited association', async t => {
  const source = seed();
  source.run('A', 'todo.create', { title: '核对切换材料', eventTitle: '资料准备' });
  const { id: todoId, eventId: taskEventId } = source.model.todos[0];
  source.run('A', 'todo.meeting.convert', { todoId, description: '讨论切换窗口' });
  const meetingId = source.model.todos[0].meetingId;
  const firstEvent = source.run('A', 'todo.event.create', { title: '联调会议' }).todoEvents.at(-1);
  const destination = source.run('A', 'todo.event.create', { title: '上线复核' }).todoEvents.at(-1);
  source.run('A', 'todo.meeting.update', { meetingId, title: '服务切换同步会', description: '讨论切换窗口' });
  const ordinary = source.run('A', 'todo.create', { title: '准备上线通知', eventId: taskEventId }).todos.at(-1);
  const stale = source.run('A', 'todo.create', { title: '已撤销会议的准备', eventId: taskEventId }).todos.at(-1);
  source.run('A', 'todo.meeting.convert', { todoId: stale.id, description: '后来撤销' });
  const staleMeetingId = source.model.todos.find(item => item.id === stale.id).meetingId;
  source.run('A', 'todo.meeting.delete', { meetingId: staleMeetingId });

  const model = source.model;
  const original = model.todos.find(item => item.id === todoId);
  model.todoMeetings.find(item => item.id === meetingId).eventId = firstEvent.id;
  const ui = await webUI(t, { model, url: webURL, browserNow: () => Date.parse(NOW) });
  const eventToggle = id => `[data-action="todo-event-open"][data-id="${id}"]`;
  const taskRow = id => `[data-event-todo-id="${id}"]`;
  const eventField = `${meetingForm} [name="eventId"]`;
  const shortcut = `${taskRow(todoId)} [data-action="todo-source-meeting-edit"][data-id="${meetingId}"]`;
  await ui.click('[data-action="todo-events-show"]');
  await ui.click(eventToggle(taskEventId));
  assert.ok(ui.query(`${taskRow(todoId)} [data-action="todo-event-todo-rename"][data-id="${todoId}"]`));
  assert.equal(ui.element(shortcut).textContent.trim(), '编辑会议');
  assert.equal(ui.query(`${taskRow(ordinary.id)} [data-action="todo-source-meeting-edit"]`), null);
  assert.equal(ui.query(`${taskRow(stale.id)} [data-action="todo-source-meeting-edit"]`), null);
  await ui.click(shortcut);
  assert.equal(ui.element(`${meetingForm} [name="title"]`).value, '服务切换同步会');
  assert.equal(ui.element(eventField).value, firstEvent.id);
  ui.value(eventField, destination.id);
  await submitForm(ui, meetingForm);

  assert.deepEqual(task(ui, todoId), { ...original, eventId: destination.id });
  assert.equal(meeting(ui, meetingId).eventId, destination.id);
  assert.ok(ui.query(shortcut));
  const destinationToggle = ui.element(eventToggle(destination.id));
  const meetingRow = `${destinationToggle.getAttribute('aria-controls')} [data-meeting-id="${meetingId}"]`;
  const canonicalEdit = ui.element(`#${meetingRow} ${meetingControl('edit', meetingId)}`);
  assert.equal(ui.window.document.activeElement, canonicalEdit);

  await ui.click(canonicalEdit);
  assert.equal(ui.element(eventField).value, destination.id);
  ui.value(eventField, '');
  await submitForm(ui, meetingForm);
  assert.equal(task(ui, todoId).eventId, undefined);
  assert.equal(meeting(ui, meetingId).eventId, undefined);
  assert.equal(task(ui, todoId).title, original.title);
  assert.equal(meeting(ui, meetingId).title, '服务切换同步会');
  assert.equal(meeting(ui, meetingId).description, '讨论切换窗口');
  assert.deepEqual(ui.commands().map(({ type, payload }) => [type, payload.meetingId, payload.eventId]), [
    ['todo.meeting.update', meetingId, destination.id], ['todo.meeting.update', meetingId, null],
  ]);
});

test('assigning a converted source task also groups its meeting and leaves a same-name meeting alone', async t => {
  const source = seed();
  const title = '上线准备同步';
  const [project] = source.run('A', 'todo.event.create', { title: '数据上线' }).todoEvents;
  const [origin] = source.run('A', 'todo.create', { title }).todos;
  const [converted] = source.run('A', 'todo.meeting.convert', { todoId: origin.id, description: '随准备任务转成会议' }).todoMeetings;
  const standalone = source.run('A', 'todo.meeting.create', { title, description: '独立安排的同名会议' }).todoMeetings.at(-1);

  const ui = await webUI(t, { model: source.model, url: webURL, browserNow: () => Date.parse(NOW) });
  const unassigned = '.tw-todo-events-ungrouped';
  const mainCard = id => `#tw-todo-meetings [data-meeting-id="${id}"]`;
  const eventRow = id => `.tw-todo-events-entry-meeting[data-meeting-id="${id}"]`;
  const projectToggle = `[data-action="todo-event-open"][data-id="${project.id}"]`;
  const taskRow = `[data-event-todo-id="${origin.id}"]`;
  const taskEditor = '#tw-todo-event-rename-form';
  assert.equal(ui.query(`${mainCard(converted.id)} .tw-todo-event-tag`), null);
  assert.equal(ui.query(`${mainCard(standalone.id)} .tw-todo-event-tag`), null);

  await ui.click('[data-action="todo-events-show"]');
  await ui.click(`${unassigned} [data-action="todo-event-open"]`);
  await ui.click(projectToggle);
  assert.ok(ui.query(`${unassigned} ${eventRow(converted.id)}`));
  assert.ok(ui.query(`${unassigned} ${eventRow(standalone.id)}`));
  await ui.click(`${unassigned} ${taskRow} [data-action="todo-event-todo-rename"]`);
  const eventField = `${taskEditor} [name="eventId"]`;
  assert.equal(ui.element(eventField).value, '');
  ui.value(eventField, project.id);
  await submitForm(ui, taskEditor);

  assert.equal(task(ui, origin.id).eventId, project.id);
  assert.equal(meeting(ui, converted.id).eventId, project.id);
  const projectRows = ui.element(`#${ui.element(projectToggle).getAttribute('aria-controls')}`);
  assert.ok(projectRows.querySelector(taskRow));
  assert.ok(projectRows.querySelector(eventRow(converted.id)), 'the actual meeting row follows its source task association');
  assert.equal(ui.query(`${unassigned} ${eventRow(converted.id)}`), null);
  assert.ok(ui.query(`${unassigned} ${eventRow(standalone.id)}`));

  await ui.click('[data-action="todo-event-back"]');
  assert.equal(ui.element(`${mainCard(converted.id)} .tw-todo-event-tag`).textContent, project.title);
  assert.equal(ui.query(`${mainCard(converted.id)} [data-meeting-event-shortcut]`), null);
  assert.equal(ui.query(`${mainCard(standalone.id)} .tw-todo-event-tag`), null);
  assert.ok(ui.query(`${mainCard(standalone.id)} [data-meeting-event-shortcut]`));
  assert.deepEqual(meeting(ui, standalone.id), standalone);
  assert.deepEqual(ui.commands().map(({ type, payload }) => [type, payload]), [
    ['todo.rename', { todoId: origin.id, title, eventId: project.id }],
  ]);

  const legacy = ui.model();
  delete legacy.todoMeetings.find(item => item.id === converted.id).eventId;
  const reopened = await webUI(t, { model: legacy, url: webURL, browserNow: () => Date.parse(NOW) });
  assert.equal(reopened.element(`${mainCard(converted.id)} .tw-todo-event-tag`).textContent, project.title);
  assert.equal(reopened.query(`${mainCard(standalone.id)} .tw-todo-event-tag`), null);
  assert.deepEqual(reopened.commands(), []);
});

test('editing a completed meeting from weekly event management moves it between the unassigned and project rows', async t => {
  const source = seed();
  const [parent] = source.run('A', 'todo.event.create', { title: '服务升级' }).todoEvents;
  const child = source.run('A', 'todo.event.create', { title: '联调阶段', parentId: parent.id }).todoEvents.at(-1);
  const [created] = source.run('A', 'todo.meeting.create', { title: '联调同步会', description: '核对切换范围' }).todoMeetings;
  const meetingId = created.id;
  const time = { startAt: '2026-11-05T03:00:00.000Z', endAt: '2026-11-05T03:45:00.000Z' };
  source.run('A', 'todo.meeting.setCompleted', { meetingId, completed: true, meetingTime: time });
  const ui = await webUI(t, { model: source.model, url: webURL, browserNow: () => Date.parse(NOW) });
  const unassigned = '.tw-todo-events-ungrouped';
  const row = `.tw-todo-events-entry-meeting[data-meeting-id="${meetingId}"]`;
  const edit = `${row} ${meetingControl('edit', meetingId)}`;
  const eventToggle = id => `[data-action="todo-event-open"][data-id="${id}"]`;
  const eventField = `${meetingForm} [name="eventId"]`;
  const assertDestinationFocus = (button, toggle) => {
    const focused = ui.window.document.activeElement;
    assert.ok([button, toggle, ui.element('#tw-todo-events-heading')].includes(focused));
  };

  await ui.click('[data-action="todo-events-show"]');
  await ui.click(`${unassigned} [data-action="todo-event-open"]`);
  assert.match(ui.element(`${unassigned} ${row}`).textContent, /联调同步会.*已完成/s);
  await ui.click(`${unassigned} ${edit}`);
  assert.equal(ui.element(eventField).value, '');
  assert.equal(ui.element(`${meetingForm} [name="description"]`).value, '核对切换范围');
  ui.value(eventField, child.id);
  await submitForm(ui, meetingForm);

  assert.equal(ui.query(meetingTimeForm), null);
  assert.equal(ui.query(`${unassigned} ${row}`), null);
  assert.equal(ui.element(eventToggle(parent.id)).getAttribute('aria-expanded'), 'true');
  const destination = ui.element(eventToggle(child.id));
  assert.equal(destination.getAttribute('aria-expanded'), 'true');
  const childRows = ui.element(`#${destination.getAttribute('aria-controls')}`);
  const assignedEdit = childRows.querySelector(edit);
  assert.ok(assignedEdit);
  assertDestinationFocus(assignedEdit, destination);

  await ui.click(assignedEdit);
  assert.equal(ui.element(eventField).value, child.id);
  ui.value(eventField, '');
  await submitForm(ui, meetingForm);
  assert.equal(ui.query(`#${destination.getAttribute('aria-controls')} ${row}`), null);
  const unassignedEdit = ui.element(`${unassigned} ${edit}`);
  assertDestinationFocus(unassignedEdit, ui.element(`${unassigned} [data-action="todo-event-open"]`));
  assert.equal(meeting(ui, meetingId).eventId, undefined);
  assert.deepEqual(meeting(ui, meetingId).meetingTime, time);
  assert.equal(meeting(ui, meetingId).completedAt, time.endAt);
  assert.equal(meeting(ui, meetingId).description, '核对切换范围');
  assert.deepEqual(ui.commands().map(({ type, payload }) => [type, payload.eventId]), [
    ['todo.meeting.update', child.id], ['todo.meeting.update', null],
  ]);
});

test('weekly event rows can confirm or cancel removal of a pending meeting and an eligible task', async t => {
  const source = seed();
  source.run('A', 'todo.meeting.create', { title: '取消例行沟通' });
  source.run('A', 'todo.meeting.create', { title: '保留的沟通' });
  const [targetMeeting, keptMeeting] = source.model.todoMeetings;
  source.run('A', 'todo.create', { title: '删除过时的待办' });
  source.run('A', 'todo.create', { title: '正在执行的待办', slot: 0 });
  const [targetTodo, running] = source.model.todos;
  source.run('A', 'todo.start', { todoId: running.id });

  const ui = await webUI(t, { model: source.model, url: webURL, browserNow: () => Date.parse(NOW) });
  const group = '.tw-todo-events-ungrouped';
  const targetMeetingRow = `${group} [data-meeting-id="${targetMeeting.id}"]`;
  const keptMeetingRow = `${group} [data-meeting-id="${keptMeeting.id}"]`;
  const targetTodoRow = `${group} [data-event-todo-id="${targetTodo.id}"]`;
  const runningRow = `${group} [data-event-todo-id="${running.id}"]`;
  const deleteMeeting = `${targetMeetingRow} ${meetingControl('delete', targetMeeting.id)}`;
  const deleteTodo = `${targetTodoRow} [data-action="todo-delete"][data-id="${targetTodo.id}"]`;
  const todoDeleteForm = '#tw-todo-delete-form';
  await ui.click('[data-action="todo-events-show"]');
  await ui.click(`${group} [data-action="todo-event-open"]`);
  assert.match(ui.element(targetMeetingRow).textContent, /待完成/);
  assert.match(ui.element(targetTodoRow).textContent, /待开始/);
  const unavailable = ui.query(`${runningRow} [data-action="todo-delete"]`);
  assert.ok(!unavailable || unavailable.disabled, 'in-progress tasks are still protected from deletion');

  await ui.click(deleteMeeting);
  assert.match(ui.element(meetingDeleteForm).textContent, /取消例行沟通.*确认删除/s);
  await ui.click(`${meetingDeleteForm} [data-action="close"]`);
  await ui.click(deleteTodo);
  assert.match(ui.element(todoDeleteForm).textContent, /删除过时的待办/s);
  await ui.click(`${todoDeleteForm} [data-action="close"]`);
  assert.deepEqual(ui.commands(), []);
  assert.ok(ui.query(targetMeetingRow));
  assert.ok(ui.query(targetTodoRow));

  await ui.click(deleteMeeting);
  await submitForm(ui, meetingDeleteForm);
  assert.ok(meeting(ui, targetMeeting.id).deletedAt);
  assert.equal(ui.query(targetMeetingRow), null);
  assert.ok(ui.query(keptMeetingRow));
  assert.ok(ui.query(targetTodoRow));

  await ui.click(deleteTodo);
  await submitForm(ui, todoDeleteForm);
  assert.ok(task(ui, targetTodo.id).deletedAt);
  assert.equal(ui.query(targetTodoRow), null);
  assert.ok(ui.query(keptMeetingRow));
  assert.ok(ui.query(runningRow));
  assert.deepEqual(ui.commands().map(({ type, payload }) => [type, payload]), [
    ['todo.meeting.delete', { meetingId: targetMeeting.id }], ['todo.delete', { todoId: targetTodo.id }],
  ]);
});

test('confirming an unchanged standalone meeting creation opens the timing form without duplicating it', async t => {
  let lost = false;
  const ui = await webUI(t, { url: webURL, browserNow: () => Date.parse(NOW),
    interceptRpc: async (request, invoke) => {
      const response = await invoke();
      if (!lost && request.command?.type === 'todo.meeting.create') {
        lost = true;
        throw new Error('creation receipt lost');
      }
      return response;
    },
  });
  await ui.click('[data-action="todo-meeting-add"]');
  ui.element(`${meetingForm} [name="title"]`).value = '需要登记时间的会议';
  await submitForm(ui, meetingForm);
  assert.equal(ui.query(meetingTimeForm), null);
  await ui.click('#tw-editor [data-action="retry-save"]');
  assert.equal(ui.commands()[0].id, ui.commands()[1].id);
  assert.equal(ui.model().todoMeetings.length, 1);
  assert.equal(ui.element(skipMeetingTime).textContent, '稍后填写');
  await ui.click(skipMeetingTime);
  assert.equal(ui.commands().length, 2);
});

test('meeting agendas and completion are editable independently from the original work and private by member', async t => {
  const source = seed();
  source.run('A', 'todo.create', { title: '核对上线清单', eventTitle: '例行发布' });
  const { id, eventId } = source.model.todos[0];
  source.run('B', 'todo.create', { title: '另一位成员私有准备' });
  const partnerId = source.model.todos.find(todo => todo.owner === 'B').id;
  source.run('B', 'todo.communication.convert', { todoId: partnerId, kind: 'meeting', description: '另一位成员私有议程' });
  const ui = await webUI(t, { model: source.model, url: webURL, browserNow: () => Date.parse(NOW) });

  await ui.click(`.tw-todo-item[data-todo-id="${id}"] ${convert}`);
  enterDescription(ui, '讨论上线窗口');
  await submitCommunication(ui);
  await ui.click(skipMeetingTime);
  const originalCompletion = task(ui, id).completedAt;
  const meetingId = task(ui, id).meetingId;
  assert.ok(originalCompletion);
  assert.doesNotMatch(ui.element('#tw-content').textContent, /另一位成员私有/);
  assert.equal(ui.query(meetingControl('edit', partnerId)), null);

  await ui.click(meetingControl('edit', meetingId));
  assert.equal(ui.element(`${meetingForm} [name="description"]`).value, '讨论上线窗口');
  ui.element(`${meetingForm} [name="description"]`).value = '对齐上线窗口及回退计划';
  ui.element(`${meetingForm} [name="title"]`).value = '上线沟通会议';
  await submitForm(ui, meetingForm);
  assert.equal(meeting(ui, meetingId).description, '对齐上线窗口及回退计划');
  assert.equal(meeting(ui, meetingId).completedAt, undefined);
  assert.equal(task(ui, id).title, '核对上线清单');

  await ui.click(meetingControl('toggle', meetingId));
  assert.equal(ui.element(`${meetingTimeForm} button[type="submit"]`).textContent, '完成会议');
  assert.equal(ui.element(`${meetingTimeForm} [name="endTime"]`).value, '12:00');
  assert.equal(meeting(ui, meetingId).completedAt, undefined);
  fillMeetingTime(ui, { startTime: '11:00', endTime: '11:30' });
  await submitForm(ui, meetingTimeForm);
  const meetingTime = { startAt: '2026-11-05T03:00:00.000Z', endAt: '2026-11-05T03:30:00.000Z' };
  assert.equal(meeting(ui, meetingId).completedAt, meetingTime.endAt);
  assert.equal(task(ui, id).completedAt, originalCompletion);
  assert.ok(ui.element(completedSection).contains(ui.element(meetingControl('toggle', meetingId))));
  assert.equal(ui.query(`#tw-todo-meetings [data-meeting-id="${meetingId}"]`), null);
  assert.equal(ui.element(meetingControl('toggle', meetingId)).closest('details'), null);
  assert.ok(ui.query(nextStepForm));
  await ui.click(`${nextStepForm} [data-action="close"]`);
  assert.equal(ui.query(nextStepForm), null);

  const meetingNext = meetingControl('next', meetingId);
  await ui.click(meetingNext);
  assert.equal(ui.element(`${nextStepRow(0)} [name="eventId-0"]`).value, eventId);
  await ui.click(`${nextStepForm} [data-action="close"]`);
  assert.equal(ui.window.document.activeElement, ui.element(meetingNext));
  await ui.click(meetingControl('toggle', meetingId));
  const reopened = task(ui, id);
  assert.equal(reopened.completed, true);
  assert.equal(reopened.completedAt, originalCompletion);
  assert.equal(reopened.eventId, eventId);
  assert.equal(reopened.communication, undefined);
  assert.equal(meeting(ui, meetingId).description, '对齐上线窗口及回退计划');
  assert.equal(meeting(ui, meetingId).completedAt, undefined);
  assert.deepEqual(meeting(ui, meetingId).meetingTime, meetingTime);
  assert.equal(ui.element(meetingControl('toggle', meetingId)).closest('details'), null);
  assert.equal(ui.query(meetingNext), null);
  assert.equal(task(ui, partnerId).communication.description, '另一位成员私有议程');
  assert.deepEqual(ui.commands().map(command => [command.type, command.payload]), [
    ['todo.meeting.convert', { todoId: id, description: '讨论上线窗口' }],
    ['todo.meeting.update', { meetingId, title: '上线沟通会议', description: '对齐上线窗口及回退计划' }],
    ['todo.meeting.setCompleted', { meetingId, completed: true, meetingTime }],
    ['todo.meeting.setCompleted', { meetingId, completed: false }],
  ]);
});

test('completed meetings appear only in the completion section for the selected Beijing date', async t => {
  const source = seed();
  const records = [
    { title: '刚过午夜结束的会议', kind: 'meeting', completedAt: '2026-11-04T16:00:00.000Z' },
    { title: '午夜前结束的会议', kind: 'meeting', completedAt: '2026-11-04T15:59:59.000Z' },
    { title: '当天的周知', kind: 'notice', completedAt: '2026-11-04T16:00:00.000Z' },
  ];
  for (const { title, kind } of records) {
    source.run('A', 'todo.create', { title });
    const todoId = source.model.todos.find(todo => todo.title === title).id;
    source.run('A', 'todo.communication.convert', { todoId, kind, description: '核对进展' });
    source.run('A', 'todo.communication.setCompleted', { todoId, completed: true });
  }
  const model = source.model;
  for (const todo of model.todos) {
    todo.createdAt = '2026-11-04T12:00:00.000Z';
    todo.completedAt = '2026-11-04T13:00:00.000Z';
    todo.communication.createdAt = '2026-11-04T14:00:00.000Z';
    todo.communication.completedAt = records.find(record => record.title === todo.title).completedAt;
  }
  const ui = await webUI(t, { model, url: webURL, browserNow: () => Date.parse(NOW) });

  const visible = ui.element(completedSection);
  assert.match(visible.textContent, /今日已完成/);
  assert.match(visible.textContent, /刚过午夜结束的会议/);
  assert.doesNotMatch(visible.textContent, /午夜前结束的会议|当天的周知/);
  assert.equal(visible.closest('details'), null);
  const currentMeeting = model.todos.find(todo => todo.title === '刚过午夜结束的会议');
  const olderMeeting = model.todos.find(todo => todo.title === '午夜前结束的会议');
  assert.ok(visible.querySelector(`[data-meeting-id="${currentMeeting.id}"]`));
  assert.equal(visible.querySelector(`[data-meeting-id="${olderMeeting.id}"]`), null);
  assert.equal(ui.query('#tw-todo-meetings [data-meeting-id], [data-todo-communication-completed="meeting"]'), null);
  const notices = ui.element('[data-todo-communication-completed="notice"]');
  assert.equal(notices.open, false);
  assert.match(notices.textContent, /当天的周知/);

  await ui.click('[data-action="todo-report-day"][data-offset="-1"]');
  assert.equal(ui.element('#tw-todo-report').dataset.date, '2026-11-04');
  const previous = ui.element(completedSection);
  assert.match(previous.textContent, /2026-11-04 已完成/);
  assert.ok(previous.querySelector(`[data-meeting-id="${olderMeeting.id}"]`));
  assert.equal(previous.querySelector(`[data-meeting-id="${currentMeeting.id}"]`), null);
  assert.equal(ui.query('#tw-todo-meetings [data-meeting-id]'), null);
  assert.deepEqual(ui.commands(), []);
});

test('planned future meetings keep their range until actual times are confirmed without changing the selected date', async t => {
  const source = seed();
  source.run('A', 'todo.meeting.create', { title: '发布协调', description: '' });
  const { id } = source.model.todoMeetings[0];
  const ui = await webUI(t, { model: source.model, url: webURL, browserNow: () => Date.parse(NOW) });
  await ui.click(meetingTimeControl(id));
  fillMeetingTime(ui, { startDate: '2026-11-06', startTime: '09:00', endDate: '2026-11-06', endTime: '09:40' });
  await submitForm(ui, meetingTimeForm);
  const plannedTime = { startAt: '2026-11-06T01:00:00.000Z', endAt: '2026-11-06T01:40:00.000Z' };
  assert.deepEqual(meeting(ui, id).meetingTime, plannedTime);
  assert.equal(meeting(ui, id).completedAt, undefined);

  await ui.click(meetingControl('toggle', id));
  assert.equal(ui.element(`${meetingTimeForm} [name="startDate"]`).value, '2026-11-06');
  assert.equal(ui.element(`${meetingTimeForm} [name="endTime"]`).value, '09:40');
  await ui.click(skipMeetingTime);
  assert.equal(ui.commands().length, 1);
  assert.deepEqual(meeting(ui, id).meetingTime, plannedTime);

  await ui.click(meetingControl('toggle', id));
  fillMeetingTime(ui, { startDate: '2026-11-05', startTime: '13:00', endDate: '2026-11-05', endTime: '13:40' });
  await submitForm(ui, meetingTimeForm);
  assert.match(ui.element('#tw-form-error').textContent, /结束时间不能晚于现在/);
  assert.equal(ui.commands().length, 1);
  assert.equal(meeting(ui, id).completedAt, undefined);

  fillMeetingTime(ui, { startDate: '2026-11-04', startTime: '09:15', endDate: '2026-11-04', endTime: '10:00' });
  await submitForm(ui, meetingTimeForm);
  const actualTime = { startAt: '2026-11-04T01:15:00.000Z', endAt: '2026-11-04T02:00:00.000Z' };
  assert.deepEqual(meeting(ui, id).meetingTime, actualTime);
  assert.equal(meeting(ui, id).completedAt, actualTime.endAt);
  assert.deepEqual(ui.commands().map(({ type, payload }) => [type, payload]), [
    ['todo.meeting.setTime', { meetingId: id, meetingTime: plannedTime }],
    ['todo.meeting.setCompleted', { meetingId: id, completed: true, meetingTime: actualTime }],
  ]);
  assert.equal(ui.element('#tw-todo-report').dataset.date, '2026-11-05');
  assert.match(ui.element('#tw-feedback').textContent, /2026-11-04 的「已完成」/);
  assert.ok(ui.query(nextStepForm));
  await ui.click(`${nextStepForm} [data-action="close"]`);
  await ui.click('[data-action="todo-report-day"][data-offset="-1"]');
  assert.ok(ui.element(completedSection).contains(ui.element(meetingControl('toggle', id))));
});

test('meetings complete with cross-day time, move when corrected, and batch-create next tasks with independent events', async t => {
  const source = seed();
  source.run('A', 'todo.create', { title: '准备并召开验收会议', eventTitle: '版本验收', slot: 2 });
  const { id, eventId } = source.model.todos[0];
  source.run('A', 'todo.meeting.convert', { todoId: id, description: '对齐交付范围' });
  const meetingId = source.model.todos[0].meetingId;
  source.run('A', 'todo.event.create', { title: '复盘清单' });
  const reviewEventId = source.model.todoEvents.find(event => event.title === '复盘清单').id;
  const preparation = source.model.todos[0].completedAt;
  const ui = await webUI(t, { model: source.model, url: webURL, browserNow: () => Date.parse(NOW) });

  const timeButton = meetingTimeControl(meetingId);
  assert.equal(ui.element(timeButton).textContent, '标注会议时间');
  assert.match(ui.element(meetingHeading).closest('section').textContent, /未标注会议时间/);
  await ui.click(timeButton);
  assert.match(ui.element(meetingTimeForm).textContent, /北京时间/);
  fillMeetingTime(ui, { startDate: '2026-11-05', startTime: '08:20', endDate: '2026-11-05', endTime: '08:10' });
  await submitForm(ui, meetingTimeForm);
  assert.match(ui.element('#tw-form-error').textContent, /结束时间需要晚于开始时间/);
  assert.equal(ui.commands().length, 0);

  fillMeetingTime(ui, { startDate: '2026-11-04', startTime: '23:40', endDate: '2026-11-05', endTime: '00:20' });
  await submitForm(ui, meetingTimeForm);
  const meetingTime = { startAt: '2026-11-04T15:40:00.000Z', endAt: '2026-11-04T16:20:00.000Z' };
  assert.deepEqual(meeting(ui, meetingId).meetingTime, meetingTime);
  assert.equal(task(ui, id).completedAt, preparation);
  assert.equal(ui.element(timeButton).textContent, '调整会议时间');
  assert.match(ui.element(meetingHeading).closest('section').textContent, /2026-11-04 23:40 – 2026-11-05 00:20 · 40 分钟/);
  assert.doesNotMatch(ui.element(meetingHeading).closest('section').textContent, /未标注会议时间/);

  await ui.click(meetingControl('toggle', meetingId));
  assert.equal(ui.element(`${meetingTimeForm} [name="startDate"]`).value, '2026-11-04');
  assert.equal(ui.element(`${meetingTimeForm} [name="endTime"]`).value, '00:20');
  await submitForm(ui, meetingTimeForm);
  assert.equal(meeting(ui, meetingId).completedAt, meetingTime.endAt);
  assert.equal(ui.query('#tw-todo-next-step-form'), null);
  assert.equal(ui.element(`${nextStepRow(0)} [name="eventId-0"]`).value, eventId);
  assert.equal(ui.window.document.activeElement, ui.element(`${nextStepRow(0)} [name="title-0"]`));
  assert.equal(ui.element(nextStepSlot(0)).checked, true);
  assert.equal(ui.element(nextStepSlot(0)).labels[0].textContent.trim(), '放入格子');
  fillNextStep(ui, 0, '整理验收结论');
  await ui.click(addNextStep);
  assert.equal(ui.element(`${nextStepRow(1)} [name="eventId-1"]`).value, eventId);
  assert.equal(ui.element(nextStepSlot(1)).checked, true);
  await ui.click(nextStepSlot(1));
  fillNextStep(ui, 1, '写复盘', reviewEventId);
  await ui.click(addNextStep);
  fillNextStep(ui, 2, '整理反馈', '+new', '用户反馈');
  assert.equal(ui.element(`${nextStepRow(2)} [name="eventTitle-2"]`).disabled, false);
  assert.equal(ui.element(`${nextStepRow(1)} [name="eventTitle-1"]`).disabled, true);
  await ui.click(addNextStep);
  fillNextStep(ui, 3, '单独归档材料', '');
  await ui.click(nextStepSlot(3));
  await ui.click(addNextStep);
  await ui.click(`${nextStepRow(4)} [data-action="todo-meeting-follow-up-remove"]`);
  assert.deepEqual([0, 1, 2, 3].map(index => ui.element(nextStepSlot(index)).checked), [true, false, true, false]);
  await submitForm(ui, nextStepForm);
  const next = ui.model().todos.filter(todo => todo.followUpOfMeeting === meetingId);
  const feedbackEventId = ui.model().todoEvents.find(event => event.title === '用户反馈').id;
  assert.deepEqual(next.map(todo => [todo.title, todo.eventId]), [
    ['整理验收结论', eventId], ['写复盘', reviewEventId], ['整理反馈', feedbackEventId], ['单独归档材料', undefined],
  ]);
  assert.ok(next.every(todo => todo.completed === false));
  assert.deepEqual(ui.model().todoSlots.A.map(slot => slot?.todoId ?? null), [next[0].id, next[2].id, null, null]);
  assert.deepEqual(meeting(ui, meetingId).meetingTime, meetingTime);

  assert.ok(ui.element(completedSection).contains(ui.element(timeButton)));
  await ui.click(timeButton);
  assert.equal(ui.element(`${meetingTimeForm} [name="startDate"]`).value, '2026-11-04');
  assert.equal(ui.element(`${meetingTimeForm} [name="endTime"]`).value, '00:20');
  assert.equal(ui.query(`${meetingTimeForm} [data-action="todo-meeting-time-clear"]`), null);
  fillMeetingTime(ui, { endTime: '12:30' });
  await submitForm(ui, meetingTimeForm);
  assert.match(ui.element('#tw-form-error').textContent, /结束时间不能晚于现在/);
  fillMeetingTime(ui, { endDate: '2026-11-04', endTime: '23:55' });
  await submitForm(ui, meetingTimeForm);
  const correctedTime = { startAt: meetingTime.startAt, endAt: '2026-11-04T15:55:00.000Z' };
  assert.deepEqual(meeting(ui, meetingId).meetingTime, correctedTime);
  assert.equal(meeting(ui, meetingId).completedAt, correctedTime.endAt);
  assert.equal(ui.query(timeButton), null);
  await ui.click('[data-action="todo-report-day"][data-offset="-1"]');
  assert.ok(ui.element(completedSection).contains(ui.element(timeButton)));
  assert.match(ui.element(completedSection).textContent, /2026-11-04 23:40 – 23:55 · 15 分钟/);
  assert.equal(ui.query(`${completedSection} [data-meeting-id="${meetingId}"] .tw-todo-completed-at`), null);
  assert.deepEqual(ui.commands().map(command => [command.type, command.payload]), [
    ['todo.meeting.setTime', { meetingId, meetingTime }],
    ['todo.meeting.setCompleted', { meetingId, completed: true, meetingTime }],
    ['todo.meeting.createFollowUps', { meetingId, tasks: [
      { title: '整理验收结论', eventId, putInSlot: true }, { title: '写复盘', eventId: reviewEventId },
      { title: '整理反馈', eventTitle: '用户反馈', putInSlot: true }, { title: '单独归档材料' },
    ] }],
    ['todo.meeting.setTime', { meetingId, meetingTime: correctedTime }],
  ]);
});

test('deleting a completed meeting confirms the action and removes only its record and time', async t => {
  const source = seed();
  source.run('A', 'todo.create', { title: '准备项目验收', eventTitle: '项目验收', slot: 0 });
  const todoId = source.model.todos[0].id;
  source.run('A', 'todo.start', { todoId });
  source.run('A', 'todo.adjustStart', { todoId, startedAt: '2026-11-05T03:30:00.000Z' });
  source.run('A', 'todo.meeting.convert', { todoId, description: '核对验收结论' });
  const meetingId = source.model.todos[0].meetingId;
  source.run('A', 'todo.meeting.update', { meetingId, title: '验收沟通会议', description: '核对验收结论' });
  source.run('A', 'todo.meeting.setTime', { meetingId, meetingTime: { startAt: '2026-11-05T01:00:00.000Z', endAt: '2026-11-05T02:00:00.000Z' } });
  source.run('A', 'todo.meeting.setCompleted', { meetingId, completed: true });
  source.run('A', 'todo.meeting.createFollowUps', { meetingId, tasks: [{ title: '补齐验收材料' }] });
  const todosBefore = source.model.todos;
  let lost = false;
  const ui = await webUI(t, { model: source.model, url: webURL, browserNow: () => Date.parse(NOW),
    interceptRpc: async (request, invoke) => {
      const response = await invoke();
      if (!lost && request.command?.type === 'todo.meeting.delete') {
        lost = true;
        throw new Error('delete receipt lost');
      }
      return response;
    },
  });
  const record = `${completedSection} [data-meeting-id="${meetingId}"]`;
  assert.match(ui.element(record).textContent, /验收沟通会议[\s\S]*核对验收结论/);
  assert.match(ui.element(record).textContent, /2026-11-05 09:00 – 10:00 · 1 小时/);
  assert.match(ui.element('#tw-todo-report-text').value, /全天记录耗时 · 1 小时 30 分钟/);
  assert.equal(ui.query(`#tw-todo-meetings [data-meeting-id="${meetingId}"]`), null);
  await ui.click(meetingControl('delete', meetingId));
  assert.match(ui.element(meetingDeleteForm).textContent, /验收沟通会议[\s\S]*确认删除/);
  assert.equal(ui.window.document.activeElement, ui.element(`${meetingDeleteForm} [data-action="close"]`));
  await ui.click(`${meetingDeleteForm} [data-action="close"]`);
  assert.deepEqual(ui.commands(), []);
  assert.ok(ui.query(record));

  await ui.click(meetingControl('delete', meetingId));
  await submitForm(ui, meetingDeleteForm);
  assert.ok(meeting(ui, meetingId).deletedAt);
  await ui.click('#tw-editor [data-action="retry-save"]');
  assert.equal(ui.commands()[0].id, ui.commands()[1].id);
  assert.deepEqual(ui.commands()[0].payload, { meetingId });
  assert.equal(ui.query(record), null);
  assert.equal(ui.query(meetingDeleteForm), null);
  assert.equal(ui.element('#tw-todo-report').dataset.date, '2026-11-05');
  assert.equal(ui.window.document.activeElement, ui.element('#tw-todo-completed-heading'));
  assert.deepEqual(ui.model().todos, todosBefore);
  assert.match(ui.element('#tw-todo-report-text').value, /全天记录耗时 · 30 分钟/);
  assert.doesNotMatch(ui.element('#tw-todo-report-text').value, /验收沟通会议/);
});

test('legacy meetings promote on edit, retain time drafts across retries and offer follow-ups on confirmation', async t => {
  const source = seed();
  source.run('A', 'todo.create', { title: '验收会议', eventTitle: '验收项目' });
  const { id, eventId } = source.model.todos[0];
  source.run('A', 'todo.communication.convert', { todoId: id, kind: 'meeting', description: '验收议程' });
  const loseReceipt = new Set(['todo.meeting.setTime', 'todo.meeting.setCompleted']);
  const ui = await webUI(t, { model: source.model, url: webURL, browserNow: () => Date.parse(NOW),
    interceptRpc: async (request, invoke) => {
      const response = await invoke();
      if (loseReceipt.delete(request.command?.type)) throw new Error('save receipt lost');
      return response;
    },
  });

  await ui.click(meetingTimeControl(id));
  fillMeetingTime(ui, { startDate: '2026-11-05', startTime: '08:40', endDate: '2026-11-05', endTime: '09:00' });
  await submitForm(ui, meetingTimeForm);
  assert.equal(task(ui, id).communication, undefined);
  assert.equal(task(ui, id).meetingId, id);
  assert.equal(meeting(ui, id).meetingTime.endAt, '2026-11-05T01:00:00.000Z');
  fillMeetingTime(ui, { endTime: '09:10' });
  await ui.click('#tw-editor [data-action="retry-save"]');
  assert.equal(ui.element(`${meetingTimeForm} [name="endTime"]`).value, '09:10');
  assert.match(ui.element('#tw-editor-notice').textContent, /上次保存已确认/);
  await submitForm(ui, meetingTimeForm);
  assert.equal(meeting(ui, id).meetingTime.endAt, '2026-11-05T01:10:00.000Z');
  assert.equal(ui.query(meetingTimeForm), null);

  await ui.click(meetingControl('toggle', id));
  await submitForm(ui, meetingTimeForm);
  assert.equal(meeting(ui, id).completedAt, '2026-11-05T01:10:00.000Z');
  assert.equal(ui.query(nextStepForm), null);
  await ui.click('#tw-editor [data-action="retry-save"]');
  assert.equal(ui.element(`${nextStepRow(0)} [name="eventId-0"]`).value, eventId);
  assert.equal(ui.model().todos.length, 1);
  const attempts = ui.commands();
  assert.equal(attempts[0].id, attempts[1].id);
  assert.notEqual(attempts[1].id, attempts[2].id);
  assert.equal(attempts[3].id, attempts[4].id);
});

test('changes made during an unconfirmed completion are kept as a time correction after retry', async t => {
  const source = seed();
  source.run('A', 'todo.meeting.create', { title: '记录验收时间', description: '' });
  const { id } = source.model.todoMeetings[0];
  let lost = false;
  const ui = await webUI(t, { model: source.model, url: webURL, browserNow: () => Date.parse(NOW),
    interceptRpc: async (request, invoke) => {
      const response = await invoke();
      if (!lost && request.command?.type === 'todo.meeting.setCompleted') {
        lost = true;
        throw new Error('completion receipt lost');
      }
      return response;
    },
  });

  await ui.click(meetingControl('toggle', id));
  fillMeetingTime(ui, { startTime: '08:40', endTime: '09:10' });
  await submitForm(ui, meetingTimeForm);
  assert.equal(meeting(ui, id).completedAt, '2026-11-05T01:10:00.000Z');
  fillMeetingTime(ui, { endTime: '09:30' });
  await ui.click('#tw-editor [data-action="retry-save"]');
  assert.equal(ui.commands()[0].id, ui.commands()[1].id);
  assert.equal(ui.element(`${meetingTimeForm} [name="endTime"]`).value, '09:30');
  assert.equal(ui.element(`${meetingTimeForm} button[type="submit"]`).textContent, '保存时间');
  assert.equal(ui.query(nextStepForm), null);

  await submitForm(ui, meetingTimeForm);
  assert.equal(meeting(ui, id).completedAt, '2026-11-05T01:30:00.000Z');
  assert.equal(ui.commands()[2].type, 'todo.meeting.setTime');
  assert.ok(ui.query(nextStepForm));
});

test('retrying a follow-up batch keeps only unsaved rows and does not recreate confirmed tasks', async t => {
  const source = seed();
  source.run('A', 'todo.meeting.create', { title: '验收会议', eventTitle: '验收项目', description: '验收议程' });
  const { id, eventId } = source.model.todoMeetings[0];
  source.run('A', 'todo.meeting.setCompleted', { meetingId: id, completed: true, meetingTime: { startAt: '2026-11-05T01:00:00.000Z', endAt: '2026-11-05T02:00:00.000Z' } });
  let loseReceipt = true;
  const ui = await webUI(t, { model: source.model, url: webURL, browserNow: () => Date.parse(NOW),
    interceptRpc: async (request, invoke) => {
      const response = await invoke();
      if (loseReceipt && request.command?.type === 'todo.meeting.createFollowUps') {
        loseReceipt = false;
        throw new Error('follow-up batch receipt lost');
      }
      return response;
    },
  });
  assert.ok(ui.element(completedSection).contains(ui.element(meetingControl('toggle', id))));
  await ui.click(`[data-action="todo-meeting-next"][data-id="${id}"]`);
  assert.equal(ui.element(`${nextStepRow(0)} [data-action="todo-meeting-follow-up-remove"]`).disabled, true);
  fillNextStep(ui, 0, '整理已确认项');
  await ui.click(addNextStep);
  fillNextStep(ui, 1, '记录分歧项');
  await submitForm(ui, nextStepForm);
  const confirmed = ui.model().todos.filter(todo => todo.followUpOfMeeting === id);
  assert.equal(confirmed.length, 2);
  await ui.click(nextStepSlot(0));
  assert.equal(ui.element(nextStepSlot(0)).checked, false);
  await ui.click(addNextStep);
  fillNextStep(ui, 2, '补发验收摘要', '');
  await ui.click(nextStepSlot(2));
  await ui.click('#tw-editor [data-action="retry-save"]');
  assert.equal(ui.query(nextStepRow(0)), null);
  assert.equal(ui.query(nextStepRow(1)), null);
  assert.equal(ui.element(`${nextStepRow(2)} [name="title-2"]`).value, '补发验收摘要');
  assert.equal(ui.element(nextStepSlot(2)).checked, false);
  assert.match(ui.element('#tw-editor-notice').textContent, /上次提交的待办已创建/);
  await submitForm(ui, nextStepForm);
  assert.deepEqual(ui.model().todos.filter(todo => todo.followUpOfMeeting === id).map(todo => [todo.title, todo.eventId]), [
    ['整理已确认项', eventId], ['记录分歧项', eventId], ['补发验收摘要', undefined],
  ]);
  const [first, retry, next] = ui.commands();
  assert.equal(first.id, retry.id);
  assert.notEqual(retry.id, next.id);
  assert.deepEqual(ui.model().todoSlots.A.map(slot => slot?.todoId ?? null), [confirmed[0].id, confirmed[1].id, null, null]);
  assert.deepEqual(next.payload, { meetingId: id, tasks: [{ title: '补发验收摘要' }] });
});

test('a notice requires a description and is tracked privately in its own section', async t => {
  const source = seed();
  source.run('A', 'todo.create', { title: '准备沟通方案' });
  const meetingId = source.model.todos[0].id;
  source.run('A', 'todo.communication.convert', { todoId: meetingId, kind: 'meeting', description: '安排沟通细节' });
  source.run('A', 'todo.create', { title: '核对上线摘要', eventTitle: '版本发布' });
  const { id, eventId } = source.model.todos.find(todo => !todo.completed);
  const activityBefore = source.model.activity || [];
  const ui = await webUI(t, { model: source.model, url: webURL, browserNow: () => Date.parse(NOW) });

  await ui.click(`.tw-todo-item[data-todo-id="${id}"] [data-action="todo-to-notice"]`);
  assert.equal(ui.element(descriptionSelector).required, true);
  await submitCommunication(ui);
  assert.equal(task(ui, id).completed, false);
  assert.equal(task(ui, id).communication, undefined);
  assert.equal(ui.commands().length, 0);

  enterDescription(ui, '记录上线摘要与状态');
  await submitCommunication(ui);
  assert.equal(ui.element('#tw-editor').hidden, true);
  assert.equal(ui.query(meetingTimeForm), null);
  const notices = ui.element('#tw-todo-notices-heading').closest('section');
  const meetings = ui.element(meetingHeading).closest('section');
  assert.ok(notices.querySelector(communicationControl('edit', id)));
  assert.equal(notices.querySelector(meetingTimeControl(id)), null);
  assert.equal(notices.querySelector(communicationControl('edit', meetingId)), null);
  assert.ok(meetings.querySelector(meetingControl('edit', meetingId)));
  assert.equal(meetings.querySelector(meetingControl('edit', id)), null);
  assert.equal(task(ui, id).eventId, eventId);
  assert.equal(task(ui, id).completed, true);
  assert.deepEqual(task(ui, id).communication, {
    kind: 'notice', description: '记录上线摘要与状态', createdAt: new Date(NOW).toISOString(),
  });
  assert.deepEqual(ui.model().activity || [], activityBefore);
  assert.deepEqual(ui.commands().map(command => [command.type, command.payload]), [
    ['todo.communication.convert', { todoId: id, kind: 'notice', description: '记录上线摘要与状态' }],
  ]);
});

for (const loseReceipt of [false, true]) {
  test(loseReceipt ? 'confirming an unchanged widget conversion opens meeting time and saves it' : 'widget conversion offers meeting time without adding a meeting panel', async t => {
    const source = seed();
    source.run('A', 'todo.create', { title: '准备复盘', eventTitle: '项目复盘', slot: 1 });
    const { id } = source.model.todos[0];
    const ui = await webUI(t, { model: source.model, url: widgetURL, browserNow: () => Date.parse(NOW),
      ...(loseReceipt ? { interceptRpc: loseFirstConversion() } : {}),
    });

    await ui.click(slot(1));
    await ui.click(`.tw-todo-draw-controls ${convert}`);
    enterDescription(ui, '核对复盘结论');
    await submitCommunication(ui);
    if (loseReceipt) {
      assert.equal(ui.query(meetingTimeForm), null);
      assert.equal(ui.element(descriptionSelector).value, '核对复盘结论');
      await ui.click('#tw-editor [data-action="retry-save"]');
      assert.equal(ui.commands()[1].id, ui.commands()[0].id);
    }

    assert.equal(ui.element('#tw-editor').hidden, false);
    assert.equal(ui.query(formSelector), null);
    assert.equal(ui.element(skipMeetingTime).textContent, '稍后填写');
    assert.equal(ui.element(`${meetingTimeForm} [name="startDate"]`).value, '2026-11-05');
    assert.equal(ui.element(slot(1)).hasAttribute('data-todo-id'), false);
    assert.equal(ui.model().todoSlots.A[1], null);
    assert.equal(ui.query(`${meetingHeading},#tw-todo-notices-heading,${nextStepForm}`), null);
    const meetingId = task(ui, id).meetingId;

    if (loseReceipt) {
      fillMeetingTime(ui, { startTime: '08:30', endTime: '09:10' });
      await submitForm(ui, meetingTimeForm);
      const meetingTime = { startAt: '2026-11-05T00:30:00.000Z', endAt: '2026-11-05T01:10:00.000Z' };
      assert.deepEqual(meeting(ui, meetingId).meetingTime, meetingTime);
      assert.deepEqual(ui.commands().map(command => command.type), [
        'todo.meeting.convert', 'todo.meeting.convert', 'todo.meeting.setTime',
      ]);
      assert.deepEqual(ui.commands().at(-1).payload, { meetingId, meetingTime });
    } else {
      await ui.click(skipMeetingTime);
      assert.equal(meeting(ui, meetingId).meetingTime, undefined);
      assert.deepEqual(ui.commands().map(command => command.type), ['todo.meeting.convert']);
    }
    assert.equal(ui.element('#tw-editor').hidden, true);
    assert.equal(ui.query(meetingTimeForm), null);
    assert.equal(ui.query(meetingHeading), null);
  });
}

test('widget conversion resumes as a meeting edit when the receipt was lost and the agenda has changed', async t => {
  const source = seed();
  source.run('A', 'todo.create', { title: '准备验收', eventTitle: '例会', slot: 1 });
  const { id } = source.model.todos[0];
  const ui = await webUI(t, { model: source.model, url: widgetURL, interceptRpc: loseFirstConversion() });

  assert.equal(ui.query(meetingHeading), null);
  await ui.click(slot(1));
  await ui.click(`.tw-todo-draw-controls ${convert}`);
  enterDescription(ui, '确认验收结果');
  await submitCommunication(ui);
  const meetingId = task(ui, id).meetingId;
  assert.equal(meeting(ui, meetingId).description, '确认验收结果');
  assert.equal(ui.element('#tw-editor').hidden, false);
  enterDescription(ui, '确认验收结果及后续安排');
  await ui.click('#tw-editor [data-action="retry-save"]');
  const conversions = ui.commands().filter(command => command.type === 'todo.meeting.convert');
  assert.equal(conversions.length, 2);
  assert.equal(conversions[0].id, conversions[1].id);
  assert.equal(ui.model().todos.length, 1);
  assert.equal(ui.model().todoSlots.A[1], null);
  assert.equal(ui.element(slot(1)).hasAttribute('data-todo-id'), false);
  assert.equal(ui.element('#tw-editor').hidden, false);
  assert.equal(ui.element(descriptionSelector).value, '确认验收结果及后续安排');
  assert.equal(ui.query(meetingTimeForm), null);
  assert.match(ui.element(`${formSelector} button[type="submit"]`).textContent.trim(), /保存/);
  assert.equal(ui.element('#tw-retry-save').hidden, true);
  assert.equal(ui.query('#tw-editor [data-action="retry-save"]'), null);
  const notice = ui.element('#tw-editor-notice');
  assert.equal(notice.hidden, false);
  assert.match(notice.textContent, /上次保存已确认。点击保存可提交当前修改。/);
  assert.equal(meeting(ui, meetingId).description, '确认验收结果', 'the newer draft is still unsaved');
  await submitCommunication(ui);
  assert.equal(meeting(ui, meetingId).description, '确认验收结果及后续安排');
  assert.match(ui.element('#tw-feedback').textContent, /已保存内容/);
  const save = ui.commands().at(-1);
  assert.deepEqual([save.type, save.payload], ['todo.meeting.update', { meetingId, title: '准备验收', description: '确认验收结果及后续安排' }]);
  assert.equal(ui.query(formSelector), null);
  assert.equal(ui.element(skipMeetingTime).textContent, '稍后填写');
  await ui.click(skipMeetingTime);
  assert.equal(ui.element('#tw-editor').hidden, true);
  assert.equal(meeting(ui, meetingId).meetingTime, undefined);
  assert.equal(ui.commands().length, 3);
  assert.equal(ui.query(`${nextStepForm},#tw-todo-next-step-form,[data-action="todo-next-reopen"]`), null);
  assert.equal(ui.query(meetingHeading), null);
  assert.equal(ui.query('#tw-todo-notices-heading'), null);
});
