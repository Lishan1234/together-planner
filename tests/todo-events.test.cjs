'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEmptyModel, applyCommand, migrateLegacy } = require('../packages/domain/index.cjs');
const { createPlannerService } = require('../cloudfunctions/planner/service.cjs');

const NOW = '2026-11-25T04:00:00.000Z', LATER = '2026-11-25T05:00:00.000Z';
const copy = value => structuredClone(value);
let serial = 0;
const run = (model, actor, type, payload, now = NOW) => applyCommand(model, actor, { id: `todo-event-test-${++serial}`, type, payload }, { now });

test('event groups are optional, server-owned and deduplicated by owner and trimmed title', () => {
  const old = createEmptyModel();assert.equal(old.todoEvents, undefined);assert.deepEqual(migrateLegacy(old, { now: NOW }), old);
  assert.equal(run(old, 'A', 'todo.create', { title: '不分组的待办' }).todoEvents, undefined);
  const request = { id: 'todo-event-trusted', type: 'todo.create', actor: 'B', payload: { title: '归组待办', eventTitle: '  发布准备  ', owner: 'B', id: 'forged', createdAt: '1900-01-01' } };
  let model = applyCommand(old, 'A', request, { now: NOW });
  assert.deepEqual(model.todoEvents, [{ id: 'todo-event:todo-event-trusted', owner: 'A', title: '发布准备', createdAt: NOW }]);
  assert.equal(model.todos[0].eventId, model.todoEvents[0].id);assert.equal(old.todoEvents, undefined);
  const first = copy(model.todoEvents[0]);
  model = run(model, 'A', 'todo.create', { title: '另一归组待办', eventTitle: ' 发布准备 ' }, LATER);
  assert.deepEqual(model.todoEvents, [first], 'same-owner title reuse keeps the original identity and creation time');
  model = run(model, 'B', 'todo.create', { title: '对方归组待办', eventTitle: '发布准备' });
  assert.equal(model.todoEvents.length, 2);assert.notEqual(model.todoEvents[1].id, first.id);assert.equal(model.todoEvents[1].owner, 'B');
  assert.deepEqual(model.activity || [], []);assert.deepEqual(migrateLegacy(model, { now: NOW }), model);
});

test('events can be created directly at the root or below an owned active parent without creating a task', () => {
  let model = applyCommand(createEmptyModel(), 'A', {
    id: 'todo-direct-event-root',
    type: 'todo.event.create',
    payload: { title: '  规划  ', parentId: null, owner: 'B', id: '伪造标识', createdAt: '1900-01-01' },
  }, { now: NOW });
  const parent = { id: 'todo-event:todo-direct-event-root', owner: 'A', title: '规划', createdAt: NOW };
  assert.deepEqual(model.todoEvents, [parent]);
  assert.equal(model.todos, undefined);
  model = run(model, 'A', 'todo.event.create', { title: '场景设计', parentId: parent.id }, LATER);
  const child = model.todoEvents[1];
  assert.deepEqual(child, { id: child.id, owner: 'A', title: '场景设计', createdAt: LATER, parentId: parent.id });
  model = run(model, 'B', 'todo.event.create', { title: '规划' }, LATER);
  const partner = model.todoEvents[2];
  assert.equal(partner.parentId, undefined);
  assert.equal(model.todos, undefined);
  assert.deepEqual(model.activity || [], []);
  for (const [payload, code] of [
    [{ title: ' 规划 ', parentId: child.id }, 'VALIDATION'],
    [{ title: '无效父事件', parentId: '' }, 'VALIDATION'],
    [{ title: '未知父事件', parentId: 'todo-event:missing' }, 'NOT_FOUND'],
    [{ title: '跨成员父事件', parentId: partner.id }, 'FORBIDDEN'],
    [{ title: '' }, 'VALIDATION'],
  ]) assert.throws(() => run(model, 'A', 'todo.event.create', payload), { code });
  const archived = run(model, 'A', 'todo.event.delete', { eventId: parent.id }, LATER);
  assert.throws(() => run(archived, 'A', 'todo.event.create', { title: '不能挂到归档上', parentId: parent.id }), { code: 'INVALID_STATE' });
  const reusedTitle = run(archived, 'A', 'todo.event.create', { title: '规划' }, LATER);
  assert.notEqual(reusedTitle.todoEvents.at(-1).id, parent.id);
  assert.equal(reusedTitle.todoEvents.at(-1).parentId, undefined);
  assert.equal(reusedTitle.todos, undefined);
  assert.deepEqual(migrateLegacy(reusedTitle, { now: LATER }), reusedTitle);
  const assigned = run(reusedTitle, 'A', 'todo.create', { title: '后来添加任务', eventTitle: '规划' }, LATER);
  assert.equal(assigned.todos[0].eventId, reusedTitle.todoEvents.at(-1).id);
  assert.deepEqual(assigned.todoEvents, reusedTitle.todoEvents);
});

test('top-level event tags validate, update independently of a rename and clear to the work default', () => {
  let model = createEmptyModel();
  const tags = ['life', 'learning', 'organizing', 'sport'];
  for (const [index, tag] of tags.entries()) {
    model = run(model, 'A', 'todo.event.create', { title: `分类 ${index}`, tag });
  }
  model = run(model, 'A', 'todo.event.create', { title: '默认工作', tag: null });
  assert.deepEqual(model.todoEvents.map(event => event.tag), [...tags, undefined]);
  assert.equal(Object.hasOwn(model.todoEvents.at(-1), 'tag'), false);
  const [event] = model.todoEvents;
  const before = copy(model);
  model = run(model, 'A', 'todo.event.rename', { eventId: event.id, title: event.title, tag: 'organizing' }, LATER);
  assert.deepEqual(model.todoEvents[0], { ...event, tag: 'organizing' });
  assert.equal(before.todoEvents[0].tag, 'life');
  model = run(model, 'A', 'todo.event.rename', { eventId: event.id, title: '整理项目' }, LATER);
  assert.equal(model.todoEvents[0].tag, 'organizing');
  model = run(model, 'A', 'todo.event.rename', { eventId: event.id, title: '整理项目', tag: null }, LATER);
  assert.equal(Object.hasOwn(model.todoEvents[0], 'tag'), false);
  assert.deepEqual(migrateLegacy(model, { now: LATER }), model);
  for (const tag of ['work', 'other', '', 1, {}, undefined]) {
    assert.throws(() => run(model, 'A', 'todo.event.create', { title: '未支持的分类', tag }), { code: 'VALIDATION' });
    assert.throws(() => run(model, 'A', 'todo.event.rename', { eventId: event.id, title: '整理项目', tag }), { code: 'VALIDATION' });
  }
  const invalid = copy(model);
  invalid.todoEvents[0].tag = 'work';
  assert.throws(() => migrateLegacy(invalid, { now: LATER }), { code: 'VALIDATION' });
  assert.throws(() => run(model, 'B', 'todo.event.rename', { eventId: event.id, title: '整理项目', tag: 'sport' }), { code: 'FORBIDDEN' });
});

