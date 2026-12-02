'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const view = require('../apps/web/view-model.js');
const {createEmptyModel, applyCommand} = require('../packages/domain/index.cjs');

function fixture() {
  let model = createEmptyModel();
  let serial = 0;
  return {
    get model() { return model; },
    run(actor, type, payload) {
      model = applyCommand(model, actor, {id: `library-proof-${++serial}`, type, payload}, {now:'2026-11-04T04:00:00Z'});
      return model;
    },
    wish(title = '一起散步') {
      this.run('A', 'wish.create', {title, duration:1, note:''});
      return model.wishes.at(-1).id;
    },
    confirm(wishId, weekStart, date) {
      this.run('A', 'round.promote', {wishId, weekStart});
      const roundId = model.rounds.find(round => round.wishId === wishId && round.weekStart === weekStart).id;
      this.run('B', 'round.respond', {roundId, value:'yes'});
      this.run('A', 'time.propose', {roundId, date, start:'14:00', end:'15:00'});
      const proposalId = model.rounds.find(round => round.id === roundId).proposal.id;
      this.run('B', 'time.confirm', {roundId, proposalId});
      return roundId;
    }
  };
}

test('all-time library keeps its confirmed archive when the selected week changes', () => {
  const data = fixture();
  const wishId = data.wish();
  const roundId = data.confirm(wishId, '2026-10-26', '2026-10-31');
  const before = JSON.stringify(data.model);
  const [original] = view.projectLibrary(data.model, 'A', '2026-10-26');
  const [anotherWeek] = view.projectLibrary(data.model, 'B', '2026-11-02');

  assert.equal(original.roundId, roundId);
  assert.equal(anotherWeek.roundId, roundId);
  assert.equal(original.confirmed.date, '2026-10-31');
  assert.deepEqual(anotherWeek.confirmed, original.confirmed);
  assert.equal(original.inWeek, true);
  assert.equal(anotherWeek.inWeek, true, 'library inWeek means an active round exists somewhere');
  assert.equal(original.selectedRound.id, roundId);
  assert.equal(anotherWeek.selectedRound, null, 'a fresh selected week can be promoted independently');
  assert.equal(view.projectModel(data.model, 'B', '2026-11-02', 'weekend').wishes[0].inWeek, false, 'weekly view retains selected-week semantics');
  assert.equal(JSON.stringify(data.model), before);
});

test('latest week determines the library card while older confirmations remain directly locatable', () => {
  const data = fixture();
  const wishId = data.wish();
  const oldRoundId = data.confirm(wishId, '2026-10-26', '2026-10-31');
  data.run('B', 'round.promote', {wishId, weekStart:'2026-11-09'});
  const latestRoundId = data.model.rounds.at(-1).id;
  // Added later in storage, but earlier in calendar time: insertion order must
  // not replace the latest week shown on the long-term card.
  data.run('A', 'round.promote', {wishId, weekStart:'2026-11-02'});

  for (const selectedWeek of ['2026-10-26', '2026-11-02', '2026-11-09', '2026-11-16']) {
    const [card] = view.projectLibrary(data.model, 'B', selectedWeek);
    assert.equal(card.roundId, latestRoundId);
    assert.equal(card.lastRound.id, latestRoundId);
    assert.equal(card.planningWeek, '2026-11-09');
    assert.deepEqual(card.intent, {A:null, B:'yes'});
    assert.equal(card.confirmed, null, 'current pending round is separate from the previous agreement');
    assert.deepEqual(card.history.map(round => round.weekStart), ['2026-11-09', '2026-11-02', '2026-10-26']);
    const historical = card.history.find(round => round.id === oldRoundId);
    assert.equal(historical.confirmed.date, '2026-10-31');
    const located = view.roundForWish(data.model, wishId, historical.weekStart);
    assert.equal(located.id, oldRoundId);
    assert.equal(view.projectModel(data.model, 'B', historical.weekStart, 'weekend').wishes[0].confirmed.date, '2026-10-31');
  }
});

test('withdrawn rounds do not replace an older confirmed library record or leak old consent', () => {
  const data = fixture();
  const wishId = data.wish();
  const confirmedId = data.confirm(wishId, '2026-10-26', '2026-10-31');
  data.run('A', 'round.promote', {wishId, weekStart:'2026-11-02'});
  const withdrawnId = data.model.rounds.at(-1).id;
  data.run('B', 'round.respond', {roundId:withdrawnId, value:'yes'});
  data.run('A', 'round.return', {roundId:withdrawnId});
  const [card] = view.projectLibrary(data.model, 'B', '2026-11-02');

  assert.equal(card.roundId, confirmedId);
  assert.equal(card.selectedRound, null);
  assert.deepEqual(card.history.map(round => round.id), [confirmedId]);
  const weekly = view.projectModel(data.model, 'B', '2026-11-02', 'weekend').wishes[0];
  assert.equal(weekly.roundId, null);
  assert.deepEqual(weekly.intent, {A:null, B:null});
});

test('an unplanned wish has empty all-time history and no selected-week consent', () => {
  const data = fixture();
  data.wish('以后去看展');
  const [card] = view.projectLibrary(data.model, 'B', '2026-11-02');
  assert.equal(card.inWeek, false);
  assert.equal(card.roundId, null);
  assert.equal(card.planningWeek, null);
  assert.equal(card.lastRound, null);
  assert.equal(card.selectedRound, null);
  assert.equal(card.proposal, null);
  assert.equal(card.confirmed, null);
  assert.deepEqual(card.history, []);
  assert.deepEqual(card.intent, {A:null, B:null});
});

