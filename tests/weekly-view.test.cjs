const test = require('node:test');
const assert = require('node:assert/strict');
const view = require('../apps/miniprogram/utils/view');

const empty = () => ({ wishes: [], rounds: [], personal: [], workdays: {}, memories: [] });
const personal = (id, date, start, end, owner = 'A') => ({ id, date, start, end, owner, title: '安排 ' + id });
const round = (id, weekStart, extra = {}) => ({ id, wishId: 'wish', weekStart, withdrawn: false, intent: { A: 'yes', B: 'yes' }, confirmed: null, proposal: null, ...extra });
function freeze(value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
const allEvents = result => result.days.flatMap(day => day.events);

test('empty overview has all seven cross-year dates and one shared default time scale', () => {
  const result = view.weeklyTimeline(empty(), 'A', '2026-12-28', '2027-01-01');
  assert.deepEqual(result.days.map(day => day.date), ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']);
  assert.deepEqual(result.days.map(day => day.weekday), ['周一', '周二', '周三', '周四', '周五', '周六', '周日']);
  assert.equal(result.days[4].short, '01.01');
  assert.deepEqual(result.days.map(day => day.selected), [false, false, false, false, true, false, false]);
  assert.ok(result.days.every(day => day.eventCount === 0 && day.events.length === 0));
  assert.deepEqual([result.start, result.end, result.height], [480, 1380, 450]);
  assert.deepEqual(result.slots[0], { time: '08:00', minute: 480, top: 0, hour: true });
  assert.deepEqual(result.slots.at(-1), { time: '22:30', minute: 1350, top: 435, hour: false });
  assert.ok(result.slots.every((slot, index) => slot.top === index * 15 && slot.hour === (index % 2 === 0)));
});

test('all seven days use the expanded 00:00–24:00 range, including late short events', () => {
  const model = empty();
  model.personal = [personal('early', '2026-11-02', '00:00', '00:10'), personal('late', '2026-11-08', '23:58', '23:59'), personal('same-a', '2026-11-03', '10:00', '11:00'), personal('same-b', '2026-11-04', '10:00', '11:00')];
  const result = view.weeklyTimeline(model, 'A', '2026-11-02', '2026-11-02');
  assert.deepEqual([result.start, result.end], [0, 1440]);
  assert.equal(result.slots.at(-1).time, '23:30');
  assert.ok(result.slots.every(slot => slot.minute < result.end && slot.time !== '24:00'), 'Only valid same-day start times are tappable');
  assert.equal(result.days[1].events[0].top, result.days[2].events[0].top);
  assert.equal(result.days[1].events[0].top, 300);
  assert.equal(result.days[0].events[0].top, 0);
  assert.ok(allEvents(result).every(event => event.top >= 0 && event.top + event.height <= result.height));
  assert.equal(result.workTop, 270);
  assert.equal(result.workHeight, 360);
});

test('four calendar colors preserve old commitment, candidate permissions and round snapshot', () => {
  const model = empty();
  model.wishes = [{ id: 'wish', title: '后来改成爬山', note: '私密长说明'.repeat(1000), duration: 4, deletedAt: '2026-11-01T00:00:00Z' }];
  model.personal = [personal('own', '2026-11-02', '09:00', '10:00'), personal('other', '2026-11-02', '10:00', '11:00', 'B')];
  model.rounds = [round('active', '2026-11-02', {
    wishSnapshot: { title: '原定散步', note: '原补充', duration: 1 },
    confirmed: { id: 'old', date: '2026-11-02', start: '11:00', end: '12:00', votes: { A: true, B: true } },
    proposal: { id: 'candidate', date: '2026-11-02', start: '13:00', end: '14:00', votes: { A: false, B: true } }
  }), round('intent-only', '2026-11-02')];
  const before = JSON.stringify(model);
  freeze(model);
  const result = view.weeklyTimeline(model, 'A', '2026-11-02', '2026-11-02');
  const events = result.days[0].events;
  assert.deepEqual(events.map(event => event.className), ['personal-a', 'personal-b', 'proposal']);
  assert.deepEqual(events.map(event => event.type), ['personal', 'personal', 'proposal']);
  assert.equal(events[0].canMove, true);
  assert.equal(events[1].canMove, false);
  assert.equal(events[2].title, '原定散步');
  assert.equal(events[2].proposalId, 'candidate');
  assert.equal(events[2].canConfirm, true);
  assert.equal(result.days[0].eventCount, 3);
  assert.ok(events.every(event => !Object.hasOwn(event, 'note') && !Object.hasOwn(event, 'wishSnapshot') && !Object.hasOwn(event, 'votes')));
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 10000, 'Long wish notes are not copied into the overview');
  assert.equal(JSON.stringify(model), before);
});

test('overview excludes other weeks and never turns an unscheduled intent into a calendar block', () => {
  const model = empty();
  model.personal = [personal('inside', '2026-11-08', '12:00', '13:00'), personal('before', '2026-11-01', '12:00', '13:00'), personal('after', '2026-11-09', '12:00', '13:00')];
  model.rounds = [round('no-slot', '2026-11-02'), round('previous-week-stale-slot', '2026-10-26', { confirmed: { date: '2026-11-02', start: '10:00', end: '11:00', votes: { A: true, B: true } } }), round('next-week', '2026-11-09', { proposal: { id: 'next', date: '2026-11-09', start: '10:00', end: '11:00', votes: { A: true, B: false } } })];
  const result = view.weeklyTimeline(model, 'B', '2026-11-02', '2026-11-04');
  assert.deepEqual(allEvents(result).map(event => event.key), ['p:inside']);
});

test('workday shading retains explicit overrides and never hides arrangements from 09:00–21:00', () => {
  const model = empty();
  model.workdays = { '2026-11-04': false, '2026-11-07': true };
  model.personal = [personal('weekday', '2026-11-02', '09:00', '21:00'), personal('working-saturday', '2026-11-07', '12:00', '13:00')];
  const result = view.weeklyTimeline(model, 'A', '2026-11-02', '2026-11-02');
  assert.deepEqual(result.days.map(day => day.work), [true, true, false, true, true, true, false]);
  assert.equal(result.workTop, 30);
  assert.equal(result.workHeight, 360);
  assert.equal(result.days[0].eventCount, 1);
  assert.equal(result.days[5].eventCount, 1);
  assert.equal(result.days[0].events[0].top, result.workTop);
});

test('adjacent short and overlapping events get distinct visible lanes without changing real times', () => {
  const model = empty();
  model.personal = [personal('short-a', '2026-11-02', '12:00', '12:05'), personal('short-b', '2026-11-02', '12:05', '12:10'), personal('overlap', '2026-11-02', '12:06', '13:00', 'B'), personal('later', '2026-11-02', '16:00', '17:00')];
  const before = structuredClone(model);
  const result = view.weeklyTimeline(model, 'A', '2026-11-02', '2026-11-02');
  const events = result.days[0].events;
  assert.ok(events.every(event => event.height >= 22 && event.width > 0 && event.left >= 0 && event.left + event.width <= 100));
  for (let index = 0; index < events.length; index++) {
    for (let next = index + 1; next < events.length; next++) {
      const first = events[index], second = events[next];
      assert.ok(first.top + first.height <= second.top || second.top + second.height <= first.top || first.left + first.width <= second.left || second.left + second.width <= first.left, 'Visible event rectangles must not cover another event');
    }
  }
  assert.deepEqual(events.map(event => [event.start, event.end]), model.personal.map(event => [event.start, event.end]));
  assert.equal(events[1].top - events[0].top, 2.5, 'The real five-minute separation is retained');
  assert.equal(events.at(-1).width, 100, 'A later independent appointment uses the full column');
  assert.deepEqual(model, before);
});
