'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createEmptyModel, applyCommand, migrateLegacy, foodNutrition, dietNutrition } = require('../packages/domain/index.cjs');
const { createPlannerService } = require('../cloudfunctions/planner/service.cjs');

const NOW = '2026-11-09T04:00:00.000Z';
const LATER = '2026-11-09T05:00:00.000Z';
const clone = value => JSON.parse(JSON.stringify(value));
const payload = (extra = {}) => ({
  date: '2026-11-09', meal: 'lunch', food: '  米饭  ', quantity: 150,
  unit: '  克  ', calories: 174.1, note: '  估算热量  ', ...extra
});
function apply(model, type, value, actor = 'A', requestId = `${type}:request`, now = NOW) {
  return applyCommand(model, actor, { id: requestId, type, payload: value }, { now });
}
function created(extra = {}) {
  return apply(createEmptyModel(), 'diet.create', payload(extra));
}
function validation(value) {
  assert.throws(() => created(value), { code: 'VALIDATION' });
}

test('diet is an optional schema-2 collection with trusted ownership, timestamps and normalized text', () => {
  const initial = createEmptyModel();
  assert.equal(Object.hasOwn(initial, 'dietEntries'), false);
  const before = clone(initial);
  const value = payload({ owner: 'B', createdAt: '1900-01-01', updatedAt: '1900-01-01', deletedAt: NOW });
  const valueBefore = clone(value);
  const model = apply(initial, 'diet.create', value);
  assert.deepEqual(initial, before);
  assert.deepEqual(value, valueBefore);
  assert.equal(model.schemaVersion, 2);
  assert.equal(model.revision, 1);
  assert.deepEqual(model.dietEntries, [{
    id: 'diet:diet.create:request', date: '2026-11-09', meal: 'lunch', food: '米饭',
    quantity: 150, unit: '克', calories: 174.1, note: '估算热量',
    owner: 'A', createdAt: NOW, updatedAt: NOW
  }]);
  assert.equal(model.activity, undefined, 'diet changes do not create partner activity');
  assert.deepEqual(migrateLegacy(model), model, 'schema-2 import preserves diet entries');
});

test('members can record their own meals, and edits preserve identity and creation time', () => {
  const original = created();
  const entryId = original.dietEntries[0].id;
  const updated = apply(original, 'diet.update', payload({
    entryId, food: '面条', quantity: 0.25, unit: '碗', calories: 0, note: '',
    owner: 'B', id: 'forged-id', createdAt: '1900-01-01', updatedAt: '1900-01-01'
  }), 'A', 'diet-edit-request', LATER);
  assert.equal(original.dietEntries[0].food, '米饭');
  assert.deepEqual(updated.dietEntries[0], {
    id: entryId, date: '2026-11-09', meal: 'lunch', food: '面条', quantity: 0.25,
    unit: '碗', calories: 0, note: '', owner: 'A', createdAt: NOW, updatedAt: LATER
  });
  const both = apply(updated, 'diet.create', payload({ meal: 'snack', food: '水', calories: 0 }), 'B', 'diet-member-b');
  assert.deepEqual(both.dietEntries.map(entry => entry.owner), ['A', 'B']);
  assert.equal(both.activity, undefined);
  assert.throws(() => apply(original, 'diet.update', payload({ entryId }), 'B'), { code: 'FORBIDDEN' });
  assert.throws(() => apply(original, 'diet.delete', { entryId }, 'B'), { code: 'FORBIDDEN' });
  assert.throws(() => apply(original, 'diet.create', payload(), 'other'), { code: 'FORBIDDEN' });
});

test('diet deletion is soft, owner-only, repeatable and prevents edits to deleted records', () => {
  const original = created();
  const entryId = original.dietEntries[0].id;
  const deleted = apply(original, 'diet.delete', { entryId }, 'A', 'diet-delete-request', LATER);
  assert.equal(original.dietEntries[0].deletedAt, undefined);
  assert.equal(deleted.dietEntries.length, 1);
  assert.equal(deleted.dietEntries[0].deletedAt, LATER);
  assert.equal(deleted.dietEntries[0].updatedAt, LATER);
  const again = apply(deleted, 'diet.delete', { entryId }, 'A', 'diet-delete-again', '2026-11-10T00:00:00Z');
  assert.deepEqual(again.dietEntries, deleted.dietEntries);
  assert.equal(again.revision, deleted.revision + 1);
  assert.throws(() => apply(deleted, 'diet.update', payload({ entryId })), { code: 'INVALID_STATE' });
  assert.throws(() => apply(deleted, 'diet.delete', { entryId }, 'B'), { code: 'FORBIDDEN' });
  assert.throws(() => apply(createEmptyModel(), 'diet.update', payload({ entryId })), { code: 'NOT_FOUND' });
  assert.throws(() => apply(createEmptyModel(), 'diet.delete', { entryId }), { code: 'NOT_FOUND' });
  assert.throws(() => apply(original, 'diet.create', payload()), { code: 'CONFLICT' });
});

test('legacy record dates permit future planning while retaining real-date and range validation', () => {
  assert.doesNotThrow(() => apply(createEmptyModel(), 'diet.create', payload(), 'A', 'midnight-exact', '2026-11-08T16:00:00.000Z'));
  assert.doesNotThrow(() => apply(createEmptyModel(), 'diet.create', payload(), 'A', 'before-midnight', '2026-11-08T15:59:59.999Z'));
  for (const day of ['2026-02-29', '2026-13-01', '2026-11-31', '2026-1-01', '1899-12-31', '2200-01-01', '', null]) validation({ date: day });
  for (const day of ['1900-01-01', '2024-02-29', '2026-11-10', '2027-06-30', '2199-12-31']) assert.equal(created({ date: day }).dietEntries[0].date, day);
  const initial = created();
  const future = apply(initial, 'diet.update', payload({ entryId: initial.dietEntries[0].id, date: '2026-11-10' }));
  assert.equal(future.dietEntries[0].date, '2026-11-10');
  assert.throws(() => apply(initial, 'diet.update', payload({ entryId: initial.dietEntries[0].id, date: '2026-11-31' })), { code: 'VALIDATION' });
  assert.equal(initial.dietEntries[0].date, '2026-11-09');
});

test('calorie validation accepts zero and tenths, rejects nonfinite, negative, too large and overprecise values', () => {
  for (const calories of [0, -0, 0.1, 7.1, 174.1, 100000, 0.1 + 0.2]) {
    const entry = created({ calories }).dietEntries[0];
    assert.equal(entry.calories, calories === 0 ? 0 : Math.round(calories * 10) / 10);
    assert.equal(Object.is(entry.calories, -0), false);
  }
  for (const calories of [-0.1, NaN, Infinity, -Infinity, 100000.1, 0.01, 174.12, '0', '', null, undefined]) validation({ calories });
  for (const quantity of [0.001, 0.25, 1, 100000]) assert.equal(created({ quantity }).dietEntries[0].quantity, quantity);
  for (const quantity of [0, -0, -1, NaN, Infinity, -Infinity, 100000.1, '1', '', null, undefined]) validation({ quantity });
});

test('meal and text fields have bounded, trimmed, control-safe input', () => {
  for (const meal of ['breakfast', 'lunch', 'dinner', 'snack']) assert.equal(created({ meal }).dietEntries[0].meal, meal);
  for (const meal of ['brunch', 'LUNCH', '', null, undefined]) validation({ meal });
  for (const field of ['food', 'unit']) {
    for (const value of ['', '   ', null, undefined, 'bad\u0000text']) validation({ [field]: value });
  }
  assert.equal(created({ food: '食'.repeat(80), unit: '单'.repeat(12), note: '注'.repeat(500) }).dietEntries[0].note.length, 500);
  validation({ food: '食'.repeat(81) });
  validation({ unit: '单'.repeat(13) });
  validation({ note: '注'.repeat(501) });
  validation({ note: 'bad\u001ftext' });
  validation({ note: null });
  assert.equal(created({ note: undefined }).dietEntries[0].note, '');
  assert.equal(created({ note: '  第一行\n第二行  ' }).dietEntries[0].note, '第一行\n第二行');
});

