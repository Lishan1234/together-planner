(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./view-model.js'), require('./todos.js'), require('./fitness.js'), require('./calendar-sports.js'));
  } else {
    root.PlannerWeeklyReport = factory(root.PlannerView, root.PlannerTodos, root.PlannerFitness, root.PlannerCalendarSports);
  }
})(typeof globalThis === 'object' ? globalThis : this, function (View, Todos, Fitness, CalendarSports) {
  'use strict';

  const emptyText = '本周暂无记录';
  const list = (model, key) => Array.isArray(model?.[key]) ? model[key].filter(Boolean) : [];
  const owned = (model, key, actor) => list(model, key).filter(item => item.owner === actor && !item.deletedAt);
  const text = value => String(value ?? '').replace(/\s+/g, ' ').trim();
  const dated = (date, value) => `${date.slice(5)} · ${text(value)}`;
  const chronological = (left, right) => left.date.localeCompare(right.date);
  const group = (title, items) => ({ title, items });
  const section = (key, title, groups) => ({ key, title, groups: groups.filter(item => item.items.length) });
  const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
  const legacySportTitle = /^(?:easy\s*run|跑步|慢跑|晨跑|夜跑|长跑|轻松跑|游泳|打?羽毛球|(?:上肢|下肢|全身)(?:训练)?|力量训练)(?:\s*·\s*示例)?$/i;

  function workedDuringWeek(todo, week, startedAt) {
    if (week.hasTime(startedAt)) return true;
    const pauses = list(todo, 'pausePeriods').map(period => ({
      start: Date.parse(period.startAt), end: period.endAt == null ? Infinity : Date.parse(period.endAt),
    })).filter(period => period.start < period.end).sort((left, right) => left.start - right.start);
    let available = week.start;
    for (const pause of pauses) {
      if (pause.start >= week.end) break;
      if (available < pause.start) return true;
      available = Math.max(available, pause.end);
    }
    return available < week.end;
  }

  function compactProjectTitles(names, projectTitle) {
    const ordered = [...names].sort((left, right) => left[1] - right[1]).map(([title]) => {
      const name = title.replace(/^会议\s*[-–—:：]\s*/u, '') || title;
      if (projectTitle.length < 4 || !name.startsWith(projectTitle)) return name;
      const detail = name.slice(projectTitle.length).replace(/^[\s·–—:：-]+/u, '').replace(/^的\s*/u, '');
      return /^fix$/i.test(detail) ? '修复故障' : detail || name;
    });
    const topics = new Map();
    for (const name of new Set(ordered)) {
      const parts = /^([^\s·–—:：-]{6,})[\s·–—:：-]+(.+)$/u.exec(name);
      const key = parts?.[1] ?? name;
      const labels = topics.get(key) ?? [];
      labels.push({ name, detail: parts?.[2] });
      topics.set(key, labels);
    }
    return [...topics].flatMap(([topic, labels]) => labels.length > 1 && labels.every(label => label.detail)
      ? [`${topic}（${labels.map(label => label.detail).join('、')}）`]
      : labels.map(label => label.name));
  }

  function todoGroups(model, actor, week) {
    const events = list(model, 'todoEvents').filter(event => event.owner === actor);
    const byId = new Map(events.map(event => [event.id, event]));
    const paths = Todos.eventPaths(events);
    const tags = Todos.eventTags(events);
    const todos = Todos.entries(model, actor);
    const todoById = new Map(todos.map(todo => [todo.id, todo]));
    const meetings = Todos.meetingEntries(model, actor);
    const conversions = [...list(model, 'todoMeetings').filter(meeting => meeting.owner === actor), ...meetings];
    const meetingById = new Map(conversions.map(meeting => [meeting.id, meeting]));
    const meetingBySource = new Map(conversions.filter(meeting => meeting.sourceTodoId).map(meeting => [meeting.sourceTodoId, meeting]));
    const projects = new Map();
    const pendingByEvent = new Map();
    const statuses = ['本周完成', '推进中', '待确认会议', '项目状态'];
    function add(eventId, status, title, time) {
      const name = text(title);
      if (!byId.has(eventId) || !name) return;
      if (!projects.has(eventId)) projects.set(eventId, new Map());
      const project = projects.get(eventId);
      if (!project.has(status)) project.set(status, new Map());
      const names = project.get(status);
      names.set(name, Math.min(time, names.get(name) ?? Infinity));
    }
    function addPending(event, title, createdAt) {
      const name = text(title);
      if (!name || !week.hasTime(createdAt)) return;
      const rows = pendingByEvent.get(event?.id) ?? [];
      rows.push({ name, createdAt });
      pendingByEvent.set(event?.id, rows);
    }
    const projectOpen = event => !(Date.parse(event?.deletedAt) < week.end || Date.parse(event?.endedAt) < week.end);

    for (const todo of todos) {
      const event = byId.get(todo.eventId);
      const startedAt = Date.parse(todo.startedAt);
      const completedAt = todo.completed ? Date.parse(todo.completedAt) : NaN;
      const meeting = meetingBySource.get(todo.id) || meetingById.get(todo.meetingId);
      const conversionAt = Date.parse(meeting?.createdAt ?? (todo.communication?.kind === 'meeting' ? todo.communication.createdAt : undefined));
      if (projectOpen(event) && !(startedAt < week.end || completedAt < week.end || conversionAt < week.end)) {
        addPending(event, todo.title, Date.parse(todo.createdAt));
      }
      if (!event) continue;
      if (!Number.isFinite(startedAt) && Number.isFinite(conversionAt) && !(completedAt < conversionAt)) continue;
      const notifiedAt = todo.communication?.kind === 'notice' ? Date.parse(todo.communication.completedAt) : NaN;
      if (week.hasTime(notifiedAt)) add(event.id, '本周完成', `${text(todo.title)}（已周知）`, notifiedAt);
      else if (week.hasTime(completedAt)) add(event.id, '本周完成', todo.title, completedAt);
      if (completedAt < week.end || !projectOpen(event)) continue;
      if (startedAt < week.end && workedDuringWeek(todo, week, startedAt)) add(event.id, '推进中', todo.title, startedAt);
    }

    for (const meeting of meetings) {
      const eventId = meeting.eventId || todoById.get(meeting.sourceTodoId)?.eventId;
      const event = byId.get(eventId);
      const completedAt = Date.parse(meeting.completedAt);
      const plannedAt = Date.parse(meeting.meetingTime?.startAt);
      const createdAt = Date.parse(meeting.createdAt);
      if (week.hasTime(completedAt)) add(eventId, '本周完成', meeting.title, completedAt);
      else if (!(completedAt < week.end) && projectOpen(event)) {
        if (week.hasTime(plannedAt)) add(eventId, '待确认会议', meeting.title, plannedAt);
        else if (!(plannedAt < week.end) && text(meeting.title)) addPending(event, `${text(meeting.title)}（会议）`, createdAt);
      }
    }

    for (const event of events) {
      const endedAt = Date.parse(event.endedAt);
      if (!(Date.parse(event.deletedAt) < week.end) && week.hasTime(endedAt)) {
        const date = View.shanghaiToday(new Date(endedAt)).slice(5);
        add(event.id, '项目状态', `${date} 已结束`, endedAt);
      }
    }

    const groupsByTag = new Map();
    for (const [eventId, project] of projects) {
      const items = statuses.flatMap(status => {
        const names = project.get(status);
        if (!names?.size) return [];
        const titles = compactProjectTitles(names, text(byId.get(eventId).title));
        return [`${status}　${titles.join('、')}`];
      });
      const tag = tags.get(eventId) || 'work';
      const groups = groupsByTag.get(tag) ?? [];
      groups.push(group(text(paths.get(eventId)), items));
      groupsByTag.set(tag, groups);
    }
    for (const groups of groupsByTag.values()) groups.sort((left, right) => left.title.localeCompare(right.title, 'zh-CN'));
    const pendingGroups = [...pendingByEvent].map(([eventId, rows]) => group(text(paths.get(eventId)) || '未关联事件', rows
      .sort((left, right) => left.createdAt - right.createdAt)
      .map(({ name, createdAt }) => dated(View.shanghaiToday(new Date(createdAt)), name))))
      .sort((left, right) => left.title.localeCompare(right.title, 'zh-CN'));
    return { groupsByTag, pendingGroups };
  }

  function calendarArrangements(model, actor, week, sports, recordedSports) {
    const calendar = { wishes: list(model, 'wishes'), rounds: list(model, 'rounds'), personal: list(model, 'personal') };
    const marked = new Set(sports.map(item => `${item.sourceType}:${item.sourceId}`));
    const recordedDates = new Map(recordedSports.map(item => [`${item.sourceType}:${item.sourceId}`, item.date]));
    const arrangements = { life: [], sport: [] };
    for (const date of week.days) {
      for (const item of View.reportSchedule(calendar, actor, date, { includeSourceId: true })) {
        const title = text(item.title);
        const source = `${item.kind}:${item.sourceId}`;
        if (recordedDates.get(source) === date) continue;
        const isSport = marked.has(source) || legacySportTitle.test(title.normalize('NFKC'));
        const audience = item.kind === 'shared' ? '共同' : '个人';
        arrangements[isSport ? 'sport' : 'life'].push(dated(date, `${item.start}–${item.end} · ${audience} · ${title}`));
      }
    }
    return arrangements;
  }

  function lifeGroups(model, actor, week, arrangements) {
    const memories = list(model, 'memories').filter(item => !item.deletedAt && week.hasActualDate(item.date) &&
      (item.participants === actor || item.participants === 'both'));
    const journal = memories.sort((left, right) => chronological(left, right) || String(left.start).localeCompare(String(right.start)))
      .map(item => dated(item.date, item.title));
    const diet = owned(model, 'dietEntries', actor).filter(item => week.hasDate(item.date));
    const loggedDiet = diet.filter(item => week.hasActualDate(item.date));
    const plannedDiet = diet.filter(item => !week.hasActualDate(item.date));
    const weights = owned(model, 'weightEntries', actor)
      .filter(item => week.hasActualDate(item.date) && Number.isFinite(item.kg) && item.kg > 0)
      .sort(chronological);
    const metrics = [];
    if (loggedDiet.length) metrics.push(`${new Set(loggedDiet.map(item => item.date)).size} 天有饮食条目，共 ${loggedDiet.length} 条`);
    if (plannedDiet.length) metrics.push(`${new Set(plannedDiet.map(item => item.date)).size} 天有未来饮食安排，共 ${plannedDiet.length} 条`);
    if (weights.length) {
      const first = weights[0], last = weights.at(-1);
      const latest = `${last.date.slice(5)} ${number.format(last.kg)} kg`;
      const range = weights.length > 1 ? `${first.date.slice(5)} ${number.format(first.kg)} kg → ${latest}` : latest;
      metrics.push(`称重 ${weights.length} 天 · ${range}`);
    }
    return [
      group('已发生的生活事项', journal),
      group('日程安排', arrangements),
      group('饮食与体重', metrics),
    ];
  }

  function sportDetails(item) {
    const title = text(item.title), kind = CalendarSports.label(item.kind);
    const details = title && title !== kind ? [title, kind] : [kind];
    if (item.durationMinutes > 0) details.push(`用时 ${CalendarSports.durationText(item.durationMinutes)}`);
    if (item.distanceKm > 0) details.push(item.kind === 'swim'
      ? `${number.format(Math.round(item.distanceKm * 1000))} 米`
      : `${number.format(item.distanceKm)} 公里`);
    if (item.paceSecondsPerKm > 0) {
      const minutes = Math.floor(item.paceSecondsPerKm / 60);
      const seconds = String(item.paceSecondsPerKm % 60).padStart(2, '0');
      details.push(`配速 ${minutes}:${seconds} /公里`);
    }
    if (item.heartRateBpm > 0) details.push(`平均心率 ${number.format(item.heartRateBpm)} 次/分钟`);
    return details;
  }

  function improvingSet(previousSets, currentSets, matched, improved) {
    let result;
    for (const current of currentSets) {
      let exact = -Infinity;
      let comparable = -Infinity;
      for (const previous of previousSets) {
        if (previous[matched] < current[matched]) continue;
        comparable = Math.max(comparable, previous[improved]);
        if (previous[matched] === current[matched]) exact = Math.max(exact, previous[improved]);
      }
      // Compare exact matches and omit a claim if a stronger previous set already covered it.
      if (!Number.isFinite(exact) || current[improved] <= comparable) continue;
      const gain = current[improved] - exact;
      if (!result || gain > result.gain) result = { previous: { ...current, [improved]: exact }, current, gain };
    }
    return result;
  }

  function matchingRepetitionTotals(previousSets, currentSets) {
    if (previousSets.length !== currentSets.length) return '';
    const weight = currentSets[0].weight;
    if (previousSets.some(set => set.weight !== weight) || currentSets.some(set => set.weight !== weight)) return '';
    const total = sets => sets.reduce((sum, set) => sum + set.reps, 0);
    const previous = total(previousSets), current = total(currentSets);
    return current > previous ? `${weight} kg × ${currentSets.length} 组，总次数 ${previous} → ${current} 次` : '';
  }

  function matchingLoadProgress(previousSets, currentSets) {
    if (previousSets.length !== currentSets.length) return '';
    const byRepsThenLoad = (left, right) => left.reps - right.reps || left.weight - right.weight;
    const previous = [...previousSets].sort(byRepsThenLoad);
    const current = [...currentSets].sort(byRepsThenLoad);
    // Compare like-for-like sets without treating a changed set order as progress.
    let improved;
    for (const [index, set] of current.entries()) {
      const baseline = previous[index];
      if (set.reps !== baseline.reps || set.weight < baseline.weight) return '';
      if (set.weight > baseline.weight && (!improved || set.weight >= improved.weight)) improved = set;
    }
    if (!improved) return '';

    const { weight, reps } = improved;
    const reachesLoad = set => set.reps === reps && set.weight >= weight;
    const hasHeavierSet = set => set.reps === reps && set.weight > weight;
    const threshold = previous.some(hasHeavierSet) || current.some(hasHeavierSet) ? '≥' : '';
    const before = previous.filter(reachesLoad).length;
    const after = current.filter(reachesLoad).length;
    return `${threshold}${weight} kg × ${reps} 次，${before} → ${after} 组 · 训练量 ${Fitness.volume({ sets: previous })} → ${Fitness.volume({ sets: current })} kg`;
  }

  function workoutChanges(previous, current) {
    const weight = improvingSet(previous, current, 'reps', 'weight');
    const reps = improvingSet(previous, current, 'weight', 'reps');
    const setText = ({ weight, reps }) => `${weight} kg × ${reps} 次`;
    const changes = [weight, reps].filter(Boolean).map(change => `${setText(change.previous)} → ${setText(change.current)}`);
    const totals = !reps && matchingRepetitionTotals(previous, current);
    if (totals) changes.push(totals);
    if (!changes.length) {
      const loadProgress = matchingLoadProgress(previous, current);
      if (loadProgress) changes.push(loadProgress);
    }
    return changes;
  }

  function workoutProgress(model, actor, week) {
    const exercises = new Map(list(model, 'exercises').map(exercise => [exercise.id, text(exercise.name)]));
    const days = new Map();
    const lastDay = week.days.at(-1);
    for (const entry of owned(model, 'workoutEntries', actor)) {
      if (!entry.exerciseId || !Fitness.validDate(entry.date) || entry.date > lastDay) continue;
      const sets = Fitness.normalizeSets(entry).filter(set => Number.isFinite(set.weight) && set.weight >= 0 &&
        Number.isInteger(set.reps) && set.reps > 0);
      if (!sets.length) continue;
      const location = Fitness.entryLocation(entry, model);
      const key = JSON.stringify([entry.exerciseId, location]);
      const dayKey = JSON.stringify([entry.exerciseId, location, entry.date]);
      const name = text(entry.exerciseSnapshot?.name) || exercises.get(entry.exerciseId);
      if (!days.has(dayKey)) days.set(dayKey, { key, date: entry.date, exerciseId: entry.exerciseId, name, sets: [] });
      const day = days.get(dayKey);
      day.name ||= name;
      day.sets.push(...sets);
    }

    const previousDays = new Map();
    const progress = new Map();
    for (const day of [...days.values()].sort(chronological)) {
      const previous = previousDays.get(day.key);
      previousDays.set(day.key, day);
      if (!previous || !day.name || !week.hasActualDate(day.date)) continue;
      const changes = workoutChanges(previous.sets, day.sets);
      if (changes.length) progress.set(day.exerciseId, { date: day.date, value: `${day.name}：${changes.join(' · ')}` });
    }
    return [...progress.values()].sort(chronological).map(item => item.value);
  }

  function build(model, { actor = 'A', weekStart, today = View.shanghaiToday(), now = Date.now() } = {}) {
    if (!Fitness.validDate(today)) today = View.shanghaiToday();
    const monday = View.weekOf(Fitness.validDate(weekStart) ? weekStart : today);
    const sunday = View.addDays(monday, 6);
    const start = Date.parse(`${monday}T00:00:00+08:00`);
    const nextMonday = Date.parse(`${View.addDays(monday, 7)}T00:00:00+08:00`);
    const todayStart = Date.parse(`${today}T00:00:00+08:00`);
    const afterToday = Date.parse(`${View.addDays(today, 1)}T00:00:00+08:00`);
    const current = new Date(now).getTime();
    const end = Math.min(nextMonday, current >= todayStart && current < afterToday ? current + 1 : afterToday);
    const hasDate = date => Fitness.validDate(date) && date >= monday && date <= sunday;
    const week = {
      start,
      end,
      days: Array.from({ length: 7 }, (_, index) => View.addDays(monday, index)),
      hasDate,
      hasActualDate: date => hasDate(date) && date <= today,
      hasTime: time => time >= start && time < end,
    };
    const sports = CalendarSports.entries(model, actor);
    const recordedSports = sports.filter(item => week.hasActualDate(item.date) && Number.isFinite(Date.parse(item.recordedAt))).sort(chronological);
    const arrangements = calendarArrangements(model, actor, week, sports, recordedSports);
    const { groupsByTag, pendingGroups } = todoGroups(model, actor, week);
    const projects = tag => groupsByTag.get(tag) ?? [];
    const additionalSections = [section('learning', '学习', projects('learning')), section('organizing', '整理', projects('organizing'))]
      .filter(item => item.groups.length);
    return {
      weekStart: monday,
      weekEnd: sunday,
      sections: [
        section('work', '工作', projects('work')),
        section('life', '生活', [...lifeGroups(model, actor, week, arrangements.life), ...projects('life')]),
        ...additionalSections,
        section('fitness', '运动', [
          group('已完成运动', recordedSports.map(item => dated(item.date, sportDetails(item).join(' · ')))),
          group('日历安排', arrangements.sport),
          ...projects('sport'),
          group('动作进步', workoutProgress(model, actor, week)),
        ]),
        ...(pendingGroups.length ? [section('pending', '本周新增待开始', pendingGroups)] : []),
      ],
    };
  }

  function markdown(report) {
    const literal = value => text(value).replace(/[\\`*_{}\[\]<>]/g, '\\$&');
    const lines = ['# 周报', '', `${report.weekStart}（周一）至 ${report.weekEnd}（周日）`];
    for (const section of report.sections) {
      lines.push('', `## ${literal(section.title)}`);
      if (!section.groups.length) lines.push('', emptyText);
      for (const group of section.groups) {
        lines.push('', `### ${literal(group.title)}`, '', ...group.items.map(item => `- ${literal(item)}`));
      }
    }
    return lines.join('\n');
  }

  return { build, markdown };
});
