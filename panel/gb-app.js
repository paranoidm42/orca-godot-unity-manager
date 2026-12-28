(function () {
  'use strict';

  const VIEW_NAMES = ['home', 'godot', 'android', 'web', 'unity', 'settings', 'project-settings', 'devices', 'help'];
  const SETTINGS_VIEWS = ['settings', 'project-settings', 'devices', 'help'];
  const BACK_VIEWS = ['settings', 'devices', 'help']; // Project is a tab, only these keep Back
  let sheetOpen = false;
  let initialized = false;
  let lastSheetListHtml = null;

  function onlineDeviceCount(state) {
    const devices = state && state.android && Array.isArray(state.android.devices)
      ? state.android.devices
      : [];
    return devices.filter(function (device) {
      return device && device.state === 'device';
    }).length;
  }

  function runningProcessCount(state) {
    const processes = state && Array.isArray(state.processes) ? state.processes : [];
    return processes.filter(function (process) {
      return process && process.status === 'running';
    }).length;
  }

  function activeProjectLabel(state) {
    const resolution = state && state.resolution ? state.resolution : null;
    let label = '';

    if (resolution && Array.isArray(resolution.projects)) {
      const active = resolution.projects.find(function (project) {
        return project && project.active;
      });
      if (active && active.label) label = active.label;
    }

    if (!label && resolution && resolution.activePath) {
      const path = String(resolution.activePath).replace(/[\\/]+$/, '');
      const parts = path.split(/[\\/]+/);
      label = parts[parts.length - 1] || path;
    }

    return label || 'no project';
  }

  function noticeTitle(notice) {
    const tone = notice.tone || 'neutral';
    if (notice.hint && notice.hint.title) return notice.hint.title;
    if (tone === 'danger') return 'Error';
    if (tone === 'success') return 'Done';
    if (tone === 'warning') return 'Warning';
    return 'Info';
  }

  function renderNotice(notice) {
    if (!notice) return '';

    const tone = notice.tone || 'neutral';
    const hint = notice.hint || null;
    const title = noticeTitle(notice);
    let body = '';

    if (hint) {
      body += '<div>' + GB.esc(hint.what || '') + '</div>';
      body += '<div>What to do: ' + GB.esc(hint.todo || '') + '</div>';
      if (hint.raw) {
        body += '<details class="gb-details"><summary>Raw output</summary><pre class="gb-pre">' +
          GB.esc(hint.raw) +
          '</pre></details>';
      }
    } else {
      body = GB.esc(notice.text || '');
    }

    return '<div class="gb-callout gb-callout-' + GB.esc(tone) + '">' +
      '<div class="gb-row gb-row-between">' +
      '<div class="gb-callout-title">' + GB.esc(title) + '</div>' +
      '<button type="button" class="gb-btn gb-btn-ghost gb-btn-icon gb-btn-sm" aria-label="Dismiss" data-action="dismiss-notice">×</button>' +
      '</div>' +
      '<div class="gb-callout-body">' + body + '</div>' +
      '</div>';
  }

  function openSettingsView(view) {
    const current = GB.state.view;
    const backView = SETTINGS_VIEWS.indexOf(current) >= 0
      ? (GB.state.backView || (GB.defaultViewForEngine ? GB.defaultViewForEngine(GB.activeEngine(GB.state)) : 'godot'))
      : (GB.state.session ? current : 'home');
    GB.set({ view: view, backView: backView, notice: null });
    if ((view === 'settings' || view === 'devices') && GB.actions && typeof GB.actions.refreshAndroid === 'function') GB.actions.refreshAndroid();
    if (view === 'project-settings' && GB.actions && typeof GB.actions.refreshGodots === 'function') GB.actions.refreshGodots();
  }

  const unityVersionByRoot = {};
  const unityVersionAsked = {};
  function godotVersionFromExe(exe) {
    if (!exe) return '';
    const base = String(exe).split(/[\\/]+/).pop() || '';
    const m = base.match(/Godot_v?(\d+\.\d+(?:\.\d+)?)/i) || base.match(/(\d+\.\d+(?:\.\d+)?)/);
    return m ? m[1] : '';
  }
  function unityVersionOf(result) {
    const data = result && result.data && typeof result.data === 'object' ? result.data : result;
    const v = data && (data.version || data.unityVersion);
    return v == null ? '' : String(v).trim();
  }
  function ensureUnityVersion(state) {
    const res = state && state.resolution ? state.resolution : null;
    const root = (res && res.activePath) || '';
    if (!root || unityVersionAsked[root]) return;
    unityVersionAsked[root] = true;
    GB.rpc('unity.inspect', { root: root }).then(function (result) {
      unityVersionByRoot[root] = unityVersionOf(result);
      GB.set({});
    }).catch(function () {
      unityVersionByRoot[root] = '';
    });
  }
  function engineVersionText(state, engine) {
    const tools = state && state.tools ? state.tools : null;
    const proj = state && state.project ? state.project : null;
    let v = '';
    if (engine === 'unity') {
      const res = state && state.resolution ? state.resolution : null;
      const root = (res && res.activePath) || '';
      v = (root && unityVersionByRoot[root]) || (proj && (proj.version || proj.unityVersion)) || (tools && tools.unity && (tools.unity.version || tools.unity.raw)) || '';
    } else {
      const eff = GB.effectiveSettings ? GB.effectiveSettings() : null;
      v = godotVersionFromExe(eff && eff.godotExecutable)
        || (proj && (proj.version || proj.godotVersion))
        || (tools && tools.godot && (tools.godot.version || tools.godot.raw)) || '';
    }
    const label = GB.engineLabel ? GB.engineLabel(engine) : '';
    return [label, v].filter(Boolean).join(' ');
  }
  function focusedInSheet(sheet) {
    const ae = document.activeElement;
    return !!(sheet && ae && sheet.contains && sheet.contains(ae));
  }
  function renderProjectList(state) {
    const sheet = document.getElementById('gb-project-sheet');
    if (!sheet) return;
    const listEl = sheet.querySelector ? sheet.querySelector('[data-role="project-list"]') : null;
    if (!listEl || !GB.homeView || typeof GB.homeView.projectsFrom !== 'function') return;
    if (sheetOpen && focusedInSheet(sheet)) return;
    const projects = GB.homeView.projectsFrom(state || GB.state || {});
    const res = state && state.resolution ? state.resolution : null;
    const activePath = (res && res.activePath) || '';
    let h = '';
    projects.forEach(function (project) {
      const path = project.path || '';
      const isActive = !!(project.active || (activePath && GB.pathKey && GB.pathKey(path) === GB.pathKey(activePath)));
      const label = project.label || GB.folderName(path);
      h += '<button type="button" class="gb-btn gb-btn-ghost gb-sheet-project" data-action="sheet-project" data-path="' + GB.esc(path) + '" data-engine="' + GB.esc(project.engine || '') + '">' +
        '<span class="gb-sheet-project-label" data-no-i18n>' + (isActive ? '✓ ' : '') + GB.esc(label) + '</span>' +
        (project.engine ? '<span class="gb-badge gb-badge-info">' + GB.esc(GB.engineLabel(project.engine)) + '</span>' : '') +
        '</button>';
    });
    if (h !== lastSheetListHtml) { lastSheetListHtml = h; GB.setHtml(listEl, h); }
  }
  function setSheet(open) {
    sheetOpen = !!open;
    const sheet = document.getElementById('gb-project-sheet');
    if (sheet) GB.show(sheet, sheetOpen && !!(GB.state && GB.state.session));
    const btn = document.querySelector('[data-action="project-sheet"]');
    if (btn) btn.setAttribute('aria-expanded', sheetOpen ? 'true' : 'false');
  }
  function setNameNoI18n(el, on) {
    if (!el || typeof el.setAttribute !== 'function') return;
    if (on) el.setAttribute('data-no-i18n', '');
    else if (typeof el.removeAttribute === 'function') el.removeAttribute('data-no-i18n');
  }
  GB.shell = {
    // Home page Back (only after leaving a session via "Add or manage projects").
    restoreSession: function () {
      const b = GB.state && GB.state.homeBack;
      if (!b) return false;
      GB.set({ session: true, engine: b.engine || null, view: b.view || GB.defaultViewForEngine(b.engine), homeBack: null, notice: null });
      return true;
    },
    openGlobalSettings: function () { openSettingsView('settings'); },
    openDevices: function () { openSettingsView('devices'); },
    openProjectSettings: function () { openSettingsView('project-settings'); },
    openHelp: function (section) {
      const cur = GB.state.view;
      const patch = { view: 'help', helpSection: section || 'start', helpFocusSeq: (GB.state.helpFocusSeq || 0) + 1, notice: null };
      if (cur !== 'help') patch.helpBack = cur || (GB.state.session ? GB.defaultViewForEngine(GB.activeEngine(GB.state)) : 'home');
      GB.set(patch);
    },
    goHelpBack: function () {
      const target = GB.state.helpBack || GB.state.backView || (GB.state.session ? GB.defaultViewForEngine(GB.activeEngine(GB.state)) : 'home');
      GB.set({ view: target, notice: null });
    },
    goBack: function () {
      const def = GB.defaultViewForEngine ? GB.defaultViewForEngine(GB.activeEngine(GB.state)) : 'godot';
      const back = GB.state.backView || (GB.state.session ? def : 'home');
      GB.set({ view: back === 'home' ? def : back, notice: null });
    },
    update: function (state) {
      state = state || GB.state || {};

      const engine = GB.activeEngine ? GB.activeEngine(state) : null;
      const playTab = document.querySelector('[data-role="play-tab"]');
      if (playTab && engine) playTab.dataset.view = engine === 'unity' ? 'unity' : 'godot';
      const tabs = document.querySelectorAll('#gb-tabs .gb-tab[data-view]');
      tabs.forEach(function (tab) {
        const active = tab.dataset.view === state.view;
        GB.setClass(tab, 'is-active', active);
        tab.setAttribute('aria-selected', active ? 'true' : 'false');
        tab.tabIndex = active ? 0 : -1;
      });
      const rootEl = document.getElementById('gb-root');
      if (rootEl && engine) rootEl.dataset.engine = engine;
      const badge = document.querySelector('[data-role="engine-badge"]');
      if (badge) GB.setText(badge, engine === 'unity' ? 'U' : 'G');
      if (engine === 'unity') ensureUnityVersion(state);
      const sheetBtn = document.querySelector('[data-action="project-sheet"]');
      if (sheetBtn) {
        sheetBtn.disabled = !state.session;
        const nameEl = sheetBtn.querySelector ? sheetBtn.querySelector('.gb-project-sheet-name') : null;
        const chevron = nameEl && nameEl.children ? nameEl.children[nameEl.children.length - 1] : null;
        if (chevron && typeof chevron.setAttribute === 'function') {
          if (state.session) chevron.removeAttribute('hidden'); else chevron.setAttribute('hidden', '');
        }
      }
      const projectNameEl = document.querySelector('[data-role="project-name"]');
      const projectLabel = activeProjectLabel(state);
      // A real project name is data and never translates; the "no project"
      // fallback (and the app title without a session) stays translatable.
      setNameNoI18n(projectNameEl, !!(state.session && projectLabel !== 'no project'));
      GB.setText(projectNameEl, state.session ? projectLabel : 'Godot/Unity Manager');
      GB.setText(document.querySelector('[data-role="project-sub"]'), state.session ? engineVersionText(state, engine) : '');
      if (GB.targetCard && typeof GB.targetCard.update === 'function') GB.targetCard.update(state);
      renderProjectList(state);
      setSheet(sheetOpen && !!state.session);
      const allowedTabs = GB.tabsForEngine ? GB.tabsForEngine(engine) : ['godot', 'android', 'web'];
      tabs.forEach(function (tab) { GB.show(tab, allowedTabs.indexOf(tab.dataset.view) >= 0); });
      const hasSession = !!state.session;
      const inSettings = BACK_VIEWS.indexOf(state.view) >= 0;
      const noTabs = inSettings;
      if (hasSession && !inSettings && ['godot', 'android', 'web', 'unity'].indexOf(state.view) >= 0 && allowedTabs.indexOf(state.view) < 0) {
        GB.set({ view: GB.defaultViewForEngine(engine) });
        return;
      }
      const tabsRoot = document.getElementById('gb-tabs');
      if (tabsRoot) GB.show(tabsRoot, hasSession && !noTabs);
      const changeProjectBtn = document.querySelector('[data-role="change-project"], [data-action="change-project"]');
      if (changeProjectBtn) GB.show(changeProjectBtn, hasSession);
      const projectSettingsBtn = document.querySelector('[data-role="project-settings"], [data-action="project-settings"]');
      if (projectSettingsBtn) GB.show(projectSettingsBtn, hasSession && !noTabs);

      VIEW_NAMES.forEach(function (name) {
        const viewEl = document.getElementById('gb-view-' + name);
        if (!viewEl) return;
        if (name === 'home') GB.show(viewEl, !hasSession && !inSettings);
        else if (name === 'settings' || name === 'devices' || name === 'help') GB.show(viewEl, state.view === name);
        else if (name === 'project-settings') GB.show(viewEl, hasSession && state.view === 'project-settings');
        else GB.show(viewEl, hasSession && name === state.view);
      });

      const consoleEl = document.getElementById('gb-console');
      if (consoleEl) GB.show(consoleEl, hasSession && !inSettings && state.view !== 'project-settings');
      if (GB.console && typeof GB.console.update === 'function') {
        GB.console.update(state);
      }

      const online = onlineDeviceCount(state);
      GB.setText(document.querySelector('[data-role="devices-count"]'), String(online));
      const countEl = document.querySelector('[data-role="android-count"]');
      if (countEl) {
        GB.setText(countEl, String(online));
        GB.show(countEl, online > 0);
      }

      const noticeEl = document.getElementById('gb-notice');
      if (noticeEl) GB.setHtml(noticeEl, renderNotice(state.notice));

      const statusRoot = document.getElementById('gb-statusbar') || document;
      const connected = !!(state.android && state.android.connected);
      const connDot = statusRoot.querySelector('[data-role="conn-dot"]');
      if (connDot) {
        connDot.className = connected ? 'gb-dot gb-dot-ok' : 'gb-dot gb-dot-off';
      }

      GB.setText(statusRoot.querySelector('[data-role="conn"]'), connected ? 'connected' : 'disconnected');
      GB.setText(statusRoot.querySelector('[data-role="devices"]'), online + ' device(s)');
      GB.setText(statusRoot.querySelector('[data-role="running"]'), runningProcessCount(state) + ' running');

      const targetEl = statusRoot.querySelector('[data-role="target"]');
      if (targetEl) {
        setNameNoI18n(targetEl, projectLabel !== 'no project');
        GB.setText(targetEl, activeProjectLabel(state));
        targetEl.title = state.resolution && state.resolution.activePath
          ? state.resolution.activePath
          : '';
      }

      GB.show(statusRoot.querySelector('[data-role="busy"]'), !!state.busy);
    }
  };

  function activateTab(view) {
    if (!view) return;

    GB.set({ view: view, notice: null });

    if ((view === 'android' || view === 'settings' || view === 'devices') && GB.actions && typeof GB.actions.refreshAndroid === 'function') {
      GB.actions.refreshAndroid();
    } else if (view === 'project-settings' && GB.actions && typeof GB.actions.refreshGodots === 'function') {
      GB.actions.refreshGodots();
    } else if (view === 'web' && GB.actions && typeof GB.actions.refreshWeb === 'function') {
      GB.actions.refreshWeb();
    }
  }

  function setupChangeProject() {
    const button = document.querySelector('[data-role="change-project"], [data-action="change-project"]');
    if (!button) return;
    button.addEventListener('click', function (event) {
      event.preventDefault();
      setSheet(false);
      const st = GB.state || {};
      const homeBack = st.session ? {
        engine: GB.activeEngine ? GB.activeEngine(st) : st.engine,
        view: st.view,
        label: activeProjectLabel(st)
      } : null;
      GB.set({ session: false, notice: null, engine: null, enginePrompt: null, suggestions: [], homeBack: homeBack });
    });
  }

  function setupProjectSheet() {
    const btn = document.querySelector('[data-action="project-sheet"]');
    if (btn) btn.addEventListener('click', function (event) { event.preventDefault(); setSheet(!sheetOpen); renderProjectList(GB.state); if (sheetOpen) { const sheet = document.getElementById('gb-project-sheet'); const first = sheet && sheet.querySelector ? sheet.querySelector('button[data-action="sheet-project"]') : null; if (first && first.focus) first.focus(); } });
    const sheetEl = document.getElementById('gb-project-sheet');
    if (sheetEl) {
      sheetEl.addEventListener('click', function (event) {
        const t = event.target;
        if (!t || !t.closest) return;
        const projBtn = t.closest('button[data-action="sheet-project"]');
        if (!projBtn) return;
        const path = projBtn.getAttribute('data-path') || '';
        const eng = projBtn.getAttribute('data-engine') || '';
        setSheet(false);
        if (path && GB.actions && GB.actions.selectProject) GB.actions.selectProject(path, eng || undefined);
      });
      sheetEl.addEventListener('keydown', function (event) {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        const btns = Array.prototype.slice.call(sheetEl.querySelectorAll('button')).filter(function (b) { return b.getAttribute && b.getAttribute('data-action'); });
        if (!btns.length) return;
        const idx = btns.indexOf(event.target);
        const next = btns[(idx + (event.key === 'ArrowDown' ? 1 : -1) + btns.length) % btns.length];
        if (next) { event.preventDefault(); next.focus(); }
      });
    }
    document.addEventListener('click', function (event) {
      if (!sheetOpen) return;
      const sheet = document.getElementById('gb-project-sheet');
      const t = event.target;
      if (sheet && t && typeof sheet.contains === 'function' && sheet.contains(t)) return;
      if (btn && t && typeof btn.contains === 'function' && btn.contains(t)) return;
      setSheet(false);
    });
    document.addEventListener('keydown', function (event) { if (event.key === 'Escape') setSheet(false); });
  }
  function setupHeaderButtons() {
    const gear = document.querySelector('[data-role="global-settings"], [data-action="global-settings"]');
    if (gear) gear.addEventListener('click', function (event) { event.preventDefault(); GB.shell.openGlobalSettings(); });
    const devicesBtn = document.querySelector('[data-role="devices"], [data-action="devices"]');
    if (devicesBtn) devicesBtn.addEventListener('click', function (event) { event.preventDefault(); GB.shell.openDevices(); });
    const proj = document.querySelector('[data-role="project-settings"], [data-action="project-settings"]');
    if (proj) proj.addEventListener('click', function (event) { event.preventDefault(); GB.shell.openProjectSettings(); });
  }

  function setupHelp() {
    const headerHelp = document.querySelector('.gb-header [data-action="help"]');
    if (headerHelp && headerHelp.classList && typeof headerHelp.classList.remove === 'function') {
      headerHelp.classList.remove('gb-help-btn');
      headerHelp.setAttribute('title', 'Help');
      headerHelp.setAttribute('aria-label', 'Help');
    }
    document.addEventListener('click', function (event) {
      const t = event && event.target && typeof event.target.closest === 'function' ? event.target.closest('[data-action="help"]') : null;
      if (!t) return;
      event.preventDefault();
      if (typeof event.stopPropagation === 'function') event.stopPropagation();
      const section = t.getAttribute ? (t.getAttribute('data-section') || 'start') : 'start';
      if (GB.shell && typeof GB.shell.openHelp === 'function') GB.shell.openHelp(section);
    }, true);
  }

  function setupTabs() {
    const tabsRoot = document.getElementById('gb-tabs');
    if (!tabsRoot) return;

    tabsRoot.addEventListener('click', function (event) {
      const target = event.target;
      if (!target || typeof target.closest !== 'function') return;

      const tab = target.closest('.gb-tab[data-view]');
      if (!tab || !tabsRoot.contains(tab)) return;

      event.preventDefault();
      activateTab(tab.dataset.view);
    });

    tabsRoot.addEventListener('keydown', function (event) {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;

      const target = event.target;
      if (!target || typeof target.closest !== 'function') return;

      const tab = target.closest('.gb-tab[data-view]');
      if (!tab || !tabsRoot.contains(tab)) return;

      const tabs = Array.prototype.slice.call(
        tabsRoot.querySelectorAll('.gb-tab[data-view]')
      ).filter(function (t) { return !t.hasAttribute('hidden'); });
      if (!tabs.length) return;
      const index = tabs.indexOf(tab);
      if (index === -1) return;

      const offset = event.key === 'ArrowRight' ? 1 : -1;
      const nextIndex = (index + offset + tabs.length) % tabs.length;
      const next = tabs[nextIndex];
      if (!next) return;

      event.preventDefault();
      next.focus();
      activateTab(next.dataset.view);
    });
  }

  function setupNoticeDismiss() {
    const noticeEl = document.getElementById('gb-notice');
    if (!noticeEl) return;

    noticeEl.addEventListener('click', function (event) {
      const target = event.target;
      if (!target || typeof target.closest !== 'function') return;

      const button = target.closest('[data-action="dismiss-notice"]');
      if (!button || !noticeEl.contains(button)) return;

      event.preventDefault();
      GB.set({ notice: null });
    });
  }

  function init() {
    if (initialized) return;
    initialized = true;

    document.querySelectorAll('[data-icon]').forEach(function (el) {
      el.innerHTML = GB.icon(el.dataset.icon);
    });

    VIEW_NAMES.forEach(function (name) {
      const view = GB.views && GB.views[name];
      if (!view || typeof view.mount !== 'function') {
        console.error('Missing GB view:', name);
        return;
      }
      view.mount(document.getElementById('gb-view-' + name));
    });

    if (GB.console && typeof GB.console.mount === 'function') {
      GB.console.mount(document.getElementById('gb-console'));
    }

    const sheetEl = document.getElementById('gb-project-sheet');
    const sheetTarget = sheetEl ? sheetEl.querySelector('[data-role="target"]') : null;
    if (sheetTarget && GB.targetCard && typeof GB.targetCard.mount === 'function') GB.targetCard.mount(sheetTarget);
    if (GB.targetCard && typeof GB.targetCard.mountHeader === 'function') {
      GB.targetCard.mountHeader(document.getElementById('gb-header-selects'), document.getElementById('gb-header-alerts'));
    }
    setupTabs();
    setupHelp();
    setupProjectSheet();
    setupHeaderButtons();
    setupChangeProject();
    setupNoticeDismiss();

    if (GB.i18n && typeof GB.i18n.init === 'function') GB.i18n.init(document.getElementById('gb-root'));
    if (GB.select && typeof GB.select.init === 'function') GB.select.init(document.getElementById('gb-root'));
    if (GB.ensureCancellable) GB.ensureCancellable();
    if (GB.actions && typeof GB.actions.bootstrap === 'function') {
      GB.actions.bootstrap();
    }
    GB.set({});
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