test('legacy commands and schema-2 import preserve diet data and validate optional stored records', () => {
  const original = created();
  const next = apply(original, 'requirement.create', { content: '旧客户端提交需求' });
  assert.deepEqual(next.dietEntries, original.dietEntries);
  assert.deepEqual(migrateLegacy({ modelContent: next }).dietEntries, original.dietEntries);
  const old = apply(createEmptyModel(), 'requirement.create', { content: '没有饮食字段的旧空间' });
  assert.equal(Object.hasOwn(old, 'dietEntries'), false);
  const invalid = [null, {}, [original.dietEntries[0], original.dietEntries[0]]];
  for (const dietEntries of invalid) {
    assert.throws(() => apply({ ...original, dietEntries }, 'requirement.create', { content: '不能略过损坏数据' }), { code: 'VALIDATION' });
  }
  for (const patch of [{ owner: 'C' }, { updatedAt: undefined }, { createdAt: '' }, { deletedAt: 'invalid' }, { calories: NaN }, { date: '2026-02-29' }]) {
    const bad = { ...original, dietEntries: [{ ...original.dietEntries[0], ...patch }] };
    assert.throws(() => apply(bad, 'requirement.create', { content: '不能略过损坏数据' }), { code: 'VALIDATION' });
  }
});

const APP_ID = 'wx0123456789abcdef';
const PRINCIPALS = { A: { kind: 'web', uid: 'diet-test-A' }, B: { kind: 'web', uid: 'diet-test-B' } };
function serviceFixture() {
  let record = {
    schemaVersion: 1, wechatAppId: APP_ID, model: createEmptyModel(),
    members: { A: { cloudbaseUid: PRINCIPALS.A.uid }, B: { cloudbaseUid: PRINCIPALS.B.uid } }, requests: []
  };
  let writes = 0;
  let tail = Promise.resolve();
  let now = NOW;
  const store = {
    transact(callback) {
      const pending = tail.then(async () => {
        const outcome = await callback(clone(record));
        if (outcome.next) { record = clone(outcome.next); writes++; }
        return clone(outcome.result);
      });
      tail = pending.catch(() => {});
      return pending;
    }
  };
  const service = createPlannerService({ store, applyCommand, clock: () => now, wechatAppId: APP_ID });
  return {
    service, get record() { return clone(record); }, get writes() { return writes; },
    setNow(value) { now = value; }
  };
}
function request(id, type = 'diet.create', value = payload(), revision = 0) {
  return { action: 'command', expectedRevision: revision, command: { id, type, payload: value } };
}

test('diet transactions use authenticated member and server time, commit once, and are visible to both members', async () => {
  const f = serviceFixture();
  const event = request('diet-trusted-create', 'diet.create', payload({ owner: 'B', actor: 'B', createdAt: '1900-01-01', updatedAt: '1900-01-01' }));
  event.actor = 'B';
  const first = await f.service(event, PRINCIPALS.A);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.data.actor, 'A');
  assert.equal(first.data.model.dietEntries[0].owner, 'A');
  assert.equal(first.data.model.dietEntries[0].createdAt, NOW);
  assert.equal(first.data.model.dietEntries[0].updatedAt, NOW);
  f.setNow(LATER);
  assert.deepEqual(await f.service(clone(event), PRINCIPALS.A), first);
  assert.equal(f.writes, 1);
  assert.equal(f.record.requests.length, 1);
  assert.equal(f.record.model.revision, 1);
  const partner = await f.service({ action: 'bootstrap' }, PRINCIPALS.B);
  assert.deepEqual(partner.data.model.dietEntries, first.data.model.dietEntries);
  assert.equal(partner.data.model.activity, undefined);
  assert.equal(JSON.stringify(partner).includes(PRINCIPALS.A.uid), false);
  const altered = clone(event); altered.command.payload.calories = 200;
  assert.equal((await f.service(altered, PRINCIPALS.A)).error.code, 'REQUEST_ID_REUSED');
  assert.equal((await f.service(event, PRINCIPALS.B)).error.code, 'REQUEST_ID_REUSED');
  assert.equal((await f.service(event, { kind: 'web', uid: 'outsider' })).error.code, 'FORBIDDEN');
  assert.equal(f.writes, 1);
});

test('revision conflicts cannot lose meals; invalid or forbidden commands do not write data', async () => {
  const f = serviceFixture();
  const events = [request('diet-concurrent-one'), request('diet-concurrent-two', 'diet.create', payload({ food: '蔬菜' }))];
  const responses = await Promise.all(events.map((event, index) => f.service(event, PRINCIPALS[index ? 'B' : 'A'])));
  assert.equal(responses.filter(result => result.ok).length, 1);
  assert.equal(responses.find(result => !result.ok).error.code, 'CONFLICT');
  assert.equal(f.writes, 1);
  const saved = f.record;
  const entryId = saved.model.dietEntries[0].id;
  const forbidden = await f.service(request('diet-forbidden-update', 'diet.update', payload({ entryId }), 1), PRINCIPALS.B);
  assert.equal(forbidden.error.code, 'FORBIDDEN');
  const invalid = await f.service(request('diet-invalid-date', 'diet.create', payload({ date: '2026-11-31' }), 1), PRINCIPALS.A);
  assert.equal(invalid.error.code, 'VALIDATION');
  assert.deepEqual(f.record, saved);
  f.setNow(LATER);
  const edit = await f.service(request('diet-valid-update', 'diet.update', payload({ entryId, food: '糙米饭', calories: 165 }), 1), PRINCIPALS.A);
  assert.equal(edit.ok, true);
  assert.equal(edit.data.model.dietEntries[0].updatedAt, LATER);
  const legacy = await f.service(request('diet-legacy-requirement', 'requirement.create', { content: '旧客户端仍可提交需求' }, 2), PRINCIPALS.B);
  assert.equal(legacy.ok, true);
  assert.deepEqual(legacy.data.model.dietEntries, edit.data.model.dietEntries);
  const deleted = await f.service(request('diet-valid-delete', 'diet.delete', { entryId }, 3), PRINCIPALS.A);
  assert.equal(deleted.ok, true);
  assert.equal(f.record.model.dietEntries[0].deletedAt, LATER);
  assert.equal(f.record.model.activity, undefined);
});

const foodPayload = (extra = {}) => ({
  name: '  燕麦  ', unit: '  克  ', baseAmount: 100, servingAmount: 40,
  carbs: 60, protein: 15, fat: 10, note: '  包装营养表  ', ...extra
});
const FOOD_ID = 'food:food.create:request';
const quantityPayload = (extra = {}) => ({ date: '2026-11-09', foodId: FOOD_ID, quantity: 2, note: '  今天食用  ', ...extra });
function foodModel(extra = {}) { return apply(createEmptyModel(), 'food.create', foodPayload(extra)); }
function quantityModel(extra = {}) { return apply(foodModel(), 'diet.create', quantityPayload(extra)); }
function foodValidation(extra) { assert.throws(() => foodModel(extra), { code: 'VALIDATION' }); }
function quantityValidation(extra) { assert.throws(() => quantityModel(extra), { code: 'VALIDATION' }); }

