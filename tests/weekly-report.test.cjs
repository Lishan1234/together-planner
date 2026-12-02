'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { build, markdown } = require('../apps/web/weekly-report.js');

const weekStart = '2026-11-23', sunday = '2026-11-29', nextMonday = '2026-11-30';
const local = (date, time) => `${date}T${time}+08:00`;
const week = { weekStart, today: nextMonday, actor: 'A' };
const own = record => ({ owner: 'A', ...record });
const findGroup = (report, key, title) => report.sections.find(section => section.key === key)?.groups
  .find(group => group.title === title)?.items;
const workItems = (report, project, status) => (findGroup(report, 'work', project) || [])
  .filter(item => item.startsWith(status)).join('\n');

test('work groups project outcomes and open tasks within the Shanghai week', () => {
  const previous = '2026-11-22';
  const tuesday = '2026-11-24';
  const wednesday = '2026-11-25';
  const late = local(sunday, '23:59:59');
  const model = {
    todoEvents: [
      own({ id: 'release', title: '发布', createdAt: local(previous, '14:00:00'), endedAt: late }),
      own({ id: 'migration', title: '接口迁移', createdAt: local(previous, '15:00:00') }),
      own({ id: 'empty', title: '只有新建的项目', createdAt: '2026-11-22T16:00:00Z' }),
      own({ id: 'discarded', title: '已删事件', createdAt: late, deletedAt: late }),
      { id: 'other', owner: 'B', title: '对方事件', createdAt: late },
    ],
    todos: [
      own({ id: 'before', title: '上周完成', eventId: 'release', completed: true, completedAt: '2026-11-22T15:59:59Z' }),
      own({ id: 'first', title: '发布自测', eventId: 'release', startedAt: local(previous, '23:30:00'), completed: true, completedAt: '2026-11-22T16:00:00Z', note: '自测备注' }),
      own({ id: 'repeat', title: '发布自测', eventId: 'release', completed: true, completedAt: local(tuesday, '17:00:00') }),
      own({ id: 'last', title: '提交验收', eventId: 'release', startedAt: local(tuesday, '16:00:00'), completed: true, completedAt: late }),
      own({ id: 'next', title: '下周才完成', eventId: 'migration', startedAt: late, completed: true, completedAt: '2026-11-29T16:00:00Z' }),
      own({ id: 'active', title: '调试转发接口', eventId: 'migration', createdAt: local(previous, '17:00:00'), startedAt: local(tuesday, '12:00:00'), completed: false }),
      own({ id: 'paused', title: '暂停兼容性检查', eventId: 'migration', createdAt: local(tuesday, '13:00:00'), startedAt: local(tuesday, '13:00:00'),
        pausePeriods: [{ startAt: local(tuesday, '14:00:00') }], completed: false }),
      own({ id: 'old-paused', title: '上周暂停的事项', eventId: 'migration', startedAt: local(previous, '10:00:00'),
        pausePeriods: [{ startAt: local(previous, '11:00:00') }], completed: false }),
      own({ id: 'pending', title: '排定切换窗口', eventId: 'migration', createdAt: late, completed: false }),
      own({ id: 'deleted', title: '已删待办', eventId: 'migration', completed: true, completedAt: late, deletedAt: late }),
      own({ id: 'old', title: '历史待办', eventId: 'migration', completed: false, createdAt: local(previous, '19:00:00'), updatedAt: late }),
      own({ id: 'unassigned', title: '私人的账务记录', completed: true, completedAt: late }),
      { owner: 'B', id: 'b', title: '对方待办', completed: true, completedAt: late },
    ],
    todoMeetings: [
      own({ id: 'review', title: '验收会', eventId: 'release', completedAt: '2026-11-30T04:00:00Z',
        meetingTime: { startAt: local(sunday, '15:00:00'), endAt: local(sunday, '16:00:00') }, description: '会议议程' }),
      own({ id: 'unassigned', title: '临时同步会', completedAt: local(wednesday, '10:00:00') }),
      own({ id: 'unconfirmed', title: '待标记会议', eventId: 'release', createdAt: local(previous, '13:00:00') }),
    ],
  };
  const report = build(model, { ...week, weekStart: sunday });
  assert.equal(report.weekStart, weekStart);
  assert.equal(report.weekEnd, sunday);
  const projects = report.sections.find(section => section.key === 'work').groups.map(group => group.title);
  assert.deepEqual(new Set(projects), new Set(['发布', '接口迁移']));
  assert.equal(projects.length, 2);
  const releaseDone = workItems(report, '发布', '本周完成');
  assert.equal(releaseDone.match(/发布自测/g)?.length, 1, 'duplicate titles belong to a single project outcome');
  assert.match(releaseDone, /提交验收/);
  assert.match(releaseDone, /验收会/);
  assert.doesNotMatch(releaseDone, /待标记会议|上周完成/);
  assert.doesNotMatch(workItems(report, '发布', '推进中'), /提交验收/);
  assert.match(workItems(report, '发布', '项目状态'), /11-29.*已结束/);
  const migrationProgress = workItems(report, '接口迁移', '推进中');
  assert.equal(migrationProgress.split('\n').length, 1, 'one progress line covers active and paused work');
  assert.match(migrationProgress, /调试转发接口/);
  assert.match(migrationProgress, /下周才完成/);
  assert.match(migrationProgress, /暂停兼容性检查/);
  assert.equal(workItems(report, '接口迁移', '已暂停'), '');
  assert.equal(workItems(report, '接口迁移', '待开始'), '');
  assert.deepEqual(findGroup(report, 'pending', '接口迁移'), ['11-29 · 排定切换窗口']);
  assert.doesNotMatch(migrationProgress, /排定切换窗口/);
  assert.doesNotMatch(workItems(report, '接口迁移', '本周完成'), /下周才完成/);
  assert.doesNotMatch(markdown(report), /上周完成|对方|已删|只有新建的项目|自测备注|会议议程|历史待办|上周暂停的事项|临时同步会|私人的账务记录/);

  const midweek = build(model, { ...week, today: wednesday });
  assert.match(workItems(midweek, '发布', '推进中'), /提交验收/);
  assert.doesNotMatch(workItems(midweek, '发布', '本周完成'), /提交验收|验收会/);
  assert.doesNotMatch(workItems(midweek, '发布', '项目状态'), /已结束/);
  assert.doesNotMatch(markdown(midweek), /排定切换窗口|下周才完成/);
});

