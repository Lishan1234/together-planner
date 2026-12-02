'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { webUI, seed, NOW, WEEK } = require('./helpers/web-ui.cjs');

const copyButton = '[data-action="copy-weekly-report"]';
const weekPicker = '#tw-week-date';
const section = (ui, key) => ui.element(`[data-weekly-section="${key}"]`);

function weeklyData() {
  const source = seed();
  const [project] = source.run('A', 'todo.event.create', { title: '交付项目' }).todoEvents;
  const previousProject = source.run('A', 'todo.event.create', { title: '上周发布' }).todoEvents.at(-1);
  source.run('A', 'todo.recordCompleted', { title: '上周收尾', eventId: previousProject.id, completedAt: '2026-11-01T15:59:00.000Z' });
  source.run('A', 'todo.recordCompleted', { title: '完成<em>交付</em>', eventId: project.id, completedAt: '2026-11-01T16:00:00.000Z' });
  source.run('A', 'todo.create', { title: '安排发布复盘', eventId: project.id });
  source.run('A', 'todo.create', { title: '记下临时想法', note: '未关联提醒的私有备注' });
  const active = source.run('A', 'todo.create', { title: '校对发布脚本', eventId: project.id, slot: 0 }).todos.at(-1);
  source.run('A', 'todo.start', { todoId: active.id });
  const paused = source.run('A', 'todo.create', { title: '复核切换方案', eventId: project.id, slot: 1 }).todos.at(-1);
  source.run('A', 'todo.start', { todoId: paused.id });
  source.run('A', 'todo.adjustStart', { todoId: paused.id, startedAt: '2026-11-05T03:45:00.000Z' });
  source.run('A', 'todo.pause', { todoId: paused.id });
  source.run('B', 'todo.recordCompleted', { title: '对方私有待办', completedAt: '2026-11-02T02:00:00.000Z' });
  source.run('B', 'todo.create', { title: '对方的新增待办' });
  source.run('B', 'memory.create', { title: '共同晚餐', date: '2026-11-04', start: '18:30', participants: 'both' });
  source.run('B', 'memory.create', { title: '对方独自看展', date: '2026-11-04', start: '18:30', participants: 'B' });
  const [exercise] = source.run('A', 'exercise.create', { name: '杠铃深蹲' }).exercises;
  source.run('A', 'workout.create', { date: '2026-11-01', exerciseId: exercise.id, sets: [{ weight: 20, reps: 10 }] });
  source.run('A', 'workout.create', { date: '2026-11-04', exerciseId: exercise.id, sets: [{ weight: 25, reps: 10 }] });
  const first = source.run('A', 'exercise.create', { name: '没有对照的弓步' }).exercises.at(-1);
  source.run('A', 'workout.create', { date: '2026-11-04', exerciseId: first.id, sets: [{ weight: 15, reps: 8 }] });
  source.run('A', 'personal.create', { title: '周中公园打卡', date: '2026-11-04', start: '08:00', end: '09:00',
    sport: { kind: 'run', record: { durationMinutes: 30, distanceKm: 5 } } });
  source.run('A', 'personal.create', { title: '下肢力量课', date: '2026-11-04', start: '10:00', end: '11:00',
    sport: { kind: 'strength', record: {} } });
  source.run('A', 'personal.create', { title: '周末游泳预约', date: '2026-11-07', start: '10:00', end: '11:00', sport: { kind: 'swim' } });
  source.run('A', 'personal.create', { title: '买跑鞋', date: '2026-11-04', start: '17:00', end: '18:00' });
  const model = source.model;
  model.todoEvents.find(item => item.id === previousProject.id).createdAt = '2026-10-26T02:00:00.000Z';
  return model;
}

