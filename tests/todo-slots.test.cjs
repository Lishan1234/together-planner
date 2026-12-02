'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEmptyModel, applyCommand, migrateLegacy } = require('../packages/domain/index.cjs');
const { createPlannerService } = require('../cloudfunctions/planner/service.cjs');
const NOW = '2026-11-24T06:00:00.000Z', LATER = '2026-11-24T07:00:00.000Z';
let sequence = 0;
const run = (model, actor, type, payload, now = NOW) => applyCommand(model, actor, { id: `todo-slots-test-${++sequence}`, type, payload }, { now });
function seed() {
  let model = createEmptyModel();
  for (const actor of ['A', 'B']) for (let index = 0; index < 5; index++) model = run(model, actor, 'todo.create', { title: `${actor}_PRIVATE_TASK_${index}`, note: '', weight: index + 1 });
  return model;
}
const tasks = (model, actor = 'A') => model.todos.filter(todo => todo.owner === actor);
function filled() {
  let model = seed();
  for (const actor of ['A', 'B']) for (let slot = 0; slot < 4; slot++) model = run(model, actor, 'todo.slot.set', { slot, todoId: tasks(model, actor)[slot].id });
  return model;
}

test('slots stay optional and the first per-member write derives only that member legacy focus into slot zero', () => {
  let model = seed();
  assert.equal(model.todoSlots, undefined);
  model = run(model, 'A', 'todo.focus', { todoId: tasks(model)[0].id });
  model = run(model, 'B', 'todo.focus', { todoId: tasks(model, 'B')[0].id });
  assert.equal(model.todoSlots, undefined, 'old focus commands alone do not migrate slots');
  const before = structuredClone(model), oldFocus = model.todoFocus.A;
  const next = run(model, 'A', 'todo.slot.set', { slot: 2, todoId: tasks(model)[1].id, actor: 'B', selectedAt: '1900-01-01' }, LATER);
  assert.deepEqual(next.todoSlots.A, [oldFocus, null, { todoId: tasks(model)[1].id, selectedAt: LATER }, null]);
  assert.equal(next.todoSlots.B, undefined);
  assert.deepEqual(next.todoFocus.A, next.todoSlots.A[2]);
  assert.deepEqual(next.todoFocus.B, before.todoFocus.B);
  assert.deepEqual(model, before);
  const both = run(next, 'B', 'todo.slot.set', { slot: 3, todoId: tasks(model, 'B')[1].id });
  assert.deepEqual(both.todoSlots.B, [before.todoFocus.B, null, null, { todoId: tasks(model, 'B')[1].id, selectedAt: NOW }]);
  assert.deepEqual(both.todoSlots.A, next.todoSlots.A);
  const preserved = run(both, 'A', 'workday.set', { date: '2026-11-24', isWorkday: false });
  assert.deepEqual(preserved.todoSlots, both.todoSlots);
  assert.deepEqual(migrateLegacy(preserved, { now: NOW }).todoSlots, both.todoSlots);
  assert.deepEqual(preserved.activity || [], []);
});

test('adding slots preserves legacy focus and grows only the acting member’s stack', () => {
  let model = seed();
  model = run(model, 'A', 'todo.focus', { todoId: tasks(model)[0].id });
  model = run(model, 'B', 'todo.slot.set', { slot: 3, todoId: tasks(model, 'B')[0].id });
  const before = structuredClone(model);
  const fifth = run(model, 'A', 'todo.slot.add', {});
  const sixth = run(fifth, 'A', 'todo.slot.add', {});
  assert.deepEqual(fifth.todoSlots.A, [before.todoFocus.A, null, null, null, null]);
  assert.deepEqual(sixth.todoSlots.A, [...fifth.todoSlots.A, null]);
  assert.deepEqual(sixth.todoSlots.B, before.todoSlots.B);
  assert.deepEqual(sixth.todoFocus, before.todoFocus);
  assert.deepEqual(sixth.todos, before.todos);
  assert.deepEqual(model, before);
  assert.throws(() => run(sixth, 'A', 'todo.slot.add', { actor: 'B' }), { code: 'VALIDATION' });
});

