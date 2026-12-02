'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEmptyModel, applyCommand, migrateLegacy } = require('../packages/domain/index.cjs');
const { createPlannerService } = require('../cloudfunctions/planner/service.cjs');

const CREATED = '2026-11-26T01:00:00.000Z';
const STARTED = '2026-11-26T02:00:00.000Z';
const PAUSED = '2026-11-26T02:30:00.000Z';
const CONVERTED = '2026-11-26T03:30:00.000Z';
const COMMUNICATED = '2026-11-26T05:30:00.000Z';
let serial = 0;

const command = (type, payload) => ({ id: `todo-communication-test-${++serial}`, type, payload });
const run = (model, type, payload, now = CREATED, actor = 'A') => applyCommand(model, actor, command(type, payload), { now });

test('converting a paused slot task preserves history and releases its position just like normal completion', () => {
  let model = run(createEmptyModel(), 'todo.recordCompleted', { title: '发布前检查', completedAt: CREATED, eventTitle: '发布' });
  const source = model.todos[0];
  for (let slot = 0; slot <= 4; slot++) {
    if (slot === 4) model = run(model, 'todo.slot.add', {});
    model = run(model, 'todo.create', {
      title: `第 ${slot + 1} 件事`, note: '原有工作笔记', weight: 7, eventId: source.eventId, followUpOf: source.id, slot,
    });
  }
  model = run(model, 'todo.create', { title: '对方待办', slot: 2 }, CREATED, 'B');
  const todoId = model.todos[5].id;
  model = run(model, 'todo.start', { todoId }, STARTED);
  model = run(model, 'todo.pause', { todoId }, PAUSED);
  const before = structuredClone(model);
  assert.throws(() => run(model, 'todo.communication.convert', { todoId, kind: 'meeting', description: '不能保存' }, STARTED), { code: 'VALIDATION' });
  const ordinaryCompletion = run(model, 'todo.setCompleted', { todoId, completed: true }, CONVERTED);
  const result = run(model, 'todo.communication.convert', {
    todoId, kind: 'meeting', description: '  核对反馈\n\n确认上线时间  ', completedAt: CREATED, createdAt: PAUSED, owner: 'B',
  }, CONVERTED);
  assert.equal(result.todos[5].completed, true);
  assert.equal(result.todos[5].completedAt, CONVERTED);
  assert.deepEqual(result.todos[5].pausePeriods, [{ startAt: PAUSED, endAt: CONVERTED }]);
  assert.deepEqual(result.todos[5].communication, { kind: 'meeting', createdAt: CONVERTED, description: '核对反馈\n\n确认上线时间' });
  const completed = structuredClone(ordinaryCompletion);
  completed.todos[5].communication = result.todos[5].communication;
  assert.deepEqual(result, completed);
  assert.equal(result.todoSlots.A.length, 4);
  assert.equal(result.todoFocus.A, null);
  assert.deepEqual(result.todoSlots.B, before.todoSlots.B);
  assert.deepEqual(result.activity || [], []);
  assert.deepEqual(model, before);
});

test('notice descriptions, completion and reopening are separate from existing ToDo completion and time', () => {
  const history = run(createEmptyModel(), 'todo.recordCompleted', {
    title: '在会议上核对', eventTitle: '发布', startedAt: CREATED, completedAt: STARTED,
  }, STARTED);
  const source = history.todos[0], todoId = source.id;
  const converted = run(history, 'todo.communication.convert', { todoId, kind: 'notice', description: '待周知信息' }, CONVERTED);
  const { communication, ...work } = converted.todos[0];
  assert.deepEqual(work, source);
  assert.deepEqual(communication, { kind: 'notice', createdAt: CONVERTED, description: '待周知信息' });
  const duplicate = run(converted, 'todo.communication.convert', { todoId, kind: 'meeting', description: '不能覆盖' }, COMMUNICATED);
  assert.deepEqual(duplicate, { ...converted, revision: converted.revision + 1 });
  assert.throws(() => run(converted, 'todo.communication.setCompleted', { todoId, completed: true }, STARTED), { code: 'VALIDATION' });
  const updated = run(converted, 'todo.communication.update', {
    todoId, kind: 'meeting', description: '  修订沟通说明  ', title: '不能改标题', startedAt: null, completedAt: CREATED,
  }, COMMUNICATED).todos[0];
  assert.deepEqual(updated, { ...source, communication: { ...communication, description: '修订沟通说明' } });
  const done = run(converted, 'todo.communication.setCompleted', { todoId, completed: true }, COMMUNICATED);
  assert.deepEqual(done.todos[0], { ...source, communication: { ...communication, completedAt: COMMUNICATED } });
  const reopened = run(done, 'todo.communication.setCompleted', { todoId, completed: false }, COMMUNICATED);
  assert.deepEqual(reopened.todos, converted.todos);
  assert.deepEqual(reopened.todoSlots, converted.todoSlots);
  assert.deepEqual(migrateLegacy(done, { now: COMMUNICATED }), done);
  const repeated = run(done, 'todo.communication.setCompleted', { todoId, completed: true }, '2026-11-26T06:00:00.000Z');
  assert.deepEqual(repeated.todos, done.todos);
});

