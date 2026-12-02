const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createPlannerService } = require('../../../cloudfunctions/planner/service.cjs');
const { createEmptyModel, applyCommand } = require('../../../packages/domain/index.cjs');
const copy = value => JSON.parse(JSON.stringify(value));
const appId = 'wx70180ed7c1d9c64d';
const root = path.resolve(__dirname, '..');
function fixture(t) {
  const previousWx = global.wx;
  let record = { wechatAppId: appId, members: { A: { cloudbaseUid: 'web-a', wechatOpenId: 'wx-a' }, B: { cloudbaseUid: 'web-b', wechatOpenId: 'wx-b' } }, model: createEmptyModel(), bindings: { A: null, B: null }, requests: [] };
  let queuedRead = null;
  const cache = new Map();
  const service = createPlannerService({ store: { async transact(operation) { const result = await operation(copy(record)); if (result.next) record = copy(result.next); return result.result; } }, applyCommand, clock: () => new Date('2026-11-05T12:00:00Z'), wechatAppId: appId });
  global.wx = { cloud: { init() {}, async callFunction({ data }) { if (data.action === 'bootstrap' && queuedRead) { const read = queuedRead; queuedRead = null; return read; } return { result: await service(data, { kind: 'wechat', appId, openId: 'wx-a' }) }; } }, getStorageSync: key => cache.get(key), setStorageSync: (key, value) => cache.set(key, copy(value)), removeStorageSync: key => cache.delete(key), showToast() {}, stopPullDownRefresh() {}, pageScrollTo() {}, reLaunch() {}, switchTab() {} };
  for (const file of ['utils/store.js', 'utils/api.js', 'utils/page.js', 'config.js']) delete require.cache[require.resolve(path.join(root, file))];
  require(path.join(root, 'config.js')).cloudEnv = 'mobile-continuity-test';
  const store = require(path.join(root, 'utils/store.js')); store.initialize();
  t.after(() => { store.stopPolling(); global.wx = previousWx; });
  return { store, get record() { return record; }, service, holdRead() { let release; queuedRead = new Promise(resolve => { release = resolve; }); return error => release({ result: { ok: false, error } }); } };
}
function loadPage(name) {
  const previousPage = global.Page;
  let definition;
  global.Page = value => { definition = value; };
  const file = path.join(root, 'pages', name, 'index.js'); delete require.cache[require.resolve(file)];
  try { require(file); } finally { global.Page = previousPage; }
  return Object.assign({}, definition, { data: copy(definition.data), setData(values, callback) { for (const [key, value] of Object.entries(values)) { const parts = key.split('.'); let target = this.data; for (const part of parts.slice(0, -1)) target = target[part]; target[parts.at(-1)] = value; } if (callback) callback(); } });
}
test('a late unbound bootstrap cannot erase a successful binding response', async t => {
  const f = fixture(t);
  const release = f.holdRead();
  const oldRead = f.store.refresh();
  // An already-linked identity exercises the same successful receive path as a
  // first binding, without inventing a second member or bypassing the service.
  const originalCall = global.wx.cloud.callFunction;
  global.wx.cloud.callFunction = ({ data }) => data.action === 'claimBinding'
    ? originalCall({ data: { action: 'bootstrap' } }) : originalCall({ data });
  await f.store.claimBinding('one-time-code');
  assert.equal(f.store.getState().status, 'ready');
  release({ code: 'BINDING_REQUIRED', message: 'old read was unbound' });
  await assert.rejects(oldRead, error => error.code === 'BINDING_REQUIRED');
  assert.equal(f.store.getState().status, 'ready');
  assert.equal(f.store.getState().actor, 'A');
  assert.ok(f.store.getState().model);
});
test('a late failed refresh cannot replace the snapshot confirmed by a save', async t => {
  const f = fixture(t); await f.store.refresh();
  const release = f.holdRead(); const oldRead = f.store.refresh();
  await f.store.command('workday.set', { date: '2026-11-05', isWorkday: false });
  release({ code: 'BINDING_REQUIRED', message: 'stale identity result' });
  await assert.rejects(oldRead);
  assert.equal(f.store.getState().status, 'ready');
  assert.equal(f.store.getState().model.workdays['2026-11-05'], false);
  assert.equal(f.store.getState().error, '');
});
test('an initial failed read still enters binding instead of silently showing an empty space', async t => {
  const f = fixture(t); const release = f.holdRead(); const read = f.store.refresh();
  release({ code: 'BINDING_REQUIRED', message: 'bind first' });
  await assert.rejects(read); assert.equal(f.store.getState().status, 'binding');
});
test('memory sheet keeps a dirty draft on outside tap and writes the same record visible to the web member', async t => {
  const f = fixture(t); await f.store.refresh();
  const page = loadPage('memories'); page.onLoad(); page.onShow(); t.after(() => page.onHide());
  page.newMemory(); page.setData({ draft: { title: '江边散步', note: '风很舒服', date: '2020-10-30', start: '16:00' } });
  page.backdropForm(); assert.equal(page.data.formOpen, true); assert.equal(page.data.draft.title, '江边散步');
  page.closeForm(); assert.equal(page.data.formOpen, false); page.newMemory(); assert.equal(page.data.draft.note, '风很舒服');
  await page.saveMemory(); assert.equal(page.data.formOpen, false);
  const result = await f.service({ action: 'bootstrap' }, { kind: 'web', uid: 'web-b' });
  assert.equal(result.ok, true); assert.equal(result.data.model.memories.length, 1);
  assert.equal(result.data.model.memories[0].title, '江边散步'); assert.equal(result.data.model.memories[0].participants, 'both');
  assert.equal(page.data.memories[0].showDate, true);
});
test('mobile and web share the complete wish, response, time proposal and confirmation flow', async t => {
  const f = fixture(t); await f.store.refresh();
  await f.store.command('wish.create', { title: '一起走走', note: '', duration: 1 });
  const wishId = f.record.model.wishes[0].id;
  await f.store.command('round.promote', { wishId, weekStart: '2026-11-02' });
  const roundId = f.record.model.rounds[0].id;
  let sequence = 0;
  const webCommand = async (type, payload) => {
    const result = await f.service({ action: 'command', scheduleProtocol:2, expectedRevision: f.record.model.revision, command: { id: 'web-flow-' + (++sequence), type, payload } }, { kind: 'web', uid: 'web-b' });
    assert.equal(result.ok, true, JSON.stringify(result)); return result.data;
  };
  await webCommand('round.respond', { roundId, value: 'yes' }); await f.store.refresh();
  await f.store.command('time.propose', { roundId, date: '2026-11-07', start: '10:00', end: '11:00' });
  const proposalId = f.record.model.rounds[0].proposal.id;
  assert.equal(f.record.model.rounds[0].confirmed, null);
  await webCommand('time.confirm', { roundId, proposalId }); await f.store.refresh();
  const round = f.store.getState().model.rounds[0];
  assert.equal(round.proposal, null); assert.equal(round.confirmed.start, '10:00');
  assert.deepEqual(round.confirmed.votes, { A: true, B: true });
});
