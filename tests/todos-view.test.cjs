'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const fs = require('node:fs');
const path = require('node:path');
const Todos = require('../apps/web/todos.js');
const TodoEvents = require('../apps/web/todo-events.js');

const item = (id, values = {}) => ({ id, owner: 'A', title: id, note: '', completed: false, ...values });

test('todo random draws only own active unfinished tasks and permits independent repeated choices', () => {
  const model = { todos: [item('a'), item('b'), item('done', { completed: true }), item('deleted', { deletedAt: '2026-11-23' }), item('private', { owner: 'B' })] };
  const before = JSON.stringify(model);
  assert.equal(Todos.choose(model, 'A', '', () => 0).id, 'a');
  assert.equal(Todos.choose(model, 'A', '', () => 0.999).id, 'b');
  assert.equal(Todos.choose(model, 'A', 'a', () => 0).id, 'a');
  assert.equal(Todos.choose(model, 'A', 'b', () => 0.999).id, 'b');
  assert.equal(Todos.choose({ todos: [item('a')] }, 'A', 'a', () => 0).id, 'a');
  assert.equal(Todos.choose({ todos: [item('done', { completed: true })] }, 'A', ''), null);
  assert.equal(Todos.choose({}, 'A', ''), null);
  assert.equal(JSON.stringify(model), before);
});

test('weighted draws use exact cumulative intervals and include the previous item at full weight', () => {
  const model = { todos: [item('legacy'), item('three', { weight: 3 }), item('six', { weight: 6 }), item('done', { weight: 100, completed: true }), item('partner', { weight: 100, owner: 'B' }), item('deleted', { weight: 100, deletedAt: '2026-11-23' })] };
  const before = JSON.stringify(model);
  for (const [sample, expected] of [[0, 'legacy'], [0.09999999999999999, 'legacy'], [0.1, 'three'], [0.39999999999999997, 'three'], [0.4, 'six'], [0.9999999999999999, 'six']]) {
    assert.equal(Todos.choose(model, 'A', expected, () => sample).id, expected, `sample=${sample}`);
  }
  assert.equal(JSON.stringify(model), before);
  // Two equal weights split the interval equally, even at the allowed maximum.
  const equal = { todos: [item('a', { weight: 100 }), item('b', { weight: 100 })] };
  assert.equal(Todos.choose(equal, 'A', 'a', () => 0.499).id, 'a');
  assert.equal(Todos.choose(equal, 'A', 'b', () => 0.5).id, 'b');
  assert.equal(Todos.choose(model, 'A', 'three', () => 0, ['legacy', 'six']).id, 'three');
  assert.equal(Todos.choose(model, 'A', 'three', () => 0.999, ['legacy', 'six']).id, 'three');
  assert.equal(Todos.choose(model, 'A', 'three', () => 0, ['legacy', 'three', 'six']), null);
});

test('weighted draws reject invalid configuration and invalid random samples instead of changing probabilities', () => {
  for (const weight of [0, -1, 101, 1.5, '3', NaN, Infinity]) assert.throws(() => Todos.choose({ todos: [item('bad', { weight })] }, 'A', '', () => 0));
  for (const sample of [-0.1, 1, NaN, Infinity, '0.5']) assert.throws(() => Todos.choose({ todos: [item('one')] }, 'A', '', () => sample));
});

test('todo list and selected result escape user text and exclude partner and deleted records', () => {
  const model = { todos: [item('own', { title: '<img src=x onerror=alert(1)>', note: '<script>bad()</script>' }), item('other', { owner: 'B', title: 'OTHER_PRIVATE' }), item('deleted', { deletedAt: '2026-11-23', title: 'DELETED_PRIVATE' }), item('done', { completed: true, completedAt: '2026-11-24T01:00:00Z' })] };
  const html = Todos.html(model, { actor: 'A', selectedId: 'own', today: '2026-11-24' });
  const doc = new JSDOM(html).window.document;
  assert.equal(doc.querySelectorAll('article[data-todo-id]').length, 2);
  assert.equal(doc.querySelectorAll('img,script').length, 0);
  assert.match(doc.querySelector('#tw-todo-choice').textContent, /<img src=x/);
  assert.doesNotMatch(doc.body.textContent, /OTHER_PRIVATE|DELETED_PRIVATE/);
  assert.equal(doc.querySelector('.tw-todo-draw-controls [data-action="todo-toggle"]').dataset.id, 'own');
  assert.equal(doc.querySelector('[data-action="todo-random"]').disabled, false);
});

test('empty and completed states disable drawing and stale selected completed tasks disappear', () => {
  for (const model of [{}, { todos: [item('done', { completed: true })] }]) {
    const doc = new JSDOM(Todos.html(model, { actor: 'A', selectedId: 'done' })).window.document;
    assert.equal(doc.querySelector('[data-action="todo-random"]').disabled, true);
    assert.equal(doc.querySelector('.tw-todo-draw-controls [data-action="todo-toggle"]'), null);
    assert.ok(doc.querySelector('[data-action="todo-add"]'));
  }
});

test('todo forms preserve values and trim valid input while rejecting invalid text', () => {
  const todo = item('quote"', { title: '<读书>', note: '第一章\n第二章' });
  const doc = new JSDOM(Todos.formHTML(todo)).window.document, form = doc.querySelector('form');
  assert.equal(form.elements.namedItem('todoId').value, 'quote"');
  assert.equal(form.elements.namedItem('title').value, '<读书>');
  assert.equal(form.elements.namedItem('note').value, '第一章\n第二章');
  assert.equal(form.elements.namedItem('weight').value, '1');
  assert.equal(form.elements.namedItem('weight').min, '1');
  assert.equal(form.elements.namedItem('weight').max, '100');
  assert.equal(form.elements.namedItem('weight').step, '1');
  assert.deepEqual(Todos.readForm({ title: '  读书  ', note: ' 提示\n第二行 ' }), { title: '读书', note: '提示\n第二行', weight: 1 });
  assert.deepEqual(Todos.readForm({ title: '读书', weight: '100' }), { title: '读书', note: '', weight: 100 });
  const weighted = new JSDOM(Todos.formHTML(item('weighted', { weight: 12 }))).window.document;
  assert.equal(weighted.querySelector('[name="weight"]').value, '12');
  for (const weight of ['', ' ', '0', '-1', '101', '1.5', 'bad', NaN, Infinity, null, true, false]) assert.throws(() => Todos.readForm({ title: '读书', weight }));
  for (const values of [{ title: '' }, { title: 'x'.repeat(121) }, { title: '读书', note: 'x'.repeat(2001) }, { title: 'bad\u0000' }]) assert.throws(() => Todos.readForm(values));
  const deletion = new JSDOM(Todos.deleteFormHTML(todo)).window.document;
  assert.match(deletion.querySelector('p').textContent, /<读书>/);
  assert.equal(deletion.querySelector('#tw-todo-delete-form button[type="submit"]').textContent, '确认删除');
});

test('compact todo keeps four slots and essential controls without full-page chrome', () => {
  const model = { todos: [item('current', { title: '<当前任务>', note: '任务提示', weight: 7 }), item('later', { title: 'OTHER_UNFINISHED' }), item('done', { title: 'COMPLETED_TASK', completed: true }), item('partner', { title: 'PARTNER_PRIVATE', owner: 'B' })] };
  const options = { actor: 'A', selectedId: 'current', compact: true, reportNow: Date.parse('2026-11-24T02:00:00Z') };
  assert.equal(Todos.html(model, options), Todos.drawHTML(model, options));
  const doc = new JSDOM(Todos.html(model, options)).window.document;
  assert.equal(doc.body.children.length, 1);assert.equal(doc.body.firstElementChild.classList.contains('tw-todo-draw'), true);
  assert.equal(doc.body.firstElementChild.getAttribute('aria-label'), '进行中待办');
  assert.equal(doc.querySelector('.tw-todo-draw-top'), null);
  const current = doc.querySelector('#tw-todo-choice [data-todo-id]');
  const placeholder = current.firstElementChild;
  assert.ok(placeholder.matches('span.tw-todo-slot-time[aria-hidden="true"]'));
  assert.equal(placeholder.textContent.trim(), '');
  assert.ok(placeholder.nextElementSibling.matches('strong.tw-todo-slot-title'));
  assert.equal(placeholder.nextElementSibling.textContent, '<当前任务>');
  assert.equal(current.getAttribute('aria-label'), '第 1 格，<当前任务>');
  assert.equal(current.querySelector('.tw-todo-slot-number'), null);
  assert.equal(doc.querySelector('[data-todo-drag-handle][data-slot="0"]').getAttribute('aria-label'), '拖动第 1 格');
  assert.equal(doc.querySelector('#tw-todo-choice .tw-todo-weight'), null);
  assert.equal(doc.querySelector('.tw-todo-draw-controls [data-action="todo-toggle"]').dataset.id, 'current');
  assert.equal(doc.querySelector('.tw-todo-widget-footer [data-action="todo-manage"]').textContent, '任务管理器');
  assert.deepEqual([...doc.querySelectorAll('.tw-todo-draw-controls button')].map(button => button.dataset.action), ['todo-random', 'todo-pick', 'todo-start', 'todo-toggle', 'todo-to-meeting', 'todo-to-notice']);
  assert.equal(doc.querySelector('[data-action="todo-to-meeting"]').dataset.id, 'current');
  assert.equal(doc.querySelector('[data-action="todo-to-notice"]').dataset.id, 'current');
  assert.equal(doc.querySelector('[data-action="todo-add"],[data-action="sign-out"]'), null);
  assert.equal(doc.querySelector('.tw-todo-list,.tw-todo-completed,.tw-todos-heading,#tw-todo-meetings,#tw-todo-notices,[data-action="todo-widget"]'), null);
  assert.doesNotMatch(doc.body.textContent, /OTHER_UNFINISHED|COMPLETED_TASK|PARTNER_PRIVATE|四件正在做的事|正在选择第|未完成待办|始终置顶/);
  assert.equal(doc.querySelector('#tw-todo-choice [data-todo-id] .tw-todo-slot-title').children.length, 0);
  assert.equal(doc.querySelectorAll('[data-action="todo-slot"]').length, 4);
  const slotTools = doc.querySelector('.tw-todo-draw-compact .tw-todo-slot-tools');
  assert.equal(slotTools.firstElementChild.id, 'tw-todo-clock-control');
  assert.deepEqual([...slotTools.querySelectorAll('button')].map(button => [button.dataset.action, button.textContent]), [
    ['todo-clock-out', '下工'], ['todo-slot-add', '增加格子'],
  ]);
  assert.equal(doc.querySelector('#tw-todo-report,[data-action="todo-break-toggle"],.tw-todo-clock-status'), null);
  assert.equal(doc.querySelector('[data-action="todo-edit"],[data-action="todo-clear"]'), null);
});