test('work compresses repeated project wording and only counts real completions before a meeting conversion', () => {
  const project = '采购告警迭代';
  const tuesday = '2026-11-24';
  const convertedAt = local(tuesday, '11:00:00');
  const task = (id, title, completedAt) => own({ id, title, eventId: 'alerts', completed: true, completedAt });
  const model = {
    todoEvents: [own({ id: 'alerts', title: project, createdAt: local(weekStart, '09:00:00') })],
    todos: [
      task('front-door', `${project}—校验入口`, local(tuesday, '08:00:00')),
      task('same-door', '校验入口', local(tuesday, '08:30:00')),
      task('foundation', '任务管理器工具迭代-基础', local(tuesday, '09:00:00')),
      task('events', '任务管理器工具迭代-事件体系', local(tuesday, '09:30:00')),
      task('scoping', '明确投产范围', local(tuesday, '10:00:00')),
      task('auto-complete', '先建一个会议待办', '2026-11-24T03:00:00Z'),
    ],
    todoMeetings: [
      own({ id: 'verify-scope', sourceTodoId: 'scoping', eventId: 'alerts', title: '投产范围复核会', createdAt: convertedAt }),
      own({ id: 'rollout-meeting', sourceTodoId: 'auto-complete', eventId: 'alerts', title: '通知联调会', createdAt: convertedAt,
        meetingTime: { startAt: local(tuesday, '14:00:00'), endAt: local(tuesday, '15:00:00') } }),
    ],
  };
  const report = build(model, week);
  const done = workItems(report, project, '本周完成');
  assert.equal(done.match(/校验入口/g)?.length, 1);
  assert.doesNotMatch(done, /采购告警迭代/);
  assert.equal(done.match(/任务管理器工具迭代/g)?.length, 1);
  assert.match(done, /任务管理器工具迭代（基础、事件体系）/);
  assert.match(done, /明确投产范围/, 'work completed before the associated meeting was created stays completed');
  assert.doesNotMatch(done, /先建一个会议待办|通知联调会|投产范围复核会/);
  assert.match(workItems(report, project, '待确认会议'), /通知联调会/);
  assert.equal(workItems(report, project, '待开始'), '');
  assert.deepEqual(findGroup(report, 'pending', project), ['11-24 · 投产范围复核会（会议）']);
});

