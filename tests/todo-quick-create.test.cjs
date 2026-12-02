'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEmptyModel, applyCommand, migrateLegacy } = require('../packages/domain/index.cjs');
const { createPlannerService } = require('../cloudfunctions/planner/service.cjs');

const CREATED = '2026-11-24T03:00:00.000Z', NOW = '2026-11-24T04:00:00.000Z';
let serial = 0;
const copy = value => structuredClone(value);
const run = (model, actor, type, payload, now = CREATED) => applyCommand(model, actor, { id: `quick-create-test-${++serial}`, type, payload }, { now });
function filled() {
  let model = createEmptyModel();
  for (const owner of ['A', 'B']) for (let slot = 0; slot < 4; slot++) {
    model = run(model, owner, 'todo.create', { title: `${owner}_PRIVATE_${slot}`, weight: slot + 1 });
    model = run(model, owner, 'todo.slot.set', { slot, todoId: model.todos.at(-1).id });
  }
  return model;
}

test('ordinary creation remains unassigned with weight one while quick creation fills any chosen slot once', () => {
  const legacy = run(createEmptyModel(), 'A', 'todo.create', { title: '只记在清单' });
  assert.equal(legacy.todos[0].weight, 1);assert.equal(legacy.todoSlots, undefined);assert.equal(legacy.todoFocus, undefined);
  for (let slot = 0; slot < 4; slot++) {
    const before = createEmptyModel();
    const next = run(before, 'B', 'todo.create', { title: '  马上做这件事  ', note: '  保留提示  ', slot, owner: 'A', startedAt: CREATED, selectedAt: CREATED, id: 'forged' }, NOW);
    const todo = next.todos[0];
    assert.equal(next.revision, 1);assert.equal(next.todos.length, 1);assert.equal(todo.owner, 'B');
    assert.equal(todo.title, '马上做这件事');assert.equal(todo.note, '保留提示');assert.equal(todo.createdAt, NOW);assert.equal(todo.updatedAt, NOW);
    assert.equal(todo.weight, 1);assert.equal(todo.startedAt, undefined);assert.equal(todo.completed, false);
    assert.deepEqual(next.todoSlots.B[slot], { todoId: todo.id, selectedAt: NOW });
    assert.deepEqual(next.todoSlots.B.filter(Boolean), [next.todoSlots.B[slot]]);assert.deepEqual(next.todoFocus, { B: next.todoSlots.B[slot] });
    assert.equal(before.todos, undefined);assert.deepEqual(next.activity || [], []);
  }
});

test('quick replacement keeps the displaced task, other slots and partner state; it derives legacy focus when needed', () => {
  const model = filled(), before = copy(model), displacedId = model.todoSlots.A[2].todoId;
  const next = run(model, 'A', 'todo.create', { title: '新任务', weight: 9, slot: 2 }, NOW), todo = next.todos.at(-1);
  assert.equal(next.todos.length, model.todos.length + 1);assert.equal(todo.weight, 9);
  assert.deepEqual(next.todos.slice(0, -1), model.todos, 'replacing a pending slot does not delete or complete its old task');
  assert.equal(next.todos.find(item => item.id === displacedId).completed, false);
  for (const slot of [0, 1, 3]) assert.deepEqual(next.todoSlots.A[slot], model.todoSlots.A[slot]);
  assert.equal(next.todoSlots.A[2].todoId, todo.id);assert.deepEqual(next.todoFocus.A, next.todoSlots.A[2]);
  assert.deepEqual(next.todoSlots.B, model.todoSlots.B);assert.deepEqual(next.todoFocus.B, model.todoFocus.B);assert.deepEqual(model, before);
  let legacy = run(createEmptyModel(), 'A', 'todo.create', { title: '旧版当前任务' });
  legacy = run(legacy, 'A', 'todo.focus', { todoId: legacy.todos[0].id });
  const migrated = run(legacy, 'A', 'todo.create', { title: '快捷任务', slot: 3 }, NOW);
  assert.deepEqual(migrated.todoSlots.A[0], legacy.todoFocus.A);assert.equal(migrated.todoSlots.A[3].todoId, migrated.todos.at(-1).id);
  assert.deepEqual(migrateLegacy(migrated, { now: NOW }), migrated);
});

test('invalid slot or content and a started target fail atomically without adding a task or changing selection', () => {
  let model = filled(), todoId = model.todoSlots.A[1].todoId;
  model = run(model, 'A', 'todo.start', { todoId }, NOW);
  const before = copy(model);
  for (const slot of [undefined, null, false, true, '0', -1, 4, 0.1, NaN, Infinity]) {
    assert.throws(() => run(model, 'A', 'todo.create', { title: '不应留下', slot }, NOW), { code: 'VALIDATION' });
    assert.deepEqual(model, before);
  }
  assert.throws(() => run(model, 'A', 'todo.create', { title: '不应替换开始任务', slot: 1 }, NOW), { code: 'INVALID_STATE' });
  assert.throws(() => run(model, 'A', 'todo.create', { title: '', slot: 0 }, NOW), { code: 'VALIDATION' });
  assert.throws(() => run(model, 'A', 'todo.create', { title: '无效权重', weight: 0, slot: 0 }, NOW), { code: 'VALIDATION' });
  assert.deepEqual(model, before);
  const other = run(model, 'A', 'todo.create', { title: '其它格可放入', slot: 0 }, NOW);
  assert.deepEqual(other.todoSlots.A[1], model.todoSlots.A[1]);assert.equal(other.todos.find(todo => todo.id === todoId).startedAt, NOW);
});

