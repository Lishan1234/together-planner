'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEmptyModel, applyCommand, migrateLegacy } = require('../packages/domain/index.cjs');
const { createPlannerService } = require('../cloudfunctions/planner/service.cjs');

const NOW = '2026-11-25T16:05:00.000Z';
const TODAY = '2026-11-26';
const EVENING = { date: TODAY, start: '23:30', end: '24:00' };
let sequence = 0;
const run = (model, actor, type, payload, now = NOW) => applyCommand(model, actor, {
  id: `break-test-${++sequence}`, type, payload
}, { now });

test('rest periods are optional, owned by the current member and independent by day', () => {
  const empty = createEmptyModel();
  assert.equal(empty.todoBreaks, undefined);
  assert.deepEqual(migrateLegacy(empty, { now: NOW }), empty);
  const model = applyCommand(empty, 'A', {
    id: 'break-test-trusted', type: 'todo.break.add',
    payload: { ...EVENING, owner: 'B', id: 'forged', createdAt: '1900-01-01' }
  }, { now: NOW });
  assert.deepEqual(model.todoBreaks, [{ id: 'todo-break:break-test-trusted', owner: 'A', ...EVENING, createdAt: NOW }]);
  assert.equal(empty.todoBreaks, undefined);

  const overlapping = run(model, 'A', 'todo.break.add', { ...EVENING, start: '23:45' });
  const previousDay = run(overlapping, 'A', 'todo.break.add', { date: '2026-11-25', start: '12:00', end: '13:00' });
  assert.equal(previousDay.todoBreaks.length, 3);
  assert.deepEqual(previousDay.todoBreaks.slice(0, 1), model.todoBreaks);
  assert.equal(previousDay.activity, undefined);
  assert.deepEqual(migrateLegacy(previousDay, { now: NOW }), previousDay);
});

test('rest periods validate the Beijing date and a positive same-day time range', () => {
  const empty = createEmptyModel();
  for (const invalid of [
    { ...EVENING, date: '2026-11-27' },
    { ...EVENING, date: '2026-02-30' },
    { ...EVENING, start: '24:00' },
    { ...EVENING, start: '23:60' },
    { ...EVENING, end: '24:01' },
    { ...EVENING, end: '23:30' },
    { ...EVENING, end: '00:00' },
    { ...EVENING, end: null },
  ]) {
    assert.throws(() => run(empty, 'A', 'todo.break.add', invalid), { code: 'VALIDATION' });
    assert.equal(empty.todoBreaks, undefined);
  }
});

test('removing rest changes only the targeted period and malformed storage blocks other writes', () => {
  const own = run(createEmptyModel(), 'A', 'todo.break.add', EVENING);
  const both = run(own, 'B', 'todo.break.add', EVENING);
  const [a, b] = both.todoBreaks;
  assert.throws(() => run(both, 'A', 'todo.break.delete', { breakId: b.id }), { code: 'FORBIDDEN' });
  assert.throws(() => run(both, 'A', 'todo.break.delete', { breakId: 'missing-break' }), { code: 'NOT_FOUND' });
  assert.deepEqual(run(both, 'A', 'todo.break.delete', { breakId: a.id }).todoBreaks, [b]);
  assert.deepEqual(both.todoBreaks, [a, b]);

  for (const todoBreaks of [null, {}, [null], [a, a], [{ ...a, owner: 'C' }], [{ ...a, createdAt: 'bad' }], [{ ...a, end: a.start }]]) {
    assert.throws(() => run({ ...both, todoBreaks }, 'A', 'todo.create', { title: '普通待办' }), { code: 'VALIDATION' });
  }
});

