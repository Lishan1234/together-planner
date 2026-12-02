'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEmptyModel, applyCommand, migrateLegacy } = require('../packages/domain/index.cjs');
const { createPlannerService } = require('../cloudfunctions/planner/service.cjs');

const CREATED = '2026-11-24T01:00:00.000Z';
const STARTED = '2026-11-24T02:00:00.000Z';
const PAUSED = '2026-11-24T03:00:00.000Z';
const RESUMED = '2026-11-24T04:00:00.000Z';
const PAUSED_AGAIN = '2026-11-24T05:00:00.000Z';
const DONE = '2026-11-24T06:00:00.000Z';
let serial = 0;

const makeCommand = (type, payload) => ({ id: `todo-pause-test-${++serial}`, type, payload });
const run = (model, type, payload, now, actor = 'A') => applyCommand(model, actor, makeCommand(type, payload), { now });
function assigned() {
  let model = createEmptyModel();
  model = run(model, 'todo.create', { title: '写报告' }, CREATED);
  model = run(model, 'todo.create', { title: '对方的待办' }, CREATED, 'B');
  return run(model, 'todo.slot.set', { slot: 1, todoId: model.todos[0].id }, CREATED);
}
function started(model = assigned()) {
  return run(model, 'todo.start', { todoId: model.todos[0].id }, STARTED);
}

test('pause and resume track repeated intervals without changing the original time or slot', () => {
  const initial = started(), todoId = initial.todos[0].id, saved = structuredClone(initial);
  const paused = run(initial, 'todo.pause', { todoId, pausePeriods: [{ startAt: CREATED }], owner: 'B' }, PAUSED);
  assert.deepEqual(paused.todos[0].pausePeriods, [{ startAt: PAUSED }]);
  assert.equal(paused.todos[0].updatedAt, PAUSED);
  assert.deepEqual(run(paused, 'todo.start', { todoId }, RESUMED).todos, paused.todos);
  assert.deepEqual(run(paused, 'todo.pause', { todoId }, RESUMED).todos, paused.todos);
  assert.deepEqual(run(paused, 'todo.setCompleted', { todoId, completed: false }, RESUMED).todos, paused.todos);
  const resumed = run(paused, 'todo.resume', { todoId, endAt: CREATED }, RESUMED);
  assert.deepEqual(resumed.todos[0].pausePeriods, [{ startAt: PAUSED, endAt: RESUMED }]);
  assert.deepEqual(run(resumed, 'todo.resume', { todoId }, DONE).todos, resumed.todos);
  const again = run(resumed, 'todo.pause', { todoId }, PAUSED_AGAIN);
  assert.deepEqual(again.todos[0].pausePeriods, [{ startAt: PAUSED, endAt: RESUMED }, { startAt: PAUSED_AGAIN }]);
  assert.equal(again.todos[0].startedAt, STARTED);
  assert.deepEqual(again.todoSlots, initial.todoSlots);
  assert.deepEqual(again.todoFocus, initial.todoFocus);
  assert.deepEqual(again.todos[1], initial.todos[1]);
  assert.deepEqual(again.activity || [], []);
  assert.deepEqual(initial, saved);
  assert.deepEqual(migrateLegacy(again, { now: DONE }), again);
});

test('only started unfinished tasks can be paused and paused tasks stay locked until completion', () => {
  const assignedModel = assigned(), todoId = assignedModel.todos[0].id;
  for (const type of ['todo.pause', 'todo.resume']) {
    assert.throws(() => run(assignedModel, type, { todoId }, PAUSED), { code: 'INVALID_STATE' });
    assert.throws(() => run(assignedModel, type, { todoId }, PAUSED, 'B'), { code: 'FORBIDDEN' });
  }
  const paused = run(started(assignedModel), 'todo.pause', { todoId }, PAUSED);
  for (const [type, payload] of [
    ['todo.slot.set', { slot: 1, todoId: null }],
    ['todo.slot.set', { slot: 2, todoId }],
    ['todo.delete', { todoId }]
  ]) assert.throws(() => run(paused, type, payload, RESUMED), { code: 'INVALID_STATE' });
  const finished = run(paused, 'todo.setCompleted', { todoId, completed: true }, DONE);
  assert.equal(finished.todoSlots.A[1], null);
  assert.equal(finished.todos[0].startedAt, STARTED);
  assert.equal(finished.todos[0].completedAt, DONE);
  assert.deepEqual(finished.todos[0].pausePeriods, [{ startAt: PAUSED, endAt: DONE }]);
  assert.deepEqual(run(finished, 'todo.setCompleted', { todoId, completed: true }, DONE).todos, finished.todos);
  for (const type of ['todo.pause', 'todo.resume']) {
    assert.throws(() => run(finished, type, { todoId }, DONE), { code: 'INVALID_STATE' });
  }
  const reopened = run(finished, 'todo.setCompleted', { todoId, completed: false }, DONE);
  assert.equal(reopened.todos[0].startedAt, undefined);
  assert.equal(reopened.todos[0].pausePeriods, undefined);
});

