(function () {
  'use strict';
  // Requirements card for Godot projects in Project settings: version, export
  // template groups, Android build template, JDK / Android SDK paths.

  function createCard(el, opts) {
    const globalMode = !!(opts && opts.global);
    const S = { rootEl: el, gen: 0, loadedFor: null, status: null, job: null, pollTimer: null, error: null, busy: false, otherOpen: false };
    const GROUP_LABELS = { android: 'Android', web: 'Web', windows: 'Windows', linux: 'Linux', macos: 'macOS', ios: 'iOS' };
    const OTHER_GROUPS = ['windows', 'linux', 'macos', 'ios'];
    const isUnity = (state) => GB.activeEngine ? GB.activeEngine(state) === 'unity' : false;
    const isActive = (state) => !!state && (globalMode ? state.view === 'settings' : (state.view === 'project-settings' && !isUnity(state)));
    const activeRoot = (state) => (state && state.resolution && state.resolution.activePath) || '';
    const current = (g) => g === S.gen; // leaving the view must not drop an answer or leave a button locked

    function stopPoll() { if (S.pollTimer) { clearInterval(S.pollTimer); S.pollTimer = null; } }
    function startPoll(g) {
      stopPoll();
      S.pollTimer = setInterval(() => {
        GB.rpc('godot.requirements.job').then((r) => {
          if (!current(g, GB.state)) { stopPoll(); return; }
          S.job = r && r.job ? r.job : r;
          render();
          if (!S.job || !S.job.running) { stopPoll(); loadStatus(g, GB.state); }
        }).catch(() => stopPoll());
      }, 3000);
    }

    function loadStatus(g, state) {
      return GB.rpc('godot.requirements.status', undefined, 30000).then((r) => {
        if (!current(g, state)) return;
        S.status = r && r.data != null ? r.data : r;
        S.error = null;
        if (S.status) S.job = S.status.job || S.job;
        render();
        if (S.job && S.job.running) startPoll(g);
      }).catch((e) => { if (current(g, state)) { S.error = GB.errorText(e); render(); } });
    }

    function kv(key, val) {
      return '<div class="gb-kv"><span class="gb-kv-key">' + GB.esc(key) + '</span><span class="gb-kv-val">' + GB.esc(val == null || val === '' ? '—' : val) + '</span></div>';
    }
    function callout(tone, title, body) {
      return '<div class="gb-callout gb-callout-' + tone + '"><div class="gb-callout-title">' + GB.esc(title) + '</div><div class="gb-callout-body">' + GB.esc(body) + '</div></div>';
    }

    function render() {
      const root = S.rootEl;
      if (!root) return;
      const st = S.status;
      const job = S.job || (st && st.job);
      const running = !!(job && job.running);
      let h = '<div class="gb-card"><div class="gb-card-head"><div class="gb-card-title">' + GB.icon('download') + GB.helpButton('project-needs') + '<span>' + (globalMode ? 'Export templates' : 'This project needs') + '</span>' + '</div></div><div class="gb-stack">';
      if (S.error) h += callout('danger', 'Requirements error', S.error);
      if (!st) {
        if (!S.error) h += '<p class="gb-muted gb-small">Loading…</p>';
      } else {
        const v = st.godotVersion;
        const needRow = (name, installed, btnHtml) => '<div class="gb-kv"><span class="gb-kv-key">' + GB.esc(name) + ' '
          + (installed ? '<span class="gb-badge gb-badge-ok">Ready</span>' : '<span class="gb-badge gb-badge-warn">Missing</span>')
          + '</span><span class="gb-kv-val">' + (installed ? '' : btnHtml) + '</span></div>';
        if (!globalMode) {
          const vname = v ? (v.folder || v.raw || '') : '';
          h += needRow('Godot' + (vname ? ' ' + vname : ''), !!v,
            '<button type="button" class="gb-btn gb-btn-primary gb-btn-sm" data-action="open-global-settings">Install</button>');
        }
        const groupRow = (g) => {
          const isRunning = running && job.target === g.group;
          const pct = isRunning && job.progress ? job.progress.percent : null;
          const badge = g.installed
            ? '<span class="gb-badge gb-badge-ok">' + (globalMode ? 'Installed' : 'Ready') + '</span>'
            : '<span class="gb-badge gb-badge-warn">Missing</span>';
          const gname = !globalMode && g.group === 'android' ? 'Android export' : !globalMode && g.group === 'web' ? 'Web export' : (GROUP_LABELS[g.group] || g.group);
          let row = '<div class="gb-kv"><span class="gb-kv-key">' + GB.esc(gname) + ' ' + badge + '</span><span class="gb-kv-val">';
          if (isRunning) {
            row += '<button type="button" class="gb-btn gb-btn-danger gb-btn-sm" data-action="cancel">Cancel</button>';
          } else if (!g.installed) {
            row += '<button type="button" class="gb-btn gb-btn-primary gb-btn-sm" data-action="install-template" data-target="' + GB.esc(g.group) + '"' + (running || S.busy || (!globalMode && !v) ? ' disabled' : '') + '>Install' + (!globalMode || g.downloadSize == null ? '' : ' (' + GBLogic.formatBytes(g.downloadSize) + ')') + '</button>';
          }
          row += '</span></div>';
          if (pct != null) {
            row += '<div class="gb-progress" role="progressbar" aria-valuenow="' + pct + '" aria-valuemin="0" aria-valuemax="100"><div class="gb-progress-bar" style="width:' + pct + '%"></div></div>'
              + '<div class="gb-small gb-muted">' + pct + '%</div>';
          }
          return row;
        };
        const groupsByName = {};
        (st.groups || []).forEach((g) => { groupsByName[g.group] = g; });
        ['android', 'web'].forEach((name) => {
          if (groupsByName[name]) h += groupRow(groupsByName[name]);
          else if (!globalMode) h += groupRow({ group: name, installed: false });
        });
        const otherRows = globalMode ? OTHER_GROUPS.filter((name) => groupsByName[name]).map((name) => groupRow(groupsByName[name])).join('') : '';
        if (otherRows) {
          h += '<details data-role="other-platforms"' + (S.otherOpen ? ' open' : '') + '><summary class="gb-small">Other platforms</summary>' + otherRows + '</details>';
        }
        const ab = st.androidBuild;
        if (!globalMode) {
          h += needRow('Android build template', !!(ab && ab.installed),
            (running && job.target === 'android-build'
              ? '<button type="button" class="gb-btn gb-btn-danger gb-btn-sm" data-action="cancel">Cancel</button>'
              : '<button type="button" class="gb-btn gb-btn-primary gb-btn-sm" data-action="install-android-build"' + (!ab || !ab.canInstall || running || S.busy ? ' disabled' : '') + '>Install</button>'));
        }
      }
      if (job && !job.running && job.message) h += callout(job.ok ? 'success' : 'danger', job.ok ? 'Install finished' : 'Install failed', job.message);
      else if (running && job.message) h += '<div class="gb-small">' + GB.esc(job.message) + '</div>';
      h += '</div></div>';
      if (root._gbHtml !== h) { root.innerHTML = h; root._gbHtml = h; }
    }

    function runInstall(target) {
      if (S.busy || (S.job && S.job.running)) return;
      const g = S.gen;
      S.busy = true; S.error = null; render();
      GB.rpc('godot.requirements.install', { target: target }, 30000).then((r) => {
        if (!current(g, GB.state)) return;
        S.busy = false;
        if (r && r.job) S.job = r.job;
        if (r && r.ok === false) S.error = r.message || 'Install could not start.';
        render();
        if (S.job && S.job.running) startPoll(g);
      }).catch((e) => { if (current(g, GB.state)) { S.busy = false; S.error = GB.errorText(e); render(); } });
    }
    function runCancel() {
      GB.rpc('godot.requirements.cancel').then(() => {
        render();
      }).catch(() => {});
    }

    el.addEventListener('toggle', (event) => {
      if (event.target && event.target.getAttribute && event.target.getAttribute('data-role') === 'other-platforms') S.otherOpen = !!event.target.open;
    }, true);
    el.addEventListener('click', (event) => {
      const t = event.target && event.target.closest ? event.target.closest('[data-action]') : null;
      if (!t || !el.contains(t)) return;
      const action = t.getAttribute('data-action');
      if (action === 'open-global-settings' && GB.shell && typeof GB.shell.openGlobalSettings === 'function') GB.shell.openGlobalSettings();
      else if (action === 'install-template') runInstall(t.getAttribute('data-target'));
      else if (action === 'install-android-build') runInstall('android-build');
      else if (action === 'cancel') runCancel();
    });
    render();

    return {
      update(state) {
        state = state || GB.state;
        if (!isActive(state)) return; // a running install keeps being polled
        const rootPath = activeRoot(state);
        if (S.loadedFor !== rootPath) {
          S.gen++; S.loadedFor = rootPath; S.status = null; S.job = null; S.error = null; S.busy = false;
          stopPoll(); render(); loadStatus(S.gen, state);
        }
      },
      destroy() { S.gen++; stopPoll(); }
    };
  }

  GB.godotRequirementsCard = {
    mount(el, opts) {
      if (!el) return null;
      if (el._godotRequirementsCard) return el._godotRequirementsCard;
      const card = createCard(el, opts);
      el._godotRequirementsCard = card;
      card.update(GB.state);
      return card;
    }
  };
})();
