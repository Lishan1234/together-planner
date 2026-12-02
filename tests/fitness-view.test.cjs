'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const fitness = require('../apps/web/fitness.js');

const TODAY = '2026-11-10';
const exercise = { id: 'exercise:squat', name: '杠铃深蹲', note: '深蹲架 3 档', owner: 'A' };
function entry(id, date, weight, extra = {}) {
  return { id, date, sets: Array.from({ length: 3 }, () => ({ weight, reps: 10 })), owner: 'A', exerciseId: exercise.id, exerciseSnapshot: { name: '杠铃深蹲', note: '' }, note: '', createdAt: `${date}T04:00:00Z`, ...extra };
}
const first = entry('workout:first', '2026-09-01', 20);
const second = entry('workout:second', '2026-11-01', 22.5);
const latest = entry('workout:latest', TODAY, 25);
const model = { exercises: [exercise], workoutEntries: [first, second, latest, entry('workout:partner', TODAY, 100, { owner: 'B' }), entry('workout:deleted', TODAY, 200, { deletedAt: TODAY })] };
const dom = html => new JSDOM(html).window.document;
const options = { actor: 'A', owner: 'A', today: TODAY, date: TODAY };

function assertSetTable(container, expected) {
  const table = container.querySelector('.tw-fitness-sets-table');
  assert.ok(table, 'completed sets have a semantic table');
  const rows = [...table.querySelectorAll('tbody tr')];
  assert.deepEqual(rows.map(row => [...row.querySelectorAll('td')].map(cell => Number(cell.textContent.replace(/,/g, '').trim()))),
    expected.map((set, index) => [index + 1, set.weight, set.reps]));
}

test('latest performance filters owner, exercise, removed entries and selected-date cutoff without mutating model', () => {
  const before = structuredClone(model);
  assert.equal(fitness.latestEntry(model, 'A', exercise.id).id, latest.id);
  assert.equal(fitness.latestEntry(model, 'B', exercise.id).sets[0].weight, 100);
  assert.equal(fitness.latestEntry(model, 'A', exercise.id, { beforeDate: '2026-11-01' }).id, second.id);
  assert.equal(fitness.latestEntry(model, 'A', exercise.id, { excludeId: latest.id }).id, second.id);
  assert.equal(fitness.latestEntry(model, 'A', 'missing'), null);
  assert.equal(fitness.latestEntry(model, 'A', ''), null);
  assert.deepEqual(model, before);
});

test('simultaneous records use insertion order and edited old records retain training chronology', () => {
  const one = entry('z', TODAY, 15), two = entry('a', TODAY, 17.5), three = entry('old', '2026-09-01', 10, { updatedAt: '2026-12-01T00:00:00Z' });
  assert.equal(fitness.latestEntry({ workoutEntries: [one, two, three] }, 'A', exercise.id), two);
});

test('editing an earlier same-day workout never calls a later workout its previous record', () => {
  const old = entry('workout:old', TODAY, 30, { createdAt: `${TODAY}T01:00:00Z` });
  const newer = entry('workout:newer', TODAY, 40, { createdAt: `${TODAY}T02:00:00Z` });
  const sameDay = { exercises: [exercise], workoutEntries: [old, newer] };
  assert.equal(fitness.latestEntry(sameDay, 'A', exercise.id, { beforeDate: TODAY, excludeId: old.id }), null);
  assert.equal(fitness.latestEntry(sameDay, 'A', exercise.id, { beforeDate: TODAY, excludeId: newer.id }), old);
  assert.equal(fitness.latestEntry(sameDay, 'A', exercise.id, { beforeDate: TODAY }), newer, 'a new record can recall the latest existing save');
  const firstPreview = dom(fitness.workoutPreviewHTML(sameDay, old, { owner: 'A', today: TODAY, excludeId: old.id }));
  assert.equal(firstPreview.querySelector('.tw-fitness-sets-table'), null);
  assert.match(firstPreview.body.textContent, /没有更早的记录/);
  const secondPreview = dom(fitness.workoutPreviewHTML(sameDay, newer, { owner: 'A', today: TODAY, excludeId: newer.id }));
  assertSetTable(secondPreview, [{ weight: 30, reps: 10 }, { weight: 30, reps: 10 }, { weight: 30, reps: 10 }]);
  assert.equal(fitness.latestEntry(sameDay, 'A', exercise.id, { beforeDate: '2026-11-11', excludeId: old.id }), newer, 'moving the record to another date uses that date cutoff');
});

