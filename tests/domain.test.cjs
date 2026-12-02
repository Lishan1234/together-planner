'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createEmptyModel, applyCommand, migrateLegacy } = require('../packages/domain/index.cjs');

const NOW = { now: '2026-11-04T04:00:00.000Z' }; // Shanghai: November 4, 12:00.
let sequence = 0;
function run(model, actor, type, payload, requestId = `request-${++sequence}`, options = NOW) {
  return applyCommand(model, actor, { id: requestId, type, payload }, options);
}
function expectCode(callback, code) {
  assert.throws(callback, error => error instanceof Error && error.code === code);
}
function ready(model = createEmptyModel(), weekStart = '2026-11-02', title = '一起散步') {
  model = run(model, 'A', 'wish.create', { title, note: '', duration: 1 });
  const wishId = model.wishes.at(-1).id;
  model = run(model, 'A', 'round.promote', { wishId, weekStart });
  const roundId = model.rounds.find(round => round.wishId === wishId && round.weekStart === weekStart).id;
  model = run(model, 'B', 'round.respond', { roundId, value: 'yes' });
  return { model, wishId, roundId };
}
function propose(context, date = '2026-11-07', start = '10:00', end = '11:00', actor = 'A') {
  const model = run(context.model, actor, 'time.propose', { roundId: context.roundId, date, start, end });
  const round=model.rounds.find(round => round.id === context.roundId);
  return { ...context, model, proposalId: (round.proposal || round.confirmed).id };
}
function confirm(context, actor = 'B') {
  return { ...context, model: run(context.model, actor, 'time.confirm', { roundId: context.roundId, proposalId: context.proposalId }) };
}
function freeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

test('empty models share no state and commands never mutate their input', () => {
  const first = createEmptyModel();
  const second = createEmptyModel();
  assert.equal(first.schemaVersion, 2);
  assert.equal(first.revision, 0);
  freeze(first);
  const next = run(first, 'A', 'wish.create', { title: ' 想去旅行 ', note: '', duration: 2 }, 'stable-request');
  assert.equal(first.wishes.length, 0);
  assert.equal(second.wishes.length, 0);
  assert.equal(next.revision, 1);
  assert.equal(next.wishes[0].title, '想去旅行');
  assert.equal(next.wishes[0].id, 'wish:stable-request');
});

test('trusted actor determines ownership; payload and command cannot impersonate a member', () => {
  const model = applyCommand(createEmptyModel(), 'A', {
    id: 'spoof', type: 'wish.create', actor: 'B',
    payload: { title: '新愿望', note: '', duration: 1, owner: 'B', actor: 'B' }
  }, NOW);
  assert.equal(model.wishes[0].owner, 'A');
  expectCode(() => run(model, 'C', 'workday.set', { date: '2026-11-04', isWorkday: false }), 'FORBIDDEN');
});

test('long-term wishes do not create a weekly request; promotion only confirms the initiator', () => {
  let model = run(createEmptyModel(), 'A', 'wish.create', { title: '吃雪糕', duration: 1 });
  assert.deepEqual(model.rounds, []);
  model = run(model, 'B', 'round.promote', { wishId: model.wishes[0].id, weekStart: '2026-11-02' });
  assert.deepEqual(model.rounds[0].intent, { A: null, B: 'yes' });
  assert.equal(model.rounds[0].proposal, null);
});

test('only a wish creator may edit, delete or restore it, regardless of payload identity', () => {
  const context = ready();
  const payload = { wishId: context.wishId, title: '擅自修改', note: '', duration: 2, owner: 'B', actor: 'A' };
  for (const type of ['wish.update', 'wish.delete', 'wish.restore']) {
    expectCode(() => run(context.model, 'B', type, payload), 'FORBIDDEN');
  }
  const before = structuredClone(context.model);
  freeze(context.model);
  const model = run(context.model, 'A', 'wish.update', { ...payload, title: ' 新愿望 ', note: ' 新备注 ', owner: 'B' });
  assert.deepEqual(context.model, before);
  assert.equal(model.wishes[0].owner, 'A');
  assert.equal(model.wishes[0].createdAt, before.wishes[0].createdAt);
  assert.equal(model.wishes[0].title, '新愿望');
  assert.equal(model.wishes[0].note, '新备注');
  assert.equal(model.wishes[0].duration, 2);
  assert.equal(model.revision, before.revision + 1);
});

