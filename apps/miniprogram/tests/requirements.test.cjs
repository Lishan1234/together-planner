const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const { createPlannerService } = require(path.resolve(root, '../../cloudfunctions/planner/service.cjs'));
const { createEmptyModel, applyCommand } = require(path.resolve(root, '../../packages/domain/index.cjs'));
const requirements = require('../utils/requirements');
const copy = value => JSON.parse(JSON.stringify(value));
const appId = 'wx70180ed7c1d9c64d';
const input = value => ({ detail: { value } });
function loadPage(name = 'requirements') {
  const previous = global.Page;
  let definition;
  global.Page = value => { definition = value; };
  const file = path.join(root, 'pages', name, 'index.js');
  delete require.cache[require.resolve(file)];
  try { require(file); } finally { global.Page = previous; }
  return Object.assign({}, definition, { data: copy(definition.data), setData(patch) { Object.assign(this.data, patch); } });
}
function fixture(t) {
  const previousWx = global.wx;
  const cache = new Map(), calls = [], navigation = [];
  let record = { wechatAppId: appId, members: { A: { cloudbaseUid: 'web-a', wechatOpenId: 'wx-a' }, B: { cloudbaseUid: 'web-b', wechatOpenId: 'wx-b' } }, model: createEmptyModel(), bindings: { A: null, B: null }, requests: [] };
  let loseReply = false, holdReply = false, finishReply, externalSerial = 0, queue = Promise.resolve();
  const service = createPlannerService({
    store: { transact(callback) { const operation = queue.then(async () => { const result = await callback(copy(record)); if (result.next) record = copy(result.next); return result.result; }); queue = operation.catch(() => {}); return operation; } },
    applyCommand, clock: () => new Date('2026-11-06T03:04:00Z'), wechatAppId: appId
  });
  global.wx = {
    cloud: { init() {}, async callFunction({ data }) {
      calls.push(copy(data));
      const result = await service(copy(data), { kind: 'wechat', appId, openId: 'wx-a' });
      if (data.action === 'command' && loseReply) { loseReply = false; throw new Error('Committed but reply lost'); }
      if (data.action === 'command' && holdReply) { holdReply = false; return new Promise(resolve => { finishReply = () => resolve({ result }); }); }
      return { result };
    } },
    getStorageSync: key => cache.has(key) ? copy(cache.get(key)) : undefined,
    setStorageSync: (key, value) => cache.set(key, copy(value)), removeStorageSync: key => cache.delete(key),
    showToast() {}, stopPullDownRefresh() {}, reLaunch(value) { navigation.push(value); }, navigateTo(value) { navigation.push(value); }
  };
  for (const file of ['utils/store.js', 'utils/api.js', 'utils/page.js', 'config.js']) delete require.cache[require.resolve(path.join(root, file))];
  require(path.join(root, 'config.js')).cloudEnv = 'requirements-page-test';
  const store = require(path.join(root, 'utils/store.js')); store.initialize();
  const page = loadPage();
  t.after(() => { page.onHide(); store.stopPolling(); global.wx = previousWx; });
  return {
    page, store, calls, navigation, get record() { return record; },
    async ready() { await store.refresh(); page.onShow(); await store.refresh(); return page; },
    loseNext() { loseReply = true; }, holdNext() { holdReply = true; }, release() { assert.ok(finishReply); finishReply(); },
    async external(content, refresh = true) {
      const result = await service({ action: 'command', expectedRevision: record.model.revision, command: { id: 'external-' + ++externalSerial, type: 'requirement.create', payload: { content } } }, { kind: 'wechat', appId, openId: 'wx-b' });
      assert.equal(result.ok, true, JSON.stringify(result));
      if (refresh) await store.refresh();
    }
  };
}

test('requirement collection sends only trimmed multiline content and renders trusted author and Shanghai time', async t => {
  const f = fixture(t), page = await f.ready();
  page.draftInput(input('  希望能复制安排\n一周的内容一起带过去。  '));
  await page.collectRequirement();
  assert.deepEqual(f.calls.filter(call => call.action === 'command').at(-1).command.payload, { content: '希望能复制安排\n一周的内容一起带过去。' });
  assert.equal(f.record.model.requirements.length, 1);
  assert.equal(f.record.model.requirements[0].author, 'A');
  assert.equal(f.record.model.requirements[0].createdAt, '2026-11-06T03:04:00.000Z');
  assert.deepEqual(page.data.requirements[0], { id: f.record.model.requirements[0].id, content: '希望能复制安排\n一周的内容一起带过去。', person: 'Liza', timeText: '2026-11-06 11:04' });
  assert.equal(page.data.draft, '');
});

test('blank or oversized drafts never reach the server and refresh preserves a valid draft', async t => {
  const f = fixture(t), page = await f.ready();
  const commandCount = () => f.calls.filter(call => call.action === 'command').length;
  page.draftInput(input(' \n ')); await page.collectRequirement();
  assert.equal(commandCount(), 0); assert.match(page.data.localError, /一句话/);
  page.draftInput(input('字'.repeat(2001))); await page.collectRequirement();
  assert.equal(commandCount(), 0); assert.equal(page.data.draft.length, 2001); assert.match(page.data.localError, /2000/);
  page.draftInput(input('我的未保存想法\n补充一行。')); await f.external('对方刚写的想法');
  assert.equal(page.data.draft, '我的未保存想法\n补充一行。');
  assert.equal(page.data.requirements[0].person, 'Leon');
  await page.retry(); assert.equal(page.data.draft, '我的未保存想法\n补充一行。');
});