test('communication commands enforce owner, valid value and lifecycle guards', () => {
  const ordinary = run(createEmptyModel(), 'todo.create', { title: '沟通测试' });
  const todoId = ordinary.todos[0].id;
  const convert = { todoId, kind: 'meeting', description: '私有说明' };
  for (const [type, payload] of [
    ['todo.communication.convert', convert], ['todo.communication.update', convert],
    ['todo.communication.setCompleted', { todoId, completed: true }],
  ]) assert.throws(() => run(ordinary, type, payload, CONVERTED, 'B'), { code: 'FORBIDDEN' });
  assert.throws(() => run(ordinary, 'todo.communication.update', convert, CONVERTED), { code: 'INVALID_STATE' });
  assert.throws(() => run(ordinary, 'todo.communication.setCompleted', { todoId, completed: true }, CONVERTED), { code: 'INVALID_STATE' });
  for (const kind of [undefined, null, 'unknown']) {
    assert.throws(() => run(ordinary, 'todo.communication.convert', { ...convert, kind }, CONVERTED), { code: 'VALIDATION' });
  }
  for (const description of [undefined, '', ' \n ', null, false, '事'.repeat(2001), '无效\u0000内容']) {
    assert.throws(() => run(ordinary, 'todo.communication.convert', { ...convert, description }, CONVERTED), { code: 'VALIDATION' });
  }
  const meeting = run(ordinary, 'todo.communication.convert', convert, CONVERTED);
  assert.equal(meeting.todos[0].completedAt, CONVERTED);
  assert.equal(meeting.todos[0].startedAt, undefined);
  for (const description of [undefined, '', ' \n ', null, '事'.repeat(2001)]) {
    assert.throws(() => run(meeting, 'todo.communication.update', { todoId, description }, CONVERTED), { code: 'VALIDATION' });
  }
  assert.throws(() => run(meeting, 'todo.communication.setCompleted', { todoId, completed: 'true' }, CONVERTED), { code: 'VALIDATION' });
  assert.throws(() => run(meeting, 'todo.setCompleted', { todoId, completed: false }, CONVERTED), { code: 'INVALID_STATE' });
  assert.throws(() => run(meeting, 'todo.slot.set', { todoId, slot: 0 }, CONVERTED), { code: 'INVALID_STATE' });
  assert.throws(() => run(meeting, 'todo.delete', { todoId }, CONVERTED), { code: 'INVALID_STATE' });
  const done = run(meeting, 'todo.communication.setCompleted', { todoId, completed: true }, COMMUNICATED);
  assert.throws(() => run(done, 'todo.setCompleted', { todoId, completed: false }, COMMUNICATED), { code: 'INVALID_STATE' });
  const deleted = run(done, 'todo.delete', { todoId }, COMMUNICATED);
  assert.equal(deleted.todos[0].deletedAt, COMMUNICATED);
  for (const [type, payload] of [
    ['todo.communication.convert', convert], ['todo.communication.update', convert],
    ['todo.communication.setCompleted', { todoId, completed: false }],
  ]) assert.throws(() => run(deleted, type, payload, COMMUNICATED), { code: 'INVALID_STATE' });
});

test('stored communication shape requires completed work, a description and ordered canonical timestamps', () => {
  const ordinary = run(createEmptyModel(), 'todo.create', { title: '沟通测试' });
  const todoId = ordinary.todos[0].id;
  const completed = run(ordinary, 'todo.setCompleted', { todoId, completed: true }, STARTED);
  const valid = { kind: 'notice', createdAt: CONVERTED, description: '沟通说明', completedAt: COMMUNICATED };
  for (const communication of [
    null, [], { createdAt: CONVERTED }, { ...valid, kind: 'unknown' }, { ...valid, description: false },
    { ...valid, description: ' ' }, { ...valid, createdAt: '2026-11-26T03:30:00Z' },
    { ...valid, createdAt: CREATED }, { ...valid, completedAt: null }, { ...valid, completedAt: PAUSED },
  ]) assert.throws(() => migrateLegacy({ ...completed, todos: [{ ...completed.todos[0], communication }] }, { now: COMMUNICATED }), { code: 'VALIDATION' });
  assert.throws(() => migrateLegacy({ ...ordinary, todos: [{ ...ordinary.todos[0], communication: valid }] }, { now: COMMUNICATED }), { code: 'VALIDATION' });
  assert.deepEqual(migrateLegacy(completed, { now: COMMUNICATED }), completed);
});

