'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { eventWeekStats, eventIncludedInWeek } = require('../apps/web/todos.js');

const local = (date, time) => `${date}T${time}+08:00`;
const todo = (eventId, values) => ({ eventId, owner: 'A', completed: false, ...values });
const completed = (eventId, startedAt, completedAt, values) => todo(eventId, { startedAt, completedAt, completed: true, ...values });
const rest = (date, start, end, owner = 'A') => ({ date, start, end, owner });

test('weekly event statistics union work, exclude rest and long pauses, and count own completions', () => {
  const week = '2026-11-23', thursday = '2026-11-26', friday = '2026-11-27';
  const now = Date.parse(local(friday, '12:00:30'));
  const model = {
    todoEvents: [
      { id: 'release', owner: 'A' }, { id: 'archived', owner: 'A', deletedAt: local(friday, '10:00:00') },
      { id: 'review', owner: 'A' }, { id: 'empty', owner: 'A' }, { id: 'partner', owner: 'B' },
    ],
    todoOffDuty: { A: local(friday, '11:30:45'), B: local(week, '00:15:00') },
    todoBreaks: [
      rest(week, '00:20', '00:50'), rest(week, '00:45', '00:55'),
      rest(thursday, '11:00', '11:30'), rest(friday, '11:15', '11:40'),
      rest(week, '00:00', '24:00', 'B'),
    ],
    todos: [
      completed('release', local('2026-11-22', '23:30:00'), local(week, '01:00:00')),
      completed('release', local(week, '00:30:00'), local(week, '01:30:00'), {
        pausePeriods: [{ startAt: local(week, '00:50:00'), endAt: local(week, '01:20:00') }],
      }),
      completed('archived', local(thursday, '10:00:00'), local(thursday, '12:00:00'), {
        pausePeriods: [{ startAt: local(thursday, '10:30:00'), endAt: local(thursday, '11:15:00') }],
      }),
      completed('archived', undefined, local(thursday, '11:50:00')),
      todo('release', { startedAt: local(friday, '10:00:10'), pausePeriods: [{ startAt: local(friday, '11:00:00') }] }),
      todo('release', { startedAt: local(friday, '10:30:00') }),
      todo('review', { startedAt: local(friday, '10:00:00'), pausePeriods: [{ startAt: local(friday, '10:30:00') }] }),
      completed('release', local('2026-11-28', '09:00:00'), local('2026-11-28', '10:00:00')),
      completed('release', local(week, '15:00:00'), local(week, '17:00:00'), { deletedAt: local(week, '17:30:00') }),
      completed('partner', local(week, '15:00:00'), local(week, '17:00:00'), { owner: 'B' }),
    ],
  };
  assert.deepEqual(eventWeekStats(model, 'A', week, now), new Map([
    ['release', { durationMs: 7_790_000, durationLabel: '2 小时 9 分钟', completed: 2, unfinished: 2 }],
    ['archived', { durationMs: 3_600_000, durationLabel: '1 小时', completed: 2, unfinished: 0 }],
    ['review', { durationMs: 1_800_000, durationLabel: '30 分钟', completed: 0, unfinished: 1 }],
    ['empty', { durationMs: 0, durationLabel: '0 分钟', completed: 0, unfinished: 0 }],
  ]));
  assert.ok([...eventWeekStats(model, 'A', '2026-11-30', now).values()].every(stat =>
    stat.durationMs === 0 && stat.completed === 0));
});

test('weekly stats split an exact Monday midnight completion without losing retained event history', () => {
  const previous = '2026-11-23', next = '2026-11-30';
  const now = Date.parse(local(next, '00:00:00'));
  const model = { todos: [
    completed('retained', local('2026-11-29', '23:20:00'), local(next, '00:00:00')),
    completed('retained', undefined, local('2026-11-29', '23:59:59')),
    todo('ongoing', { startedAt: local('2026-11-29', '23:50:00') }),
  ] };
  assert.deepEqual(eventWeekStats(model, 'A', previous, now).get('retained'), {
    durationMs: 2_400_000, durationLabel: '40 分钟', completed: 1, unfinished: 1,
  });
  assert.deepEqual(eventWeekStats(model, 'A', next, now).get('retained'), {
    durationMs: 0, durationLabel: '0 分钟', completed: 1, unfinished: 0,
  });
  assert.deepEqual(eventWeekStats(model, 'A', previous, now + 2_000_000).get('ongoing'), {
    durationMs: 600_000, durationLabel: '10 分钟', completed: 0, unfinished: 1,
  });
});