test('a conflict refreshes shared records and keeps the draft for a deliberate retry', async t => {
  const f = fixture(t), page = await f.ready();
  page.draftInput(input('本地需求')); await f.external('另一半先保存了', false);
  await page.collectRequirement();
  assert.equal(page.data.draft, '本地需求'); assert.match(page.data.localError, /刷新/);
  assert.equal(page.data.requirements[0].content, '另一半先保存了'); assert.equal(page.data.pendingSave, null);
  await page.collectRequirement();
  assert.equal(page.data.draft, ''); assert.equal(f.record.model.requirements.length, 2);
  assert.equal(page.data.requirements[0].content, '本地需求');
});

test('a committed-but-lost reply preserves the draft and original request until reconciliation without duplicates', async t => {
  const f = fixture(t), page = await f.ready();
  page.draftInput(input('只收集一次')); f.loseNext(); await page.collectRequirement();
  assert.equal(page.data.draft, '只收集一次'); assert.equal(page.data.pendingSave.label, '需求');
  assert.equal(f.record.model.requirements.length, 1);
  const original = copy(f.calls.filter(call => call.action === 'command').at(-1));
  await f.store.refresh(); assert.equal(page.data.draft, '只收集一次');
  await page.retryPending();
  assert.deepEqual(f.calls.filter(call => call.action === 'command').at(-1), original);
  assert.equal(f.record.model.requirements.length, 1); assert.equal(f.record.model.revision, 1);
  assert.equal(page.data.draft, ''); assert.equal(page.data.pendingSave, null);
});

test('reconciliation preserves a changed new draft and blocks it from bypassing the original pending save', async t => {
  const f = fixture(t), page = await f.ready();
  page.draftInput(input('先收集的需求')); f.loseNext(); await page.collectRequirement();
  page.draftInput(input('后来补的新想法')); const before = f.calls.length; await page.collectRequirement();
  assert.equal(f.calls.length, before); assert.match(page.data.localError, /核对上次保存/);
  await page.retryPending();
  assert.equal(page.data.draft, '后来补的新想法'); assert.equal(page.data.pendingSave, null);
  await page.collectRequirement(); assert.equal(f.record.model.requirements.length, 2); assert.equal(page.data.draft, '');
});

test('an in-flight save locks draft changes and duplicate submission until the reply finishes', async t => {
  const f = fixture(t), page = await f.ready();
  page.draftInput(input('正在保存的需求')); f.holdNext(); const saving = page.collectRequirement();
  await new Promise(resolve => setImmediate(resolve)); assert.equal(page.data.busy, true);
  page.draftInput(input('不能覆盖')); await page.collectRequirement();
  assert.equal(page.data.draft, '正在保存的需求'); assert.equal(f.calls.filter(call => call.action === 'command').length, 1);
  f.release(); await saving;
  assert.equal(page.data.busy, false); assert.equal(page.data.draft, '');
});

test('the global pool handles legacy models and sorts across weeks with bounded pages and preserved multiline text', () => {
  assert.deepEqual(requirements.list({}, 0), { requirements: [], pageIndex: 0, pageCount: 1 });
  const model = { requirements: Array.from({ length: 45 }, (_, index) => ({ id: 'requirement-' + index, author: index % 2 ? 'A' : 'B', content: '字'.repeat(1998) + '\n行', createdAt: new Date(Date.UTC(2026, 9, 1 + index, 17, 5)).toISOString() })) };
  const first = requirements.list(model, 0);
  assert.equal(first.requirements[0].id, 'requirement-44'); assert.equal(first.requirements[0].timeText, '2026-11-15 01:05');
  assert.equal(first.requirements[0].content, model.requirements[44].content); assert.equal(first.pageCount, 3);
  assert.ok(Buffer.byteLength(JSON.stringify(first)) < 150000);
  const all = [0, 1, 2].flatMap(pageIndex => requirements.list(model, pageIndex).requirements);
  assert.equal(new Set(all.map(item => item.id)).size, 45); assert.equal(requirements.list(model, 99).pageIndex, 2);
});

test('a secondary wishes entry opens the standalone requirement page while the form exposes one input', t => {
  const f = fixture(t), wishes = loadPage('wishes');
  wishes.openRequirements(); assert.deepEqual(f.navigation.at(-1), { url: '/pages/requirements/index' });
  wishes.setData({ busy: true }); const before = f.navigation.length; wishes.openRequirements(); assert.equal(f.navigation.length, before);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  assert.ok(manifest.pages.includes('pages/requirements/index')); assert.equal(manifest.tabBar.list.length, 3);
  const markup = fs.readFileSync(path.join(root, 'pages/requirements/index.wxml'), 'utf8');
  assert.equal((markup.match(/<textarea\b/g) || []).length, 1); assert.doesNotMatch(markup, /<(?:input|picker)\b/);
  assert.match(markup, /maxlength="2000"/); assert.match(markup, /收集需求/);
  assert.match(markup, /busy \|\| pendingSave/);
});
