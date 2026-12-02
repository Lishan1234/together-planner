'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createEmptyModel, applyCommand, migrateLegacy } = require('../packages/domain/index.cjs');
const { createPlannerService } = require('../cloudfunctions/planner/service.cjs');
const weight = require('../apps/web/weight.js');
const { JSDOM } = require('jsdom');
const NOW = '2026-11-23T04:00:00.000Z';
let serial = 0;
const apply = (model, type, payload, actor = 'A', now = NOW) => applyCommand(model, actor, { id: `weight-test-${++serial}`, type, payload }, { now });
const save = (model = createEmptyModel(), extra = {}, actor = 'A', now = NOW) => apply(model, 'weight.save', { date: '2026-11-23', kg: 60.25, ...extra }, actor, now);

test('daily weight is optional and one trusted record per owner/day, including same-day corrections and restore', () => {
  const original = createEmptyModel();
  assert.equal(original.weightEntries, undefined);
  const saved = save(original, { owner: 'B', createdAt: '1900-01-01', id: 'forged' });
  assert.equal(original.weightEntries, undefined);
  assert.deepEqual(saved.weightEntries, [{ id: 'weight:A:2026-11-23', owner: 'A', date: '2026-11-23', kg: 60.25, createdAt: NOW, updatedAt: NOW }]);
  assert.equal(saved.activity, undefined);
  const edited = save(saved, { kg: 60.1 }, 'A', '2026-11-23T05:00:00Z');
  assert.equal(edited.weightEntries.length, 1);
  assert.equal(edited.weightEntries[0].kg, 60.1);
  assert.equal(edited.weightEntries[0].createdAt, NOW);
  assert.equal(saved.weightEntries[0].kg, 60.25);
  const both = save(edited, { kg: 80 }, 'B');
  assert.deepEqual(both.weightEntries.map(entry => entry.owner), ['A', 'B']);
  const deleted = apply(both, 'weight.delete', { entryId: saved.weightEntries[0].id });
  assert.equal(deleted.weightEntries[0].deletedAt, NOW);
  assert.deepEqual(weight.recordsFor(deleted, 'A'), []);
  const restored = save(deleted, { kg: 59.99 });
  assert.equal(restored.weightEntries.length, 2);
  assert.equal(restored.weightEntries[0].deletedAt, null);
  assert.equal(restored.weightEntries[0].createdAt, NOW);
  assert.deepEqual(migrateLegacy(restored), restored);
  assert.deepEqual(apply(restored, 'requirement.create', { content: '旧客户端保存' }).weightEntries, restored.weightEntries);
});

test('weight validates actual dates, server Shanghai day, positive finite kg and two decimal places', () => {
  for (const kg of [undefined, null, '', '60', true, 0, -1, 1000.01, NaN, Infinity, 60.123, 0.001]) {
    assert.throws(() => save(createEmptyModel(), { kg }), { code: 'VALIDATION' });
  }
  for (const kg of [0.01, 60.1, 60.25, 1000, 0.1 + 0.2]) assert.doesNotThrow(() => save(createEmptyModel(), { kg }));
  for (const date of ['2026-02-29', '2026-11-31', '2026-1-01', '2026-11-24', '1899-12-31', '', null]) {
    assert.throws(() => save(createEmptyModel(), { date }), { code: 'VALIDATION' });
  }
  assert.doesNotThrow(() => save(createEmptyModel(), { date: '2024-02-29' }));
  assert.doesNotThrow(() => save(createEmptyModel(), {}, 'A', '2026-11-22T16:00:00Z'));
  assert.throws(() => save(createEmptyModel(), {}, 'A', '2026-11-22T15:59:59Z'), { code: 'VALIDATION' });
  const model = save();
  assert.throws(() => apply(model, 'weight.delete', { entryId: model.weightEntries[0].id }, 'B'), { code: 'FORBIDDEN' });
  const ownB = save(model, { owner: 'A', kg: 70 }, 'B');
  assert.equal(ownB.weightEntries[0].kg, 60.25, 'payload ownership cannot edit the other member');
  assert.equal(ownB.weightEntries[1].owner, 'B');
});

test('stored weight records are validated before any unrelated command saves the model', () => {
  const model = save(), entry = model.weightEntries[0];
  for (const patch of [{ owner: 'C' }, { id: 'wrong-id' }, { kg: 0 }, { date: '2026-11-24' }, { updatedAt: undefined }, { createdAt: '' }, { deletedAt: 'broken' }]) {
    assert.throws(() => apply({ ...model, weightEntries: [{ ...entry, ...patch }] }, 'requirement.create', { content: '不能略过损坏数据' }), { code: 'VALIDATION' });
  }
  assert.throws(() => apply({ ...model, weightEntries: [entry, entry] }, 'requirement.create', { content: '不能有重复日期' }), { code: 'VALIDATION' });
});