test('wish updates preserve consent, proposed times and immutable per-week activity snapshots', () => {
  const context = propose(ready());
  const original = { title: '一起散步', note: '', duration: 1 };
  assert.deepEqual(context.model.rounds[0].wishSnapshot, original);
  const roundBefore = structuredClone(context.model.rounds[0]);
  let model = run(context.model, 'A', 'wish.update', { wishId: context.wishId, title: '远足', note: '走山路', duration: 4 });
  assert.deepEqual(model.rounds[0], roundBefore);
  model = run(model, 'B', 'round.promote', { wishId: context.wishId, weekStart: '2026-11-09' });
  assert.deepEqual(model.rounds[1].wishSnapshot, { title: '远足', note: '走山路', duration: 4 });
  const snapshots = model.rounds.map(round => structuredClone(round.wishSnapshot));
  model = run(model, 'A', 'wish.update', { wishId: context.wishId, title: '旅行', duration: 8 });
  assert.deepEqual(model.rounds.map(round => round.wishSnapshot), snapshots);
  const confirmed = run(model, 'B', 'time.confirm', { roundId: context.roundId, proposalId: context.proposalId });
  assert.equal(confirmed.rounds[0].confirmed.id, context.proposalId);
  assert.deepEqual(confirmed.rounds[0].wishSnapshot, original);
});

test('updating old schema-2 data pins every existing round before changing the long-term wish', () => {
  const context = ready();
  let model = run(context.model, 'A', 'round.promote', { wishId: context.wishId, weekStart: '2026-11-09' });
  model = run(model, 'B', 'round.return', { roundId: model.rounds[1].id });
  for (const round of model.rounds) delete round.wishSnapshot;
  const before = structuredClone(model);
  model = run(model, 'A', 'wish.update', { wishId: context.wishId, title: '骑车', note: '河边', duration: 2 });
  for (let index = 0; index < before.rounds.length; index++) {
    assert.deepEqual(model.rounds[index], { ...before.rounds[index], wishSnapshot: { title: '一起散步', note: '', duration: 1 } });
  }
  model = run(model, 'B', 'round.promote', { wishId: context.wishId, weekStart: '2026-11-09' });
  assert.deepEqual(model.rounds[1].wishSnapshot, { title: '骑车', note: '河边', duration: 2 });
  assert.deepEqual(model.rounds[1].intent, { A: null, B: 'yes' });
  assert.deepEqual(model.rounds[0].wishSnapshot, { title: '一起散步', note: '', duration: 1 });
});

test('soft deletion is idempotent, preserves all rounds and can be restored only by the creator', () => {
  const context = confirm(propose(ready()));
  const rounds = structuredClone(context.model.rounds);
  let model = run(context.model, 'A', 'wish.delete', { wishId: context.wishId });
  assert.equal(model.wishes.length, 1);
  assert.equal(model.wishes[0].deletedAt, NOW.now);
  assert.deepEqual(model.rounds, rounds);
  model = run(model, 'A', 'wish.delete', { wishId: context.wishId }, undefined, { now: '2026-11-05T04:00:00.000Z' });
  assert.equal(model.wishes[0].deletedAt, NOW.now);
  assert.deepEqual(model.rounds, rounds);
  expectCode(() => run(model, 'B', 'wish.restore', { wishId: context.wishId }), 'FORBIDDEN');
  expectCode(() => run(model, 'A', 'wish.update', { wishId: context.wishId, title: '已删除', duration: 1 }), 'INVALID_STATE');
  expectCode(() => run(model, 'B', 'round.promote', { wishId: context.wishId, weekStart: '2026-11-09' }), 'INVALID_STATE');
  const repeated = run(model, 'B', 'round.promote', { wishId: context.wishId, weekStart: '2026-11-02' });
  assert.deepEqual(repeated.rounds, rounds);
  model = run(model, 'A', 'wish.restore', { wishId: context.wishId });
  assert.equal(model.wishes[0].deletedAt, null);
  const restoredWish = structuredClone(model.wishes[0]);
  model = run(model, 'A', 'wish.restore', { wishId: context.wishId });
  assert.deepEqual(model.wishes[0], restoredWish);
  assert.deepEqual(model.rounds, rounds);
  model = run(model, 'B', 'round.promote', { wishId: context.wishId, weekStart: '2026-11-09' });
  assert.equal(model.rounds.length, 2);
});

