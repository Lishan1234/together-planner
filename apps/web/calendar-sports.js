(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PlannerCalendarSports = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';

  const labels = new Map([['run', '跑步'], ['strength', '力量训练'], ['swim', '游泳'], ['badminton', '羽毛球']]);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const list = (model, key) => Array.isArray(model?.[key]) ? model[key].filter(Boolean) : [];
  const format = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
  const maxDurationSeconds = 86_400;
  const maxDistance = 1000;
  const metersPerKm = 1000;
  const maxPace = 8_640_000;
  const maxHeartRate = 300;
  const maxNote = 2000;

  function label(kind) {
    return labels.get(kind) || '';
  }

  function isActive(row, actor) {
    return row.owner === actor && !row.deletedAt && label(row.kind);
  }

  function sharedSource(round, wish) {
    if (!round || round.withdrawn) return null;
    const slot = round.confirmed || round.proposal;
    if (!slot) return null;
    return { date: slot.date, title: slot.content?.title ?? round.wishSnapshot?.title ?? wish?.title, awaitingConfirmation: !round.confirmed };
  }

  function project(row, source) {
    if (row.recordedAt) return { ...row, hasSource: Boolean(source), awaitingConfirmation: false };
    if (!source) return null;
    return { ...row, date: source.date, title: source.title ?? row.title, hasSource: true, awaitingConfirmation: Boolean(source.awaitingConfirmation) };
  }

  function entries(model, actor) {
    const personal = new Map(list(model, 'personal')
      .filter(item => item.owner === actor && !item.deletedAt)
      .map(item => [item.id, item]));
    const wishes = new Map(list(model, 'wishes').map(wish => [wish.id, wish]));
    const shared = new Map(list(model, 'rounds').map(round => [round.id, sharedSource(round, wishes.get(round.wishId))]));
    return list(model, 'calendarSports').filter(row => isActive(row, actor))
      .map(row => project(row, row.sourceType === 'personal' ? personal.get(row.sourceId) : shared.get(row.sourceId)))
      .filter(Boolean).sort((first, second) => second.date.localeCompare(first.date));
  }

  function find(model, actor, sourceType, sourceId) {
    const row = list(model, 'calendarSports').find(item => isActive(item, actor) && item.sourceType === sourceType && item.sourceId === sourceId);
    if (!row) return null;
    if (sourceType === 'personal') return project(row, list(model, 'personal').find(item => item.id === sourceId && item.owner === actor && !item.deletedAt));
    const round = list(model, 'rounds').find(item => item.id === sourceId);
    const wish = round && list(model, 'wishes').find(item => item.id === round.wishId);
    return project(row, sharedSource(round, wish));
  }

  function clockText(seconds) {
    return Number.isInteger(seconds) && seconds > 0 ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : '';
  }

  function durationText(minutes) {
    return clockText(Math.round(minutes * 60));
  }

  function numberField(name, title, value, min, max, step, required = false) {
    return `<label class="tw-field">${title}<input type="number" name="${name}" min="${min}" max="${max}" step="${step}" value="${escape(value)}"${required ? ' required' : ''}></label>`;
  }

  function formHTML(row, { noteName = 'note' } = {}) {
    const { kind } = row;
    const duration = `<label class="tw-field">实际用时（分:秒）
      <input type="text" name="duration" value="${durationText(row.durationMinutes)}" placeholder="例如 42:15" pattern="[0-9]{1,4}[:：][0-5][0-9]" maxlength="7" autocomplete="off" required></label>`;
    let distance = '';
    if (kind === 'run') distance = numberField('distanceKm', '距离（公里）', row.distanceKm, 0.01, maxDistance, 0.01, true);
    if (kind === 'swim') {
      const meters = row.distanceKm > 0 ? Math.round(row.distanceKm * metersPerKm) : '';
      distance = numberField('distanceMeters', '距离（米）', meters, 1, maxDistance * metersPerKm, 1, true);
    }
    const running = kind === 'run' ? `<label class="tw-field">配速（分钟:秒 / 公里，可选）
      <input type="text" name="pace" value="${clockText(row.paceSecondsPerKm)}" placeholder="例如 6:30" pattern="[0-9]{1,6}:[0-5][0-9]" maxlength="9" autocomplete="off" aria-describedby="tw-calendar-sport-pace-help">
      <span class="tw-fitness-form-help" id="tw-calendar-sport-pace-help">留空时按用时和距离计算。</span></label>
      ${numberField('heartRateBpm', '平均心率（次/分钟，可选）', row.heartRateBpm, 1, maxHeartRate, 1)}` : '';
    return `${kind !== 'strength' ? `<div class="tw-calendar-sport-fields">${duration}${distance}${running}</div>` : ''}
      <label class="tw-field">心得（可选）<textarea name="${escape(noteName)}" maxlength="${maxNote}" rows="3">${escape(row.note)}</textarea></label>`;
  }

  function readNumber(raw, field, min, max, scale) {
    if (!String(raw ?? '').trim()) throw new Error(`请填写${field}。`);
    const value = Number(raw);
    const rounded = Math.round(value * scale) / scale;
    if (!Number.isFinite(value) || value < min || value > max || Math.abs(value - rounded) > 1e-9) {
      const precision = scale === 1 ? '的整数' : '，最多保留 2 位小数';
      throw new Error(`${field}须在 ${min}–${max} 之间${precision}。`);
    }
    return rounded;
  }

  function readDuration(raw, originalMinutes) {
    const parsed = /^(\d{1,4})[:：]([0-5]\d)$/.exec(String(raw ?? '').trim());
    if (!parsed) throw new Error('实际用时请按分:秒填写，例如 42:15。');
    const seconds = Number(parsed[1]) * 60 + Number(parsed[2]);
    if (seconds < 1 || seconds > maxDurationSeconds) throw new Error('实际用时须在 0:01 至 1440:00 之间。');
    if (Math.round(originalMinutes * 60) === seconds) return originalMinutes;
    // Two decimal places in minutes preserve every whole second when rounded back.
    return Math.round(seconds * 100 / 60) / 100;
  }

  function readForm(values, kind, { recorded = false, originalDurationMinutes } = {}) {
    if (!label(kind)) throw new Error('请选择支持的运动类型。');
    const note = String(values.note ?? '').trim();
    if (note.length > maxNote || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(note)) throw new Error('心得最多 2000 字，请移除无效字符。');
    const fields = { note };
    if (kind !== 'strength') fields.durationMinutes = readDuration(values.duration, originalDurationMinutes);
    if (kind === 'swim') fields.distanceKm = readNumber(values.distanceMeters, '距离', 1, maxDistance * metersPerKm, 1) / metersPerKm;
    if (kind === 'run') {
      fields.distanceKm = readNumber(values.distanceKm, '距离', 0.01, maxDistance, 100);
      const pace = String(values.pace ?? '').trim();
      if (pace) {
        const parsed = /^(\d{1,6}):([0-5]\d)$/.exec(pace);
        const seconds = parsed ? Number(parsed[1]) * 60 + Number(parsed[2]) : 0;
        if (seconds < 1 || seconds > maxPace) throw new Error('配速请填写有效的分钟:秒，例如 6:30。');
        fields.paceSecondsPerKm = seconds;
      } else if (recorded) fields.paceSecondsPerKm = null;
      if (String(values.heartRateBpm ?? '').trim()) fields.heartRateBpm = readNumber(values.heartRateBpm, '平均心率', 1, maxHeartRate, 1);
      else if (recorded) fields.heartRateBpm = null;
    }
    return fields;
  }

  function detailHTML(row, { today, hasSource = row.hasSource, showKind = true, showRemove = true, showStrengthLink = true } = {}) {
    const recorded = Boolean(row.recordedAt);
    const canRecord = recorded || hasSource && !row.awaitingConfirmation && row.date <= today;
    const status = recorded ? ['recorded', '已记录'] : row.awaitingConfirmation ? ['awaiting-confirmation', '待确认'] : ['pending', '待记录'];
    const metric = (name, value) => `<div><dt>${name}</dt><dd>${escape(value)}</dd></div>`;
    const distance = row.kind === 'swim' ? `${format.format(Math.round(row.distanceKm * metersPerKm))} m` : `${format.format(row.distanceKm)} km`;
    const duration = durationText(row.durationMinutes);
    const metrics = recorded ? [
      duration ? metric('实际用时', duration) : '',
      row.distanceKm > 0 ? metric('距离', distance) : '',
      row.paceSecondsPerKm > 0 ? metric('配速', `${clockText(row.paceSecondsPerKm)} /km`) : '',
      row.heartRateBpm > 0 ? metric('平均心率', `${format.format(row.heartRateBpm)} 次/分钟`) : '',
    ].join('') : '';
    return `<div class="tw-calendar-sport-detail">
      ${showKind ? `<strong class="tw-calendar-sport-kind">${escape(label(row.kind))}</strong>` : ''}
      <span class="tw-calendar-sport-status" data-calendar-sport-status="${status[0]}">${status[1]}</span>
      ${showKind && recorded ? `<span class="tw-label">运动日期 <time datetime="${escape(row.date)}">${escape(row.date)}</time></span>` : ''}
      ${recorded && !hasSource ? '<span class="tw-label">原日程已取消或移除</span>' : ''}
      ${metrics ? `<dl class="tw-calendar-sport-metrics">${metrics}</dl>` : ''}
      ${recorded && row.note ? `<p class="tw-fitness-note">${escape(row.note)}</p>` : ''}
      ${canRecord || showRemove ? `<div class="tw-calendar-sport-actions">
        ${canRecord ? `<button type="button" class="tw-button" data-action="calendar-sport-edit" data-id="${escape(row.id)}">${recorded ? '编辑记录' : '记录运动'}</button>` : ''}
        ${canRecord && showStrengthLink && row.kind === 'strength' ? `<button type="button" class="tw-button tw-quiet" data-action="calendar-sport-strength" data-date="${escape(row.date)}">打开当天训练</button>` : ''}
        ${showRemove ? `<button type="button" class="tw-button tw-quiet tw-danger" data-action="calendar-sport-remove" data-id="${escape(row.id)}">${recorded ? '删除运动记录' : '取消运动标记'}</button>` : ''}
      </div>` : ''}
    </div>`;
  }

  return { find, entries, label, durationText, formHTML, readForm, detailHTML };
});
