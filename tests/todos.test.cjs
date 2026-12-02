'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEmptyModel, applyCommand, migrateLegacy } = require('../packages/domain/index.cjs');
const { createPlannerService } = require('../cloudfunctions/planner/service.cjs');

const NOW = '2026-11-23T04:00:00.000Z';
const copy = value => JSON.parse(JSON.stringify(value));
const run = (model, actor, type, payload, id = `${type}-${model.revision}`) => applyCommand(model, actor, { id, type, payload }, { now: NOW });
const create = (model = createEmptyModel(), actor = 'A', title = '读十页书') => run(model, actor, 'todo.create', { title, note: '先找一本喜欢的书' });

test('todos initialize on first use and old clients preserve both members private todo records', () => {
  const legacy = createEmptyModel();
  assert.equal(Object.hasOwn(legacy, 'todos'), false);
  assert.deepEqual(migrateLegacy(legacy, { now: NOW }), legacy);
  let model = create(legacy);
  const first = copy(model.todos[0]);
  model = create(model, 'B', '整理相册');
  model = run(model, 'B', 'workday.set', { date: '2026-11-24', isWorkday: true });
  assert.deepEqual(model.todos[0], first);
  assert.deepEqual(model.todos.map(todo => todo.owner), ['A', 'B']);
  assert.equal(Object.hasOwn(legacy, 'todos'), false);
  assert.deepEqual(model.activity || [], []);
});

test('todo creation derives author, timestamps, identity and initial completion on the server', () => {
  const model = createEmptyModel();
  const next = run(model, 'A', 'todo.create', {
    id: 'forged', title: '  读书  ', note: '  第一章\n第二章  ', owner: 'B', completed: true,
    completedAt: NOW, createdAt: '2099-01-01T00:00:00Z'
  }, 'todo-trusted-create');
  assert.deepEqual(next.todos[0], {
    id: 'todo:todo-trusted-create', title: '读书', note: '第一章\n第二章', owner: 'A',
    weight: 1, completed: false, completedAt: null, createdAt: NOW, updatedAt: NOW
  });
  assert.equal(Object.hasOwn(model, 'todos'), false);
});

test('todo edit, completion, reopen and soft deletion retain identity and reject other members', () => {
  let model = create();
  const todoId = model.todos[0].id;
  const first = copy(model.todos[0]);
  for (const [type, payload] of [
    ['todo.update', { todoId, title: '修改', note: '' }],
    ['todo.setCompleted', { todoId, completed: true }],
    ['todo.delete', { todoId }]
  ]) assert.throws(() => run(model, 'B', type, payload), { code: 'FORBIDDEN' });
  model = run(model, 'A', 'todo.update', { todoId, title: '  读二十页书  ', note: ' 新目标 ', owner: 'B' });
  assert.equal(model.todos[0].id, first.id);
  assert.equal(model.todos[0].createdAt, first.createdAt);
  assert.equal(model.todos[0].owner, 'A');
  assert.equal(model.todos[0].title, '读二十页书');
  model = run(model, 'A', 'todo.setCompleted', { todoId, completed: true });
  assert.equal(model.todos[0].completed, true);
  assert.equal(model.todos[0].completedAt, NOW);
  const completed = copy(model.todos[0]);
  model = run(model, 'A', 'todo.setCompleted', { todoId, completed: true });
  assert.deepEqual(model.todos[0], completed, 'repeating a desired state does not toggle it');
  model = run(model, 'A', 'todo.setCompleted', { todoId, completed: false });
  assert.equal(model.todos[0].completedAt, null);
  model = run(model, 'A', 'todo.delete', { todoId });
  assert.equal(model.todos[0].deletedAt, NOW);
  assert.deepEqual(run(model, 'A', 'todo.delete', { todoId }).todos, model.todos);
  assert.throws(() => run(model, 'A', 'todo.update', { todoId, title: '重新出现' }), { code: 'INVALID_STATE' });
  assert.throws(() => run(model, 'A', 'todo.setCompleted', { todoId, completed: true }), { code: 'INVALID_STATE' });
  assert.deepEqual(model.activity || [], []);
});

