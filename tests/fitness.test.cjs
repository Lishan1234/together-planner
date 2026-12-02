'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createEmptyModel, applyCommand, migrateLegacy } = require('../packages/domain/index.cjs');
const { createPlannerService } = require('../cloudfunctions/planner/service.cjs');

const NOW = '2026-11-10T04:00:00.000Z';
const LATER = '2026-11-11T05:00:00.000Z';
const clone = value => JSON.parse(JSON.stringify(value));
const EXERCISE_ID = 'exercise:exercise-request';
const MIXED_SETS = [{ weight: 20, reps: 12 }, { weight: 27.5, reps: 10 }, { weight: 30, reps: 8 }];
const exercisePayload = extra => ({ name: '  杠铃卧推  ', note: '  平板  ', ...extra });
const workoutPayload = extra => ({ date: '2026-11-10', exerciseId: EXERCISE_ID, sets: clone(MIXED_SETS), note: '  最后一组吃力  ', ...extra });
function apply(model, type, payload, actor = 'A', requestId = `${type}-request`, now = NOW) {
  return applyCommand(model, actor, { id: requestId, type, payload }, { now });
}
function exerciseModel(extra) { return apply(createEmptyModel(), 'exercise.create', exercisePayload(extra), 'A', 'exercise-request'); }
function workoutModel(extra) { return apply(exerciseModel(), 'workout.create', workoutPayload(extra)); }

test('fitness is optional schema-2 data, with trusted shared exercises and no input mutation', () => {
  const initial = createEmptyModel();
  assert.equal(Object.hasOwn(initial, 'exercises'), false);
  assert.equal(Object.hasOwn(initial, 'workoutEntries'), false);
  const before = clone(initial);
  const payload = exercisePayload({ id: 'forged-id', owner: 'B', updatedBy: 'B', createdAt: LATER, updatedAt: LATER, deletedAt: LATER });
  const payloadBefore = clone(payload);
  const model = apply(initial, 'exercise.create', payload, 'A', 'exercise-request');
  assert.deepEqual(initial, before);
  assert.deepEqual(payload, payloadBefore);
  assert.deepEqual(model.exercises, [{ id: EXERCISE_ID, name: '杠铃卧推', note: '平板', owner: 'A', updatedBy: 'A', createdAt: NOW, updatedAt: NOW }]);
  assert.equal(model.schemaVersion, 2);
  assert.equal(model.revision, 1);
  assert.equal(model.activity, undefined);
  const edited = apply(model, 'exercise.update', exercisePayload({ exerciseId: EXERCISE_ID, name: '卧推', owner: 'B', createdAt: LATER, updatedBy: 'A' }), 'B', 'exercise-edit', LATER);
  assert.equal(edited.exercises[0].name, '卧推');
  assert.equal(edited.exercises[0].owner, 'A');
  assert.equal(edited.exercises[0].createdAt, NOW);
  assert.equal(edited.exercises[0].updatedBy, 'B');
  assert.equal(edited.exercises[0].updatedAt, LATER);
  assert.equal(model.exercises[0].name, '杠铃卧推');
  assert.equal(edited.activity, undefined);
  assert.throws(() => apply(model, 'exercise.create', exercisePayload(), 'A', 'exercise-request'), { code: 'CONFLICT' });
  assert.throws(() => apply(model, 'exercise.update', exercisePayload({ exerciseId: EXERCISE_ID }), 'stranger'), { code: 'FORBIDDEN' });
});

test('exercise text is bounded and control-safe; optional notes normalize to empty', () => {
  assert.equal(exerciseModel({ name: '动'.repeat(80), note: '注'.repeat(500) }).exercises[0].name.length, 80);
  assert.equal(exerciseModel({ note: undefined }).exercises[0].note, '');
  assert.equal(exerciseModel({ note: ' 第一行\n第二行 ' }).exercises[0].note, '第一行\n第二行');
  for (const patch of [{ name: '' }, { name: '  ' }, { name: null }, { name: '动'.repeat(81) }, { name: '不\u0000可' }, { note: null }, { note: '注'.repeat(501) }, { note: '\u001f' }]) {
    assert.throws(() => exerciseModel(patch), { code: 'VALIDATION' });
  }
});

test('each workout preserves ordered per-set weights and reps, trusted snapshots and independent input', () => {
  const input = exerciseModel(), before = clone(input);
  const payload = workoutPayload({ owner: 'B', createdAt: LATER, updatedAt: LATER, exerciseSnapshot: { name: '伪造动作' }, deletedAt: LATER, weight: 999, reps: 999 });
  const payloadBefore = clone(payload);
  const model = apply(input, 'workout.create', payload);
  assert.deepEqual(input, before);
  assert.deepEqual(payload, payloadBefore);
  assert.deepEqual(model.workoutEntries, [{
    id: 'workout:workout.create-request', date: '2026-11-10', exerciseId: EXERCISE_ID,
    exerciseSnapshot: { name: '杠铃卧推', note: '平板' }, sets: MIXED_SETS,
    note: '最后一组吃力', owner: 'A', createdAt: NOW, updatedAt: NOW
  }]);
  assert.equal(model.activity, undefined);
  payload.sets[0].weight = 999;
  assert.deepEqual(model.workoutEntries[0].sets, MIXED_SETS, 'the new model does not retain references to command sets');
  const zero = workoutModel({ sets: [{ weight: -0, reps: 5 }], note: undefined }).workoutEntries[0];
  assert.equal(zero.sets[0].weight, 0);
  assert.equal(Object.is(zero.sets[0].weight, -0), false);
  assert.equal(zero.note, '');
  assert.throws(() => apply(model, 'workout.create', workoutPayload()), { code: 'CONFLICT' });
});

test('per-set values validate decimal kg, integer reps, complete rows and a bounded nonempty list', () => {
  for (const weight of [0, 0.001, 12.125, 10000, 0.1 + 0.2]) assert.doesNotThrow(() => workoutModel({ sets: [{ weight, reps: 10 }] }));
  for (const weight of [-1, NaN, Infinity, -Infinity, 10000.001, 12.1234, '42.5', null, '', undefined]) {
    assert.throws(() => workoutModel({ sets: [{ weight, reps: 10 }] }), { code: 'VALIDATION' });
  }
  for (const reps of [1, 1000]) assert.equal(workoutModel({ sets: [{ weight: 20, reps }] }).workoutEntries[0].sets[0].reps, reps);
  for (const reps of [0, -1, 0.5, 1001, NaN, Infinity, '3', null, undefined]) {
    assert.throws(() => workoutModel({ sets: [{ weight: 20, reps }] }), { code: 'VALIDATION' });
  }
  assert.equal(workoutModel({ sets: Array.from({ length: 100 }, () => ({ weight: 10, reps: 8 })) }).workoutEntries[0].sets.length, 100);
  for (const sets of [[], null, {}, '3', undefined, 0, 101, 1.5, [null], [{}], [{ weight: 20 }], [{ reps: 10 }], [{ weight: 20, reps: 10 }, {}], Array(3), Array.from({ length: 101 }, () => ({ weight: 20, reps: 10 }))]) {
    assert.throws(() => workoutModel({ sets }), { code: 'VALIDATION' });
  }
  for (const note of [null, '注'.repeat(501), '注\u0000']) assert.throws(() => workoutModel({ note }), { code: 'VALIDATION' });
  assert.equal(workoutModel({ note: '注'.repeat(500) }).workoutEntries[0].note.length, 500);
});