test('pause timestamps and corrections preserve chronological ordering', () => {
  const initial = started(), todoId = initial.todos[0].id;
  assert.throws(() => run(initial, 'todo.pause', { todoId }, CREATED), { code: 'VALIDATION' });
  const paused = run(initial, 'todo.pause', { todoId }, PAUSED);
  assert.throws(() => run(paused, 'todo.resume', { todoId }, STARTED), { code: 'VALIDATION' });
  assert.throws(() => run(paused, 'todo.setCompleted', { todoId, completed: true }, STARTED), { code: 'VALIDATION' });
  assert.throws(() => run(paused, 'todo.adjustStart', { todoId, startedAt: RESUMED }, DONE), { code: 'VALIDATION', message: /第一次暂停/ });
  const adjusted = run(paused, 'todo.adjustStart', { todoId, startedAt: PAUSED }, DONE);
  assert.equal(adjusted.todos[0].startedAt, PAUSED);
  assert.deepEqual(adjusted.todos[0].pausePeriods, paused.todos[0].pausePeriods);
  const resumed = run(paused, 'todo.resume', { todoId }, RESUMED);
  assert.throws(() => run(resumed, 'todo.pause', { todoId }, PAUSED), { code: 'VALIDATION' });
  assert.throws(() => run(resumed, 'todo.setCompleted', { todoId, completed: true }, PAUSED), { code: 'VALIDATION' });
  const completed = run(resumed, 'todo.setCompleted', { todoId, completed: true }, DONE);
  assert.deepEqual(completed.todos[0].pausePeriods, resumed.todos[0].pausePeriods);
});

test('stored pause periods require valid timestamps, a started task and closed periods before completion', () => {
  const initial = started(), todoId = initial.todos[0].id;
  const withPeriods = (model, pausePeriods) => ({
    ...model, todos: [{ ...model.todos[0], pausePeriods }, ...model.todos.slice(1)]
  });
  for (const invalid of [
    null, {}, [null], [{ startAt: '2026-11-24T03:00:00Z' }], [{ startAt: CREATED }],
    [{ startAt: PAUSED, endAt: null }], [{ startAt: PAUSED, endAt: STARTED }],
    [{ startAt: PAUSED }, { startAt: RESUMED }],
    [{ startAt: PAUSED, endAt: PAUSED_AGAIN }, { startAt: RESUMED }]
  ]) assert.throws(() => migrateLegacy(withPeriods(initial, invalid), { now: DONE }), { code: 'VALIDATION' });
  assert.throws(() => migrateLegacy(withPeriods(assigned(), [{ startAt: PAUSED }]), { now: DONE }), { code: 'VALIDATION' });
  const completed = run(initial, 'todo.setCompleted', { todoId, completed: true }, RESUMED);
  for (const invalid of [[{ startAt: PAUSED }], [{ startAt: PAUSED, endAt: DONE }]]) {
    assert.throws(() => migrateLegacy(withPeriods(completed, invalid), { now: DONE }), { code: 'VALIDATION' });
  }
});