test('shared food library has normalized fields and trusted creation and maintenance identity', () => {
  const original = createEmptyModel();
  const before = clone(original);
  assert.equal(Object.hasOwn(original, 'foods'), false);
  const value = foodPayload({ owner: 'B', updatedBy: 'B', createdAt: '1900-01-01', updatedAt: '1900-01-01', deletedAt: NOW, calories: 1 });
  const valueBefore = clone(value);
  const model = apply(original, 'food.create', value);
  assert.deepEqual(original, before);
  assert.deepEqual(value, valueBefore);
  assert.equal(model.schemaVersion, 2);
  assert.equal(model.revision, 1);
  assert.deepEqual(model.foods, [{
    id: FOOD_ID, name: '燕麦', unit: '克', baseAmount: 100, servingAmount: 40,
    carbs: 60, protein: 15, fat: 10, note: '包装营养表',
    owner: 'A', createdAt: NOW, updatedAt: NOW, updatedBy: 'A'
  }]);
  const updated = apply(model, 'food.update', foodPayload({ foodId: FOOD_ID, name: '即食燕麦', servingAmount: 50, owner: 'B', createdAt: LATER, updatedBy: 'A' }), 'B', 'food-member-b-update', LATER);
  assert.equal(model.foods[0].name, '燕麦');
  assert.equal(updated.foods[0].name, '即食燕麦');
  assert.equal(updated.foods[0].owner, 'A');
  assert.equal(updated.foods[0].createdAt, NOW);
  assert.equal(updated.foods[0].updatedAt, LATER);
  assert.equal(updated.foods[0].updatedBy, 'B');
  assert.throws(() => apply(model, 'food.update', foodPayload({ foodId: FOOD_ID }), 'outsider'), { code: 'FORBIDDEN' });
  assert.throws(() => apply(model, 'food.create', foodPayload()), { code: 'CONFLICT' });
  assert.equal(updated.activity, undefined);
});

test('food nutrition validates finite positive amounts, bounded text and macros to three decimal places', () => {
  for (const key of ['carbs', 'protein', 'fat']) {
    for (const value of [0, -0, 0.001, 1.123, 100000, 0.1 + 0.2]) {
      const result = foodModel({ [key]: value }).foods[0][key];
      assert.equal(result, value === 0 ? 0 : Math.round(value * 1000) / 1000);
      assert.equal(Object.is(result, -0), false);
    }
    for (const value of [-1, NaN, Infinity, -Infinity, 100000.001, 0.0001, 1.2345, '1', null, undefined]) foodValidation({ [key]: value });
  }
  for (const key of ['baseAmount', 'servingAmount']) {
    for (const value of [0.001, 0.25, 1, 100000]) assert.equal(foodModel({ [key]: value }).foods[0][key], value);
    for (const value of [0, -0, -1, NaN, Infinity, -Infinity, 100000.1, '1', null, undefined]) foodValidation({ [key]: value });
  }
  foodValidation({ baseAmount: Number.MIN_VALUE });
  assert.deepEqual(foodNutrition(foodPayload({ carbs: 0, protein: 0, fat: 0 })), { amount: 40, carbs: 0, protein: 0, fat: 0, calories: 0 });
  for (const key of ['name', 'unit']) for (const value of ['', '   ', null, undefined, 'bad\u0000text']) foodValidation({ [key]: value });
  assert.equal(foodModel({ name: '食'.repeat(80), unit: '单'.repeat(12), note: '注'.repeat(500) }).foods[0].note.length, 500);
  foodValidation({ name: '食'.repeat(81) });
  foodValidation({ unit: '单'.repeat(13) });
  foodValidation({ note: '注'.repeat(501) });
  foodValidation({ note: null });
  foodValidation({ note: 'bad\u001ftext' });
  assert.equal(foodModel({ note: undefined }).foods[0].note, '');
});

test('daily quantities store a food relation and server-derived snapshot without meals or client nutrition', () => {
  const original = foodModel();
  const before = clone(original);
  const model = apply(original, 'diet.create', quantityPayload({
    owner: 'B', createdAt: '1900-01-01', updatedAt: '1900-01-01',
    foodSnapshot: foodPayload({ name: '伪造', carbs: 0 }), carbs: 0, calories: 0, meal: 'lunch', food: '伪造'
  }));
  assert.deepEqual(original, before);
  assert.deepEqual(model.dietEntries[0], {
    id: 'diet:diet.create:request', owner: 'A', date: '2026-11-09', foodId: FOOD_ID, quantity: 2,
    foodSnapshot: { name: '燕麦', unit: '克', baseAmount: 100, servingAmount: 40, carbs: 60, protein: 15, fat: 10, note: '包装营养表' },
    note: '今天食用', createdAt: NOW, updatedAt: NOW
  });
  assert.equal(model.activity, undefined);
  assert.throws(() => apply(original, 'diet.create', quantityPayload({ foodId: 'food:missing' })), { code: 'NOT_FOUND' });
  quantityValidation({ foodId: null });
  for (const quantity of [0.001, 0.25, 1, 100000]) assert.equal(quantityModel({ quantity }).dietEntries[0].quantity, quantity);
  for (const quantity of [0, -0, -1, NaN, Infinity, -Infinity, 100000.1, '1', '', null, undefined]) quantityValidation({ quantity });
  quantityValidation({ note: '注'.repeat(501) });
  quantityValidation({ note: null });
  assert.equal(quantityModel({ note: undefined }).dietEntries[0].note, '');
  assert.equal(quantityModel({ note: '  第一行\n第二行  ' }).dietEntries[0].note, '第一行\n第二行');
});

test('4/4/9 nutrition follows serving amounts and food edits recalculate every historical relation without intermediate rounding', () => {
  let model = quantityModel();
  model = apply(model, 'diet.create', quantityPayload({ date: '2026-11-08', quantity: 0.5 }), 'B', 'diet-yesterday');
  assert.deepEqual(foodNutrition(model.foods[0]), { amount: 40, carbs: 24, protein: 6, fat: 4, calories: 156 });
  assert.deepEqual(dietNutrition(model, model.dietEntries[0]), { amount: 80, carbs: 48, protein: 12, fat: 8, calories: 312 });
  assert.equal(dietNutrition(model, model.dietEntries[1]).calories, 78);
  const snapshots = clone(model.dietEntries);
  const updated = apply(model, 'food.update', foodPayload({ foodId: FOOD_ID, carbs: 50, protein: 20, fat: 5, servingAmount: 50 }), 'B', 'food-nutrition-update', LATER);
  assert.deepEqual(updated.dietEntries, snapshots, 'relations retain identity and fallback snapshots');
  assert.equal(dietNutrition(updated, updated.dietEntries[0]).calories, 325);
  assert.equal(dietNutrition(updated, updated.dietEntries[1]).calories, 81.25);
  assert.equal(dietNutrition({ ...updated, foods: [] }, updated.dietEntries[0]).calories, 312, 'missing references use the trusted snapshot');
  assert.equal(foodNutrition(foodPayload({ baseAmount: 3, servingAmount: 1, carbs: 1, protein: 0, fat: 0 }), 3).calories, 4);
});