test('meetings and notices stay private, have separate completion controls and retain the original timeline record', () => {
  const createdAt = '2026-11-27T01:00:00Z';
  const model = { todoEvents: [{ id: 'event', owner: 'A', title: '项目进展' }], todos: [
    item('pending'),
    item('done', { completed: true, completedAt: createdAt }),
    item('prepare', { title: '准备评审', eventId: 'event', startedAt: '2026-11-27T00:00:00Z', completedAt: createdAt, completed: true,
      communication: { kind: 'meeting', createdAt, description: '<b>对齐目标</b>\n确认方案' } }),
    item('finished', { completed: true, communication: { kind: 'meeting', createdAt, description: '结束会议', completedAt: '2026-11-27T02:00:00Z' } }),
    item('announce', { completed: true, completedAt: createdAt, communication: { kind: 'notice', createdAt, description: '分享进展' } }),
    item('announced', { completed: true, communication: { kind: 'notice', createdAt, description: '已经同步', completedAt: '2026-11-27T02:00:00Z' } }),
    item('private', { owner: 'B', completed: true, communication: { kind: 'meeting', createdAt, description: 'PARTNER_PRIVATE_MEETING' } }),
  ] };
  const options = { selectedId: 'pending', today: '2026-11-27', reportNow: Date.parse('2026-11-27T03:00:00Z') };
  const doc = new JSDOM(Todos.html(model, options)).window.document;
  const section = doc.querySelector('#tw-todo-meetings');
  assert.equal(section.parentElement.nextElementSibling.className, 'tw-todo-list');
  assert.equal(section.querySelector('h3').tabIndex, -1);
  const pending = section.querySelector('[data-communication-id="prepare"]');
  assert.match(pending.textContent, /准备评审[\s\S]*项目进展[\s\S]*<b>对齐目标<\/b>\n确认方案/);
  assert.equal(pending.querySelector('b'), null);
  assert.equal(pending.querySelector('[data-action="todo-meeting-edit"]').dataset.id, 'prepare');
  assert.equal(pending.querySelector('[data-action="todo-meeting-toggle"]').textContent, '完成会议');
  assert.equal(section.querySelector('[data-communication-id="finished"]'), null);
  const completed = doc.querySelector('.tw-todo-completed [data-meeting-id="finished"]');
  assert.equal(completed.querySelector('[data-action="todo-meeting-toggle"]').textContent, '恢复会议');
  assert.equal(completed.querySelector('[data-action="todo-meeting-delete"]').textContent, '删除');
  assert.doesNotMatch(section.textContent, /PARTNER_PRIVATE_MEETING/);
  const notices = section.nextElementSibling;
  assert.equal(notices.id, 'tw-todo-notices');
  assert.equal(notices.querySelector('h3').tabIndex, -1);
  assert.match(notices.querySelector('[data-communication-id="announce"]').textContent, /分享进展[\s\S]*标记已周知[\s\S]*编辑内容/);
  const completedNotices = notices.querySelector('[data-todo-communication-completed="notice"]');
  assert.equal(completedNotices.open, false);
  assert.equal(completedNotices.querySelector('[data-action="todo-communication-toggle"]').textContent, '恢复待周知');
  const original = doc.querySelector('.tw-todo-completed [data-todo-id="prepare"]');
  assert.match(original.textContent, /已转会议/);
  assert.match(doc.querySelector('.tw-todo-completed [data-todo-id="announce"]').textContent, /已转周知/);
  assert.equal(original.querySelector('[data-action="todo-to-meeting"],[data-action="todo-to-notice"],[data-action="todo-toggle"],[data-action="todo-delete"]'), null);
  assert.ok(original.querySelector('[data-action="todo-edit"]'));
  assert.ok(original.querySelector('[data-action="todo-adjust-start"]'));
  assert.equal(doc.querySelector('.tw-todo-list [data-action="todo-to-meeting"]').dataset.id, 'pending');
  assert.equal(doc.querySelector('.tw-todo-list [data-action="todo-to-notice"]').dataset.id, 'pending');
  assert.equal(doc.querySelector('.tw-todo-completed [data-todo-id="done"] [data-action="todo-to-meeting"]').dataset.id, 'done');
  assert.match(doc.querySelector('#tw-todo-report-details').value, /准备评审/);
  assert.doesNotMatch(doc.querySelector('#tw-todo-report-details').value, /对齐目标|结束会议|分享进展/);
});

test('inline completions follow the selected Beijing date while all history keeps every completion', () => {
  const now = Date.parse('2026-11-05T04:00:00Z');
  const model = { todos: [
    item('previous', { completed: true, completedAt: '2026-11-04T15:59:59Z' }),
    item('latest', { completed: true, completedAt: '2026-11-05T03:30:00Z' }),
    item('missing-time', { completed: true }),
    item('midnight', { completed: true, completedAt: '2026-11-04T16:00:00Z' }),
    item('partner', { owner: 'B', completed: true, completedAt: '2026-11-05T02:00:00Z' }),
    item('deleted', { completed: true, completedAt: '2026-11-05T01:00:00Z', deletedAt: '2026-11-05T02:00:00Z' }),
    item('unfinished'),
  ] };
  const ids = root => [...root.querySelectorAll('[data-todo-id]')].map(row => row.dataset.todoId);
  const render = reportDate => new JSDOM(Todos.html(model, { reportDate, reportNow: now })).window.document;

  const main = render();
  const today = main.querySelector('.tw-todo-completed');
  assert.ok(today);
  assert.equal(today.matches('details'), false);
  assert.match(today.querySelector('h3').textContent, /^今日已完成/);
  assert.deepEqual(ids(today), ['latest', 'midnight']);
  assert.equal(main.querySelector('#tw-todo-report').dataset.date, '2026-11-05');
  assert.equal(main.querySelector('.tw-todo-events-completed'), null);

  const previous = render('2026-11-04');
  assert.equal(previous.querySelector('#tw-todo-report').dataset.date, '2026-11-04');
  const dated = previous.querySelector('.tw-todo-completed');
  assert.match(dated.querySelector('h3').textContent, /^2026-11-04 已完成/);
  assert.deepEqual(ids(dated), ['previous']);
  const empty = render('2026-11-03').querySelector('.tw-todo-completed');
  assert.match(empty.querySelector('h3').textContent, /^2026-11-03 已完成/);
  assert.equal(empty.querySelector('.tw-todo-completed-empty').textContent, '这天没有完成的待办。');
  assert.deepEqual(ids(empty), []);

  const eventView = new JSDOM(TodoEvents.html(model, { weekStart: '2026-10-26', today: '2026-11-05' })).window.document;
  const history = eventView.querySelector('.tw-todo-events-completed');
  assert.equal(eventView.querySelector('.tw-todo-events').lastElementChild, history);
  assert.equal(history.open, false);
  assert.match(history.querySelector('summary').textContent, /全部已完成待办 · 4 件/);
  assert.deepEqual(ids(history), ['midnight', 'latest', 'previous', 'missing-time']);
  const rails = history.querySelectorAll('.tw-todo-history');
  assert.equal(rails.length, 1);
  const groups = [...rails[0].querySelectorAll('details.tw-todo-history-day[data-completed-day]')];
  assert.deepEqual(groups.map(group => [group.dataset.completedDay, group.open, ids(group)]), [
    ['2026-11-05', true, ['midnight', 'latest']],
    ['2026-11-04', false, ['previous']],
    ['', false, ['missing-time']],
  ]);
  assert.match(groups[0].querySelector('summary.tw-todo-history-date').textContent, /2026-11-05[\s\S]*2 件/);
  assert.match(groups[1].querySelector('summary.tw-todo-history-date').textContent, /2026-11-04[\s\S]*1 件/);
  assert.match(groups[2].querySelector('summary.tw-todo-history-date').textContent, /未记录完成时间[\s\S]*1 件/);
  assert.equal(groups[0].querySelector('.tw-todo-history-date time').dateTime, '2026-11-05');
  assert.deepEqual([...rails[0].querySelectorAll('time.tw-todo-history-time')].map(clock => [clock.dateTime, clock.textContent]), [
    ['2026-11-04T16:00:00Z', '00:00'], ['2026-11-05T03:30:00Z', '11:30'], ['2026-11-04T15:59:59Z', '23:59'],
  ]);
  assert.equal(groups.at(-1).querySelector('time'), null);
  assert.equal(rails[0].querySelector('article button,article summary,.tw-todo-history-actions'), null);
});

test('standalone meetings use their own completion date in history and appear beside tasks and child events', () => {
  const previous = '2026-11-23', date = '2026-11-24';
  const at = (day, time) => `${day}T${time}:00+08:00`;
  const meeting = (id, values) => ({ id, owner: 'A', title: id, eventId: 'main', description: '不进入日报的议程',
    createdAt: at(previous, '10:00'), ...values });
  const linked = meeting('linked', { sourceTodoId: 'source', title: '独立会议标题', completedAt: at(date, '00:10') });
  const standalone = meeting('standalone', { completedAt: at(date, '06:30') });
  const pending = meeting('pending-meeting', { createdAt: at(date, '07:00') });
  const child = { id: 'child', owner: 'A', title: '子事件', parentId: 'main', createdAt: at(date, '07:30') };
  const source = item('source', { eventId: 'main', completed: true, completedAt: at(previous, '23:50'), meetingId: linked.id,
    communication: { kind: 'meeting', createdAt: at(previous, '23:50'), completedAt: at(date, '00:15'), description: '旧会议副本' } });
  const followUp = item('follow-up', { eventId: 'main', createdAt: at(date, '06:45'), followUpOfMeeting: standalone.id });
  const model = {
    todoEvents: [{ id: 'main', owner: 'A', title: '主事件' }, child], todos: [source, followUp],
    todoMeetings: [linked, standalone, pending, meeting('partner', { owner: 'B', eventId: undefined, completedAt: at(date, '06:45') })],
  };
  assert.deepEqual(Todos.meetingEntries(model, 'A'), [linked, standalone, pending]);
  assert.equal(Todos.findMeeting(model, 'A', 'source'), null);
  assert.equal(Todos.findMeeting(model, 'A', 'partner'), null);
  assert.equal(Todos.findMeeting(model, 'A', linked.id), linked);

  const ids = root => [...root.querySelectorAll('article[data-todo-id],article[data-meeting-id]')]
    .map(row => row.dataset.meetingId ?? row.dataset.todoId);
  const render = reportDate => new JSDOM(Todos.html(model, {
    today: date, reportDate, reportNow: Date.parse(at(date, '10:00')),
  })).window.document;
  const today = render(date), yesterday = render(previous);
  const todayCompleted = today.querySelector('.tw-todo-completed');
  assert.deepEqual(ids(todayCompleted), [standalone.id, linked.id]);
  const linkedRow = todayCompleted.querySelector(`[data-meeting-id="${linked.id}"]`);
  assert.equal(linkedRow.querySelector('h4').textContent, '独立会议标题');
  assert.equal(linkedRow.querySelector('.tw-todo-communication-status').textContent, '会议');
  assert.equal(linkedRow.querySelector('.tw-todo-event-tag').textContent, '主事件');
  assert.ok(linkedRow.querySelector('[data-action="todo-meeting-delete"]'));
  assert.equal(today.querySelector('#tw-todo-meetings [data-meeting-id="linked"]'), null);
  assert.equal(linkedRow.querySelector('time').dateTime, linked.completedAt);
  assert.deepEqual(ids(yesterday.querySelector('.tw-todo-completed')), [source.id]);
  assert.match(yesterday.querySelector('.tw-todo-completed [data-todo-id="source"]').textContent, /已转会议/);
  assert.doesNotMatch(today.querySelector('#tw-todo-report-details').value, /独立会议标题|standalone/);
  assert.match(today.querySelector('#tw-todo-report-text').value, /- 下一步｜follow-up/);
  assert.doesNotMatch(today.querySelector('#tw-todo-report-text').value, /议程|partner/);

  const events = new JSDOM(TodoEvents.html(model, { today: date, openEventIds: new Set(['main']) })).window.document;
  const entries = [...events.querySelector('.tw-todo-events-entries').children];
  assert.deepEqual(entries.map(row => row.dataset.eventTodoId ?? row.dataset.meetingId ?? row.querySelector('[data-action="todo-event-open"]').dataset.id),
    [source.id, linked.id, standalone.id, followUp.id, pending.id, child.id]);
  assert.match(entries[1].textContent, /会议已完成[\s\S]*00:10 完成/);
  assert.match(entries[4].textContent, /会议待完成[\s\S]*07:00 创建/);
  const history = events.querySelector('.tw-todo-events-completed');
  assert.match(history.querySelector('summary').textContent, /全部已完成事项 · 3 件/);
  assert.deepEqual(ids(history.querySelector(`[data-completed-day="${date}"]`)), [linked.id, standalone.id]);
  assert.deepEqual(ids(history.querySelector(`[data-completed-day="${previous}"]`)), [source.id]);
  assert.equal(history.querySelector('article button'), null);
});

