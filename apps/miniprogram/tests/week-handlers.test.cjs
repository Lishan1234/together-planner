'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const { createPlannerService } = require(path.resolve(root, '../../cloudfunctions/planner/service.cjs'));
const { createEmptyModel, applyCommand } = require(path.resolve(root, '../../packages/domain/index.cjs'));
const copy = value => JSON.parse(JSON.stringify(value));
const appId = 'wx70180ed7c1d9c64d';
let seedId = 0;
const run = (model, actor, type, payload) => applyCommand(model, actor, { id: 'week-seed-' + (++seedId), type, payload }, { now: '2026-11-04T04:00:00Z' });
function addRound(model, { kind = 'ready', weekStart = '2026-11-02', title = '一起散步', start = '10:00' } = {}) {
  model = run(model, 'A', 'wish.create', { title, note: '', duration: 1.5 });
  const wishId = model.wishes.at(-1).id;
  model = run(model, kind === 'mine' ? 'B' : 'A', 'round.promote', { wishId, weekStart });
  const roundId = model.rounds.at(-1).id;
  if (!['mine', 'waiting'].includes(kind)) model = run(model, 'B', 'round.respond', { roundId, value: kind === 'undecided' ? 'talk' : kind === 'deferred' ? 'no' : 'yes' });
  if (['proposal', 'confirmed'].includes(kind)) model = run(model, 'B', 'time.propose', { roundId, date: weekStart, start, end: start.slice(0, 2) + ':30' });
  if (kind === 'confirmed') model = run(model, 'A', 'time.confirm', { roundId, proposalId: model.rounds.at(-1).proposal.id });
  return { model, wishId, roundId };
}
function fixture(t, model = createEmptyModel()) {
  const previousWx = global.wx;
  let record = { wechatAppId: appId, members: { A: { cloudbaseUid: 'web-a', wechatOpenId: 'wx-a' }, B: { cloudbaseUid: 'web-b', wechatOpenId: 'wx-b' } }, model, bindings: { A: null, B: null }, requests: [] };
  const calls = [], scrolls = [], cache = new Map([['together.week', '2026-11-02']]);
  let queue = Promise.resolve(), loseReply = false;
  const repository = { transact(callback) { const job = queue.then(async () => { const out = await callback(copy(record));if (out.next) record = copy(out.next);return out.result; });queue = job.catch(() => {});return job; } };
  const service = createPlannerService({ store: repository, applyCommand, clock: () => new Date('2026-11-04T04:00:00Z'), wechatAppId: appId });
  global.wx = {
    cloud: { init() {}, async callFunction({ data }) { calls.push(copy(data));const result = await service(copy(data), { kind: 'wechat', appId, openId: 'wx-a' });if (data.action === 'command' && loseReply) { loseReply = false;throw new Error('Reply lost after commit'); }return { result }; } },
    getStorageSync: key => cache.get(key), setStorageSync: (key, value) => cache.set(key, copy(value)), removeStorageSync: key => cache.delete(key),
    showToast() {}, pageScrollTo: options => scrolls.push(options), stopPullDownRefresh() {}, reLaunch() {}, switchTab() {}
  };
  for (const file of ['utils/store.js', 'utils/api.js', 'utils/page.js', 'config.js', 'pages/week/index.js']) delete require.cache[require.resolve(path.join(root, file))];
  require(path.join(root, 'config.js')).cloudEnv = 'week-handler-test';
  const store = require(path.join(root, 'utils/store.js'));store.initialize();
  const previousPage = global.Page;let definition;
  global.Page = value => { definition = value; };
  try { require(path.join(root, 'pages/week/index.js')); } finally { global.Page = previousPage; }
  const page = Object.assign({}, definition, { data: copy(definition.data), setData(values, callback) { for (const [key, value] of Object.entries(values)) { const fields = key.split('.');let target = this.data;for (const field of fields.slice(0, -1)) { if (!target[field]) target[field] = {};target = target[field]; }target[fields.at(-1)] = value; }if (callback) callback(); } });
  t.after(() => { page.onHide();store.stopPolling();global.wx = previousWx; });
  return { page, store, calls, scrolls, get record() { return record; }, async start() { await store.refresh();page.onLoad();page.onShow();await store.refresh();page.setData({ selectedDay: '2026-11-02' });page.render(store.getState()); }, change(actor, type, payload) { record.model = run(record.model, actor, type, payload); }, loseNext() { loseReply = true; } };
}
const target = dataset => ({ currentTarget: { dataset } });
const input = (field, value) => ({ currentTarget: { dataset: { field } }, detail: { value } });
const commands = f => f.calls.filter(call => call.action === 'command');