test('deleted wishes retain current responses and scheduling but cannot reopen a withdrawn round', () => {
  let context = ready();
  let model = run(context.model, 'A', 'wish.delete', { wishId: context.wishId });
  model = run(model, 'B', 'round.respond', { roundId: context.roundId, value: 'talk' });
  model = run(model, 'B', 'round.respond', { roundId: context.roundId, value: 'yes' });
  context = confirm(propose({ ...context, model }));
  assert.ok(context.model.rounds[0].confirmed);
  const future = ready(context.model, '2026-11-09', '下周散步');
  model = run(future.model, 'A', 'round.return', { roundId: future.roundId });
  model = run(model, 'A', 'wish.delete', { wishId: future.wishId });
  expectCode(() => run(model, 'B', 'round.promote', { wishId: future.wishId, weekStart: '2026-11-09' }), 'INVALID_STATE');
  model = run(model, 'A', 'wish.restore', { wishId: future.wishId });
  model = run(model, 'B', 'round.promote', { wishId: future.wishId, weekStart: '2026-11-09' });
  assert.equal(model.rounds.find(round => round.id === future.roundId).withdrawn, false);
});

test('conflict messages keep the original scheduled activity title after editing or deleting its wish', () => {
  const context = confirm(propose(ready()));
  let model = run(context.model, 'A', 'wish.update', { wishId: context.wishId, title: '新标题', duration: 2 });
  model = run(model, 'A', 'wish.delete', { wishId: context.wishId });
  assert.throws(() => run(model, 'B', 'personal.create', { title: '冲突事项', date: '2026-11-07', start: '10:30', end: '11:30' }), error => {
    assert.equal(error.code, 'SCHEDULE_CONFLICT');
    assert.match(error.message, /一起散步/);
    assert.doesNotMatch(error.message, /新标题/);
    return true;
  });
  delete model.rounds[0].wishSnapshot;
  assert.throws(() => run(model, 'B', 'personal.create', { title: '旧数据冲突', date: '2026-11-07', start: '10:30', end: '11:30' }), /新标题/);
});

test('optional deletion and round snapshots stay backward compatible and validate new stored fields', () => {
  const context = ready();
  delete context.model.rounds[0].wishSnapshot;
  assert.doesNotThrow(() => run(context.model, 'A', 'wish.restore', { wishId: context.wishId }));
  for (const deletedAt of [false, 123, '', {}, 'not-a-timestamp']) {
    const bad = structuredClone(context.model);
    bad.wishes[0].deletedAt = deletedAt;
    expectCode(() => run(bad, 'A', 'workday.set', { date: '2026-11-04', isWorkday: true }), 'VALIDATION');
  }
  for (const wishSnapshot of [null, [], {}, { title: ' ', note: '', duration: 1 }, { title: '快照', note: {}, duration: 1 }, { title: '快照', note: '', duration: 0 }]) {
    const bad = structuredClone(context.model);
    bad.rounds[0].wishSnapshot = wishSnapshot;
    expectCode(() => run(bad, 'A', 'workday.set', { date: '2026-11-04', isWorkday: true }), 'VALIDATION');
  }
  for (const update of [{ title: ' ', duration: 1 }, { title: '太长'.repeat(61), duration: 1 }, { title: '愿望', duration: 0 }, { title: '愿望', note: '字'.repeat(2001), duration: 1 }]) {
    expectCode(() => run(context.model, 'A', 'wish.update', { wishId: context.wishId, ...update }), 'VALIDATION');
  }
});