test('child events cannot write explicit tags, and reparenting preserves the tag for when the event is top-level again', () => {
  let model = run(createEmptyModel(), 'A', 'todo.event.create', { title: '学习项目', tag: 'learning' });
  model = run(model, 'A', 'todo.event.create', { title: '自己的复盘', tag: 'organizing' });
  const [parent, child] = model.todoEvents;
  const nested = run(model, 'A', 'todo.event.setParent', { eventId: child.id, parentId: parent.id });
  assert.equal(nested.todoEvents[1].tag, 'organizing');
  for (const tag of ['life', null]) {
    assert.throws(() => run(nested, 'A', 'todo.event.create', { title: '不覆盖标签', parentId: parent.id, tag }), { code: 'INVALID_STATE' });
    assert.throws(() => run(nested, 'A', 'todo.event.rename', { eventId: child.id, title: child.title, tag }), { code: 'INVALID_STATE' });
  }
  const renamed = run(nested, 'A', 'todo.event.rename', { eventId: child.id, title: '项目内复盘' }, LATER);
  const detached = run(renamed, 'A', 'todo.event.setParent', { eventId: child.id, parentId: null }, LATER);
  assert.deepEqual(detached.todoEvents[1], { ...child, title: '项目内复盘' });
  assert.deepEqual(migrateLegacy(nested, { now: LATER }), nested);
});

test('create, update and completed-record commands attach optional events and legacy updates preserve them', () => {
  let model = run(createEmptyModel(), 'A', 'todo.create', { title: '写提纲', eventTitle: '分享准备', slot: 2 });
  const todoId = model.todos[0].id, firstEvent = model.todoEvents[0], initialSlots = copy(model.todoSlots);
  assert.equal(model.todos[0].eventId, firstEvent.id);assert.equal(model.todoSlots.A[2].todoId, todoId);assert.equal(model.todos[0].startedAt, undefined);
  model = run(model, 'A', 'todo.update', { todoId, title: '写完整提纲', note: '旧客户端无事件字段' });
  assert.equal(model.todos[0].eventId, firstEvent.id);assert.deepEqual(model.todoEvents, [firstEvent]);
  model = run(model, 'A', 'todo.create', { title: '其它清单任务', eventTitle: '另一事件' });const secondEvent = model.todoEvents[1];
  model = run(model, 'A', 'todo.update', { todoId, title: '换到另一事件', eventId: secondEvent.id });
  assert.equal(model.todos[0].eventId, secondEvent.id);
  model = run(model, 'A', 'todo.update', { todoId, title: '移除分组', eventId: null });
  assert.equal(Object.hasOwn(model.todos[0], 'eventId'), false);assert.equal(model.todoEvents.length, 2);
  model = run(model, 'A', 'todo.update', { todoId, title: '放回分享事件', eventTitle: ' 分享准备 ' });
  assert.equal(model.todos[0].eventId, firstEvent.id);assert.equal(model.todoEvents.length, 2);
  const record = { title: '已经准备好的图表', completedAt: NOW, eventId: firstEvent.id };
  model = run(model, 'A', 'todo.recordCompleted', record);
  assert.equal(model.todos.at(-1).eventId, firstEvent.id);assert.equal(model.todos.at(-1).completed, true);assert.equal(model.todos.at(-1).weight, 1);
  model = run(model, 'A', 'todo.recordCompleted', { title: '另一个已完成事项', completedAt: NOW, eventTitle: '读书会' });
  assert.equal(model.todos.at(-1).eventId, model.todoEvents.at(-1).id);assert.equal(model.todoEvents.at(-1).title, '读书会');
  const ungrouped = run(model, 'A', 'todo.create', { title: '明确不分组', eventId: null });assert.equal(Object.hasOwn(ungrouped.todos.at(-1), 'eventId'), false);
  assert.deepEqual(model.todoSlots, initialSlots);
});

test('invalid event selectors and foreign event ids reject every task-saving command without mutation', () => {
  let model = run(createEmptyModel(), 'A', 'todo.create', { title: '自己的任务', eventTitle: '自己的事件' });
  model = run(model, 'B', 'todo.create', { title: '对方任务', eventTitle: '对方的私有事件' });
  const before = copy(model), todoId = model.todos[0].id, ownId = model.todoEvents[0].id, partnerId = model.todoEvents[1].id;
  const operations = [
    ['todo.create', { title: '创建' }], ['todo.update', { title: '编辑', todoId }],
    ['todo.recordCompleted', { title: '补录', completedAt: NOW }]
  ];
  for (const [type, values] of operations) {
    for (const group of [{ eventId: ownId, eventTitle: '双重选择' }, { eventId: null, eventTitle: '双重选择' }, { eventId: '' }, { eventId: false }, { eventTitle: null }, { eventTitle: '' }, { eventTitle: 'x'.repeat(61) }]) {
      assert.throws(() => run(model, 'A', type, { ...values, ...group }), { code: 'VALIDATION' }, type + JSON.stringify(group));
      assert.deepEqual(model, before);
    }
    assert.throws(() => run(model, 'A', type, { ...values, eventId: partnerId }), { code: 'FORBIDDEN' });
    assert.throws(() => run(model, 'A', type, { ...values, eventId: 'todo-event:missing' }), { code: 'NOT_FOUND' });
  }
  for (const eventTitle of [undefined, null, false, 1, '', ' \n ', 'x'.repeat(61), 'bad\u0000text']) assert.throws(() => run(model, 'A', 'todo.create', { title: '有效待办名称', eventTitle }), { code: 'VALIDATION' });
  assert.equal(run(model, 'A', 'todo.create', { title: '有效待办名称', eventTitle: '事'.repeat(60) }).todoEvents.at(-1).title.length, 60);
  assert.deepEqual(model, before);
});

test('stored event groups reject invalid ownership, ids, titles, timestamps, duplicates and dangling task links', () => {
  const model = run(createEmptyModel(), 'A', 'todo.create', { title: '已分组任务', eventTitle: '原事件' }), event = model.todoEvents[0];
  for (const todoEvents of [null, {}, '', [null], [event, event], [{ ...event, id: '' }], [{ ...event, owner: 'C' }], [{ ...event, title: '' }], [{ ...event, title: 'x'.repeat(61) }], [{ ...event, createdAt: 'bad' }], [event, { ...event, id: 'todo-event:duplicate-title', title: ' 原事件 ' }]]) {
    assert.throws(() => run({ ...model, todoEvents }, 'A', 'workday.set', { date: '2026-11-25', isWorkday: true }), { code: 'VALIDATION' });
  }
  for (const eventId of [null, '', 1, 'todo-event:missing']) {
    const invalid = { ...model, todos: [{ ...model.todos[0], eventId }] };
    assert.throws(() => run(invalid, 'A', 'workday.set', { date: '2026-11-25', isWorkday: true }), { code: 'VALIDATION' });
  }
  const foreign = { ...model, todoEvents: [{ ...event, owner: 'B' }] };
  assert.throws(() => run(foreign, 'A', 'workday.set', { date: '2026-11-25', isWorkday: true }), { code: 'VALIDATION' });
  for (const deletedAt of [null, '', 'bad', 123, '2026-11-25T05:00:00Z', '2026-11-25T13:00:00.000+08:00']) {
    const invalid = { ...model, todoEvents: [{ ...event, deletedAt }] };
    assert.throws(() => migrateLegacy(invalid, { now: LATER }), { code: 'VALIDATION' });
  }
});