test('week opens on the schedule and keeps each response group in the discussion tab', async t => {
  let model = createEmptyModel();
  for (const kind of ['mine', 'ready', 'waiting', 'undecided', 'deferred', 'confirmed']) model = addRound(model, { kind }).model;
  const f = fixture(t, model);await f.start();
  assert.equal(f.page.data.activeTab, 'schedule');
  assert.equal(f.page.data.responseCount, 0);
  for (const kind of ['mine', 'ready', 'waiting', 'undecided', 'deferred']) assert.equal(f.page.data.groups[kind].length, 0, kind);
  assert.equal(f.page.data.groups.scheduled.length,1);
  f.page.selectTab(target({ tab: 'discussion' }));assert.equal(f.page.data.activeTab, 'discussion');
  f.page.toggleWaiting();f.page.toggleExtra();f.page.toggleDeferred();
  assert.ok(f.page.data.waitingOpen && f.page.data.extraOpen && f.page.data.deferredOpen);
  assert.equal(commands(f).length, 0, 'local navigation never writes shared data');
});

test('choosing a ready round returns to schedule and a slot opens a snapshot-based time draft', async t => {
  const seeded = addRound(createEmptyModel());
  const f = fixture(t, seeded.model);await f.start();
  f.change('A', 'wish.update', { wishId: seeded.wishId, title: '后来改成旅行', note: '', duration: 4 });await f.store.refresh();
  f.page.selectTab(target({ tab: 'discussion' }));f.page.pickRound(seeded.roundId);
  assert.equal(f.page.data.activeTab, 'schedule');assert.equal(f.page.data.selectedSource.title, '一起散步');
  assert.equal(f.scrolls.at(-1).selector, '#calendar-day');
  f.page.tapSlot(target({ minute: 600 }));
  assert.equal(f.page.data.form.kind, 'time');assert.equal(f.page.data.form.end, '11:30');
  assert.equal(commands(f).length, 0);
  await f.page.saveForm();
  assert.deepEqual(commands(f).at(-1).command.payload, { roundId: seeded.roundId, date: '2026-11-02', start: '10:00', end: '11:30' });
  const round = f.record.model.rounds[0];assert.deepEqual(round.proposal.votes, { A: true, B: false });assert.equal(round.confirmed, null);assert.equal(f.page.data.form, null);
});

test('workday gray time remains schedulable and the detail mask dismisses read-only details', async t => {
  const f = fixture(t);await f.start();assert.equal(f.page.data.isWorkday, true);
  f.page.tapSlot(target({ minute: 780 }));f.page.formInput(input('title', '午后给自己留时间'));
  assert.equal(f.page.data.form.start, '13:00');await f.page.saveForm();
  assert.equal(f.record.model.personal.length, 1);
  f.page.showEvent(target({ key: 'p:' + f.record.model.personal[0].id }));assert.equal(f.page.data.detail.canMove, true);
  f.page.closeSheet();assert.equal(f.page.data.detail, null);assert.equal(f.page.data.form, null);
  await f.page.toggleWorkday();assert.equal(f.page.data.isWorkday, false);assert.equal(f.record.model.workdays['2026-11-02'], false);
  assert.equal(f.record.model.personal.length, 1);
});

test('personal calendar editing saves title and soft deletion removes the event after confirmation',async t=>{
 const f=fixture(t);await f.start();
 f.page.openPersonal('2026-11-02','10:00');f.page.formInput(input('title','读书'));await f.page.saveForm();
 const id=f.record.model.personal[0].id;
 f.page.showEvent(target({key:'p:'+id}));f.page.editDetail();f.page.formInput(input('title','写作'));await f.page.saveForm();
 assert.equal(f.record.model.personal[0].title,'写作');assert.equal(commands(f).at(-1).command.type,'personal.update');
 f.page.showEvent(target({key:'p:'+id}));let modal;global.wx.showModal=options=>{modal=options;};f.page.deleteDetail();
 assert.equal(f.record.model.personal[0].deletedAt,undefined);await modal.success({confirm:true});
 assert.ok(f.record.model.personal[0].deletedAt);assert.equal(f.page.data.timeline.events.length,0);
});