function serviceFixture(model = filled()) {
  const appId = 'wx0123456789abcdef', principals = { A: { kind: 'web', uid: 'quick-create-a' }, B: { kind: 'web', uid: 'quick-create-b' } };
  let record = { schemaVersion: 1, wechatAppId: appId, model, members: { A: { cloudbaseUid: principals.A.uid }, B: { cloudbaseUid: principals.B.uid } }, bindings: { A: null, B: null }, requests: [] }, writes = 0, now = NOW, tail = Promise.resolve();
  const service = createPlannerService({ applyCommand, wechatAppId: appId, clock: () => now, store: { transact(callback) { const result = tail.then(async () => { const next = await callback(copy(record)); if (next.next) { record = next.next; writes++; } return copy(next.result); }); tail = result.catch(() => {}); return result; } } });
  const request = (id, payload, revision = record.model.revision, type = 'todo.create') => ({ action: 'command', expectedRevision: revision, command: { id, type, payload } });
  return { principals, service, request, setNow(value) { now = value; }, get record() { return copy(record); }, get writes() { return writes; } };
}

test('quick-create service receipts persist one task and one assignment and deduplicate lost responses with original time', async () => {
  const f = serviceFixture(), before = f.record, event = f.request('quick-create-receipt', { title: 'A 私人快捷待办', weight: 8, slot: 3, owner: 'B' });
  const saved = await f.service(event, f.principals.A);assert.equal(saved.ok, true, JSON.stringify(saved));
  const todo = saved.data.model.todos.at(-1);assert.equal(todo.owner, 'A');assert.equal(todo.weight, 8);
  assert.deepEqual(saved.data.model.todoSlots, { A: f.record.model.todoSlots.A });assert.equal(saved.data.model.todoSlots.A[3].todoId, todo.id);
  assert.deepEqual(saved.data.model.todoFocus.A, saved.data.model.todoSlots.A[3]);assert.equal(saved.data.model.todos.some(todo => todo.owner === 'B'), false);
  f.setNow('2026-11-24T05:00:00.000Z');assert.deepEqual(await f.service(copy(event), f.principals.A), saved);
  assert.equal(f.writes, 1);assert.equal(f.record.model.todos.length, before.model.todos.length + 1);assert.equal(todo.createdAt, NOW);
  assert.deepEqual(f.record.model.todoSlots.B, before.model.todoSlots.B);assert.deepEqual(f.record.model.todoFocus.B, before.model.todoFocus.B);
});

test('failed quick creation consumes neither task nor receipt and can succeed after the started target completes', async () => {
  let model = filled();model = run(model, 'A', 'todo.start', { todoId: model.todoSlots.A[0].todoId }, NOW);
  const f = serviceFixture(model), before = f.record, id = 'quick-create-after-unlock', payload = { title: '稍后放进这格', slot: 0 };
  const failed = await f.service(f.request(id, payload), f.principals.A);assert.equal(failed.error.code, 'INVALID_STATE');
  assert.deepEqual(f.record, before);assert.equal(f.writes, 0);
  const done = await f.service(f.request('quick-create-unlock-target', { todoId: model.todoSlots.A[0].todoId, completed: true }, undefined, 'todo.setCompleted'), f.principals.A);
  assert.equal(done.ok, true);
  const saved = await f.service(f.request(id, payload), f.principals.A);assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(f.record.model.todoSlots.A[0].todoId, `todo:${id}`);assert.equal(f.record.model.todos.filter(todo => todo.id === `todo:${id}`).length, 1);assert.equal(f.writes, 2);
});

test('concurrent quick creates with the same revision serialize and a stale second request leaves no orphan task', async () => {
  const f = serviceFixture(), before = f.record, revision = before.model.revision;
  const results = await Promise.all([
    f.service(f.request('quick-create-concurrent-a', { title: '并发A', slot: 1 }, revision), f.principals.A),
    f.service(f.request('quick-create-concurrent-b', { title: '并发B', slot: 1 }, revision), f.principals.B)
  ]);
  assert.equal(results.filter(result => result.ok).length, 1);assert.equal(results.find(result => !result.ok).error.code, 'CONFLICT');
  assert.equal(f.writes, 1);assert.equal(f.record.model.todos.length, before.model.todos.length + 1);
  const newTask = f.record.model.todos.at(-1);assert.equal(f.record.model.todoSlots[newTask.owner][1].todoId, newTask.id);
});
