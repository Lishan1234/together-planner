(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PlannerSearchableSelect = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';

  const inputSelector = '[data-searchable-select-input]';
  const valueSelector = '[data-searchable-select-value]';
  const optionSelector = '[data-searchable-select-option]';
  const bound = new WeakSet();
  const skipFocus = new WeakSet();
  const escape = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const normalized = value => value.normalize('NFKC').replace(/\s+/g, '').toLocaleLowerCase('zh-CN');

  function html({ id, label, options, attributes = '', classes = '', action = '', placeholder = '搜索或选择',
    required = false, disabled = false, allowEmpty = false, alwaysValues = [], emptyText = '没有匹配的选项。' }) {
    const key = escape(id);
    const disabledAttr = disabled ? ' disabled' : '';
    const extraClasses = classes.trim();
    const extraAttributes = attributes.trim();
    return `<div class="tw-field tw-searchable-select${extraClasses ? ` ${extraClasses}` : ''}" data-searchable-select${allowEmpty ? ' data-allow-empty' : ''} data-always-values="${escape(JSON.stringify(alwaysValues))}">
      <div class="tw-searchable-select-label"><label for="${key}-input">${escape(label)}</label>${action}</div>
      <div class="tw-searchable-select-control">
        <input id="${key}-input" type="text" data-searchable-select-input role="combobox" aria-autocomplete="list" aria-controls="${key}-list" aria-expanded="false"${required ? ' aria-required="true"' : ''}${disabledAttr} autocomplete="off" placeholder="${escape(placeholder)}">
        <span class="tw-searchable-select-arrow" aria-hidden="true"></span>
        <select id="${key}" data-searchable-select-value hidden tabindex="-1"${disabledAttr}${extraAttributes ? ` ${extraAttributes}` : ''}>${options}</select>
        <div class="tw-searchable-select-popup" data-searchable-select-popup hidden>
          <ul id="${key}-list" data-searchable-select-list role="listbox" aria-label="${escape(label)}"></ul>
          <p data-searchable-select-empty role="status" hidden>${escape(emptyText)}</p>
        </div>
      </div>
    </div>`;
  }

  function sync(input) {
    const group = input.closest('[data-searchable-select]');
    const select = group.querySelector(valueSelector);
    const option = select.selectedOptions[0];
    input.value = option && (option.value || group.hasAttribute('data-allow-empty')) ? option.text : '';
    input.setCustomValidity(input.getAttribute('aria-required') === 'true' && !select.value ? '请选择一个选项。' : '');
  }

  function refresh(container) {
    for (const input of container.querySelectorAll(inputSelector)) {
      if (input.getAttribute('aria-expanded') === 'false') sync(input);
    }
  }

  function focus(input) {
    if (!input) return;
    skipFocus.add(input);
    input.focus({ preventScroll: true });
    skipFocus.delete(input);
  }

  function position(state) {
    const { input, popup } = state;
    if (!input.isConnected) return;
    const view = input.ownerDocument.defaultView;
    const viewport = view.visualViewport;
    const top = viewport?.offsetTop || 0;
    const bottom = top + (viewport?.height || view.innerHeight);
    const rect = input.getBoundingClientRect();
    const below = bottom - rect.bottom - 12;
    const above = rect.top - top - 12;
    const opensUp = below < 180 && above > below;
    popup.classList.toggle('opens-up', opensUp);
    popup.style.maxHeight = `${Math.min(248, Math.max(48, opensUp ? above : below))}px`;
    if (input.closest('#tw-editor')) {
      popup.style.left = `${rect.left}px`;
      popup.style.width = `${rect.width}px`;
      popup.style.top = opensUp ? 'auto' : `${rect.bottom + 4}px`;
      popup.style.bottom = opensUp ? `${view.innerHeight - rect.top + 4}px` : 'auto';
    }
  }

  function highlight(state, index, scroll = false) {
    const previous = state.rows[state.index];
    previous?.classList.remove('is-highlighted');
    state.index = index;
    const row = state.rows[index];
    if (!row) {
      state.input.removeAttribute('aria-activedescendant');
      return;
    }
    row.classList.add('is-highlighted');
    state.input.setAttribute('aria-activedescendant', row.id);
    if (scroll) row.scrollIntoView?.({ block: 'nearest' });
  }

  function paint(state, query) {
    const { group, select, list, empty } = state;
    const search = normalized(query);
    state.query = search;
    const choices = Array.from(select.options).filter(option => !option.disabled &&
      (option.value ? state.alwaysValues.includes(option.value) || normalized(option.text).includes(search) ||
        normalized(option.dataset.searchText || '').includes(search) : group.hasAttribute('data-allow-empty')));
    list.innerHTML = choices.map((option, index) => `<li id="${escape(list.id)}-${index}" role="option" data-searchable-select-option data-value="${escape(option.value)}" aria-selected="${option.selected}">${escape(option.text)}</li>`).join('');
    state.rows = Array.from(list.children);
    const matching = choices.some(option => !state.alwaysValues.includes(option.value) && (option.value || !search));
    empty.hidden = matching;
    state.index = -1;
    const selected = choices.findIndex(option => option.selected);
    const firstMatch = choices.findIndex(option => !state.alwaysValues.includes(option.value) && option.value);
    highlight(state, search ? firstMatch : selected >= 0 ? selected : choices.length ? 0 : -1);
    position(state);
  }

  function bind(root) {
    if (bound.has(root)) return;
    bound.add(root);
    let active = null;

    function close() {
      if (!active) return;
      const { input, popup } = active;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
      popup.hidden = true;
      sync(input);
      active = null;
    }

    function open(input, selectText = true) {
      if (input.disabled || active?.input === input) return;
      close();
      const group = input.closest('[data-searchable-select]');
      active = { input, group, select: group.querySelector(valueSelector), popup: group.querySelector('[data-searchable-select-popup]'),
        list: group.querySelector('[data-searchable-select-list]'), empty: group.querySelector('[data-searchable-select-empty]'),
        alwaysValues: JSON.parse(group.dataset.alwaysValues), rows: [], index: -1 };
      input.setAttribute('aria-expanded', 'true');
      active.popup.hidden = false;
      paint(active, '');
      if (selectText) input.select();
    }

    function pick(row) {
      const { input, select } = active;
      const changed = select.value !== row.dataset.value;
      select.value = row.dataset.value;
      close();
      focus(input);
      if (changed) select.dispatchEvent(new input.ownerDocument.defaultView.Event('change', { bubbles: true }));
    }

    root.addEventListener('focusin', event => {
      if (event.target.matches(inputSelector) && !skipFocus.has(event.target)) open(event.target);
    });
    root.addEventListener('focusout', event => { if (active?.input === event.target) close(); });
    root.addEventListener('input', event => {
      if (!event.target.matches(inputSelector) || event.isComposing || active?.composing) return;
      const query = event.target.value;
      open(event.target, false);
      if (active) paint(active, query);
    });
    root.addEventListener('compositionstart', event => {
      if (!event.target.matches(inputSelector)) return;
      open(event.target);
      if (active) active.composing = true;
    });
    root.addEventListener('compositionend', event => {
      if (active?.input !== event.target) return;
      active.composing = false;
      paint(active, event.target.value);
    });
    root.addEventListener('mousedown', event => {
      if (active?.list.contains(event.target)) event.preventDefault();
    });
    root.addEventListener('click', event => {
      const row = event.target.closest(optionSelector);
      if (row && active?.list.contains(row)) pick(row);
      else if (event.target.matches(inputSelector)) {
        open(event.target);
        if (active && !active.query) active.input.select();
      }
    });
    root.addEventListener('change', event => {
      if (!event.target.matches(valueSelector) || !event.target.isConnected) return;
      const input = event.target.closest('[data-searchable-select]').querySelector(inputSelector);
      if (active?.input === input) close();
      else sync(input);
    });
    root.addEventListener('keydown', event => {
      if (!event.target.matches(inputSelector)) return;
      const { key } = event;
      if (!['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(key) || key === 'Escape' && active?.input !== event.target) return;
      event.stopPropagation();
      if (event.isComposing || active?.composing || event.keyCode === 229) return;
      event.preventDefault();
      if (key === 'Escape') { close(); return; }
      if (active?.input !== event.target) { open(event.target); return; }
      if (key === 'Enter') {
        const row = active.rows[active.index];
        if (row) pick(row);
        return;
      }
      const { index, rows } = active;
      if (!rows.length) return;
      const next = index < 0 ? (key === 'ArrowDown' ? 0 : rows.length - 1) : (index + (key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length;
      highlight(active, next, true);
    }, true);
    const reposition = () => {
      if (active?.input.isConnected) position(active);
      else close();
    };
    const view = root.ownerDocument.defaultView;
    root.ownerDocument.addEventListener('pointerdown', event => {
      if (active && !active.group.contains(event.target)) close();
    }, true);
    root.ownerDocument.addEventListener('scroll', reposition, true);
    view.addEventListener('resize', reposition);
    view.visualViewport?.addEventListener('resize', reposition);
    view.visualViewport?.addEventListener('scroll', reposition);
    refresh(root);
  }

  return { html, bind, refresh, focus };
});
