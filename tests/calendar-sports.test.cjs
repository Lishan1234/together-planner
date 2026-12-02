'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createEmptyModel, applyCommand, migrateLegacy } = require('../packages/domain/index.cjs');
const { createPlannerService } = require('../cloudfunctions/planner/service.cjs');

const day = '2026-11-30';
const clock = '2026-11-30T04:00:00.000Z';
const tomorrow = '2026-12-01';
let sequence = 0;

function apply(model, type, payload, actor = 'A', now = clock) {
  return applyCommand(model, actor, { id: `calendar-sport-${++sequence}`, type, payload }, { now });
}

function personal(model, data = {}, actor = 'A') {
  return apply(model, 'personal.create', { title: '公园跑步', date: day, start: '08:00', end: '09:00', ...data }, actor);
}

function mark(model, sourceId, kind, actor = 'A', sourceType = 'personal') {
  return apply(model, 'calendarSport.mark', { sourceType, sourceId, kind }, actor);
}

function confirm(model, round) {
  return apply(model, 'time.confirm', { roundId: round.id, proposalId: round.proposal.id }, 'B');
}

test('personal creation can atomically attach a sport mark or save completed metrics', () => {
  const initial = createEmptyModel();
  assert.throws(() => personal(initial, { sport: null }), { code: 'VALIDATION' });
  assert.throws(() => personal(initial, { sport: { kind: 'run', record: { durationMinutes: 40 } } }), { code: 'VALIDATION' });
  assert.throws(() => personal(initial, { date: tomorrow, sport: { kind: 'strength', record: {} } }), { code: 'VALIDATION' });
  assert.equal(initial.personal.length, 0);
  assert.equal(initial.calendarSports, undefined);

  const pending = personal(initial, { date: tomorrow, sport: { kind: 'strength' } });
  assert.equal(pending.calendarSports[0].sourceId, pending.personal[0].id);
  assert.equal(pending.calendarSports[0].recordedAt, null);
  const saved = personal(pending, { title: '早间跑步', sport: {
    kind: 'run', record: { durationMinutes: 24, distanceKm: 4, note: '轻松跑' }, sourceType: 'shared', sourceId: 'not-trusted', owner: 'B',
  } });
  const appointment = saved.personal[1], linked = saved.calendarSports[1];
  assert.equal(saved.revision, pending.revision + 1);
  assert.deepEqual(linked, { id: linked.id, sourceType: 'personal', sourceId: appointment.id, date: day,
    title: '早间跑步', owner: 'A', kind: 'run', durationMinutes: 24, distanceKm: 4, paceSecondsPerKm: 360,
    note: '轻松跑', createdAt: clock, updatedAt: clock, recordedAt: clock });
  assert.equal(saved.activity.at(-1).kind, 'personal.create');
  assert.equal(saved.activity.at(-1).sport, undefined);
  assert.equal(personal(initial).calendarSports, undefined);
});

test('shared creation can privately pre-mark the proposed round and cannot save metrics until confirmed', () => {
  const initial = apply(createEmptyModel(), 'wish.create', { title: '愿望原名称', duration: 1 });
  const payload = { wishId: initial.wishes[0].id, title: '球场练习', date: day, start: '08:00', end: '09:00' };
  assert.throws(() => apply(initial, 'schedule.offer', { ...payload, sport: { kind: 'badminton', record: { durationMinutes: 45 } } }),
    { code: 'INVALID_STATE' });
  assert.throws(() => apply(initial, 'schedule.offer', { ...payload, sport: { kind: 'cycle' } }), { code: 'VALIDATION' });
  assert.deepEqual(initial.rounds, []);
  assert.equal(initial.calendarSports, undefined);

  let model = apply(initial, 'schedule.offer', { ...payload, sport: { kind: 'badminton', owner: 'B' } });
  const [round] = model.rounds;
  const [pending] = model.calendarSports;
  assert.equal(model.revision, initial.revision + 1);
  assert.equal(round.confirmed, null);
  assert.deepEqual(pending, { id: pending.id, owner: 'A', sourceType: 'shared', sourceId: round.id, kind: 'badminton',
    date: day, title: '球场练习', createdAt: clock, updatedAt: clock, recordedAt: null });
  assert.equal(model.activity.at(-1).sport, undefined);
  assert.throws(() => mark(model, round.id, 'strength', 'B', 'shared'), { code: 'INVALID_STATE' });
  assert.throws(() => apply(model, 'calendarSport.save', { id: pending.id, durationMinutes: 45 }), { code: 'INVALID_STATE' });
  model = confirm(model, round);
  model = apply(model, 'calendarSport.save', { id: pending.id, durationMinutes: 45 });
  const [recorded] = model.calendarSports;
  assert.equal(recorded.recordedAt, clock);

  model = apply(model, 'round.cancel', { roundId: round.id });
  const reused = apply(model, 'schedule.offer', { ...payload, title: '再次预约', sport: { kind: 'badminton' } });
  assert.equal(reused.rounds[0].id, round.id);
  assert.deepEqual(reused.calendarSports, [recorded]);
  assert.equal(apply(initial, 'schedule.offer', payload).calendarSports, undefined);
});

