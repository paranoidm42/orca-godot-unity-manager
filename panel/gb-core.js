(function () {
  'use strict';

  const state = {
    session: false,
    view: 'godot',
    busy: false,
    notice: null,
    projects: [],
    resolution: null,
    projectPath: '',
    engine: null,
    enginePrompt: null,
    suggestions: [],
    manualPath: '',
    project: null,
    processes: [],
    output: [],
    logFilter: '',
    logStream: 'all',
    saved: {
      godotExecutable: '',
      adbPath: '',
      scrcpyPath: '',
      defaultProjectRoot: '',
    },
    form: {
      godotExecutable: '',
      adbPath: '',
      scrcpyPath: '',
      defaultProjectRoot: '',
      androidPackage: '',
      androidPreset: '',
      webPreset: '',
      webOutputDir: '',
      customWebBuildCmd: ''
    },
    tools: null,
    godots: null,
    backView: 'godot',
    projectConfig: null,
    saveInfo: null,
    saveSel: {},
    snapName: '',
    freshConfirm: false,
    restoreConfirm: false,
    suite: '',
    android: null,
    androidJob: null,
    androidVersion: null,
    androidOutDir: null,
    androidSerial: '',
    androidLoading: false,
    keepAwake: false,
    androidProgress: null,
    checklistOpen: null,
    web: null,
    settings: {
      godotExecutable: '',
      adbPath: '',
      scrcpyPath: '',
      defaultProjectRoot: '',
      androidPackage: '',
      androidPreset: '',
      webPreset: '',
      webOutputDir: 'build/web',
      customWebBuildCmd: '',
    }
  };

  const SETTING_NAMES = [
    { key: 'godotExecutable', label: 'Godot executable' },
    { key: 'adbPath', label: 'ADB executable' },
    { key: 'scrcpyPath', label: 'scrcpy executable' },
    { key: 'defaultProjectRoot', label: 'Default project root (optional)' },
    { key: 'androidPackage', label: 'Android package' },
    { key: 'androidPreset', label: 'Android export preset' },
    { key: 'webPreset', label: 'Web export preset' },
    { key: 'webOutputDir', label: 'Web output folder' },
    { key: 'customWebBuildCmd', label: 'Custom Web build command' }
  ];

  const SAVED_KEYS = ['godotExecutable','adbPath','scrcpyPath','defaultProjectRoot'];
  const PROJECT_KEYS = ['androidPackage','androidPreset','webPreset','webOutputDir','customWebBuildCmd'];

  const ENGINE_LABELS = { godot: 'Godot', unity: 'Unity' };
  const TABS_BY_ENGINE = { godot: ['godot', 'android', 'web', 'project-settings'], unity: ['unity', 'android', 'web', 'project-settings'] };

  function engineLabel(engine) { return ENGINE_LABELS[engine] || ''; }

  function activeEngine(state) {
    const s = state || GB.state;
    if (s.engine === 'godot' || s.engine === 'unity') return s.engine;
    const res = s.resolution;
    if (res && Array.isArray(res.projects)) {
      const active = res.projects.find(function (p) { return p && p.active && (p.engine === 'godot' || p.engine === 'unity'); })
        || res.projects.find(function (p) { return p && res.activePath && p.path === res.activePath && (p.engine === 'godot' || p.engine === 'unity'); });
      if (active) return active.engine;
    }
    return null;
  }

  function tabsForEngine(engine) {
    return (TABS_BY_ENGINE[engine] || TABS_BY_ENGINE.godot).slice();
  }

  function defaultViewForEngine(engine) {
    return engine === 'unity' ? 'unity' : 'godot';
  }

  function effectiveSettings() {
    const saved = state.saved || {};
    const tools = state.tools;
    const values = state.projectConfig && state.projectConfig.values ? state.projectConfig.values : {};
    const trim = function (value) {
      return value == null ? '' : String(value).trim();
    };
    const godotPath = tools && tools.godot ? tools.godot.path : null;
    const adbPath = tools && tools.adb ? tools.adb.path : null;
    const scrcpyPath = tools && tools.scrcpy ? tools.scrcpy.path : null;
    return {
      godotExecutable: godotPath != null ? godotPath : trim(saved.godotExecutable),
      adbPath: adbPath != null ? adbPath : trim(saved.adbPath),
      scrcpyPath: scrcpyPath != null ? scrcpyPath : trim(saved.scrcpyPath),
      defaultProjectRoot: saved.defaultProjectRoot,
      androidPackage: values.androidPackage || '',
      androidPreset: values.androidPreset || '',
      webPreset: values.webPreset || '',
      webOutputDir: values.webOutputDir || 'build/web',
      customWebBuildCmd: values.customWebBuildCmd || ''
    };
  }

  const views = {};
  let renderScheduled = false;

  function scheduleRender() {
    if (renderScheduled) return;
    renderScheduled = true;
    window.requestAnimationFrame(function () {
      renderScheduled = false;
      render();
    });
  }

  function render() {
    try {
      if (GB.shell && typeof GB.shell.update === 'function') {
        GB.shell.update(GB.state);
      }
    } catch (err) {
      console.error('[gb] render', 'shell', err);
    }

    Object.keys(views).forEach(function (name) {
      const view = views[name];
      try {
        if (view && typeof view.update === 'function') {
          view.update(GB.state);
        }
      } catch (err) {
        console.error('[gb] render', name, err);
      }
    });
  }

  function set(patch) {
    Object.assign(GB.state, patch);
    scheduleRender();
  }

  function registerView(name, view) {
    views[name] = view;
  }

  const RPC_DEFAULT_TIMEOUT_MS = 120000; // Orca's maximum
  const RPC_MAX_RETRIES = 4;
  const ACTIVITY_ATTRIBUTION_MS = 100;
  const ACTIVITY_SHOW_AFTER_MS = 300;

  function delay(ms) {
    return new Promise(function (done) { setTimeout(done, ms); });
  }

  function errorCode(err) {
    if (!err || typeof err !== 'object') return null;
    return err.code || (err.error && err.error.code) || (err.data && err.data.code) || null;
  }

  function retryAfterMs(err) {
    if (err && typeof err === 'object') {
      const value = err.retryAfterMs != null ? err.retryAfterMs
        : err.data && err.data.retryAfterMs != null ? err.data.retryAfterMs
        : err.error && err.error.retryAfterMs != null ? err.error.retryAfterMs : null;
      const n = Number(value);
      if (value != null && isFinite(n) && n >= 0) return n;
    }
    return 1000;
  }

  // Orca refuses host calls for a moment while it (re)approves a plugin; refused calls never ran, so retrying is safe.
  // A rate_limited refusal likewise never ran; wait the server-provided delay (else 1s) and retry.
  function retry(call, left) {
    return call().catch(function (err) {
      const message = err && err.message ? err.message : String(err);
      if (left > 0 && errorCode(err) === 'rate_limited') {
        return delay(retryAfterMs(err)).then(function () { return retry(call, left - 1); });
      }
      if (left > 0 && message.indexOf('current consent') >= 0) {
        return delay(1000).then(function () { return retry(call, left - 1); });
      }
      throw err instanceof Error ? err : new Error(message);
    });
  }

  // --- Activity bar: attributes RPC calls to the button click that started their chain ---

  const activity = {
    running: [], // { label, startedAt, showTimer, name, cancelling }
    lastClick: null, // { label, at }
    lastChain: null, // { label, startedAt, settledAt }
    ticker: null,
    shown: null,
    cancellable: null, // string[] from work.cancellable, once known
    cancelling: {} // name -> true after Cancel pressed (button hides, "Cancelling" shows)
  };

  function isCancellable(name) {
    return !!(name && Array.isArray(activity.cancellable) && activity.cancellable.indexOf(name) >= 0);
  }
  function isCancelling(name) { return !!(name && activity.cancelling[name]); }
  function ensureCancellable() {
    if (activity.cancellable) return;
    activity.cancellable = [];
    try {
      rpc('work.cancellable').then(function (r) {
        const names = r && (r.names || (r.data && r.data.names));
        activity.cancellable = Array.isArray(names) ? names : [];
        paintActivity();
        if (typeof set === 'function') set({});
      }, function () { activity.cancellable = []; });
    } catch (e) { activity.cancellable = []; }
  }
  function clearCancelling(name) {
    if (!name) return;
    delete activity.cancelling[name];
    activity.running.forEach(function (e) { if (e.name === name) e.cancelling = false; });
    paintActivity();
  }
  // Pressing Cancel hides the button at once and shows "Cancelling" until the work ends.
  // A refused cancel (ok false) clears the flag again and shows its message.
  function cancelWork(name) {
    if (!name || activity.cancelling[name]) return Promise.resolve(null);
    activity.cancelling[name] = true;
    activity.running.forEach(function (e) { if (e.name === name) e.cancelling = true; });
    paintActivity();
    if (typeof set === 'function') set({});
    return rpc('work.cancel', { name: name }).then(function (r) {
      if (r && r.ok === false) {
        clearCancelling(name);
        notice(r.message || ('Could not cancel ' + name), false);
        return r;
      }
      paintActivity();
      if (typeof set === 'function') set({});
      return r;
    }, function (e) {
      clearCancelling(name);
      notice(errorText(e), false);
      return null;
    });
  }
  // HTML for a build card: Cancel button, or "Cancelling" once pressed.
  function workCancelHtml(name) {
    if (!name) return '';
    if (isCancelling(name)) return '<span class="gb-small gb-muted" data-role="cancelling">Cancelling</span>';
    return '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="work-cancel" data-name="' + esc(name) + '"><span>Cancel</span></button>';
  }

  function activityLabelOf(target) {
    const el = target && typeof target.closest === 'function' ? target.closest('button, [role="button"]') : null;
    if (!el) return '';
    const text = el.textContent != null ? String(el.textContent).replace(/\s+/g, ' ').trim() : '';
    if (text) return text;
    const aria = typeof el.getAttribute === 'function' ? el.getAttribute('aria-label') : null;
    const title = typeof el.getAttribute === 'function' ? el.getAttribute('title') : null;
    return aria || title || '';
  }

  function noteButtonClick(label, now) {
    activity.lastClick = { label: String(label || ''), at: now == null ? Date.now() : now };
  }

  function onDocumentClick(event) {
    const label = activityLabelOf(event && event.target);
    if (label) noteButtonClick(label);
  }

  function activityBarEl() {
    if (typeof document === 'undefined' || !document || typeof document.getElementById !== 'function') return null;
    return document.getElementById('gb-activity');
  }

  function activityText(entry, now) {
    const secs = Math.max(0, Math.floor((now - entry.startedAt) / 1000));
    return 'Working: ' + entry.label + ' · ' + secs + 's';
  }

  function currentActivity(now) {
    const t = now == null ? Date.now() : now;
    let best = null;
    activity.running.forEach(function (entry) {
      if (t - entry.startedAt >= ACTIVITY_SHOW_AFTER_MS && (!best || entry.startedAt < best.startedAt)) best = entry;
    });
    return best;
  }

  function paintActivity() {
    const entry = currentActivity();
    activity.shown = entry;
    const el = activityBarEl();
    if (el) {
      if (!el._gbCancelAttached && typeof el.addEventListener === 'function') {
        el._gbCancelAttached = true;
        el.addEventListener('click', function (event) {
          const t = event && event.target && typeof event.target.closest === 'function' ? event.target.closest('[data-action="work-cancel"]') : null;
          if (!t) return;
          const name = (typeof t.getAttribute === 'function' && t.getAttribute('data-name')) || (t.dataset && t.dataset.name) || (entry && entry.name);
          if (name) cancelWork(name);
        });
      }
      if (entry) {
        let html = esc(activityText(entry, Date.now()));
        if (isCancellable(entry.name)) {
          html += (entry.cancelling || isCancelling(entry.name))
            ? ' <span data-role="cancelling">Cancelling</span>'
            : ' <button type="button" class="gb-btn gb-btn-ghost gb-btn-sm gb-activity-cancel" data-action="work-cancel" data-name="' + esc(entry.name) + '">Cancel</button>';
        }
        if (isCancellable(entry.name)) setHtml(el, html); else setText(el, activityText(entry, Date.now()));
        show(el, true);
      } else {
        show(el, false);
      }
    }
    if (entry && !activity.ticker) {
      const tick = function () {
        activity.ticker = null;
        paintActivity();
      };
      const elapsed = Date.now() - entry.startedAt;
      const toNextSecond = 1000 - (elapsed % 1000) || 1000;
      activity.ticker = setTimeout(tick, toNextSecond);
    } else if (!entry && activity.ticker) {
      clearTimeout(activity.ticker);
      activity.ticker = null;
    }
  }

  function beginActivity(now, name) {
    const t = now == null ? Date.now() : now;
    let label = null;
    let startedAt = t;
    if (activity.lastClick && t - activity.lastClick.at <= ACTIVITY_ATTRIBUTION_MS && activity.lastClick.label) {
      label = activity.lastClick.label;
      startedAt = activity.lastClick.at;
    } else if (activity.lastChain && t - activity.lastChain.settledAt <= ACTIVITY_ATTRIBUTION_MS) {
      label = activity.lastChain.label;
      startedAt = activity.lastChain.startedAt;
    }
    if (!label) return null;
    const entry = { label: label, startedAt: startedAt, showTimer: null, name: name || null, cancelling: isCancelling(name) };
    entry.showTimer = setTimeout(paintActivity, Math.max(0, ACTIVITY_SHOW_AFTER_MS - (t - startedAt)));
    activity.running.push(entry);
    return entry;
  }

  function endActivity(entry) {
    if (!entry) return;
    const i = activity.running.indexOf(entry);
    if (i >= 0) activity.running.splice(i, 1);
    if (entry.showTimer) clearTimeout(entry.showTimer);
    if (entry.name) delete activity.cancelling[entry.name];
    activity.lastChain = { label: entry.label, startedAt: entry.startedAt, settledAt: Date.now() };
    paintActivity();
  }

  function activityInfo() {
    const entry = currentActivity();
    return {
      visible: !!entry,
      label: entry ? entry.label : null,
      text: entry ? activityText(entry, Date.now()) : null,
      name: entry ? entry.name : null,
      cancellable: entry ? isCancellable(entry.name) : false,
      cancelling: entry ? !!(entry.cancelling || isCancelling(entry.name)) : false,
      running: activity.running.length
    };
  }

  if (typeof document !== 'undefined' && document && typeof document.addEventListener === 'function') {
    document.addEventListener('click', onDocumentClick, true);
  }

  function rpc(name, input, timeoutMs) {
    const entry = beginActivity(undefined, name);
    const result = retry(function () {
      return window.orca.plugin.request(name, input, { timeoutMs: timeoutMs ? timeoutMs : RPC_DEFAULT_TIMEOUT_MS });
    }, RPC_MAX_RETRIES);
    return result.then(function (value) {
      endActivity(entry);
      return value;
    }, function (err) {
      endActivity(entry);
      throw err;
    });
  }

  function esc(value) {
    const map = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    };
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return map[ch];
    });
  }

  function q(root, selector) {
    return root ? root.querySelector(selector) : null;
  }

  function setText(node, text) {
    if (!node) return;
    const value = text == null ? '' : String(text);
    if (window.GB && GB.i18n && typeof GB.i18n.handleSetText === 'function' && GB.i18n.handleSetText(node, value)) return;
    if (node.textContent !== value) node.textContent = value;
  }

  function setDisabled(node, disabled) {
    if (!node) return;
    const value = !!disabled;
    if (node.disabled !== value) node.disabled = value;
  }

  function show(node, visible) {
    if (!node) return;
    if (visible) node.removeAttribute('hidden');
    else node.setAttribute('hidden', '');
  }

  function setValue(input, value) {
    if (!input) return;
    if (document.activeElement === input) return;
    const valueText = value == null ? '' : String(value);
    if (input.value !== valueText) input.value = valueText;
  }

  function setChecked(input, checked) {
    if (!input) return;
    const value = !!checked;
    if (input.checked !== value) input.checked = value;
  }

  function setOptions(select, options, value) {
    if (!select) return;
    const list = Array.isArray(options) ? options : [];
    const signature = JSON.stringify(list.map(function (option) {
      return {
        value: option && option.value == null ? '' : String(option.value),
        label: option && option.label == null ? '' : String(option.label)
      };
    }));

    if (select._gbSig !== signature) {
      select._gbSig = signature;
      select.textContent = '';
      const fragment = document.createDocumentFragment();
      list.forEach(function (option) {
        const opt = document.createElement('option');
        opt.value = option && option.value == null ? '' : String(option.value);
        opt.textContent = option && option.label == null ? '' : String(option.label);
        fragment.appendChild(opt);
      });
      select.appendChild(fragment);
    }

    if (document.activeElement !== select) {
      const valueText = value == null ? '' : String(value);
      if (select.value !== valueText) select.value = valueText;
    }
  }

  function setHtml(node, html) {
    if (!node) return;
    const value = html == null ? '' : String(html);
    if (node._gbHtml !== value) {
      node.innerHTML = value;
      node._gbHtml = value;
    }
  }

  function setClass(node, className, on) {
    if (!node) return;
    node.classList.toggle(className, !!on);
  }

  const ICONS = {
    play: '<polygon points="6 3 20 12 6 21 6 3"></polygon>',
    refresh: '<path d="M21 12a9 9 0 0 1-15.5 6.4L3 16"></path><path d="M3 12a9 9 0 0 1 15.5-6.4L21 8"></path><path d="M21 3v5h-5"></path><path d="M3 21v-5h5"></path>',
    bolt: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"></path>',
    gear: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.38a2 2 0 0 0-.73-2.73l-.15-.1a2 2 0 0 1-1-1.72v-.51a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"></path><circle cx="12" cy="12" r="3"></circle>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line>',
    box: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"></path><path d="m3.3 7 8.7 5 8.7-5"></path><path d="M12 22V12"></path>',
    rocket: '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"></path><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"></path><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"></path><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"></path>',
    stop: '<rect x="5" y="5" width="14" height="14" rx="2"></rect>',
    trash: '<polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line>',
    terminal: '<polyline points="4 17 10 11 4 5"></polyline><line x1="12" y1="19" x2="20" y2="19"></line>',
    android: '<path d="M7 9a5 5 0 0 1 10 0v6a3 3 0 0 1-3 3h-4a3 3 0 0 1-3-3V9z"></path><path d="M8 3 9.5 6"></path><path d="M16 3l-1.5 3"></path><circle cx="9" cy="11" r="1"></circle><circle cx="15" cy="11" r="1"></circle>',
    globe: '<circle cx="12" cy="12" r="10"></circle><line x1="2" y1="12" x2="22" y2="12"></line><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path>',
    godot: '<rect x="4" y="5" width="16" height="14" rx="6"></rect><circle cx="9" cy="11" r="1"></circle><circle cx="15" cy="11" r="1"></circle><path d="M9 16h6"></path>',
    check: '<polyline points="20 6 9 17 4 12"></polyline>',
    info: '<circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line>',
    warn: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line>',
    copy: '<rect x="9" y="9" width="13" height="13" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>',
    eraser: '<path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"></path><path d="M22 21H7"></path><path d="m5 11 9 9"></path>',
    folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>',
    pin: '<line x1="12" y1="17" x2="12" y2="22"></line><path d="M5 17h14l-1.5-4.5a2 2 0 0 1 0-1.5L19 6H5l1.5 5a2 2 0 0 1 0 1.5L5 17z"></path>',
    search: '<circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line>',
    camera: '<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path><circle cx="12" cy="13" r="4"></circle>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"></path><circle cx="12" cy="12" r="3"></circle>',
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path>',
    server: '<rect x="2" y="2" width="20" height="8" rx="2"></rect><rect x="2" y="14" width="20" height="8" rx="2"></rect><line x1="6" y1="6" x2="6.01" y2="6"></line><line x1="6" y1="18" x2="6.01" y2="18"></line>',
    test: '<path d="M9 3h6"></path><path d="M10 3v6L5 19a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3L14 9V3"></path><path d="M7.5 15h9"></path>',
    chevron: '<polyline points="6 9 12 15 18 9"></polyline>',
    wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"></path>',
    help: '<circle cx="12" cy="12" r="10"></circle><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"></path><line x1="12" y1="17" x2="12.01" y2="17"></line>',
    phone: '<rect x="5" y="2" width="14" height="20" rx="2"></rect><line x1="12" y1="18" x2="12.01" y2="18"></line>',
    book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path>',
    sliders: '<line x1="4" y1="21" x2="4" y2="14"></line><line x1="4" y1="10" x2="4" y2="3"></line><line x1="12" y1="21" x2="12" y2="12"></line><line x1="12" y1="8" x2="12" y2="3"></line><line x1="20" y1="21" x2="20" y2="16"></line><line x1="20" y1="12" x2="20" y2="3"></line><line x1="1" y1="14" x2="7" y2="14"></line><line x1="9" y1="8" x2="15" y2="8"></line><line x1="17" y1="16" x2="23" y2="16"></line>',
    save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><polyline points="7 3 7 8 15 8"></polyline>'
  };

  function helpButton(section) {
    let id = section || 'start';
    if (id === 'devices') id = 'phones';
    return '<span class="gb-info-wrap"><button type="button" class="gb-info-btn" data-action="info" data-section="' + esc(id) + '" aria-label="What is this?" title="What is this?" aria-haspopup="true" aria-expanded="false">i</button></span>';
  }

  function icon(name) {
    const inner = ICONS[name];
    if (!inner) return '';
    return '<svg class="gb-ico" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + inner + '</svg>';
  }

  function notice(text, ok, hint) {
    const success = ok !== false;
    let resolvedHint = null;
    if (!success) {
      resolvedHint = hint || null;
      if (!resolvedHint && window.GBLogic && typeof window.GBLogic.explainFailure === 'function') {
        resolvedHint = window.GBLogic.explainFailure(text) || null;
      }
    }
    set({
      notice: {
        tone: success ? 'success' : 'danger',
        text: text,
        hint: resolvedHint
      }
    });
  }

  function warn(text) {
    set({
      notice: {
        tone: 'warning',
        text: text,
        hint: null
      }
    });
  }

  function errorText(e) {
    return e && e.message ? e.message : String(e);
  }

  function pathKey(p) {
    return String(p == null ? '' : p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  }

  function folderName(path) {
    const parts = String(path || '').split(/[\\/]+/).filter(Boolean);
    return parts[parts.length - 1] || String(path || '');
  }

  const GB = {
    state: state,
    SETTING_NAMES: SETTING_NAMES,
    SAVED_KEYS: SAVED_KEYS,
    PROJECT_KEYS: PROJECT_KEYS,
    effectiveSettings: effectiveSettings,
    engineLabel: engineLabel,
    activeEngine: activeEngine,
    tabsForEngine: tabsForEngine,
    defaultViewForEngine: defaultViewForEngine,
    ENGINE_LABELS: ENGINE_LABELS,
    set: set,
    registerView: registerView,
    views: views,
    rpc: rpc,
    retry: retry,
    noteButtonClick: noteButtonClick,
    onDocumentClick: onDocumentClick,
    activityInfo: activityInfo,
    cancelWork: cancelWork,
    clearCancelling: clearCancelling,
    isCancellable: isCancellable,
    isCancelling: isCancelling,
    workCancelHtml: workCancelHtml,
    ensureCancellable: ensureCancellable,
    paintActivity: paintActivity,
    RPC_DEFAULT_TIMEOUT_MS: RPC_DEFAULT_TIMEOUT_MS,
    esc: esc,
    q: q,
    setText: setText,
    setDisabled: setDisabled,
    show: show,
    setValue: setValue,
    setChecked: setChecked,
    setOptions: setOptions,
    setHtml: setHtml,
    setClass: setClass,
    icon: icon,
    helpButton: helpButton,
    notice: notice,
    warn: warn,
    errorText: errorText,
    pathKey: pathKey,
    folderName: folderName,
    actions: {}
  };

  window.GB = GB;
})();