test('recorded meetings roll up across weeks without repeating task counts or inheriting a task pause', () => {
  const week = '2026-11-23', sunday = '2026-11-29', monday = '2026-11-30';
  const now = Date.parse(local(monday, '02:00:00'));
  const meeting = {
    id: 'standalone-meeting', owner: 'A', title: '会议', eventId: 'child', description: '私有议程', createdAt: local(sunday, '23:30:00'),
    meetingTime: { startAt: local(sunday, '23:00:00'), endAt: local(monday, '01:00:00') },
  };
  const legacy = { kind: 'meeting', description: '旧会议', createdAt: local(sunday, '19:00:00'), completedAt: local(sunday, '21:00:00') };
  const model = {
    todoEvents: [
      { id: 'parent', owner: 'A' }, { id: 'child', owner: 'A', parentId: 'parent' },
      { id: 'legacy', owner: 'A' }, { id: 'notice', owner: 'A' }, { id: 'partner', owner: 'B' },
    ],
    todoMeetings: [meeting, { ...meeting, id: 'partner-meeting', owner: 'B', eventId: 'partner' }],
    todoBreaks: [rest(sunday, '23:40', '23:50'), rest(monday, '00:10', '00:40')],
    todoOffDuty: { A: local(monday, '00:55:00') },
    todos: [
      completed('child', local(sunday, '22:30:00'), local(sunday, '23:30:00'), {
        pausePeriods: [{ startAt: local(sunday, '22:40:00'), endAt: local(sunday, '23:25:00') }],
      }),
      completed('parent', local(sunday, '22:50:00'), local(sunday, '23:15:00')),
      completed('legacy', undefined, local(sunday, '18:00:00'), { communication: legacy }),
      completed('notice', undefined, local(sunday, '18:00:00'), { communication: { ...meeting, kind: 'notice' } }),
    ],
  };
  const previous = eventWeekStats(model, 'A', week, now);
  assert.deepEqual(previous.get('child'), { durationMs: 3_600_000, durationLabel: '1 小时', completed: 1, unfinished: 0 });
  assert.deepEqual(previous.get('parent'), { durationMs: 4_200_000, durationLabel: '1 小时 10 分钟', completed: 2, unfinished: 0 });
  assert.equal(previous.get('legacy').durationMs, 0);
  assert.equal(previous.get('notice').durationMs, 0);
  assert.equal(previous.has('partner'), false);

  const next = eventWeekStats(model, 'A', monday, now);
  const meetingOnly = { durationMs: 1_500_000, durationLabel: '25 分钟', completed: 0, unfinished: 0 };
  assert.deepEqual(next.get('child'), meetingOnly);
  assert.deepEqual(next.get('parent'), meetingOnly);

  const beforeMeetingEnd = Date.parse(local(monday, '00:59:59'));
  assert.equal(eventWeekStats(model, 'A', week, beforeMeetingEnd).get('child').durationMs, 900_000);
  assert.equal(eventWeekStats(model, 'A', monday, beforeMeetingEnd).get('child').durationMs, 0);
  assert.deepEqual(eventWeekStats(model, 'A', monday, Date.parse(meeting.meetingTime.endAt)).get('child'), meetingOnly);

  const deleted = { ...model, todoMeetings: [{ ...meeting, deletedAt: local(monday, '01:30:00') }] };
  assert.deepEqual(eventWeekStats(deleted, 'A', week, now).get('child'), {
    durationMs: 900_000, durationLabel: '15 分钟', completed: 1, unfinished: 0,
  });
  assert.deepEqual(eventWeekStats(deleted, 'A', monday, now).get('parent'), {
    durationMs: 0, durationLabel: '0 分钟', completed: 0, unfinished: 0,
  });
});

test('parent event statistics union descendant work and include archived ancestry without crossing owners', () => {
  const week = '2026-11-23';
  const at = time => local(week, time);
  const now = Date.parse(at('12:30:00'));
  const model = {
    todoEvents: [
      { id: 'parent', owner: 'A' },
      { id: 'archived', owner: 'A', parentId: 'parent', deletedAt: at('12:15:00') },
      { id: 'grandchild', owner: 'A', parentId: 'archived' },
      { id: 'sibling', owner: 'A', parentId: 'parent' },
      { id: 'isolated', owner: 'A', parentId: 'partner' },
      { id: 'partner', owner: 'B', parentId: 'parent' },
    ],
    todoBreaks: [rest(week, '09:30', '10:15'), rest(week, '10:25', '10:45')],
    todos: [
      completed('parent', at('09:00:00'), at('10:30:00')),
      completed('archived', at('10:20:00'), at('11:00:00')),
      completed('grandchild', at('10:00:00'), at('12:00:00'), {
        pausePeriods: [{ startAt: at('10:55:00'), endAt: at('11:40:00') }],
      }),
      todo('grandchild', {}),
      todo('sibling', { startedAt: at('11:30:00') }),
      completed('isolated', at('08:00:00'), at('09:00:00')),
      completed('partner', at('07:30:00'), at('09:00:00'), { owner: 'B' }),
    ],
  };
  const before = structuredClone(model);
  assert.deepEqual(eventWeekStats(model, 'A', week, now), new Map([
    ['parent', { durationMs: 6_900_000, durationLabel: '1 小时 55 分钟', completed: 3, unfinished: 2 }],
    ['archived', { durationMs: 2_700_000, durationLabel: '45 分钟', completed: 2, unfinished: 1 }],
    ['grandchild', { durationMs: 2_400_000, durationLabel: '40 分钟', completed: 1, unfinished: 1 }],
    ['sibling', { durationMs: 3_600_000, durationLabel: '1 小时', completed: 0, unfinished: 1 }],
    ['isolated', { durationMs: 3_600_000, durationLabel: '1 小时', completed: 1, unfinished: 0 }],
  ]));
  assert.deepEqual(eventWeekStats(model, 'A', '2026-11-16', now).get('parent'), {
    durationMs: 0, durationLabel: '0 分钟', completed: 0, unfinished: 1,
  });
  assert.deepEqual(model, before);
});

