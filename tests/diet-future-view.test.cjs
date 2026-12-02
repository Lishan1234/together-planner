'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {JSDOM} = require('jsdom');
const Diet = require('../apps/web/diet.js');

const TODAY = '2026-11-09';
const TOMORROW = '2026-11-10';
const food = {id:'food:rice', name:'米饭', unit:'克', baseAmount:100, servingAmount:100, carbs:23, protein:3, fat:2};
const options = {actor:'A', owner:'A', today:TODAY};
function documentFor(t, html) {
  const dom = new JSDOM(html);
  t.after(() => dom.window.close());
  return dom.window.document;
}

test('diet exports a strict calendar validator covering 1900 through 2199', () => {
  for (const date of ['1900-01-01', '2000-02-29', '2024-02-29', TOMORROW, '2199-12-31']) assert.equal(Diet.validDate(date), true, date);
  for (const date of ['', null, undefined, 20261110, '1899-12-31', '2200-01-01', '1900-02-29', '2026-02-29', '2026-04-31', '2026-11-31', '2026-1-01', '2026-11-10T00:00:00Z']) assert.equal(Diet.validDate(date), false, String(date));
});

test('tomorrow stays selected and offers planning actions without changing today', t => {
  const document = documentFor(t, Diet.html({foods:[food]}, {...options, date:TOMORROW}));
  const date = document.querySelector('#tw-diet-date');
  assert.equal(date.value, TOMORROW);
  assert.equal(date.min, '1900-01-01');
  assert.equal(date.max, '2199-12-31');
  assert.equal(document.querySelector('#tw-diet-heading').textContent, '明天饮食计划');
  assert.equal(document.querySelector('.tw-diet-empty h4').textContent, '暂无计划');
  assert.match(document.querySelector('[data-action="diet-add"]').textContent, /安排食物/);
  assert.equal(document.querySelector('[data-action="diet-day"][data-offset="1"]').disabled, false);
  assert.equal(document.querySelector('[data-action="diet-today"]').disabled, false);
});

test('future plans keep their nutrition and target snapshot while describing arranged amounts', t => {
  const model = {foods:[food], dietEntries:[{id:'entry:tomorrow', owner:'A', date:TOMORROW, foodId:food.id, quantity:2}], dietDayGoals:[{owner:'A', date:TOMORROW, goalId:'goal:usual', goalSnapshot:{name:'日常', calories:1000, carbs:150, protein:80, fat:40}}]};
  const document = documentFor(t, Diet.html(model, {...options, date:TOMORROW}));
  assert.equal(document.querySelector('#tw-diet-total').textContent, '244');
  assert.equal(document.querySelector('[data-diet-macro="carbs"]').textContent, '46');
  assert.equal(document.querySelectorAll('[data-diet-entry]').length, 1);
  assert.equal(document.querySelector('#tw-diet-goal').value, 'goal:usual');
  assert.match(document.querySelector('.tw-diet-metrics').getAttribute('aria-label'), /已安排/);
  for (const metric of document.querySelectorAll('[data-diet-progress]')) {
    assert.match(metric.title, /已安排/);
    assert.doesNotMatch(metric.title, /已摄入/);
    assert.match(metric.querySelector('[role="progressbar"]').getAttribute('aria-valuetext'), /已安排/);
  }
  assert.match(document.querySelector('.tw-diet-entry-table').getAttribute('aria-label'), /安排/);
  const tomorrowBar = [...document.querySelectorAll('.tw-diet-bar-item')].find(bar => bar.getAttribute('aria-label').startsWith(TOMORROW));
  assert.match(tomorrowBar.getAttribute('aria-label'), /已安排 244 kcal/);
});

test('future date navigation allows the full range and stops at each boundary', t => {
  for (const [date, heading, previousDisabled, nextDisabled] of [
    ['1900-01-01', '当天饮食记录', true, false],
    [TODAY, '今天吃了什么', false, false],
    ['2026-11-11', '当天饮食计划', false, false],
    ['2199-12-31', '当天饮食计划', false, true]
  ]) {
    const document = documentFor(t, Diet.html({}, {...options, date}));
    assert.equal(document.querySelector('#tw-diet-date').value, date);
    assert.equal(document.querySelector('#tw-diet-heading').textContent, heading);
    assert.equal(document.querySelector('[data-offset="-1"]').disabled, previousDisabled);
    assert.equal(document.querySelector('[data-offset="1"]').disabled, nextDisabled);
  }
  const yearChange = documentFor(t, Diet.html({}, {...options, today:'2026-12-31', date:'2027-01-01'}));
  assert.equal(yearChange.querySelector('#tw-diet-heading').textContent, '明天饮食计划');
});

