(function () {
  'use strict';

  // GB.select: dark dropdown mirror for every native <select> and datalist
  // input under #gb-root. The native element stays in the DOM and keeps its
  // value, data-role and change/input events; the mirror only drives it.
  // One MutationObserver (like gb-i18n) attaches mirrors after redraws and
  // rebuilds an open list when its options change underneath it.

  const WRAP_CLASS = 'gb-selwrap';
  const BTN_CLASS = 'gb-selbtn';
  const LIST_CLASS = 'gb-sellist';
  const OPT_CLASS = 'gb-selopt';

  let rootEl = null;
  let observer = null;
  let applying = false;
  let openEntry = null;
  let activeIndex = -1;
  const entries = new WeakMap(); // native -> entry
  const entryList = new Set();

  function doc() { return typeof document !== 'undefined' ? document : null; }

  function kids(el) {
    if (!el) return [];
    const src = el.childNodes && el.childNodes.length ? el.childNodes : el.children;
    return src ? Array.prototype.slice.call(src) : [];
  }

  function isNativeCandidate(el) {
    if (!el || el.nodeType !== 1 || !el.tagName) return false;
    if (el.tagName === 'SELECT') return true;
    if (el.tagName === 'INPUT' && typeof el.getAttribute === 'function' && el.getAttribute('list')) return true;
    return false;
  }

  // Tree walk (not querySelectorAll) so already-mirrored nodes and lists added
  // by redraws are found exactly once, in document order.
  function collect(base, out) {
    if (!base) return out;
    if (isNativeCandidate(base)) out.push(base);
    kids(base).forEach(function (c) {
      if (c && c.nodeType === 1 && !(c.classList && c.classList.contains(WRAP_CLASS))) collect(c, out);
      else if (c && c.nodeType === 1) collect(c, out);
    });
    return out;
  }

  function optionsOf(native) {
    let opts = [];
    if (native.tagName === 'SELECT') {
      opts = kids(native).filter(function (c) { return c && c.tagName === 'OPTION'; });
      if (!opts.length && native.options) opts = Array.prototype.slice.call(native.options);
    } else {
      const listId = typeof native.getAttribute === 'function' ? native.getAttribute('list') : '';
      const d = doc();
      const list = listId && d && typeof d.getElementById === 'function' ? d.getElementById(listId) : null;
      if (list) opts = kids(list).filter(function (c) { return c && c.tagName === 'OPTION'; });
    }
    return opts.map(function (o) {
      const value = o.value != null && o.value !== '' ? String(o.value)
        : (o.getAttribute && o.getAttribute('value') != null ? o.getAttribute('value') : String(o.textContent || '').trim());
      return {
        value: value,
        label: String(o.textContent || '').trim() || value,
        title: (o.title ? String(o.title) : '') || (typeof o.getAttribute === 'function' ? (o.getAttribute('title') || '') : ''),
        disabled: !!(o.disabled || (typeof o.hasAttribute === 'function' && o.hasAttribute('disabled'))),
        noI18n: typeof o.hasAttribute === 'function' && o.hasAttribute('data-no-i18n'),
        selected: !!o.selected || (typeof o.hasAttribute === 'function' && o.hasAttribute('selected'))
      };
    });
  }

  function selectedOption(entry) {
    const opts = entry.options;
    const val = entry.native.value != null ? String(entry.native.value) : '';
    const byValue = opts.find(function (o) { return o.value === val; });
    if (byValue) return byValue;
    return opts.find(function (o) { return o.selected; }) || null;
  }

  function fire(native, type) {
    const d = doc();
    let ev = null;
    try {
      const Ctor = (typeof window !== 'undefined' && window.Event) || (d && d.defaultView && d.defaultView.Event);
      if (Ctor) ev = new Ctor(type, { bubbles: true, cancelable: true });
    } catch (e) { ev = null; }
    if (!ev) ev = { type: type, bubbles: true, cancelable: true, target: native, preventDefault: function () {}, stopPropagation: function () {} };
    if (typeof native.dispatchEvent === 'function') native.dispatchEvent(ev);
  }

  function sigOf(opts) {
    return opts.map(function (o) { return o.value + '\u0001' + o.label + '\u0001' + (o.title || '') + '\u0001' + (o.disabled ? 1 : 0) + '\u0001' + (o.selected ? 1 : 0) + '\u0001' + (o.noI18n ? 1 : 0); }).join('\u0002');
  }

  // Wrap the value setter so plain `select.value = x` (from redraw code that
  // never dispatches change) still updates the mirror label/tick at once.
  function hookValue(entry) {
    const native = entry.native;
    if (entry.valueHooked || !Object.defineProperty) return;
    entry.valueHooked = true;
    let backing = native.value != null ? String(native.value) : '';
    const proto = native.tagName === 'SELECT'
      ? (typeof HTMLSelectElement !== 'undefined' ? HTMLSelectElement.prototype : null)
      : (typeof HTMLInputElement !== 'undefined' ? HTMLInputElement.prototype : null);
    const orig = proto && Object.getOwnPropertyDescriptor(proto, 'value');
    try {
      Object.defineProperty(native, 'value', {
        configurable: true, enumerable: true,
        get: function () { return orig && orig.get ? orig.get.call(native) : backing; }, // typed text lives in the native field
        set: function (v) {
          backing = v == null ? '' : String(v);
          if (orig && orig.set) { try { orig.set.call(native, backing); } catch (e) { /* fake DOM */ } }
          syncMirror(entry);
        }
      });
    } catch (e) { entry.valueHooked = false; }
  }

  function syncMirror(entry) {
    const native = entry.native;
    const prevSig = entry.sig;
    const prevValue = entry.lastValue;
    entry.options = optionsOf(native);
    entry.sig = sigOf(entry.options);
    entry.lastValue = native.value != null ? String(native.value) : '';
    const optsChanged = prevSig !== entry.sig;
    const valueChanged = prevValue !== undefined && prevValue !== entry.lastValue;
    const sel = selectedOption(entry);
    const label = native.tagName === 'SELECT' ? (sel ? sel.label : '') : String(native.value || '');
    const shown = native.tagName === 'SELECT' ? label : (sel && sel.value === String(native.value || '') ? sel.label : label);
    if (entry.labelEl) entry.labelEl.textContent = shown;
    // Long names ellipsize in CSS; the full text stays available as tooltip.
    const tip = (sel && sel.title) || shown || (native.getAttribute && native.getAttribute('title')) || '';
    if (entry.button) {
      if (tip) entry.button.title = tip; else if (typeof entry.button.removeAttribute === 'function') entry.button.removeAttribute('title');
      entry.button.disabled = !!native.disabled;
      entry.button.setAttribute('aria-expanded', entry.open ? 'true' : 'false');
      if (typeof entry.button.setAttribute === 'function') {
        entry.button.setAttribute('aria-disabled', native.disabled ? 'true' : 'false');
      }
      // data-no-i18n options must not be translated by gb-i18n.
      setNoI18n(entry.button, !!(sel && sel.noI18n));
      if (entry.labelEl) setNoI18n(entry.labelEl, !!(sel && sel.noI18n));
      // Copy the native aria-label so the mirror button is named the same.
      const al = typeof native.getAttribute === 'function' ? native.getAttribute('aria-label') : null;
      if (al) entry.button.setAttribute('aria-label', al);
      else if (typeof entry.button.removeAttribute === 'function') entry.button.removeAttribute('aria-label');
      // No options: nothing to open, hide the arrow button.
      entry.button.hidden = entry.options.length === 0;
      if (entry.options.length === 0) entry.button.setAttribute('hidden', '');
      else if (typeof entry.button.removeAttribute === 'function') entry.button.removeAttribute('hidden');
    }
    // Rebuild an open list only when options or the chosen value changed.
    if (entry.open && (optsChanged || valueChanged)) renderList(entry);
  }

  function setNoI18n(el, on) {
    if (!el || typeof el.setAttribute !== 'function') return;
    if (on) el.setAttribute('data-no-i18n', '');
    else if (typeof el.removeAttribute === 'function') el.removeAttribute('data-no-i18n');
  }

  function renderList(entry) {
    entry.options = optionsOf(entry.native);
    entry.sig = sigOf(entry.options);
    entry.lastValue = entry.native.value != null ? String(entry.native.value) : '';
    const sel = selectedOption(entry);
    const list = entry.list;
    if (!list) return;
    list.textContent = '';
    if (list.replaceChildren) list.replaceChildren();
    entry.rows = [];
    entry.query = '';
    if (entry.options.length > 12) {
      const d0 = doc();
      const search = d0.createElement('div');
      search.className = 'gb-selsearch';
      const box = d0.createElement('input');
      box.type = 'search';
      box.className = 'gb-selsearch-input gb-input';
      box.setAttribute('data-role', 'sel-search');
      box.setAttribute('aria-label', 'Search');
      box.placeholder = 'Search';
      box.addEventListener('input', function () { entry.query = String(box.value || '').toLowerCase(); applyFilter(entry); });
      box.addEventListener('mousedown', function (ev) { if (ev && ev.stopPropagation) ev.stopPropagation(); });
      box.addEventListener('click', function (ev) { if (ev && ev.stopPropagation) ev.stopPropagation(); });
      search.appendChild(box);
      list.appendChild(search);
      entry.searchBox = box;
    } else entry.searchBox = null;
    entry.options.forEach(function (opt, i) {
      if (opt.disabled) return;
      const d = doc();
      const li = d.createElement('li');
      li.className = OPT_CLASS + (sel && opt.value === sel.value ? ' is-selected' : '');
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', sel && opt.value === sel.value ? 'true' : 'false');
      if (opt.noI18n) li.setAttribute('data-no-i18n', '');
      li.title = opt.title || opt.label;
      li.dataset.value = opt.value;
      li.dataset.index = String(i);
      const tick = d.createElement('span');
      tick.className = 'gb-seltick';
      tick.textContent = sel && opt.value === sel.value ? '✓' : '';
      const text = d.createElement('span');
      text.className = 'gb-seltext';
      text.textContent = opt.label;
      li.appendChild(tick); li.appendChild(text);
      li.addEventListener('click', function (ev) { choose(entry, opt.value, true); });
      li.addEventListener('mousedown', function (ev) { if (ev && ev.preventDefault) ev.preventDefault(); });
      list.appendChild(li);
      entry.rows.push({ value: opt.value, el: li, label: opt.label, title: opt.title || '' });
    });
    markActive(entry, activeIndex >= 0 ? activeIndex : entry.rows.findIndex(function (r) { return sel && r.value === sel.value; }));
  }

  function visibleRows(entry) {
    return (entry.rows || []).filter(function (r) { return !r.filtered; });
  }

  function applyFilter(entry) {
    const q = entry.query || '';
    (entry.rows || []).forEach(function (r) {
      r.filtered = !!(q && (r.label + ' ' + r.value + ' ' + (r.title || '')).toLowerCase().indexOf(q) < 0);
      r.el.hidden = r.filtered;
      if (r.el.style) r.el.style.display = r.filtered ? 'none' : '';
      if (!r.filtered && typeof r.el.removeAttribute === 'function') r.el.removeAttribute('hidden');
    });
    const vis = visibleRows(entry);
    markActive(entry, vis.length ? 0 : -1);
  }

  function markActive(entry, idx) {
    if (!entry.rows || !entry.rows.length) { activeIndex = -1; return; }
    const vis = visibleRows(entry);
    if (!vis.length) { activeIndex = -1; entry.rows.forEach(function (r) { if (r.el.classList && r.el.classList.toggle) r.el.classList.toggle('is-active', false); }); return; }
    // idx is a visible-row index when a filter is on, else the row index callers pass.
    let target = vis[Math.max(0, Math.min(idx < 0 ? 0 : idx, vis.length - 1))];
    if (!entry.query && idx >= 0 && entry.rows[idx] && !entry.rows[idx].filtered) target = entry.rows[idx];
    activeIndex = entry.rows.indexOf(target);
    entry.rows.forEach(function (r, i) {
      if (r.el.classList && r.el.classList.toggle) r.el.classList.toggle('is-active', i === activeIndex);
      if (r.el.setAttribute) r.el.setAttribute('aria-activedescendant', i === activeIndex ? 'true' : 'false');
    });
  }

  function rectOf(el) {
    try { return el && typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null; } catch (e) { return null; }
  }

  function placeList(entry) {
    const wrap = entry.wrap;
    const rect = rectOf(wrap) || rectOf(entry.button) || rectOf(entry.native);
    if (!rect || !entry.list) return;
    const vh = (typeof window !== 'undefined' && window.innerHeight) || rect.bottom || 0;
    let limit = vh;
    if (rootEl) { const rr = rectOf(rootEl); if (rr && rr.bottom) limit = Math.min(limit || rr.bottom, rr.bottom); }
    const est = (entry.list.scrollHeight || 0) || Math.min(260, entry.options.length * 34 + 10);
    const up = rect.bottom + est > limit && rect.top - est >= 0;
    if (wrap.classList && wrap.classList.toggle) wrap.classList.toggle('is-up', up);
    // Wider than a narrow field, but kept 8 px inside the panel.
    if (!entry.list.style) return;
    const vw = (typeof window !== 'undefined' && window.innerWidth) || rect.right || 0;
    entry.list.style.maxWidth = Math.max(0, vw - 16) + 'px';
    const width = entry.list.offsetWidth || Math.max(rect.right - rect.left || 0, 240);
    const left = Math.max(8, Math.min(rect.left, vw - width - 8));
    entry.list.style.left = Math.round(left - rect.left) + 'px';
  }

  function open(entry) {
    if (!entry || entry.native.disabled) return;
    if (openEntry && openEntry !== entry) close(openEntry);
    openEntry = entry;
    entry.open = true;
    activeIndex = -1;
    renderList(entry);
    entry.list.hidden = false;
    if (entry.list.removeAttribute) entry.list.removeAttribute('hidden');
    if (entry.wrap.classList) entry.wrap.classList.add('is-open');
    entry.button.setAttribute('aria-expanded', 'true');
    placeList(entry);
    // Focus the native field while open: redraw guards that check
    // document.activeElement === select then leave the open list alone.
    if (entry.native && typeof entry.native.focus === 'function') entry.native.focus({ preventScroll: true });
  }

  function close(entry, refocus) {
    if (!entry) return;
    entry.open = false;
    if (entry.list) { entry.list.hidden = true; if (entry.list.setAttribute) entry.list.setAttribute('hidden', ''); }
    if (entry.wrap.classList) entry.wrap.classList.remove('is-open');
    if (entry.button && entry.button.setAttribute) entry.button.setAttribute('aria-expanded', 'false');
    if (openEntry === entry) openEntry = null;
    if (refocus && entry.button && typeof entry.button.focus === 'function') entry.button.focus();
    else if (refocus && entry.native.tagName === 'INPUT' && typeof entry.native.focus === 'function') entry.native.focus();
  }

  function closeAll() { if (openEntry) close(openEntry); }

  function choose(entry, value, closeAfter) {
    const native = entry.native;
    const changed = String(native.value == null ? '' : native.value) !== String(value);
    native.value = value;
    if (native.tagName === 'SELECT') {
      // Keep selectedIndex honest where the platform exposes options.
      try {
        if (native.options) {
          for (let i = 0; i < native.options.length; i++) native.options[i].selected = String(native.options[i].value) === String(value);
        }
      } catch (e) { /* read-only options */ }
    }
    syncMirror(entry);
    if (changed) { fire(native, 'input'); fire(native, 'change'); }
    if (closeAfter !== false) close(entry, true);
  }

  function step(entry, dir) {
    if (!entry.open) { open(entry); return; }
    markActive(entry, activeIndex + dir);
  }

  function onButtonKey(entry, ev) {
    const key = ev.key || '';
    if (key === 'ArrowDown') { ev.preventDefault(); step(entry, 1); }
    else if (key === 'ArrowUp') { ev.preventDefault(); if (!entry.open) open(entry); else step(entry, -1); }
    else if (key === 'Home') { ev.preventDefault(); if (!entry.open) open(entry); markActive(entry, 0); }
    else if (key === 'End') { ev.preventDefault(); if (!entry.open) open(entry); markActive(entry, entry.rows.length - 1); }
    else if (key === 'Enter' || key === ' ') {
      ev.preventDefault();
      if (!entry.open) open(entry);
      else if (key === 'Enter' && activeIndex >= 0 && entry.rows[activeIndex]) choose(entry, entry.rows[activeIndex].value);
    } else if (key === 'Escape') { ev.preventDefault(); close(entry, true); }
    else if (key.length === 1 && entry.open) {
      const hit = entry.rows.findIndex(function (r) { return r.value.toLowerCase().indexOf(key.toLowerCase()) === 0; });
      if (hit >= 0) markActive(entry, hit);
    }
  }

  function onWrapKey(entry, ev) {
    // Button/native keydown already handled it; wrap only covers list rows.
    if (ev.target === entry.button || ev.target === entry.native) return;
    if (!entry.open) return;
    const key = ev.key || '';
    if (key === 'Escape') { ev.preventDefault(); close(entry, true); }
    else if (key === 'ArrowDown') { ev.preventDefault(); step(entry, 1); }
    else if (key === 'ArrowUp') { ev.preventDefault(); step(entry, -1); }
    else if (key === 'Enter' && document.activeElement !== entry.button) {
      const r = entry.rows && entry.rows[activeIndex];
      if (r) { ev.preventDefault(); choose(entry, r.value); }
    }
  }

  function attach(native) {
    if (!native || entries.has(native)) return entries.get(native) || null;
    const parent = native.parentNode;
    if (!parent) return null;
    const d = doc();
    if (!d || typeof d.createElement !== 'function') return null;

    const wrap = d.createElement('span');
    wrap.className = WRAP_CLASS + (native.tagName === 'INPUT' ? ' is-datalist' : ' is-select');
    const button = d.createElement('button');
    button.type = 'button';
    button.className = BTN_CLASS;
    button.setAttribute('aria-haspopup', 'listbox');
    button.setAttribute('aria-expanded', 'false');
    const labelEl = d.createElement('span');
    labelEl.className = 'gb-sellabel';
    const chev = d.createElement('span');
    chev.className = 'gb-selchev';
    chev.setAttribute('aria-hidden', 'true');
    chev.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 9 7 7 7-7"/></svg>';
    button.appendChild(labelEl); button.appendChild(chev);

    const list = d.createElement('ul');
    list.className = LIST_CLASS;
    list.setAttribute('role', 'listbox');
    list.hidden = true;

    const entry = { native: native, wrap: wrap, button: button, labelEl: labelEl, list: list, open: false, options: [], rows: [] };
    entries.set(native, entry);
    entryList.add(entry);

    // Move the native element into the wrapper in place; it stays the field
    // of record (value, data-role, listeners on containers keep working).
    if (typeof parent.insertBefore === 'function') parent.insertBefore(wrap, native);
    else parent.appendChild(wrap);
    if (typeof wrap.appendChild === 'function') wrap.appendChild(native);
    // Native select stays focusable (no aria-hidden/tabindex -1): it takes
    // focus while open so redraw guards keyed on activeElement hold off.
    wrap.appendChild(button);
    wrap.appendChild(list);

    button.addEventListener('click', function (ev) {
      if (ev && ev.preventDefault) ev.preventDefault();
      if (native.disabled) return;
      if (entry.open) close(entry, true); else open(entry);
    });
    button.addEventListener('keydown', function (ev) { onButtonKey(entry, ev); });
    wrap.addEventListener('keydown', function (ev) { onWrapKey(entry, ev); });
    // Native field handles the same keys while focused (Space opens, arrows
    // move, Enter chooses); preventDefault keeps its own popup/selection out.
    native.addEventListener('keydown', function (ev) { onButtonKey(entry, ev); });
    native.addEventListener('change', function () { syncMirror(entry); });
    native.addEventListener('input', function () { syncMirror(entry); });
    hookValue(entry);
    syncMirror(entry);
    return entry;
  }

  function detachGone() {
    entryList.forEach(function (entry) {
      let n = entry.native;
      let inside = false;
      while (n) { if (n === rootEl) { inside = true; break; } n = n.parentNode; }
      if (!inside && entry.native.parentNode !== entry.wrap) {
        if (openEntry === entry) openEntry = null;
        entries.delete(entry.native);
        entryList.delete(entry);
      }
    });
  }

  function refresh(base) {
    const target = base || rootEl;
    if (!target) return;
    applying = true;
    if (observer && typeof observer.disconnect === 'function') observer.disconnect();
    try {
      collect(target, []).forEach(function (n) {
        const e = entries.get(n);
        if (e) syncMirror(e); else attach(n);
      });
      detachGone();
      if (openEntry) placeList(openEntry);
    } finally {
      applying = false;
      observe();
    }
  }

  function observe() {
    if (!observer || !rootEl || typeof observer.observe !== 'function') return;
    observer.observe(rootEl, {
      childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ['disabled', 'selected', 'list', 'hidden']
    });
  }

  const FIELD_TAGS = { SELECT: true, OPTION: true, DATALIST: true };

  function isFieldish(el) {
    if (!el || el.nodeType !== 1 || !el.tagName) return false;
    if (FIELD_TAGS[el.tagName]) return true;
    return el.tagName === 'INPUT' && typeof el.getAttribute === 'function' && !!el.getAttribute('list');
  }

  // True when the node, its subtree, or (for text nodes) its ancestors hold a
  // select/input/option/datalist. Log lines and other redraw churn return
  // false, so they never trigger a DOM walk or an open-list rebuild.
  function touchesField(node) {
    let n = node && node.nodeType === 3 ? node.parentNode : node;
    while (n) {
      if (isFieldish(n)) return true;
      n = n.parentNode;
    }
    if (node && node.nodeType === 1) {
      const hit = collect(node, []).length > 0;
      if (hit) return true;
      // A datalist/option container whose fields are not descendants yet.
      if (node.tagName === 'DATALIST') return true;
    }
    return false;
  }

  function onMutations(mutations) {
    if (applying) return;
    let needsScan = false;
    (mutations || []).forEach(function (m) {
      if (!m) return;
      if (m.type === 'attributes') {
        if (isFieldish(m.target)) needsScan = true;
        return;
      }
      if (m.type === 'childList') {
        if (touchesField(m.target)) { needsScan = true; return; }
        if (m.addedNodes) {
          for (let i = 0; i < m.addedNodes.length; i++) {
            const a = m.addedNodes[i];
            if (a && a.nodeType === 1 && (isFieldish(a) || collect(a, []).length)) { needsScan = true; break; }
          }
        }
      } else if (m.type === 'characterData') {
        if (touchesField(m.target)) needsScan = true;
      }
    });
    if (needsScan) refresh(rootEl);
  }

  function onDocumentKey(ev) {
    if (ev && ev.key === 'Escape' && openEntry) close(openEntry, true);
  }

  function onDocumentPointer(ev) {
    if (!openEntry) return;
    const t = ev && ev.target;
    if (t && openEntry.wrap && typeof openEntry.wrap.contains === 'function' && openEntry.wrap.contains(t)) return;
    close(openEntry);
  }

  function onScrollResize() { if (openEntry) placeList(openEntry); }

  function init(root) {
    rootEl = root || (doc() && typeof doc().getElementById === 'function' ? doc().getElementById('gb-root') : null);
    if (!rootEl && doc()) rootEl = doc().body || doc().documentElement || null;
    if (!observer && typeof MutationObserver === 'function') {
      try { observer = new MutationObserver(onMutations); } catch (e) { observer = null; }
    }
    const d = doc();
    if (d && typeof d.addEventListener === 'function') {
      d.addEventListener('keydown', onDocumentKey, true);
      d.addEventListener('pointerdown', onDocumentPointer, true);
      d.addEventListener('mousedown', onDocumentPointer, true);
      d.addEventListener('click', onDocumentPointer, true);
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', onScrollResize);
      window.addEventListener('scroll', onScrollResize, true);
    }
    refresh(rootEl);
    return api;
  }

  const api = {
    init: init,
    refresh: refresh,
    attach: function (native) { const e = attach(native); if (e) syncMirror(e); return !!e; },
    close: closeAll,
    open: function (native) { const e = entries.get(native); if (e) open(e); },
    isOpen: function (native) { const e = entries.get(native); return !!(e && e.open); },
    entryFor: function (native) { return entries.get(native) || null; },
    stats: function () { return { attached: entryList.size, open: !!openEntry }; },
    _internals: { entries: entries, entryList: entryList, collect: collect, optionsOf: optionsOf }
  };

  if (typeof window !== 'undefined') window.GB = window.GB || {};
  if (typeof window !== 'undefined') window.GB.select = api;
})();