test('editing and cancelling a shared calendar event keeps original commitment and a cancellation history',async t=>{
 const seeded=addRound(createEmptyModel(),{kind:'confirmed'});const f=fixture(t,seeded.model);await f.start();
 f.page.showEvent(target({key:seeded.roundId+':confirmed'}));const original=copy(f.record.model.rounds[0].confirmed);
 f.page.editDetail();f.page.formInput(input('title','一起爬山'));await f.page.saveForm();
 assert.deepEqual(f.record.model.rounds[0].confirmed,original);assert.equal(f.record.model.rounds[0].proposal,null);assert.equal(f.record.model.rounds[0].wishSnapshot.title,'一起爬山');
 f.page.showEvent(target({key:seeded.roundId+':confirmed'}));let modal;global.wx.showModal=options=>{modal=options;};f.page.deleteDetail();await modal.success({confirm:true});
 assert.equal(f.record.model.rounds[0].withdrawn,true);assert.equal(f.page.data.timeline.events.length,0);assert.deepEqual(f.record.model.rounds[0].cancellations[0].confirmed,original);
});

test('mobile rescheduling of a confirmed event keeps both confirmations and no pending response',async t=>{
 const seeded=addRound(createEmptyModel(),{kind:'confirmed'});const f=fixture(t,seeded.model);await f.start();const original=copy(f.record.model.rounds[0].confirmed);
 f.page.showEvent(target({key:seeded.roundId+':confirmed'}));f.page.editDetail();assert.equal(f.page.data.form.confirmed,true);
 f.page.formInput(input('end','11:30'));await f.page.saveForm();
 const round=f.record.model.rounds[0];assert.equal(round.proposal,null);assert.equal(round.confirmed.end,'11:30');assert.deepEqual(round.confirmed.votes,{A:true,B:true});assert.deepEqual(round.timeHistory[0].confirmed,original);
 assert.equal(f.page.data.responseCount,0);assert.equal(f.page.data.timeline.events[0].type,'confirmed');assert.equal(f.page.data.form,null);
});

test('mobile editing an unconfirmed invitation keeps a single vote and still needs the partner',async t=>{
 const seeded=addRound(createEmptyModel(),{kind:'proposal'});const f=fixture(t,seeded.model);await f.start();
 f.page.showEvent(target({key:seeded.roundId+':proposal'}));f.page.editDetail();assert.equal(f.page.data.form.confirmed,false);
 f.page.formInput(input('end','11:30'));await f.page.saveForm();
 const round=f.record.model.rounds[0];assert.equal(round.confirmed,null);assert.equal(round.proposal.end,'11:30');assert.deepEqual(round.proposal.votes,{A:true,B:false});
});

test('date picker navigates any week including year boundaries and clears the old week draft', async t => {
  const f = fixture(t);await f.start();f.page.openPersonal('2026-11-02', '10:00');
  f.page.chooseWeek({ detail: { value: '2027-01-01' } });
  assert.equal(f.page.data.week, '2026-12-28');assert.equal(f.page.data.days[6].date, '2027-01-03');assert.equal(f.page.data.form, null);
  f.page.selectDay(target({ date: '2027-01-02' }));assert.equal(f.page.data.selectedDay, '2027-01-02');
  f.page.selectDay(target({ date: '2027-01-04' }));assert.equal(f.page.data.selectedDay, '2027-01-02');
  f.page.setWeek('2027-02-30');assert.equal(f.page.data.week, '2026-12-28');assert.match(f.page.data.localError, /有效日期/);
  assert.equal(commands(f).length, 0);
});

test('a refreshed replacement proposal closes stale details and confirmation uses the exact new proposal id', async t => {
  const seeded = addRound(createEmptyModel(), { kind: 'proposal' });
  const f = fixture(t, seeded.model);await f.start();
  f.page.showEvent(target({ key: seeded.roundId + ':proposal' }));
  const oldId = f.page.data.detail.proposalId;
  f.change('B', 'time.propose', { roundId: seeded.roundId, date: '2026-11-02', start: '12:00', end: '13:00' });await f.store.refresh();
  assert.equal(f.page.data.detail, null);
  await f.page.onTaskAction({ detail: { action: 'confirm', roundid: seeded.roundId, proposalid: oldId } });
  assert.equal(commands(f).length, 0);assert.match(f.page.data.localError, /已更新/);
  f.page.showEvent(target({ key: seeded.roundId + ':proposal' }));const newId = f.page.data.detail.proposalId;
  assert.notEqual(newId, oldId);await f.page.confirmDetail();
  assert.equal(commands(f).at(-1).command.payload.proposalId, newId);assert.equal(f.record.model.rounds[0].confirmed.id, newId);assert.equal(f.page.data.detail, null);
});