test('pause corrections preserve open state and change only the selected interval', () => {
  const initial = started(), todoId = initial.todos[0].id;
  const paused = run(initial, 'todo.pause', { todoId }, PAUSED);
  const adjust = (model, index, times) => run(model, 'todo.adjustPause', { todoId, index, ...times }, DONE);
  const corrected = adjust(paused, 0, { startAt: STARTED });
  assert.deepEqual(corrected.todos[0].pausePeriods, [{ startAt: STARTED }]);
  assert.deepEqual(paused.todos[0].pausePeriods, [{ startAt: PAUSED }]);
  assert.equal(corrected.todos[0].updatedAt, DONE);
  assert.equal(corrected.todos[0].startedAt, STARTED);
  assert.deepEqual(corrected.todoSlots, paused.todoSlots);
  const resumed = run(paused, 'todo.resume', { todoId }, RESUMED);
  const again = run(resumed, 'todo.pause', { todoId }, PAUSED_AGAIN);
  const correctedFirst = adjust(again, 0, { startAt: STARTED, endAt: PAUSED_AGAIN });
  assert.deepEqual(correctedFirst.todos[0].pausePeriods, [
    { startAt: STARTED, endAt: PAUSED_AGAIN }, { startAt: PAUSED_AGAIN }
  ]);
  const finished = run(again, 'todo.setCompleted', { todoId, completed: true }, DONE);
  const correctedLast = adjust(finished, 1, { startAt: RESUMED, endAt: PAUSED_AGAIN });
  assert.deepEqual(correctedLast.todos[0].pausePeriods, [
    { startAt: PAUSED, endAt: RESUMED }, { startAt: RESUMED, endAt: PAUSED_AGAIN }
  ]);
  assert.equal(correctedLast.todos[0].completedAt, DONE);
  const unchanged = run(correctedLast, 'todo.adjustPause', {
    todoId, index: 1, startAt: RESUMED, endAt: PAUSED_AGAIN
  }, '2026-11-24T07:00:00.000Z');
  assert.deepEqual(unchanged.todos, correctedLast.todos);
});

test('pause corrections reject other owners, deleted tasks and invalid boundaries without changing history', () => {
  const initial = started(), todoId = initial.todos[0].id;
  const paused = run(initial, 'todo.pause', { todoId }, PAUSED);
  const resumed = run(paused, 'todo.resume', { todoId }, RESUMED);
  const again = run(resumed, 'todo.pause', { todoId }, PAUSED_AGAIN);
  const finished = run(again, 'todo.setCompleted', { todoId, completed: true }, DONE);
  const later = '2026-11-24T07:00:00.000Z';
  const adjust = (model, changes, actor) => run(model, 'todo.adjustPause', { todoId, index: 0, startAt: PAUSED, ...changes }, later, actor);
  assert.throws(() => adjust(initial, {}), { code: 'INVALID_STATE' });
  assert.throws(() => adjust(paused, {}, 'B'), { code: 'FORBIDDEN' });
  const deleted = run(finished, 'todo.delete', { todoId }, later);
  assert.throws(() => adjust(deleted, { endAt: RESUMED }), { code: 'INVALID_STATE' });
  for (const value of [{ index: -1 }, { index: 2 }, { index: '0' }, { startAt: CREATED }, { startAt: null }, { endAt: RESUMED }]) {
    assert.throws(() => adjust(paused, value), { code: 'VALIDATION' });
  }
  assert.throws(() => adjust(again, {}), { code: 'VALIDATION' }, 'closed periods require a continue time');
  assert.throws(() => adjust(again, { endAt: STARTED }), { code: 'VALIDATION' });
  assert.throws(() => adjust(again, { endAt: DONE }), { code: 'VALIDATION' }, 'earlier period must end before the next pause');
  assert.throws(() => adjust(again, { index: 1, startAt: PAUSED }), { code: 'VALIDATION' }, 'next pause must be after the earlier period');
  assert.throws(() => adjust(finished, { index: 1, startAt: PAUSED_AGAIN, endAt: later }), { code: 'VALIDATION' }, 'closed period must end before task completion');
  assert.throws(() => adjust(again, { index: 1, startAt: '2026-11-24T07:00:00.001Z' }), { code: 'VALIDATION' });
  assert.throws(() => adjust(resumed, { endAt: '2026-11-24T07:00:00.001Z' }), { code: 'VALIDATION' });
  assert.deepEqual(again.todos[0].pausePeriods, [{ startAt: PAUSED, endAt: RESUMED }, { startAt: PAUSED_AGAIN }]);
});

