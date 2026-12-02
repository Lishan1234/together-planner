const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createEmptyModel, applyCommand } = require('../../../packages/domain/index.cjs');
const { createPlannerService } = require('../../../cloudfunctions/planner/service.cjs');

const root = path.resolve(__dirname, '..');
const appId = 'wx70180ed7c1d9c64d';
const copy = value => JSON.parse(JSON.stringify(value));
const success = (actor = 'A') => ({ result: { ok: true, data: { actor, model: createEmptyModel() } } });
const unbound = () => ({ result: { ok: false, error: { code: 'BINDING_REQUIRED', message: '请先绑定。' } } });

function fixture(t, handler, options = {}) {
  const saved = { wx: global.wx, Page: global.Page, App: global.App };
  for (const file of ['utils/store.js', 'utils/api.js', 'config.js', 'pages/binding/index.js', 'app.js']) delete require.cache[require.resolve(path.join(root, file))];
  const config = require(path.join(root, 'config.js'));
  config.cloudEnv = options.environment === undefined ? 'identity-test-env' : options.environment;
  const calls = [], initializations = [], navigation = [];
  global.wx = {
    cloud: {
      init: value => { initializations.push(value); if (options.initError) throw new Error('private SDK details'); },
      callFunction: async value => { calls.push(value); return handler(value.data, calls.length); }
    },
    switchTab: value => { navigation.push(value); if (options.navigationFails) value.fail({ errMsg: 'test only' }); }
  };
  const store = require(path.join(root, 'utils/store.js'));
  store.initialize();
  let definition;
  global.Page = value => { definition = value; };
  require(path.join(root, 'pages/binding/index.js'));
  const page = Object.assign({}, definition, { data: copy(definition.data), setData(patch) { Object.assign(this.data, patch); } });
  t.after(() => { page.onUnload(); store.stopPolling(); global.wx = saved.wx; global.Page = saved.Page; global.App = saved.App; });
  return { store, page, calls, navigation, initializations, config };
}

test('binding page checks the trusted identity first and opens a bound member without requesting a code', async t => {
  const f = fixture(t, async () => success('B'));
  f.page.onShow();
  assert.equal(f.page.data.checking, true);
  await f.page._checkingPromise;
  assert.equal(f.page.data.status, 'ready');
  assert.equal(f.page.data.busy, false);
  assert.equal(f.page.data.code, '');
  assert.equal(f.navigation.length, 1);
  assert.equal(f.navigation[0].url, '/pages/week/index');
  assert.deepEqual(f.calls.map(value => value.data), [{ action: 'bootstrap' }]);
  assert.equal(f.store.getState().actor, 'B');
  assert.deepEqual(f.calls[0].config, { env: 'identity-test-env' });
});

test('unbound page explains the first-use step and neither registers nor selects a member', async t => {
  const f = fixture(t, async () => unbound());
  f.page.onShow(); await f.page._checkingPromise;
  assert.equal(f.page.data.status, 'binding');
  assert.equal(f.page.data.busy, false);
  assert.equal(f.page.data.error, '');
  assert.equal(f.navigation.length, 0);
  assert.equal(f.store.getState().model, null);
  f.page.codeInput({ detail: { value: 'web-account-id' } });
  await f.page.bindAccount();
  assert.match(f.page.data.error, /完整粘贴/);
  assert.equal(f.calls.length, 1, 'malformed codes do not make a cloud claim');
});

test('expired, used or rotated binding codes clear the input and point to a fresh code from the owner account', async t => {
  const f = fixture(t, async data => data.action === 'bootstrap' ? unbound() : ({ result: { ok: false, error: { code: 'INVALID_BINDING', message: '无效' } } }));
  f.page.onShow(); await f.page._checkingPromise;
  f.page.codeInput({ detail: { value: 'x'.repeat(43) } });
  await f.page.bindAccount();
  assert.equal(f.page.data.code, '');
  assert.match(f.page.data.error, /已过期或已使用/);
  assert.match(f.page.data.error, /你自己的账号/);
  assert.equal(f.page.data.busy, false);
  assert.equal(f.navigation.length, 0);
  assert.deepEqual(f.calls[1].data, { action: 'claimBinding', code: 'x'.repeat(43) });
});