test('daily records show only the actor’s performance, ignoring stale other-member selection', () => {
  const page = dom(fitness.html(model, options));
  assert.equal(page.querySelectorAll('[data-workout-entry]').length, 1);
  assert.equal(page.querySelector('[data-workout-entry]').dataset.workoutEntry, latest.id);
  assertSetTable(page.querySelector('.tw-fitness-performance'), [{ weight: 25, reps: 10 }, { weight: 25, reps: 10 }, { weight: 25, reps: 10 }]);
  assert.match(page.querySelector('.tw-fitness-compare').textContent, /重量 \+2.5 kg/);
  assert.match(page.querySelector('.tw-fitness-summary').textContent, /750/);
  const date = page.querySelector('#tw-fitness-date');
  assert.equal(date.max, TODAY);
  assert.equal(date.getAttribute('aria-label'), '训练日期');
  assert.doesNotMatch(page.querySelector('.tw-fitness-date-controls').textContent, /训练日期/);
  assert.doesNotMatch(page.querySelector('.tw-fitness-day-place').textContent, /当天训练地点|当天所有动作共用此地点/);
  assert.ok(page.querySelector('[data-action="fitness-next-date"]').disabled);
  const partnerPage = dom(fitness.html(model, { ...options, owner: 'B' }));
  assert.equal(partnerPage.querySelector('[data-workout-entry]').dataset.workoutEntry, latest.id);
  assert.ok(partnerPage.querySelector('[data-action="fitness-edit"]'));
  assert.ok(partnerPage.querySelector('[data-action="fitness-new"]'));
  assert.equal(partnerPage.querySelector('[data-action="fitness-owner"]'), null);
});

test('both members can use fitness pages and forms, with their own record controls and shared exercise library', () => {
  for (const view of ['daily', 'exercises', 'history']) {
    const page = dom(fitness.html(model, { ...options, actor: 'B', owner: 'B', view, exerciseId: exercise.id }));
    assert.ok(page.querySelector('.tw-fitness'));
    assert.equal(page.querySelector('[data-action="fitness-owner"]'), null);
    assert.ok(page.querySelector('[data-action="fitness-new"]'));
    if (view === 'exercises') assert.match(page.body.textContent, /我们的健身动作/);
  }
  const own = model.workoutEntries.find(item => item.owner === 'B');
  assert.match(fitness.formHTML(own, { ...options, actor: 'B', owner: 'B', model }), /tw-workout-form/);
  assert.match(fitness.exerciseFormHTML(exercise, { actor: 'B' }), /tw-exercise-form/);
  assertSetTable(dom(fitness.workoutPreviewHTML(model, own, { actor: 'B', owner: 'B', today: TODAY })), [{ weight: 100, reps: 10 }, { weight: 100, reps: 10 }, { weight: 100, reps: 10 }]);
});

test('history includes all dates, keeps snapshot names after rename/removal and separates each member max weight', () => {
  const renamed = { ...model, exercises: [{ ...exercise, name: '标准深蹲', deletedAt: TODAY }] };
  const page = dom(fitness.html(renamed, { ...options, view: 'history', exerciseId: exercise.id }));
  assert.equal(page.querySelectorAll('[data-workout-entry]').length, 3);
  assert.deepEqual([...page.querySelectorAll('.tw-fitness-day-heading')].map(node => node.textContent), [TODAY, '2026-11-01', '2026-09-01']);
  assert.equal(page.querySelector('h4').textContent, '杠铃深蹲');
  assert.match(page.querySelector('.tw-fitness-peak').textContent, /25 kg/);
  assert.match(page.querySelector('#tw-fitness-exercise-filter').textContent, /标准深蹲（已移除）/);
  assert.ok(page.querySelector('[data-action="fitness-edit"]'));
  assert.equal(page.querySelector('[data-action="fitness-repeat"]'), null);
  assert.match(page.body.textContent, /历史保留/);
  const partner = dom(fitness.html(renamed, { ...options, actor: 'B', owner: 'A', view: 'history', exerciseId: exercise.id }));
  assert.equal(partner.querySelectorAll('[data-workout-entry]').length, 1);
  assert.match(partner.querySelector('.tw-fitness-peak').textContent, /100 kg/);
  assert.ok(partner.querySelector('[data-action="fitness-edit"]'));
});

test('missing exercise retains history filter and editable historical exercise fallback', () => {
  const missing = { workoutEntries: [first] };
  const history = dom(fitness.html(missing, { ...options, view: 'history', exerciseId: exercise.id }));
  assert.match(history.querySelector('#tw-fitness-exercise-filter').textContent, /杠铃深蹲（已移除）/);
  const form = dom(fitness.formHTML(first, { ...options, model: missing, exercises: [] }));
  assert.equal(form.querySelector('[name="exerciseId"]').value, exercise.id);
  assert.match(form.querySelector('[name="exerciseId"]').textContent, /历史|已移除/);
});

test('form prefills previous exact performance for selected date and includes quick-create with kg/self-weight guidance', () => {
  const form = dom(fitness.formHTML(null, { ...options, date: '2026-11-02', model, exercises: model.exercises, exerciseId: exercise.id }));
  assert.equal(form.querySelectorAll('[data-workout-set]').length, 3);
  assert.equal(form.querySelector('[name="weight0"]').value, '22.5');
  assert.equal(form.querySelector('[name="reps2"]').value, '10');
  assert.equal(form.querySelector('[name="note"]').value, '');
  assert.match(form.querySelector('#tw-workout-preview').textContent, /2026-11-01/);
  assert.ok(form.querySelector('[data-action="workout-new-exercise"]'));
  assert.match(form.body.textContent, /自重训练填 0 kg/);
});