test('removing a pause changes only the selected interval and supports open and completed tasks', () => {
  const initial = started(), todoId = initial.todos[0].id;
  const paused = run(initial, 'todo.pause', { todoId }, PAUSED);
  const running = run(paused, 'todo.removePause', { todoId, index: 0 }, RESUMED);
  assert.equal(Object.hasOwn(running.todos[0], 'pausePeriods'), false);
  assert.deepEqual(running.todos[0], { ...initial.todos[0], updatedAt: RESUMED });
  assert.deepEqual(running.todoSlots, initial.todoSlots);
  assert.deepEqual(running.todoFocus, initial.todoFocus);
  assert.deepEqual(paused.todos[0].pausePeriods, [{ startAt: PAUSED }]);

  const resumed = run(paused, 'todo.resume', { todoId }, RESUMED);
  const again = run(resumed, 'todo.pause', { todoId }, PAUSED_AGAIN);
  const finished = run(again, 'todo.setCompleted', { todoId, completed: true }, DONE);
  const later = '2026-11-25T06:00:00.000Z';
  const removedFirst = run(finished, 'todo.removePause', { todoId, index: 0 }, later);
  assert.deepEqual(removedFirst.todos[0], { ...finished.todos[0], updatedAt: later,
    pausePeriods: [{ startAt: PAUSED_AGAIN, endAt: DONE }] });
  assert.deepEqual(removedFirst.todos[1], finished.todos[1]);
  assert.deepEqual(removedFirst.todoSlots, finished.todoSlots);
  const removedLast = run(removedFirst, 'todo.removePause', { todoId, index: 0 }, later);
  assert.equal(Object.hasOwn(removedLast.todos[0], 'pausePeriods'), false);
  assert.equal(removedLast.todos[0].completedAt, DONE);
  assert.equal(removedLast.todos[0].startedAt, STARTED);
});

test('merging neighboring pauses keeps outer bounds, absorbs only the selected gap and preserves other periods', () => {
  let model = started();
  const todoId = model.todos[0].id;
  const priorStart = '2026-11-24T02:10:00.000Z', priorEnd = '2026-11-24T02:55:00.000Z';
  model = run(model, 'todo.pause', { todoId }, priorStart);
  model = run(model, 'todo.resume', { todoId }, priorEnd);
  model = run(model, 'todo.pause', { todoId }, PAUSED);
  const resumed = run(model, 'todo.resume', { todoId }, RESUMED);
  const touching = run(resumed, 'todo.pause', { todoId }, RESUMED);
  const separate = run(resumed, 'todo.pause', { todoId }, PAUSED_AGAIN);
  for (const candidate of [touching, separate]) {
    const before = structuredClone(candidate);
    const merged = run(candidate, 'todo.mergePauses', { todoId, index: 1 }, DONE);
    assert.deepEqual(merged.todos[0], { ...candidate.todos[0], updatedAt: DONE,
      pausePeriods: [{ startAt: priorStart, endAt: priorEnd }, { startAt: PAUSED }] });
    assert.deepEqual(merged.todos[1], candidate.todos[1]);
    assert.deepEqual(merged.todoSlots, candidate.todoSlots);
    assert.deepEqual(merged.todoFocus, candidate.todoFocus);
    assert.deepEqual(candidate, before);
  }
  const finished = run(separate, 'todo.setCompleted', { todoId, completed: true }, DONE);
  const closed = run(finished, 'todo.mergePauses', { todoId, index: 1 }, DONE);
  assert.deepEqual(closed.todos[0], { ...finished.todos[0],
    pausePeriods: [{ startAt: priorStart, endAt: priorEnd }, { startAt: PAUSED, endAt: DONE }] });
});

test('pause history mutations reject stale indexes, unavailable tasks and ignored short pauses', () => {
  const initial = started(), todoId = initial.todos[0].id;
  const paused = run(initial, 'todo.pause', { todoId }, PAUSED);
  const finished = run(paused, 'todo.setCompleted', { todoId, completed: true }, DONE);
  const deleted = run(finished, 'todo.delete', { todoId }, DONE);
  for (const type of ['todo.removePause', 'todo.mergePauses']) {
    assert.throws(() => run(initial, type, { todoId, index: 0 }, DONE), { code: 'INVALID_STATE' });
    assert.throws(() => run(paused, type, { todoId, index: 0 }, DONE, 'B'), { code: 'FORBIDDEN' });
    assert.throws(() => run(deleted, type, { todoId, index: 0 }, DONE), { code: 'INVALID_STATE' });
    for (const index of [-1, 1, 0.5, '0', undefined]) {
      assert.throws(() => run(paused, type, { todoId, index }, DONE), { code: 'VALIDATION' });
    }
  }
  assert.throws(() => run(paused, 'todo.mergePauses', { todoId, index: 0 }, DONE), { code: 'INVALID_STATE' });
  const shortEnd = '2026-11-24T03:30:00.000Z';
  const short = run(paused, 'todo.resume', { todoId }, shortEnd);
  const shortFirst = run(short, 'todo.pause', { todoId }, shortEnd);
  const long = run(paused, 'todo.resume', { todoId }, RESUMED);
  const again = run(long, 'todo.pause', { todoId }, PAUSED_AGAIN);
  const shortSecond = run(again, 'todo.resume', { todoId }, '2026-11-24T05:30:00.000Z');
  for (const candidate of [shortFirst, shortSecond]) {
    const before = structuredClone(candidate);
    assert.throws(() => run(candidate, 'todo.mergePauses', { todoId, index: 0 }, DONE), { code: 'INVALID_STATE' });
    assert.deepEqual(candidate, before);
  }
});