test('removing shared food retains history and allows existing quantity edits while preventing new or switched references', () => {
  let original = quantityModel();
  original = apply(original, 'food.create', foodPayload({ name: '牛奶' }), 'B', 'second-food');
  original = apply(original, 'diet.create', quantityPayload({ foodId: original.foods[1].id }), 'A', 'second-diet');
  const deleted = apply(original, 'food.delete', { foodId: FOOD_ID }, 'B', 'remove-first-food', LATER);
  assert.equal(deleted.foods[0].deletedAt, LATER);
  assert.equal(deleted.foods[0].updatedBy, 'B');
  assert.equal(deleted.dietEntries.length, 2);
  assert.equal(dietNutrition(deleted, deleted.dietEntries[0]).calories, 312);
  assert.throws(() => apply(deleted, 'diet.create', quantityPayload(), 'A', 'new-removed-food'), { code: 'INVALID_STATE' });
  assert.throws(() => apply(deleted, 'diet.update', quantityPayload({ entryId: deleted.dietEntries[1].id })), { code: 'INVALID_STATE' });
  assert.throws(() => apply(deleted, 'food.update', foodPayload({ foodId: FOOD_ID })), { code: 'INVALID_STATE' });
  const repeated = apply(deleted, 'food.delete', { foodId: FOOD_ID }, 'A', 'repeat-food-delete', '2026-11-10T00:00:00Z');
  assert.deepEqual(repeated.foods, deleted.foods);
  const updated = apply(deleted, 'diet.update', quantityPayload({ entryId: deleted.dietEntries[0].id, quantity: 3 }), 'A', 'adjust-removed-food', LATER);
  assert.equal(dietNutrition(updated, updated.dietEntries[0]).calories, 468);
  const absent = { ...updated, foods: updated.foods.filter(food => food.id !== FOOD_ID) };
  const fallback = apply(absent, 'diet.update', quantityPayload({ entryId: updated.dietEntries[0].id, quantity: 0.25 }), 'A', 'adjust-snapshot-food');
  assert.equal(dietNutrition(fallback, fallback.dietEntries[0]).calories, 39);
});

test('merging equivalent shared foods keeps past and planned nutrition while combining their references', () => {
  let model = foodModel({ name: 'ＱＡ 燕麦' });
  model = apply(model, 'food.create', foodPayload({ name: 'qa  燕麦', baseAmount: 50, servingAmount: 25,
    carbs: 30, protein: 7.5, fat: 5, note: '保留包装资料' }), 'B', 'equivalent-food');
  const target = model.foods[1];
  model = apply(model, 'diet.create', quantityPayload({ date: '2026-11-08', quantity: 1.25 }), 'A', 'past-source');
  model = apply(model, 'diet.create', quantityPayload({ date: '2026-11-10', quantity: 0.5 }), 'B', 'future-source');
  model = apply(model, 'diet.create', quantityPayload({ foodId: target.id, quantity: 2 }), 'B', 'existing-target');
  const before = clone(model);
  const expectedNutrition = model.dietEntries.map(entry => dietNutrition(model, entry));
  const merge = { sourceFoodId: FOOD_ID, targetFoodId: target.id };
  const merged = apply(model, 'food.merge', merge, 'B', 'merge-duplicate', LATER);
  assert.deepEqual(model, before, 'the previous revision is untouched');
  assert.equal(merged.revision, model.revision + 1);
  assert.deepEqual(merged.foods, [{ ...model.foods[0], deletedAt: LATER, updatedAt: LATER,
    updatedBy: 'B', mergedIntoFoodId: target.id }, target]);
  assert.deepEqual(merged.dietEntries.map(entry => [entry.foodId, entry.quantity]), [[target.id, 2], [target.id, 0.8], [target.id, 2]]);
  assert.deepEqual(merged.dietEntries.map(entry => dietNutrition(merged, entry)), expectedNutrition);
  const targetSnapshot = merged.dietEntries[2].foodSnapshot;
  assert.deepEqual(merged.dietEntries.slice(0, 2), before.dietEntries.slice(0, 2).map((entry, index) => ({
    ...entry, foodId: target.id, quantity: [2, 0.8][index], foodSnapshot: targetSnapshot,
  })));
  assert.deepEqual(merged.dietEntries[2], before.dietEntries[2]);
  assert.deepEqual(merged.dietEntries.map(entry => dietNutrition({ foods: [] }, entry)), expectedNutrition);
  assert.equal(merged.activity, undefined);
  const retried = apply(merged, 'food.merge', merge, 'A', 'merge-duplicate-retry', '2026-11-10T00:00:00Z');
  assert.deepEqual(retried.foods, merged.foods);
  assert.deepEqual(retried.dietEntries, merged.dietEntries);
});

test('food merge treats 土司 and 吐司 as the same food name while keeping both diary rows', () => {
  const recipe = { baseAmount: 100, servingAmount: 120, carbs: 48.3, protein: 7.6, fat: 2 };
  let model = foodModel({ ...recipe, name: '便利蜂 红豆奶香土司' });
  model = apply(model, 'food.create', foodPayload({ ...recipe, name: '便利蜂 红豆奶香吐司' }), 'B', 'canonical-toast');
  const [source, target] = model.foods;
  model = apply(model, 'diet.create', quantityPayload({ foodId: source.id, quantity: 1 }), 'A', 'source-toast-entry');
  model = apply(model, 'diet.create', quantityPayload({ foodId: target.id, quantity: 0.5 }), 'B', 'target-toast-entry');
  const merge = { sourceFoodId: source.id, targetFoodId: target.id };
  const merged = apply(model, 'food.merge', merge, 'A', 'merge-toast', LATER);
  assert.deepEqual(merged.foods.filter(food => !food.deletedAt), [target]);
  assert.deepEqual(merged.dietEntries.map(entry => [entry.id, entry.foodId, entry.quantity]),
    model.dietEntries.map(entry => [entry.id, target.id, entry.quantity]));
  assert.deepEqual(merged.dietEntries.map(entry => dietNutrition(merged, entry)), model.dietEntries.map(entry => dietNutrition(model, entry)));

  const differentUnits = clone(model);
  differentUnits.foods[0].unit = '土司';
  differentUnits.foods[1].unit = '吐司';
  assert.throws(() => apply(differentUnits, 'food.merge', merge), { code: 'VALIDATION', message: /单位/ });
});

test('food merge rejects incompatible recipes, invalid destinations and unsafe conversion atomically', () => {
  const model = quantityModel({ quantity: 100000 });
  for (const fields of [{ name: '同类谷物' }, { unit: '毫升' }, { protein: 16 }, { servingAmount: 0.5 }]) {
    const candidate = apply(model, 'food.create', foodPayload(fields), 'B', 'merge-candidate');
    const before = clone(candidate);
    assert.throws(() => apply(candidate, 'food.merge', { sourceFoodId: FOOD_ID, targetFoodId: candidate.foods[1].id }),
      { code: 'VALIDATION' });
    assert.deepEqual(candidate, before);
  }
  assert.throws(() => apply(model, 'food.merge', { sourceFoodId: FOOD_ID, targetFoodId: FOOD_ID }), { code: 'VALIDATION' });
  assert.throws(() => apply(model, 'food.merge', { sourceFoodId: FOOD_ID, targetFoodId: 'food:absent' }), { code: 'NOT_FOUND' });
  const candidate = apply(model, 'food.create', foodPayload(), 'B', 'merge-candidate');
  const targetFoodId = candidate.foods[1].id;
  const merge = { sourceFoodId: FOOD_ID, targetFoodId };
  const removedTarget = apply(candidate, 'food.delete', { foodId: targetFoodId }, 'B');
  assert.throws(() => apply(removedTarget, 'food.merge', merge), { code: 'INVALID_STATE' });
  const removedSource = apply(candidate, 'food.delete', { foodId: FOOD_ID }, 'A');
  assert.throws(() => apply(removedSource, 'food.merge', merge), { code: 'INVALID_STATE' });
  assert.throws(() => apply(candidate, 'food.merge', merge, 'outsider'), { code: 'FORBIDDEN' });
});