test('moving average uses seven calendar days, excludes gaps, deleted entries, other owners and future values', () => {
  let model = createEmptyModel();
  for (const [date, kg] of [['2026-11-01', 100], ['2026-11-16', 90], ['2026-11-17', 60], ['2026-11-20', 62], ['2026-11-23', 64]]) model = save(model, { date, kg });
  model = save(model, { date: '2026-11-23', kg: 120 }, 'B');
  const points = weight.trend(model, { actor: 'A', date: '2026-11-23', today: '2026-11-23' });
  assert.equal(points.length, 28);
  assert.equal(points.at(-1).date, '2026-11-23');
  assert.equal(points.at(-1).average, 62, 'November 16 is outside November 17–23');
  assert.equal(points.at(-1).count, 3);
  assert.equal(points.at(-2).kg, null);
  assert.equal(points.at(-2).average, (90 + 60 + 62) / 3);
  const previous = weight.trend(model, { actor: 'A', date: '2026-11-20', today: '2026-11-23' }).at(-1);
  assert.equal(previous.count, 3);
  assert.equal(previous.average, (90 + 60 + 62) / 3, 'later observations never leak into past averages');
  const deleted = apply(model, 'weight.delete', { entryId: 'weight:A:2026-11-20' });
  assert.equal(weight.trend(deleted, { actor: 'A', date: '2026-11-23', today: '2026-11-23' }).at(-1).average, 62);
  assert.equal(weight.trend(deleted, { actor: 'A', date: '2026-11-23', today: '2026-11-23' }).at(-1).count, 2);
  const empty = weight.trend({}, { actor: 'A', date: '2026-11-23', today: '2026-11-23' }).at(-1);
  assert.deepEqual(empty, { date: '2026-11-23', kg: null, average: null, count: 0 });
});

test('weight UI includes daily/mean chart, sample counts and owner-only history controls', () => {
  const model = save();
  const dom = new JSDOM(weight.html(model, { actor: 'A', date: '2026-11-23', today: '2026-11-23' }));
  const document = dom.window.document;
  assert.equal(document.querySelector('.tw-weight-heading p').textContent, '2026-11-23');
  assert.equal(document.querySelector('[data-weight-average]').textContent.trim(), '60.25 kg');
  assert.equal(document.querySelector('[data-weight-samples]').textContent, '1/7 天有记录');
  assert.equal(document.querySelectorAll('svg[role="img"]').length, 1);
  assert.equal(document.querySelector('[data-weight-date]').dataset.weightDate, '2026-11-23');
  assert.equal(document.querySelector('[data-action="weight-edit"]').dataset.id, 'weight:A:2026-11-23');
  const readonly = new JSDOM(weight.html(model, { actor: 'B', owner: 'A', date: '2026-11-23', today: '2026-11-23' })).window.document;
  assert.equal(readonly.querySelector('[data-action]'), null);
  const future = new JSDOM(weight.html(model, { actor: 'A', date: '2026-11-24', today: '2026-11-23' })).window.document;
  assert.match(future.querySelector('.tw-weight-heading').textContent, /截至今天/);
  const form = new JSDOM(weight.formHTML(model.weightEntries[0], { today: '2026-11-23' })).window.document;
  assert.equal(form.querySelector('[name="date"]').readOnly, true);
  assert.equal(form.querySelector('[name="date"]').max, '2026-11-23');
  assert.deepEqual(weight.readForm({ date: '2026-11-20', kg: '60.25' }, { today: '2026-11-23' }), { date: '2026-11-20', kg: 60.25 });
  for (const value of [{ date: '2026-11-24', kg: '60' }, { date: '2026-02-29', kg: '60' }, { date: '2026-11-23', kg: '' }, { date: '2026-11-23', kg: '60.001' }]) assert.throws(() => weight.readForm(value, { today: '2026-11-23' }));
  dom.window.close();
});

