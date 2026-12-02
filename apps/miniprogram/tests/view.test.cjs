const test = require('node:test');
const assert = require('node:assert/strict');
const dates = require('../utils/dates');
const view = require('../utils/view');
const empty = () => ({ wishes: [], rounds: [], personal: [], workdays: {}, memories: [] });
test('Monday weeks cross months and years and reject impossible dates', () => {
  assert.equal(dates.weekOf('2027-01-01'), '2026-12-28');
  assert.equal(dates.addDays('2024-02-28', 1), '2024-02-29');
  assert.equal(dates.validDate('2026-02-29'), false);
  assert.equal(dates.validDate('2000-02-29'), true);
});
test('explicit workday exceptions keep false and are only visual metadata', () => {
  const model = empty(); model.workdays = { '2026-11-04': false, '2026-11-07': true };
  assert.equal(dates.workday(model, '2026-11-04'), false);
  assert.equal(dates.workday(model, '2026-11-07'), true);
  assert.deepEqual(view.dailyEvents(model, 'A', '2026-11-07'), []);
});
test('rounds have one bucket, confirmed and undecided items never become new mine tasks', () => {
  const base = { withdrawn: false, intent: { A: 'yes', B: 'yes' }, proposal: null, confirmed: null };
  assert.equal(view.bucket(base, 'A'), 'ready');
  assert.equal(view.bucket({ ...base, intent: { A: 'talk', B: 'talk' } }, 'A'), 'undecided');
  assert.equal(view.bucket({ ...base, confirmed: {} }, 'A'), 'scheduled');
  const proposal = { votes: { A: true, B: false } };
  assert.equal(view.bucket({ ...base, proposal }, 'A'), 'waiting');
  assert.equal(view.bucket({ ...base, proposal }, 'B'), 'mine');
});
test('day projection shows only the latest candidate and releases the original time', () => {
  const model = empty(); model.wishes = [{ id: 'wish', title: 'ride' }];
  model.rounds = [{ id: 'round', wishId: 'wish', withdrawn: false, confirmed: { id: 'old', date: '2026-11-04', start: '10:00', end: '11:00', votes: { A: true, B: true } }, proposal: { id: 'new', date: '2026-11-05', start: '12:00', end: '13:00', votes: { A: true, B: false } } }];
  assert.deepEqual(view.dailyEvents(model, 'B', '2026-11-04').map(item => item.type), []);
  const candidate = view.dailyEvents(model, 'B', '2026-11-05')[0];
  assert.equal(candidate.proposalId, 'new'); assert.equal(candidate.canConfirm, true);
  assert.equal(view.dailyEvents(model, 'B', '2026-11-06').length, 0);
});
test('adjacent short events keep separate tappable visible footprints', () => {
  const events = [{ start: '12:00', end: '12:05' }, { start: '12:05', end: '12:10' }];
  const projected = view.timeline(events, false);
  const [first, second] = projected.events;
  assert.ok(first.height >= 40 && second.height >= 40);
  assert.ok(first.top + first.height <= second.top || first.left + first.width <= second.left || second.left + second.width <= first.left);
  assert.deepEqual(events, [{ start: '12:00', end: '12:05' }, { start: '12:05', end: '12:10' }]);
});
test('a very late short appointment fits inside the timeline container', () => {
  const projected = view.timeline([{ start: '23:55', end: '23:59' }], false);
  assert.ok(projected.events[0].top + projected.events[0].height <= projected.height);
});
test('long notes and repeated weekly history remain below the native setData packet limit', t => {
  const model = empty();
  for (let index = 0; index < 40; index++) {
    const wishId = 'wish-' + index;
    model.wishes.push({ id: wishId, title: '愿望' + index, note: '记'.repeat(2000), duration: 1, owner: 'A' });
    for (let round = 0; round < 5; round++) model.rounds.push({ id: wishId + '-round-' + round, wishId, weekStart: dates.addDays('2026-11-02', round * 7), intent: { A: 'yes', B: 'yes' }, proposal: null, confirmed: null, withdrawn: false });
  }
  const collapsed = view.wishList(model, 'A', '2026-11-02', { pageIndex: 0 });
  const expanded = view.wishList(model, 'A', '2026-11-02', { pageIndex: 0, expandedId: 'wish-0', historyPage: 0 });
  const next = view.wishList(model, 'A', '2026-11-02', { pageIndex: 1 });
  assert.equal(collapsed.wishes.length, 20);
  assert.equal(collapsed.pageCount, 2);
  assert.ok(collapsed.wishes.every(wish => wish.history.length === 0));
  assert.equal(expanded.wishes[0].history.length, 5);
  assert.ok(expanded.wishes[0].history.every(round => !Object.hasOwn(round, 'note')));
  assert.deepEqual(Object.keys(expanded.wishes[0].current), ['status']);
  assert.equal(new Set([...collapsed.wishes, ...next.wishes].map(wish => wish.id)).size, 40);
  const bytes = Buffer.byteLength(JSON.stringify(expanded));
  assert.ok(bytes < 256 * 1024, 'Expanded packet: ' + bytes);
  t.diagnostic('40 long-note wishes × 5 rounds: canonical=' + Buffer.byteLength(JSON.stringify(model)) + ' bytes, largest expanded packet=' + bytes + ' bytes.');
});
test('history uses fixed-size pages and keeps every old round accessible', () => {
  const model = empty();model.wishes = [{ id: 'wish', title: 'repeat', note: '', duration: 1, owner: 'A' }];
  for (let index = 0; index < 25; index++) model.rounds.push({ id: 'round-' + index, wishId: 'wish', weekStart: dates.addDays('2026-11-02', index * 7), intent: { A: 'yes', B: 'yes' }, proposal: null, confirmed: null, withdrawn: false });
  const ids = [];
  for (let historyPage = 0; historyPage < 3; historyPage++) {
    const result = view.wishList(model, 'A', '2026-11-02', { expandedId: 'wish', historyPage });
    assert.ok(result.wishes[0].history.length <= 10);
    ids.push(...result.wishes[0].history.map(round => round.id));
  }
  assert.equal(ids.length, 25);assert.equal(new Set(ids).size, 25);
});