test('the cloud service deduplicates pause writes, rejects stale changes and returns history only to the owner', async () => {
  const appId = 'wx0123456789abcdef', model = started(), todoId = model.todos[0].id;
  const principals = { A: { kind: 'web', uid: 'pause-member-a' }, B: { kind: 'web', uid: 'pause-member-b' } };
  let now = PAUSED, writes = 0;
  let record = {
    schemaVersion: 1, wechatAppId: appId, model,
    members: { A: { cloudbaseUid: principals.A.uid }, B: { cloudbaseUid: principals.B.uid } },
    bindings: { A: null, B: null }, requests: []
  };
  const service = createPlannerService({
    applyCommand, wechatAppId: appId, clock: () => now,
    store: {
      async transact(callback) {
        const { next, result } = await callback(structuredClone(record));
        if (next) { record = next; writes++; }
        return structuredClone(result);
      }
    }
  });
  const event = { action: 'command', expectedRevision: model.revision, command: makeCommand('todo.pause', { todoId }) };
  const saved = await service(event, principals.A);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.deepEqual(saved.data.model.todos[0].pausePeriods, [{ startAt: PAUSED }]);
  now = RESUMED;
  assert.deepEqual(await service(event, principals.A), saved);
  assert.equal(writes, 1);
  const resume = { action: 'command', expectedRevision: model.revision, command: makeCommand('todo.resume', { todoId }) };
  assert.equal((await service(resume, principals.A)).error.code, 'CONFLICT');
  assert.equal(writes, 1);
  resume.expectedRevision = record.model.revision;
  const resumed = await service(resume, principals.A);
  assert.deepEqual(resumed.data.model.todos[0].pausePeriods, [{ startAt: PAUSED, endAt: RESUMED }]);
  assert.equal(writes, 2);
  now = DONE;
  const correction = {
    action: 'command', expectedRevision: resumed.data.model.revision,
    command: makeCommand('todo.adjustPause', { todoId, index: 0, startAt: STARTED, endAt: PAUSED })
  };
  const corrected = await service(correction, principals.A);
  assert.deepEqual(corrected.data.model.todos[0].pausePeriods, [{ startAt: STARTED, endAt: PAUSED }]);
  assert.equal(writes, 3);
  assert.deepEqual(await service(correction, principals.A), corrected);
  assert.equal(writes, 3);
  const open = await service({ action: 'command', expectedRevision: corrected.data.model.revision,
    command: makeCommand('todo.pause', { todoId }) }, principals.A);
  assert.deepEqual(open.data.model.todos[0].pausePeriods, [{ startAt: STARTED, endAt: PAUSED }, { startAt: DONE }]);
  const merge = { action: 'command', expectedRevision: open.data.model.revision,
    command: makeCommand('todo.mergePauses', { todoId, index: 0 }) };
  const merged = await service(merge, principals.A);
  assert.deepEqual(merged.data.model.todos[0].pausePeriods, [{ startAt: STARTED }]);
  assert.deepEqual(await service(merge, principals.A), merged);
  assert.equal(writes, 5);
  const remove = { action: 'command', expectedRevision: open.data.model.revision,
    command: makeCommand('todo.removePause', { todoId, index: 0 }) };
  assert.equal((await service(remove, principals.A)).error.code, 'CONFLICT');
  assert.equal(writes, 5);
  remove.expectedRevision = merged.data.model.revision;
  const removed = await service(remove, principals.A);
  assert.equal(Object.hasOwn(removed.data.model.todos[0], 'pausePeriods'), false);
  assert.deepEqual(await service(remove, principals.A), removed);
  assert.equal(writes, 6);
  const partner = await service({ action: 'bootstrap' }, principals.B);
  assert.deepEqual(partner.data.model.todos, [model.todos[1]]);
});