test('meeting ranges can be backfilled across days and corrected independently of both completion records', () => {
  const original = run(createEmptyModel(), 'todo.recordCompleted', {
    title: '确认发布时间', eventTitle: '发布', startedAt: CREATED, completedAt: STARTED,
  }, STARTED);
  const todoId = original.todos[0].id;
  const convert = kind => run(original, 'todo.communication.convert', { todoId, kind, description: '沟通说明' }, CONVERTED);
  const meeting = convert('meeting');
  const setTime = (model, meetingTime, actor = 'A') => run(model, 'todo.communication.setMeetingTime', { todoId, meetingTime }, COMMUNICATED, actor);
  const meetingTime = { startAt: '2026-11-25T15:45:00.000Z', endAt: '2026-11-25T16:35:00.000Z' };
  assert.throws(() => setTime(original, meetingTime), { code: 'INVALID_STATE' });
  assert.throws(() => setTime(convert('notice'), meetingTime), { code: 'INVALID_STATE' });
  assert.throws(() => setTime(meeting, meetingTime, 'B'), { code: 'FORBIDDEN' });
  for (const invalid of [undefined, [], { startAt: CREATED }, { ...meetingTime, startAt: '2026-11-25T15:45:00Z' },
    { startAt: STARTED, endAt: CREATED }, { startAt: STARTED, endAt: STARTED },
    { startAt: COMMUNICATED, endAt: '2026-11-26T05:31:00.000Z' }]) {
    assert.throws(() => setTime(meeting, invalid), { code: 'VALIDATION' });
  }
  const saved = setTime(meeting, { ...meetingTime, owner: 'B' });
  assert.deepEqual(saved.todos[0], { ...original.todos[0], communication: { ...meeting.todos[0].communication, meetingTime } });
  assert.deepEqual(migrateLegacy(saved, { now: COMMUNICATED }), saved);
  for (const communication of [{ ...saved.todos[0].communication, kind: 'notice' }, { ...saved.todos[0].communication, meetingTime: null },
    { ...saved.todos[0].communication, meetingTime: { startAt: STARTED, endAt: CREATED } }]) {
    assert.throws(() => migrateLegacy({ ...saved, todos: [{ ...saved.todos[0], communication }] }, { now: COMMUNICATED }), { code: 'VALIDATION' });
  }
  const done = run(saved, 'todo.communication.setCompleted', { todoId, completed: true }, COMMUNICATED);
  const correctedTime = { startAt: CONVERTED, endAt: COMMUNICATED };
  const corrected = setTime(done, correctedTime);
  assert.deepEqual(corrected.todos[0], { ...done.todos[0], communication: { ...done.todos[0].communication, meetingTime: correctedTime } });
  const cleared = setTime(corrected, null);
  assert.deepEqual(cleared.todos[0], { ...meeting.todos[0], communication: { ...meeting.todos[0].communication, completedAt: COMMUNICATED } });
  const deleted = run(done, 'todo.delete', { todoId }, COMMUNICATED);
  assert.throws(() => setTime(deleted, meetingTime), { code: 'INVALID_STATE' });
});

