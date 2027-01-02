(function () {
  'use strict';
  var mirrors = [];
  var message = '';
  var busy = false;
  var refreshing = false;
  var refreshTimer = null;
  var menuOpen = false;
  var excludeOpen = false;
  var excludeText = null; // null = not editing
  var confirmingRemove = false;
  var confirmingReset = false;

  // Mutagen reports a damaged sync archive after a crash or a corrupt disk write.
  function isDamaged(m) {
    return typeof m.error === 'string' && m.error.toLowerCase().indexOf('unable to load archive') >= 0;
  }

  function badgeText(m) {
    if (isDamaged(m)) return 'History damaged';
    if (m.paused) return 'Paused';
    if (m.conflicts > 0) return m.conflicts + (m.conflicts === 1 ? ' conflict' : ' conflicts');
    if (!m.connected) return 'Connecting';
    if (m.status === 'watching') return 'In sync';
    if (typeof m.status === 'string' && m.status.indexOf('halted') === 0) return 'Halted';
    return 'Syncing';
  }

  function activeMirror(activePath) {
    if (!activePath) return null;
    var n = GB.pathKey(activePath);
    for (var i = 0; i < mirrors.length; i++) {
      if (mirrors[i] && mirrors[i].localPath && GB.pathKey(mirrors[i].localPath) === n) return mirrors[i];
    }
    return null;
  }

  // HTML for the active mirror only; embedded by gb-target.js in its header row.
  function html(activePath) {
    var m = activeMirror(activePath);
    if (!m) { menuOpen = false; excludeOpen = false; confirmingRemove = false; confirmingReset = false; return ''; }
    var name = m.name || '';
    var dis = busy ? ' disabled' : '';
    var badgeClass = 'gb-badge-neutral';
    if (isDamaged(m)) badgeClass = 'gb-badge-warn';
    else if (m.status === 'watching' && !m.paused && !(m.conflicts > 0)) badgeClass = 'gb-badge-ok';
    else if ((m.conflicts > 0) || (typeof m.status === 'string' && m.status.indexOf('halted') === 0)) badgeClass = 'gb-badge-warn';
    var h = '';
    h += '<span class="gb-badge ' + badgeClass + '" title="' + GB.esc((m.target || '') + ':' + (m.remotePath || '')) + '">' + GB.esc(badgeText(m)) + '</span>';
    h += '<button class="gb-btn gb-btn-sm gb-btn-icon gb-btn-ghost" data-action="mirror-menu-toggle" aria-label="Mirror options" title="Mirror options" aria-expanded="' + (menuOpen ? 'true' : 'false') + '"' + dis + '>…</button>';
    return h;
  }

  // Menu content shown on its own row under the header; embedded by gb-target.js.
  function detailsHtml(activePath) {
    var m = activeMirror(activePath);
    if (!m || !menuOpen) return '';
    var name = m.name || '';
    var dis = busy ? ' disabled' : '';
    var h = '<div class="gb-row gb-wrap">';
      if (m.paused) {
        h += '<button class="gb-btn gb-btn-sm gb-btn-ghost" data-action="mirror-resume" data-name="' + GB.esc(name) + '"' + dis + '>' + GB.icon('play') + ' Resume</button>';
      } else {
        h += '<button class="gb-btn gb-btn-sm gb-btn-ghost" data-action="mirror-pause" data-name="' + GB.esc(name) + '"' + dis + '>' + GB.icon('stop') + ' Pause</button>';
      }
      h += '<button class="gb-btn gb-btn-sm gb-btn-ghost" data-action="mirror-excludes" data-name="' + GB.esc(name) + '"' + dis + '>⊘ Excludes</button>';
      if (confirmingReset) {
        h += '<button class="gb-btn gb-btn-sm gb-btn-danger" data-action="mirror-reset" data-name="' + GB.esc(name) + '" title="Confirm reset history"' + dis + '>Confirm reset</button>';
      } else {
        h += '<button class="gb-btn gb-btn-sm gb-btn-ghost" data-action="mirror-reset-ask" data-name="' + GB.esc(name) + '" title="Resync from scratch"' + dis + '>Reset history</button>';
      }
      if (confirmingReset) {
        var resetWarning = m.oneWay
          ? 'Files changed on this PC are replaced by the server copy.'
          : 'Files that differ on both sides become conflicts.';
        h += '<span class="gb-small gb-muted" style="flex-basis:100%">' + GB.esc(resetWarning) + '</span>';
      }
      if (confirmingRemove) {
        h += '<button class="gb-btn gb-btn-sm gb-btn-danger" data-action="mirror-remove" data-name="' + GB.esc(name) + '" title="Confirm remove (local files are kept)"' + dis + '>Confirm remove</button>';
      } else {
        h += '<button class="gb-btn gb-btn-sm gb-btn-danger" data-action="mirror-remove-ask" data-name="' + GB.esc(name) + '" title="Local files are kept"' + dis + '>' + GB.icon('trash') + ' Remove</button>';
      }
      if (excludeOpen) {
        var etxt = excludeText != null ? excludeText : ((m.excludes || []).join(', '));
        h += '<span class="gb-row" style="flex-basis:100%">';
        h += '<input class="gb-input gb-mono gb-grow" aria-label="Exclude patterns" data-name="' + GB.esc(name) + '" value="' + GB.esc(etxt) + '"' + dis + '>';
        h += '<button class="gb-btn gb-btn-sm gb-btn-primary" data-action="mirror-excludes-save" data-name="' + GB.esc(name) + '"' + dis + '>Save</button>';
        h += '</span>';
        h += '<span class="gb-small gb-muted" style="flex-basis:100%">Comma separated. Files already copied here are not deleted.</span>';
      } else if (m.excludes && m.excludes.length) {
        h += '<span class="gb-small gb-muted gb-trunc" style="flex-basis:100%" title="' + GB.esc(m.excludes.join(', ')) + '">Excluded: ' + GB.esc(m.excludes.join(', ')) + '</span>';
      }
      if (m.error) h += '<span class="gb-hint" style="flex-basis:100%">' + GB.esc(m.error) + '</span>';
      if (m.conflicts > 0 && m.conflictPaths && m.conflictPaths.length) {
        h += '<span class="gb-hint" style="flex-basis:100%">Changed on both sides: delete the copy you do not want, then the other one is synced.</span>';
        for (var c = 0; c < m.conflictPaths.length; c++) {
          h += '<span class="gb-small gb-mono" style="flex-basis:100%">' + GB.esc(m.conflictPaths[c]) + '</span>';
        }
      }
      if (message) h += '<span class="gb-hint" style="flex-basis:100%">' + GB.esc(message) + '</span>';
    h += '</div>';
    return h;
  }

  function hasFocusedInput() {
    var ae = document.activeElement;
    return !!(ae && ae.tagName === 'INPUT' && document.body && document.body.contains(ae));
  }

  function notify() {
    if (hasFocusedInput()) return;
    if (GB.targetCard && GB.targetCard.setMirrors) GB.targetCard.setMirrors(mirrors);
  }

  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    try {
      var res = await GB.rpc('mirror.list', undefined, 60000);
      mirrors = (res && res.mirrors) || [];
      notify();
    } catch (_) {
    } finally {
      refreshing = false;
    }
  }

  function setMirrors(list) {
    mirrors = Array.isArray(list) ? list.slice() : [];
  }

  async function run(fn) {
    if (busy) return;
    busy = true;
    notify();
    try {
      var msg = await fn();
      message = msg || '';
    } catch (e) {
      message = GB.errorText(e);
    } finally {
      busy = false;
      notify();
    }
  }

  function startTimer() {
    if (refreshTimer) return;
    refreshTimer = setInterval(async function () {
      if (!mirrors.length || busy || refreshing) return;
      if (GB.state && GB.state.view !== 'godot') return;
      var ae = document.activeElement;
      if (excludeOpen && ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA')) return;
      try { await refresh(); } catch (_) {}
    }, 5000);
  }

  function onClick(e) {
    var btn = e.target && e.target.closest ? e.target.closest('button[data-action^="mirror-"]') : null;
    if (!btn) return;
    var action = btn.getAttribute('data-action');
    var name = btn.getAttribute('data-name') || '';
    if (action === 'mirror-menu-toggle') {
      menuOpen = !menuOpen;
      if (!menuOpen) { excludeOpen = false; confirmingRemove = false; confirmingReset = false; }
      notify();
      return;
    }
    if (busy) return;
    if (action === 'mirror-pause') {
      run(async function () {
        var res = await GB.rpc('mirror.pause', { name: name }, 60000);
        await refresh();
        return (res && res.message) || 'Paused';
      });
    } else if (action === 'mirror-resume') {
      run(async function () {
        var res = await GB.rpc('mirror.resume', { name: name }, 60000);
        await refresh();
        return (res && res.message) || 'Resumed';
      });
    } else if (action === 'mirror-excludes') {
      excludeOpen = !excludeOpen;
      if (excludeOpen) {
        var m = null;
        for (var i = 0; i < mirrors.length; i++) { if (mirrors[i] && mirrors[i].name === name) { m = mirrors[i]; break; } }
        excludeText = ((m && m.excludes) || []).join(', ');
      } else {
        excludeText = null;
      }
      notify();
    } else if (action === 'mirror-excludes-save') {
      var val = excludeText != null ? excludeText : '';
      run(async function () {
        var res = await GB.rpc('mirror.exclude', { name: name, exclude: val }, 120000);
        if (res && res.ok) { excludeOpen = false; excludeText = null; }
        await refresh();
        return (res && res.message) || 'Saved';
      });
    } else if (action === 'mirror-reset-ask') {
      confirmingReset = true;
      notify();
    } else if (action === 'mirror-reset') {
      run(async function () {
        var res = await GB.rpc('mirror.reset', { name: name }, 150000);
        confirmingReset = false;
        await refresh();
        return (res && res.message) || 'Sync history reset.';
      });
    } else if (action === 'mirror-remove-ask') {
      confirmingRemove = true;
      notify();
    } else if (action === 'mirror-remove') {
      run(async function () {
        var res = await GB.rpc('mirror.remove', { name: name }, 60000);
        confirmingRemove = false;
        menuOpen = false;
        await refresh();
        return (res && res.message) || 'Removed';
      });
    }
  }

  function onInput(e) {
    var t = e.target;
    if (!t || !t.getAttribute) return;
    if (t.getAttribute('aria-label') === 'Exclude patterns') excludeText = t.value;
  }

  function onKeydown(e) {
    if (e.key !== 'Enter') return;
    var t = e.target;
    if (!t || !t.getAttribute) return;
    if (t.getAttribute('aria-label') === 'Exclude patterns') {
      e.preventDefault();
      var btn = document.querySelector('button[data-action="mirror-excludes-save"]');
      if (btn) btn.click();
    }
  }

  function init() {
    document.addEventListener('click', onClick);
    document.addEventListener('input', onInput);
    document.addEventListener('keydown', onKeydown);
    startTimer();
    refresh();
  }

  GB.mirrorMenu = { html: html, detailsHtml: detailsHtml, update: notify, refresh: refresh, setMirrors: setMirrors, activeMirror: activeMirror, badgeText: badgeText, init: init };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