test('new and existing future entries retain the date with neutral serving labels', t => {
  for (const entry of [null, {id:'entry:tomorrow', date:TOMORROW, foodId:food.id, quantity:2}]) {
    const document = documentFor(t, Diet.formHTML(entry, {...options, date:TOMORROW, foods:[food]}));
    const form = document.querySelector('#tw-diet-form');
    const input = form.elements.namedItem('date');
    assert.equal(input.value, TOMORROW);
    assert.equal(input.min, '1900-01-01');
    assert.equal(input.max, '2199-12-31');
    assert.equal(form.checkValidity(), true);
    input.value = '2199-12-31';
    assert.equal(input.checkValidity(), true);
    input.value = '2200-01-01';
    assert.equal(input.checkValidity(), false);
    assert.match(form.elements.namedItem('quantity').closest('label').textContent, /食用份数/);
    assert.equal(form.querySelector('[type="submit"]').textContent, '保存计划');
  }
});

test('today and previous dates preserve recorded-intake wording and invalid dates fall back safely', t => {
  for (const date of [TODAY, '2026-11-08']) {
    const model = {dietDayGoals:[{owner:'A', date, goalId:'goal:usual', goalSnapshot:{name:'日常', calories:1000, carbs:150, protein:80, fat:40}}]};
    const document = documentFor(t, Diet.html(model, {...options, date}));
    assert.match(document.querySelector('[data-diet-progress="calories"]').title, /已摄入/);
    assert.equal(document.querySelector('.tw-diet-empty h4').textContent, '暂无记录');
    assert.match(document.querySelector('[data-action="diet-add"]').textContent, /记录食物/);
  }
  for (const date of ['2026-02-29', '2200-01-01']) {
    const document = documentFor(t, Diet.html({}, {...options, date}));
    assert.equal(document.querySelector('#tw-diet-date').value, TODAY);
  }
});

test('members can select either daily diet while only their own records remain editable', t => {
  const model = {
    foods:[food],
    dietEntries:[{id:'diet-a', owner:'A', date:TODAY, foodId:food.id, quantity:1}, {id:'diet-b', owner:'B', date:TODAY, foodId:food.id, quantity:2}],
    dietGoals:[{id:'goal-a', owner:'A', name:'A目标', calories:1000, carbs:150, protein:80, fat:40}, {id:'goal-b', owner:'B', name:'B目标', calories:2000, carbs:250, protein:100, fat:60}]
  };
  const other = documentFor(t, Diet.html(model, {...options, owner:'B', date:TODAY}));
  assert.equal(other.querySelector('[data-diet-entry]').dataset.dietEntry, 'diet-b');
  assert.equal(other.querySelector('#tw-diet-total').textContent, '244');
  assert.equal(other.querySelector('[data-action="diet-edit"]'), null);
  assert.equal(other.querySelector('[data-action="diet-add"]'), null);
  assert.equal(other.querySelector('[data-action="diet-owner"][aria-pressed="true"]').dataset.owner, 'B');
  const own = documentFor(t, Diet.html(model, {...options, actor:'B', owner:'B', date:TODAY}));
  assert.equal(own.querySelector('[data-diet-entry]').dataset.dietEntry, 'diet-b');
  assert.ok(own.querySelector('[data-action="diet-edit"]'));
  assert.ok(own.querySelector('[data-action="diet-add"]'));
  assert.equal(own.querySelector('[data-action="diet-owner"][aria-pressed="true"]').textContent, '自己');
  const goals = documentFor(t, Diet.html(model, {...options, actor:'B', owner:'B', view:'goals'}));
  assert.match(goals.body.textContent, /B目标/);
  assert.doesNotMatch(goals.body.textContent, /A目标/);
  const foods = documentFor(t, Diet.html(model, {...options, actor:'B', view:'foods'}));
  assert.match(foods.body.textContent, /我们的食材库/);
  assert.match(Diet.formHTML(model.dietEntries[1], {...options, actor:'B', foods:[food]}), /tw-diet-form/);
  assert.match(Diet.foodFormHTML(food, {actor:'B'}), /tw-food-form/);
  assert.match(Diet.goalFormHTML(model.dietGoals[1], {actor:'B'}), /tw-goal-form/);
});
