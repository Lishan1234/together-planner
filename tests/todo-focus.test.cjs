'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createEmptyModel, applyCommand, migrateLegacy } = require('../packages/domain/index.cjs');
const { createPlannerService } = require('../cloudfunctions/planner/service.cjs');
const NOW = '2026-11-24T04:00:00.000Z';
const LATER = '2026-11-24T05:00:00.000Z';
let serial = 0;
function run(model, actor, type, payload, now = NOW) {
  return applyCommand(model, actor, { id: `todo-focus-test-${++serial}`, type, payload }, { now });
}
function seed() {
  let model = createEmptyModel();
  for (const [actor, title] of [['A', 'A_TASK_ONE'], ['A', 'A_TASK_TWO'], ['B', 'B_TASK_ONE']]) model = run(model, actor, 'todo.create', { title, note: '' });
  return model;
}
function focused() {
  let model = seed();
  model = run(model, 'A', 'todo.focus', { todoId: model.todos[0].id });
  return run(model, 'B', 'todo.focus', { todoId: model.todos[2].id });
}

test('focus is optional, selected with trusted ownership/time, replaced independently and preserved by old commands', () => {
  const initial = seed();
  assert.equal(Object.hasOwn(initial, 'todoFocus'), false);
  assert.deepEqual(migrateLegacy(initial, { now: NOW }), initial);
  const first = run(initial, 'A', 'todo.focus', { todoId: initial.todos[0].id, actor: 'B', owner: 'B', selectedAt: '1900-01-01' });
  assert.deepEqual(first.todoFocus, { A: { todoId: initial.todos[0].id, selectedAt: NOW } });
  assert.equal(initial.todoFocus, undefined);
  const both = run(first, 'B', 'todo.focus', { todoId: initial.todos[2].id });
  const changed = run(both, 'A', 'todo.focus', { todoId: initial.todos[1].id }, LATER);
  assert.deepEqual(changed.todoFocus, { A: { todoId: initial.todos[1].id, selectedAt: LATER }, B: both.todoFocus.B });
  const edited = run(changed, 'A', 'todo.update', { todoId: initial.todos[1].id, title: '修改标题', note: '补充说明' });
  assert.deepEqual(edited.todoFocus, changed.todoFocus);
  const legacy = run(edited, 'B', 'workday.set', { date: '2026-11-24', isWorkday: false });
  assert.deepEqual(legacy.todoFocus, changed.todoFocus);
  assert.deepEqual(migrateLegacy(legacy, { now: NOW }).todoFocus, changed.todoFocus);
  const cleared = run(legacy, 'A', 'todo.focus', { todoId: null, actor: 'B' });
  assert.deepEqual(cleared.todoFocus, { A: null, B: changed.todoFocus.B });
  assert.deepEqual(run(cleared, 'A', 'todo.focus', { todoId: null }).todoFocus, cleared.todoFocus);
  assert.deepEqual(cleared.activity || [], []);
});

test('focus rejects another member, missing, deleted and completed tasks without changing state', () => {
  const initial = seed();
  const before = structuredClone(initial);
  assert.throws(() => run(initial, 'B', 'todo.focus', { todoId: initial.todos[0].id }), { code: 'FORBIDDEN' });
  assert.throws(() => run(initial, 'A', 'todo.focus', { todoId: 'todo:missing' }), { code: 'NOT_FOUND' });
  for (const todoId of [undefined, '', 1, false, {}]) assert.throws(() => run(initial, 'A', 'todo.focus', { todoId }), { code: 'VALIDATION' });
  const completed = run(initial, 'A', 'todo.setCompleted', { todoId: initial.todos[0].id, completed: true });
  assert.throws(() => run(completed, 'A', 'todo.focus', { todoId: initial.todos[0].id }), { code: 'INVALID_STATE' });
  const deleted = run(initial, 'A', 'todo.delete', { todoId: initial.todos[0].id });
  assert.throws(() => run(deleted, 'A', 'todo.focus', { todoId: initial.todos[0].id }), { code: 'INVALID_STATE' });
  assert.deepEqual(initial, before);
});