test('completed workout dates use Shanghai today, including the UTC midnight boundary', () => {
  const model = exerciseModel();
  assert.doesNotThrow(() => apply(model, 'workout.create', workoutPayload(), 'A', 'boundary-now', '2026-11-09T16:00:00.000Z'));
  assert.throws(() => apply(model, 'workout.create', workoutPayload(), 'A', 'boundary-before', '2026-11-09T15:59:59.999Z'), { code: 'VALIDATION' });
  for (const date of ['2026-02-29', '2026-13-01', '2026-11-31', '2026-1-01', '1899-12-31', '2200-01-01', '2026-11-11', '', null, undefined]) {
    assert.throws(() => workoutModel({ date }), { code: 'VALIDATION' });
  }
  for (const date of ['1900-01-01', '2024-02-29', '2026-11-10']) assert.equal(workoutModel({ date }).workoutEntries[0].date, date);
  assert.doesNotThrow(() => apply(model, 'workout.create', workoutPayload({ date: '2199-12-31' }), 'A', 'last-date', '2199-12-31T00:00:00Z'));
  const initial = workoutModel();
  assert.throws(() => apply(initial, 'workout.update', workoutPayload({ entryId: initial.workoutEntries[0].id, date: '2026-11-11' })), { code: 'VALIDATION' });
  assert.equal(initial.workoutEntries[0].date, '2026-11-10');
});

test('only the author can edit or delete a workout and replacing its sets preserves identity', () => {
  const original = workoutModel(), originalBefore = clone(original);
  const entryId = original.workoutEntries[0].id;
  const newSets = [{ weight: 25, reps: 12 }, { weight: 35, reps: 8 }];
  const payload = workoutPayload({ entryId, date: '2026-11-11', sets: newSets, owner: 'B', id: 'forged', createdAt: LATER });
  const payloadBefore = clone(payload);
  const updated = apply(original, 'workout.update', payload, 'A', 'workout-edit', LATER);
  assert.deepEqual(original, originalBefore);
  assert.deepEqual(payload, payloadBefore);
  assert.equal(updated.workoutEntries[0].owner, 'A');
  assert.equal(updated.workoutEntries[0].id, entryId);
  assert.equal(updated.workoutEntries[0].createdAt, NOW);
  assert.equal(updated.workoutEntries[0].updatedAt, LATER);
  assert.equal(updated.workoutEntries[0].date, '2026-11-11');
  assert.deepEqual(updated.workoutEntries[0].sets, newSets);
  assert.equal(Object.hasOwn(updated.workoutEntries[0], 'weight'), false);
  assert.equal(Object.hasOwn(updated.workoutEntries[0], 'reps'), false);
  assert.throws(() => apply(original, 'workout.update', workoutPayload({ entryId }), 'B'), { code: 'FORBIDDEN' });
  assert.throws(() => apply(original, 'workout.delete', { entryId }, 'B'), { code: 'FORBIDDEN' });
  const both = apply(updated, 'workout.create', workoutPayload(), 'B', 'workout-b', LATER);
  assert.deepEqual(both.workoutEntries.map(entry => entry.owner), ['A', 'B']);
  assert.deepEqual(both.workoutEntries[1].sets, MIXED_SETS);
  const deleted = apply(updated, 'workout.delete', { entryId }, 'A', 'workout-delete', LATER);
  assert.equal(deleted.workoutEntries[0].deletedAt, LATER);
  assert.equal(deleted.workoutEntries[0].updatedAt, LATER);
  assert.equal(updated.workoutEntries[0].deletedAt, undefined);
  assert.deepEqual(apply(deleted, 'workout.delete', { entryId }, 'A', 'delete-again', '2026-11-12').workoutEntries, deleted.workoutEntries);
  assert.throws(() => apply(deleted, 'workout.update', workoutPayload({ entryId }), 'A', 'deleted-edit', LATER), { code: 'INVALID_STATE' });
  assert.throws(() => apply(exerciseModel(), 'workout.update', workoutPayload({ entryId })), { code: 'NOT_FOUND' });
  assert.throws(() => apply(exerciseModel(), 'workout.delete', { entryId }), { code: 'NOT_FOUND' });
});

test('renaming and removing exercises preserve historical snapshots; old references remain editable', () => {
  const original = workoutModel(), entryId = original.workoutEntries[0].id;
  const renamed = apply(original, 'exercise.update', exercisePayload({ exerciseId: EXERCISE_ID, name: '平板杠铃卧推', note: '新备注' }), 'B', 'rename', LATER);
  assert.deepEqual(renamed.workoutEntries[0].exerciseSnapshot, { name: '杠铃卧推', note: '平板' });
  const corrected = apply(renamed, 'workout.update', workoutPayload({ entryId, sets: [{ weight: 35, reps: 9 }], exerciseSnapshot: { name: '客户端伪造' } }), 'A', 'correct', LATER);
  assert.deepEqual(corrected.workoutEntries[0].exerciseSnapshot, original.workoutEntries[0].exerciseSnapshot);
  const newRecord = apply(renamed, 'workout.create', workoutPayload(), 'A', 'new-name', LATER);
  assert.deepEqual(newRecord.workoutEntries[1].exerciseSnapshot, { name: '平板杠铃卧推', note: '新备注' });
  const removed = apply(corrected, 'exercise.delete', { exerciseId: EXERCISE_ID }, 'B', 'remove', LATER);
  assert.equal(removed.exercises[0].deletedAt, LATER);
  assert.equal(removed.exercises[0].updatedBy, 'B');
  assert.deepEqual(removed.workoutEntries, corrected.workoutEntries);
  assert.throws(() => apply(removed, 'workout.create', workoutPayload(), 'A', 'removed-new', LATER), { code: 'INVALID_STATE' });
  assert.throws(() => apply(removed, 'exercise.update', exercisePayload({ exerciseId: EXERCISE_ID }), 'A', 'removed-edit', LATER), { code: 'INVALID_STATE' });
  const historicalEdit = apply(removed, 'workout.update', workoutPayload({ entryId, sets: [{ weight: 40, reps: 8 }] }), 'A', 'historic-edit', LATER);
  assert.deepEqual(historicalEdit.workoutEntries[0].sets, [{ weight: 40, reps: 8 }]);
  assert.deepEqual(historicalEdit.workoutEntries[0].exerciseSnapshot, original.workoutEntries[0].exerciseSnapshot);
  const missingExercise = { ...historicalEdit, exercises: [] };
  assert.doesNotThrow(() => apply(missingExercise, 'workout.update', workoutPayload({ entryId }), 'A', 'missing-edit', LATER));
  assert.throws(() => apply(missingExercise, 'workout.create', workoutPayload(), 'A', 'missing-new', LATER), { code: 'NOT_FOUND' });
  assert.deepEqual(apply(removed, 'exercise.delete', { exerciseId: EXERCISE_ID }, 'A', 'remove-again', '2026-11-12').exercises, removed.exercises);
});

test('changing an existing workout to another exercise takes that exercise snapshot', () => {
  const original = workoutModel();
  const other = apply(original, 'exercise.create', exercisePayload({ name: '哑铃卧推', note: '' }), 'B', 'other-exercise');
  const entryId = original.workoutEntries[0].id;
  const changed = apply(other, 'workout.update', workoutPayload({ entryId, exerciseId: 'exercise:other-exercise', exerciseSnapshot: { name: '伪造' } }));
  assert.deepEqual(changed.workoutEntries[0].exerciseSnapshot, { name: '哑铃卧推', note: '' });
  const removed = apply(other, 'exercise.delete', { exerciseId: 'exercise:other-exercise' });
  assert.throws(() => apply(removed, 'workout.update', workoutPayload({ entryId, exerciseId: 'exercise:other-exercise' })), { code: 'INVALID_STATE' });
  assert.throws(() => apply(other, 'workout.update', workoutPayload({ entryId, exerciseId: 'exercise:missing' })), { code: 'NOT_FOUND' });
});

