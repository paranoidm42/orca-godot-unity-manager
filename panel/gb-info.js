(function () {
  'use strict';

  // Info ("i") bubbles: one at a time, next to the pressed button.
  // Loaded after gb-help.js so GB.helpData is available; falls back to no lines.
  let bubble = null;
  let anchor = null;

  const GB = window.GB;

  function esc(v) { return GB.esc(v == null ? '' : String(v)); }

  function normalize(id) {
    let out = id || 'start';
    if (out === 'devices') out = 'phones';
    return out;
  }

  function sectionFor(id) {
    const wanted = normalize(id);
    if (GB.helpData && typeof GB.helpData.sectionById === 'function') {
      const s = GB.helpData.sectionById(wanted);
      if (s) return s;
    }
    return { id: wanted, title: '', lines: [] };
  }

  function bubbleHtml(id) {
    const wanted = normalize(id);
    const section = sectionFor(wanted);
    const lines = (section.lines || []).slice(0, 3);
    let h = '<div class="gb-info-lines">';
    lines.forEach(function (line) { h += '<p class="gb-info-line">' + esc(line) + '</p>'; });
    h += '</div>';
    h += '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm gb-info-open" data-action="help" data-section="' + esc(wanted) + '">Open guide</button>';
    return h;
  }

  function detach(el) {
    if (!el) return;
    if (typeof el.remove === 'function') { try { el.remove(); return; } catch (e) { /* fall through */ } }
    const parent = el.parentNode;
    if (parent && Array.isArray(parent.children)) {
      const i = parent.children.indexOf(el);
      if (i >= 0) parent.children.splice(i, 1);
    }
    el.parentNode = null;
  }

  function setExpanded(btn, on) {
    if (btn && typeof btn.setAttribute === 'function') btn.setAttribute('aria-expanded', on ? 'true' : 'false');
  }

  function close() {
    if (anchor) setExpanded(anchor, false);
    if (bubble) {
      if (typeof bubble.setAttribute === 'function') bubble.setAttribute('hidden', '');
      detach(bubble);
    }
    bubble = null;
    anchor = null;
  }

  function isOpen() { return !!bubble; }

  const MARGIN = 12;

  // Viewport-space left for the bubble, clamped to MARGIN..vw-width-MARGIN.
  function clampLeft(buttonLeft, bubbleWidth, viewportWidth) {
    const vw = Number(viewportWidth) || 320;
    const bw = Number(bubbleWidth) || 260;
    const maxLeft = vw - bw - MARGIN;
    const left = Number(buttonLeft) || 0;
    return Math.min(Math.max(left, MARGIN), Math.max(MARGIN, maxLeft));
  }

  function num(v) { return (typeof v === 'number' && isFinite(v)) ? v : null; }

  function rectOf(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return null;
    try { const r = el.getBoundingClientRect(); return r && num(r.left) != null ? r : null; } catch (e) { return null; }
  }

  function place(btn, el) {
    // Real-measurement placement (bubble already in the DOM): clamp its
    // viewport left to 12px margins and flip above the button near the bottom.
    // Falls back to right/left half alignment when measurements are absent.
    let right = false;
    let up = false;
    try {
      const vw = (typeof window !== 'undefined' && num(window.innerWidth)) || 320;
      const vh = (typeof window !== 'undefined' && num(window.innerHeight)) || 0;
      const rect = rectOf(btn);
      const bRect = rectOf(el);
      const bubbleW = (bRect && num(bRect.width) > 0) ? bRect.width
        : (el.offsetWidth ? num(el.offsetWidth) : 260);
      const bubbleH = (bRect && num(bRect.height) > 0) ? bRect.height
        : (num(el.offsetHeight) || 0);
      if (rect && num(rect.left) != null && bubbleW > 0 && el.style && typeof el.style === 'object') {
        const desired = clampLeft(rect.left, bubbleW, vw);
        el.style.left = Math.round(desired - rect.left) + 'px';
        el.style.right = 'auto';
      } else if (rect && num(rect.left) != null) {
        right = rect.left > vw / 2;
      }
      if (rect && num(rect.bottom) != null && vh && bubbleH > 0) up = (rect.bottom + bubbleH + MARGIN > vh);
    } catch (e) { /* keep CSS defaults */ }
    if (el.classList && typeof el.classList.add === 'function') {
      if (!el.style || !el.style.left) el.classList.add(right ? 'gb-info-right' : 'gb-info-left');
      if (up) el.classList.add('gb-info-up');
    }
    if (typeof el.setAttribute === 'function') {
      el.setAttribute('data-align', el.style && el.style.left ? 'clamped' : (right ? 'right' : 'left'));
      el.setAttribute('data-place', up ? 'up' : 'down');
    }
  }

  function open(btn, id) {
    close();
    if (!btn || typeof document === 'undefined' || !document || typeof document.createElement !== 'function') return null;
    const wanted = normalize(id || (btn.getAttribute && btn.getAttribute('data-section')) || (btn.dataset && btn.dataset.section));
    const el = document.createElement('div');
    el.className = 'gb-info-bubble';
    if (typeof el.setAttribute === 'function') {
      el.setAttribute('role', 'dialog');
      el.setAttribute('data-role', 'info-bubble');
      el.setAttribute('data-section', wanted);
    }
    if (el.dataset) el.dataset.section = wanted;
    el.innerHTML = bubbleHtml(wanted);
    const host = (btn.parentNode && typeof btn.parentNode.appendChild === 'function')
      ? btn.parentNode
      : (document.body || null);
    if (host) host.appendChild(el);
    place(btn, el);
    bubble = el;
    anchor = btn;
    setExpanded(btn, true);
    return el;
  }

  function toggle(btn, id) {
    const wanted = normalize(id || (btn && btn.getAttribute && btn.getAttribute('data-section')));
    if (bubble && anchor === btn) { close(); return null; }
    return open(btn, wanted);
  }

  function buttonFrom(event) {
    const t = event && event.target;
    if (!t) return null;
    if (typeof t.closest === 'function') {
      try {
        const hit = t.closest('[data-action="info"]');
        if (hit) return hit;
      } catch (e) { /* fall through */ }
    }
    if (t.dataset && t.dataset.action === 'info') return t;
    if (typeof t.getAttribute === 'function' && t.getAttribute('data-action') === 'info') return t;
    return null;
  }

  function insideBubble(event) {
    const t = event && event.target;
    if (!bubble || !t) return false;
    if (bubble === t) return true;
    if (typeof bubble.contains === 'function') { try { return bubble.contains(t); } catch (e) { return false; } }
    return false;
  }

  function onDocumentClick(event) {
    const btn = buttonFrom(event);
    if (btn) {
      // A press inside a <summary> must not toggle the row/details.
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
      toggle(btn);
      return;
    }
    if (!bubble) return;
    if (insideBubble(event)) {
      // "Open guide" is handled by the help handler; bubble closes with the view change.
      const t = event && event.target;
      const openBtn = t && typeof t.closest === 'function' ? t.closest('[data-action="help"]') : null;
      if (openBtn || (t && t.dataset && t.dataset.action === 'help')) close();
      return;
    }
    close();
  }

  function onDocumentKey(event) {
    if (event && event.key === 'Escape' && bubble) {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      close();
    }
  }

  function attach() {
    if (typeof document === 'undefined' || !document || typeof document.addEventListener !== 'function') return;
    document.addEventListener('click', onDocumentClick, true);
    document.addEventListener('keydown', onDocumentKey, true);
  }

  attach();

  GB.info = {
    open: open,
    close: close,
    toggle: toggle,
    isOpen: isOpen,
    bubbleHtml: bubbleHtml,
    onDocumentClick: onDocumentClick,
    onDocumentKey: onDocumentKey,
    place: place,
    clampLeft: clampLeft,
    getBubble: function () { return bubble; }
  };
})();
