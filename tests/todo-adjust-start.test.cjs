'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEmptyModel, applyCommand, migrateLegacy } = require('../packages/domain/index.cjs');
const { createPlannerService } = require('../cloudfunctions/planner/service.cjs');

const CREATED = '2026-11-24T02:00:00.000Z', FIRST_START = '2026-11-24T03:00:00.000Z', FINISHED = '2026-11-24T04:00:00.000Z', NOW = '2026-11-24T05:00:00.000Z';
let serial = 0;
const run = (model, actor, type, payload, now = NOW) => applyCommand(model, actor, { id: `todo-adjust-test-${++serial}`, type, payload }, { now });
const copy = value => structuredClone(value);
function fixtureModel() {
  let model = createEmptyModel();
  model = run(model, 'A', 'todo.create', { title: '先做了才记下来', note: '原始备注', weight: 3 }, CREATED);
  model = run(model, 'B', 'todo.create', { title: 'PRIVATE_PARTNER_TASK', weight: 7 }, CREATED);
  model = run(model, 'A', 'todo.slot.set', { slot: 2, todoId: model.todos[0].id }, CREATED);
  return run(model, 'A', 'todo.start', { todoId: model.todos[0].id, startedAt: '1900-01-01T00:00:00.000Z' }, FIRST_START);
}

test('start corrections can predate creation and preserve assignments, state, content and partner records', () => {
  const model = fixtureModel(), before = copy(model), earlier = '2026-11-24T00:30:00.000Z';
  const next = run(model, 'A', 'todo.adjustStart', { todoId: model.todos[0].id, startedAt: earlier, owner: 'B', completed: true, completedAt: NOW, updatedAt: '1900-01-01' });
  assert.equal(next.todos[0].startedAt, earlier);assert.equal(next.todos[0].updatedAt, NOW);assert.equal(next.todos[0].createdAt, CREATED);
  assert.equal(next.todos[0].completed, false);assert.equal(next.todos[0].completedAt, null);
  assert.equal(next.todos[0].title, model.todos[0].title);assert.equal(next.todos[0].note, '原始备注');assert.equal(next.todos[0].weight, 3);
  assert.deepEqual(next.todos[1], model.todos[1]);assert.deepEqual(next.todoSlots, model.todoSlots);assert.deepEqual(next.todoFocus, model.todoFocus);assert.deepEqual(model, before);
  assert.deepEqual(migrateLegacy(next, { now: NOW }), next);assert.deepEqual(next.activity || [], []);
  assert.throws(() => run(next, 'A', 'todo.slot.set', { slot: 2, todoId: null }), { code: 'INVALID_STATE' });
  assert.throws(() => run(next, 'A', 'todo.delete', { todoId: next.todos[0].id }), { code: 'INVALID_STATE' });
});

test('completed start corrections preserve the completion timestamp and accept equality with completion', () => {
  let model = fixtureModel(), todoId = model.todos[0].id;
  model = run(model, 'A', 'todo.setCompleted', { todoId, completed: true }, FINISHED);
  const slots = copy(model.todoSlots);
  const corrected = run(model, 'A', 'todo.adjustStart', { todoId, startedAt: '2026-11-24T01:00:00.000Z' });
  assert.equal(corrected.todos[0].completedAt, FINISHED);assert.equal(corrected.todos[0].completed, true);assert.deepEqual(corrected.todoSlots, slots);
  const equal = run(corrected, 'A', 'todo.adjustStart', { todoId, startedAt: FINISHED });
  assert.equal(equal.todos[0].startedAt, FINISHED);assert.equal(equal.todos[0].completedAt, FINISHED);
  assert.throws(() => run(model, 'A', 'todo.adjustStart', { todoId, startedAt: '2026-11-24T04:00:00.001Z' }), { code: 'VALIDATION' });
});

test('start corrections require an owned existing timestamp and reject deleted or never-started records', () => {
  const model = fixtureModel(), todoId = model.todos[0].id;
  assert.throws(() => run(model, 'B', 'todo.adjustStart', { todoId, startedAt: CREATED }), { code: 'FORBIDDEN' });
  assert.throws(() => run(model, 'A', 'todo.adjustStart', { todoId: 'todo:missing', startedAt: CREATED }), { code: 'NOT_FOUND' });
  const unstarted = run(createEmptyModel(), 'A', 'todo.create', { title: '尚未开始' }, CREATED);
  assert.throws(() => run(unstarted, 'A', 'todo.adjustStart', { todoId: unstarted.todos[0].id, startedAt: CREATED }), { code: 'INVALID_STATE' });
  const legacyDone = run(unstarted, 'A', 'todo.setCompleted', { todoId: unstarted.todos[0].id, completed: true }, FINISHED);
  assert.throws(() => run(legacyDone, 'A', 'todo.adjustStart', { todoId: legacyDone.todos[0].id, startedAt: CREATED }), { code: 'INVALID_STATE' });
  const done = run(model, 'A', 'todo.setCompleted', { todoId, completed: true }, FINISHED), deleted = run(done, 'A', 'todo.delete', { todoId });
  assert.throws(() => run(deleted, 'A', 'todo.adjustStart', { todoId, startedAt: CREATED }), { code: 'INVALID_STATE' });
});

