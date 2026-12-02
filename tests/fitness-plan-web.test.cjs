'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { webUI, seed } = require('./helpers/web-ui.cjs');

const TODAY = '2026-11-05';
const YESTERDAY = '2026-11-04';
const TEMPLATE_NAME = '下肢与背部';
const LOCATION = '公司健身房';
const LAST_SETS = [{ weight: 22.5, reps: 12 }, { weight: 30, reps: 8 }];
const TODAY_SETS = [{ weight: 25, reps: 10 }, { weight: 32.5, reps: 6 }];
const templateForm = '#tw-workout-template-form';
const selectForm = '#tw-workout-plan-select-form';
const replaceForm = '#tw-workout-plan-replace-form';
const workoutForm = '#tw-workout-form';
const exerciseForm = '#tw-exercise-form';
const newExercise = '+new-exercise';

function fixture() {
  const source = seed();
  for (const name of ['深蹲', '腿举', '坐姿划船', '高位下拉']) source.run('A', 'exercise.create', { name, note: '' });
  const [squat, legPress, row, pulldown] = source.model.exercises.map(exercise => exercise.id);
  source.run('A', 'workout.day.set', { date: TODAY, location: LOCATION });
  source.run('A', 'workout.day.set', { date: YESTERDAY, location: LOCATION });
  source.run('A', 'workout.create', { date: YESTERDAY, exerciseId: row, sets: LAST_SETS, note: '' });
  return { source, squat, legPress, row, pulldown };
}

function fill(ui, form, values) {
  for (const [name, value] of Object.entries(values)) {
    const field = ui.element(form).elements.namedItem(name);
    assert.ok(field, `missing field ${name} in ${form}`);
    field.value = String(value);
    field.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
    field.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  }
}

function searchExercises(ui, select, query) {
  const picker = select.closest('[data-searchable-select]');
  const input = picker.querySelector('[data-searchable-select-input]');
  input.focus();
  input.value = query;
  input.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
  return [...picker.querySelectorAll('[data-searchable-select-option]')].filter(option => !option.closest('[hidden]'));
}

async function submit(ui, form) {
  ui.element(form).dispatchEvent(new ui.window.Event('submit', { bubbles: true, cancelable: true }));
  await ui.settle();
}

const openFitness = ui => ui.click('[data-page="fitness"]');
const view = (ui, name) => ui.click(`[data-action="fitness-view"][data-view="${name}"]`);
const planAction = (action, item) => `[data-action="workout-plan-${action}"][data-item-id="${item.id}"]`;
const planDragHandle = item => `[data-workout-drag="plan"][data-item-id="${item.id}"]`;
const plan = ui => ui.model().workoutPlans.find(item => item.owner === 'A' && item.date === TODAY);
const displayedItems = ui => Array.from(ui.window.document.querySelectorAll('[data-workout-plan-item]'), node => node.dataset.workoutPlanItem);
const todayEntries = ui => ui.model().workoutEntries.filter(entry => entry.date === TODAY && !entry.deletedAt);
const setsInForm = ui => [...ui.element(workoutForm).querySelectorAll('[data-workout-set]')].map((_, index) => {
  const form = ui.element(workoutForm);
  return { weight: Number(form.elements.namedItem(`weight${index}`).value), reps: Number(form.elements.namedItem(`reps${index}`).value) };
});

function moveByPointer(ui, selector, toIndex, pointerType = 'mouse') {
  const handle = ui.element(selector);
  const source = handle.closest('[data-workout-drag-row]');
  const rows = [...source.parentElement.children].filter(row => row.matches('[data-workout-drag-row]'));
  const sourceIndex = rows.indexOf(source);
  const x = 115;
  rows.forEach((row, index) => {
    const top = 100 + index * 60;
    row.getBoundingClientRect = () => ({ x: 100, y: top, left: 100, right: 400, top, bottom: top + 60, width: 300, height: 60 });
  });
  const start = { x, y: source.getBoundingClientRect().top + 30, pointerType };
  const target = { x, y: rows[toIndex].getBoundingClientRect().top + (toIndex > sourceIndex ? 45 : 15), pointerType };
  ui.pointer(handle, 'pointerdown', start);
  ui.pointer(handle, 'pointermove', target);
  assert.ok(source.classList.contains('is-workout-dragging'));
  assert.ok(rows[toIndex].classList.contains(toIndex > sourceIndex ? 'is-workout-drop-after' : 'is-workout-drop-before'));
  return type => ui.pointer(handle, type, target);
}