test('a completed meeting can atomically create several unslotted todos with independent events', () => {
  let model = run(createEmptyModel(), 'todo.recordCompleted', { title: '跨组会议', eventTitle: '研发', completedAt: STARTED }, STARTED);
  model = run(model, 'todo.event.create', { title: '体验' }, STARTED);
  model = run(model, 'todo.event.create', { title: '对方私有事件' }, STARTED, 'B');
  const [development, design, partner] = model.todoEvents;
  const todoId = model.todos[0].id;
  const convert = kind => run(model, 'todo.communication.convert', { todoId, kind, description: '讨论多个方向的工作' }, CONVERTED);
  const complete = state => run(state, 'todo.communication.setCompleted', { todoId, completed: true }, COMMUNICATED);
  const create = (state, tasks, actor = 'A') => run(state, 'todo.communication.createFollowUps', { todoId, tasks }, COMMUNICATED, actor);
  const meeting = convert('meeting');
  const done = complete(meeting);
  const tasks = [
    { title: ' 验证接口 ', eventId: development.id },
    { title: '更新原型', eventId: design.id },
    { title: '安排同步', eventTitle: '协作' },
    { title: '发同步纪要', eventTitle: '协作' },
    { title: '补充材料', eventId: null, slot: 0 },
  ];
  assert.throws(() => create(meeting, tasks), { code: 'INVALID_STATE' });
  assert.throws(() => create(complete(convert('notice')), tasks), { code: 'INVALID_STATE' });
  assert.throws(() => create(done, tasks, 'B'), { code: 'FORBIDDEN' });
  assert.throws(() => create(done, []), { code: 'VALIDATION' });
  assert.throws(() => create(done, Array.from({ length: 21 }, () => tasks[0])), { code: 'VALIDATION' });
  const before = structuredClone(done);
  assert.throws(() => create(done, [...tasks, { title: '不能关联', eventId: partner.id }]), { code: 'FORBIDDEN' });
  assert.throws(() => create(done, [...tasks, { title: ' ' }]), { code: 'VALIDATION' });
  assert.deepEqual(done, before);
  const result = create(done, tasks);
  assert.equal(result.revision, done.revision + 1);
  assert.deepEqual(result.todos[0], done.todos[0]);
  assert.deepEqual(result.todoSlots, done.todoSlots);
  const collaboration = result.todoEvents.find(event => event.title === '协作');
  assert.equal(result.todoEvents.length, done.todoEvents.length + 1);
  assert.deepEqual(result.todos.slice(1).map(todo => [todo.title, todo.eventId, todo.followUpOf, todo.completed]), [
    ['验证接口', development.id, todoId, false], ['更新原型', design.id, todoId, false],
    ['安排同步', collaboration.id, todoId, false], ['发同步纪要', collaboration.id, todoId, false],
    ['补充材料', undefined, todoId, false],
  ]);
});

test('standalone meetings manage timing, event and completion independent of todo slots', () => {
  const empty = createEmptyModel();
  const added = run(empty, 'todo.meeting.create', { title: '项目讨论', eventTitle: '研发' });
  const [meeting] = added.todoMeetings;
  assert.match(meeting.id, /^todo-meeting:/);
  assert.equal(meeting.description, '');
  assert.equal(meeting.eventId, added.todoEvents[0].id);
  assert.equal(added.todos, undefined);
  assert.equal(added.todoSlots, undefined);
  const meetingId = meeting.id;
  const changed = run(added, 'todo.meeting.update', { meetingId, title: '复盘讨论', description: '梳理后续安排', eventTitle: '复盘' }, STARTED);
  const meetingTime = { startAt: STARTED, endAt: CONVERTED };
  assert.throws(() => run(changed, 'todo.meeting.setCompleted', { meetingId, completed: true }, STARTED), { code: 'VALIDATION' });
  assert.throws(() => run(changed, 'todo.meeting.setTime', { meetingId, meetingTime }, CONVERTED, 'B'), { code: 'FORBIDDEN' });
  const timed = run(changed, 'todo.meeting.setTime', { meetingId, meetingTime }, STARTED);
  assert.deepEqual(timed.todoMeetings[0].meetingTime, meetingTime);
  assert.equal(timed.todoMeetings[0].completedAt, undefined);
  assert.throws(() => run(timed, 'todo.meeting.setCompleted', { meetingId, completed: true }, STARTED), { code: 'VALIDATION' });
  const done = run(timed, 'todo.meeting.setCompleted', { meetingId, completed: true }, COMMUNICATED);
  assert.deepEqual(done.todoMeetings[0], {
    ...meeting, title: '复盘讨论', description: '梳理后续安排', eventId: done.todoEvents[1].id,
    meetingTime, updatedAt: COMMUNICATED, completedAt: CONVERTED,
  });
  const tasks = [{ title: '评估风险', eventId: meeting.eventId }, { title: '记录结论', eventId: done.todoMeetings[0].eventId }];
  assert.throws(() => run(timed, 'todo.meeting.createFollowUps', { meetingId, tasks }, COMMUNICATED), { code: 'INVALID_STATE' });
  const followed = run(done, 'todo.meeting.createFollowUps', { meetingId, tasks }, COMMUNICATED);
  assert.deepEqual(followed.todos.map(item => [item.title, item.eventId, item.followUpOfMeeting, item.completed]),
    tasks.map(item => [item.title, item.eventId, meetingId, false]));
  assert.equal(followed.todoSlots, undefined);
  const reopened = run(followed, 'todo.meeting.setCompleted', { meetingId, completed: false }, COMMUNICATED);
  assert.equal(reopened.todoMeetings[0].completedAt, undefined);
  assert.deepEqual(reopened.todoMeetings[0].meetingTime, meetingTime);
  assert.deepEqual(reopened.todos, followed.todos);
  assert.deepEqual(migrateLegacy(reopened, { now: COMMUNICATED }), reopened);
});