test('saving a day merges overlapping and adjacent periods, keeps unchanged IDs, and affects only one member and day', () => {
  let model = createEmptyModel();
  for (const [start, end] of [['00:00', '00:20'], ['00:05', '07:00'], ['01:15', '04:00'], ['06:55', '10:00'], ['22:55', '24:00']]) {
    model = run(model, 'A', 'todo.break.add', { date: TODAY, start, end });
  }
  model = run(model, 'A', 'todo.break.add', { date: '2026-11-25', start: '12:30', end: '14:00' });
  model = run(model, 'B', 'todo.break.add', EVENING);
  const [first, second, third, fourth, unchanged, previousDay, partner] = model.todoBreaks;
  const draft = {
    date: TODAY,
    expectedIds: [unchanged, fourth, second, third, first].map(entry => entry.id),
    ranges: [unchanged, third, first, fourth, second, { start: '10:00', end: '10:15' }],
  };
  const later = '2026-11-25T16:45:00.000Z';
  const saved = applyCommand(model, 'A', { id: 'break-test-batch', type: 'todo.break.setDay', payload: draft }, { now: later });
  const merged = { id: 'todo-break:break-test-batch:0', owner: 'A', date: TODAY, start: '00:00', end: '10:15', createdAt: later };
  assert.deepEqual(saved.todoBreaks, [previousDay, partner, merged, unchanged]);
  assert.deepEqual(model.todoBreaks, [first, second, third, fourth, unchanged, previousDay, partner]);

  const currentIds = [unchanged.id, merged.id];
  const noChange = run(saved, 'A', 'todo.break.setDay', { date: TODAY, ranges: [unchanged, merged], expectedIds: currentIds });
  assert.deepEqual(noChange.todoBreaks, saved.todoBreaks);
  assert.equal(noChange.revision, saved.revision + 1);
  const cleared = run(saved, 'A', 'todo.break.setDay', { date: TODAY, ranges: [], expectedIds: currentIds });
  assert.deepEqual(cleared.todoBreaks, [previousDay, partner]);
  const empty = run(createEmptyModel(), 'A', 'todo.break.setDay', { date: TODAY, ranges: [], expectedIds: [] });
  assert.equal(empty.todoBreaks, undefined);
});

test('a batch requires the exact original IDs for the selected day and validates all ranges before saving', () => {
  const own = run(createEmptyModel(), 'A', 'todo.break.add', EVENING);
  const model = run(own, 'B', 'todo.break.add', EVENING);
  const [entry, partner] = model.todoBreaks;
  const payload = { date: TODAY, ranges: [{ start: '12:00', end: '12:30' }], expectedIds: [entry.id] };
  for (const change of [
    { date: '2026-11-27' }, { ranges: null }, { ranges: [null] }, { ranges: [EVENING, { start: '14:30', end: '14:00' }] },
    { ranges: [{ start: '24:00', end: '24:00' }] }, { expectedIds: null }, { expectedIds: [entry.id, entry.id] },
    { expectedIds: ['invalid record $id'] },
  ]) assert.throws(() => run(model, 'A', 'todo.break.setDay', { ...payload, ...change }), { code: 'VALIDATION' });
  for (const expectedIds of [[], [partner.id], [entry.id, partner.id]]) {
    assert.throws(() => run(model, 'A', 'todo.break.setDay', { ...payload, expectedIds }), { code: 'BREAKS_CHANGED' });
  }
  assert.deepEqual(model.todoBreaks, [entry, partner]);
});

test('clocking out stores trusted member state and clocking in adds one rest range per day', () => {
  const firstDay = { date: '2026-11-25', start: '23:52', end: '24:00' };
  const fullDay = { date: TODAY, start: '00:00', end: '24:00' };
  const lastDay = { date: '2026-11-27', start: '00:00', end: '00:02' };
  const start = '2026-11-25T15:52:47.419Z', end = '2026-11-26T16:02:59.999Z';
  let model = run(createEmptyModel(), 'A', 'todo.break.add', { date: TODAY, start: '12:00', end: '13:00' });
  model = run(model, 'B', 'todo.break.add', EVENING);
  const out = run(model, 'A', 'todo.break.clockOut', {}, start);
  assert.deepEqual(out.todoOffDuty, { A: start });
  assert.deepEqual(out.todoBreaks, model.todoBreaks);
  assert.equal(model.todoOffDuty, undefined);
  const repeatedOut = run(out, 'A', 'todo.break.clockOut', {});
  assert.deepEqual(repeatedOut, { ...out, revision: out.revision + 1 });
  const bothOut = run(repeatedOut, 'B', 'todo.break.clockOut', {});
  assert.deepEqual(bothOut.todoOffDuty, { A: start, B: NOW });
  assert.deepEqual(migrateLegacy(bothOut, { now: NOW }), bothOut);
  const back = applyCommand(bothOut, 'A', { id: 'break-test-clock-in-dates', type: 'todo.break.clockIn', payload: {} }, { now: end });
  assert.deepEqual(back.todoOffDuty, { B: NOW });
  assert.deepEqual(back.todoBreaks, [...model.todoBreaks, ...[firstDay, fullDay, lastDay].map(range => ({
    id: `todo-break:break-test-clock-in-dates:${range.date}`, owner: 'A', createdAt: end, ...range
  }))]);
  assert.deepEqual(bothOut.todoBreaks, model.todoBreaks);
  assert.equal(back.activity, undefined);
  const repeatedIn = run(back, 'A', 'todo.break.clockIn', {}, end);
  assert.deepEqual(repeatedIn, { ...back, revision: back.revision + 1 });
});

