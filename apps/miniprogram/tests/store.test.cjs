const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const empty = revision => ({ schemaVersion: 2, revision, wishes: [], rounds: [], personal: [], workdays: {}, memories: [] });
const success = (revision, actor = 'B') => ({ result: { ok: true, data: { actor, model: empty(revision) } } });
function fixture(t, handler, configured = true) {
  const originalWx = global.wx;
  for (const file of ['utils/store.js', 'utils/api.js', 'config.js']) delete require.cache[require.resolve(path.join(root, file))];
  const config = require(path.join(root, 'config.js'));
  config.cloudEnv = configured ? 'test-environment' : '';
  const calls = [], initialization = [];
  global.wx = { cloud: { init: options => initialization.push(options), callFunction: options => { calls.push(options); return handler(options.data, calls.length); } } };
  const store = require(path.join(root, 'utils/store.js'));
  store.initialize();
  t.after(() => { store.stopPolling(); global.wx = originalWx; });
  return { store, calls, initialization };
}
test('missing environment is an explicit setup error and never contacts or seeds shared data', t => {
  const f = fixture(t, () => assert.fail('No cloud call is allowed'), false);
  assert.equal(f.store.getState().status, 'setup');
  assert.equal(f.store.getState().model, null);
  assert.equal(f.calls.length, 0);
});
test('bootstrap uses the trusted server actor and sends no member selector', async t => {
  const f = fixture(t, async () => success(0, 'B'));
  await f.store.refresh();
  assert.equal(f.store.getState().actor, 'B');
  assert.deepEqual(f.calls[0].data, { action: 'bootstrap' });
  assert.equal(f.initialization[0].env, 'test-environment');
  assert.equal(f.store.getState().model.wishes.length, 0);
});
test('a network failure keeps confirmed data and never reports a fake save', async t => {
  const f = fixture(t, async data => { if (data.action === 'bootstrap') return success(5); throw new Error('offline'); });
  await f.store.refresh();
  await assert.rejects(f.store.command('wish.create', { title: 'read a book', note: '', duration: 1 }), error => error.code === 'NETWORK');
  assert.equal(f.store.getState().model.revision, 5);
  assert.deepEqual(f.store.getState().model.wishes, []);
  assert.equal(f.store.getState().busy, false);
  const request = f.calls[1].data;
  assert.equal(request.expectedRevision, 5);
  assert.equal(request.command.type, 'wish.create');
  assert.equal(Object.hasOwn(request, 'actor'), false);
  assert.equal(Object.hasOwn(request.command.payload, 'actor'), false);
  assert.match(request.command.id, /^mp-/);
});
test('CONFLICT refreshes the snapshot and requires explicit user retry', async t => {
  const f = fixture(t, async (data, count) => data.action === 'command' ? { result: { ok: false, error: { code: 'CONFLICT', message: 'newer data' } } } : success(count === 1 ? 1 : 2));
  await f.store.refresh();
  await assert.rejects(f.store.command('workday.set', { date: '2026-11-04', isWorkday: false }), error => error.code === 'CONFLICT');
  assert.equal(f.store.getState().model.revision, 2);
  assert.deepEqual(f.calls.map(call => call.data.action), ['bootstrap', 'command', 'bootstrap']);
  assert.equal(f.store.getState().busy, false);
});
test('a late old bootstrap response cannot overwrite a saved newer model', async t => {
  let resolveRead;
  const f = fixture(t, (data, count) => { if (count === 1) return Promise.resolve(success(1)); if (data.action === 'command') return Promise.resolve(success(2)); return new Promise(resolve => { resolveRead = resolve; }); });
  await f.store.refresh();
  const read = f.store.refresh();
  await f.store.command('workday.set', { date: '2026-11-04', isWorkday: false });
  resolveRead(success(1)); await read;
  assert.equal(f.store.getState().model.revision, 2);
});
test('unbound identity requires an actual one-time claim before any model appears', async t => {
  const f = fixture(t, async data => data.action === 'bootstrap' ? { result: { ok: false, error: { code: 'BINDING_REQUIRED', message: 'bind first' } } } : success(0, 'A'));
  await assert.rejects(f.store.refresh(), error => error.code === 'BINDING_REQUIRED');
  assert.equal(f.store.getState().status, 'binding');
  assert.equal(f.store.getState().model, null);
  await f.store.claimBinding('one-time-code');
  assert.equal(f.store.getState().actor, 'A');
  assert.deepEqual(f.calls[1].data, { action: 'claimBinding', code: 'one-time-code' });
});
test('malformed server data is rejected rather than replaced by examples', async t => {
  const f = fixture(t, async () => ({ result: { ok: true, data: { actor: 'A', model: { revision: 0 } } } }));
  await assert.rejects(f.store.refresh(), error => error.code === 'PROTOCOL');
  assert.equal(f.store.getState().model, null);
});
test('foreground polling replaces old timers and background cleanup stops them', t => {
  const f = fixture(t, async () => success(0));
  const set = global.setInterval, clear = global.clearInterval;
  const created = [], cleared = [];
  global.setInterval = (_, interval) => { const value = { id: created.length + 1, interval }; created.push(value); return value; };
  global.clearInterval = value => cleared.push(value.id);
  try { f.store.startPolling(); f.store.startPolling(); f.store.stopPolling(); assert.deepEqual(created.map(value => value.interval), [15000, 15000]); assert.deepEqual(cleared, [1, 2]); }
  finally { global.setInterval = set; global.clearInterval = clear; }
});