test('checked meeting follow-ups fill vacancies in form order, then grow the grid without starting or replacing tasks', () => {
  let model = run(createEmptyModel(), 'todo.meeting.create', { title: '上线沟通' });
  const meetingId = model.todoMeetings[0].id;
  for (let slot = 0; slot < 4; slot++) model = run(model, 'todo.create', { title: `原待办 ${slot}`, slot });
  model = run(model, 'todo.create', { title: '对方待办', slot: 1 }, CREATED, 'B');
  model = run(model, 'todo.slot.set', { todoId: null, slot: 1 });
  model = run(model, 'todo.start', { todoId: model.todos[0].id }, STARTED);
  model = run(model, 'todo.start', { todoId: model.todos[2].id }, STARTED);
  model = run(model, 'todo.pause', { todoId: model.todos[2].id }, PAUSED);
  model = run(model, 'todo.meeting.setCompleted', { meetingId, completed: true, meetingTime: { startAt: STARTED, endAt: CONVERTED } }, COMMUNICATED);
  const tasks = [
    { title: '发纪要', eventTitle: '协作', putInSlot: true },
    { title: '以后整理', putInSlot: false },
    { title: '确认验收', eventTitle: '发布', putInSlot: true },
    { title: '旧版请求只进列表' },
    { title: '核对发布计划', putInSlot: true },
  ];
  const create = rows => run(model, 'todo.meeting.createFollowUps', { meetingId, tasks: rows }, COMMUNICATED);
  const before = structuredClone(model);
  assert.throws(() => create([...tasks, { title: '错误数据', putInSlot: 'true' }]), { code: 'VALIDATION' });
  assert.deepEqual(model, before);
  const added = create(tasks);
  const [minutes, later, validate, oldClient, checklist] = added.todos.slice(model.todos.length);
  const expectedRef = todo => ({ todoId: todo.id, selectedAt: COMMUNICATED });
  const existing = model.todoSlots.A;
  assert.deepEqual(added.todoSlots.A, [existing[0], expectedRef(minutes), existing[2], existing[3], expectedRef(validate), expectedRef(checklist)]);
  assert.deepEqual(added.todoSlots.B, model.todoSlots.B);
  assert.deepEqual(added.todoFocus, model.todoFocus);
  for (const todo of [minutes, later, validate, oldClient, checklist]) {
    assert.equal(todo.followUpOfMeeting, meetingId);
    assert.equal(todo.startedAt, undefined);
    assert.equal(todo.completed, false);
  }
  assert.notEqual(minutes.eventId, validate.eventId);
  const afterFirstCompletion = run(added, 'todo.setCompleted', { todoId: validate.id, completed: true }, COMMUNICATED);
  const afterSecondCompletion = run(afterFirstCompletion, 'todo.setCompleted', { todoId: checklist.id, completed: true }, COMMUNICATED);
  assert.deepEqual(afterSecondCompletion.todoSlots.A, [existing[0], expectedRef(minutes), existing[2], existing[3]]);
});

