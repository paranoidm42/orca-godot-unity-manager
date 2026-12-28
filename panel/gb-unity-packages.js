(function () {
  'use strict';
  // Packages card (SOLID: own state/lifecycle/Form, mounted outside the redrawn Unity body).
  // The form is built once; only the status area is re-rendered, so typing survives redraws.
  function createCard(el) {
    var S = {
      root: '', gen: 0, importFile: '', inspect: null, inspectFor: '', confirmImport: false,
      busy: '', job: null, message: '', error: '', timer: null, polling: false,
    };
    var refs = {};

    function rootOf(state) {
      if (GB.activeEngine && GB.activeEngine(state) !== 'unity') return '';
      return (state && state.resolution && state.resolution.activePath) || (state && state.projectPath) || '';
    }
    function dataOf(r) { return r && r.data != null ? r.data : r; }
    function str(v) { return v == null ? '' : String(v); }
    function kv(key, val) {
      return '<div class="gb-kv"><span class="gb-kv-key">' + GB.esc(key) + '</span><span class="gb-kv-val">' + GB.esc(val == null || val === '' ? '\u2014' : val) + '</span></div>';
    }
    function callout(tone, title, body) {
      return '<div class="gb-callout gb-callout-' + tone + '"><div class="gb-callout-title">' + GB.esc(title) + '</div><div class="gb-callout-body">' + GB.esc(body) + '</div></div>';
    }
    function fmtSize(n) {
      if (n == null || n === '') return '\u2014';
      return GBLogic && GBLogic.formatBytes ? GBLogic.formatBytes(n) : String(n);
    }

    function buildForm() {
      el.innerHTML =
        '<div class="gb-stack">'
        + '<div data-role="pkg-status"></div>'
        + '<label class="gb-field"><span class="gb-field-label">Import .unitypackage file</span>'
        + '<span class="gb-row gb-wrap"><input class="gb-input gb-mono" data-role="pkg-import-file" placeholder="C:\\path\\to\\package.unitypackage" />'
        + '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="pkg-choose">Choose\u2026</button></span></label>'
        + '<div class="gb-row gb-wrap">'
        + '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="pkg-inspect">Inspect</button>'
        + '<button type="button" class="gb-btn gb-btn-danger gb-btn-sm" data-action="pkg-import">Import</button>'
        + '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="pkg-import-cancel" hidden>Cancel</button>'
        + '</div>'
        + '<label class="gb-field"><span class="gb-field-label">Export asset paths (one per line)</span>'
        + '<textarea class="gb-input gb-mono" data-role="pkg-export-paths" rows="4" placeholder="Assets/Art"></textarea></label>'
        + '<label class="gb-field"><span class="gb-field-label">Output .unitypackage file</span>'
        + '<input class="gb-input gb-mono" data-role="pkg-export-output" placeholder="C:\\path\\to\\export.unitypackage" /></label>'
        + '<label class="gb-small"><input type="checkbox" data-role="pkg-export-deps" checked> Include dependencies</label>'
        + '<div class="gb-row gb-wrap"><button type="button" class="gb-btn gb-btn-primary gb-btn-sm" data-action="pkg-export">Export</button></div>'
        + '</div>';
      refs.status = el.querySelector('[data-role="pkg-status"]');
      refs.importFile = el.querySelector('[data-role="pkg-import-file"]');
      refs.exportPaths = el.querySelector('[data-role="pkg-export-paths"]');
      refs.exportOutput = el.querySelector('[data-role="pkg-export-output"]');
      refs.exportDeps = el.querySelector('[data-role="pkg-export-deps"]');
      refs.importBtn = el.querySelector('[data-action="pkg-import"]');
      refs.cancelBtn = el.querySelector('[data-action="pkg-import-cancel"]');
      if (refs.exportDeps) refs.exportDeps.checked = true;
    }

    function inspectHtml() {
      if (!S.inspect) return '';
      var d = dataOf(S.inspect);
      if (!d || typeof d !== 'object') return S.inspect.message ? '<p class="gb-small">' + GB.esc(S.inspect.message) + '</p>' : '';
      var entries = Array.isArray(d.entries) ? d.entries : [];
      var h = kv('Files', d.count != null ? d.count : entries.length)
        + kv('Size', fmtSize(d.totalSize))
        + kv('Signed', d.signed ? 'yes' : 'no');
      if (entries.length) {
        h += '<div class="gb-small gb-mono">' + entries.slice(0, 20).map(function (e) {
          return GB.esc(typeof e === 'string' ? e : str(e && e.path)) + '<br>';
        }).join('') + (entries.length > 20 ? GB.esc('\u2026 and ' + (entries.length - 20) + ' more') : '') + '</div>';
      }
      if (d.scripts > 0) {
        h += callout('warning', 'Package contains scripts', 'This package includes ' + d.scripts + ' script file(s) (.cs/.dll). Importing it can add code to the project.');
      }
      return h;
    }

    function statusHtml() {
      var h = '';
      if (S.error) h += callout('danger', 'Packages', S.error);
      h += inspectHtml();
      if (S.confirmImport) {
        h += callout('warning', 'Confirm import?', 'Importing a .unitypackage can overwrite project assets. Press \u201cConfirm import\u201d to continue.');
      }
      var job = S.job;
      if (job && (job.running || job.message)) {
        var tone = job.running ? 'neutral' : job.ok ? 'success' : 'danger';
        h += callout(tone, job.running ? 'Package operation running' : 'Package operation', job.message || '');
      } else if (S.message) {
        h += '<p class="gb-small">' + GB.esc(S.message) + '</p>';
      }
      return h;
    }

    function render() {
      if (!refs.status) return;
      var h = statusHtml();
      if (refs.status._gbHtml !== h) { refs.status.innerHTML = h; refs.status._gbHtml = h; }
      var running = !!(S.job && S.job.running);
      var busy = !!S.busy || running;
      if (refs.importBtn) {
        refs.importBtn.textContent = S.confirmImport ? 'Confirm import' : 'Import';
        refs.importBtn.disabled = busy || !S.importFile;
      }
      if (refs.cancelBtn) refs.cancelBtn.hidden = !S.confirmImport;
    }

    function stopPoll() { if (S.timer) { clearInterval(S.timer); S.timer = null; } S.polling = false; }
    function startPoll(g) {
      stopPoll(); S.polling = true;
      S.timer = setInterval(function () { pollJob(g); }, 3000);
    }
    function pollJob(g) {
      return GB.rpc('unity.package.job').then(function (r) {
        if (g !== S.gen) { stopPoll(); return; }
        var job = (r && r.job) || dataOf(r) || null;
        if (job) S.job = job;
        render();
        if (!job || !job.running) stopPoll();
      }).catch(function () { if (g === S.gen) stopPoll(); });
    }
    function afterOp(r, g) {
      if (g !== S.gen) return;
      S.busy = '';
      if (r && r.job) S.job = r.job;
      if (r && r.code === 'CLI_MISSING') S.error = 'Unity CLI missing: winget install Unity.CLI';
      else if (r && !r.ok && (r.message || r.code)) S.error = str(r.message || r.code);
      else if (r && r.message && r.message !== 'OK') S.message = r.message;
      render();
      if (S.job && S.job.running) startPoll(g);
    }
    function fail(e, g) {
      if (g !== S.gen) return;
      S.busy = ''; S.error = GB.errorText(e); render();
    }
    function exportPaths() {
      var raw = refs.exportPaths ? refs.exportPaths.value : '';
      return str(raw).split(/\r?\n/).map(function (p) { return p.trim(); }).filter(Boolean);
    }

    function run(action) {
      var g = S.gen;
      if (action === 'pkg-choose') {
        GB.rpc('game.pickFile', undefined, 120000).then(function (r) {
          if (g !== S.gen) return;
          var d = dataOf(r) || {};
          var path = str(d.path || (r && r.ok === false ? '' : ''));
          if (path) {
            S.importFile = path; S.confirmImport = false; S.inspect = null; S.inspectFor = '';
            if (refs.importFile) refs.importFile.value = path;
          } else if (r && (r.message || d.message)) S.message = str(r.message || d.message);
          render();
        }).catch(function (e) { fail(e, g); });
        return;
      }
      if (S.busy || (S.job && S.job.running)) return;
      if (action === 'pkg-inspect' || (action === 'pkg-import' && S.inspectFor !== str(S.importFile).trim())) {
        // Import always shows the contents (and the script warning) before it asks.
        var file = str(S.importFile).trim();
        if (!file) { S.error = 'Choose a .unitypackage file first.'; render(); return; }
        S.busy = 'inspect'; S.error = ''; render();
        GB.rpc('unity.package.inspect', { file: file }).then(function (r) {
          if (g !== S.gen) return;
          S.busy = '';
          S.inspect = r; S.inspectFor = r && r.ok ? file : '';
          if (r && (r.code === 'CLI_MISSING' || !r.ok) && (r.message || r.code)) S.error = str(r.message || r.code);
          else if (action === 'pkg-import') S.confirmImport = true;
          render();
        }).catch(function (e) { fail(e, g); });
      } else if (action === 'pkg-import') {
        if (!S.confirmImport) {
          S.confirmImport = true; S.error = ''; render(); return;
        }
        S.confirmImport = false; S.inspectFor = ''; S.busy = 'import'; S.error = ''; render();
        GB.rpc('unity.package.import', { root: S.root || undefined, file: str(S.importFile).trim(), confirmed: true })
          .then(function (r) { afterOp(r, g); }).catch(function (e) { fail(e, g); });
      } else if (action === 'pkg-import-cancel') {
        S.confirmImport = false; render();
      } else if (action === 'pkg-export') {
        var paths = exportPaths();
        var output = refs.exportOutput ? str(refs.exportOutput.value).trim() : '';
        if (!paths.length) { S.error = 'Enter at least one asset path to export.'; render(); return; }
        if (!output) { S.error = 'Choose an output .unitypackage file.'; render(); return; }
        S.busy = 'export'; S.error = ''; render();
        GB.rpc('unity.package.export', {
          root: S.root || undefined, paths: paths, output: output,
          dependencies: refs.exportDeps ? !!refs.exportDeps.checked : true,
        }).then(function (r) { afterOp(r, g); }).catch(function (e) { fail(e, g); });
      }
    }

    function reset(root) {
      S.gen++; stopPoll();
      S.root = root || ''; S.importFile = ''; S.inspect = null; S.inspectFor = '';
      S.confirmImport = false; S.busy = ''; S.job = null; S.message = ''; S.error = '';
      if (refs.importFile) refs.importFile.value = '';
      if (refs.exportPaths) refs.exportPaths.value = '';
      if (refs.exportOutput) refs.exportOutput.value = '';
      if (refs.exportDeps) refs.exportDeps.checked = true;
      render();
    }

    el.addEventListener('click', function (ev) {
      var t = ev.target && ev.target.closest ? ev.target.closest('[data-action]') : null;
      if (!t || !el.contains(t)) return;
      run(t.getAttribute('data-action'));
    });
    el.addEventListener('input', function (ev) {
      var t = ev.target;
      if (!t || !t.getAttribute) return;
      var role = t.getAttribute('data-role');
      if (role === 'pkg-import-file') {
        if (t.value !== S.importFile) { S.inspect = null; S.inspectFor = ''; }
        S.importFile = t.value; S.confirmImport = false; render();
      }
    });

    buildForm();

    return {
      update: function (state) {
        state = state || GB.state;
        var root = rootOf(state);
        if (root !== S.root) reset(root);
        render();
      },
      destroy: function () { S.gen++; stopPoll(); },
    };
  }

  GB.unityPackagesCard = {
    mount: function (el) {
      if (!el) return null;
      if (el._pkgCard) return el._pkgCard;
      var card = createCard(el); el._pkgCard = card; card.update(GB.state); return card;
    },
  };
})();