test('todo invalid text, desired state and corrupt stored records are rejected without mutation', () => {
  const empty = createEmptyModel();
  for (const title of ['', '  \n', null, 1, 'x'.repeat(121), 'bad\u0000text']) {
    assert.throws(() => run(empty, 'A', 'todo.create', { title }), { code: 'VALIDATION' });
  }
  assert.throws(() => run(empty, 'A', 'todo.create', { title: '事', note: 'x'.repeat(2001) }), { code: 'VALIDATION' });
  let model = create();
  for (const completed of ['true', 1, null, undefined]) assert.throws(() => run(model, 'A', 'todo.setCompleted', { todoId: model.todos[0].id, completed }), { code: 'VALIDATION' });
  const record = model.todos[0];
  for (const todos of [null, {}, [null], [record, record], [{ ...record, completed: 'yes' }], [{ ...record, completed: true }], [{ ...record, owner: 'X' }], [{ ...record, title: '' }], [{ ...record, deletedAt: 'invalid' }]]) {
    assert.throws(() => run({ ...model, todos }, 'A', 'workday.set', { date: '2026-11-24', isWorkday: true }), { code: 'VALIDATION' });
  }
  assert.equal(model.todos[0].completed, false);
  assert.equal(Object.hasOwn(empty, 'todos'), false);
});

test('service isolates private todos, deduplicates lost receipts and retains partner data across unrelated writes', async () => {
  const appId = 'wx0123456789abcdef', principals = { A: { kind: 'web', uid: 'todo-member-a' }, B: { kind: 'web', uid: 'todo-member-b' } };
  let model = create(createEmptyModel(), 'A', 'A_PRIVATE_TODO');
  model = create(model, 'B', 'B_PRIVATE_TODO');
  let record = { schemaVersion: 1, wechatAppId: appId, model, members: { A: { cloudbaseUid: principals.A.uid }, B: { cloudbaseUid: principals.B.uid } }, bindings: { A: null, B: null }, requests: [] };
  let writes = 0;
  const store = { async transact(callback) { const value = await callback(copy(record)); if (value.next) { record = copy(value.next); writes++; } return copy(value.result); } };
  const service = createPlannerService({ store, applyCommand, clock: () => NOW, wechatAppId: appId });
  for (const actor of ['A', 'B']) {
    const result = await service({ action: 'bootstrap', actor: actor === 'A' ? 'B' : 'A' }, principals[actor]);
    assert.equal(result.ok, true);
    assert.deepEqual(result.data.model.todos.map(todo => todo.title), [`${actor}_PRIVATE_TODO`]);
  }
  const event = { action: 'command', expectedRevision: 2, command: { id: 'todo-dedup-request', type: 'todo.setCompleted', payload: { todoId: model.todos[0].id, completed: true } } };
  const saved = await service(event, principals.A);
  assert.equal(saved.ok, true);
  assert.equal(saved.data.model.todos.length, 1);
  assert.deepEqual(await service(copy(event), principals.A), saved);
  assert.equal(writes, 1);
  assert.deepEqual(record.model.todos[1], model.todos[1]);
  const denied = await service({ action: 'command', expectedRevision: 3, command: { id: 'todo-denied-request', type: 'todo.delete', payload: { todoId: model.todos[0].id } } }, principals.B);
  assert.equal(denied.error.code, 'FORBIDDEN');
  assert.equal(writes, 1);
  const normal = await service({ action: 'command', expectedRevision: 3, command: { id: 'todo-unrelated-write', type: 'workday.set', payload: { date: '2026-11-24', isWorkday: true } } }, principals.B);
  assert.equal(normal.ok, true);
  assert.deepEqual(record.model.todos[1], model.todos[1]);
  assert.equal(record.model.todos[0].completed, true);
  assert.equal(JSON.stringify(normal).includes('A_PRIVATE_TODO'), false);
  assert.deepEqual((await service({ action: 'bootstrap' }, principals.A)).data.model.todos, [record.model.todos[0]]);
});

test('todo weights default to one and legacy edits preserve explicit weights and absent legacy fields', () => {
  let model = create();
  const todoId = model.todos[0].id;
  assert.equal(model.todos[0].weight, 1);
  model = run(model, 'A', 'todo.update', { todoId, title: '加权事项', note: '', weight: 100 });
  assert.equal(model.todos[0].weight, 100);
  const focus = run(model, 'A', 'todo.focus', { todoId });
  const edited = run(focus, 'A', 'todo.update', { todoId, title: '旧客户端改标题', note: '缺省权重应保留' });
  assert.equal(edited.todos[0].weight, 100);
  assert.deepEqual(edited.todoFocus, focus.todoFocus);
  assert.deepEqual(edited.activity || [], []);
  const legacy = copy(edited);
  delete legacy.todos[0].weight;
  assert.deepEqual(migrateLegacy(legacy, { now: NOW }), legacy);
  const legacyEdit = run(legacy, 'A', 'todo.update', { todoId, title: '旧数据继续编辑', note: '' });
  assert.equal(Object.hasOwn(legacyEdit.todos[0], 'weight'), false);
  assert.equal(legacyEdit.todos[0].weight ?? 1, 1, 'old records read with default weight one');
  assert.deepEqual(legacyEdit.todoFocus, legacy.todoFocus);
  for (const weight of [1, 100]) {
    const created = run(createEmptyModel(), 'A', 'todo.create', { title: '有效权重', weight });
    assert.equal(created.todos[0].weight, weight);
  }
});