test('schema-2 imports and older commands preserve fitness data and reject damaged optional collections', () => {
  const original = workoutModel();
  assert.deepEqual(migrateLegacy(original), original);
  assert.deepEqual(migrateLegacy({ modelContent: original }), original);
  const next = apply(original, 'requirement.create', { content: '旧客户端命令' });
  assert.deepEqual(next.exercises, original.exercises);
  assert.deepEqual(next.workoutEntries, original.workoutEntries);
  const old = apply(createEmptyModel(), 'requirement.create', { content: '旧空间' });
  assert.equal(Object.hasOwn(old, 'exercises'), false);
  assert.equal(Object.hasOwn(old, 'workoutEntries'), false);
  for (const collection of ['exercises', 'workoutEntries']) {
    for (const records of [null, {}, [original[collection][0], original[collection][0]]]) {
      assert.throws(() => apply({ ...original, [collection]: records }, 'requirement.create', { content: '坏数据' }), { code: 'VALIDATION' });
    }
  }
  for (const patch of [{ owner: 'C' }, { updatedBy: 'C' }, { createdAt: '' }, { updatedAt: undefined }, { deletedAt: 'invalid' }, { name: '' }]) {
    assert.throws(() => migrateLegacy({ ...original, exercises: [{ ...original.exercises[0], ...patch }] }), { code: 'VALIDATION' });
  }
  for (const patch of [{ owner: 'C' }, { updatedAt: undefined }, { createdAt: '' }, { deletedAt: 'invalid' }, { exerciseId: '' }, { exerciseSnapshot: null }, { exerciseSnapshot: { name: '' } }, { sets: [] }, { sets: [{ weight: NaN, reps: 8 }] }, { sets: [{ weight: 20, reps: 0 }] }, { date: '2026-02-29' }, { date: '2026-11-11' }]) {
    assert.throws(() => migrateLegacy({ ...original, workoutEntries: [{ ...original.workoutEntries[0], ...patch }] }), { code: 'VALIDATION' });
  }
});

test('legacy numeric-set records remain intact on reads and unrelated commands; new writes normalize to independent rows', () => {
  const current = workoutModel();
  const legacyEntry = { ...current.workoutEntries[0], weight: 42.5, sets: 3, reps: 10 };
  const legacy = { ...current, workoutEntries: [legacyEntry] }, before = clone(legacy);
  assert.deepEqual(migrateLegacy(legacy), before);
  const untouched = apply(legacy, 'exercise.update', exercisePayload({ exerciseId: EXERCISE_ID, name: '卧推改名' }));
  assert.deepEqual(untouched.workoutEntries, before.workoutEntries);
  const normalized = apply(exerciseModel(), 'workout.create', workoutPayload({ weight: 42.5, sets: 3, reps: 10 }));
  assert.deepEqual(normalized.workoutEntries[0].sets, Array.from({ length: 3 }, () => ({ weight: 42.5, reps: 10 })));
  assert.equal(Object.hasOwn(normalized.workoutEntries[0], 'weight'), false);
  normalized.workoutEntries[0].sets[0].weight = 50;
  assert.equal(normalized.workoutEntries[0].sets[1].weight, 42.5, 'expanding legacy input creates independent row objects');
  const edited = apply(legacy, 'workout.update', workoutPayload({ entryId: legacyEntry.id, sets: clone(MIXED_SETS) }));
  assert.deepEqual(edited.workoutEntries[0].sets, MIXED_SETS);
  assert.equal(Object.hasOwn(edited.workoutEntries[0], 'weight'), false);
  assert.equal(Object.hasOwn(edited.workoutEntries[0], 'reps'), false);
  assert.deepEqual(legacy, before);
  for (const patch of [{ weight: -1 }, { sets: 101 }, { sets: 1.5 }, { reps: 0 }]) {
    assert.throws(() => migrateLegacy({ ...legacy, workoutEntries: [{ ...legacyEntry, ...patch }] }), { code: 'VALIDATION' });
  }
});

const APP_ID = 'wx0123456789abcdef';
const PRINCIPALS = { A: { kind: 'web', uid: 'fitness-test-a' }, B: { kind: 'web', uid: 'fitness-test-b' } };
function fixture() {
  let record = { schemaVersion: 1, wechatAppId: APP_ID, model: exerciseModel(), members: { A: { cloudbaseUid: PRINCIPALS.A.uid }, B: { cloudbaseUid: PRINCIPALS.B.uid } }, requests: [] };
  let writes = 0, tail = Promise.resolve(), now = NOW;
  const store = { transact(callback) {
    const pending = tail.then(async () => {
      const outcome = await callback(clone(record));
      if (outcome.next) { record = clone(outcome.next); writes++; }
      return clone(outcome.result);
    });
    tail = pending.catch(() => {});
    return pending;
  }};
  return {
    service: createPlannerService({ store, applyCommand, clock: () => now, wechatAppId: APP_ID }),
    get record() { return clone(record); }, get writes() { return writes; }, setNow(value) { now = value; }
  };
}
const request = (id, type = 'workout.create', payload = workoutPayload(), revision = 1) => ({ action: 'command', expectedRevision: revision, command: { id, type, payload } });

test('fitness service keeps mixed-set writes authenticated, idempotent and visible without flattening rows', async () => {
  const f = fixture();
  const event = request('fitness-first', 'workout.create', workoutPayload({ owner: 'B', createdAt: LATER, exerciseSnapshot: { name: '伪造' } }));
  event.actor = 'B';
  const first = await f.service(event, PRINCIPALS.A);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.data.actor, 'A');
  const entry = first.data.model.workoutEntries[0];
  assert.equal(entry.owner, 'A');
  assert.equal(entry.createdAt, NOW);
  assert.deepEqual(entry.exerciseSnapshot, { name: '杠铃卧推', note: '平板' });
  assert.deepEqual(entry.sets, MIXED_SETS);
  f.setNow(LATER);
  assert.deepEqual(await f.service(clone(event), PRINCIPALS.A), first);
  assert.equal(f.writes, 1);
  const partner = await f.service({ action: 'bootstrap' }, PRINCIPALS.B);
  assert.deepEqual(partner.data.model.workoutEntries || [], [], 'another member cannot read these workout sets or locations');
  assert.deepEqual(partner.data.model.exercises, first.data.model.exercises);
  assert.equal(JSON.stringify(partner).includes(PRINCIPALS.A.uid), false);
  assert.equal(partner.data.model.activity, undefined);
  assert.equal((await f.service(request('fitness-first', 'workout.create', workoutPayload({ sets: [{ weight: 45, reps: 6 }] })), PRINCIPALS.A)).error.code, 'REQUEST_ID_REUSED');
  assert.equal((await f.service(event, PRINCIPALS.B)).error.code, 'REQUEST_ID_REUSED');
  assert.equal((await f.service(event, { kind: 'web', uid: 'outsider' })).error.code, 'FORBIDDEN');
  assert.equal(f.writes, 1);
});

test('concurrent workout saves conflict without loss; invalid or forbidden writes do not commit', async () => {
  const f = fixture();
  const results = await Promise.all([f.service(request('fitness-concurrent-a'), PRINCIPALS.A), f.service(request('fitness-concurrent-b'), PRINCIPALS.B)]);
  assert.equal(results.filter(result => result.ok).length, 1);
  assert.equal(results.find(result => !result.ok).error.code, 'CONFLICT');
  assert.equal(f.writes, 1);
  const before = f.record, entry = before.model.workoutEntries[0];
  const other = entry.owner === 'A' ? 'B' : 'A';
  const denied = await f.service(request('fitness-forbidden', 'workout.delete', { entryId: entry.id }, 2), PRINCIPALS[other]);
  assert.equal(denied.error.code, 'FORBIDDEN');
  const invalid = await f.service(request('fitness-invalid', 'workout.create', workoutPayload({ sets: [{}] }), 2), PRINCIPALS.A);
  assert.equal(invalid.error.code, 'VALIDATION');
  assert.deepEqual(f.record, before);
  const replacement = [{ weight: 45, reps: 8 }, { weight: 47.5, reps: 6 }];
  const edited = await f.service(request('fitness-edit', 'workout.update', workoutPayload({ entryId: entry.id, sets: replacement }), 2), PRINCIPALS[entry.owner]);
  assert.equal(edited.ok, true);
  assert.deepEqual(edited.data.model.workoutEntries[0].sets, replacement);
  const deleted = await f.service(request('fitness-delete', 'workout.delete', { entryId: entry.id }, 3), PRINCIPALS[entry.owner]);
  assert.equal(deleted.ok, true);
  assert.equal(deleted.data.model.workoutEntries[0].deletedAt, NOW);
});

