(function () {
  'use strict';
  var containerEl = null;
  var installed = true, installHint = '', defaultRoot = '', hosts = [], names = {}, showAdd = false;
  function displayName(target) { var n = names[target]; if (n && n.indexOf('gb-') !== 0) return n; if (target && target.indexOf('gb-') !== 0) return target; return n || target || ''; }
  var message = '', loaded = false, busy = false;
  var sshHost = '', sshPort = '', sshKey = '', folderValue = '', localValue = '', modeValue = 'one-way';
  var addExpanded = true, addExcludeValue = '', expanded = true;
  var conn = null, connecting = false;
  var pickedParent = '', copying = false;
  function lastSegment(p) { var t = String(p || '').replace(/[\\/]+$/, ''); var parts = t.split(/[\\/]/); return parts.length ? parts[parts.length - 1] : ''; }
  function deriveLocal(parent, folder) {
    var seg = lastSegment(folder);
    var base = String(parent || '').replace(/[\\/]+$/, '');
    if (!seg || !base) return String(parent || '');
    if (lastSegment(base).toLowerCase() === seg.toLowerCase()) return String(parent || '');
    var sep = parent.indexOf('\\') >= 0 ? '\\' : '/';
    return base + sep + seg;
  }
  function recomputeLocal() {
    if (!pickedParent) return;
    localValue = deriveLocal(pickedParent, folderValue.trim());
  }
  var browser = { open: false, loading: false, path: '', parent: '', isProject: false, entries: [], error: '' };
  function render() {
    if (!containerEl) return;
    var count = 0; var h = '';
    if (!loaded) { GB.setHtml(containerEl, '<div class="gb-hint">Loading\u2026</div>'); return; }
    if (!installed) {
      h += '<div class="gb-hint">' + GB.esc(installHint || 'Not installed.') + '</div>';
      h += '<div class="gb-row gb-wrap"><button class="gb-btn gb-btn-sm gb-btn-ghost" data-action="refresh"' + (busy ? ' disabled' : '') + '>' + GB.icon('refresh') + ' Refresh</button></div>';
      if (busy || message) h += '<div class="gb-hint">' + (busy ? 'Working\u2026' : GB.esc(message)) + '</div>';
      GB.setHtml(containerEl, h); return;
    }
// Saved servers + add form
var localPlaceholder = (defaultRoot || '') + '/<folder name>';
h += '<div class="gb-stack">';
for (var shi = 0; shi < hosts.length; shi++) {
  var shost = hosts[shi];
  h += '<div class="gb-row gb-wrap"><div class="gb-grow"><strong>' + GB.esc(displayName(shost)) + '</strong></div>';
  h += '<button class="gb-btn gb-btn-sm gb-btn-primary" data-action="open-saved" data-target="' + GB.esc(shost) + '"' + (busy || connecting ? ' disabled' : '') + '>Open</button>';
  h += '<button class="gb-btn gb-btn-sm gb-btn-danger" data-action="remove-saved" data-target="' + GB.esc(shost) + '"' + (busy ? ' disabled' : '') + '>' + GB.icon('trash') + ' Remove</button></div>';
}
h += '<div class="gb-row"><button class="gb-btn gb-btn-sm gb-btn-ghost" data-action="toggle-add"' + (busy ? ' disabled' : '') + '>' + GB.icon('link') + ' Add server</button></div>';
if (showAdd) h += '<div data-role="server-form"></div>';
if (conn) {
  if (conn.ok) h += '<div class="gb-small"><span class="gb-badge gb-badge-ok">Connected</span> ' + GB.esc(conn.message || '') + '</div>';
  else h += '<div class="gb-hint">' + GB.esc(conn.message || 'Connection failed') + '</div>';
}
if (conn && conn.ok) {
  h += '<div class="gb-row">';
  h += '<input class="gb-input gb-mono gb-grow" aria-label="Server folder" placeholder="~/projects/my-game" value="' + GB.esc(folderValue) + '"' + (busy ? ' disabled' : '') + '>';
  h += '<button class="gb-btn gb-btn-sm gb-btn-icon gb-btn-ghost" data-action="browse-toggle" title="Browse server folders" aria-label="Browse server folders"' + (busy ? ' disabled' : '') + '>' + GB.icon('folder') + '</button>';
  h += '</div>';
  if (browser.open) {
    h += '<div class="gb-row">';
    h += '<span class="gb-small gb-mono gb-trunc gb-grow" title="' + GB.esc(browser.path) + '">' + GB.esc(browser.path) + '</span>';
    if (browser.isProject) h += '<button class="gb-btn gb-btn-sm gb-btn-primary" data-action="browse-use" data-path="' + GB.esc(browser.path) + '">Use this folder</button>';
    h += '</div>';
    h += '<div class="gb-filelist">';
    if (browser.loading) h += '<div class="gb-hint">Loading\u2026</div>';
    else if (browser.error) h += '<div class="gb-hint">' + GB.esc(browser.error) + '</div>';
    else {
      if (browser.parent) {
        h += '<div class="gb-filerow"><button class="gb-btn gb-btn-ghost gb-btn-sm" style="text-align:left;width:100%" data-action="browse-open" data-path="' + GB.esc(browser.parent) + '">..</button></div>';
      }
      if (!browser.entries.length) h += '<div class="gb-small gb-muted">No subfolders</div>';
      for (var bi = 0; bi < browser.entries.length; bi++) {
        var en = browser.entries[bi] || {};
        h += '<div class="gb-filerow">';
        h += '<button class="gb-btn gb-btn-ghost gb-btn-sm gb-grow" style="text-align:left" data-action="browse-open" data-path="' + GB.esc(en.path) + '">' + GB.esc(en.name) + '</button>';
        if (en.isProject) {
          h += '<span class="gb-badge gb-badge-info" style="justify-self:start">' + GB.esc((en.engine && GB.engineLabel(en.engine)) || 'Project') + '</span>';
          h += '<button class="gb-btn gb-btn-sm gb-btn-primary" data-action="browse-use" data-path="' + GB.esc(en.path) + '">Use</button>';
        }
        h += '</div>';
      }
    }
    h += '</div>';
  }
}
if (conn && conn.ok) {
h += '<div class="gb-row">';
h += '<input class="gb-input gb-mono gb-grow" aria-label="Local folder" placeholder="' + GB.esc(localPlaceholder) + '" value="' + GB.esc(localValue) + '"' + (busy ? ' disabled' : '') + '>';
h += '<button class="gb-btn gb-btn-sm gb-btn-icon gb-btn-ghost" data-action="pick-local" title="Choose a folder on this computer" aria-label="Choose a folder on this computer"' + (busy ? ' disabled' : '') + '>' + GB.icon('folder') + '</button>';
h += '</div>';
h += '<input class="gb-input gb-mono gb-grow" aria-label="Exclude" placeholder="Exclude (optional): *.psd, assets/raw/" value="' + GB.esc(addExcludeValue) + '"' + (busy ? ' disabled' : '') + '>';
h += '<select class="gb-select" aria-label="Sync mode"' + (busy ? ' disabled' : '') + '><option value="one-way">One-way (server \u2192 here, read-only)</option><option value="two-way"' + (modeValue === 'two-way' ? ' selected' : '') + '>Two-way</option></select>';
h += '<div class="gb-row">';
var addDis = (busy || !(conn && conn.ok) || !folderValue.trim()) ? ' disabled' : '';
h += '<button class="gb-btn gb-btn-sm gb-btn-primary" data-action="add"' + addDis + '>' + GB.icon('folder') + ' Mirror</button>';
h += '</div>';
}
if (hosts.length) {
  h += '<datalist id="gb-mirror-hosts">';
  for (var hi = 0; hi < hosts.length; hi++) h += '<option value="' + GB.esc(hosts[hi]) + '"></option>';
  h += '</datalist>';
}
h += '</div>';

    if (busy || message) h += '<div class="gb-hint">' + (busy ? (copying ? 'Copying files. The project opens when done.' : 'Working\u2026') : GB.esc(message)) + '</div>';
    GB.setHtml(containerEl, h);
    if (showAdd && GB.serverForm) {
      var sfe = containerEl.querySelector('[data-role="server-form"]');
      if (sfe) GB.serverForm.mount(sfe, {
        buttonLabel: 'Save',
        serverPlaceholder: 'user@server',
        onSaved: async function (target) {
          showAdd = false;
          await refreshHosts();
          sshHost = target;
          await connectSaved(target);
        }
      });
    }
  }
  async function loadBrowser(p) {
    browser.open = true; browser.loading = true; browser.path = p; browser.parent = ''; browser.isProject = false; browser.entries = []; browser.error = '';
    render();
    try {
      var res = await GB.rpc('server.browse', { target: conn && conn.target, os: conn && conn.os, path: p }, 60000);
      if (res && res.ok) { browser.path = res.path || p; browser.parent = res.parent || ''; browser.isProject = !!res.isProject; browser.entries = res.entries || []; browser.error = ''; }
      else browser.error = (res && res.message) || 'Could not list folder';
    } catch (e2) { browser.error = GB.errorText(e2); }
    browser.loading = false;
    render();
  }
  async function connectSaved(target) {
    if (connecting) return;
    connecting = true; render();
    try {
      var res = await GB.rpc('server.connect', { host: target }, 60000);
      conn = res || { ok: false, message: 'No response' }; if (conn && conn.message) conn.message = conn.message.replace(/\s*\u00b7 saved as gb-\S+/g, '');
    } catch (e2) { conn = { ok: false, message: GB.errorText(e2) }; }
    connecting = false;
    render();
    if (conn && conn.ok) await loadBrowser((conn.home || '') || '~');
  }
  async function refreshList() {
    try {
      var res = await GB.rpc('mirror.list', undefined, 60000);
      installed = !!(res && res.installed); installHint = (res && res.installHint) || ''; defaultRoot = (res && res.defaultRoot) || '';
      if (GB.mirrorMenu && GB.mirrorMenu.setMirrors) GB.mirrorMenu.setMirrors((res && res.mirrors) || []);
      if (GB.targetCard && GB.targetCard.setMirrors) GB.targetCard.setMirrors((res && res.mirrors) || []);
    } catch (_) {}
  }
  async function refreshHosts() {
    try {
      var res = await GB.rpc('hosts.list', {});
      hosts = (res && res.hosts) || [];
      names = (res && res.names) || {};
    } catch (_) {}
  }

  async function run(fn) {
    if (busy) return;
    busy = true;
    render();
    try {
      var msg = await fn();
      message = msg || '';
    } catch (e) {
      message = GB.errorText(e);
    } finally {
      busy = false;
      render();
    }
  }


  async function firstLoad() {
    if (loaded) { render(); return; }
    busy = true; render();
    try { await loadDraft(); await refreshHosts(); await refreshList(); } catch (e) { message = GB.errorText(e); } finally { busy = false; loaded = true; render(); }
  }
  var draftTimer = null;
  function saveDraft() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(function () {
      GB.rpc('mirror.draft', { draft: { server: sshHost, port: sshPort, key: sshKey, folder: folderValue, local: localValue, mode: modeValue, exclude: addExcludeValue, expanded: expanded } }).catch(function () {});
    }, 300);
  }
  async function loadDraft() {
    try {
      var res = await GB.rpc('mirror.draft', {});
      var d = res && res.draft;
      if (!d) return;
      sshHost = d.server || ''; sshPort = typeof d.port === 'string' ? d.port : ''; sshKey = typeof d.key === 'string' ? d.key : '';
      folderValue = d.folder || ''; localValue = d.local || ''; modeValue = d.mode === 'two-way' ? 'two-way' : 'one-way';
      addExcludeValue = typeof d.exclude === 'string' ? d.exclude : '';
      expanded = !!d.expanded;
    } catch (_) {}
  }


  function onClick(e) {
    var btn = e.target && e.target.closest ? e.target.closest('button[data-action]') : null;
    if (!btn || !containerEl || !containerEl.contains(btn)) return;
    var action = btn.getAttribute('data-action');
    if (busy) return;
    if (action === 'refresh') { run(async function () { await refreshList(); return message || 'Refreshed'; }); return; }
    if (action === 'server-add') return;
    if (action === 'toggle-add') { showAdd = !showAdd; render(); return; }
    if (action === 'open-saved') { connectSaved(btn.getAttribute('data-target') || ''); return; }
    if (action === 'remove-saved') {
      var rt = btn.getAttribute('data-target') || '';
      run(async function () {
        var res = await GB.rpc('hosts.remove', { target: rt });
        if (conn && conn.target === rt) { conn = null; browser.open = false; }
        await refreshHosts();
        return (res && res.message) || 'Removed';
      });
      return;
    }
    if (action === 'connect') {
      if (connecting) return;
      var ch = sshHost.trim();
      if (!ch) return;
      var cp = sshPort.trim();
      var ck = sshKey.trim();
      connecting = true;
      render();
      (async function () {
        try {
          var params = { host: ch };
          if (cp) params.port = parseInt(cp, 10) || cp;
          if (ck) params.key = ck;
          var res = await GB.rpc('server.connect', params, 60000);
          conn = res || { ok: false, message: 'No response' }; if (conn && conn.message) conn.message = conn.message.replace(/\s*\u00b7 saved as gb-\S+/g, '');
        } catch (e2) {
          conn = { ok: false, message: GB.errorText(e2) };
        } finally {
          connecting = false;
          render();
        }
      })();
      return;
    }
    if (action === 'browse-toggle') {
      if (browser.open) { browser.open = false; render(); return; }
      var cur = folderValue.trim();
      var start = (cur && (cur.charAt(0) === '~' || cur.charAt(0) === '/' || /^[A-Za-z]:/.test(cur))) ? cur : ((conn && conn.home) || '');
      browser.open = true;
      browser.loading = true;
      browser.path = start;
      browser.parent = '';
      browser.isProject = false;
      browser.entries = [];
      browser.error = '';
      render();
      var p = start;
      (async function () {
        try {
          var res = await GB.rpc('server.browse', { target: conn && conn.target, os: conn && conn.os, path: p }, 60000);
          if (res && res.ok) {
            browser.path = res.path || p; browser.parent = res.parent || ''; browser.isProject = !!res.isProject; browser.entries = res.entries || []; browser.error = '';
          } else {
            browser.error = (res && res.message) || 'Could not list folder';
          }
        } catch (e2) {
          browser.error = GB.errorText(e2);
        }
        browser.loading = false;
        render();
      })();
      return;
    }
    if (action === 'browse-open') {
      var bp = btn.getAttribute('data-path') || '';
      browser.path = bp; browser.loading = true; browser.error = ''; browser.entries = []; browser.isProject = false;
      render();
      (async function () {
        try {
          var res = await GB.rpc('server.browse', { target: conn && conn.target, os: conn && conn.os, path: bp }, 60000);
          if (res && res.ok) {
            browser.path = res.path || bp; browser.parent = res.parent || ''; browser.isProject = !!res.isProject; browser.entries = res.entries || []; browser.error = '';
          } else {
            browser.error = (res && res.message) || 'Could not list folder';
          }
        } catch (e2) {
          browser.error = GB.errorText(e2);
        }
        browser.loading = false;
        render();
      })();
      return;
    }
    if (action === 'browse-use') {
      var up = btn.getAttribute('data-path') || '';
      folderValue = up; recomputeLocal();
      browser.open = false;
      saveDraft();
      render();
      return;
    }
    if (action === 'pick-local') {
      (async function () {
        try {
          var res = await GB.rpc('game.pickFolder', undefined, 120000);
          if (res && res.ok && res.path) { pickedParent = res.path; recomputeLocal(); saveDraft(); render(); }
        } catch (e2) {
          message = GB.errorText(e2);
          render();
        }
      })();
      return;
    }
    if (action === 'add') {
      if (!(conn && conn.ok)) { message = 'Connect to the server first'; render(); return; }
      var folder = folderValue.trim();
      if (!folder) return;
      var local = localValue.trim();
      run(async function () {
        var data = { target: conn.target, remotePath: folder };
        if (local) data.localPath = local;
        var ex = addExcludeValue.trim();
        if (ex) data.exclude = ex;
        var res = await GB.rpc('mirror.add', Object.assign({ mode: modeValue }, data), 120000);
        var addedLocal = (res && (res.localPath || (res.mirror && res.mirror.localPath) || '')) || local;
        if (res && res.ok) { folderValue = ''; localValue = ''; pickedParent = ''; addExcludeValue = ''; browser.open = false; saveDraft(); }
        await refreshHosts();
        if (GB.mirrorMenu && GB.mirrorMenu.refresh) await GB.mirrorMenu.refresh();
        if (res && res.ok && addedLocal) {
          copying = true; render();
          var deadline = Date.now() + 15 * 60 * 1000, stopMsg = '';
          while (Date.now() < deadline) {
            await new Promise(function (r) { setTimeout(r, 2000); });
            var lst = await GB.rpc('mirror.list', undefined, 60000).catch(function () { return null; }); // one failed check must not end the wait
            var ent = null, ms = (lst && lst.mirrors) || [];
            for (var mi = 0; mi < ms.length; mi++) if (ms[mi] && ms[mi].localPath === addedLocal) { ent = ms[mi]; break; }
            if (ent && ent.ready === true && ent.status === 'watching') { stopMsg = 'Copied. The folder stays in sync.'; await GB.actions.selectProject(addedLocal); break; }
            if (ent && (ent.paused || ent.status === 'paused')) { stopMsg = 'Sync paused. The project was not opened.'; break; }
            if (ent && (ent.error || ent.status === 'error')) { stopMsg = ent.error || 'Mirror failed. The project was not opened.'; break; }
          }
          copying = false; render();
          if (stopMsg) return stopMsg;
          if (Date.now() >= deadline) return 'Copying timed out after 15 minutes. The project was not opened.';
        }
        return (res && res.message) || 'Mirrored';
      });
      return;
    }

  }
  function mount(el) {
    if (!el) return;
    containerEl = el;
    if (!el._gbRemoteBound) {
      el._gbRemoteBound = true;
      el.addEventListener('click', onClick);
      el.addEventListener('input', function (e) {
        var t = e.target; if (!t || !t.getAttribute) return;
        var label = t.getAttribute('aria-label');
        if (label === 'Mirror server') { sshHost = t.value; conn = null; browser.open = false; }
        else if (label === 'SSH port') { sshPort = t.value; conn = null; browser.open = false; }
        else if (label === 'SSH key') { sshKey = t.value; conn = null; browser.open = false; }
        else if (label === 'Server folder') { folderValue = t.value; recomputeLocal(); var li = el.querySelectorAll ? el.querySelectorAll('input') : []; for (var liI = 0; liI < (li ? li.length : 0); liI++) { if (li[liI].getAttribute && li[liI].getAttribute('aria-label') === 'Local folder') li[liI].value = localValue; } }
        else if (label === 'Exclude') addExcludeValue = t.value;
        else if (label === 'Local folder') { localValue = t.value; pickedParent = ''; }
        else if (label === 'Sync mode') modeValue = t.value;
        else return;
        saveDraft();
      });
      el.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter') return;
        var t = e.target; if (!t || !t.getAttribute) return;
        var label = t.getAttribute('aria-label');
        if (label === 'Mirror server' || label === 'SSH port' || label === 'SSH key') { e.preventDefault(); var b = el.querySelector('[data-action="connect"]'); if (b) b.click(); }
        else if (label === 'Server folder' || label === 'Local folder' || label === 'Exclude') { e.preventDefault(); var a = el.querySelector('[data-action="add"]'); if (a) a.click(); }
      });
    }
    render(); firstLoad();
  }
  GB.remoteForm = { mount: mount };
})();
