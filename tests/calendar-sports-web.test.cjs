'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { webUI, seed } = require('./helpers/web-ui.cjs');

const MARK_FORM = '#tw-calendar-sport-mark-form';
const RECORD_FORM = '#tw-calendar-sport-form';
const NEW_FORM = '#tw-new-form';
const FITNESS_DATE = '#tw-fitness-date';
const MARK_ACTION = '#tw-editor [data-action="calendar-sport-mark"]';
const MARK_ONLY_ACTION = '[data-action="calendar-sport-save-mark"]';
const SAVE_NEW_ACTION = '[data-action="calendar-sport-save-new"]';
const SAVE_NEW_APPOINTMENT_SPORT = '[data-action="save-new-sport"]';
const TODAY = '2026-11-05';
const YESTERDAY = '2026-11-04';
const TOMORROW = '2026-11-06';
const available = control => Boolean(control && !control.disabled && !control.closest('[hidden]'));

function personal(source, { owner = 'A', title, date = TODAY, start = '10:00', end = '11:00' }) {
  source.run(owner, 'personal.create', { title, date, start, end });
  return source.model.personal.at(-1).id;
}

function calendarEvent(type, id) {
  return `[data-action="event-detail"][data-event-key="${type}:${id}"]`;
}

function calendarSlot(date, start) {
  return `[data-action="time-slot"][data-date="${date}"][data-start="${start}"]`;
}

function recordAction(id) {
  return `[data-action="calendar-sport-edit"][data-id="${id}"]`;
}

function sportCard(ui, id) {
  return ui.element(`[data-calendar-sport="${id}"]`);
}

function field(ui, form, name) {
  const input = ui.element(form).elements.namedItem(name);
  assert.ok(input, `missing ${name} in ${form}`);
  return input;
}

function fill(ui, form, values) {
  for (const [name, value] of Object.entries(values)) {
    const input = field(ui, form, name);
    input.value = String(value);
    input.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
    input.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  }
}

async function submit(ui, form) {
  await ui.click(ui.element(form).querySelector('button[type="submit"]'));
}

async function submitMarkOnly(ui) {
  const submitter = ui.element(MARK_ONLY_ACTION);
  assert.ok(submitter.formNoValidate, 'only marking must not require completed activity details');
  // jsdom does not honor a submitter's formnovalidate attribute on click.
  submitter.form.dispatchEvent(new ui.window.SubmitEvent('submit', { bubbles: true, cancelable: true, submitter }));
  await ui.settle();
}

async function mark(ui, selector, kind) {
  await ui.click(selector);
  await ui.click(MARK_ACTION);
  fill(ui, MARK_FORM, { kind });
  await submitMarkOnly(ui);
  const record = ui.model().calendarSports.find(row => row.kind === kind && !row.deletedAt);
  assert.ok(record, `${kind} mark must save`);
  assert.equal(record.recordedAt, null);
  return record;
}

async function openDailyTraining(ui) {
  await ui.click('[data-page="fitness"]');
  await ui.click('[data-action="fitness-view"][data-view="daily"]');
}