test('reordering moves running, paused and empty slots without changing task timing or compacting', () => {
  let model = filled();
  const [running, , , paused, last] = tasks(model).map(todo => todo.id);
  model = run(model, 'A', 'todo.slot.add', {});
  model = run(model, 'A', 'todo.slot.add', {});
  model = run(model, 'A', 'todo.slot.set', { slot: 5, todoId: last });
  model = run(model, 'A', 'todo.start', { todoId: running });
  model = run(model, 'A', 'todo.start', { todoId: paused });
  model = run(model, 'A', 'todo.pause', { todoId: paused }, LATER);
  const original = structuredClone(model);
  const [a, b, c, d, , f] = original.todoSlots.A;
  const right = run(model, 'A', 'todo.slot.move', { from: 0, to: 4, actor: 'B' }, LATER);
  assert.deepEqual(right.todoSlots.A, [b, c, d, null, a, f]);
  const left = run(right, 'A', 'todo.slot.move', { from: 2, to: 0 }, LATER);
  assert.deepEqual(left.todoSlots.A, [d, b, c, null, a, f]);
  const empty = run(left, 'A', 'todo.slot.move', { from: 3, to: 5 }, LATER);
  assert.deepEqual(empty.todoSlots.A, [d, b, c, a, f, null]);
  assert.deepEqual(empty.todoSlots.B, original.todoSlots.B);
  assert.deepEqual(empty.todoFocus, original.todoFocus);
  assert.deepEqual(empty.todos, original.todos);
  assert.deepEqual(empty.activity || [], []);
  assert.deepEqual(model, original);
  assert.throws(() => run(empty, 'A', 'todo.slot.set', { slot: 0, todoId: null }, LATER), { code: 'INVALID_STATE' });
  assert.throws(() => run(empty, 'A', 'todo.slot.set', { slot: 5, todoId: running }, LATER), { code: 'INVALID_STATE' });
  const completed = run(empty, 'A', 'todo.setCompleted', { todoId: paused, completed: true }, LATER);
  assert.deepEqual(completed.todoSlots.A, [b, c, a, f]);
});

test('slot reordering validates both indices and materializes only the acting member’s legacy slots', () => {
  let model = seed();
  model = run(model, 'A', 'todo.focus', { todoId: tasks(model)[0].id });
  model = run(model, 'B', 'todo.focus', { todoId: tasks(model, 'B')[0].id });
  for (const index of [undefined, null, false, '1', 1.5, -1, 4, Infinity]) {
    assert.throws(() => run(model, 'A', 'todo.slot.move', { from: index, to: 2 }), { code: 'VALIDATION' });
    assert.throws(() => run(model, 'A', 'todo.slot.move', { from: 0, to: index }), { code: 'VALIDATION' });
  }
  const same = run(model, 'A', 'todo.slot.move', { from: 0, to: 0 });
  assert.deepEqual(same, { ...model, revision: model.revision + 1 });
  const moved = run(model, 'A', 'todo.slot.move', { from: 0, to: 3 });
  assert.deepEqual(moved.todoSlots, { A: [null, null, null, model.todoFocus.A] });
  assert.deepEqual(moved.todoFocus, model.todoFocus);
  assert.deepEqual(migrateLegacy(moved, { now: NOW }), moved);
});

test('expanded slots support choosing, quick creation, start and completion without bypassing locks', () => {
  const model = filled(), todoId = tasks(model)[4].id;
  assert.throws(() => run(model, 'A', 'todo.slot.set', { slot: 4, todoId }), { code: 'VALIDATION' });
  assert.throws(() => run(model, 'A', 'todo.create', { slot: 4, title: '尚未增加格子' }), { code: 'VALIDATION' });
  let expanded = run(model, 'A', 'todo.slot.add', {});
  expanded = run(expanded, 'A', 'todo.slot.set', { slot: 4, todoId });
  expanded = run(expanded, 'A', 'todo.start', { todoId });
  assert.equal(expanded.todoSlots.A[4].todoId, todoId);
  assert.equal(tasks(expanded)[4].startedAt, NOW);
  assert.throws(() => run(expanded, 'A', 'todo.slot.set', { slot: 4, todoId: null }), { code: 'INVALID_STATE' });
  assert.throws(() => run(expanded, 'A', 'todo.focus', { todoId }), { code: 'INVALID_STATE' });
  assert.throws(() => run(expanded, 'B', 'todo.slot.set', { slot: 4, todoId: null }), { code: 'VALIDATION' });
  const sixth = run(expanded, 'A', 'todo.slot.add', {});
  const quick = run(sixth, 'A', 'todo.create', { slot: 5, title: '新的并行事项' });
  const newTodoId = quick.todos.at(-1).id;
  assert.equal(quick.todoSlots.A[5].todoId, newTodoId);
  const done = run(quick, 'A', 'todo.setCompleted', { todoId, completed: true }, LATER);
  assert.deepEqual(done.todoSlots.A, [...model.todoSlots.A, quick.todoSlots.A[5]]);
  assert.deepEqual(done.todoSlots.B, model.todoSlots.B);
  const focus = run(done, 'A', 'todo.focus', { todoId: newTodoId });
  assert.deepEqual(focus.todoSlots.A, [done.todoSlots.A[4], ...done.todoSlots.A.slice(1, 4)]);
  assert.deepEqual(focus.todoFocus.A, focus.todoSlots.A[0]);
  assert.deepEqual(migrateLegacy(focus, { now: NOW }).todoSlots, focus.todoSlots);
});