test('each set validates independently and heterogeneous loads produce the sum of weight times reps', () => {
  const values = { exerciseId: exercise.id, date: TODAY, weight0: '0', reps0: '12', weight1: '2.125', reps1: '7', note: '  分组记录  ' };
  const parsed = fitness.readForm(values, { today: TODAY });
  assert.deepEqual(parsed, { exerciseId: exercise.id, date: TODAY, sets: [{ weight: 0, reps: 12 }, { weight: 2.125, reps: 7 }], note: '分组记录' });
  assert.equal(fitness.volume(parsed), 14.875);
  assert.equal(Object.hasOwn(parsed, 'weight'), false);
  assert.equal(Object.hasOwn(parsed, 'reps'), false);
  for (const weight of ['', '-1', '10000.001', '0.0001', 'Infinity', 'NaN']) assert.throws(() => fitness.readForm({ ...values, weight1: weight }, { today: TODAY }));
  for (const reps of ['', '0', '1001', '3.5']) assert.throws(() => fitness.readForm({ ...values, reps1: reps }, { today: TODAY }));
  for (const date of ['2026-11-11', '2026-02-29', '2200-01-01', '1899-12-31', '2026-1-01']) assert.throws(() => fitness.readForm({ ...values, date }, { today: TODAY }));
  assert.throws(() => fitness.readForm({ ...values, exerciseId: '' }, { today: TODAY }));
  assert.throws(() => fitness.readExerciseForm({ name: ' ', note: '' }));
  assert.throws(() => fitness.readExerciseForm({ name: '深蹲', note: 'bad\u0000text' }));
  assert.deepEqual(fitness.readExerciseForm({ name: '  深蹲 ', note: '  第一行\n第二行 ' }), { name: '深蹲', note: '第一行\n第二行' });
});

test('numbered set fields must be contiguous, complete and bounded while draft rows retain blanks', () => {
  assert.throws(() => fitness.readSets({ weight0: '10', reps0: '10', weight2: '20', reps2: '8' }));
  assert.throws(() => fitness.readSets({ weight0: '10' }));
  assert.throws(() => fitness.readSets({ weight00: '10', reps00: '10' }));
  assert.throws(() => fitness.readSets({ sets: [] }));
  assert.throws(() => fitness.readSets({ sets: Array.from({ length: 101 }, () => ({ weight: 10, reps: 10 })) }));
  assert.equal(fitness.readSets({ sets: Array.from({ length: 100 }, () => ({ weight: 10, reps: 10 })) }).length, 100);
  assert.deepEqual(fitness.draftSets({ weight0: '', reps0: '8', weight1: '20', reps1: '' }), [{ weight: '', reps: '8' }, { weight: '20', reps: '' }]);
  const rows = dom(fitness.setRowsHTML([{ weight: '20', reps: '12' }, { weight: '', reps: '' }]));
  const names = [...rows.querySelectorAll('input')].map(input => input.name);
  assert.deepEqual(names, ['weight0', 'reps0', 'weight1', 'reps1']);
  assert.equal(new Set(names).size, names.length);
  assert.equal(rows.querySelector('[data-action="workout-remove-set"][data-index="1"]').disabled, false);
  assert.equal(dom(fitness.setRowsHTML([{ weight: '', reps: '' }])).querySelector('[data-action="workout-remove-set"]').disabled, true);
});

test('different weights and reps remain visible together in the same workout, full recall and history totals', () => {
  const varied = entry('varied', TODAY, 0, { sets: [{ weight: 20, reps: 12 }, { weight: 25, reps: 10 }, { weight: 30, reps: 8 }] });
  const variedModel = { exercises: [exercise], workoutEntries: [varied] };
  const page = dom(fitness.html(variedModel, options));
  assert.equal(page.querySelectorAll('[data-workout-entry]').length, 1);
  assertSetTable(page.querySelector('.tw-fitness-performance'), [{ weight: 20, reps: 12 }, { weight: 25, reps: 10 }, { weight: 30, reps: 8 }]);
  assert.equal(fitness.volume(varied), 730);
  assert.match(page.querySelector('.tw-fitness-summary').textContent, /730/);
  assert.doesNotMatch(page.body.textContent, /分开记录/);
  const history = dom(fitness.html(variedModel, { ...options, view: 'history', exerciseId: exercise.id }));
  assert.match(history.querySelector('.tw-fitness-peak').textContent, /30 kg/);
  const form = dom(fitness.formHTML(null, { ...options, model: variedModel, exerciseId: exercise.id }));
  assert.equal(form.querySelector('[name="weight0"]').value, '20');
  assert.equal(form.querySelector('[name="reps0"]').value, '12');
  assert.equal(form.querySelector('[name="weight2"]').value, '30');
  assert.equal(form.querySelector('[name="reps2"]').value, '8');
  assertSetTable(form.querySelector('#tw-workout-preview'), [{ weight: 20, reps: 12 }, { weight: 25, reps: 10 }, { weight: 30, reps: 8 }]);
});