test('weekly report isolates the Shanghai week and each section from the calendar view', async t => {
  const ui = await webUI(t, { model: weeklyData(), browserNow: () => Date.parse(NOW) });
  const calendarWeek = '2026-10-19';
  ui.value(weekPicker, calendarWeek);
  await ui.click('[data-page="weekly-report"]');

  assert.equal(ui.element('#tw-title').textContent, '周报');
  assert.equal(ui.element(weekPicker).value, WEEK);
  const work = section(ui, 'work');
  assert.match(work.textContent, /工作.*交付项目.*本周完成.*完成<em>交付<\/em>/s);
  assert.doesNotMatch(work.textContent, /待开始|安排发布复盘/);
  const workRows = [...work.querySelectorAll('li')].map(row => row.textContent);
  const progress = workRows.filter(row => row.startsWith('推进中'));
  assert.equal(progress.length, 1);
  assert.match(progress[0], /校对发布脚本/);
  assert.match(progress[0], /复核切换方案/);
  assert.doesNotMatch(progress[0], /安排发布复盘/);
  assert.ok(workRows.every(row => !row.startsWith('已暂停')));
  assert.equal(work.querySelector('em'), null, 'entered text stays literal in the preview');
  const pending = section(ui, 'pending');
  assert.equal(pending.querySelector('h3').textContent, '本周新增待开始');
  assert.match(pending.textContent, /交付项目.*11-05 · 安排发布复盘/s);
  assert.match(pending.textContent, /未关联事件.*11-05 · 记下临时想法/s);
  assert.doesNotMatch(pending.textContent, /校对发布脚本|复核切换方案|私有备注|对方的新增待办/);
  assert.equal(ui.element('.tw-weekly-report').lastElementChild, pending);
  assert.match(section(ui, 'life').textContent, /生活.*共同晚餐.*买跑鞋/s);
  assert.doesNotMatch(section(ui, 'life').textContent, /周中公园打卡/);
  const fitness = section(ui, 'fitness').textContent;
  assert.match(fitness, /运动.*已完成运动.*周中公园打卡.*用时 30:00.*5 公里.*下肢力量课 · 力量训练.*日历安排.*周末游泳预约.*动作进步.*杠铃深蹲：20 kg × 10 次 → 25 kg × 10 次/s);
  assert.equal(fitness.match(/周中公园打卡/g)?.length, 1);
  assert.doesNotMatch(fitness, /训练计划进度|训练量|共.*组|没有对照的弓步/);
  assert.doesNotMatch(ui.element('#tw-content').textContent, /上周收尾|对方私有待办|对方独自看展/);

  await ui.click('[data-action="previous-week"]');
  assert.equal(ui.element(weekPicker).value, '2026-10-26');
  assert.match(section(ui, 'work').textContent, /上周收尾/);
  assert.equal(ui.query('[data-weekly-section="pending"]'), null);
  assert.doesNotMatch(ui.element('#tw-content').textContent, /交付|安排发布复盘|共同晚餐|杠铃深蹲/);
  await ui.click('[data-action="next-week"]');
  assert.equal(ui.element(weekPicker).value, WEEK);
  assert.match(section(ui, 'work').textContent, /交付/);
  ui.value(weekPicker, '2026-10-29');
  assert.equal(ui.element(weekPicker).value, '2026-10-26');
  await ui.click('[data-action="current-week"]');
  assert.equal(ui.element(weekPicker).value, WEEK);

  await ui.click('[data-page="planner"]');
  assert.equal(ui.element(weekPicker).value, calendarWeek);
  assert.deepEqual(ui.commands(), []);
});