test('library updates keep original round content in history, weekly tasks and calendar events', () => {
  const model = empty();
  const wish = { id: 'wish', title: '新名称', note: '新的补充', duration: 4, owner: 'A' };
  model.wishes = [wish];
  const round = { id: 'round', wishId: 'wish', weekStart: '2026-11-02', withdrawn: false, intent: { A: 'yes', B: 'yes' }, wishSnapshot: { title: '原定散步', note: '', duration: 1.5 }, confirmed: { date: '2026-11-04', start: '10:00', end: '11:30', votes: { A: true, B: true } }, proposal: null };
  model.rounds = [round];
  const before = JSON.stringify(model);
  assert.deepEqual(view.wishList(model, 'A', '2026-11-02', {}).wishes, [], 'scheduled wishes stay in the calendar, not the wishlist');
  const [weekly] = view.groups(model, 'B', '2026-11-02').scheduled;
  assert.equal(weekly.title, '原定散步');
  assert.equal(weekly.duration, 1.5);
  assert.equal(view.dailyEvents(model, 'B', '2026-11-04')[0].title, '原定散步');
  assert.deepEqual(view.roundContent(round, wish), round.wishSnapshot, 'an intentionally empty snapshot note stays empty');
  assert.equal(JSON.stringify(model), before);
});

test('removed wishes do not count or appear in library searches while existing rounds remain available', () => {
  const model = empty();
  model.wishes = [{ id: 'removed', title: '旧愿望', note: '', duration: 1, owner: 'A', deletedAt: '2026-11-05T01:00:00Z' }, { id: 'active', title: '新愿望', note: '', duration: 2, owner: 'B' }];
  model.rounds = [{ id: 'round', wishId: 'removed', weekStart: '2026-11-02', withdrawn: false, intent: { A: 'yes', B: 'yes' }, proposal: null, confirmed: { date: '2026-11-04', start: '10:00', end: '11:00', votes: { A: true, B: true } } }];
  const library = view.wishList(model, 'A', '2026-11-02', {});
  assert.equal(library.totalCount, 1);
  assert.deepEqual(library.wishes.map(wish => wish.id), ['active']);
  assert.equal(view.wishList(model, 'A', '2026-11-02', { search: '旧愿望' }).filteredCount, 0);
  assert.equal(view.groups(model, 'B', '2026-11-02').scheduled[0].title, '旧愿望', 'legacy rounds fall back to canonical text');
  assert.equal(view.dailyEvents(model, 'A', '2026-11-04')[0].title, '旧愿望');
  model.wishes[0].deletedAt = null;
  assert.equal(view.wishList(model, 'A', '2026-11-02', {}).totalCount, 1, 'restoring a scheduled wish does not expose it in the list');
});