test('workout location is optional, normalized per record and independent of trusted ownership or set values', () => {
  const initial = exerciseModel(), before = clone(initial);
  const payload = workoutPayload({ location: '  公司健身房 · 二楼  ', owner: 'B' }), payloadBefore = clone(payload);
  const model = apply(initial, 'workout.create', payload);
  const entry = model.workoutEntries[0];
  assert.equal(entry.location, '公司健身房 · 二楼');
  assert.equal(entry.owner, 'A');
  assert.deepEqual(entry.sets, MIXED_SETS);
  assert.deepEqual(initial, before);
  assert.deepEqual(payload, payloadBefore);
  assert.equal(workoutModel({ location: `  ${'地'.repeat(80)}  ` }).workoutEntries[0].location, '地'.repeat(80));
  assert.equal(workoutModel({ location: '   ' }).workoutEntries[0].location, '');
  assert.equal(workoutModel({ location: '' }).workoutEntries[0].location, '');
  assert.equal(Object.hasOwn(workoutModel().workoutEntries[0], 'location'), false, 'older create payloads do not acquire a field');
  const partner = apply(model, 'workout.create', workoutPayload({ location: '小区健身房' }), 'B', 'location-member-b');
  assert.deepEqual(partner.workoutEntries.map(({ owner, location }) => ({ owner, location })), [
    { owner: 'A', location: '公司健身房 · 二楼' }, { owner: 'B', location: '小区健身房' }
  ]);
});

test('location edits preserve omitted values for old clients and explicit empty text clears the location', () => {
  const original = workoutModel({ location: '公司健身房' }), before = clone(original), entryId = original.workoutEntries[0].id;
  const oldClient = apply(original, 'workout.update', workoutPayload({ entryId, sets: [{ weight: 35, reps: 8 }], note: '旧客户端只改训练' }), 'A', 'location-old-client', LATER);
  assert.equal(oldClient.workoutEntries[0].location, '公司健身房');
  assert.deepEqual(oldClient.workoutEntries[0].sets, [{ weight: 35, reps: 8 }]);
  const moved = apply(oldClient, 'workout.update', workoutPayload({ entryId, location: '  商场健身房  ' }), 'A', 'location-change', LATER);
  assert.equal(moved.workoutEntries[0].location, '商场健身房');
  assert.equal(moved.workoutEntries[0].createdAt, original.workoutEntries[0].createdAt);
  assert.equal(moved.workoutEntries[0].owner, 'A');
  const cleared = apply(moved, 'workout.update', workoutPayload({ entryId, location: '' }), 'A', 'location-clear', LATER);
  assert.equal(cleared.workoutEntries[0].location, '');
  assert.equal(apply(moved, 'workout.update', workoutPayload({ entryId, location: '   ' }), 'A', 'location-clear-spaces', LATER).workoutEntries[0].location, '');
  assert.equal(apply(cleared, 'workout.update', workoutPayload({ entryId }), 'A', 'location-keep-clear', LATER).workoutEntries[0].location, '');
  assert.throws(() => apply(original, 'workout.update', workoutPayload({ entryId, location: '对方试图改地点' }), 'B'), { code: 'FORBIDDEN' });
  assert.deepEqual(original, before);
});

test('old schema-2 workouts and legacy numeric sets retain location across unrelated commands and soft deletion', () => {
  const old = workoutModel(), oldBefore = clone(old);
  assert.deepEqual(migrateLegacy(old), oldBefore);
  const oldEdited = apply(old, 'workout.update', workoutPayload({ entryId: old.workoutEntries[0].id }));
  assert.equal(Object.hasOwn(oldEdited.workoutEntries[0], 'location'), false);
  const model = workoutModel({ location: '家附近的健身房' }), entryId = model.workoutEntries[0].id;
  assert.deepEqual(migrateLegacy({ modelContent: model }), model);
  const unrelated = apply(model, 'requirement.create', { content: '旧客户端提交普通需求' }, 'B');
  assert.deepEqual(unrelated.workoutEntries, model.workoutEntries);
  const renamed = apply(unrelated, 'exercise.update', exercisePayload({ exerciseId: EXERCISE_ID, name: '平板卧推' }), 'B');
  assert.deepEqual(renamed.workoutEntries, model.workoutEntries);
  const deleted = apply(renamed, 'workout.delete', { entryId });
  assert.equal(deleted.workoutEntries[0].location, '家附近的健身房');
  assert.deepEqual(deleted.workoutEntries[0].sets, MIXED_SETS);
  const legacy = { ...model, workoutEntries: [{ ...model.workoutEntries[0], weight: 20, sets: 2, reps: 10 }] };
  assert.deepEqual(migrateLegacy(legacy), legacy);
  const legacyEdit = apply(legacy, 'workout.update', workoutPayload({ entryId, weight: 25, sets: 3, reps: 8 }));
  assert.equal(legacyEdit.workoutEntries[0].location, '家附近的健身房');
  assert.deepEqual(legacyEdit.workoutEntries[0].sets, Array.from({ length: 3 }, () => ({ weight: 25, reps: 8 })));
  assert.deepEqual(old, oldBefore);
});

test('invalid workout location values fail atomically on creation, editing and stored-model validation', () => {
  const original = workoutModel({ location: '原健身房' }), before = clone(original), entryId = original.workoutEntries[0].id;
  const invalid = [null, undefined, 23, true, {}, [], '地'.repeat(81), '两\n行', '两\r行', '制\t表', '\n前后换行\n', '空\u0000字', '控\u001f制', '\u007f', '\u0085', '两\u2028行', '两\u2029行'];
  for (const location of invalid) {
    assert.throws(() => workoutModel({ location }), { code: 'VALIDATION' });
    assert.throws(() => apply(original, 'workout.update', workoutPayload({ entryId, location })), { code: 'VALIDATION' });
    const damaged = { ...original, workoutEntries: [{ ...original.workoutEntries[0], location }] };
    assert.throws(() => migrateLegacy(damaged), { code: 'VALIDATION' });
    assert.throws(() => apply(damaged, 'requirement.create', { content: '不能略过非法地点' }), { code: 'VALIDATION' });
    assert.deepEqual(original, before);
  }
});

test('location changes commit once, preserve omitted fields and reject invalid or forbidden writes without storage changes', async () => {
  const f = fixture();
  const event = request('location-service-create', 'workout.create', workoutPayload({ location: '  公司健身房  ', owner: 'B' }));
  const first = await f.service(event, PRINCIPALS.A);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.data.model.workoutEntries[0].location, '公司健身房');
  assert.equal(first.data.model.workoutEntries[0].owner, 'A');
  assert.deepEqual(await f.service(clone(event), PRINCIPALS.A), first);
  assert.equal(f.writes, 1);
  const entryId = first.data.model.workoutEntries[0].id, before = f.record;
  for (const [index, location] of [null, 1, {}, '地'.repeat(81), '两\n行', '\t'].entries()) {
    const invalid = await f.service(request(`location-invalid-${index}`, 'workout.update', workoutPayload({ entryId, location }), 2), PRINCIPALS.A);
    assert.equal(invalid.error.code, 'VALIDATION');
    assert.deepEqual(f.record, before);
  }
  const forbidden = await f.service(request('location-other-member', 'workout.update', workoutPayload({ entryId, location: '不能代改' }), 2), PRINCIPALS.B);
  assert.equal(forbidden.error.code, 'FORBIDDEN');
  assert.deepEqual(f.record, before);
  const kept = await f.service(request('location-legacy-edit', 'workout.update', workoutPayload({ entryId, note: '旧客户端修改' }), 2), PRINCIPALS.A);
  assert.equal(kept.ok, true);
  assert.equal(kept.data.model.workoutEntries[0].location, '公司健身房');
  const cleared = await f.service(request('location-explicit-clear', 'workout.update', workoutPayload({ entryId, location: '' }), 3), PRINCIPALS.A);
  assert.equal(cleared.ok, true);
  assert.equal(cleared.data.model.workoutEntries[0].location, '');
});