test('editing library content does not rewrite promoted plans or their archived descriptions', () => {
  const data = fixture();
  const wishId = data.wish('一起散步');
  data.confirm(wishId, '2026-11-02', '2026-11-04');
  const round = data.model.rounds[0];
  round.wishSnapshot = {title:'一起散步', note:'沿着河边', duration:1};
  Object.assign(data.model.wishes[0], {title:'一起爬山', note:'带午餐', duration:4});
  const before = JSON.stringify(data.model);

  const [library] = view.projectLibrary(data.model, 'B', '2026-11-02');
  assert.equal(library.title, '一起爬山');
  assert.equal(library.note, '带午餐');
  assert.equal(library.duration, 4);
  assert.deepEqual(library.history[0].wishSnapshot, round.wishSnapshot);
  assert.deepEqual(library.lastRound.wishSnapshot, round.wishSnapshot);

  const [weekly] = view.projectModel(data.model, 'B', '2026-11-02', 'weekend').wishes;
  assert.equal(weekly.title, '一起散步');
  assert.equal(weekly.note, '沿着河边');
  assert.equal(weekly.duration, 1);
  assert.equal(weekly.libraryTitle, '一起爬山');
  assert.equal(weekly.libraryNote, '带午餐');
  assert.equal(weekly.libraryDuration, 4);
  assert.equal(weekly.confirmed.date, '2026-11-04');
  assert.equal(JSON.stringify(data.model), before);
});

test('a removed wish stays in its planned week but disappears from the long-term library and unrelated weeks', () => {
  const data = fixture();
  const wishId = data.wish();
  data.confirm(wishId, '2026-11-02', '2026-11-04');
  data.model.wishes[0].deletedAt = '2026-11-05T01:00:00Z';

  assert.deepEqual(view.projectLibrary(data.model, 'A', '2026-11-02'), []);
  assert.deepEqual(view.projectModel(data.model, 'A', '2026-11-09', 'weekend').wishes, []);
  const [weekly] = view.projectModel(data.model, 'B', '2026-11-02', 'weekend').wishes;
  assert.equal(weekly.id, wishId);
  assert.equal(weekly.confirmed.date, '2026-11-04');
  assert.equal(weekly.inWeek, true);

  data.model.wishes[0].deletedAt = null;
  assert.equal(view.projectLibrary(data.model, 'A', '2026-11-09').length, 1);
});

test('older rounds without snapshots continue to show the stored canonical content', () => {
  const data = fixture();
  const wishId = data.wish('旧记录');
  data.confirm(wishId, '2026-11-02', '2026-11-04');
  delete data.model.rounds[0].wishSnapshot;
  const [weekly] = view.projectModel(data.model, 'A', '2026-11-02', 'weekend').wishes;
  assert.equal(weekly.title, '旧记录');
  assert.equal(weekly.note, '');
  assert.equal(weekly.duration, 1);
});

test('the daily report includes only the selected date, own appointments and confirmed shared appointments', () => {
  const data = fixture();
  const date = '2026-11-04';
  data.run('A', 'personal.create', { title:'晚间复盘', date, start:'18:30', end:'19:00' });
  data.run('B', 'personal.create', { title:'对方的个人安排', date, start:'10:00', end:'11:00' });
  data.run('A', 'personal.create', { title:'已删除的个人安排', date, start:'12:00', end:'12:30' });
  data.run('A', 'personal.delete', { id:data.model.personal.at(-1).id });
  data.run('A', 'personal.create', { title:'昨天的个人安排', date:'2026-11-03', start:'09:00', end:'10:00' });
  data.run('A', 'personal.create', { title:'今日晨读', date, start:'09:00', end:'10:00' });
  data.confirm(data.wish('一起做手工'), '2026-11-02', date);
  data.run('A', 'schedule.offer', { title:'候选共同安排', date, start:'16:00', end:'17:00' });
  const before = JSON.stringify(data.model);

  assert.deepEqual(view.reportSchedule(data.model, 'A', date), [
    { title:'今日晨读', start:'09:00', end:'10:00', kind:'personal' },
    { title:'一起做手工', start:'14:00', end:'15:00', kind:'shared' },
    { title:'晚间复盘', start:'18:30', end:'19:00', kind:'personal' },
  ]);
  assert.deepEqual(view.reportSchedule(data.model, 'B', date).map(event => event.title), ['对方的个人安排', '一起做手工']);
  assert.deepEqual(view.reportSchedule(data.model, 'A', '2026-11-03').map(event => event.title), ['昨天的个人安排']);
  assert.equal(JSON.stringify(data.model), before);
});

test('the daily report keeps a confirmation beside a legacy reschedule proposal and omits canceled times', () => {
  const data = fixture();
  const date = '2026-11-04';
  const wishId = data.wish('一起看展');
  const roundId = data.confirm(wishId, '2026-11-02', date);
  const canceled = data.confirm(data.wish('已取消的约定'), '2026-11-02', '2026-11-05');
  data.run('A', 'round.cancel', { roundId:canceled });
  data.run('A', 'wish.delete', { wishId });
  const round = data.model.rounds.find(item => item.id === roundId);
  round.proposal = { id:'legacy-reproposal', date:'2026-11-05', start:'16:00', end:'17:00', votes:{ A:true, B:false } };

  assert.deepEqual(view.reportSchedule(data.model, 'B', date), [
    { title:'一起看展', start:'14:00', end:'15:00', kind:'shared' },
  ]);
  assert.deepEqual(view.reportSchedule(data.model, 'B', '2026-11-05'), []);
});
