(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./searchable-select.js'));
  else if (root) root.PlannerTodos = factory(root.PlannerSearchableSelect);
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this, function (SearchableSelect) {
  'use strict';

  const escape = value => String(value == null ? '' : value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const shanghaiClock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const shanghaiDate = time => new Date(time + 8 * 3_600_000).toISOString().slice(0, 10);
  const minute = 60_000, hour = 60 * minute;
  const shortPauseLimit = 30 * minute;
  const startClock = '(?:[01][0-9]|2[0-3]):[0-5][0-9]';
  const endClock = `(?:${startClock}|24:00)`;
  const validBreakStart = new RegExp(`^${startClock}$`), validBreakEnd = new RegExp(`^${endClock}$`);
  const newEventChoice = '+new';
  const keepEventChoice = '+keep';
  const defaultSlotCount = 4;
  const eventTagLabels = new Map([
    ['work', '工作'], ['life', '生活'], ['learning', '学习'], ['organizing', '整理'], ['sport', '运动'],
  ]);
  const communications = {
    meeting: { section: 'meetings', label: '会议', pending: '待完成', done: '更早的已完成会议', finish: '完成会议', reopen: '恢复会议', edit: '编辑说明' },
    notice: { section: 'notices', label: '周知', pending: '待周知', done: '已周知', finish: '标记已周知', reopen: '恢复待周知', edit: '编辑内容' },
  };
  function entries(model, actor) {
    return (Array.isArray(model && model.todos) ? model.todos : []).filter(todo => todo && !todo.deletedAt && todo.owner === actor);
  }
  function meetingEntries(model, actor) {
    const todos = entries(model, actor);
    const sources = new Map(todos.filter(todo => todo.meetingId).map(todo => [todo.id, todo]));
    const own = (Array.isArray(model?.todoMeetings) ? model.todoMeetings : []).filter(meeting => meeting && meeting.owner === actor);
    const canonicalIds = new Set(own.map(meeting => meeting.id));
    const canonicalSources = new Set(own.map(meeting => meeting.sourceTodoId).filter(Boolean));
    const meetings = own.filter(meeting => !meeting.deletedAt);
    for (const todo of todos) {
      const communication = todo.communication;
      if (communication?.kind !== 'meeting' || canonicalIds.has(todo.id) || canonicalIds.has(todo.meetingId) || canonicalSources.has(todo.id)) continue;
      const { description, createdAt, completedAt, meetingTime } = communication;
      meetings.push({
        id: todo.id, owner: actor, title: todo.title, description, createdAt, updatedAt: communication.updatedAt ?? todo.updatedAt ?? createdAt,
        sourceTodoId: todo.id, eventId: todo.eventId, completedAt, meetingTime,
      });
    }
    return meetings.map(meeting => {
      const source = sources.get(meeting.sourceTodoId);
      // Older saves could store the association only on the source task.
      if (meeting.eventId === undefined && source?.meetingId === meeting.id && source.eventId !== undefined) {
        meeting = { ...meeting, eventId: source.eventId };
      }
      if (!meeting.completedAt || !recordedMeetingRange(meeting) || meeting.completedAt === meeting.meetingTime.endAt) return meeting;
      return { ...meeting, completedAt: meeting.meetingTime.endAt };
    });
  }
  function findMeeting(model, actor, id) { return meetingEntries(model, actor).find(meeting => meeting.id === id) || null; }
  function completionTime(record) {
    const time = Date.parse(record.completedAt);
    return Number.isFinite(time) ? time : -Infinity;
  }
  function completedRecords(todos, meetings) {
    return [
      ...todos.filter(todo => todo.completed).map(record => ({ record, finished: completionTime(record) })),
      ...meetings.map(record => ({ record, finished: completionTime(record), meeting: true })).filter(item => Number.isFinite(item.finished)),
    ];
  }
  function find(model, actor, id) { return entries(model, actor).find(todo => todo.id === id) || null; }
  function isPaused(todo) {
    const latest = todo?.pausePeriods?.at(-1);
    return Boolean(latest && latest.endAt === undefined);
  }
  function pauseRange({ startAt, endAt }) {
    const start = Date.parse(startAt), end = endAt === undefined ? Infinity : Date.parse(endAt);
    return { start, end, short: end - start <= shortPauseLimit };
  }
  function timelinePauses(todo, start, end) {
    return (todo.pausePeriods || []).map(pauseRange).filter(period => !period.short && period.start < end && period.end > start);
  }
  function canMergePauses(todo, index) {
    const first = todo?.pausePeriods?.[index], second = todo?.pausePeriods?.[index + 1];
    return Boolean(first?.endAt && second && Date.parse(first.endAt) <= Date.parse(second.startAt) &&
      !pauseRange(first).short && !pauseRange(second).short);
  }
  function recordedMeetingRange(meeting) {
    const { meetingTime } = meeting;
    if (!meetingTime) return null;
    const start = Date.parse(meetingTime.startAt), end = Date.parse(meetingTime.endAt);
    return start < end ? { start, end } : null;
  }
  function eventEntries(model, actor) {
    return (model?.todoEvents || []).filter(event => event.owner === actor);
  }
  function eventPaths(events) {
    const byId = new Map(events.map(event => [event.id, event]));
    return new Map(events.map(event => {
      const seen = new Set(), parts = [];
      let node = event;
      for (; node && !seen.has(node.id) && parts.length < 4; node = byId.get(node.parentId)) {
        seen.add(node.id);
        if (!node.deletedAt || node === event) parts.push(node.title);
      }
      if (node && !seen.has(node.id)) parts.push('…');
      return [event.id, parts.reverse().join(' / ')];
    }));
  }
  function eventTagLabel(tag) {
    return eventTagLabels.get(tag) ?? eventTagLabels.get('work');
  }
  function eventTagFieldHTML(tag) {
    const selected = eventTagLabels.has(tag) ? tag : 'work';
    const options = [...eventTagLabels].map(([key, label]) => `<option value="${key === 'work' ? '' : key}"${key === selected ? ' selected' : ''}>${key === 'work' ? `${label}（默认）` : label}</option>`).join('');
    return `<label class="tw-field tw-full">事件标签<select name="tag">${options}</select></label>`;
  }
  function eventTags(events) {
    const byId = new Map(events.map(event => [event.id, event]));
    const tags = new Map();
    for (const event of events) {
      if (tags.has(event.id)) continue;
      const path = new Set();
      let tag = 'work';
      let current = event;
      while (current && !path.has(current.id)) {
        if (tags.has(current.id)) {
          tag = tags.get(current.id);
          break;
        }
        path.add(current.id);
        if (!current.parentId) {
          if (eventTagLabels.has(current.tag)) tag = current.tag;
          break;
        }
        const parent = byId.get(current.parentId);
        current = parent?.owner === event.owner ? parent : undefined;
      }
      for (const id of path) tags.set(id, tag);
    }
    return tags;
  }
  function eventFields(model, actor, eventId, suffix = '') {
    const ownEvents = eventEntries(model, actor);
    const labels = eventPaths(ownEvents);
    const ended = ownEvents.find(event => event.id === eventId && event.endedAt);
    const events = ownEvents.filter(event => !event.endedAt && (!event.deletedAt || event.id === eventId));
    return `<div class="tw-todo-event-fields tw-full">
      ${ended ? `<p class="tw-note">当前关联：${escape(labels.get(ended.id))}（${ended.deletedAt ? '已删除' : '已结束'}）</p>` : ''}
      <label class="tw-field">事件（选填）<select name="eventId${escape(suffix)}" data-todo-event-select><option value="">不关联事件</option>${ended ? `<option value="${keepEventChoice}" selected>保留当前关联</option>` : ''}${events.map(event => `<option value="${escape(event.id)}"${event.id === eventId ? ' selected' : ''}>${escape(labels.get(event.id))}${event.deletedAt ? '（已删除）' : ''}</option>`).join('')}<option value="${newEventChoice}" data-todo-new-event>＋ 新建事件</option></select></label>
      <label class="tw-field tw-todo-event-new" hidden>新事件名称<input name="eventTitle${escape(suffix)}" maxlength="60" autocomplete="off" disabled></label>
    </div>`;
  }
  function eventParentFormHTML(model, actor, event) {
    const events = eventEntries(model, actor);
    const children = new Map();
    for (const candidate of events) {
      if (!candidate.parentId) continue;
      if (!children.has(candidate.parentId)) children.set(candidate.parentId, []);
      children.get(candidate.parentId).push(candidate.id);
    }
    const descendants = new Set(event ? [event.id] : []);
    for (const id of descendants) {
      for (const child of children.get(id) || []) descendants.add(child);
    }
    const labels = eventPaths(events);
    const endedParent = events.find(candidate => candidate.id === event?.parentId && candidate.endedAt);
    const parents = events.filter(candidate => !candidate.endedAt && !descendants.has(candidate.id) && (!candidate.deletedAt || candidate.id === event?.parentId))
      .sort((left, right) => labels.get(left.id).localeCompare(labels.get(right.id), 'zh-CN'));
    return `<form id="${event ? 'tw-todo-event-parent-form' : 'tw-todo-event-create-form'}">
      ${event ? `<p class="tw-todo-next-context">${escape(event.title)}</p>` : ''}
      <div class="tw-form-grid">
        ${event ? '' : '<label class="tw-field tw-full">事件名称<input name="title" maxlength="60" autocomplete="off" required></label>'}
        ${endedParent ? `<p class="tw-note tw-full">当前上级：${escape(labels.get(endedParent.id))}（${endedParent.deletedAt ? '已删除' : '已结束'}）</p>` : ''}
        ${parents.length ? '<label class="tw-field tw-full">搜索上级事件<input type="search" data-todo-event-parent-search placeholder="输入事件名称" autocomplete="off"></label>' : ''}
        <label class="tw-field tw-full">${event ? '上级事件' : '上级事件（选填）'}<select name="parentId">
          <option value="">无上级（顶层）</option>
          ${endedParent ? `<option value="${keepEventChoice}" data-keep-current-event selected>保留当前上级</option>` : ''}
          ${parents.map(parent => `<option value="${escape(parent.id)}"${parent.id === event?.parentId ? ' selected' : ''}>${escape(labels.get(parent.id))}${parent.deletedAt ? '（已删除）' : ''}</option>`).join('')}
        </select></label>
        ${event ? '' : `<div class="tw-full" data-todo-event-tag-field>${eventTagFieldHTML()}</div><p class="tw-label tw-full" data-todo-inherited-event-tag hidden></p>`}
      </div>
      <p class="tw-note" data-todo-event-parent-results role="status" hidden></p>
      <p id="tw-form-error" class="tw-error" role="alert" hidden></p>
      <div class="tw-form-actions"><button type="submit" class="tw-button tw-primary">${event ? '保存上级事件' : '创建事件'}</button><button type="button" class="tw-button tw-quiet" data-action="close">取消</button></div>
    </form>`;
  }
  function readEvent(values, previousEventId) {
    if (values.eventId === undefined || values.eventId === keepEventChoice || values.eventId === (previousEventId || '')) return {};
    if (values.eventId !== newEventChoice) return { eventId: values.eventId || null };
    return { eventTitle: readEventTitle(values.eventTitle) };
  }
  function readEventTitle(value) {
    const eventTitle = String(value ?? '').trim();
    if (!eventTitle || eventTitle.length > 60) throw new Error('请填写 1 至 60 字的事件名称。');
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(eventTitle)) throw new Error('事件名称包含无效字符。');
    return eventTitle;
  }
  function weightFor(todo) {
    const weight = todo.weight ?? 1;
    if (!Number.isInteger(weight) || weight < 1 || weight > 100) throw new Error('抽取权重需要是 1 至 100 的整数。');
    return weight;
  }
  function choose(model, actor, previousId, random = Math.random, excludeIds = []) {
    // Keep the previousId argument for existing callers. Every draw is independent,
    // so the previous choice remains eligible at its full configured weight.
    const excluded = new Set(Array.isArray(excludeIds) ? excludeIds : []);
    const candidates = entries(model, actor).filter(todo => !todo.completed && !excluded.has(todo.id));
    if (!candidates.length) return null;
    const weights = candidates.map(weightFor), total = weights.reduce((sum, weight) => sum + weight, 0);
    const sample = random();
    if (typeof sample !== 'number' || !Number.isFinite(sample) || sample < 0 || sample >= 1) throw new Error('随机数需要在 0 到 1 之间。');
    const target = sample * total;
    let cumulative = 0;
    for (let index = 0; index < candidates.length; index++) {
      cumulative += weights[index];
      if (target < cumulative) return candidates[index];
    }
    return candidates[candidates.length - 1];
  }
  function button(action, label, id, style = 'tw-button tw-quiet', extra = '') {
    return `<button type="button" class="${style}" data-action="${action}"${id ? ` data-id="${escape(id)}"` : ''}${extra}>${label}</button>`;
  }
  function desktopLink(options) {
    return typeof options.desktopHref==='string' && /^togethertodo(?:-demo)?:\/\/open\?url=/.test(options.desktopHref)
      ? `<a class="tw-button tw-todo-launch" role="button" data-action="todo-widget-link" href="${escape(options.desktopHref)}"><svg viewBox="0 0 20 20" width="17" height="17" fill="none" aria-hidden="true"><rect x="3" y="6" width="11" height="11" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M7 3h8a2 2 0 0 1 2 2v8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg><span>桌面浮窗</span></a>`
      : button('todo-widget', '桌面浮窗', '', 'tw-button');
  }
  function eventTagHTML(title) {
    return title ? `<span class="tw-todo-event-tag">${escape(title)}</span>` : '';
  }
  function conversionButtons(todo) {
    if (todo.communication || todo.meetingId) return '';
    return button('todo-to-meeting', '转会议', todo.id, 'tw-button tw-quiet', ` aria-label="转会议：${escape(todo.title)}"`) +
      button('todo-to-notice', '转周知', todo.id, 'tw-button tw-quiet', ` aria-label="转周知：${escape(todo.title)}"`);
  }
  function canDeleteTodo(todo) {
    return Boolean(todo && !todo.communication && !todo.meetingId && (todo.completed || !todo.startedAt));
  }
  function taskActions(todo) {
    const converted = todo.communication || todo.meetingId;
    const toggleLabel = todo.completed ? '恢复待办' : '完成';
    return `<div class="tw-todo-actions">
      ${converted ? '' : button('todo-toggle', toggleLabel, todo.id, 'tw-button', ` aria-label="${toggleLabel}：${escape(todo.title)}"`)}
      ${conversionButtons(todo)}${button('todo-edit', '编辑', todo.id)}
      ${todo.completed && todo.startedAt ? button('todo-adjust-start', todo.pausePeriods?.length ? '调整任务时间' : '调整开始时间', todo.id) : ''}
      ${canDeleteTodo(todo) ? button('todo-delete', '删除', todo.id, 'tw-button tw-quiet tw-danger') : ''}
    </div>`;
  }
  function communicationStatusHTML(todo) {
    const convertedTo = todo.meetingId || todo.communication?.kind === 'meeting' ? '会议' : todo.communication?.kind === 'notice' ? '周知' : '';
    return convertedTo ? `<span class="tw-todo-communication-status">已转${convertedTo}</span>` : '';
  }
  function row(todo, eventTitle) {
    const finished = completionTime(todo);
    const completedAt = !todo.completed ? '' : Number.isFinite(finished)
      ? `<time class="tw-todo-completed-at" datetime="${escape(todo.completedAt)}">${shanghaiDate(finished)} ${shanghaiClock.format(finished)} 完成</time>`
      : '<span class="tw-todo-completed-at">未记录完成时间</span>';
    return `<article class="tw-todo-item${todo.completed ? ' is-completed' : ''}" data-todo-id="${escape(todo.id)}">
      <div class="tw-todo-item-main"><h4>${escape(todo.title)}</h4>${eventTagHTML(eventTitle)}<span class="tw-todo-weight">权重 ${weightFor(todo)}</span>${communicationStatusHTML(todo)}${completedAt}${todo.note ? `<p>${escape(todo.note)}</p>` : ''}</div>
      ${taskActions(todo)}
    </article>`;
  }
  const meetingLabelHTML = '<span class="tw-todo-communication-status">会议</span>';
  function completedHistoryRow({ record, finished, meeting }, eventTitle) {
    const id = meeting ? 'data-meeting-id' : 'data-todo-id';
    return `<article class="tw-todo-history-row" ${id}="${escape(record.id)}">
      ${Number.isFinite(finished) ? `<time class="tw-todo-history-time" datetime="${escape(record.completedAt)}">${shanghaiClock.format(finished)}</time>` : ''}
      <div class="tw-todo-history-entry">
        <div class="tw-todo-history-title"><h4>${escape(record.title)}</h4>${eventTagHTML(eventTitle)}${meeting ? meetingLabelHTML : communicationStatusHTML(record)}</div>
        ${!meeting && record.note ? `<p class="tw-todo-history-note">${escape(record.note)}</p>` : ''}
      </div>
    </article>`;
  }
  function completedTodoTimeline(completed, model, actor, openCompletedDays) {
    const eventTitles = new Map(eventEntries(model, actor).map(event => [event.id, event.title]));
    const days = new Map();
    for (const item of completed) {
      const { finished } = item;
      const date = Number.isFinite(finished) ? shanghaiDate(finished) : '';
      if (!days.has(date)) days.set(date, []);
      days.get(date).push(item);
    }
    const sortedDays = [...days.keys()].filter(Boolean).sort((left, right) => right.localeCompare(left));
    const defaultDay = sortedDays[0] ?? '';
    if (days.has('')) sortedDays.push('');
    return `<div class="tw-todo-history">${sortedDays.map(date => {
      const items = days.get(date).sort((left, right) => left.finished - right.finished || 0);
      const expanded = openCompletedDays === undefined ? date === defaultDay : openCompletedDays.has(date);
      return `<details class="tw-todo-history-day" data-completed-day="${date}"${expanded ? ' open' : ''}>
        <summary class="tw-todo-history-date">${date ? `<time datetime="${date}">${date}</time>` : '未记录完成时间'} <span class="tw-todo-history-count">${items.length} 件</span></summary>
        ${items.map(item => completedHistoryRow(item, eventTitles.get(item.record.eventId))).join('')}
      </details>`;
    }).join('')}</div>`;
  }
  function communicationRow(record, eventTitle, kind, labels) {
    const { id, title, completedAt, description, meetingTime } = record;
    const meeting = kind === 'meeting';
    const toggleLabel = completedAt ? labels.reopen : labels.finish;
    const range = meeting ? recordedMeetingRange(record) : null;
    const stamp = (value, time, showDate = true) => `<time datetime="${escape(value)}">${showDate ? `${shanghaiDate(time)} ` : ''}${shanghaiClock.format(time)}</time>`;
    const crossDay = range && shanghaiDate(range.start) !== shanghaiDate(range.end);
    const timing = meeting ? `<p class="tw-todo-meeting-time">${range ? `${stamp(meetingTime.startAt, range.start)} – ${stamp(meetingTime.endAt, range.end, crossDay)} · ${durationLabel(range.end - range.start)}` : '未标注会议时间'}</p>` : '';
    const timeLabel = range ? '调整会议时间' : '标注会议时间';
    const editLabel = meeting ? '编辑会议' : labels.edit;
    const finished = meeting ? completionTime(record) : -Infinity;
    const completion = Number.isFinite(finished) ? `${meetingLabelHTML}${range ? '' : `<time class="tw-todo-completed-at" datetime="${escape(completedAt)}">${shanghaiDate(finished)} ${shanghaiClock.format(finished)} 完成</time>`}` : '';
    const eventLabel = meeting && !eventTitle
      ? button('todo-meeting-edit', '关联事件', id, 'tw-button tw-quiet tw-todo-meeting-event-shortcut', ` data-meeting-event-shortcut aria-label="关联事件：${escape(title)}"`)
      : eventTagHTML(eventTitle);
    return `<article class="tw-todo-item tw-todo-communication" data-communication-id="${escape(id)}"${meeting ? ` data-meeting-id="${escape(id)}"` : ''}>
      <div class="tw-todo-item-main"><h4>${escape(title)}</h4>${eventLabel}${completion}${timing}${description ? `<p>${escape(description)}</p>` : ''}</div>
      <div class="tw-todo-actions">
        ${meeting ? button('todo-meeting-time', timeLabel, id, 'tw-button tw-quiet', ` aria-label="${timeLabel}：${escape(title)}"`) : ''}
        ${button(meeting ? 'todo-meeting-toggle' : 'todo-communication-toggle', toggleLabel, id, completedAt ? 'tw-button tw-quiet' : 'tw-button', ` aria-label="${toggleLabel}：${escape(title)}"`)}
        ${button(meeting ? 'todo-meeting-edit' : 'todo-communication-edit', editLabel, id, 'tw-button tw-quiet', ` aria-label="${editLabel}：${escape(title)}"`)}
        ${meeting && completedAt ? button('todo-meeting-next', '下一步待办', id, 'tw-button tw-quiet', ` aria-label="下一步待办：${escape(title)}"`) : ''}
        ${meeting ? button('todo-meeting-delete', '删除', id, 'tw-button tw-quiet tw-danger', ` aria-label="删除会议：${escape(title)}"`) : ''}
      </div>
    </article>`;
  }
  function communicationSection(records, eventTitles, kind) {
    const labels = communications[kind];
    const meeting = kind === 'meeting';
    const pending = records.filter(record => !record.completedAt)
      .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));
    const completed = meeting ? [] : records.filter(record => record.completedAt)
      .sort((left, right) => Date.parse(right.completedAt) - Date.parse(left.completedAt));
    const render = record => communicationRow(record, eventTitles.get(record.eventId), kind, labels);
    const section = `tw-todo-${labels.section}`;
    const empty = meeting ? '暂无待完成会议。' : completed.length ? `暂无${labels.pending}事项。` : `从待办点击「转${labels.label}」添加。`;
    return `<section class="tw-todo-communication-section" id="${section}" aria-labelledby="${section}-heading">
      <header class="tw-todo-communication-heading"><h3 id="${section}-heading" tabindex="-1">${labels.label}${pending.length ? ` <span>${pending.length} 件${labels.pending}</span>` : ''}</h3>
        ${meeting ? button('todo-meeting-add', '新建会议', '', 'tw-button') : ''}</header>
      ${pending.length ? `<div class="tw-todo-communication-list">${pending.map(render).join('')}</div>` : `<p class="tw-todo-communication-empty">${empty}</p>`}
      ${completed.length ? `<details class="tw-todo-communication-completed" data-todo-communication-completed="${kind}"><summary>${labels.done} · ${completed.length} 件</summary>${completed.map(render).join('')}</details>` : ''}
    </section>`;
  }
  function reflectionForm(compact) {
    const attributes = 'id="tw-reflection-text" name="content" maxlength="1000" required';
    return `<form id="tw-reflection-form" class="tw-reflection-form">${compact
      ? `<input type="text" ${attributes} aria-label="随手记，回车保存" placeholder="随手记… 回车保存" autocomplete="off">`
      : `<textarea ${attributes} rows="2" aria-label="随手记内容" placeholder="记下工作或生活里的一个想法…"></textarea><button type="submit" class="tw-button">记下</button>`}</form>`;
  }
  function reflectionRows(reflections, includeDate = false) {
    return `<ol class="tw-reflection-rows">${reflections.map(entry => {
      const timestamp = Date.parse(entry.createdAt);
      const clock = shanghaiClock.format(timestamp);
      return `<li><time datetime="${escape(entry.createdAt)}">${includeDate ? `${shanghaiDate(timestamp)} ` : ''}${clock}</time><p>${escape(entry.content)}</p></li>`;
    }).join('')}</ol>`;
  }
  function normalizeSlots(model, actor, source) {
    const refs = Array.isArray(source) ? source : [];
    const unfinishedIds = new Set(entries(model, actor).filter(todo => !todo.completed).map(todo => todo.id));
    const seen = new Set();
    return Array.from({ length: Math.max(defaultSlotCount, refs.length) }, (_, index) => {
      const ref = refs[index], todoId = ref?.todoId;
      if (typeof todoId !== 'string' || !unfinishedIds.has(todoId) || seen.has(todoId)) return null;
      seen.add(todoId);
      return { todoId, ...(typeof ref.selectedAt === 'string' ? { selectedAt: ref.selectedAt } : {}) };
    });
  }
  function getSlots(model, actor) {
    const saved = model && model.todoSlots && model.todoSlots[actor];
    const legacy = model && model.todoFocus && model.todoFocus[actor];
    return normalizeSlots(model, actor, saved === undefined ? [legacy] : saved);
  }
  function slotDisplayOrder(slots, todos) {
    const byId = new Map(todos.map(todo => [todo.id, todo]));
    const groups = { running: [], paused: [], waiting: [] };
    // Empty slots display last and still accept drops from unstarted slots.
    const empty = [];
    for (const [slot, ref] of slots.entries()) {
      const todo = byId.get(ref?.todoId);
      const group = isPaused(todo) ? 'paused' : todo?.startedAt ? 'running' : 'waiting';
      const bucket = todo ? groups[group] : empty;
      bucket.push({ slot, group });
    }
    return [...groups.running, ...groups.paused, ...groups.waiting, ...empty];
  }
  function activeSlot(options, slots) {
    return Number.isInteger(options.activeSlot) ? Math.min(Math.max(options.activeSlot, 0), slots.length - 1) : 0;
  }
  function optionSlots(model, actor, options) {
    if (Array.isArray(options.slots)) return normalizeSlots(model, actor, options.slots);
    const saved = getSlots(model, actor);
    // Older render callers can still show their single selected item in slot 1.
    if (!saved.some(Boolean) && model?.todoSlots?.[actor] === undefined && options.selectedId) return normalizeSlots(model, actor, [{ todoId: options.selectedId }]);
    return saved;
  }
  function slotHTML(task, { slot, group }, position, selectedSlot, drawing, today) {
    const selected = slot === selectedSlot;
    const loading = drawing && selected;
    const todo = loading ? null : task;
    const paused = isPaused(todo);
    const startedAt = Date.parse(todo?.startedAt);
    const startDate = todo?.startedAt ? shanghaiDate(startedAt) : '';
    const startClock = todo?.startedAt ? shanghaiClock.format(startedAt) : '';
    const started = !startDate ? '' : startDate === today ? `${startClock} 开始` : `${startDate.slice(5)} ${startClock} 起`;
    const startLabel = startDate ? `${startDate} ${startClock} 开始` : '';
    const label = loading ? '抽取中' : todo ? todo.title : '选择待办';
    const slotLabel = [`第 ${position + 1} 格`, label, startLabel, paused ? '已暂停' : ''].filter(Boolean).join('，');
    const gripLabel = `拖动第 ${position + 1} 格`;
    const content = loading
      ? '<span class="tw-todo-slot-loading" role="status"><span class="tw-todo-spinner" aria-hidden="true"></span>抽取中…</span>'
      : todo ? `
        ${started ? `<time class="tw-todo-slot-time" datetime="${escape(todo.startedAt)}" title="${startLabel}">${started}</time>` : '<span class="tw-todo-slot-time" aria-hidden="true"></span>'}
        <strong class="tw-todo-slot-title">${escape(todo.title)}</strong>
        ${todo.note ? `<span class="tw-todo-slot-note">${escape(todo.note)}</span>` : ''}
        ${paused ? '<span class="tw-todo-slot-paused">已暂停</span>' : ''}
      ` : '<span class="tw-todo-slot-empty">选择待办</span>';
    return `<div class="tw-todo-slot-cell" data-slot-cell="${slot}" data-slot-position="${position}" data-slot-group="${group}">
      <button type="button" class="tw-todo-slot${selected ? ' is-active' : ''}${loading ? ' is-drawing' : ''}" data-action="todo-slot" data-slot="${slot}"${todo ? ` data-todo-id="${escape(todo.id)}"` : ''} aria-pressed="${selected}" aria-busy="${loading}" aria-label="${escape(slotLabel)}">
        ${content}
      </button>
      <button type="button" class="tw-todo-slot-handle" data-todo-drag-handle data-slot="${slot}" aria-label="${gripLabel}" aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown" title="拖动或使用方向键调整顺序"${drawing ? ' disabled' : ''}></button>
    </div>`;
  }
  function drawHTML(model, options = {}) {
    const actor = options.actor === 'B' ? 'B' : 'A';
    const today = options.reportDate ?? shanghaiDate(Date.now());
    const unfinished = entries(model, actor).filter(todo => !todo.completed);
    const tasksById = new Map(unfinished.map(todo => [todo.id, todo]));
    const drawing = options.drawing === true, compact = options.compact === true;
    const slots = optionSlots(model, actor, options), selectedIndex = activeSlot(options, slots);
    const displayOrder = slotDisplayOrder(slots, unfinished);
    const selected = tasksById.get(slots[selectedIndex]?.todoId);
    const occupied = new Set(slots.filter((_, index) => index !== selectedIndex).filter(Boolean).map(ref => ref.todoId));
    const available = unfinished.filter(todo => !occupied.has(todo.id));
    const locked = Boolean(selected?.startedAt);
    const slotUnavailable = drawing || locked;
    const addSlot = button('todo-slot-add', '增加格子', '', 'tw-button tw-quiet', drawing ? ' disabled' : '');
    const clock = compact ? restClock(model, actor, Number.isFinite(options.reportNow) ? options.reportNow : Date.now()) : null;
    const heading = compact ? `<div class="tw-todo-slot-tools">${restClockHTML(clock, clock.today, false)}${addSlot}</div>` : `<div class="tw-todo-draw-top"><div><h3 id="tw-todo-draw-heading">先挑一格，再选件事</h3><p>${unfinished.length} 件未完成待办</p></div>${addSlot}</div>`;
    const controls = [
      button('todo-random', drawing ? '<span class="tw-todo-spinner" aria-hidden="true"></span>抽取中…' : '随机给这格', '', 'tw-button tw-primary', slotUnavailable || !available.length ? ' disabled' : ''),
      button('todo-pick', '选择待办', '', 'tw-button', ` data-slot="${selectedIndex}"${slotUnavailable ? ' disabled' : ''}`),
    ];
    if (selected && !drawing) {
      if (locked) {
        controls.push(isPaused(selected)
          ? button('todo-resume', '继续', selected.id, 'tw-button tw-todo-start')
          : button('todo-pause', '暂停', selected.id, 'tw-button'));
        const label = selected.pausePeriods?.length ? '调整任务时间' : '调整开始时间';
        controls.push(button('todo-adjust-start', compact ? '改时间' : label, selected.id, 'tw-button', ` aria-label="${label}"`));
      } else controls.push(button('todo-start', '开始', selected.id, 'tw-button tw-todo-start'));
      controls.push(button('todo-toggle', '做完了', selected.id, 'tw-button'));
      controls.push(conversionButtons(selected));
      if (!compact) {
        controls.push(button('todo-edit', '编辑', selected.id, 'tw-button tw-quiet'));
        if (!locked) controls.push(button('todo-clear', '清空这格', '', 'tw-button tw-quiet', ` data-slot="${selectedIndex}"`));
      }
    }
    const hint = compact ? '没有可选待办。' : '没有可选待办；可以新增一件事，或先完成其它格的任务。';
    return `<section class="tw-todo-draw${compact ? ' tw-todo-draw-compact' : ''}" ${compact ? 'aria-label="进行中待办"' : 'aria-labelledby="tw-todo-draw-heading"'} aria-busy="${drawing}">
      ${heading}
      <div id="tw-todo-choice" class="tw-todo-grid${slots.length > defaultSlotCount ? ' has-extra-slots' : ''}" role="group" aria-label="进行中任务">${displayOrder.map((entry, position) => slotHTML(tasksById.get(slots[entry.slot]?.todoId), entry, position, selectedIndex, drawing, today)).join('')}</div>
      <div class="tw-todo-draw-controls">${controls.join('')}</div>
      ${!available.length && !drawing ? `<p class="tw-todo-draw-hint">${hint}</p>` : ''}
      ${compact ? reflectionForm(true) : ''}
      ${compact ? `<div class="tw-todo-widget-footer">${!drawing && options.canReopenFollowUp ? button('todo-next-reopen', '填写下一步', '', 'tw-button tw-quiet') : ''}${button('todo-manage', '任务管理器', '', 'tw-button tw-quiet')}</div>` : ''}
    </section>`;
  }
  function pickerHTML(model, options = {}) {
    const actor = options.actor === 'B' ? 'B' : 'A';
    const slots = optionSlots(model, actor, options), selectedIndex = activeSlot(options, slots);
    const occupied = new Set(slots.filter((_, index) => index !== selectedIndex).filter(Boolean).map(ref => ref.todoId));
    const available = entries(model, actor).filter(todo => !todo.completed && !occupied.has(todo.id)).sort((a,b) => weightFor(b) - weightFor(a));
    const currentId = slots[selectedIndex]?.todoId;
    const optionsHTML = `<option value="" disabled${currentId ? '' : ' selected'}>选择一条待办</option>${available.map(todo => `<option value="${escape(todo.id)}"${todo.id === currentId ? ' selected' : ''}>${escape(todo.title)} · 权重 ${weightFor(todo)}</option>`).join('')}`;
    const existing = available.length ? `<form id="tw-todo-pick-form" class="tw-todo-picker-line">
      <input type="hidden" name="slot" value="${selectedIndex}">
      ${SearchableSelect.html({ id: 'tw-todo-picker-choices', label: '已有待办', attributes: 'name="todoId"',
        options: optionsHTML, placeholder: '搜索或选择待办', required: true, emptyText: '没有匹配的待办。' })}
      <button type="submit" class="tw-button tw-primary">放入这格</button>
    </form>` : '';
    return `${existing}<form id="tw-todo-quick-create-form" class="tw-todo-picker-line">
      <label class="tw-field">快捷新建<input name="title" maxlength="120" placeholder="输入待办标题" autocomplete="off" required></label>
      <button type="submit" class="tw-button${available.length ? '' : ' tw-primary'}">新建并放入</button>
      <details class="tw-todo-quick-event"><summary>关联事件</summary>${eventFields(model, actor)}</details>
    </form>
    <p id="tw-form-error" class="tw-error" role="alert" hidden></p>
    <div class="tw-todo-picker-footer">${button('close', '取消')}</div>`;
  }
  function pauseHistoryHTML(todo) {
    if (!todo.pausePeriods?.length) return '';
    const visible = [], ignored = [];
    const renderTime = (value, stamp, label) =>
      `<time datetime="${escape(value)}">${shanghaiDate(stamp).slice(5)} ${shanghaiClock.format(stamp)} ${label}</time>`;
    for (const [index, period] of todo.pausePeriods.entries()) {
      const { start, end, short } = pauseRange(period);
      const finish = period.endAt
        ? renderTime(period.endAt, end, period.endAt === todo.completedAt ? '完成' : '继续')
        : '<span>尚未继续</span>';
      const identity = ` data-index="${index}" data-start="${escape(period.startAt)}"`;
      const edit = button('todo-adjust-pause', '调整', '', 'tw-button tw-quiet',
        `${identity} aria-label="调整第 ${index + 1} 段暂停记录"`);
      const remove = button('todo-remove-pause', '删除', '', 'tw-button tw-quiet tw-danger',
        `${identity} aria-label="删除第 ${index + 1} 段暂停记录"`);
      const merge = canMergePauses(todo, index) ? button('todo-merge-pauses', '合并相邻暂停', '', 'tw-button tw-quiet',
        `${identity} aria-label="合并第 ${index + 1} 段和第 ${index + 2} 段暂停记录"`) : '';
      const rows = short ? ignored : visible;
      rows.push(`<li><span>${renderTime(period.startAt, start, '暂停')}${finish}</span><div class="tw-todo-pause-actions">${edit}${remove}${merge}</div></li>`);
    }
    return `<section class="tw-todo-time-history" aria-label="暂停记录">
      ${visible.length ? `<h4>暂停记录</h4><ul>${visible.join('')}</ul>` : ''}
      ${ignored.length ? `<details class="tw-todo-short-pauses"><summary>已忽略的短暂停（${ignored.length} 段）</summary><ul>${ignored.join('')}</ul></details>` : ''}
    </section>`;
  }
  function startTimeFormHTML(todo, today) {
    const start = Date.parse(todo.startedAt);
    const limit = todo.pausePeriods?.[0]?.startAt || todo.completedAt;
    const latest = limit ? shanghaiDate(Date.parse(limit)) : today;
    return `<form id="tw-todo-start-time-form">
      <p class="tw-todo-time-caption"><strong>${escape(todo.title)}</strong><span>北京时间</span></p>
      <div class="tw-form-grid">
        <label class="tw-field">日期<input type="date" name="date" value="${shanghaiDate(start)}" min="1900-01-01" max="${escape(latest)}" required></label>
        <label class="tw-field">开始时间<input type="time" name="time" value="${shanghaiClock.format(start)}" required></label>
      </div>
      <p id="tw-form-error" class="tw-error" role="alert" hidden></p>
      <div class="tw-form-actions"><button type="submit" class="tw-button tw-primary">保存时间</button><button type="button" class="tw-button tw-quiet" data-action="close">取消</button></div>
    </form>${pauseHistoryHTML(todo)}`;
  }
  function meetingTimeFormHTML(meeting, today, { allowSkip = false, completing = false, now = Date.now() } = {}) {
    const { meetingTime } = meeting;
    const mustHaveEnded = completing || Boolean(meeting.completedAt);
    const latest = mustHaveEnded ? today : '2100-12-31';
    const fields = (prefix, value, label) => {
      const time = Date.parse(value);
      const date = Number.isFinite(time) ? shanghaiDate(time) : today;
      const clock = Number.isFinite(time) ? shanghaiClock.format(time) : completing && prefix === 'end' ? shanghaiClock.format(now) : '';
      return `<label class="tw-field">${label}日期<input type="date" name="${prefix}Date" value="${escape(date)}" min="1900-01-01" max="${escape(latest)}" required></label><label class="tw-field">${label}时间<input type="time" name="${prefix}Time" value="${clock}" required></label>`;
    };
    return `<form id="tw-todo-meeting-time-form">
      <p class="tw-todo-time-caption"><strong>${escape(meeting.title)}</strong><span>北京时间</span></p>
      <div class="tw-form-grid">${fields('start', meetingTime?.startAt, '开始')}${fields('end', meetingTime?.endAt, '结束')}</div>
      <p id="tw-form-error" class="tw-error" role="alert" hidden></p>
      <div class="tw-form-actions"><button type="submit" class="tw-button tw-primary">${completing ? '完成会议' : '保存时间'}</button>${meetingTime && !mustHaveEnded ? button('todo-meeting-time-clear', '清除时间', meeting.id) : ''}<button type="button" class="tw-button tw-quiet" data-action="close">${allowSkip ? '稍后填写' : '取消'}</button></div>
    </form>`;
  }
  function meetingFormHTML(model, actor, meeting) {
    return `<form id="tw-todo-meeting-form">
      <div class="tw-form-grid">
        <label class="tw-field tw-full">会议名称<input name="title" maxlength="120" value="${escape(meeting?.title)}" required autocomplete="off"></label>
        <label class="tw-field tw-full">会议议程（选填）<textarea name="description" maxlength="2000" rows="3">${escape(meeting?.description)}</textarea></label>
        ${eventFields(model, actor, meeting?.eventId)}
      </div>
      <p id="tw-form-error" class="tw-error" role="alert" hidden></p>
      <div class="tw-form-actions"><button type="submit" class="tw-button tw-primary">${meeting ? '保存会议' : '新建会议'}</button><button type="button" class="tw-button tw-quiet" data-action="close">取消</button></div>
    </form>`;
  }
  function pauseTimeFormHTML(todo, period, today) {
    const min = shanghaiDate(Date.parse(todo.startedAt));
    const max = todo.completedAt ? shanghaiDate(Date.parse(todo.completedAt)) : today;
    const fields = (prefix, value, label) => {
      const time = Date.parse(value);
      return `<div class="tw-form-grid"><label class="tw-field">${label}日期<input type="date" name="${prefix}Date" value="${shanghaiDate(time)}" min="${min}" max="${escape(max)}" required></label><label class="tw-field">${label}时间<input type="time" name="${prefix}Time" value="${shanghaiClock.format(time)}" required></label></div>`;
    };
    return `<form id="tw-todo-pause-time-form">
      <p class="tw-todo-time-caption"><strong>${escape(todo.title)}</strong><span>北京时间</span></p>
      ${fields('start', period.startAt, '暂停')}
      ${period.endAt ? fields('end', period.endAt, period.endAt === todo.completedAt ? '暂停结束' : '继续') : '<p class="tw-todo-pause-open">尚未继续</p>'}
      <p id="tw-form-error" class="tw-error" role="alert" hidden></p>
      <div class="tw-form-actions"><button type="submit" class="tw-button tw-primary">保存时间</button>${button('todo-time-back', '返回时间记录')}</div>
    </form>`;
  }
  function pauseOperationFormHTML(todo, index, merge) {
    const period = todo.pausePeriods[index];
    const instant = value => {
      const local = new Date(Date.parse(value) + 8 * hour).toISOString().slice(0, -1).replace('T', ' ').replace(/\.000$/, '');
      return `<time datetime="${escape(value)}">${local}</time>`;
    };
    let detail, impact;
    if (merge) {
      const next = todo.pausePeriods[index + 1];
      detail = `合并第 ${index + 1} 段和第 ${index + 2} 段暂停。`;
      impact = Date.parse(period.endAt) < Date.parse(next.startAt)
        ? `${instant(period.endAt)} 至 ${instant(next.startAt)} 之间的工作时间会改为暂停，工作耗时会重新计算。`
        : '两段暂停已相接。合并会移除中间的记录边界，工作耗时不变。';
    } else {
      detail = `第 ${index + 1} 段暂停 · ${instant(period.startAt)}${period.endAt ? ` 至 ${instant(period.endAt)}` : ' 起'}`;
      impact = !period.endAt ? '删除后，从这段暂停开始起会重新计入工作，这条待办也会继续计时。'
        : pauseRange(period).short ? '这段短暂停原先就未扣减工作耗时，删除后工作耗时不变。'
        : '删除后，这段暂停时间会重新计入工作耗时。';
    }
    return `<form id="tw-todo-pause-operation-form">
      <p class="tw-todo-time-caption"><strong>${escape(todo.title)}</strong><span>北京时间</span></p>
      <p>${detail}</p><p data-todo-pause-impact>${impact}</p>
      <p id="tw-form-error" class="tw-error" role="alert" hidden></p>
      <div class="tw-form-actions">${button('todo-time-back', '返回时间记录')}<button type="submit" class="tw-button ${merge ? 'tw-primary' : 'tw-danger'}">${merge ? '确认合并' : '确认删除'}</button></div>
    </form>`;
  }
  function completedFormHTML(today, options = {}) {
    const date = options.date ?? today;
    const dateField = (name,label,required) => `<label class="tw-field">${label}<input type="date" name="${name}" value="${escape(date)}" min="1900-01-01" max="${escape(today)}"${required ? ' required' : ''}></label>`;
    return `<form id="tw-todo-record-completed-form">
      <label class="tw-field">事项<input name="title" maxlength="120" placeholder="输入事项标题" autocomplete="off" required></label>
      <p class="tw-todo-backfill-zone">北京时间</p>
      <div class="tw-form-grid">
        ${dateField('startDate','开始日期（选填）',false)}<label class="tw-field">开始时间（选填）<input type="time" name="startTime"></label>
        ${dateField('endDate','完成日期',true)}<label class="tw-field">完成时间<input type="time" name="endTime" required></label>
        ${eventFields(options.model, options.actor)}
      </div>
      <p id="tw-form-error" class="tw-error" role="alert" hidden></p>
      <div class="tw-form-actions"><button type="submit" class="tw-button tw-primary">保存已完成事项</button><button type="button" class="tw-button tw-quiet" data-action="close">取消</button></div>
    </form>`;
  }
  function followUpEventId(model, actor, todo) {
    return eventEntries(model, actor).find(event => !event.deletedAt && !event.endedAt && event.id === todo.eventId)?.id;
  }
  function nextStepFormHTML(model, actor, todo) {
    return `<form id="tw-todo-next-step-form">
      <p class="tw-todo-next-context">完成了「${escape(todo.title)}」</p>
      <div class="tw-form-grid">
        <label class="tw-field tw-full">下一步<input name="title" maxlength="120" placeholder="输入下一步的待办标题" autocomplete="off" required></label>
        ${eventFields(model, actor, followUpEventId(model, actor, todo))}
      </div>
      <p id="tw-form-error" class="tw-error" role="alert" hidden></p>
      <div class="tw-form-actions"><button type="submit" class="tw-button tw-primary">创建下一步</button><button type="button" class="tw-button tw-quiet" data-action="close">跳过</button></div>
    </form>`;
  }
  function meetingFollowUpRowHTML(model, actor, todo, index) {
    const suffix = `-${index}`;
    return `<div class="tw-todo-meeting-follow-up-row" data-meeting-follow-up-row="${index}" role="group" aria-label="下一步待办">
      <div class="tw-todo-meeting-follow-up-title"><label class="tw-field">待办<input name="title${escape(suffix)}" maxlength="120" placeholder="输入待办标题" autocomplete="off" required></label>
        ${button('todo-meeting-follow-up-remove', '移除', '', 'tw-button tw-quiet', ' aria-label="移除此条待办"')}</div>
      ${eventFields(model, actor, followUpEventId(model, actor, todo), suffix)}
      <label class="tw-todo-meeting-slot-option"><input type="checkbox" name="putInSlot${escape(suffix)}" value="1" checked>放入格子</label>
    </div>`;
  }
  function meetingFollowUpsFormHTML(model, actor, todo) {
    return `<form id="tw-todo-meeting-follow-ups-form">
      <p class="tw-todo-next-context">完成了「${escape(todo.title)}」</p>
      <div data-meeting-follow-up-rows>${meetingFollowUpRowHTML(model, actor, todo, 0)}</div>
      ${button('todo-meeting-follow-up-add', '＋ 添加待办', '', 'tw-button tw-quiet')}
      <p id="tw-form-error" class="tw-error" role="alert" hidden></p>
      <div class="tw-form-actions"><button type="submit" class="tw-button tw-primary">创建待办</button><button type="button" class="tw-button tw-quiet" data-action="close">跳过</button></div>
    </form>`;
  }
  function overlappingRanges(items) {
    const changes = new Map();
    for (const { start, end } of items) {
      if (start === end) continue;
      changes.set(start, (changes.get(start) || 0) + 1);
      changes.set(end, (changes.get(end) || 0) - 1);
    }
    const overlaps = [];
    let active = 0;
    let overlapStart;
    for (const [time, change] of [...changes].sort(([a], [b]) => a - b)) {
      const wasOverlapping = active >= 2;
      active += change;
      if (!wasOverlapping && active >= 2) overlapStart = time;
      if (wasOverlapping && active < 2) overlaps.push({ start: overlapStart, end: time });
    }
    return overlaps;
  }
  function timelineRecords(lines, carry, dayStart, nextDay, current) {
    return [...lines, ...carry].flatMap((row, index) => {
      const hasStart = Number.isFinite(row.start), hasEnd = Number.isFinite(row.end);
      const rawStart = hasStart ? row.start : hasEnd ? row.end : row.at;
      const active = row.kind === 'is-active', paused = row.kind === 'is-paused';
      const rawEnd = hasEnd ? row.end : active || paused ? Math.max(rawStart, current) : rawStart;
      if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd) || rawEnd < rawStart || rawStart >= nextDay || rawEnd < dayStart) return [];
      const start = Math.max(dayStart, rawStart), end = Math.min(nextDay, rawEnd);
      const segments = visibleTimelineSegments(start, end, row.pauses);
      const eventTitle = typeof row.eventTitle === 'string' ? row.eventTitle.trim() : '';
      const eventId = eventTitle && typeof row.eventId === 'string' && row.eventId ? row.eventId : null;
      return [{ row, index, rawStart, rawEnd, start, end, segments, hasStart, hasEnd, active, paused, eventTitle, eventId }];
    });
  }
  function timelineGroups(records) {
    const groups = new Map(), unassociated = { eventId: null, title: '', items: [] };
    for (const item of records) {
      if (!item.eventId) {
        unassociated.items.push(item);
        continue;
      }
      if (!groups.has(item.eventId)) groups.set(item.eventId, { eventId: item.eventId, title: item.eventTitle, items: [] });
      groups.get(item.eventId).items.push(item);
    }
    const orderedGroups = [...groups.values()];
    if (unassociated.items.length) orderedGroups.push(unassociated);
    return orderedGroups;
  }
  function breakRanges(breaks, dayStart) {
    const time = clock => dayStart + (Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3))) * minute;
    return breaks.map(({ start, end }) => ({ start: time(start), end: time(end) }));
  }
  function offDutyRanges(offDutyAt, current, dayStart, nextDay) {
    const start = Math.max(dayStart, Math.floor(offDutyAt / minute) * minute);
    const end = Math.min(nextDay, current);
    return end > start ? [{ start, end }] : [];
  }
  function mergeRanges(items) {
    const merged = [];
    const ordered = items.slice().sort((left, right) => {
      if (left.start === right.start) return 0;
      return left.start < right.start ? -1 : 1;
    });
    for (const { start, end } of ordered) {
      if (end <= start) continue;
      const last = merged[merged.length - 1];
      if (last && start <= last.end) {
        if (end > last.end) last.end = end;
      } else merged.push({ start, end });
    }
    return merged;
  }
  function validBreakRange(range) {
    return Boolean(range && validBreakStart.test(range.start) && validBreakEnd.test(range.end) && range.start < range.end);
  }
  function mergeBreakTimes(ranges) {
    return mergeRanges(ranges.filter(validBreakRange));
  }
  function workDuration(segments, breaks) {
    return mergeRanges(segments).reduce((sum, { start, end }) => {
      const restTime = breaks.reduce((covered, part) => covered + Math.max(0, Math.min(end, part.end) - Math.max(start, part.start)), 0);
      return sum + end - start - restTime;
    }, 0);
  }
  function durationLabel(elapsed) {
    const totalMinutes = Math.floor(elapsed / minute);
    const hours = Math.floor(totalMinutes / 60), minutes = totalMinutes % 60;
    return elapsed > 0 && totalMinutes === 0 ? '不到 1 分钟'
      : [hours ? `${hours} 小时` : '', minutes || !hours ? `${minutes} 分钟` : ''].filter(Boolean).join(' ');
  }
  function durationStats(groups, records, breaks, isToday) {
    if (!records.length) return [];
    const measure = (title, items) => {
      const timed = items.filter(item => item.hasStart);
      if (!timed.length) return { title, duration: '未记录' };
      const duration = durationLabel(workDuration(timed.flatMap(item => item.segments), breaks));
      const provisional = isToday && timed.some(item => item.active && !item.hasEnd);
      return { title, duration: provisional ? `${duration}（暂计）` : duration };
    };
    return [...groups.map(group => measure(group.title || '其他事项', group.items)), measure('当日总耗时', records)];
  }
  function visibleTimelineSegments(start, end, cuts) {
    if (start === end) return cuts.some(cut => cut.start <= start && start < cut.end) ? [] : [{ start, end }];
    const segments = [];
    let cursor = start;
    for (const cut of cuts) {
      if (cut.end <= cursor) continue;
      if (cut.start >= end) break;
      if (cursor < cut.start) segments.push({ start: cursor, end: cut.start });
      cursor = cut.end;
      if (cursor >= end) return segments;
    }
    segments.push({ start: cursor, end });
    return segments;
  }
  function eventIncludedInWeek(event, weekStartMs) {
    return !(Date.parse(event.endedAt) < weekStartMs);
  }
  function eventEntryInScope(record, before, startedAt = record.startedAt) {
    const times = [record.createdAt, startedAt, record.completedAt].map(value => Date.parse(value)).filter(Number.isFinite);
    return !times.length || times.some(time => time < before);
  }
  function eventMeetingStart(meeting, now) {
    const range = recordedMeetingRange(meeting);
    return range && range.end <= now ? meeting.meetingTime.startAt : undefined;
  }
  function eventTodoState(todo, before) {
    const finished = Date.parse(todo.completedAt);
    const completed = Boolean(todo.completed && (!Number.isFinite(finished) || finished < before));
    const startedAt = Date.parse(todo.startedAt) < before ? todo.startedAt : undefined;
    const paused = !completed && Boolean(startedAt) && (todo.pausePeriods || []).some(period => {
      const { start, end } = pauseRange(period);
      return start < before && end >= before;
    });
    return { completed, startedAt, paused };
  }
  function eventWeekStats(model, actor, weekStart, now = Date.now()) {
    const start = Date.parse(`${weekStart}T00:00:00+08:00`);
    if (!Number.isFinite(start) || shanghaiDate(start) !== weekStart || !Number.isFinite(now)) return new Map();
    const end = start + 7 * 24 * hour;
    const cutoff = Math.min(end, now);
    const before = Math.min(end, now + 1);
    const endDate = shanghaiDate(end);
    const allEvents = new Map((model?.todoEvents || []).map(event => [event.id, event]));
    const events = new Map([...allEvents.values()].filter(event => event.owner === actor && eventIncludedInWeek(event, start))
      .map(event => [event.id, { completed: 0, unfinished: 0, segments: [] }]));
    const savedRest = (model?.todoBreaks || [])
      .filter(item => item.owner === actor && item.date >= weekStart && item.date < endDate && validBreakRange(item))
      .flatMap(item => breakRanges([item], Date.parse(`${item.date}T00:00:00+08:00`)));
    const offDutyAt = Date.parse(model?.todoOffDuty?.[actor]);
    const breaks = mergeRanges([...savedRest, ...offDutyRanges(offDutyAt, now, start, end)]);
    const addToEvent = (eventId, segments, completed = 0, unfinished = 0) => {
      if (!eventId || allEvents.has(eventId) && !events.has(eventId)) return;
      if (!events.has(eventId)) events.set(eventId, { completed: 0, unfinished: 0, segments: [] });
      const visited = new Set();
      while (eventId && !visited.has(eventId)) {
        visited.add(eventId);
        const stats = events.get(eventId);
        if (stats) {
          stats.completed += completed;
          stats.unfinished += unfinished;
          stats.segments.push(...segments);
        }
        const parentId = allEvents.get(eventId)?.parentId;
        eventId = allEvents.get(parentId)?.owner === actor ? parentId : undefined;
      }
    };
    for (const todo of entries(model, actor)) {
      if (!eventEntryInScope(todo, before)) continue;
      const completedAt = todo.completed ? Date.parse(todo.completedAt) : NaN;
      const completed = Number(completedAt >= start && completedAt < before);
      const from = Math.max(start, Date.parse(todo.startedAt));
      const to = todo.completed ? Math.min(cutoff, completedAt) : cutoff;
      const segments = to > from ? visibleTimelineSegments(from, to, timelinePauses(todo, from, to)) : [];
      addToEvent(todo.eventId, segments, completed, Number(!eventTodoState(todo, before).completed));
    }
    for (const meeting of meetingEntries(model, actor)) {
      const range = recordedMeetingRange(meeting);
      if (!range || range.end > now) continue;
      const from = Math.max(start, range.start), to = Math.min(end, range.end);
      if (to > from) addToEvent(meeting.eventId, [{ start: from, end: to }]);
    }
    return new Map([...events].map(([id, { completed, unfinished, segments }]) => {
      const durationMs = workDuration(segments, breaks);
      return [id, { durationMs, durationLabel: durationLabel(durationMs), completed, unfinished }];
    }));
  }
  function eventLanesHTML(records, groups, breaks, dayStart, nextDay, breakSelecting, workThrough = nextDay) {
    const plotted = [...records.flatMap(item => item.segments), ...breaks];

    const earliest = plotted.length ? Math.min(...plotted.map(item => item.start)) : dayStart + 9 * hour;
    const latest = plotted.length ? Math.max(...plotted.map(item => item.end)) : dayStart + 21 * hour;
    let rangeStart = Math.max(dayStart, dayStart + Math.floor((earliest - dayStart) / hour) * hour);
    let rangeEnd = Math.min(nextDay, dayStart + Math.ceil((latest - dayStart) / hour) * hour);
    const minimumRange = Math.min(2 * hour, nextDay - dayStart);
    if (rangeEnd - rangeStart < minimumRange) {
      rangeStart = Math.max(dayStart, rangeStart - Math.ceil((minimumRange - (rangeEnd - rangeStart)) / (2 * hour)) * hour);
      rangeEnd = Math.min(nextDay, rangeStart + minimumRange);
      rangeStart = Math.max(dayStart, rangeEnd - minimumRange);
    }
    const rangeAnchor = (rangeStart - dayStart) / minute;
    if (breakSelecting) {
      rangeStart = dayStart;
      rangeEnd = nextDay;
    }
    const range = rangeEnd - rangeStart;
    const fullHeight = Math.max(216, Math.round(range / hour * 66));
    const pixelsPerTime = fullHeight / range;
    let removedHeight = 0;
    const cuts = breakSelecting ? [] : breaks.map(({ start, end }) => {
      const fullSize = (end - start) * pixelsPerTime;
      const top = (start - rangeStart) * pixelsPerTime - removedHeight;
      const gap = Math.min(10, fullSize);
      removedHeight += fullSize - gap;
      return { start, end, top, bottom: top + gap, center: top + gap / 2, removedHeight };
    });
    const plotHeight = Number((fullHeight - removedHeight).toFixed(4));
    const percent = time => {
      let removed = 0;
      for (const cut of cuts) {
        if (time < cut.start) break;
        if (time < cut.end) return (cut.top + (time - cut.start) / (cut.end - cut.start) * (cut.bottom - cut.top)) / plotHeight * 100;
        removed = cut.removedHeight;
      }
      return Math.max(0, Math.min(100, ((time - rangeStart) * pixelsPerTime - removed) / plotHeight * 100));
    };
    const position = (start, end) => {
      const top = percent(start);
      return `--start:${top.toFixed(4)}%;--span:${(percent(end) - top).toFixed(4)}%`;
    };
    const fullTime = value => `${shanghaiDate(value)} ${shanghaiClock.format(value)}`;
    const tickText = value => value === nextDay ? '24:00' : shanghaiClock.format(value);
    const periodText = ({ start, end }) => `${tickText(start)}–${tickText(end)}`;
    const crowdedCut = (cut, index) =>
      cut.center - (cuts[index - 1]?.center ?? -Infinity) < 10 ||
      (cuts[index + 1]?.center ?? Infinity) - cut.center < 10;
    const workEnd = Math.min(rangeEnd, workThrough);
    const work = workEnd > rangeStart ? visibleTimelineSegments(rangeStart, workEnd, cuts) : [];
    const spanSummary = breakSelecting ? '' : `<div class="tw-todo-lane-spans"><p><strong>工作时段</strong><span>${work.map(periodText).join('、') || '无'}</span></p>${cuts.some(crowdedCut) ? `<p><strong>休息时段</strong><span>${cuts.map(periodText).join('、')}</span></p>` : ''}</div>`;
    const tickTimes = [];
    for (let time = rangeStart; time <= rangeEnd; time += hour) tickTimes.push(time);
    if (tickTimes[tickTimes.length - 1] !== rangeEnd) tickTimes.push(rangeEnd);
    const ticks = tickTimes.filter(time => {
      const pixel = percent(time) * plotHeight / 100;
      const top = pixel - (time === rangeStart ? 0 : time === rangeEnd ? 14 : 7);
      const bottom = top + 14;
      return !cuts.some(cut => top < cut.center + 5 && bottom > cut.center - 5);
    }).map(time => `<span class="tw-todo-lane-tick${time === rangeStart ? ' is-first' : time === rangeEnd ? ' is-last' : ''}" style="--at:${percent(time).toFixed(4)}%">${tickText(time)}</span>`).join('');
    const cutMarks = cuts.map((cut, index) => {
      const { start, end, top, bottom, center } = cut;
      const label = `休息 ${periodText(cut)}`;
      const crowded = crowdedCut(cut, index);
      return `<span class="tw-todo-break-cut${crowded ? ' is-crowded' : ''}" style="--at:${(center / plotHeight * 100).toFixed(4)}%" data-cut-start="${(start - dayStart) / minute}" data-cut-end="${(end - dayStart) / minute}" data-cut-top="${top.toFixed(4)}" data-cut-bottom="${bottom.toFixed(4)}" role="img" aria-label="${label}" title="${label}">${crowded ? '' : label}</span>`;
    }).join('');

    const lanes = groups.map(group => {
      const overlapMarks = overlappingRanges(group.items.flatMap(item => item.segments)).flatMap(({ start, end }) => visibleTimelineSegments(start, end, cuts))
        .map(({ start, end }) => `<span class="tw-todo-lane-overlap" aria-hidden="true" style="${position(start, end)}"></span>`).join('');
      const sorted = group.items.slice().sort((a, b) => a.start - b.start || b.end - a.end || a.index - b.index);
      const tasks = sorted.map(item => {
        const { row, rawStart, rawEnd, start, end, hasStart, hasEnd, active, paused } = item;
        const meeting = row.kind === 'is-meeting';
        const segments = item.segments.flatMap(part => visibleTimelineSegments(part.start, part.end, cuts));
        if (!segments.length) return '';
        const point = end === start;
        const clippedStart = rawStart < dayStart, clippedEnd = rawEnd > nextDay;
        const timing = hasStart
          ? `${fullTime(rawStart)} 开始，${hasEnd ? `${fullTime(rawEnd)} ${meeting ? '结束' : '完成'}` : paused ? '已暂停' : '进行中'}`
          : `${fullTime(rawEnd)} 完成，未记录开始时间`;
        const title = meeting ? `会议：${row.title}` : row.title;
        const detail = [title, item.eventTitle, timing, row.pauseDetail, clippedStart || clippedEnd ? `图中显示 ${tickText(item.segments[0].start)} 至 ${tickText(item.segments.at(-1).end)}` : ''].filter(Boolean).join(' · ');
        const visibleTime = paused ? `${tickText(Math.max(dayStart, row.pausedSince))} 暂停`
          : active ? (rawEnd >= nextDay ? `${tickText(start)} – 24:00` : clippedStart ? '跨天进行中' : `${tickText(start)} 起`)
          : !hasStart ? `${tickText(end)} 完成` : `${clippedStart ? '跨天至' : `${tickText(start)} –`} ${tickText(end)}`;
        const marks = segments.map(part => `<span class="tw-todo-lane-mark${part.start > start ? ' is-continuation' : ''}" aria-hidden="true" style="${position(part.start, part.end)}"></span>`).join('');
        const id = row.meetingId ? ` data-meeting-id="${escape(row.meetingId)}"` : row.todoId ? ` data-todo-id="${escape(row.todoId)}"` : '';
        return `<div class="tw-todo-lane-task ${row.kind}${point ? ' is-point' : ''}${clippedStart ? ' is-clipped-start' : ''}" style="${position(segments[0].start, segments.at(-1).end)}">${marks}<button type="button" class="tw-todo-lane-caption" data-action="todo-lane-detail"${id} title="${escape(detail)}" aria-label="${escape(detail)}"><span class="tw-todo-lane-caption-title">${escape(title)}</span><span class="tw-todo-lane-caption-time">${visibleTime}</span></button></div>`;
      }).join('');
      if (!tasks) return '';
      const title = escape(group.title);
      const heading = title ? `<h4 class="tw-todo-lane-label" title="${title}">${title}</h4>` : '<div class="tw-todo-lane-label" aria-hidden="true"></div>';
      return `<section class="tw-todo-lane"${title ? '' : ' aria-label="未关联事件"'}>${heading}<div class="tw-todo-lane-track">${overlapMarks}${tasks}</div></section>`;
    }).filter(Boolean);
    const breakLayer = breakSelecting ? `<div class="tw-todo-break-layer" aria-hidden="true">${breaks.map(({ start, end }) => `<span class="tw-todo-lane-break" style="${position(start, end)}"></span>`).join('')}<span class="tw-todo-break-draft" hidden></span></div>` : '';
    const emptyLane = '<div class="tw-todo-lane is-break-only" aria-hidden="true"><div class="tw-todo-lane-label"></div><div class="tw-todo-lane-track"></div></div>';
    return `${spanSummary}<div class="tw-todo-lanes-scroll" tabindex="0" role="region" aria-label="${shanghaiDate(dayStart)} 事件时间线，北京时间从上到下"><div class="tw-todo-lanes-grid${breakSelecting ? ' is-break-selecting' : ''}${cuts.length ? ' has-rest-cuts' : ''}${lanes.length ? '' : ' has-break-only-lane'}" data-range-start="${(rangeStart - dayStart) / minute}" data-range-end="${(rangeEnd - dayStart) / minute}" data-range-anchor="${rangeAnchor}" style="--lane-plot-height:${plotHeight}px;--lane-column-count:${lanes.length || 1}">${breakLayer}<div class="tw-todo-lane-axis"><div class="tw-todo-lane-label">时间</div><div class="tw-todo-lane-ruler">${ticks}${cutMarks}</div></div>${lanes.length ? lanes.join('') : emptyLane}</div></div><p id="tw-todo-lane-detail" class="tw-todo-lane-detail" role="status" hidden></p>`;
  }
  function timelineRows(lines) {
    return `<ol class="tw-todo-report-lines">${lines.map(({ at,time,title,eventTitle,status,kind,detail }) => `<li>
      <time class="tw-todo-report-time" datetime="${new Date(at).toISOString()}">${escape(time)}</time>
      <div class="tw-todo-report-entry"><strong>${escape(title)}</strong>${eventTagHTML(eventTitle)}<span class="tw-todo-report-status ${kind}">${status}</span>${detail ? `<small class="tw-todo-report-detail">${escape(detail)}</small>` : ''}</div>
    </li>`).join('')}</ol>`;
  }
  function restListHTML(breaks, editing = false) {
    if (!breaks.length) return '';
    return `<ul class="tw-todo-break-list${editing ? ' is-editing' : ''}" aria-label="${editing ? '已选休息时段' : '已标记休息'}">${breaks.map(({ start, end }, index) => {
      if (!editing) return `<li>${escape(start)}–${escape(end)}</li>`;
      const field = (label, part, value, pattern) => `<label class="tw-todo-break-field">${label}<input type="text" inputmode="text" aria-label="第 ${index + 1} 段${label}时间" data-break-field="${part}" data-index="${index}" autocomplete="off" spellcheck="false" maxlength="5" pattern="${pattern}" placeholder="HH:mm" value="${escape(value)}" required></label>`;
      return `<li>${field('开始', 'start', start, startClock)}${field('结束', 'end', end, endClock)}${button('todo-break-remove', '移除', '', 'tw-button tw-quiet', ` data-index="${index}" aria-label="移除第 ${index + 1} 段休息"`)}</li>`;
    }).join('')}</ul>`;
  }
  function restEditorHTML(lanes, ranges, dirty) {
    return `<div class="tw-todo-break-controls"><p>可连续拖选多段，调整起止时间后一起保存。</p>${button('todo-break-form', '输入时间', '', 'tw-button')}</div>
      <div class="tw-todo-break-workspace"><div class="tw-todo-break-plot">${lanes}</div>
        <section class="tw-todo-break-pending" aria-labelledby="tw-todo-break-pending-heading">
          <h4 id="tw-todo-break-pending-heading">待保存时段</h4>
          ${restListHTML(ranges, true) || '<p class="tw-todo-break-empty">拖选的时段会出现在这里。</p>'}
          <p id="tw-todo-break-edit-status" class="tw-error" role="status" hidden></p>
          <div class="tw-todo-break-actions">${button('todo-break-cancel', '取消')}${button('todo-break-save', '保存休息', '', 'tw-button tw-primary', dirty ? '' : ' disabled')}</div>
        </section>
      </div>`;
  }
  function durationStatsHTML(stats) {
    if (!stats.length) return '';
    return `<section class="tw-todo-time-summary" aria-labelledby="tw-todo-time-summary-heading"><h4 id="tw-todo-time-summary-heading">记录耗时</h4><dl>${stats.map(({ title, duration }, index) => `<div${index === stats.length - 1 ? ' class="tw-todo-time-total"' : ''}><dt>${escape(title)}</dt><dd>${escape(duration)}</dd></div>`).join('')}</dl></section>`;
  }
  function reportText(date, records, nextSteps, groups, stats, schedule, notes) {
    const blocks = [`${date} 工作日报`];
    const total = stats.at(-1);
    if (total) {
      const summary = [`全天记录耗时 · ${total.duration}`];
      if (total.duration !== '未记录') summary.push(records.some(({ row }) => row.pauseDetail)
        ? '已扣除休息和任务暂停，跨事件重叠的时段只计一次。'
        : '已扣除休息，跨事件重叠的时段只计一次。');
      blocks.push(summary.join('\n'));
    }
    const durations = new Map(groups.map((group, index) => [group.eventId, stats[index].duration]));
    const progress = nextSteps.length ? timelineGroups([...records, ...nextSteps]) : groups;
    if (progress.length) {
      blocks.push('工作进展');
      for (const { eventId, title, items } of progress) {
        const duration = durations.get(eventId);
        const heading = `${title || '其他事项'} · ${duration && duration !== '未记录' ? duration : '耗时未记录'}`;
        const done = items.filter(({ row }) => row.kind === 'is-done' || row.kind === 'is-legacy' || row.kind === 'is-meeting');
        const active = items.filter(({ row }) => row.kind === 'is-active' || row.kind === 'is-paused');
        const planned = items.filter(({ row }) => row.kind === 'is-next');
        blocks.push([
          heading,
          ...done.map(({ row }) => `- ${row.kind === 'is-meeting' ? '会议' : '已完成'}｜${row.title}`),
          ...active.map(({ row }) => `- ${row.kind === 'is-paused' ? '已暂停' : '进行中'}｜${row.title}`),
          ...planned.map(({ row }) => `- 下一步｜${row.title}`),
        ].join('\n'));
      }
    }
    if (schedule.length) blocks.push(['当天安排', ...schedule.map(({ time, status, title }) => `- ${time.replace(' – ', '–')}｜${status}｜${title}`)].join('\n'));
    if (notes.length) blocks.push(['随手记', ...notes.map(({ content }) => `- ${content.replace(/\n/g, '\n  ')}`)].join('\n'));
    return blocks.join('\n\n');
  }
  function reportDetails(lines, carry, carryTitle, breaks) {
    if (!lines.length && !carry.length && !breaks.length) return '';
    const task = ({ time, title, eventTitle, status, detail }) => `- ${time}  ${title}${eventTitle ? `［${eventTitle}］` : ''}（${detail ? `${status} · ${detail}` : status}）`;
    const details = ['时间明细', ...lines.map(task)];
    if (carry.length) details.push('', carryTitle, ...carry.map(task));
    if (breaks.length) details.push('', '休息时段', ...breaks.map(({ start, end, ongoing }) => `- ${start}–${end}${ongoing ? '（下工中）' : ''}`));
    return details.join('\n');
  }
  function restClock(model, actor, now = Date.now()) {
    const today = shanghaiDate(now);
    const startedAt = Date.parse(model?.todoOffDuty?.[actor]);
    if (Number.isFinite(startedAt)) return { today, startedAt, resting: true, key: `clock:${startedAt}` };
    const current = shanghaiClock.format(now);
    const todayBreaks = (model?.todoBreaks || []).filter(item => item.owner === actor && item.date === today);
    const scheduled = mergeBreakTimes(todayBreaks).find(range => range.start <= current && current < range.end);
    return { today, resting: Boolean(scheduled), scheduledEnd: scheduled?.end, key: scheduled ? `rest:${today}:${scheduled.end}` : '' };
  }
  function restClockHTML(clock, reportDate, breakSelecting) {
    let status = '';
    if (clock.startedAt !== undefined) {
      const date = shanghaiDate(clock.startedAt), time = shanghaiClock.format(clock.startedAt);
      const label = date === clock.today && reportDate === clock.today ? time : `${date.slice(5)} ${time}`;
      status = `下工于 <time datetime="${new Date(clock.startedAt).toISOString()}" title="${date} ${time}">${label}</time>`;
    } else if (clock.scheduledEnd) status = `当前休息至 ${clock.scheduledEnd}`;
    return `<div id="tw-todo-clock-control" data-clock-key="${clock.key}"${breakSelecting && !status ? ' hidden' : ''}>${breakSelecting ? '' : button(clock.resting ? 'todo-clock-in' : 'todo-clock-out', clock.resting ? '上工' : '下工', '', 'tw-button')}${status ? `<span class="tw-todo-clock-status">${status}</span>` : ''}</div>`;
  }
  function reportHTML(model, actor, date, today, reflections, eventTitles, meetings, options) {
    const dayStart = Date.parse(`${date}T00:00:00+08:00`), nextDay = dayStart + 24 * hour;
    const inDay = time => time >= dayStart && time < nextDay;
    const history = date < today;
    const current = Number.isFinite(options.reportNow) ? options.reportNow : Date.now();
    const currentMinute = Math.floor(current / minute) * minute;
    const localTime = time => shanghaiClock.format(time);
    const priorStart = time => `${shanghaiDate(time)} ${localTime(time)}`;
    const clock = restClock(model, actor, current);
    const offDutyAt = clock.startedAt;
    const lines = [], carry = [], nextSteps = [];
    for (const todo of entries(model, actor)) {
      const start = Date.parse(todo.startedAt), end = Date.parse(todo.completedAt);
      const eventTitle = eventTitles.get(todo.eventId)?.replace(/\s+/g, ' ').trim();
      const pauses = timelinePauses(todo, dayStart, nextDay);
      const pauseDetail = pauses.length ? `暂停 ${pauses.map(period => {
        const from = localTime(Math.max(dayStart, period.start));
        if (!history && period.end > current) return `${from} 起`;
        return `${from}–${period.end >= nextDay ? '24:00' : localTime(period.end)}`;
      }).join('、')}` : '';
      const description = other => [other, pauseDetail].filter(Boolean).join(' · ');
      const label = { todoId:todo.id, title:todo.title.replace(/\s+/g, ' ').trim(), eventId:eventTitle ? todo.eventId : null, eventTitle, start, end, pauses, pauseDetail };
      if (todo.completed && inDay(end)) {
        const hasStart = Number.isFinite(start) && start <= end;
        if (hasStart && inDay(start)) {
          lines.push({ ...label, at:start, time:`${localTime(start)} – ${localTime(end)}`, detail:pauseDetail, status:'已完成', kind:'is-done' });
        } else {
          lines.push({ ...label, at:end, time:localTime(end), status:'已完成', kind:hasStart?'is-done':'is-legacy', detail:description(hasStart ? `${priorStart(start)} 开始` : '未记录开始时间') });
        }
      } else if (Number.isFinite(start) && start < nextDay && (!todo.completed || end >= nextDay)) {
        const carried = start < dayStart;
        const pausedSince = pauses.find(period => history ? period.end >= nextDay : period.start <= current && period.end > current)?.start;
        const paused = Number.isFinite(pausedSince);
        const time = history ? `${localTime(Math.max(start, dayStart))} – 24:00` : carried ? priorStart(start) : `${localTime(start)} 起`;
        const detail = description(history && carried ? `${priorStart(start)} 开始` : '');
        const status = paused ? '已暂停' : history ? '延续至次日' : '进行中';
        (carried ? carry : lines).push({ ...label, at:start, time, detail, status, kind:paused ? 'is-paused' : 'is-active', pausedSince });
      } else if ((todo.followUpOf || todo.followUpOfMeeting) && inDay(Date.parse(todo.createdAt)) && !(start < nextDay || end < nextDay)) {
        nextSteps.push({ eventId: label.eventId, eventTitle, row: { title: label.title, kind: 'is-next' } });
      }
    }
    for (const meeting of meetings) {
      const range = recordedMeetingRange(meeting);
      if (!range || range.end > current || range.start >= nextDay || range.end <= dayStart) continue;
      const eventTitle = eventTitles.get(meeting.eventId)?.replace(/\s+/g, ' ').trim();
      const at = Math.max(dayStart, range.start);
      const time = `${localTime(at)} – ${range.end >= nextDay ? '24:00' : localTime(range.end)}`;
      lines.push({ meetingId: meeting.id, title: meeting.title.replace(/\s+/g, ' ').trim(),
        eventId: eventTitle ? meeting.eventId : null, eventTitle, pauses: [], kind: 'is-meeting', ...range, at, time, status: '会议' });
    }
    lines.sort((a, b) => a.at - b.at);
    carry.sort((a, b) => a.at - b.at);
    const carryTitle = history ? '跨日延续' : carry.some(row => row.kind === 'is-paused') ? '跨天未完成' : '跨天进行中';
    const notes = reflections.filter(entry => inDay(Date.parse(entry.createdAt))).reverse();
    const schedule = (options.schedule || []).map(({ title, start, end, kind }) => {
      const shared = kind === 'shared';
      return {
        at: Date.parse(`${date}T${start}:00+08:00`),
        title: title.replace(/\s+/g, ' ').trim(),
        time: `${start} – ${end}`,
        status: shared ? '共同安排' : '我的安排',
        kind: shared ? 'is-shared' : 'is-personal',
      };
    });
    const canGenerate = lines.length || carry.length || nextSteps.length || schedule.length || notes.length;
    const records = timelineRecords(lines, carry, dayStart, nextDay, current);
    const groups = timelineGroups(records);
    const savedBreaks = (model?.todoBreaks || []).filter(item => item.owner === actor && item.date === date);
    const savedTimes = mergeBreakTimes(savedBreaks);
    const savedRanges = breakRanges(savedTimes, dayStart);
    const clockRanges = offDutyRanges(offDutyAt, currentMinute, dayStart, nextDay);
    const breaks = mergeRanges([...savedRanges, ...clockRanges]);
    // While clocked out, exclude the unfinished minute from accrued time too.
    const countedBreaks = mergeRanges([...savedRanges, ...offDutyRanges(offDutyAt, current, dayStart, nextDay)]);
    const stats = durationStats(groups, records, countedBreaks, today === date);
    const breakSelecting = options.breakSelecting === true;
    const draftTimes = options.breakDraft ?? savedTimes;
    const chartBreaks = breakSelecting ? breakRanges(mergeBreakTimes(draftTimes), dayStart) : breaks;
    const canShowLanes = groups.some(group => group.title && group.items.some(item => item.segments.length)) || breaks.length || breakSelecting;
    const showLanes = breakSelecting || canShowLanes && options.reportView !== 'details';
    const lanes = showLanes ? eventLanesHTML(records, groups, chartBreaks, dayStart, nextDay, breakSelecting,
      offDutyAt === undefined ? nextDay : currentMinute) : '';
    const plain = canGenerate ? reportText(date, records, nextSteps, groups, stats, schedule, notes) : '';
    const reportBreaks = breaks.map(range => ({
      start: localTime(range.start),
      end: range.end === nextDay ? '24:00' : localTime(range.end),
      ongoing: !history && clockRanges.some(clock => clock.start < range.end && clock.end > range.start),
    }));
    const details = canGenerate ? reportDetails(lines, carry, carryTitle, reportBreaks) : '';
    return `<section class="tw-todo-report" id="tw-todo-report" data-date="${escape(date)}" aria-labelledby="tw-todo-report-heading">
      <header class="tw-todo-report-header"><div><h3 id="tw-todo-report-heading">${history ? '时间线' : '今日时间线'}</h3>
        <div class="tw-todo-report-date" role="group" aria-label="选择时间线日期">
          ${button('todo-report-day', '‹', '', 'tw-button', ` data-offset="-1" aria-label="前一天"${date === '1900-01-01' ? ' disabled' : ''}`)}
          <input id="tw-todo-report-date" type="date" aria-label="时间线日期" value="${escape(date)}" min="1900-01-01" max="${escape(today)}" required>
          ${button('todo-report-day', '›', '', 'tw-button', ` data-offset="1" aria-label="后一天"${history ? '' : ' disabled'}`)}
          ${button('todo-report-today', '回到今天', '', 'tw-button tw-quiet', history ? '' : ' disabled')}
          <span class="tw-todo-report-zone">北京时间</span>
        </div></div><div class="tw-todo-report-actions">${breakSelecting ? '' : button('todo-break-toggle', savedTimes.length ? '管理休息' : '标记休息', '', 'tw-button', ' aria-pressed="false"')}${restClockHTML(clock, date, breakSelecting)}${button('todo-record-completed', '补录完成事项', '', 'tw-button')}${canGenerate ? button('todo-report-generate', '生成日报', '', 'tw-button') : ''}</div></header>
      ${canShowLanes ? `<div class="tw-todo-report-view-switch" role="group" aria-label="时间线视图">${button('todo-report-view', '事件泳道', '', 'tw-button tw-quiet', ` data-view="lanes" aria-pressed="${showLanes}"`)}${button('todo-report-view', '时间明细', '', 'tw-button tw-quiet', ` data-view="details" aria-pressed="${!showLanes}"`)}</div>` : ''}
      ${showLanes ? (breakSelecting ? restEditorHTML(lanes, draftTimes, options.breakDirty) : lanes) : `
        ${lines.length ? timelineRows(lines) : carry.length ? '' : '<p class="tw-todo-report-empty">这一天没有任务记录。</p>'}
        ${carry.length ? `<div class="tw-todo-report-carry"><h4>${carryTitle}</h4>${timelineRows(carry)}</div>` : ''}`}
      ${!breakSelecting && savedTimes.length ? `<div class="tw-todo-break-summary"><span>休息 ${savedTimes.length} 段</span>${restListHTML(savedTimes)}</div>` : ''}${durationStatsHTML(stats)}
      ${schedule.length ? `<section class="tw-todo-report-schedule" aria-labelledby="tw-todo-report-schedule-heading"><h4 id="tw-todo-report-schedule-heading">当天安排</h4>${timelineRows(schedule)}</section>` : ''}
      ${notes.length ? `<section class="tw-todo-report-reflections" aria-labelledby="tw-report-reflection-heading"><h4 id="tw-report-reflection-heading">随手记</h4>${reflectionRows(notes)}</section>` : ''}
      ${canGenerate ? `<textarea id="tw-todo-report-text" aria-label="日报纯文本" readonly hidden>${escape(plain)}</textarea><textarea id="tw-todo-report-details" aria-label="日报时间明细" readonly hidden>${escape(details)}</textarea>` : ''}
    </section>`;
  }
  function html(model, options = {}) {
    if (options.compact === true) return drawHTML(model, options);
    const actor = options.actor === 'B' ? 'B' : 'A';
    const todos = entries(model, actor), unfinished = todos.filter(todo => !todo.completed).sort((a,b) => weightFor(b) - weightFor(a));
    const meetings = meetingEntries(model, actor);
    const eventTitles = new Map(eventEntries(model, actor).map(event => [event.id, event.title]));
    const renderRow = todo => row(todo, eventTitles.get(todo.eventId));
    const reflections = (model?.reflections || []).filter(entry => entry.owner === actor).reverse().sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    const today = options.today ?? shanghaiDate(options.reportNow ?? Date.now());
    const reportDate = options.reportDate ?? today;
    const isToday = reportDate === today;
    const dayStart = Date.parse(`${reportDate}T00:00:00+08:00`), nextDay = dayStart + 24 * hour;
    const completedOnDate = completedRecords(todos, meetings).filter(({ finished }) => finished >= dayStart && finished < nextDay)
      .sort((left, right) => right.finished - left.finished);
    const report = reportHTML(model, actor, reportDate, today, reflections, eventTitles, meetings, options);
    return `<section class="tw-todos" aria-labelledby="tw-todos-heading"><header class="tw-todos-heading"><div><h2 id="tw-todos-heading">任务管理器</h2></div><div class="tw-todos-heading-actions">${button('todo-events-show', '管理事件', '', 'tw-button')}${desktopLink(options)}${button('todo-add', '＋ 新增待办', '', 'tw-button tw-primary')}</div></header>${report}
      <div class="tw-todo-panels">${drawHTML(model, options)}<section class="tw-reflections" aria-labelledby="tw-reflections-heading"><h3 id="tw-reflections-heading">随手记</h3>${reflectionForm(false)}${reflections.length ? reflectionRows(reflections, true) : ''}</section></div>
      <div class="tw-todo-communication-panels">${communicationSection(meetings, eventTitles, 'meeting')}${communicationSection(todos.filter(todo => todo.communication?.kind === 'notice').map(todo => ({ ...todo.communication, id: todo.id, title: todo.title, eventId: todo.eventId })), eventTitles, 'notice')}</div>
      <section class="tw-todo-list" aria-labelledby="tw-todo-pending-heading"><h3 id="tw-todo-pending-heading">未完成 <span>${unfinished.length}</span></h3>${unfinished.length ? unfinished.map(renderRow).join('') : `<div class="tw-todo-empty"><p>${todos.length ? '所有事项已完成。' : '还没有待办事项。'}</p>${button('todo-add', '写下第一件事', '', 'tw-button')}</div>`}</section>
      <section class="tw-todo-list tw-todo-completed" aria-labelledby="tw-todo-completed-heading">
        <h3 id="tw-todo-completed-heading" tabindex="-1">${isToday ? '今日已完成' : `${escape(reportDate)} 已完成`} <span>${completedOnDate.length}</span></h3>
        ${completedOnDate.length ? completedOnDate.map(({ record, meeting }) => meeting
          ? communicationRow(record, eventTitles.get(record.eventId), 'meeting', communications.meeting) : renderRow(record)).join('') : `<p class="tw-todo-completed-empty">${isToday ? '今天还没有完成的待办。' : '这天没有完成的待办。'}</p>`}
      </section>
    </section>`;
  }
  function formHTML(todo = {}, options = {}) {
    return `<form id="tw-todo-form"><input type="hidden" name="todoId" value="${escape(todo.id || '')}"><div class="tw-form-grid"><label class="tw-field tw-full">待办事项<input name="title" maxlength="120" value="${escape(todo.title || '')}" placeholder="例如：读十页书、整理照片、散步" autocomplete="off" required></label>${eventFields(options.model, options.actor, todo.eventId)}<label class="tw-field tw-full">抽取权重<input name="weight" type="number" min="1" max="100" step="1" value="${escape(todo.weight ?? 1)}" inputmode="numeric" aria-describedby="tw-todo-weight-hint" required><span id="tw-todo-weight-hint" class="tw-todo-weight-hint">1–100，权重越大越容易抽中；每次独立抽取，允许连续重复。</span></label><label class="tw-field tw-full">备注（选填）<textarea name="note" maxlength="2000" placeholder="记下开始时需要的小提示">${escape(todo.note || '')}</textarea></label></div><p id="tw-form-error" class="tw-error" role="alert" hidden></p><div class="tw-form-actions"><button type="submit" class="tw-button tw-primary">保存待办</button><button type="button" class="tw-button tw-quiet" data-action="close">取消</button></div></form>`;
  }
  function deleteFormHTML(todo) {
    return `<form id="tw-todo-delete-form"><p>删除“${escape(todo.title)}”这件待办？</p><p id="tw-form-error" class="tw-error" role="alert" hidden></p><div class="tw-form-actions"><button type="submit" class="tw-button tw-danger">确认删除</button><button type="button" class="tw-button tw-quiet" data-action="close">保留待办</button></div></form>`;
  }
  function readForm(values) {
    const title = String(values.title == null ? '' : values.title).trim(), note = String(values.note == null ? '' : values.note).trim();
    if (!title || title.length > 120) throw new Error('请填写 1 至 120 字的待办事项。');
    if (note.length > 2000) throw new Error('备注最多填写 2000 字。');
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(title + note)) throw new Error('待办包含无效字符。');
    const rawWeight = values.weight === undefined ? 1 : values.weight;
    const weight = typeof rawWeight === 'number' || typeof rawWeight === 'string' ? Number(rawWeight) : NaN;
    if (!Number.isInteger(weight) || weight < 1 || weight > 100) throw new Error('抽取权重需要是 1 至 100 的整数。');
    return { title, note, weight };
  }
  return { entries, meetingEntries, findMeeting, completedRecords, completedTodoTimeline, find, isPaused, canDeleteTodo, choose, getSlots, slotDisplayOrder, html, drawHTML, pickerHTML, startTimeFormHTML, meetingFormHTML, meetingTimeFormHTML, pauseTimeFormHTML, pauseOperationFormHTML, canMergePauses, completedFormHTML, nextStepFormHTML, meetingFollowUpsFormHTML, meetingFollowUpRowHTML, formHTML, deleteFormHTML, readForm, readEvent, readEventTitle, eventPaths, eventTags, eventTagFieldHTML, eventTagLabel, eventFields, eventParentFormHTML, mergeBreakTimes, validBreakRange, restClock, restClockHTML, eventIncludedInWeek, eventEntryInScope, eventMeetingStart, eventTodoState, eventWeekStats };
});