test('owned event deletion is repeatable and preserves completed and paused tasks, slots and provenance', () => {
  let model = run(createEmptyModel(), 'A', 'todo.recordCompleted', { title: '完成验收', startedAt: NOW, completedAt: LATER, eventTitle: '版本发布' }, LATER);
  const completed = model.todos[0], archived = model.todoEvents[0];
  model = run(model, 'A', 'todo.create', { title: '跟进发布说明', followUpOf: completed.id, eventId: archived.id, slot: 2 }, LATER);
  const todoId = model.todos[1].id;
  model = run(model, 'A', 'todo.start', { todoId }, LATER);
  model = run(model, 'A', 'todo.pause', { todoId }, '2026-11-25T05:30:00.000Z');
  model = run(model, 'B', 'todo.create', { title: '对方的发布', eventTitle: '版本发布', slot: 3 }, LATER);
  const original = copy(model), partner = original.todoEvents[1], deletedAt = '2026-11-25T06:00:00.001Z';
  assert.throws(() => run(model, 'A', 'todo.event.delete', { eventId: partner.id }, deletedAt), { code: 'FORBIDDEN' });
  assert.throws(() => run(model, 'A', 'todo.event.delete', { eventId: 'todo-event:bad-id' }, deletedAt), { code: 'NOT_FOUND' });
  const deleted = run(model, 'A', 'todo.event.delete', { eventId: archived.id, deletedAt: NOW, owner: 'B' }, deletedAt);
  assert.deepEqual(deleted.todoEvents, [{ ...archived, deletedAt }, partner]);
  assert.deepEqual(deleted.todos, original.todos);
  assert.deepEqual(deleted.todoSlots, original.todoSlots);
  assert.deepEqual(deleted.todoFocus, original.todoFocus);
  assert.deepEqual(deleted.activity || [], []);
  assert.deepEqual(migrateLegacy(deleted, { now: deletedAt }), deleted);
  assert.deepEqual(model, original);
  const repeated = run(deleted, 'A', 'todo.event.delete', { eventId: archived.id }, '2026-11-25T07:00:00.000Z');
  assert.deepEqual(repeated, { ...deleted, revision: deleted.revision + 1 });
});

test('archived groups remain linked on edits but are closed to new assignments and exact-title reuse', () => {
  let model = run(createEmptyModel(), 'A', 'todo.recordCompleted', { title: '上次发布', completedAt: NOW, eventTitle: '发布计划' });
  const previousTodo = model.todos[0], deletedId = previousTodo.eventId;
  model = run(model, 'A', 'todo.create', { title: '未分类任务' });
  const otherId = model.todos[1].id;
  model = run(model, 'A', 'todo.event.delete', { eventId: deletedId }, LATER);
  const archived = model.todoEvents[0];
  for (const [type, payload] of [
    ['todo.create', { title: '新任务' }],
    ['todo.create', { title: '新任务带来源', followUpOf: previousTodo.id, slot: 0 }],
    ['todo.recordCompleted', { title: '补录完成', completedAt: NOW }],
    ['todo.update', { title: '旧任务新分组', todoId: otherId }],
  ]) {
    assert.throws(() => run(model, 'A', type, { ...payload, eventId: deletedId }, LATER), { code: 'INVALID_STATE' });
  }
  const retained = run(model, 'A', 'todo.update', { title: '改标题保留分组', todoId: previousTodo.id, eventId: deletedId }, LATER);
  assert.equal(retained.todos[0].eventId, deletedId);
  const legacy = run(retained, 'A', 'todo.update', { title: '旧客户端省略分组', todoId: previousTodo.id }, LATER);
  assert.equal(legacy.todos[0].eventId, deletedId);
  const unassigned = run(legacy, 'A', 'todo.create', { title: '无事件的下一步', followUpOf: previousTodo.id }, LATER);
  assert.equal(unassigned.todos.at(-1).followUpOf, previousTodo.id);
  assert.equal(unassigned.todos.at(-1).eventId, undefined);

  const recreated = run(unassigned, 'A', 'todo.create', { title: '这次发布', eventTitle: ' 发布计划 ' }, LATER);
  const active = recreated.todoEvents.at(-1);
  assert.notEqual(active.id, deletedId);
  assert.equal(active.title, archived.title);
  assert.equal(active.deletedAt, undefined);
  assert.deepEqual(recreated.todoEvents[0], archived);
  const reuse = run(recreated, 'A', 'todo.create', { title: '本次后续', eventTitle: '发布计划' }, LATER);
  assert.equal(reuse.todos.at(-1).eventId, active.id);
  assert.deepEqual(reuse.todoEvents, recreated.todoEvents);
  const cleared = run(reuse, 'A', 'todo.update', { title: '改成未关联', todoId: previousTodo.id, eventId: null }, LATER);
  assert.equal(cleared.todos[0].eventId, undefined);
  const moved = run(reuse, 'A', 'todo.update', { title: '改到新分组', todoId: previousTodo.id, eventId: active.id }, LATER);
  assert.equal(moved.todos[0].eventId, active.id);
});

test('event hierarchy supports multiple levels, moving a subtree, and removing a parent', () => {
  let model = createEmptyModel();
  for (const eventTitle of ['产品', '功能', '场景', '设计', '平台']) {
    model = run(model, 'A', 'todo.create', { title: `${eventTitle}任务`, eventTitle });
  }
  model = run(model, 'B', 'todo.create', { title: '对方任务', eventTitle: '机密事件' });
  const before = copy(model);
  const [product, feature, scenario, design, platform, partner] = model.todoEvents.map(event => event.id);
  const setParent = (current, eventId, parentId) => run(current, 'A', 'todo.event.setParent', { eventId, parentId }, LATER);
  for (const [eventId, parentId] of [[feature, product], [scenario, feature], [design, scenario]]) {
    model = setParent(model, eventId, parentId);
  }
  assert.deepEqual(model.todoEvents.map(event => event.parentId), [undefined, product, feature, scenario, undefined, undefined]);
  assert.deepEqual(model.todos, before.todos);
  assert.deepEqual(model.activity || [], []);
  for (const [eventId, parentId, code] of [
    [product, design, 'VALIDATION'], [feature, feature, 'VALIDATION'],
    [partner, null, 'FORBIDDEN'], [feature, partner, 'FORBIDDEN'],
    [feature, 'todo-event:missing', 'NOT_FOUND'], [feature, undefined, 'VALIDATION'],
  ]) assert.throws(() => setParent(model, eventId, parentId), { code });

  const moved = setParent(model, feature, platform);
  assert.deepEqual(moved.todoEvents.map(event => event.parentId), [undefined, platform, feature, scenario, undefined, undefined]);
  const unlinked = setParent(moved, feature, null);
  assert.deepEqual(unlinked.todoEvents.map(event => event.parentId), [undefined, undefined, feature, scenario, undefined, undefined]);
  assert.equal(Object.hasOwn(unlinked.todoEvents[1], 'parentId'), false);
  assert.deepEqual(unlinked.todos, before.todos);
  assert.deepEqual(migrateLegacy(unlinked, { now: LATER }), unlinked);
});