test('marking a past or present sport can save its details in the same calendar form and command', async t => {
  const source = seed();
  const eventId = personal(source, { title: '午间轻松跑', start: '12:00', end: '13:00' });
  const futureId = personal(source, { title: '明日游泳', date: TOMORROW });
  const ui = await webUI(t, { model: source.model });
  await ui.click(calendarEvent('personal', eventId));
  await ui.click(MARK_ACTION);

  fill(ui, MARK_FORM, { kind: 'swim' });
  assert.ok(field(ui, MARK_FORM, 'distanceMeters').required);
  assert.equal(ui.element(MARK_FORM).elements.namedItem('heartRateBpm'), null);
  fill(ui, MARK_FORM, { kind: 'badminton' });
  assert.ok(field(ui, MARK_FORM, 'duration').required);
  assert.equal(ui.element(MARK_FORM).elements.namedItem('distanceMeters'), null);
  fill(ui, MARK_FORM, { kind: 'strength' });
  assert.ok(field(ui, MARK_FORM, 'note'));
  assert.equal(ui.element(MARK_FORM).elements.namedItem('duration'), null);
  fill(ui, MARK_FORM, { kind: 'run' });
  assert.ok(field(ui, MARK_FORM, 'distanceKm').required);
  await ui.click(SAVE_NEW_ACTION);
  assert.deepEqual(ui.commands(), [], 'an incomplete recording must not save a mark either');

  const record = { durationMinutes: 42.25, distanceKm: 7, paceSecondsPerKm: 360, heartRateBpm: 148, note: '轻松跑完' };
  fill(ui, MARK_FORM, { duration: '42:15', distanceKm: record.distanceKm, pace: '6:00', heartRateBpm: record.heartRateBpm, note: record.note });
  await ui.click(SAVE_NEW_ACTION);

  const [saved] = ui.model().calendarSports;
  assert.ok(saved.recordedAt);
  assert.equal(saved.note, record.note);
  assert.deepEqual(ui.commands().map(({ type, payload }) => ({ type, payload })), [
    { type: 'calendarSport.mark', payload: { sourceType: 'personal', sourceId: eventId, kind: 'run', record } },
  ]);
  assert.match(ui.element('#tw-editor [data-calendar-sport-status]').textContent, /已记录/);
  assert.match(ui.element('#tw-editor .tw-calendar-sport-metrics').textContent, /实际用时\s*42:15/);

  await ui.click(calendarEvent('personal', futureId));
  await ui.click(MARK_ACTION);
  fill(ui, MARK_FORM, { kind: 'swim' });
  const futureSave = ui.query(SAVE_NEW_ACTION);
  assert.ok(!futureSave || futureSave.hidden || futureSave.disabled, 'future appointments can be marked but cannot be recorded');
  await submitMarkOnly(ui);
  assert.equal(ui.model().calendarSports.find(row => row.sourceId === futureId).recordedAt, null);
});

test('a new personal appointment can save a completed sport in the same create command', async t => {
  const ui = await webUI(t);
  await ui.click(calendarSlot(TODAY, 720));
  const form = ui.element(NEW_FORM);
  const marker = field(ui, NEW_FORM, 'markSport');
  assert.equal(marker.type, 'checkbox');
  assert.equal(marker.checked, false, 'an ordinary appointment remains the default');
  assert.equal(available(form.elements.namedItem('sportKind')), false);
  await ui.click(marker);
  assert.equal(available(field(ui, NEW_FORM, 'sportKind')), true);
  assert.equal(field(ui, NEW_FORM, 'sportKind').value, '');
  assert.equal(available(form.elements.namedItem('duration')), false);
  fill(ui, NEW_FORM, { title: '午间慢跑', sportKind: 'run' });
  assert.ok(field(ui, NEW_FORM, 'distanceKm').required);
  assert.equal(ui.element(NEW_FORM).elements.namedItem('distanceMeters'), null);
  await ui.click(marker);
  assert.equal(available(form.elements.namedItem('sportKind')), false);
  assert.equal(available(form.elements.namedItem('duration')), false);
  assert.equal(available(ui.query(SAVE_NEW_APPOINTMENT_SPORT)), false);
  await ui.click(marker);
  fill(ui, NEW_FORM, { sportKind: 'run' });
  fill(ui, NEW_FORM, { duration: '45:07', distanceKm: 7.5, pace: '6:00', heartRateBpm: 142, sportNote: '练习稳定配速' });
  await ui.click(SAVE_NEW_APPOINTMENT_SPORT);

  const [command] = ui.commands();
  const record = { durationMinutes: 45.12, distanceKm: 7.5, paceSecondsPerKm: 360, heartRateBpm: 142, note: '练习稳定配速' };
  assert.equal(ui.commands().length, 1);
  assert.equal(command.type, 'personal.create');
  assert.deepEqual(command.payload.sport, { kind: 'run', record });
  const [appointment] = ui.model().personal;
  const [activity] = ui.model().calendarSports;
  assert.equal(appointment.title, '午间慢跑');
  assert.equal(activity.sourceId, appointment.id);
  assert.ok(activity.recordedAt);
  await openDailyTraining(ui);
  assert.equal(ui.query('[data-action="fitness-view"][data-view="calendar-sports"]'), null);
  assert.match(sportCard(ui, activity.id).textContent, /45:07.*练习稳定配速/s);
});

