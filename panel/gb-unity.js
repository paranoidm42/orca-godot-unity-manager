(function () {
  'use strict';

  // Unity view: local-only state, loaded on open, stale replies ignored after project change.
  const S = {
    rootEl: null, gen: 0, loadedFor: '', loading: false,
    inspect: null, health: null, size: null, clean: null,
    error: null, cliMissing: false, busy: {}, cleanDone: false, cleanFreed: 0
  };

  function activeRoot(state) {
    return (state && state.resolution && state.resolution.activePath) || (state && state.projectPath) || '';
  }
  function gen() { return S.gen; }
  // Only a project change makes an answer stale. Leaving the tab must not: the button would stay locked for good.
  function isCurrent(g) { return g === S.gen; }
  
  const BUSY_LABELS = { size: 'Checking size\u2026', health: 'Checking\u2026', 'clean-preview': 'Previewing\u2026', 'clean-delete': 'Deleting\u2026' };
  function btn(action, cls, label, extraDis) {
    const busy = !!S.busy[action];
    const waits = action === 'clean-delete' && !!S.busy['clean-preview'];
    const txt = busy ? BUSY_LABELS[action] : label;
    return '<button type="button" class="gb-btn '+cls+'" data-action="'+action+'"'+((busy||waits||extraDis)?' disabled':'')+'>'+GB.esc(txt)+'</button>';
  }
  function dataOf(r) { return r && r.data != null ? r.data : null; }
  function itemsOf(d) {
    if (Array.isArray(d)) return d;
    if (d && typeof d === 'object') {
      const k = ['items', 'editors', 'modules', 'licenses', 'issues', 'folders', 'findings'];
      for (let i = 0; i < k.length; i++) if (Array.isArray(d[k[i]])) return d[k[i]];
    }
    return [];
  }
  function str(v) { return v == null ? '' : String(v); }
  function field(obj, names) {
    if (!obj || typeof obj !== 'object') return '';
    for (let i = 0; i < names.length; i++) if (obj[names[i]] != null && String(obj[names[i]]) !== '') return String(obj[names[i]]);
    return '';
  }
  function kv(key, val) {
    return '<div class="gb-kv"><span class="gb-kv-key">' + GB.esc(key) + '</span><span class="gb-kv-val">' + GB.esc(val == null ? '—' : val) + '</span></div>';
  }
  function callout(tone, title, body) {
    return '<div class="gb-callout gb-callout-' + tone + '"><div class="gb-callout-title">' + GB.esc(title) + '</div><div class="gb-callout-body">' + GB.esc(body) + '</div></div>';
  }
  function noteError(r) {
    if (r && r.code === 'CLI_MISSING') S.cliMissing = true;
    S.error = r && r.code === 'CLI_MISSING' ? '' : str(r && (r.message || r.code));
  }
  function cleanRows() {
    const c = S.clean; if (!c) return '';
    const d = dataOf(c);
    let rows = [];
    const src = (d && Array.isArray(d.folders)) ? d.folders : itemsOf(d);
    src.forEach(function (f) {
      if (typeof f === 'string') rows.push({ name: f, bytes: '' });
      else if (f && typeof f === 'object') rows.push({ name: field(f, ['folder','name','path']) || 'folder', bytes: f.bytes != null ? f.bytes : f.size });
    });
    if (!rows.length && Array.isArray(c.folders)) rows = c.folders.map(function (f) { return { name: f, bytes: '' }; });
    if (!rows.length) return '<p class="gb-muted gb-small">No folders to clean.</p>';
    let total = 0;
    rows.forEach(function (r) { total += Number(r.bytes) || 0; });
    if (d && d.total != null && !total) total = Number(d.total) || 0;
    let h = rows.map(function (r) { return kv(r.name, r.bytes === '' ? '\u2014' : GBLogic.formatBytes(r.bytes)); }).join('');
    if (total > 0) h += kv('Total', GBLogic.formatBytes(total));
    return h;
  }
  function healthHtml() {
    if (!S.health) return '<p class="gb-muted gb-small">Not checked yet.</p>';
    const d = dataOf(S.health);
    const issues = itemsOf(d && d.issues ? d : d);
    const list = (d && Array.isArray(d.issues)) ? d.issues : issues;
    if (S.health.ok && !list.length) return callout('success', 'Healthy', 'No issues found.');
    if (!list.length) return '<p class="gb-small">' + GB.esc(S.health.message || 'Check finished.') + '</p>';
    return list.map(function (i) {
      const txt = typeof i === 'string' ? i : (field(i, ['message', 'title', 'name', 'description', 'detail']) || JSON.stringify(i));
      return callout('warning', 'Finding', txt);
    }).join('');
  }
  function sizeHtml() {
    if (!S.size) return '';
    const d = dataOf(S.size) || S.size;
    let h = '';
    if (d.total != null) h += kv('Total size', GBLogic.formatBytes(d.total));
    else if (d.totalBytes != null) h += kv('Total size', GBLogic.formatBytes(d.totalBytes));
    const list = Array.isArray(d.breakdown) ? d.breakdown.slice(0, 6) : itemsOf(d).slice(0, 6);
    list.forEach(function (f) {
      if (f && typeof f === 'object') h += kv(field(f, ['folder','name','path']) || 'folder', GBLogic.formatBytes(f.bytes != null ? f.bytes : f.size));
    });
    return h;
  }
  function render() {
    const root = S.rootEl; if (!root) return;
    const ins = dataOf(S.inspect) || {};
    let err = '';
    if (S.cliMissing) err += callout('danger', 'Unity CLI missing', 'Install it with: winget install Unity.CLI');
    else if (S.error) err += callout('danger', 'Unity error', S.error);

    const projectH = '<div class="gb-stack">'
      + kv('Version', field(ins, ['version', 'unityVersion', 'editorVersion']))
      + kv('Render pipeline', field(ins, ['renderPipeline', 'render_pipeline', 'pipeline']))
      + kv('Build target', field(ins, ['buildTarget', 'build_target', 'target']))
      + sizeHtml()
      + healthHtml()
      + '<div class="gb-row gb-wrap">'+btn('size','gb-btn-ghost gb-btn-sm','Size')+btn('health','gb-btn-ghost gb-btn-sm','Check')+'</div></div>';

    const cleanH = '<div class="gb-stack">'
      + (S.clean ? cleanRows() : '<p class="gb-muted gb-small">Preview folders to remove.</p>')
      + (S.cleanDone ? callout('success','Cleaned','Deleted cleanable folders. Freed '+GBLogic.formatBytes(S.cleanFreed)+'.') : '')
      + '<div class="gb-row gb-wrap">'+btn('clean-preview','gb-btn-ghost gb-btn-sm','Preview')+btn('clean-delete','gb-btn-danger gb-btn-sm','Delete', S.cleanDone || !((dataOf(S.clean)||{}).folders||[]).length)+'</div></div>';

    const setSlot = function (el, h, key) { if (el && el[key] !== h) { el.innerHTML = h; el[key] = h; } };
    setSlot(S.errorEl, err, '_gbErrorHtml');
    setSlot(S.projectEl, projectH, '_gbProjectHtml');
    setSlot(S.cleanEl, cleanH, '_gbCleanHtml');
    const sel = root.querySelector('[data-role="editor-version"]');
    if (sel && S.selectedVersion && sel.value !== S.selectedVersion) sel.value = S.selectedVersion;
  }
  function loadAll(g, state) {
    S.loading = true; S.error = null; S.cliMissing = false;
    const root = activeRoot(state);
    GB.rpc('unity.inspect', root ? { root: root } : undefined).then(function (r) {
      if (!isCurrent(g, state)) return;
      S.inspect = r; if (r && r.code === 'CLI_MISSING') noteError(r);
      else if (r && !r.ok && r.code) noteError(r);
      render();
    }).catch(function (e) {
      if (!isCurrent(g, state)) return;
      S.error = GB.errorText(e); render();
    }).then(function () { if (isCurrent(g, state)) S.loading = false; });
  }
  function resetFor(rootPath) {
    S.gen++;
    S.loadedFor = rootPath; S.inspect = null; S.health = null; S.size = null; S.clean = null;
    S.busy = {}; S.cleanDone = false; S.cleanFreed = 0; S.error = null; S.cliMissing = false;
  }
  function run(action, state) {
    if (S.busy[action]) return;
    if (action === 'clean-delete' && S.busy['clean-preview']) return;
    S.error = null; S.cliMissing = false;
    if (action !== 'clean-delete') S.cleanDone = false;
    S.busy[action] = true; render();
    const finishBusy = function(){ if (isCurrent(g)) { delete S.busy[action]; render(); } };
    const g = gen(); const rootPath = activeRoot(state);
    const input = rootPath ? { root: rootPath } : undefined;
    function guard(p) {
      return p.then(function (r) { if (!isCurrent(g, state)) return null; return r; })
        .catch(function (e) { if (isCurrent(g, state)) { S.error = GB.errorText(e); render(); } return null; })
        .then(function(v){ finishBusy(); return v; });
    }
    if (action === 'size') {
      guard(GB.rpc('unity.size', input)).then(function (r) { if (!r) return; S.size = r; if (r.code === 'CLI_MISSING' || !r.ok) noteError(r); render(); });
    } else if (action === 'health') {
      guard(GB.rpc('unity.health', input)).then(function (r) { if (!r) return; S.health = r; if (r.code === 'CLI_MISSING') noteError(r); render(); });
    } else if (action === 'clean-preview') {
      guard(GB.rpc('unity.cleanPreview', input)).then(function (r) { if (!r) return; S.clean = r; if (r.code === 'CLI_MISSING' || !r.ok) noteError(r); render(); });
    } else if (action === 'clean-delete') {
      if (!S.clean) { delete S.busy[action]; render(); return; }
      const folders = ((dataOf(S.clean)||{}).folders || S.clean.folders || []).map(function(f){return typeof f==='string'?f:(f.folder||f.name);}).slice();
      const previewTotal = (()=>{ const d=dataOf(S.clean)||{}; if(d.total!=null) return Number(d.total)||0; let t=0; ((d.folders)||[]).forEach(function(f){ if(f&&typeof f==='object') t+=Number(f.bytes)||0; }); return t; })();
      const inp = rootPath ? { root: rootPath, folders: folders } : { folders: folders };
      guard(GB.rpc('unity.clean', inp)).then(function (r) { if (!r) return; if (r.code === 'CLI_MISSING' || !r.ok) { noteError(r); render(); return; } const d = dataOf(r)||{}; S.cleanFreed = Number(d.freed!=null?d.freed:(d.total!=null?d.total:previewTotal))||0; S.cleanDone = true; S.clean = r; render(); });
    }
  }

  GB.registerView('unity', {
    mount: function (container) {
      if (!container) return;
      // One wrapper (children[0]) holds run slot + tools card; tool <details> are built once
      // and their body slots are redrawn, so open tools stay open across redraws.
      const wrap = document.createElement('div'); wrap.className = 'gb-view';
      const runSlot = document.createElement('div');
      const errorSlot = document.createElement('div');
      const toolsEl = document.createElement('div');
      const row = function (name, hint, icon, role, section) {
        return GB.playKit.toolRow({ name: name, hint: hint, icon: icon, body: '<div data-role="' + role + '"></div>', extra: GB.helpButton(section) });
      };
      toolsEl.innerHTML = GB.playKit.toolsCard(
        row('Tests', 'Check code', 'check', 'unity-tests-slot', 'unity-tests')
        + row('Packages', 'Import, export', 'box', 'unity-packages-slot', 'unity-packages')
        + row('Clean up', 'Free disk space', 'eraser', 'unity-clean-slot', 'unity-cleanup')
        + row('Project check', 'Health and size', 'download', 'unity-project-slot', 'unity-project-check'));
      wrap.append(runSlot, errorSlot, toolsEl);
      S.errorEl = errorSlot;
      container.append(wrap);
      const slot = function (role) { return wrap.querySelector('[data-role="' + role + '"]'); };
      S.editorSlot = null; // Editor lives in the run card; its status/start/stop/pipeline are in Tests.
      S.testsSlot = slot('unity-tests-slot');
      S.packagesSlot = slot('unity-packages-slot');
      S.cleanEl = slot('unity-clean-slot');
      S.projectEl = slot('unity-project-slot');
      S.editorCard = GB.unityEditorCard.mount(wrap, { run: runSlot, editor: S.editorSlot, tests: S.testsSlot });
      S.packagesCard = GB.unityPackagesCard ? GB.unityPackagesCard.mount(S.packagesSlot) : null;
      S.rootEl = wrap;
      wrap.addEventListener('click', function (event) {
        const t = event.target && event.target.closest ? event.target.closest('[data-action]') : null;
        if (!t || !wrap.contains(t)) return;
        const a = t.getAttribute('data-action');
        if (['size', 'health', 'clean-preview', 'clean-delete'].indexOf(a) >= 0) run(a, GB.state);
      });
      render();
    },
    update: function (state) {
      state = state || GB.state;
      const rootPath = activeRoot(state);
      if (state.view !== 'unity') {
        if (S.editorCard) S.editorCard.update(state);
        if (S.packagesCard) S.packagesCard.update(state);
        if (S.loadedFor && S.loadedFor !== rootPath) { /* project changed while away: reset on next open */ }
        return;
      }
      if (S.editorCard) S.editorCard.update(state);
      if (S.packagesCard) S.packagesCard.update(state);
      if (S.loadedFor !== rootPath) { resetFor(rootPath); render(); loadAll(gen(), state); }
      else if (!S.rootEl) { /* mount may precede first update */ }
    }
  });
})();