test('stored hierarchy validates all references, and deleting an event retains its links for history', () => {
  let model = createEmptyModel();
  for (const [actor, eventTitle] of [['A', '最上级'], ['A', '中间级'], ['A', '最下级'], ['B', '对方事件']]) {
    model = run(model, actor, 'todo.create', { title: eventTitle, eventTitle });
  }
  const [root, middle, leaf, partner] = model.todoEvents.map(event => event.id);
  model = run(model, 'A', 'todo.event.setParent', { eventId: middle, parentId: root });
  model = run(model, 'A', 'todo.event.setParent', { eventId: leaf, parentId: middle });
  const deleted = run(model, 'A', 'todo.event.delete', { eventId: middle }, LATER);
  assert.deepEqual(deleted.todoEvents.map(event => event.parentId), [undefined, root, middle, undefined]);
  assert.deepEqual(deleted.todos, model.todos);
  assert.deepEqual(migrateLegacy(deleted, { now: LATER }), deleted);
  for (const [eventId, parentId, code] of [
    [middle, null, 'INVALID_STATE'], [root, middle, 'INVALID_STATE'], [root, leaf, 'VALIDATION'],
  ]) assert.throws(() => run(deleted, 'A', 'todo.event.setParent', { eventId, parentId }), { code });
  for (const parentId of [null, {}, 'todo-event:missing', root, partner, leaf]) {
    const corrupted = { ...deleted, todoEvents: [{ ...deleted.todoEvents[0], parentId }, ...deleted.todoEvents.slice(1)] };
    assert.throws(() => migrateLegacy(corrupted, { now: LATER }), { code: 'VALIDATION' });
  }
  const promoted = run(deleted, 'A', 'todo.event.setParent', { eventId: leaf, parentId: root }, LATER);
  assert.equal(promoted.todoEvents[2].parentId, root);
  assert.equal(promoted.todoEvents[1].parentId, root);
});

test('ending and reopening an event keep existing tasks, hierarchy and historical metadata intact', () => {
  let model = run(createEmptyModel(), 'A', 'todo.recordCompleted', {
    title: '本次验收', eventTitle: '发布', startedAt: NOW, completedAt: LATER,
  }, LATER);
  const source = model.todos[0], eventId = source.eventId;
  model = run(model, 'A', 'todo.create', { title: '写复盘', eventId, followUpOf: source.id, slot: 1 }, LATER);
  model = run(model, 'A', 'todo.start', { todoId: model.todos[1].id }, LATER);
  model = run(model, 'A', 'todo.event.create', { title: '子事件', parentId: eventId }, LATER);
  model = run(model, 'B', 'todo.event.create', { title: '发布' }, LATER);
  const before = copy(model), endedAt = '2026-11-25T06:00:00.001Z';
  const end = (current, ended, now = endedAt) =>
    run(current, 'A', 'todo.event.setEnded', { eventId, ended, endedAt: NOW, owner: 'B' }, now);
  const ended = end(model, true);
  assert.deepEqual(ended, {
    ...before, revision: before.revision + 1,
    todoEvents: [{ ...before.todoEvents[0], endedAt }, ...before.todoEvents.slice(1)],
  });
  assert.deepEqual(migrateLegacy(ended, { now: endedAt }), ended);
  const repeated = end(ended, true, '2026-11-25T07:00:00.000Z');
  assert.deepEqual(repeated, { ...ended, revision: ended.revision + 1 });
  const reopened = end(ended, false);
  assert.deepEqual(reopened, { ...before, revision: ended.revision + 1 });
  assert.deepEqual(end(reopened, false), { ...reopened, revision: reopened.revision + 1 });
  assert.throws(() => run(model, 'B', 'todo.event.setEnded', { eventId, ended: true }), { code: 'FORBIDDEN' });
  assert.throws(() => end(model, 'true'), { code: 'VALIDATION' });
  const deleted = run(ended, 'A', 'todo.event.delete', { eventId }, endedAt);
  assert.equal(deleted.todoEvents[0].endedAt, endedAt);
  assert.throws(() => end(deleted, false), { code: 'INVALID_STATE' });
  for (const value of [null, 1, '', '2026-11-25T06:00:00Z', '2026-11-25T14:00:00.001+08:00']) {
    const malformed = { ...ended, todoEvents: [{ ...ended.todoEvents[0], endedAt: value }, ...ended.todoEvents.slice(1)] };
    assert.throws(() => migrateLegacy(malformed, { now: endedAt }), { code: 'VALIDATION' });
  }
  assert.deepEqual(model, before);
});

test('ended events block new task and child associations while leaving linked work and active descendants usable', () => {
  let model = run(createEmptyModel(), 'A', 'todo.recordCompleted', { title: '已结束事项', completedAt: NOW, eventTitle: '结束组' });
  const source = model.todos[0], eventId = source.eventId;
  model = run(model, 'A', 'todo.create', { title: '原关联待办', eventId });
  model = run(model, 'A', 'todo.create', { title: '其他待办', eventTitle: '其他事件' });
  const linkedId = model.todos[1].id, otherId = model.todos[2].id, otherEvent = model.todos[2].eventId;
  model = run(model, 'A', 'todo.event.create', { title: '独立进行的子事件', parentId: eventId });
  const childId = model.todoEvents.at(-1).id;
  model = run(model, 'A', 'todo.event.setEnded', { eventId, ended: true }, LATER);
  const before = copy(model);
  for (const [type, values] of [
    ['todo.create', { title: '新待办' }],
    ['todo.create', { title: '新待办带来源', followUpOf: source.id }],
    ['todo.recordCompleted', { title: '补录', completedAt: NOW }],
    ['todo.update', { title: '关联其他任务', todoId: otherId }],
    ['todo.rename', { title: '关联其他任务', todoId: otherId }],
  ]) {
    assert.throws(() => run(model, 'A', type, { ...values, eventId }), { code: 'INVALID_STATE' });
    assert.throws(() => run(model, 'A', type, { ...values, eventTitle: ' 结束组 ' }), { code: 'INVALID_STATE' });
  }
  assert.throws(() => run(model, 'A', 'todo.event.create', { title: '结束组' }), { code: 'VALIDATION' });
  assert.throws(() => run(model, 'A', 'todo.event.rename', { eventId: otherEvent, title: '结束组' }), { code: 'VALIDATION' });
  assert.throws(() => run(model, 'A', 'todo.event.create', { title: '新子事件', parentId: eventId }), { code: 'INVALID_STATE' });
  assert.throws(() => run(model, 'A', 'todo.event.setParent', { eventId: otherEvent, parentId: eventId }), { code: 'INVALID_STATE' });
  const stillLinked = run(model, 'A', 'todo.event.setParent', { eventId: childId, parentId: eventId });
  assert.deepEqual(stillLinked.todoEvents, model.todoEvents);
  const movedChild = run(model, 'A', 'todo.event.setParent', { eventId: childId, parentId: otherEvent });
  assert.equal(movedChild.todoEvents.at(-1).parentId, otherEvent);
  const detachedChild = run(model, 'A', 'todo.event.setParent', { eventId: childId, parentId: null });
  assert.equal(detachedChild.todoEvents.at(-1).parentId, undefined);
  const byChild = run(model, 'A', 'todo.create', { title: '给独立子事件增加待办', eventId: childId });
  assert.equal(byChild.todos.at(-1).eventId, childId);
  assert.equal(run(model, 'A', 'todo.event.create', { title: '孙事件', parentId: childId }).todoEvents.at(-1).parentId, childId);
  const same = run(model, 'A', 'todo.rename', { todoId: linkedId, title: '保留原归属', eventId });
  assert.equal(same.todos[1].eventId, eventId);
  const legacy = run(same, 'A', 'todo.update', { todoId: linkedId, title: '省略事件字段' });
  assert.equal(legacy.todos[1].eventId, eventId);
  assert.equal(run(legacy, 'A', 'todo.rename', { todoId: linkedId, title: '重新分组', eventId: otherEvent }).todos[1].eventId, otherEvent);
  assert.equal(run(legacy, 'A', 'todo.rename', { todoId: linkedId, title: '取消关联', eventId: null }).todos[1].eventId, undefined);
  const reopened = run(model, 'A', 'todo.event.setEnded', { eventId, ended: false }, LATER);
  assert.equal(run(reopened, 'A', 'todo.create', { title: '再次关联', eventTitle: '结束组' }).todos.at(-1).eventId, eventId);
  assert.deepEqual(model, before);
});