test('a reusable template supplies today’s plan and a replacement saves independent sets in ordinary history', async t => {
  const { source, squat, legPress, row, pulldown } = fixture();
  const ui = await webUI(t, { model: source.model });
  await openFitness(ui);
  await view(ui, 'templates');
  await ui.click('[data-action="workout-template-new"]');
  fill(ui, templateForm, { name: ` ${TEMPLATE_NAME} `, exercise0: squat });
  await ui.click('[data-action="workout-template-add"]');
  await ui.click('[data-action="workout-template-add"]');
  const templateLeg = ui.element('#tw-workout-template-exercise-1');
  const legMatches = searchExercises(ui, templateLeg, '腿举').filter(option => [legPress, row, pulldown].includes(option.dataset.value));
  assert.deepEqual(legMatches.map(option => option.dataset.value), [legPress]);
  await ui.click(legMatches[0]);
  const templateBack = ui.element('#tw-workout-template-exercise-2');
  assert.ok(searchExercises(ui, templateBack, '').some(option => option.dataset.value === row), 'each template row filters independently');
  const backMatches = searchExercises(ui, templateBack, '下拉').filter(option => [legPress, row, pulldown].includes(option.dataset.value));
  assert.deepEqual(backMatches.map(option => option.dataset.value), [pulldown]);
  await ui.click(backMatches[0]);
  assert.equal(ui.query('[data-action="workout-template-move"]'), null);
  moveByPointer(ui, '[data-workout-drag="template"][data-index="0"]', 2)('pointerup');
  assert.deepEqual(ui.commands(), [], 'sorting a template draft leaves the server unchanged until save');
  await submit(ui, templateForm);

  const [template] = ui.model().workoutTemplates;
  assert.equal(template.owner, 'A');
  assert.equal(template.name, TEMPLATE_NAME);
  assert.deepEqual(template.exerciseIds, [legPress, pulldown, squat]);

  await view(ui, 'daily');
  assert.equal(ui.element(`${selectForm} select`).getAttribute('aria-label'), '选择训练模板');
  assert.doesNotMatch(ui.element(selectForm).textContent, /选择训练模板/);
  fill(ui, selectForm, { templateId: template.id });
  await submit(ui, selectForm);
  assert.deepEqual(todayEntries(ui), [], 'preselecting only creates the plan');
  const [first, middle, last] = plan(ui).items;
  assert.deepEqual(plan(ui).items.map(item => item.exerciseId), [legPress, pulldown, squat]);
  assert.deepEqual(displayedItems(ui), [first.id, middle.id, last.id]);
  assert.equal(ui.query('[data-action="workout-plan-move"]'), null);

  const moves = () => ui.commands().filter(command => command.type === 'workout.plan.move');
  moveByPointer(ui, planDragHandle(last), 0, 'touch')('pointercancel');
  assert.deepEqual(moves(), []);
  assert.deepEqual(displayedItems(ui), [first.id, middle.id, last.id]);
  assert.equal(ui.query('.is-workout-dragging'), null);
  const drop = moveByPointer(ui, planDragHandle(last), 0, 'touch');
  assert.deepEqual(moves(), [], 'drag preview does not write a command');
  drop('pointerup');
  await ui.settle();
  assert.deepEqual(moves().map(command => command.payload), [{ date: TODAY, itemId: last.id, toIndex: 0 }]);
  assert.deepEqual(plan(ui).items.map(item => item.id), [last.id, first.id, middle.id]);
  assert.deepEqual(displayedItems(ui), [last.id, first.id, middle.id]);
  await ui.click(planAction('replace', last));
  const replacement = ui.element('#tw-workout-replacement-exercise');
  const rowMatches = searchExercises(ui, replacement, '划船');
  assert.deepEqual(rowMatches.map(option => option.dataset.value), [row]);
  await ui.click(rowMatches[0]);
  await submit(ui, replaceForm);
  assert.deepEqual(plan(ui).items.map(item => item.exerciseId), [row, legPress, pulldown]);
  assert.deepEqual(ui.model().workoutTemplates[0].exerciseIds, [legPress, pulldown, squat]);

  await ui.click(planAction('log', last));
  assert.deepEqual(setsInForm(ui), LAST_SETS);
  fill(ui, workoutForm, { weight0: 25, reps0: 10, weight1: 32.5, reps1: 6, note: '完成两组' });
  await submit(ui, workoutForm);
  const [record] = todayEntries(ui);
  assert.deepEqual(record.sets, TODAY_SETS);
  assert.equal(record.exerciseId, row);
  assert.equal(record.location, LOCATION);
  assert.equal(plan(ui).items[0].entryId, record.id);
  assert.equal(ui.commands().at(-1).payload.planItemId, last.id);
  const completedHandle = ui.element(planDragHandle(last));
  completedHandle.focus();
  for (const key of [' ', 'ArrowDown', 'Enter']) {
    completedHandle.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  }
  await ui.settle();
  assert.deepEqual(moves().map(command => command.payload), [
    { date: TODAY, itemId: last.id, toIndex: 0 }, { date: TODAY, itemId: last.id, toIndex: 1 }
  ]);
  assert.deepEqual(plan(ui).items.map(item => item.id), [first.id, last.id, middle.id]);

  const reopened = await webUI(t, { model: ui.model() });
  await openFitness(reopened);
  assert.deepEqual(displayedItems(reopened), [first.id, last.id, middle.id]);
  assert.equal(reopened.query(planAction('log', last)), null);
  assert.ok(reopened.query(planAction('log', first)));
  const dailyRecord = `[data-workout-entry="${record.id}"]`;
  assert.match(reopened.element(dailyRecord).textContent, /完成两组/);
  await reopened.click(`[data-workout-plan-item="${last.id}"] [data-action="fitness-edit"]`);
  assert.deepEqual(setsInForm(reopened), TODAY_SETS);
  fill(reopened, workoutForm, { reps1: 7 });
  await submit(reopened, workoutForm);
  assert.equal(plan(reopened).items[1].entryId, record.id);
  await reopened.click(`${dailyRecord} [data-action="fitness-history"]`);
  assert.equal(reopened.window.document.querySelectorAll('[data-workout-entry]').length, 2);
  const sets = [...reopened.element(dailyRecord).querySelectorAll('tbody tr')].map(tr => [...tr.cells].map(td => Number(td.textContent.trim())));
  assert.deepEqual(sets, [[1, 25, 10], [2, 32.5, 7]]);

  const partner = await webUI(t, { model: reopened.model(), actor: 'B' });
  await openFitness(partner);
  assert.equal(partner.query(dailyRecord), null);
  assert.equal(partner.query(planAction('log', first)), null);
  await view(partner, 'templates');
  assert.doesNotMatch(partner.element('#tw-content').textContent, new RegExp(TEMPLATE_NAME));
});

