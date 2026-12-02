(function (root, factory) {
  const searchableSelect = typeof module === 'object' && module.exports ? require('./searchable-select.js') : root.PlannerSearchableSelect;
  const api = factory(searchableSelect);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root) root.PlannerDiet = api;
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this, function (searchableSelect) {
  'use strict';

  const macros = [{ key: 'carbs', label: '碳水' }, { key: 'protein', label: '蛋白' }, { key: 'fat', label: '脂肪' }];
  const escape = value => String(value == null ? '' : value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const round = value => Math.round((value + Number.EPSILON) * 10) / 10;
  const number = value => Number.isFinite(Number(value)) ? Number(value) : 0;
  const format = (value, precision = 1) => number(value).toLocaleString('zh-CN', { maximumFractionDigits: precision });
  const foodNameKey = value => String(value ?? '').normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase().replaceAll('土司', '吐司');
  const foodSearchKey = value => foodNameKey(value).replace(/\s+/gu, '');
  const isoToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  function validDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T12:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value && value >= '1900-01-01' && value <= '2199-12-31';
  }
  function dates(options) {
    const today = validDate(options.today) ? options.today : isoToday();
    const date = validDate(options.date) ? options.date : today;
    return { today, date };
  }
  function addDays(date, offset) {
    const parsed = new Date(`${date}T12:00:00Z`);
    parsed.setUTCDate(parsed.getUTCDate() + offset);
    return parsed.toISOString().slice(0, 10);
  }
  function rawNutrition(food, quantity = 1) {
    if (!food || typeof food !== 'object') throw new Error('请先选择食材。');
    const base = Number(food.baseAmount), serving = Number(food.servingAmount), count = Number(quantity);
    if (!(base > 0) || !(serving > 0) || !(count > 0) || ![base, serving, count].every(Number.isFinite)) throw new Error('基准量、每份食量和食用份数须为大于 0 的有效数字。');
    const result = {};
    for (const { key } of macros) {
      const raw = food[key];
      if (raw == null || String(raw).trim() === '' || !Number.isFinite(Number(raw)) || Number(raw) < 0) throw new Error('请填写有效的碳水、蛋白和脂肪数值，可填写 0。');
      result[key] = Number(raw) * serving / base * count;
    }
    result.calories = result.carbs * 4 + result.protein * 4 + result.fat * 9;
    if (!Object.values(result).every(Number.isFinite)) throw new Error('营养计算结果超出有效范围。');
    return result;
  }
  function nutritionFor(food, quantity = 1) {
    const raw = rawNutrition(food, quantity);
    return Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, round(value)]));
  }
  function resolveEntry(model, entry) {
    entry = entry || {};
    const current = (Array.isArray(model && model.foods) ? model.foods : []).find(food => food && food.id === entry.foodId);
    const food = current || entry.foodSnapshot;
    if (food && typeof food === 'object') {
      try {
        const raw = rawNutrition(food, entry.quantity);
        return { name: food.name || entry.food || '未命名食材', unit: food.unit || '', servingAmount: number(food.servingAmount), quantity: number(entry.quantity), amount: number(food.servingAmount) * number(entry.quantity), ...Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, round(value)])), rawNutrition: raw, foodId: entry.foodId || '', legacy: false, missing: !current, deleted: Boolean(current && current.deletedAt) };
      } catch (_) { /* Historical records can still be shown when their old food data is incomplete. */ }
    }
    const calories = Math.max(0, number(entry.calories));
    return { name: entry.food || (food && food.name) || '历史食物记录', unit: entry.unit || (food && food.unit) || '', servingAmount: null, quantity: number(entry.quantity), amount: number(entry.quantity), carbs: null, protein: null, fat: null, calories: round(calories), rawNutrition: { carbs: 0, protein: 0, fat: 0, calories }, foodId: entry.foodId || '', legacy: true, missing: Boolean(entry.foodId && !current), deleted: Boolean(current && current.deletedAt) };
  }
  function totals(model, entries) {
    const result = { carbs: 0, protein: 0, fat: 0, calories: 0 };
    entries.forEach(entry => {
      const values = resolveEntry(model, entry).rawNutrition;
      Object.keys(result).forEach(key => { result[key] += values[key]; });
    });
    return Object.fromEntries(Object.entries(result).map(([key, value]) => [key, round(value)]));
  }
  function viewTabs(view) {
    return `<nav class="tw-diet-tabs" aria-label="饮食功能"><button type="button" data-action="diet-view" data-view="daily" aria-pressed="${view === 'daily'}">每日记录</button><button type="button" data-action="diet-view" data-view="foods" aria-pressed="${view === 'foods'}">食材库</button><button type="button" data-action="diet-view" data-view="goals" aria-pressed="${view === 'goals'}">目标预设</button></nav>`;
  }
  function ownerSwitch(actor, owner) {
    return `<div class="tw-switch tw-diet-owner" role="group" aria-label="查看谁的饮食记录">${[actor, actor === 'A' ? 'B' : 'A'].map(member => `<button type="button" data-action="diet-owner" data-owner="${escape(member)}" aria-pressed="${member === owner}">${member === actor ? '自己' : '对方'}</button>`).join('')}</div>`;
  }
  function trendHTML(model, entries, date, today) {
    const days = Array.from({ length: 7 }, (_, index) => {
      const key = addDays(date, index - 6), records = entries.filter(entry => entry.date === key);
      return { date: key, count: records.length, calories: totals(model, records).calories };
    });
    const peak = Math.max(1, ...days.map(day => day.calories));
    return `<section class="tw-diet-trend" aria-labelledby="tw-diet-trend-heading"><div class="tw-diet-section-heading"><div><h3 id="tw-diet-trend-heading">最近 7 天</h3>${date > today ? '<p>截至所选日期 · 记录与计划</p>' : ''}</div><span class="tw-label">kcal</span></div><div class="tw-diet-bars" role="list" aria-label="${date > today ? '所选日期前七天热量' : '最近七天已记录热量'}">${days.map(day => `<div class="tw-diet-bar-item${day.date === date ? ' is-selected' : ''}${day.count ? '' : ' is-unrecorded'}" role="listitem" aria-label="${escape(`${day.date}，${day.count ? `${day.date > today ? '已安排' : '已记录'} ${format(day.calories)} kcal，${day.count} 条` : day.date > today ? '未安排' : '未记录'}`)}"><span class="tw-diet-bar-value">${day.count ? escape(format(day.calories)) : '—'}</span><div class="tw-diet-bar-track" aria-hidden="true"><span class="tw-diet-bar" style="height:${day.count ? Math.max(day.calories > 0 ? 4 : 2, Math.round(day.calories / peak * 100)) : 0}%"></span></div><span class="tw-diet-bar-date">${escape(day.date.slice(5).replace('-', '/'))}</span><span class="tw-diet-bar-state">${day.count ? `${escape(day.count)} 条` : day.date > today ? '未安排' : '未记录'}</span></div>`).join('')}</div></section>`;
  }
  function entryHTML(model, entry, editable) {
    const food = resolveEntry(model, entry);
    return `<article class="tw-diet-entry" data-diet-entry="${escape(entry.id)}" role="row"><div class="tw-diet-food-cell" role="cell"><h4 title="${escape(food.name)}">${escape(food.name)}</h4>${entry.note ? `<p class="tw-diet-entry-note" title="${escape(entry.note)}">${escape(entry.note)}</p>` : ''}${food.legacy ? '<span class="tw-diet-history-label">历史记录 · 营养数据待补充</span>' : food.deleted ? '<span class="tw-diet-history-label">食材已移除</span>' : ''}</div><div class="tw-diet-quantity-cell" role="cell"><strong>${escape(format(food.quantity, 3))} ${food.legacy ? escape(food.unit) : '份'}</strong>${food.legacy ? '' : `<span>· ${escape(format(food.amount, 3))} ${escape(food.unit)}</span>`}</div><div class="tw-diet-row-nutrition">${macros.map(({ key, label }) => `<div class="tw-diet-numeric" role="cell"><span class="tw-diet-mobile-label">${escape(label)}</span><span>${food[key] == null ? '—' : escape(format(food[key]))}</span><span class="tw-diet-mobile-unit">${food[key] == null ? '' : 'g'}</span></div>`).join('')}</div><div class="tw-diet-numeric tw-diet-row-calories" role="cell">${escape(format(food.calories))}<span class="tw-diet-mobile-unit"> kcal</span></div><div class="tw-diet-row-actions" role="cell">${editable ? `<button type="button" class="tw-button tw-quiet" data-action="diet-edit" data-id="${escape(entry.id)}" aria-label="${escape(`编辑${food.name}`)}">编辑</button><button type="button" class="tw-button tw-quiet tw-danger" data-action="diet-delete" data-id="${escape(entry.id)}" aria-label="${escape(`删除${food.name}`)}">删除</button>` : '<span class="tw-label">只读</span>'}</div></article>`;
  }
  function dayGoal(model, owner, date) {
    return (Array.isArray(model.dietDayGoals) ? model.dietDayGoals : []).find(item => item && !item.deletedAt && item.owner === owner && item.date === date && item.goalSnapshot) || null;
  }
  function goalPickerHTML(model, owner, date, editable) {
    const selected = dayGoal(model, owner, date), snapshot = selected && selected.goalSnapshot;
    const goals = (Array.isArray(model.dietGoals) ? model.dietGoals : []).filter(goal => goal && !goal.deletedAt && goal.owner === owner);
    const current = selected && goals.find(goal => goal.id === selected.goalId);
    const changed = current && ['name', 'calories', 'carbs', 'protein', 'fat'].some(key => String(current[key]) !== String(snapshot[key]));
    return `<section class="tw-diet-goal-picker" aria-label="当天目标"><label class="tw-diet-goal-field" for="tw-diet-goal"><span class="tw-label">当天目标</span><select id="tw-diet-goal"${editable ? '' : ' disabled'}><option value=""${selected ? '' : ' selected'}>未选择目标</option>${goals.map(goal => `<option value="${escape(goal.id)}"${selected && selected.goalId === goal.id ? ' selected' : ''}>${escape(selected && selected.goalId === goal.id ? snapshot.name : goal.name)}</option>`).join('')}${selected && !current ? `<option value="${escape(selected.goalId)}" selected>${escape(snapshot.name)}（历史预设）</option>` : ''}</select></label><div class="tw-diet-goal-caption"><span>${''}</span>${editable ? changed ? `<button type="button" class="tw-button tw-quiet" data-action="goal-reapply" data-id="${escape(current.id)}">应用这套预设的最新数值</button>` : `<button type="button" class="tw-button tw-quiet" data-action="${goals.length ? 'diet-view' : 'goal-add'}"${goals.length ? ' data-view="goals"' : ''}>${goals.length ? '管理目标预设 →' : '＋ 新建目标预设'}</button>` : ''}</div></section>`;
  }
  function metricHTML(total, count, snapshot, future = false) {
    const indicators = [{ key: 'calories', label: '热量', unit: 'kcal' }, ...macros.map(item => ({ ...item, unit: 'g' }))];
    return `<section class="tw-diet-metrics" aria-label="${future ? '当天已安排营养与目标' : '当天已记录营养与目标'}">${indicators.map(({ key, label, unit }) => {
      const consumed = total[key], target = snapshot ? Math.max(0, number(snapshot[key])) : null;
      const percentage = target > 0 ? consumed / target * 100 : target === 0 && consumed > 0 ? 100 : 0;
      const difference = target == null ? 0 : consumed - target;
      const detail = snapshot ? `${future ? '已安排' : '已摄入'} ${format(consumed)} ${unit} / 目标 ${format(target)} ${unit}，${difference > 0 ? '超出' : '剩余'} ${format(Math.abs(difference))} ${unit}，${target > 0 ? `${format(percentage)}%` : '目标为 0'}` : '';
      const progress = snapshot ? `<div class="tw-diet-progress"><div class="tw-diet-progress-track" role="progressbar" aria-label="${escape(label)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.max(0, Math.min(100, percentage))}" aria-valuetext="${escape(detail)}"><span style="width:${Math.max(0, Math.min(100, percentage))}%"></span></div></div>` : '';
      return `<div class="tw-diet-metric${key === 'calories' ? ' tw-diet-energy' : ''}"${snapshot ? ` data-diet-progress="${escape(key)}" title="${escape(detail)}"` : ''}><span class="tw-eyebrow">${escape(label)}</span><div class="tw-diet-metric-value"><output${key === 'calories' ? ' id="tw-diet-total" data-diet-total' : ` data-diet-macro="${escape(key)}"`}>${escape(format(consumed))}</output>${snapshot ? `<span class="tw-diet-target-value">/ ${escape(format(target))}</span>` : ''}<span class="tw-diet-metric-unit">${escape(unit)}</span></div>${progress}</div>`;
    }).join('')}</section>`;
  }
  function dailyHTML(model, options) {
    const { date, today } = dates(options), actor = options.actor === 'B' ? 'B' : 'A', owner = options.owner === 'B' ? 'B' : options.owner === 'A' ? 'A' : actor;
    const future = date > today, heading = future ? date === addDays(today, 1) ? '明天饮食计划' : '当天饮食计划' : date === today ? '今天吃了什么' : '当天饮食记录';
    const editable = owner === actor, entries = (Array.isArray(model && model.dietEntries) ? model.dietEntries : []).filter(entry => entry && !entry.deletedAt && entry.owner === owner);
    const daily = entries.filter(entry => entry.date === date).sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || String(a.id || '').localeCompare(String(b.id || ''))), total = totals(model, daily);
    const hasFoods = (model && model.foods || []).some(food => food && !food.deletedAt), hasLegacy = daily.some(entry => resolveEntry(model, entry).legacy);
    return `<header class="tw-diet-heading"><div><h2 id="tw-diet-heading">${heading}</h2></div>${ownerSwitch(actor, owner)}</header><div class="tw-diet-datebar"><div class="tw-diet-date-controls"><button type="button" class="tw-button" data-action="diet-day" data-offset="-1" aria-label="前一天"${date <= '1900-01-01' ? ' disabled' : ''}>←</button><input type="date" class="tw-diet-date-field" id="tw-diet-date" aria-label="${future ? '计划日期' : '记录日期'}" min="1900-01-01" max="2199-12-31" value="${escape(date)}" required><button type="button" class="tw-button" data-action="diet-day" data-offset="1" aria-label="后一天"${date >= '2199-12-31' ? ' disabled' : ''}>→</button><button type="button" class="tw-button tw-quiet" data-action="diet-today"${date === today ? ' disabled' : ''}>今天</button></div>${editable ? '' : `<span class="tw-diet-day-caption">对方的${future ? '计划' : '记录'} · 只读</span>`}</div>${goalPickerHTML(model, owner, date, editable)}${metricHTML(total, daily.length, (dayGoal(model, owner, date) || {}).goalSnapshot, future)}${hasLegacy ? '<p class="tw-diet-summary-note">历史记录缺少宏量营养数据。</p>' : ''}<div class="tw-diet-content"><section class="tw-diet-day-list" aria-labelledby="tw-diet-list-heading"><div class="tw-diet-section-heading"><div><h3 id="tw-diet-list-heading">${future ? '计划食物' : date === today ? '今天的食物' : '这一天的食物'}</h3></div>${editable ? `<button type="button" class="tw-button tw-primary" data-action="diet-add">＋ ${future ? '安排食物' : '记录食物'}</button>` : ''}</div>${daily.length ? `<div class="tw-diet-entry-table" role="table" aria-label="${future ? '当天安排食物及营养' : '当天食物及营养'}"><div class="tw-diet-table-head" role="row"><span role="columnheader">食材</span><span role="columnheader">食量</span><span role="columnheader">碳水 / g</span><span role="columnheader">蛋白 / g</span><span role="columnheader">脂肪 / g</span><span role="columnheader">热量 / kcal</span><span role="columnheader">管理</span></div>${daily.map(entry => entryHTML(model, entry, editable)).join('')}</div>` : `<div class="tw-diet-empty"><div class="tw-diet-empty-symbol" aria-hidden="true">＋</div><h4>${future ? editable ? '暂无计划' : '对方暂无计划' : editable ? '暂无记录' : '对方暂无记录'}</h4>${editable ? `<button type="button" class="tw-button tw-primary" data-action="${hasFoods ? 'diet-add' : 'food-add'}">${hasFoods ? future ? '安排食物' : '记录食物' : '添加第一种食材'}</button>` : ''}</div>`}</section><aside class="tw-diet-aside">${trendHTML(model, entries, date, today)}</aside></div>`;
  }
  function foodMergeTargets(model, source) {
    const name = foodNameKey(source.name);
    return (model?.foods || []).filter(food => food && !food.deletedAt && food.id !== source.id && foodNameKey(food.name) === name);
  }
  function foodMergeFormHTML(source, targets) {
    return `<form id="tw-food-merge-form"><p>将「${escape(source.name)}」的饮食记录迁到保留食材。</p>
      <label class="tw-field">保留食材<select name="targetFoodId" required>
        ${targets.length === 1 ? '' : '<option value="" selected>选择保留的食材</option>'}
        ${targets.map(food => `<option value="${escape(food.id)}">${escape(food.name)} · ${escape(format(food.servingAmount, 3))} ${escape(food.unit)} / 份 · ${escape(food.createdAt?.slice(0, 10))} 添加</option>`).join('')}
      </select></label><p id="tw-form-error" class="tw-error" role="alert" hidden></p>
      <div class="tw-form-actions"><button type="submit" class="tw-button tw-primary">确认合并</button><button type="button" class="tw-button tw-quiet" data-action="close">取消</button></div></form>`;
  }
  function foodSearchResults(model, query) {
    const search = foodSearchKey(query);
    const active = (Array.isArray(model?.foods) ? model.foods : []).filter(food => food && !food.deletedAt);
    const foods = active.filter(food => foodSearchKey(food.name).includes(search));
    const nameCounts = new Map();
    for (const food of active) {
      const key = foodNameKey(food.name);
      nameCounts.set(key, (nameCounts.get(key) || 0) + 1);
    }
    const summary = `${foods.length} 种食材 · 每份营养`;
    const content = foods.length ? `<div class="tw-food-table-scroll"><table class="tw-food-table" aria-label="共享食材库每份营养"><thead><tr><th scope="col" id="tw-food-name-heading">食材 / 每份食量</th><th scope="col" id="tw-food-carbs-heading">碳水 / g</th><th scope="col" id="tw-food-protein-heading">蛋白 / g</th><th scope="col" id="tw-food-fat-heading">脂肪 / g</th><th scope="col" id="tw-food-calories-heading">热量 / kcal</th><th scope="col" id="tw-food-actions-heading">管理</th></tr></thead><tbody>${foods.map(food => {
      let values;
      try { values = nutritionFor(food); } catch (_) { values = null; }
      const portion = `${format(food.servingAmount, 3)} ${food.unit} / 份`, basis = `基准 ${format(food.baseAmount, 3)} ${food.unit}`;
      const description = `${food.name}\n${portion}\n${basis}${food.note ? `\n${food.note}` : ''}`;
      const merge = nameCounts.get(foodNameKey(food.name)) > 1 ? `<button type="button" class="tw-button tw-quiet" data-action="food-merge" data-id="${escape(food.id)}" aria-label="${escape(`合并${food.name}`)}">合并</button>` : '';
      return `<tr data-food-id="${escape(food.id)}"><td class="tw-food-name" headers="tw-food-name-heading" title="${escape(description)}"><div class="tw-food-title"><strong title="${escape(food.name)}">${escape(food.name)}</strong><span class="tw-food-portion">${escape(portion)}</span></div><span class="tw-food-meta">${escape(basis)}${food.note ? ` · ${escape(food.note)}` : ''}</span></td>${macros.map(({ key, label }) => `<td class="tw-food-nutrient" headers="tw-food-${escape(key)}-heading" data-label="${escape(label)}" aria-label="${escape(`${label} ${values ? format(values[key]) : '—'} g`)}">${values ? escape(format(values[key])) : '—'}<span class="tw-food-mobile-unit"> g</span></td>`).join('')}<td class="tw-food-nutrient tw-food-calories" headers="tw-food-calories-heading" data-label="热量" aria-label="${escape(`热量 ${values ? format(values.calories) : '—'} kcal`)}">${values ? escape(format(values.calories)) : '—'}<span class="tw-food-mobile-unit"> kcal</span></td><td class="tw-food-manage" headers="tw-food-actions-heading"><div class="tw-food-actions"><button type="button" class="tw-button tw-quiet" data-action="food-edit" data-id="${escape(food.id)}" aria-label="${escape(`编辑${food.name}`)}">编辑</button>${merge}<button type="button" class="tw-button tw-quiet tw-danger" data-action="food-delete" data-id="${escape(food.id)}" aria-label="${escape(`删除${food.name}`)}">删除</button></div></td></tr>`;
    }).join('')}</tbody></table></div>` : `<div class="tw-diet-empty tw-food-empty"><div class="tw-diet-empty-symbol" aria-hidden="true">＋</div><h4>${search ? '未找到食材' : '暂无食材'}</h4><button type="button" class="tw-button tw-primary" data-action="food-add">＋ 添加食材</button></div>`;
    return { summary, content };
  }
  function foodsHTML(model, options) {
    const { summary, content } = foodSearchResults(model, options.search);
    return `<header class="tw-diet-heading"><div><h2 id="tw-diet-heading">我们的食材库</h2></div><button type="button" class="tw-button tw-primary" data-action="food-add">＋ 添加食材</button></header><div class="tw-food-toolbar"><input type="search" class="tw-food-search" id="tw-food-search" aria-label="查找食材" value="${escape(options.search || '')}" maxlength="80" placeholder="搜索食材名称" autocomplete="off"><span class="tw-label" id="tw-food-count" role="status">${escape(summary)}</span></div><div id="tw-food-results">${content}</div>`;
  }
  function html(model, options) {
    options = options || {};
    const view = ['foods', 'goals'].includes(options.view) ? options.view : 'daily';
    return `<section class="tw-diet" aria-labelledby="tw-diet-heading">${viewTabs(view)}${view === 'foods' ? foodsHTML(model || {}, options) : view === 'goals' ? goalsHTML(model || {}, options) : dailyHTML(model || {}, options)}</section>`;
  }
  function goalsHTML(model, options) {
    const actor = options.actor === 'B' ? 'B' : 'A';
    const goals = (Array.isArray(model.dietGoals) ? model.dietGoals : []).filter(goal => goal && !goal.deletedAt && goal.owner === actor);
    return `<header class="tw-diet-heading"><div><h2 id="tw-diet-heading">我的目标预设</h2></div><button type="button" class="tw-button tw-primary" data-action="goal-add">＋ 新建目标</button></header>${goals.length ? `<div class="tw-diet-goals">${goals.map(goal => `<article class="tw-diet-goal-card" data-goal-id="${escape(goal.id)}"><div class="tw-diet-section-heading"><h3>${escape(goal.name)}</h3><div class="tw-food-actions"><button type="button" class="tw-button tw-quiet" data-action="goal-edit" data-id="${escape(goal.id)}" aria-label="${escape(`编辑${goal.name}`)}">编辑</button><button type="button" class="tw-button tw-quiet tw-danger" data-action="goal-delete" data-id="${escape(goal.id)}" aria-label="${escape(`删除${goal.name}`)}">删除</button></div></div><div class="tw-diet-goal-energy"><strong>${escape(format(goal.calories))}</strong><span>kcal</span></div><div class="tw-diet-goal-macros">${macros.map(({ key, label }) => `<div><span>${escape(label)}</span><strong>${escape(format(goal[key]))} <small>g</small></strong></div>`).join('')}</div></article>`).join('')}</div>` : '<div class="tw-diet-empty tw-food-empty"><div class="tw-diet-empty-symbol" aria-hidden="true">＋</div><h4>暂无目标预设</h4><button type="button" class="tw-button tw-primary" data-action="goal-add">＋ 新建目标预设</button></div>'}`;
  }
  function formHTML(entry, options) {
    entry = entry || {}; options = options || {};
    const { date, today } = dates({ ...options, date: entry.date || options.date }), allFoods = Array.isArray(options.foods) ? options.foods : [];
    const future = date > today;
    const available = allFoods.filter(food => food && (!food.deletedAt || food.id === entry.foodId));
    if (entry.foodId && !available.some(food => food.id === entry.foodId) && entry.foodSnapshot) available.push({ id: entry.foodId, ...entry.foodSnapshot, deletedAt: true });
    const selected = entry.foodId || (!entry.id && available.length ? available[0].id : '');
    let preview = '请选择食材';
    try { const values = nutritionFor(available.find(food => food.id === selected), entry.quantity == null ? 1 : entry.quantity); preview = `本条 ${format(values.calories)} kcal · 碳水 ${format(values.carbs)} g · 蛋白 ${format(values.protein)} g · 脂肪 ${format(values.fat)} g`; } catch (_) {}
    const foodOptions = `<option value=""${selected ? '' : ' selected'} disabled>选择一种食材</option>${available.map(food => {
      const alias = String(food.name ?? '').replace(/土司|吐司/gu, word => word === '土司' ? '吐司' : '土司');
      return `<option value="${escape(food.id)}" data-search-text="${escape(alias)}"${food.id === selected ? ' selected' : ''}>${escape(food.name)} · 1 份 = ${escape(format(food.servingAmount, 3))} ${escape(food.unit)}${food.deletedAt ? '（已移除）' : ''}</option>`;
    }).join('')}`;
    const foodControl = searchableSelect.html({
      id: 'tw-diet-food-select', label: '食材', options: foodOptions, attributes: 'name="foodId"', classes: 'tw-full',
      action: '<button type="button" class="tw-button tw-quiet tw-diet-new-food" data-action="diet-new-food">＋ 新建食材</button>',
      placeholder: '搜索或选择食材', required: Boolean(available.length), disabled: !available.length, emptyText: '未找到匹配的食材',
    });
    return `<form id="tw-diet-form"><input type="hidden" name="entryId" value="${escape(entry.id || '')}"><div class="tw-form-grid"><label class="tw-field tw-full">日期<input name="date" type="date" min="1900-01-01" max="2199-12-31" value="${escape(date)}" required></label>${foodControl}<label class="tw-field tw-full">食用份数<input name="quantity" type="number" min="0.000001" max="100000" step="any" value="${escape(entry.quantity == null ? 1 : entry.quantity)}" inputmode="decimal" required></label><div class="tw-diet-form-hint tw-full"><output id="tw-diet-calorie-preview" aria-live="polite">${escape(preview)}</output></div><label class="tw-field tw-full">备注（选填）<textarea name="note" maxlength="500" placeholder="记一句想保留的话">${escape(entry.note || '')}</textarea></label></div>${available.length ? '' : '<p class="tw-diet-no-food">暂无食材</p>'}<p id="tw-form-error" class="tw-error" role="alert" hidden></p><div class="tw-form-actions"><button type="submit" class="tw-button tw-primary"${available.length ? '' : ' disabled'}>${future ? '保存计划' : '保存记录'}</button></div></form>`;
  }

  function foodFormHTML(food) {
    food = food || {};
    let preview = ''; 
    try { const values = nutritionFor(food); preview = `每份 ${format(values.calories)} kcal · 碳水 ${format(values.carbs)} g · 蛋白 ${format(values.protein)} g · 脂肪 ${format(values.fat)} g`; } catch (_) {}
    return `<form id="tw-food-form"><input type="hidden" name="foodId" value="${escape(food.id || '')}"><div class="tw-form-grid"><label class="tw-field tw-full">食材名称<input name="name" maxlength="80" value="${escape(food.name || '')}" placeholder="例如：牛奶、鸡蛋、米饭" autocomplete="off" required></label><label class="tw-field">单位<input name="unit" maxlength="12" value="${escape(food.unit || '克')}" list="tw-food-units" required><datalist id="tw-food-units"><option value="克"></option><option value="毫升"></option><option value="个"></option><option value="份"></option></datalist></label><label class="tw-field">营养基准量<input name="baseAmount" type="number" min="0.000001" max="100000" step="any" value="${escape(food.baseAmount == null ? 100 : food.baseAmount)}" inputmode="decimal" required></label>${macros.map(({ key, label }) => `<label class="tw-field${key === 'fat' ? ' tw-full' : ''}">${escape(label)}（g）<input name="${escape(key)}" type="number" min="0" max="100000" step="0.001" value="${escape(food[key] == null ? 0 : food[key])}" inputmode="decimal" required></label>`).join('')}<label class="tw-field tw-full">1 份食量<input name="servingAmount" type="number" min="0.000001" max="100000" step="any" value="${escape(food.servingAmount == null ? 100 : food.servingAmount)}" inputmode="decimal" required></label><p id="tw-food-preview" class="tw-diet-form-hint tw-full" aria-live="polite">${escape(preview)}</p><label class="tw-field tw-full">备注（选填）<textarea name="note" maxlength="500" placeholder="例如：品牌或营养数据来源">${escape(food.note || '')}</textarea></label></div><p id="tw-form-error" class="tw-error" role="alert" hidden></p><div class="tw-form-actions"><button type="submit" class="tw-button tw-primary">保存食材</button></div></form>`;
  }

  function goalFormHTML(goal) {
    goal = goal || {};
    return `<form id="tw-goal-form"><input type="hidden" name="goalId" value="${escape(goal.id || '')}"><div class="tw-form-grid"><label class="tw-field tw-full">预设名称<input name="name" maxlength="80" value="${escape(goal.name || '')}" placeholder="例如：训练日、休息日" required></label><label class="tw-field tw-full">热量目标（kcal）<input name="calories" type="number" min="0.001" max="100000" step="0.001" value="${escape(goal.calories == null ? '' : goal.calories)}" inputmode="decimal" required></label>${macros.map(({ key, label }) => `<label class="tw-field${key === 'fat' ? ' tw-full' : ''}">${escape(label)}目标（g）<input name="${escape(key)}" type="number" min="0" max="100000" step="0.001" value="${escape(goal[key] == null ? '' : goal[key])}" inputmode="decimal" required></label>`).join('')}</div><p id="tw-form-error" class="tw-error" role="alert" hidden></p><div class="tw-form-actions"><button type="submit" class="tw-button tw-primary">保存目标</button></div></form>`;
  }

  return { html, formHTML, foodFormHTML, goalFormHTML, foodSearchResults, foodMergeTargets, foodMergeFormHTML, nutritionFor, resolveEntry, validDate };
});