test('personal sport marks use their trusted source, allow future dates and keep one pending tag per source', () => {
  const initial = createEmptyModel();
  const calendar = personal(initial, { date: tomorrow });
  const sourceId = calendar.personal[0].id;
  assert.equal(initial.calendarSports, undefined);
  assert.throws(() => mark(calendar, sourceId, 'run', 'B'), { code: 'FORBIDDEN' });
  assert.throws(() => mark(calendar, sourceId, ['run']), { code: 'VALIDATION' });
  assert.throws(() => mark(calendar, sourceId, 'cycle'), { code: 'VALIDATION' });

  const marked = apply(calendar, 'calendarSport.mark', { sourceType: 'personal', sourceId, kind: 'run', owner: 'B', title: '伪造标题', date: day });
  const [record] = marked.calendarSports;
  assert.deepEqual(record, { id: record.id, owner: 'A', sourceType: 'personal', sourceId, kind: 'run', date: tomorrow,
    title: '公园跑步', createdAt: clock, updatedAt: clock, recordedAt: null });
  const changed = mark(marked, sourceId, 'swim');
  assert.deepEqual(changed.calendarSports, [{ ...record, kind: 'swim' }]);
  assert.equal(marked.activity.length, calendar.activity.length);
  assert.throws(() => apply(changed, 'calendarSport.save', { id: record.id, durationMinutes: 30, distanceKm: 1 }), { code: 'VALIDATION' });
  assert.throws(() => apply(changed, 'calendarSport.save', { id: record.id, durationMinutes: 30, distanceKm: 1 }, 'B'), { code: 'FORBIDDEN' });
  assert.throws(() => apply(changed, 'calendarSport.remove', { id: record.id }, 'B'), { code: 'FORBIDDEN' });
});

test('mark can record immediately in one revision, using trusted source and the same metric validation', () => {
  const calendar = personal(personal(createEmptyModel()), { date: tomorrow });
  const [todaySource, futureSource] = calendar.personal;
  const request = { sourceType: 'personal', sourceId: todaySource.id, kind: 'run' };
  for (const record of [null, [], 'bad', { durationMinutes: 30 }, { durationMinutes: 30, distanceKm: 5, heartRateBpm: 301 }]) {
    assert.throws(() => apply(calendar, 'calendarSport.mark', { ...request, record }), { code: 'VALIDATION' });
  }
  const futureStrength = { sourceType: 'personal', sourceId: futureSource.id, kind: 'strength', record: {} };
  assert.throws(() => apply(calendar, 'calendarSport.mark', futureStrength), { code: 'VALIDATION' });
  assert.equal(calendar.calendarSports, undefined);

  const logged = apply(calendar, 'calendarSport.mark', { ...request, record: {
    durationMinutes: 31.5, distanceKm: 6, heartRateBpm: 148, note: ' 慢跑 ', owner: 'B', date: tomorrow, title: '伪造标题',
  } });
  assert.equal(logged.revision, calendar.revision + 1);
  assert.deepEqual(logged.calendarSports, [{ id: logged.calendarSports[0].id, ...request, owner: 'A', date: day,
    title: todaySource.title, durationMinutes: 31.5, distanceKm: 6, paceSecondsPerKm: 315, heartRateBpm: 148,
    note: '慢跑', createdAt: clock, updatedAt: clock, recordedAt: clock }]);
  const firstMinute = '2026-11-30T16:00:00.000Z';
  const strength = apply(logged, 'calendarSport.mark', futureStrength, 'A', firstMinute).calendarSports[1];
  assert.equal(strength.recordedAt, firstMinute);
  assert.equal(strength.durationMinutes, undefined);
});