test('weekly reminders gather only this week’s new waiting items as of the selected cutoff', () => {
  const prior = '2026-11-22', tue = '2026-11-24', wed = '2026-11-25', thu = '2026-11-26';
  const event = (id, title, extra = {}) => own({ id, title, createdAt: local(prior, '09:00:00'), ...extra });
  const todo = (id, title, createdAt, extra = {}) => own({ id, title, createdAt, completed: false, ...extra });
  const model = {
    todoEvents: [
      event('delivery', '发布项目'), event('check', '验收', { parentId: 'delivery' }),
      event('sport', '跑步训练', { tag: 'sport' }),
      event('ended', '已结束的项目', { endedAt: local(tue, '17:00:00') }),
    ],
    todos: [
      todo('unlinked', '首次填写随手待办', local(tue, '08:00:00'), { note: '自己的备注不出现在周报' }),
      todo('linked', '准备验收资料', local(tue, '09:00:00'), { eventId: 'check' }),
      todo('started-later', '记录分流清单', local(tue, '10:00:00'), { eventId: 'check', startedAt: local(thu, '10:00:00') }),
      todo('completed-later', '发送验收邀请', local(tue, '11:00:00'), { eventId: 'check', completed: true, completedAt: local(thu, '11:00:00') }),
      todo('sport-task', '准备赛前补给', local(tue, '12:00:00'), { eventId: 'sport' }),
      todo('previous', '上周遗留', '2026-11-22T15:59:59Z'),
      todo('first', '本周零点新增', '2026-11-22T16:00:00Z'),
      todo('last', '周日最后一秒新增', '2026-11-29T15:59:59Z'),
      todo('next', '下周零点新增', '2026-11-29T16:00:00Z'),
      todo('started', '已开始验收', local(tue, '13:00:00'), { eventId: 'check', startedAt: local(tue, '14:00:00'),
        pausePeriods: [{ startAt: local(tue, '15:00:00') }] }),
      todo('ended', '关闭项目未做事项', local(tue, '13:30:00'), { eventId: 'ended' }),
      todo('deleted', '已删除的提醒', local(tue, '14:00:00'), { deletedAt: local(tue, '14:01:00') }),
      todo('partner', '另一位成员的提醒', local(tue, '14:00:00'), { owner: 'B' }),
    ],
  };
  const midweek = build(model, { ...week, today: wed });
  assert.deepEqual(findGroup(midweek, 'pending', '发布项目 / 验收'), [
    '11-24 · 准备验收资料', '11-24 · 记录分流清单', '11-24 · 发送验收邀请',
  ]);
  assert.deepEqual(findGroup(midweek, 'pending', '未关联事件'), ['11-23 · 本周零点新增', '11-24 · 首次填写随手待办']);
  assert.deepEqual(findGroup(midweek, 'pending', '跑步训练'), ['11-24 · 准备赛前补给']);
  assert.equal(findGroup(midweek, 'fitness', '跑步训练'), undefined);
  assert.equal(findGroup(midweek, 'pending', '已结束的项目'), undefined);
  assert.doesNotMatch(markdown(midweek), /上周遗留|下周零点新增|周日最后一秒新增|已删除的提醒|另一位成员|自己的备注|关闭项目未做事项/);
  const fullWeek = build(model, week);
  assert.equal(fullWeek.sections.at(-1).key, 'pending');
  assert.deepEqual(findGroup(fullWeek, 'pending', '发布项目 / 验收'), ['11-24 · 准备验收资料']);
  assert.deepEqual(findGroup(fullWeek, 'pending', '未关联事件'), ['11-23 · 本周零点新增', '11-24 · 首次填写随手待办', '11-29 · 周日最后一秒新增']);
  assert.match(workItems(fullWeek, '发布项目 / 验收', '推进中'), /记录分流清单.*已开始验收|已开始验收.*记录分流清单/);
  assert.match(workItems(fullWeek, '发布项目 / 验收', '本周完成'), /发送验收邀请/);
  assert.doesNotMatch(markdown(fullWeek), /^- 待开始/m);
  assert.equal(build(model, { ...week, weekStart: '2026-11-16' }).sections.some(section => section.key === 'pending'), true,
    'the previous week independently owns its own November 22 addition');
});