test('promoting an existing active week does not duplicate rounds or reset either response', () => {
  const context = propose(ready());
  const before = structuredClone(context.model.rounds);
  const after = run(context.model, 'B', 'round.promote', { wishId: context.wishId, weekStart: '2026-11-02' });
  assert.deepEqual(after.rounds, before);
  assert.equal(after.revision, context.model.revision + 1);
});

test('different weeks have independent responses and preserve earlier confirmed arrangements', () => {
  const context = confirm(propose(ready()));
  const previous = structuredClone(context.model.rounds[0]);
  const model = run(context.model, 'B', 'round.promote', { wishId: context.wishId, weekStart: '2026-11-09' });
  assert.equal(model.rounds.length, 2);
  assert.deepEqual(model.rounds[0], previous);
  assert.deepEqual(model.rounds[1].intent, { A: null, B: 'yes' });
  assert.equal(model.rounds[1].confirmed, null);
});

test('returning a round retains past responses; reopening starts a fresh response round', () => {
  const context = ready();
  let model = run(context.model, 'A', 'round.return', { roundId: context.roundId });
  assert.equal(model.rounds[0].withdrawn, true);
  assert.deepEqual(model.rounds[0].intent, { A: 'yes', B: 'yes' });
  expectCode(() => run(model, 'B', 'round.respond', { roundId: context.roundId, value: 'yes' }), 'INVALID_STATE');
  model = run(model, 'B', 'round.promote', { wishId: context.wishId, weekStart: '2026-11-02' });
  assert.equal(model.rounds.length, 1);
  assert.equal(model.rounds[0].withdrawn, false);
  assert.deepEqual(model.rounds[0].intent, { A: null, B: 'yes' });
});

test('respond only changes the trusted member and pending or undecided is not agreement', () => {
  let context = ready();
  let model = run(context.model, 'A', 'round.respond', { roundId: context.roundId, value: 'talk', actor: 'B' });
  assert.deepEqual(model.rounds[0].intent, { A: 'talk', B: 'yes' });
  const offered=run(model, 'B', 'time.propose', { roundId: context.roundId, date: '2026-11-07', start: '10:00', end: '11:00' });
  assert.deepEqual(offered.rounds[0].proposal.votes,{A:false,B:true});
  model = run(model, 'B', 'round.respond', { roundId: context.roundId, value: 'no' });
  assert.deepEqual(model.rounds[0].intent, { A: 'talk', B: 'no' });
  expectCode(() => run(model, 'A', 'round.respond', { roundId: context.roundId, value: 'approved' }), 'VALIDATION');
});

test('a proposer gets one vote; a second click by the same member cannot confirm for the partner', () => {
  const context = propose(ready(), '2026-11-07', '10:00', '11:00', 'B');
  assert.deepEqual(context.model.rounds[0].proposal.votes, { A: false, B: true });
  const sameMember = confirm(context, 'B');
  assert.equal(sameMember.model.rounds[0].confirmed, null);
  assert.deepEqual(sameMember.model.rounds[0].proposal.votes, { A: false, B: true });
  const both = confirm(sameMember, 'A');
  assert.equal(both.model.rounds[0].proposal, null);
  assert.deepEqual(both.model.rounds[0].confirmed.votes, { A: true, B: true });
});

test('new time proposals invalidate old proposal IDs and old votes', () => {
  const first = propose(ready());
  const changed = propose(first, '2026-11-08', '14:00', '15:00', 'B');
  assert.notEqual(changed.proposalId, first.proposalId);
  assert.deepEqual(changed.model.rounds[0].proposal.votes, { A: false, B: true });
  expectCode(() => run(changed.model, 'A', 'time.confirm', { roundId: first.roundId, proposalId: first.proposalId }), 'STALE_PROPOSAL');
  expectCode(() => run(changed.model, 'A', 'time.withdraw', { roundId: first.roundId, proposalId: first.proposalId }), 'STALE_PROPOSAL');
});