test('a time draft never overwrites a proposal changed by the other device while it was open', async t => {
  const seeded = addRound(createEmptyModel());const f = fixture(t, seeded.model);await f.start();
  f.page.pickRound(seeded.roundId);f.page.tapSlot(target({ minute: 600 }));
  f.change('B', 'time.propose', { roundId: seeded.roundId, date: '2026-11-02', start: '14:00', end: '15:00' });await f.store.refresh();
  await f.page.saveForm();assert.equal(commands(f).length, 0);assert.equal(f.page.data.form.start, '10:00');assert.match(f.page.data.localError, /已变化/);
  assert.equal(f.record.model.rounds[0].proposal.start, '14:00');
});

test('a committed personal save with a lost reply stays in the sheet until reconciliation, without duplication', async t => {
  const f = fixture(t);await f.start();f.page.tapSlot(target({ minute: 600 }));f.page.formInput(input('title', '唯一的安排'));f.loseNext();
  await f.page.saveForm();assert.ok(f.page.data.pendingSave);assert.ok(f.page.data.form);assert.equal(f.record.model.personal.length, 1);
  const first = commands(f)[0];await f.page.retryPending();
  assert.deepEqual(commands(f).at(-1), first);assert.equal(f.record.model.personal.length, 1);assert.equal(f.page.data.pendingSave, null);assert.equal(f.page.data.form, null);
});

test('late form events cannot reopen a closed sheet and malformed times never write', async t => {
  const f = fixture(t);await f.start();f.page.openPersonal('2026-11-02', '10:00');f.page.closeForm();
  f.page.formInput(input('title', '迟到的输入'));assert.equal(f.page.data.form, null);
  f.page.openPersonal('2026-11-02', '10:00');f.page.formInput(input('title', '长'.repeat(120)));f.page.formInput(input('start', 'bad'));
  await f.page.saveForm();assert.equal(commands(f).length, 0);assert.match(f.page.data.localError, /有效的起止时间/);
  f.page.formInput(input('start', '10:00'));await f.page.saveForm();assert.equal(f.record.model.personal[0].title.length, 120);
});

test('an open move form cannot overwrite a personal appointment moved from another device', async t => {
  let model = run(createEmptyModel(), 'A', 'personal.create', { title: '已有安排', date: '2026-11-02', start: '10:00', end: '11:00' });
  const f = fixture(t, model);await f.start();const id = f.record.model.personal[0].id;
  f.page.showEvent(target({ key: 'p:' + id }));f.page.movePersonal();f.page.formInput(input('start', '12:00'));f.page.formInput(input('end', '13:00'));
  f.change('A', 'personal.move', { id, date: '2026-11-02', start: '14:00', end: '15:00' });await f.store.refresh();
  await f.page.saveForm();assert.equal(commands(f).length, 0);assert.equal(f.page.data.form.start, '12:00');assert.match(f.page.data.localError, /安排已变化/);
  assert.equal(f.record.model.personal[0].start, '14:00');
});

test('round-card does not emit a second action while busy and preserves exact round/proposal identifiers', () => {
  const previous = global.Component;let component;
  global.Component = value => { component = value; };
  const file = path.join(root, 'components/round-card/index.js');delete require.cache[require.resolve(file)];
  try { require(file); } finally { global.Component = previous; }
  const sent = [], instance = { data: { busy: true }, triggerEvent: (...args) => sent.push(args) };
  const dataset = { action: 'confirm', roundid: 'round-selected-week', proposalid: 'proposal-current' };
  component.methods.act.call(instance, target(dataset));assert.equal(sent.length, 0);
  instance.data.busy = false;component.methods.act.call(instance, target(dataset));assert.deepEqual(sent, [['action', dataset]]);
});

test('a weekly blank slot uses its own date when the selected day is another column', async t => {
  const f = fixture(t);await f.start();
  assert.equal(f.page.data.selectedDay, '2026-11-02');
  f.page.tapSlot(target({ date: '2026-11-07', minute: 600 }));
  assert.equal(f.page.data.form.kind, 'personal');
  assert.equal(f.page.data.form.date, '2026-11-07');
  assert.equal(f.page.data.form.start, '10:00');
  assert.equal(commands(f).length, 0, 'opening a weekly slot only creates a local draft');
  f.page.formInput(input('title', '周六自己的安排'));await f.page.saveForm();
  assert.deepEqual(commands(f).at(-1).command.payload, { title: '周六自己的安排', date: '2026-11-07', start: '10:00', end: '11:00' });
  assert.equal(f.record.model.personal[0].date, '2026-11-07');
});