test('daily food quantities preserve owner-only maintenance and real-date validation while permitting future dates', () => {
  const original = quantityModel();
  const entryId = original.dietEntries[0].id;
  const updated = apply(original, 'diet.update', quantityPayload({ entryId, quantity: 0.25, owner: 'B', createdAt: LATER }), 'A', 'quantity-edit', LATER);
  assert.equal(updated.dietEntries[0].quantity, 0.25);
  assert.equal(updated.dietEntries[0].owner, 'A');
  assert.equal(updated.dietEntries[0].createdAt, NOW);
  assert.equal(updated.dietEntries[0].updatedAt, LATER);
  assert.equal(original.dietEntries[0].quantity, 2);
  assert.throws(() => apply(original, 'diet.update', quantityPayload({ entryId }), 'B'), { code: 'FORBIDDEN' });
  assert.throws(() => apply(original, 'diet.delete', { entryId }, 'B'), { code: 'FORBIDDEN' });
  const deleted = apply(updated, 'diet.delete', { entryId }, 'A', 'quantity-delete', LATER);
  assert.equal(deleted.dietEntries.length, 1);
  assert.equal(deleted.dietEntries[0].deletedAt, LATER);
  assert.throws(() => apply(deleted, 'diet.update', quantityPayload({ entryId })), { code: 'INVALID_STATE' });
  assert.doesNotThrow(() => apply(foodModel(), 'diet.create', quantityPayload(), 'A', 'quantity-midnight', '2026-11-08T16:00:00Z'));
  assert.doesNotThrow(() => apply(foodModel(), 'diet.create', quantityPayload(), 'A', 'quantity-before-midnight', '2026-11-08T15:59:59Z'));
  for (const day of ['2026-02-29', '2026-11-31', '2026-1-01', '1899-12-31', '2200-01-01', null]) quantityValidation({ date: day });
  for (const day of ['1900-01-01', '2026-11-10', '2027-06-30', '2199-12-31']) assert.equal(quantityModel({ date: day }).dietEntries[0].date, day);
  assert.throws(() => apply(original, 'diet.update', quantityPayload({ entryId, date: '2026-11-31' })), { code: 'VALIDATION' });
});

test('legacy meals can migrate to food relations, and older clients preserve both optional collections', () => {
  const legacy = created();
  assert.equal(dietNutrition(legacy, legacy.dietEntries[0]).calories, 174.1);
  assert.equal(dietNutrition(legacy, legacy.dietEntries[0]).carbs, null, 'legacy calories do not invent known macros');
  const withFoods = apply(legacy, 'food.create', foodPayload());
  const preserved = apply(withFoods, 'requirement.create', { content: '旧客户端保留食材库' });
  assert.deepEqual(preserved.foods, withFoods.foods);
  assert.deepEqual(preserved.dietEntries, withFoods.dietEntries);
  assert.deepEqual(migrateLegacy({ modelContent: preserved }), preserved);
  const modern = apply(preserved, 'diet.update', quantityPayload({ entryId: preserved.dietEntries[0].id }));
  assert.equal(modern.dietEntries[0].foodId, FOOD_ID);
  for (const key of ['meal', 'food', 'unit', 'calories']) assert.equal(Object.hasOwn(modern.dietEntries[0], key), false);
  assert.throws(() => apply(modern, 'diet.update', payload({ entryId: modern.dietEntries[0].id })), { code: 'VALIDATION' });
});

test('stored food collections and snapshots validate IDs, nutrition and server audit fields', () => {
  const original = quantityModel();
  const invalid = model => assert.throws(() => apply(model, 'requirement.create', { content: '不能略过损坏数据' }), { code: 'VALIDATION' });
  for (const foods of [null, {}, [original.foods[0], original.foods[0]]]) invalid({ ...original, foods });
  for (const patch of [{ owner: 'C' }, { updatedBy: undefined }, { updatedAt: '' }, { deletedAt: 'invalid' }, { carbs: NaN }, { baseAmount: 0 }]) {
    invalid({ ...original, foods: [{ ...original.foods[0], ...patch }] });
  }
  for (const patch of [{ owner: 'C' }, { updatedAt: undefined }, { createdAt: '' }, { deletedAt: 'invalid' }, { foodSnapshot: undefined }, { foodSnapshot: { ...original.dietEntries[0].foodSnapshot, fat: NaN } }, { date: '2026-02-29' }]) {
    invalid({ ...original, dietEntries: [{ ...original.dietEntries[0], ...patch }] });
  }
});

test('food relations use transactional revisions, trusted actor and snapshots, idempotent retries and no notifications', async () => {
  const f = serviceFixture();
  const createFood = request('food-trusted-create', 'food.create', foodPayload({ owner: 'B', updatedBy: 'B', createdAt: '1900-01-01' }));
  createFood.actor = 'B';
  const firstFood = await f.service(createFood, PRINCIPALS.A);
  assert.equal(firstFood.ok, true, JSON.stringify(firstFood));
  assert.equal(firstFood.data.model.foods[0].owner, 'A');
  assert.equal(firstFood.data.model.foods[0].updatedBy, 'A');
  assert.equal(firstFood.data.model.foods[0].createdAt, NOW);
  assert.deepEqual(await f.service(clone(createFood), PRINCIPALS.A), firstFood);
  const linkedFoodId = firstFood.data.model.foods[0].id;
  const createDiet = request('quantity-trusted-create', 'diet.create', quantityPayload({ foodId: linkedFoodId, owner: 'B', foodSnapshot: { name: '伪造', carbs: 0 } }), 1);
  const firstDiet = await f.service(createDiet, PRINCIPALS.A);
  assert.equal(firstDiet.ok, true, JSON.stringify(firstDiet));
  assert.equal(firstDiet.data.model.dietEntries[0].foodSnapshot.name, '燕麦');
  assert.equal(firstDiet.data.model.dietEntries[0].owner, 'A');
  f.setNow(LATER);
  assert.deepEqual(await f.service(clone(createDiet), PRINCIPALS.A), firstDiet);
  assert.equal(f.writes, 2);
  assert.equal(f.record.requests.length, 2);
  const partner = await f.service({ action: 'bootstrap' }, PRINCIPALS.B);
  assert.deepEqual(partner.data.model.dietEntries, firstDiet.data.model.dietEntries);
  const altered = clone(createDiet); altered.command.payload.quantity = 3;
  assert.equal((await f.service(altered, PRINCIPALS.A)).error.code, 'REQUEST_ID_REUSED');
  assert.equal((await f.service(createDiet, PRINCIPALS.B)).error.code, 'REQUEST_ID_REUSED');
  const updated = await f.service(request('food-partner-update', 'food.update', foodPayload({ foodId: linkedFoodId, servingAmount: 50 }), 2), PRINCIPALS.B);
  assert.equal(updated.ok, true);
  assert.equal(updated.data.model.foods[0].updatedBy, 'B');
  assert.equal(updated.data.model.foods[0].updatedAt, LATER);
  assert.equal(dietNutrition(updated.data.model, updated.data.model.dietEntries[0]).calories, 390);
  const saved = f.record;
  const forbidden = await f.service(request('quantity-forbidden', 'diet.update', quantityPayload({ entryId: saved.model.dietEntries[0].id, foodId: linkedFoodId }), 3), PRINCIPALS.B);
  assert.equal(forbidden.error.code, 'FORBIDDEN');
  const missing = await f.service(request('quantity-missing-food', 'diet.create', quantityPayload({ foodId: 'food:missing' }), 3), PRINCIPALS.A);
  assert.equal(missing.error.code, 'NOT_FOUND');
  assert.deepEqual(f.record, saved);
  const legacy = await f.service(request('quantity-legacy-client', 'requirement.create', { content: '旧客户端保留食材与食量' }, 3), PRINCIPALS.B);
  assert.equal(legacy.ok, true);
  assert.deepEqual(legacy.data.model.foods, updated.data.model.foods);
  assert.deepEqual(legacy.data.model.dietEntries, updated.data.model.dietEntries);
  assert.equal(legacy.data.model.activity, undefined);
});