test('finished meetings use their actual end time while scheduled meetings enter reports only after their range ends', () => {
  const yesterday = '2026-11-23', today = '2026-11-24';
  const at = (day, time) => `${day}T${time}:00+08:00`;
  const meeting = (id, values) => ({ id, owner: 'A', title: id, eventId: 'event', createdAt: at(yesterday, '15:00'), ...values });
  const range = (startAt, endAt) => ({ startAt, endAt });
  const migrated = meeting('new-record', { completedAt: at(today, '09:00'),
    meetingTime: range(at(yesterday, '23:20'), at(yesterday, '23:50')) });
  const timeless = meeting('untimed', { completedAt: at(today, '06:00') });
  const scheduled = meeting('scheduled', { meetingTime: range(at(today, '09:30'), at(today, '10:30')) });
  const original = item('old-embedded', { eventId: 'event', completed: true, completedAt: at(yesterday, '16:00'), communication: {
    kind: 'meeting', createdAt: at(yesterday, '16:00'), completedAt: at(yesterday, '17:00'), description: '议程',
    meetingTime: range(at(yesterday, '23:40'), at(today, '00:20')),
  } });
  const model = { todoEvents: [{ id: 'event', owner: 'A', title: '相关事件' }],
    todoMeetings: [migrated, timeless, scheduled], todos: [original] };
  const before = structuredClone(model);
  assert.equal(Todos.findMeeting(model, 'A', migrated.id).completedAt, migrated.meetingTime.endAt);
  assert.equal(Todos.findMeeting(model, 'A', original.id).completedAt, original.communication.meetingTime.endAt);
  assert.equal(Todos.findMeeting(model, 'A', timeless.id).completedAt, timeless.completedAt);
  assert.equal(Todos.findMeeting(model, 'A', scheduled.id).completedAt, undefined);

  const render = (reportDate, now) => new JSDOM(Todos.html(model, { today, reportDate, reportNow: Date.parse(at(today, now)) })).window.document;
  const completionIds = doc => [...doc.querySelectorAll('.tw-todo-completed article[data-meeting-id]')].map(row => row.dataset.meetingId);
  const current = render(today, '10:00');
  assert.deepEqual(completionIds(current), [timeless.id, original.id]);
  assert.deepEqual(completionIds(render(yesterday, '10:00')), [migrated.id]);
  assert.equal(current.querySelector('.tw-todo-lane-task [data-meeting-id="scheduled"]'), null);
  assert.doesNotMatch(current.querySelector('#tw-todo-report-text').value, /会议｜scheduled/);
  assert.equal(current.querySelector('.tw-todo-time-total dd').textContent, '20 分钟');
  const atEnd = render(today, '10:30');
  assert.match(atEnd.querySelector('#tw-todo-report-details').value, /09:30 – 10:30  scheduled/);
  assert.equal(atEnd.querySelector('.tw-todo-time-total dd').textContent, '1 小时 20 分钟');
  assert.deepEqual(completionIds(atEnd), [timeless.id, original.id]);

  const events = new JSDOM(TodoEvents.html(model, { today, openEventIds: new Set(['event']) })).window.document;
  const archived = (date, id) => events.querySelector(`.tw-todo-events-completed [data-completed-day="${date}"] [data-meeting-id="${id}"]`);
  assert.equal(archived(yesterday, migrated.id).querySelector('time').dateTime, migrated.meetingTime.endAt);
  assert.equal(archived(today, original.id).querySelector('time').dateTime, original.communication.meetingTime.endAt);
  assert.equal(archived(today, migrated.id), null);
  assert.equal(events.querySelector('.tw-todo-events-entries [data-meeting-id="new-record"] time').dateTime, migrated.meetingTime.endAt);
  assert.deepEqual(model, before);
});

test('daily report uses Beijing dates, shows older starts accurately and excludes unstarted or private tasks', () => {
  const model = { todos: [
    item('old', { title: '昨天做完', startedAt: '2026-11-23T12:00:00Z', completedAt: '2026-11-23T15:59:59Z', completed: true }),
    item('late', { title: '当天完成', startedAt: '2026-11-24T02:30:00Z', completedAt: '2026-11-24T03:00:00Z', completed: true }),
    item('midnight', { title: '<跨午夜>', startedAt: '2026-11-23T15:00:00Z', completedAt: '2026-11-23T16:00:00Z', completed: true }),
    item('legacy', { title: '只记了完成', completedAt: '2026-11-24T03:30:00Z', completed: true }),
    item('active', { title: '正在写', startedAt: '2026-11-24T02:45:00Z' }),
    item('carry', { title: '前几天开始的任务', startedAt: '2026-11-21T04:00:00Z' }),
    item('assigned', { title: '只选中' }),
    item('hidden', { title: '对方的事', owner: 'B', startedAt: '2026-11-24T04:00:00Z' }),
    item('deleted', { title: '已删待办', startedAt: '2026-11-24T04:00:00Z', deletedAt: '2026-11-24T05:00:00Z' }),
  ], todoSlots: { A: [{ todoId: 'assigned', selectedAt: '2026-11-24T02:00:00Z' }, { todoId: 'carry', selectedAt: '2026-11-21T04:00:00Z' }, null, null] } };
  const doc = new JSDOM(Todos.html(model, { actor: 'A', today: '2026-11-24', reportNow: Date.parse('2026-11-24T04:00:00Z') })).window.document;
  const report = doc.querySelector('#tw-todo-report');
  assert.deepEqual([...report.querySelectorAll('li strong')].map(row => row.textContent), ['<跨午夜>', '当天完成', '正在写', '只记了完成', '前几天开始的任务']);
  assert.equal(report.querySelector('.tw-todo-report-carry li time').textContent,'2026-11-21 12:00');
  assert.equal(doc.querySelector('[data-slot="1"] time').textContent,'11-21 12:00 起');
  assert.equal(report.querySelector('#tw-todo-report-text').value, [
    '2026-11-24 工作日报', '', '全天记录耗时 · 12 小时（暂计）', '已扣除休息，跨事件重叠的时段只计一次。', '', '工作进展', '',
    '其他事项 · 12 小时（暂计）', '- 已完成｜<跨午夜>', '- 已完成｜当天完成', '- 已完成｜只记了完成', '- 进行中｜正在写', '- 进行中｜前几天开始的任务',
  ].join('\n'));
  assert.equal(report.querySelector('#tw-todo-report-details').value, [
    '时间明细', '- 00:00  <跨午夜>（已完成 · 2026-11-23 23:00 开始）',
    '- 10:30 – 11:00  当天完成（已完成）', '- 10:45 起  正在写（进行中）', '- 11:30  只记了完成（已完成 · 未记录开始时间）',
    '', '跨天进行中', '- 2026-11-21 12:00  前几天开始的任务（进行中）',
  ].join('\n'));
  assert.equal(report.querySelector('li strong').children.length, 0);
  const compact = new JSDOM(Todos.html(model, { actor: 'A', compact: true, reportDate: '2026-11-24' })).window.document;
  assert.equal(compact.querySelector('#tw-todo-report,[data-action="todo-record-completed"]'), null);
});

test('timeline keeps time order and copies the shared event name across today and carryover rows', () => {
  const event = { id: 'release', owner: 'A', title: '版本发布 <预演>' };
  const model = { todoEvents: [event, { id: 'private', owner: 'B', title: '对方事件' }], todos: [
    item('late', { title: '确认上线', eventId: event.id, completed: true, completedAt: '2026-11-24T03:00:00Z' }),
    item('between', { title: '回复消息', startedAt: '2026-11-24T02:00:00Z', eventId: 'private' }),
    item('early', { title: '核对清单', eventId: event.id, startedAt: '2026-11-24T01:00:00Z', completed: true, completedAt: '2026-11-24T01:30:00Z' }),
    item('carry', { title: '跟进准备', eventId: event.id, startedAt: '2026-11-22T02:00:00Z' }),
  ] };
  const { document } = new JSDOM(Todos.html(model, { actor: 'A', today: '2026-11-24', reportNow: Date.parse('2026-11-24T04:00:00Z'), reportView: 'details' })).window;
  const report = document.querySelector('#tw-todo-report');
  assert.deepEqual([...report.querySelectorAll(':scope > ol li')].map(row => [row.querySelector('strong').textContent, row.querySelector('.tw-todo-event-tag')?.textContent]), [
    ['核对清单', event.title], ['回复消息', undefined], ['确认上线', event.title],
  ]);
  assert.equal(report.querySelector('.tw-todo-report-carry .tw-todo-event-tag').textContent, event.title);
  assert.equal(report.querySelector('.tw-todo-event-tag').children.length, 0);
  assert.match(report.querySelector('#tw-todo-report-text').value, /工作进展\n\n版本发布 <预演> · 12 小时（暂计）\n- 已完成｜核对清单\n- 已完成｜确认上线\n- 进行中｜跟进准备\n\n其他事项 · 2 小时（暂计）\n- 进行中｜回复消息$/);
  assert.equal(report.querySelector('#tw-todo-report-details').value, [
    '时间明细', '- 09:00 – 09:30  核对清单［版本发布 <预演>］（已完成）', '- 10:00 起  回复消息（进行中）',
    '- 11:00  确认上线［版本发布 <预演>］（已完成 · 未记录开始时间）', '', '跨天进行中', '- 2026-11-22 10:00  跟进准备［版本发布 <预演>］（进行中）',
  ].join('\n'));
  const chart = new JSDOM(Todos.html(model, { actor: 'A', reportDate: '2026-11-24', reportNow: Date.parse('2026-11-24T04:00:00Z') })).window.document;
  const carry = chart.querySelector('[data-todo-id="carry"].tw-todo-lane-caption');
  assert.ok(carry.parentElement.classList.contains('is-clipped-start'));
  assert.equal(carry.parentElement.querySelector('.tw-todo-lane-mark').getAttribute('aria-hidden'), 'true');
  assert.equal(carry.querySelector('.tw-todo-lane-caption-time').textContent, '跨天进行中');
  assert.match(carry.getAttribute('aria-label'), /2026-11-22 10:00 开始.*图中显示 00:00 至 12:00/);
});

test('swimlane headings include the full escaped event title', () => {
  const title = '从上线验证开始，逐项确认回退条件和影响范围 <b data-test="unsafe">& 复盘</b>';
  const model = {
    todoEvents: [{ id: 'release', owner: 'A', title }],
    todos: [item('verify', { eventId: 'release', startedAt: '2026-11-24T01:00:00Z' })],
  };
  const { document } = new JSDOM(Todos.html(model, {
    actor: 'A', reportDate: '2026-11-24', reportNow: Date.parse('2026-11-24T04:00:00Z'),
  })).window;
  const header = document.querySelector('.tw-todo-lanes-grid h4');
  assert.ok(header);
  assert.equal(header.textContent, title);
  assert.equal(header.title, title);
  assert.equal(header.querySelector('[data-test="unsafe"]'), null);
});

test('history shows each day of a task that completed later and places an exact midnight completion on the new day', () => {
  const event = { id: 'rollout', owner: 'A', title: '版本发布' };
  const model = { todoEvents: [event], todos: [
    item('across', { title:'跨日验证', eventId:event.id, startedAt:'2026-11-22T14:00:00Z', completedAt:'2026-11-23T17:00:00Z', completed:true }),
    item('midnight', { title:'午夜交接', eventId:event.id, startedAt:'2026-11-23T15:00:00Z', completedAt:'2026-11-23T16:00:00Z', completed:true }),
    item('point', { title:'只补录了完成', completedAt:'2026-11-23T18:00:00Z', completed:true }),
  ] };
  const render = reportDate => new JSDOM(Todos.html(model, {
    actor:'A', reportDate, reportNow:Date.parse('2026-11-25T04:00:00Z'),
  })).window.document;
  const first = render('2026-11-22');
  assert.match(first.querySelector('#tw-todo-report-text').value, /版本发布 · 2 小时\n- 进行中｜跨日验证/);
  assert.match(first.querySelector('#tw-todo-report-details').value, /22:00 – 24:00  跨日验证［版本发布］（延续至次日）/);
  const middle = render('2026-11-23');
  const carried = middle.querySelector('[data-todo-id="across"]');
  assert.equal(carried.parentElement.style.getPropertyValue('--span'), '100.0000%');
  assert.equal(carried.querySelector('.tw-todo-lane-caption-time').textContent, '00:00 – 24:00');
  assert.match(carried.getAttribute('aria-label'), /2026-11-24 01:00 完成.*图中显示 00:00 至 24:00/);
  assert.match(middle.querySelector('#tw-todo-report-details').value, /23:00 – 24:00  午夜交接［版本发布］（延续至次日）/);
  assert.equal(middle.querySelector('#tw-todo-report [data-todo-id="point"]'), null);
  const last = render('2026-11-24');
  assert.ok(last.querySelector('#tw-todo-report [data-todo-id="midnight"]').parentElement.classList.contains('is-point'));
  assert.match(last.querySelector('#tw-todo-report-text').value, /- 已完成｜午夜交接/);
  assert.match(last.querySelector('#tw-todo-report-details').value, /00:00  午夜交接［版本发布］（已完成/);
  assert.match(last.querySelector('#tw-todo-report-details').value, /02:00  只补录了完成（已完成 · 未记录开始时间）/);
});

