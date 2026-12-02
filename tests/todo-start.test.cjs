'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEmptyModel, applyCommand, migrateLegacy } = require('../packages/domain/index.cjs');
const { createPlannerService } = require('../cloudfunctions/planner/service.cjs');

const CREATED = '2026-11-24T01:00:00.000Z', ASSIGNED = '2026-11-24T02:00:00.000Z', STARTED = '2026-11-24T03:00:00.000Z', LATER = '2026-11-24T04:00:00.000Z', DONE = '2026-11-24T05:00:00.000Z';
let serial = 0;
const clone = value => structuredClone(value);
const run = (model, actor, type, payload, now = CREATED) => applyCommand(model, actor, { id: `todo-start-test-${++serial}`, type, payload }, { now });
function seed() {
  let model = createEmptyModel();
  for (const [actor, title] of [['A', '写报告'], ['A', '读书'], ['B', 'PRIVATE_PARTNER_TASK']]) model = run(model, actor, 'todo.create', { title, weight: 3, startedAt: '1900-01-01', owner: 'B' });
  return model;
}
const assigned = (slot = 0) => { const model = seed(); return run(model, 'A', 'todo.slot.set', { slot, todoId: model.todos[0].id, startedAt: '1900-01-01' }, ASSIGNED); };
const started = (slot = 0) => { const model = assigned(slot); return run(model, 'A', 'todo.start', { todoId: model.todos[0].id }, STARTED); };

test('placing a todo only assigns it; manual start uses trusted time and repeated starts preserve it', () => {
  const model = assigned(2), todoId = model.todos[0].id, before = clone(model);
  assert.equal(model.todos[0].startedAt, undefined);
  assert.deepEqual(model.todoSlots.A[2], { todoId, selectedAt: ASSIGNED });
  const active = run(model, 'A', 'todo.start', { todoId, startedAt: '1900-01-01', owner: 'B' }, STARTED);
  assert.equal(active.todos[0].startedAt, STARTED);assert.equal(active.todos[0].updatedAt, STARTED);
  assert.deepEqual(active.todoSlots, model.todoSlots);assert.deepEqual(model, before);
  const again = run(active, 'A', 'todo.start', { todoId }, LATER);
  assert.deepEqual(again.todos, active.todos);assert.deepEqual(again.todoSlots, active.todoSlots);
  assert.deepEqual(again.activity || [], []);
  assert.equal(Object.hasOwn(active.todos[0], 'workSessions'), false);
  assert.equal(Object.hasOwn(active.todoSlots.A[2], 'workStartedAt'), false);
});

test('start requires a live owned assigned todo and never starts a missing, deleted, completed or unassigned task', () => {
  const model = seed(), todoId = model.todos[0].id, before = clone(model);
  assert.throws(() => run(model, 'A', 'todo.start', { todoId }, STARTED), { code: 'INVALID_STATE' });
  assert.throws(() => run(model, 'B', 'todo.start', { todoId }, STARTED), { code: 'FORBIDDEN' });
  assert.throws(() => run(model, 'A', 'todo.start', { todoId: 'todo:missing' }, STARTED), { code: 'NOT_FOUND' });
  for (const invalid of [undefined, '', 3, false, {}]) assert.throws(() => run(model, 'A', 'todo.start', { todoId: invalid }, STARTED), { code: 'VALIDATION' });
  for (const [type, payload] of [['todo.setCompleted', { todoId, completed: true }], ['todo.delete', { todoId }]]) {
    const unavailable = run(model, 'A', type, payload, ASSIGNED);
    assert.throws(() => run(unavailable, 'A', 'todo.start', { todoId }, STARTED), { code: 'INVALID_STATE' });
  }
  assert.deepEqual(model, before);
});