test('renaming an active event preserves its identity, hierarchy and historical and current tasks', () => {
  let model = run(createEmptyModel(), 'A', 'todo.create', { title: '全年规划', eventTitle: '规划' });
  model = run(model, 'A', 'todo.recordCompleted', {
    title: '准备里程碑', eventTitle: '旧事件名', startedAt: NOW, completedAt: LATER,
  }, LATER);
  const source = model.todos[1], eventId = source.eventId;
  model = run(model, 'A', 'todo.create', {
    title: '发验收邮件', eventId, followUpOf: source.id, slot: 2,
  }, LATER);
  model = run(model, 'A', 'todo.start', { todoId: model.todos[2].id }, LATER);
  model = run(model, 'A', 'todo.create', { title: '下阶段计划', eventTitle: '子事件' });
  const [parent, , child] = model.todoEvents.map(event => event.id);
  model = run(model, 'A', 'todo.event.setParent', { eventId, parentId: parent }, LATER);
  model = run(model, 'A', 'todo.event.setParent', { eventId: child, parentId: eventId }, LATER);
  const before = copy(model);
  const renamed = run(model, 'A', 'todo.event.rename', {
    eventId, title: '   发布里程碑   ', parentId: null, createdAt: '1900-01-01', deletedAt: NOW,
  }, LATER);
  assert.deepEqual(renamed, {
    ...before, revision: before.revision + 1,
    todoEvents: [before.todoEvents[0], { ...before.todoEvents[1], title: '发布里程碑' }, before.todoEvents[2]],
  });
  assert.deepEqual(model, before);
  assert.deepEqual(migrateLegacy(renamed, { now: LATER }), renamed);
  const unchanged = run(renamed, 'A', 'todo.event.rename', { eventId, title: ' 发布里程碑 ' });
  assert.deepEqual(unchanged, { ...renamed, revision: renamed.revision + 1 });
  const byNewTitle = run(renamed, 'A', 'todo.create', { title: '继续使用同一事件', eventTitle: '发布里程碑' });
  assert.equal(byNewTitle.todos.at(-1).eventId, eventId);
  assert.deepEqual(byNewTitle.todoEvents, renamed.todoEvents);
  const byOldTitle = run(renamed, 'A', 'todo.create', { title: '使用旧名的新事件', eventTitle: '旧事件名' });
  assert.notEqual(byOldTitle.todos.at(-1).eventId, eventId);
});

test('event rename enforces active per-member uniqueness and validates who can rename', () => {
  let model = createEmptyModel();
  for (const [actor, eventTitle] of [['A', '原名'], ['A', '同名限制'], ['A', '归档名'], ['B', '归档名']]) {
    model = run(model, actor, 'todo.create', { title: eventTitle, eventTitle });
  }
  const [eventId, , archivedId, partnerId] = model.todoEvents.map(event => event.id);
  model = run(model, 'A', 'todo.event.delete', { eventId: archivedId }, LATER);
  const before = copy(model);
  const rename = (id, title) => run(model, 'A', 'todo.event.rename', { eventId: id, title }, LATER);
  assert.throws(() => rename(eventId, ' 同名限制 '), { code: 'VALIDATION', message: /同名/ });
  assert.throws(() => rename(archivedId, '已删除不能改名'), { code: 'INVALID_STATE' });
  assert.throws(() => rename(partnerId, '没有权限'), { code: 'FORBIDDEN' });
  assert.throws(() => rename('todo-event:missing', '找不到'), { code: 'NOT_FOUND' });
  for (const title of ['', ' ', null, '事'.repeat(61)]) {
    assert.throws(() => rename(eventId, title), { code: 'VALIDATION' });
  }
  const renamed = rename(eventId, '归档名');
  assert.deepEqual(renamed.todoEvents, [{ ...before.todoEvents[0], title: '归档名' }, ...before.todoEvents.slice(1)]);
  assert.deepEqual(model, before);
  assert.deepEqual(migrateLegacy(renamed, { now: LATER }), renamed);
});

test('renaming a task only changes its title and update time, including completed or paused tasks', () => {
  let model = run(createEmptyModel(), 'A', 'todo.recordCompleted', {
    title: '旧验收名称', eventTitle: '版本发布', startedAt: NOW, completedAt: LATER,
  }, LATER);
  const source = model.todos[0];
  model = run(model, 'A', 'todo.create', {
    title: '旧下一步名称', note: '保留这段备注', weight: 60, eventId: source.eventId, followUpOf: source.id, slot: 2,
  }, LATER);
  const todoId = model.todos[1].id, pausedAt = '2026-11-25T05:30:00.000Z';
  model = run(model, 'A', 'todo.start', { todoId }, LATER);
  model = run(model, 'A', 'todo.pause', { todoId }, pausedAt);
  model = run(model, 'A', 'todo.event.delete', { eventId: source.eventId }, pausedAt);
  const now = '2026-11-25T06:00:00.000Z', before = copy(model);
  const rename = (current, id, title, time = now) => run(current, 'A', 'todo.rename', {
    todoId: id, title, note: '试图改备注', weight: 7, completed: false, startedAt: null,
  }, time);
  const running = rename(model, todoId, '  新下一步名称  ');
  assert.deepEqual(running.todos, [source, { ...before.todos[1], title: '新下一步名称', updatedAt: now }]);
  const completed = rename(running, source.id, '新验收名称');
  assert.deepEqual(completed.todos[0], { ...source, title: '新验收名称', updatedAt: now });
  assert.deepEqual(completed.todoEvents, before.todoEvents);
  assert.deepEqual(completed.todoSlots, before.todoSlots);
  assert.deepEqual(completed.todoFocus, before.todoFocus);
  assert.deepEqual(completed.activity || [], []);
  const repeated = rename(completed, source.id, ' 新验收名称 ', '2026-11-25T06:10:00.000Z');
  assert.deepEqual(repeated, { ...completed, revision: completed.revision + 1 });
  for (const invalid of ['', null, 'x'.repeat(121)]) {
    assert.throws(() => rename(completed, todoId, invalid), { code: 'VALIDATION' });
  }
  assert.throws(() => run(completed, 'B', 'todo.rename', { todoId, title: '对方改名' }), { code: 'FORBIDDEN' });
  const deleted = run(completed, 'A', 'todo.delete', { todoId: source.id }, now);
  assert.throws(() => rename(deleted, source.id, '不能改名'), { code: 'INVALID_STATE' });
  assert.deepEqual(model, before);
});