test('clocked rest skips empty minute ranges and preserves an open record on invalid inputs', () => {
  const empty = createEmptyModel(), start = '2026-11-25T16:00:15.000Z';
  assert.deepEqual(run(empty, 'A', 'todo.break.clockIn', {}), { ...empty, revision: 1 });
  assert.throws(() => run(empty, 'A', 'todo.break.clockOut', { owner: 'B', startedAt: start }), { code: 'VALIDATION' });
  const out = run(empty, 'A', 'todo.break.clockOut', {}, start);
  assert.throws(() => run(out, 'A', 'todo.break.clockIn', { endAt: NOW }), { code: 'VALIDATION' });
  assert.throws(() => run(out, 'A', 'todo.break.clockIn', {}, '2026-11-25T16:00:14.999Z'), { code: 'VALIDATION' });
  assert.deepEqual(out.todoOffDuty, { A: start });
  const short = run(out, 'A', 'todo.break.clockIn', {}, '2026-11-25T16:00:59.999Z');
  assert.equal(short.todoBreaks, undefined);
  assert.equal(short.todoOffDuty, undefined);
  const almostMidnight = run(empty, 'A', 'todo.break.clockOut', {}, '2026-11-25T15:59:58.000Z');
  const afterMidnight = run(almostMidnight, 'A', 'todo.break.clockIn', {}, '2026-11-25T16:00:04.000Z');
  assert.deepEqual(afterMidnight.todoBreaks.map(({ date, start, end }) => ({ date, start, end })), [
    { date: '2026-11-25', start: '23:59', end: '24:00' }
  ]);
  for (const todoOffDuty of [null, [], { C: start }, { A: null }, { A: { start } }, { A: '2026-11-25T16:00:15Z' }]) {
    assert.throws(() => run({ ...empty, todoOffDuty }, 'A', 'todo.break.clockOut', {}), { code: 'VALIDATION' });
  }
});

test('clocking in during a saved rest trims only the caller’s covering ranges at the Beijing minute', () => {
  const now = '2026-11-26T04:40:35.000Z';
  const ranges = [
    ['A', TODAY, '11:45', '13:15'],
    ['A', TODAY, '12:20', '13:00'],
    ['A', TODAY, '12:40', '14:00'],
    ['A', TODAY, '12:15', '12:40'],
    ['A', TODAY, '14:00', '15:00'],
    ['A', '2026-11-25', '12:00', '13:00'],
    ['B', TODAY, '12:00', '14:00'],
  ];
  const model = ranges.reduce((current, [actor, date, start, end]) =>
    run(current, actor, 'todo.break.add', { date, start, end }), createEmptyModel());
  const previous = structuredClone(model);
  const [first, second, , ...unchanged] = model.todoBreaks;
  const clockOut = run(model, 'A', 'todo.break.clockOut', {}, now);
  assert.deepEqual(clockOut, { ...model, revision: model.revision + 1 }, 'a saved active break already makes the member off duty');
  const back = applyCommand(clockOut, 'A', { id: 'break-manual-clock-in', type: 'todo.break.clockIn', payload: {} }, { now });
  assert.deepEqual(back.todoBreaks, [
    { ...first, id: 'todo-break:break-manual-clock-in:trim:0', end: '12:40' },
    { ...second, id: 'todo-break:break-manual-clock-in:trim:1', end: '12:40' },
    ...unchanged,
  ]);
  assert.equal(back.todoOffDuty, undefined);
  assert.equal(back.activity, undefined);
  assert.deepEqual(model, previous);
  const repeated = run(back, 'A', 'todo.break.clockIn', {}, now);
  assert.deepEqual(repeated, { ...back, revision: back.revision + 1 }, 'the end minute is outside the saved ranges');
  const outAgain = run(back, 'A', 'todo.break.clockOut', {}, now);
  assert.deepEqual(outAgain.todoOffDuty, { A: now }, 'the partner’s break does not set the caller off duty');
});

