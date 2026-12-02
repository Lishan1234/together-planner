const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const { createPlannerService } = require(path.resolve(root, '../../cloudfunctions/planner/service.cjs'));
const { createEmptyModel, applyCommand } = require(path.resolve(root, '../../packages/domain/index.cjs'));
const appId = 'wx70180ed7c1d9c64d';
const copy = value => JSON.parse(JSON.stringify(value));
function loadStore() {
  for (const file of ['utils/store.js', 'utils/api.js', 'utils/page.js', 'config.js']) delete require.cache[require.resolve(path.join(root, file))];
  require(path.join(root, 'config.js')).cloudEnv = 'recovery-test-environment';
  const store = require(path.join(root, 'utils/store.js'));store.initialize();return store;
}
function fixture(t) {
  const previousWx = global.wx;
  const cache = new Map(), calls = [];
  let record = { wechatAppId: appId, members: { A: { cloudbaseUid: 'web-a', wechatOpenId: 'wx-a' }, B: { cloudbaseUid: 'web-b', wechatOpenId: 'wx-b' } }, model: createEmptyModel(), bindings: { A: null, B: null }, requests: [] };
  let queue = Promise.resolve(), loseReply = false, holdReply = false, resolveReply;
  const repository = { transact(callback) { const operation = queue.then(async () => { const output = await callback(copy(record));if (output.next) record = copy(output.next);return output.result; });queue = operation.catch(() => {});return operation; } };
  const service = createPlannerService({ store: repository, applyCommand, clock: () => new Date('2026-11-04T12:00:00Z'), wechatAppId: appId });
  global.wx = {
    cloud: { init() {}, async callFunction({ data }) {
      calls.push(copy(data));
      const result = await service(copy(data), { kind: 'wechat', appId, openId: 'wx-a' });
      if (data.action === 'command' && loseReply) { loseReply = false;throw new Error('The transaction committed but its reply was lost'); }
      if (data.action === 'command' && holdReply) { holdReply = false;return new Promise(resolve => { resolveReply = () => resolve({ result }); }); }
      return { result };
    } },
    getStorageSync: key => cache.has(key) ? copy(cache.get(key)) : undefined,
    setStorageSync: (key, value) => cache.set(key, copy(value)), removeStorageSync: key => cache.delete(key),
    showToast() {}, pageScrollTo() {}, stopPullDownRefresh() {}, reLaunch() {}, switchTab() {}
  };
  let store = loadStore();
  t.after(() => { store.stopPolling();global.wx = previousWx; });
  return { get store() { return store; }, get record() { return record; }, calls, loseNext() { loseReply = true; }, holdNext() { holdReply = true; }, release() { assert.ok(resolveReply);resolveReply(); }, reload() { store.stopPolling();store = loadStore();return store; } };
}
for (const [type, payload, collection] of [
  ['wish.create', { title: '唯一愿望', note: '测试内容', duration: 1 }, 'wishes'],
  ['memory.create', { title: '唯一记事', date: '2020-10-30', start: '09:00', participants: 'both', note: '测试内容' }, 'memories']
]) test(type + ': committed-but-lost reply survives bootstrap/restart and retries exactly once', async t => {
  const f = fixture(t);await f.store.refresh();f.loseNext();
  await assert.rejects(f.store.command(type, payload), error => error.code === 'NETWORK');
  assert.equal(f.record.model[collection].length, 1);
  const original = copy(f.calls.find(call => call.action === 'command'));
  await f.store.refresh();assert.equal(f.store.getState().model.revision, 1);
  assert.ok(f.store.getState().pendingSave);
  const beforeBlocked = f.calls.length;
  await assert.rejects(f.store.command('workday.set', { date: '2026-11-04', isWorkday: false }), error => error.code === 'PENDING_SAVE');
  assert.equal(f.calls.length, beforeBlocked);
  f.reload();await f.store.refresh();assert.ok(f.store.getState().pendingSave);
  await f.store.retryPending();
  const retried = f.calls.filter(call => call.action === 'command').at(-1);
  assert.deepEqual(retried, original);
  assert.equal(retried.expectedRevision, 0);
  assert.equal(f.record.model[collection].length, 1);
  assert.equal(f.record.model.revision, 1);
  assert.equal(f.record.requests.length, 1);
  assert.equal(f.store.getState().pendingSave, null);
});
test('successful reconciliation clears the old envelope so a later opposite-then-same setting is a new write', async t => {
  const f = fixture(t);await f.store.refresh();f.loseNext();
  const first = { date: '2026-11-04', isWorkday: false };
  await assert.rejects(f.store.command('workday.set', first), error => error.code === 'NETWORK');
  await f.store.refresh();
  // Property order does not create a new semantic operation.
  await f.store.command('workday.set', { isWorkday: false, date: '2026-11-04' });
  assert.equal(f.record.model.revision, 1);
  await f.store.command('workday.set', { date: first.date, isWorkday: true });
  await f.store.command('workday.set', first);
  const requests = f.calls.filter(call => call.action === 'command');
  assert.equal(requests[0].command.id, requests[1].command.id);
  assert.notEqual(requests[2].command.id, requests[3].command.id);
  assert.notEqual(requests[0].command.id, requests[3].command.id);
  assert.equal(f.record.model.revision, 3);
  assert.equal(f.record.model.workdays[first.date], false);
});
function loadPage(name) {
  const previousPage = global.Page;
  let definition;
  global.Page = value => { definition = value; };
  const file = path.join(root, 'pages', name, 'index.js');delete require.cache[require.resolve(file)];
  try { require(file); } finally { global.Page = previousPage; }
  return Object.assign({}, definition, { data: copy(definition.data), setData(values, callback) { for (const [key, value] of Object.entries(values)) { const parts = key.split('.');let target = this.data;for (const part of parts.slice(0, -1)) { if (!target[part]) target[part] = {};target = target[part]; }target[parts.at(-1)] = value; }if (callback) callback(); } });
}
for (const name of ['wishes', 'memories', 'week']) test(name + ': an in-flight save locks new drafts until its own reply finishes', async t => {
  const f = fixture(t);await f.store.refresh();
  const page = loadPage(name);page.onLoad();page.onShow();t.after(() => page.onHide());
  let saving;
  f.holdNext();
  if (name === 'week') { page.openPersonal(page.data.week, '10:00');page.formInput({ currentTarget: { dataset: { field: 'title' } }, detail: { value: '原安排' } });saving = page.saveForm(); }
  else {
    page.setData({ formOpen: true, draft: name === 'wishes' ? { title: '原愿望', note: '', duration: 1 } : { title: '原记事', date: '2020-10-30', start: '09:00', note: '' } });
    saving = name === 'wishes' ? page.saveWish() : page.saveMemory();
  }
  await new Promise(resolve => setImmediate(resolve));assert.equal(page.data.busy, true);
  const draft = copy(name === 'week' ? page.data.form : page.data.draft);
  if (name === 'week') { page.formInput({ currentTarget: { dataset: { field: 'title' } }, detail: { value: '不能覆盖的新安排' } });page.openPersonal(page.data.week, '15:00');page.closeForm();assert.deepEqual(page.data.form, draft); }
  else { page.draftInput({ currentTarget: { dataset: { field: 'title' } }, detail: { value: '不能覆盖的新草稿' } });if (name === 'wishes') page.newWish();else page.newMemory();page.closeForm();assert.deepEqual(page.data.draft, draft);assert.equal(page.data.formOpen, true); }
  f.release();await saving;assert.equal(page.data.busy, false);
  assert.equal(name === 'week' ? page.data.form : page.data.formOpen, name === 'week' ? null : false);
});
test('global reconciliation survives closing a form and preserves an edited new draft', async t => {
  const f = fixture(t);await f.store.refresh();
  const page = loadPage('wishes');page.onLoad();page.onShow();t.after(() => page.onHide());
  page.setData({ formOpen: true, draft: { title: '原愿望', note: '', duration: 1 } });f.loseNext();
  await page.saveWish();assert.ok(page.data.pendingSave);assert.equal(f.record.model.wishes.length, 1);
  page.closeForm();page.newWish();page.draftInput({ currentTarget: { dataset: { field: 'title' } }, detail: { value: '新的愿望' } });
  await page.saveWish();assert.equal(f.record.model.wishes.length, 1);assert.match(page.data.localError, /核对上次保存/);
  await page.retryPending();
  assert.equal(page.data.pendingSave, null);assert.equal(page.data.formOpen, true);assert.equal(page.data.draft.title, '新的愿望');assert.equal(f.record.model.wishes.length, 1);
  await page.saveWish();assert.equal(f.record.model.wishes.length, 2);assert.equal(f.record.model.wishes[1].title, '新的愿望');
});
test('reconciliation closes an unchanged original draft instead of leaving a duplicate-save affordance', async t => {
  const f = fixture(t);await f.store.refresh();
  const page = loadPage('wishes');page.onLoad();page.onShow();t.after(() => page.onHide());
  page.setData({ formOpen: true, draft: { title: '原愿望', note: '', duration: 1 } });f.loseNext();
  await page.saveWish();await page.retryPending();
  assert.equal(page.data.formOpen, false);assert.equal(page.data.draft.title, '');assert.equal(f.record.model.wishes.length, 1);
});
test('memory and schedule reconciliation never clear drafts whose fields changed', t => {
  fixture(t);
  const memory = loadPage('memories');memory._state = { actor: 'A' };
  memory.setData({ formOpen: true, participantIndex: 0, draft: { title: '改过的记事', date: '2020-10-30', start: '09:00', note: '' } });
  const memoryCommand = { type: 'memory.create', payload: { title: '原记事', date: '2020-10-30', start: '09:00', participants: 'both', note: '' } };
  memory.onPendingConfirmed(memoryCommand);assert.equal(memory.data.formOpen, true);assert.equal(memory.data.draft.title, '改过的记事');
  memory.setData({ 'draft.title': '原记事' });memory.onPendingConfirmed(memoryCommand);assert.equal(memory.data.formOpen, false);
  const week = loadPage('week');week.setData({ form: { kind: 'time', roundId: 'round', date: '2026-11-04', start: '14:00', end: '15:00' }, selectedSource: { roundId: 'round' } });
  const timeCommand = { type: 'time.propose', payload: { roundId: 'round', date: '2026-11-04', start: '12:00', end: '13:00' } };
  week.onPendingConfirmed(timeCommand);assert.equal(week.data.form.start, '14:00');
  week.setData({ 'form.start': '12:00', 'form.end': '13:00' });week.onPendingConfirmed(timeCommand);assert.equal(week.data.form, null);assert.equal(week.data.selectedSource, null);
});

test('a stale library action does not promote a wish removed by the other refresh', async t => {
  const f = fixture(t);
  const page = loadPage('wishes');
  page._state = { actor: 'A', model: { wishes: [{ id: 'removed', deletedAt: '2026-11-05T01:00:00Z' }] } };
  await page.promote({ currentTarget: { dataset: { id: 'removed' } } });
  assert.equal(f.calls.length, 0);
  assert.match(page.data.localError, /已从长期清单移除/);
});

test('choosing a promoted round uses its snapshot title and estimate after the library changes', t => {
  fixture(t);
  const page = loadPage('week');
  page.setData({ week: '2026-11-02' });
  page._state = { actor: 'A', model: { wishes: [{ id: 'wish', title: '后来改成爬山', duration: 4, deletedAt: '2026-11-05T01:00:00Z' }], rounds: [{ id: 'round', wishId: 'wish', weekStart: '2026-11-02', withdrawn: false, intent: { A: 'yes', B: 'yes' }, wishSnapshot: { title: '原定散步', note: '', duration: 1.5 }, proposal: null, confirmed: null }] } };
  page.pickRound('round');
  assert.deepEqual(page.data.selectedSource, { roundId: 'round', title: '原定散步', duration: 90 });
});
