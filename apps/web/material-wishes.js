(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./view-model.js'));
  else root.PlannerMaterialWishes = factory(root.PlannerView);
})(typeof globalThis === 'object' ? globalThis : this, function (View) {
  'use strict';

  const statuses = [
    { key: 'waiting', label: '先放放', action: '移回先放放', empty: '暂时没有待考虑的心愿' },
    { key: 'purchased', label: '已入手', action: '标记已入手', empty: '还没有入手记录' },
    { key: 'dismissed', label: '已放下', action: '标记已放下', empty: '还没有放下的心愿' },
  ];
  const maxTitle = 120;
  const maxPrice = 1_000_000_000;
  const maxURL = 2048;
  const maxNote = 1000;
  const dayMs = 86_400_000;
  const currency = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY', minimumFractionDigits: 0, maximumFractionDigits: 2 });
  const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

  function safeURL(value) {
    if (typeof value !== 'string' || value.length > maxURL || /[\s\\\u0000-\u001f\u007f-\u009f]/u.test(value)) return null;
    const authority = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1];
    if (!authority || authority.includes('@')) return null;
    try {
      const url = new URL(value);
      return !url.username && !url.password && url.hostname ? url : null;
    } catch {
      return null;
    }
  }

  function dateHTML(item, today) {
    const timestamp = Date.parse(item.createdAt);
    if (!Number.isFinite(timestamp)) return '';
    const date = View.shanghaiToday(new Date(timestamp));
    const elapsed = Math.max(0, Math.round((Date.parse(today) - Date.parse(date)) / dayMs));
    const age = !Number.isFinite(elapsed) ? '' : elapsed === 0 ? ' · 今天添加' : ` · 已添加 ${elapsed} 天`;
    return `<p class="tw-material-wish-date"><time datetime="${escape(date)}">${escape(date)}</time>${age}</p>`;
  }

  function cardHTML(item, today) {
    const id = escape(item.id);
    const link = safeURL(item.url);
    return `<li class="tw-card tw-material-wish" data-material-wish="${id}">
      <div class="tw-material-wish-title"><h3>${escape(item.title)}</h3>
        ${Number.isFinite(item.price) ? `<span class="tw-material-wish-price">${escape(currency.format(item.price))}</span>` : ''}
      </div>
      ${dateHTML(item, today)}
      ${item.note ? `<p class="tw-material-wish-note">${escape(item.note)}</p>` : ''}
      ${link ? `<a class="tw-material-wish-link" data-material-wish-link href="${escape(link.href)}" target="_blank" rel="noopener noreferrer">打开商品链接<span aria-hidden="true"> ↗</span></a>` : ''}
      <div class="tw-material-wish-actions">
        <button type="button" class="tw-button tw-quiet" data-action="material-wish-edit" data-id="${id}">编辑</button>
        ${statuses.filter(status => status.key !== item.status).map(status => `<button type="button" class="tw-button" data-action="material-wish-status" data-id="${id}" data-status="${status.key}">${status.action}</button>`).join('')}
      </div>
    </li>`;
  }

  function html(model, { actor, today = View.shanghaiToday(), status = 'waiting' } = {}) {
    const active = statuses.find(option => option.key === status) || statuses[0];
    const records = (actor === 'A' || actor === 'B') && Array.isArray(model?.materialWishes) ? model.materialWishes : [];
    const items = records.filter(item => item && item.owner === actor && !item.deletedAt && item.status === active.key)
      .sort((first, second) => Date.parse(second.createdAt) - Date.parse(first.createdAt));
    const controls = statuses.map(option => `<button type="button" class="tw-button" data-action="material-wish-view" data-status="${option.key}" aria-pressed="${option === active}">${option.label}</button>`).join('');
    return `<section class="tw-material-wishes" id="tw-material-wishes" aria-label="物料心愿单">
      <nav class="tw-material-wish-tabs" aria-label="心愿状态">${controls}</nav>
      ${items.length ? `<ul class="tw-material-wish-list" aria-label="${active.label}">${items.map(item => cardHTML(item, today)).join('')}</ul>` : `<p class="tw-material-wish-empty">${active.empty}</p>`}
    </section>`;
  }

  function formHTML(item = {}) {
    return `<label class="tw-field">物料名称<input name="title" maxlength="${maxTitle}" value="${escape(item?.title)}" required></label>
      <label class="tw-field">价格（元，可选）<input name="price" type="number" min="0" max="${maxPrice}" step="0.01" inputmode="decimal" value="${escape(item?.price)}"></label>
      <label class="tw-field">商品链接（可选）<input name="url" type="url" maxlength="${maxURL}" value="${escape(item?.url)}" placeholder="https://" autocapitalize="none" spellcheck="false"></label>
      <label class="tw-field">备注（可选）<textarea name="note" maxlength="${maxNote}" rows="3">${escape(item?.note)}</textarea></label>`;
  }

  function readText(raw, title, max, required = false) {
    const value = String(raw ?? '').trim();
    if (required && !value) throw new Error(`请填写${title}。`);
    if (value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) throw new Error(`${title}须在 ${max} 字以内，请移除无效字符。`);
    return value;
  }

  function readForm(values) {
    const title = readText(values.title, '物料名称', maxTitle, true);
    const priceText = String(values.price ?? '').trim();
    const price = priceText ? Number(priceText) : null;
    if (priceText && (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(priceText) || !Number.isFinite(price) || price > maxPrice)) {
      throw new Error('价格须在 0 至 10 亿元之间，最多保留两位小数。');
    }
    const rawURL = String(values.url ?? '').trim();
    const link = safeURL(rawURL);
    if (rawURL && !link) throw new Error('请填写以 http:// 或 https:// 开头的完整链接，长度不超过 2048 个字符，且不含登录凭据。');
    return { title, price, url: rawURL, note: readText(values.note, '备注', maxNote) };
  }

  return { html, formHTML, readForm };
});