test('navigation failure stays on one ready screen and requires an explicit retry rather than looping', async t => {
  const options = { navigationFails: true };
  const f = fixture(t, async () => success(), options);
  f.page.onShow(); await f.page._checkingPromise;
  assert.equal(f.navigation.length, 1);
  assert.equal(f.page.data.navigationFailed, true);
  assert.match(f.page.data.error, /页面暂时没有打开/);
  await f.store.refresh();
  assert.equal(f.navigation.length, 1, 'polling must not repeatedly navigate after a failed switch');
  options.navigationFails = false;
  f.page.retry();
  assert.equal(f.navigation.length, 2);
  assert.equal(f.page.data.navigationFailed, false);
});

test('initial connection failure shows a retryable error; manual retry can recover without any claim', async t => {
  let offline = true;
  const f = fixture(t, async () => { if (offline) throw new Error('private platform detail'); return success(); });
  f.page.onShow(); await f.page._checkingPromise;
  assert.equal(f.page.data.status, 'error');
  assert.equal(f.page.data.busy, false);
  assert.match(f.page.data.error, /暂时无法连接/);
  assert.doesNotMatch(f.page.data.error, /private/);
  offline = false; await f.page.retry();
  assert.equal(f.page.data.status, 'ready');
  assert.equal(f.navigation.length, 1);
  assert.equal(f.calls.every(value => value.data.action === 'bootstrap'), true);
});

test('a real one-time claim whose reply is lost is verified through bootstrap, without replaying the code or creating records', async t => {
  let record = {
    wechatAppId: appId,
    members: { A: { cloudbaseUid: 'web-a' }, B: { cloudbaseUid: 'web-b' } },
    model: createEmptyModel(), bindings: { A: null, B: null }, requests: []
  };
  const service = createPlannerService({
    store: { async transact(callback) { const outcome = await callback(copy(record)); if (outcome.next) record = copy(outcome.next); return outcome.result; } },
    applyCommand, wechatAppId: appId
  });
  const created = await service({ action: 'createBinding' }, { kind: 'web', uid: 'web-b' });
  const principal = { kind: 'wechat', appId, openId: 'test-wechat-b' };
  const f = fixture(t, async data => {
    const result = await service(data, principal);
    if (data.action === 'claimBinding') { assert.equal(result.ok, true); throw new Error('lost response after commit'); }
    return { result };
  });
  f.page.onShow(); await f.page._checkingPromise;
  f.page.codeInput({ detail: { value: '  ' + created.data.code + '\n' } });
  await f.page.bindAccount();
  assert.equal(f.page.data.status, 'ready');
  assert.equal(f.page.data.error, '');
  assert.equal(f.page.data.code, '');
  assert.equal(f.navigation.length, 1);
  assert.deepEqual(f.calls.map(value => value.data.action), ['bootstrap', 'claimBinding', 'bootstrap']);
  assert.equal(record.members.B.wechatOpenId, principal.openId);
  assert.equal(record.bindings.B, null);
  assert.equal(f.store.getState().actor, 'B');
  assert.equal(record.model.revision, 0);
  assert.deepEqual(record.model.wishes, []);
  assert.equal(JSON.stringify(f.calls.map(value => value.data)).includes('actor'), false);
  assert.equal(JSON.stringify(f.calls.map(value => value.data)).includes('openId'), false);
});

test('ALREADY_BOUND reconciles with the trusted identity and never asks the member to generate a second code', async t => {
  let checked = false;
  const f = fixture(t, async data => {
    if (data.action === 'claimBinding') { checked = true; return { result: { ok: false, error: { code: 'ALREADY_BOUND', message: '已经绑定' } } }; }
    return checked ? success() : unbound();
  });
  f.page.onShow(); await f.page._checkingPromise;
  f.page.codeInput({ detail: { value: 'x'.repeat(43) } });
  await f.page.bindAccount();
  assert.equal(f.page.data.status, 'ready');
  assert.equal(f.page.data.error, '');
  assert.equal(f.navigation.length, 1);
});