test('a historical week excludes newer intake and retains earlier backlog and later backfills', () => {
  const previous = '2026-11-23', next = '2026-11-30';
  const sunday = '2026-11-29', eventId = 'release';
  const boundary = local(next, '00:00:00');
  const now = Date.parse(local(next, '15:00:00'));
  const model = {
    todoEvents: [{ id: eventId, owner: 'A' }],
    todos: [
      todo(eventId, { createdAt: local('2026-11-20', '10:00:00') }),
      todo(eventId, { createdAt: boundary }),
      completed(eventId, undefined, local(sunday, '14:30:00'), { createdAt: local(next, '09:30:00') }),
      completed(eventId, local(sunday, '23:00:00'), local(next, '01:00:00'), { createdAt: local(sunday, '20:00:00') }),
    ],
    todoMeetings: [
      { id: 'backfill-meeting', owner: 'A', eventId, createdAt: local(next, '09:30:00'), completedAt: local(sunday, '10:00:00'),
        meetingTime: { startAt: local(sunday, '09:00:00'), endAt: local(sunday, '10:00:00') } },
      { id: 'next-meeting', owner: 'A', eventId, createdAt: boundary,
        meetingTime: { startAt: local(next, '02:00:00'), endAt: local(next, '03:00:00') } },
    ],
  };
  assert.deepEqual(eventWeekStats(model, 'A', previous, now).get(eventId), {
    durationMs: 7_200_000, durationLabel: '2 小时', completed: 1, unfinished: 2,
  });
  assert.deepEqual(eventWeekStats(model, 'A', next, now).get(eventId), {
    durationMs: 7_200_000, durationLabel: '2 小时', completed: 1, unfinished: 2,
  });
});

test('ending week retains work, and later weeks skip ended events while crediting active descendants', () => {
  const endingWeek = '2026-11-23', laterWeek = '2026-11-30', lastDay = '2026-11-29';
  const now = Date.parse(local(laterWeek, '12:00:00'));
  const ended = { id: 'ended', owner: 'A', parentId: 'parent', endedAt: local(lastDay, '22:00:00') };
  const model = {
    todoEvents: [
      { id: 'parent', owner: 'A' }, ended, { id: 'child', owner: 'A', parentId: ended.id },
    ],
    todoBreaks: [rest(laterWeek, '10:00', '10:30')],
    todos: [
      completed('parent', local(lastDay, '09:00:00'), local(lastDay, '10:00:00')),
      completed('ended', local(lastDay, '11:00:00'), local(lastDay, '12:00:00')),
      todo('ended', { startedAt: local(lastDay, '21:00:00') }),
      completed('parent', local(laterWeek, '09:00:00'), local(laterWeek, '10:00:00')),
      completed('child', local(laterWeek, '09:30:00'), local(laterWeek, '11:30:00')),
      todo('child', {}),
    ],
  };
  const endingMonday = Date.parse(local(endingWeek, '00:00:00'));
  const laterMonday = Date.parse(local(laterWeek, '00:00:00'));
  assert.equal(eventIncludedInWeek(ended, endingMonday), true);
  assert.equal(eventIncludedInWeek(ended, laterMonday), false);
  assert.equal(eventIncludedInWeek({ ...ended, endedAt: local(laterWeek, '00:00:00') }, laterMonday), true);
  const historic = eventWeekStats(model, 'A', endingWeek, now);
  assert.deepEqual(historic.get('ended'), { durationMs: 14_400_000, durationLabel: '4 小时', completed: 1, unfinished: 2 });
  assert.deepEqual(historic.get('parent'), { durationMs: 18_000_000, durationLabel: '5 小时', completed: 2, unfinished: 2 });

  const later = eventWeekStats(model, 'A', laterWeek, now);
  assert.equal(later.has(ended.id), false);
  assert.deepEqual(later.get('child'), { durationMs: 5_400_000, durationLabel: '1 小时 30 分钟', completed: 1, unfinished: 1 });
  assert.deepEqual(later.get('parent'), { durationMs: 7_200_000, durationLabel: '2 小时', completed: 2, unfinished: 1 });
});