test('todo weight rejects invalid create, update and persisted values without changing ownership or focus', () => {
  let model = create();
  const todoId = model.todos[0].id;
  model = run(model, 'A', 'todo.focus', { todoId });
  const before = copy(model);
  const invalid = ['1', '100', '', null, true, false, 0, -1, 101, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1];
  for (const weight of invalid) {
    assert.throws(() => run(createEmptyModel(), 'A', 'todo.create', { title: '无效权重', weight }), { code: 'VALIDATION' });
    assert.throws(() => run(model, 'A', 'todo.update', { todoId, title: '不能改动', note: '', weight }), { code: 'VALIDATION' });
    const corrupt = { ...model, todos: [{ ...model.todos[0], weight }] };
    assert.throws(() => run(corrupt, 'A', 'workday.set', { date: '2026-11-24', isWorkday: true }), { code: 'VALIDATION' });
  }
  assert.deepEqual(model, before);
  assert.throws(() => run(model, 'B', 'todo.update', { todoId, title: '篡改', note: '', weight: 50 }), { code: 'FORBIDDEN' });
  const trusted = run(createEmptyModel(), 'A', 'todo.create', { title: '权重有效但归属不可伪造', weight: 25, owner: 'B' });
  assert.equal(trusted.todos[0].weight, 25);
  assert.equal(trusted.todos[0].owner, 'A');
});

test('service rejects invalid weighted commands without writes and preserves weights on legacy saves and retries', async () => {
  const appId = 'wx0123456789abcdef';
  const principals = { A: { kind: 'web', uid: 'weighted-user-a' }, B: { kind: 'web', uid: 'weighted-user-b' } };
  let model = create();
  const todoId = model.todos[0].id;
  model = run(model, 'A', 'todo.focus', { todoId });
  let record = { schemaVersion: 1, wechatAppId: appId, model, members: { A: { cloudbaseUid: principals.A.uid }, B: { cloudbaseUid: principals.B.uid } }, requests: [] }, writes = 0, sequence = 0;
  const service = createPlannerService({ applyCommand, wechatAppId: appId, clock: () => NOW, store: { async transact(callback) { const result = await callback(copy(record)); if (result.next) { record = copy(result.next); writes++; } return result.result; } } });
  const request = (type, payload) => ({ action: 'command', expectedRevision: record.model.revision, command: { id: `weighted-request-${++sequence}`, type, payload } });
  const original = copy(record);
  for (const weight of ['2', 0, 101, null, 2.5, NaN, Infinity]) {
    const invalidCreate = await service(request('todo.create', { title: '不应保存', weight }), principals.A);
    assert.equal(invalidCreate.error.code, 'VALIDATION');
    const invalidUpdate = await service(request('todo.update', { todoId, title: '不应修改', note: '', weight }), principals.A);
    assert.equal(invalidUpdate.error.code, 'VALIDATION');
    assert.equal(writes, 0);
    assert.deepEqual(record, original);
  }
  const denied = await service(request('todo.update', { todoId, title: '不应修改', note: '', weight: 25 }), principals.B);
  assert.equal(denied.error.code, 'FORBIDDEN');
  assert.equal(writes, 0);
  const weighted = await service(request('todo.update', { todoId, title: '更常抽到', note: '', weight: 50, owner: 'B' }), principals.A);
  assert.equal(weighted.ok, true);
  assert.equal(weighted.data.model.todos[0].weight, 50);
  assert.equal(weighted.data.model.todos[0].owner, 'A');
  assert.deepEqual(record.model.todoFocus, model.todoFocus);
  const legacyRequest = request('todo.update', { todoId, title: '旧客户端仅改标题', note: '' });
  const legacy = await service(legacyRequest, principals.A);
  assert.equal(legacy.ok, true);
  assert.equal(legacy.data.model.todos[0].weight, 50);
  assert.deepEqual(await service(copy(legacyRequest), principals.A), legacy);
  assert.equal(writes, 2);
  assert.deepEqual(record.model.todoFocus, model.todoFocus);
  assert.deepEqual(record.model.activity || [], []);
});