test('pending reminders show meeting conversions once and move reached meetings to the project', () => {
  const tue = '2026-11-24';
  const created = local(tue, '08:00:00'), converted = local(tue, '10:00:00');
  const start = local(tue, '14:00:00');
  const model = {
    todoEvents: [own({ id: 'ops', title: '迁移项目', createdAt: local(weekStart, '09:00:00') })],
    todos: [own({ id: 'source', title: '原始会前待办', eventId: 'ops', createdAt: created, completed: true, completedAt: converted,
      meetingId: 'canonical', communication: { kind: 'meeting', createdAt: converted } })],
    todoMeetings: [
      own({ id: 'canonical', sourceTodoId: 'source', title: '迁移进度同步', eventId: 'ops', createdAt: converted,
        meetingTime: { startAt: start, endAt: local(tue, '15:00:00') } }),
      own({ id: 'unlinked', title: '临时协调', createdAt: local(tue, '08:30:00'), description: '私有会议议程' }),
      own({ id: 'future', title: '下周发布会', eventId: 'ops', createdAt: local(tue, '08:45:00'),
        meetingTime: { startAt: local(nextMonday, '10:00:00'), endAt: local(nextMonday, '11:00:00') } }),
    ],
  };
  const beforeConversion = build(model, { ...week, today: tue, now: local(tue, '09:00:00') });
  assert.deepEqual(findGroup(beforeConversion, 'pending', '迁移项目'), ['11-24 · 原始会前待办', '11-24 · 下周发布会（会议）']);
  const beforeStart = build(model, { ...week, today: tue, now: local(tue, '13:59:59') });
  assert.deepEqual(findGroup(beforeStart, 'pending', '迁移项目'), ['11-24 · 下周发布会（会议）', '11-24 · 迁移进度同步（会议）']);
  assert.deepEqual(findGroup(beforeStart, 'pending', '未关联事件'), ['11-24 · 临时协调（会议）']);
  assert.doesNotMatch(markdown(beforeStart), /私有会议议程|原始会前待办/);
  const reached = build(model, { ...week, today: tue, now: start });
  assert.deepEqual(findGroup(reached, 'pending', '迁移项目'), ['11-24 · 下周发布会（会议）']);
  assert.match(workItems(reached, '迁移项目', '待确认会议'), /迁移进度同步/);
  assert.equal(markdown(reached).match(/迁移进度同步/g)?.length, 1);
});

test('weekly projects follow the root event tag and keep existing life and sport records', () => {
  const createdAt = local(weekStart, '09:00:00');
  const finishedAt = local(sunday, '10:00:00');
  const event = (id, title, fields = {}) => own({ id, title, createdAt, ...fields });
  const completed = (eventId, title) => own({ id: `task-${eventId}`, title, eventId, completed: true, completedAt: finishedAt });
  const model = {
    todoEvents: [
      event('work', '供应商交付'),
      event('work-child', '验收', { parentId: 'work', tag: 'learning' }),
      event('life', '家庭事务', { tag: 'life' }),
      event('study', '摄影课', { tag: 'learning' }),
      event('study-child', '基础练习', { parentId: 'study' }),
      event('study-leaf', '夜景拍摄', { parentId: 'study-child', tag: 'sport' }),
      event('organize', '照片归档', { tag: 'organizing', endedAt: finishedAt }),
      event('sport', '春季跑步训练', { tag: 'sport' }),
      event('foreign', '对方学习', { tag: 'learning', owner: 'B' }),
    ],
    todos: [
      completed('work-child', '回归验收单'),
      completed('life', '更换灯泡'),
      completed('study-leaf', '复盘夜景样片'),
      completed('organize', '整理照片目录'),
      own({ id: 'run', title: '安排间歇跑', eventId: 'sport', createdAt, startedAt: createdAt, completed: false }),
      { ...completed('foreign', '对方私有练习'), owner: 'B' },
    ],
    todoMeetings: [own({ id: 'lesson', title: '课程交流', eventId: 'study-leaf', createdAt: finishedAt,
      meetingTime: { startAt: finishedAt, endAt: local(sunday, '10:30:00') } })],
    memories: [{ title: '家庭聚餐', date: sunday, participants: 'both' }],
    workoutEntries: [
      own({ id: 'run-previous', date: weekStart, exerciseId: 'rope', exerciseSnapshot: { name: '跳绳' }, sets: [{ weight: 0, reps: 39 }] }),
      own({ id: 'run-workout', date: sunday, exerciseId: 'rope', exerciseSnapshot: { name: '跳绳' }, sets: [{ weight: 0, reps: 40 }] }),
    ],
  };
  const report = build(model, week);
  assert.deepEqual(report.sections.map(({ key, title }) => [key, title]), [
    ['work', '工作'], ['life', '生活'], ['learning', '学习'], ['organizing', '整理'], ['fitness', '运动'],
  ]);
  assert.deepEqual(findGroup(report, 'work', '供应商交付 / 验收'), ['本周完成　回归验收单']);
  assert.deepEqual(findGroup(report, 'life', '家庭事务'), ['本周完成　更换灯泡']);
  assert.deepEqual(findGroup(report, 'life', '已发生的生活事项'), ['11-29 · 家庭聚餐']);
  assert.deepEqual(findGroup(report, 'learning', '摄影课 / 基础练习 / 夜景拍摄'), ['本周完成　复盘夜景样片', '待确认会议　课程交流']);
  assert.deepEqual(findGroup(report, 'organizing', '照片归档'), ['本周完成　整理照片目录', '项目状态　11-29 已结束']);
  assert.deepEqual(findGroup(report, 'fitness', '春季跑步训练'), ['推进中　安排间歇跑']);
  assert.deepEqual(report.sections.find(item => item.key === 'fitness').groups.map(group => group.title), ['春季跑步训练', '动作进步']);
  assert.match(findGroup(report, 'fitness', '动作进步')[0], /^跳绳：.*39 次 → .*40 次$/);
  assert.equal(findGroup(report, 'fitness', '已完成运动'), undefined);
  assert.equal(findGroup(report, 'fitness', '摄影课 / 基础练习 / 夜景拍摄'), undefined);
  assert.doesNotMatch(markdown(report), /对方私有练习|对方学习/);

  const midweek = build(model, { ...week, today: '2026-11-25' });
  assert.deepEqual(midweek.sections.map(item => item.key), ['work', 'life', 'fitness']);
});