test('overlapping tasks and adjacent tasks share a single column per event', () => {
  const done = (id, start, end, eventId) => item(id, { startedAt: start, completedAt: end, completed: true, eventId });
  const model = {
    todoEvents: [{ id: 'release', owner: 'A', title: '版本发布' }, { id: 'support', owner: 'A', title: '客户跟进' }],
    todos: [
      done('随记', undefined, '2026-11-24T01:00:00Z'),
      done('清单', '2026-11-24T01:05:00Z', '2026-11-24T02:30:00Z', 'release'),
      done('核对', '2026-11-24T01:30:00Z', '2026-11-24T02:00:00Z', 'release'),
      done('通知', '2026-11-24T02:30:00Z', '2026-11-24T03:00:00Z', 'release'),
      done('电话', '2026-11-24T01:30:00Z', '2026-11-24T02:00:00Z', 'support'),
      done('通报', '2026-11-24T02:49:00Z', '2026-11-24T02:50:00Z', 'support'),
    ],
  };
  const { document } = new JSDOM(Todos.html(model, { actor: 'A', reportDate: '2026-11-24', reportNow: Date.parse('2026-11-24T04:00:00Z') })).window;
  const lanes = [...document.querySelectorAll('#tw-todo-report .tw-todo-lane')];
  assert.deepEqual(lanes.map(lane => lane.querySelector('h4')?.textContent), ['版本发布', '客户跟进', undefined]);
  assert.equal(document.querySelector('.tw-todo-lane-axis .tw-todo-lane-label').textContent, '时间');
  assert.equal(document.querySelector('.tw-todo-lane-spans span').textContent, '09:00–11:00');
  assert.deepEqual([...document.querySelectorAll('.tw-todo-lane-tick')].map(tick => [tick.textContent,tick.style.getPropertyValue('--at')]), [['09:00','0.0000%'],['10:00','50.0000%'],['11:00','100.0000%']]);
  const release = lanes.find(lane => lane.querySelector('h4')?.textContent === '版本发布');
  const tracks = [...release.querySelectorAll('.tw-todo-lane-track')];
  assert.equal(tracks.length, 1);
  assert.deepEqual([...tracks[0].querySelectorAll('.tw-todo-lane-caption-title')].map(label => label.textContent), ['清单', '核对', '通知']);
  const overlap = tracks[0].querySelector('[data-todo-id="核对"]');
  assert.equal(overlap.parentElement.style.getPropertyValue('--start'), '25.0000%');
  assert.equal(overlap.parentElement.style.getPropertyValue('--span'), '25.0000%');
  assert.equal(overlap.querySelector('.tw-todo-lane-caption-time').textContent, '09:30 – 10:00');
  const overlaps = [...document.querySelectorAll('.tw-todo-lane-overlap')];
  assert.equal(overlaps.length, 1, 'touching intervals and overlap across two different lanes do not add marks');
  assert.equal(overlaps[0].parentElement, tracks[0]);
  assert.equal(overlaps[0].style.getPropertyValue('--start'), '25.0000%');
  assert.equal(overlaps[0].style.getPropertyValue('--span'), '25.0000%');
  const brief = document.querySelector('[data-todo-id="通报"]');
  assert.ok(!brief.parentElement.classList.contains('is-point'));
  assert.equal(brief.querySelector('.tw-todo-lane-caption-time').textContent, '10:49 – 10:50');
  assert.equal(lanes.at(-1).getAttribute('aria-label'), '未关联事件');
  const point = lanes.at(-1).querySelector('.is-point');
  assert.equal(point.querySelector('.tw-todo-lane-caption-time').textContent, '09:00 完成');
  assert.equal(document.querySelector('[data-view="lanes"]').getAttribute('aria-pressed'), 'true');
});

test('rest gaps merge by selected date and owner, and work stats union overlapping tasks before subtracting rest', () => {
  const completed = (id, eventId, start, end) => item(id, { eventId, startedAt: start, completedAt: end, completed: true });
  const model = {
    todoEvents: [{ id: 'release', owner: 'A', title: '版本发布' }, { id: 'review', owner: 'A', title: '评审' }],
    todos: [
      completed('check', 'release', '2026-11-24T01:00:00Z', '2026-11-24T02:20:00Z'),
      completed('audit', 'release', '2026-11-24T01:35:00Z', '2026-11-24T02:50:00Z'),
      completed('draft', 'review', '2026-11-24T02:00:00Z', '2026-11-24T03:15:00Z'),
      completed('legacy', undefined, undefined, '2026-11-24T01:40:00Z'),
    ],
    todoBreaks: [
      { id: 'first', owner: 'A', date: '2026-11-24', start: '09:15', end: '09:45' },
      { id: 'second', owner: 'A', date: '2026-11-24', start: '09:30', end: '10:15' },
      { id: 'not-work', owner: 'A', date: '2026-11-24', start: '12:00', end: '13:00' },
      { id: 'partner', owner: 'B', date: '2026-11-24', start: '09:00', end: '11:00' },
      { id: 'different-day', owner: 'A', date: '2026-11-23', start: '09:00', end: '11:00' },
    ],
  };
  const doc = new JSDOM(Todos.html(model, { actor: 'A', reportDate: '2026-11-24', reportNow: Date.parse('2026-11-24T06:00:00Z') })).window.document;
  const grid = doc.querySelector('.tw-todo-lanes-grid');
  assert.deepEqual([grid.dataset.rangeStart, grid.dataset.rangeEnd], ['540', '780']);
  assert.equal(grid.querySelector('.tw-todo-lane-break'), null);
  assert.equal(grid.style.getPropertyValue('--lane-plot-height'), '152px');
  assert.deepEqual([...grid.querySelectorAll('.tw-todo-break-cut')].map(mark => [mark.textContent, mark.title, Number(mark.dataset.cutStart), Number(mark.dataset.cutEnd), Number(mark.dataset.cutTop), Number(mark.dataset.cutBottom)]), [
    ['休息 09:15–10:15', '休息 09:15–10:15', 555, 615, 16.5, 26.5], ['休息 12:00–13:00', '休息 12:00–13:00', 720, 780, 142, 152],
  ]);
  assert.equal(doc.querySelector('.tw-todo-break-summary > span').textContent, '休息 2 段');
  assert.deepEqual([...doc.querySelectorAll('.tw-todo-break-list li')].map(row => row.textContent), ['09:15–10:15', '12:00–13:00']);
  assert.equal(doc.querySelector('[data-action="todo-break-toggle"]').textContent, '管理休息');
  assert.equal(doc.querySelector('.tw-todo-break-list button'), null);
  assert.deepEqual([...doc.querySelectorAll('.tw-todo-time-summary dl > div')].map(row => [row.querySelector('dt').textContent, row.querySelector('dd').textContent]), [
    ['版本发布', '50 分钟'], ['评审', '1 小时'], ['其他事项', '未记录'], ['当日总耗时', '1 小时 15 分钟'],
  ]);
  const body = doc.querySelector('#tw-todo-report-text').value;
  assert.match(body, /全天记录耗时 · 1 小时 15 分钟/);
  assert.match(body, /版本发布 · 50 分钟\n- 已完成｜check\n- 已完成｜audit\n\n评审 · 1 小时\n- 已完成｜draft\n\n其他事项 · 耗时未记录\n- 已完成｜legacy$/);
  assert.doesNotMatch(body, /时间明细|09:15/);
  assert.match(doc.querySelector('#tw-todo-report-details').value, /休息时段\n- 09:15–10:15\n- 12:00–13:00$/);
});

test('daily meeting records overlap work, deduct rest once, and stay separate from original task history', () => {
  const date = '2026-11-24';
  const at = time => `${date}T${time}:00+08:00`;
  const meetingTime = { startAt: at('09:30'), endAt: at('11:00') };
  const communication = { kind: 'meeting', createdAt: at('10:00'), description: '议程只保留在会议区', meetingTime };
  const completed = (id, eventId, startedAt, completedAt, values) =>
    item(id, { eventId, startedAt: startedAt && at(startedAt), completedAt: at(completedAt), completed: true, ...values });
  const model = {
    todoEvents: [{ id: 'release', title: '上线准备', owner: 'A' }, { id: 'review', title: '评审', owner: 'A' }],
    todoMeetings: [{ id: 'recorded', owner: 'A', title: '对齐上线窗口', eventId: 'release', sourceTodoId: 'planning',
      createdAt: at('10:00'), description: communication.description, meetingTime }],
    todos: [
      completed('planning', 'release', '09:00', '10:00', {
        title: '对齐上线窗口', meetingId: 'recorded', pausePeriods: [{ startAt: at('09:15'), endAt: at('10:00') }],
      }),
      completed('verify', 'release', '10:00', '10:45'),
      completed('draft', 'review', '10:45', '11:30'),
      completed('old-meeting', 'release', undefined, '09:00', {
        communication: { kind: 'meeting', createdAt: at('09:00'), description: '旧议程', completedAt: at('11:30') },
      }),
      completed('notice', 'release', undefined, '09:00', { communication: { ...communication, kind: 'notice' } }),
      completed('partner', 'release', undefined, '09:00', { owner: 'B', communication }),
    ],
    todoBreaks: [{ owner: 'A', date, start: '10:15', end: '10:30' }],
  };
  const doc = new JSDOM(Todos.html(model, { actor: 'A', reportDate: date, reportNow: Date.parse(at('12:00')) })).window.document;
  const grid = doc.querySelector('.tw-todo-lanes-grid');
  assert.deepEqual([...grid.querySelectorAll('.is-meeting [data-meeting-id]')].map(button => button.dataset.meetingId), ['recorded']);
  assert.equal(grid.querySelectorAll('[data-todo-id="planning"]').length, 1);
  const meetingButton = grid.querySelector('[data-meeting-id="recorded"]');
  assert.match(meetingButton.getAttribute('aria-label'), /^会议：对齐上线窗口.*09:30 开始.*11:00 结束/);
  assert.doesNotMatch(meetingButton.getAttribute('aria-label'), /暂停|议程/);
  assert.ok(meetingButton.closest('.tw-todo-lane').querySelector('.tw-todo-lane-overlap'));
  assert.deepEqual([...doc.querySelectorAll('.tw-todo-time-summary dl > div')].map(row =>
    [row.querySelector('dt').textContent, row.querySelector('dd').textContent]), [
    ['上线准备', '1 小时 30 分钟'], ['评审', '45 分钟'], ['当日总耗时', '2 小时'],
  ]);
  const body = doc.querySelector('#tw-todo-report-text').value;
  const details = doc.querySelector('#tw-todo-report-details').value;
  assert.match(body, /上线准备 · 1 小时 30 分钟[\s\S]*- 已完成｜对齐上线窗口[\s\S]*- 会议｜对齐上线窗口/);
  assert.match(details, /09:30 – 11:00  对齐上线窗口［上线准备］（会议）/);
  assert.doesNotMatch(`${body}\n${details}`, /议程|partner|会议｜old-meeting|会议｜notice/);
  assert.equal(doc.querySelectorAll('.tw-todo-completed [data-todo-id="planning"]').length, 1);
});

