'use strict';

// This module deliberately has no cloud SDK or authentication side effects.
const ACTORS = new Set(['A', 'B']);
const INTENTS = new Set([null, 'yes', 'talk', 'no']);
const RELEASE_VERSIONS = new Set(['1.0.0', '1.0.1', '1.2.1_diet', '1.3.0_fitness', '1.4.0_fitness_location', '1.5.0_life_tools', '1.5.1_task_manager', '1.5.2_fitness_plan', '1.5.3_weekly_report', '1.5.4_event_tags']);
const DIET_MEALS = new Set(['breakfast', 'lunch', 'dinner', 'snack']);
const TODO_COMMUNICATION_KINDS = new Set(['meeting', 'notice']);
const TODO_EVENT_TAGS = new Set(['life', 'learning', 'organizing', 'sport']);
const MATERIAL_WISH_STATUSES = new Set(['waiting', 'purchased', 'dismissed']);
const CALENDAR_SPORT_SOURCES = new Set(['personal', 'shared']);
const CALENDAR_SPORT_REQUIRED = new Map([
  ['run', ['durationMinutes', 'distanceKm']],
  ['strength', []],
  ['swim', ['durationMinutes', 'distanceKm']],
  ['badminton', ['durationMinutes']],
]);
const CALENDAR_SPORT_NUMBERS = {
  durationMinutes: { label: '用时', unit: '分钟', min: 0.01, max: 1440, scale: 100 },
  distanceKm: { label: '距离', unit: '公里', min: 0.01, max: 1000, scale: 100 },
  paceSecondsPerKm: { label: '配速', unit: '秒/公里', min: 1, max: 8640000, scale: 1 },
  heartRateBpm: { label: '心率', unit: '次/分钟', min: 1, max: 300, scale: 1 },
};
const CALENDAR_SPORT_FIELDS = [...Object.keys(CALENDAR_SPORT_NUMBERS), 'note'];
const MAX_BYTES = 768 * 1024;
const DEFAULT_TODO_SLOT_COUNT = 4;
const TODO_SHORT_PAUSE_MS = 30 * 60 * 1000;
const MAX_WORKOUT_PLAN_ITEMS = 30;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}
function assert(condition, code, message) {
  if (!condition) fail(code, message);
}
function plain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}
function text(value, field, max, optional = false) {
  if (value === undefined && optional) return '';
  assert(typeof value === 'string', 'VALIDATION', `${field}需要是文字。`);
  const result = value.trim();
  assert((optional || result.length > 0) && result.length <= max, 'VALIDATION', `${field}长度不符合要求。`);
  assert(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(result), 'VALIDATION', `${field}包含无效字符。`);
  return result;
}
function id(value, field = '记录标识') {
  assert(typeof value === 'string' && ID_RE.test(value), 'VALIDATION', `${field}无效。`);
  return value;
}
function validDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value) || value < '1900-01-01' || value > '2199-12-31') return false;
  const date = new Date(`${value}T12:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function date(value) {
  assert(validDate(value), 'VALIDATION', '请选择有效日期。');
  return value;
}
function minutes(value) {
  assert(typeof value === 'string' && TIME_RE.test(value), 'VALIDATION', '时间需要使用有效的 24 小时格式。');
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
}
function weekOf(value) {
  const parsed = new Date(`${date(value)}T12:00:00.000Z`);
  parsed.setUTCDate(parsed.getUTCDate() - ((parsed.getUTCDay() + 6) % 7));
  return parsed.toISOString().slice(0, 10);
}
function week(value) {
  assert(validDate(value) && weekOf(value) === value, 'VALIDATION', '一周需要从周一开始。');
  const end = new Date(`${value}T12:00:00.000Z`);
  end.setUTCDate(end.getUTCDate() + 6);
  assert(validDate(end.toISOString().slice(0, 10)), 'VALIDATION', '所选周超出日期范围。');
  return value;
}
function duration(value) {
  assert(typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 24 && Number.isInteger(value * 60), 'VALIDATION', '预计时长需要是 1 分钟至 24 小时。');
  return value;
}
function slot(value) {
  assert(plain(value), 'VALIDATION', '时间安排无效。');
  const result = { date: date(value.date), start: value.start, end: value.end };
  assert(minutes(result.start) < minutes(result.end), 'VALIDATION', '结束时间需要晚于开始时间，且在同一天。');
  return result;
}
function clock(options = {}) {
  const value = options.now === undefined ? new Date() : new Date(options.now);
  assert(Number.isFinite(value.getTime()), 'VALIDATION', '当前时间无效。');
  return value;
}
function shanghaiMinute(now) {
  // A fixed UTC+8 offset is correct for current scheduling and independent of the server TZ.
  return new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 16).replace('T', ' ');
}
function timestamp(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}
function canonicalUTCTimestamp(value, field) {
  assert(timestamp(value) && new Date(value).toISOString() === value, 'VALIDATION', `${field}需要使用有效的 ISO UTC 格式。`);
  return value;
}
function todoWeight(value) {
  assert(Number.isSafeInteger(value) && value >= 1 && value <= 100, 'VALIDATION', '待办权重需要是 1 至 100 的整数。');
  return value;
}
function validateTodoPausePeriods(todo) {
  const periods = todo.pausePeriods;
  assert(Array.isArray(periods) && timestamp(todo.startedAt), 'VALIDATION', '待办暂停记录需要关联已开始的事项。');
  const completedAt = todo.completed ? Date.parse(todo.completedAt) : Infinity;
  let earliestStart = Date.parse(todo.startedAt);
  for (const [index, period] of periods.entries()) {
    assert(plain(period), 'VALIDATION', '待办暂停时段无效。');
    const start = Date.parse(canonicalUTCTimestamp(period.startAt, '暂停时间'));
    assert(start >= earliestStart, 'VALIDATION', '暂停时间不能早于开始或上一次继续的时间。');
    if (period.endAt === undefined) {
      assert(index === periods.length - 1 && !todo.completed, 'VALIDATION', '只有未完成事项的最后一次暂停可以尚未结束。');
    } else {
      const end = Date.parse(canonicalUTCTimestamp(period.endAt, '暂停结束时间'));
      assert(end >= start && end <= completedAt, 'VALIDATION', '暂停结束时间不能早于暂停时间或晚于完成时间。');
      earliestStart = end;
    }
  }
}
function validateTodoCommunication(todo) {
  const communication = todo.communication;
  assert(plain(communication) && todo.completed && TODO_COMMUNICATION_KINDS.has(communication.kind), 'VALIDATION', '沟通事项的数据无效。');
  text(communication.description, '沟通说明', 2000);
  canonicalUTCTimestamp(communication.createdAt, '转为沟通事项的时间');
  assert(Date.parse(communication.createdAt) >= Date.parse(todo.completedAt), 'VALIDATION', '转为沟通事项的时间不能早于待办完成时间。');
  if (communication.completedAt !== undefined) {
    canonicalUTCTimestamp(communication.completedAt, '沟通完成时间');
    assert(Date.parse(communication.completedAt) >= Date.parse(communication.createdAt), 'VALIDATION', '沟通完成时间不能早于转为沟通事项的时间。');
  }
  if (communication.meetingTime !== undefined) todoMeetingTime(communication.kind, communication.meetingTime);
}
function todoMeetingTime(kind, value) {
  assert(kind === 'meeting' && plain(value), 'VALIDATION', '请填写有效的会议时段。');
  const startAt = canonicalUTCTimestamp(value.startAt, '会议开始时间');
  const endAt = canonicalUTCTimestamp(value.endAt, '会议结束时间');
  assert(Date.parse(startAt) < Date.parse(endAt), 'VALIDATION', '会议结束时间需要晚于开始时间。');
  return { startAt, endAt };
}
function todoBreakContent(value) {
  const day = date(value.date);
  const start = minutes(value.start), end = value.end === '24:00' ? 1440 : minutes(value.end);
  assert(start < end, 'VALIDATION', '休息结束时间需要晚于开始时间，且在同一天。');
  return { date: day, start: value.start, end: value.end };
}
function todoBreakCovers(entry, actor, day, time) {
  return entry.owner === actor && entry.date === day && entry.start <= time && time < entry.end;
}
function mergeTodoBreakRanges(day, ranges) {
  assert(Array.isArray(ranges), 'VALIDATION', '休息时段需要使用列表。');
  const ordered = [];
  for (const range of ranges) {
    assert(plain(range), 'VALIDATION', '休息时段无效。');
    ordered.push(todoBreakContent({ date: day, start: range.start, end: range.end }));
  }
  ordered.sort((a, b) => a.start.localeCompare(b.start));
  const merged = [];
  for (const range of ordered) {
    const previous = merged.at(-1);
    if (!previous || range.start > previous.end) merged.push(range);
    else if (range.end > previous.end) previous.end = range.end;
  }
  return merged;
}
function nonDeletedTodoEventWithTitle(events, actor, title) {
  return events.find(event => event.owner === actor && !event.deletedAt && event.title.trim() === title);
}
function todoEventTag(value, parentId) {
  assert(parentId === undefined, 'INVALID_STATE', '子事件继承顶层事件的标签。');
  assert(value === null || TODO_EVENT_TAGS.has(value), 'VALIDATION', '请选择有效的事件标签。');
  return value ?? undefined;
}
function createTodoEvent(model, actor, title, commandId, createdAt, parentId, tag) {
  const events = model.todoEvents || [];
  const eventId = freshId(events, `todo-event:${commandId}`);
  model.todoEvents = events;
  events.push({ id: eventId, owner: actor, title, createdAt,
    ...(parentId === undefined ? {} : { parentId }), ...(tag === undefined ? {} : { tag }) });
  return eventId;
}
function ensureTodoEvent(model, actor, title, commandId, createdAt) {
  const normalized = text(title, '事件名称', 60);
  const events = model.todoEvents || [];
  const existing = nonDeletedTodoEventWithTitle(events, actor, normalized);
  assert(!existing?.endedAt, 'INVALID_STATE', '这个待办事件已结束，请选择其他事件或重新开启。');
  return existing?.id ?? createTodoEvent(model, actor, normalized, commandId, createdAt);
}
function activeTodoParent(events, actor, parentId, currentParentId) {
  const parent = find(events, parentId, '父事件');
  assert(parent.owner === actor, 'FORBIDDEN', '只能选择自己的待办事件作为父事件。');
  assert(!parent.deletedAt, 'INVALID_STATE', '这个父事件已删除，请选择其他事件。');
  assert(!parent.endedAt || parent.id === currentParentId, 'INVALID_STATE', '这个父事件已结束，请选择其他事件。');
  return parent;
}
function applyTodoEvent(model, actor, todo, value, commandId, createdAt) {
  const hasId = Object.hasOwn(value, 'eventId'), hasTitle = Object.hasOwn(value, 'eventTitle');
  assert(!(hasId && hasTitle), 'VALIDATION', '已有事件和新事件名称不能同时提供。');
  if (hasTitle) todo.eventId = ensureTodoEvent(model, actor, value.eventTitle, commandId, createdAt);
  else if (hasId) {
    if (value.eventId === null) delete todo.eventId;
    else {
      const event = find(model.todoEvents || [], value.eventId, '待办事件');
      assert(event.owner === actor, 'FORBIDDEN', '只能选择自己的待办事件。');
      assert(!event.deletedAt || todo.eventId === event.id, 'INVALID_STATE', '这个待办事件已删除，请选择其他事件或取消关联。');
      assert(!event.endedAt || todo.eventId === event.id, 'INVALID_STATE', '这个待办事件已结束，请选择其他事件或取消关联。');
      todo.eventId = event.id;
    }
  }
}
function syncConvertedTodoEvent(model, record, value, updatedAt) {
  if (!Object.hasOwn(value, 'eventId') && !Object.hasOwn(value, 'eventTitle')) return;
  const counterpart = record.meetingId
    ? model.todoMeetings?.find(meeting => meeting.id === record.meetingId && meeting.sourceTodoId === record.id)
    : record.sourceTodoId && model.todos?.find(todo => todo.id === record.sourceTodoId && todo.meetingId === record.id);
  if (counterpart?.owner !== record.owner || counterpart.deletedAt || counterpart.eventId === record.eventId) return;
  if (record.eventId === undefined) delete counterpart.eventId;
  else counterpart.eventId = record.eventId;
  if (Date.parse(counterpart.updatedAt) < Date.parse(updatedAt)) counterpart.updatedAt = updatedAt;
}
function createTodo(model, actor, value, commandId, createdAt, followUpOf) {
  model.todos = model.todos || [];
  const todo = {
    id: freshId(model.todos, `todo:${commandId}`),
    title: text(value.title, '待办事项', 120), note: text(value.note, '待办备注', 2000, true),
    weight: value.weight === undefined ? 1 : todoWeight(value.weight),
    owner: actor, completed: false, completedAt: null, createdAt, updatedAt: createdAt
  };
  if (followUpOf !== undefined) todo.followUpOf = followUpOf;
  applyTodoEvent(model, actor, todo, value, commandId, createdAt);
  model.todos.push(todo);
  return todo;
}
function createTodoMeeting(model, actor, value, commandId, createdAt, source) {
  const meetings = model.todoMeetings || (model.todoMeetings = []);
  const meeting = {
    id: freshId(meetings, `todo-meeting:${commandId}`), owner: actor,
    title: text(value.title, '会议名称', 120), description: text(value.description, '会议议程', 2000, !source),
    createdAt, updatedAt: createdAt,
  };
  if (source) {
    if (source.eventId !== undefined) meeting.eventId = source.eventId;
    meeting.sourceTodoId = source.id;
    source.meetingId = meeting.id;
  } else applyTodoEvent(model, actor, meeting, value, commandId, createdAt);
  meetings.push(meeting);
}
function editableTodoMeeting(model, actor, meetingId, { allowDeleted = false } = {}) {
  id(meetingId, '会议标识');
  const meetings = model.todoMeetings || (model.todoMeetings = []);
  const existing = meetings.find(item => item.id === meetingId);
  if (existing) {
    assert(existing.owner === actor, 'FORBIDDEN', '只能管理自己的会议。');
    assert(allowDeleted || !existing.deletedAt, 'INVALID_STATE', '这条会议已删除，请刷新后重试。');
    return existing;
  }
  const source = find(model.todos || [], meetingId, '会议');
  assert(source.owner === actor, 'FORBIDDEN', '只能管理自己的会议。');
  assert(!source.deletedAt && source.communication?.kind === 'meeting', 'INVALID_STATE', '找不到可编辑的会议，请刷新后重试。');
  const { kind, ...communication } = source.communication;
  // Promote historical meeting data on its first new-style edit. Keep the ID
  // already used by the client and leave the original task history intact.
  const meeting = { ...communication, id: source.id, owner: actor, title: source.title,
    updatedAt: communication.completedAt || communication.createdAt, sourceTodoId: source.id };
  if (source.eventId !== undefined) meeting.eventId = source.eventId;
  source.meetingId = meeting.id;
  delete source.communication;
  meetings.push(meeting);
  return meeting;
}
function requireMeetingEnded(range, now) {
  assert(Date.parse(range.endAt) <= now.getTime(), 'VALIDATION', '会议结束时间不能晚于当前时间。');
}
function setTodoMeetingTime(meeting, value, now, { legacy = false } = {}) {
  if (value === null) {
    assert(legacy || !meeting.completedAt, 'INVALID_STATE', '已完成的会议需要保留起止时间。');
    delete meeting.meetingTime;
    return;
  }
  const range = todoMeetingTime('meeting', value);
  if (legacy || meeting.completedAt) requireMeetingEnded(range, now);
  meeting.meetingTime = range;
  if (!legacy && meeting.completedAt) meeting.completedAt = range.endAt;
}
function setTodoCommunicationCompleted(communication, completed, createdAt) {
  assert(typeof completed === 'boolean', 'VALIDATION', '请选择有效的沟通状态。');
  if (!completed) delete communication.completedAt;
  else if (!communication.completedAt) communication.completedAt = createdAt;
}
function createTodoMeetingFollowUps(model, actor, value, commandId, createdAt, source, legacy = false) {
  assert(Array.isArray(value) && value.length >= 1 && value.length <= 20,
    'VALIDATION', '一次可创建 1 至 20 条会议后续待办。');
  let slots;
  for (const [index, task] of value.entries()) {
    assert(plain(task), 'VALIDATION', '后续待办的数据无效。');
    const fields = { title: task.title };
    if (Object.hasOwn(task, 'eventId')) fields.eventId = task.eventId;
    if (Object.hasOwn(task, 'eventTitle')) fields.eventTitle = task.eventTitle;
    const todo = createTodo(model, actor, fields, `${commandId}:${index + 1}`, createdAt, legacy ? source.id : undefined);
    if (!legacy) {
      todo.followUpOfMeeting = source.id;
      assert(task.putInSlot === undefined || typeof task.putInSlot === 'boolean', 'VALIDATION', '请选择后续待办是否放入格子。');
      if (task.putInSlot) {
        slots ??= todoSlotsFor(model, actor);
        const available = slots.indexOf(null);
        slots[available < 0 ? slots.length : available] = { todoId: todo.id, selectedAt: createdAt };
      }
    }
  }
  if (slots) model.todoSlots = { ...(model.todoSlots || {}), [actor]: slots };
}
function validateTodoEventHierarchy(eventsById) {
  const checked = new Set();
  for (const event of eventsById.values()) {
    if (checked.has(event.id)) continue;
    const chain = new Set();
    let current = event;
    while (!checked.has(current.id)) {
      assert(!chain.has(current.id), 'VALIDATION', '待办事件的父子关系不能形成循环。');
      chain.add(current.id);
      if (current.parentId === undefined) break;
      const parent = eventsById.get(id(current.parentId, '父事件标识'));
      assert(parent && parent.owner === current.owner, 'VALIDATION', '待办事件只能关联本人的已有父事件。');
      current = parent;
    }
    for (const eventId of chain) checked.add(eventId);
  }
}
function todoSlotsFor(model, actor) {
  const stored = model.todoSlots?.[actor];
  if (stored) return stored.map(ref => ref ? { ...ref } : null);
  const legacy = model.todoFocus?.[actor];
  const slots = Array(DEFAULT_TODO_SLOT_COUNT).fill(null);
  if (legacy) slots[0] = { ...legacy };
  return slots;
}
function clearTodoSlots(model, actor, todoId) {
  if (model.todoSlots?.[actor]) model.todoSlots[actor] = model.todoSlots[actor].map(ref => ref?.todoId === todoId ? null : ref);
}
function completeTodo(model, actor, todo, completedAt) {
  const completedTime = Date.parse(completedAt);
  if (todo.startedAt !== undefined) assert(completedTime >= Date.parse(todo.startedAt), 'VALIDATION', '完成时间不能早于开始时间。');
  if (!todo.completed) {
    const lastPause = todo.pausePeriods?.at(-1);
    if (lastPause) {
      assert(completedTime >= Date.parse(lastPause.endAt ?? lastPause.startAt), 'VALIDATION', '完成时间不能早于最近的暂停或继续时间。');
      if (lastPause.endAt === undefined) lastPause.endAt = completedAt;
    }
    Object.assign(todo, { completed: true, completedAt, updatedAt: completedAt });
  }
  if (model.todoFocus?.[actor]?.todoId === todo.id) model.todoFocus[actor] = null;
  clearTodoSlots(model, actor, todo.id);
}
function compactVacatedTodoSlots(before, after, actor) {
  const previous = before.todoSlots?.[actor];
  if (!previous || previous.length <= DEFAULT_TODO_SLOT_COUNT) return;
  const updated = after.todoSlots[actor];
  if (!updated.some((ref, index) => ref === null && previous[index])) return;
  const occupied = updated.filter(Boolean);
  while (occupied.length < DEFAULT_TODO_SLOT_COUNT) occupied.push(null);
  after.todoSlots[actor] = occupied;
}
function assertTodoSlotUnlocked(model, slots, slot, todoId) {
  const previousId = slots[slot]?.todoId;
  const running = recordId => (model.todos || []).some(todo => todo.id === recordId && todo.startedAt !== undefined && !todo.completed);
  assert(!previousId || previousId === todoId || !running(previousId), 'INVALID_STATE', '这件待办已开始，完成后才能移出这格。');
  assert(todoId === null || !running(todoId) || !slots.some((ref, index) => index !== slot && ref?.todoId === todoId), 'INVALID_STATE', '已开始的待办不能移动到其它格。');
}
function assignTodoSlot(model, actor, slot, todoId, selectedAt) {
  let slots = todoSlotsFor(model, actor);
  assert(Number.isSafeInteger(slot) && slot >= 0 && slot < slots.length, 'VALIDATION', '请选择已有的待办格子。');
  let ref = null;
  if (todoId !== null) {
    const todo = find(model.todos || [], todoId, '待办事项');
    assert(todo.owner === actor, 'FORBIDDEN', '只能选择自己的待办事项。');
    assert(!todo.deletedAt && !todo.completed, 'INVALID_STATE', '只能选择尚未完成且未删除的待办事项。');
    ref = { todoId: todo.id, selectedAt };
  }
  assertTodoSlotUnlocked(model, slots, slot, todoId);
  const previous = slots[slot];
  if (ref) slots = slots.map(item => item?.todoId === ref.todoId ? null : item);
  slots[slot] = ref;
  model.todoSlots = { ...(model.todoSlots || {}), [actor]: slots };
  const focus = model.todoFocus?.[actor] || null;
  const selected = ref || (previous && focus?.todoId === previous.todoId ? slots.find(Boolean) || null : focus);
  model.todoFocus = { ...(model.todoFocus || {}), [actor]: selected };
}
function positiveAmount(value, field) {
  assert(typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 100000,
    'VALIDATION', `${field}需要大于 0，且不超过 100000。`);
  return value;
}
function macro(value, field) {
  assert(typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100000,
    'VALIDATION', `${field}需要在 0 至 100000 之间。`);
  const thousandths = Math.round(value * 1000);
  assert(Math.abs(value * 1000 - thousandths) < 1e-7, 'VALIDATION', `${field}最多保留 3 位小数。`);
  return thousandths === 0 ? 0 : thousandths / 1000;
}
function nutritionValues(food, quantity) {
  const amount = food.servingAmount * quantity;
  const result = { amount };
  // Do not round intermediate values: food edits recalculate every referenced
  // day, and daily summaries must sum the unrounded relation formula values.
  for (const key of ['carbs', 'protein', 'fat']) result[key] = food[key] === 0 ? 0 : food[key] * food.servingAmount / food.baseAmount * quantity;
  result.calories = 4 * result.carbs + 4 * result.protein + 9 * result.fat;
  assert(Object.values(result).every(Number.isFinite), 'VALIDATION', '食材与食用份数换算结果过大，请调整数值。');
  return result;
}
function foodContent(value) {
  assert(plain(value), 'VALIDATION', '食材内容无效。');
  const result = {
    name: text(value.name, '食材名称', 80), unit: text(value.unit, '食用单位', 12),
    baseAmount: positiveAmount(value.baseAmount, '营养基准量'),
    servingAmount: positiveAmount(value.servingAmount, '每份食用量'),
    carbs: macro(value.carbs, '碳水'), protein: macro(value.protein, '蛋白质'), fat: macro(value.fat, '脂肪'),
    note: text(value.note, '食材备注', 500, true)
  };
  nutritionValues(result, 1);
  return result;
}
function foodNutrition(food, quantity = 1) {
  return nutritionValues(foodContent(food), positiveAmount(quantity, '食用份数'));
}
function equalFoodAmount(left, right) {
  return Number.isFinite(left) && Number.isFinite(right) &&
    Math.abs(left - right) <= Math.max(Math.abs(left), Math.abs(right)) * (8 * Number.EPSILON);
}
function mergeFoodDuplicates(model, value, actor, createdAt) {
  const source = find(model.foods || [], value.sourceFoodId, '待合并食材');
  const target = find(model.foods || [], value.targetFoodId, '保留食材');
  assert(source.id !== target.id, 'VALIDATION', '请选择两项不同的食材。');
  if (source.mergedIntoFoodId === target.id) return;
  assert(!source.deletedAt && !target.deletedAt, 'INVALID_STATE', '待合并和保留的食材都需要仍在食材库中。');
  const normalized = value => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  const normalizedName = name => normalized(name).replace(/土司/g, '吐司');
  assert(normalizedName(source.name) === normalizedName(target.name), 'VALIDATION', '只能合并同名食材。');
  const equivalentNutrition = ['carbs', 'protein', 'fat'].every(key => source.baseAmount === target.baseAmount
    ? source[key] === target[key]
    : equalFoodAmount(source[key] / source.baseAmount, target[key] / target.baseAmount));
  assert(normalized(source.unit) === normalized(target.unit) && equivalentNutrition,
    'VALIDATION', '食材单位或营养比例不同，合并会改变饮食记录。');
  const targetSnapshot = foodContent(target);
  for (const entry of model.dietEntries || []) {
    if (entry.foodId !== source.id) continue;
    const previous = nutritionValues(source, entry.quantity);
    const quantity = positiveAmount(source.servingAmount === target.servingAmount ? entry.quantity : previous.amount / target.servingAmount, '换算后的食用份数');
    const next = nutritionValues(targetSnapshot, quantity);
    assert(Object.keys(previous).every(key => equalFoodAmount(previous[key], next[key])),
      'VALIDATION', '无法保留饮食记录的原有用量和营养数值。');
    Object.assign(entry, { foodId: target.id, quantity, foodSnapshot: { ...targetSnapshot } });
  }
  Object.assign(source, { deletedAt: createdAt, mergedIntoFoodId: target.id, updatedAt: createdAt, updatedBy: actor });
}
function dietGoalContent(value) {
  assert(plain(value), 'VALIDATION', '饮食目标内容无效。');
  return {
    name: text(value.name, '目标名称', 80),
    calories: positiveAmount(value.calories, '热量目标'),
    carbs: macro(value.carbs, '碳水目标'), protein: macro(value.protein, '蛋白质目标'), fat: macro(value.fat, '脂肪目标')
  };
}
function legacyDietContent(value) {
  const day = date(value.date);
  assert(DIET_MEALS.has(value.meal), 'VALIDATION', '请选择有效餐次。');
  positiveAmount(value.quantity, '食用数量');
  assert(typeof value.calories === 'number' && Number.isFinite(value.calories) && value.calories >= 0 && value.calories <= 100000,
    'VALIDATION', '热量需要在 0 至 100000 千卡之间。');
  // Accept ordinary floating point representation error, but never silently
  // round a user's more precise calorie estimate to a different value.
  const tenths = Math.round(value.calories * 10);
  assert(Math.abs(value.calories * 10 - tenths) < 1e-8, 'VALIDATION', '热量最多保留 1 位小数。');
  return {
    date: day, meal: value.meal, food: text(value.food, '食物名称', 80),
    quantity: value.quantity, unit: text(value.unit, '食用单位', 12),
    calories: tenths === 0 ? 0 : tenths / 10, note: text(value.note, '饮食备注', 500, true)
  };
}
function dietNutrition(model, entry) {
  assert(plain(entry), 'VALIDATION', '食量记录无效。');
  if (entry.foodId !== undefined) {
    id(entry.foodId, '食材标识');
    const food = (model.foods || []).find(item => item.id === entry.foodId) || entry.foodSnapshot;
    return foodNutrition(food, entry.quantity);
  }
  const legacy = legacyDietContent(entry);
  return { amount: legacy.quantity, carbs: null, protein: null, fat: null, calories: legacy.calories };
}
function dietContent(model, value, previous) {
  if (value.foodId === undefined) {
    assert(previous?.foodId === undefined, 'VALIDATION', '请选择食材库中的食材。');
    return legacyDietContent(value);
  }
  const foodId = id(value.foodId, '食材标识');
  const food = (model.foods || []).find(item => item.id === foodId);
  const sameReference = previous?.foodId === foodId;
  assert(food || sameReference && plain(previous.foodSnapshot), 'NOT_FOUND', '找不到食材，请刷新食材库后重试。');
  assert(!food?.deletedAt || sameReference, 'INVALID_STATE', '这项食材已从食材库移除，请选择其他食材。');
  const foodSnapshot = foodContent(food || previous.foodSnapshot);
  const quantity = positiveAmount(value.quantity, '食用份数');
  nutritionValues(foodSnapshot, quantity);
  return { date: date(value.date), foodId, quantity, foodSnapshot, note: text(value.note, '食量备注', 500, true) };
}
function weightContent(value) {
  const day = date(value.date), kg = value.kg;
  assert(typeof kg === 'number' && Number.isFinite(kg) && kg > 0 && kg <= 1000,
    'VALIDATION', '体重需要大于 0，且不超过 1000 kg。');
  const hundredths = Math.round(kg * 100);
  assert(Math.abs(kg * 100 - hundredths) < 1e-7, 'VALIDATION', '体重最多保留 2 位小数。');
  return { date: day, kg: hundredths / 100 };
}
function materialWishPrice(value) {
  if (value == null || typeof value === 'string' && value.trim() === '') return null;
  assert(typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1_000_000_000,
    'VALIDATION', '价格需要在 0 至 10 亿元之间。');
  const price = Math.max(0, Math.round(value * 100) / 100);
  assert(Math.abs(value - price) <= Number.EPSILON * Math.max(price, value), 'VALIDATION', '价格最多保留 2 位小数。');
  return price;
}
function materialWishURL(value) {
  const url = text(value ?? '', '商品链接', 2048, true);
  if (!url) return url;
  const message = '商品链接需要是无账号密码的完整 HTTP 或 HTTPS 地址。';
  const authority = /^https?:\/\/([^/?#]+)/i.exec(url)?.[1];
  assert(authority && !authority.includes('@') && !/[\s\\\u007f-\u009f]/u.test(url), 'VALIDATION', message);
  let parsed;
  try { parsed = new URL(url); } catch { fail('VALIDATION', message); }
  assert(parsed.hostname && !parsed.username && !parsed.password, 'VALIDATION', message);
  return url;
}
function materialWishContent(value) {
  return {
    title: text(value.title, '物料名称', 120),
    price: materialWishPrice(value.price),
    url: materialWishURL(value.url),
    note: text(value.note ?? '', '物料备注', 1000, true),
  };
}
function exerciseContent(value) {
  assert(plain(value), 'VALIDATION', '健身动作内容无效。');
  return { name: text(value.name, '动作名称', 80), note: text(value.note, '动作备注', 500, true) };
}
function workoutLocation(value) {
  assert(typeof value === 'string', 'VALIDATION', '健身地点需要是文字。');
  assert(!/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value), 'VALIDATION', '健身地点需要是单行文字，不能包含控制字符。');
  const result = value.trim();
  assert(result.length <= 80, 'VALIDATION', '健身地点最多 80 字。');
  return result;
}
function workoutSet(value) {
  assert(plain(value), 'VALIDATION', '每组训练内容无效。');
  assert(typeof value.weight === 'number' && Number.isFinite(value.weight) && value.weight >= 0 && value.weight <= 10000,
    'VALIDATION', '重量需要在 0 至 10000 kg 之间，自重训练填写 0。');
  const thousandths = Math.round(value.weight * 1000);
  assert(Math.abs(value.weight * 1000 - thousandths) < 1e-7, 'VALIDATION', '重量最多保留 3 位小数。');
  assert(Number.isInteger(value.reps) && value.reps >= 1 && value.reps <= 1000, 'VALIDATION', '每组次数需要是 1 至 1000 的整数。');
  return { weight: thousandths === 0 ? 0 : thousandths / 1000, reps: value.reps };
}
function workoutValues(value) {
  assert(plain(value), 'VALIDATION', '训练记录内容无效。');
  let sets;
  if (Array.isArray(value.sets)) {
    assert(value.sets.length >= 1 && value.sets.length <= 100, 'VALIDATION', '每个动作需要记录 1 至 100 组训练。');
    sets = Array.from(value.sets, workoutSet);
  } else {
    // Earlier previews used a single weight/reps pair repeated for a numeric
    // set count. Read those records without rewriting them on other commands.
    assert(Number.isInteger(value.sets) && value.sets >= 1 && value.sets <= 100, 'VALIDATION', '每个动作需要记录 1 至 100 组训练。');
    const set = workoutSet(value);
    sets = Array.from({ length: value.sets }, () => ({ ...set }));
  }
  return {
    date: date(value.date), sets, note: text(value.note, '训练备注', 500, true),
    ...(Object.hasOwn(value, 'location') ? { location: workoutLocation(value.location) } : {})
  };
}
function workoutContent(model, value, previous, now, actor) {
  const content = workoutValues(value);
  assert(content.date <= shanghaiMinute(now).slice(0, 10), 'VALIDATION', '训练日期不能晚于今天，请只记录已经完成的训练。');
  const day = (model.workoutDays || []).find(item => item.owner === actor && item.date === content.date);
  if (day) {
    assert(!Object.hasOwn(value, 'location') || content.location === day.location, 'VALIDATION', '当天健身地点统一设置，请先修改当天地点。');
    content.location = day.location;
  } else if (!Object.hasOwn(value, 'location')) {
    if (previous && Object.hasOwn(previous, 'location')) content.location = previous.location;
    else if (!previous) {
      const locations = new Set((model.workoutEntries || []).filter(entry => !entry.deletedAt && entry.owner === actor && entry.date === content.date)
        .map(entry => Object.hasOwn(entry, 'location') ? workoutLocation(entry.location) : ''));
      if (locations.size === 1) {
        const [location] = locations;
        if (location) content.location = location;
      }
    }
  }
  const exerciseId = id(value.exerciseId, '动作标识');
  const exercise = (model.exercises || []).find(item => item.id === exerciseId);
  const sameReference = previous?.exerciseId === exerciseId;
  assert(exercise || sameReference && plain(previous.exerciseSnapshot), 'NOT_FOUND', '找不到健身动作，请刷新动作库后重试。');
  assert(!exercise?.deletedAt || sameReference, 'INVALID_STATE', '这个动作已从动作库移除，请选择其他动作。');
  // A rename or a later correction must not rewrite the name used when a
  // workout happened. Only selecting a different exercise takes a new snapshot.
  const exerciseSnapshot = exerciseContent(sameReference ? previous.exerciseSnapshot : exercise);
  return { ...content, exerciseId, exerciseSnapshot };
}
function workoutTemplateName(value) {
  const name = text(value, '训练模板名称', 80);
  assert(!/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value), 'VALIDATION', '训练模板名称需要是单行文字。');
  return name;
}
function workoutPlanItems(items) {
  assert(Array.isArray(items) && items.length >= 1 && items.length <= MAX_WORKOUT_PLAN_ITEMS,
    'VALIDATION', `训练计划需要包含 1 至 ${MAX_WORKOUT_PLAN_ITEMS} 个动作。`);
  return items;
}
function workoutPlanExercise(model, exerciseId, allowRemoved = false) {
  const exercise = find(model.exercises || [], exerciseId, '健身动作');
  assert(allowRemoved || !exercise.deletedAt, 'INVALID_STATE', '这个动作已从动作库移除，请选择其他动作。');
  return exercise;
}
function workoutTarget(value) {
  assert(plain(value), 'VALIDATION', '训练目标需要填写组数和每组次数。');
  const { sets, reps, repsBySet } = value;
  assert(Number.isInteger(sets) && sets >= 1 && sets <= 100, 'VALIDATION', '目标组数需要是 1 至 100 的整数。');
  assert(Number.isInteger(reps) && reps >= 1 && reps <= 1000, 'VALIDATION', '目标每组次数需要是 1 至 1000 的整数。');
  if (!Object.hasOwn(value, 'repsBySet')) return { sets, reps };
  assert(Array.isArray(repsBySet) && repsBySet.length === sets, 'VALIDATION', '请为目标的每一组填写次数。');
  const perSet = Array.from(repsBySet);
  assert(perSet.every(count => Number.isInteger(count) && count >= 1 && count <= 1000), 'VALIDATION', '目标每组次数需要是 1 至 1000 的整数。');
  assert(perSet[0] === reps, 'VALIDATION', '第一组目标次数与兼容字段不一致。');
  return perSet.every(count => count === reps) ? { sets, reps } : { sets, reps, repsBySet: perSet };
}
function workoutTemplateTargets(value, count, priorTargets = []) {
  assert(Array.isArray(value) && value.length === count, 'VALIDATION', '训练模板的目标需要与动作逐项对应。');
  return Array.from(value, (target, index) => {
    if (target === null) return null;
    const normalized = workoutTarget(target);
    const previous = priorTargets[index];
    // Legacy clients send only one rep count even when the target has per-set values.
    if (previous?.repsBySet && !Object.hasOwn(target, 'repsBySet') && previous.sets === normalized.sets && previous.reps === normalized.reps) {
      return workoutTarget(previous);
    }
    return normalized;
  });
}
function workoutTemplateContent(model, value, previous) {
  const name = workoutTemplateName(value.name);
  const exerciseIds = Array.from(workoutPlanItems(value.exerciseIds));
  const retained = (previous?.exerciseIds || []).map((id, index) => ({ id, target: previous.targets?.[index] ?? null }));
  const priorTargets = exerciseIds.map(exerciseId => {
    const retainedIndex = retained.findIndex(item => item.id === exerciseId);
    workoutPlanExercise(model, exerciseId, retainedIndex >= 0);
    return retainedIndex >= 0 ? retained.splice(retainedIndex, 1)[0].target : null;
  });
  const targets = Object.hasOwn(value, 'targets') ? workoutTemplateTargets(value.targets, exerciseIds.length, priorTargets) : priorTargets;
  return { name, exerciseIds, ...(targets.some(Boolean) ? { targets } : {}) };
}
function ownWorkoutTemplate(model, actor, templateId) {
  const template = find(model.workoutTemplates || [], templateId, '训练模板');
  assert(template.owner === actor, 'FORBIDDEN', '只能使用和管理自己的训练模板。');
  return template;
}
function workoutPlanForDay(model, actor, day) {
  return (model.workoutPlans || []).find(plan => plan.owner === actor && plan.date === day);
}
function workoutPlanItem(model, actor, day, itemId) {
  const plan = workoutPlanForDay(model, actor, date(day));
  const item = find(plan?.items || [], itemId, '计划动作');
  return { plan, item };
}
function unlinkWorkoutPlanItem(model, entry, updatedAt) {
  const plan = workoutPlanForDay(model, entry.owner, entry.date);
  const item = plan?.items.find(candidate => candidate.entryId === entry.id);
  if (!item) return;
  delete item.entryId;
  plan.updatedAt = updatedAt;
}
function calendarSportSource(model, actor, sourceType, sourceId) {
  if (sourceType === 'personal') {
    const event = find(model.personal, sourceId, '个人安排');
    assert(event.owner === actor, 'FORBIDDEN', '只能标记自己的个人安排。');
    assert(!event.deletedAt, 'INVALID_STATE', '这条个人安排已删除。');
    return { date: event.date, title: event.title };
  }
  const round = find(model.rounds, sourceId, '共同安排');
  assert(!round.withdrawn && round.confirmed, 'INVALID_STATE', '只有已确认的共同安排可以标记或记录运动。');
  const title = round.confirmed.content?.title ?? round.wishSnapshot?.title ?? find(model.wishes, round.wishId, '愿望').title;
  return { date: round.confirmed.date, title };
}
function calendarSportMetrics(kind, value) {
  const required = CALENDAR_SPORT_REQUIRED.get(kind);
  const result = {};
  for (const [field, bounds] of Object.entries(CALENDAR_SPORT_NUMBERS)) {
    const { label, unit, max } = bounds;
    const swimmingDistance = kind === 'swim' && field === 'distanceKm';
    const min = swimmingDistance ? 0.001 : bounds.min;
    const scale = swimmingDistance ? 1000 : bounds.scale;
    const number = value[field];
    const isRequired = required.includes(field);
    if (number == null && !isRequired) continue;
    assert(isRequired || kind === 'run', 'VALIDATION', `${label}不适用于这种运动。`);
    assert(typeof number === 'number' && Number.isFinite(number) && number >= min && number <= max,
      'VALIDATION', `${label}需要在 ${min} 至 ${max} ${unit}之间。`);
    const scaled = Math.round(number * scale);
    const precisionError = swimmingDistance ? '游泳距离以米为最小单位。' : scale === 1 ? `${label}需要是整数。` : `${label}最多保留 2 位小数。`;
    assert(Math.abs(number * scale - scaled) < 1e-7, 'VALIDATION', precisionError);
    result[field] = scaled / scale;
  }
  if (value.note != null) result.note = text(value.note, '运动备注', 2000, true);
  return result;
}
function calendarSportUpdate(sport, value) {
  const submitted = Object.fromEntries(CALENDAR_SPORT_FIELDS.filter(field => value[field] !== undefined).map(field => [field, value[field]]));
  const result = calendarSportMetrics(sport.kind, { ...sport, ...submitted });
  if (sport.kind === 'run' && (result.paceSecondsPerKm === undefined || submitted.paceSecondsPerKm === undefined &&
      (result.durationMinutes !== sport.durationMinutes || result.distanceKm !== sport.distanceKm))) {
    // The client stores whole seconds as hundredths of a minute for compatibility.
    const durationSeconds = Math.round(result.durationMinutes * 60);
    result.paceSecondsPerKm = Math.max(1, Math.round(durationSeconds / result.distanceKm));
  }
  return result;
}
function saveCalendarSport(sport, value, now, source) {
  if (source) assert(source.date <= shanghaiMinute(now).slice(0, 10), 'VALIDATION', '只能记录今天或更早的运动。');
  const metrics = calendarSportUpdate(sport, value);
  const updatedAt = now.toISOString();
  if (source) Object.assign(sport, source, { recordedAt: updatedAt });
  for (const field of CALENDAR_SPORT_FIELDS) delete sport[field];
  Object.assign(sport, metrics, { updatedAt });
}
function markCalendarSport(model, actor, value, source, commandId, now) {
  const { sourceType, sourceId, kind, record } = value;
  assert(CALENDAR_SPORT_REQUIRED.has(kind), 'VALIDATION', '请选择有效的运动类型。');
  const shouldRecord = Object.hasOwn(value, 'record');
  if (shouldRecord) assert(plain(record), 'VALIDATION', '运动记录内容无效。');
  const sports = model.calendarSports || (model.calendarSports = []);
  const previous = sports.find(sport => sport.owner === actor && sport.sourceType === sourceType && sport.sourceId === sourceId);
  if (previous?.recordedAt) {
    assert(!shouldRecord, 'INVALID_STATE', '已记录这次运动，请编辑已有记录。');
    assert(previous.kind === kind, 'INVALID_STATE', '已记录的运动类型不能更改。');
    return;
  }
  const updatedAt = now.toISOString();
  const sport = previous || { id: freshId(sports, `calendarsport:${commandId}`), owner: actor, sourceType, sourceId,
    createdAt: updatedAt, recordedAt: null };
  Object.assign(sport, source, { kind, updatedAt });
  if (shouldRecord) saveCalendarSport(sport, record, now, source);
  if (!previous) sports.push(sport);
}
function validateCalendarSports(model) {
  if (model.calendarSports === undefined) return;
  assert(Array.isArray(model.calendarSports), 'VALIDATION', '日程运动记录数据无效。');
  unique(model.calendarSports, '日程运动');
  const sources = new Set();
  const personalById = new Map(model.personal.map(event => [event.id, event]));
  for (const sport of model.calendarSports) {
    assert(ACTORS.has(sport.owner) && CALENDAR_SPORT_SOURCES.has(sport.sourceType) && CALENDAR_SPORT_REQUIRED.has(sport.kind),
      'VALIDATION', '日程运动归属、来源或类型无效。');
    id(sport.sourceId, '日程标识');
    const personal = sport.sourceType === 'personal' && personalById.get(sport.sourceId);
    assert(!personal || personal.owner === sport.owner, 'VALIDATION', '日程运动只能关联本人的个人安排。');
    const key = `${sport.owner}\0${sport.sourceType}\0${sport.sourceId}`;
    assert(!sources.has(key), 'VALIDATION', '同一成员不能重复标记同一条日程。');
    sources.add(key);
    date(sport.date);
    text(sport.title, '日程运动标题', 120);
    const createdAt = canonicalUTCTimestamp(sport.createdAt, '标记时间');
    const updatedAt = canonicalUTCTimestamp(sport.updatedAt, '更新时间');
    assert(createdAt <= updatedAt, 'VALIDATION', '日程运动更新时间不能早于标记时间。');
    if (sport.recordedAt === null) {
      assert(CALENDAR_SPORT_FIELDS.every(field => sport[field] === undefined), 'VALIDATION', '待记录的日程运动不能包含已完成数据。');
      continue;
    }
    const recordedAt = canonicalUTCTimestamp(sport.recordedAt, '记录时间');
    assert(createdAt <= recordedAt && recordedAt <= updatedAt && sport.date <= shanghaiMinute(new Date(recordedAt)).slice(0, 10),
      'VALIDATION', '日程运动记录时间无效。');
    const metrics = calendarSportMetrics(sport.kind, sport);
    assert(CALENDAR_SPORT_FIELDS.every(field => sport[field] === metrics[field]), 'VALIDATION', '日程运动数据格式无效。');
  }
}
function snapshotSize(model) {
  let json;
  try { json = JSON.stringify(model); } catch { fail('VALIDATION', '共享数据无法保存。'); }
  assert(typeof json === 'string', 'VALIDATION', '共享数据无效。');
  assert(Buffer.byteLength(json, 'utf8') <= MAX_BYTES, 'STORAGE_LIMIT', '共享数据超过保存容量，请先导出整理。');
  return json;
}
function unique(records, field) {
  const found = new Set();
  for (const record of records) {
    assert(plain(record), 'VALIDATION', `${field}记录无效。`);
    id(record.id);
    assert(!found.has(record.id), 'VALIDATION', `${field}包含重复记录。`);
    found.add(record.id);
  }
  return found;
}
function validateStoredSlot(value, round, confirmed) {
  const time = slot(value);
  id(value.id, '时间提议标识');
  assert(weekOf(time.date) === round.weekStart, 'VALIDATION', '时间安排与所属周不一致。');
  assert(plain(value.votes) && typeof value.votes.A === 'boolean' && typeof value.votes.B === 'boolean', 'VALIDATION', '时间确认记录无效。');
  const votes = Number(value.votes.A) + Number(value.votes.B);
  assert(confirmed ? votes === 2 : votes === 1, 'VALIDATION', '时间确认人数无效。');
  if(value.content!==undefined){
    assert(plain(value.content),'VALIDATION','修改内容无效。');
    text(value.content.title,'事项',120);text(value.content.note,'补充想法',2000,true);duration(value.content.duration);
  }
}
function operationEvents(before, after, actor, command, at) {
  const type=command.type, payload=command.payload;
  if(type==='activity.read' || !/^(wish\.|round\.|time\.|schedule\.|personal\.)/.test(type))return [];
  if(JSON.stringify([before.wishes,before.rounds,before.personal])===JSON.stringify([after.wishes,after.rounds,after.personal]))return [];
  const previous=before.rounds.find(r=>r.id===payload.roundId);
  const round=after.rounds.find(r=>r.id===payload.roundId) || (type==='schedule.offer'?after.rounds.find(r=>r.proposal?.id===`proposal:${command.id}`):type==='round.promote'?after.rounds.find(r=>r.wishId===payload.wishId && r.weekStart===payload.weekStart):null);
  const wishId=payload.wishId || round?.wishId || (type==='wish.create'?`wish:${command.id}`:null);
  const wish=after.wishes.find(w=>w.id===wishId);
  const personal=after.personal.find(e=>e.id===(payload.id || `personal:${command.id}`));
  let kind=type;
  if(type==='time.withdraw')kind=previous?.proposal?.votes[actor]?'schedule.withdraw':'schedule.decline';
  if(type==='time.confirm')kind='schedule.confirm';
  if(type==='round.respond')kind=payload.value==='no'?'schedule.decline':payload.value==='talk'?'schedule.defer':'schedule.intent';
  if(type==='round.return')kind='schedule.withdraw';
  if(type==='round.cancel')kind='schedule.cancel';
  if(type==='time.propose' || type==='round.update'){
    const oldTime=previous?.proposal || previous?.confirmed, newTime=round?.proposal || round?.confirmed;
    kind=sameTime(oldTime,newTime)?'schedule.edit':oldTime?'schedule.adjust':'schedule.offer';
  }
  const current=round?.wishSnapshot || wish;
  const event={id:`activity:${command.id}`,sequence:after.revision,at,actor,kind,wishId:wishId || null,roundId:round?.id || null,title:current?.title || personal?.title || '已保存的事项'};
  const time=round?.proposal || round?.confirmed || previous?.proposal || previous?.confirmed || personal;
  if(time)event.time={date:time.date,start:time.start,end:time.end};
  const previousTime=previous?.proposal || previous?.confirmed;
  if(previousTime && time && !sameTime(previousTime,time))event.previousTime={date:previousTime.date,start:previousTime.start,end:previousTime.end};
  const previousWish=before.wishes.find(w=>w.id===wishId);
  if(previousWish && type==='wish.update' && previousWish.title!==event.title)event.previousTitle=previousWish.title;
  if(previous?.wishSnapshot?.title && previous.wishSnapshot.title!==event.title)event.previousTitle=previous.wishSnapshot.title;
  const result=[];
  if(type==='schedule.offer' && wish && !before.wishes.some(w=>w.id===wish.id)){const created={...event,id:event.id+':created',kind:'wish.create',title:wish.title};delete created.time;result.push(created);}
  result.push(event);return result;
}
function validateModel(model) {
  assert(plain(model) && model.schemaVersion === 2 && Number.isSafeInteger(model.revision) && model.revision >= 0, 'VALIDATION', '共享数据版本无效。');
  snapshotSize(model);
  for (const field of ['wishes', 'rounds', 'personal', 'memories']) {
    assert(Array.isArray(model[field]), 'VALIDATION', `${field}数据无效。`);
    unique(model[field], field);
  }
  validateCalendarSports(model);
  if (model.materialWishes !== undefined) {
    assert(Array.isArray(model.materialWishes), 'VALIDATION', '物料心愿单数据无效。');
    unique(model.materialWishes, '物料心愿单');
    for (const wish of model.materialWishes) {
      assert(ACTORS.has(wish.owner) && MATERIAL_WISH_STATUSES.has(wish.status), 'VALIDATION', '物料归属或状态无效。');
      const content = materialWishContent(wish);
      assert(Object.entries(content).every(([field, value]) => wish[field] === value), 'VALIDATION', '物料心愿单内容格式无效。');
      const createdAt = canonicalUTCTimestamp(wish.createdAt, '加入时间');
      const updatedAt = canonicalUTCTimestamp(wish.updatedAt, '更新时间');
      assert(createdAt <= updatedAt, 'VALIDATION', '物料更新时间不能早于加入时间。');
    }
  }
  if (model.requirements !== undefined) {
    assert(Array.isArray(model.requirements), 'VALIDATION', '需求池数据无效。');
    unique(model.requirements, '需求池');
    for (const requirement of model.requirements) {
      text(requirement.content, '需求', 2000);
      assert(ACTORS.has(requirement.author) && timestamp(requirement.createdAt), 'VALIDATION', '需求提交人或创建时间无效。');
    }
  }
  if (model.reflections !== undefined) {
    assert(Array.isArray(model.reflections), 'VALIDATION', '随手记数据无效。');
    unique(model.reflections, '随手记');
    for (const reflection of model.reflections) {
      text(reflection.content, '随手记', 1000);
      assert(ACTORS.has(reflection.owner) && timestamp(reflection.createdAt), 'VALIDATION', '随手记归属或创建时间无效。');
    }
  }
  const todoEventsById = new Map();
  if (model.todoEvents !== undefined) {
    assert(Array.isArray(model.todoEvents), 'VALIDATION', '待办事件数据无效。');
    unique(model.todoEvents, '待办事件');
    const titles = new Set();
    for (const event of model.todoEvents) {
      const title = text(event.title, '事件名称', 60);
      assert(ACTORS.has(event.owner) && timestamp(event.createdAt), 'VALIDATION', '待办事件归属或创建时间无效。');
      if (event.tag !== undefined) assert(TODO_EVENT_TAGS.has(event.tag), 'VALIDATION', '待办事件标签无效。');
      todoEventsById.set(event.id, event);
      if (event.endedAt !== undefined) canonicalUTCTimestamp(event.endedAt, '待办事件结束时间');
      if (event.deletedAt !== undefined) {
        canonicalUTCTimestamp(event.deletedAt, '待办事件删除时间');
        continue;
      }
      const key = JSON.stringify([event.owner, title]);
      assert(!titles.has(key), 'VALIDATION', '同一成员不能保存重名待办事件。');
      titles.add(key);
    }
    validateTodoEventHierarchy(todoEventsById);
  }
  if (model.todoBreaks !== undefined) {
    assert(Array.isArray(model.todoBreaks), 'VALIDATION', '休息时段数据无效。');
    unique(model.todoBreaks, '休息时段');
    for (const entry of model.todoBreaks) {
      todoBreakContent(entry);
      assert(ACTORS.has(entry.owner) && timestamp(entry.createdAt), 'VALIDATION', '休息时段归属或创建时间无效。');
    }
  }
  if (model.todoOffDuty !== undefined) {
    assert(plain(model.todoOffDuty) && Object.keys(model.todoOffDuty).every(owner => ACTORS.has(owner)), 'VALIDATION', '下工记录的成员无效。');
    for (const startedAt of Object.values(model.todoOffDuty)) canonicalUTCTimestamp(startedAt, '下工时间');
  }
  const meetingsById = new Map();
  if (model.todoMeetings !== undefined) {
    assert(Array.isArray(model.todoMeetings), 'VALIDATION', '会议数据无效。');
    unique(model.todoMeetings, '会议');
    for (const meeting of model.todoMeetings) {
      text(meeting.title, '会议名称', 120);
      text(meeting.description, '会议议程', 2000, true);
      assert(typeof meeting.description === 'string' && ACTORS.has(meeting.owner), 'VALIDATION', '会议归属或议程无效。');
      const createdAt = Date.parse(canonicalUTCTimestamp(meeting.createdAt, '会议创建时间'));
      const updatedAt = Date.parse(canonicalUTCTimestamp(meeting.updatedAt, '会议更新时间'));
      assert(updatedAt >= createdAt, 'VALIDATION', '会议更新时间不能早于创建时间。');
      if (meeting.completedAt !== undefined) canonicalUTCTimestamp(meeting.completedAt, '会议完成时间');
      if (meeting.deletedAt !== undefined) {
        const deletedAt = Date.parse(canonicalUTCTimestamp(meeting.deletedAt, '会议删除时间'));
        assert(deletedAt >= createdAt && deletedAt <= updatedAt, 'VALIDATION', '会议删除时间无效。');
      }
      if (meeting.meetingTime !== undefined) todoMeetingTime('meeting', meeting.meetingTime);
      if (meeting.eventId !== undefined) {
        const event = todoEventsById.get(id(meeting.eventId, '会议关联事件标识'));
        assert(event?.owner === meeting.owner, 'VALIDATION', '会议只能关联本人的已有事件。');
      }
      meetingsById.set(meeting.id, meeting);
    }
  }
  const todosById = new Map();
  if (model.todos !== undefined) {
    assert(Array.isArray(model.todos), 'VALIDATION', '待办数据无效。');
    unique(model.todos, '待办');
    for (const todo of model.todos) todosById.set(todo.id, todo);
    for (const todo of model.todos) {
      text(todo.title, '待办事项', 120);
      text(todo.note, '待办备注', 2000, true);
      if (todo.weight !== undefined) todoWeight(todo.weight);
      assert(ACTORS.has(todo.owner) && timestamp(todo.createdAt) && timestamp(todo.updatedAt), 'VALIDATION', '待办归属或时间无效。');
      if (todo.eventId !== undefined) {
        id(todo.eventId, '待办事件标识');
        const event = todoEventsById.get(todo.eventId);
        assert(event && event.owner === todo.owner, 'VALIDATION', '待办只能关联本人的已有事件。');
      }
      if (todo.followUpOf !== undefined) {
        const source = todosById.get(id(todo.followUpOf, '下一步来源事项标识'));
        assert(source && source !== todo && source.owner === todo.owner, 'VALIDATION', '下一步需要关联本人的另一项待办。');
      }
      if (todo.followUpOfMeeting !== undefined) {
        const meeting = meetingsById.get(id(todo.followUpOfMeeting, '下一步来源会议标识'));
        assert(meeting?.owner === todo.owner && todo.followUpOf === undefined, 'VALIDATION', '下一步只能关联本人的一个来源。');
      }
      assert(typeof todo.completed === 'boolean', 'VALIDATION', '待办完成状态无效。');
      assert(todo.completedAt == null || timestamp(todo.completedAt), 'VALIDATION', '待办完成时间无效。');
      assert(todo.completed ? timestamp(todo.completedAt) : todo.completedAt == null, 'VALIDATION', '待办完成状态与时间不一致。');
      assert(todo.deletedAt == null || timestamp(todo.deletedAt), 'VALIDATION', '待办删除时间无效。');
      if (todo.startedAt !== undefined) {
        assert(timestamp(todo.startedAt), 'VALIDATION', '待办开始时间无效。');
        assert(!todo.completed || Date.parse(todo.completedAt) >= Date.parse(todo.startedAt), 'VALIDATION', '待办完成时间不能早于开始时间。');
        assert(todo.completed || !todo.deletedAt, 'VALIDATION', '已开始且未完成的待办不能删除。');
      }
      if (todo.pausePeriods !== undefined) validateTodoPausePeriods(todo);
      if (todo.communication !== undefined) validateTodoCommunication(todo);
      if (todo.meetingId !== undefined) {
        const meeting = meetingsById.get(id(todo.meetingId, '待办所转会议标识'));
        assert(todo.completed && todo.communication === undefined && meeting?.owner === todo.owner && meeting.sourceTodoId === todo.id,
          'VALIDATION', '待办与转入会议的关联无效。');
      }
    }
  }
  for (const meeting of meetingsById.values()) {
    if (meeting.sourceTodoId === undefined) continue;
    const source = todosById.get(id(meeting.sourceTodoId, '会议来源待办标识'));
    assert(source?.meetingId === meeting.id && source.owner === meeting.owner && Date.parse(meeting.createdAt) >= Date.parse(source.completedAt),
      'VALIDATION', '会议只能由本人的待办转入。');
  }
  if (model.todoFocus !== undefined) {
    assert(plain(model.todoFocus) && Object.keys(model.todoFocus).every(owner => ACTORS.has(owner)), 'VALIDATION', '当前待办记录无效。');
    for (const owner of ['A', 'B']) {
      const focus = model.todoFocus[owner];
      if (focus === undefined || focus === null) continue;
      assert(plain(focus) && timestamp(focus.selectedAt), 'VALIDATION', '当前待办选择时间无效。');
      id(focus.todoId, '当前待办标识');
      const todo = (model.todos || []).find(item => item.id === focus.todoId);
      assert(todo && todo.owner === owner && !todo.completed && !todo.deletedAt, 'VALIDATION', '当前待办必须是本人的未完成事项。');
    }
  }
  if (model.todoSlots !== undefined) {
    assert(plain(model.todoSlots) && Object.keys(model.todoSlots).every(owner => ACTORS.has(owner)), 'VALIDATION', '进行中待办格子数据无效。');
    for (const owner of Object.keys(model.todoSlots)) {
      const slots = model.todoSlots[owner];
      assert(Array.isArray(slots) && slots.length >= DEFAULT_TODO_SLOT_COUNT, 'VALIDATION', '进行中待办至少需要四个格子。');
      const selected = new Set();
      for (const ref of slots) {
        if (ref === null) continue;
        assert(plain(ref) && timestamp(ref.selectedAt), 'VALIDATION', '待办格子的选择时间无效。');
        id(ref.todoId, '待办格子的事项标识');
        const todo = (model.todos || []).find(item => item.id === ref.todoId);
        assert(todo && todo.owner === owner && !todo.completed && !todo.deletedAt, 'VALIDATION', '待办格子只能放本人的未完成事项。');
        assert(!selected.has(ref.todoId), 'VALIDATION', '同一事项不能同时放入两个格子。');
        selected.add(ref.todoId);
      }
    }
  }
  for (const todo of model.todos || []) {
    if (todo.startedAt !== undefined && !todo.completed) {
      assert(todoSlotsFor(model, todo.owner).some(ref => ref?.todoId === todo.id), 'VALIDATION', '已开始的待办需要保留在进行中格子里。');
    }
  }
  if (model.foods !== undefined) {
    assert(Array.isArray(model.foods), 'VALIDATION', '食材库数据无效。');
    const foodIds = unique(model.foods, '食材库');
    for (const food of model.foods) {
      foodContent(food);
      assert(ACTORS.has(food.owner) && ACTORS.has(food.updatedBy) && timestamp(food.createdAt) && timestamp(food.updatedAt), 'VALIDATION', '食材归属或维护时间无效。');
      assert(food.deletedAt == null || timestamp(food.deletedAt), 'VALIDATION', '食材删除时间无效。');
      if (food.mergedIntoFoodId !== undefined) {
        const targetFoodId = id(food.mergedIntoFoodId, '合并保留食材标识');
        assert(food.deletedAt && targetFoodId !== food.id && foodIds.has(targetFoodId), 'VALIDATION', '合并食材的指向无效。');
      }
    }
  }
  if (model.dietGoals !== undefined) {
    assert(Array.isArray(model.dietGoals), 'VALIDATION', '饮食目标预设数据无效。');
    unique(model.dietGoals, '饮食目标预设');
    for (const goal of model.dietGoals) {
      dietGoalContent(goal);
      assert(ACTORS.has(goal.owner) && timestamp(goal.createdAt) && timestamp(goal.updatedAt), 'VALIDATION', '饮食目标归属或时间无效。');
      assert(goal.deletedAt == null || timestamp(goal.deletedAt), 'VALIDATION', '饮食目标删除时间无效。');
    }
  }
  if (model.dietDayGoals !== undefined) {
    assert(Array.isArray(model.dietDayGoals), 'VALIDATION', '每日饮食目标数据无效。');
    unique(model.dietDayGoals, '每日饮食目标');
    for (const selected of model.dietDayGoals) {
      date(selected.date); id(selected.goalId, '目标预设标识'); dietGoalContent(selected.goalSnapshot);
      assert(ACTORS.has(selected.owner) && timestamp(selected.updatedAt), 'VALIDATION', '每日饮食目标归属或时间无效。');
      assert(selected.id === `daygoal:${selected.owner}:${selected.date}`, 'VALIDATION', '每日饮食目标标识无效。');
      const goal = (model.dietGoals || []).find(item => item.id === selected.goalId);
      assert(!goal || goal.owner === selected.owner, 'VALIDATION', '每日饮食目标与预设归属不一致。');
    }
  }
  if (model.dietEntries !== undefined) {
    assert(Array.isArray(model.dietEntries), 'VALIDATION', '饮食记录数据无效。');
    unique(model.dietEntries, '饮食记录');
    for (const entry of model.dietEntries) {
      if (entry.foodId !== undefined) {
        date(entry.date); id(entry.foodId, '食材标识'); positiveAmount(entry.quantity, '食用份数');
        foodContent(entry.foodSnapshot); text(entry.note, '食量备注', 500, true);
        dietNutrition(model, entry);
      } else legacyDietContent(entry);
      assert(ACTORS.has(entry.owner) && timestamp(entry.createdAt) && timestamp(entry.updatedAt), 'VALIDATION', '饮食记录归属或时间无效。');
      assert(entry.deletedAt == null || timestamp(entry.deletedAt), 'VALIDATION', '饮食记录删除时间无效。');
    }
  }
  if (model.weightEntries !== undefined) {
    assert(Array.isArray(model.weightEntries), 'VALIDATION', '体重记录数据无效。');
    unique(model.weightEntries, '体重记录');
    const days = new Set();
    for (const entry of model.weightEntries) {
      weightContent(entry);
      assert(ACTORS.has(entry.owner) && timestamp(entry.createdAt) && timestamp(entry.updatedAt), 'VALIDATION', '体重归属或保存时间无效。');
      assert(entry.id === `weight:${entry.owner}:${entry.date}`, 'VALIDATION', '体重记录标识无效。');
      assert(entry.deletedAt == null || timestamp(entry.deletedAt), 'VALIDATION', '体重删除时间无效。');
      assert(entry.date <= shanghaiMinute(new Date(entry.updatedAt)).slice(0, 10), 'VALIDATION', '体重日期不能晚于保存日期。');
      const key = `${entry.owner}:${entry.date}`;
      assert(!days.has(key), 'VALIDATION', '同一成员在同一天只能有一条体重记录。');
      days.add(key);
    }
  }
  if (model.exercises !== undefined) {
    assert(Array.isArray(model.exercises), 'VALIDATION', '健身动作库数据无效。');
    unique(model.exercises, '健身动作库');
    for (const exercise of model.exercises) {
      exerciseContent(exercise);
      assert(ACTORS.has(exercise.owner) && ACTORS.has(exercise.updatedBy) && timestamp(exercise.createdAt) && timestamp(exercise.updatedAt), 'VALIDATION', '健身动作归属或维护时间无效。');
      assert(exercise.deletedAt == null || timestamp(exercise.deletedAt), 'VALIDATION', '健身动作删除时间无效。');
    }
  }
  if (model.workoutEntries !== undefined) {
    assert(Array.isArray(model.workoutEntries), 'VALIDATION', '训练记录数据无效。');
    unique(model.workoutEntries, '训练记录');
    for (const entry of model.workoutEntries) {
      workoutValues(entry); id(entry.exerciseId, '动作标识'); exerciseContent(entry.exerciseSnapshot);
      assert(ACTORS.has(entry.owner) && timestamp(entry.createdAt) && timestamp(entry.updatedAt), 'VALIDATION', '训练记录归属或时间无效。');
      assert(entry.deletedAt == null || timestamp(entry.deletedAt), 'VALIDATION', '训练记录删除时间无效。');
      assert(entry.date <= shanghaiMinute(new Date(entry.updatedAt)).slice(0, 10), 'VALIDATION', '训练日期不能晚于保存日期。');
    }
  }
  if (model.workoutDays !== undefined) {
    assert(Array.isArray(model.workoutDays), 'VALIDATION', '每日健身地点数据无效。');
    unique(model.workoutDays, '每日健身地点');
    const days = new Set();
    for (const day of model.workoutDays) {
      date(day.date); workoutLocation(day.location);
      assert(ACTORS.has(day.owner) && timestamp(day.createdAt) && timestamp(day.updatedAt), 'VALIDATION', '每日健身地点归属或时间无效。');
      assert(day.id === `workoutday:${day.owner}:${day.date}`, 'VALIDATION', '每日健身地点标识无效。');
      const key = `${day.owner}:${day.date}`;
      assert(!days.has(key), 'VALIDATION', '同一成员在同一天只能有一个健身地点。');
      days.add(key);
      assert(day.date <= shanghaiMinute(new Date(day.updatedAt)).slice(0, 10), 'VALIDATION', '健身日期不能晚于保存日期。');
    }
  }
  if (model.workoutTemplates !== undefined) {
    assert(Array.isArray(model.workoutTemplates), 'VALIDATION', '训练模板数据无效。');
    unique(model.workoutTemplates, '训练模板');
    for (const template of model.workoutTemplates) {
      workoutTemplateName(template.name);
      for (const exerciseId of workoutPlanItems(template.exerciseIds)) id(exerciseId, '动作标识');
      if (template.targets !== undefined) workoutTemplateTargets(template.targets, template.exerciseIds.length);
      assert(ACTORS.has(template.owner) && timestamp(template.createdAt) && timestamp(template.updatedAt), 'VALIDATION', '训练模板归属或时间无效。');
      assert(template.deletedAt == null || timestamp(template.deletedAt), 'VALIDATION', '训练模板删除时间无效。');
    }
  }
  if (model.workoutPlans !== undefined) {
    assert(Array.isArray(model.workoutPlans), 'VALIDATION', '训练计划数据无效。');
    unique(model.workoutPlans, '训练计划');
    const templates = new Map((model.workoutTemplates || []).map(template => [template.id, template]));
    const workoutEntries = new Map((model.workoutEntries || []).map(entry => [entry.id, entry]));
    const linkedEntries = new Set();
    for (const plan of model.workoutPlans) {
      const day = date(plan.date);
      workoutTemplateName(plan.templateName);
      assert(ACTORS.has(plan.owner) && timestamp(plan.createdAt) && timestamp(plan.updatedAt), 'VALIDATION', '训练计划归属或时间无效。');
      assert(plan.id === `workoutplan:${plan.owner}:${day}` && day <= shanghaiMinute(new Date(plan.createdAt)).slice(0, 10), 'VALIDATION', '训练计划标识或日期无效。');
      assert(templates.get(id(plan.templateId, '训练模板标识'))?.owner === plan.owner, 'VALIDATION', '训练计划的模板归属无效。');
      unique(workoutPlanItems(plan.items), '计划动作');
      for (const item of plan.items) {
        id(item.exerciseId, '动作标识');
        exerciseContent(item.exerciseSnapshot);
        if (item.target !== undefined) workoutTarget(item.target);
        if (item.entryId === undefined) continue;
        const entry = workoutEntries.get(id(item.entryId, '训练记录标识'));
        assert(entry && !entry.deletedAt && entry.owner === plan.owner && entry.date === day && entry.exerciseId === item.exerciseId && !linkedEntries.has(entry.id), 'VALIDATION', '计划动作关联的训练记录无效。');
        linkedEntries.add(entry.id);
      }
    }
  }
  if(model.activity!==undefined){
    assert(Array.isArray(model.activity),'VALIDATION','操作日志无效。');unique(model.activity,'操作日志');
    for(const event of model.activity){
      assert(ACTORS.has(event.actor) && timestamp(event.at) && Number.isSafeInteger(event.sequence) && event.sequence>0 && event.sequence<=model.revision,'VALIDATION','操作日志归属或时间无效。');
      text(event.kind,'操作类型',80);text(event.title,'事项',120);
      assert(event.wishId===null || typeof event.wishId==='string','VALIDATION','操作日志关联无效。');
    }
  }
  if(model.activityRead!==undefined){
    assert(plain(model.activityRead),'VALIDATION','动态阅读记录无效。');
    for(const key of ['A','B'])assert(model.activityRead[key]===undefined || Number.isSafeInteger(model.activityRead[key]) && model.activityRead[key]>=0 && model.activityRead[key]<=model.revision,'VALIDATION','动态阅读位置无效。');
  }
  if(model.releaseSeen!==undefined){
    assert(plain(model.releaseSeen),'VALIDATION','版本阅读记录无效。');
    for(const actor of ['A','B'])assert(model.releaseSeen[actor]===undefined || RELEASE_VERSIONS.has(model.releaseSeen[actor]),'VALIDATION','版本阅读记录无效。');
  }
  const wishIds = new Set(model.wishes.map(wish => wish.id));
  for (const wish of model.wishes) {
    text(wish.title, '愿望', 120); text(wish.note, '补充想法', 2000, true); duration(wish.duration);
    assert(ACTORS.has(wish.owner) && timestamp(wish.createdAt), 'VALIDATION', '愿望归属或创建时间无效。');
    assert(wish.deletedAt === undefined || wish.deletedAt === null || timestamp(wish.deletedAt), 'VALIDATION', '愿望删除时间无效。');
  }
  const roundKeys = new Set();
  for (const round of model.rounds) {
    assert(wishIds.has(round.wishId), 'VALIDATION', '安排找不到对应的愿望。');
    if (round.wishSnapshot !== undefined) {
      assert(plain(round.wishSnapshot), 'VALIDATION', '本轮愿望记录无效。');
      text(round.wishSnapshot.title, '本轮愿望', 120);
      text(round.wishSnapshot.note, '本轮补充想法', 2000, true);
      duration(round.wishSnapshot.duration);
    }
    week(round.weekStart);
    const key = `${round.wishId}\0${round.weekStart}`;
    assert(!roundKeys.has(key), 'VALIDATION', '同一愿望在同一周包含重复轮次。');
    roundKeys.add(key);
    assert(plain(round.intent) && INTENTS.has(round.intent.A) && INTENTS.has(round.intent.B), 'VALIDATION', '双方意愿记录无效。');
    assert(typeof round.withdrawn === 'boolean' && timestamp(round.createdAt), 'VALIDATION', '安排状态无效。');
    assert(round.proposal === null || plain(round.proposal), 'VALIDATION', '候选时间无效。');
    assert(round.confirmed === null || plain(round.confirmed), 'VALIDATION', '正式时间无效。');
    if (round.proposal || round.confirmed) {
      assert(!round.withdrawn && round.intent.A === 'yes' && round.intent.B === 'yes', 'VALIDATION', '尚未共同同意的事项不能包含时间安排。');
      if (round.proposal) validateStoredSlot(round.proposal, round, false);
      if (round.confirmed) validateStoredSlot(round.confirmed, round, true);
      assert(!round.proposal || !round.confirmed || round.proposal.id !== round.confirmed.id, 'VALIDATION', '新旧时间提议不能使用同一标识。');
    }
  }
  for (const event of model.personal) {
    text(event.title, '个人安排', 120); slot(event);
    assert(ACTORS.has(event.owner) && timestamp(event.createdAt), 'VALIDATION', '个人安排归属或创建时间无效。');
    assert(event.deletedAt == null || timestamp(event.deletedAt), 'VALIDATION', '个人安排删除时间无效。');
  }
  assert(plain(model.workdays), 'VALIDATION', '工作日设置无效。');
  for (const [key, value] of Object.entries(model.workdays)) {
    assert(validDate(key) && typeof value === 'boolean', 'VALIDATION', '工作日设置无效。');
  }
  for (const memory of model.memories) {
    text(memory.title, '记事', 120); text(memory.note, '感受', 2000, true); date(memory.date); minutes(memory.start);
    assert(['A', 'B', 'both'].includes(memory.participants) && ACTORS.has(memory.author) && timestamp(memory.createdAt), 'VALIDATION', '记事参与人或创建时间无效。');
  }
}
function copy(model) { return JSON.parse(JSON.stringify(model)); }
function createEmptyModel() {
  return { schemaVersion: 2, revision: 0, wishes: [], rounds: [], personal: [], workdays: {}, memories: [], requirements: [] };
}
function find(records, recordId, name) {
  id(recordId);
  const record = records.find(item => item.id === recordId);
  assert(record, 'NOT_FOUND', `找不到${name}，请刷新后重试。`);
  return record;
}
function activeRound(model, roundId) {
  const round = find(model.rounds, roundId, '本轮安排');
  assert(!round.withdrawn, 'INVALID_STATE', '这轮安排已留待以后，请先重新提出。');
  return round;
}
function wishSnapshot(wish) {
  return { title: wish.title, note: wish.note === undefined ? '' : wish.note, duration: wish.duration };
}
function ownWish(model, wishId, actor) {
  const wish = find(model.wishes, wishId, '愿望');
  assert(wish.owner === actor, 'FORBIDDEN', '只能编辑、删除或恢复自己创建的愿望。');
  return wish;
}
function agreed(round) {
  assert(round.intent.A === 'yes' && round.intent.B === 'yes', 'INVALID_STATE', '双方都同意做这件事后，才能安排具体时间。');
}
function currentProposal(round, proposalId) {
  id(proposalId, '时间提议标识');
  assert(round.proposal && round.proposal.id === proposalId, 'STALE_PROPOSAL', '时间提议已经变化，请查看最新时间后重新回应。');
  return round.proposal;
}
function overlap(a, b) {
  return a.date === b.date && minutes(a.start) < minutes(b.end) && minutes(b.start) < minutes(a.end);
}
function noConflict(model, time, owners, excludedRoundId = null, excludedPersonalId = null) {
  const personal = model.personal.find(event => !event.deletedAt && event.id !== excludedPersonalId && owners.includes(event.owner) && overlap(event, time));
  if (personal) fail('SCHEDULE_CONFLICT', `与${personal.owner === 'A' ? '成员 A' : '成员 B'}的“${personal.title}” ${personal.start}–${personal.end}冲突。`);
  const round = model.rounds.find(item => item.id !== excludedRoundId && !item.withdrawn && !item.proposal && item.confirmed && overlap(item.confirmed, time));
  if (round) {
    const wish = model.wishes.find(item => item.id === round.wishId);
    fail('SCHEDULE_CONFLICT', `与共同安排“${round.wishSnapshot ? round.wishSnapshot.title : wish.title}” ${round.confirmed.start}–${round.confirmed.end}冲突。`);
  }
}
function sameTime(a, b) {
  return Boolean(a && b && a.date === b.date && a.start === b.start && a.end === b.end);
}
function freshId(records, value) {
  assert(!records.some(record => record.id === value), 'CONFLICT', '这项请求已经存在，请刷新数据。');
  return value;
}

function applyCommand(model, actor, command, options = {}) {
  assert(ACTORS.has(actor), 'FORBIDDEN', '只有已绑定的两名成员可以操作。');
  assert(plain(command), 'VALIDATION', '操作请求无效。');
  assert(typeof command.id === 'string' && command.id.length <= 128, 'VALIDATION', '请求标识无效。');
  id(command.id, '请求标识');
  assert(typeof command.type === 'string' && plain(command.payload), 'VALIDATION', '操作类型或内容无效。');
  validateModel(model);
  const now = clock(options);
  const createdAt = now.toISOString();
  const next = copy(model);
  const value = command.payload;
  switch (command.type) {
    case 'release.ack': {
      assert(RELEASE_VERSIONS.has(value.version),'VALIDATION','公告版本无效。');
      const seen = next.releaseSeen?.[actor];
      const versions = [...RELEASE_VERSIONS];
      next.releaseSeen={...(next.releaseSeen || {}),[actor]:versions.indexOf(seen)>versions.indexOf(value.version)?seen:value.version};
      break;
    }
    case 'requirement.create': {
      next.requirements = next.requirements || [];
      next.requirements.push({
        id: freshId(next.requirements, `requirement:${command.id}`),
        content: text(value.content, '需求', 2000), author: actor, createdAt
      });
      break;
    }
    case 'reflection.create': {
      next.reflections = next.reflections || [];
      next.reflections.push({
        id: freshId(next.reflections, `reflection:${command.id}`),
        owner: actor, content: text(value.content, '随手记', 1000), createdAt
      });
      break;
    }
    case 'todo.break.add': {
      const content = todoBreakContent(value);
      assert(content.date <= shanghaiMinute(now).slice(0, 10), 'VALIDATION', '休息时段只能记录今天或过去的日期。');
      next.todoBreaks = next.todoBreaks || [];
      next.todoBreaks.push({ id: freshId(next.todoBreaks, `todo-break:${command.id}`), owner: actor, ...content, createdAt });
      break;
    }
    case 'todo.break.delete': {
      const entry = find(next.todoBreaks || [], value.breakId, '休息时段');
      assert(entry.owner === actor, 'FORBIDDEN', '只能移除自己的休息时段。');
      next.todoBreaks = next.todoBreaks.filter(item => item.id !== entry.id);
      break;
    }
    case 'todo.break.setDay': {
      const day = date(value.date);
      assert(day <= shanghaiMinute(now).slice(0, 10), 'VALIDATION', '休息时段只能记录今天或过去的日期。');
      const ranges = mergeTodoBreakRanges(day, value.ranges);
      assert(Array.isArray(value.expectedIds), 'VALIDATION', '需要提供当天休息记录的标识列表。');
      const expected = new Set();
      for (const entryId of value.expectedIds) expected.add(id(entryId, '休息记录标识'));
      assert(expected.size === value.expectedIds.length, 'VALIDATION', '休息记录标识不能重复。');

      const records = next.todoBreaks || [];
      const isOwnDay = entry => entry.owner === actor && entry.date === day;
      const current = records.filter(isOwnDay);
      assert(current.length === expected.size && current.every(entry => expected.has(entry.id)), 'BREAKS_CHANGED', '当天的休息时段已在另一窗口调整，请退出后重新打开。');

      const byRange = new Map(current.map(entry => [`${entry.start}/${entry.end}`, entry]));
      const replacement = ranges.map((range, index) => byRange.get(`${range.start}/${range.end}`) || {
        id: freshId(records, `todo-break:${command.id}:${index}`), owner: actor, ...range, createdAt
      });
      if (replacement.length === current.length && replacement.every(entry => expected.has(entry.id))) break;
      next.todoBreaks = records.filter(entry => !isOwnDay(entry)).concat(replacement);
      break;
    }
    case 'todo.break.clockOut': {
      assert(Object.keys(value).length === 0, 'VALIDATION', '下工无需提供参数。');
      if (next.todoOffDuty?.[actor] !== undefined) break;
      const [day, time] = shanghaiMinute(now).split(' ');
      if (next.todoBreaks?.some(entry => todoBreakCovers(entry, actor, day, time))) break;
      date(day);
      next.todoOffDuty = { ...(next.todoOffDuty || {}), [actor]: createdAt };
      break;
    }
    case 'todo.break.clockIn': {
      assert(Object.keys(value).length === 0, 'VALIDATION', '上工无需提供参数。');
      const startedAt = next.todoOffDuty?.[actor];
      const [lastDay, lastTime] = shanghaiMinute(now).split(' ');
      const records = next.todoBreaks || [];
      const isCovering = entry => todoBreakCovers(entry, actor, lastDay, lastTime);
      if (startedAt === undefined && !records.some(isCovering)) break;
      const clockOutTime = startedAt === undefined ? null : new Date(startedAt);
      assert(!clockOutTime || now >= clockOutTime, 'VALIDATION', '上工时间不能早于下工时间。');
      date(lastDay);
      const usedIds = new Set(records.map(entry => entry.id));
      const newBreakId = suffix => {
        const key = `todo-break:${command.id}:${suffix}`;
        assert(!usedIds.has(key), 'CONFLICT', '这项请求已经存在，请刷新数据。');
        usedIds.add(key);
        return key;
      };
      const updated = records.flatMap((entry, index) => {
        if (!isCovering(entry)) return [entry];
        if (entry.start === lastTime) return [];
        return [{ ...entry, id: newBreakId(`trim:${index}`), end: lastTime }];
      });
      if (clockOutTime) {
        const [firstDay, firstTime] = shanghaiMinute(clockOutTime).split(' ');
        const cursor = new Date(`${date(firstDay)}T00:00:00.000Z`);
        let addedBytes = 0;
        for (let day = firstDay; day <= lastDay; day = cursor.toISOString().slice(0, 10)) {
          const start = day === firstDay ? firstTime : '00:00';
          const end = day === lastDay ? lastTime : '24:00';
          if (start < end) {
            const entry = { id: newBreakId(day), owner: actor, date: day, start, end, createdAt };
            addedBytes += Buffer.byteLength(JSON.stringify(entry), 'utf8');
            assert(addedBytes <= MAX_BYTES, 'STORAGE_LIMIT', '共享数据超过保存容量，请先导出整理。');
            updated.push(entry);
          }
          cursor.setUTCDate(cursor.getUTCDate() + 1);
        }
        delete next.todoOffDuty[actor];
        if (!Object.keys(next.todoOffDuty).length) delete next.todoOffDuty;
      }
      if (next.todoBreaks || updated.length) next.todoBreaks = updated;
      break;
    }
    case 'todo.event.create': {
      const events = next.todoEvents || [];
      const title = text(value.title, '事件名称', 60);
      assert(!nonDeletedTodoEventWithTitle(events, actor, title), 'VALIDATION', '已经有同名的待办事件，请换个名称。');
      const parentId = value.parentId == null ? undefined : activeTodoParent(events, actor, value.parentId).id;
      const tag = Object.hasOwn(value, 'tag') ? todoEventTag(value.tag, parentId) : undefined;
      createTodoEvent(next, actor, title, command.id, createdAt, parentId, tag);
      break;
    }
    case 'todo.event.rename': {
      const events = next.todoEvents || [];
      const event = find(events, value.eventId, '待办事件');
      assert(event.owner === actor, 'FORBIDDEN', '只能修改自己的待办事件名称。');
      assert(!event.deletedAt, 'INVALID_STATE', '这条待办事件已删除，请刷新后重试。');
      const title = text(value.title, '事件名称', 60);
      if (event.title.trim() !== title) {
        assert(!nonDeletedTodoEventWithTitle(events, actor, title), 'VALIDATION', '已经有同名的待办事件，请换个名称。');
        event.title = title;
      }
      if (Object.hasOwn(value, 'tag')) {
        const tag = todoEventTag(value.tag, event.parentId);
        if (tag === undefined) delete event.tag;
        else event.tag = tag;
      }
      break;
    }
    case 'todo.event.setParent': {
      const events = next.todoEvents || [];
      const event = find(events, value.eventId, '待办事件');
      assert(event.owner === actor, 'FORBIDDEN', '只能调整自己的待办事件。');
      assert(!event.deletedAt, 'INVALID_STATE', '这条待办事件已删除，请刷新后重试。');
      if (value.parentId === null) {
        delete event.parentId;
      } else {
        const parent = activeTodoParent(events, actor, value.parentId, event.parentId);
        assert(parent.id !== event.id, 'VALIDATION', '待办事件不能成为自己的父事件。');
        event.parentId = parent.id;
      }
      break;
    }
    case 'todo.event.setEnded': {
      const event = find(next.todoEvents || [], value.eventId, '待办事件');
      assert(event.owner === actor, 'FORBIDDEN', '只能调整自己的待办事件。');
      assert(!event.deletedAt, 'INVALID_STATE', '这条待办事件已删除，请刷新后重试。');
      assert(typeof value.ended === 'boolean', 'VALIDATION', '请选择有效的事件状态。');
      if (value.ended && !event.endedAt) event.endedAt = createdAt;
      if (!value.ended) delete event.endedAt;
      break;
    }
    case 'todo.event.delete': {
      const event = find(next.todoEvents || [], value.eventId, '待办事件');
      assert(event.owner === actor, 'FORBIDDEN', '只能删除自己的待办事件。');
      if (!event.deletedAt) event.deletedAt = createdAt;
      break;
    }
    case 'todo.create': {
      let followUpOf;
      if (Object.hasOwn(value, 'followUpOf')) {
        const source = find(next.todos || [], value.followUpOf, '下一步的来源事项');
        assert(source.owner === actor, 'FORBIDDEN', '只能关联自己的待办事项。');
        assert(source.completed && !source.deletedAt, 'INVALID_STATE', '只能为已完成且未删除的事项记录下一步。');
        followUpOf = source.id;
      }
      const todo = createTodo(next, actor, value, command.id, createdAt, followUpOf);
      if (Object.hasOwn(value, 'slot')) assignTodoSlot(next, actor, value.slot, todo.id, createdAt);
      break;
    }
    case 'todo.recordCompleted': {
      const title = text(value.title, '待办事项', 120);
      const startedAt = Object.hasOwn(value, 'startedAt') ? canonicalUTCTimestamp(value.startedAt, '开始时间') : undefined;
      const completedAt = canonicalUTCTimestamp(value.completedAt, '完成时间');
      assert(startedAt === undefined || Date.parse(startedAt) <= Date.parse(completedAt), 'VALIDATION', '完成时间不能早于开始时间。');
      assert(Date.parse(completedAt) <= now.getTime(), 'VALIDATION', '完成时间不能晚于当前时间。');
      next.todos = next.todos || [];
      const todo = {
        id: freshId(next.todos, `todo:${command.id}`), title, note: '', weight: 1,
        owner: actor, completed: true, ...(startedAt === undefined ? {} : { startedAt }), completedAt, createdAt, updatedAt: createdAt
      };
      applyTodoEvent(next, actor, todo, value, command.id, createdAt);
      next.todos.push(todo);
      break;
    }
    case 'todo.update': {
      const todo = find(next.todos || [], value.todoId, '待办事项');
      assert(todo.owner === actor, 'FORBIDDEN', '只能管理自己的待办事项。');
      assert(!todo.deletedAt, 'INVALID_STATE', '这条待办已删除，请刷新后重试。');
      Object.assign(todo, { title: text(value.title, '待办事项', 120), note: text(value.note, '待办备注', 2000, true), updatedAt: createdAt });
      // Older clients omit weight. Preserve its stored value instead of
      // resetting a task's probability whenever they edit the title or note.
      if (value.weight !== undefined) todo.weight = todoWeight(value.weight);
      applyTodoEvent(next, actor, todo, value, command.id, createdAt);
      syncConvertedTodoEvent(next, todo, value, createdAt);
      break;
    }
    case 'todo.rename': {
      const todo = find(next.todos || [], value.todoId, '待办事项');
      assert(todo.owner === actor, 'FORBIDDEN', '只能管理自己的待办事项。');
      assert(!todo.deletedAt, 'INVALID_STATE', '这条待办已删除，请刷新后重试。');
      const title = text(value.title, '待办事项', 120);
      const previousEventId = todo.eventId;
      applyTodoEvent(next, actor, todo, value, command.id, createdAt);
      syncConvertedTodoEvent(next, todo, value, createdAt);
      if (todo.title !== title || todo.eventId !== previousEventId) Object.assign(todo, { title, updatedAt: createdAt });
      break;
    }
    case 'todo.focus': {
      const slots = todoSlotsFor(next, actor);
      if (value.todoId === null) {
        assertTodoSlotUnlocked(next, slots, 0, null);
        next.todoFocus = { ...(next.todoFocus || {}), [actor]: null };
        if (next.todoSlots !== undefined) {
          slots[0] = null;
          next.todoSlots = { ...next.todoSlots, [actor]: slots };
        }
        break;
      }
      const todo = find(next.todos || [], value.todoId, '待办事项');
      assert(todo.owner === actor, 'FORBIDDEN', '只能选择自己的待办事项。');
      assert(!todo.deletedAt && !todo.completed, 'INVALID_STATE', '只能选择尚未完成且未删除的待办事项。');
      assertTodoSlotUnlocked(next, slots, 0, todo.id);
      next.todoFocus = { ...(next.todoFocus || {}), [actor]: { todoId: todo.id, selectedAt: createdAt } };
      if (next.todoSlots !== undefined) {
        const updatedSlots = slots.map(ref => ref?.todoId === todo.id ? null : ref);
        updatedSlots[0] = { todoId: todo.id, selectedAt: createdAt };
        next.todoSlots = { ...next.todoSlots, [actor]: updatedSlots };
      }
      break;
    }
    case 'todo.slot.add': {
      assert(Object.keys(value).length === 0, 'VALIDATION', '增加待办格子无需提供参数。');
      const slots = todoSlotsFor(next, actor);
      slots.push(null);
      next.todoSlots = { ...(next.todoSlots || {}), [actor]: slots };
      break;
    }
    case 'todo.slot.set': {
      assignTodoSlot(next, actor, value.slot, value.todoId, createdAt);
      break;
    }
    case 'todo.slot.move': {
      const { from, to } = value;
      const slots = todoSlotsFor(next, actor);
      assert([from, to].every(index => Number.isSafeInteger(index) && index >= 0 && index < slots.length), 'VALIDATION', '请选择已有的待办格子。');
      if (from === to) break;
      const [moved] = slots.splice(from, 1);
      slots.splice(to, 0, moved);
      next.todoSlots = { ...(next.todoSlots || {}), [actor]: slots };
      break;
    }
    case 'todo.start': {
      const todo = find(next.todos || [], value.todoId, '待办事项');
      assert(todo.owner === actor, 'FORBIDDEN', '只能开始自己的待办事项。');
      assert(!todo.deletedAt && !todo.completed, 'INVALID_STATE', '只能开始尚未完成且未删除的待办事项。');
      assert(todoSlotsFor(next, actor).some(ref => ref?.todoId === todo.id), 'INVALID_STATE', '请先把待办放入进行中格子，再手动开始。');
      if (todo.startedAt === undefined) {
        assert(Date.parse(createdAt) >= Date.parse(todo.createdAt), 'VALIDATION', '开始时间不能早于待办创建时间。');
        Object.assign(todo, { startedAt: createdAt, updatedAt: createdAt });
      }
      break;
    }
    case 'todo.pause':
    case 'todo.resume': {
      const todo = find(next.todos || [], value.todoId, '待办事项');
      assert(todo.owner === actor, 'FORBIDDEN', '只能管理自己的待办事项。');
      assert(!todo.deletedAt && !todo.completed && todo.startedAt !== undefined, 'INVALID_STATE', '只有已开始且未完成的待办可以暂停或继续。');
      const lastPause = todo.pausePeriods?.at(-1);
      const isPaused = Boolean(lastPause && lastPause.endAt === undefined);
      const pausing = command.type === 'todo.pause';
      if (pausing === isPaused) break;
      if (pausing) {
        assert(now.getTime() >= Date.parse(lastPause?.endAt ?? todo.startedAt), 'VALIDATION', '暂停时间不能早于开始或上一次继续的时间。');
        todo.pausePeriods = [...(todo.pausePeriods || []), { startAt: createdAt }];
      } else {
        assert(now.getTime() >= Date.parse(lastPause.startAt), 'VALIDATION', '继续时间不能早于暂停时间。');
        lastPause.endAt = createdAt;
      }
      todo.updatedAt = createdAt;
      break;
    }
    case 'todo.adjustPause': {
      const todo = find(next.todos || [], value.todoId, '待办事项');
      assert(todo.owner === actor, 'FORBIDDEN', '只能修改自己的待办暂停记录。');
      assert(!todo.deletedAt && todo.pausePeriods?.length, 'INVALID_STATE', '这项待办没有可修改的暂停记录。');
      const index = value.index;
      assert(Number.isSafeInteger(index) && index >= 0 && index < todo.pausePeriods.length, 'VALIDATION', '请选择已有的暂停记录。');
      const period = todo.pausePeriods[index];
      const closed = period.endAt !== undefined;
      assert(Object.hasOwn(value, 'endAt') === closed, 'VALIDATION', closed ? '请填写继续时间。' : '任务还在暂停，请先继续再修改继续时间。');
      const startAt = canonicalUTCTimestamp(value.startAt, '暂停时间');
      const endAt = closed ? canonicalUTCTimestamp(value.endAt, '继续时间') : undefined;
      assert(Date.parse(startAt) <= now.getTime() && (!closed || Date.parse(endAt) <= now.getTime()), 'VALIDATION', '暂停和继续时间不能晚于当前时间。');
      if (period.startAt === startAt && period.endAt === endAt) break;
      period.startAt = startAt;
      if (closed) period.endAt = endAt;
      todo.updatedAt = createdAt;
      break;
    }
    case 'todo.removePause':
    case 'todo.mergePauses': {
      const todo = find(next.todos || [], value.todoId, '待办事项');
      assert(todo.owner === actor, 'FORBIDDEN', '只能修改自己的待办暂停记录。');
      const periods = todo.pausePeriods;
      assert(!todo.deletedAt && periods?.length, 'INVALID_STATE', '这项待办没有可修改的暂停记录。');
      const index = value.index;
      assert(Number.isSafeInteger(index) && index >= 0 && index < periods.length, 'VALIDATION', '请选择已有的暂停记录。');
      if (command.type === 'todo.removePause') {
        periods.splice(index, 1);
        if (!periods.length) delete todo.pausePeriods;
      } else {
        const first = periods[index], second = periods[index + 1];
        assert(second && first.endAt !== undefined, 'INVALID_STATE', '请选择相邻的两段暂停记录。');
        const counted = period => period.endAt === undefined || Date.parse(period.endAt) - Date.parse(period.startAt) > TODO_SHORT_PAUSE_MS;
        assert(counted(first) && counted(second), 'INVALID_STATE', '只能合并会从任务计时中扣除的暂停记录。');
        const merged = { startAt: first.startAt };
        if (second.endAt !== undefined) merged.endAt = second.endAt;
        periods.splice(index, 2, merged);
      }
      todo.updatedAt = createdAt;
      break;
    }
    case 'todo.adjustStart': {
      const todo = find(next.todos || [], value.todoId, '待办事项');
      assert(todo.owner === actor, 'FORBIDDEN', '只能修正自己的待办开始时间。');
      assert(!todo.deletedAt && todo.startedAt !== undefined, 'INVALID_STATE', '只能修正已记录开始时间且未删除的待办。');
      canonicalUTCTimestamp(value.startedAt, '开始时间');
      const adjusted = Date.parse(value.startedAt);
      assert(adjusted <= now.getTime(), 'VALIDATION', '开始时间不能晚于当前时间。');
      assert(!todo.completed || adjusted <= Date.parse(todo.completedAt), 'VALIDATION', '开始时间不能晚于完成时间。');
      const firstPause = todo.pausePeriods?.[0];
      assert(!firstPause || adjusted <= Date.parse(firstPause.startAt), 'VALIDATION', '开始时间不能晚于第一次暂停的时间。');
      if (adjusted !== Date.parse(todo.startedAt)) Object.assign(todo, { startedAt: value.startedAt, updatedAt: createdAt });
      break;
    }
    case 'todo.setCompleted': {
      const todo = find(next.todos || [], value.todoId, '待办事项');
      assert(todo.owner === actor, 'FORBIDDEN', '只能管理自己的待办事项。');
      assert(!todo.deletedAt, 'INVALID_STATE', '这条待办已删除，请刷新后重试。');
      assert(typeof value.completed === 'boolean', 'VALIDATION', '请选择有效的完成状态。');
      if (value.completed) {
        completeTodo(next, actor, todo, createdAt);
        break;
      }
      assert(!todo.communication && !todo.meetingId, 'INVALID_STATE', '这项任务已转为沟通事项，请在沟通区管理。');
      if (!todo.completed) break;
      Object.assign(todo, { completed: false, completedAt: null, updatedAt: createdAt });
      delete todo.startedAt;
      delete todo.pausePeriods;
      break;
    }
    case 'todo.communication.convert': {
      const todo = find(next.todos || [], value.todoId, '待办事项');
      assert(todo.owner === actor, 'FORBIDDEN', '只能管理自己的待办事项。');
      assert(!todo.deletedAt, 'INVALID_STATE', '这条待办已删除，请刷新后重试。');
      const kind = value.kind;
      assert(TODO_COMMUNICATION_KINDS.has(kind), 'VALIDATION', '请选择有效的沟通类型。');
      const description = text(value.description, '沟通说明', 2000);
      if (todo.communication || todo.meetingId) break;
      if (!todo.completed) completeTodo(next, actor, todo, createdAt);
      todo.communication = { kind, createdAt, description };
      break;
    }
    case 'todo.communication.update':
    case 'todo.communication.setCompleted': {
      const todo = find(next.todos || [], value.todoId, '待办事项');
      assert(todo.owner === actor, 'FORBIDDEN', '只能管理自己的沟通事项。');
      const communication = todo.communication;
      assert(!todo.deletedAt && communication, 'INVALID_STATE', '找不到可编辑的沟通事项，请刷新后重试。');
      if (command.type === 'todo.communication.update') {
        communication.description = text(value.description, '沟通说明', 2000);
      } else setTodoCommunicationCompleted(communication, value.completed, createdAt);
      break;
    }
    case 'todo.communication.setMeetingTime': {
      const todo = find(next.todos || [], value.todoId, '待办事项');
      assert(todo.owner === actor, 'FORBIDDEN', '只能管理自己的会议时间。');
      const communication = todo.communication;
      assert(!todo.deletedAt && communication?.kind === 'meeting', 'INVALID_STATE', '找不到可编辑的会议事项，请刷新后重试。');
      setTodoMeetingTime(communication, value.meetingTime, now, { legacy: true });
      break;
    }
    case 'todo.communication.createFollowUps': {
      const source = find(next.todos || [], value.todoId, '会议');
      assert(source.owner === actor, 'FORBIDDEN', '只能为自己的会议创建后续待办。');
      assert(!source.deletedAt && source.communication?.kind === 'meeting' && source.communication.completedAt,
        'INVALID_STATE', '请先完成会议，再创建后续待办。');
      createTodoMeetingFollowUps(next, actor, value.tasks, command.id, createdAt, source, true);
      break;
    }
    case 'todo.meeting.create': {
      createTodoMeeting(next, actor, value, command.id, createdAt);
      break;
    }
    case 'todo.meeting.convert': {
      const source = find(next.todos || [], value.todoId, '待办事项');
      assert(source.owner === actor, 'FORBIDDEN', '只能管理自己的待办事项。');
      assert(!source.deletedAt, 'INVALID_STATE', '这条待办已删除，请刷新后重试。');
      if (source.meetingId) break;
      assert(!source.communication, 'INVALID_STATE', '这条待办已转为沟通事项。');
      if (!source.completed) completeTodo(next, actor, source, createdAt);
      createTodoMeeting(next, actor, { title: source.title, description: value.description }, command.id, createdAt, source);
      break;
    }
    case 'todo.meeting.update': {
      const meeting = editableTodoMeeting(next, actor, value.meetingId);
      meeting.title = text(value.title, '会议名称', 120);
      meeting.description = text(value.description, '会议议程', 2000, true);
      applyTodoEvent(next, actor, meeting, value, command.id, createdAt);
      syncConvertedTodoEvent(next, meeting, value, createdAt);
      meeting.updatedAt = createdAt;
      break;
    }
    case 'todo.meeting.setTime': {
      const meeting = editableTodoMeeting(next, actor, value.meetingId);
      setTodoMeetingTime(meeting, value.meetingTime, now);
      meeting.updatedAt = createdAt;
      break;
    }
    case 'todo.meeting.setCompleted': {
      const meeting = editableTodoMeeting(next, actor, value.meetingId);
      assert(typeof value.completed === 'boolean', 'VALIDATION', '请选择有效的会议状态。');
      if (value.completed) {
        const chosenTime = Object.hasOwn(value, 'meetingTime') ? value.meetingTime : meeting.meetingTime;
        assert(chosenTime, 'VALIDATION', '请填写会议开始和结束时间。');
        const range = todoMeetingTime('meeting', chosenTime);
        requireMeetingEnded(range, now);
        meeting.meetingTime = range;
        meeting.completedAt = range.endAt;
      } else delete meeting.completedAt;
      meeting.updatedAt = createdAt;
      break;
    }
    case 'todo.meeting.createFollowUps': {
      const meeting = editableTodoMeeting(next, actor, value.meetingId);
      assert(meeting.completedAt, 'INVALID_STATE', '请先完成会议，再创建后续待办。');
      createTodoMeetingFollowUps(next, actor, value.tasks, command.id, createdAt, meeting);
      break;
    }
    case 'todo.meeting.delete': {
      const meeting = editableTodoMeeting(next, actor, value.meetingId, { allowDeleted: true });
      if (!meeting.deletedAt) Object.assign(meeting, { deletedAt: createdAt, updatedAt: createdAt });
      break;
    }
    case 'todo.delete': {
      const todo = find(next.todos || [], value.todoId, '待办事项');
      assert(todo.owner === actor, 'FORBIDDEN', '只能管理自己的待办事项。');
      assert(todo.startedAt === undefined || todo.completed, 'INVALID_STATE', '这件待办已开始，完成后才能删除。');
      assert(!todo.communication || todo.communication.completedAt, 'INVALID_STATE', '这项任务还有待沟通事项，请先完成沟通。');
      if (!todo.deletedAt) Object.assign(todo, { deletedAt: createdAt, updatedAt: createdAt });
      if (next.todoFocus?.[actor]?.todoId === todo.id) next.todoFocus[actor] = null;
      clearTodoSlots(next, actor, todo.id);
      break;
    }
    case 'food.create': {
      const content = foodContent(value);
      next.foods = next.foods || [];
      next.foods.push({
        id: freshId(next.foods, `food:${command.id}`), ...content,
        owner: actor, createdAt, updatedAt: createdAt, updatedBy: actor
      });
      break;
    }
    case 'food.update': {
      const food = find(next.foods || [], value.foodId, '食材');
      assert(!food.deletedAt, 'INVALID_STATE', '这项食材已从食材库移除。');
      Object.assign(food, foodContent(value), { updatedAt: createdAt, updatedBy: actor });
      break;
    }
    case 'food.delete': {
      const food = find(next.foods || [], value.foodId, '食材');
      if (!food.deletedAt) Object.assign(food, { deletedAt: createdAt, updatedAt: createdAt, updatedBy: actor });
      break;
    }
    case 'food.merge': {
      mergeFoodDuplicates(next, value, actor, createdAt);
      break;
    }
    case 'diet.goal.create': {
      const content = dietGoalContent(value);
      next.dietGoals = next.dietGoals || [];
      next.dietGoals.push({
        id: freshId(next.dietGoals, `goal:${command.id}`), ...content,
        owner: actor, createdAt, updatedAt: createdAt
      });
      break;
    }
    case 'diet.goal.update': {
      const goal = find(next.dietGoals || [], value.goalId, '目标预设');
      assert(goal.owner === actor, 'FORBIDDEN', '只能编辑自己的饮食目标预设。');
      assert(!goal.deletedAt, 'INVALID_STATE', '这套饮食目标预设已删除。');
      Object.assign(goal, dietGoalContent(value), { updatedAt: createdAt });
      break;
    }
    case 'diet.goal.delete': {
      const goal = find(next.dietGoals || [], value.goalId, '目标预设');
      assert(goal.owner === actor, 'FORBIDDEN', '只能删除自己的饮食目标预设。');
      if (!goal.deletedAt) Object.assign(goal, { deletedAt: createdAt, updatedAt: createdAt });
      break;
    }
    case 'diet.goal.select': {
      const day = date(value.date);
      if (value.goalId === null) {
        if (next.dietDayGoals) next.dietDayGoals = next.dietDayGoals.filter(item => item.owner !== actor || item.date !== day);
        break;
      }
      const goal = find(next.dietGoals || [], value.goalId, '目标预设');
      assert(goal.owner === actor, 'FORBIDDEN', '只能选择自己的饮食目标预设。');
      assert(!goal.deletedAt, 'INVALID_STATE', '这套饮食目标预设已删除，请选择其他预设。');
      const selected = {
        id: `daygoal:${actor}:${day}`, owner: actor, date: day, goalId: goal.id,
        goalSnapshot: dietGoalContent(goal), updatedAt: createdAt
      };
      next.dietDayGoals = next.dietDayGoals || [];
      const index = next.dietDayGoals.findIndex(item => item.owner === actor && item.date === day);
      if (index < 0) next.dietDayGoals.push(selected);
      else next.dietDayGoals[index] = selected;
      break;
    }
    case 'diet.create': {
      const content = dietContent(next, value);
      next.dietEntries = next.dietEntries || [];
      next.dietEntries.push({
        id: freshId(next.dietEntries, `diet:${command.id}`), ...content,
        owner: actor, createdAt, updatedAt: createdAt
      });
      break;
    }
    case 'diet.update': {
      const entry = find(next.dietEntries || [], value.entryId, '饮食记录');
      assert(entry.owner === actor, 'FORBIDDEN', '只能编辑自己的饮食记录。');
      assert(!entry.deletedAt, 'INVALID_STATE', '这条饮食记录已删除。');
      const content = dietContent(next, value, entry);
      if (content.foodId !== undefined) for (const key of ['meal', 'food', 'unit', 'calories']) delete entry[key];
      Object.assign(entry, content, { updatedAt: createdAt });
      break;
    }
    case 'diet.delete': {
      const entry = find(next.dietEntries || [], value.entryId, '饮食记录');
      assert(entry.owner === actor, 'FORBIDDEN', '只能删除自己的饮食记录。');
      if (!entry.deletedAt) Object.assign(entry, { deletedAt: createdAt, updatedAt: createdAt });
      break;
    }
    case 'weight.save': {
      const content = weightContent(value);
      assert(content.date <= shanghaiMinute(now).slice(0, 10), 'VALIDATION', '体重只能记录今天或过去的日期。');
      next.weightEntries = next.weightEntries || [];
      const previous = next.weightEntries.find(entry => entry.owner === actor && entry.date === content.date);
      if (previous) Object.assign(previous, content, { deletedAt: null, updatedAt: createdAt });
      else next.weightEntries.push({ id: `weight:${actor}:${content.date}`, ...content, owner: actor, createdAt, updatedAt: createdAt });
      break;
    }
    case 'weight.delete': {
      const entry = find(next.weightEntries || [], value.entryId, '体重记录');
      assert(entry.owner === actor, 'FORBIDDEN', '只能删除自己的体重记录。');
      if (!entry.deletedAt) Object.assign(entry, { deletedAt: createdAt, updatedAt: createdAt });
      break;
    }
    case 'exercise.create': {
      const content = exerciseContent(value);
      next.exercises = next.exercises || [];
      next.exercises.push({
        id: freshId(next.exercises, `exercise:${command.id}`), ...content,
        owner: actor, createdAt, updatedAt: createdAt, updatedBy: actor
      });
      break;
    }
    case 'exercise.update': {
      const exercise = find(next.exercises || [], value.exerciseId, '健身动作');
      assert(!exercise.deletedAt, 'INVALID_STATE', '这个动作已从动作库移除。');
      Object.assign(exercise, exerciseContent(value), { updatedAt: createdAt, updatedBy: actor });
      break;
    }
    case 'exercise.delete': {
      const exercise = find(next.exercises || [], value.exerciseId, '健身动作');
      if (!exercise.deletedAt) Object.assign(exercise, { deletedAt: createdAt, updatedAt: createdAt, updatedBy: actor });
      break;
    }
    case 'workout.template.create': {
      const content = workoutTemplateContent(next, value);
      next.workoutTemplates = next.workoutTemplates || [];
      next.workoutTemplates.push({
        id: freshId(next.workoutTemplates, `workouttemplate:${command.id}`), ...content,
        owner: actor, createdAt, updatedAt: createdAt
      });
      break;
    }
    case 'workout.template.update': {
      const template = ownWorkoutTemplate(next, actor, value.templateId);
      assert(!template.deletedAt, 'INVALID_STATE', '这个训练模板已删除。');
      const content = workoutTemplateContent(next, value, template);
      if (!content.targets) delete template.targets;
      Object.assign(template, content, { updatedAt: createdAt });
      break;
    }
    case 'workout.template.delete': {
      const template = ownWorkoutTemplate(next, actor, value.templateId);
      if (!template.deletedAt) Object.assign(template, { deletedAt: createdAt, updatedAt: createdAt });
      break;
    }
    case 'workout.plan.select': {
      const day = date(value.date);
      assert(day <= shanghaiMinute(now).slice(0, 10), 'VALIDATION', '训练计划日期不能晚于今天。');
      const template = ownWorkoutTemplate(next, actor, value.templateId);
      const previous = workoutPlanForDay(next, actor, day);
      // Re-selecting an already applied template preserves the day's changes.
      if (previous?.templateId === template.id) break;
      assert(!template.deletedAt, 'INVALID_STATE', '这个训练模板已删除。');
      assert(!previous?.items.some(item => item.entryId), 'INVALID_STATE', '当天的计划已有训练记录，可继续调整其中的动作。');
      const items = template.exerciseIds.map((exerciseId, index) => ({
        id: `workoutplan-item:${command.id}:${index + 1}`, exerciseId,
        exerciseSnapshot: exerciseContent(workoutPlanExercise(next, exerciseId, true)),
        ...(template.targets?.[index] ? { target: workoutTarget(template.targets[index]) } : {})
      }));
      const content = { templateId: template.id, templateName: template.name, items, updatedAt: createdAt };
      if (previous) Object.assign(previous, content);
      else {
        next.workoutPlans = next.workoutPlans || [];
        next.workoutPlans.push({ id: `workoutplan:${actor}:${day}`, owner: actor, date: day, createdAt, ...content });
      }
      break;
    }
    case 'workout.plan.move': {
      const { plan, item } = workoutPlanItem(next, actor, value.date, value.itemId);
      const index = plan.items.indexOf(item);
      let target;
      if (Object.hasOwn(value, 'toIndex')) {
        assert(!Object.hasOwn(value, 'direction'), 'VALIDATION', '请只指定一种排序方式。');
        target = value.toIndex;
        assert(Number.isInteger(target) && target >= 0 && target < plan.items.length, 'VALIDATION', '请选择计划中的有效位置。');
      } else {
        assert(value.direction === -1 || value.direction === 1, 'VALIDATION', '请选择向上或向下移动。');
        target = index + value.direction;
        assert(target >= 0 && target < plan.items.length, 'INVALID_STATE', '这个动作已经在计划的首尾位置。');
      }
      if (target === index) break;
      plan.items.splice(index, 1);
      plan.items.splice(target, 0, item);
      plan.updatedAt = createdAt;
      break;
    }
    case 'workout.plan.replace': {
      const { plan, item } = workoutPlanItem(next, actor, value.date, value.itemId);
      assert(!item.entryId, 'INVALID_STATE', '这个计划动作已记录训练。');
      const exercise = workoutPlanExercise(next, value.exerciseId);
      if (exercise.id !== item.exerciseId) {
        Object.assign(item, { exerciseId: exercise.id, exerciseSnapshot: exerciseContent(exercise) });
        plan.updatedAt = createdAt;
      }
      break;
    }
    case 'workout.day.set': {
      const day = date(value.date), location = workoutLocation(value.location);
      assert(day <= shanghaiMinute(now).slice(0, 10), 'VALIDATION', '健身日期不能晚于今天。');
      next.workoutDays = next.workoutDays || [];
      const previous = next.workoutDays.find(item => item.owner === actor && item.date === day);
      if (previous) Object.assign(previous, { location, updatedAt: createdAt });
      else next.workoutDays.push({ id: `workoutday:${actor}:${day}`, owner: actor, date: day, location, createdAt, updatedAt: createdAt });
      for (const entry of next.workoutEntries || []) if (entry.owner === actor && entry.date === day) Object.assign(entry, { location, updatedAt: createdAt });
      break;
    }
    case 'workout.create': {
      const content = workoutContent(next, value, undefined, now, actor);
      next.workoutEntries = next.workoutEntries || [];
      const entryId = freshId(next.workoutEntries, `workout:${command.id}`);
      if (Object.hasOwn(value, 'planItemId')) {
        const { plan, item } = workoutPlanItem(next, actor, content.date, value.planItemId);
        assert(!item.entryId, 'INVALID_STATE', '这个计划动作已记录训练，请编辑已有记录。');
        assert(item.exerciseId === content.exerciseId, 'INVALID_STATE', '这个计划动作已替换，请按最新动作记录。');
        item.entryId = entryId;
        plan.updatedAt = createdAt;
      }
      next.workoutEntries.push({
        id: entryId, ...content,
        owner: actor, createdAt, updatedAt: createdAt
      });
      break;
    }
    case 'workout.update': {
      const entry = find(next.workoutEntries || [], value.entryId, '训练记录');
      assert(entry.owner === actor, 'FORBIDDEN', '只能编辑自己的训练记录。');
      assert(!entry.deletedAt, 'INVALID_STATE', '这条训练记录已删除。');
      const content = workoutContent(next, value, entry, now, actor);
      if (content.date !== entry.date || content.exerciseId !== entry.exerciseId) unlinkWorkoutPlanItem(next, entry, createdAt);
      delete entry.weight; delete entry.reps;
      Object.assign(entry, content, { updatedAt: createdAt });
      break;
    }
    case 'workout.delete': {
      const entry = find(next.workoutEntries || [], value.entryId, '训练记录');
      assert(entry.owner === actor, 'FORBIDDEN', '只能删除自己的训练记录。');
      if (!entry.deletedAt) {
        unlinkWorkoutPlanItem(next, entry, createdAt);
        Object.assign(entry, { deletedAt: createdAt, updatedAt: createdAt });
      }
      break;
    }
    case 'calendarSport.mark': {
      const { sourceType, sourceId } = value;
      assert(CALENDAR_SPORT_SOURCES.has(sourceType), 'VALIDATION', '请选择有效的日程来源。');
      const source = calendarSportSource(next, actor, sourceType, sourceId);
      markCalendarSport(next, actor, value, source, command.id, now);
      break;
    }
    case 'calendarSport.save': {
      const sport = find(next.calendarSports || [], value.id, '日程运动');
      assert(sport.owner === actor, 'FORBIDDEN', '只能记录自己的日程运动。');
      const source = sport.recordedAt ? undefined : calendarSportSource(next, actor, sport.sourceType, sport.sourceId);
      saveCalendarSport(sport, value, now, source);
      break;
    }
    case 'calendarSport.remove': {
      const sports = next.calendarSports || [];
      const sport = find(sports, value.id, '日程运动');
      assert(sport.owner === actor, 'FORBIDDEN', '只能移除自己的日程运动。');
      next.calendarSports = sports.filter(entry => entry.id !== sport.id);
      break;
    }
    case 'materialWish.create': {
      const wishes = next.materialWishes || (next.materialWishes = []);
      wishes.push({ id: freshId(wishes, `materialwish:${command.id}`), owner: actor, ...materialWishContent(value),
        status: 'waiting', createdAt, updatedAt: createdAt });
      break;
    }
    case 'materialWish.update':
    case 'materialWish.setStatus': {
      const wish = find(next.materialWishes || [], value.id, '物料');
      assert(wish.owner === actor, 'FORBIDDEN', '只能管理自己的物料心愿单。');
      if (command.type === 'materialWish.update') {
        Object.assign(wish, materialWishContent(value), { updatedAt: createdAt });
      } else {
        assert(MATERIAL_WISH_STATUSES.has(value.status), 'VALIDATION', '请选择有效的物料状态。');
        if (wish.status !== value.status) Object.assign(wish, { status: value.status, updatedAt: createdAt });
      }
      break;
    }
    case 'activity.read': {
      assert(Number.isSafeInteger(value.through) && value.through>=0 && value.through<=model.revision,'VALIDATION','动态阅读位置无效。');
      next.activityRead={...(next.activityRead || {}),[actor]:Math.max(next.activityRead?.[actor] || 0,value.through)};
      break;
    }
    case 'wish.create': {
      const wish = {
        id: freshId(next.wishes, `wish:${command.id}`), title: text(value.title, '愿望', 120),
        note: text(value.note, '补充想法', 2000, true), duration: duration(value.duration), owner: actor, createdAt
      };
      next.wishes.push(wish);
      break;
    }
    case 'wish.update': {
      const wish = ownWish(next, value.wishId, actor);
      assert(!wish.deletedAt, 'INVALID_STATE', '请先恢复这条愿望，再编辑内容。');
      const updated = {
        title: text(value.title, '愿望', 120), note: text(value.note, '补充想法', 2000, true),
        duration: duration(value.duration)
      };
      // Existing consent and time proposals refer to the original activity.
      // Pin old schema-2 rounds before the long-term wish is changed.
      for (const round of next.rounds) {
        if (round.wishId === wish.id && round.wishSnapshot === undefined) round.wishSnapshot = wishSnapshot(wish);
      }
      Object.assign(wish, updated);
      break;
    }
    case 'wish.delete': {
      const wish = ownWish(next, value.wishId, actor);
      if (!wish.deletedAt) wish.deletedAt = createdAt;
      break;
    }
    case 'wish.restore': {
      const wish = ownWish(next, value.wishId, actor);
      wish.deletedAt = null;
      break;
    }
    case 'schedule.offer': {
      const time = slot(value);
      noConflict(next,time,['A','B']);
      let wish;
      if(value.wishId){wish=find(next.wishes,value.wishId,'愿望');assert(!wish.deletedAt,'INVALID_STATE','这条愿望已删除。');}
      else {
        wish={id:freshId(next.wishes,`wish:${command.id}`),title:text(value.title,'事项',120),note:text(value.note,'备注',2000,true),duration:duration((minutes(time.end)-minutes(time.start))/60),owner:actor,createdAt};
        next.wishes.push(wish);
      }
      assert(!next.rounds.some(r=>r.wishId===wish.id && !r.withdrawn && (r.proposal || r.confirmed)),'INVALID_STATE','这条愿望已有日程，请直接调整已有日程。');
      const weekStart=weekOf(time.date);
      let round=next.rounds.find(r=>r.wishId===wish.id && r.weekStart===weekStart);
      if(!round){round={id:freshId(next.rounds,`round:${command.id}`),wishId:wish.id,weekStart,createdAt,confirmed:null,proposal:null};next.rounds.push(round);}
      const snapshot=wishSnapshot(wish);if(value.title!==undefined)snapshot.title=text(value.title,'事项',120);if(value.note!==undefined)snapshot.note=text(value.note,'备注',2000,true);
      Object.assign(round,{withdrawn:false,flowVersion:2,intent:{A:'yes',B:'yes'},wishSnapshot:snapshot,confirmed:null,proposal:{id:`proposal:${command.id}`,...time,votes:{A:actor==='A',B:actor==='B'}}});
      if (Object.hasOwn(value, 'sport')) {
        assert(plain(value.sport), 'VALIDATION', '请选择有效的运动类型。');
        assert(!Object.hasOwn(value.sport, 'record'), 'INVALID_STATE', '共同安排确认后才能记录运动。');
        markCalendarSport(next, actor, { ...value.sport, sourceType: 'shared', sourceId: round.id },
          { date: time.date, title: snapshot.title }, command.id, now);
      }
      break;
    }
    case 'round.promote': {
      const wish = find(next.wishes, value.wishId, '愿望');
      const weekStart = week(value.weekStart);
      const existing = next.rounds.find(round => round.wishId === wish.id && round.weekStart === weekStart);
      if (existing) {
        if (existing.withdrawn) {
          assert(!wish.deletedAt, 'INVALID_STATE', '请先恢复这条愿望，再提上日程。');
          existing.withdrawn = false;
          existing.intent = { A: actor === 'A' ? 'yes' : null, B: actor === 'B' ? 'yes' : null };
          existing.wishSnapshot = wishSnapshot(wish);
        }
        break;
      }
      assert(!wish.deletedAt, 'INVALID_STATE', '请先恢复这条愿望，再提上日程。');
      next.rounds.push({
        id: freshId(next.rounds, `round:${command.id}`), wishId: wish.id, weekStart,
        wishSnapshot: wishSnapshot(wish),
        intent: { A: actor === 'A' ? 'yes' : null, B: actor === 'B' ? 'yes' : null },
        proposal: null, confirmed: null, withdrawn: false, createdAt
      });
      break;
    }
    case 'round.respond': {
      const round = activeRound(next, value.roundId);
      assert(['yes', 'talk', 'no'].includes(value.value), 'VALIDATION', '请选择想一起做、待定或这次不想。');
      assert(!round.confirmed && !round.proposal, 'INVALID_STATE', '已有时间提议或正式安排，请在时间窗口处理。');
      round.intent[actor] = value.value;
      break;
    }
    case 'round.return': {
      const round = activeRound(next, value.roundId);
      assert(!round.proposal && !round.confirmed, 'INVALID_STATE', '已有时间提议或正式安排，不能直接移回愿望清单。');
      round.withdrawn = true;
      break;
    }
    case 'round.cancel': {
      const round = activeRound(next, value.roundId);
      round.cancellations = [...(round.cancellations || []), {at:createdAt,actor,confirmed:round.confirmed,proposal:round.proposal,wishSnapshot:round.wishSnapshot || wishSnapshot(find(next.wishes,round.wishId,'愿望'))}];
      round.confirmed = null;
      round.proposal = null;
      round.withdrawn = true;
      break;
    }
    case 'round.update':
    case 'time.propose': {
      const round = activeRound(next, value.roundId);
      const time = slot(value);
      // A round belongs to one week. A different week needs its own round,
      // so repeating an activity cannot overwrite an earlier week's facts.
      assert(weekOf(time.date) === round.weekStart, 'VALIDATION', '请在这轮安排所属的一周选择时间。');
      if(value.content!==undefined)assert(plain(value.content),'VALIDATION','修改内容无效。');
      const content = value.content === undefined ? null : {title:text(value.content.title,'事项',120),note:text(value.content.note,'补充想法',2000,true),duration:duration(value.content.duration)};
      const originalContent=round.proposal?.content || round.wishSnapshot || wishSnapshot(find(next.wishes,round.wishId,'愿望'));
      const current=round.proposal || round.confirmed;
      const previousSlots={confirmed:copy(round.confirmed),proposal:copy(round.proposal)};
      if(content){
        round.flowVersion=2;round.wishSnapshot=copy(content);
        if(round.proposal?.content)round.proposal.content=copy(content);
        if(round.confirmed?.content)round.confirmed.content=copy(content);
      }
      if(sameTime(time,current))break;


      noConflict(next, time, ['A', 'B'], round.id);
      const remainsConfirmed = Boolean(round.confirmed && !round.proposal);
      if(round.confirmed || round.proposal)round.timeHistory=[...(round.timeHistory || []),{at:createdAt,actor,...previousSlots,wishSnapshot:copy(originalContent)}];
      round.confirmed=null;round.flowVersion=2;round.intent={A:'yes',B:'yes'};
      const updated = { id: `proposal:${command.id}`, ...time, votes: remainsConfirmed ? { A: true, B: true } : { A: actor === 'A', B: actor === 'B' } };
      if(content)updated.content=content;
      if(remainsConfirmed){round.confirmed=updated;round.proposal=null;}
      else round.proposal=updated;
      break;
    }
    case 'time.confirm': {
      const round = activeRound(next, value.roundId);
      agreed(round);
      const proposal = currentProposal(round, value.proposalId);
      if (proposal.votes[actor]) break;
      noConflict(next, proposal, ['A', 'B'], round.id);
      proposal.votes[actor] = true;
      if (proposal.votes.A && proposal.votes.B) {
        if(proposal.content)round.wishSnapshot=copy(proposal.content);
        if(round.confirmed)round.timeHistory=[...(round.timeHistory || []),{at:createdAt,actor,confirmed:round.confirmed,proposal:null}];
        round.confirmed = proposal;
        round.proposal = null;
      }
      break;
    }
    case 'time.withdraw': {
      const round = activeRound(next, value.roundId);
      currentProposal(round, value.proposalId);
      round.cancellations=[...(round.cancellations || []),{at:createdAt,actor,confirmed:round.confirmed,proposal:round.proposal,wishSnapshot:copy(round.wishSnapshot || wishSnapshot(find(next.wishes,round.wishId,'愿望')))}];
      round.proposal = null;round.confirmed=null;round.withdrawn=true;
      break;
    }
    case 'personal.create': {
      const time = slot(value);
      noConflict(next, time, [actor]);
      const event = { id: freshId(next.personal, `personal:${command.id}`), title: text(value.title, '个人安排', 120), owner: actor, ...time, createdAt };
      if (Object.hasOwn(value, 'sport')) {
        assert(plain(value.sport), 'VALIDATION', '请选择有效的运动类型。');
        markCalendarSport(next, actor, { ...value.sport, sourceType: 'personal', sourceId: event.id },
          { date: event.date, title: event.title }, command.id, now);
      }
      next.personal.push(event);
      break;
    }
    case 'personal.update':
    case 'personal.move': {
      const event = find(next.personal, value.id, '个人安排');
      assert(event.owner === actor, 'FORBIDDEN', '只能调整自己的个人安排。');
      assert(!event.deletedAt,'INVALID_STATE','这条个人安排已删除。');
      const time = slot(value);
      noConflict(next, time, [actor], null, event.id);
      Object.assign(event, time);
      if(command.type==='personal.update')event.title=text(value.title,'个人安排',120);
      break;
    }
    case 'personal.delete': {
      const event=find(next.personal,value.id,'个人安排');
      assert(event.owner===actor,'FORBIDDEN','只能删除自己的个人安排。');
      if(!event.deletedAt)event.deletedAt=createdAt;
      break;
    }
    case 'workday.set': {
      const day = date(value.date);
      assert(typeof value.isWorkday === 'boolean', 'VALIDATION', '工作日设置需要是明确的选择。');
      const weekday = new Date(`${day}T12:00:00.000Z`).getUTCDay();
      const normal = weekday !== 0 && weekday !== 6;
      if (value.isWorkday === normal) delete next.workdays[day];
      else next.workdays[day] = value.isWorkday;
      break;
    }
    case 'memory.create': {
      const day = date(value.date);
      minutes(value.start);
      assert(`${day} ${value.start}` <= shanghaiMinute(now), 'VALIDATION', '记事时间不能晚于现在，请只记实际发生过的事。');
      assert(['A', 'B', 'both'].includes(value.participants), 'VALIDATION', '请选择记事的参与人。');
      next.memories.push({
        id: freshId(next.memories, `memory:${command.id}`), title: text(value.title, '记事', 120),
        date: day, start: value.start, participants: value.participants, note: text(value.note, '感受', 2000, true), author: actor, createdAt
      });
      break;
    }
    default: fail('VALIDATION', '不支持这项操作。');
  }
  if (command.type !== 'todo.slot.move') compactVacatedTodoSlots(model, next, actor);
  next.revision += 1;
  const activity=operationEvents(model,next,actor,command,createdAt);
  if(activity.length)next.activity=[...(next.activity || []),...activity];
  assert(Number.isSafeInteger(next.revision), 'STORAGE_LIMIT', '数据版本超出保存范围。');
  validateModel(next);
  return next;
}

function migrateLegacy(legacy, options = {}) {
  const now = clock(options);
  assert(plain(legacy), 'VALIDATION', '导入数据无效。');
  const source = plain(legacy.modelContent) ? legacy.modelContent : legacy;
  if (source.schemaVersion === 2) { validateModel(source); return copy(source); }
  assert(Array.isArray(source.wishes) && Array.isArray(source.personal), 'VALIDATION', '找不到旧版愿望与个人安排数据。');
  const next = createEmptyModel();
  const createdAt = now.toISOString();
  const fallbackWeek = validDate(source.weekStart) ? weekOf(source.weekStart) : '2026-10-26';
  const whenCreated = item => item.createdAt === undefined ? createdAt : item.createdAt;
  const importSlot = (value, wishId, kind) => {
    if (!value) return null;
    const time = slot(value);
    return { id: value.id || `legacy:${kind}:${wishId}:${time.date}:${time.start.replace(':', '')}:${time.end.replace(':', '')}`, ...time, votes: copy(value.votes || {}) };
  };
  for (const old of source.wishes) {
    assert(plain(old), 'VALIDATION', '旧版愿望无效。');
    const wishId = id(old.id);
    next.wishes.push({ id: wishId, title: text(old.title, '愿望', 120), note: text(old.note, '补充想法', 2000, true), duration: duration(old.duration), owner: old.owner, createdAt: whenCreated(old) });
    const proposal = importSlot(old.proposal, wishId, 'proposal');
    const confirmed = importSlot(old.confirmed, wishId, 'confirmed');
    const active = Boolean(proposal || confirmed || old.inWeek);
    if (!active) continue;
    assert(plain(old.intent) && INTENTS.has(old.intent.A) && INTENTS.has(old.intent.B), 'VALIDATION', '旧版意愿记录无效。');
    const rounds = new Map();
    const addRound = weekStart => {
      week(weekStart);
      if (!rounds.has(weekStart)) rounds.set(weekStart, {
        id: `legacy:round:${wishId}:${weekStart}`, wishId, weekStart,
        intent: { A: old.intent.A, B: old.intent.B }, proposal: null, confirmed: null, withdrawn: false, createdAt: whenCreated(old)
      });
      return rounds.get(weekStart);
    };
    if (confirmed) addRound(weekOf(confirmed.date)).confirmed = confirmed;
    if (proposal) addRound(weekOf(proposal.date)).proposal = proposal;
    if (!proposal && !confirmed) addRound(old.planningWeek || fallbackWeek);
    next.rounds.push(...rounds.values());
  }
  next.personal = source.personal.map(old => {
    assert(plain(old), 'VALIDATION', '旧版个人安排无效。');
    return { id: id(old.id), title: text(old.title, '个人安排', 120), owner: old.owner, ...slot(old), createdAt: whenCreated(old) };
  });
  assert(source.workdays === undefined || plain(source.workdays), 'VALIDATION', '旧版工作日设置无效。');
  next.workdays = copy(source.workdays || {});
  assert(source.memories === undefined || Array.isArray(source.memories), 'VALIDATION', '旧版记事数据无效。');
  next.memories = (source.memories || []).map(old => {
    assert(plain(old), 'VALIDATION', '旧版记事无效。');
    const day = date(old.date); minutes(old.start);
    assert(`${day} ${old.start}` <= shanghaiMinute(now), 'VALIDATION', '导入记事包含尚未发生的时间。');
    return { id: id(old.id), title: text(old.title, '记事', 120), date: day, start: old.start, participants: old.participants, note: text(old.note, '感受', 2000, true), author: ACTORS.has(old.author) ? old.author : 'A', createdAt: whenCreated(old) };
  });
  next.revision = 1;
  validateModel(next);
  return next;
}

module.exports = { createEmptyModel, applyCommand, migrateLegacy, foodNutrition, dietNutrition };