test('weight chart details work on hover, keyboard and tap with missing measurements', t => {
  const model = save(save(), { date: '2026-11-20', kg: 59.75 });
  model.weightEntries.push({ owner: 'A', date: '2026-11-22', kg: 0 });
  const dom = new JSDOM(weight.html(model, { date: '2026-11-23', today: '2026-11-23' }));
  t.after(() => dom.window.close());
  const { document, MouseEvent, KeyboardEvent } = dom.window;
  weight.bindChart(document);
  weight.bindChart(document);

  const plot = document.querySelector('.tw-weight-plot');
  const tooltip = plot.querySelector('.tw-weight-tooltip');
  const day = date => plot.querySelector(`[data-weight-chart-day="${date}"]`);
  const values = () => ['date', 'measured', 'mean', 'samples']
    .map(key => tooltip.querySelector(`[data-weight-tooltip-${key}]`).textContent);
  const pointer = (target, type, { pointerType = 'mouse', relatedTarget = null } = {}) => {
    const event = new MouseEvent(type, { bubbles: true, relatedTarget });
    Object.defineProperty(event, 'pointerType', { value: pointerType });
    target.dispatchEvent(event);
  };
  const press = (target, key) => target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  const first = day('2026-11-20'), last = day('2026-11-23'), missing = day('2026-11-22');

  assert.equal(tooltip.hidden, true);
  assert.equal(plot.querySelectorAll('svg circle title').length, 0);
  assert.equal(day('2026-11-19'), null);
  assert.match(last.getAttribute('aria-label'), /2026-11-23.*60\.25 kg.*60 kg.*2\/7/);
  pointer(last, 'pointerover');
  assert.equal(tooltip.hidden, false);
  assert.deepEqual(values(), ['2026-11-23', '60.25 kg', '60 kg', '2/7 天有记录']);
  pointer(last, 'pointerout', { relatedTarget: tooltip });
  assert.equal(tooltip.hidden, false, 'the details stay visible when the pointer moves into them');
  pointer(tooltip, 'pointerout');
  assert.equal(tooltip.hidden, true);

  assert.deepEqual([...plot.querySelectorAll('[tabindex="0"]')], [last]);
  last.focus();
  press(last, 'ArrowLeft');
  assert.equal(document.activeElement, missing);
  assert.deepEqual(values(), ['2026-11-22', '未记录', '59.75 kg', '1/7 天有记录']);
  assert.deepEqual([...plot.querySelectorAll('[tabindex="0"]')], [missing]);
  press(missing, 'Home');
  assert.equal(document.activeElement, first);
  assert.equal(tooltip.hidden, false);
  press(first, 'Escape');
  assert.equal(tooltip.hidden, true);
  assert.equal(document.activeElement, first);
  first.blur();

  pointer(last, 'pointerover', { pointerType: 'touch' });
  assert.equal(tooltip.hidden, true, 'touch reveals values on tap');
  last.click();
  assert.equal(tooltip.hidden, false);
  assert.deepEqual(values(), ['2026-11-23', '60.25 kg', '60 kg', '2/7 天有记录']);
  last.click();
  assert.equal(tooltip.hidden, true);
});

test('cloud weight saves use trusted identity and version, persist once and preserve both members on legacy saves', async () => {
  const appId = 'wx0123456789abcdef';
  let record = { schemaVersion: 1, wechatAppId: appId, model: createEmptyModel(), members: { A: { cloudbaseUid: 'weight-user-a' }, B: { cloudbaseUid: 'weight-user-b' } }, requests: [] }, writes = 0;
  const service = createPlannerService({ wechatAppId: appId, applyCommand, clock: () => new Date(NOW), store: { async transact(callback) { const result = await callback(structuredClone(record)); if (result.next) { record = result.next; writes++; } return result.result; } } });
  const principal = actor => ({ kind: 'web', uid: actor === 'A' ? 'weight-user-a' : 'weight-user-b' });
  const request = (id, type, payload, revision) => ({ action: 'command', expectedRevision: revision, command: { id, type, payload } });
  const event = request('weight-cloud-save-a', 'weight.save', { date: '2026-11-23', kg: 60, owner: 'B', createdAt: '1900-01-01' }, 0);
  const first = await service(event, principal('A'));
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.data.model.weightEntries[0].owner, 'A');
  assert.equal(first.data.model.weightEntries[0].createdAt, NOW);
  assert.deepEqual(await service(event, principal('A')), first);
  assert.equal(writes, 1);
  assert.equal((await service(request('weight-cloud-stale', 'weight.save', { date: '2026-11-23', kg: 61 }, 0), principal('A'))).error.code, 'CONFLICT');
  const partner = await service({ action: 'bootstrap' }, principal('B'));
  assert.deepEqual(partner.data.model.weightEntries, first.data.model.weightEntries);
  const forbidden = await service(request('weight-cloud-delete-b', 'weight.delete', { entryId: 'weight:A:2026-11-23' }, 1), principal('B'));
  assert.equal(forbidden.error.code, 'FORBIDDEN');
  const second = await service(request('weight-cloud-save-b', 'weight.save', { date: '2026-11-23', kg: 80 }, 1), principal('B'));
  assert.equal(second.ok, true);
  const legacy = await service(request('weight-cloud-legacy', 'requirement.create', { content: '兼容旧端' }, 2), principal('A'));
  assert.equal(legacy.data.model.weightEntries.length, 2);
  assert.equal(writes, 3);
});