test('the workout location release is supported and older acknowledgments cannot downgrade it', () => {
  const model = apply(createEmptyModel(), 'release.ack', { version: '1.4.0_fitness_location' });
  assert.equal(model.releaseSeen.A, '1.4.0_fitness_location');
  const next = apply(model, 'release.ack', { version: '1.3.0_fitness' }, 'A', 'location-old-release');
  assert.equal(next.releaseSeen.A, '1.4.0_fitness_location');
});

test('daily workout locations are optional schema-2 metadata with trusted identity and stable creation time', () => {
  const initial = createEmptyModel(), before = clone(initial);
  assert.equal(Object.hasOwn(initial, 'workoutDays'), false);
  const payload = { date: '2026-11-10', location: '  公司健身房  ', owner: 'B', id: 'forged', createdAt: LATER, updatedAt: LATER };
  const payloadBefore = clone(payload);
  const model = apply(initial, 'workout.day.set', payload);
  assert.deepEqual(model.workoutDays, [{ id: 'workoutday:A:2026-11-10', owner: 'A', date: '2026-11-10', location: '公司健身房', createdAt: NOW, updatedAt: NOW }]);
  assert.deepEqual(initial, before);
  assert.deepEqual(payload, payloadBefore);
  assert.equal(model.revision, initial.revision + 1);
  assert.equal(model.activity, undefined);
  const updated = apply(model, 'workout.day.set', { date: '2026-11-10', location: '商场健身房' }, 'A', 'day-location-update', LATER);
  assert.equal(updated.workoutDays.length, 1);
  assert.equal(updated.workoutDays[0].location, '商场健身房');
  assert.equal(updated.workoutDays[0].createdAt, NOW);
  assert.equal(updated.workoutDays[0].updatedAt, LATER);
  const cleared = apply(updated, 'workout.day.set', { date: '2026-11-10', location: '   ' }, 'A', 'day-location-clear', LATER);
  assert.equal(cleared.workoutDays[0].location, '');
  const both = apply(cleared, 'workout.day.set', { date: '2026-11-10', location: '小区健身房', owner: 'A' }, 'B', 'day-location-member-b', LATER);
  assert.deepEqual(both.workoutDays.map(({ id, owner, location }) => ({ id, owner, location })), [
    { id: 'workoutday:A:2026-11-10', owner: 'A', location: '' },
    { id: 'workoutday:B:2026-11-10', owner: 'B', location: '小区健身房' }
  ]);
  assert.deepEqual(migrateLegacy(both), both);
});

test('setting a daily location atomically synchronizes all that member’s same-day records including soft-deleted entries', () => {
  let model = workoutModel({ location: '旧馆一' });
  model = apply(model, 'workout.create', workoutPayload({ location: '旧馆二', note: '第二个动作' }), 'A', 'day-second-record');
  model = apply(model, 'workout.delete', { entryId: 'workout:day-second-record' }, 'A', 'day-delete-second');
  model = apply(model, 'workout.create', workoutPayload({ location: '另一人地点' }), 'B', 'day-partner-record');
  model = apply(model, 'workout.create', workoutPayload({ date: '2026-11-09', location: '昨天地点' }), 'A', 'day-yesterday-record');
  const before = clone(model);
  const next = apply(model, 'workout.day.set', { date: '2026-11-10', location: '  统一健身房  ' }, 'A', 'day-sync-all', LATER);
  assert.equal(next.revision, model.revision + 1, 'one command changes metadata and every matching record together');
  for (const [index, entry] of before.workoutEntries.entries()) {
    assert.deepEqual(next.workoutEntries[index], entry.owner === 'A' && entry.date === '2026-11-10' ? { ...entry, location: '统一健身房', updatedAt: LATER } : entry);
  }
  assert.ok(next.workoutEntries.find(entry => entry.id === 'workout:day-second-record').deletedAt);
  assert.deepEqual(model, before);
  const clear = apply(next, 'workout.day.set', { date: '2026-11-10', location: '' }, 'A', 'day-clear-all', LATER);
  for (const entry of clear.workoutEntries) {
    if (entry.owner === 'A' && entry.date === '2026-11-10') assert.equal(entry.location, '');
    else assert.deepEqual(entry, before.workoutEntries.find(item => item.id === entry.id));
  }
});

test('new and moved workouts inherit authoritative daily metadata and cannot override its location individually', () => {
  let model = apply(exerciseModel(), 'workout.day.set', { date: '2026-11-10', location: '公司健身房' });
  model = apply(model, 'workout.create', workoutPayload(), 'A', 'day-inherit-create');
  const entryId = model.workoutEntries[0].id;
  assert.equal(model.workoutEntries[0].location, '公司健身房');
  const matching = apply(model, 'workout.create', workoutPayload({ location: ' 公司健身房 ' }), 'A', 'day-matching-legacy');
  assert.equal(matching.workoutEntries[1].location, '公司健身房');
  for (const location of ['别的健身房', '']) {
    assert.throws(() => apply(model, 'workout.create', workoutPayload({ location }), 'A', 'day-conflicting-create'), { code: 'VALIDATION' });
    assert.throws(() => apply(model, 'workout.update', workoutPayload({ entryId, location }), 'A', 'day-conflicting-edit'), { code: 'VALIDATION' });
  }
  const corrected = apply(model, 'workout.update', workoutPayload({ entryId, sets: [{ weight: 35, reps: 8 }] }));
  assert.equal(corrected.workoutEntries[0].location, '公司健身房', 'an old client omitting location still inherits metadata');
  const otherDay = apply(corrected, 'workout.day.set', { date: '2026-11-09', location: '昨天健身房' }, 'A', 'day-previous-metadata');
  const moved = apply(otherDay, 'workout.update', workoutPayload({ entryId, date: '2026-11-09' }), 'A', 'day-move-workout');
  assert.equal(moved.workoutEntries[0].location, '昨天健身房');
  const emptyDay = apply(otherDay, 'workout.day.set', { date: '2026-11-08', location: '' }, 'A', 'day-empty-metadata');
  const clearedMove = apply(emptyDay, 'workout.update', workoutPayload({ entryId, date: '2026-11-08' }), 'A', 'day-move-empty');
  assert.equal(clearedMove.workoutEntries[0].location, '');
  const partner = apply(model, 'workout.create', workoutPayload({ location: '小区健身房' }), 'B', 'day-independent-partner');
  assert.equal(partner.workoutEntries[1].location, '小区健身房', 'A metadata cannot constrain B records');
});

test('without daily metadata new workouts infer only a unique active same-day location and preserve legacy mixed days', () => {
  let model = workoutModel({ location: '公司健身房' });
  model = apply(model, 'workout.create', workoutPayload({ location: '对方健身房' }), 'B', 'infer-partner');
  model = apply(model, 'workout.create', workoutPayload({ date: '2026-11-09', location: '昨天健身房' }), 'A', 'infer-yesterday');
  model = apply(model, 'workout.create', workoutPayload({ location: '已删除地点' }), 'A', 'infer-deleted');
  model = apply(model, 'workout.delete', { entryId: 'workout:infer-deleted' });
  const inferred = apply(model, 'workout.create', workoutPayload(), 'A', 'infer-unique');
  assert.equal(inferred.workoutEntries.at(-1).location, '公司健身房');
  assert.equal(Object.hasOwn(inferred, 'workoutDays'), false, 'inference does not migrate or unify historical records');
  const mixed = apply(model, 'workout.create', workoutPayload({ location: '另一个馆' }), 'A', 'infer-legacy-mixed');
  const mixedNew = apply(mixed, 'workout.create', workoutPayload(), 'A', 'infer-do-not-choose');
  assert.equal(Object.hasOwn(mixedNew.workoutEntries.at(-1), 'location'), false);
  assert.deepEqual(mixedNew.workoutEntries.slice(0, -1), mixed.workoutEntries);
  const partlyUnknown = apply(workoutModel(), 'workout.create', workoutPayload({ location: '已标地点' }), 'A', 'infer-partly-marked');
  const unknownNew = apply(partlyUnknown, 'workout.create', workoutPayload(), 'A', 'infer-do-not-assume');
  assert.equal(Object.hasOwn(unknownNew.workoutEntries.at(-1), 'location'), false);
});

