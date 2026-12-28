(function () {
  'use strict';
  // Requirements card: editors, licence warning, modules, install plan/job.
  // Loaded and polled only while the project-settings view is active for a Unity project.
  function createCard(el, opts) {
    const globalMode = !!(opts && opts.global);
    const S = {
      rootEl: null, gen: 0, loadedFor: null, inspect: null,
      editors: [], licenses: null, modules: [], selectedModules: {}, moreOpen: false,
      plan: null, planFor: '', job: null, pollTimer: null,
      error: null, cliMissing: false, acceptedTerms: false, busyAction: '', selectedVersion: ''
    };
    const BUSY_LABELS = { 'install-plan': 'Planning\u2026', 'install-modules': 'Starting install\u2026' };
    function activeRoot(state) { return (state && state.resolution && state.resolution.activePath) || (state && state.projectPath) || ''; }
    function isUnity(state) { return GB.activeEngine ? GB.activeEngine(state) === 'unity' : !!(state && (state.engine === 'unity' || (state.resolution && state.resolution.engine === 'unity'))); }
    function isActive(state) { return !!state && (globalMode ? state.view === 'settings' : (state.view === 'project-settings' && isUnity(state))); }
    function gen() { return S.gen; }
    function isCurrent(g) { return g === S.gen; } // leaving the view must not drop an answer or leave a button locked
    function btn(action, cls, label, extraDis) {
      const busy = !!S.busyAction;
      const txt = busy && S.busyAction === action ? BUSY_LABELS[action] : label;
      return '<button type="button" class="gb-btn ' + cls + '" data-action="' + action + '"' + ((busy || extraDis) ? ' disabled' : '') + '>' + GB.esc(txt) + '</button>';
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
      return '<div class="gb-kv"><span class="gb-kv-key">' + GB.esc(key) + '</span><span class="gb-kv-val">' + GB.esc(val == null ? '\u2014' : val) + '</span></div>';
    }
    function callout(tone, title, body) {
      return '<div class="gb-callout gb-callout-' + tone + '"><div class="gb-callout-title">' + GB.esc(title) + '</div><div class="gb-callout-body">' + GB.esc(body) + '</div></div>';
    }
    function noteError(r) {
      if (r && r.code === 'CLI_MISSING') S.cliMissing = true;
      S.error = r && r.code === 'CLI_MISSING' ? '' : str(r && (r.message || r.code));
    }
    function licenseExpiry() {
      const d = S.licenses;
      if (!d) return '';
      const list = itemsOf(d);
      const one = list[0] && typeof list[0] === 'object' ? list[0] : d;
      return field(one, ['expires', 'expiry', 'expiresAt', 'expiration']);
    }
    function licenseWarnHtml() {
      const exp = licenseExpiry();
      if (!exp) return '';
      const t = Date.parse(exp);
      if (isNaN(t)) return '';
      const days = Math.ceil((t - Date.now()) / 86400000);
      const date = new Date(t).toISOString().slice(0, 10);
      if (days < 14) return callout('warning', 'License expires soon', 'Unity license expires on ' + date + ' (in ' + days + ' day(s)). Unity normally renews it while you are signed in and online.');
      return kv('License expires', date);
    }
    function planHtml() {
      if (!S.plan) return '';
      const d = dataOf(S.plan);
      if (!d || !Array.isArray(d.modules)) {
        const t = str(S.plan.message || (d && JSON.stringify(d)));
        return t ? '<p class="gb-small gb-mono">' + GB.esc(t) + '</p>' : '';
      }
      let h = d.modules.map(function (m) { return kv(m.name || m.id || 'module', 'download ' + GBLogic.formatBytes(m.downloadSize) + ' \u00b7 installed ' + GBLogic.formatBytes(m.installedSize)); }).join('');
      if (d.totalDownloadSize != null) h += kv('Total download', GBLogic.formatBytes(d.totalDownloadSize));
      if (d.totalInstalledSize != null) h += kv('Total installed', GBLogic.formatBytes(d.totalInstalledSize));
      return h;
    }
    function modulesHtml() {
      if (!S.modules.length) return '<p class="gb-muted gb-small">No modules loaded.</p>';
      function row(m) {
        const id = typeof m === 'string' ? m : field(m, ['id', 'name']);
        const label = typeof m === 'string' ? m : (field(m, ['name', 'id']) || id);
        const o = (m && typeof m === 'object') ? m : {};
        const installed = !!o.isInstalled || o.status === 'Installed';
        const sizes = (o.downloadBytes != null || o.installedBytes != null)
          ? ' <span class="gb-muted">(download ' + GBLogic.formatBytes(o.downloadBytes) + ' \u00b7 installed ' + GBLogic.formatBytes(o.installedBytes) + ')</span>' : '';
        const badge = installed ? ' <span class="gb-badge">Installed</span>' : '';
        const dis = installed ? ' disabled' : '';
        const chk = (!installed && S.selectedModules[id]) ? ' checked' : '';
        return '<label class="gb-small"><input type="checkbox" data-module="' + GB.esc(id) + '"' + chk + dis + '> ' + GB.esc(label) + badge + sizes + '</label><br>';
      }
      const isMain = function (m) { return m && (m.isInstalled || /^(android|ios|webgl|windows-il2cpp)$/.test(m.id)); };
      const others = S.modules.filter(function (m) { return !isMain(m); });
      return S.modules.filter(isMain).map(row).join('') + (others.length
        ? '<details data-role="more-modules"' + (S.moreOpen ? ' open' : '') + '><summary class="gb-small">More modules (' + others.length + ')</summary>' + others.map(row).join('') + '</details>'
        : '');
    }
    function render() {
      const root = S.rootEl; if (!root) return;
      if (!globalMode) {
        const version = selectedVersion(root);
        const editorReady = !!version && S.editors.some(function (e) { return field(e, ['version']) === version; });
        const modReady = function (re) { return S.modules.some(function (m) { const o = (m && typeof m === 'object') ? m : {}; const id = (field(o, ['id', 'name']) || (typeof m === 'string' ? m : '')); return re.test(id) && (!!o.isInstalled || o.status === 'Installed'); }); };
        const needRow = function (name, ready) {
          return '<div class="gb-kv"><span class="gb-kv-key">' + GB.esc(name) + ' '
            + (ready ? '<span class="gb-badge gb-badge-ok">Ready</span>' : '<span class="gb-badge gb-badge-warn">Missing</span>')
            + '</span><span class="gb-kv-val">' + (ready ? '' : '<button type="button" class="gb-btn gb-btn-primary gb-btn-sm" data-action="open-global-settings">Install</button>') + '</span></div>';
        };
        let ph = '<div class="gb-card"><div class="gb-card-head"><div class="gb-card-title">' + GB.icon('download') + GB.helpButton('project-needs') + '<span>This project needs</span>' + '</div></div><div class="gb-stack">';
        if (S.cliMissing) ph += callout('danger', 'Unity CLI missing', 'Install it with: winget install Unity.CLI');
        else if (S.error) ph += callout('danger', 'Unity error', S.error);
        ph += needRow('Unity' + (version ? ' ' + version : ''), editorReady);
        ph += needRow('Android Build Support', modReady(/android/i));
        ph += needRow('Web Build Support', modReady(/webgl|web/i));
        ph += '</div></div>';
        if (root._gbHtml !== ph) { root.innerHTML = ph; root._gbHtml = ph; }
        return;
      }
      let h = '';
      if (S.cliMissing) h += callout('danger', 'Unity CLI missing', 'Install it with: winget install Unity.CLI');
      else if (S.error) h += callout('danger', 'Unity error', S.error);
      const edOpts = S.editors.map(function (e) {
        const v = field(e, ['version']) || (typeof e === 'string' ? e : '');
        return '<option value="' + GB.esc(v) + '"' + (v && v === S.selectedVersion ? ' selected' : '') + '>' + GB.esc(v || 'editor') + '</option>';
      }).join('');
      const modHtml = modulesHtml();
      const job = S.job;
      const planTxt = planHtml();
      const planDis = !(S.plan && S.planFor && S.acceptedTerms);
      h += '<div class="gb-card"><div class="gb-card-head"><div class="gb-card-title">' + GB.icon('download') + GB.helpButton('unity-tools') + '<span>' + (globalMode ? 'Editors, licence &amp; modules' : 'This project needs') + '</span>' + '</div></div><div class="gb-stack">'
        + licenseWarnHtml()
        + kv('Editors', S.editors.length ? '' : 'none found')
        + (S.editors.length ? '<select data-role="editor-version" class="gb-select">' + edOpts + '</select>' : '')
        + S.editors.map(function (e) { return kv(field(e, ['version']) || 'editor', field(e, ['location', 'path', 'architecture']) || (e && e.default ? 'default' : '')); }).join('')
        + '<div data-role="modules">' + (modHtml || '<p class="gb-muted gb-small">No modules loaded.</p>') + '</div>'
        + (planTxt ? planTxt : '')
        + '<label class="gb-small"><input type="checkbox" data-role="accept-terms"' + (S.acceptedTerms ? ' checked' : '') + '> I accept the Unity terms</label>'
        + '<div class="gb-row gb-wrap">' + btn('install-plan', 'gb-btn-ghost gb-btn-sm', '1. Check size') + btn('install-modules', 'gb-btn-primary gb-btn-sm', '2. Install', planDis) + (globalMode ? '' : '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="open-global-settings">Open Global settings</button>') + '</div>'
        + (job && (job.running || job.ok != null) ? kv('Install job', (job.running ? 'running' : (job.ok == null ? 'pending' : job.ok ? 'finished' : 'failed')) + (job.message ? ' \u2014 ' + job.message : '')) : '')
        + '</div></div>';
      if (root._gbHtml !== h) { root.innerHTML = h; root._gbHtml = h; }
      const sel = root.querySelector('[data-role="editor-version"]');
      if (sel && S.selectedVersion && sel.value !== S.selectedVersion) sel.value = S.selectedVersion;
    }
    function selectedVersion(root) {
      if (S.selectedVersion) return S.selectedVersion;
      const sel = root && root.querySelector('[data-role="editor-version"]');
      if (sel && sel.value) { S.selectedVersion = sel.value; return sel.value; }
      const ins = dataOf(S.inspect) || {};
      return field(ins, ['version', 'unityVersion', 'editorVersion']);
    }
    function stopPoll() { if (S.pollTimer) { clearInterval(S.pollTimer); S.pollTimer = null; } }
    function startPoll(g) {
      stopPoll();
      S.pollTimer = setInterval(function () {
        GB.rpc('unity.installJob').then(function (j) {
          if (g !== S.gen) { stopPoll(); return; }
          S.job = j && j.data ? j.data : j; render();
          if (!S.job.running) { stopPoll(); loadEditors(gen(), GB.state); }
        }).catch(function () { stopPoll(); });
      }, 5000);
    }
    function loadJob(g, state) {
      return GB.rpc('unity.installJob').then(function (j) {
        if (!isCurrent(g, state)) return;
        S.job = (j && (j.data || j.running != null || j.message)) ? (j.data || j) : j;
        render();
        if (S.job && S.job.running) startPoll(g);
      }).catch(function () {});
    }
    function loadModules(g, state) {
      const v = selectedVersion(S.rootEl);
      if (!v) return Promise.resolve();
      return GB.rpc('unity.modules', { version: v }).then(function (r) {
        if (!isCurrent(g, state)) return;
        if (r && r.code === 'CLI_MISSING') noteError(r);
        S.modules = itemsOf(dataOf(r));
        S.modules.forEach(function (m) { if (m && typeof m === 'object' && (m.isInstalled || m.status === 'Installed')) delete S.selectedModules[m.id]; });
        render();
      }).catch(function (e) { if (isCurrent(g, state)) { S.error = GB.errorText(e); render(); } });
    }
    function loadEditors(g, state) {
      return GB.rpc('unity.editors').then(function (r) {
        if (!isCurrent(g, state)) return null;
        if (r && r.code === 'CLI_MISSING') noteError(r);
        S.editors = itemsOf(dataOf(r));
        if (!S.selectedVersion) {
          const insV = field(dataOf(S.inspect) || {}, ['version', 'unityVersion', 'editorVersion']);
          const def = S.editors.find(function (e) { return e && e.default; }) || S.editors[0];
          S.selectedVersion = (def && field(def, ['version'])) || insV || '';
        }
        if (!globalMode) return loadModules(g, state);
        return GB.rpc('unity.licenses');
      }).then(function (r) {
        if (!globalMode || !r || !isCurrent(g, state)) return;
        if (r.code === 'CLI_MISSING') noteError(r);
        S.licenses = dataOf(r);
        render();
        return loadModules(g, state);
      }).catch(function (e) { if (isCurrent(g, state)) { S.error = GB.errorText(e); render(); } });
    }
    function loadAll(g, state) {
      S.error = null; S.cliMissing = false;
      const root = activeRoot(state);
      // Inspect only supplies the fallback editor version; this card shows no project data.
      GB.rpc('unity.inspect', root ? { root: root } : undefined).then(function (r) {
        if (!isCurrent(g, state)) return;
        S.inspect = r;
        return loadJob(g, state).then(function () { return loadEditors(g, state); });
      }).catch(function () {
        if (!isCurrent(g, state)) return;
        return loadJob(g, state).then(function () { return loadEditors(g, state); });
      });
    }
    function resetFor(rootPath) {
      S.gen++;
      S.loadedFor = rootPath; S.inspect = null;
      S.editors = []; S.licenses = null; S.modules = []; S.selectedModules = {}; S.moreOpen = false;
      S.plan = null; S.planFor = ''; S.job = null; S.busyAction = ''; S.selectedVersion = '';
      S.error = null; S.cliMissing = false; S.acceptedTerms = false;
      stopPoll();
    }
    function run(action, state) {
      if (S.busyAction) return;
      S.error = null; S.cliMissing = false;
      S.busyAction = action; render();
      const finishBusy = function () { if (isCurrent(g)) { S.busyAction = ''; render(); } };
      const g = gen();
      function guard(p) {
        return p.then(function (r) { if (!isCurrent(g, state)) return null; return r; })
          .catch(function (e) { if (isCurrent(g, state)) { S.error = GB.errorText(e); render(); } return null; })
          .then(function (v) { finishBusy(); return v; });
      }
      if (action === 'install-plan') {
        const v = selectedVersion(S.rootEl);
        if (!v) { S.error = 'No editor version selected.'; S.busyAction = ''; render(); return; }
        const mods = Object.keys(S.selectedModules).filter(function (k) { return S.selectedModules[k]; });
        guard(GB.rpc('unity.installPlan', { version: v, modules: mods })).then(function (r) {
          if (!r) return; S.plan = r; S.planFor = v;
          if (r.code === 'CLI_MISSING' || !r.ok) noteError(r);
          render();
        });
      } else if (action === 'install-modules') {
        const v = selectedVersion(S.rootEl);
        if (!v || !S.acceptedTerms) { S.busyAction = ''; render(); return; }
        const mods = Object.keys(S.selectedModules).filter(function (k) { return S.selectedModules[k]; });
        guard(GB.rpc('unity.installModules', { version: v, modules: mods, acceptEula: true })).then(function (r) {
          if (!r) return;
          if (r.code === 'CLI_MISSING' || !r.ok) { noteError(r); render(); return; }
          S.job = dataOf(r) || { running: true, message: 'Install running.' };
          render(); startPoll(g);
        });
      } else { S.busyAction = ''; render(); }
    }

    S.rootEl = el;
    el.addEventListener('click', function (event) {
      const t = event.target && event.target.closest ? event.target.closest('[data-action]') : null;
      if (!t || !el.contains(t)) return;
      if (t.getAttribute('data-action') === 'open-global-settings') { if (GB.shell && typeof GB.shell.openGlobalSettings === 'function') GB.shell.openGlobalSettings(); return; }
      run(t.getAttribute('data-action'), GB.state);
    });
    el.addEventListener('toggle', function (event) { S.moreOpen = !!event.target.open; }, true);
    el.addEventListener('change', function (event) {
      const t = event.target;
      if (!t) return;
      if (t.getAttribute && t.getAttribute('data-role') === 'accept-terms') { S.acceptedTerms = !!t.checked; render(); return; }
      if (t.getAttribute && t.hasAttribute && t.hasAttribute('data-module')) {
        S.selectedModules[t.getAttribute('data-module')] = !!t.checked; S.plan = null; S.planFor = ''; render(); return;
      }
      if (t.getAttribute && t.getAttribute('data-role') === 'editor-version') { S.selectedVersion = t.value || ''; S.selectedModules = {}; S.plan = null; S.planFor = ''; loadModules(gen(), GB.state); }
    });
    render();

    return {
      update: function (state) {
        state = state || GB.state;
        if (!isActive(state)) return; // a running install keeps being polled
        const rootPath = activeRoot(state);
        if (S.loadedFor !== rootPath) { resetFor(rootPath); render(); loadAll(gen(), state); }
      },
      destroy: function () { S.gen++; stopPoll(); }
    };
  }

  GB.unityModulesCard = {
    mount: function (el, opts) {
      if (!el) return null;
      if (el._unityModulesCard) return el._unityModulesCard;
      const card = createCard(el, opts); el._unityModulesCard = card; card.update(GB.state); return card;
    }
  };
})();
