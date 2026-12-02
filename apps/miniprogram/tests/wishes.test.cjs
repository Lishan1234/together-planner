const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const root = path.resolve(__dirname, '..');
const { createPlannerService } = require(path.resolve(root, '../../cloudfunctions/planner/service.cjs'));
const { createEmptyModel, applyCommand } = require(path.resolve(root, '../../packages/domain/index.cjs'));
const view = require('../utils/view');
const copy = value => JSON.parse(JSON.stringify(value));
const appId = 'wx70180ed7c1d9c64d';
const event = id => ({ currentTarget: { dataset: { id } } });
const input = (field, value) => ({ currentTarget: { dataset: { field } }, detail: { value } });
function loadPage() {
  const previous = global.Page;
  let definition;
  global.Page = value => { definition = value; };
  const file = path.join(root, 'pages/wishes/index.js');
  delete require.cache[require.resolve(file)];
  try { require(file); } finally { global.Page = previous; }
  return Object.assign({}, definition, { data: copy(definition.data), setData(patch, callback) {
    for (const [key, value] of Object.entries(patch)) {
      const keys = key.split('.'); let target = this.data;
      for (const key of keys.slice(0, -1)) { if (!target[key]) target[key] = {}; target = target[key]; }
      target[keys.at(-1)] = value;
    }
    if (callback) callback();
  } });
}
function fixture(t, seed) {
  const previousWx = global.wx;
  const cache = new Map(), calls = [], scrolls = [];
  let model = createEmptyModel(), serial = 0;
  function seedCommand(actor, type, payload) { model = applyCommand(model, actor, { id: 'seed-' + ++serial, type, payload }, { now: '2026-11-05T03:00:00Z' }); return model; }
  if (seed) seed(seedCommand);
  let record = { wechatAppId: appId, members: { A: { cloudbaseUid: 'test-web-a', wechatOpenId: 'test-wx-a' }, B: { cloudbaseUid: 'test-web-b', wechatOpenId: 'test-wx-b' } }, model, bindings: { A: null, B: null }, requests: [] };
  let queue = Promise.resolve(), loseReply = false, holdReply = false, releaseReply;
  const repository = { transact(callback) { const operation = queue.then(async () => { const output = await callback(copy(record)); if (output.next) record = copy(output.next); return output.result; }); queue = operation.catch(() => {}); return operation; } };
  const service = createPlannerService({ store: repository, applyCommand, clock: () => new Date('2026-11-05T04:00:00Z'), wechatAppId: appId });
  global.wx = {
    cloud: { init() {}, async callFunction({ data }) {
      calls.push(copy(data));
      const result = await service(copy(data), { kind: 'wechat', appId, openId: 'test-wx-a' });
      if (data.action === 'command' && loseReply) { loseReply = false; throw new Error('Committed but reply lost'); }
      if (data.action === 'command' && holdReply) { holdReply = false; return new Promise(resolve => { releaseReply = () => resolve({ result }); }); }
      return { result };
    } },
    getStorageSync: key => cache.has(key) ? copy(cache.get(key)) : undefined,
    setStorageSync: (key, value) => cache.set(key, copy(value)), removeStorageSync: key => cache.delete(key),
    showToast() {}, pageScrollTo(value) { scrolls.push(value); }, stopPullDownRefresh() {}, reLaunch() {}, switchTab() {}, showModal() {}
  };
  for (const file of ['utils/store.js', 'utils/api.js', 'utils/page.js', 'config.js']) delete require.cache[require.resolve(path.join(root, file))];
  require(path.join(root, 'config.js')).cloudEnv = 'wish-page-unit-test';
  const store = require(path.join(root, 'utils/store.js')); store.initialize();
  const page = loadPage();
  page.onLoad();
  t.after(() => { page.onHide(); store.stopPolling(); global.wx = previousWx; });
  return {
    page, store, calls, scrolls, get record() { return record; },
    async ready() { await store.refresh(); page.onShow(); await store.refresh(); return page; },
    loseNext() { loseReply = true; }, holdNext() { holdReply = true; }, release() { assert.ok(releaseReply); releaseReply(); },
    async external(actor, type, payload) {
      const result = await service({ action: 'command', expectedRevision: record.model.revision, command: { id: 'external-' + ++serial, type, payload } }, { kind: 'wechat', appId, openId: actor === 'A' ? 'test-wx-a' : 'test-wx-b' });
      assert.equal(result.ok, true, JSON.stringify(result));
      await store.refresh();
    }
  };
}
function basicSeed(run) {
  run('A', 'wish.create', { title: '我的愿望', note: '原补充', duration: 2 });
  run('B', 'wish.create', { title: '对方的愿望', note: '', duration: 1 });
}
function plannedSeed(run) {
  const model = run('A', 'wish.create', { title: '原定散步', note: '慢慢走', duration: 1 });
  const wishId = model.wishes[0].id;
  const promoted = run('A', 'round.promote', { wishId, weekStart: '2026-11-02' });
  const roundId = promoted.rounds[0].id;
  run('B', 'round.respond', { roundId, value: 'yes' });
  const proposed = run('A', 'time.propose', { roundId, date: '2026-11-04', start: '10:00', end: '11:00' });
  run('B', 'time.confirm', { roundId, proposalId: proposed.rounds[0].proposal.id });
}
test('wish creation uses a sheet without moving the page; backdrop preserves dirty input and reopen resumes it', async t => {
  const f = fixture(t); const page = await f.ready();
  page.newWish(); assert.equal(page.data.formOpen, true); assert.equal(page.data.formMode, 'create');
  assert.deepEqual(f.scrolls, []);
  page.backdropForm(); assert.equal(page.data.formOpen, false, 'empty sheet can dismiss');
  page.newWish(); page.draftInput(input('title', '一起看日出')); page.backdropForm();
  assert.equal(page.data.formOpen, true); assert.equal(page.data.draft.title, '一起看日出'); assert.match(page.data.localError, /内容还在/);
  page.closeForm(); page.newWish(); assert.equal(page.data.draft.title, '一起看日出');
  await page.saveWish();
  assert.equal(page.data.formOpen, false); assert.equal(f.record.model.wishes.length, 1); assert.equal(f.record.model.wishes[0].title, '一起看日出');
  const markup = fs.readFileSync(path.join(root, 'pages/wishes/index.wxml'), 'utf8');
  assert.match(markup, /class="sheet wish-sheet(?:\s|")/); assert.match(markup, /maxlength="120"/); assert.match(markup, /maxlength="2000"/); assert.match(markup, /cursor-spacing="80"/);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'pages/wishes/index.js'), 'utf8'), /selector:\s*['"]#wish-form/);
});
test('edit sends the actual owner command and preserves full web text and nonpreset one-minute duration', async t => {
  const title = '愿'.repeat(120), note = '记'.repeat(2000);
  const f = fixture(t, run => run('A', 'wish.create', { title, note, duration: 1 / 60 }));
  const page = await f.ready(), wishId = f.record.model.wishes[0].id;
  page.editWish(event(wishId));
  assert.equal(page.data.draft.title, title); assert.equal(page.data.draft.note, note); assert.equal(page.data.draft.duration, 1 / 60);
  assert.equal(page.data.durations[page.data.durationIndex], '1 分钟');
  page.draftInput(input('title', '修改后的愿望')); await page.saveWish();
  const wish = f.record.model.wishes[0];
  assert.equal(wish.title, '修改后的愿望'); assert.equal(wish.note, note); assert.equal(wish.duration, 1 / 60);
  assert.equal(f.calls.filter(call => call.action === 'command').at(-1).command.type, 'wish.update');
  assert.equal(page.data.formOpen, false); assert.deepEqual(f.scrolls, []);
});
test('editing and deleting preserve the round snapshot, all votes and existing confirmed calendar time; restoration is reversible', async t => {
  const f = fixture(t, plannedSeed); const page = await f.ready();
  const wishId = f.record.model.wishes[0].id, roundBefore = copy(f.record.model.rounds[0]);
  page.editWish(event(wishId)); page.draftInput(input('title', '后来想爬山')); page.durationChange({ detail: { value: 4 } }); await page.saveWish();
  assert.equal(f.record.model.wishes[0].duration, 4);
  assert.deepEqual(f.record.model.rounds[0], roundBefore);
  page.setData({ expandedId: wishId }); page.render(f.store.getState());
  assert.deepEqual(page.data.wishes, [], 'scheduled wish stays hidden');
  const beforeDeleteCommands = f.calls.filter(call => call.action === 'command').length;
  page.deleteWish(event(wishId)); assert.equal(page.data.formMode, 'delete');
  assert.equal(f.calls.filter(call => call.action === 'command').length, beforeDeleteCommands);
  page.closeForm(); assert.equal(f.record.model.wishes[0].deletedAt, undefined, 'cancel does not change the model');
  page.deleteWish(event(wishId)); await page.confirmDelete();
  assert.equal(page.data.totalCount, 0); assert.equal(page.data.deletedCount, 1); assert.equal(page.data.formOpen, false);
  assert.deepEqual(f.record.model.rounds[0], roundBefore);
  assert.equal(view.dailyEvents(f.record.model, 'B', '2026-11-04')[0].title, '原定散步');
  page.toggleDeleted(); assert.equal(page.data.deletedWishes[0].canRestore, true); assert.equal(page.data.deletedWishes[0].historyCount, 1);
  await page.restoreWish(event(wishId));
  assert.equal(page.data.deletedCount, 0); assert.deepEqual(page.data.wishes, []); assert.equal(f.record.model.wishes[0].deletedAt, null);
  assert.deepEqual(f.record.model.rounds[0], roundBefore);
});
test('only the owner receives edit or restore affordances and stale/tampered handlers send no command for another member', async t => {
  const f = fixture(t, basicSeed); const page = await f.ready();
  const [own, other] = f.record.model.wishes;
  assert.equal(page.data.wishes.find(wish => wish.id === own.id).canEdit, true);
  assert.equal(page.data.wishes.find(wish => wish.id === other.id).canEdit, false);
  const count = f.calls.length;
  page.editWish(event(other.id)); page.deleteWish(event(other.id)); await page.restoreWish(event(other.id));
  assert.equal(f.calls.length, count); assert.equal(page.data.formOpen, false);
  await f.external('B', 'wish.delete', { wishId: other.id });
  page.toggleDeleted(); assert.equal(page.data.deletedWishes[0].canRestore, false);
  const afterExternal = f.calls.length; await page.restoreWish(event(other.id)); assert.equal(f.calls.length, afterExternal);
});
test('polling a newer edit keeps the local draft but prevents saving or deleting against an outdated baseline', async t => {
  const f = fixture(t, basicSeed); const page = await f.ready(); const wishId = f.record.model.wishes[0].id;
  page.editWish(event(wishId)); page.draftInput(input('title', '还没保存的草稿'));
  await f.external('A', 'wish.update', { wishId, title: '另一台设备改过', note: '新的补充', duration: 3 });
  assert.equal(page.data.formStale, true); assert.equal(page.data.draft.title, '还没保存的草稿');
  const count = f.calls.length; await page.saveWish(); assert.equal(f.calls.length, count); assert.match(page.data.localError, /草稿已保留/);
  page.closeForm(); page.deleteWish(event(wishId));
  await f.external('A', 'wish.update', { wishId, title: '删除确认后又改了', note: '', duration: 3 });
  const beforeDelete = f.calls.length; await page.confirmDelete(); assert.equal(f.calls.length, beforeDelete); assert.equal(page.data.formStale, true); assert.equal(f.record.model.wishes[0].deletedAt, undefined);
});
for (const operation of ['edit', 'delete', 'restore']) test(operation + ': committed-but-lost reply is reconciled through the original request without duplicating mutation', async t => {
  const f = fixture(t, basicSeed); const page = await f.ready(); const wishId = f.record.model.wishes[0].id;
  if (operation === 'restore') await f.external('A', 'wish.delete', { wishId });
  if (operation === 'edit') { page.editWish(event(wishId)); page.draftInput(input('title', '最终标题')); }
  if (operation === 'delete') page.deleteWish(event(wishId));
  const revision = f.record.model.revision; f.loseNext();
  if (operation === 'edit') await page.saveWish();
  else if (operation === 'delete') await page.confirmDelete();
  else await page.restoreWish(event(wishId));
  assert.ok(page.data.pendingSave); assert.equal(f.record.model.revision, revision + 1);
  const request = copy(f.calls.filter(call => call.action === 'command').at(-1));
  await f.store.refresh();
  if (operation !== 'restore') assert.equal(page.data.formOpen, true);
  await page.retryPending();
  assert.equal(page.data.pendingSave, null); assert.equal(page.data.formOpen, false); assert.equal(f.record.model.revision, revision + 1);
  assert.deepEqual(f.calls.filter(call => call.action === 'command').at(-1), request);
});
test('edit reconciliation closes only the matching original draft and never discards a changed draft', async t => {
  const f = fixture(t, basicSeed); const page = await f.ready(); const wishId = f.record.model.wishes[0].id;
  page.editWish(event(wishId)); page.draftInput(input('title', '已提交的标题')); f.loseNext(); await page.saveWish();
  page.draftInput(input('title', '提交后又写的草稿')); await page.retryPending();
  assert.equal(page.data.formOpen, true); assert.equal(page.data.draft.title, '提交后又写的草稿'); assert.equal(f.record.model.wishes[0].title, '已提交的标题');
  assert.equal(page.data.formStale, true, 'new draft must check the now-current canonical text before it can be submitted');
});
test('an in-flight edit prevents closing, replacing the draft, changing duration or opening destructive actions', async t => {
  const f = fixture(t, basicSeed); const page = await f.ready(); const wishId = f.record.model.wishes[0].id;
  page.editWish(event(wishId)); page.draftInput(input('title', '保存中的标题')); f.holdNext(); const saving = page.saveWish();
  await new Promise(resolve => setImmediate(resolve)); assert.equal(page.data.busy, true);
  const draft = copy(page.data.draft);
  page.closeForm(); page.backdropForm(); page.newWish(); page.deleteWish(event(wishId)); page.editWish(event(wishId)); page.durationChange({ detail: { value: 0 } }); page.draftInput(input('title', '覆盖'));
  assert.deepEqual(page.data.draft, draft); assert.equal(page.data.formMode, 'edit'); assert.equal(page.data.formOpen, true);
  f.release(); await saving; assert.equal(page.data.formOpen, false); assert.equal(f.record.model.wishes[0].title, '保存中的标题');
});
test('deleted projection stays folded by default and paginates long shared libraries below setData packet limits', () => {
  const model = createEmptyModel();
  for (let index = 0; index < 55; index++) model.wishes.push({ id: 'wish-' + index, owner: index % 2 ? 'A' : 'B', title: '愿望' + index, note: '字'.repeat(2000), duration: 2, deletedAt: '2026-11-05T01:00:00Z' });
  const closed = view.wishList(model, 'A', '2026-11-02', {});
  assert.equal(closed.deletedCount, 55); assert.deepEqual(closed.deletedWishes, []);
  const ids = [];
  for (let deletedPageIndex = 0; deletedPageIndex < 3; deletedPageIndex++) {
    const result = view.wishList(model, 'A', '2026-11-02', { deletedOpen: true, deletedPageIndex });
    assert.ok(result.deletedWishes.length <= 20); assert.equal(result.deletedPageCount, 3);
    assert.ok(Buffer.byteLength(JSON.stringify(result)) < 100000); assert.ok(result.deletedWishes.every(wish => !Object.hasOwn(wish, 'note')));
    ids.push(...result.deletedWishes.map(wish => wish.id));
  }
  assert.equal(new Set(ids).size, 55);
});