test('dropping onto the same proposal or original time preserves its voting state', () => {
  const first = propose(ready());
  const unchanged = propose(first, '2026-11-07', '10:00', '11:00', 'B');
  assert.deepEqual(unchanged.model.rounds[0].proposal, first.model.rounds[0].proposal);
  const scheduled = confirm(first);
  const changed = propose(scheduled, '2026-11-08', '14:00', '15:00');
  const originalDrop = propose(changed, '2026-11-07', '10:00', '11:00', 'B');
  assert.equal(originalDrop.model.rounds[0].proposal,null);
  assert.equal(originalDrop.model.rounds[0].confirmed.date,'2026-11-07');
  assert.deepEqual(originalDrop.model.rounds[0].confirmed.votes,{A:true,B:true});
});

test('confirmed rescheduling releases old time and preserves consent; cancellation returns the wish to the library', () => {
  const scheduled = confirm(propose(ready()));
  const original = structuredClone(scheduled.model.rounds[0].confirmed);
  const changed = propose(scheduled, '2026-11-08', '14:00', '15:00');
  assert.equal(changed.model.rounds[0].proposal,null);assert.equal(changed.model.rounds[0].confirmed.date,'2026-11-08');assert.deepEqual(changed.model.rounds[0].timeHistory[0].confirmed,original);
  assert.ok(run(changed.model, 'B', 'personal.create', { title: '其他事情', date: original.date, start: original.start, end: original.end }).personal.length);
  expectCode(() => run(changed.model, 'A', 'round.return', { roundId: changed.roundId }), 'INVALID_STATE');
  const withdrawn = run(changed.model, 'B', 'round.cancel', { roundId: changed.roundId });
  assert.equal(withdrawn.rounds[0].proposal, null);
  assert.equal(withdrawn.rounds[0].confirmed,null);assert.equal(withdrawn.rounds[0].withdrawn,true);
});

test('either member reschedules a confirmed event directly and stale confirmations are rejected', () => {
  const scheduled = confirm(propose(ready()));
  const changed = propose(scheduled, '2026-11-08', '14:00', '15:00');
  assert.equal(changed.model.rounds[0].confirmed.date, '2026-11-08');
  assert.deepEqual(changed.model.rounds[0].confirmed.votes,{A:true,B:true});
  assert.equal(changed.model.rounds[0].proposal, null);
  expectCode(()=>confirm(changed),'STALE_PROPOSAL');
  const again=propose(changed,'2026-11-08','16:00','17:00','B');
  assert.equal(again.model.rounds[0].confirmed.start,'16:00');
  assert.deepEqual(again.model.rounds[0].confirmed.votes,{A:true,B:true});
  assert.equal(again.model.rounds[0].timeHistory.length,2);
});

test('confirmed changes check both calendars atomically and preserve the old commitment on conflict',()=>{
 const scheduled=confirm(propose(ready()));
 for(const actor of ['A','B']){
   const occupied=run(scheduled.model,actor,'personal.create',{title:'已有个人安排',date:'2026-11-08',start:'14:00',end:'15:00'});
   const before=structuredClone(occupied);
   expectCode(()=>run(occupied,'A','round.update',{roundId:scheduled.roundId,date:'2026-11-08',start:'14:00',end:'15:00',content:{title:'冲突修改',note:'',duration:1}}),'SCHEDULE_CONFLICT');
   assert.deepEqual(occupied,before);assert.equal(occupied.rounds[0].confirmed.date,'2026-11-07');
 }
});