test('completion and deletion clear only the selected task in the same model update', () => {
  const model = focused(), aId = model.todos[0].id, otherAId = model.todos[1].id, bFocus = structuredClone(model.todoFocus.B);
  const unrelated = run(model, 'A', 'todo.setCompleted', { todoId: otherAId, completed: true });
  assert.deepEqual(unrelated.todoFocus, model.todoFocus);
  const done = run(model, 'A', 'todo.setCompleted', { todoId: aId, completed: true });
  assert.equal(done.todos[0].completed, true);
  assert.deepEqual(done.todoFocus, { A: null, B: bFocus });
  const reopened = run(done, 'A', 'todo.setCompleted', { todoId: aId, completed: false });
  assert.equal(reopened.todoFocus.A, null, 'reopening does not restore an old selection');
  const deleted = run(model, 'A', 'todo.delete', { todoId: aId });
  assert.equal(deleted.todos[0].deletedAt, NOW);
  assert.deepEqual(deleted.todoFocus, { A: null, B: bFocus });
  const partnerDone = run(model, 'B', 'todo.setCompleted', { todoId: model.todos[2].id, completed: true });
  assert.deepEqual(partnerDone.todoFocus, { A: model.todoFocus.A, B: null });
  assert.deepEqual(model.todoFocus.B, bFocus);
  assert.deepEqual(done.activity || [], []);
  const old = seed();
  assert.equal(run(old, 'A', 'todo.delete', { todoId: old.todos[0].id }).todoFocus, undefined, 'old spaces stay optional');
});

test('corrupt persisted focus maps and inconsistent todo references are rejected before unrelated saves', () => {
  const model = seed(), todoId = model.todos[0].id;
  const invalid = [null, [], true, { C: null }, { A: false }, { A: {} }, { A: { todoId, selectedAt: 'broken' } }, { A: { todoId: 'todo:missing', selectedAt: NOW } }, { B: { todoId, selectedAt: NOW } }];
  for (const todoFocus of invalid) assert.throws(() => run({ ...model, todoFocus }, 'A', 'workday.set', { date: '2026-11-24', isWorkday: true }), { code: 'VALIDATION' });
  for (const status of [{ completed: true, completedAt: NOW }, { deletedAt: NOW }]) {
    const corrupted = { ...model, todos: model.todos.map((todo, index) => index ? todo : { ...todo, ...status }), todoFocus: { A: { todoId, selectedAt: NOW } } };
    assert.throws(() => run(corrupted, 'A', 'workday.set', { date: '2026-11-24', isWorkday: true }), { code: 'VALIDATION' });
  }
  for (const todoFocus of [{}, { A: null, B: null }]) assert.doesNotThrow(() => run({ ...model, todoFocus }, 'A', 'workday.set', { date: '2026-11-24', isWorkday: true }));
});

function serviceFixture(model = focused()) {
  const appId = 'wx0123456789abcdef';
  const principals = { A: { kind: 'web', uid: 'focus-user-a' }, B: { kind: 'web', uid: 'focus-user-b' } };
  let record = { schemaVersion: 1, wechatAppId: appId, model, members: { A: { cloudbaseUid: principals.A.uid }, B: { cloudbaseUid: principals.B.uid } }, bindings: { A: null, B: null }, requests: [] };
  let writes = 0, now = NOW;
  const service = createPlannerService({ applyCommand, wechatAppId: appId, clock: () => now, store: { async transact(callback) { const result = await callback(structuredClone(record)); if (result.next) { record = result.next; writes++; } return result.result; } } });
  const request = (id, type, payload, expectedRevision = record.model.revision) => ({ action: 'command', expectedRevision, command: { id, type, payload } });
  return { service, request, principals, appId, get record() { return structuredClone(record); }, get writes() { return writes; }, setNow(value) { now = value; } };
}