test('recording a pending source reuses its ID and rejects future overwrites', () => {
  let model = personal(createEmptyModel(), { date: tomorrow });
  const sourceId = model.personal[0].id;
  model = mark(model, sourceId, 'run');
  const [pending] = model.calendarSports;
  model = apply(model, 'personal.update', { id: sourceId, date: day, start: '10:00', end: '11:00', title: '改期游泳' });
  const request = { sourceType: 'personal', sourceId, kind: 'swim', record: { durationMinutes: 30, distanceKm: 0.725 } };
  assert.throws(() => apply(model, 'calendarSport.mark', { ...request, record: { ...request.record, distanceKm: 0.7255 } }), { code: 'VALIDATION' });
  assert.deepEqual(model.calendarSports, [pending]);
  const later = '2026-11-30T05:00:00.000Z';
  const saved = apply(model, 'calendarSport.mark', request, 'A', later);
  assert.deepEqual(saved.calendarSports, [{ ...pending, date: day, title: '改期游泳', kind: 'swim',
    recordedAt: later, updatedAt: later, durationMinutes: 30, distanceKm: 0.725 }]);
  assert.throws(() => apply(saved, 'calendarSport.mark', request, 'A', later), { code: 'INVALID_STATE' });
  assert.deepEqual(mark(saved, sourceId, 'swim', 'A').calendarSports, saved.calendarSports);
});

test('first save takes the current Shanghai date and title and later revisions keep the recorded snapshot', () => {
  let model = personal(createEmptyModel(), { date: tomorrow });
  const sourceId = model.personal[0].id;
  model = mark(model, sourceId, 'run');
  const [pending] = model.calendarSports;
  model = apply(model, 'personal.update', { id: sourceId, date: day, start: '10:00', end: '11:00', title: '新的公园跑步' });
  assert.equal(model.calendarSports[0].date, tomorrow, 'pending storage can keep the previous snapshot for reference');
  model = apply(model, 'calendarSport.save', { id: pending.id, durationMinutes: 31.5, distanceKm: 6, heartRateBpm: 148, note: ' 稳定慢跑 ' });
  const [logged] = model.calendarSports;
  assert.deepEqual(logged, { ...pending, date: day, title: '新的公园跑步', recordedAt: clock, durationMinutes: 31.5,
    distanceKm: 6, paceSecondsPerKm: 315, heartRateBpm: 148, note: '稳定慢跑' });
  assert.deepEqual(mark(model, sourceId, 'run').calendarSports, model.calendarSports);
  assert.throws(() => mark(model, sourceId, 'strength'), { code: 'INVALID_STATE' });

  model = apply(model, 'personal.update', { id: sourceId, date: tomorrow, start: '08:00', end: '09:00', title: '再次改期' });
  model = apply(model, 'personal.delete', { id: sourceId });
  const editedAt = '2026-12-01T02:00:00.000Z';
  model = apply(model, 'calendarSport.save', { id: pending.id, paceSecondsPerKm: 316, heartRateBpm: null, note: null, date: tomorrow }, 'A', editedAt);
  const [edited] = model.calendarSports;
  assert.equal(edited.date, day);
  assert.equal(edited.title, logged.title);
  assert.equal(edited.recordedAt, clock);
  assert.equal(edited.updatedAt, editedAt);
  assert.equal(edited.paceSecondsPerKm, 316);
  assert.equal(edited.heartRateBpm, undefined);
  assert.equal(edited.note, undefined);
  model = apply(model, 'calendarSport.save', { id: pending.id, durationMinutes: 30 }, 'A', editedAt);
  assert.equal(model.calendarSports[0].paceSecondsPerKm, 300);
  model = apply(model, 'calendarSport.save', { id: pending.id, paceSecondsPerKm: 305 }, 'A', editedAt);
  model = apply(model, 'calendarSport.save', { id: pending.id, paceSecondsPerKm: null }, 'A', editedAt);
  assert.equal(model.calendarSports[0].paceSecondsPerKm, 300);
  assert.deepEqual(migrateLegacy(model), model);
  assert.deepEqual(apply(model, 'calendarSport.remove', { id: pending.id }, 'A', editedAt).calendarSports, []);
  assert.equal(model.calendarSports[0].id, pending.id, 'copy-on-write does not alter the previous model');
});