test('tagged event results appear in the matching preview sections and copied report', async t => {
  const source = seed();
  const [course] = source.run('A', 'todo.event.create', { title: '摄影课', tag: 'learning' }).todoEvents;
  const lesson = source.run('A', 'todo.event.create', { title: '夜景练习', parentId: course.id }).todoEvents.at(-1);
  const archive = source.run('A', 'todo.event.create', { title: '照片归档', tag: 'organizing' }).todoEvents.at(-1);
  source.run('A', 'todo.recordCompleted', { title: '校对曝光参数', eventId: lesson.id, completedAt: new Date(NOW).toISOString() });
  source.run('A', 'todo.recordCompleted', { title: '归档会议照片', eventId: archive.id, completedAt: new Date(NOW).toISOString() });
  source.run('A', 'todo.create', { title: '清点旧照片', eventId: archive.id });
  const ui = await webUI(t, {
    model: source.model,
    url: 'https://planner.example.test/together/?page=weekly-report',
    browserNow: () => Date.parse(NOW),
  });
  assert.match(section(ui, 'learning').textContent, /学习.*摄影课 \/ 夜景练习.*本周完成.*校对曝光参数/s);
  assert.match(section(ui, 'organizing').textContent, /整理.*照片归档.*本周完成.*归档会议照片/s);
  assert.doesNotMatch(section(ui, 'organizing').textContent, /清点旧照片/);
  assert.match(section(ui, 'pending').textContent, /本周新增待开始.*照片归档.*11-05 · 清点旧照片/s);
  assert.doesNotMatch(section(ui, 'work').textContent, /校对曝光参数|清点旧照片/);

  const copied = [];
  Object.defineProperty(ui.window.navigator, 'clipboard', { value: { async writeText(text) { copied.push(text); } } });
  await ui.click(copyButton);
  assert.equal(copied.length, 1);
  assert.match(copied[0], /^## 学习\n\n### 摄影课 \/ 夜景练习\n\n- 本周完成 校对曝光参数$/m);
  assert.match(copied[0], /^## 整理\n\n### 照片归档\n\n- 本周完成 归档会议照片$/m);
  assert.match(copied[0], /^## 本周新增待开始\n\n### 照片归档\n\n- 11-05 · 清点旧照片$/m);
  await ui.click('[data-action="previous-week"]');
  assert.equal(ui.query('[data-weekly-section="learning"]'), null);
  assert.equal(ui.query('[data-weekly-section="organizing"]'), null);
  assert.equal(ui.query('[data-weekly-section="pending"]'), null);
  assert.deepEqual(ui.commands(), []);
});

test('opening the weekly report directly copies the selected report with a manual fallback', async t => {
  const ui = await webUI(t, {
    model: weeklyData(),
    url: 'https://planner.example.test/together/?page=weekly-report',
    browserNow: () => Date.parse(NOW),
  });
  assert.equal(ui.element('[data-page="weekly-report"]').getAttribute('aria-pressed'), 'true');
  assert.equal(ui.element(weekPicker).value, WEEK);
  assert.ok(ui.element('#tw-weekly-copy-text').closest('[hidden]'));
  const copied = [];
  let rejectClipboard = true;
  Object.defineProperty(ui.window.navigator, 'clipboard', {
    value: { async writeText(text) {
      if (rejectClipboard) throw new Error('clipboard unavailable');
      copied.push(text);
    } },
  });

  await ui.click(copyButton);
  const fallback = ui.element('#tw-weekly-copy-text');
  assert.equal(fallback.closest('[hidden]'), null);
  const report = fallback.value;
  assert.match(report, /工作.*交付.*生活.*共同晚餐.*买跑鞋.*运动.*已完成运动.*周中公园打卡.*用时 30:00.*下肢力量课 · 力量训练.*日历安排.*周末游泳预约.*动作进步/s);
  assert.match(report, /^- 杠铃深蹲：20 kg × 10 次 → 25 kg × 10 次$/m);
  assert.equal(report.match(/周中公园打卡/g)?.length, 1);
  assert.doesNotMatch(report, /训练计划进度|训练量|共.*组|没有对照的弓步/);
  assert.match(report, /^### 交付项目$/m);
  const progress = report.match(/^- 推进中.*$/gm);
  assert.equal(progress?.length, 1);
  assert.match(progress[0], /校对发布脚本/);
  assert.match(progress[0], /复核切换方案/);
  assert.doesNotMatch(report, /^- 已暂停/m);
  assert.doesNotMatch(report, /^- 待开始/m);
  const [actuals, reminders] = report.split('\n## 本周新增待开始\n');
  assert.doesNotMatch(actuals, /安排发布复盘|记下临时想法/);
  assert.match(reminders, /^### 交付项目\n\n- 11-05 · 安排发布复盘$/m);
  assert.match(reminders, /^### 未关联事件\n\n- 11-05 · 记下临时想法$/m);
  assert.doesNotMatch(report, /上周收尾|对方私有待办|对方独自看展|未关联提醒的私有备注|对方的新增待办/);
  assert.deepEqual([fallback.selectionStart, fallback.selectionEnd], [0, report.length]);

  rejectClipboard = false;
  await ui.click(copyButton);
  assert.deepEqual(copied, [report]);
  assert.match(ui.element('#tw-weekly-copy-status').textContent, /已复制/);
  assert.ok(ui.element('#tw-weekly-copy-text').closest('[hidden]'));

  ui.value(weekPicker, '2026-10-24');
  assert.equal(ui.element(weekPicker).value, '2026-10-19');
  for (const [key, title] of [['work', '工作'], ['life', '生活'], ['fitness', '运动']]) {
    assert.ok(section(ui, key).textContent.includes(title), 'empty weeks still show all report sections');
  }
  assert.doesNotMatch(ui.element('#tw-content').textContent, /交付|共同晚餐|杠铃深蹲/);
  assert.deepEqual(ui.commands(), []);
});
