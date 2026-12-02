'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createEmptyModel, applyCommand, migrateLegacy } = require('../packages/domain/index.cjs');
const { createPlannerService } = require('../cloudfunctions/planner/service.cjs');

const now = '2026-11-30T04:00:00.000Z';
const later = '2026-11-30T05:00:00.000Z';
let sequence = 0;

function apply(model, type, payload, actor = 'A', timestamp = now) {
  return applyCommand(model, actor, { id: `material-wish-${++sequence}`, type, payload }, { now: timestamp });
}

function create(model, payload = {}, actor = 'A') {
  return apply(model, 'materialWish.create', { title: '训练背包', ...payload }, actor);
}

test('material wishes are optional on old snapshots and create with trusted identity and waiting status', () => {
  const empty = createEmptyModel();
  assert.equal(empty.materialWishes, undefined);
  assert.deepEqual(migrateLegacy(empty), empty);
  const command = { id: 'trusted-material-sample', type: 'materialWish.create', payload: {
    id: 'forged', owner: 'B', title: '  训练背包  ', price: null, url: null, note: null, status: 'purchased', createdAt: 'wrong',
  } };
  const model = applyCommand(empty, 'A', command, { now });
  assert.equal(empty.materialWishes, undefined);
  assert.deepEqual(model.materialWishes, [{ id: 'materialwish:trusted-material-sample', owner: 'A', title: '训练背包',
    price: null, url: '', note: '', status: 'waiting', createdAt: now, updatedAt: now }]);
  assert.equal(model.activity, undefined);
  assert.deepEqual(migrateLegacy(model), model);
  const unrelated = apply(model, 'requirement.create', { content: '照常创建旧功能' });
  assert.deepEqual(unrelated.materialWishes, model.materialWishes);
});

test('prices, text and product links enforce their limits and preserve exact optional values', () => {
  const empty = createEmptyModel();
  const url = 'https://商店.example/商品?a=mail@example.com#详情';
  let model = create(empty, { title: '名'.repeat(120), price: 1_000_000_000, url: `  ${url}  `, note: '记'.repeat(1000) });
  assert.equal(model.materialWishes[0].price, 1_000_000_000);
  assert.equal(model.materialWishes[0].url, url);
  model = create(model, { price: 0, url: 'http://example.com' });
  assert.equal(model.materialWishes[1].price, 0);
  assert.equal(model.materialWishes[1].url, 'http://example.com');
  model = create(model, { price: 0.1 + 0.2 });
  assert.equal(model.materialWishes[2].price, 0.3);
  model = create(model, { price: '' });
  assert.equal(model.materialWishes[3].price, null);

  for (const price of [-1, 0.00000000000000000001, 1_000_000_000.01, 1.011, Infinity, NaN, '129.95', true, {}]) {
    assert.throws(() => create(empty, { price }), { code: 'VALIDATION' });
  }
  for (const url of ['javascript:alert(1)', 'data:text/plain,a', 'ftp://example.com', '//example.com', 'example.com',
    'https:example.com', 'https:///example.com', 'https://@example.com', 'https://user@example.com',
    'https://user:p%40ss@example.com', 'https://example.com\\redirect', 'https://examp\nle.com', 'https://example.com/in valid',
    `https://example.com/${'a'.repeat(2048)}`]) {
    assert.throws(() => create(empty, { url }), { code: 'VALIDATION' });
  }
  for (const payload of [{ title: '' }, { title: 'a'.repeat(121) }, { note: 'b'.repeat(1001) }, { note: 42 }, { url: false }]) {
    assert.throws(() => create(empty, payload), { code: 'VALIDATION' });
  }
});