test('the actual meeting range can replace a plan on completion and later moves the completion date', () => {
  const added = run(createEmptyModel(), 'todo.meeting.create', { title: '补录验收会议' }, CONVERTED);
  const { id: meetingId } = added.todoMeetings[0];
  const plan = { startAt: COMMUNICATED, endAt: '2026-11-27T06:00:00.000Z' };
  const planned = run(added, 'todo.meeting.setTime', { meetingId, meetingTime: plan }, CONVERTED);
  assert.deepEqual(planned.todoMeetings[0].meetingTime, plan);
  assert.equal(planned.todoMeetings[0].completedAt, undefined);
  assert.throws(() => run(planned, 'todo.meeting.setCompleted', { meetingId, completed: true }, CONVERTED), { code: 'VALIDATION' });
  const actual = { startAt: '2026-11-25T15:50:00.000Z', endAt: '2026-11-25T16:20:00.000Z' };
  const done = run(planned, 'todo.meeting.setCompleted', { meetingId, completed: true, meetingTime: actual }, COMMUNICATED);
  assert.deepEqual(done.todoMeetings[0].meetingTime, actual);
  assert.equal(done.todoMeetings[0].completedAt, actual.endAt);
  assert.equal(done.todoMeetings[0].updatedAt, COMMUNICATED);
  assert.throws(() => run(done, 'todo.meeting.setTime', { meetingId, meetingTime: null }, COMMUNICATED), { code: 'INVALID_STATE' });
  assert.throws(() => run(done, 'todo.meeting.setTime', { meetingId, meetingTime: plan }, COMMUNICATED), { code: 'VALIDATION' });
  const corrected = { startAt: '2026-11-25T15:00:00.000Z', endAt: '2026-11-25T15:30:00.000Z' };
  const revised = run(done, 'todo.meeting.setTime', { meetingId, meetingTime: corrected }, COMMUNICATED);
  assert.deepEqual(revised.todoMeetings[0].meetingTime, corrected);
  assert.equal(revised.todoMeetings[0].completedAt, corrected.endAt);
  assert.deepEqual(migrateLegacy(revised, { now: COMMUNICATED }), revised);
  const reopened = run(revised, 'todo.meeting.setCompleted', { meetingId, completed: false }, COMMUNICATED);
  const cleared = run(reopened, 'todo.meeting.setTime', { meetingId, meetingTime: null }, COMMUNICATED);
  assert.equal(cleared.todoMeetings[0].meetingTime, undefined);
  assert.equal(cleared.todoMeetings[0].completedAt, undefined);
});

test('conversions and legacy promotion preserve work history and share event edits with the source task', () => {
  let model = run(createEmptyModel(), 'todo.create', { title: '准备上线', eventTitle: '发布', slot: 0 });
  const todoId = model.todos[0].id;
  model = run(model, 'todo.start', { todoId }, STARTED);
  model = run(model, 'todo.pause', { todoId }, PAUSED);
  const converted = run(model, 'todo.meeting.convert', { todoId, description: '讨论上线安排' }, CONVERTED);
  const [todo] = converted.todos, [meeting] = converted.todoMeetings;
  assert.equal(todo.meetingId, meeting.id);
  assert.equal(meeting.sourceTodoId, todoId);
  assert.equal(todo.communication, undefined);
  assert.deepEqual([todo.startedAt, todo.completedAt, meeting.completedAt], [STARTED, CONVERTED, undefined]);
  assert.equal(converted.todoSlots.A[0], null);
  assert.deepEqual(todo.pausePeriods, [{ startAt: PAUSED, endAt: CONVERTED }]);
  assert.deepEqual(run(converted, 'todo.meeting.convert', { todoId, description: '重复' }, COMMUNICATED).todoMeetings, [meeting]);
  assert.throws(() => run(converted, 'todo.setCompleted', { todoId, completed: false }, COMMUNICATED), { code: 'INVALID_STATE' });
  const edited = run(converted, 'todo.meeting.update', { meetingId: meeting.id, title: '新的会议名', description: '调整了议程' }, COMMUNICATED);
  assert.deepEqual(edited.todos, converted.todos);
  assert.equal(edited.todoMeetings[0].title, '新的会议名');
  const cleared = run(edited, 'todo.meeting.update', { meetingId: meeting.id, title: '新的会议名', description: '调整了议程', eventId: null }, COMMUNICATED);
  const { eventId, ...originalWork } = todo;
  assert.deepEqual(cleared.todos, [{ ...originalWork, updatedAt: COMMUNICATED }]);
  assert.equal(cleared.todoMeetings[0].eventId, undefined);
  const reassigned = run(cleared, 'todo.update', { todoId, title: todo.title, note: todo.note, eventTitle: '上线复盘' }, COMMUNICATED);
  const newEvent = reassigned.todoEvents.find(event => event.title === '上线复盘');
  assert.notEqual(newEvent.id, eventId);
  assert.equal(reassigned.todos[0].eventId, newEvent.id);
  assert.equal(reassigned.todoMeetings[0].eventId, newEvent.id);
  assert.equal(reassigned.todoMeetings[0].title, '新的会议名');
  const legacy = run(model, 'todo.communication.convert', { todoId, kind: 'meeting', description: '原议程' }, CONVERTED);
  const meetingTime = { startAt: CONVERTED, endAt: COMMUNICATED };
  const timed = run(legacy, 'todo.communication.setMeetingTime', { todoId, meetingTime }, COMMUNICATED);
  const done = run(timed, 'todo.communication.setCompleted', { todoId, completed: true }, COMMUNICATED);
  const promoted = run(done, 'todo.meeting.update', { meetingId: todoId, title: '会议旧记录', description: '修订议程' }, COMMUNICATED);
  const { communication, ...work } = done.todos[0];
  assert.deepEqual(promoted.todos, [{ ...work, meetingId: todoId }]);
  assert.deepEqual(promoted.todoMeetings, [{ id: todoId, sourceTodoId: todoId, owner: 'A', title: '会议旧记录', description: '修订议程',
    createdAt: communication.createdAt, updatedAt: COMMUNICATED, completedAt: COMMUNICATED, eventId: work.eventId, meetingTime }]);
  assert.deepEqual(migrateLegacy(promoted, { now: COMMUNICATED }), promoted);
});