const goalPayload = (extra = {}) => ({ name: '  训练日  ', calories: 2300, carbs: 250, protein: 140, fat: 70, ...extra });
const GOAL_ID = 'goal:diet.goal.create:request';
function goalModel(extra = {}) { return apply(createEmptyModel(), 'diet.goal.create', goalPayload(extra)); }

test('personal goal presets accept independently chosen calorie and macro targets with trusted ownership', () => {
  const original = createEmptyModel();
  const before = clone(original);
  assert.equal(Object.hasOwn(original, 'dietGoals'), false);
  assert.equal(Object.hasOwn(original, 'dietDayGoals'), false);
  const model = apply(original, 'diet.goal.create', goalPayload({ owner: 'B', createdAt: '1900-01-01', updatedAt: '1900-01-01', deletedAt: NOW }));
  assert.deepEqual(original, before);
  assert.deepEqual(model.dietGoals, [{ id: GOAL_ID, owner: 'A', name: '训练日', calories: 2300, carbs: 250, protein: 140, fat: 70, createdAt: NOW, updatedAt: NOW }]);
  const updated = apply(model, 'diet.goal.update', goalPayload({ goalId: GOAL_ID, name: '休息日', calories: 1900.25, carbs: 180.125, owner: 'B', createdAt: LATER }), 'A', 'goal-preset-edit', LATER);
  assert.equal(updated.dietGoals[0].owner, 'A');
  assert.equal(updated.dietGoals[0].createdAt, NOW);
  assert.equal(updated.dietGoals[0].updatedAt, LATER);
  assert.equal(updated.dietGoals[0].calories, 1900.25, 'calorie targets are user-defined, not forced to match the macro formula');
  assert.equal(model.dietGoals[0].name, '训练日');
  assert.equal(updated.activity, undefined);
  assert.throws(() => apply(model, 'diet.goal.update', goalPayload({ goalId: GOAL_ID }), 'B'), { code: 'FORBIDDEN' });
  assert.throws(() => apply(model, 'diet.goal.delete', { goalId: GOAL_ID }, 'B'), { code: 'FORBIDDEN' });
  assert.throws(() => apply(model, 'diet.goal.create', goalPayload()), { code: 'CONFLICT' });
});

test('goal preset values have bounded positive calories, zero-capable macros and validated names', () => {
  const invalid = extra => assert.throws(() => goalModel(extra), { code: 'VALIDATION' });
  for (const calories of [0, -1, NaN, Infinity, -Infinity, 100000.1, '2000', null, undefined]) invalid({ calories });
  for (const calories of [0.1, 1900.12345, 100000]) assert.equal(goalModel({ calories }).dietGoals[0].calories, calories);
  for (const key of ['carbs', 'protein', 'fat']) {
    for (const value of [0, 0.001, 140.125, 100000]) assert.equal(goalModel({ [key]: value }).dietGoals[0][key], value);
    for (const value of [-1, NaN, Infinity, 100000.1, 0.0001, '1', null, undefined]) invalid({ [key]: value });
  }
  for (const name of ['', '  ', null, undefined, 'a\u0000b', '名'.repeat(81)]) invalid({ name });
  assert.equal(goalModel({ name: '名'.repeat(80) }).dietGoals[0].name.length, 80);
});

test('daily goal selection is an owner-specific upsert with a trusted snapshot and deliberate reselection', () => {
  let model = goalModel();
  model = apply(model, 'diet.goal.create', goalPayload({ name: '另一套', calories: 1800 }), 'A', 'goal-second-preset');
  const secondGoalId = model.dietGoals[1].id;
  model = apply(model, 'diet.goal.create', goalPayload({ name: '对方预设', calories: 2100 }), 'B', 'goal-partner-preset');
  const partnerGoalId = model.dietGoals[2].id;
  const before = clone(model);
  model = apply(model, 'diet.goal.select', { date: '2026-11-09', goalId: GOAL_ID, owner: 'B', goalSnapshot: goalPayload({ calories: 1 }) });
  assert.deepEqual(before.dietDayGoals, undefined);
  assert.deepEqual(model.dietDayGoals, [{
    id: 'daygoal:A:2026-11-09', owner: 'A', date: '2026-11-09', goalId: GOAL_ID,
    goalSnapshot: { name: '训练日', calories: 2300, carbs: 250, protein: 140, fat: 70 }, updatedAt: NOW
  }]);
  model = apply(model, 'diet.goal.select', { date: '2026-11-09', goalId: partnerGoalId }, 'B', 'goal-partner-select');
  model = apply(model, 'diet.goal.select', { date: '2026-11-08', goalId: GOAL_ID }, 'A', 'goal-yesterday-select');
  model = apply(model, 'diet.goal.select', { date: '2026-11-09', goalId: secondGoalId }, 'A', 'goal-switch-preset', LATER);
  assert.equal(model.dietDayGoals.length, 3);
  assert.equal(model.dietDayGoals.find(item => item.id === 'daygoal:A:2026-11-09').goalId, secondGoalId);
  assert.equal(model.dietDayGoals.find(item => item.owner === 'B').goalId, partnerGoalId);
  assert.throws(() => apply(model, 'diet.goal.select', { date: '2026-11-09', goalId: GOAL_ID }, 'B'), { code: 'FORBIDDEN' });
  const snapshots = clone(model.dietDayGoals);
  model = apply(model, 'diet.goal.update', goalPayload({ goalId: GOAL_ID, calories: 2400, carbs: 270 }), 'A', 'goal-edit-after-selection', LATER);
  assert.deepEqual(model.dietDayGoals, snapshots, 'editing a preset does not rewrite any existing day');
  model = apply(model, 'diet.goal.select', { date: '2026-11-09', goalId: GOAL_ID }, 'A', 'goal-apply-updated-preset', LATER);
  assert.equal(model.dietDayGoals.find(item => item.id === 'daygoal:A:2026-11-09').goalSnapshot.calories, 2400);
  assert.equal(model.dietDayGoals.find(item => item.id === 'daygoal:A:2026-11-08').goalSnapshot.calories, 2300);
  const selected = clone(model.dietDayGoals);
  model = apply(model, 'diet.goal.delete', { goalId: GOAL_ID }, 'A', 'goal-delete-selected-preset', LATER);
  assert.deepEqual(model.dietDayGoals, selected, 'deleting a preset preserves all selected target snapshots');
  assert.throws(() => apply(model, 'diet.goal.select', { date: '2026-11-09', goalId: GOAL_ID }), { code: 'INVALID_STATE' });
  assert.throws(() => apply(model, 'diet.goal.update', goalPayload({ goalId: GOAL_ID })), { code: 'INVALID_STATE' });
  const repeated = apply(model, 'diet.goal.delete', { goalId: GOAL_ID }, 'A', 'goal-repeat-delete', '2026-11-10T00:00:00Z');
  assert.deepEqual(repeated.dietGoals, model.dietGoals);
  const cleared = apply(model, 'diet.goal.select', { date: '2026-11-09', goalId: null }, 'A', 'goal-clear-selected');
  assert.equal(cleared.dietDayGoals.length, 2);
  assert.equal(cleared.dietDayGoals.some(item => item.id === 'daygoal:A:2026-11-09'), false);
  assert.equal(cleared.dietDayGoals.some(item => item.id === 'daygoal:B:2026-11-09'), true);
  const clearedAgain = apply(cleared, 'diet.goal.select', { date: '2026-11-09', goalId: null }, 'A', 'goal-clear-again');
  assert.deepEqual(clearedAgain.dietDayGoals, cleared.dietDayGoals);
  assert.equal(clearedAgain.activity, undefined);
});