test('meetings use each Beijing day of their range and do not leave an extra midnight entry', () => {
  const previous = '2026-11-23', current = '2026-11-24';
  const model = {
    todoEvents: [{ id: 'sync', title: '同步', owner: 'A' }],
    todos: [
      item('across', { completed: true, completedAt: `${previous}T21:00:00+08:00`, eventId: 'sync', communication: {
        kind: 'meeting', description: '内容只进会议区', createdAt: `${previous}T21:00:00+08:00`,
        meetingTime: { startAt: `${previous}T23:40:00+08:00`, endAt: `${current}T00:20:00+08:00` },
      } }),
      item('midnight', { completed: true, completedAt: `${previous}T23:00:00+08:00`, eventId: 'sync', communication: {
        kind: 'meeting', description: '午夜结束', createdAt: `${previous}T23:00:00+08:00`, completedAt: `${current}T00:05:00+08:00`,
        meetingTime: { startAt: `${previous}T23:30:00+08:00`, endAt: `${current}T00:00:00+08:00` },
      } }),
    ],
  };
  const render = reportDate => new JSDOM(Todos.html(model, {
    actor: 'A', reportDate, reportNow: Date.parse(`${current}T12:00:00+08:00`), reportView: 'details',
  })).window.document;
  const previousDoc = render(previous), currentDoc = render(current);
  assert.match(previousDoc.querySelector('#tw-todo-report-details').value, /23:30 – 24:00  midnight［同步］（会议）\n- 23:40 – 24:00  across［同步］（会议）/);
  assert.match(currentDoc.querySelector('#tw-todo-report-details').value, /^时间明细\n- 00:00 – 00:20  across［同步］（会议）$/);
  assert.equal(previousDoc.querySelector('.tw-todo-time-total dd').textContent, '30 分钟');
  assert.equal(currentDoc.querySelector('.tw-todo-time-total dd').textContent, '20 分钟');
});

test('clocked-out time combines with saved rest without adding entries to the saved rest editor', () => {
  const date = '2026-11-24';
  const at = time => `${date}T${time}+08:00`;
  const model = {
    todoEvents: [{ id: 'project', owner: 'A', title: '项目' }],
    todoOffDuty: { A: at('09:45:20') },
    todoBreaks: [{ owner: 'A', date, start: '09:30', end: '09:50' }],
    todos: [item('核对清单', { eventId: 'project', startedAt: at('09:00:25') })],
  };
  const render = (clock, options = {}) => new JSDOM(Todos.html(model, {
    actor: 'A', reportDate: date, reportNow: Date.parse(at(clock)), ...options,
  })).window.document;
  const document = render('10:15:45');
  const clockIn = document.querySelector('[data-action="todo-clock-in"]');
  assert.equal(clockIn.textContent, '上工');
  assert.equal(clockIn.parentElement.previousElementSibling.dataset.action, 'todo-break-toggle');
  assert.equal(document.querySelector('.tw-todo-clock-status').textContent, '下工于 09:45');
  assert.equal(document.querySelector('.tw-todo-clock-status time').dateTime, '2026-11-24T01:45:20.000Z');
  assert.deepEqual([...document.querySelectorAll('.tw-todo-break-cut')].map(cut => cut.title), ['休息 09:30–10:15']);
  assert.equal(document.querySelector('.tw-todo-lane-spans span').textContent, '09:00–09:30');
  assert.equal(document.querySelector('.tw-todo-break-list').textContent, '09:30–09:50');
  const reportText = document.querySelector('#tw-todo-report-text').value;
  assert.match(reportText, /全天记录耗时 · 29 分钟（暂计）/);
  assert.equal(render('10:16:59').querySelector('#tw-todo-report-text').value, reportText);
  assert.match(document.querySelector('#tw-todo-report-details').value, /休息时段\n- 09:30–10:15（下工中）$/);

  const editor = render('10:15:45', { breakSelecting: true, breakDraft: [{ start: '11:30', end: '11:40' }] });
  assert.equal(editor.querySelector('[data-action="todo-clock-in"],[data-action="todo-clock-out"]'), null);
  assert.equal(editor.querySelector('.tw-todo-clock-status').textContent, '下工于 09:45');
  assert.deepEqual([...editor.querySelectorAll('.tw-todo-break-field input')].map(input => input.value), ['11:30', '11:40']);
  assert.equal(editor.querySelectorAll('.tw-todo-lane-break').length, 1);
  assert.equal(editor.querySelector('#tw-todo-report-text').value, reportText);
  const other = render('10:15:45', { actor: 'B' });
  assert.equal(other.querySelector('[data-action="todo-clock-out"]').textContent, '下工');
  assert.equal(other.querySelector('.tw-todo-clock-status'), null);
  const compact = render('10:15:45', { compact: true });
  assert.equal(compact.querySelector('.tw-todo-slot-tools [data-action="todo-clock-in"]').textContent, '上工');
  assert.equal(compact.querySelector('.tw-todo-clock-status').textContent, '下工于 09:45');
  assert.equal(compact.querySelector('#tw-todo-report,[data-action="todo-break-toggle"]'), null);
});

test('clocked-out time is clipped at Beijing midnight and freezes duration before the first full minute', () => {
  const dates = ['2026-11-23', '2026-11-24'];
  const model = {
    todoEvents: [{ id: 'project', owner: 'A', title: '项目' }],
    todoOffDuty: { A: `${dates[0]}T23:40:35+08:00` },
    todos: [item('跨夜核对', { eventId: 'project', startedAt: `${dates[0]}T22:00:42+08:00` })],
  };
  const render = (reportNow, reportDate) => new JSDOM(Todos.html(model, {
    actor: 'A', reportDate, reportNow: Date.parse(reportNow),
  })).window.document;
  const justOut = render(`${dates[0]}T23:40:59+08:00`, dates[0]);
  assert.equal(justOut.querySelector('.tw-todo-break-cut'), null);
  assert.match(justOut.querySelector('#tw-todo-report-text').value, /全天记录耗时 · 1 小时 39 分钟（暂计）/);
  const now = `${dates[1]}T00:20:30+08:00`;
  const yesterday = render(now, dates[0]);
  assert.equal(yesterday.querySelector('[data-action="todo-clock-in"]').textContent, '上工');
  assert.equal(yesterday.querySelector('.tw-todo-clock-status').textContent, '下工于 11-23 23:40');
  assert.equal(yesterday.querySelector('.tw-todo-break-cut').title, '休息 23:40–24:00');
  assert.match(yesterday.querySelector('#tw-todo-report-text').value, /全天记录耗时 · 1 小时 39 分钟\n/);
  const today = render(now, dates[1]);
  assert.equal(today.querySelector('.tw-todo-clock-status').textContent, '下工于 11-23 23:40');
  assert.equal(today.querySelector('.tw-todo-break-cut').title, '休息 00:00–00:20');
  assert.match(today.querySelector('#tw-todo-report-text').value, /全天记录耗时 · 0 分钟（暂计）/);
  assert.match(today.querySelector('#tw-todo-report-details').value, /休息时段\n- 00:00–00:20（下工中）$/);
});

test('paused task time is excluded from reported work and overlap marks even when another task continues', () => {
  const date = '2026-11-24';
  const at = time => `${date}T${time}:00+08:00`;
  const model = {
    todoEvents: [{ id: 'a', owner: 'A', title: '发布' }, { id: 'b', owner: 'A', title: '复盘' }],
    todoBreaks: [{ owner: 'A', date, start: '10:15', end: '10:35' }],
    todos: [
      item('发布检查', {
        eventId: 'a', startedAt: at('08:45'), completedAt: at('12:00'), completed: true,
        pausePeriods: [{ startAt: at('09:30'), endAt: at('10:30') }, { startAt: at('11:00'), endAt: at('11:45') }],
      }),
      item('跟进同事', { eventId:'a', startedAt:at('10:00'), completedAt:at('10:45'), completed:true }),
      item('记录问题', { eventId:'b', startedAt:at('12:00'), pausePeriods:[{ startAt:at('12:20') }] }),
    ],
  };
  const render = (clock, options = {}) => new JSDOM(Todos.html(model, {
    actor: 'A', reportDate: date, reportNow: Date.parse(at(clock)), ...options,
  })).window.document;
  const document = render('14:00');
  const text = document.querySelector('#tw-todo-report-text').value;
  assert.match(text, /全天记录耗时 · 2 小时\n已扣除休息和任务暂停/);
  assert.match(text, /发布 · 1 小时 40 分钟\n- 已完成｜发布检查\n- 已完成｜跟进同事/);
  assert.match(text, /复盘 · 20 分钟\n- 已暂停｜记录问题/);
  assert.equal(render('12:25').querySelector('#tw-todo-report-text').value, text);
  assert.equal(render('17:00').querySelector('#tw-todo-report-text').value, text);

  const release = document.querySelector('[data-todo-id="发布检查"]').parentElement;
  const marks = [...release.querySelectorAll('.tw-todo-lane-mark')];
  assert.equal(marks.length, 3);
  for (const [index, mark] of marks.slice(1).entries()) {
    const previous = marks[index];
    assert.ok(Number.parseFloat(mark.style.getPropertyValue('--start')) >
      Number.parseFloat(previous.style.getPropertyValue('--start')) + Number.parseFloat(previous.style.getPropertyValue('--span')));
  }
  const overlap = release.closest('.tw-todo-lane').querySelectorAll('.tw-todo-lane-overlap');
  assert.equal(overlap.length, 1);
  assert.equal(overlap[0].style.getPropertyValue('--start'), marks[1].style.getPropertyValue('--start'));
  const paused = document.querySelector('[data-todo-id="记录问题"]');
  assert.ok(paused.parentElement.classList.contains('is-paused'));
  assert.equal(paused.querySelector('.tw-todo-lane-caption-time').textContent, '12:20 暂停');
  const details = render('14:00', { reportView: 'details' });
  assert.equal(details.querySelector('.tw-todo-report-status.is-paused').textContent, '已暂停');
  assert.match(details.querySelector('#tw-todo-report-details').value, /发布检查［发布］（已完成 · 暂停 09:30–10:30、11:00–11:45）/);
  assert.match(details.querySelector('#tw-todo-report-details').value, /记录问题［复盘］（已暂停 · 暂停 12:20 起）/);
});

test('pauses of up to 30 minutes merge into work, collapse in history, and never override saved rest', () => {
  const date = '2026-11-24';
  const at = time => `${date}T${time}+08:00`;
  const task = item('核对清单', {
    eventId: 'project', startedAt: at('09:00:00'), completedAt: at('12:00:00'), completed: true,
    pausePeriods: [
      { startAt: at('09:10:00'), endAt: at('09:11:00') },
      { startAt: at('10:00:00'), endAt: at('10:30:00') },
      { startAt: at('11:00:00'), endAt: at('11:30:00.001') },
    ],
  });
  const model = {
    todoEvents: [{ id: 'project', owner: 'A', title: '项目' }],
    todoBreaks: [{ owner: 'A', date, start: '10:05', end: '10:15' }],
    todos: [task],
  };
  const { document } = new JSDOM(Todos.html(model, {
    actor: 'A', reportDate: date, reportNow: Date.parse(at('13:00:00')),
  })).window;
  const report = document.querySelector('#tw-todo-report');
  assert.match(report.querySelector('#tw-todo-report-text').value, /全天记录耗时 · 2 小时 19 分钟/);
  assert.match(report.querySelector('#tw-todo-report-details').value, /暂停 11:00–11:30[）\n]/);
  assert.doesNotMatch(report.querySelector('#tw-todo-report-details').value, /09:10|09:11|10:00|10:30/);
  assert.equal(report.querySelectorAll('.tw-todo-lane-mark').length, 3, 'only the saved rest and the pause longer than 30 minutes split the line');
  assert.equal(report.querySelector('.tw-todo-break-cut').title, '休息 10:05–10:15');

  const ongoing = { ...task, completed: false, completedAt: undefined, pausePeriods: [...task.pausePeriods, { startAt: at('12:20:00') }] };
  const history = new JSDOM(Todos.startTimeFormHTML(ongoing, date)).window.document;
  const ignored = history.querySelector('details.tw-todo-short-pauses');
  const adjust = '[data-action="todo-adjust-pause"]';
  const records = root => [...root.querySelectorAll(adjust)].map(button => [button.dataset.index, button.dataset.start]);
  const visible = [...history.querySelectorAll(adjust)].filter(button => !button.closest('details:not([open])'));
  assert.ok(ignored, 'short pauses are grouped in a disclosure');
  assert.equal(ignored.open, false);
  assert.equal(ignored.querySelector('summary').textContent.trim(), '已忽略的短暂停（2 段）');
  assert.deepEqual(visible.map(button => [button.dataset.index, button.dataset.start]), [
    ['2', ongoing.pausePeriods[2].startAt],
    ['3', ongoing.pausePeriods[3].startAt],
  ]);
  assert.match(visible[1].closest('li').textContent, /尚未继续/);
  assert.deepEqual(records(ignored), [
    ['0', ongoing.pausePeriods[0].startAt],
    ['1', ongoing.pausePeriods[1].startAt],
  ]);
  assert.deepEqual([...ignored.querySelectorAll('time')].map(time => time.dateTime),
    ongoing.pausePeriods.slice(0, 2).flatMap(period => [period.startAt, period.endAt]));
  ignored.querySelector('summary').click();
  assert.equal(ignored.open, true);
  const editIndex = Number(ignored.querySelector(`${adjust}[data-index="1"]`).dataset.index);
  const editor = new JSDOM(Todos.pauseTimeFormHTML(ongoing, ongoing.pausePeriods[editIndex], date)).window.document;
  assert.equal(editor.querySelector('[name="startTime"]').value, '10:00');
  assert.equal(editor.querySelector('[name="endTime"]').value, '10:30');
});