test('retrying a lost plan logging receipt keeps it linked and preserves edits made after the first submission', async t => {
  const { source, squat } = fixture();
  const [template] = source.run('A', 'workout.template.create', { name: TEMPLATE_NAME, exerciseIds: [squat] }).workoutTemplates;
  source.run('A', 'workout.plan.select', { date: TODAY, templateId: template.id });
  let dropReceipt = true;
  const ui = await webUI(t, {
    model: source.model,
    async interceptRpc(request, invoke) {
      const result = await invoke();
      if (request.command?.type === 'workout.create' && dropReceipt) {
        dropReceipt = false;
        throw new Error('response lost');
      }
      return result;
    }
  });
  await openFitness(ui);
  const [item] = plan(ui).items;
  await ui.click(planAction('log', item));
  fill(ui, workoutForm, { weight0: 25, reps0: 10 });
  await submit(ui, workoutForm);
  const [saved] = todayEntries(ui);
  assert.deepEqual(saved.sets, [{ weight: 25, reps: 10 }]);
  await ui.click('[data-action="workout-add-set"]');
  fill(ui, workoutForm, { reps0: 9, weight1: 27.5, reps1: 7 });
  await ui.click('#tw-editor-notice [data-action="retry-save"]');

  const attempts = ui.commands().filter(command => command.type === 'workout.create');
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], attempts[0]);
  const edited = [{ weight: 25, reps: 9 }, { weight: 27.5, reps: 7 }];
  assert.deepEqual(setsInForm(ui), edited);
  await submit(ui, workoutForm);

  assert.equal(todayEntries(ui).length, 1);
  assert.deepEqual(todayEntries(ui)[0].sets, edited);
  assert.equal(plan(ui).items[0].entryId, saved.id);
  assert.equal(ui.commands().at(-1).type, 'workout.update');
  assert.equal(ui.commands().at(-1).payload.entryId, saved.id);
  assert.equal(ui.query(planAction('log', item)), null);
});