test('freeing a slot absorbs gaps while preserving started tasks and the other member’s slots', () => {
  let model = filled();
  model = run(model, 'A', 'todo.slot.add', {});
  model = run(model, 'A', 'todo.slot.add', {});
  model = run(model, 'B', 'todo.slot.add', {});
  const laterTask = tasks(model)[4].id;
  model = run(model, 'A', 'todo.slot.set', { slot: 5, todoId: laterTask }, LATER);
  model = run(model, 'A', 'todo.start', { todoId: laterTask }, LATER);
  const before = structuredClone(model);
  const freedTask = tasks(model)[1].id;
  const expected = [model.todoSlots.A[0], ...model.todoSlots.A.slice(2, 4), model.todoSlots.A[5]];
  for (const [type, payload] of [
    ['todo.setCompleted', { todoId: freedTask, completed: true }],
    ['todo.delete', { todoId: freedTask }],
    ['todo.slot.set', { slot: 1, todoId: null }],
  ]) {
    const next = run(model, 'A', type, payload, LATER);
    assert.deepEqual(next.todoSlots.A, expected);
    assert.deepEqual(next.todoSlots.B, model.todoSlots.B);
    assert.deepEqual(next.todoFocus, model.todoFocus);
    assert.equal(next.todos.find(todo => todo.id === laterTask).startedAt, LATER);
    assert.throws(() => run(next, 'A', 'todo.slot.set', { slot: 3, todoId: null }, LATER), { code: 'INVALID_STATE' });
  }
  assert.deepEqual(model, before);
  const legacy = run(model, 'A', 'todo.focus', { todoId: null }, LATER);
  assert.deepEqual(legacy.todoSlots.A, [...model.todoSlots.A.slice(1, 4), model.todoSlots.A[5]]);
  assert.equal(legacy.todoFocus.A, null);
});

test('an explicitly added empty slot survives until an occupied position is vacated', () => {
  const model = run(filled(), 'A', 'todo.slot.add', {});
  const unassigned = tasks(model)[4].id;
  const completed = run(model, 'A', 'todo.setCompleted', { todoId: unassigned, completed: true });
  assert.deepEqual(completed.todoSlots, model.todoSlots);
  const untouched = run(completed, 'A', 'todo.slot.set', { slot: 4, todoId: null });
  assert.deepEqual(untouched.todoSlots, model.todoSlots);

  const shifted = run(model, 'A', 'todo.slot.set', { slot: 4, todoId: tasks(model)[0].id }, LATER);
  assert.deepEqual(shifted.todoSlots.A, [...model.todoSlots.A.slice(1, 4), { todoId: tasks(model)[0].id, selectedAt: LATER }]);
  assert.deepEqual(shifted.todoFocus.A, shifted.todoSlots.A[3]);

  const sparse = run(seed(), 'A', 'todo.slot.add', {});
  const single = run(sparse, 'A', 'todo.slot.set', { slot: 4, todoId: tasks(sparse)[0].id });
  const empty = run(single, 'A', 'todo.slot.set', { slot: 4, todoId: null });
  assert.deepEqual(empty.todoSlots.A, [null, null, null, null]);
  assert.equal(empty.todoFocus.A, null);
});