test('legacy records with an outstanding proposal keep that invitation pending when its time changes',()=>{
 const scheduled=confirm(propose(ready()));const legacy=structuredClone(scheduled.model);
 legacy.rounds[0].proposal={id:'legacy-reschedule-pending',date:'2026-11-08',start:'14:00',end:'15:00',votes:{A:true,B:false}};
 const changed=run(legacy,'B','time.propose',{roundId:scheduled.roundId,date:'2026-11-08',start:'16:00',end:'17:00'});
 assert.equal(changed.rounds[0].confirmed,null);assert.deepEqual(changed.rounds[0].proposal.votes,{A:false,B:true});
 assert.equal(changed.rounds[0].timeHistory.at(-1).confirmed.date,'2026-11-07');
 assert.equal(changed.rounds[0].timeHistory.at(-1).proposal.id,'legacy-reschedule-pending');
});

test('another personal commitment added after a proposal blocks final confirmation', () => {
  const context = propose(ready());
  const model = run(context.model, 'B', 'personal.create', { title: '新增约会', date: '2026-11-07', start: '10:30', end: '11:30' });
  const before = structuredClone(model);
  expectCode(() => run(model, 'B', 'time.confirm', { roundId: context.roundId, proposalId: context.proposalId }), 'SCHEDULE_CONFLICT');
  assert.deepEqual(model, before);
});

test('candidate overlap is allowed, but confirming one prevents a conflicting final confirmation', () => {
  const first = propose(ready());
  const second = propose(ready(first.model, '2026-11-02', '逛展')); // Same tentative time.
  const firstConfirmed = run(second.model, 'B', 'time.confirm', { roundId: first.roundId, proposalId: first.proposalId });
  expectCode(() => run(firstConfirmed, 'B', 'time.confirm', { roundId: second.roundId, proposalId: second.proposalId }), 'SCHEDULE_CONFLICT');
});

test('personal appointments may overlap the partner but not oneself; adjacent intervals are allowed', () => {
  let model = run(createEmptyModel(), 'A', 'personal.create', { title: 'A 的事情', date: '2026-11-07', start: '10:00', end: '11:00' });
  model = run(model, 'B', 'personal.create', { title: 'B 的事情', date: '2026-11-07', start: '10:00', end: '11:00' });
  assert.equal(model.personal.length, 2);
  expectCode(() => run(model, 'A', 'personal.create', { title: '重叠', date: '2026-11-07', start: '10:30', end: '11:30' }), 'SCHEDULE_CONFLICT');
  model = run(model, 'A', 'personal.create', { title: '紧邻', date: '2026-11-07', start: '11:00', end: '12:00' });
  assert.equal(model.personal.length, 3);
});

test('personal moves exclude the same appointment and enforce ownership on the backend', () => {
  let model = run(createEmptyModel(), 'A', 'personal.create', { title: '我的事情', date: '2026-11-07', start: '10:00', end: '11:00' });
  const personalId = model.personal[0].id;
  expectCode(() => run(model, 'B', 'personal.move', { id: personalId, owner: 'B', date: '2026-11-07', start: '12:00', end: '13:00' }), 'FORBIDDEN');
  model = run(model, 'A', 'personal.move', { id: personalId, date: '2026-11-07', start: '10:30', end: '11:30' });
  assert.equal(model.personal[0].start, '10:30');
  assert.equal(model.personal[0].owner, 'A');
});

test('workday shading stores real-date overrides without blocking 09:00–21:00 scheduling', () => {
  let context = ready();
  let model = run(context.model, 'A', 'workday.set', { date: '2026-11-07', isWorkday: true });
  model = run(model, 'B', 'workday.set', { date: '2026-11-04', isWorkday: false });
  assert.deepEqual(model.workdays, { '2026-11-07': true, '2026-11-04': false });
  context = confirm(propose({ ...context, model }, '2026-11-07', '10:00', '11:00'));
  assert.ok(context.model.rounds[0].confirmed);
  model = run(context.model, 'A', 'workday.set', { date: '2026-11-07', isWorkday: false });
  assert.equal(Object.hasOwn(model.workdays, '2026-11-07'), false);
  assert.equal(model.workdays['2026-11-04'], false);
});