test('daily location metadata strictly validates owners, IDs, dates, uniqueness and single-line text without changing old spaces', () => {
  const model = apply(exerciseModel(), 'workout.day.set', { date: '2026-11-10', location: '公司健身房' });
  const before = clone(model), day = model.workoutDays[0];
  for (const workoutDays of [null, {}, [day, day]]) assert.throws(() => migrateLegacy({ ...model, workoutDays }), { code: 'VALIDATION' });
  for (const patch of [{ owner: 'C' }, { id: 'workoutday:wrong' }, { date: '2026-02-29' }, { date: undefined }, { date: '2026-11-11', id: 'workoutday:A:2026-11-11' }, { location: null }, { location: undefined }, { location: '两\n行' }, { location: '地'.repeat(81) }, { createdAt: '' }, { updatedAt: undefined }]) {
    assert.throws(() => migrateLegacy({ ...model, workoutDays: [{ ...day, ...patch }] }), { code: 'VALIDATION' });
  }
  for (const date of ['2026-11-11', '2026-02-29', '1899-12-31', '2200-01-01', null]) {
    assert.throws(() => apply(model, 'workout.day.set', { date, location: '不能保存' }), { code: 'VALIDATION' });
  }
  for (const location of [null, undefined, 1, '两\r行', '制\t表', '地'.repeat(81)]) {
    assert.throws(() => apply(model, 'workout.day.set', { date: '2026-11-10', location }), { code: 'VALIDATION' });
  }
  assert.throws(() => apply(model, 'workout.day.set', { date: '2026-11-10', location: '不能伪造' }, 'C'), { code: 'FORBIDDEN' });
  assert.doesNotThrow(() => apply(exerciseModel(), 'workout.day.set', { date: '2026-11-10', location: '' }, 'A', 'day-shanghai-boundary', '2026-11-09T16:00:00Z'));
  assert.throws(() => apply(exerciseModel(), 'workout.day.set', { date: '2026-11-10', location: '' }, 'A', 'day-before-boundary', '2026-11-09T15:59:59.999Z'), { code: 'VALIDATION' });
  const old = workoutModel();
  assert.equal(Object.hasOwn(migrateLegacy(old), 'workoutDays'), false);
  assert.deepEqual(apply(model, 'requirement.create', { content: '旧客户端普通操作' }, 'B').workoutDays, model.workoutDays);
  assert.deepEqual(model, before);
});

test('daily location metadata and record synchronization commit once, replay safely and never alter other members', async () => {
  const f = fixture();
  assert.equal((await f.service(request('daily-service-a', 'workout.create', workoutPayload({ location: 'A旧地点' }), 1), PRINCIPALS.A)).ok, true);
  assert.equal((await f.service(request('daily-service-b', 'workout.create', workoutPayload({ location: 'B地点' }), 2), PRINCIPALS.B)).ok, true);
  const before = f.record, event = request('daily-service-set', 'workout.day.set', { date: '2026-11-10', location: '  A新地点  ', owner: 'B' }, 3);
  const first = await f.service(event, PRINCIPALS.A);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.data.model.revision, 4);
  assert.equal(first.data.model.workoutDays[0].owner, 'A');
  assert.equal(first.data.model.workoutDays[0].location, 'A新地点');
  assert.equal(f.record.model.workoutEntries.find(entry => entry.owner === 'A').location, 'A新地点');
  assert.deepEqual(f.record.model.workoutEntries.find(entry => entry.owner === 'B'), before.model.workoutEntries.find(entry => entry.owner === 'B'));
  assert.deepEqual(await f.service(clone(event), PRINCIPALS.A), first);
  assert.equal(f.writes, 3);
  const committed = f.record, entryId = committed.model.workoutEntries.find(entry => entry.owner === 'A').id;
  for (const [id, type, payload] of [
    ['daily-future-invalid', 'workout.day.set', { date: '2026-11-11', location: '未来地点' }],
    ['daily-location-invalid', 'workout.day.set', { date: '2026-11-10', location: null }],
    ['daily-entry-conflict', 'workout.update', workoutPayload({ entryId, location: '不能单改' })]
  ]) {
    const result = await f.service(request(id, type, payload, 4), PRINCIPALS.A);
    assert.equal(result.error.code, 'VALIDATION');
    assert.deepEqual(f.record, committed);
  }
  const clear = await f.service(request('daily-service-clear', 'workout.day.set', { date: '2026-11-10', location: '' }, 4), PRINCIPALS.A);
  assert.equal(clear.ok, true);
  assert.equal(f.record.model.workoutEntries.find(entry => entry.owner === 'A').location, '');
  assert.deepEqual(f.record.model.workoutEntries.find(entry => entry.owner === 'B'), before.model.workoutEntries.find(entry => entry.owner === 'B'));
});

const PLAN_DATE = '2026-11-10';
const OTHER_EXERCISE_ID = 'exercise:plan-other-exercise';
const TEMPLATE_ID = 'workouttemplate:workout.template.create-request';
const templatePayload = { name: '  推拉训练  ', exerciseIds: [EXERCISE_ID, OTHER_EXERCISE_ID, EXERCISE_ID] };
const selectPlan = { date: PLAN_DATE, templateId: TEMPLATE_ID };
function templateModel() {
  const library = apply(exerciseModel(), 'exercise.create', { name: '坐姿划船' }, 'B', 'plan-other-exercise');
  return apply(library, 'workout.template.create', { ...templatePayload, owner: 'B', createdAt: LATER });
}

test('private templates validate ordered actions and apply a stable daily snapshot', () => {
  const model = templateModel(), template = model.workoutTemplates[0];
  assert.equal(template.name, '推拉训练');
  assert.equal(template.owner, 'A');
  assert.equal(template.createdAt, NOW);
  assert.deepEqual(template.exerciseIds, templatePayload.exerciseIds);
  assert.equal(Object.hasOwn(model, 'workoutPlans'), false);
  assert.equal(Object.hasOwn(exerciseModel(), 'workoutTemplates'), false);
  for (const exerciseIds of [[], null, Array(1), Array(31).fill(EXERCISE_ID)]) {
    assert.throws(() => apply(model, 'workout.template.create', { ...templatePayload, exerciseIds }, 'A', 'invalid-plan-size'), { code: 'VALIDATION' });
  }
  assert.throws(() => apply(model, 'workout.template.update', { ...templatePayload, templateId: TEMPLATE_ID, name: '两\n行' }), { code: 'VALIDATION' });
  assert.throws(() => apply(model, 'workout.template.delete', { templateId: TEMPLATE_ID }, 'B'), { code: 'FORBIDDEN' });
  assert.throws(() => apply(model, 'workout.plan.select', selectPlan, 'B'), { code: 'FORBIDDEN' });
  assert.throws(() => apply(model, 'workout.plan.select', { ...selectPlan, date: '2026-11-11' }), { code: 'VALIDATION' });
  const planned = apply(model, 'workout.plan.select', selectPlan);
  const [plan] = planned.workoutPlans;
  assert.equal(plan.templateId, TEMPLATE_ID);
  assert.equal(plan.templateName, '推拉训练');
  assert.equal(plan.owner, 'A');
  assert.equal(plan.date, PLAN_DATE);
  assert.deepEqual(plan.items.map(item => item.exerciseId), template.exerciseIds);
  assert.equal(new Set(plan.items.map(item => item.id)).size, 3);
  assert.equal(Object.hasOwn(planned, 'workoutEntries'), false, 'a plan does not create workout history');
  assert.equal(planned.activity, undefined);
  const changed = apply(planned, 'workout.template.update', { templateId: TEMPLATE_ID, name: '新模板名', exerciseIds: [OTHER_EXERCISE_ID] }, 'A', 'template-edit', LATER);
  const removed = apply(changed, 'workout.template.delete', { templateId: TEMPLATE_ID }, 'A', 'template-delete', LATER);
  assert.deepEqual(removed.workoutPlans, planned.workoutPlans);
  assert.deepEqual(migrateLegacy(removed), removed);
  const oldClient = apply(removed, 'requirement.create', { content: '旧客户端提交' }, 'B', 'template-old-client', LATER);
  assert.deepEqual(oldClient.workoutTemplates, removed.workoutTemplates);
  assert.deepEqual(oldClient.workoutPlans, removed.workoutPlans);
});