test('selecting an occupied task moves it to the chosen slot without duplicates and preserves weights', () => {
  const model = filled(), before = structuredClone(model);
  const moved = run(model, 'A', 'todo.slot.set', { slot: 1, todoId: tasks(model)[3].id }, LATER);
  assert.equal(moved.todoSlots.A[3], null);
  assert.deepEqual(moved.todoSlots.A[1], { todoId: tasks(model)[3].id, selectedAt: LATER });
  assert.deepEqual(moved.todoSlots.A[0], model.todoSlots.A[0]);
  assert.deepEqual(moved.todoSlots.A[2], model.todoSlots.A[2]);
  assert.deepEqual(moved.todoSlots.B, model.todoSlots.B);
  assert.deepEqual(moved.todoFocus.A, moved.todoSlots.A[1]);
  assert.deepEqual(moved.todos, model.todos);
  assert.deepEqual(model, before);
  const edit = run(moved, 'A', 'todo.update', { todoId: tasks(model)[3].id, title: '改名继续做', note: '不改变格子', weight: 50 });
  assert.deepEqual(edit.todoSlots, moved.todoSlots);
  assert.deepEqual(edit.todoFocus, moved.todoFocus);
  assert.equal(tasks(edit)[3].weight, 50);
});

test('each slot clears independently and clearing the legacy-selected task falls back to the first remaining slot', () => {
  const model = filled();
  for (let slot = 0; slot < 4; slot++) {
    const next = run(model, 'A', 'todo.slot.set', { slot, todoId: null });
    assert.equal(next.todoSlots.A[slot], null);
    for (let other = 0; other < 4; other++) if (other !== slot) assert.deepEqual(next.todoSlots.A[other], model.todoSlots.A[other]);
    assert.deepEqual(next.todoSlots.B, model.todoSlots.B);
    assert.deepEqual(next.todoFocus.A, slot === 3 ? next.todoSlots.A[0] : model.todoFocus.A);
  }
  let empty = model;
  for (const slot of [3, 0, 1, 2]) empty = run(empty, 'A', 'todo.slot.set', { slot, todoId: null });
  assert.deepEqual(empty.todoSlots.A, [null, null, null, null]);
  assert.equal(empty.todoFocus.A, null);
  assert.deepEqual(empty.todoSlots.B, model.todoSlots.B);
  const firstClear = run(seed(), 'A', 'todo.slot.set', { slot: 3, todoId: null });
  assert.deepEqual(firstClear.todoSlots, { A: [null, null, null, null] });
  assert.deepEqual(firstClear.todoFocus, { A: null });
});

test('legacy focus commands synchronize existing slot zero, move a duplicate and clear only zero', () => {
  const model = filled(), target = tasks(model)[2].id;
  const focused = run(model, 'A', 'todo.focus', { todoId: target }, LATER);
  assert.deepEqual(focused.todoSlots.A[0], { todoId: target, selectedAt: LATER });
  assert.equal(focused.todoSlots.A[2], null);
  assert.deepEqual(focused.todoSlots.A[1], model.todoSlots.A[1]);
  assert.deepEqual(focused.todoSlots.A[3], model.todoSlots.A[3]);
  assert.deepEqual(focused.todoFocus.A, focused.todoSlots.A[0]);
  const clear = run(focused, 'A', 'todo.focus', { todoId: null });
  assert.equal(clear.todoSlots.A[0], null);
  assert.deepEqual(clear.todoSlots.A.slice(1), focused.todoSlots.A.slice(1));
  assert.equal(clear.todoFocus.A, null);
  assert.deepEqual(clear.todoSlots.B, model.todoSlots.B);
});