test('server validates calendar dates, Monday week start, positive duration and same-day time bounds', () => {
  const empty = createEmptyModel();
  for (const badDuration of [0, -1, 25, NaN, Infinity, '2']) {
    expectCode(() => run(empty, 'A', 'wish.create', { title: '错误时长', duration: badDuration }), 'VALIDATION');
  }
  for (const invalid of [
    { date: '2026-02-30', start: '10:00', end: '11:00' },
    { date: '2026-11-07', start: '09:99', end: '11:00' },
    { date: '2026-11-07', start: '23:00', end: '24:00' },
    { date: '2026-11-07', start: '11:00', end: '10:00' }
  ]) expectCode(() => run(empty, 'A', 'personal.create', { title: '错误时间', ...invalid }), 'VALIDATION');
  const context = ready();
  expectCode(() => run(context.model, 'A', 'round.promote', { wishId: context.wishId, weekStart: '2026-11-03' }), 'VALIDATION');
  expectCode(() => propose(context, '2026-11-09'), 'VALIDATION');
  const leap = run(empty, 'A', 'personal.create', { title: '闰日', date: '2028-02-29', start: '10:00', end: '11:00' });
  assert.equal(leap.personal[0].date, '2028-02-29');
});

test('actual memories use Shanghai current time and never implicitly complete scheduled events', () => {
  const scheduled = confirm(propose(ready())); // Future November 7 appointment.
  const rounds = structuredClone(scheduled.model.rounds);
  let model = run(scheduled.model, 'B', 'memory.create', { title: '中午散步', date: '2026-11-04', start: '12:00', participants: 'both', note: '很开心' });
  assert.equal(model.memories[0].author, 'B');
  assert.deepEqual(model.rounds, rounds);
  expectCode(() => run(model, 'A', 'memory.create', { title: '还没发生', date: '2026-11-04', start: '12:01', participants: 'both' }), 'VALIDATION');
  expectCode(() => run(model, 'A', 'memory.create', { title: '未来日期', date: '2026-11-05', start: '00:00', participants: 'A' }), 'VALIDATION');
  model = run(createEmptyModel(), 'A', 'memory.create', { title: '跨时区当日', date: '2026-11-05', start: '00:01', participants: 'A' }, undefined, { now: '2026-11-04T16:01:30Z' });
  assert.equal(model.memories[0].date, '2026-11-05');
});

test('production data is not limited to the demo item or notebook counts', () => {
  let model = createEmptyModel();
  for (let i = 0; i < 30; i++) model = run(model, 'A', 'wish.create', { title: `愿望 ${i}`, duration: 1 });
  for (let i = 0; i < 30; i++) model = run(model, 'B', 'memory.create', { title: `记事 ${i}`, date: '2026-11-03', start: '10:00', participants: 'both' });
  assert.equal(model.wishes.length, 30);
  assert.equal(model.memories.length, 30);
});

test('oversized or malformed snapshots fail explicitly without silently falling back to examples', () => {
  const oversized = createEmptyModel();
  oversized.wishes = Array.from({ length: 600 }, (_, index) => ({ id: `wish:${index}`, title: '愿望', note: '字'.repeat(2000), duration: 1, owner: 'A', createdAt: NOW.now }));
  expectCode(() => run(oversized, 'A', 'workday.set', { date: '2026-11-04', isWorkday: false }), 'STORAGE_LIMIT');
  const broken = propose(ready()).model;
  broken.rounds[0].proposal.votes.B = true;
  expectCode(() => run(broken, 'A', 'workday.set', { date: '2026-11-04', isWorkday: false }), 'VALIDATION');
  const empty = createEmptyModel();
  empty.workdays = { '__not_a_date__': true };
  expectCode(() => run(empty, 'A', 'wish.create', { title: '合法愿望', duration: 1 }), 'VALIDATION');
});