test('start corrections strictly require canonical ISO UTC and reject future or invalid calendar dates', () => {
  const model = fixtureModel(), before = copy(model), todoId = model.todos[0].id;
  for (const startedAt of [undefined, null, false, 1, {}, '', '2026-11-24', '2026-11-24T01:00:00Z', '2026-11-24T01:00:00.00Z', '2026-11-24T01:00:00.000z', '2026-11-24T09:00:00.000+08:00', '2026-02-30T01:00:00.000Z', '2026-13-24T01:00:00.000Z', '2026-11-24T24:00:00.000Z', '2026-11-24T05:00:00.001Z']) {
    assert.throws(() => run(model, 'A', 'todo.adjustStart', { todoId, startedAt }), { code: 'VALIDATION' }, JSON.stringify(startedAt));
    assert.deepEqual(model, before);
  }
  assert.equal(run(model, 'A', 'todo.adjustStart', { todoId, startedAt: NOW }).todos[0].startedAt, NOW, 'trusted current time itself is allowed');
});

test('same-time correction is idempotent and a later todo.start never resets a corrected timestamp', () => {
  const model = fixtureModel(), todoId = model.todos[0].id;
  const unchanged = run(model, 'A', 'todo.adjustStart', { todoId, startedAt: FIRST_START });
  assert.deepEqual(unchanged.todos, model.todos);assert.equal(unchanged.todos[0].updatedAt, FIRST_START);
  const corrected = run(model, 'A', 'todo.adjustStart', { todoId, startedAt: '2026-11-24T01:00:00.000Z' });
  const repeated = run(corrected, 'A', 'todo.start', { todoId }, '2026-11-24T06:00:00.000Z');
  assert.deepEqual(repeated.todos, corrected.todos);
  const finished = run(corrected, 'A', 'todo.setCompleted', { todoId, completed: true }, NOW);
  const reopened = run(finished, 'A', 'todo.setCompleted', { todoId, completed: false }, NOW);
  assert.equal(reopened.todos[0].startedAt, undefined);
});

test('correction receipts are deduplicated and cannot overwrite newer edits or expose a partner timestamp', async () => {
  const appId = 'wx0123456789abcdef', principals = { A: { kind: 'web', uid: 'adjust-start-a' }, B: { kind: 'web', uid: 'adjust-start-b' } };
  let record = { schemaVersion: 1, wechatAppId: appId, model: fixtureModel(), members: { A: { cloudbaseUid: principals.A.uid }, B: { cloudbaseUid: principals.B.uid } }, bindings: { A: null, B: null }, requests: [] }, writes = 0, now = NOW;
  const service = createPlannerService({ applyCommand, wechatAppId: appId, clock: () => now, store: { async transact(callback) { const result = await callback(copy(record)); if (result.next) { record = result.next; writes++; } return copy(result.result); } } });
  const todoId = record.model.todos[0].id, originalRevision = record.model.revision;
  const event = { action: 'command', expectedRevision: originalRevision, command: { id: 'adjust-start-receipt', type: 'todo.adjustStart', payload: { todoId, startedAt: '2026-11-24T01:00:00.000Z', owner: 'B' } } };
  const saved = await service(event, principals.A);assert.equal(saved.ok, true, JSON.stringify(saved));assert.equal(saved.data.model.todos[0].startedAt, '2026-11-24T01:00:00.000Z');
  now = '2026-11-24T06:00:00.000Z';assert.deepEqual(await service(copy(event), principals.A), saved);assert.equal(writes, 1);
  const denied = await service({ action: 'command', expectedRevision: record.model.revision, command: { id: 'adjust-start-denied', type: 'todo.adjustStart', payload: { todoId, startedAt: CREATED } } }, principals.B);
  assert.equal(denied.error.code, 'FORBIDDEN');assert.equal(writes, 1);
  const invalid = await service({ action: 'command', expectedRevision: record.model.revision, command: { id: 'adjust-start-future', type: 'todo.adjustStart', payload: { todoId, startedAt: '2026-11-24T06:00:00.001Z' } } }, principals.A);
  assert.equal(invalid.error.code, 'VALIDATION');assert.equal(writes, 1);
  const stale = await service({ action: 'command', expectedRevision: originalRevision, command: { id: 'adjust-start-stale', type: 'todo.adjustStart', payload: { todoId, startedAt: CREATED } } }, principals.A);
  assert.equal(stale.error.code, 'CONFLICT');assert.equal(writes, 1);
  const partner = await service({ action: 'bootstrap' }, principals.B);
  assert.ok(partner.data.model.todos.every(todo => todo.owner === 'B'));assert.equal(partner.data.model.todos.some(todo => todo.startedAt), false);
});