test('a template can add exercises from an empty library and restore the name and action order after cancel or save', async t => {
  const ui = await webUI(t);
  await openFitness(ui);
  await view(ui, 'templates');
  await ui.click('[data-action="workout-template-new"]');
  fill(ui, templateForm, { name: TEMPLATE_NAME, exercise0: newExercise });
  fill(ui, exerciseForm, { name: '坐姿推胸', note: '调低靠背' });
  await submit(ui, exerciseForm);

  const [first] = ui.model().exercises;
  assert.equal(first.name, '坐姿推胸');
  assert.equal(first.note, '调低靠背');
  assert.equal(ui.element(`${templateForm} [name="name"]`).value, TEMPLATE_NAME);
  assert.equal(ui.element(`${templateForm} [name="exercise0"]`).value, first.id);
  assert.deepEqual(ui.commands().map(command => command.type), ['exercise.create']);

  await ui.click('[data-action="workout-template-add"]');
  await ui.click('[data-action="workout-template-add"]');
  fill(ui, templateForm, { exercise1: first.id, exercise2: first.id });
  fill(ui, templateForm, { exercise1: newExercise });
  fill(ui, exerciseForm, { name: '暂不保存的动作' });
  await ui.click('[data-action="workout-return-template"]');
  assert.equal(ui.element(`${templateForm} [name="name"]`).value, TEMPLATE_NAME);
  assert.deepEqual([...ui.element(templateForm).querySelectorAll('select')].map(field => field.value), [first.id, first.id, first.id]);
  assert.equal(ui.model().exercises.length, 1);

  fill(ui, templateForm, { exercise1: newExercise });
  fill(ui, exerciseForm, { name: '单臂哑铃划船', note: '左右各做一组' });
  await submit(ui, exerciseForm);
  const [, second] = ui.model().exercises;
  assert.equal(second.name, '单臂哑铃划船');
  assert.deepEqual([...ui.element(templateForm).querySelectorAll('select')].map(field => field.value), [first.id, second.id, first.id]);
  await submit(ui, templateForm);

  const [template] = ui.model().workoutTemplates;
  assert.equal(template.name, TEMPLATE_NAME);
  assert.deepEqual(template.exerciseIds, [first.id, second.id, first.id]);
});

test('an uncertain exercise save can be reconciled from the template editor without duplicating the action', async t => {
  const { source, squat } = fixture();
  let dropReceipt = true;
  const ui = await webUI(t, {
    model: source.model,
    async interceptRpc(request, invoke) {
      const result = await invoke();
      if (request.command?.type === 'exercise.create' && dropReceipt) {
        dropReceipt = false;
        throw new Error('response lost');
      }
      return result;
    }
  });
  await openFitness(ui);
  await view(ui, 'templates');
  await ui.click('[data-action="workout-template-new"]');
  fill(ui, templateForm, { name: TEMPLATE_NAME, exercise0: squat });
  await ui.click('[data-action="workout-template-add"]');
  fill(ui, templateForm, { exercise1: newExercise });
  fill(ui, exerciseForm, { name: '杠铃臀推', note: '垫子放在杠中央' });
  await submit(ui, exerciseForm);
  await ui.click('#tw-editor-notice [data-action="retry-save"]');

  const attempts = ui.commands().filter(command => command.type === 'exercise.create');
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], attempts[0]);
  const added = ui.model().exercises.filter(exercise => exercise.name === '杠铃臀推');
  assert.equal(added.length, 1);
  assert.equal(ui.element(`${templateForm} [name="name"]`).value, TEMPLATE_NAME);
  assert.deepEqual([...ui.element(templateForm).querySelectorAll('select')].map(field => field.value), [squat, added[0].id]);
  await submit(ui, templateForm);
  assert.deepEqual(ui.model().workoutTemplates[0].exerciseIds, [squat, added[0].id]);
});