test('cross-midnight pauses use their full length before clipping the report to either day', () => {
  const dates = ['2026-11-24', '2026-11-25'];
  const startedAt = `${dates[0]}T23:30:00+08:00`;
  const startAt = `${dates[0]}T23:45:00+08:00`;
  const completedAt = `${dates[1]}T00:30:00+08:00`;
  const render = (endAt, date) => {
    const model = {
      todoEvents: [{ id: 'project', owner: 'A', title: '项目' }],
      todos: [item('跨午夜任务', { eventId: 'project', startedAt, completedAt, completed: true, pausePeriods: [{ startAt, endAt }] })],
    };
    const { document } = new JSDOM(Todos.html(model, {
      actor: 'A', reportDate: date, reportNow: Date.parse(`${dates[1]}T01:00:00+08:00`),
    })).window;
    return document.querySelector('#tw-todo-report');
  };
  for (const date of dates) {
    const short = render(`${dates[1]}T00:15:00+08:00`, date);
    assert.match(short.querySelector('#tw-todo-report-text').value, /全天记录耗时 · 30 分钟/);
    assert.doesNotMatch(short.querySelector('#tw-todo-report-details').value, /暂停/);
    assert.equal(short.querySelectorAll('.tw-todo-lane-mark').length, 1);
  }
  const first = render(`${dates[1]}T00:16:00+08:00`, dates[0]);
  assert.match(first.querySelector('#tw-todo-report-text').value, /全天记录耗时 · 15 分钟/);
  assert.match(first.querySelector('#tw-todo-report-details').value, /暂停 23:45–24:00/);
  const second = render(`${dates[1]}T00:16:00+08:00`, dates[1]);
  assert.match(second.querySelector('#tw-todo-report-text').value, /全天记录耗时 · 14 分钟/);
  assert.match(second.querySelector('#tw-todo-report-details').value, /暂停 00:00–00:16/);
});

test('cross-midnight pauses keep historical dates clipped and count resumed work on the day it occurred', () => {
  const model = {
    todoEvents: [{ id: 'a', owner: 'A', title: '发布' }],
    todos: [item('跨天检查', {
      eventId: 'a', startedAt: '2026-11-23T23:00:00+08:00', completedAt: '2026-11-25T09:30:00+08:00', completed: true,
      pausePeriods: [{ startAt: '2026-11-23T23:30:00+08:00', endAt: '2026-11-25T08:30:00+08:00' }],
    })],
  };
  const render = reportDate => new JSDOM(Todos.html(model, {
    actor: 'A', reportDate, reportNow: Date.parse('2026-11-25T12:00:00+08:00'),
  })).window.document;
  const first = render('2026-11-23');
  assert.match(first.querySelector('#tw-todo-report-text').value, /全天记录耗时 · 30 分钟/);
  assert.match(first.querySelector('#tw-todo-report-details').value, /已暂停 · 暂停 23:30–24:00/);
  const second = render('2026-11-24');
  assert.match(second.querySelector('#tw-todo-report-text').value, /全天记录耗时 · 0 分钟/);
  assert.match(second.querySelector('#tw-todo-report-details').value, /已暂停.*暂停 00:00–24:00/);
  assert.equal(second.querySelector('.tw-todo-lane-mark'), null);
  const last = render('2026-11-25');
  assert.match(last.querySelector('#tw-todo-report-text').value, /全天记录耗时 · 1 小时/);
  assert.match(last.querySelector('#tw-todo-report-details').value, /已完成.*暂停 00:00–08:30/);
  assert.equal(last.querySelectorAll('.tw-todo-lane-mark').length, 1);
});

test('collapsed rest removes the covered time from marks, overlaps and ticks while keeping the original work report', () => {
  const date = '2026-11-24';
  const model = {
    todoEvents: [{ id: 'project', owner: 'A', title: '项目' }],
    todos: [
      item('wide', { eventId: 'project', startedAt: '2026-11-24T01:00:00Z', completedAt: '2026-11-24T04:00:00Z', completed: true }),
      item('overlap', { eventId: 'project', startedAt: '2026-11-24T01:30:00Z', completedAt: '2026-11-24T03:30:00Z', completed: true }),
      item('hidden', { eventId: 'project', startedAt: '2026-11-24T02:10:00Z', completedAt: '2026-11-24T02:50:00Z', completed: true }),
      item('at-start', { completedAt: '2026-11-24T02:00:00Z', completed: true }),
      item('at-end', { completedAt: '2026-11-24T03:00:00Z', completed: true }),
    ],
    todoBreaks: [{ id: 'pause', owner: 'A', date, start: '10:00', end: '11:00' }],
  };
  const render = options => new JSDOM(Todos.html(model, { actor: 'A', reportDate: date, reportNow: Date.parse('2026-11-24T06:00:00Z'), ...options })).window.document;
  const doc = render();
  const grid = doc.querySelector('.tw-todo-lanes-grid');
  assert.deepEqual([...grid.querySelectorAll('.tw-todo-lane-tick')].map(tick => tick.textContent), ['09:00', '12:00']);
  assert.equal(grid.querySelector('[data-todo-id="hidden"], [data-todo-id="at-start"]'), null);
  assert.ok(grid.querySelector('[data-todo-id="at-end"]'));
  const cut = grid.querySelector('.tw-todo-break-cut');
  const height = parseFloat(grid.style.getPropertyValue('--lane-plot-height'));
  const position = (mark, property) => parseFloat(mark.style.getPropertyValue(property)) * height / 100;
  const crosses = [
    [...grid.querySelector('[data-todo-id="wide"]').parentElement.querySelectorAll('.tw-todo-lane-mark')],
    [...grid.querySelectorAll('.tw-todo-lane-overlap')],
  ];
  for (const marks of crosses) {
    assert.equal(marks.length, 2);
    assert.ok(Math.abs(position(marks[0], '--start') + position(marks[0], '--span') - Number(cut.dataset.cutTop)) < 0.001);
    assert.ok(Math.abs(position(marks[1], '--start') - Number(cut.dataset.cutBottom)) < 0.001);
  }
  assert.equal(crosses[0][1].classList.contains('is-continuation'), true);
  const details = render({ reportView: 'details' });
  assert.match(details.querySelector('.tw-todo-report-lines').textContent, /hidden/);
  assert.match(doc.querySelector('#tw-todo-report-text').value, /- 已完成｜hidden/);
  assert.match(doc.querySelector('#tw-todo-report-details').value, /10:10 – 10:50  hidden/);
  const editing = render({ breakSelecting: true }).querySelector('.tw-todo-lanes-grid');
  assert.deepEqual([editing.dataset.rangeStart, editing.dataset.rangeEnd], ['0', '1440']);
  assert.equal(editing.querySelector('.tw-todo-break-cut'), null);
  assert.equal(editing.querySelector('.tw-todo-lane-spans'), null);
  assert.equal(editing.querySelectorAll('.tw-todo-lane-break').length, 1);
  assert.ok(editing.querySelector('[data-todo-id="hidden"]'));

  model.todoBreaks[0] = { id: 'all-day', owner: 'A', date, start: '00:00', end: '24:00' };
  const covered = render();
  assert.equal(covered.querySelector('.tw-todo-lanes-grid').style.getPropertyValue('--lane-plot-height'), '10px');
  assert.equal(covered.querySelector('.tw-todo-break-cut').title, '休息 00:00–24:00');
  assert.equal(covered.querySelector('.tw-todo-break-cut').textContent, '休息 00:00–24:00');
  assert.equal(covered.querySelector('.tw-todo-lane-spans span').textContent, '无');
  assert.equal(covered.querySelector('.tw-todo-lane-tick'), null);
  assert.equal(covered.querySelector('.tw-todo-lane-caption'), null);
  assert.equal(covered.querySelector('.tw-todo-break-list li').textContent, '00:00–24:00');
});

test('collapsed axis labels rest boundaries and puts the complementary working spans above the lanes', () => {
  const date = '2026-11-24';
  const at = time => `${date}T${time}:00+08:00`;
  const project = 'project';
  const model = {
    todoEvents: [{ id: project, owner: 'A', title: '项目' }],
    todos: [item('今日工作', { eventId: project, startedAt: at('10:00'), completedAt: at('19:00'), completed: true })],
    todoBreaks: [
      { owner: 'A', date, start: '12:00', end: '14:00' },
      { owner: 'A', date, start: '19:00', end: '24:00' },
    ],
  };
  const render = () => new JSDOM(Todos.html(model, {
    actor: 'A', reportDate: date, reportNow: Date.parse(at('21:00')),
  })).window.document;
  const document = render();
  assert.equal(document.querySelector('.tw-todo-lane-spans strong').textContent, '工作时段');
  assert.equal(document.querySelector('.tw-todo-lane-spans span').textContent, '10:00–12:00、14:00–19:00');
  assert.deepEqual([...document.querySelectorAll('.tw-todo-break-cut')].map(cut => cut.textContent), ['休息 12:00–14:00', '休息 19:00–24:00']);
  assert.doesNotMatch([...document.querySelectorAll('.tw-todo-lane-tick')].map(tick => tick.textContent).join(' '), /12:00|14:00|19:00|24:00/);

  model.todos[0].completedAt = at('13:00');
  model.todoBreaks = [
    { owner: 'A', date, start: '12:00', end: '12:01' },
    { owner: 'A', date, start: '12:02', end: '12:03' },
  ];
  const crowded = render();
  assert.equal(crowded.querySelectorAll('.tw-todo-break-cut.is-crowded').length, 2);
  assert.deepEqual([...crowded.querySelectorAll('.tw-todo-lane-spans span')].map(span => span.textContent), [
    '10:00–12:00、12:01–12:02、12:03–13:00', '12:00–12:01、12:02–12:03',
  ]);
});

test('rest draft exposes editable times and keeps report stats on the saved union until a save', () => {
  const date = '2026-11-24';
  const model = {
    todos: [item('day-shift', { startedAt: '2026-11-24T01:00:00Z', completedAt: '2026-11-24T03:00:00Z', completed: true })],
    todoBreaks: [{ id: 'saved', owner: 'A', date, start: '09:30', end: '10:00' }],
  };
  const doc = new JSDOM(Todos.html(model, {
    actor: 'A', reportDate: date, breakSelecting: true, breakDirty: true,
    breakDraft: [{ start: '09:', end: '10:00' }, { start: '23:40', end: '24:00' }],
  })).window.document;
  const pending = doc.querySelector('.tw-todo-break-pending');
  assert.equal(pending.querySelector('h4').textContent, '待保存时段');
  assert.deepEqual([...pending.querySelectorAll('[data-break-field]')].map(field => [field.dataset.index, field.dataset.breakField, field.value]), [
    ['0', 'start', '09:'], ['0', 'end', '10:00'], ['1', 'start', '23:40'], ['1', 'end', '24:00'],
  ]);
  assert.deepEqual([...pending.querySelectorAll('[data-action="todo-break-remove"]')].map(button => button.dataset.index), ['0', '1']);
  assert.equal(doc.querySelectorAll('.tw-todo-lane-break').length, 1);
  assert.equal(doc.querySelector('.tw-todo-lane-break').style.getPropertyValue('--start'), '98.6111%');
  assert.equal(doc.querySelector('.tw-todo-time-total dd').textContent, '1 小时 30 分钟');
  assert.match(doc.querySelector('#tw-todo-report-text').value, /全天记录耗时 · 1 小时 30 分钟/);
  assert.match(doc.querySelector('#tw-todo-report-details').value, /休息时段\n- 09:30–10:00$/);
  assert.equal(doc.querySelector('[data-action="todo-break-save"]').disabled, false);
  assert.ok(doc.querySelector('[data-action="todo-break-cancel"]'));
  assert.ok(doc.querySelector('#tw-todo-break-edit-status').hidden);
  assert.equal(doc.querySelector('.tw-todo-break-summary'), null);
});