test('training targets are optional, validated per row, and preserved by legacy template edits', () => {
  const model = templateModel();
  const payload = { ...templatePayload, templateId: TEMPLATE_ID };
  const targets = [{ sets: 3, reps: 12, weight: 55 }, null, { sets: 1, reps: 1000 }];
  const saved = apply(model, 'workout.template.update', { ...payload, targets });
  const savedTargets = [{ sets: 3, reps: 12 }, null, { sets: 1, reps: 1000 }];
  assert.deepEqual(saved.workoutTemplates[0].targets, savedTargets);
  assert.equal(model.workoutTemplates[0].targets, undefined);
  assert.equal(targets[0].weight, 55);

  const exerciseIds = [EXERCISE_ID, EXERCISE_ID, OTHER_EXERCISE_ID, EXERCISE_ID];
  const edited = apply(saved, 'workout.template.update', { ...payload, exerciseIds });
  assert.deepEqual(edited.workoutTemplates[0].targets, [savedTargets[0], savedTargets[2], null, null]);
  const removed = apply(edited, 'workout.template.update', { ...payload, exerciseIds: [OTHER_EXERCISE_ID] });
  assert.equal(Object.hasOwn(removed.workoutTemplates[0], 'targets'), false);
  const cleared = apply(saved, 'workout.template.update', { ...payload, targets: [null, null, null] });
  assert.equal(Object.hasOwn(cleared.workoutTemplates[0], 'targets'), false);

  for (const badTargets of [null, [], Array(3), ['3×12', null, null], [{ sets: '3', reps: 12 }, null, null],
    [{ sets: 101, reps: 12 }, null, null], [{ sets: 3, reps: 0 }, null, null], [{ sets: 3, reps: 1.5 }, null, null],
    [{ sets: 3 }, null, null], [{ sets: 3, reps: 1001 }, null, null]]) {
    assert.throws(() => apply(model, 'workout.template.update', { ...payload, targets: badTargets }), { code: 'VALIDATION' });
  }
  assert.throws(() => migrateLegacy({ ...saved, workoutTemplates: [{ ...saved.workoutTemplates[0], targets: [null] }] }), { code: 'VALIDATION' });
});

test('different reps per set survive legacy template edits and uniform targets stay compact', () => {
  const model = templateModel();
  const payload = { ...templatePayload, templateId: TEMPLATE_ID };
  const first = { sets: 3, reps: 12, repsBySet: [12, 10, 8] };
  const second = { sets: 2, reps: 12, repsBySet: [12, 12] };
  const third = { sets: 2, reps: 8, repsBySet: [8, 4] };
  const saved = apply(model, 'workout.template.update', { ...payload, targets: [first, second, third] });
  const uniform = { sets: 2, reps: 12 };
  assert.deepEqual(saved.workoutTemplates[0].targets, [first, uniform, third]);

  const exerciseIds = [EXERCISE_ID, EXERCISE_ID, OTHER_EXERCISE_ID];
  const legacy = apply(saved, 'workout.template.update', {
    ...payload, exerciseIds, targets: [{ sets: 3, reps: 12 }, { sets: 2, reps: 8 }, uniform]
  });
  assert.deepEqual(legacy.workoutTemplates[0].targets, [first, third, uniform]);
  const edited = apply(legacy, 'workout.template.update', {
    ...payload, exerciseIds, targets: [{ sets: 3, reps: 12, repsBySet: [12, 12, 12] }, { sets: 2, reps: 10 }, null]
  });
  assert.deepEqual(edited.workoutTemplates[0].targets, [{ sets: 3, reps: 12 }, { sets: 2, reps: 10 }, null]);

  for (const repsBySet of [null, '12,10,8', [], [12, 10], [10, 12, 8], [12, 0, 8], [12, 1001, 8], [12, 1.5, 8], [12, '10', 8], [12, , 8]]) {
    assert.throws(() => apply(saved, 'workout.template.update', {
      ...payload, targets: [{ ...first, repsBySet }, second, third]
    }), { code: 'VALIDATION' });
  }
});

test('planned targets are copied from templates and stay separate from actual workout sets', () => {
  const library = apply(exerciseModel(), 'exercise.create', { name: '坐姿划船' }, 'B', 'plan-other-exercise');
  const firstTarget = { sets: 2, reps: 12, repsBySet: [12, 10] };
  const created = apply(library, 'workout.template.create', { ...templatePayload, targets: [firstTarget, null, { sets: 100, reps: 1 }] });
  const planned = apply(created, 'workout.plan.select', selectPlan);
  const [item, noTarget] = planned.workoutPlans[0].items;
  assert.deepEqual(item.target, firstTarget);
  assert.equal(Object.hasOwn(noTarget, 'target'), false);
  assert.deepEqual(migrateLegacy(planned), planned);

  const retargeted = apply(planned, 'workout.template.update', { ...templatePayload, templateId: TEMPLATE_ID, targets: [null, null, null] });
  const reselected = apply(retargeted, 'workout.plan.select', selectPlan, 'A', 'reselect-target-template');
  const action = { date: PLAN_DATE, itemId: item.id };
  const moved = apply(reselected, 'workout.plan.move', { ...action, toIndex: 2 });
  const replaced = apply(moved, 'workout.plan.replace', { ...action, exerciseId: OTHER_EXERCISE_ID });
  assert.deepEqual(replaced.workoutPlans[0].items[2].target, firstTarget);
  const completed = apply(replaced, 'workout.create', workoutPayload({ planItemId: item.id, exerciseId: OTHER_EXERCISE_ID }));
  assert.deepEqual(completed.workoutPlans[0].items[2].target, firstTarget);
  assert.deepEqual(completed.workoutEntries[0].sets, MIXED_SETS);
  const invalid = clone(completed);
  invalid.workoutPlans[0].items[2].target.reps = 0;
  assert.throws(() => apply(invalid, 'requirement.create', { content: '保留校验' }), { code: 'VALIDATION' });
});

test('the daily plan can be reordered and a removed action can be replaced without changing its template', () => {
  const original = templateModel();
  const removed = apply(original, 'exercise.delete', { exerciseId: OTHER_EXERCISE_ID }, 'B');
  assert.throws(() => apply(removed, 'workout.template.create', templatePayload, 'A', 'new-removed-template'), { code: 'INVALID_STATE' });
  const planned = apply(removed, 'workout.plan.select', selectPlan);
  const [, retired] = planned.workoutPlans[0].items;
  const action = { date: PLAN_DATE, itemId: retired.id };
  assert.deepEqual(retired.exerciseSnapshot, { name: '坐姿划船', note: '' });
  assert.throws(() => apply(planned, 'workout.create', workoutPayload({ planItemId: retired.id, exerciseId: OTHER_EXERCISE_ID })), { code: 'INVALID_STATE' });
  assert.throws(() => apply(planned, 'workout.plan.move', { ...action, direction: -1 }, 'B'), { code: 'NOT_FOUND' });
  const moved = apply(planned, 'workout.plan.move', { ...action, direction: -1 });
  assert.equal(moved.workoutPlans[0].items[0].id, retired.id);
  const replaced = apply(moved, 'workout.plan.replace', { ...action, exerciseId: EXERCISE_ID });
  assert.deepEqual(replaced.workoutPlans[0].items[0], { id: retired.id, exerciseId: EXERCISE_ID, exerciseSnapshot: { name: '杠铃卧推', note: '平板' } });
  const sameTemplate = apply(replaced, 'workout.plan.select', selectPlan, 'A', 'plan-reselect', LATER);
  assert.deepEqual(sameTemplate.workoutPlans, replaced.workoutPlans);
  assert.deepEqual(sameTemplate.workoutTemplates, original.workoutTemplates);
  assert.throws(() => apply(replaced, 'workout.plan.move', { ...action, direction: '-1' }), { code: 'VALIDATION' });
  assert.throws(() => apply(replaced, 'workout.plan.move', { ...action, direction: -1 }), { code: 'INVALID_STATE' });
});