test('completion and deletion atomically clear the matching slot and focus while preserving other tasks and members', () => {
  const model = filled(), todoId = tasks(model)[3].id;
  for (const [type, payload] of [['todo.setCompleted', { todoId, completed: true }], ['todo.delete', { todoId }]]) {
    const next = run(model, 'A', type, payload);
    assert.equal(next.todoSlots.A[3], null);
    assert.deepEqual(next.todoSlots.A.slice(0, 3), model.todoSlots.A.slice(0, 3));
    assert.equal(next.todoFocus.A, null);
    assert.deepEqual(next.todoSlots.B, model.todoSlots.B);
    assert.deepEqual(next.todoFocus.B, model.todoFocus.B);
    const task = tasks(next)[3];
    assert.equal(type === 'todo.delete' ? task.deletedAt : task.completedAt, NOW);
  }
  const earlier = run(model, 'A', 'todo.setCompleted', { todoId: tasks(model)[0].id, completed: true });
  assert.equal(earlier.todoSlots.A[0], null);
  assert.deepEqual(earlier.todoFocus.A, model.todoFocus.A);
  const reopened = run(earlier, 'A', 'todo.setCompleted', { todoId: tasks(model)[0].id, completed: false });
  assert.equal(reopened.todoSlots.A[0], null);
  assert.deepEqual(reopened.activity || [], []);
});