test('only the author may edit or archive and either archive state can be restored', () => {
  const model = create(createEmptyModel(), { price: 129.95, url: 'https://example.com/item', note: '先比价' });
  const [item] = model.materialWishes;
  const setStatus = (source, status, actor = 'A') => apply(source, 'materialWish.setStatus', { id: item.id, status }, actor, later);
  assert.throws(() => setStatus(model, 'purchased', 'B'), { code: 'FORBIDDEN' });
  assert.throws(() => setStatus(model, 'deleted'), { code: 'VALIDATION' });
  assert.throws(() => apply(model, 'materialWish.update', { id: item.id, title: '假编辑', owner: 'A' }, 'B'), { code: 'FORBIDDEN' });
  const purchased = setStatus(model, 'purchased');
  assert.equal(purchased.materialWishes[0].status, 'purchased');
  const edited = apply(purchased, 'materialWish.update', { id: item.id, title: '轻量背包', price: 0, url: '', note: '', status: 'dismissed' }, 'A', later);
  assert.deepEqual(edited.materialWishes, [{ ...item, title: '轻量背包', price: 0, url: '', note: '', status: 'purchased', updatedAt: later }]);
  const restored = setStatus(edited, 'waiting');
  const dismissed = setStatus(restored, 'dismissed');
  assert.equal(dismissed.materialWishes[0].status, 'dismissed');
  assert.equal(setStatus(dismissed, 'waiting').materialWishes[0].status, 'waiting');
  assert.deepEqual(model.materialWishes, [item]);
});

test('schema-2 validation rejects malformed material collections and rows before any command saves', () => {
  const model = create(createEmptyModel());
  const [item] = model.materialWishes;
  for (const materialWishes of [null, {}, [item, item], [{ ...item, owner: 'C' }], [{ ...item, status: 'lost' }],
    [{ ...item, price: undefined }], [{ ...item, url: '//invalid' }], [{ ...item, note: null }],
    [{ ...item, createdAt: '2026-12-01T04:00:00.000Z' }], [{ ...item, updatedAt: 'invalid' }]]) {
    const corrupted = { ...model, materialWishes };
    assert.throws(() => apply(corrupted, 'requirement.create', { content: '不应写入' }), { code: 'VALIDATION' });
  }
});

test('cloud bootstrap, successful writes and replay expose only the caller’s material wishes', async () => {
  const wechatAppId = 'wx0123456789abcdef';
  let record = { schemaVersion: 1, wechatAppId, model: createEmptyModel(), requests: [], members: {
    A: { cloudbaseUid: 'material-a' }, B: { cloudbaseUid: 'material-b', wechatOpenId: 'material-wechat-b' },
  } };
  let writes = 0;
  const handler = createPlannerService({ wechatAppId, applyCommand, clock: () => new Date(now), store: {
    async transact(callback) {
      const transaction = await callback(structuredClone(record));
      if (transaction.next) { record = transaction.next; writes++; }
      return transaction.result;
    },
  } });
  const a = { kind: 'web', uid: 'material-a' };
  const b = { kind: 'wechat', openId: 'material-wechat-b', appId: wechatAppId };
  const bootstrap = { action: 'bootstrap' };
  const command = (id, type, payload) => ({ action: 'command', expectedRevision: record.model.revision, command: { id, type, payload } });
  assert.equal((await handler(bootstrap, a)).data.model.materialWishes, undefined);
  const aRequest = command('cloud-material-a', 'materialWish.create', { title: 'A 的背包', owner: 'B', note: '私有价格' });
  const aResult = await handler(aRequest, a);
  assert.equal(aResult.ok, true, JSON.stringify(aResult));
  const [aWish] = aResult.data.model.materialWishes;
  assert.equal(aWish.owner, 'A');
  assert.deepEqual((await handler(bootstrap, b)).data.model.materialWishes, []);

  const bResult = await handler(command('cloud-material-b', 'materialWish.create', { title: 'B 的球拍', price: 129.95 }), b);
  assert.equal(bResult.ok, true, JSON.stringify(bResult));
  assert.deepEqual(bResult.data.model.materialWishes.map(wish => [wish.owner, wish.price]), [['B', 129.95]]);
  const denied = await handler(command('cloud-material-other', 'materialWish.setStatus', { id: aWish.id, status: 'dismissed' }), b);
  assert.equal(denied.error.code, 'FORBIDDEN');
  assert.deepEqual((await handler(aRequest, a)).data.model.materialWishes, [aWish]);
  assert.equal((await handler(aRequest, b)).error.code, 'REQUEST_ID_REUSED');
  assert.deepEqual((await handler(bootstrap, b)).data.model.materialWishes, bResult.data.model.materialWishes);
  assert.deepEqual(record.model.materialWishes.map(wish => wish.owner), ['A', 'B']);
  assert.equal(writes, 2);
});