test('event manager edits can regroup paused or completed tasks while preserving other task data', () => {
  let model = run(createEmptyModel(), 'A', 'todo.recordCompleted', {
    title: '验收记录', eventTitle: '旧归属', startedAt: NOW, completedAt: LATER,
  }, LATER);
  const source = model.todos[0];
  model = run(model, 'A', 'todo.create', {
    title: '发送发布说明', note: '保留这段备注', weight: 60, eventId: source.eventId, followUpOf: source.id, slot: 2,
  }, LATER);
  const todoId = model.todos[1].id, pausedAt = '2026-11-25T05:30:00.000Z';
  model = run(model, 'A', 'todo.start', { todoId }, LATER);
  model = run(model, 'A', 'todo.pause', { todoId }, pausedAt);
  model = run(model, 'A', 'todo.event.delete', { eventId: source.eventId }, pausedAt);
  model = run(model, 'A', 'todo.create', { title: '目标事件任务', eventTitle: '目标事件' });
  model = run(model, 'B', 'todo.create', { title: '对方的任务', eventTitle: '对方的事件' });
  const [, destination, partner] = model.todoEvents, before = copy(model), now = '2026-11-25T06:00:00.000Z';
  const edit = (current, task, event, title = task.title) => run(current, 'A', 'todo.rename', { todoId: task.id, title, ...event }, now);
  const keepArchive = edit(model, source, { eventId: source.eventId });
  assert.deepEqual(keepArchive, { ...model, revision: model.revision + 1 });
  const moved = edit(model, model.todos[1], { eventId: destination.id });
  assert.deepEqual(moved.todos[1], { ...before.todos[1], eventId: destination.id, updatedAt: now });
  assert.deepEqual(moved.todoSlots, before.todoSlots);
  assert.deepEqual(moved.todoFocus, before.todoFocus);
  assert.deepEqual(moved.todoEvents, before.todoEvents);
  const cleared = edit(moved, source, { eventId: null }, '已归档的验收记录');
  const { eventId: oldEvent, ...noEvent } = source;
  assert.deepEqual(cleared.todos[0], { ...noEvent, title: '已归档的验收记录', updatedAt: now });
  for (const [selection, code] of [
    [{ eventId: oldEvent }, 'INVALID_STATE'],
    [{ eventId: partner.id }, 'FORBIDDEN'],
    [{ eventId: 'todo-event:missing' }, 'NOT_FOUND'],
    [{ eventId: destination.id, eventTitle: '两种选择' }, 'VALIDATION'],
  ]) assert.throws(() => edit(cleared, cleared.todos[0], selection), { code });

  const withNew = edit(cleared, cleared.todos[0], { eventTitle: ' 新阶段 ' });
  const newEvent = withNew.todoEvents.at(-1);
  assert.equal(newEvent.title, '新阶段');
  assert.equal(withNew.todos[0].eventId, newEvent.id);
  const reused = edit(withNew, withNew.todos[1], { eventTitle: '新阶段' });
  assert.deepEqual(reused.todoEvents, withNew.todoEvents);
  assert.equal(reused.todos[1].eventId, newEvent.id);
  assert.deepEqual(reused.activity || [], []);
  assert.deepEqual(model, before);
});

test('grouping started tasks only updates metadata and a failed quick replacement cannot leave an orphan event', () => {
  let model = run(createEmptyModel(), 'A', 'todo.create', { title: '正在做', slot: 1 });
  model = run(model, 'A', 'todo.start', { todoId: model.todos[0].id });
  const before = copy(model), todoId = model.todos[0].id;
  assert.throws(() => run(model, 'A', 'todo.create', { title: '不能替换', slot: 1, eventTitle: '不能留下的事件' }), { code: 'INVALID_STATE' });
  assert.equal(model.todoEvents, undefined);assert.deepEqual(model, before);
  const grouped = run(model, 'A', 'todo.update', { todoId, title: '继续做', eventTitle: '工作事件' }, LATER);
  assert.equal(grouped.todos[0].startedAt, model.todos[0].startedAt);assert.deepEqual(grouped.todoSlots, model.todoSlots);assert.deepEqual(grouped.todoFocus, model.todoFocus);
  assert.equal(grouped.todoEvents[0].title, '工作事件');assert.equal(grouped.todos[0].eventId, grouped.todoEvents[0].id);
});

test('creating a next step records provenance independently from its event and four-slot assignment', () => {
  let model = run(createEmptyModel(), 'A', 'todo.recordCompleted', { title: '确认验收记录', completedAt: NOW, eventTitle: '版本发布' });
  const source = model.todos[0];
  model = run(model, 'A', 'todo.create', { title: '发团队确认', followUpOf: source.id, eventTitle: '团队协作', slot: 1 }, LATER);
  const nextStep = model.todos[1];
  assert.equal(nextStep.followUpOf, source.id);
  assert.equal(nextStep.eventId, model.todoEvents[1].id);
  assert.equal(model.todoSlots.A[1].todoId, nextStep.id);
  assert.equal(nextStep.startedAt, undefined);
  assert.equal(Object.hasOwn(source, 'followUpOf'), false);

  model = run(model, 'A', 'todo.update', { todoId: nextStep.id, title: '发给团队确认', followUpOf: nextStep.id }, LATER);
  assert.equal(model.todos[1].followUpOf, source.id, 'editing a task cannot replace where it came from');
  model = run(model, 'A', 'todo.setCompleted', { todoId: source.id, completed: false }, LATER);
  assert.equal(model.todos[0].completed, false);
  model = run(model, 'A', 'todo.delete', { todoId: source.id }, LATER);
  assert.equal(model.todos[0].deletedAt, LATER);
  assert.equal(model.todos[1].followUpOf, source.id);
  assert.deepEqual(migrateLegacy(model, { now: LATER }), model);
});

test('next-step creation rejects unavailable sources and stored provenance rejects dangling and cross-owner links', () => {
  let model = run(createEmptyModel(), 'A', 'todo.create', { title: '还未完成' });
  model = run(model, 'A', 'todo.recordCompleted', { title: '已删除', completedAt: NOW });
  model = run(model, 'A', 'todo.delete', { todoId: model.todos[1].id });
  model = run(model, 'B', 'todo.recordCompleted', { title: '对方的完成记录', completedAt: NOW });
  const [unfinished, deleted, foreign] = model.todos;
  const before = copy(model);
  for (const [followUpOf, code] of [[null, 'VALIDATION'], ['todo:missing', 'NOT_FOUND'], [unfinished.id, 'INVALID_STATE'], [deleted.id, 'INVALID_STATE'], [foreign.id, 'FORBIDDEN']]) {
    assert.throws(() => run(model, 'A', 'todo.create', { title: '不会保存', followUpOf, eventTitle: '不会创建的事件', slot: 1 }), { code });
    assert.deepEqual(model, before);
  }
  for (const followUpOf of [null, unfinished.id, foreign.id, 'todo:missing']) {
    const todos = [{ ...unfinished, followUpOf }, deleted, foreign];
    assert.throws(() => run({ ...model, todos }, 'A', 'workday.set', { date: '2026-11-25', isWorkday: true }), { code: 'VALIDATION' });
  }
});