test('slot commands strictly validate indexes, identity and task availability without mutating the source', () => {
  const model = seed(), todoId = tasks(model)[0].id, before = structuredClone(model);
  for (const slot of [undefined, null, '0', false, -1, 4, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => run(model, 'A', 'todo.slot.set', { slot, todoId }), { code: 'VALIDATION' });
  for (const invalid of [undefined, '', false, 1, {}]) assert.throws(() => run(model, 'A', 'todo.slot.set', { slot: 0, todoId: invalid }), { code: 'VALIDATION' });
  assert.throws(() => run(model, 'B', 'todo.slot.set', { slot: 1, todoId }), { code: 'FORBIDDEN' });
  assert.throws(() => run(model, 'A', 'todo.slot.set', { slot: 0, todoId: 'todo:missing' }), { code: 'NOT_FOUND' });
  const completed = run(model, 'A', 'todo.setCompleted', { todoId, completed: true });
  assert.throws(() => run(completed, 'A', 'todo.slot.set', { slot: 0, todoId }), { code: 'INVALID_STATE' });
  const deleted = run(model, 'A', 'todo.delete', { todoId });
  assert.throws(() => run(deleted, 'A', 'todo.slot.set', { slot: 0, todoId }), { code: 'INVALID_STATE' });
  assert.deepEqual(model, before);
});

test('stored slots require at least four dense entries, unique owned active tasks and valid ref timestamps', () => {
  const model = seed(), todoId = tasks(model)[0].id, ref = { todoId, selectedAt: NOW };
  const invalid = [null, [], true, { C: [null, null, null, null] }, { A: null }, { A: undefined }, { A: [] }, { A: [ref, null, null] }, { A: Array(5) }, { A: [ref, null, null, null, ref] }, { A: [ref, ref, null, null] }, { B: [ref, null, null, null] }, { A: [ref, false, null, null] }, { A: [{ ...ref, selectedAt: 'invalid' }, null, null, null] }, { A: [{ ...ref, todoId: 'todo:missing' }, null, null, null] }, { A: [undefined, null, null, null] }];
  for (const todoSlots of invalid) assert.throws(() => run({ ...model, todoSlots }, 'A', 'workday.set', { date: '2026-11-24', isWorkday: true }), { code: 'VALIDATION' });
  for (const state of [{ completed: true, completedAt: NOW }, { deletedAt: NOW }]) {
    const corrupt = { ...model, todos: model.todos.map(todo => todo.id === todoId ? { ...todo, ...state } : todo), todoSlots: { A: [ref, null, null, null] } };
    assert.throws(() => run(corrupt, 'A', 'workday.set', { date: '2026-11-24', isWorkday: true }), { code: 'VALIDATION' });
  }
});

function serviceFixture(model = filled()) {
  const appId = 'wx0123456789abcdef', principals = { A: { kind: 'web', uid: 'slots-member-a' }, B: { kind: 'web', uid: 'slots-member-b' } };
  let record = { schemaVersion: 1, wechatAppId: appId, model, members: { A: { cloudbaseUid: principals.A.uid }, B: { cloudbaseUid: principals.B.uid } }, bindings: { A: null, B: null }, requests: [] }, writes = 0, tail = Promise.resolve();
  const service = createPlannerService({ applyCommand, wechatAppId: appId, clock: () => NOW, store: { transact(callback) { const current = tail.then(async () => { const result = await callback(structuredClone(record)); if (result.next) { record = result.next; writes++; } return result.result; }); tail = current.catch(() => {}); return current; } } });
  const request = (id, actor, slot, todoId, revision = record.model.revision) => service({ action: 'command', expectedRevision: revision, command: { id, type: 'todo.slot.set', payload: { slot, todoId } } }, principals[actor]);
  return { appId, principals, service, request, get record() { return structuredClone(record); }, get writes() { return writes; } };
}

test('bootstrap, command and lost-receipt retry expose only own slots while the transaction preserves both members', async () => {
  const f = serviceFixture(), initial = f.record.model;
  for (const actor of ['A', 'B']) {
    const result = await f.service({ action: 'bootstrap', actor: actor === 'A' ? 'B' : 'A' }, f.principals[actor]);
    assert.deepEqual(result.data.model.todoSlots, { [actor]: initial.todoSlots[actor] });
    assert.deepEqual(result.data.model.todoFocus, { [actor]: initial.todoFocus[actor] });
    assert.equal(result.data.model.todos.every(todo => todo.owner === actor), true);
  }
  const revision = initial.revision, todoId = tasks(initial)[4].id;
  const saved = await f.request('slots-receipt-request', 'A', 2, todoId, revision);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(saved.data.model.todoSlots.B, undefined);
  assert.deepEqual(saved.data.model.todoSlots.A[2], { todoId, selectedAt: NOW });
  assert.deepEqual(await f.request('slots-receipt-request', 'A', 2, todoId, revision), saved);
  assert.equal(f.writes, 1);
  assert.deepEqual(f.record.model.todoSlots.B, initial.todoSlots.B);
  assert.deepEqual(f.record.model.todoFocus.B, initial.todoFocus.B);
  const legacy = await f.service({ action: 'command', expectedRevision: f.record.model.revision, command: { id: 'slots-legacy-save', type: 'workday.set', payload: { date: '2026-11-24', isWorkday: true } } }, f.principals.B);
  assert.equal(legacy.ok, true);
  assert.deepEqual(legacy.data.model.todoSlots, { B: initial.todoSlots.B });
  assert.equal(f.record.model.todoSlots.A[2].todoId, todoId);
  assert.deepEqual(f.record.model.activity || [], []);
});

test('slot addition is private and a retry adds the slot only once', async () => {
  const f = serviceFixture(), initial = f.record.model, revision = initial.revision;
  const request = (commandId, actor, expectedRevision) => f.service({
    action: 'command', expectedRevision, command: { id: commandId, type: 'todo.slot.add', payload: {} }
  }, f.principals[actor]);
  const added = await request('slot-add-a', 'A', revision);
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.deepEqual(added.data.model.todoSlots, { A: [...initial.todoSlots.A, null] });
  assert.deepEqual(await request('slot-add-a', 'A', revision), added);
  const stale = await request('slot-add-b', 'B', revision);
  assert.equal(stale.error.code, 'CONFLICT');
  assert.equal(f.writes, 1);
  const partner = await f.service({ action: 'bootstrap' }, f.principals.B);
  assert.deepEqual(partner.data.model.todoSlots, { B: initial.todoSlots.B });
  const otherAdded = await request('slot-add-b', 'B', partner.data.model.revision);
  assert.deepEqual(otherAdded.data.model.todoSlots, { B: [...initial.todoSlots.B, null] });
  assert.deepEqual(f.record.model.todoSlots, { A: [...initial.todoSlots.A, null], B: [...initial.todoSlots.B, null] });
  assert.equal(f.writes, 2);
});

test('reordering persists once and a stale concurrent drag cannot move another slot', async () => {
  const f = serviceFixture(), before = f.record.model;
  const move = (id, from, to, expectedRevision = before.revision) => f.service({
    action: 'command', expectedRevision, command: { id, type: 'todo.slot.move', payload: { from, to } }
  }, f.principals.A);
  const [saved, stale] = await Promise.all([
    move('slot-move-first', 0, 2), move('slot-move-stale', 0, 3)
  ]);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(stale.error.code, 'CONFLICT');
  const [a, b, c, d] = before.todoSlots.A;
  assert.deepEqual(saved.data.model.todoSlots, { A: [b, c, a, d] });
  assert.deepEqual(saved.data.model.todoFocus, { A: before.todoFocus.A });
  assert.deepEqual(await move('slot-move-first', 0, 2), saved);
  assert.equal(f.writes, 1);
  assert.deepEqual(f.record.model.todoSlots.B, before.todoSlots.B);
});

test('compaction persists once and rejects slot actions based on the old ordering', async () => {
  let model = run(filled(), 'A', 'todo.slot.add', {});
  model = run(model, 'A', 'todo.slot.set', { slot: 4, todoId: tasks(model)[4].id });
  const f = serviceFixture(model);
  const dropped = await f.request('slots-compact', 'A', 1, null, model.revision);
  assert.equal(dropped.ok, true, JSON.stringify(dropped));
  assert.deepEqual(dropped.data.model.todoSlots, { A: [model.todoSlots.A[0], ...model.todoSlots.A.slice(2)] });
  assert.deepEqual(f.record.model.todoSlots.B, model.todoSlots.B);
  assert.deepEqual(await f.request('slots-compact', 'A', 1, null, model.revision), dropped);
  const stale = await f.request('slots-stale-after-compact', 'A', 4, null, model.revision);
  assert.equal(stale.error.code, 'CONFLICT');
  assert.equal(f.writes, 1);
});

test('simultaneous slot commands serialize; stale or invalid writes never overwrite slots or consume a receipt', async () => {
  const f = serviceFixture(), initial = f.record.model, revision = initial.revision;
  const results = await Promise.all([f.request('slots-concurrent-a', 'A', 0, tasks(initial)[4].id, revision), f.request('slots-concurrent-b', 'B', 0, tasks(initial, 'B')[4].id, revision)]);
  assert.equal(results.filter(result => result.ok).length, 1);
  assert.equal(results.find(result => !result.ok).error.code, 'CONFLICT');
  assert.equal(f.writes, 1);
  const before = f.record;
  const denied = await f.request('slots-denied-request', 'A', 0, tasks(initial, 'B')[0].id);
  assert.equal(denied.error.code, 'FORBIDDEN');
  const invalid = await f.request('slots-invalid-request', 'A', '1', null);
  assert.equal(invalid.error.code, 'VALIDATION');
  assert.deepEqual(f.record, before);
  assert.equal(f.writes, 1);
});

test('partially migrated spaces preserve missing member slots so the caller can derive legacy focus', async () => {
  let model = seed();
  model = run(model, 'B', 'todo.focus', { todoId: tasks(model, 'B')[0].id });
  model = run(model, 'A', 'todo.slot.set', { slot: 1, todoId: tasks(model)[0].id });
  const f = serviceFixture(model);
  const partner = await f.service({ action: 'bootstrap' }, f.principals.B);
  assert.deepEqual(partner.data.model.todoSlots, {});
  assert.deepEqual(partner.data.model.todoFocus, { B: model.todoFocus.B });
  assert.equal(f.record.model.todoSlots.B, undefined);
  assert.equal(f.writes, 0);
});

test('binding claims and WeChat bootstrap apply slot privacy and selected task completion clears in one commit', async () => {
  const f = serviceFixture(), before = f.record.model;
  const binding = await f.service({ action: 'createBinding' }, f.principals.A);
  assert.equal(binding.ok, true);
  const principal = { kind: 'wechat', appId: f.appId, openId: 'slots-wechat-a' };
  const claimed = await f.service({ action: 'claimBinding', code: binding.data.code }, principal);
  assert.equal(claimed.ok, true, JSON.stringify(claimed));
  assert.deepEqual(claimed.data.model.todoSlots, { A: before.todoSlots.A });
  assert.deepEqual((await f.service({ action: 'bootstrap' }, principal)).data.model.todoSlots, { A: before.todoSlots.A });
  const todoId = before.todoFocus.A.todoId;
  const done = await f.service({ action: 'command', expectedRevision: f.record.model.revision, command: { id: 'slots-wechat-complete', type: 'todo.setCompleted', payload: { todoId, completed: true } } }, principal);
  assert.equal(done.ok, true);
  assert.equal(done.data.model.todoSlots.A[3], null);
  assert.equal(done.data.model.todoFocus.A, null);
  assert.equal(f.record.model.todos.find(todo => todo.id === todoId).completed, true);
  assert.deepEqual(f.record.model.todoSlots.B, before.todoSlots.B);
});