test('life separates completed memories from arrangements and scopes diet and weight to the member', () => {
  const today = '2026-11-25';
  const model = {
    memories: [
      { title: '公园散步', date: weekStart, start: '17:00', participants: 'both', author: 'B', note: '随记细节' },
      { title: '独自看展', date: today, start: '17:00', participants: 'A', author: 'A' },
      { title: '对方的活动', date: today, start: '17:00', participants: 'B', author: 'B' },
      { title: '未来记事', date: sunday, start: '17:00', participants: 'both', author: 'A' },
    ],
    wishes: [{ id: 'trip', title: '愿望库的最新名称' }, { id: 'unconfirmed', title: '待确认展览' }],
    rounds: [
      { wishId: 'trip', confirmed: { date: sunday, start: '10:00', end: '12:00', content: { title: '一起爬山' } } },
      { wishId: 'unconfirmed', proposal: { date: sunday, start: '18:00', end: '19:00' } },
    ],
    personal: [
      own({ title: '预约维修', date: sunday, start: '08:00', end: '09:00' }),
      { owner: 'B', title: '对方日程', date: sunday, start: '08:00', end: '09:00' },
      own({ title: '下周日程', date: nextMonday, start: '08:00', end: '09:00' }),
    ],
    dietEntries: [own({ date: weekStart }), own({ date: today }), own({ date: today }), own({ date: sunday }),
      own({ date: today, deletedAt: lateDate(today) }), { owner: 'B', date: today }],
    weightEntries: [own({ date: weekStart, kg: 60.1 }), own({ date: today, kg: 60 }), { owner: 'B', date: today, kg: 99 },
      own({ date: sunday, kg: 70 }), own({ date: '2026-11-24', kg: 59, deletedAt: lateDate(today) })],
  };
  const report = build(model, { ...week, today });
  assert.deepEqual(findGroup(report, 'life', '已发生的生活事项'), ['11-23 · 公园散步', '11-25 · 独自看展']);
  assert.deepEqual(findGroup(report, 'life', '日程安排'), [
    '11-29 · 08:00–09:00 · 个人 · 预约维修', '11-29 · 10:00–12:00 · 共同 · 一起爬山',
  ]);
  assert.deepEqual(findGroup(report, 'life', '饮食与体重'), [
    '2 天有饮食条目，共 3 条', '1 天有未来饮食安排，共 1 条', '称重 2 天 · 11-23 60.1 kg → 11-25 60 kg',
  ]);
  assert.doesNotMatch(markdown(report), /未来记事|对方|随记细节|待确认展览|下周日程|最新名称/);
});

function lateDate(date) { return local(date, '23:59:59'); }

test('workout details alone do not become completed calendar sports or actions without improvement', () => {
  const model = {
    exercises: [{ id: 'squat', name: '新版深蹲名称' }, { id: 'pushup', name: '俯卧撑' }],
    workoutEntries: [
      own({ id: 'squat-1', date: weekStart, exerciseId: 'squat', exerciseSnapshot: { name: '深蹲' }, sets: [{ weight: 10, reps: 5 }], note: '训练备注' }),
      own({ id: 'squat-2', date: weekStart, exerciseId: 'squat', exerciseSnapshot: { name: '深蹲' }, sets: 2, weight: 10, reps: 5 }),
      own({ id: 'pushup1', date: sunday, exerciseId: 'pushup', sets: [{ weight: 0, reps: 10 }] }),
      own({ id: 'deleted', date: sunday, exerciseId: 'pushup', sets: 20, deletedAt: lateDate(sunday) }),
      { id: 'other', owner: 'B', date: sunday, exerciseId: 'pushup', sets: 20 },
    ],
    workoutPlans: [
      own({ date: weekStart, templateName: '腿日', items: [{ exerciseId: 'squat', entryId: 'squat-1' }, { exerciseId: 'pushup' }] }),
      own({ date: sunday, templateName: '推练习', items: [
        { exerciseId: 'squat', entryId: 'squat-2' }, { exerciseId: 'pushup', entryId: 'deleted' }, { exerciseId: 'pushup', entryId: 'other' },
      ] }),
      { owner: 'B', date: sunday, templateName: '对方训练', items: [{ exerciseId: 'pushup', entryId: 'other' }] },
    ],
  };
  const before = structuredClone(model);
  const report = build(model, week);
  assert.deepEqual(report.sections.find(item => item.key === 'fitness').groups, []);
  assert.doesNotMatch(markdown(report), /训练计划进度|训练量|力量训练|腿日|推练习|对方训练|深蹲|俯卧撑|训练备注/);
  assert.deepEqual(model, before);
});