test('daily goal selection and clearing allow future dates but reject invalid dates and preset references', () => {
  const original = goalModel();
  const select = { date: '2026-11-09', goalId: GOAL_ID };
  assert.doesNotThrow(() => apply(original, 'diet.goal.select', select, 'A', 'goal-midnight', '2026-11-08T16:00:00Z'));
  assert.doesNotThrow(() => apply(original, 'diet.goal.select', select, 'A', 'goal-before-midnight', '2026-11-08T15:59:59Z'));
  for (const date of ['1900-01-01', '2026-11-10', '2027-06-30', '2199-12-31']) {
    const selected = apply(original, 'diet.goal.select', { date, goalId: GOAL_ID });
    assert.equal(selected.dietDayGoals[0].date, date);
    assert.deepEqual(apply(selected, 'diet.goal.select', { date, goalId: null }).dietDayGoals, []);
  }
  for (const date of ['2026-02-29', '2026-11-31', '2026-1-01', '1899-12-31', '2200-01-01', null]) {
    for (const goalId of [GOAL_ID, null]) assert.throws(() => apply(original, 'diet.goal.select', { date, goalId }), { code: 'VALIDATION' });
  }
  assert.throws(() => apply(original, 'diet.goal.select', { date: '2026-11-09', goalId: 'goal:missing' }), { code: 'NOT_FOUND' });
  assert.throws(() => apply(original, 'diet.goal.select', { date: '2026-11-09' }), { code: 'VALIDATION' });
  const empty = apply(createEmptyModel(), 'diet.goal.select', { date: '2026-11-09', goalId: null });
  assert.equal(empty.dietDayGoals, undefined);
});

test('optional goal data survives old-client commands and import while invalid or duplicate selections fail', () => {
  const selected = apply(goalModel(), 'diet.goal.select', { date: '2026-11-09', goalId: GOAL_ID });
  const model = apply(selected, 'requirement.create', { content: '旧客户端保留每日目标' });
  assert.deepEqual(model.dietGoals, selected.dietGoals);
  assert.deepEqual(model.dietDayGoals, selected.dietDayGoals);
  assert.deepEqual(migrateLegacy(model), model);
  const invalid = patch => assert.throws(() => apply({ ...model, ...patch }, 'requirement.create', { content: '不能略过损坏的目标' }), { code: 'VALIDATION' });
  for (const dietGoals of [null, {}, [model.dietGoals[0], model.dietGoals[0]]]) invalid({ dietGoals });
  for (const patch of [{ owner: 'C' }, { updatedAt: '' }, { createdAt: '' }, { calories: 0 }, { fat: NaN }, { deletedAt: 'bad' }]) {
    invalid({ dietGoals: [{ ...model.dietGoals[0], ...patch }] });
  }
  for (const dietDayGoals of [null, {}, [model.dietDayGoals[0], model.dietDayGoals[0]]]) invalid({ dietDayGoals });
  for (const patch of [{ id: 'wrong-day-id' }, { owner: 'B', id: 'daygoal:B:2026-11-09' }, { updatedAt: '' }, { date: '2026-02-29' }, { goalSnapshot: null }, { goalSnapshot: { ...model.dietDayGoals[0].goalSnapshot, calories: 0 } }]) {
    invalid({ dietDayGoals: [{ ...model.dietDayGoals[0], ...patch }] });
  }
});

test('goal selection snapshots commit once under service revisions and respect member permissions without notifications', async () => {
  const f = serviceFixture();
  const created = await f.service(request('goal-service-create', 'diet.goal.create', goalPayload({ owner: 'B' })), PRINCIPALS.A);
  assert.equal(created.ok, true);
  const goalId = created.data.model.dietGoals[0].id;
  const selectRequest = request('goal-service-select', 'diet.goal.select', { date: '2026-11-09', goalId, owner: 'B', goalSnapshot: { calories: 1 } }, 1);
  const selected = await f.service(selectRequest, PRINCIPALS.A);
  assert.equal(selected.ok, true);
  assert.equal(selected.data.model.dietDayGoals[0].goalSnapshot.calories, 2300);
  assert.equal(selected.data.model.dietDayGoals[0].owner, 'A');
  assert.equal(selected.data.model.dietDayGoals[0].updatedAt, NOW);
  f.setNow(LATER);
  assert.deepEqual(await f.service(clone(selectRequest), PRINCIPALS.A), selected);
  assert.equal(f.writes, 2);
  const saved = f.record;
  assert.equal((await f.service(request('goal-service-forbidden', 'diet.goal.select', { date: '2026-11-09', goalId }, 2), PRINCIPALS.B)).error.code, 'FORBIDDEN');
  assert.deepEqual(f.record, saved);
  const updated = await f.service(request('goal-service-update', 'diet.goal.update', goalPayload({ goalId, calories: 2400 }), 2), PRINCIPALS.A);
  assert.equal(updated.ok, true);
  assert.equal(updated.data.model.dietDayGoals[0].goalSnapshot.calories, 2300);
  const partner = await f.service({ action: 'bootstrap' }, PRINCIPALS.B);
  assert.deepEqual(partner.data.model.dietDayGoals, selected.data.model.dietDayGoals);
  const deleted = await f.service(request('goal-service-delete', 'diet.goal.delete', { goalId }, 3), PRINCIPALS.A);
  assert.equal(deleted.ok, true);
  assert.deepEqual(deleted.data.model.dietDayGoals, selected.data.model.dietDayGoals);
  const cleared = await f.service(request('goal-service-clear', 'diet.goal.select', { date: '2026-11-09', goalId: null }, 4), PRINCIPALS.A);
  assert.equal(cleared.ok, true);
  assert.deepEqual(cleared.data.model.dietDayGoals, []);
  assert.equal(cleared.data.model.activity, undefined);
});

test('future food records can be created and rescheduled without changing today or bypassing ownership', () => {
  const today = quantityModel();
  const todayEntry = clone(today.dietEntries[0]);
  const tomorrow = apply(today, 'diet.create', quantityPayload({ date: '2026-11-10', quantity: 1.5, owner: 'B' }), 'A', 'diet-tomorrow-plan');
  const futureEntry = tomorrow.dietEntries[1];
  assert.equal(futureEntry.date, '2026-11-10');
  assert.equal(futureEntry.owner, 'A');
  assert.equal(futureEntry.createdAt, NOW, 'planned date does not replace trusted creation time');
  assert.deepEqual(tomorrow.dietEntries[0], todayEntry);
  const changed = apply(tomorrow, 'diet.update', quantityPayload({ entryId: futureEntry.id, date: '2032-02-29', quantity: 3 }), 'A', 'diet-future-reschedule', LATER);
  assert.equal(changed.dietEntries[1].date, '2032-02-29');
  assert.equal(changed.dietEntries[1].quantity, 3);
  assert.equal(changed.dietEntries[1].updatedAt, LATER);
  assert.deepEqual(changed.dietEntries[1].foodSnapshot, futureEntry.foodSnapshot);
  assert.deepEqual(changed.dietEntries[0], todayEntry);
  assert.throws(() => apply(changed, 'diet.update', quantityPayload({ entryId: futureEntry.id, date: '2033-01-01' }), 'B'), { code: 'FORBIDDEN' });
  assert.throws(() => apply(changed, 'diet.delete', { entryId: futureEntry.id }, 'B'), { code: 'FORBIDDEN' });
  const removed = apply(changed, 'diet.delete', { entryId: futureEntry.id }, 'A', 'diet-remove-future-plan', LATER);
  assert.equal(removed.dietEntries[1].deletedAt, LATER);
  assert.deepEqual(removed.dietEntries[0], todayEntry);
});