test('rest time normalization sorts and joins overlap and adjacency with midnight support', () => {
  assert.deepEqual(Todos.mergeBreakTimes([
    { start: '23:20', end: '24:00' }, { start: '12:30', end: '12:45' },
    { start: '12:45', end: '13:00' }, { start: '12:20', end: '12:40' },
    { start: '7:00', end: '08:00' }, { start: '22:00', end: '21:00' },
    { start: '24:00', end: '24:00' }, { start: '21:00', end: '24:01' },
  ]), [{ start: '12:20', end: '13:00' }, { start: '23:20', end: '24:00' }]);
});

test('work spans clip to the selected day and running work is provisional only through now', () => {
  const model = {
    todos: [
      item('overnight', { startedAt: '2026-11-23T15:00:00Z', completedAt: '2026-11-24T17:00:00Z', completed: true }),
      item('running', { startedAt: '2026-11-25T02:00:00Z' }),
    ],
    todoBreaks: [
      { id: 'prior', owner: 'A', date: '2026-11-24', start: '12:00', end: '13:00' },
      { id: 'midnight', owner: 'A', date: '2026-11-25', start: '00:20', end: '00:40' },
      { id: 'morning', owner: 'A', date: '2026-11-25', start: '10:10', end: '10:20' },
      { id: 'future', owner: 'A', date: '2026-11-25', start: '10:40', end: '24:00' },
    ],
  };
  const render = reportDate => new JSDOM(Todos.html(model, { actor: 'A', reportDate, reportNow: Date.parse('2026-11-25T02:30:00Z') })).window.document;
  assert.equal(render('2026-11-24').querySelector('.tw-todo-time-total dd').textContent, '23 小时');
  const today = render('2026-11-25');
  assert.equal(today.querySelector('.tw-todo-time-total dd').textContent, '1 小时（暂计）');
  assert.equal(today.querySelector('.tw-todo-lanes-grid').dataset.rangeEnd, '1440');
});

test('an empty day has a rest selection track, and the compact widget has no rest tools', () => {
  const model = { todos: [] };
  const doc = new JSDOM(Todos.html(model, { actor: 'A', reportView: 'details', breakSelecting: true })).window.document;
  const grid = doc.querySelector('.tw-todo-lanes-grid');
  assert.ok(grid.classList.contains('is-break-selecting'));
  assert.ok(grid.querySelector('.is-break-only .tw-todo-lane-track'));
  assert.ok(grid.querySelector('.tw-todo-break-draft').hidden);
  assert.ok(doc.querySelector('[data-action="todo-break-form"]'));
  assert.ok(doc.querySelector('[data-action="todo-break-save"]').disabled);
  assert.equal(doc.querySelector('.tw-todo-time-summary'), null);
  const compact = new JSDOM(Todos.html(model, { actor: 'A', compact: true, breakSelecting: true })).window.document;
  assert.equal(compact.querySelector('[data-action="todo-break-toggle"], .tw-todo-break-layer'), null);
});

test('daily report includes personal and shared arrangements without counting them as logged work', () => {
  const date = '2026-11-24';
  const schedule = [
    { title: '<准备材料>', start: '09:00', end: '10:00', kind: 'personal' },
    { title: '讨论方案', start: '11:00', end: '12:20', kind: 'shared' },
  ];
  const options = { actor: 'A', reportDate: date, reportNow: Date.parse('2026-11-24T06:00:00Z'), schedule };
  const model = {
    todos: [item('整理数据', { completed: true, startedAt: '2026-11-24T01:30:00Z', completedAt: '2026-11-24T02:20:00Z' })],
    todoBreaks: [{ id: 'pause', owner: 'A', date, start: '09:40', end: '09:55' }],
  };
  const doc = new JSDOM(Todos.html(model, options)).window.document;
  const plan = doc.querySelector('.tw-todo-report-schedule');
  assert.equal(plan.querySelector('h4').textContent, '当天安排');
  assert.deepEqual([...plan.querySelectorAll('li')].map(row => [
    row.querySelector('time').textContent,
    row.querySelector('strong').textContent,
    row.querySelector('.tw-todo-report-status').textContent,
  ]), [['09:00 – 10:00', '<准备材料>', '我的安排'], ['11:00 – 12:20', '讨论方案', '共同安排']]);
  assert.equal(plan.querySelector('strong').childElementCount, 0);
  assert.equal(doc.querySelector('.tw-todo-time-total dd').textContent, '35 分钟');
  assert.match(doc.querySelector('#tw-todo-report-text').value, /当天安排\n- 09:00–10:00｜我的安排｜<准备材料>\n- 11:00–12:20｜共同安排｜讨论方案/);
  const scheduleOnly = new JSDOM(Todos.html({}, options)).window.document;
  assert.equal(scheduleOnly.querySelector('[data-action="todo-report-generate"]').textContent, '生成日报');
  assert.equal(scheduleOnly.querySelector('.tw-todo-time-summary'), null);
  assert.doesNotMatch(scheduleOnly.querySelector('#tw-todo-report-text').value, /记录耗时|工作进展|随手记/);
  assert.equal(scheduleOnly.querySelector('#tw-todo-report-details').value, '');
  assert.doesNotMatch(new JSDOM(Todos.html({}, { ...options, compact: true })).window.document.body.textContent, /当天安排|讨论方案/);
});

test('reflection history is newest first, while the report includes only the owner’s reflections for that Shanghai day', () => {
  const reflections = [
    { owner: 'A', createdAt: '2026-11-23T15:59:59Z', content: '昨天的想法' },
    { owner: 'A', createdAt: '2026-11-23T16:00:00Z', content: '<今天的想法>\n第二行' },
    { owner: 'A', createdAt: '2026-11-24T04:00:00Z', content: '中午随手记' },
    { owner: 'B', createdAt: '2026-11-24T04:01:00Z', content: '对方的记录' },
  ];
  const { document: doc } = new JSDOM(Todos.html({ reflections }, { actor: 'A', reportDate: '2026-11-24' })).window;
  assert.deepEqual([...doc.querySelectorAll('.tw-reflections li p')].map(row => row.textContent), ['中午随手记', '<今天的想法>\n第二行', '昨天的想法']);
  assert.deepEqual([...doc.querySelectorAll('.tw-todo-report-reflections time')].map(time => time.textContent), ['00:00', '12:00']);
  assert.equal(doc.querySelector('.tw-todo-report-reflections li p').children.length, 0);
  assert.equal(doc.querySelector('#tw-todo-report-text').value, '2026-11-24 工作日报\n\n随手记\n- <今天的想法>\n  第二行\n- 中午随手记');
  assert.ok(doc.querySelector('[data-action="todo-report-generate"]'), 'a note-only report can still be generated');
  assert.doesNotMatch(doc.body.textContent, /对方的记录/);
  const compact = new JSDOM(Todos.html({ reflections }, { actor: 'A', compact: true, reportDate: '2026-11-24' })).window.document;
  assert.equal(compact.querySelector('#tw-reflection-form').elements.length, 1);
  assert.equal(compact.querySelector('.tw-reflections,#tw-todo-report'), null);
  assert.doesNotMatch(compact.body.textContent, /今天的想法|中午随手记/);
});

test('the report includes explicit follow-ups on their recorded day without duplicating tracked work', () => {
  const date = '2026-11-24';
  const created = '2026-11-24T03:00:00Z';
  const source = { eventId: 'release', followUpOf: 'parent', createdAt: created };
  const model = {
    todoEvents: [{ id: 'release', owner: 'A', title: '版本发布' }, { id: 'review', owner: 'A', title: '复盘' }],
    todos: [
      item('parent', { title: '核对清单', eventId: 'release', startedAt: '2026-11-24T01:00:00Z', completedAt: '2026-11-24T02:00:00Z', completed: true }),
      item('open', { ...source, title: '发给团队确认' }),
      item('started-now', { ...source, title: '整理上线说明', startedAt: created }),
      item('future-start', { ...source, title: '同步进度', startedAt: '2026-11-25T01:00:00Z' }),
      item('done-now', { ...source, title: '备份材料', completedAt: '2026-11-24T04:00:00Z', completed: true }),
      item('future-end', { ...source, title: '准备下次复盘', eventId: 'review', completedAt: '2026-11-25T03:00:00Z', completed: true }),
      item('old', { ...source, title: '以前的下一步', createdAt: '2026-11-23T04:00:00Z' }),
      item('backlog', { title: '同组积压待办', eventId: 'release', createdAt: created }),
      item('partner', { ...source, title: '对方事项', owner: 'B' }),
      item('deleted', { ...source, title: '已删除事项', deletedAt: '2026-11-24T04:30:00Z' }),
    ],
  };
  const render = reportDate => new JSDOM(Todos.html(model, { actor: 'A', reportDate, reportNow: Date.parse('2026-11-25T05:00:00Z') })).window.document;
  const doc = render(date);
  const body = doc.querySelector('#tw-todo-report-text').value;
  assert.match(body, /版本发布 · 14 小时\n- 已完成｜核对清单\n- 已完成｜备份材料\n- 进行中｜整理上线说明\n- 下一步｜发给团队确认\n- 下一步｜同步进度\n\n复盘 · 耗时未记录\n- 下一步｜准备下次复盘$/);
  assert.doesNotMatch(body, /以前的下一步|同组积压待办|对方事项|已删除事项/);
  assert.doesNotMatch(doc.querySelector('#tw-todo-report-details').value, /发给团队确认|同步进度|准备下次复盘/);
  const nextDay = render('2026-11-25').querySelector('#tw-todo-report-text').value;
  assert.match(nextDay, /- 进行中｜同步进度/);
  assert.match(nextDay, /- 已完成｜准备下次复盘/);
  assert.doesNotMatch(nextDay, /下一步｜|发给团队确认/);
});

test('four slots normalize own unfinished refs, preserve legacy focus and reject stale or duplicate references', () => {
  const model = { todos: [item('a'), item('b'), item('done', { completed: true }), item('deleted', { deletedAt: '2026-11-23' }), item('partner', { owner: 'B' })], todoFocus: { A: { todoId: 'a', selectedAt: '2026-11-23T04:00:00Z' } } };
  assert.deepEqual(Todos.getSlots(model, 'A'), [{ todoId: 'a', selectedAt: '2026-11-23T04:00:00Z' }, null, null, null]);
  assert.deepEqual(Todos.getSlots({ ...model, todoSlots: { A: [null, { todoId: 'b' }, { todoId: 'b' }, { todoId: 'partner' }] } }, 'A'), [null, { todoId: 'b' }, null, null]);
  assert.deepEqual(Todos.getSlots({ ...model, todoSlots: { A: [{ todoId: 'unknown' }, { todoId: 'done' }, { todoId: 'deleted' }, null] } }, 'A'), [null, null, null, null]);
  assert.deepEqual(Todos.getSlots({}, 'A'), [null, null, null, null]);
});