test('action progress only reports in-week, like-for-like increases relative to the preceding comparable training day', () => {
  const prior = '2026-11-22', tue = '2026-11-24', wed = '2026-11-25', thu = '2026-11-26', fri = '2026-11-27';
  const workout = (exerciseId, name, date, pairs, extra = {}) => own({
    id: `workout-${exerciseId}-${date}-${extra.location || ''}-${pairs[0].join('-')}`, exerciseId, date,
    exerciseSnapshot: { name }, sets: pairs.map(([weight, reps]) => ({ weight, reps })), ...extra,
  });
  const compare = (id, name, baseline, current, { location = '', nextLocation = location, previous = weekStart } = {}) => [
    workout(id, name, previous, baseline, { location }), workout(id, name, thu, current, { location: nextLocation }),
  ];
  const model = {
    workoutDays: [own({ date: prior, location: '同一健身房' })],
    workoutEntries: [
      workout('squat', '深蹲', '2026-11-18', [[50, 8]], { location: '同一健身房' }),
      workout('squat', '深蹲', prior, [[38, 8]], { location: '旧地点' }),
      workout('squat', '深蹲', prior, [[40, 8]], { location: '旧地点' }),
      workout('squat', '深蹲', prior, [[90, 8]], { deletedAt: lateDate(prior) }),
      workout('squat', '深蹲', weekStart, [[90, 8]], { location: '另一健身房' }),
      workout('squat', '深蹲', tue, [[43, 8]], { location: '同一健身房' }),
      workout('squat', '深蹲', tue, [[45, 8]], { location: '同一健身房' }),
      workout('squat', '深蹲', thu, [[47, 8]], { location: '同一健身房' }),
      workout('squat', '深蹲', sunday, [[80, 8]], { location: '同一健身房' }),
      workout('squat', '深蹲', nextMonday, [[85, 8]], { location: '同一健身房' }),
      workout('squat', '对方的深蹲', wed, [[95, 8]], { owner: 'B', location: '同一健身房' }),
      ...compare('row', '划船', [[30, 8]], [[30, 10]], { previous: weekStart }),
      ...compare('press', '推举', [[15, 8], [20, 6]], [[15, 9], [22, 6]], { previous: wed }),
      ...compare('endurance', '杠铃实力推', [[15, 10], [15, 9], [15, 9], [15, 8]], [[15, 10], [15, 10], [15, 10], [15, 10]]),
      ...compare('tradeoff', '加重但少做', [[50, 10]], [[55, 8]]),
      ...compare('more-sets', '只增加组数', [[20, 10]], [[20, 10], [20, 10], [20, 10]]),
      ...compare('mixed-loads', '不合计不同重量', [[15, 10], [15, 8], [20, 7]], [[15, 10], [15, 9], [20, 7]]),
      ...compare('dominance', '已有更佳表现', [[40, 8], [45, 10]], [[42, 8]]),
      ...compare('location', '异地动作', [[20, 10]], [[25, 10]], { location: '甲馆', nextLocation: '乙馆', previous: weekStart }),
      workout('first', '第一次做', thu, [[28, 8]]),
    ],
  };
  const report = build(model, { ...week, today: fri });
  assert.equal(findGroup(report, 'fitness', '已完成运动'), undefined);
  const progress = findGroup(report, 'fitness', '动作进步');
  assert.equal(progress.length, 4);
  assert.ok(progress.includes('深蹲：45 kg × 8 次 → 47 kg × 8 次'));
  assert.ok(progress.includes('划船：30 kg × 8 次 → 30 kg × 10 次'));
  const press = progress.find(item => item.startsWith('推举：'));
  assert.match(press, /15 kg × 8 次 → 15 kg × 9 次/);
  assert.match(press, /20 kg × 6 次 → 22 kg × 6 次/);
  assert.ok(progress.includes('杠铃实力推：15 kg × 4 组，总次数 36 → 40 次'));
  assert.doesNotMatch(markdown(report), /训练量|只增加组数|不合计不同重量|加重但少做|已有更佳表现|异地动作|第一次做|对方的深蹲|80 kg|85 kg/);
  assert.deepEqual(findGroup(build(model, { ...week, today: wed }), 'fitness', '动作进步'), ['深蹲：40 kg × 8 次 → 45 kg × 8 次']);
  assert.equal(findGroup(build(model, { ...week, weekStart: '2026-11-09' }), 'fitness', '动作进步'), undefined);
});