test('future goal selection, reselection and clearing remain isolated by person and date with stable snapshots', () => {
  let model = goalModel();
  model = apply(model, 'diet.goal.create', goalPayload({ name: '对方目标' }), 'B', 'goal-future-partner');
  const partnerGoalId = model.dietGoals[1].id;
  model = apply(model, 'diet.goal.select', { date: '2026-11-09', goalId: GOAL_ID }, 'A', 'goal-today-plan');
  const todayGoal = clone(model.dietDayGoals[0]);
  model = apply(model, 'diet.goal.select', { date: '2026-11-10', goalId: GOAL_ID, owner: 'B', goalSnapshot: { calories: 1 } }, 'A', 'goal-tomorrow-plan');
  model = apply(model, 'diet.goal.select', { date: '2026-11-10', goalId: partnerGoalId }, 'B', 'goal-tomorrow-partner');
  const tomorrowGoal = clone(model.dietDayGoals.find(item => item.owner === 'A' && item.date === '2026-11-10'));
  const partnerGoal = clone(model.dietDayGoals.find(item => item.owner === 'B'));
  assert.equal(tomorrowGoal.goalSnapshot.calories, 2300);
  assert.equal(tomorrowGoal.updatedAt, NOW);
  const updated = apply(model, 'diet.goal.update', goalPayload({ goalId: GOAL_ID, calories: 2400 }), 'A', 'goal-update-future-preset', LATER);
  assert.deepEqual(updated.dietDayGoals, model.dietDayGoals, 'future choices retain their originally selected target snapshot');
  const reselected = apply(updated, 'diet.goal.select', { date: '2026-11-10', goalId: GOAL_ID }, 'A', 'goal-reselect-tomorrow', LATER);
  assert.equal(reselected.dietDayGoals.find(item => item.id === tomorrowGoal.id).goalSnapshot.calories, 2400);
  assert.deepEqual(reselected.dietDayGoals.find(item => item.id === todayGoal.id), todayGoal);
  assert.deepEqual(reselected.dietDayGoals.find(item => item.id === partnerGoal.id), partnerGoal);
  assert.throws(() => apply(reselected, 'diet.goal.select', { date: '2030-01-01', goalId: GOAL_ID }, 'B'), { code: 'FORBIDDEN' });
  const cleared = apply(reselected, 'diet.goal.select', { date: '2026-11-10', goalId: null, owner: 'B' }, 'A', 'goal-clear-tomorrow');
  assert.equal(cleared.dietDayGoals.some(item => item.id === tomorrowGoal.id), false);
  assert.deepEqual(cleared.dietDayGoals.find(item => item.id === todayGoal.id), todayGoal);
  assert.deepEqual(cleared.dietDayGoals.find(item => item.id === partnerGoal.id), partnerGoal);
  assert.deepEqual(apply(cleared, 'diet.goal.select', { date: '2026-11-10', goalId: null }, 'A', 'goal-clear-tomorrow-again').dietDayGoals, cleared.dietDayGoals);
});

test('future records and goals persist through service reads and idempotent create, edit, select and clear retries', async () => {
  const f = serviceFixture();
  const call = (id, type, value, actor = 'A') => f.service(request(id, type, value, f.record.model.revision), PRINCIPALS[actor]);
  const food = await call('future-service-food', 'food.create', foodPayload());
  assert.equal(food.ok, true);
  const foodId = food.data.model.foods[0].id;
  const preset = await call('future-service-goal', 'diet.goal.create', goalPayload());
  assert.equal(preset.ok, true);
  const goalId = preset.data.model.dietGoals[0].id;
  const today = await call('future-service-today-record', 'diet.create', quantityPayload({ foodId }));
  assert.equal(today.ok, true);
  const todayEntry = clone(today.data.model.dietEntries[0]);
  const createRequest = request('future-service-create-record', 'diet.create', quantityPayload({ foodId, date: '2026-11-10', owner: 'B', foodSnapshot: { name: '伪造' } }), f.record.model.revision);
  const created = await f.service(createRequest, PRINCIPALS.A);
  assert.equal(created.ok, true);
  assert.equal(created.data.model.dietEntries[1].foodSnapshot.name, '燕麦');
  assert.equal(created.data.model.dietEntries[1].owner, 'A');
  const writesAfterCreate = f.writes;
  assert.deepEqual(await f.service(clone(createRequest), PRINCIPALS.A), created);
  assert.equal(f.writes, writesAfterCreate);
  const entryId = created.data.model.dietEntries[1].id;
  f.setNow(LATER);
  const editRequest = request('future-service-edit-record', 'diet.update', quantityPayload({ entryId, foodId, date: '2032-02-29', quantity: 3 }), f.record.model.revision);
  const edited = await f.service(editRequest, PRINCIPALS.A);
  assert.equal(edited.ok, true);
  const writesAfterEdit = f.writes;
  assert.deepEqual(await f.service(clone(editRequest), PRINCIPALS.A), edited);
  assert.equal(f.writes, writesAfterEdit);
  assert.deepEqual(edited.data.model.dietEntries[0], todayEntry);
  const saved = f.record;
  assert.equal((await call('future-service-forbidden-record', 'diet.update', quantityPayload({ entryId, foodId, date: '2033-01-01' }), 'B')).error.code, 'FORBIDDEN');
  assert.equal((await call('future-service-invalid-date', 'diet.create', quantityPayload({ foodId, date: '2033-02-29' }))).error.code, 'VALIDATION');
  assert.deepEqual(f.record, saved);
  assert.equal((await call('future-service-today-goal', 'diet.goal.select', { date: '2026-11-09', goalId })).ok, true);
  const selectRequest = request('future-service-select-goal', 'diet.goal.select', { date: '2032-02-29', goalId }, f.record.model.revision);
  const selected = await f.service(selectRequest, PRINCIPALS.A);
  assert.equal(selected.ok, true);
  const writesAfterSelect = f.writes;
  assert.deepEqual(await f.service(clone(selectRequest), PRINCIPALS.A), selected);
  assert.equal(f.writes, writesAfterSelect);
  assert.equal((await call('future-service-update-preset', 'diet.goal.update', goalPayload({ goalId, calories: 2400 }))).ok, true);
  const reselected = await call('future-service-reselect-goal', 'diet.goal.select', { date: '2032-02-29', goalId });
  assert.equal(reselected.ok, true);
  assert.equal(reselected.data.model.dietDayGoals.find(item => item.date === '2032-02-29').goalSnapshot.calories, 2400);
  assert.equal(reselected.data.model.dietDayGoals.find(item => item.date === '2026-11-09').goalSnapshot.calories, 2300);
  const partner = await f.service({ action: 'bootstrap' }, PRINCIPALS.B);
  assert.deepEqual(partner.data.model.dietEntries, reselected.data.model.dietEntries);
  assert.deepEqual(partner.data.model.dietDayGoals, reselected.data.model.dietDayGoals);
  const clearRequest = request('future-service-clear-goal', 'diet.goal.select', { date: '2032-02-29', goalId: null }, f.record.model.revision);
  const cleared = await f.service(clearRequest, PRINCIPALS.A);
  assert.equal(cleared.ok, true);
  const writesAfterClear = f.writes;
  assert.deepEqual(await f.service(clone(clearRequest), PRINCIPALS.A), cleared);
  assert.equal(f.writes, writesAfterClear);
  const reread = await f.service({ action: 'bootstrap' }, PRINCIPALS.A);
  assert.deepEqual(reread.data.model.dietEntries[0], todayEntry);
  assert.equal(reread.data.model.dietEntries[1].date, '2032-02-29');
  assert.deepEqual(reread.data.model.dietDayGoals.map(item => item.date), ['2026-11-09']);
  assert.equal(reread.data.model.activity, undefined);
});
