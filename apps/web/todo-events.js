(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./view-model.js'), require('./todos.js'));
  else root.PlannerTodoEvents = factory(root.PlannerView, root.PlannerTodos);
})(typeof globalThis === 'object' ? globalThis : this, function (View, Todos) {
  'use strict';

  const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const dateTime = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const emptyStats = { durationMs: 0, durationLabel: '0 分钟', completed: 0 };
  const ungroupedId = '+ungrouped';
  const weight = todo => todo.weight ?? 1;
  const time = value => Date.parse(value) || 0;

  function completedInWeek(todo, from, to) {
    const completedAt = Date.parse(todo.completedAt);
    return todo.completed && completedAt >= from && completedAt < to;
  }

  function entryTimestamp(value, label) {
    const at = Date.parse(value);
    return Number.isFinite(at) ? { value, label, at } : null;
  }

  function entryTimeHTML(stamp) {
    return stamp ? `<time class="tw-todo-event-entry-time" datetime="${escape(stamp.value)}">${dateTime.format(stamp.at)} ${stamp.label}</time>` : '';
  }

  function orderedEntries(todos, meetings, children, view) {
    return [
      ...todos.map(todo => {
        const state = Todos.eventTodoState(todo, view.before);
        if (state.completed) return { todo, state, group: 0, stamp: entryTimestamp(todo.completedAt, '完成') };
        const started = entryTimestamp(state.startedAt, '开始');
        return { todo, state, group: started ? 1 : 2, stamp: started || entryTimestamp(todo.createdAt, '创建') };
      }),
      ...meetings.map(meeting => {
        const completed = Date.parse(meeting.completedAt) < view.before;
        if (completed) return { meeting, completed, group: 0, stamp: entryTimestamp(meeting.completedAt, '完成') };
        const created = entryTimestamp(meeting.createdAt, '创建');
        const stamp = created && created.at < view.before ? created : entryTimestamp(Todos.eventMeetingStart(meeting, view.now), '开始');
        return { meeting, completed, group: 2, stamp };
      }),
      ...children.map(item => ({ item, group: 2, stamp: entryTimestamp(item.event.createdAt, '创建') })),
    ].sort((left, right) => left.group - right.group || (left.stamp?.at ?? Infinity) - (right.stamp?.at ?? Infinity));
  }

  function todoRow(todo, stamp, state, sourceMeeting) {
    const status = state.completed ? '已完成' : state.paused ? '已暂停' : state.startedAt ? '进行中' : '待开始';
    const priority = state.completed ? '' : `<small>权重 ${escape(weight(todo))}</small>`;
    return `<li class="tw-todo-events-entry-todo" data-event-todo-id="${escape(todo.id)}"><span class="tw-todo-events-task-name">${escape(todo.title)}</span><div class="tw-todo-events-task-end"><small>${status}</small>${entryTimeHTML(stamp)}${priority}
      <button type="button" class="tw-button tw-quiet tw-todo-events-entry-action" data-action="todo-event-todo-rename" data-id="${escape(todo.id)}" aria-label="编辑待办：${escape(todo.title)}">${sourceMeeting ? '编辑待办' : '编辑'}</button>
      ${sourceMeeting ? `<button type="button" class="tw-button tw-quiet tw-todo-events-entry-action" data-action="todo-source-meeting-edit" data-id="${escape(sourceMeeting.id)}" aria-label="编辑会议：${escape(sourceMeeting.title)}">编辑会议</button>` : ''}
      ${Todos.canDeleteTodo(todo) ? `<button type="button" class="tw-button tw-quiet tw-danger tw-todo-events-entry-action" data-action="todo-delete" data-id="${escape(todo.id)}" aria-label="删除待办：${escape(todo.title)}">删除</button>` : ''}</div></li>`;
  }

  function meetingRow(meeting, stamp, completed) {
    return `<li class="tw-todo-events-entry-todo tw-todo-events-entry-meeting" data-meeting-id="${escape(meeting.id)}"><span class="tw-todo-events-task-name">${escape(meeting.title)}</span><div class="tw-todo-events-task-end"><small class="tw-todo-communication-status">会议</small><small>${completed ? '已完成' : '待完成'}</small>${entryTimeHTML(stamp)}
      <button type="button" class="tw-button tw-quiet tw-todo-events-entry-action" data-action="todo-meeting-edit" data-id="${escape(meeting.id)}" aria-label="编辑会议：${escape(meeting.title)}">编辑</button>
      <button type="button" class="tw-button tw-quiet tw-danger tw-todo-events-entry-action" data-action="todo-meeting-delete" data-id="${escape(meeting.id)}" aria-label="删除会议：${escape(meeting.title)}">删除</button></div></li>`;
  }

  function cardHeaderHTML({ event, tag, todos, stats, rollsUpWeeklyStats, ungrouped = false, showWeeklyMetrics = true }, panelId, expanded, view, stamp) {
    const id = escape(event.id);
    const canEditEvent = !event.deletedAt && !ungrouped;
    const parentAction = event.parentId ? '改上级' : '设上级';
    const tagHTML = tag && tag !== 'work' ? `<span class="tw-todo-events-tag" data-todo-event-tag="${escape(tag)}">${escape(Todos.eventTagLabel(tag))}</span>` : '';
    return `<article class="tw-todo-events-item${ungrouped ? ' tw-todo-events-ungrouped' : ''}">
      <div class="tw-todo-events-card-top${canEditEvent ? ' has-parent-action' : ''}">
        <button type="button" class="tw-todo-events-toggle${showWeeklyMetrics ? '' : ' has-no-weekly-metrics'}" data-action="todo-event-open" data-id="${id}" aria-expanded="${expanded}"${expanded ? ` aria-controls="${panelId}"` : ''}>
          <span class="tw-todo-events-name"><span class="tw-todo-events-title-line"><strong>${escape(event.title)}</strong>${tagHTML}${event.endedAt ? '<span class="tw-todo-events-ended">已结束</span>' : ''}</span>${entryTimeHTML(stamp)}${rollsUpWeeklyStats ? '<small>统计含子事件</small>' : ''}</span>
          ${showWeeklyMetrics ? `<span class="tw-todo-events-metrics">
            ${ungrouped ? `<span><span>${view.isCurrentWeek ? '全部待办' : '待办总数'}</span><strong>${todos.length} 件</strong></span>` : `<span><span>${view.weekLabel}净耗时</span><strong>${escape(stats.durationLabel)}</strong></span>`}
            <span><span>${view.weekLabel}完成</span><strong>${escape(stats.completed)} 件</strong></span>
            <span><span>${view.isCurrentWeek ? '当前未完成' : '待推进'}</span><strong>${escape(stats.unfinished ?? todos.filter(todo => !Todos.eventTodoState(todo, view.before).completed).length)} 件</strong></span>
          </span>` : ''}
          <span class="tw-todo-events-chevron" aria-hidden="true"></span>
        </button>
        ${canEditEvent ? `<div class="tw-todo-events-card-actions">
          <button type="button" class="tw-button tw-quiet tw-todo-events-parent-action" data-action="todo-event-parent" data-id="${id}" aria-label="${parentAction}：${escape(event.title)}">${parentAction}</button>
        </div>` : ''}
      </div>`;
  }

  function linkedPanelStart({ event, ungrouped = false }, panelId, hasEntries) {
    const id = escape(event.id);
    return `<div class="tw-todo-events-linked" id="${panelId}">
      ${!event.deletedAt && !ungrouped ? `<div class="tw-todo-events-linked-actions">
        <button type="button" class="tw-button" data-action="todo-event-rename" data-id="${id}">编辑事件</button>
        <button type="button" class="tw-button tw-quiet tw-todo-events-status-action" data-action="todo-event-status" data-id="${id}">${event.endedAt ? '重新开启' : '结束事件'}</button>
        <button type="button" class="tw-button tw-quiet tw-danger" data-action="todo-event-delete" data-id="${id}">删除事件</button>
      </div>` : ''}
      <ul class="tw-todo-events-entries" role="list" aria-label="${escape(event.title)}的内容">
        ${hasEntries ? '' : '<li class="tw-todo-events-entries-empty">暂无内容。</li>'}`;
  }

  function visibleParent(item, byId, visibleIds) {
    let parentId = item.event.parentId;
    const seen = new Set([item.event.id]);
    while (parentId && !seen.has(parentId)) {
      const parent = byId.get(parentId);
      if (!parent || visibleIds.has(parentId)) return parent;
      seen.add(parentId);
      parentId = parent.event.parentId;
    }
    return undefined;
  }

  function eventTreeHTML(visible, byId, view, treeName) {
    const visibleIds = new Set(visible.map(item => item.event.id));
    const childrenById = new Map();
    const roots = [];
    for (const item of visible) {
      const parent = visibleParent(item, byId, visibleIds);
      if (parent) {
        if (!childrenById.has(parent.event.id)) childrenById.set(parent.event.id, []);
        childrenById.get(parent.event.id).push(item);
      } else roots.push(item);
    }

    const rendered = new Set();
    const markup = ['<ul class="tw-todo-events-list tw-todo-events-tree" role="list">'];
    roots.sort((left, right) => right.stats.durationMs - left.stats.durationMs || right.stats.completed - left.stats.completed ||
      time(right.event.createdAt) - time(left.event.createdAt));
    const stack = roots.reverse().map(item => ({ item, depth: 0 }));
    while (stack.length) {
      const entry = stack.pop();
      if (typeof entry === 'string') {
        markup.push(entry);
        continue;
      }
      const { item, depth, stamp } = entry;
      const { id } = item.event;
      if (rendered.has(id)) continue;
      rendered.add(id);
      const expanded = view.openEventIds.has(id);
      const branchId = `tw-todo-event-${treeName}-${rendered.size}`;
      markup.push(`<li class="tw-todo-events-entry-event${depth > 4 ? ' is-deep' : ''}">`, cardHeaderHTML(item, branchId, expanded, view, stamp));
      if (!expanded) {
        markup.push('</article></li>');
        continue;
      }
      const ordered = orderedEntries(item.todos, item.meetings, childrenById.get(id) || [], view);
      markup.push(linkedPanelStart(item, branchId, ordered.length > 0));
      stack.push('</ul></div></article></li>');
      for (let index = ordered.length - 1; index >= 0; index--) {
        const child = ordered[index];
        if (child.todo) stack.push(todoRow(child.todo, child.stamp, child.state, view.meetingsBySource.get(child.todo.id)));
        else if (child.meeting) stack.push(meetingRow(child.meeting, child.stamp, child.completed));
        else stack.push({ ...child, depth: depth + 1 });
      }
    }
    markup.push('</ul>');
    return markup.join('');
  }

  function html(model, { actor = 'A', weekStart, today = View.shanghaiToday(), now = Date.now(), stats = new Map(), openEventIds = new Set(), openCompleted = false, openCompletedDays, openEnded, openArchived } = {}) {
    const currentWeek = View.weekOf(today);
    const selected = weekStart || currentWeek;
    const sunday = View.addDays(selected, 6);
    const isCurrentWeek = selected === currentWeek;
    const view = {
      openEventIds, isCurrentWeek, now, meetingsBySource: new Map(), weekLabel: isCurrentWeek ? '本周' : '所选周',
      from: Date.parse(`${selected}T00:00:00+08:00`),
      before: Math.min(Date.parse(`${View.addDays(selected, 7)}T00:00:00+08:00`), now + 1),
    };
    const todos = Todos.entries(model, actor), meetings = Todos.meetingEntries(model, actor);
    const grouped = new Map();
    for (const [kind, records] of [['todos', todos], ['meetings', meetings]]) {
      for (const record of records) {
        const started = kind === 'meetings' ? Todos.eventMeetingStart(record, view.now) : record.startedAt;
        if (!Todos.eventEntryInScope(record, view.before, started)) continue;
        if (kind === 'meetings' && record.sourceTodoId) view.meetingsBySource.set(record.sourceTodoId, record);
        const eventId = record.eventId || ungroupedId;
        if (!grouped.has(eventId)) grouped.set(eventId, { todos: [], meetings: [] });
        grouped.get(eventId)[kind].push(record);
      }
    }
    const ungrouped = grouped.get(ungroupedId);
    const owned = (model?.todoEvents || []).filter(event => event.owner === actor);
    const tags = Todos.eventTags(owned);
    const events = owned.map(event => ({
      event, tag: tags.get(event.id), ...(grouped.get(event.id) || { todos: [], meetings: [] }), stats: stats.get(event.id) || emptyStats,
      showWeeklyMetrics: Todos.eventIncludedInWeek(event, view.from),
    }));
    const byId = new Map(events.map(item => [item.event.id, item]));
    const weeklyStatIds = new Set(events.filter(item => item.showWeeklyMetrics).map(item => item.event.id));
    for (const item of events) {
      if (!item.showWeeklyMetrics) continue;
      const parent = visibleParent(item, byId, weeklyStatIds);
      if (parent) parent.rollsUpWeeklyStats = true;
    }
    const weekly = events.filter(({ event, showWeeklyMetrics }) => !event.deletedAt && showWeeklyMetrics);
    const ended = events.filter(({ event, showWeeklyMetrics }) => !event.deletedAt && !showWeeklyMetrics);
    const archived = events.filter(({ event, todos, meetings, stats }) => event.deletedAt && (
      todos.length > 0 || meetings.length > 0 || stats.durationMs > 0 || stats.completed > 0 || stats.unfinished > 0
    ));
    const endedOpen = openEnded ?? ended.some(({ event }) => openEventIds.has(event.id));
    const archivedOpen = openArchived ?? archived.some(({ event }) => openEventIds.has(event.id));
    const completed = Todos.completedRecords(todos, meetings);
    const historyLabel = completed.some(item => item.meeting) ? '全部已完成事项' : '全部已完成待办';
    return `<section class="tw-todos tw-todo-events" aria-labelledby="tw-todo-events-heading">
      <header class="tw-todos-heading">
        <h2 id="tw-todo-events-heading" tabindex="-1">事件管理</h2>
        <div class="tw-todos-heading-actions">
          <button type="button" class="tw-button" data-action="todo-event-back">返回任务管理器</button>
          <button type="button" class="tw-button tw-primary" data-action="todo-event-add">＋ 新增事件</button>
        </div>
      </header>
      <div class="tw-todo-events-week">
        <div><h3>每周统计</h3><p><time datetime="${escape(selected)}">${escape(selected)}</time> – <time datetime="${escape(sunday)}">${escape(sunday)}</time></p></div>
        <div class="tw-todo-events-week-controls" role="group" aria-label="选择统计周">
          <button type="button" class="tw-button" data-action="todo-event-week" data-offset="-1" aria-label="上一周"${selected <= View.weekOf('1900-01-01') ? ' disabled' : ''}>‹</button>
          <input type="date" id="tw-todo-event-week-date" aria-label="选择一周内的日期" min="1900-01-01" max="${escape(today)}" value="${escape(selected)}">
          <button type="button" class="tw-button" data-action="todo-event-week" data-offset="1" aria-label="下一周"${isCurrentWeek ? ' disabled' : ''}>›</button>
          <button type="button" class="tw-button tw-quiet" data-action="todo-event-week-current"${isCurrentWeek ? ' disabled' : ''}>回到本周</button>
        </div>
      </div>
      ${weekly.length ? eventTreeHTML(weekly, byId, view, 'active') : `<p class="tw-todo-events-empty">${ended.length ? '所选周没有进行中的事件。' : '暂无事件。'}</p>`}
      ${ungrouped ? eventTreeHTML([{ event: { id: ungroupedId, title: '未关联事件' }, ...ungrouped, ungrouped: true,
        stats: { completed: ungrouped.todos.filter(todo => completedInWeek(todo, view.from, view.before)).length },
      }], byId, view, 'ungrouped') : ''}
      ${ended.length ? `<details class="tw-todo-events-ended-list"${endedOpen ? ' open' : ''}>
        <summary>已结束事件（${ended.length}）</summary>
        ${eventTreeHTML(ended, byId, view, 'ended')}
      </details>` : ''}
      ${archived.length ? `<details class="tw-todo-events-archived"${archivedOpen ? ' open' : ''}>
        <summary>已删除事件（${archived.length}）</summary>
        ${eventTreeHTML(archived, byId, view, 'archived')}
      </details>` : ''}
      <details class="tw-todo-completed tw-todo-events-completed"${openCompleted ? ' open' : ''}>
        <summary>${historyLabel} · ${completed.length} 件</summary>
        ${completed.length ? Todos.completedTodoTimeline(completed, model, actor, openCompletedDays) : '<div class="tw-todo-empty"><p>还没有已完成的待办。</p></div>'}
      </details>
    </section>`;
  }

  return { html, ungroupedId };
});