test('started tasks cannot be cleared, replaced, moved or deleted through either slot or legacy focus commands', () => {
  const model = started(), todoId = model.todos[0].id, otherId = model.todos[1].id, before = clone(model);
  for (const [type, payload] of [
    ['todo.slot.set', { slot: 0, todoId: null }], ['todo.slot.set', { slot: 0, todoId: otherId }],
    ['todo.slot.set', { slot: 1, todoId }], ['todo.focus', { todoId: null }],
    ['todo.focus', { todoId: otherId }], ['todo.delete', { todoId }]
  ]) assert.throws(() => run(model, 'A', type, payload, LATER), { code: 'INVALID_STATE' }, type);
  const otherSlot = started(2);
  assert.throws(() => run(otherSlot, 'A', 'todo.focus', { todoId: otherSlot.todos[0].id }, LATER), { code: 'INVALID_STATE' });
  const unrelated = run(model, 'A', 'todo.slot.set', { slot: 1, todoId: otherId }, LATER);
  assert.deepEqual(unrelated.todoSlots.A[0], model.todoSlots.A[0]);
  assert.equal(unrelated.todoSlots.A[1].todoId, otherId);
  assert.deepEqual(model, before);
});

test('reselecting a started task in its current slot and editing it do not restart the clock or bypass removal locks', () => {
  let model = started(), todoId = model.todos[0].id;
  model = run(model, 'A', 'todo.slot.set', { slot: 0, todoId }, LATER);
  assert.equal(model.todoSlots.A[0].selectedAt, LATER);assert.equal(model.todos[0].startedAt, STARTED);
  model = run(model, 'A', 'todo.focus', { todoId }, DONE);
  assert.equal(model.todoSlots.A[0].selectedAt, DONE);assert.equal(model.todos[0].startedAt, STARTED);
  model = run(model, 'A', 'todo.update', { todoId, title: '改名继续做', note: '不重置开始', weight: 30, startedAt: null }, DONE);
  assert.equal(model.todos[0].startedAt, STARTED);assert.equal(model.todos[0].weight, 30);
  const unchanged = run(model, 'A', 'todo.setCompleted', { todoId, completed: false }, DONE);
  assert.deepEqual(unchanged.todos, model.todos, 'repeating unfinished is not a reopen and cannot clear startedAt');
  assert.throws(() => run(unchanged, 'A', 'todo.slot.set', { slot: 0, todoId: null }, DONE), { code: 'INVALID_STATE' });
});

test('completion clears the slot while retaining start; reopening clears start and waits for a new manual start', () => {
  const active = started(3), todoId = active.todos[0].id;
  const done = run(active, 'A', 'todo.setCompleted', { todoId, completed: true }, DONE);
  assert.equal(done.todoSlots.A[3], null);assert.equal(done.todoFocus.A, null);
  assert.equal(done.todos[0].startedAt, STARTED);assert.equal(done.todos[0].completedAt, DONE);
  assert.deepEqual(run(done, 'A', 'todo.setCompleted', { todoId, completed: true }, DONE).todos, done.todos);
  assert.equal(run(done, 'A', 'todo.delete', { todoId }, DONE).todos[0].deletedAt, DONE, 'completed history remains removable');
  let reopened = run(done, 'A', 'todo.setCompleted', { todoId, completed: false }, DONE);
  assert.equal(reopened.todos[0].startedAt, undefined);assert.equal(reopened.todos[0].completedAt, null);assert.equal(reopened.todoSlots.A[3], null);
  assert.throws(() => run(reopened, 'A', 'todo.start', { todoId }, DONE), { code: 'INVALID_STATE' });
  reopened = run(reopened, 'A', 'todo.slot.set', { slot: 1, todoId }, DONE);
  assert.equal(reopened.todos[0].startedAt, undefined);
  reopened = run(reopened, 'A', 'todo.start', { todoId }, '2026-11-24T06:00:00.000Z');
  assert.equal(reopened.todos[0].startedAt, '2026-11-24T06:00:00.000Z');
});

