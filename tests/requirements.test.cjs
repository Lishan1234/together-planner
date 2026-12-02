'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createEmptyModel, applyCommand, migrateLegacy } = require('../packages/domain/index.cjs');
const { createPlannerService } = require('../cloudfunctions/planner/service.cjs');

const NOW = '2026-11-06T08:00:00.000Z';
const clone = value => JSON.parse(JSON.stringify(value));
const command = (model, actor, type, payload, id = `${type}-${model.revision}`) =>
  applyCommand(model, actor, { id, type, payload }, { now: NOW });
const create = (model, actor = 'A', content = '可以加一个需求池吗？', id) =>
  command(model, actor, 'requirement.create', { content }, id);
function freeze(value) {
  Object.freeze(value);
  for (const child of Object.values(value)) if (child && typeof child === 'object') freeze(child);
  return value;
}

test('old schema-2 snapshots keep working without requirements and initialize the pool on first submission', () => {
  assert.deepEqual(createEmptyModel().requirements, []);
  const legacy = createEmptyModel();
  delete legacy.requirements;
  const imported = migrateLegacy(legacy, { now: NOW });
  assert.deepEqual(imported, legacy);
  const unchanged = command(legacy, 'B', 'workday.set', { date: '2026-11-07', isWorkday: true });
  assert.equal(Object.hasOwn(unchanged, 'requirements'), false);
  const next = create(unchanged, 'B', '  支持一段话\n把想法先收集起来  ');
  assert.deepEqual(next.requirements, [{
    id: 'requirement:requirement.create-1', content: '支持一段话\n把想法先收集起来', author: 'B', createdAt: NOW
  }]);
  assert.equal(Object.hasOwn(legacy, 'requirements'), false);
  assert.equal(Object.hasOwn(unchanged, 'requirements'), false);
});

test('requirement creation uses trusted actor, server time and command id while preserving its input', () => {
  const model = freeze(createEmptyModel());
  const request = freeze({
    id: 'requirement-spoof', type: 'requirement.create', actor: 'B',
    payload: { content: '  一句话\n\n也可以分段。  ', id: 'spoof', author: 'B', createdAt: '2099-01-01T00:00:00Z' }
  });
  const next = applyCommand(model, 'A', request, { now: NOW });
  assert.deepEqual(next.requirements, [{
    id: 'requirement:requirement-spoof', content: '一句话\n\n也可以分段。', author: 'A', createdAt: NOW
  }]);
  assert.equal(next.revision, 1);
  assert.deepEqual(model.requirements, []);
  assert.deepEqual(next.activity || [], [], 'collecting product feedback should not add calendar activity');
  assert.throws(() => applyCommand(model, 'outsider', request, { now: NOW }), { code: 'FORBIDDEN' });
  assert.throws(() => applyCommand(next, 'A', request, { now: NOW }), { code: 'CONFLICT' });
});

test('requirement content accepts 2000 trimmed characters and rejects empty, oversized or invalid text', () => {
  const model = freeze(createEmptyModel());
  assert.equal(create(model, 'A', `  ${'想'.repeat(2000)}\n `).requirements[0].content.length, 2000);
  for (const content of [undefined, null, 12, {}, [], '', ' \n\t ', '想'.repeat(2001), '不可\u0000保存', '不可\u001f保存']) {
    assert.throws(() => command(model, 'A', 'requirement.create', { content }), { code: 'VALIDATION' }, `invalid content: ${JSON.stringify(content)}`);
    assert.deepEqual(model.requirements, []);
    assert.equal(model.revision, 0);
  }
});

test('stored requirement records validate the collection, identifiers, content, author, time and uniqueness', () => {
  const valid = create(createEmptyModel());
  const record = valid.requirements[0];
  const badCollections = [null, {}, 'wrong', [null], [{ ...record, id: '' }], [{ ...record, id: 'has spaces' }],
    [{ ...record, content: '' }], [{ ...record, content: 'x'.repeat(2001) }], [{ ...record, content: 12 }],
    [{ ...record, author: 'both' }], [{ ...record, author: undefined }], [{ ...record, createdAt: 'invalid' }],
    [{ ...record, createdAt: null }], [record, { ...record }]];
  for (const requirements of badCollections) {
    const model = { ...valid, requirements };
    assert.throws(() => command(model, 'B', 'workday.set', { date: '2026-11-07', isWorkday: true }), { code: 'VALIDATION' });
  }
});

test('both actors append without changing earlier feedback and ordinary commands preserve the pool', () => {
  let model = create(createEmptyModel(), 'A', '先记下第一个想法');
  const first = clone(model);
  model = create(freeze(model), 'B', '另一个想法');
  assert.deepEqual(model.requirements.map(item => item.author), ['A', 'B']);
  assert.deepEqual(model.requirements[0], first.requirements[0]);
  const requirements = clone(model.requirements);
  const operations = [
    ['A', 'wish.create', { title: '一起散步', duration: 1 }],
    ['B', 'personal.create', { title: '读书', date: '2026-11-07', start: '09:00', end: '10:00' }],
    ['A', 'workday.set', { date: '2026-11-07', isWorkday: true }],
    ['B', 'memory.create', { title: '喝了咖啡', date: '2026-11-06', start: '15:00', participants: 'both' }],
    ['A', 'release.ack', { version: '1.0.1' }],
    ['B', 'activity.read', { through: 1 }]
  ];
  for (const [actor, type, payload] of operations) {
    const previous = freeze(model);
    model = command(previous, actor, type, payload);
    assert.deepEqual(model.requirements, requirements, type);
    assert.deepEqual(previous.requirements, requirements, `${type} preserves its input`);
    assert.notEqual(model.requirements, previous.requirements);
  }
  assert.deepEqual(migrateLegacy(clone(model), { now: NOW }), model, 'snapshot import preserves requirements');
});