test('restoring a partly blank shorter draft keeps its rows rather than recalling removed sets', () => {
  const raw = { ...latest, weight0: '', reps0: '9', note: '保留草稿' };
  const form = dom(fitness.formHTML(raw, { ...options, model, exerciseId: exercise.id }));
  assert.equal(form.querySelectorAll('[data-workout-set]').length, 1);
  assert.equal(form.querySelector('[name="weight0"]').value, '');
  assert.equal(form.querySelector('[name="reps0"]').value, '9');
  assert.equal(form.querySelector('[name="note"]').value, '保留草稿');
});

test('legacy uniform workouts expand for display and editing but new forms only submit the set array', () => {
  const legacy = { ...first, sets: 3, weight: 12.5, reps: 8 };
  const expanded = fitness.normalizeSets(legacy);
  assert.deepEqual(expanded, [{ weight: 12.5, reps: 8 }, { weight: 12.5, reps: 8 }, { weight: 12.5, reps: 8 }]);
  assert.equal(fitness.volume(legacy), 300);
  assert.equal(fitness.performance(legacy), '3 组 · 12.5 kg × 8 次 / 12.5 kg × 8 次 / 12.5 kg × 8 次');
  assert.throws(() => fitness.readForm(legacy, { today: TODAY }));
  const form = dom(fitness.formHTML(legacy, { ...options, model }));
  assert.equal(form.querySelectorAll('[data-workout-set]').length, 3);
  assert.equal(form.querySelector('[name="weight"]'), null);
  expanded[0].weight = 999;
  assert.equal(legacy.weight, 12.5);
});

test('names, notes, search, IDs and form content are escaped in every view and preview', () => {
  const attack = '\"><img src=x onerror=alert(1)><script>alert(1)</script>';
  const maliciousExercise = { ...exercise, id: attack, name: attack, note: attack };
  const maliciousEntry = entry(attack, TODAY, 10, { exerciseId: attack, exerciseSnapshot: { name: attack, note: attack }, note: attack });
  const malicious = { exercises: [maliciousExercise], workoutEntries: [maliciousEntry] };
  const renderings = [
    ...['daily', 'exercises', 'history'].map(view => fitness.html(malicious, { ...options, view, search: attack, exerciseId: attack })),
    fitness.formHTML(maliciousEntry, { ...options, model: malicious, exercises: malicious.exercises }),
    fitness.exerciseFormHTML(maliciousExercise),
    fitness.workoutPreviewHTML(malicious, { ...maliciousEntry }, { owner: 'A', today: TODAY })
  ];
  for (const rendering of renderings) {
    const document = dom(rendering);
    assert.equal(document.querySelector('img,script,[onerror]'), null);
  }
  const form = dom(renderings[3]);
  assert.equal(form.querySelector('[name="entryId"]').value, attack);
  assert.equal(form.querySelector('[name="note"]').value, attack);
});

test('old spaces and empty searches have useful empty states and no fabricated training performance', () => {
  for (const view of ['daily', 'exercises', 'history']) {
    const page = dom(fitness.html({}, { ...options, view }));
    assert.equal(page.querySelector('[data-workout-entry]'), null);
    assert.ok(page.querySelector('.tw-fitness-empty'));
  }
  const search = dom(fitness.html(model, { ...options, view: 'exercises', search: '不存在' }));
  assert.equal(search.querySelector('[data-exercise-id]'), null);
  assert.match(search.body.textContent, /没有找到/);
});

function locationModel() {
  return {
    exercises: [exercise, { id: 'exercise:row', name: '坐姿划船', owner: 'B' }],
    workoutEntries: [
      entry('unmarked-old', '2026-09-01', 12),
      entry('gym-a-old', '2026-11-01', 20, { location: '公司健身房' }),
      entry('gym-b', '2026-11-05', 90, { location: '社区健身房' }),
      entry('gym-a-new', TODAY, 25, { location: ' 公司健身房 ', createdAt: `${TODAY}T03:00:00Z` }),
      entry('unmarked-new', TODAY, 15, { location: '', createdAt: `${TODAY}T04:00:00Z` }),
      entry('another-action', TODAY, 10, { exerciseId: 'exercise:row', location: '家里', createdAt: `${TODAY}T05:00:00Z` }),
      entry('partner-private', TODAY, 500, { owner: 'B', location: 'PARTNER_PRIVATE_LOCATION', note: 'PARTNER_PRIVATE_WORKOUT' }),
      entry('deleted-location', TODAY, 900, { location: 'REMOVED_PRIVATE_LOCATION', deletedAt: TODAY })
    ]
  };
}