test('action progress recognizes more sets at a heavier load when the whole workout is comparable', () => {
  const currentDate = '2026-11-26';
  const workout = (exerciseId, name, date, pairs) => own({
    id: `workout-${exerciseId}-${date}`, exerciseId, date, location: '常去的健身房', exerciseSnapshot: { name },
    sets: pairs.map(([weight, reps]) => ({ weight, reps })),
  });
  const compare = (exerciseId, name, previous, current) => [
    workout(exerciseId, name, '2026-11-18', previous), workout(exerciseId, name, currentDate, current),
  ];
  const baseline = [[15, 10], [15, 10], [15, 10], [20, 10]];
  const model = { workoutEntries: [
    ...compare('split-squat', '保加利亚深蹲', baseline, [[20, 10], [20, 10], [15, 10], [15, 10]]),
    ...compare('load-threshold', '阶梯负重动作', [[15, 10], [20, 10], [25, 10], [30, 10]], [[20, 10], [25, 10], [25, 10], [30, 10]]),
    ...compare('added-sets', '仅增加总组数', baseline, [...baseline, [15, 10]]),
    ...compare('reordered', '只调整组顺序', baseline, [[20, 10], [15, 10], [15, 10], [15, 10]]),
    ...compare('weight-tradeoff', '部分组降重', baseline, [[10, 10], [20, 10], [20, 10], [20, 10]]),
    ...compare('rep-tradeoff', '重新分配每组次数', [[15, 8], [15, 8], [20, 12], [20, 12]], [[20, 10], [20, 10], [20, 10], [20, 10]]),
  ] };
  assert.deepEqual(findGroup(build(model, week), 'fitness', '动作进步'), [
    '保加利亚深蹲：20 kg × 10 次，1 → 2 组 · 训练量 650 → 700 kg',
    '阶梯负重动作：≥25 kg × 10 次，2 → 3 组 · 训练量 900 → 1000 kg',
  ]);
});