test('explicit legacy import preserves wishes, selected-week records, workdays and actual notes without inventing completion', () => {
  const legacy = {
    version: 1, revision: 98, weekStart: '2026-11-02', actor: 'B',
    wishes: [
      { id: 'ice', title: '吃雪糕', note: '', owner: 'A', duration: 2, inWeek: true, planningWeek: '2026-11-02', intent: { A: 'yes', B: null }, proposal: null, confirmed: null },
      { id: 'ride', title: '沿河骑车', note: '慢慢骑', owner: 'A', duration: 2, intent: { A: 'yes', B: 'yes' }, proposal: null, confirmed: { date: '2026-10-31', start: '15:00', end: '17:00', votes: { A: true, B: true } } },
      { id: 'library', title: '长期愿望', note: '', owner: 'B', duration: 1, inWeek: false, intent: { A: null, B: 'yes' }, proposal: null, confirmed: null }
    ],
    personal: [{ id: 'ball', title: '打球', owner: 'A', date: '2026-10-31', start: '09:00', end: '11:00' }],
    workdays: { '2026-10-31': true }, memories: [{ id: 'actual', title: '吃饭', date: '2026-11-03', start: '18:00', participants: 'both', note: '不错' }]
  };
  const before = structuredClone(legacy);
  const migrated = migrateLegacy({ modelContent: legacy }, NOW);
  assert.deepEqual(legacy, before);
  assert.equal(migrated.schemaVersion, 2);
  assert.equal(migrated.rounds.length, 2);
  assert.equal(migrated.rounds.find(round => round.wishId === 'ice').weekStart, '2026-11-02');
  assert.deepEqual(migrated.rounds.find(round => round.wishId === 'ice').intent, { A: 'yes', B: null });
  assert.equal(migrated.rounds.find(round => round.wishId === 'ride').weekStart, '2026-10-26');
  assert.equal(migrated.rounds.some(round => round.wishId === 'library'), false);
  assert.equal(migrated.memories.length, 1);
  assert.deepEqual(migrated.workdays, legacy.workdays);
  assert.equal(createEmptyModel().wishes.length, 0);
});

test('cross-week legacy rescheduling preserves old confirmed and new proposed slots in independent rounds', () => {
  const legacy = {
    wishes: [{ id: 'walk', title: '散步', owner: 'A', duration: 1, intent: { A: 'yes', B: 'yes' },
      confirmed: { date: '2026-11-01', start: '10:00', end: '11:00', votes: { A: true, B: true } },
      proposal: { date: '2026-11-08', start: '14:00', end: '15:00', votes: { A: true, B: false } }
    }], personal: []
  };
  const model = migrateLegacy(legacy, NOW);
  assert.equal(model.rounds.length, 2);
  assert.equal(model.rounds[0].confirmed.date, '2026-11-01');
  assert.equal(model.rounds[1].proposal.date, '2026-11-08');
  assert.deepEqual(model.rounds[1].proposal.votes, { A: true, B: false });
});

test('legacy import does not manufacture missing partner consent or accept future memories', () => {
  const legacy = { wishes: [{ id: 'bad', title: '无效安排', owner: 'A', duration: 1, intent: { A: 'yes', B: null }, confirmed: { date: '2026-11-07', start: '10:00', end: '11:00', votes: { A: true, B: true } } }], personal: [] };
  expectCode(() => migrateLegacy(legacy, NOW), 'VALIDATION');
  expectCode(() => migrateLegacy({ wishes: [], personal: [], memories: [{ id: 'future', title: '未来', date: '2026-11-05', start: '10:00', participants: 'both' }] }, NOW), 'VALIDATION');
});

test('invalid requests and missing records have explicit codes', () => {
  const model = createEmptyModel();
  expectCode(() => run(model, 'A', 'not.a.command', {}), 'VALIDATION');
  expectCode(() => run(model, 'A', 'round.promote', { wishId: 'missing', weekStart: '2026-11-02' }), 'NOT_FOUND');
  expectCode(() => run(model, 'A', 'wish.create', { title: ' ', duration: 1 }), 'VALIDATION');
  expectCode(() => run(model, 'A', 'wish.create', { title: '合法', duration: 1 }, 'bad request id'), 'VALIDATION');
  expectCode(() => run(model, 'A', 'wish.create', { title: '合法', duration: 1 }, 'valid-id', { now: 'bad-clock' }), 'VALIDATION');
});