test('deleting a meeting preserves the source and follow-ups and blocks further meeting edits', () => {
  const original = run(createEmptyModel(), 'todo.recordCompleted', {
    title: '准备上线', startedAt: CREATED, completedAt: STARTED, eventTitle: '发布',
  }, STARTED);
  const todoId = original.todos[0].id;
  for (const type of ['todo.meeting.convert', 'todo.communication.convert']) {
    const converted = run(original, type, { todoId, kind: 'meeting', description: '上线安排' }, CONVERTED);
    const meetingId = converted.todoMeetings?.[0].id ?? todoId;
    const meetingTime = { startAt: CONVERTED, endAt: COMMUNICATED };
    const timed = type === 'todo.meeting.convert'
      ? run(converted, 'todo.meeting.setTime', { meetingId, meetingTime }, COMMUNICATED)
      : run(converted, 'todo.communication.setMeetingTime', { todoId, meetingTime }, COMMUNICATED);
    const done = type === 'todo.meeting.convert'
      ? run(timed, 'todo.meeting.setCompleted', { meetingId, completed: true }, COMMUNICATED)
      : run(timed, 'todo.communication.setCompleted', { todoId, completed: true }, COMMUNICATED);
    const tasks = [{ title: '发纪要' }];
    const withFollowUp = type === 'todo.meeting.convert'
      ? run(done, 'todo.meeting.createFollowUps', { meetingId, tasks }, COMMUNICATED)
      : run(done, 'todo.communication.createFollowUps', { todoId, tasks }, COMMUNICATED);
    assert.throws(() => run(withFollowUp, 'todo.meeting.delete', { meetingId }, COMMUNICATED, 'B'), { code: 'FORBIDDEN' });
    const removed = run(withFollowUp, 'todo.meeting.delete', { meetingId }, COMMUNICATED);
    assert.deepEqual(removed.todos, [{ ...original.todos[0], meetingId }, withFollowUp.todos[1]]);
    assert.deepEqual(removed.todoEvents, original.todoEvents);
    assert.equal(removed.todoMeetings[0].deletedAt, COMMUNICATED);
    assert.equal(removed.todoMeetings[0].completedAt, COMMUNICATED);
    assert.deepEqual(removed.todoMeetings[0].meetingTime, meetingTime);
    assert.deepEqual(migrateLegacy(removed, { now: COMMUNICATED }), removed);
    const later = '2026-11-26T08:30:00.000Z';
    assert.deepEqual(run(removed, 'todo.meeting.delete', { meetingId }, later).todoMeetings, removed.todoMeetings);
    for (const [operation, payload] of [['update', { title: '改名' }], ['setCompleted', { completed: false }],
      ['setTime', { meetingTime: null }], ['createFollowUps', { tasks }]]) {
      assert.throws(() => run(removed, `todo.meeting.${operation}`, { meetingId, ...payload }, later), { code: 'INVALID_STATE' });
    }
  }
});