test('location-aware latest records keep old all-location API while matching marked and unmarked locations separately', () => {
  const full = locationModel(), before = structuredClone(full);
  assert.equal(fitness.latestEntry(full, 'A', exercise.id).id, 'unmarked-new');
  assert.equal(fitness.latestEntry(full, 'A', exercise.id, { location: '公司健身房' }).id, 'gym-a-new');
  assert.equal(fitness.latestEntry(full, 'A', exercise.id, { location: ' 公司健身房 ', beforeDate: '2026-11-03' }).id, 'gym-a-old');
  assert.equal(fitness.latestEntry(full, 'A', exercise.id, { location: '' }).id, 'unmarked-new');
  assert.equal(fitness.latestEntry(full, 'A', exercise.id, { location: '', excludeId: 'unmarked-new' }).id, 'unmarked-old');
  assert.equal(fitness.latestEntry(full, 'A', exercise.id, { location: '公司健身房', excludeId: 'gym-a-new' }).id, 'gym-a-old');
  assert.equal(fitness.latestEntry(full, 'A', exercise.id, { location: '没去过的地方' }), null);
  assert.equal(fitness.latestEntry(full, 'A', exercise.id, { location: 'PARTNER_PRIVATE_LOCATION' }), null);
  assert.equal(fitness.latestEntry(full, 'A', exercise.id, { location: 'REMOVED_PRIVATE_LOCATION' }), null);
  assert.equal(fitness.latestEntry(full, 'B', exercise.id, { location: 'PARTNER_PRIVATE_LOCATION' }).id, 'partner-private', 'pure helpers keep explicit member scoping');
  assert.deepEqual(full, before);
});

test('same-day location lookups preserve original save order when editing a record', () => {
  const early = entry('early', TODAY, 20, { location: '家里', createdAt: `${TODAY}T01:00:00Z` });
  const middle = entry('middle', TODAY, 60, { location: '公司', createdAt: `${TODAY}T02:00:00Z` });
  const later = entry('later', TODAY, 30, { location: '家里', createdAt: `${TODAY}T03:00:00Z` });
  const sameDay = { exercises: [exercise], workoutEntries: [early, middle, later] };
  assert.equal(fitness.latestEntry(sameDay, 'A', exercise.id, { location: '家里', beforeDate: TODAY, excludeId: early.id }), null);
  assert.equal(fitness.latestEntry(sameDay, 'A', exercise.id, { location: '家里', beforeDate: TODAY, excludeId: later.id }), early);
  const preview = dom(fitness.workoutPreviewHTML(sameDay, early, { actor: 'A', today: TODAY, excludeId: early.id }));
  assert.equal(preview.querySelector('.tw-fitness-sets-table'), null);
  assert.match(preview.body.textContent, /没有更早的记录/);
});

test('daily comparisons and history links remain in the record’s own location, including old unmarked records', () => {
  const page = dom(fitness.html(locationModel(), options));
  const gym = page.querySelector('[data-workout-entry="gym-a-new"]');
  assert.equal(gym.querySelector('[data-workout-location]').textContent, '公司健身房');
  assert.match(gym.querySelector('.tw-fitness-compare').textContent, /最高重量 \+5 kg/);
  assert.doesNotMatch(gym.querySelector('.tw-fitness-compare').textContent, /65|90/);
  assert.equal(gym.querySelector('[data-action="fitness-history"]').dataset.locationFilter, JSON.stringify('公司健身房'));
  const unmarked = page.querySelector('[data-workout-entry="unmarked-new"]');
  assert.equal(unmarked.querySelector('[data-workout-location]').textContent, '未标记地点');
  assert.match(unmarked.querySelector('.tw-fitness-compare').textContent, /最高重量 \+3 kg/);
  assert.equal(unmarked.querySelector('[data-action="fitness-history"]').dataset.locationFilter, JSON.stringify(''));
});

test('location filter encoding distinguishes all, unmarked and user-entered names without sentinel collisions', () => {
  assert.equal(fitness.locationFilterValue(undefined), '');
  assert.equal(fitness.locationFromFilterValue(''), undefined);
  assert.equal(fitness.locationFilterValue(''), '""');
  assert.equal(fitness.locationFromFilterValue('""'), '');
  for (const name of ['公司健身房', '全部地点', '未标记地点', 'all', '""', '<家里>']) {
    assert.equal(fitness.locationFromFilterValue(fitness.locationFilterValue(name)), name);
    assert.notEqual(fitness.locationFilterValue(name), '');
  }
  for (const invalid of ['null', '0', '{}', '[]', 'bad', '"第一行\\n第二行"']) assert.throws(() => fitness.locationFromFilterValue(invalid));
});