test('new future and shared appointments can be tagged without saving actual sport details', async t => {
  const ui = await webUI(t);
  await ui.click(calendarSlot(TODAY, 720));
  await ui.click(field(ui, NEW_FORM, 'markSport'));
  fill(ui, NEW_FORM, { title: '计划游泳', sportKind: 'swim' });
  assert.ok(field(ui, NEW_FORM, 'distanceMeters').required);
  fill(ui, NEW_FORM, { date: TOMORROW });
  const futureSave = ui.query(SAVE_NEW_APPOINTMENT_SPORT);
  assert.ok(!futureSave || futureSave.hidden || futureSave.disabled);
  assert.equal(ui.element(NEW_FORM).elements.namedItem('distanceMeters'), null);
  await ui.click('[data-action="save-new"]');

  await ui.click(calendarSlot(TODAY, 840));
  await ui.click(field(ui, NEW_FORM, 'markSport'));
  fill(ui, NEW_FORM, { title: '两个人打球', sportKind: 'badminton' });
  assert.ok(field(ui, NEW_FORM, 'duration').required);
  fill(ui, NEW_FORM, { participants: 'both' });
  const sharedSave = ui.query(SAVE_NEW_APPOINTMENT_SPORT);
  assert.ok(!sharedSave || sharedSave.hidden || sharedSave.disabled);
  assert.equal(ui.element(NEW_FORM).elements.namedItem('duration'), null);
  await ui.click('[data-action="save-new"]');

  await ui.click(calendarSlot(TODAY, 960));
  await ui.click(field(ui, NEW_FORM, 'markSport'));
  fill(ui, NEW_FORM, { title: '待补记的羽毛球', participants: 'personal', sportKind: 'badminton' });
  assert.equal(field(ui, NEW_FORM, 'duration').value, '');
  await ui.click('[data-action="save-new"]');

  const [personalCommand, sharedCommand, markOnlyCommand] = ui.commands();
  assert.equal(personalCommand.type, 'personal.create');
  assert.deepEqual(personalCommand.payload.sport, { kind: 'swim' });
  assert.equal(sharedCommand.type, 'schedule.offer');
  assert.deepEqual(sharedCommand.payload.sport, { kind: 'badminton' });
  assert.equal(markOnlyCommand.type, 'personal.create');
  assert.deepEqual(markOnlyCommand.payload.sport, { kind: 'badminton' });
  const [personalMark, sharedMark, markOnly] = ui.model().calendarSports;
  assert.equal(personalMark.recordedAt, null);
  assert.equal(sharedMark.recordedAt, null);
  assert.equal(sharedMark.sourceId, ui.model().rounds[0].id);
  assert.equal(markOnly.recordedAt, null);
});