test('communication writes are private and use existing cloud revision and receipt safeguards', async () => {
  const appId = 'wx0123456789abcdef';
  const principals = { A: { kind: 'web', uid: 'meeting-user-a' }, B: { kind: 'web', uid: 'meeting-user-b' } };
  let model = run(createEmptyModel(), 'todo.create', { title: '确认发布时间', slot: 1 });
  model = run(model, 'todo.create', { title: 'B_PRIVATE_TASK', slot: 2 }, CREATED, 'B');
  const todoId = model.todos[0].id;
  let now = CONVERTED, writes = 0, record = {
    schemaVersion: 1, wechatAppId: appId, model,
    members: { A: { cloudbaseUid: principals.A.uid }, B: { cloudbaseUid: principals.B.uid } },
    bindings: { A: null, B: null }, requests: [],
  };
  const service = createPlannerService({
    applyCommand, wechatAppId: appId, clock: () => now,
    store: {
      async transact(callback) {
        const { next, result } = await callback(structuredClone(record));
        if (next) { record = next; writes++; }
        return structuredClone(result);
      },
    },
  });
  const request = (type, payload) => ({ action: 'command', expectedRevision: record.model.revision, command: command(type, payload) });
  const conversion = request('todo.communication.convert', { todoId, kind: 'meeting', description: 'A_PRIVATE_DESCRIPTION' });
  const competing = request('todo.delete', { todoId });
  const saved = await service(conversion, principals.A);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.deepEqual(saved.data.model.todos[0].communication, { kind: 'meeting', createdAt: CONVERTED, description: 'A_PRIVATE_DESCRIPTION' });
  assert.equal(saved.data.model.todoSlots.A[1], null);
  assert.deepEqual(await service(conversion, principals.A), saved);
  assert.equal((await service(competing, principals.A)).error.code, 'CONFLICT');
  assert.equal(writes, 1);
  const partner = await service({ action: 'bootstrap' }, principals.B);
  assert.deepEqual(partner.data.model.todos, [model.todos[1]]);
  assert.equal(JSON.stringify(partner).includes('A_PRIVATE_DESCRIPTION'), false);
  now = COMMUNICATED;
  const meetingTime = { startAt: CONVERTED, endAt: COMMUNICATED };
  const annotate = request('todo.communication.setMeetingTime', { todoId, meetingTime });
  const annotated = await service(annotate, principals.A);
  assert.deepEqual(annotated.data.model.todos[0].communication.meetingTime, meetingTime);
  assert.deepEqual(await service(annotate, principals.A), annotated);
  assert.deepEqual((await service({ action: 'bootstrap' }, principals.B)).data.model.todos, [model.todos[1]]);
  const completion = request('todo.communication.setCompleted', { todoId, completed: true });
  const done = await service(completion, principals.A);
  assert.deepEqual(done.data.model.todos[0].communication, { kind: 'meeting', createdAt: CONVERTED, description: 'A_PRIVATE_DESCRIPTION', meetingTime, completedAt: COMMUNICATED });
  assert.deepEqual(await service(completion, principals.A), done);
  assert.equal(writes, 3);
  const followUps = request('todo.communication.createFollowUps', { todoId, tasks: [{ title: '回复', eventTitle: '对齐' }, { title: '补充' }] });
  const created = await service(followUps, principals.A);
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.equal(created.data.model.todos.filter(todo => todo.followUpOf === todoId).length, 2);
  assert.deepEqual(await service(followUps, principals.A), created);
  assert.deepEqual((await service({ action: 'bootstrap' }, principals.B)).data.model.todos, [model.todos[1]]);
  assert.equal(writes, 4);
  const promote = request('todo.meeting.update', { meetingId: todoId, title: 'A_PRIVATE_MEETING', description: '会议私有议程' });
  const promoted = await service(promote, principals.A);
  assert.equal(promoted.ok, true, JSON.stringify(promoted));
  assert.equal(promoted.data.model.todoMeetings[0].title, 'A_PRIVATE_MEETING');
  const partnerAfter = await service({ action: 'bootstrap' }, principals.B);
  assert.deepEqual(partnerAfter.data.model.todoMeetings, []);
  assert.equal(JSON.stringify(partnerAfter).includes('A_PRIVATE_MEETING'), false);
  assert.equal(writes, 5);
  const addToSlots = request('todo.meeting.createFollowUps', { meetingId: todoId, tasks: [{ title: '带入格子', putInSlot: true }] });
  const slotted = await service(addToSlots, principals.A);
  const added = slotted.data.model.todos.find(todo => todo.followUpOfMeeting === todoId);
  assert.equal(slotted.data.model.todoSlots.A[0].todoId, added.id);
  assert.deepEqual(await service(addToSlots, principals.A), slotted);
  assert.equal(writes, 6);
  const deletion = request('todo.meeting.delete', { meetingId: todoId });
  const deleted = await service(deletion, principals.A);
  assert.equal(deleted.data.model.todoMeetings[0].deletedAt, COMMUNICATED);
  assert.deepEqual(deleted.data.model.todos, slotted.data.model.todos);
  assert.deepEqual(deleted.data.model.todoSlots, slotted.data.model.todoSlots);
  assert.deepEqual(await service(deletion, principals.A), deleted);
  assert.equal(writes, 7);
});