test('clocking in ends overlapping saved and explicit rest and invalidates an earlier day editor draft', () => {
  const timeOut = '2026-11-26T04:00:45.000Z', timeIn = '2026-11-26T04:35:15.000Z';
  let model = run(createEmptyModel(), 'A', 'todo.break.clockOut', {}, timeOut);
  model = run(model, 'B', 'todo.break.clockOut', {}, timeOut);
  model = run(model, 'A', 'todo.break.add', { date: TODAY, start: '11:30', end: '13:00' }, timeOut);
  const [previous] = model.todoBreaks;
  const draft = { date: TODAY, expectedIds: [previous.id], ranges: [{ start: '11:30', end: '13:00' }] };
  const back = applyCommand(model, 'A', { id: 'break-manual-and-explicit', type: 'todo.break.clockIn', payload: {} }, { now: timeIn });
  assert.deepEqual(back.todoOffDuty, { B: timeOut });
  assert.deepEqual(back.todoBreaks, [
    { ...previous, id: 'todo-break:break-manual-and-explicit:trim:0', end: '12:35' },
    { id: `todo-break:break-manual-and-explicit:${TODAY}`, owner: 'A', date: TODAY, start: '12:00', end: '12:35', createdAt: timeIn },
  ]);
  assert.throws(() => run(back, 'A', 'todo.break.setDay', draft, timeIn), { code: 'BREAKS_CHANGED' });

  const manualOnly = run(createEmptyModel(), 'A', 'todo.break.add', previous, timeOut);
  draft.expectedIds = [manualOnly.todoBreaks[0].id];
  const shortened = run(manualOnly, 'A', 'todo.break.clockIn', {}, timeIn);
  assert.equal(shortened.todoBreaks.length, 1);
  assert.throws(() => run(shortened, 'A', 'todo.break.setDay', draft, timeIn), { code: 'BREAKS_CHANGED' }, 'even a same-size change rejects an old draft');
  const saved = run(shortened, 'A', 'todo.break.setDay', {
    ...draft, expectedIds: [shortened.todoBreaks[0].id], ranges: [{ start: '11:30', end: '12:35' }]
  }, timeIn);
  assert.deepEqual(saved.todoBreaks, shortened.todoBreaks);
});

