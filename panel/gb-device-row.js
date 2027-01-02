(function () {
  'use strict';
  var openKey = null;
  var wired = false;

  function esc(v) { return GB.esc(v == null ? '' : v); }
  function dataAttrs(data) {
    var h = '';
    if (!data) return h;
    Object.keys(data).forEach(function (k) {
      if (data[k] == null) return;
      h += ' data-' + k + '="' + esc(data[k]) + '"';
    });
    return h;
  }
  function closeAll(except) {
    openKey = null;
    try {
      var all = document.querySelectorAll('details.gb-more');
      for (var i = 0; i < all.length; i++) if (all[i] !== except) all[i].open = false;
    } catch (_) {}
  }
  function wire() {
    if (wired || typeof document === 'undefined' || !document.addEventListener) return;
    wired = true;
    document.addEventListener('toggle', function (e) {
      var t = e.target;
      if (!t || !t.classList || !t.classList.contains('gb-more')) return;
      if (t.open) { openKey = t.getAttribute ? t.getAttribute('data-key') : null; closeAll(t); openKey = t.getAttribute ? t.getAttribute('data-key') : null; }
      else if (openKey && t.getAttribute && t.getAttribute('data-key') === openKey) openKey = null;
    }, true);
    document.addEventListener('click', function (e) {
      var t = e.target;
      if (t && t.closest && t.closest('details.gb-more')) return;
      if (openKey) closeAll(null);
    }, true);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && openKey) closeAll(null);
    }, true);
  }

  function deviceMenu(o) {
    wire();
    o = o || {};
    var items = o.items || [];
    var details = o.details || [];
    if (!items.length && !details.length) return '';
    var open = openKey && o.key === openKey ? ' open' : '';
    var h = '<details class="gb-more" data-key="' + esc(o.key || '') + '"' + open + '>';
    h += '<summary class="gb-btn gb-btn-sm gb-btn-ghost gb-more-btn" aria-label="More actions" title="More">⋯</summary>';
    h += '<div class="gb-more-list">';
    items.forEach(function (it) {
      var cls = 'gb-btn gb-btn-sm ' + (it.danger ? 'gb-btn-danger' : 'gb-btn-ghost');
      h += '<button type="button" class="' + cls + '" data-action="' + esc(it.action) + '"' + dataAttrs(it.data) + (it.disabled ? ' disabled' : '') + '>' + esc(it.label) + '</button>';
    });
    details.forEach(function (d) {
      h += '<div class="gb-small gb-muted gb-mono" data-no-i18n>' + esc(d) + '</div>';
    });
    return h + '</div></details>';
  }

  function deviceRow(o) {
    o = o || {};
    var tone = o.tone || 'off';
    var cls = 'gb-device gb-phone-row' + (o.inUse ? ' is-in-use' : '');
    var h = '<div class="' + cls + '" data-key="' + esc(o.key || '') + '">';
    h += '<span class="gb-device-dot tone-' + esc(tone) + '" aria-hidden="true"></span>';
    h += '<div class="gb-device-main"><div class="gb-device-name" data-no-i18n title="' + esc(o.name || '') + '">' + esc(o.name || '') + '</div>';
    if (o.sub) h += '<div class="gb-device-sub gb-small gb-muted" title="' + esc(o.sub) + '">' + esc(o.sub) + '</div>';
    h += '</div>';
    if (o.badge) h += '<span class="gb-badge' + (o.inUse ? ' gb-badge-ok' : '') + '">' + esc(o.badge) + '</span>';
    if (o.primary) {
      var p = o.primary;
      var kind = p.kind || 'success';
      h += '<button type="button" class="gb-btn gb-btn-sm gb-btn-' + esc(kind) + ' gb-device-primary" data-action="' + esc(p.action) + '"' + dataAttrs(p.data) + (o.disabled ? ' disabled' : '') + '>' + esc(p.label) + '</button>';
    }
    h += deviceMenu({ key: o.key, label: o.label, items: o.menu || [], details: o.details || [] });
    return h + '</div>';
  }

  GB.deviceRow = deviceRow;
  GB.deviceMenu = deviceMenu;
})();
