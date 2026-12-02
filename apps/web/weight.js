(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root) root.PlannerWeight = api;
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const escape = value => String(value == null ? '' : value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const format = value => Number(value).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
  const displayWeight = value => value === null ? '未记录' : `${format(value)} kg`;
  function validDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1900-01-01' || value > '2199-12-31') return false;
    const parsed = new Date(`${value}T12:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }
  function addDays(date, offset) {
    const parsed = new Date(`${date}T12:00:00Z`);
    parsed.setUTCDate(parsed.getUTCDate() + offset);
    return parsed.toISOString().slice(0, 10);
  }
  function optionsFor(options = {}) {
    const today = validDate(options.today) ? options.today : new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const actor = options.actor === 'B' ? 'B' : 'A';
    return { today, actor, owner: ['A', 'B'].includes(options.owner) ? options.owner : actor, date: validDate(options.date) && options.date <= today ? options.date : today };
  }
  function recordsFor(model, owner) {
    // The domain enforces one record per owner/day. Keep the most recently
    // saved value defensively when rendering an older imported collection.
    const days = new Map();
    for (const entry of Array.isArray(model && model.weightEntries) ? model.weightEntries : []) {
      if (!entry || entry.deletedAt || entry.owner !== owner || !validDate(entry.date) || !Number.isFinite(entry.kg) || entry.kg <= 0) continue;
      const previous = days.get(entry.date);
      if (!previous || String(entry.updatedAt || '') >= String(previous.updatedAt || '')) days.set(entry.date, entry);
    }
    return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
  }
  function average(records, date) {
    const start = addDays(date, -6), window = records.filter(entry => entry.date >= start && entry.date <= date);
    return { value: window.length ? window.reduce((total, entry) => total + entry.kg, 0) / window.length : null, count: window.length };
  }
  function trend(model, options = {}) {
    const { owner, date } = optionsFor(options), records = recordsFor(model, owner);
    return Array.from({ length: 28 }, (_, index) => {
      const day = addDays(date, index - 27), entry = records.find(record => record.date === day);
      const mean = average(records, day);
      return { date: day, kg: entry ? entry.kg : null, average: mean.value, count: mean.count };
    });
  }
  function chartHTML(points) {
    const values = points.flatMap(point => [point.kg, point.average]).filter(value => value !== null);
    if (!values.length) return '<div class="tw-weight-empty">记录体重后，这里会显示每日体重和 7 天移动平均趋势。</div>';
    const low = Math.floor((Math.min(...values) - 0.5) * 10) / 10, high = Math.ceil((Math.max(...values) + 0.5) * 10) / 10;
    const x = index => 45 + index / (points.length - 1) * 680, y = value => 170 - (value - low) / (high - low) * 145;
    const paths = (key, className) => {
      let segment = [], result = [];
      function flush() { if (segment.length > 1) result.push(`<polyline class="${className}" points="${segment.join(' ')}"/>`); segment = []; }
      points.forEach((point, index) => { if (point[key] === null) flush(); else segment.push(`${x(index).toFixed(2)},${y(point[key]).toFixed(2)}`); });
      flush(); return result.join('');
    };
    const grid = [low, (low + high) / 2, high].map(value => `<line class="tw-weight-grid" x1="45" y1="${y(value)}" x2="725" y2="${y(value)}"/><text class="tw-weight-axis" x="37" y="${y(value) + 4}" text-anchor="end">${escape(format(value))}</text>`).join('');
    const dots = points.map((point, index) => `${point.kg === null ? '' : `<circle class="tw-weight-daily-dot" cx="${x(index)}" cy="${y(point.kg)}" r="3" data-weight-date="${escape(point.date)}"/>`}${point.average === null ? '' : `<circle class="tw-weight-average-dot" cx="${x(index)}" cy="${y(point.average)}" r="2.5"/>`}`).join('');
    const ticks = [0, 9, 18, 27].map(index => `<text class="tw-weight-axis" x="${x(index)}" y="199" text-anchor="${index === 0 ? 'start' : index === 27 ? 'end' : 'middle'}">${escape(points[index].date.slice(5).replace('-', '/'))}</text>`).join('');
    const days = points.flatMap((point, index) => point.kg === null && point.average === null ? [] : [{ point, index }]);
    const targets = days.map(({ point, index }, dayIndex) => {
      const measured = displayWeight(point.kg), mean = displayWeight(point.average);
      const samples = point.count ? `${point.count}/7 天有记录` : '';
      const position = `${x(index) / 750 * 100}%`;
      const label = `${point.date}，每日体重 ${measured}，7 天移动平均 ${mean}${samples ? `，${samples}` : ''}`;
      return `<button class="tw-weight-chart-day" type="button" tabindex="${dayIndex === days.length - 1 ? 0 : -1}" style="--tw-weight-position:${position}" aria-label="${escape(label)}" data-weight-chart-day="${escape(point.date)}" data-measured="${escape(measured)}" data-mean="${escape(mean)}" data-samples="${escape(samples)}"></button>`;
    }).join('');
    return `<div class="tw-weight-chart"><div class="tw-weight-plot"><svg viewBox="0 0 750 210" role="img" aria-label="截至 ${escape(points[points.length - 1].date)} 的近 28 天体重与 7 天移动平均趋势，单位 kg"><title>每日体重与 7 天移动平均</title>${grid}${paths('kg', 'tw-weight-daily-line')}${paths('average', 'tw-weight-average-line')}${dots}${ticks}</svg>
      <div role="group" aria-label="查看图表数据，按左右方向键切换日期">${targets}</div>
      <div class="tw-weight-tooltip" aria-hidden="true" hidden><strong data-weight-tooltip-date></strong><dl><div><dt>每日体重</dt><dd data-weight-tooltip-measured></dd></div><div><dt>7 天移动平均</dt><dd data-weight-tooltip-mean></dd></div></dl><small data-weight-tooltip-samples></small></div>
    </div></div>`;
  }
  function bindChart(container) {
    const plot = container.querySelector('.tw-weight-plot');
    if (!plot || plot.dataset.weightChartReady) return;
    plot.dataset.weightChartReady = 'true';
    const buttons = [...plot.querySelectorAll('[data-weight-chart-day]')];
    const tooltip = plot.querySelector('.tw-weight-tooltip');
    const tooltipDate = tooltip.querySelector('[data-weight-tooltip-date]');
    const tooltipMeasured = tooltip.querySelector('[data-weight-tooltip-measured]');
    const tooltipMean = tooltip.querySelector('[data-weight-tooltip-mean]');
    const tooltipSamples = tooltip.querySelector('[data-weight-tooltip-samples]');
    let tabStop = buttons.at(-1), focused = null, hovered = null, pinned = null, visible = null, dismissed = false;
    const chartDay = target => target?.closest?.('[data-weight-chart-day]') || null;

    function moveTabStop(button) {
      tabStop.tabIndex = -1;
      tabStop = button;
      tabStop.tabIndex = 0;
    }
    function updateTooltip() {
      const active = dismissed ? null : hovered || pinned || focused;
      if (active === visible) return;
      visible?.removeAttribute('data-weight-chart-active');
      visible = active;
      tooltip.hidden = !active;
      if (!active) return;
      active.setAttribute('data-weight-chart-active', '');
      tooltip.style.setProperty('--tw-weight-position', active.style.getPropertyValue('--tw-weight-position'));
      tooltipDate.textContent = active.dataset.weightChartDay;
      tooltipMeasured.textContent = active.dataset.measured;
      tooltipMean.textContent = active.dataset.mean;
      tooltipSamples.textContent = active.dataset.samples;
      tooltipSamples.hidden = !active.dataset.samples;
    }

    plot.addEventListener('pointerover', event => {
      const button = chartDay(event.target);
      if (event.pointerType === 'touch' || !button || button === hovered) return;
      hovered = button;
      dismissed = false;
      updateTooltip();
    });
    plot.addEventListener('pointerout', event => {
      if (!hovered || event.pointerType === 'touch' || tooltip.contains(event.relatedTarget)) return;
      const next = chartDay(event.relatedTarget);
      if (next && next !== hovered) dismissed = false;
      hovered = next;
      updateTooltip();
    });
    plot.addEventListener('focusin', event => {
      const button = chartDay(event.target);
      if (!button) return;
      moveTabStop(button);
      focused = button;
      dismissed = false;
      updateTooltip();
    });
    plot.addEventListener('focusout', event => {
      focused = chartDay(event.relatedTarget);
      if (!focused) pinned = null;
      updateTooltip();
    });
    plot.addEventListener('click', event => {
      const button = chartDay(event.target);
      dismissed = !button || pinned === button;
      pinned = dismissed ? null : button;
      if (button) moveTabStop(button);
      updateTooltip();
    });
    plot.addEventListener('keydown', event => {
      const button = chartDay(event.target);
      if (!button) return;
      if (event.key === 'Escape' && visible) {
        pinned = null;
        hovered = null;
        dismissed = true;
        event.preventDefault();
        event.stopPropagation();
        updateTooltip();
        return;
      }
      const index = buttons.indexOf(button);
      const nextIndex = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: buttons.length - 1 }[event.key];
      if (!Number.isInteger(nextIndex)) return;
      event.preventDefault();
      const next = buttons[Math.min(buttons.length - 1, Math.max(0, nextIndex))];
      hovered = null;
      pinned = null;
      dismissed = false;
      next.focus();
      updateTooltip();
    });
  }
  function html(model, options = {}) {
    const { actor, owner, date, today } = optionsFor(options), editable = actor === owner;
    const records = recordsFor(model, owner).filter(entry => entry.date <= date), daily = records.find(entry => entry.date === date), mean = average(records, date);
    const history = records.slice(-7).reverse();
    return `<section class="tw-weight" aria-labelledby="tw-weight-heading"><div class="tw-weight-heading"><div><h3 id="tw-weight-heading">体重记录</h3><p>${escape(date)}${validDate(options.date) && options.date > today ? ' · 体重仅记录实际测量，截至今天' : ''}${editable ? '' : ' · 对方的记录 · 只读'}</p></div>${editable ? `<button type="button" class="tw-button tw-primary" data-action="${daily ? 'weight-edit' : 'weight-add'}" data-id="${escape(daily ? daily.id : '')}" data-date="${escape(date)}">${daily ? '修改当天体重' : '＋ 记录体重'}</button>` : ''}</div><div class="tw-weight-summary"><div><span>当天体重</span><strong>${daily ? escape(format(daily.kg)) : '—'} <small>kg</small></strong></div><div><span>7 天平均</span><strong data-weight-average>${mean.value === null ? '—' : escape(format(mean.value))} <small>kg</small></strong><span data-weight-samples>${mean.count}/7 天有记录</span></div></div><div class="tw-weight-legend"><span>每日体重</span><span>7 天移动平均</span><small>近 28 天 · 缺失日期不计入平均</small></div>${chartHTML(trend(model, { actor, owner, date, today }))}${history.length ? `<details class="tw-weight-history"><summary>最近 ${history.length} 条记录 · 可通过上方日期选择更早的记录</summary><table aria-label="最近体重记录"><thead><tr><th scope="col">日期</th><th scope="col">体重 / kg</th><th scope="col">7 天平均 / kg</th><th scope="col">记录天数</th>${editable ? '<th scope="col">管理</th>' : ''}</tr></thead><tbody>${history.map(entry => { const itemMean = average(records, entry.date); return `<tr><td>${escape(entry.date)}</td><td>${escape(format(entry.kg))}</td><td>${escape(format(itemMean.value))}</td><td>${itemMean.count}/7</td>${editable ? `<td><button type="button" class="tw-button tw-quiet" data-action="weight-edit" data-id="${escape(entry.id)}">编辑</button><button type="button" class="tw-button tw-quiet tw-danger" data-action="weight-delete" data-id="${escape(entry.id)}">删除</button></td>` : ''}</tr>`; }).join('')}</tbody></table></details>` : ''}</section>`;
  }
  function formHTML(entry, options = {}) {
    entry = entry || {};
    const { date, today } = optionsFor({ ...options, date: entry.date || options.date });
    return `<form id="tw-weight-form"><div class="tw-form-grid"><label class="tw-field tw-full">记录日期<input name="date" type="date" min="1900-01-01" max="${escape(today)}" value="${escape(date)}"${entry.id ? ' readonly' : ''} required></label><label class="tw-field tw-full">体重（kg）<input name="kg" type="number" min="0.01" max="1000" step="0.01" value="${escape(entry.kg == null ? '' : entry.kg)}" inputmode="decimal" required></label></div><p class="tw-weight-form-note">同一天再次保存会更新当天体重，每天只计入一次平均。</p><p id="tw-form-error" class="tw-error" role="alert" hidden></p><div class="tw-form-actions"><button type="submit" class="tw-button tw-primary">保存体重</button></div></form>`;
  }
  function readForm(values, options = {}) {
    const { today } = optionsFor(options);
    if (!validDate(values.date) || values.date > today) throw new Error('请选择今天或更早的有效体重日期。');
    const raw = values.kg;
    if (raw == null || String(raw).trim() === '') throw new Error('请填写体重。');
    const kg = Number(raw);
    if (!Number.isFinite(kg) || kg <= 0 || kg > 1000 || Math.round(kg * 100) === 0) throw new Error('体重需要在 0.01 至 1000 kg 之间。');
    if (Math.abs(kg * 100 - Math.round(kg * 100)) >= 1e-7) throw new Error('体重最多保留 2 位小数。');
    return { date: values.date, kg: Math.round(kg * 100) / 100 };
  }
  return { html, bindChart, formHTML, readForm, trend, average, recordsFor, validDate };
});