test('independent rep targets follow their template rows and prefill a plan record without changing its target', async t => {
  const { source, squat, row } = fixture();
  const samePlaceDate = '2026-11-03';
  const samePlaceSets = [{ weight: 20, reps: 16 }, { weight: 27.5, reps: 5 }];
  source.run('A', 'workout.day.set', { date: samePlaceDate, location: LOCATION });
  source.run('A', 'workout.create', { date: samePlaceDate, exerciseId: row, sets: samePlaceSets });
  source.run('A', 'workout.day.set', { date: YESTERDAY, location: '另一家健身房' });
  const ui = await webUI(t, { model: source.model });
  const rowTarget = { sets: 3, reps: 12, repsBySet: [12, 10, 8] };
  const pressTarget = { sets: 2, reps: 8 };
  const value = (form, field) => ui.element(form).elements.namedItem(field).value;
  const repsForRow = rowIndex => [...ui.element(templateForm).querySelectorAll(`[name^="targetRep${rowIndex}_"]:enabled`)].map(field => field.value);

  await openFitness(ui);
  await view(ui, 'templates');
  await ui.click('[data-action="workout-template-new"]');
  fill(ui, templateForm, { name: TEMPLATE_NAME, exercise0: row, targetSets0: 3, targetRep0_0: 12, targetRep0_2: 8 });
  await ui.click('[data-action="workout-template-add"]');
  fill(ui, templateForm, { exercise1: squat });
  await ui.click('[data-action="workout-template-add"]');
  fill(ui, templateForm, { targetSets2: 2, targetRep2_0: 8, targetRep2_1: 8, exercise2: newExercise });
  fill(ui, exerciseForm, { name: '坐姿推胸' });
  await submit(ui, exerciseForm);

  const press = ui.model().exercises.find(exercise => exercise.name === '坐姿推胸');
  assert.equal(value(templateForm, 'targetSets0'), '3');
  assert.deepEqual(repsForRow(0), ['12', '', '8']);
  assert.equal(value(templateForm, 'exercise2'), press.id);
  assert.equal(value(templateForm, 'targetSets2'), '2');
  assert.deepEqual(repsForRow(2), ['8', '8']);
  await submit(ui, templateForm);
  assert.equal(ui.model().workoutTemplates?.length || 0, 0, 'a target with a missing set cannot be saved');
  fill(ui, templateForm, { targetRep0_1: 10, targetSets0: 4 });
  assert.deepEqual(repsForRow(0), ['12', '10', '8', '']);
  fill(ui, templateForm, { targetRep0_3: 6, targetSets0: 3 });
  assert.deepEqual(repsForRow(0), ['12', '10', '8']);
  fill(ui, templateForm, { targetSets0: 4 });
  assert.deepEqual(repsForRow(0), ['12', '10', '8', '6']);
  fill(ui, templateForm, { targetSets0: 3 });
  assert.deepEqual(repsForRow(0), ['12', '10', '8']);
  moveByPointer(ui, '[data-workout-drag="template"][data-index="0"]', 2)('pointerup');
  assert.deepEqual(repsForRow(2), ['12', '10', '8']);
  await submit(ui, templateForm);

  const [template] = ui.model().workoutTemplates;
  assert.deepEqual(template.exerciseIds, [squat, press.id, row]);
  assert.deepEqual(template.targets, [null, pressTarget, rowTarget]);
  await view(ui, 'daily');
  fill(ui, selectForm, { templateId: template.id });
  await submit(ui, selectForm);
  assert.deepEqual(plan(ui).items.map(item => item.target ?? null), [null, pressTarget, rowTarget]);
  const plannedRow = plan(ui).items[2];
  assert.match(ui.element(`[data-workout-plan-item="${plannedRow.id}"]`).textContent, /12[\s\S]*10[\s\S]*8/);

  await ui.click(planAction('log', plannedRow));
  assert.equal(ui.element(workoutForm).querySelectorAll('[data-workout-set]').length, 3);
  assert.deepEqual([0, 1, 2].map(index => value(workoutForm, `weight${index}`)), ['20', '27.5', '']);
  assert.deepEqual([0, 1, 2].map(index => value(workoutForm, `reps${index}`)), ['12', '10', '8']);
  fill(ui, workoutForm, { reps0: 14, reps1: 12, weight2: 25, reps2: 11 });
  await submit(ui, workoutForm);
  assert.deepEqual(todayEntries(ui)[0].sets, [{ weight: 20, reps: 14 }, { weight: 27.5, reps: 12 }, { weight: 25, reps: 11 }]);
  assert.deepEqual(plan(ui).items[2].target, rowTarget);
  assert.deepEqual(ui.model().workoutTemplates[0].targets, [null, pressTarget, rowTarget]);

  await view(ui, 'templates');
  await ui.click('[data-action="workout-template-edit"]');
  assert.equal(value(templateForm, 'targetSets2'), '3');
  assert.deepEqual(repsForRow(2), ['12', '10', '8']);
  fill(ui, templateForm, { targetSets2: '' });
  assert.deepEqual(repsForRow(2), []);
  await submit(ui, templateForm);
  assert.deepEqual(ui.model().workoutTemplates[0].targets, [null, pressTarget, null]);
  assert.deepEqual(plan(ui).items[2].target, rowTarget, 'an applied plan retains the target set before training');
});

