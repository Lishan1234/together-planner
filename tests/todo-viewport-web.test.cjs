'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { seed, webUI } = require('./helpers/web-ui.cjs');

test('the swimlane keeps its time and horizontal scroll when a break expands for editing', async t => {
  const source = seed();
  source.run('A', 'todo.recordCompleted', {
    title:'上午任务', eventTitle:'泳道测试', startedAt:'2026-11-05T01:00:00.000Z', completedAt:'2026-11-05T03:30:00.000Z',
  });
  source.run('A', 'todo.break.add', { date:'2026-11-05', start:'10:00', end:'10:45' });
  const ui = await webUI(t, { model:source.model, url:'https://planner.example.test/together/?page=todos' });
  const toggle = '[data-action="todo-break-toggle"]';
  const scroller = '.tw-todo-lanes-scroll';
  const grid = () => ui.element('.tw-todo-lanes-grid');
  const height = () => parseFloat(grid().style.getPropertyValue('--lane-plot-height'));
  const cut = ui.element('.tw-todo-break-cut').dataset;
  const points = [
    [Number(grid().dataset.rangeStart), 0],
    [Number(cut.cutStart), Number(cut.cutTop)],
    [Number(cut.cutEnd), Number(cut.cutBottom)],
    [Number(grid().dataset.rangeEnd), height()],
  ];
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.01, `${actual} should be close to ${expected}`);

  for (let index = 1; index < points.length; index++) {
    const minute = (points[index-1][0] + points[index][0]) / 2;
    const top = (points[index-1][1] + points[index][1]) / 2;
    Object.assign(ui.element(scroller), { scrollTop:top, scrollLeft:35 });
    await ui.click(toggle);
    assert.equal(ui.query('.tw-todo-break-cut'), null);
    const { rangeStart, rangeEnd } = grid().dataset;
    near(ui.element(scroller).scrollTop, (minute - Number(rangeStart)) / (Number(rangeEnd) - Number(rangeStart)) * height());
    assert.equal(ui.element(scroller).scrollLeft, 35);
    await ui.click('[data-action="todo-break-cancel"]');
    near(ui.element(scroller).scrollTop, top);
    assert.equal(ui.element(scroller).scrollLeft, 35);
  }
  assert.equal(ui.commands().length, 0);
});
