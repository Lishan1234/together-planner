'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { webUI, seed } = require('./helpers/web-ui.cjs');

const PAGE = '[data-page="materials"]';
const ADD = '[data-action="material-wish-add"]';
const FORM = '#tw-material-wish-form';
const PATH = 'https://planner.example.test/together/?page=materials';
const card = id => `[data-material-wish="${id}"]`;
const tab = status => `[data-action="material-wish-view"][data-status="${status}"]`;
const edit = id => `[data-action="material-wish-edit"][data-id="${id}"]`;
const setStatus = (id, status) => `[data-action="material-wish-status"][data-id="${id}"][data-status="${status}"]`;

function field(ui, name) {
  const input = ui.element(FORM).elements.namedItem(name);
  assert.ok(input, `missing material wish field ${name}`);
  return input;
}

function fill(ui, values) {
  for (const [name, value] of Object.entries(values)) {
    const input = field(ui, name);
    input.value = String(value);
    input.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
    input.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  }
}

const save = ui => ui.click(`${FORM} button[type="submit"]`);

test('material wishes can be created, edited, purchased, dismissed and restored from the filtered views', async t => {
  const ui = await webUI(t);
  await ui.click(PAGE);
  assert.equal(ui.element('#tw-title').textContent, '物料心愿单');
  const product = 'https://shop.example.test/items/lamp?size=compact&color=green';
  const title = '折叠灯 <em>备用</em>';
  await ui.click(tab('dismissed'));
  await ui.click(ADD);
  fill(ui, { title, price: '129.95', url: product, note: '留意收纳尺寸' });
  await save(ui);

  const [created] = ui.model().materialWishes;
  const { id } = created;
  assert.equal(created.status, 'waiting');
  assert.equal(created.price, 129.95);
  assert.equal(created.owner, 'A');
  assert.equal(ui.element(tab('waiting')).getAttribute('aria-pressed'), 'true');
  const row = ui.element(card(id));
  assert.ok(row.textContent.includes(title));
  assert.match(row.textContent, /[¥￥]\s*129\.95/);
  assert.equal(row.querySelector('time').dateTime, '2026-11-05');
  assert.equal(row.querySelector('em'), null);
  const link = row.querySelector('[data-material-wish-link]');
  assert.equal(link.href, product);
  assert.equal(link.target, '_blank');
  assert.ok(link.relList.contains('noopener'));
  assert.ok(link.relList.contains('noreferrer'));

  await ui.click(edit(id));
  assert.equal(field(ui, 'title').value, title);
  assert.equal(field(ui, 'url').value, product);
  fill(ui, { title: '折叠营灯', price: '125.5', note: '选暖色款' });
  await save(ui);
  assert.match(ui.element(card(id)).textContent, /折叠营灯.*选暖色款/s);
  assert.equal(ui.model().materialWishes[0].price, 125.5);

  await ui.click(setStatus(id, 'purchased'));
  assert.equal(ui.query(card(id)), null, 'buying keeps the waiting filter selected');
  await ui.click(tab('purchased'));
  assert.match(ui.element(card(id)).textContent, /折叠营灯/);
  await ui.click(setStatus(id, 'waiting'));
  assert.equal(ui.query(card(id)), null, 'restoring keeps the purchased filter selected');

  await ui.click(tab('waiting'));
  await ui.click(setStatus(id, 'dismissed'));
  assert.equal(ui.query(card(id)), null);
  await ui.click(tab('dismissed'));
  assert.match(ui.element(card(id)).textContent, /折叠营灯/);
  await ui.click(setStatus(id, 'waiting'));
  await ui.click(tab('waiting'));
  assert.match(ui.element(card(id)).textContent, /折叠营灯/);
  assert.equal(ui.model().materialWishes.length, 1);
  assert.equal(ui.model().materialWishes[0].status, 'waiting');
  assert.deepEqual(ui.commands().map(command => command.type), [
    'materialWish.create', 'materialWish.update', 'materialWish.setStatus',
    'materialWish.setStatus', 'materialWish.setStatus', 'materialWish.setStatus',
  ]);
});

test('the direct materials route supports legacy empty data and never renders the other account’s wishes', async t => {
  const source = seed();
  const oldModel = source.model;
  delete oldModel.materialWishes;
  const empty = await webUI(t, { model: oldModel, url: PATH });
  assert.equal(empty.element(PAGE).getAttribute('aria-pressed'), 'true');
  assert.match(empty.element('#tw-content').textContent, /暂时没有待考虑的心愿/);

  source.run('B', 'materialWish.create', { title: '对方私人的布料', note: '对方的采购备注' });
  const viewer = await webUI(t, { model: source.model, url: PATH });
  for (const status of ['waiting', 'purchased', 'dismissed']) {
    await viewer.click(tab(status));
    assert.equal(viewer.query('[data-material-wish]'), null);
    assert.doesNotMatch(viewer.element('#tw-content').textContent, /对方私人的布料|对方的采购备注/);
  }
  assert.deepEqual(viewer.commands(), []);

  const owner = await webUI(t, { model: source.model, actor: 'B', url: PATH });
  assert.match(owner.element('[data-material-wish]').textContent, /对方私人的布料.*对方的采购备注/s);
});

test('invalid material wish input does not create any item and can be corrected in the editor', async t => {
  const ui = await webUI(t, { url: PATH });
  await ui.click(ADD);
  await save(ui);
  assert.equal(ui.query('[data-material-wish]'), null);
  assert.equal(ui.element('#tw-editor').hidden, false);

  fill(ui, { title: '测量软尺', url: 'javascript:void(0)' });
  await save(ui);
  assert.equal(ui.query('[data-material-wish]'), null);
  assert.equal(ui.element('#tw-editor').hidden, false);
  assert.equal(field(ui, 'title').value, '测量软尺');

  fill(ui, { url: '' });
  await save(ui);
  assert.match(ui.element('[data-material-wish]').textContent, /测量软尺/);
  assert.equal(ui.model().materialWishes.length, 1);
  assert.equal(ui.query('[data-material-wish-link]'), null);
});