test('history filters rows and max weight by location and keeps actor-wide location options across exercises', () => {
  const full = locationModel();
  const company = dom(fitness.html(full, { ...options, view: 'history', exerciseId: exercise.id, location: '公司健身房' }));
  assert.deepEqual([...company.querySelectorAll('[data-workout-entry]')].map(node => node.dataset.workoutEntry), ['gym-a-new', 'gym-a-old']);
  assert.match(company.querySelector('.tw-fitness-peak').textContent, /25 kg/);
  assert.doesNotMatch(company.querySelector('.tw-fitness-peak').textContent, /90|500/);
  assert.equal(company.querySelector('#tw-fitness-location-filter').value, JSON.stringify('公司健身房'));
  const choices = [...company.querySelectorAll('#tw-fitness-location-filter option')].map(option => option.value);
  assert.ok(choices.includes(''));
  assert.ok(choices.includes(JSON.stringify('')));
  assert.ok(choices.includes(JSON.stringify('家里')), 'a location from another action remains available');
  assert.ok(!choices.includes(JSON.stringify('PARTNER_PRIVATE_LOCATION')));
  assert.ok(!choices.includes(JSON.stringify('REMOVED_PRIVATE_LOCATION')));
  const unmarked = dom(fitness.html(full, { ...options, view: 'history', exerciseId: exercise.id, location: '' }));
  assert.deepEqual([...unmarked.querySelectorAll('[data-workout-entry]')].map(node => node.dataset.workoutEntry), ['unmarked-new', 'unmarked-old']);
  assert.match(unmarked.querySelector('.tw-fitness-peak').textContent, /15 kg/);
  const all = dom(fitness.html(full, { ...options, view: 'history', exerciseId: exercise.id, location: undefined }));
  assert.equal(all.querySelectorAll('[data-workout-entry]').length, 5);
  assert.equal(all.querySelector('#tw-fitness-location-filter').selectedOptions[0].textContent, '全部地点');
  for (const page of [company, unmarked, all]) assert.equal(page.querySelector('.tw-fitness-location-scope'), null);
  assert.match(all.querySelector('.tw-fitness-history-summary .tw-fitness-compare').textContent, /最高重量 \+3 kg/, 'latest summary compares unmarked to unmarked rather than latest other-location save');
});

test('workout forms show the selected day’s place without an input and recall only that day’s location', () => {
  const source = locationModel();
  const full = {
    ...source,
    workoutEntries: source.workoutEntries.filter(item => ['unmarked-old', 'gym-a-old', 'gym-b', 'partner-private'].includes(item.id)),
    workoutDays: [{ id: `workoutday:A:${TODAY}`, owner: 'A', date: TODAY, location: '公司健身房' }]
  };
  const form = dom(fitness.formHTML(null, { ...options, model: full, exerciseId: exercise.id, location: '另一家健身房' }));
  assert.equal(form.querySelector('[name="location"]'), null);
  assert.equal(form.querySelector('#tw-workout-day-location').textContent, '公司健身房');
  assert.equal(form.querySelector('[name="weight0"]').value, '20');
  assertSetTable(form.querySelector('#tw-workout-preview'), [{ weight: 20, reps: 10 }, { weight: 20, reps: 10 }, { weight: 20, reps: 10 }]);
  assert.match(form.querySelector('#tw-workout-preview').textContent, /同地点上次/);
  assert.match(form.querySelector('#tw-workout-preview').textContent, /公司健身房/);
  assert.match(form.body.textContent, /在每日训练中统一设置/);
  const newLocation = { ...full, workoutDays: [{ owner: 'A', date: TODAY, location: '新健身房' }] };
  const unfamiliar = dom(fitness.formHTML(null, { ...options, model: newLocation, exerciseId: exercise.id, location: '公司健身房' }));
  assert.equal(unfamiliar.querySelector('#tw-workout-day-location').textContent, '新健身房');
  assert.equal(unfamiliar.querySelector('[name="weight0"]').value, '');
  assert.equal(unfamiliar.querySelector('#tw-workout-preview .tw-fitness-sets-table'), null);
  const legacy = dom(fitness.formHTML(source.workoutEntries[0], { ...options, model: full, location: '公司健身房' }));
  assert.equal(legacy.querySelector('#tw-workout-day-location').textContent, '未设置当天地点');
  const payload = Object.fromEntries([...form.querySelectorAll('[name]')].map(element => [element.name, element.value]));
  assert.equal(Object.hasOwn(fitness.readForm(payload, { today: TODAY }), 'location'), false, 'the new action form does not submit a per-action place');
});

test('readForm normalizes optional single-line locations and leaves legacy callers unchanged', () => {
  const fields = { date: TODAY, exerciseId: exercise.id, weight0: '20', reps0: '8', note: '' };
  assert.equal(Object.hasOwn(fitness.readForm(fields, { today: TODAY }), 'location'), false);
  assert.equal(fitness.readForm({ ...fields, location: '  家里  ' }, { today: TODAY }).location, '家里');
  assert.equal(fitness.readForm({ ...fields, location: '   ' }, { today: TODAY }).location, '');
  assert.equal(fitness.readForm({ ...fields, location: '地'.repeat(80) }, { today: TODAY }).location.length, 80);
  for (const location of [undefined, null, 7, '地'.repeat(81), '家\n里', '家\r里', '家\t里', '家\u0000里', '家\u007f里', '家\u0080里', '家\u009f里', '家\u2028里']) assert.throws(() => fitness.readForm({ ...fields, location }, { today: TODAY }));
});