test('legacy focus can start a task without migrating slots; old completed records and direct completion stay compatible', () => {
  let model = seed(), todoId = model.todos[0].id;
  model = run(model, 'A', 'todo.focus', { todoId }, ASSIGNED);
  model = run(model, 'A', 'todo.start', { todoId }, STARTED);
  assert.equal(model.todoSlots, undefined);assert.equal(model.todos[0].startedAt, STARTED);
  assert.throws(() => run(model, 'A', 'todo.focus', { todoId: null }, LATER), { code: 'INVALID_STATE' });
  assert.throws(() => run(model, 'A', 'todo.focus', { todoId: model.todos[1].id }, LATER), { code: 'INVALID_STATE' });
  const migrated = run(model, 'A', 'todo.slot.set', { slot: 1, todoId: model.todos[1].id }, LATER);
  assert.equal(migrated.todoSlots.A[0].todoId, todoId);
  assert.equal(migrated.todos[0].startedAt, STARTED);
  const old = seed(), oldDone = run(old, 'A', 'todo.setCompleted', { todoId: old.todos[0].id, completed: true }, DONE);
  assert.equal(oldDone.todos[0].startedAt, undefined);
  assert.deepEqual(migrateLegacy(oldDone, { now: DONE }), oldDone);
});

test('invalid stored start timestamps, missing assignment and backwards completion are rejected without mutation', () => {
  const model = started(), todo = model.todos[0];
  for (const startedAt of [null, '', 'broken']) {
    const invalid = { ...model, todos: model.todos.map(item => item.id === todo.id ? { ...item, startedAt } : item) };
    assert.throws(() => run(invalid, 'A', 'workday.set', { date: '2026-11-24', isWorkday: false }), { code: 'VALIDATION' });
  }
  assert.throws(() => run({ ...model, todoSlots: { A: [null, null, null, null] } }, 'A', 'workday.set', { date: '2026-11-24', isWorkday: false }), { code: 'VALIDATION' });
  assert.throws(() => run(model, 'A', 'todo.setCompleted', { todoId: todo.id, completed: true }, ASSIGNED), { code: 'VALIDATION' });
  assert.equal(model.todos[0].completed, false);assert.equal(model.todos[0].startedAt, STARTED);
});

test('service start retries commit once, reject stale removal and return private started timestamps', async () => {
  const appId = 'wx0123456789abcdef', principals = { A: { kind: 'web', uid: 'start-member-a' }, B: { kind: 'web', uid: 'start-member-b' } };
  const model = assigned(1);let now = STARTED, writes = 0;
  let record = { schemaVersion: 1, wechatAppId: appId, model, members: { A: { cloudbaseUid: principals.A.uid }, B: { cloudbaseUid: principals.B.uid } }, bindings: { A: null, B: null }, requests: [] };
  const service = createPlannerService({ applyCommand, wechatAppId: appId, clock: () => now, store: { async transact(callback) { const result = await callback(clone(record)); if (result.next) { record = result.next; writes++; } return clone(result.result); } } });
  const event = { action: 'command', expectedRevision: model.revision, command: { id: 'todo-start-receipt', type: 'todo.start', payload: { todoId: model.todos[0].id, startedAt: CREATED, owner: 'B' } } };
  const saved = await service(event, principals.A);assert.equal(saved.ok, true, JSON.stringify(saved));assert.equal(saved.data.model.todos[0].startedAt, STARTED);
  now = LATER;assert.deepEqual(await service(clone(event), principals.A), saved);assert.equal(writes, 1);
  const denied = await service({ action: 'command', expectedRevision: record.model.revision, command: { id: 'todo-start-removal', type: 'todo.slot.set', payload: { slot: 1, todoId: null } } }, principals.A);
  assert.equal(denied.error.code, 'INVALID_STATE');assert.equal(writes, 1);
  assert.equal((await service({ action: 'bootstrap' }, principals.B)).data.model.todos.some(todo => todo.startedAt !== undefined), false);
  const duplicate = await service({ action: 'command', expectedRevision: record.model.revision, command: { id: 'todo-start-repeat', type: 'todo.start', payload: { todoId: model.todos[0].id } } }, principals.A);
  assert.equal(duplicate.ok, true);assert.equal(duplicate.data.model.todos[0].startedAt, STARTED);
  assert.equal(duplicate.data.model.todos[0].updatedAt, STARTED);assert.equal(writes, 2);
});