test('a weekly shared slot keeps the selected round snapshot and proposes on the tapped Sunday', async t => {
  const seeded = addRound(createEmptyModel());
  const f = fixture(t, seeded.model);await f.start();
  f.change('A', 'wish.update', { wishId: seeded.wishId, title: '后来改成长途旅行', note: '新的备注', duration: 4 });await f.store.refresh();
  f.page.pickRound(seeded.roundId);
  f.page.tapSlot(target({ date: '2026-11-08', minute: 720 }));
  assert.equal(f.page.data.form.title, '一起散步');
  assert.equal(f.page.data.form.date, '2026-11-08');
  assert.equal(f.page.data.form.end, '13:30');
  assert.equal(commands(f).length, 0);
  await f.page.saveForm();
  assert.deepEqual(commands(f).at(-1).command.payload, { roundId: seeded.roundId, date: '2026-11-08', start: '12:00', end: '13:30' });
  assert.deepEqual(f.record.model.rounds[0].proposal.votes, { A: true, B: false });
  assert.equal(f.record.model.rounds[0].confirmed, null);
});

test('weekly details survive a same-data refresh outside the selected day and reject a replaced proposal', async t => {
  const seeded = addRound(createEmptyModel(), { kind: 'ready' });
  seeded.model = run(seeded.model, 'B', 'time.propose', { roundId: seeded.roundId, date: '2026-11-07', start: '12:00', end: '13:00' });
  const f = fixture(t, seeded.model);await f.start();
  assert.equal(f.page.data.selectedDay, '2026-11-02');
  f.page.showEvent(target({ date: '2026-11-07', key: seeded.roundId + ':proposal' }));
  assert.equal(f.page.data.detail.date, '2026-11-07');
  const oldId = f.page.data.detail.proposalId;
  await f.store.refresh();
  assert.equal(f.page.data.detail.proposalId, oldId, 'a weekly detail must not be checked against only the selected day');
  f.change('B', 'time.propose', { roundId: seeded.roundId, date: '2026-11-08', start: '17:00', end: '18:00' });await f.store.refresh();
  assert.equal(f.page.data.detail, null);
  await f.page.onTaskAction({ detail: { action: 'confirm', roundid: seeded.roundId, proposalid: oldId } });
  assert.equal(commands(f).length, 0);assert.match(f.page.data.localError, /已更新/);
  f.page.showEvent(target({ date: '2026-11-07', key: seeded.roundId + ':proposal' }));
  assert.equal(f.page.data.detail, null, 'an old column cannot open the replacement proposal from another date');
  f.page.showEvent(target({ date: '2026-11-08', key: seeded.roundId + ':proposal' }));
  const newId = f.page.data.detail.proposalId;assert.notEqual(newId, oldId);
  await f.page.confirmDetail();
  assert.equal(commands(f).at(-1).command.payload.proposalId, newId);
  assert.equal(f.record.model.rounds[0].confirmed.date, '2026-11-08');
});

test('weekly and daily navigation never write and invalid weekly target dates never create drafts', async t => {
  const f = fixture(t);await f.start();
  assert.equal(f.page.data.calendarMode, 'week');
  f.page.selectCalendarMode(target({ mode: 'day' }));assert.equal(f.page.data.calendarMode, 'day');
  f.page.selectCalendarMode(target({ mode: 'week' }));assert.equal(f.page.data.calendarMode, 'week');
  f.page.selectCalendarMode(target({ mode: 'month' }));assert.equal(f.page.data.calendarMode, 'week');
  f.page.showDay(target({ date: '2026-11-08' }));
  assert.equal(f.page.data.selectedDay, '2026-11-08');assert.equal(f.page.data.calendarMode, 'day');
  for (const date of ['2026-11-09', '2026-02-30', 'not-a-date', '']) {
    f.page.selectCalendarMode(target({ mode: 'week' }));
    f.page.showDay(target({ date }));
    assert.equal(f.page.data.selectedDay, '2026-11-08');assert.equal(f.page.data.calendarMode, 'week');
    f.page.tapSlot(target({ date, minute: 600 }));assert.equal(f.page.data.form, null, date + ' cannot create a slot draft');
  }
  assert.equal(commands(f).length, 0);
  assert.equal(f.record.model.personal.length, 0);assert.equal(f.record.model.rounds.length, 0);
});

test('mobile creates a shared slot in one command and metadata edits keep consent',async t=>{
 const f=fixture(t);await f.start();f.page.openPersonal('2026-11-07','10:00');f.page.selectParticipants(target({value:'both'}));f.page.formInput(input('title','一起喝咖啡'));await f.page.saveForm();
 assert.equal(f.record.model.personal.length,0);assert.equal(f.record.model.wishes.length,1);assert.deepEqual(f.record.model.rounds[0].proposal.votes,{A:true,B:false});assert.equal(commands(f).at(-1).command.type,'schedule.offer');
});
