'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEmptyModel, applyCommand, migrateLegacy } = require('../packages/domain/index.cjs');
const { createPlannerService } = require('../cloudfunctions/planner/service.cjs');

const NOW = '2026-11-25T05:00:00.000Z', START = '2026-11-24T14:00:00.000Z', END = '2026-11-24T17:00:00.000Z';
let serial = 0;
const copy = value => structuredClone(value);
const run = (model, actor, type, payload, now = NOW) => applyCommand(model, actor, { id: `record-completed-test-${++serial}`, type, payload }, { now });
function activeModel() {
  let model = createEmptyModel();
  for (const owner of ['A', 'B']) {
    model = run(model, owner, 'todo.create', { title: `${owner}_PRIVATE_RUNNING`, slot: owner === 'A' ? 1 : 3 }, START);
    model = run(model, owner, 'todo.start', { todoId: model.todos.at(-1).id }, START);
  }
  return model;
}
const payload = () => ({ title: '  昨晚已经做完的事  ', startedAt: START, completedAt: END });

test('recorded completion creates a trusted historical task without assigning or starting anything else', () => {
  const model = createEmptyModel(), before = copy(model);
  const request = { id: 'record-completed-trusted', type: 'todo.recordCompleted', actor: 'B', payload: { ...payload(), id: 'forged', owner: 'B', note: '不可注入备注', weight: 99, slot: 0, completed: false, createdAt: START, updatedAt: START } };
  const next = applyCommand(model, 'A', request, { now: NOW });
  assert.deepEqual(next.todos, [{ id: 'todo:record-completed-trusted', title: '昨晚已经做完的事', note: '', weight: 1, owner: 'A', completed: true, startedAt: START, completedAt: END, createdAt: NOW, updatedAt: NOW }]);
  assert.equal(next.revision, 1);assert.equal(next.todoSlots, undefined);assert.equal(next.todoFocus, undefined);
  assert.deepEqual(next.activity || [], []);assert.deepEqual(model, before);
  assert.deepEqual(migrateLegacy(next, { now: NOW }), next);
  assert.throws(() => applyCommand(next, 'A', request, { now: NOW }), { code: 'CONFLICT' });
  assert.throws(() => applyCommand(model, 'outsider', request, { now: NOW }), { code: 'FORBIDDEN' });
});

test('historical completion supports cross-day and pre-creation times, including a zero-duration record and trusted now', () => {
  const model = createEmptyModel();
  const crossDay = run(model, 'B', 'todo.recordCompleted', payload());
  assert.ok(Date.parse(crossDay.todos[0].startedAt) < Date.parse(crossDay.todos[0].createdAt));
  assert.equal(crossDay.todos[0].owner, 'B');
  const immediate = run(crossDay, 'A', 'todo.recordCompleted', { title: '刚刚完成', startedAt: NOW, completedAt: NOW });
  assert.equal(immediate.todos.at(-1).startedAt, NOW);assert.equal(immediate.todos.at(-1).completedAt, NOW);
  const old = run(model, 'A', 'todo.recordCompleted', { title: '旧的一次记录', startedAt: '2026-11-01T01:00:00.000Z', completedAt: '2026-11-02T03:00:00.000Z' });
  assert.equal(old.todos[0].completed, true);
});

test('historical completion can omit an unknown start and does not infer one from creation, completion or assignment', async () => {
  const model = activeModel(), before = copy(model);
  const next = run(model, 'A', 'todo.recordCompleted', { title: '忘了真实开始几点', completedAt: END });
  const todo = next.todos.at(-1);
  assert.equal(Object.hasOwn(todo, 'startedAt'), false);assert.equal(todo.completedAt, END);assert.equal(todo.createdAt, NOW);assert.equal(todo.completed, true);
  assert.deepEqual(next.todoSlots, before.todoSlots);assert.deepEqual(next.todoFocus, before.todoFocus);assert.deepEqual(next.todos.slice(0, -1), before.todos);
  assert.deepEqual(migrateLegacy(next, { now: NOW }), next);
  const f = serviceFixture(), event = f.request('record-completed-no-start', { title: '没有开始时间的补录', completedAt: END });
  const saved = await f.service(event, f.principals.A);assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(Object.hasOwn(saved.data.model.todos.at(-1), 'startedAt'), false);
  assert.deepEqual(await f.service(copy(event), f.principals.A), saved);assert.equal(f.writes, 1);
});

test('recording completion preserves all current locked slots, focus, partner data and ordinary quick-create behavior', () => {
  const model = activeModel(), before = copy(model);
  const next = run(model, 'A', 'todo.recordCompleted', { ...payload(), slot: 1 });
  assert.deepEqual(next.todos.slice(0, -1), model.todos);assert.deepEqual(next.todoSlots, model.todoSlots);assert.deepEqual(next.todoFocus, model.todoFocus);assert.deepEqual(model, before);
  assert.throws(() => run(next, 'A', 'todo.slot.set', { slot: 1, todoId: null }), { code: 'INVALID_STATE' });
  const quick = run(next, 'A', 'todo.create', { title: '仍可快捷放入', slot: 2 });
  assert.equal(quick.todoSlots.A[2].todoId, quick.todos.at(-1).id);assert.equal(quick.todos.at(-1).completed, false);assert.equal(quick.todos.at(-1).startedAt, undefined);
  const restored = run(next, 'A', 'todo.setCompleted', { todoId: next.todos.at(-1).id, completed: false });
  assert.equal(restored.todos.at(-1).startedAt, undefined);assert.equal(restored.todos.at(-1).completedAt, null);assert.deepEqual(restored.todoSlots, next.todoSlots);
});