test('moving a planned action directly to a final index preserves every other action in order', () => {
  const original = apply(templateModel(), 'workout.plan.select', selectPlan);
  const completed = apply(original, 'workout.create', workoutPayload({ planItemId: original.workoutPlans[0].items[0].id }));
  const [first, second, third] = completed.workoutPlans[0].items;
  const action = { date: PLAN_DATE, itemId: first.id };
  const moved = apply(completed, 'workout.plan.move', { ...action, toIndex: 2 }, 'A', 'plan-drag-down', LATER);
  assert.deepEqual(moved.workoutPlans[0].items, [second, third, first]);
  assert.deepEqual(completed.workoutPlans[0].items, [first, second, third]);
  assert.equal(moved.workoutPlans[0].updatedAt, LATER);
  assert.deepEqual(moved.workoutEntries, completed.workoutEntries);
  assert.deepEqual(moved.workoutTemplates, completed.workoutTemplates);
  const movedBack = apply(moved, 'workout.plan.move', { ...action, toIndex: 0 }, 'A', 'plan-drag-up', LATER);
  assert.deepEqual(movedBack.workoutPlans[0].items, [first, second, third]);
  const samePlace = apply(completed, 'workout.plan.move', { ...action, toIndex: 0 }, 'A', 'plan-drag-unchanged', LATER);
  assert.deepEqual(samePlace.workoutPlans, completed.workoutPlans);
  for (const toIndex of [-1, 3, 1.5, '1', null]) {
    assert.throws(() => apply(completed, 'workout.plan.move', { ...action, toIndex }), { code: 'VALIDATION' });
  }
  assert.throws(() => apply(completed, 'workout.plan.move', { ...action, toIndex: 2, direction: 1 }), { code: 'VALIDATION' });
  assert.throws(() => apply(completed, 'workout.plan.move', { ...action, toIndex: 2 }, 'B'), { code: 'NOT_FOUND' });
});

test('training completion links one workout atomically and amendments keep the plan and history aligned', () => {
  const secondTemplate = apply(templateModel(), 'workout.template.create', { name: '划船', exerciseIds: [OTHER_EXERCISE_ID] }, 'A', 'plan-second-template');
  const switchedPlan = { ...selectPlan, templateId: 'workouttemplate:plan-second-template' };
  let planned = apply(secondTemplate, 'workout.plan.select', selectPlan);
  assert.equal(apply(planned, 'workout.plan.select', switchedPlan, 'A', 'plan-switch').workoutPlans[0].templateName, '划船');
  planned = apply(planned, 'workout.day.set', { date: PLAN_DATE, location: '公司健身房' });
  const [item] = planned.workoutPlans[0].items;
  const log = workoutPayload({ planItemId: item.id });
  assert.throws(() => apply(planned, 'workout.create', { ...log, exerciseId: OTHER_EXERCISE_ID }), { code: 'INVALID_STATE' });
  assert.throws(() => apply(planned, 'workout.create', log, 'B'), { code: 'NOT_FOUND' });
  const done = apply(planned, 'workout.create', log);
  const [entry] = done.workoutEntries;
  assert.equal(done.revision, planned.revision + 1);
  assert.equal(done.workoutPlans[0].items[0].entryId, entry.id);
  assert.equal(entry.location, '公司健身房');
  assert.deepEqual(entry.sets, MIXED_SETS);
  assert.throws(() => apply(done, 'workout.create', log, 'A', 'plan-duplicate-log'), { code: 'INVALID_STATE' });
  assert.throws(() => apply(done, 'workout.plan.replace', { date: PLAN_DATE, itemId: item.id, exerciseId: OTHER_EXERCISE_ID }), { code: 'INVALID_STATE' });
  assert.throws(() => apply(done, 'workout.plan.select', switchedPlan), { code: 'INVALID_STATE' });
  const ordered = apply(done, 'workout.plan.move', { date: PLAN_DATE, itemId: item.id, direction: 1 });
  assert.equal(ordered.workoutPlans[0].items[1].entryId, entry.id);
  const updated = apply(done, 'workout.update', workoutPayload({ entryId: entry.id, sets: [{ weight: 20, reps: 7 }] }));
  assert.deepEqual(updated.workoutPlans, done.workoutPlans);
  assert.equal(updated.workoutEntries[0].sets[0].reps, 7);
  for (const change of [{ date: '2026-11-09' }, { exerciseId: OTHER_EXERCISE_ID }]) {
    const changed = apply(done, 'workout.update', workoutPayload({ entryId: entry.id, ...change }));
    assert.equal(changed.workoutPlans[0].items[0].entryId, undefined);
    assert.equal(changed.workoutEntries[0].id, entry.id);
  }
  const reopened = apply(done, 'workout.delete', { entryId: entry.id });
  assert.equal(reopened.workoutPlans[0].items[0].entryId, undefined);
  assert.equal(reopened.workoutEntries[0].deletedAt, NOW);
  const redone = apply(reopened, 'workout.create', log, 'A', 'plan-reopened-log');
  assert.equal(redone.workoutPlans[0].items[0].entryId, 'workout:plan-reopened-log');
  assert.throws(() => migrateLegacy({ ...done, workoutEntries: [] }), { code: 'VALIDATION' });
});

test('plan service guards duplicate saves and filters both private collections on every response path', async () => {
  const f = fixture();
  const send = (actor, id, type, payload) => f.service(request(id, type, payload, f.record.model.revision), PRINCIPALS[actor]);
  for (const actor of ['A', 'B']) {
    const created = await send(actor, `plan-template-${actor}`, 'workout.template.create', { name: `私人训练 ${actor}`, exerciseIds: [EXERCISE_ID] });
    assert.equal(created.ok, true, JSON.stringify(created));
    const templateId = created.data.model.workoutTemplates[0].id;
    const selected = await send(actor, `plan-selected-${actor}`, 'workout.plan.select', { date: PLAN_DATE, templateId });
    assert.equal(selected.ok, true, JSON.stringify(selected));
    assert.deepEqual(selected.data.model.workoutTemplates.map(item => item.owner), [actor]);
    assert.deepEqual(selected.data.model.workoutPlans.map(item => item.owner), [actor]);
  }
  const planItemId = f.record.model.workoutPlans.find(item => item.owner === 'A').items[0].id;
  const workout = workoutPayload({ planItemId });
  const revision = f.record.model.revision;
  const firstRequest = request('plan-first-save', 'workout.create', workout, revision);
  const duplicateRequest = request('plan-second-save', 'workout.create', workout, revision);
  const [first, second] = await Promise.all([f.service(firstRequest, PRINCIPALS.A), f.service(duplicateRequest, PRINCIPALS.A)]);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(second.error.code, 'CONFLICT');
  assert.equal((await send('A', 'plan-second-save', 'workout.create', workout)).error.code, 'INVALID_STATE');
  assert.equal(f.record.model.workoutEntries.length, 1);
  assert.equal(f.record.model.workoutPlans.length, 2);
  assert.deepEqual(await f.service(firstRequest, PRINCIPALS.A), first);
  const binding = await f.service({ action: 'createBinding' }, PRINCIPALS.B);
  const wechat = { kind: 'wechat', appId: APP_ID, openId: 'plan-private-wechat' };
  const claim = await f.service({ action: 'claimBinding', code: binding.data.code }, wechat);
  assert.equal(claim.ok, true, JSON.stringify(claim));
  const bootstrap = await f.service({ action: 'bootstrap' }, PRINCIPALS.B);
  for (const { data: { model } } of [claim, bootstrap]) {
    assert.deepEqual(model.workoutTemplates.map(item => item.owner), ['B']);
    assert.deepEqual(model.workoutPlans.map(item => item.owner), ['B']);
    assert.deepEqual(model.workoutEntries, []);
  }
});