test('workout pages, prefills and location suggestions never expose the other actor’s personal history', () => {
  const full = locationModel();
  for (const view of ['daily', 'exercises', 'history']) {
    const page = dom(fitness.html(full, { ...options, owner: 'B', view }));
    assert.doesNotMatch(page.body.textContent, /PARTNER_PRIVATE/);
    assert.equal(page.querySelector('[data-action="fitness-owner"]'), null);
    assert.equal(page.querySelector('[data-workout-entry="partner-private"]'), null);
    if (view === 'exercises') assert.ok(page.querySelector('[data-exercise-id="exercise:row"]'), 'shared exercises created by the other member remain available');
  }
  const form = dom(fitness.formHTML(null, { ...options, owner: 'B', model: full, exerciseId: exercise.id }));
  assert.doesNotMatch(form.body.textContent, /PARTNER_PRIVATE/);
  const day = dom(fitness.dayFormHTML(full, options));
  assert.ok(![...day.querySelectorAll('#tw-workout-day-locations option')].map(option => option.value).some(value => /PARTNER_PRIVATE/.test(value)));
  assert.equal(fitness.formHTML(full.workoutEntries.find(item => item.owner === 'B'), { ...options, model: full }), '');
  const preview = dom(fitness.workoutPreviewHTML(full, { date: TODAY, exerciseId: exercise.id, location: 'PARTNER_PRIVATE_LOCATION', weight0: '1', reps0: '1' }, { ...options, owner: 'B' }));
  assert.ok(![...preview.querySelectorAll('.tw-fitness-sets-table td')].some(cell => cell.textContent === '500'), 'an owner override cannot retrieve the other actor’s same-location reference');
  const partner = dom(fitness.html(full, { ...options, actor: 'B', owner: 'A', view: 'history' }));
  assert.equal(partner.querySelectorAll('[data-workout-entry]').length, 1);
  assert.equal(partner.querySelector('[data-workout-entry]').dataset.workoutEntry, 'partner-private');
  assert.doesNotMatch(partner.querySelector('#tw-fitness-location-filter').textContent, /公司健身房|社区健身房|家里/);
});

test('location text is escaped in cards, filter values, suggestions and form references', () => {
  const location = '\"><img src=x onerror=alert(1)>';
  const malicious = { exercises: [exercise], workoutEntries: [entry('place-attack', TODAY, 20, { location })] };
  const outputs = [
    fitness.html(malicious, options),
    fitness.html(malicious, { ...options, view: 'history', location }),
    fitness.html(malicious, { ...options, view: 'exercises' }),
    fitness.formHTML(null, { ...options, model: malicious, exerciseId: exercise.id, location }),
    fitness.dayFormHTML(malicious, options),
    fitness.workoutPreviewHTML(malicious, { date: TODAY, exerciseId: exercise.id, location }, options)
  ];
  for (const output of outputs) assert.equal(dom(output).querySelector('img,[onerror]'), null);
  const form = dom(outputs[3]);
  assert.equal(form.querySelector('[name="location"]'), null);
  assert.equal(form.querySelector('#tw-workout-day-location').textContent, location);
  const dayForm = dom(outputs[4]);
  assert.equal(dayForm.querySelector('[name="location"]').value, location);
  assert.equal(dayForm.querySelector('#tw-workout-day-locations option').value, location);
  const history = dom(outputs[1]);
  assert.equal(fitness.locationFromFilterValue(history.querySelector('#tw-fitness-location-filter').value), location);
});

test('day location prefers explicit daily metadata, otherwise infers only a consistent own legacy location', () => {
  const consistent = {
    workoutEntries: [
      entry('one', TODAY, 20, { location: ' 公司健身房 ' }),
      entry('two', TODAY, 10, { exerciseId: 'exercise:row', location: '公司健身房' }),
      entry('other-day', '2026-11-09', 30, { location: '家里' }),
      entry('partner', TODAY, 100, { owner: 'B', location: '对方地点' }),
      entry('removed', TODAY, 100, { location: '已移除地点', deletedAt: TODAY })
    ]
  };
  assert.equal(fitness.dayLocation(consistent, 'A', TODAY), '公司健身房');
  assert.equal(fitness.dayLocationConflict(consistent, 'A', TODAY), false);
  assert.equal(fitness.dayLocation(consistent, 'B', TODAY), '对方地点');
  assert.equal(fitness.dayLocation(consistent, 'A', '2026-10-01'), '');
  const mixed = { ...consistent, workoutEntries: [...consistent.workoutEntries, entry('different', TODAY, 10, { location: '家里' })] };
  assert.equal(fitness.dayLocation(mixed, 'A', TODAY), '');
  assert.equal(fitness.dayLocationConflict(mixed, 'A', TODAY), true);
  const selected = { ...mixed, workoutDays: [{ owner: 'A', date: TODAY, location: '新地点' }, { owner: 'B', date: TODAY, location: '独立地点' }] };
  const before = structuredClone(selected);
  assert.equal(fitness.dayLocation(selected, 'A', TODAY), '新地点');
  assert.equal(fitness.dayLocation(selected, 'B', TODAY), '独立地点');
  assert.equal(fitness.dayLocationConflict(selected, 'A', TODAY), false);
  const cleared = { ...selected, workoutDays: [{ owner: 'A', date: TODAY, location: '' }] };
  assert.equal(fitness.dayLocation(cleared, 'A', TODAY), '', 'an explicitly cleared day never falls back to old action locations');
  assert.equal(fitness.dayLocationConflict(cleared, 'A', TODAY), false);
  assert.deepEqual(selected, before);
});