test('an existing uniform template target can be edited per set', async t => {
  const { source, squat } = fixture();
  const [template] = source.run('A', 'workout.template.create', {
    name: TEMPLATE_NAME, exerciseIds: [squat], targets: [{ sets: 3, reps: 12 }],
  }).workoutTemplates;
  const ui = await webUI(t, { model: source.model });
  await openFitness(ui);
  await view(ui, 'templates');
  await ui.click('[data-action="workout-template-edit"]');
  const reps = () => [...ui.element(templateForm).querySelectorAll('[name^="targetRep0_"]')].map(field => field.value);
  assert.deepEqual(reps(), ['12', '12', '12']);
  fill(ui, templateForm, { targetRep0_1: 10, targetRep0_2: 8 });
  await submit(ui, templateForm);
  const [updated] = ui.model().workoutTemplates;
  assert.equal(updated.id, template.id);
  assert.deepEqual(updated.targets, [{ sets: 3, reps: 12, repsBySet: [12, 10, 8] }]);
});

test('reconciling a lost template receipt retains newer per-set edits', async t => {
  const { source, squat } = fixture();
  let dropReceipt = true;
  const ui = await webUI(t, {
    model: source.model,
    async interceptRpc(request, invoke) {
      const result = await invoke();
      if (request.command?.type === 'workout.template.create' && dropReceipt) {
        dropReceipt = false;
        throw new Error('response lost');
      }
      return result;
    },
  });
  await openFitness(ui);
  await view(ui, 'templates');
  await ui.click('[data-action="workout-template-new"]');
  fill(ui, templateForm, {
    name: TEMPLATE_NAME, exercise0: squat, targetSets0: 3, targetRep0_0: 12, targetRep0_1: 12, targetRep0_2: 12,
  });
  await submit(ui, templateForm);
  const [created] = ui.model().workoutTemplates;
  assert.deepEqual(created.targets, [{ sets: 3, reps: 12 }]);

  fill(ui, templateForm, { targetRep0_1: 10, targetRep0_2: 8 });
  await ui.click('#tw-editor-notice [data-action="retry-save"]');
  const attempts = ui.commands().filter(command => command.type === 'workout.template.create');
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], attempts[0]);
  assert.deepEqual([0, 1, 2].map(index => ui.element(templateForm).elements.namedItem(`targetRep0_${index}`).value), ['12', '10', '8']);
  await submit(ui, templateForm);

  assert.equal(ui.commands().at(-1).type, 'workout.template.update');
  assert.equal(ui.model().workoutTemplates.length, 1);
  const [updated] = ui.model().workoutTemplates;
  assert.equal(updated.id, created.id);
  assert.deepEqual(updated.targets, [{ sets: 3, reps: 12, repsBySet: [12, 10, 8] }]);
});