test('automatic run pace recovers whole seconds from stored minutes without changing existing pace on unrelated edits', () => {
  const encodedMinutes = seconds => Math.round(seconds * 100 / 60) / 100;
  let model = personal(createEmptyModel(), { sport: { kind: 'run', record: { durationMinutes: encodedMinutes(1), distanceKm: 0.01 } } });
  const [saved] = model.calendarSports;
  assert.equal(saved.durationMinutes, 0.02);
  assert.equal(saved.paceSecondsPerKm, 100);

  const legacy = { ...model, calendarSports: [{ ...saved, paceSecondsPerKm: 120 }] };
  model = apply(legacy, 'calendarSport.save', { id: saved.id, note: '补记' });
  assert.equal(model.calendarSports[0].paceSecondsPerKm, 120);
  model = apply(model, 'calendarSport.save', { id: saved.id, paceSecondsPerKm: null });
  assert.equal(model.calendarSports[0].paceSecondsPerKm, 100);

  model = apply(model, 'calendarSport.save', { id: saved.id, durationMinutes: encodedMinutes(86_399) });
  assert.equal(model.calendarSports[0].durationMinutes, 1439.98);
  assert.equal(model.calendarSports[0].paceSecondsPerKm, 8_639_900);
  model = apply(model, 'calendarSport.save', { id: saved.id, durationMinutes: encodedMinutes(86_400) });
  assert.equal(model.calendarSports[0].paceSecondsPerKm, 8_640_000);
  assert.throws(() => apply(model, 'calendarSport.save', { id: saved.id, durationMinutes: encodedMinutes(86_401) }), { code: 'VALIDATION' });
});

test('shared marks require a confirmed round and recorded results stay available after cancellation', () => {
  let model = apply(createEmptyModel(), 'schedule.offer', { title: '周一运动', date: day, start: '08:00', end: '09:00' });
  const [round] = model.rounds;
  assert.throws(() => mark(model, round.id, 'badminton', 'B', 'shared'), { code: 'INVALID_STATE' });
  model = confirm(model, round);
  model = mark(model, round.id, 'badminton', 'A', 'shared');
  model = mark(model, round.id, 'strength', 'B', 'shared');
  const [a, b] = model.calendarSports;
  assert.notEqual(a.id, b.id);
  assert.equal(a.sourceId, round.id);
  assert.equal(b.sourceId, round.id);
  model = apply(model, 'round.update', { roundId: round.id, date: day, start: '09:00', end: '10:00', content: { title: '已确认的球局', duration: 1 } });
  model = apply(model, 'calendarSport.save', { id: a.id, durationMinutes: 50 });
  assert.equal(model.calendarSports[0].title, '已确认的球局');
  model = apply(model, 'round.cancel', { roundId: round.id });
  assert.throws(() => apply(model, 'calendarSport.save', { id: b.id }, 'B'), { code: 'INVALID_STATE' });
  model = apply(model, 'calendarSport.save', { id: a.id, note: '球局结束' });
  assert.equal(model.calendarSports[0].note, '球局结束');
  assert.equal(model.calendarSports[0].durationMinutes, 50);
  assert.equal(model.calendarSports[1].recordedAt, null);
  assert.deepEqual(apply(model, 'calendarSport.remove', { id: b.id }, 'B').calendarSports.map(record => record.id), [a.id]);
});

test('sport metric validation is specific to the activity and strength leaves existing workout entries intact', () => {
  let model = personal(createEmptyModel(), { title: '游泳' });
  model = personal(model, { title: '打羽毛球', start: '11:00', end: '12:00' });
  model = personal(model, { title: '力量', start: '13:00', end: '14:00' });
  model = personal(model, { title: '跑步', start: '14:00', end: '15:00' });
  for (const [index, kind] of ['swim', 'badminton', 'strength', 'run'].entries()) model = mark(model, model.personal[index].id, kind);
  const [swim, badminton, strength, run] = model.calendarSports;
  for (const [sport, payload] of [
    [swim, { durationMinutes: 40 }],
    [swim, { durationMinutes: 40, distanceKm: 2, heartRateBpm: 140 }],
    [swim, { durationMinutes: 40, distanceKm: 1000.01 }],
    [swim, { durationMinutes: 40, distanceKm: 0.7255 }],
    [badminton, { durationMinutes: 15.125 }],
    [badminton, { durationMinutes: '50' }],
    [badminton, { durationMinutes: 50, distanceKm: 1 }],
    [strength, { durationMinutes: 30 }],
    [run, { durationMinutes: 30, distanceKm: 4, paceSecondsPerKm: 123.4 }],
    [run, { durationMinutes: 30, distanceKm: 4, heartRateBpm: 301 }],
  ]) assert.throws(() => apply(model, 'calendarSport.save', { id: sport.id, ...payload }), { code: 'VALIDATION' });
  model = apply(model, 'calendarSport.save', { id: swim.id, durationMinutes: 40, distanceKm: 0.725 });
  assert.equal(model.calendarSports[0].distanceKm, 0.725);
  model = apply(model, 'calendarSport.save', { id: badminton.id, durationMinutes: 55 });
  model = apply(model, 'exercise.create', { name: '深蹲' });
  model = apply(model, 'workout.create', { date: day, exerciseId: model.exercises[0].id, sets: [{ weight: 30, reps: 8 }] });
  const before = model.workoutEntries;
  model = apply(model, 'calendarSport.save', { id: strength.id, note: '关联合并计数' });
  assert.deepEqual(model.workoutEntries, before);
  assert.equal(model.calendarSports[2].date, day);
  assert.equal(model.calendarSports[2].recordedAt, clock);
});