test('an existing calendar entry can be marked, logged as a run, and edited from fitness', async t => {
  const source = seed();
  const eventId = personal(source, { title: '隔河晨跑' });
  const legacyModel = source.model;
  delete legacyModel.calendarSports;
  const ui = await webUI(t, { model: legacyModel });

  const marked = await mark(ui, calendarEvent('personal', eventId), 'run');
  assert.equal(marked.sourceId, eventId);
  assert.equal(marked.date, TODAY);

  await openDailyTraining(ui);
  const pending = sportCard(ui, marked.id);
  assert.match(pending.textContent, /隔河晨跑/);
  assert.match(pending.querySelector('[data-calendar-sport-status]').textContent, /待记录/);
  assert.doesNotMatch(pending.textContent, /60:00/, 'schedule duration is not a completed exercise metric');

  await ui.click('[data-page="planner"]');
  await ui.click(calendarEvent('personal', eventId));
  await ui.click(recordAction(marked.id));
  assert.equal(field(ui, RECORD_FORM, 'duration').value, '');
  fill(ui, RECORD_FORM, { duration: '42:15', distanceKm: 7, pace: '6:00', heartRateBpm: 148, note: '后程稳定，<b>回程迎风</b>' });
  await submit(ui, RECORD_FORM);

  const [saved] = ui.model().calendarSports;
  assert.ok(saved.recordedAt, 'submitting exercise details records it as completed');
  assert.deepEqual([saved.id, saved.durationMinutes, saved.distanceKm, saved.paceSecondsPerKm, saved.heartRateBpm], [marked.id, 42.25, 7, 360, 148]);
  assert.equal(saved.note, '后程稳定，<b>回程迎风</b>');

  const next = await webUI(t, { model: ui.model() });
  await openDailyTraining(next);
  const displayed = sportCard(next, marked.id);
  assert.match(displayed.querySelector('[data-calendar-sport-status]').textContent, /已记录/);
  for (const expected of [/42:15/, /7\s*km/, /6:00/, /148/, /后程稳定，<b>回程迎风<\/b>/]) {
    assert.match(displayed.textContent, expected);
  }
  assert.equal(displayed.querySelector('b'), null, 'notes render as text');
  await next.click(recordAction(marked.id));
  assert.equal(field(next, RECORD_FORM, 'duration').value, '42:15');
  assert.equal(field(next, RECORD_FORM, 'pace').value, '6:00');
  fill(next, RECORD_FORM, { duration: '42:60' });
  await submit(next, RECORD_FORM);
  assert.deepEqual(next.commands(), [], 'seconds outside 00–59 cannot overwrite a recorded duration');
  assert.equal(next.model().calendarSports[0].durationMinutes, 42.25);
  fill(next, RECORD_FORM, { duration: '42:16', note: '补记热身充分' });
  await submit(next, RECORD_FORM);
  assert.equal(next.model().calendarSports.length, 1);
  assert.equal(next.commands()[0].payload.durationMinutes, 42.27);
  assert.match(sportCard(next, marked.id).textContent, /42:16.*补记热身充分/s);

  await next.click('[data-page="planner"]');
  await next.click(calendarEvent('personal', eventId));
  await next.click('[data-action="delete-calendar"]');
  await next.click('[data-action="save-calendar"]');
  assert.equal(next.query(calendarEvent('personal', eventId)), null);
  await openDailyTraining(next);
  assert.match(sportCard(next, marked.id).textContent, /补记热身充分/);
});

test('swimming and badminton expose their own record fields and both save notes', async t => {
  const source = seed();
  const swimId = personal(source, { title: '泳池', start: '10:00', end: '11:00' });
  const badmintonId = personal(source, { title: '羽毛球场', start: '13:00', end: '14:00' });
  const ui = await webUI(t, { model: source.model });

  const swim = await mark(ui, calendarEvent('personal', swimId), 'swim');
  await ui.click(recordAction(swim.id));
  assert.equal(ui.element(RECORD_FORM).elements.namedItem('heartRateBpm'), null);
  assert.equal(ui.element(RECORD_FORM).elements.namedItem('pace'), null);
  fill(ui, RECORD_FORM, { duration: '32:09', distanceMeters: 725, note: '练习换气' });
  await submit(ui, RECORD_FORM);

  const badminton = await mark(ui, calendarEvent('personal', badmintonId), 'badminton');
  await ui.click(recordAction(badminton.id));
  assert.equal(ui.element(RECORD_FORM).elements.namedItem('distanceKm'), null);
  assert.equal(ui.element(RECORD_FORM).elements.namedItem('distanceMeters'), null);
  fill(ui, RECORD_FORM, { duration: '50:00', note: '正手回球更顺了' });
  await submit(ui, RECORD_FORM);

  await openDailyTraining(ui);
  assert.match(sportCard(ui, swim.id).textContent, /32:09/);
  assert.match(sportCard(ui, swim.id).textContent, /725\s*m\b/);
  assert.match(sportCard(ui, swim.id).textContent, /练习换气/);
  assert.match(sportCard(ui, badminton.id).textContent, /50:00/);
  assert.match(sportCard(ui, badminton.id).textContent, /正手回球更顺了/);
});