function fixture(model) {
  const appId = 'wx0123456789abcdef', principals = { A: { kind: 'web', uid: 'todo-events-a' }, B: { kind: 'web', uid: 'todo-events-b' } };
  if (!model) {
    model = run(createEmptyModel(), 'A', 'todo.create', { title: 'A_PRIVATE_TASK', eventTitle: 'A_PRIVATE_EVENT', slot: 0 });
    model = run(model, 'B', 'todo.create', { title: 'B_PRIVATE_TASK', eventTitle: 'B_PRIVATE_EVENT', slot: 3 });
  }
  let record = { schemaVersion: 1, wechatAppId: appId, model, members: { A: { cloudbaseUid: principals.A.uid }, B: { cloudbaseUid: principals.B.uid } }, bindings: { A: null, B: null }, requests: [] }, writes = 0, now = NOW, tail = Promise.resolve(), sequence = 0;
  const service = createPlannerService({ applyCommand, wechatAppId: appId, clock: () => now, store: { transact(callback) { const pending = tail.then(async () => { const result = await callback(copy(record)); if (result.next) { record = result.next; writes++; } return copy(result.result); }); tail = pending.catch(() => {}); return pending; } } });
  const request = (type, payload, revision = record.model.revision, id = `todo-events-service-${++sequence}`) => ({ action: 'command', expectedRevision: revision, command: { id, type, payload } });
  return { appId, principals, service, request, setNow(value) { now = value; }, get record() { return copy(record); }, get writes() { return writes; } };
}
function assertOwn(response, actor) {
  assert.equal(response.ok, true, JSON.stringify(response));
  assert.ok(response.data.model.todoEvents.every(event => event.owner === actor));assert.ok(response.data.model.todos.every(todo => todo.owner === actor));
  const partner = actor === 'A' ? 'B' : 'A';assert.equal(JSON.stringify(response).includes(`${partner}_PRIVATE_EVENT`), false);assert.equal(JSON.stringify(response).includes(`${partner}_PRIVATE_TASK`), false);
}

test('bootstrap, all command receipts, retries and WeChat bindings expose only own groups without erasing partner data', async () => {
  const f = fixture(), before = f.record;
  for (const actor of ['A', 'B']) assertOwn(await f.service({ action: 'bootstrap', actor: actor === 'A' ? 'B' : 'A' }, f.principals[actor]), actor);
  const event = f.request('todo.create', { title: '内联原子保存', eventTitle: '新私有事件', slot: 2 });
  const saved = await f.service(event, f.principals.A);assertOwn(saved, 'A');assert.equal(saved.data.model.todos.at(-1).eventId, saved.data.model.todoEvents.at(-1).id);
  f.setNow(LATER);assert.deepEqual(await f.service(copy(event), f.principals.A), saved);assert.equal(f.writes, 1);
  assert.deepEqual(f.record.model.todoEvents[1], before.model.todoEvents[1]);assert.deepEqual(f.record.model.todos[1], before.model.todos[1]);
  const groupedRecord = await f.service(f.request('todo.recordCompleted', { title: '补录归同事件', completedAt: NOW, eventId: saved.data.model.todoEvents.at(-1).id }), f.principals.A);assertOwn(groupedRecord, 'A');
  const normal = await f.service(f.request('workday.set', { date: '2026-11-25', isWorkday: true }), f.principals.B);assertOwn(normal, 'B');assert.equal(normal.data.model.todoEvents.length, 1);
  const binding = await f.service({ action: 'createBinding' }, f.principals.A);assert.equal(binding.data.model, undefined);
  const wechat = { kind: 'wechat', appId: f.appId, openId: 'todo-events-wechat-a' };
  assertOwn(await f.service({ action: 'claimBinding', code: binding.data.code }, wechat), 'A');assertOwn(await f.service({ action: 'bootstrap' }, wechat), 'A');
  const old = fixture(createEmptyModel());assert.equal((await old.service({ action: 'bootstrap' }, old.principals.A)).data.model.todoEvents, undefined);
});

test('event deletion receipts are private and stale assignment requests cannot revive a deleted group', async () => {
  const f = fixture(), before = f.record.model, { id: eventId } = before.todoEvents[0];
  const deleteEvent = f.request('todo.event.delete', { eventId });
  const staleTodo = f.request('todo.create', { title: '旧页面仍选中这个组', eventId });
  f.setNow(LATER);
  const deleted = await f.service(deleteEvent, f.principals.A);
  assertOwn(deleted, 'A');
  assert.deepEqual(deleted.data.model.todoEvents, [{ ...before.todoEvents[0], deletedAt: LATER }]);
  assert.deepEqual(deleted.data.model.todos, [before.todos[0]]);
  assert.deepEqual(await f.service(copy(deleteEvent), f.principals.A), deleted);
  assert.equal((await f.service(staleTodo, f.principals.A)).error.code, 'CONFLICT');
  const refreshed = { ...staleTodo, expectedRevision: f.record.model.revision };
  assert.equal((await f.service(refreshed, f.principals.A)).error.code, 'INVALID_STATE');
  const denied = await f.service(f.request('todo.event.delete', { eventId }), f.principals.B);
  assert.equal(denied.error.code, 'FORBIDDEN');
  const partner = await f.service({ action: 'bootstrap' }, f.principals.B);
  assertOwn(partner, 'B');
  assert.deepEqual(partner.data.model.todoEvents, [before.todoEvents[1]]);
  assert.equal(f.writes, 1);
});

test('hierarchy and rename receipts are private, deduplicated, and compatible with older updates', async () => {
  let model = run(createEmptyModel(), 'A', 'todo.create', { title: 'A_PRIVATE_TASK', eventTitle: 'A_PRIVATE_EVENT' });
  model = run(model, 'A', 'todo.create', { title: '子任务', note: '保留备注', eventTitle: '子事件', slot: 0 });
  model = run(model, 'B', 'todo.create', { title: 'B_PRIVATE_TASK', eventTitle: 'B_PRIVATE_EVENT' });
  const f = fixture(model), [parent, child] = model.todoEvents.map(event => event.id), todoId = model.todos[1].id;
  const setParent = f.request('todo.event.setParent', { eventId: child, parentId: parent });
  const stale = f.request('todo.rename', { todoId, title: '旧快照提交', eventId: null });
  const linked = await f.service(setParent, f.principals.A);
  assertOwn(linked, 'A');
  assert.equal(linked.data.model.todoEvents[1].parentId, parent);
  assert.deepEqual(await f.service(copy(setParent), f.principals.A), linked);
  assert.equal((await f.service(stale, f.principals.A)).error.code, 'CONFLICT');

  f.setNow(LATER);
  const rename = f.request('todo.rename', { todoId, title: '新标题', eventId: parent });
  const renamed = await f.service(rename, f.principals.A);
  assertOwn(renamed, 'A');
  assert.deepEqual(renamed.data.model.todos[1], { ...model.todos[1], title: '新标题', eventId: parent, updatedAt: LATER });
  assert.deepEqual(await f.service(copy(rename), f.principals.A), renamed);
  const legacy = await f.service(f.request('todo.update', { todoId, title: '旧端标题', note: '旧端备注' }), f.principals.A);
  assertOwn(legacy, 'A');
  assert.equal(legacy.data.model.todoEvents[1].parentId, parent);
  assert.equal(legacy.data.model.todos[1].eventId, parent);
  const partner = await f.service({ action: 'bootstrap' }, f.principals.B);
  assertOwn(partner, 'B');
  assert.deepEqual(partner.data.model.todoEvents, [model.todoEvents[2]]);
  assert.equal(f.writes, 3);
});

