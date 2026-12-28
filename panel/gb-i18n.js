(function () {
  'use strict';

  // Drawn-text translator: text nodes and title/placeholder/aria-label
  // attributes under #gb-root. Never touches data, values or requests.
  // Originals are kept in WeakMaps so switching back to English restores
  // the drawn text without a reload.

  const ATTRS = ['title', 'placeholder', 'aria-label'];
  const SKIP_CLASSES = ['gb-console-body', 'gb-mono'];
  const SKIP_TAGS = { PRE: true, SCRIPT: true, STYLE: true, TEXTAREA: true };

  let lang = 'en';
  let rootEl = null;
  let observer = null;
  let applying = false;
  let missingSet = new Set();
  let writes = 0;
  let observerCalls = 0;

  const textOriginals = new WeakMap(); // text node -> { orig, displayed }
  const attrOriginals = new WeakMap(); // element -> { attr: { orig, displayed } }
  const elementText = new WeakMap(); // element -> { orig, displayed } (single text child)

  function dictionaries() {
    return (window.GB && window.GB.languages) || {};
  }

  function lookup(trimmed, depth) {
    const dict = dictionaries()[lang];
    if (!dict || !trimmed) return null;
    const exact = dict.exact || {};
    if (Object.prototype.hasOwnProperty.call(exact, trimmed)) return exact[trimmed];
    const patterns = dict.patterns || [];
    for (let i = 0; i < patterns.length; i++) {
      const re = patterns[i][0];
      const repl = patterns[i][1];
      re.lastIndex = 0;
      const m = re.exec(trimmed);
      if (!m) continue;
      let out = String(repl).replace(/\{(\d+)\}/g, function (all, n) {
        const cap = m[Number(n)] != null ? String(m[Number(n)]) : '';
        if (depth < 2) {
          const again = lookup(cap.trim(), depth + 1);
          if (again != null) return again;
        }
        return cap;
      });
      out = out.replace(/\$(\d+)/g, function (all, n) {
        return m[Number(n)] != null ? String(m[Number(n)]) : all;
      });
      return out;
    }
    return null;
  }

  function splitSpaces(full) {
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(full);
    return m ? { lead: m[1], core: m[2], trail: m[3] } : { lead: '', core: full, trail: '' };
  }

  // Displayed form of an original full text in the current language.
  // Records untranslated cores in missingSet while a non-English language is on.
  function displayFor(full) {
    const parts = splitSpaces(full);
    if (!parts.core) return full;
    if (lang === 'en') return full;
    const hit = lookup(parts.core, 0);
    if (hit == null) {
      missingSet.add(parts.core);
      return full;
    }
    return parts.lead + hit + parts.trail;
  }

  function hasClass(el, name) {
    return !!(el && el.classList && typeof el.classList.contains === 'function' && el.classList.contains(name));
  }

  function isSkipped(node) {
    let el = node && node.nodeType === 3 ? node.parentNode : node;
    // Choices of a monospace select are fixed words, not paths.
    const fixedWord = !!el && el.tagName === 'OPTION';
    while (el) {
      if (el.nodeType === 1) {
        if (typeof el.hasAttribute === 'function' && el.hasAttribute('data-no-i18n')) return true;
        if (el.tagName && SKIP_TAGS[el.tagName]) return true;
        for (let i = 0; i < SKIP_CLASSES.length; i++) if (!fixedWord && hasClass(el, SKIP_CLASSES[i])) return true;
      }
      el = el.parentNode;
    }
    return false;
  }

  // Attributes skip less than text: .gb-mono only protects text content,
  // so attributes of mono inputs (e.g. placeholder) still translate.
  // data-no-i18n, .gb-console-body and pre/script/style skip attributes too.
  function isAttrSkipped(el) {
    let node = el;
    while (node) {
      if (node.nodeType === 1) {
        if (typeof node.hasAttribute === 'function' && node.hasAttribute('data-no-i18n')) return true;
        if (node.tagName && (node.tagName === 'PRE' || node.tagName === 'SCRIPT' || node.tagName === 'STYLE')) return true;
        if (hasClass(node, 'gb-console-body')) return true;
      }
      node = node.parentNode;
    }
    return false;
  }

  function writeText(node, value) {
    if (node.textContent !== value) {
      node.textContent = value;
      writes++;
    }
  }

  function translateTextNode(node) {
    if (!node || node.nodeType !== 3 || isSkipped(node)) return;
    const current = node.textContent == null ? '' : String(node.textContent);
    let entry = textOriginals.get(node);
    // A value other than what we last displayed is a new original, not ours.
    if (!entry || current !== entry.displayed) entry = { orig: current, displayed: current };
    const displayed = displayFor(entry.orig);
    entry.displayed = displayed;
    textOriginals.set(node, entry);
    const orig = entry.orig;
    writeText(node, displayed);
    const parent = node.parentNode;
    if (parent && parent.nodeType === 1 && parent.childNodes && parent.childNodes.length === 1) {
      elementText.set(parent, { orig: orig, displayed: displayed });
    }
  }

  function translateAttrs(el) {
    if (!el || el.nodeType !== 1 || isAttrSkipped(el)) return;
    if (typeof el.getAttribute !== 'function') return;
    let stored = attrOriginals.get(el);
    // shortcut: the forms find their fields by the English aria-label, so it is not translated on fields; switch them to data-role first.
    const isField = /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName || '');
    ATTRS.forEach(function (attr) {
      if (isField && attr === 'aria-label') return;
      const current = el.getAttribute(attr);
      if (current == null) return;
      if (!stored) { stored = {}; attrOriginals.set(el, stored); }
      // A value other than what we last displayed is a new original.
      let entry = stored[attr];
      if (!entry || String(current) !== entry.displayed) entry = { orig: String(current), displayed: String(current) };
      const displayed = displayFor(entry.orig);
      entry.displayed = displayed;
      stored[attr] = entry;
      if (current !== displayed && typeof el.setAttribute === 'function') {
        el.setAttribute(attr, displayed);
        writes++;
      }
    });
  }

  function visit(node) {
    if (!node) return;
    if (node.nodeType === 3) { translateTextNode(node); return; }
    if (node.nodeType !== 1) return;
    translateAttrs(node);
    if (isSkipped(node)) return;
    const kids = node.childNodes ? Array.prototype.slice.call(node.childNodes) : [];
    kids.forEach(visit);
  }

  function applyTo(base) {
    const target = base || rootEl;
    if (!target) return;
    applying = true;
    if (observer && typeof observer.disconnect === 'function') observer.disconnect();
    try {
      visit(target);
    } finally {
      applying = false;
      observe();
    }
  }

  function observe() {
    if (!observer || !rootEl || typeof observer.observe !== 'function') return;
    observer.observe(rootEl, {
      childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ATTRS
    });
  }

  function onMutations(mutations) {
    observerCalls++;
    if (applying) return;
    applying = true;
    if (observer && typeof observer.disconnect === 'function') observer.disconnect();
    try {
      (mutations || []).forEach(function (m) {
        if (!m) return;
        if (m.type === 'attributes') { translateAttrs(m.target); return; }
        if (m.type === 'characterData') { translateTextNode(m.target); return; }
        if (m.addedNodes) Array.prototype.forEach.call(m.addedNodes, visit);
        if (m.target && m.target.nodeType === 3) translateTextNode(m.target);
      });
    } finally {
      applying = false;
      observe();
    }
  }

  function setHtmlLang() {
    try {
      if (document.documentElement && typeof document.documentElement.setAttribute === 'function') {
        document.documentElement.setAttribute('lang', lang);
      }
    } catch (e) { /* no document */ }
  }

  function persist() {
    try {
      if (typeof window !== 'undefined' && window.orca && window.orca.storage &&
          typeof window.orca.storage.set === 'function') {
        const r = window.orca.storage.set('language', lang);
        if (r && typeof r.catch === 'function') r.catch(function () {});
      }
    } catch (e) { /* storage unavailable */ }
  }

  function applyLanguage(next, save) {
    lang = next === 'tr' ? 'tr' : 'en';
    missingSet = new Set();
    setHtmlLang();
    applyTo(rootEl);
    if (window.GB && GB.console && typeof GB.console.rebuild === 'function') GB.console.rebuild(); // its empty line is translated when drawn
    if (save) persist();
  }

  function defaultLanguage() {
    try {
      const nav = typeof navigator !== 'undefined' ? navigator.language : '';
      return nav && String(nav).toLowerCase().indexOf('tr') === 0 ? 'tr' : 'en';
    } catch (e) { return 'en'; }
  }

  // GB.setText hook: true when the i18n tracker handled this node.
  // A tracked node keeps its translated display for the same original
  // instead of being rewritten on every update; a new original is
  // written translated at once.
  function handleSetText(node, value) {
    if (!node || node.nodeType !== 1 || isSkipped(node)) return false;
    const tracked = elementText.get(node);
    if (!tracked) return false;
    const kids = node.childNodes ? node.childNodes.length : 0;
    if (kids > 1) return false;
    if (tracked.orig === value && node.textContent === tracked.displayed) return true;
    const displayed = displayFor(value);
    if (node.textContent !== displayed) { node.textContent = displayed; writes++; }
    if (node.childNodes && node.childNodes.length === 1 && node.childNodes[0].nodeType === 3) {
      textOriginals.set(node.childNodes[0], { orig: value, displayed: displayed });
    }
    elementText.set(node, { orig: value, displayed: displayed });
    return true;
  }

  function init(root) {
    rootEl = root || (typeof document !== 'undefined' && document.getElementById
      ? document.getElementById('gb-root') : null);
    if (!rootEl && typeof document !== 'undefined') rootEl = document.body || null;
    lang = defaultLanguage();
    missingSet = new Set();
    setHtmlLang();
    if (!observer && typeof MutationObserver === 'function') {
      try { observer = new MutationObserver(onMutations); } catch (e) { observer = null; }
    }
    applyTo(rootEl);
    if (window.GB && GB.console && typeof GB.console.rebuild === 'function') GB.console.rebuild(); // its empty line is translated when drawn
    // A stored choice wins over the navigator default.
    try {
      if (typeof window !== 'undefined' && window.orca && window.orca.storage &&
          typeof window.orca.storage.get === 'function') {
        const r = window.orca.storage.get('language');
        if (r && typeof r.then === 'function') {
          r.then(function (stored) {
            if ((stored === 'tr' || stored === 'en') && stored !== lang) applyLanguage(stored, false);
          }, function () {});
        }
      }
    } catch (e) { /* storage unavailable */ }
    return api;
  }

  const api = {
    init: init,
    language: function () { return lang; },
    setLanguage: function (next) { applyLanguage(next, true); },
    apply: function (base) { applyTo(base); },
    translate: function (text) {
      if (text == null) return text;
      return displayFor(String(text));
    },
    lookup: function (trimmed) { return lookup(String(trimmed || ''), 0); },
    missing: function () { return lang === 'en' ? [] : Array.from(missingSet).sort(); },
    handleSetText: handleSetText,
    stats: function () { return { writes: writes, observerCalls: observerCalls }; },
    _internals: { textOriginals: textOriginals, attrOriginals: attrOriginals, elementText: elementText }
  };

  if (typeof window !== 'undefined') window.GB = window.GB || {};
  if (typeof window !== 'undefined') window.GB.i18n = api;
})();