test('bootstrap, save and lost-receipt retry return only the authenticated focus and retain complete private state', async () => {
  const f = serviceFixture(), initial = f.record;
  for (const actor of ['A', 'B']) {
    const result = await f.service({ action: 'bootstrap', actor: actor === 'A' ? 'B' : 'A' }, f.principals[actor]);
    assert.equal(result.ok, true);
    assert.deepEqual(result.data.model.todoFocus, { [actor]: initial.model.todoFocus[actor] });
    assert.equal(result.data.model.todos.every(todo => todo.owner === actor), true);
  }
  f.setNow(LATER);
  const event = f.request('focus-persist-request', 'todo.focus', { todoId: initial.model.todos[1].id, selectedAt: NOW, owner: 'B' });
  const saved = await f.service(event, f.principals.A);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.deepEqual(saved.data.model.todoFocus, { A: { todoId: initial.model.todos[1].id, selectedAt: LATER } });
  f.setNow('2026-11-24T06:00:00Z');
  assert.deepEqual(await f.service(structuredClone(event), f.principals.A), saved);
  assert.equal(f.writes, 1);
  assert.deepEqual(f.record.model.todoFocus.B, initial.model.todoFocus.B);
  const legacy = await f.service(f.request('focus-unrelated-save', 'workday.set', { date: '2026-11-24', isWorkday: true }), f.principals.B);
  assert.equal(legacy.ok, true);
  assert.deepEqual(legacy.data.model.todoFocus, { B: initial.model.todoFocus.B });
  assert.deepEqual(f.record.model.todoFocus.A, saved.data.model.todoFocus.A);
  assert.equal((await f.service({ action: 'bootstrap' }, f.principals.A)).data.model.todoFocus.A.selectedAt, LATER);
  assert.equal((await f.service(event, f.principals.B)).error.code, 'REQUEST_ID_REUSED');
  const conflict = await f.service(f.request('focus-stale-request', 'todo.focus', { todoId: null }, initial.model.revision), f.principals.A);
  assert.equal(conflict.error.code, 'CONFLICT');
  assert.equal(f.writes, 2);
});

test('service clears focused completion atomically and binding responses preserve the same focus privacy', async () => {
  const f = serviceFixture(), initial = f.record, focusedId = initial.model.todoFocus.A.todoId;
  const denied = await f.service(f.request('focus-denied-request', 'todo.focus', { todoId: focusedId }), f.principals.B);
  assert.equal(denied.error.code, 'FORBIDDEN');
  assert.equal(f.writes, 0);
  const done = await f.service(f.request('focus-complete-request', 'todo.setCompleted', { todoId: focusedId, completed: true }), f.principals.A);
  assert.equal(done.ok, true);
  assert.deepEqual(done.data.model.todoFocus, { A: null });
  assert.deepEqual(f.record.model.todoFocus.B, initial.model.todoFocus.B);
  assert.equal(f.record.model.todos.find(todo => todo.id === focusedId).completed, true);
  assert.equal(f.writes, 1);
  const binding = await f.service({ action: 'createBinding' }, f.principals.A);
  assert.equal(binding.ok, true);
  assert.equal(binding.data.model, undefined, 'binding-code response contains no model or partner focus');
  const claimed = await f.service({ action: 'claimBinding', code: binding.data.code }, { kind: 'wechat', appId: f.appId, openId: 'focus-wechat-a' });
  assert.equal(claimed.ok, true, JSON.stringify(claimed));
  assert.deepEqual(claimed.data.model.todoFocus, { A: null });
  assert.deepEqual(f.record.model.todoFocus.B, initial.model.todoFocus.B);
  const bootstrap = await f.service({ action: 'bootstrap' }, { kind: 'wechat', appId: f.appId, openId: 'focus-wechat-a' });
  assert.deepEqual(bootstrap.data.model.todoFocus, { A: null });
});