test('release acknowledgments accept supported versions and preserve the other member reading state', () => {
  let model = command(createEmptyModel(), 'A', 'release.ack', { version: '1.0.0' });
  model = command(model, 'B', 'release.ack', { version: '1.0.1' });
  assert.deepEqual(model.releaseSeen, { A: '1.0.0', B: '1.0.1' });
  model = command(model, 'A', 'release.ack', { version: '1.0.1' });
  assert.deepEqual(model.releaseSeen, { A: '1.0.1', B: '1.0.1' });
  model = command(model, 'A', 'release.ack', { version: '1.0.0' });
  assert.deepEqual(model.releaseSeen, { A: '1.0.1', B: '1.0.1' }, 'an older open client cannot downgrade acknowledged releases');
  model = command(model, 'A', 'release.ack', { version: '1.2.1_diet' });
  assert.deepEqual(model.releaseSeen, { A: '1.2.1_diet', B: '1.0.1' });
  model = command(model, 'A', 'release.ack', { version: '1.0.1' });
  assert.deepEqual(model.releaseSeen, { A: '1.2.1_diet', B: '1.0.1' }, 'an older client cannot downgrade the diet release acknowledgment');
  assert.deepEqual(migrateLegacy(clone(model), { now: NOW }), model, 'the diet release label survives snapshot import');
  model = command(model, 'B', 'release.ack', { version: '1.5.0_life_tools' });
  model = command(model, 'A', 'release.ack', { version: '1.5.1_task_manager' });
  model = command(model, 'A', 'release.ack', { version: '1.5.0_life_tools' });
  assert.deepEqual(model.releaseSeen, { A: '1.5.1_task_manager', B: '1.5.0_life_tools' });
  assert.deepEqual(migrateLegacy(clone(model), { now: NOW }), model);
  assert.throws(() => command(model, 'A', 'release.ack', { version: '1.0.2' }), { code: 'VALIDATION' });
  assert.throws(() => create({ ...model, releaseSeen: { A: 'unknown' } }), { code: 'VALIDATION' });
});

test('service persists requirements for both members, derives authorship and deduplicates retries across sessions', async () => {
  const appId = 'wx0123456789abcdef';
  const webA = { kind: 'web', uid: 'requirements-member-a' };
  const webB = { kind: 'web', uid: 'requirements-member-b' };
  const model = createEmptyModel();
  delete model.requirements;
  let record = {
    schemaVersion: 1, wechatAppId: appId, model,
    members: { A: { cloudbaseUid: webA.uid }, B: { cloudbaseUid: webB.uid } },
    bindings: { A: null, B: null }, requests: []
  };
  let writes = 0;
  const store = {
    async transact(callback) {
      const result = await callback(clone(record));
      if (result.next) { record = clone(result.next); writes++; }
      return clone(result.result);
    }
  };
  const newSession = () => createPlannerService({ store, applyCommand, clock: () => NOW, wechatAppId: appId });
  const service = newSession();
  const event = {
    action: 'command', expectedRevision: 0, actor: 'B',
    command: { id: 'persist-requirement-a', type: 'requirement.create', payload: { content: '  想法一起收集  ', author: 'B', createdAt: '2099-01-01T00:00:00Z' } }
  };
  const first = await service(event, webA);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.deepEqual(first.data.model.requirements, [{
    id: 'requirement:persist-requirement-a', content: '想法一起收集', author: 'A', createdAt: NOW
  }]);
  assert.deepEqual(await newSession()(clone(event), webA), first);
  assert.equal(writes, 1);
  assert.deepEqual((await newSession()({ action: 'bootstrap' }, webB)).data.model.requirements, first.data.model.requirements);
  const second = await service({
    action: 'command', expectedRevision: 1,
    command: { id: 'persist-requirement-b', type: 'requirement.create', payload: { content: '第二个人的需求' } }
  }, webB);
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.deepEqual(second.data.model.requirements.map(item => item.author), ['A', 'B']);
  const persisted = clone(record.model.requirements);
  const normal = await newSession()({
    action: 'command', expectedRevision: 2,
    command: { id: 'persist-normal-write', type: 'workday.set', payload: { date: '2026-11-07', isWorkday: true } }
  }, webA);
  assert.equal(normal.ok, true, JSON.stringify(normal));
  assert.deepEqual(record.model.requirements, persisted);
  const replay = await newSession()(event, webA);
  assert.equal(replay.data.model.requirements.length, 2);
  assert.equal(record.model.revision, 3);
  assert.equal(writes, 3);
  const wrongActor = await service(event, webB);
  assert.equal(wrongActor.error.code, 'REQUEST_ID_REUSED');
  assert.equal(writes, 3);
});
