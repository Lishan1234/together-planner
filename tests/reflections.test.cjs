'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEmptyModel, applyCommand, migrateLegacy } = require('../packages/domain/index.cjs');
const { createPlannerService } = require('../cloudfunctions/planner/service.cjs');

const NOW = '2026-11-24T06:00:00.000Z';
const LATER = '2026-11-24T07:00:00.000Z';
const copy = value => structuredClone(value);
let serial = 0;
const run = (model, actor, type, payload, now = NOW) => applyCommand(model, actor, { id: `reflection-test-${++serial}`, type, payload }, { now });
const create = (model, actor, content) => run(model, actor, 'reflection.create', { content });

test('reflections remain optional in old spaces and initialize only on the first note without changing todo state', () => {
  const old = createEmptyModel();
  assert.equal(old.reflections, undefined);
  assert.deepEqual(migrateLegacy(old, { now: NOW }), old);
  let model = run(old, 'A', 'todo.create', { title: '正在做的事', weight: 3 });
  model = run(model, 'A', 'todo.slot.set', { slot: 2, todoId: model.todos[0].id });
  model = run(model, 'A', 'todo.start', { todoId: model.todos[0].id });
  const before = copy(model);
  model = create(model, 'A', '记下此刻的想法');
  assert.deepEqual(model.todos, before.todos);assert.deepEqual(model.todoSlots, before.todoSlots);assert.deepEqual(model.todoFocus, before.todoFocus);
  assert.equal(before.reflections, undefined);assert.equal(model.reflections.length, 1);
  assert.deepEqual(model.activity || [], []);
  assert.deepEqual(migrateLegacy(model, { now: NOW }), model);
  const ordinary = run(old, 'B', 'workday.set', { date: '2026-11-24', isWorkday: false });
  assert.equal(ordinary.reflections, undefined);
});

test('reflection creation derives identity, id and timestamp while trimming ends and retaining interior newlines', () => {
  const model = createEmptyModel(), request = {
    id: 'reflection-trusted-create', type: 'reflection.create', actor: 'B',
    payload: { content: '  今天完成了一件事。\n\n下次想试试这个办法。  ', id: 'forged', owner: 'B', createdAt: '1900-01-01T00:00:00Z' }
  };
  const before = copy(model), next = applyCommand(model, 'A', request, { now: NOW });
  assert.deepEqual(next.reflections, [{ id: 'reflection:reflection-trusted-create', owner: 'A', content: '今天完成了一件事。\n\n下次想试试这个办法。', createdAt: NOW }]);
  assert.deepEqual(model, before);assert.equal(next.revision, 1);
  assert.throws(() => applyCommand(next, 'A', request, { now: LATER }), { code: 'CONFLICT' });
  assert.throws(() => applyCommand(model, 'outsider', request, { now: NOW }), { code: 'FORBIDDEN' });
});

test('reflection text accepts 1000 trimmed characters and rejects empty, oversized or invalid content without mutation', () => {
  const model = createEmptyModel(), before = copy(model);
  assert.equal(create(model, 'A', `  ${'想'.repeat(1000)}\n `).reflections[0].content.length, 1000);
  for (const content of [undefined, null, false, 12, {}, [], '', ' \n\t ', '想'.repeat(1001), 'bad\u0000text', 'bad\u001ftext']) {
    assert.throws(() => create(model, 'A', content), { code: 'VALIDATION' }, JSON.stringify(content));
    assert.deepEqual(model, before);
  }
});

test('stored reflections validate collection, records, unique ids, ownership and timestamps', () => {
  const model = create(createEmptyModel(), 'A', '已保存的随手记'), note = model.reflections[0];
  for (const reflections of [null, {}, '', [null], [false], [note, note], [{ ...note, id: '' }], [{ ...note, id: 'invalid id' }], [{ ...note, owner: 'C' }], [{ ...note, owner: undefined }], [{ ...note, createdAt: 'invalid' }], [{ ...note, createdAt: null }], [{ ...note, content: '' }], [{ ...note, content: 1 }], [{ ...note, content: 'x'.repeat(1001) }]]) {
    assert.throws(() => run({ ...model, reflections }, 'B', 'workday.set', { date: '2026-11-24', isWorkday: true }), { code: 'VALIDATION' });
  }
});