test('event rename receipts are private, retryable and reject stale writes', async () => {
  const f = fixture(), before = f.record.model, eventId = before.todoEvents[0].id;
  const rename = f.request('todo.event.rename', { eventId, title: '发布清单' });
  const stale = f.request('todo.event.rename', { eventId, title: '旧页面提交' });
  const saved = await f.service(rename, f.principals.A);
  assertOwn(saved, 'A');
  assert.deepEqual(saved.data.model.todoEvents, [{ ...before.todoEvents[0], title: '发布清单' }]);
  assert.deepEqual(saved.data.model.todos, [before.todos[0]]);
  f.setNow(LATER);
  assert.deepEqual(await f.service(copy(rename), f.principals.A), saved);
  assert.equal((await f.service(stale, f.principals.A)).error.code, 'CONFLICT');
  const partner = await f.service({ action: 'bootstrap' }, f.principals.B);
  assertOwn(partner, 'B');
  assert.deepEqual(partner.data.model.todoEvents, [before.todoEvents[1]]);
  assert.equal(f.writes, 1);
});

test('event creation receipts preserve the parent and reject stale competing requests without creating duplicates', async () => {
  const f = fixture(), original = f.record.model, parentId = original.todoEvents[0].id;
  const first = f.request('todo.event.create', { title: '深度计划', parentId });
  const competing = f.request('todo.event.create', { title: '深度计划' });
  const saved = await f.service(first, f.principals.A);
  assertOwn(saved, 'A');
  assert.deepEqual(saved.data.model.todoEvents.at(-1), {
    id: `todo-event:${first.command.id}`, owner: 'A', createdAt: NOW, title: '深度计划', parentId,
  });
  assert.deepEqual(await f.service(copy(first), f.principals.A), saved);
  assert.equal((await f.service(competing, f.principals.A)).error.code, 'CONFLICT');
  assert.equal((await f.service({ ...competing, expectedRevision: f.record.model.revision }, f.principals.A)).error.code, 'VALIDATION');
  assert.equal(f.writes, 1);
  assert.deepEqual(f.record.model.todos, original.todos);
  assert.deepEqual((await f.service({ action: 'bootstrap' }, f.principals.B)).data.model.todoEvents, [original.todoEvents[1]]);
});

test('event status receipts persist once and stale clients cannot attach a task after an event ends', async () => {
  const f = fixture(), original = f.record.model, eventId = original.todoEvents[0].id;
  const end = f.request('todo.event.setEnded', { eventId, ended: true });
  const stale = f.request('todo.create', { title: '旧界面的任务', eventId });
  f.setNow(LATER);
  const saved = await f.service(end, f.principals.A);
  assertOwn(saved, 'A');
  assert.equal(saved.data.model.todoEvents[0].endedAt, LATER);
  assert.deepEqual(await f.service(copy(end), f.principals.A), saved);
  assert.equal((await f.service(stale, f.principals.A)).error.code, 'CONFLICT');
  const refreshed = { ...stale, expectedRevision: f.record.model.revision };
  assert.equal((await f.service(refreshed, f.principals.A)).error.code, 'INVALID_STATE');
  assert.deepEqual((await f.service({ action: 'bootstrap' }, f.principals.B)).data.model.todoEvents, [original.todoEvents[1]]);
  assert.deepEqual(f.record.model.todos, original.todos);
  assert.equal(f.writes, 1);
});

test('next-step receipts are idempotent and reveal no provenance across members', async () => {
  const f = fixture();
  const source = f.record.model.todos[0];
  const completed = await f.service(f.request('todo.setCompleted', { todoId: source.id, completed: true }), f.principals.A);
  assert.equal(completed.ok, true);
  const request = f.request('todo.create', { title: '确认发布说明', eventId: source.eventId, followUpOf: source.id, slot: 0 });
  const saved = await f.service(request, f.principals.A);
  assertOwn(saved, 'A');
  const nextStep = saved.data.model.todos.at(-1);
  assert.equal(nextStep.followUpOf, source.id);
  assert.equal(saved.data.model.todoSlots.A[0].todoId, nextStep.id);

  f.setNow(LATER);
  assert.deepEqual(await f.service(copy(request), f.principals.A), saved);
  const partner = await f.service({ action: 'bootstrap' }, f.principals.B);
  assertOwn(partner, 'B');
  assert.equal(JSON.stringify(partner).includes(source.id), false);
  assert.equal(JSON.stringify(partner).includes(nextStep.id), false);
  const forbidden = await f.service(f.request('todo.create', { title: '不能引用对方', followUpOf: source.id }), f.principals.B);
  assert.equal(forbidden.error.code, 'FORBIDDEN');
  assert.equal(f.writes, 2);
});

test('concurrent same-owner inline titles reuse one event after conflict refresh, while another owner gets an independent group', async () => {
  const f = fixture(createEmptyModel()), revision = f.record.model.revision;
  const first = f.request('todo.create', { title: '第一个任务', eventTitle: ' 一场分享 ' }, revision);
  const second = f.request('todo.create', { title: '第二个任务', eventTitle: '一场分享' }, revision);
  const responses = await Promise.all([f.service(first, f.principals.A), f.service(second, f.principals.A)]);
  assert.equal(responses.filter(response => response.ok).length, 1);assert.equal(responses.find(response => !response.ok).error.code, 'CONFLICT');
  assert.equal(f.record.model.todos.length, 1);assert.equal(f.record.model.todoEvents.length, 1);
  const failed = responses[0].ok ? second : first;failed.expectedRevision = f.record.model.revision;
  const retried = await f.service(failed, f.principals.A);assert.equal(retried.ok, true, JSON.stringify(retried));
  assert.equal(f.record.model.todos.length, 2);assert.equal(f.record.model.todoEvents.length, 1);assert.equal(new Set(f.record.model.todos.map(todo => todo.eventId)).size, 1);
  const partner = await f.service(f.request('todo.create', { title: '另一个人的分享', eventTitle: '一场分享' }), f.principals.B);assertOwn(partner, 'B');assert.equal(f.record.model.todoEvents.length, 2);
});

test('service rejection of a locked target or foreign event leaves no task, event or receipt behind', async () => {
  const f = fixture();const started = await f.service(f.request('todo.start', { todoId: f.record.model.todos[0].id }), f.principals.A);assert.equal(started.ok, true);
  const before = f.record, writes = f.writes;
  const locked = await f.service(f.request('todo.create', { title: '不能替换', slot: 0, eventTitle: '不能留下的事件' }), f.principals.A);
  assert.equal(locked.error.code, 'INVALID_STATE');assert.deepEqual(f.record, before);assert.equal(f.writes, writes);
  const foreign = await f.service(f.request('todo.create', { title: '不能跨账号挂接', eventId: before.model.todoEvents[1].id }), f.principals.A);
  assert.equal(foreign.error.code, 'FORBIDDEN');assert.deepEqual(f.record, before);assert.equal(f.writes, writes);
  const both = await f.service(f.request('todo.recordCompleted', { title: '含糊事件选择', completedAt: NOW, eventId: null, eventTitle: '新事件' }), f.principals.A);
  assert.equal(both.error.code, 'VALIDATION');assert.deepEqual(f.record, before);
});