test('added slots stay usable in both layouts and are included when choosing an available task', () => {
  const first = { todoId: 'first' }, fifth = { todoId: 'fifth' }, seventh = { todoId: 'seventh' };
  const model = {
    todos: [item('first'), item('fifth'), item('seventh'), item('available'), item('partner', { owner: 'B' })],
    todoSlots: { A: [first, null, null, null, fifth, first, seventh] },
  };
  assert.deepEqual(Todos.getSlots(model, 'A'), [first, null, null, null, fifth, null, seventh]);
  assert.deepEqual(Todos.getSlots(model, 'B'), [null, null, null, null]);
  for (const compact of [false, true]) {
    const options = { actor: 'A', activeSlot: 4, compact };
    const page = new JSDOM(Todos.drawHTML(model, options)).window.document;
    assert.equal(page.querySelectorAll('[data-action="todo-slot"]').length, 7);
    assert.equal(page.querySelector('#tw-todo-choice').classList.contains('has-extra-slots'), true);
    assert.equal(page.querySelector('[data-action="todo-slot"][aria-pressed="true"]').dataset.todoId, 'fifth');
    assert.equal(page.querySelector('[data-action="todo-start"]').dataset.id, 'fifth');
    assert.equal(page.querySelector('[data-action="todo-slot-add"]').disabled, false);
    const draw = new JSDOM(Todos.drawHTML(model, { ...options, drawing: true })).window.document;
    assert.equal(draw.querySelector('[data-action="todo-slot-add"]').disabled, true);
  }
  const picker = new JSDOM(Todos.pickerHTML(model, { actor: 'A', activeSlot: 4 })).window.document;
  assert.equal(picker.querySelector('[name="slot"]').value, '4');
  assert.deepEqual([...picker.querySelectorAll('select[name="todoId"] option:not([disabled])')].map(option => option.value), ['fifth', 'available']);
  const clamped = new JSDOM(Todos.drawHTML(model, { actor: 'A', activeSlot: 50 })).window.document;
  assert.equal(clamped.querySelector('[data-action="todo-slot"][aria-pressed="true"]').dataset.slot, '6');
});

test('four-slot card marks only the active slot loading and keeps one shared set of controls', () => {
  const startedAt = '2026-11-24T01:00:00Z';
  const model = { todos: [
    item('a', { title: 'KEEP_VISIBLE', note: '计时补充备注', weight: 8, startedAt, pausePeriods: [{ startAt: '2026-11-24T01:30:00Z' }] }),
    item('b', { title: 'HIDE_DURING_DRAW', note: 'PRIVATE_LOADING_NOTE' }),
  ] };
  const options = { actor: 'A', slots: [{ todoId: 'a' }, null, { todoId: 'b' }, null], activeSlot: 2, compact: true, drawing: true, reportDate: '2026-11-24' };
  const doc = new JSDOM(Todos.drawHTML(model, options)).window.document;
  const cards = [...doc.querySelectorAll('[data-action="todo-slot"]')];
  assert.equal(cards.length, 4);
  assert.deepEqual(cards.map(card => card.dataset.slot), ['0', '2', '1', '3']);
  assert.equal(doc.querySelector('#tw-todo-choice .tw-todo-slot-number'), null);
  assert.deepEqual(cards.map(card => card.getAttribute('aria-label').split('，')[0]), ['第 1 格', '第 2 格', '第 3 格', '第 4 格']);
  const paused = cards[0];
  assert.ok(paused.firstElementChild.matches('time.tw-todo-slot-time'));
  assert.equal(paused.firstElementChild.dateTime, startedAt);
  assert.equal(paused.querySelector('.tw-todo-slot-note').textContent, '计时补充备注');
  assert.ok(paused.lastElementChild.matches('.tw-todo-slot-paused'));
  assert.equal(paused.lastElementChild.textContent, '已暂停');
  assert.match(paused.getAttribute('aria-label'), /第 1 格，KEEP_VISIBLE，2026-11-24 09:00 开始，已暂停/);
  assert.ok(cards[1].firstElementChild.matches('.tw-todo-slot-loading'));
  assert.ok(cards[2].firstElementChild.matches('.tw-todo-slot-empty'));
  assert.equal(doc.querySelector('[data-slot="0"]').dataset.todoId, 'a');
  assert.equal(doc.querySelector('[data-slot="2"]').hasAttribute('data-todo-id'), false);
  assert.equal(doc.querySelector('[data-slot="2"]').getAttribute('aria-pressed'), 'true');
  assert.equal(doc.querySelector('[data-slot="2"]').getAttribute('aria-busy'), 'true');
  assert.equal(doc.querySelectorAll('[data-action="todo-slot"][aria-busy="true"]').length, 1);
  assert.match(doc.body.textContent, /KEEP_VISIBLE/);
  assert.doesNotMatch(doc.body.innerHTML, /HIDE_DURING_DRAW|PRIVATE_LOADING_NOTE/);
  assert.equal(doc.querySelector('[data-action="todo-random"]').disabled, true);
  assert.equal(doc.querySelector('[data-action="todo-pick"]').disabled, true);
  assert.equal(doc.querySelectorAll('[data-action="todo-random"]').length, 1);
  assert.equal(doc.querySelector('[data-action="todo-clear"]'), null);
  const ready = new JSDOM(Todos.drawHTML(model, { ...options, drawing: false })).window.document;
  assert.equal(ready.querySelector('[data-action="todo-toggle"]').dataset.id, 'b');
  assert.equal(ready.querySelector('[data-action="todo-clear"],[data-action="todo-edit"]'), null);
  const full = new JSDOM(Todos.drawHTML(model, { ...options, compact: false, drawing: false })).window.document;
  assert.equal(full.querySelector('#tw-todo-draw-heading').textContent, '先挑一格，再选件事');
  assert.doesNotMatch(full.querySelector('.tw-todo-draw-top').textContent, /第\s*\d+\s*格/);
  assert.equal(full.querySelector('[data-action="todo-clear"]').dataset.slot, '2');
  assert.equal(full.querySelector('[data-action="todo-edit"]').dataset.id, 'b');
});

test('picker and random availability exclude other occupied slots while retaining the current task', () => {
  const model = { todos: [item('a', { weight: 2 }), item('b', { weight: 8 }), item('c'), item('done', { completed: true }), item('deleted', { deletedAt: '2026-11-23' }), item('partner', { owner: 'B' })] };
  const slots = [{ todoId: 'a' }, { todoId: 'b' }, null, null];
  const doc = new JSDOM(Todos.pickerHTML(model, { actor: 'A', slots, activeSlot: 1 })).window.document;
  const form = doc.querySelector('#tw-todo-pick-form');
  assert.equal(form.elements.namedItem('slot').value, '1');
  assert.deepEqual([...form.elements.namedItem('todoId').options].filter(option => !option.disabled).map(option => option.value), ['b', 'c']);
  assert.equal(form.elements.namedItem('todoId').value, 'b');
  assert.match(form.elements.namedItem('todoId').selectedOptions[0].textContent, /权重 8/);
  const allOccupied = [{ todoId: 'a' }, { todoId: 'b' }, { todoId: 'c' }, null];
  const empty = new JSDOM(Todos.drawHTML(model, { actor: 'A', slots: allOccupied, activeSlot: 3 })).window.document;
  assert.equal(empty.querySelector('[data-action="todo-random"]').disabled, true);
  assert.equal(empty.querySelector('[data-action="todo-pick"]').disabled, false);
  assert.match(empty.querySelector('.tw-todo-draw-hint').textContent, /没有可选待办/);
  const picker = new JSDOM(Todos.pickerHTML(model, { actor: 'A', slots: allOccupied, activeSlot: 3 })).window.document;
  assert.equal(picker.querySelector('#tw-todo-pick-form'), null);
  assert.equal(picker.querySelector('#tw-todo-quick-create-form button[type="submit"]').disabled, false);
});

test('unfinished tasks and picker choices show higher weights first with stable ties', () => {
  const model = { todos: [item('default'), item('medium-a', {weight: 3}), item('top', {weight: 20}), item('medium-b', {weight: 3}), item('completed', {weight: 100, completed: true})] };
  const page = new JSDOM(Todos.html(model, {actor: 'A'})).window.document;
  assert.deepEqual([...page.querySelectorAll('.tw-todo-list [data-todo-id]')].map(row => row.dataset.todoId), ['top', 'medium-a', 'medium-b', 'default']);
  const picker = new JSDOM(Todos.pickerHTML(model, {actor: 'A'})).window.document;
  assert.deepEqual([...picker.querySelectorAll('select[name="todoId"] option[value]:not([disabled])')].map(option => option.value), ['top', 'medium-a', 'medium-b', 'default']);
});

test('compact drawing hides the previous private result while keeping loading and empty states accessible', () => {
  const model = { todos: [item('current', { title: 'CURRENT_PRIVATE_TITLE', note: 'CURRENT_PRIVATE_NOTE' })] };
  const loading = new JSDOM(Todos.drawHTML(model, { actor: 'A', selectedId: 'current', drawing: true, compact: true })).window.document;
  assert.equal(loading.querySelector('.tw-todo-draw').getAttribute('aria-busy'), 'true');
  assert.equal(loading.querySelector('[data-action="todo-random"]').disabled, true);
  assert.match(loading.querySelector('[role="status"]').textContent, /抽取中/);
  assert.doesNotMatch(loading.body.textContent, /CURRENT_PRIVATE_TITLE|CURRENT_PRIVATE_NOTE/);
  assert.equal(loading.querySelector('[data-action="todo-toggle"]'), null);
  const empty = new JSDOM(Todos.drawHTML({ todos: [item('old', { completed: true }), item('partner', { owner: 'B' })] }, { actor: 'A', selectedId: 'old', compact: true })).window.document;
  assert.equal(empty.querySelector('[data-action="todo-random"]').disabled, true);
  assert.equal(empty.querySelector('#tw-todo-choice [data-todo-id]'), null);
  assert.ok(empty.querySelector('[data-action="todo-manage"]'));
});

test('the task manager keeps desktop and weighted draw controls without the removed explanations', () => {
  const doc = new JSDOM(Todos.html({ todos: [item('one', { weight: 9 })] }, { actor: 'A' })).window.document;
  assert.equal(doc.querySelector('#tw-todos-heading').textContent, '任务管理器');
  assert.equal(doc.querySelector('[data-action="todo-widget"]').textContent, '桌面浮窗');
  assert.ok(doc.querySelector('.tw-todo-list'));
  assert.ok(doc.querySelector('[data-action="todo-random"]'));
  assert.equal(doc.querySelector('.tw-todo-list [data-todo-id="one"] .tw-todo-weight').textContent, '权重 9');
  assert.doesNotMatch(doc.body.textContent, /需要时点按钮打开桌面浮窗|待办仅自己可见|避免连续重复|预览紧凑卡片/);
});

test('compact styles hide unrelated app content while retaining login, save errors and receipt recovery', () => {
  const css = fs.readFileSync(path.join(__dirname, '../apps/web/todos.css'), 'utf8');
  const doc = new JSDOM(`<head><style>${css}</style></head><body class="tw-todo-widget"><div id="together-weekend"><section class="tw-login" id="tw-login"><form><input name="identifier"><input name="password" type="password"></form><p id="tw-login-message">请登录</p></section><div class="tw-app"><header class="tw-top">主页面头部</header><nav class="tw-page-nav">导航</nav><div class="tw-page-heading">标题</div><div class="tw-week-picker">选周</div><div class="tw-main"><div id="tw-content">${Todos.drawHTML({}, { compact: true })}<section class="tw-diet">其它模块</section></div><div class="tw-feedback" id="tw-feedback">保存失败，请重试</div><button id="tw-retry-save">核对上次保存</button></div><footer class="tw-footer">页脚</footer></div><section id="tw-release-notice">公告</section><section id="tw-binding">绑定码</section></div></body>`);
  const window = doc.window, page = window.document;
  for (const selector of ['.tw-top', '.tw-page-nav', '.tw-page-heading', '.tw-week-picker', '.tw-footer', '#tw-release-notice', '#tw-binding', '.tw-diet']) assert.equal(window.getComputedStyle(page.querySelector(selector)).display, 'none', selector);
  for (const selector of ['.tw-login', '#tw-login-message', '.tw-todo-draw', '#tw-todo-clock-control', '#tw-feedback', '#tw-retry-save']) assert.notEqual(window.getComputedStyle(page.querySelector(selector)).display, 'none', selector);
  window.close();
});