test('the dates switch at Shanghai midnight, and deleted pending appointments cannot be saved', () => {
  let model = personal(createEmptyModel(), { date: tomorrow });
  model = personal(model, { title: '待删除课程' });
  model = mark(model, model.personal[0].id, 'strength');
  model = mark(model, model.personal[1].id, 'strength');
  const [future, deleted] = model.calendarSports;
  model = apply(model, 'personal.delete', { id: model.personal[1].id });
  assert.throws(() => apply(model, 'calendarSport.save', { id: deleted.id }), { code: 'INVALID_STATE' });
  assert.throws(() => apply(model, 'calendarSport.save', { id: future.id }, 'A', '2026-11-30T15:59:59Z'), { code: 'VALIDATION' });
  const recorded = apply(model, 'calendarSport.save', { id: future.id }, 'A', '2026-11-30T16:00:00Z');
  assert.equal(recorded.calendarSports[0].date, tomorrow);
  assert.equal(recorded.calendarSports[0].recordedAt, '2026-11-30T16:00:00.000Z');
});

test('the cloud keeps sport records private in bootstrap, command results and request replay', async () => {
  const wechatAppId = 'wx0123456789abcdef';
  let model = apply(createEmptyModel(), 'schedule.offer', { title: '共享球局', date: day, start: '08:00', end: '09:00' });
  const [round] = model.rounds;
  model = confirm(model, round);
  let record = { schemaVersion: 1, wechatAppId, model, requests: [], members: {
    A: { cloudbaseUid: 'member-a' }, B: { cloudbaseUid: 'member-b', wechatOpenId: 'wechat-b' },
  } };
  let writes = 0;
  const handler = createPlannerService({ wechatAppId, applyCommand, clock: () => new Date(clock), store: {
    async transact(callback) {
      const transaction = await callback(structuredClone(record));
      if (transaction.next) { record = transaction.next; writes++; }
      return transaction.result;
    },
  } });
  const a = { kind: 'web', uid: 'member-a' };
  const b = { kind: 'wechat', openId: 'wechat-b', appId: wechatAppId };
  const command = (id, type, payload) => ({ action: 'command', expectedRevision: record.model.revision, command: { id, type, payload } });
  const payload = { sourceType: 'shared', sourceId: round.id, kind: 'badminton', owner: 'B' };
  const rejected = await handler(command('cloud-calendar-a', 'calendarSport.mark', { ...payload, record: {} }), a);
  assert.equal(rejected.error.code, 'VALIDATION');
  assert.equal(writes, 0);
  const first = command('cloud-calendar-a', 'calendarSport.mark', { ...payload, record: { durationMinutes: 40 } });
  const aResult = await handler(first, a);
  assert.equal(aResult.ok, true, JSON.stringify(aResult));
  const [aMark] = aResult.data.model.calendarSports;
  assert.equal(aMark.owner, 'A');
  assert.equal(aMark.recordedAt, clock);
  assert.equal(aMark.durationMinutes, 40);
  assert.deepEqual((await handler({ action: 'bootstrap' }, b)).data.model.calendarSports, []);
  const bResult = await handler(command('cloud-calendar-b', 'calendarSport.mark', { sourceType: 'shared', sourceId: round.id, kind: 'strength' }), b);
  assert.equal(bResult.ok, true, JSON.stringify(bResult));
  assert.deepEqual(bResult.data.model.calendarSports.map(sport => sport.owner), ['B']);

  const denied = await handler(command('cloud-calendar-forbidden', 'calendarSport.save', { id: aMark.id, durationMinutes: 45 }), b);
  assert.equal(denied.error.code, 'FORBIDDEN');
  const saved = await handler(command('cloud-calendar-save', 'calendarSport.save', { id: aMark.id, durationMinutes: 45, note: '仅成员 A' }), a);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(saved.data.model.calendarSports[0].note, '仅成员 A');
  assert.deepEqual((await handler(first, a)).data.model.calendarSports, saved.data.model.calendarSports);
  assert.equal((await handler(first, b)).error.code, 'REQUEST_ID_REUSED');
  assert.deepEqual((await handler({ action: 'bootstrap' }, b)).data.model.calendarSports, bResult.data.model.calendarSports);
  assert.deepEqual(record.model.calendarSports.map(sport => sport.owner), ['A', 'B']);
  assert.equal(writes, 3);
});