test('a strength appointment links straight to the matching date and leaves exercise entries intact', async t => {
  const source = seed();
  const eventId = personal(source, { title: '练上肢', date: YESTERDAY });
  source.run('A', 'exercise.create', { name: '杠铃划船' });
  source.run('A', 'exercise.create', { name: '平板支撑' });
  const [row, plank] = source.model.exercises;
  source.run('A', 'workout.create', { date: YESTERDAY, exerciseId: row.id, sets: [{ weight: 30, reps: 10 }], note: '' });
  source.run('A', 'workout.create', { date: TODAY, exerciseId: plank.id, sets: [{ weight: 0, reps: 10 }], note: '' });
  const ui = await webUI(t, { model: source.model });

  const strength = await mark(ui, calendarEvent('personal', eventId), 'strength');
  await ui.click(recordAction(strength.id));
  fill(ui, RECORD_FORM, { note: '划船末组慢一点' });
  await submit(ui, RECORD_FORM);
  await ui.click('#tw-editor [data-action="calendar-sport-strength"]');
  assert.equal(ui.element(FITNESS_DATE).value, YESTERDAY);
  assert.match(ui.element('[data-workout-entry]').textContent, /杠铃划船/);
  assert.match(sportCard(ui, strength.id).textContent, /划船末组慢一点/);

  ui.value(FITNESS_DATE, TODAY);
  assert.equal(ui.query('[data-calendar-sport]'), null, 'other dates do not show this activity');
  assert.match(ui.element('[data-workout-entry]').textContent, /平板支撑/);
  ui.value(FITNESS_DATE, YESTERDAY);
  assert.match(sportCard(ui, strength.id).textContent, /划船末组慢一点/);
  assert.deepEqual(ui.model().workoutEntries, source.model.workoutEntries);
});

test('a confirmed shared schedule carries separate private sport records for each member', async t => {
  const source = seed();
  const ownerEventId = personal(source, { title: '自己的练习', owner: 'B', start: '11:00', end: '12:00' });
  source.run('A', 'schedule.offer', { title: '一起打球', date: TODAY, start: '13:00', end: '14:00' });
  const [round] = source.model.rounds;
  const organizer = await webUI(t, { model: source.model });
  await organizer.click(calendarEvent('personal', ownerEventId));
  assert.equal(organizer.query(MARK_ACTION), null, 'partner personal appointments are not editable from calendar');
  await organizer.click(calendarEvent('proposal', round.wishId));
  assert.equal(organizer.query(MARK_ACTION), null, 'unconfirmed calendar proposals are not activities');

  source.run('B', 'time.confirm', { roundId: round.id, proposalId: round.proposal.id });
  const first = await webUI(t, { model: source.model });
  const firstMark = await mark(first, calendarEvent('shared', round.wishId), 'badminton');
  assert.equal(firstMark.sourceId, round.id);
  await first.click(recordAction(firstMark.id));
  fill(first, RECORD_FORM, { duration: '47:00', note: '成员甲的心得' });
  await submit(first, RECORD_FORM);

  const partner = await webUI(t, { actor: 'B', model: first.model() });
  await openDailyTraining(partner);
  assert.equal(partner.query('[data-calendar-sport]'), null);
  await partner.click('[data-page="planner"]');
  await partner.click(calendarEvent('shared', round.wishId));
  assert.ok(partner.query(MARK_ACTION), 'the other member can mark their own copy');
  assert.doesNotMatch(partner.element('#tw-editor').textContent, /成员甲的心得/);
});
