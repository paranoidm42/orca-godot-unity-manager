(function () {
  'use strict';

  var openPath = '';
  var mode = null; // null | 'menu' | 'rename' | 'retarget' | 'trash'
  var busy = false;
  var drafts = { rename: '', retarget: '', trash: '' };
  var current = null; // {path,label,mirrorName,remotePath,oneWay}
  var refresher = null;

  function isOneWay(m) {
    return !!(m && (m.oneWay === true || m.mode === 'one-way' || m.mode === 'oneWay'));
  }

  function configure(opts) { if (opts && typeof opts.refresh === 'function') refresher = opts.refresh; }
  function notify() { if (GB.homeView && GB.homeView.render) GB.homeView.render(GB.state); }
  function isOpen() { return !!openPath; }
  function editing() { return !!openPath && mode && mode !== 'menu'; }
  function hasFocusInput(container) {
    var ae = document.activeElement;
    return !!(ae && ae.tagName === 'INPUT' && container && container.contains(ae) && ae.closest && ae.closest('[data-project-menu]'));
  }

  function close() { openPath = ''; mode = null; current = null; drafts = { rename: '', retarget: '', trash: '' }; }

  function html(info) {
    if (!info || !info.path || openPath !== info.path || !mode) return '';
    var path = info.path;
    var mirror = info.mirror || null;
    var dis = busy ? ' disabled' : '';
    var h = '<div class="gb-project-menu gb-stack" data-project-menu data-path="' + GB.esc(path) + '" role="menu" aria-label="Project actions">';
    if (mode === 'menu') {
      h += '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm gb-project-menu-item" role="menuitem" data-action="project-menu-rename" data-path="' + GB.esc(path) + '"' + dis + '>Rename</button>';
      if (mirror && mirror.name) {
        if (isOneWay(mirror)) h += '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm gb-project-menu-item" role="menuitem" data-action="project-menu-retarget" data-path="' + GB.esc(path) + '"' + dis + '>Change server folder</button>';
        h += '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm gb-project-menu-item" role="menuitem" data-action="project-menu-sync" data-path="' + GB.esc(path) + '"' + dis + '>Sync now</button>';
      }
      h += '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm gb-project-menu-item" role="menuitem" data-action="project-menu-remove" data-path="' + GB.esc(path) + '"' + dis + '>Remove from list</button>';
      h += '<button type="button" class="gb-btn gb-btn-danger gb-btn-sm gb-project-menu-item" role="menuitem" data-action="project-menu-trash" data-path="' + GB.esc(path) + '"' + dis + '>Move files to Recycle Bin</button>';
    } else if (mode === 'rename') {
      h += '<label class="gb-field"><span class="gb-field-label">New name</span>' +
        '<input class="gb-input gb-grow" data-project-input="rename" aria-label="New name" value="' + GB.esc(drafts.rename) + '"' + dis + '></label>' +
        '<span class="gb-row"><button type="button" class="gb-btn gb-btn-sm gb-btn-primary" data-action="project-menu-rename-save" data-path="' + GB.esc(path) + '"' + dis + '>Save</button>' +
        '<button type="button" class="gb-btn gb-btn-sm gb-btn-ghost" data-action="project-menu-cancel" data-path="' + GB.esc(path) + '"' + dis + '>Cancel</button></span>';
    } else if (mode === 'retarget') {
      h += '<label class="gb-field"><span class="gb-field-label">New server folder</span>' +
        '<input class="gb-input gb-mono gb-grow" data-project-input="retarget" aria-label="New server folder" value="' + GB.esc(drafts.retarget) + '"' + dis + '></label>' +
        '<p class="gb-field-warn gb-project-menu-warn">Warning: local files missing on the new folder are deleted.</p>' +
        '<span class="gb-row"><button type="button" class="gb-btn gb-btn-sm gb-btn-warning" data-action="project-menu-retarget-save" data-path="' + GB.esc(path) + '"' + dis + '>Change folder</button>' +
        '<button type="button" class="gb-btn gb-btn-sm gb-btn-ghost" data-action="project-menu-cancel" data-path="' + GB.esc(path) + '"' + dis + '>Cancel</button></span>';
    } else if (mode === 'trash') {
      var fname = GB.folderName(path);
      var ok = drafts.trash === fname;
      h += '<p class="gb-small gb-muted">Type <span class="gb-mono">' + GB.esc(fname) + '</span> to move this folder to the Recycle Bin.' + (mirror ? ' Files on the server stay.' : '') + '</p>' +
        '<label class="gb-field"><span class="gb-field-label">Folder name</span>' +
        '<input class="gb-input gb-mono gb-grow" data-project-input="trash" aria-label="Folder name to confirm" value="' + GB.esc(drafts.trash) + '"' + dis + '></label>' +
        '<span class="gb-row"><button type="button" class="gb-btn gb-btn-sm gb-btn-danger" data-action="project-menu-trash-confirm" data-path="' + GB.esc(path) + '"' + (busy || !ok ? ' disabled' : '') + '>Move to Recycle Bin</button>' +
        '<button type="button" class="gb-btn gb-btn-sm gb-btn-ghost" data-action="project-menu-cancel" data-path="' + GB.esc(path) + '"' + dis + '>Cancel</button></span>';
    }
    h += '</div>';
    return h;
  }

  // The worker reports a refusal as ok:false, not as a thrown error.
  async function call(name, input, timeoutMs) {
    var res = await GB.rpc(name, input, timeoutMs);
    if (res && res.ok === false) throw new Error(res.message || 'Failed');
    return res;
  }

  async function refreshAll() {
    if (refresher) await refresher();
    else if (GB.actions && GB.actions.refreshProjects) await GB.actions.refreshProjects();
  }

  async function run(fn, successText) {
    if (busy) return;
    busy = true;
    notify();
    try {
      var msg = await fn();
      close();
      await refreshAll();
      if (successText || msg) GB.notice(msg || successText, true);
      else GB.notice(successText || 'Done', true);
    } catch (e) {
      GB.notice(GB.errorText(e), false);
    } finally {
      busy = false;
      notify();
    }
  }

  function draftFromDom(btn, kind) {
    var menu = btn.closest ? btn.closest('[data-project-menu]') : null;
    var input = menu ? menu.querySelector('[data-project-input="' + kind + '"]') : null;
    return input ? input.value : drafts[kind];
  }

  function onClick(e) {
    var t = e.target;
    if (!t || typeof t.closest !== 'function') return;
    var btn = t.closest('button[data-action]');
    // Close when clicking outside the open menu / its toggle.
    if (openPath && !t.closest('[data-project-menu]') && !(btn && btn.getAttribute('data-action') === 'project-menu-toggle')) {
      if (!busy) { close(); notify(); }
      return;
    }
    if (!btn) return;
    var action = btn.getAttribute('data-action');
    if (action === 'project-menu-toggle') {
      var path = btn.getAttribute('data-path') || '';
      if (openPath === path) { close(); }
      else {
        openPath = path;
        mode = 'menu';
        current = {
          path: path,
          label: btn.getAttribute('data-label') || '',
          mirrorName: btn.getAttribute('data-mirror-name') || '',
          remotePath: btn.getAttribute('data-remote-path') || '',
          oneWay: btn.getAttribute('data-oneway') === 'true'
        };
        drafts = { rename: current.label, retarget: current.remotePath, trash: '' };
      }
      notify();
      return;
    }
    if (!openPath || busy) return;
    var p = btn.getAttribute('data-path') || openPath;
    if (action === 'project-menu-cancel') { mode = 'menu'; drafts.trash = ''; notify(); }
    else if (action === 'project-menu-rename') { mode = 'rename'; drafts.rename = (current && current.path === p ? current.label : ''); notify(); focusInput('rename'); }
    else if (action === 'project-menu-retarget') { mode = 'retarget'; drafts.retarget = (current && current.path === p ? current.remotePath : ''); notify(); focusInput('retarget'); }
    else if (action === 'project-menu-trash') { mode = 'trash'; drafts.trash = ''; notify(); focusInput('trash'); }
    else if (action === 'project-menu-rename-save') {
      var name = draftFromDom(btn, 'rename').trim();
      if (!name) { GB.notice('Name is empty', false); return; }
      run(async function () {
        var res = await call('project.rename', { path: p, name: name }, 60000);
        return (res && res.message) || 'Renamed';
      });
    } else if (action === 'project-menu-retarget-save') {
      var remotePath = draftFromDom(btn, 'retarget').trim();
      if (!remotePath || !current || !current.mirrorName) { GB.notice('Server folder is empty', false); return; }
      var mirrorName = current.mirrorName;
      run(async function () {
        var res = await call('mirror.retarget', { name: mirrorName, remotePath: remotePath }, 120000);
        return (res && res.message) || 'Server folder changed';
      });
    } else if (action === 'project-menu-sync') {
      if (!current || !current.mirrorName) return;
      var syncName = current.mirrorName;
      run(async function () {
        var res = await call('mirror.sync', { name: syncName }, 120000);
        return (res && res.message) || 'Sync started';
      });
    } else if (action === 'project-menu-remove') {
      var removeMirror = current && current.path === p ? current.mirrorName : '';
      run(async function () {
        if (removeMirror) {
          await call('mirror.remove', { name: removeMirror }, 60000);
        }
        var res = await call('project.forget', { path: p }, 60000);
        return (res && res.message) || 'Removed from list';
      });
    } else if (action === 'project-menu-trash-confirm') {
      var confirm = draftFromDom(btn, 'trash');
      if (confirm !== GB.folderName(p)) { GB.notice('Type the folder name to confirm', false); return; }
      run(async function () {
        var res = await call('project.trash', { path: p, confirm: confirm }, 310000);
        return (res && res.message) || 'Moved to Recycle Bin';
      });
    }
  }

  function focusInput(kind) {
    requestAnimationFrame(function () {
      var input = document.querySelector('[data-project-menu] [data-project-input="' + kind + '"]');
      if (input) { input.focus(); if (input.select) input.select(); }
    });
  }

  function onInput(e) {
    var t = e.target;
    if (!t || !t.getAttribute) return;
    var kind = t.getAttribute('data-project-input');
    if (!kind || !drafts.hasOwnProperty(kind)) return;
    drafts[kind] = t.value;
    if (kind === 'trash') {
      var menu = t.closest ? t.closest('[data-project-menu]') : null;
      var btn = menu ? menu.querySelector('button[data-action="project-menu-trash-confirm"]') : null;
      if (btn) btn.disabled = busy || drafts.trash !== GB.folderName(openPath);
    }
  }

  function onKeydown(e) {
    var t = e.target;
    if (!t || !t.getAttribute || !t.getAttribute('data-project-input')) return;
    if (e.key === 'Escape') { e.preventDefault(); if (!busy) { mode = 'menu'; drafts.trash = ''; notify(); } }
    else if (e.key === 'Enter') {
      e.preventDefault();
      var kind = t.getAttribute('data-project-input');
      var sel = kind === 'rename' ? 'project-menu-rename-save' : kind === 'retarget' ? 'project-menu-retarget-save' : 'project-menu-trash-confirm';
      var btn = document.querySelector('button[data-action="' + sel + '"]');
      if (btn && !btn.disabled) btn.click();
    }
  }

  function init() {
    document.addEventListener('click', onClick);
    document.addEventListener('input', onInput);
    document.addEventListener('keydown', onKeydown);
  }

  GB.projectMenu = {
    html: html, configure: configure, notify: notify, isOpen: isOpen,
    editing: editing, hasFocusInput: hasFocusInput, close: close
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