function fixture(model = create(create(createEmptyModel(), 'A', 'A_PRIVATE_REFLECTION'), 'B', 'B_PRIVATE_REFLECTION')) {
  const appId = 'wx0123456789abcdef', principals = { A: { kind: 'web', uid: 'reflection-member-a' }, B: { kind: 'web', uid: 'reflection-member-b' } };
  let record = { schemaVersion: 1, wechatAppId: appId, model, members: { A: { cloudbaseUid: principals.A.uid }, B: { cloudbaseUid: principals.B.uid } }, bindings: { A: null, B: null }, requests: [] };
  let writes = 0, now = NOW, tail = Promise.resolve(), serial = 0;
  const service = createPlannerService({ applyCommand, wechatAppId: appId, clock: () => now, store: { transact(callback) { const next = tail.then(async () => { const result = await callback(copy(record)); if (result.next) { record = result.next; writes++; } return copy(result.result); }); tail = next.catch(() => {}); return next; } } });
  const request = (type, payload, expectedRevision = record.model.revision, id = `reflection-service-${++serial}`) => ({ action: 'command', expectedRevision, command: { id, type, payload } });
  return { appId, principals, service, request, setNow(value) { now = value; }, get record() { return copy(record); }, get writes() { return writes; } };
}
function assertOwn(response, actor) {
  assert.equal(response.ok, true, JSON.stringify(response));
  assert.equal(response.data.actor, actor);
  assert.ok(response.data.model.reflections.every(note => note.owner === actor));
  assert.equal(JSON.stringify(response).includes(`${actor === 'A' ? 'B' : 'A'}_PRIVATE_REFLECTION`), false);
}

test('every bootstrap, save and lost-receipt response exposes only own reflections without losing the partner records', async () => {
  const f = fixture(), before = f.record.model.reflections;
  for (const actor of ['A', 'B']) assertOwn(await f.service({ action: 'bootstrap', actor: actor === 'A' ? 'B' : 'A' }, f.principals[actor]), actor);
  const event = f.request('reflection.create', { content: '  新感悟\n下一行  ', owner: 'B', createdAt: '1900-01-01' });
  const saved = await f.service(event, f.principals.A);assertOwn(saved, 'A');
  assert.equal(saved.data.model.reflections.length, 2);assert.equal(saved.data.model.reflections.at(-1).createdAt, NOW);
  assert.equal(saved.data.model.reflections.at(-1).content, '新感悟\n下一行');
  f.setNow(LATER);assert.deepEqual(await f.service(copy(event), f.principals.A), saved);assert.equal(f.writes, 1);
  assert.deepEqual(f.record.model.reflections.slice(0, 2), before);
  const normal = await f.service(f.request('workday.set', { date: '2026-11-24', isWorkday: true }), f.principals.B);
  assertOwn(normal, 'B');assert.deepEqual(normal.data.model.reflections, [before[1]]);
  assert.equal(f.record.model.reflections.length, 3);
  assert.equal((await f.service(event, f.principals.B)).error.code, 'REQUEST_ID_REUSED');
  assert.equal(f.writes, 2);
});

test('invalid or concurrent reflection requests never overwrite earlier notes or consume a successful receipt', async () => {
  const f = fixture(), before = f.record;
  const invalid = await f.service(f.request('reflection.create', { content: ' ' }), f.principals.A);
  assert.equal(invalid.error.code, 'VALIDATION');assert.deepEqual(f.record, before);assert.equal(f.writes, 0);
  const revision = f.record.model.revision;
  const responses = await Promise.all([
    f.service(f.request('reflection.create', { content: 'A 新记录' }, revision), f.principals.A),
    f.service(f.request('reflection.create', { content: 'B 新记录' }, revision), f.principals.B)
  ]);
  assert.equal(responses.filter(response => response.ok).length, 1);
  assert.equal(responses.find(response => !response.ok).error.code, 'CONFLICT');
  assert.equal(f.writes, 1);assert.equal(f.record.model.reflections.length, 3);
  assert.deepEqual(f.record.model.reflections.slice(0, 2), before.model.reflections);
});

test('WeChat binding receipts and later native saves share the same reflection privacy; old spaces remain optional', async () => {
  const f = fixture(), before = f.record.model.reflections;
  const binding = await f.service({ action: 'createBinding' }, f.principals.A);
  assert.equal(binding.ok, true);assert.equal(binding.data.model, undefined);
  const wechat = { kind: 'wechat', appId: f.appId, openId: 'reflection-wechat-a' };
  const claimed = await f.service({ action: 'claimBinding', code: binding.data.code }, wechat);
  assertOwn(claimed, 'A');assert.deepEqual(f.record.model.reflections, before);
  assertOwn(await f.service({ action: 'bootstrap' }, wechat), 'A');
  const saved = await f.service(f.request('reflection.create', { content: '微信上的想法', owner: 'B' }), wechat);
  assertOwn(saved, 'A');assert.equal(saved.data.model.reflections.at(-1).owner, 'A');
  assert.deepEqual(f.record.model.reflections[1], before[1]);
  const old = fixture(createEmptyModel());
  assert.equal((await old.service({ action: 'bootstrap' }, old.principals.A)).data.model.reflections, undefined);
  const normal = await old.service(old.request('workday.set', { date: '2026-11-24', isWorkday: true }), old.principals.A);
  assert.equal(normal.data.model.reflections, undefined);assert.equal(old.record.model.reflections, undefined);
});