test('daily page sets a place once and daily form reuses private places saved before any actions', () => {
  const full = locationModel();
  full.workoutDays = [
    { owner: 'A', date: '2026-11-08', location: '未记动作的健身房' },
    { owner: 'A', date: TODAY, location: '公司健身房' },
    { owner: 'B', date: '2026-11-08', location: 'PARTNER_DAILY_PLACE' }
  ];
  const page = dom(fitness.html(full, options));
  assert.equal(page.querySelector('#tw-fitness-day-location').textContent, '公司健身房');
  assert.equal(page.querySelector('[data-action="workout-day-location"]').dataset.date, TODAY);
  assert.equal(page.querySelector('.tw-fitness-day-place p'), null);
  const form = dom(fitness.dayFormHTML(full, { ...options, owner: 'B' }));
  assert.equal(form.querySelector('#tw-workout-day-form [name="date"]').type, 'hidden');
  assert.equal(form.querySelector('[name="date"]').value, TODAY);
  assert.equal(form.querySelector('[name="location"]').value, '公司健身房');
  assert.equal(form.querySelector('[name="location"]').required, false);
  assert.equal(form.querySelector('[type="submit"]').textContent, '保存当天地点');
  const suggestions = [...form.querySelectorAll('#tw-workout-day-locations option')].map(option => option.value);
  assert.ok(suggestions.includes('未记动作的健身房'));
  assert.ok(!suggestions.some(value => /PARTNER/.test(value)));
  assert.match(form.body.textContent, /同步当天所有动作/);
  const history = dom(fitness.html(full, { ...options, view: 'history' }));
  assert.ok([...history.querySelectorAll('#tw-fitness-location-filter option')].some(option => option.value === JSON.stringify('未记动作的健身房')));
  const conflict = dom(fitness.html(locationModel(), options));
  assert.match(conflict.querySelector('.tw-fitness-day-place').textContent, /旧记录包含多个地点/);
});

test('daily metadata governs old record labels, location filters and strict same-place comparisons', () => {
  const full = locationModel();
  full.workoutDays = [{ owner: 'A', date: TODAY, location: '统一地点' }, { owner: 'A', date: '2026-11-01', location: '统一地点' }];
  assert.equal(fitness.latestEntry(full, 'A', exercise.id, { location: '统一地点' }).id, 'unmarked-new');
  assert.equal(fitness.latestEntry(full, 'A', exercise.id, { location: '公司健身房' }), null);
  const page = dom(fitness.html(full, options));
  const action = page.querySelector('[data-workout-entry="gym-a-new"]');
  assert.equal(action.querySelector('[data-workout-location]').textContent, '统一地点');
  assert.match(action.querySelector('.tw-fitness-compare').textContent, /最高重量 \+5 kg/);
  assert.equal(action.querySelector('[data-action="fitness-history"]').dataset.locationFilter, JSON.stringify('统一地点'));
  const history = dom(fitness.html(full, { ...options, view: 'history', exerciseId: exercise.id, location: '统一地点' }));
  assert.deepEqual([...history.querySelectorAll('[data-workout-entry]')].map(node => node.dataset.workoutEntry), ['unmarked-new', 'gym-a-new', 'gym-a-old']);
  assert.match(history.querySelector('.tw-fitness-peak').textContent, /25 kg/);
});

test('reference uses the chosen date’s place and invalid dates never retrieve a recent workout', () => {
  const full = locationModel();
  full.workoutDays = [{ owner: 'A', date: TODAY, location: '公司健身房' }];
  const fields = { date: TODAY, exerciseId: exercise.id, location: '社区健身房' };
  const earlier = dom(fitness.workoutPreviewHTML(full, fields, { ...options, excludeId: 'unmarked-new' }));
  assertSetTable(earlier, [{ weight: 25, reps: 10 }, { weight: 25, reps: 10 }, { weight: 25, reps: 10 }]);
  assert.equal(earlier.querySelector('[data-workout-location]').textContent, '公司健身房');
  for (const date of ['', undefined, '2026-02-29', '2026-11-11']) {
    const invalid = dom(fitness.workoutPreviewHTML(full, { ...fields, date }, options));
    assert.equal(invalid.querySelector('.tw-fitness-sets-table'), null);
    assert.match(invalid.body.textContent, /请选择.*有效训练日期/);
  }
});

test('daily form parser validates the same optional location rules and actual completed dates', () => {
  assert.deepEqual(fitness.readDayForm({ date: TODAY, location: '  公司健身房  ' }, { today: TODAY }), { date: TODAY, location: '公司健身房' });
  assert.deepEqual(fitness.readDayForm({ date: TODAY, location: '' }, { today: TODAY }), { date: TODAY, location: '' });
  for (const date of ['', '2026-02-29', '2026-11-11', '2200-01-01']) assert.throws(() => fitness.readDayForm({ date, location: '公司' }, { today: TODAY }));
  for (const location of [undefined, null, '家\n里', '家\u0080里', '地'.repeat(81)]) assert.throws(() => fitness.readDayForm({ date: TODAY, location }, { today: TODAY }));
});