test('weekly sports separate dated arrangements from actuals and infer only stand-alone legacy activities', () => {
  const tue = '2026-11-24', wed = '2026-11-25', thu = '2026-11-26', fri = '2026-11-27';
  const appointment = (id, title, date, start = '08:00', end = '09:00') => own({ id, title, date, start, end });
  const confirmed = (id, title, date) => ({ id, confirmed: { date, start: '11:00', end: '12:00', content: { title } } });
  const sports = {
    personal: [
      appointment('easy', 'EasyRun · 示例', weekStart),
      appointment('upper', '上肢', tue),
      appointment('shop', '买跑鞋', tue, '13:00', '14:00'),
      appointment('explicit', '午间约会', wed),
      appointment('deleted', '安排旧标题', wed, '09:00', '10:00'),
      appointment('planned', '周末早课', sunday),
      { ...appointment('partner', '游泳', wed), owner: 'B' },
    ],
    rounds: [
      confirmed('swim', '一起去场馆', fri),
      confirmed('shared-b', '一起出门', thu),
      { id: 'offer', proposal: { date: fri, start: '11:00', end: '12:00', content: { title: '羽毛球' } } },
    ],
    calendarSports: [
      own({ sourceType: 'personal', sourceId: 'explicit', title: '午间约会', date: wed, kind: 'strength', recordedAt: lateDate(wed) }),
      own({ sourceType: 'personal', sourceId: 'deleted', title: '河边训练', date: wed, kind: 'run', recordedAt: lateDate(wed),
        durationMinutes: 31.5, distanceKm: 6, paceSecondsPerKm: 315, heartRateBpm: 148, note: '不要随周报复制的训练备注' }),
      own({ sourceType: 'personal', sourceId: 'planned', title: '周末早课', date: sunday, kind: 'run', recordedAt: null }),
      own({ sourceType: 'shared', sourceId: 'swim', title: '一起去场馆', date: fri, kind: 'swim', recordedAt: lateDate(fri),
        durationMinutes: 45, distanceKm: 0.725 }),
      { owner: 'B', sourceType: 'shared', sourceId: 'shared-b', title: '一起出门', date: thu, kind: 'badminton',
        recordedAt: lateDate(thu), durationMinutes: 63 },
    ],
    workoutEntries: [own({ id: 'lift', date: wed, exerciseId: 'lift', exerciseSnapshot: { name: '杠铃深蹲' }, sets: [{ weight: 40, reps: 6 }, { weight: 40, reps: 5 }] })],
  };
  sports.personal.find(item => item.id === 'deleted').deletedAt = lateDate(wed);
  const report = build(sports, { ...week, today: fri });
  assert.deepEqual(findGroup(report, 'life', '日程安排'), [
    '11-24 · 13:00–14:00 · 个人 · 买跑鞋', '11-26 · 11:00–12:00 · 共同 · 一起出门',
  ]);
  assert.deepEqual(findGroup(report, 'fitness', '日历安排'), [
    '11-23 · 08:00–09:00 · 个人 · EasyRun · 示例', '11-24 · 08:00–09:00 · 个人 · 上肢',
    '11-29 · 08:00–09:00 · 个人 · 周末早课',
  ]);
  assert.deepEqual(findGroup(report, 'fitness', '已完成运动'), [
    '11-25 · 午间约会 · 力量训练', '11-25 · 河边训练 · 跑步 · 用时 31:30 · 6 公里 · 配速 5:15 /公里 · 平均心率 148 次/分钟',
    '11-27 · 一起去场馆 · 游泳 · 用时 45:00 · 725 米',
  ]);
  const exported = markdown(report);
  assert.match(exported, /## 运动\n/);
  assert.doesNotMatch(exported, /羽毛球|63:00|安排旧标题|训练备注|杠铃深蹲|训练量|共.*组/);
});

test('same-day strength appointments never repeat or claim undivided workout details', () => {
  const tue = '2026-11-24';
  const appointment = (id, title, date, start, end) => own({ id, title, date, start, end });
  const strength = (sourceId, title, date, done = true) => own({ sourceType: 'personal', sourceId, title, date,
    kind: 'strength', recordedAt: done ? lateDate(date) : null });
  const model = {
    personal: [
      appointment('morning', '上午力量课', tue, '08:00', '09:00'),
      appointment('evening', '晚上力量课', tue, '18:00', '19:00'),
      appointment('pending', '约好周日举铁', sunday, '08:00', '09:00'),
      appointment('moved', '重新约跑', sunday, '10:00', '11:00'),
    ],
    calendarSports: [
      strength('morning', '上午力量课', tue), strength('evening', '晚上力量课', tue),
      strength('pending', '约好周日举铁', sunday, false),
      own({ sourceType: 'personal', sourceId: 'moved', title: '上一场约跑', date: tue, kind: 'run', recordedAt: lateDate(tue),
        durationMinutes: 20.25, distanceKm: 3 }),
    ],
    workoutEntries: [
      own({ id: 'row', date: tue, exerciseId: 'row', exerciseSnapshot: { name: '哑铃划船' }, sets: 2, weight: 25, reps: 10 }),
      own({ id: 'pushup', date: sunday, exerciseId: 'pushup', exerciseSnapshot: { name: '俯卧撑' }, sets: 1, weight: 0, reps: 10 }),
    ],
  };
  const report = build(model, week);
  assert.deepEqual(findGroup(report, 'fitness', '已完成运动'), [
    '11-24 · 上午力量课 · 力量训练', '11-24 · 晚上力量课 · 力量训练', '11-24 · 上一场约跑 · 跑步 · 用时 20:15 · 3 公里',
  ]);
  assert.deepEqual(findGroup(report, 'fitness', '日历安排'), [
    '11-29 · 08:00–09:00 · 个人 · 约好周日举铁', '11-29 · 10:00–11:00 · 个人 · 重新约跑',
  ]);
});

test('an empty older model still yields all three sections and Markdown treats item names as text', () => {
  const empty = build({}, { today: sunday });
  assert.deepEqual(empty.sections.map(({ key, title, groups }) => [key, title, groups.length]), [
    ['work', '工作', 0], ['life', '生活', 0], ['fitness', '运动', 0],
  ]);
  assert.equal(markdown(empty), '# 周报\n\n2026-11-23（周一）至 2026-11-29（周日）\n\n## 工作\n\n本周暂无记录\n\n## 生活\n\n本周暂无记录\n\n## 运动\n\n本周暂无记录');

  const specialTitle = build({ todoEvents: [own({ id: 'review', title: '版本检查' })],
    todos: [own({ eventId: 'review', completed: true, completedAt: lateDate(sunday), title: '检查 *构建* [链接] <标签>\n复盘' })] }, week);
  assert.ok(markdown(specialTitle).includes(String.raw`检查 \*构建\* \[链接\] \<标签\> 复盘`));
});