test('a failed claim that remains unconfirmed keeps the draft, stops loading and only checks identity on retry', async t => {
  const f = fixture(t, async data => { if (data.action === 'claimBinding') throw new Error('offline before commit'); return unbound(); });
  f.page.onShow(); await f.page._checkingPromise;
  f.page.codeInput({ detail: { value: 'x'.repeat(43) } });
  await f.page.bindAccount();
  assert.equal(f.page.data.status, 'binding');
  assert.equal(f.page.data.busy, false);
  assert.equal(f.page.data.code, 'x'.repeat(43));
  assert.match(f.page.data.error, /暂未确认绑定结果/);
  assert.equal(f.navigation.length, 0);
  await f.page.retry();
  assert.deepEqual(f.calls.map(value => value.data.action), ['bootstrap', 'claimBinding', 'bootstrap', 'bootstrap']);
});

test('a duplicate submit makes only one claim and background completion enters once after the page is shown again', async t => {
  let finishClaim;
  const f = fixture(t, data => data.action === 'bootstrap' ? Promise.resolve(unbound()) : new Promise(resolve => { finishClaim = resolve; }));
  f.page.onShow(); await f.page._checkingPromise;
  f.page.codeInput({ detail: { value: 'x'.repeat(43) } });
  const claiming = f.page.bindAccount();
  assert.equal(f.page.data.submitting, true);
  await f.page.bindAccount();
  assert.equal(f.calls.length, 2);
  f.page.onHide();
  finishClaim(success()); await claiming;
  assert.equal(f.navigation.length, 0);
  f.page.onShow();
  assert.equal(f.navigation.length, 1);
  assert.equal(f.page.data.code, '');
  assert.equal(f.page.data.busy, false);
  assert.equal(f.calls.length, 2);
});

test('binding is disabled while identity check or claim is in flight and hidden pages ignore late UI updates', async t => {
  let finishRead;
  const f = fixture(t, () => new Promise(resolve => { finishRead = resolve; }));
  f.page.onShow();
  f.page.data.code = 'x'.repeat(43);
  await f.page.bindAccount();
  assert.equal(f.calls.length, 1);
  const before = copy(f.page.data);
  const checking = f.page._checkingPromise;
  f.page.onHide();
  finishRead(success()); await checking;
  assert.deepEqual(f.page.data, before);
  assert.equal(f.navigation.length, 0);
});

test('initialization failure is explicit and API refuses calls after a failed reconfiguration', async t => {
  const f = fixture(t, async () => assert.fail('No cloud call should be attempted'), { initError: true });
  f.page.onShow();
  assert.equal(f.store.getState().status, 'setup');
  assert.match(f.page.data.serviceError, /初始化云环境/);
  assert.equal(f.page.data.configured, false);
  assert.equal(f.calls.length, 0);
  const api = require(path.join(root, 'utils/api.js'));
  await assert.rejects(api.call({ action: 'bootstrap' }), { code: 'SETUP_REQUIRED' });
});

test('API pins the initialized environment and refuses requests after invalid reconfiguration', async t => {
  const f = fixture(t, async () => unbound());
  const api = require(path.join(root, 'utils/api.js'));
  f.config.cloudEnv = 'unexpected-new-default';
  await assert.rejects(api.call({ action: 'bootstrap' }), { code: 'BINDING_REQUIRED' });
  assert.deepEqual(f.calls[0].config, { env: 'identity-test-env' });
  f.config.cloudEnv = '';
  assert.throws(() => api.initialize(), { code: 'SETUP_REQUIRED' });
  assert.equal(api.isConfigured(), false);
  await assert.rejects(api.call({ action: 'bootstrap' }), { code: 'SETUP_REQUIRED' });
  assert.equal(f.calls.length, 1);
});