test('invalid or future historical times and invalid titles fail without changing any task or selection', () => {
  const model = activeModel(), before = copy(model);
  for (const key of ['startedAt', 'completedAt']) for (const invalid of [undefined, null, false, 1, {}, '', '2026-11-24', '2026-11-24T14:00:00Z', '2026-11-24T14:00:00.00Z', '2026-11-24T14:00:00.000z', '2026-11-24T22:00:00.000+08:00', '2026-02-30T14:00:00.000Z']) {
    assert.throws(() => run(model, 'A', 'todo.recordCompleted', { ...payload(), [key]: invalid }), { code: 'VALIDATION' }, `${key}: ${JSON.stringify(invalid)}`);
    assert.deepEqual(model, before);
  }
  for (const title of [undefined, null, 1, '', ' \n ', '事'.repeat(121), 'bad\u0000text']) assert.throws(() => run(model, 'A', 'todo.recordCompleted', { ...payload(), title }), { code: 'VALIDATION' });
  for (const times of [
    { startedAt: END, completedAt: START },
    { startedAt: START, completedAt: '2026-11-25T05:00:00.001Z' },
    { startedAt: '2026-11-25T06:00:00.000Z', completedAt: '2026-11-25T07:00:00.000Z' }
  ]) assert.throws(() => run(model, 'A', 'todo.recordCompleted', { ...payload(), ...times }), { code: 'VALIDATION' });
  assert.deepEqual(model, before);
});

function serviceFixture() {
  const appId = 'wx0123456789abcdef', principals = { A: { kind: 'web', uid: 'record-completed-a' }, B: { kind: 'web', uid: 'record-completed-b' } };
  let record = { schemaVersion: 1, wechatAppId: appId, model: activeModel(), members: { A: { cloudbaseUid: principals.A.uid }, B: { cloudbaseUid: principals.B.uid } }, bindings: { A: null, B: null }, requests: [] }, writes = 0, now = NOW, tail = Promise.resolve();
  const service = createPlannerService({ applyCommand, wechatAppId: appId, clock: () => now, store: { transact(callback) { const result = tail.then(async () => { const next = await callback(copy(record)); if (next.next) { record = next.next; writes++; } return copy(next.result); }); tail = result.catch(() => {}); return result; } } });
  const request = (id, values, expectedRevision = record.model.revision) => ({ action: 'command', expectedRevision, command: { id, type: 'todo.recordCompleted', payload: values } });
  return { principals, service, request, setNow(value) { now = value; }, get record() { return copy(record); }, get writes() { return writes; } };
}

test('historical completion service retries save one record and return private receipts without changing active work', async () => {
  const f = serviceFixture(), before = f.record, event = f.request('record-completed-receipt', { ...payload(), owner: 'B' });
  const saved = await f.service(event, f.principals.A);assert.equal(saved.ok, true, JSON.stringify(saved));
  const todo = saved.data.model.todos.at(-1);assert.equal(todo.owner, 'A');assert.equal(todo.createdAt, NOW);assert.equal(todo.startedAt, START);assert.equal(todo.completedAt, END);
  assert.deepEqual(f.record.model.todoSlots, before.model.todoSlots);assert.deepEqual(f.record.model.todoFocus, before.model.todoFocus);
  assert.ok(saved.data.model.todos.every(todo => todo.owner === 'A'));
  f.setNow('2026-11-25T06:00:00.000Z');assert.deepEqual(await f.service(copy(event), f.principals.A), saved);assert.equal(f.writes, 1);
  assert.equal(f.record.model.todos.length, before.model.todos.length + 1);
  const partner = await f.service({ action: 'bootstrap' }, f.principals.B);
  assert.ok(partner.data.model.todos.every(todo => todo.owner === 'B'));assert.equal(partner.data.model.todos.some(todo => todo.id === saved.data.model.todos.at(-1).id), false);
  assert.equal((await f.service(event, f.principals.B)).error.code, 'REQUEST_ID_REUSED');
});

test('invalid and concurrent historical completion requests cannot create orphan records or overwrite another member', async () => {
  const f = serviceFixture(), before = f.record;
  const invalid = await f.service(f.request('record-completed-invalid', { ...payload(), completedAt: '2026-11-25T05:00:00.001Z' }), f.principals.A);
  assert.equal(invalid.error.code, 'VALIDATION');assert.deepEqual(f.record, before);assert.equal(f.writes, 0);
  const revision = f.record.model.revision;
  const result = await Promise.all([
    f.service(f.request('record-completed-concurrent-a', payload(), revision), f.principals.A),
    f.service(f.request('record-completed-concurrent-b', payload(), revision), f.principals.B)
  ]);
  assert.equal(result.filter(value => value.ok).length, 1);assert.equal(result.find(value => !value.ok).error.code, 'CONFLICT');
  assert.equal(f.writes, 1);assert.equal(f.record.model.todos.length, before.model.todos.length + 1);assert.deepEqual(f.record.model.todoSlots, before.model.todoSlots);
});
