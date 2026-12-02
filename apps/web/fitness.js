(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./calendar-sports.js'), require('./searchable-select.js'));
  else if (root) root.PlannerFitness = factory(root.PlannerCalendarSports, root.PlannerSearchableSelect);
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this, function (CalendarSports, SearchableSelect) {
  'use strict';

  const escape = value => String(value == null ? '' : value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const format = value => Number(value || 0).toLocaleString('zh-CN', { maximumFractionDigits: 3 });
  const list = (model, key) => Array.isArray(model && model[key]) ? model[key].filter(Boolean) : [];
  const templateExerciseLimit = 30;
  const templateNewExercise = '+new-exercise';
  const targetSetLimit = 100;
  const targetRepLimit = 1000;
  const activeExercises = model => list(model, 'exercises').filter(exercise => !exercise.deletedAt);
  const templates = (model, owner) => list(model, 'workoutTemplates').filter(template => template.owner === owner && !template.deletedAt);
  const templateFor = (model, owner, id) => templates(model, owner).find(template => template.id === id) || null;
  const planFor = (model, owner, date) => list(model, 'workoutPlans').find(plan => plan.owner === owner && plan.date === date) || null;
  const planItemEntry = (model, owner, item) => item && item.entryId
    ? list(model, 'workoutEntries').find(entry => entry.id === item.entryId && entry.owner === owner && !entry.deletedAt) || null
    : null;
  const todayISO = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  function validDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1900-01-01' || value > '2199-12-31') return false;
    const parsed = new Date(`${value}T12:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }
  function dates(options = {}) {
    const today = validDate(options.today) ? options.today : todayISO();
    return { today, date: validDate(options.date) && options.date <= today ? options.date : today };
  }
  function member(options = {}) {
    const actor = options.actor === 'B' ? 'B' : 'A';
    return { actor, owner: actor };
  }
  const normalizedLocation = value => typeof value === 'string' ? value.trim() : '';
  const rawEntryLocation = entry => normalizedLocation(entry && entry.location);
  function dayRecord(model, owner, date) {
    return list(model, 'workoutDays').find(day => day.owner === owner && day.date === date) || null;
  }
  function dayLocation(model, owner, date) {
    const day = dayRecord(model, owner, date);
    if (day) return normalizedLocation(day.location);
    const locations = [...new Set(entries(model, owner).filter(entry => entry.date === date).map(rawEntryLocation))];
    return locations.length === 1 ? locations[0] : '';
  }
  function dayLocationConflict(model, owner, date) {
    if (dayRecord(model, owner, date)) return false;
    return new Set(entries(model, owner).filter(entry => entry.date === date).map(rawEntryLocation)).size > 1;
  }
  function entryLocation(entry, model) {
    const day = entry && dayRecord(model, entry.owner, entry.date);
    return day ? normalizedLocation(day.location) : rawEntryLocation(entry);
  }
  function locationChoices(model, owner) {
    return [...new Set([
      ...list(model, 'workoutDays').filter(day => day.owner === owner).map(day => normalizedLocation(day.location)),
      ...entries(model, owner).map(entry => entryLocation(entry, model))
    ])];
  }
  const locationLabel = value => normalizedLocation(value) || '未标记地点';
  function locationFilterValue(location) {
    return location === undefined ? '' : JSON.stringify(normalizedLocation(location));
  }
  function locationFromFilterValue(value) {
    if (value === '') return undefined;
    let location;
    try { location = JSON.parse(value); } catch (_) { throw new Error('请选择有效的健身地点。'); }
    if (typeof location !== 'string') throw new Error('请选择有效的健身地点。');
    return readLocation(location);
  }
  function locationHTML(location) {
    return `<span class="tw-fitness-location" data-workout-location="${escape(normalizedLocation(location))}">${escape(locationLabel(location))}</span>`;
  }
  function entries(model, owner, exerciseId) {
    // Array order is the final tie-breaker when two saves have the same timestamp.
    return list(model, 'workoutEntries').map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => !entry.deletedAt && entry.owner === owner && (!exerciseId || entry.exerciseId === exerciseId))
      .sort((a, b) => String(b.entry.date).localeCompare(String(a.entry.date)) || String(b.entry.createdAt).localeCompare(String(a.entry.createdAt)) || b.index - a.index)
      .map(({ entry }) => entry);
  }
  function latestEntry(model, owner, exerciseId, options = {}) {
    if (!exerciseId) return null;
    const history = entries(model, owner, exerciseId);
    const originalIndex = options.excludeId ? history.findIndex(entry => entry.id === options.excludeId) : -1;
    // An unchanged training date keeps an edited record in its original order.
    // Later saves on that same date must not be described as its previous workout.
    const keepOriginalOrder = originalIndex >= 0 && (!options.beforeDate || options.beforeDate === history[originalIndex].date);
    const filterLocation = Object.prototype.hasOwnProperty.call(options, 'location');
    return history.find((entry, index) => entry.id !== options.excludeId && (!options.beforeDate || entry.date <= options.beforeDate) && (!keepOriginalOrder || index > originalIndex) && (!filterLocation || entryLocation(entry, model) === normalizedLocation(options.location))) || null;
  }
  function normalizeSets(entry) {
    if (entry && Array.isArray(entry.sets)) return entry.sets.map(set => ({ weight: set.weight, reps: set.reps }));
    if (entry && Number.isInteger(entry.sets) && entry.sets >= 1 && entry.sets <= 100) return Array.from({ length: entry.sets }, () => ({ weight: entry.weight, reps: entry.reps }));
    return [];
  }
  function volume(entry) {
    const value = normalizeSets(entry).reduce((sum, set) => sum + Number(set.weight) * Number(set.reps), 0);
    return Number.isFinite(value) ? Math.round(value * 1000) / 1000 : 0;
  }
  const peakWeight = entry => normalizeSets(entry).reduce((peak, set) => Math.max(peak, Number(set.weight)), 0);
  const totalReps = entry => normalizeSets(entry).reduce((sum, set) => sum + Number(set.reps), 0);
  function performance(entry) {
    if (!entry) return '暂无记录';
    const sets = normalizeSets(entry);
    return `${sets.length} 组 · ${sets.map(set => `${format(set.weight)} kg × ${format(set.reps)} 次`).join(' / ')}`;
  }
  function performanceHTML(entry) {
    if (!entry) return '<span class="tw-fitness-no-record">暂无记录</span>';
    const sets = normalizeSets(entry);
    return `<div class="tw-fitness-set-detail"><span class="tw-fitness-set-count">共 ${sets.length} 组</span><table class="tw-fitness-sets-table" aria-label="各组重量和次数"><thead><tr><th scope="col">组</th><th scope="col">重量 <span>kg</span></th><th scope="col">次数</th></tr></thead><tbody>${sets.map((set, index) => `<tr data-performance-set="${index}"><td>${index + 1}</td><td>${escape(format(set.weight))}</td><td>${escape(format(set.reps))}</td></tr>`).join('')}</tbody></table></div>`;
  }
  function resolveExercise(model, exerciseId, snapshot) {
    const current = list(model, 'exercises').find(exercise => exercise.id === exerciseId);
    return { current, name: current ? current.name : snapshot && snapshot.name || '历史动作', deleted: !current || Boolean(current.deletedAt) };
  }
  function previousEntry(model, entry) {
    const history = entries(model, entry.owner, entry.exerciseId), position = history.findIndex(item => item.id === entry.id);
    return position < 0 ? null : history.slice(position + 1).find(item => entryLocation(item, model) === entryLocation(entry, model)) || null;
  }
  function comparison(entry, previous) {
    if (!previous) return '这个地点的第一次记录';
    if (JSON.stringify(normalizeSets(entry)) === JSON.stringify(normalizeSets(previous))) return '与同地点上次记录相同';
    const parts = [{ value: peakWeight, label: '最高重量', unit: ' kg' }, { value: item => normalizeSets(item).length, label: '组数', unit: ' 组' }, { value: totalReps, label: '总次数', unit: ' 次' }, { value: volume, label: '训练量', unit: ' kg' }]
      .filter(({ value }) => value(entry) !== value(previous))
      .map(({ value, label, unit }) => {
        const delta = Math.round((value(entry) - value(previous)) * 1000) / 1000;
        return `${label} ${delta > 0 ? '+' : '−'}${format(Math.abs(delta))}${unit}`;
      });
    return parts.length ? `同地点比上次：${parts.join(' · ')}` : '同地点各组记录有变化 · 总量相同';
  }
  function button(action, text, attributes = '', className = 'tw-button tw-quiet') {
    return `<button type="button" class="${className}" data-action="${action}"${attributes}>${text}</button>`;
  }
  function workoutDragHandle(kind, label, attributes, disabled = false) {
    return `<button type="button" class="tw-button tw-workout-drag-handle" data-workout-drag="${kind}"${attributes} aria-label="${escape(label)}" aria-describedby="tw-workout-${kind}-drag-help" title="拖动调整顺序"${disabled ? ' disabled' : ''}><span aria-hidden="true"></span></button>`;
  }
  function workoutDragAccessibility(kind) {
    return `<span class="tw-workout-drag-accessibility" id="tw-workout-${kind}-drag-help">按空格开始，用方向键选择位置，再按空格确认，按 Esc 取消。</span><span class="tw-workout-drag-accessibility" id="tw-workout-${kind}-drag-status" role="status" aria-live="polite" aria-atomic="true"></span>`;
  }
  function ownerSwitch() { return ''; }
  function heading(title, actor, owner, action = '') {
    return `<header class="tw-fitness-heading"><div><h2 id="tw-fitness-heading">${escape(title)}</h2>${action}</div>${ownerSwitch(actor, owner)}</header>`;
  }
  function empty(title, description, action = '') {
    return `<div class="tw-fitness-empty"><span aria-hidden="true" class="tw-fitness-empty-symbol">＋</span><h4>${escape(title)}</h4><p>${escape(description)}</p>${action}</div>`;
  }
  function recordHTML(model, entry, editable, showDate = false) {
    const exercise = resolveExercise(model, entry.exerciseId, entry.exerciseSnapshot);
    const savedName = entry.exerciseSnapshot && entry.exerciseSnapshot.name || exercise.name;
    const previous = previousEntry(model, entry);
    return `<article class="tw-fitness-record" data-workout-entry="${escape(entry.id)}"><div class="tw-fitness-record-main">${showDate ? `<span class="tw-label">${escape(entry.date)}</span>` : ''}<h4>${escape(savedName)}</h4>${locationHTML(entryLocation(entry, model))}<div class="tw-fitness-performance">${performanceHTML(entry)}</div><p class="tw-fitness-compare">${escape(comparison(entry, previous))}${previous ? `<span> · 上次 ${escape(previous.date)}</span>` : ''}</p>${entry.note ? `<p class="tw-fitness-note">${escape(entry.note)}</p>` : ''}${exercise.deleted ? '<span class="tw-fitness-historical">动作已移除 · 历史保留</span>' : savedName !== exercise.name ? `<span class="tw-fitness-historical">当前动作名：${escape(exercise.name)}</span>` : ''}</div><div class="tw-fitness-record-side"><span class="tw-fitness-volume">${escape(format(volume(entry)))} <small>kg 训练量</small></span><div class="tw-fitness-actions">${button('fitness-history', '历史', ` data-exercise-id="${escape(entry.exerciseId)}" data-location-filter="${escape(locationFilterValue(entryLocation(entry, model)))}"`)}${editable ? `${!exercise.deleted ? button('fitness-repeat', '再记一次', ` data-id="${escape(entry.id)}"`) : ''}${button('fitness-edit', '编辑', ` data-id="${escape(entry.id)}"`)}${button('fitness-delete', '删除', ` data-id="${escape(entry.id)}"`, 'tw-button tw-quiet tw-danger')}` : '<span class="tw-label">只读</span>'}</div></div></article>`;
  }
  function planPickerHTML(choices, plan, date) {
    const available = choices.filter(template => template.id !== plan?.templateId);
    return `<form class="tw-workout-plan-picker" id="tw-workout-plan-select-form">
      <input type="hidden" name="date" value="${escape(date)}">
      <label class="tw-field">${plan ? '<span class="tw-label">更换训练模板</span>' : ''}
        <select name="templateId"${plan ? ' aria-describedby="tw-workout-plan-switch-help"' : ' aria-label="选择训练模板"'} required>
          <option value="">${plan ? '请选择另一模板' : '请选择模板'}</option>
          ${available.map(template => `<option value="${escape(template.id)}">${escape(template.name)}</option>`).join('')}
        </select>
      </label>
      <button type="submit" class="tw-button${plan ? '' : ' tw-primary'}">${plan ? '更换模板' : '使用模板'}</button>
      ${plan ? '<p class="tw-fitness-form-help" id="tw-workout-plan-switch-help">更换模板会重置今天的动作安排。</p>' : ''}
      <p class="tw-error" data-workout-plan-error role="alert" hidden></p>
    </form>`;
  }
  function targetSetCount(value) {
    const count = Number(value);
    return Number.isInteger(count) && count >= 1 && count <= targetSetLimit ? count : 0;
  }
  function targetRepetitions(target) {
    if (!target || !Number.isInteger(target.sets) || !targetSetCount(target.sets)) return null;
    const reps = target.repsBySet ?? Array(target.sets).fill(target.reps);
    if (!Array.isArray(reps) || reps.length !== target.sets || !Array.from(reps).every(rep => Number.isInteger(rep) && rep >= 1 && rep <= targetRepLimit)) return null;
    return reps;
  }
  function targetHTML(target) {
    const reps = targetRepetitions(target);
    if (!reps) return '';
    const summary = reps.every(rep => rep === reps[0]) ? `× ${reps[0]}` : `· ${reps.join(' / ')}`;
    return `<span class="tw-workout-target">目标 ${reps.length} 组 ${summary} 次</span>`;
  }
  function planRowHTML(model, item, entry, index, count, editable) {
    const exercise = resolveExercise(model, item.exerciseId, item.exerciseSnapshot);
    const name = entry?.exerciseSnapshot?.name || (exercise.deleted && item.exerciseSnapshot?.name) || exercise.name;
    const attributes = ` data-item-id="${escape(item.id)}"`;
    const status = entry ? `已记录 · ${normalizeSets(entry).length} 组` : exercise.deleted ? '动作已移除' : '待记录';
    const handle = editable && count > 1 ? workoutDragHandle('plan', `拖动第 ${index + 1} 个动作 ${name}`, attributes) : '';
    const rowActions = editable ? `<div class="tw-workout-plan-row-actions">
      ${entry ? button('fitness-edit', '编辑记录', `${attributes} data-id="${escape(entry.id)}"`, 'tw-button') : button('workout-plan-replace', '替换', attributes, 'tw-button')}
      ${entry || exercise.deleted ? '' : button('workout-plan-log', '录入训练', `${attributes} data-exercise-id="${escape(item.exerciseId)}"`, 'tw-button tw-primary')}
    </div>` : '';
    return `<li class="tw-workout-plan-row" data-workout-drag-row data-workout-plan-item="${escape(item.id)}">
      <div class="tw-workout-plan-row-body">
        <div class="tw-workout-plan-row-main">${handle}<div class="tw-workout-plan-exercise"><h4>${escape(name)}</h4>${targetHTML(item.target)}<span class="tw-label">${status}</span></div></div>
        ${rowActions}
      </div>
    </li>`;
  }
  function dailyPlanHTML(model, owner, date, today, plan) {
    const editable = date === today;
    if (!editable && !plan) return '';
    const choices = editable ? templates(model, owner) : [];
    const items = plan?.items || [];
    const completedEntries = items.map(item => planItemEntry(model, owner, item));
    const completed = completedEntries.filter(Boolean).length;
    const canChoose = choices.length && completed === 0 && (!plan || choices.some(template => template.id !== plan.templateId));
    return `<section class="tw-workout-plan" aria-labelledby="tw-workout-plan-title">
      <header class="tw-workout-plan-heading">
        <div><h3 id="tw-workout-plan-title">${escape(plan?.templateName || '今天的训练计划')}</h3>
          ${plan ? `<span class="tw-label">已完成 ${completed} / ${items.length} 个动作</span>` : ''}
        </div>
        ${!plan && !choices.length ? button('workout-template-new', '新建模板', '', 'tw-button') : ''}
      </header>
      ${canChoose ? planPickerHTML(choices, plan, date) : ''}
      ${editable && items.length > 1 ? `<p class="tw-fitness-form-help tw-workout-plan-drag-help">按住手柄拖动，可调整动作顺序。</p>${workoutDragAccessibility('plan')}` : ''}
      ${plan ? `<ol class="tw-workout-plan-list">${items.map((item, index) => planRowHTML(model, item, completedEntries[index], index, items.length, editable)).join('')}</ol>` : ''}
    </section>`;
  }
  function dailyHTML(model, options) {
    const { actor, owner } = member(options), { date, today } = dates(options), editable = owner === actor;
    const daily = entries(model, owner).filter(entry => entry.date === date).reverse();
    const exercises = activeExercises(model), plan = planFor(model, owner, date);
    const distinct = new Set(daily.map(entry => entry.exerciseId)).size, sets = daily.reduce((sum, entry) => sum + normalizeSets(entry).length, 0);
    const location = dayLocation(model, actor, date);
    const records = daily.length ? daily.map(entry => recordHTML(model, entry, editable)).join('') : empty(
      editable ? '还没有训练记录' : '对方暂无训练记录',
      editable ? '把今天完成的重量、组数和次数留下，下次训练前就能参考。' : '对方记录后，会在这里显示。',
      editable ? button(exercises.length ? 'fitness-new' : 'exercise-new', exercises.length ? '记录第一个动作' : '添加第一个健身动作', '', 'tw-button tw-primary') : ''
    );
    return `${heading(date === today ? '今天练了什么' : '当天运动记录', actor, owner)}
      <div class="tw-fitness-datebar">
        <div class="tw-fitness-date-controls">
          ${button('fitness-prev-date', '←', ` aria-label="前一天"${date <= '1900-01-01' ? ' disabled' : ''}`, 'tw-button')}
          <input type="date" id="tw-fitness-date" class="tw-fitness-date-field" aria-label="训练日期" min="1900-01-01" max="${escape(today)}" value="${escape(date)}" required>
          ${button('fitness-next-date', '→', ` aria-label="后一天"${date >= today ? ' disabled' : ''}`, 'tw-button')}
          ${button('fitness-today', '今天', date === today ? ' disabled' : '')}
        </div>
        ${editable ? button('fitness-new', '＋ 记录训练', '', 'tw-button tw-primary') : '<span class="tw-label">对方的记录 · 只读</span>'}
      </div>
      ${calendarSportsHTML(model, actor, date, today)}
      <section class="tw-fitness-day-place" aria-label="当天训练地点">
        <div>
          <span id="tw-fitness-day-location">${escape(location || '未设置当天地点')}</span>
          ${dayLocationConflict(model, actor, date) ? '<p>旧记录包含多个地点，请设置当天地点以统一。</p>' : ''}
        </div>
        ${button('workout-day-location', location ? '修改地点' : '设置地点', ` data-date="${escape(date)}"`, 'tw-button tw-quiet')}
      </section>
      ${dailyPlanHTML(model, owner, date, today, plan)}
      <section class="tw-fitness-summary" aria-label="当天训练汇总">
        <div><span>动作</span><strong>${distinct}<small> 个</small></strong></div>
        <div><span>完成组数</span><strong>${escape(format(sets))}<small> 组</small></strong></div>
        <div><span>训练量</span><strong>${escape(format(daily.reduce((sum, entry) => sum + volume(entry), 0)))}<small> kg</small></strong></div>
      </section>
      ${daily.length || !plan ? `<section class="tw-fitness-panel" aria-label="当天训练记录">${records}</section>` : ''}
      <p class="tw-fitness-footnote">每组独立记录重量和次数，同一个动作的各组保存在一起。训练量 = 各组重量 × 次数之和；0 kg 表示自重，不计入负重训练量。</p>`;
  }
  function templatesHTML(model, options) {
    const { actor, owner } = member(options), saved = templates(model, owner);
    const newTemplate = button('workout-template-new', '＋ 新建模板', '', 'tw-button tw-primary');
    const cards = saved.map(template => {
      const actions = template.exerciseIds.map((id, index) => {
        const exercise = resolveExercise(model, id);
        return `<li>${escape(exercise.name)}${exercise.deleted ? '（已移除）' : ''}${targetHTML(template.targets?.[index])}</li>`;
      }).join('');
      const attributes = ` data-id="${escape(template.id)}"`;
      return `<article class="tw-fitness-exercise-card tw-workout-template" data-workout-template="${escape(template.id)}">
        <div class="tw-fitness-card-top"><h3>${escape(template.name)}</h3><div class="tw-fitness-actions">
          ${button('workout-template-edit', '编辑', attributes)}${button('workout-template-delete', '删除', attributes, 'tw-button tw-quiet tw-danger')}
        </div></div>
        <ol>${actions}</ol>
      </article>`;
    }).join('');
    return `${heading('训练模板', actor, owner)}${saved.length ? `
      <div class="tw-fitness-toolbar">${newTemplate}</div>
      <div class="tw-fitness-exercises">${cards}</div>` : empty('还没有训练模板', '把常练动作按顺序存成模板，在每日训练中选用。', newTemplate)}`;
  }
  function exercisesHTML(model, options) {
    const { actor, owner } = member(options), search = String(options.search || '').trim().toLocaleLowerCase('zh-CN');
    const exercises = list(model, 'exercises').filter(exercise => !exercise.deletedAt && (!search || String(exercise.name || '').toLocaleLowerCase('zh-CN').includes(search)));
    return `${heading('我们的健身动作', actor, owner)}<div class="tw-fitness-toolbar"><label class="tw-fitness-search" for="tw-exercise-search"><span class="tw-label">查找动作</span><input type="search" id="tw-exercise-search" placeholder="搜索动作名称" maxlength="80" value="${escape(options.search || '')}" autocomplete="off"></label>${button('exercise-new', '＋ 新增动作', '', 'tw-button tw-primary')}</div>${exercises.length ? `<div class="tw-fitness-exercises">${exercises.map(exercise => {
      const last = latestEntry(model, owner, exercise.id);
      return `<article class="tw-fitness-exercise-card" data-exercise-id="${escape(exercise.id)}"><div class="tw-fitness-card-top"><h3>${escape(exercise.name)}</h3><div class="tw-fitness-actions">${button('exercise-edit', '编辑', ` data-id="${escape(exercise.id)}"`)}${button('exercise-delete', '移除', ` data-id="${escape(exercise.id)}"`, 'tw-button tw-quiet tw-danger')}</div></div>${exercise.note ? `<p class="tw-fitness-note">${escape(exercise.note)}</p>` : ''}<div class="tw-fitness-last"><span class="tw-label">${owner === actor ? '我的' : '对方'}上次记录${last ? ` · ${escape(last.date)}` : ''}</span>${last ? locationHTML(entryLocation(last, model)) : ''}<div class="tw-fitness-last-performance">${performanceHTML(last)}</div></div><div class="tw-fitness-card-bottom">${button('fitness-history', '查看历史 →', ` data-exercise-id="${escape(exercise.id)}"`)}${owner === actor ? button('fitness-new', '记录训练', ` data-exercise-id="${escape(exercise.id)}"`, 'tw-button') : ''}</div></article>`;
    }).join('')}</div>` : empty(search ? '没有找到这个动作' : '从第一个动作开始', search ? '试试其他名称，或添加一个新动作。' : '添加常练的动作，以后每次只需要记下完成情况。', button('exercise-new', '＋ 新增动作', '', 'tw-button tw-primary'))}<p class="tw-fitness-footnote">动作库由双方共同维护。移除动作会保留全部历史记录。</p>`;
  }
  function exerciseOptions(model, owner) {
    const result = list(model, 'exercises').map(exercise => ({ id: exercise.id, name: exercise.name, deleted: Boolean(exercise.deletedAt) }));
    for (const entry of entries(model, owner)) if (!result.some(item => item.id === entry.exerciseId)) result.push({ id: entry.exerciseId, name: entry.exerciseSnapshot && entry.exerciseSnapshot.name || '历史动作', deleted: true });
    return result;
  }
  function exercisePicker(options) {
    return SearchableSelect.html({ ...options, classes: `tw-fitness-exercise-picker ${options.classes || ''}`,
      placeholder: '搜索或选择动作', emptyText: '没有匹配的动作。' });
  }
  function historyHTML(model, options) {
    const { actor, owner } = member(options), exerciseId = options.exerciseId || '';
    const locationSelected = typeof options.location === 'string', location = normalizedLocation(options.location);
    const unfiltered = entries(model, owner, exerciseId), choices = exerciseOptions(model, owner);
    const history = locationSelected ? unfiltered.filter(entry => entryLocation(entry, model) === location) : unfiltered;
    const locations = locationChoices(model, owner);
    if (locationSelected && !locations.includes(location)) locations.push(location);
    const selected = choices.find(exercise => exercise.id === exerciseId), last = history[0], previous = last && previousEntry(model, last);
    const metrics = exerciseId && history.length ? `<section class="tw-fitness-history-summary" aria-label="动作历史统计"><div class="tw-fitness-last"><span class="tw-label">最近一次 · ${escape(last.date)}</span>${locationHTML(entryLocation(last, model))}<div class="tw-fitness-last-performance">${performanceHTML(last)}</div><p class="tw-fitness-compare">${escape(comparison(last, previous))}${previous ? ` · 上次 ${escape(previous.date)}` : ''}</p></div><div class="tw-fitness-peak"><span class="tw-label">${locationSelected ? '该地点' : '全部地点'}最高已记录重量</span><strong>${escape(format(history.reduce((peak, entry) => Math.max(peak, peakWeight(entry)), 0)))} <small>kg</small></strong><span class="tw-label">${new Set(history.map(entry => entry.date)).size} 天训练 · ${history.length} 条记录</span></div></section>` : '';
    let previousDate = null;
    const rows = history.map(entry => {
      const dayHeading = entry.date !== previousDate ? `<h3 class="tw-fitness-day-heading">${escape(entry.date)}</h3>` : '';
      previousDate = entry.date;
      return `${dayHeading}${recordHTML(model, entry, owner === actor)}`;
    }).join('');
    const actionFilter = exercisePicker({ id: 'tw-fitness-exercise-filter', label: '查看动作', classes: 'tw-fitness-filter',
      options: exerciseSelectOptions(choices, exerciseId, false, '全部动作'), allowEmpty: true });
    return `${heading('每一次，都有记录', actor, owner)}<div class="tw-fitness-toolbar"><div class="tw-fitness-history-filters">${actionFilter}<label class="tw-fitness-filter tw-fitness-location-filter" for="tw-fitness-location-filter"><span class="tw-label">健身地点</span><select id="tw-fitness-location-filter"><option value=""${locationSelected ? '' : ' selected'}>全部地点</option>${locations.map(item => `<option value="${escape(locationFilterValue(item))}"${locationSelected && item === location ? ' selected' : ''}>${escape(locationLabel(item))}</option>`).join('')}</select></label></div>${button('fitness-new', '＋ 记录训练', `${selected && !selected.deleted ? ` data-exercise-id="${escape(selected.id)}"` : ''}${locationSelected ? ` data-location-filter="${escape(locationFilterValue(location))}"` : ''}`, 'tw-button tw-primary')}</div>${selected ? `<p class="tw-fitness-footnote">${escape(selected.name)}${selected.deleted ? ' · 动作已移除，历史仍可查看。' : ''}</p>` : ''}${metrics}<section class="tw-fitness-history-list" aria-label="训练历史">${history.length ? rows : empty('还没有训练历史', locationSelected ? '这个地点的训练记录会显示在这里。' : exerciseId ? '这个动作的每次训练，会按时间保存在这里。' : '记录第一条训练后，就能查看动作表现和变化。')}</section>${exerciseId && history.length ? '<p class="tw-fitness-footnote">只与同一地点的前次训练比较。请结合组数、次数和动作标准一起参考；训练量只统计记录的负重。</p>' : ''}`;
  }
  function calendarSportsHTML(model, actor, date, today) {
    const sports = CalendarSports.entries(model, actor).filter(row => row.date === date);
    const items = sports.map(row => `<li class="tw-calendar-sport-row" data-calendar-sport="${escape(row.id)}">
      <div><p class="tw-label">${escape(CalendarSports.label(row.kind))}</p><h4>${escape(row.title)}</h4></div>
      ${CalendarSports.detailHTML(row, { today, showKind: false, showStrengthLink: false })}
    </li>`).join('');
    return `<section class="tw-fitness-sports" aria-label="日历运动记录">
      <h3>日历运动</h3>
      ${items ? `<ul class="tw-fitness-panel tw-calendar-sport-list">${items}</ul>` : '<p class="tw-fitness-panel tw-calendar-sport-empty">当天暂无日历运动。可在「安排与愿望」里标记日程。</p>'}
    </section>`;
  }
  function html(model, options = {}) {
    const tabs = [
      { key: 'daily', label: '每日训练', render: dailyHTML },
      { key: 'templates', label: '训练模板', render: templatesHTML },
      { key: 'exercises', label: '动作库', render: exercisesHTML },
      { key: 'history', label: '训练历史', render: historyHTML }
    ];
    const current = tabs.find(tab => tab.key === options.view) || tabs[0];
    return `<section class="tw-fitness" aria-labelledby="tw-fitness-heading"><nav class="tw-fitness-tabs" aria-label="运动功能">${tabs.map(tab => `<button type="button" data-action="fitness-view" data-view="${tab.key}" aria-pressed="${current === tab}">${tab.label}</button>`).join('')}</nav>${current.render(model, options)}</section>`;
  }
  function boundedNumber(value, label, min, max, integer = false) {
    if (value == null || String(value).trim() === '') throw new Error(`请填写${label}。`);
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < min || parsed > max || (integer && !Number.isInteger(parsed))) throw new Error(`${label}须为 ${min}–${max} 的${integer ? '整数' : '有效数字'}。`);
    if (!integer && Math.abs(parsed * 1000 - Math.round(parsed * 1000)) > 1e-7) throw new Error(`${label}最多保留 3 位小数。`);
    return Object.is(parsed, -0) ? 0 : Math.round(parsed * 1000) / 1000;
  }
  function text(value, label, max, required = false) {
    if (value === undefined && !required) return '';
    if (typeof value !== 'string' || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) throw new Error(`请填写有效的${label}。`);
    const result = value.trim();
    if ((required && !result) || result.length > max) throw new Error(required ? `${label}须为 1–${max} 字。` : `${label}最多 ${max} 字。`);
    return result;
  }
  function readLocation(value) {
    if (typeof value !== 'string' || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value) || value.trim().length > 80) throw new Error('健身地点须为不超过 80 字的单行文字，可留空。');
    return value.trim();
  }
  function draftSets(values) {
    const keys = Object.keys(values || {}).filter(key => /^(?:weight|reps)\d+$/.test(key));
    if (!keys.length) return normalizeSets(values);
    const indexes = [...new Set(keys.map(key => Number(key.replace(/^(?:weight|reps)/, ''))))].sort((a, b) => a - b);
    if (indexes.length > 100 || indexes.some((index, position) => index !== position)) throw new Error('训练组须从第 1 组连续填写，最多 100 组。');
    return indexes.map(index => ({ weight: values[`weight${index}`] === undefined ? '' : values[`weight${index}`], reps: values[`reps${index}`] === undefined ? '' : values[`reps${index}`] }));
  }
  function readSets(values) {
    const numbered = Object.keys(values || {}).some(key => /^(?:weight|reps)\d+$/.test(key));
    // Legacy numeric sets are expanded only for display, never submitted by a new form.
    if (!numbered && !Array.isArray(values && values.sets)) throw new Error('请至少填写一组训练。');
    const sets = draftSets(values);
    if (sets.length < 1 || sets.length > 100) throw new Error('每次训练须填写 1–100 组。');
    return sets.map((set, index) => ({ weight: boundedNumber(set.weight, `第 ${index + 1} 组重量`, 0, 10000), reps: boundedNumber(set.reps, `第 ${index + 1} 组次数`, 1, 1000, true) }));
  }
  function setRowsHTML(sets) {
    const rows = Array.isArray(sets) && sets.length ? sets : [{ weight: '', reps: '' }];
    if (rows.length > 100) throw new Error('每次训练最多 100 组。');
    return rows.map((set, index) => `<div class="tw-workout-set-row" data-workout-set="${index}"><span class="tw-workout-set-number">${index + 1}</span><label class="tw-field"><span class="tw-workout-field-label">重量 / kg</span><input type="number" name="weight${index}" aria-label="第 ${index + 1} 组重量，kg" value="${escape(set.weight)}" min="0" max="10000" step="0.001" inputmode="decimal" placeholder="如 20" required></label><label class="tw-field"><span class="tw-workout-field-label">次数</span><input type="number" name="reps${index}" aria-label="第 ${index + 1} 组次数" value="${escape(set.reps)}" min="1" max="1000" step="1" inputmode="numeric" placeholder="如 10" required></label><button type="button" class="tw-button tw-quiet tw-danger" data-action="workout-remove-set" data-index="${index}" aria-label="移除第 ${index + 1} 组"${rows.length === 1 ? ' disabled' : ''}>移除</button></div>`).join('');
  }
  function readForm(values, options = {}) {
    const today = dates(options).today;
    if (!validDate(values.date) || values.date > today) throw new Error('请选择今天或更早的有效训练日期。');
    const result = { date: values.date, exerciseId: text(values.exerciseId, '健身动作', 500, true), sets: readSets(values), note: text(values.note, '备注', 500) };
    if (Object.prototype.hasOwnProperty.call(values, 'location')) result.location = readLocation(values.location);
    if (values.entryId) result.entryId = values.entryId;
    return result;
  }
  function readExerciseForm(values) {
    const result = { name: text(values.name, '动作名称', 80, true), note: text(values.note, '备注', 500) };
    if (values.exerciseId) result.exerciseId = values.exerciseId;
    return result;
  }
  function templateDraft(values) {
    const fields = Object.keys(values || {}).filter(key => /^exercise\d+$/.test(key));
    if (fields.length > templateExerciseLimit) throw new Error(`模板最多包含 ${templateExerciseLimit} 个动作。`);
    return Array.from({ length: fields.length }, (_, index) => {
      const value = values[`exercise${index}`];
      if (value === undefined) throw new Error('请按顺序选择模板动作。');
      return value;
    });
  }
  function templateRowsDraft(values) {
    return templateDraft(values).map((exerciseId, index) => {
      const sets = String(values[`targetSets${index}`] ?? '');
      const repsBySet = Array.from({ length: targetSetCount(sets) }, (_, set) => String(values[`targetRep${index}_${set}`] ?? ''));
      return { exerciseId, sets, repsBySet };
    });
  }
  function readTemplateForm(values) {
    const name = text(values.name, '模板名称', 80, true);
    if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(values.name)) throw new Error('模板名称须为单行文字。');
    const rows = templateRowsDraft(values);
    const exerciseIds = rows.map(({ exerciseId }) => text(exerciseId, '模板动作', 500, true));
    if (!exerciseIds.length) throw new Error('请选择至少一个训练动作。');
    if (exerciseIds.includes(templateNewExercise)) throw new Error('请先保存新建的动作。');
    const targets = rows.map(({ sets, repsBySet }, index) => {
      if (!sets.trim()) return null;
      const count = boundedNumber(sets, `第 ${index + 1} 个动作的目标组数`, 1, targetSetLimit, true);
      const reps = repsBySet.map((value, set) => boundedNumber(value, `第 ${index + 1} 个动作第 ${set + 1} 组的次数`, 1, targetRepLimit, true));
      return { sets: count, reps: reps[0], repsBySet: reps };
    });
    return { name, exerciseIds, targets };
  }
  function exerciseSelectOptions(exercises, selectedId = '', allowCreate = false, placeholder = '选择动作') {
    return `<option value="">${escape(placeholder)}</option>${allowCreate ? `<option value="${templateNewExercise}">＋ 新建动作</option>` : ''}${exercises.map(exercise => `<option value="${escape(exercise.id)}"${exercise.id === selectedId ? ' selected' : ''}>${escape(exercise.name)}${exercise.deletedAt || exercise.deleted ? '（已移除）' : ''}</option>`).join('')}`;
  }
  function templateTargetRepsHTML(row, reps) {
    return reps.map((rep, set) => `<label class="tw-field">第 ${set + 1} 组次数<input type="number" name="targetRep${row}_${set}" value="${escape(rep)}" min="1" max="${targetRepLimit}" step="1" inputmode="numeric" required></label>`).join('');
  }
  function templateRowsHTML(model, exerciseIds, targets = []) {
    const active = activeExercises(model);
    const selectedIds = exerciseIds.length ? exerciseIds : [''];
    return selectedIds.map((id, index) => {
      const current = resolveExercise(model, id);
      const available = id && current.deleted ? [...active, { id, name: current.name, deletedAt: true }] : active;
      const position = ` data-index="${index}"`;
      const target = targets[index];
      const reps = Array.from({ length: targetSetCount(target?.sets) }, (_, set) => target.repsBySet ? target.repsBySet[set] : target.reps);
      const picker = exercisePicker({ id: `tw-workout-template-exercise-${index}`, label: `第 ${index + 1} 个动作`,
        attributes: `name="exercise${index}" data-exercise-value="${escape(id)}"`, required: true,
        options: exerciseSelectOptions(available, id, true), alwaysValues: [templateNewExercise] });
      return `<div class="tw-workout-template-row" data-workout-drag-row>
        <div class="tw-workout-template-row-main">
          ${workoutDragHandle('template', `拖动第 ${index + 1} 个动作`, position, selectedIds.length === 1)}
          ${picker}
        </div>
        <div class="tw-workout-template-targets" role="group" aria-label="第 ${index + 1} 个动作的目标">
          <label class="tw-field">目标组数<input type="number" name="targetSets${index}" value="${escape(target?.sets)}" min="1" max="${targetSetLimit}" step="1" inputmode="numeric" placeholder="如 3"></label>
          <div class="tw-workout-template-reps" data-template-target-reps${reps.length ? '' : ' hidden'}>${templateTargetRepsHTML(index, reps)}</div>
        </div>
        <div class="tw-workout-template-actions">
          ${button('workout-template-remove', '移除', `${position} aria-label="移除第 ${index + 1} 个动作"${selectedIds.length === 1 ? ' disabled' : ''}`, 'tw-button tw-quiet tw-danger')}
        </div>
      </div>`;
    }).join('');
  }
  function templateFormHTML(model, template, options = {}) {
    const exerciseIds = options.exerciseIds || template?.exerciseIds || [''];
    const targets = options.targets || template?.targets || [];
    return `<form id="tw-workout-template-form" class="tw-form-grid">
      <label class="tw-field tw-full">模板名称<input type="text" name="name" value="${escape(template?.name || '')}" maxlength="80" placeholder="如：上肢训练" required></label>
      <p class="tw-fitness-form-help tw-full">在下拉框中选择或新建动作，按住手柄可拖动排序。填写目标组数后，即可逐组设定次数。</p>${workoutDragAccessibility('template')}
      <div id="tw-template-exercises" class="tw-workout-template-rows tw-full" role="group" aria-label="模板动作顺序">${templateRowsHTML(model, exerciseIds, targets)}</div>
      ${button('workout-template-add', '＋ 添加一行', `${exerciseIds.length >= templateExerciseLimit ? ' disabled' : ''}`, 'tw-button tw-full')}
      <div class="tw-form-actions tw-full"><button type="submit" class="tw-button tw-primary">保存模板</button></div>
      <p class="tw-error tw-full" id="tw-form-error" role="alert" hidden></p>
    </form>`;
  }
  function planReplaceFormHTML(model, item) {
    const choices = activeExercises(model).filter(exercise => exercise.id !== item.exerciseId);
    const current = resolveExercise(model, item.exerciseId, item.exerciseSnapshot);
    const picker = exercisePicker({ id: 'tw-workout-replacement-exercise', label: '替换为', classes: 'tw-full',
      attributes: 'name="exerciseId"', required: true, disabled: choices.length === 0, options: exerciseSelectOptions(choices) });
    return `<form id="tw-workout-plan-replace-form" class="tw-form-grid">
      <p class="tw-workout-current-exercise tw-full">当前动作 <strong>${escape(current.name)}</strong></p>
      ${picker}
      ${choices.length ? '' : '<p class="tw-fitness-form-help tw-full">动作库暂无其他动作可选。</p>'}
      <div class="tw-form-actions tw-full"><button type="submit" class="tw-button tw-primary"${choices.length ? '' : ' disabled'}>确认替换</button></div>
      <p class="tw-error tw-full" id="tw-form-error" role="alert" hidden></p>
    </form>`;
  }
  function workoutPreviewHTML(model, values, options = {}) {
    const { actor } = member(options);
    if (['A', 'B'].includes(values.owner) && values.owner !== actor) return '';
    if (!validDate(values.date) || values.date > dates(options).today) return '<span>请选择今天或更早的有效训练日期。</span>';
    if (!values.exerciseId) return '<span>选择动作后，显示上次训练记录。</span>';
    const location = dayLocation(model, actor, values.date);
    const last = latestEntry(model, actor, values.exerciseId, { beforeDate: values.date, excludeId: options.excludeId, location });
    let current = '';
    try {
      const record = readForm(values, options);
      current = `<p>本次 ${record.sets.length} 组 · 训练量 ${escape(format(volume(record)))} kg${record.sets.every(set => set.weight === 0) ? ' · 自重训练' : ''}</p>`;
    } catch (_) { /* Keep the last performance visible while the user fills the form. */ }
    return `<span>${last ? `同地点上次 · ${escape(last.date)}` : '这个动作在该地点还没有更早的记录'}</span>${locationHTML(location)}${last ? performanceHTML(last) : ''}${current}`;
  }
  function formHTML(entry, options = {}) {
    const { actor } = member(options);
    if (entry && ['A', 'B'].includes(entry.owner) && entry.owner !== actor) return '';
    const { date, today } = dates({ ...options, date: entry && entry.date || options.date });
    const model = options.model || { exercises: options.exercises || [] }, exerciseList = options.exercises || list(model, 'exercises');
    const original = entry || {}, exerciseId = original.exerciseId || options.exerciseId || '';
    const location = dayLocation(model, actor, date);
    const last = !entry && exerciseId ? latestEntry(model, actor, exerciseId, { beforeDate: date, location }) : null;
    const restored = draftSets(original), recalled = normalizeSets(last);
    const target = options.planItemId ? options.target : null;
    const plannedReps = targetRepetitions(target);
    let sets = restored.length ? restored : recalled;
    if (!restored.length && plannedReps) sets = plannedReps.map((reps, index) => ({ weight: recalled[index]?.weight ?? '', reps }));
    if (!sets.length) sets = [{ weight: '', reps: '' }];
    const values = { ...original, date, exerciseId, sets };
    delete values.location;
    const choices = exerciseList.filter(exercise => exercise && (!exercise.deletedAt || entry && exercise.id === entry.exerciseId));
    if (entry && exerciseId && !choices.some(exercise => exercise.id === exerciseId)) choices.push({ id: exerciseId, name: entry.exerciseSnapshot && entry.exerciseSnapshot.name || '历史动作', deletedAt: true });
    const exerciseField = options.planItemId
      ? `<div class="tw-field tw-full">健身动作<input type="hidden" name="exerciseId" value="${escape(exerciseId)}"><strong class="tw-workout-planned-value">${escape(choices.find(exercise => exercise.id === exerciseId)?.name || '')}</strong></div>`
      : exercisePicker({ id: 'tw-workout-exercise', label: '健身动作', classes: 'tw-full', attributes: 'name="exerciseId"', required: true,
        options: exerciseSelectOptions(choices, exerciseId),
        action: button('workout-new-exercise', '＋ 新建动作') });
    const dateField = options.planItemId
      ? `<div class="tw-field tw-full">训练日期<input type="hidden" name="date" value="${escape(date)}"><time class="tw-workout-planned-value" datetime="${escape(date)}">${escape(date)}</time></div>`
      : `<label class="tw-field tw-full">训练日期<input type="date" name="date" value="${escape(date)}" min="1900-01-01" max="${escape(today)}" required></label>`;
    return `<form id="tw-workout-form" class="tw-form-grid">${entry && entry.id ? `<input type="hidden" name="entryId" value="${escape(entry.id)}">` : ''}${exerciseField}<div class="tw-workout-day-field tw-full"><span class="tw-label">当天训练地点</span><span id="tw-workout-day-location">${escape(location || '未设置当天地点')}</span><span class="tw-fitness-form-help">当天所有动作共用此地点，在每日训练中统一设置。</span></div>${dateField}<div class="tw-workout-section-label tw-full">每组完成情况${targetHTML(target)}</div><div class="tw-workout-sets-heading tw-full" aria-hidden="true"><span>组</span><span>重量 / kg</span><span>次数</span><span></span></div><div id="tw-workout-sets" class="tw-workout-sets tw-full" role="group" aria-label="各组重量和次数">${setRowsHTML(sets)}</div><button type="button" class="tw-button tw-workout-add-set tw-full" data-action="workout-add-set"${sets.length >= 100 ? ' disabled' : ''}>＋ 添加一组</button><div id="tw-workout-preview" class="tw-fitness-form-preview tw-full" role="status" aria-live="polite">${workoutPreviewHTML(model, values, { actor, today, excludeId: entry && entry.id })}</div><p class="tw-fitness-form-help tw-full">每组可以填写不同的重量和次数。自重训练填 0 kg。</p><label class="tw-field tw-full">备注（可选）<textarea name="note" maxlength="500" rows="2" placeholder="器械设置、动作感受…">${escape(original.note || '')}</textarea></label><div class="tw-form-actions tw-full"><button type="submit" class="tw-button tw-primary">保存训练记录</button></div><p class="tw-error tw-full" id="tw-form-error" role="alert" hidden></p></form>`;
  }
  function dayFormHTML(model, options = {}) {
    const { actor } = member(options), { date } = dates(options);
    const location = dayLocation(model, actor, date), locations = locationChoices(model, actor).filter(Boolean);
    return `<form id="tw-workout-day-form" class="tw-form-grid"><input type="hidden" name="date" value="${escape(date)}"><p class="tw-workout-day-date tw-full">${escape(date)}</p><label class="tw-field tw-full">当天训练地点（选填）<input type="text" name="location" value="${escape(location)}" maxlength="80" list="tw-workout-day-locations" placeholder="如：公司健身房、家里" autocomplete="off"><datalist id="tw-workout-day-locations">${locations.map(item => `<option value="${escape(item)}"></option>`).join('')}</datalist></label><p class="tw-fitness-form-help tw-full">保存后会同步当天所有动作的地点，重量和次数保持原样。留空表示未标记地点。</p><div class="tw-form-actions tw-full"><button type="submit" class="tw-button tw-primary">保存当天地点</button></div><p class="tw-error tw-full" id="tw-form-error" role="alert" hidden></p></form>`;
  }
  function readDayForm(values, options = {}) {
    const today = dates(options).today;
    if (!validDate(values.date) || values.date > today) throw new Error('请选择今天或更早的有效训练日期。');
    return { date: values.date, location: readLocation(values.location) };
  }
  function exerciseFormHTML(exercise) {
    return `<form id="tw-exercise-form" class="tw-form-grid">${exercise ? `<input type="hidden" name="exerciseId" value="${escape(exercise.id)}">` : ''}<label class="tw-field tw-full">动作名称<input type="text" name="name" value="${escape(exercise && exercise.name || '')}" maxlength="80" placeholder="如：杠铃深蹲、坐姿划船" required></label><label class="tw-field tw-full">备注（可选）<textarea name="note" maxlength="500" rows="3" placeholder="器械、握距、座椅档位等">${escape(exercise && exercise.note || '')}</textarea></label><p class="tw-fitness-form-help tw-full">动作双方共同使用。历史记录保留训练时的动作名称。</p><div class="tw-form-actions tw-full"><button type="submit" class="tw-button tw-primary">保存动作</button></div><p class="tw-error tw-full" id="tw-form-error" role="alert" hidden></p></form>`;
  }

  return { html, formHTML, exerciseFormHTML, readForm, readExerciseForm, validDate, latestEntry, performance, performanceHTML, volume, workoutPreviewHTML, normalizeSets, setRowsHTML, readSets, draftSets, entryLocation, locationFilterValue, locationFromFilterValue, dayLocation, dayLocationConflict, dayFormHTML, readDayForm, templateFor, planFor, planItemEntry, templateExerciseLimit, templateNewExercise, templateDraft, templateRowsDraft, readTemplateForm, templateRowsHTML, templateTargetRepsHTML, templateFormHTML, planReplaceFormHTML };
});