test('cloud rest changes are private, retryable, and preserved by unrelated older clients', async () => {
  const appId = 'wx0123456789abcdef';
  const A = { kind: 'web', uid: 'break-actor-a' }, B = { kind: 'web', uid: 'break-actor-b' };
  let record = { schemaVersion: 1, wechatAppId: appId, model: createEmptyModel(), members: {
    A: { cloudbaseUid: A.uid }, B: { cloudbaseUid: B.uid }
  }, bindings: { A: null, B: null }, requests: [] };
  let writes = 0, pending = Promise.resolve(), now = NOW;
  const service = createPlannerService({ applyCommand, wechatAppId: appId, clock: () => now,
    store: { transact(callback) {
      const result = pending.then(async () => {
        const receipt = await callback(structuredClone(record));
        if (receipt.next) { record = receipt.next; writes += 1; }
        return structuredClone(receipt.result);
      });
      pending = result.catch(() => {});
      return result;
    } }
  });
  const request = (id, type, payload, expectedRevision = record.model.revision) => ({
    action: 'command', expectedRevision, command: { id, type, payload }
  });
  const aSave = request('break-test-cloud-a', 'todo.break.add', EVENING);
  const bSave = request('break-test-cloud-b', 'todo.break.add', EVENING);
  const [saved, conflicted] = await Promise.all([service(aSave, A), service(bSave, B)]);
  assert.equal(saved.ok, true);
  assert.equal(conflicted.error.code, 'CONFLICT');
  assert.deepEqual(await service(aSave, A), saved);
  assert.equal(writes, 1);

  const aBreak = saved.data.model.todoBreaks[0];
  const bBootstrap = await service({ action: 'bootstrap' }, B);
  assert.deepEqual(bBootstrap.data.model.todoBreaks, []);
  assert.equal((await service(request('break-test-cloud-forbidden', 'todo.break.delete', { breakId: aBreak.id }), B)).error.code, 'FORBIDDEN');

  const bSaved = await service({ ...bSave, expectedRevision: record.model.revision }, B);
  assert.equal(bSaved.ok, true);
  const bBreak = bSaved.data.model.todoBreaks[0];
  assert.equal(bBreak.owner, 'B');
  const ordinary = await service(request('break-test-cloud-ordinary', 'todo.create', { title: '旧客户端新建待办' }), A);
  assert.deepEqual(ordinary.data.model.todoBreaks, [aBreak]);
  assert.deepEqual(record.model.todoBreaks, [aBreak, bBreak]);

  const aDelete = request('break-test-cloud-delete', 'todo.break.delete', { breakId: aBreak.id });
  const deleted = await service(aDelete, A);
  assert.equal(deleted.ok, true);
  assert.deepEqual(deleted.data.model.todoBreaks, []);
  assert.deepEqual(await service(aDelete, A), deleted);
  assert.deepEqual(record.model.todoBreaks, [bBreak]);
  assert.equal(writes, 4);

  const first = await service(request('break-test-cloud-first-segment', 'todo.break.add', { date: TODAY, start: '12:00', end: '12:30' }), A);
  const second = await service(request('break-test-cloud-second-segment', 'todo.break.add', { date: TODAY, start: '12:20', end: '13:00' }), A);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  const expectedIds = second.data.model.todoBreaks.map(item => item.id);
  const payload = { date: TODAY, ranges: [{ start: '12:00', end: '13:00' }], expectedIds };
  const batch = request('break-test-cloud-batch', 'todo.break.setDay', payload);
  const competing = request('break-test-cloud-competing-batch', 'todo.break.setDay', { ...payload, ranges: [] });
  const [batchSaved, batchConflict] = await Promise.all([service(batch, A), service(competing, A)]);
  assert.equal(batchSaved.ok, true);
  assert.equal(batchConflict.error.code, 'CONFLICT');
  assert.deepEqual(await service(batch, A), batchSaved);
  assert.equal(writes, 7);
  assert.deepEqual(batchSaved.data.model.todoBreaks.map(({ start, end }) => [start, end]), [['12:00', '13:00']]);
  assert.deepEqual(record.model.todoBreaks, [bBreak, ...batchSaved.data.model.todoBreaks]);

  const refreshedRevision = request('break-test-cloud-refreshed-batch', 'todo.break.setDay', { ...payload, ranges: [] });
  assert.equal((await service(refreshedRevision, A)).error.code, 'BREAKS_CHANGED');
  assert.equal(writes, 7);
  const partnerAfterBatch = await service({ action: 'bootstrap' }, B);
  assert.deepEqual(partnerAfterBatch.data.model.todoBreaks, [bBreak]);

  const clockOut = request('break-test-cloud-clock-out', 'todo.break.clockOut', {});
  const out = await service(clockOut, A);
  assert.equal(out.ok, true);
  assert.deepEqual(out.data.model.todoOffDuty, { A: NOW });
  assert.deepEqual(await service(clockOut, A), out);
  assert.equal(writes, 8);
  const oldClient = await service(request('break-test-clock-old-client', 'todo.create', { title: '旧客户端不知道下工状态' }), B);
  assert.equal(oldClient.ok, true);
  assert.equal(oldClient.data.model.todoOffDuty, undefined);
  assert.deepEqual(record.model.todoOffDuty, { A: NOW });
  const partnerTime = '2026-11-25T16:10:44.000Z';
  now = partnerTime;
  const partnerOut = await service(request('break-test-clock-partner-out', 'todo.break.clockOut', {}), B);
  assert.deepEqual(partnerOut.data.model.todoOffDuty, { B: partnerTime });
  const ownReload = await service({ action: 'bootstrap' }, A);
  assert.deepEqual(ownReload.data.model.todoOffDuty, { A: NOW });
  now = '2026-11-25T16:46:46.000Z';
  const clockIn = request('break-test-cloud-clock-in', 'todo.break.clockIn', {});
  const competingIn = request('break-test-cloud-competing-clock-in', 'todo.break.clockIn', {});
  const [back, clockConflict] = await Promise.all([service(clockIn, A), service(competingIn, A)]);
  assert.equal(back.ok, true);
  assert.equal(back.data.model.todoOffDuty, undefined);
  assert.equal(clockConflict.error.code, 'CONFLICT');
  assert.deepEqual(await service(clockIn, A), back);
  assert.deepEqual(record.model.todoOffDuty, { B: partnerTime });
  assert.deepEqual(back.data.model.todoBreaks.at(-1), {
    id: `todo-break:break-test-cloud-clock-in:${TODAY}`, owner: 'A', date: TODAY, start: '00:05', end: '00:46', createdAt: now
  });
  assert.deepEqual((await service({ action: 'bootstrap' }, B)).data.model.todoBreaks, [bBreak]);
  assert.equal(writes, 11);
});
