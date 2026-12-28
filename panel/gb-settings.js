(function () {
  'use strict';

  let rootEl = null;
  let godotTemplatesCard = null;
  let unityModulesCard = null;

  const TOOL_KEYS = {
    adbPath: 'adb',
    scrcpyPath: 'scrcpy'
  };

  const PROJECT_KEYS = ['androidPackage', 'androidPreset', 'webPreset', 'webOutputDir', 'customWebBuildCmd'];

  const LABEL_FALLBACKS = {
    scrcpyPath: 'scrcpy executable',
    androidPackage: 'Android package',
    androidPreset: 'Android export preset',
    webPreset: 'Web export preset',
    webOutputDir: 'Web output directory',
    customWebBuildCmd: 'Custom web build command'
  };

  function settingLabel(key) {
    const item = (GB.SETTING_NAMES || []).find((entry) => entry.key === key);
    return item ? item.label : (LABEL_FALLBACKS[key] || key);
  }

  function settingHelp(key) {
    return (GBLogic.SETTING_HELP || {})[key] || '';
  }

  function fieldHtml(key, options) {
    const opts = options || {};
    const id = `gb-set-${key}`;
    const label = settingLabel(key);
    const help = settingHelp(key);
    const badge = opts.badge === false
      ? ''
      : `<span class="gb-badge" data-role="badge-${GB.esc(key)}"></span>`;
    const placeholder = opts.placeholder == null
      ? ''
      : ` placeholder="${GB.esc(opts.placeholder)}"`;
    const list = opts.list
      ? ` list="${GB.esc(opts.list)}"`
      : '';
    const path = opts.path === false
      ? ''
      : `<div class="gb-toolpath" data-role="path-${GB.esc(key)}"></div>`;
    const browse = opts.browse
      ? `<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="browse" data-key="${GB.esc(key)}"${opts.browse === 'folder' ? ' data-folder="1"' : ''}>Browse…</button>`
      : '';
    const warn = opts.warn || '';
    return `<div class="gb-field"><div class="gb-fieldhead"><label class="gb-field-label" for="${GB.esc(id)}">${GB.esc(label)}</label>${badge}</div><div class="gb-row"><input id="${GB.esc(id)}" class="gb-input gb-mono gb-grow" data-key="${GB.esc(key)}" spellcheck="false" autocomplete="off"${placeholder}${list}>${browse}</div>${path}<div class="gb-field-help">${GB.esc(help)}</div>${warn}</div>`;
  }

  function setBadge(node, label, className) {
    if (!node) return;
    GB.setText(node, label);
    node.className = 'gb-badge' + (className ? ' ' + className : '');
  }

  function autoPlaceholder(key, projectConfig) {
    const discovered = projectConfig && projectConfig.discovered ? projectConfig.discovered : {};
    const values = projectConfig && projectConfig.values ? projectConfig.values : {};
    const sources = projectConfig && projectConfig.sources ? projectConfig.sources : {};
    let value = '';

    if (Object.prototype.hasOwnProperty.call(discovered, key)) {
      value = discovered[key];
    } else if (sources[key] !== 'override') {
      value = values[key];
    }

    if (key === 'webOutputDir' && (value == null || value === '')) value = 'build/web';
    if (key === 'customWebBuildCmd' && (value == null || value === '')) value = 'optional, e.g. bash tools/web_build.sh';

    return value == null ? '' : String(value);
  }

  // Shared field helpers for the project-settings view (single source).
  GB.settingsFields = { fieldHtml, setBadge, autoPlaceholder, PROJECT_KEYS };

  // Browse fills the field only; nothing is saved or detected until Save Settings.
  async function browseIntoField(btn) {
    const key = btn.getAttribute('data-key');
    const kind = btn.getAttribute('data-kind');
    const isFolder = btn.getAttribute('data-folder') === '1' || !kind;
    try {
      const res = isFolder
        ? await GB.rpc('game.pickFolder', undefined, 120000)
        : await GB.rpc('game.pickFile', { kind: kind }, 120000);
      if (!res || !res.ok || !res.path || !key) return;
      GB.set({ form: { ...(GB.state.form || {}), [key]: res.path } });
      const input = rootEl.querySelector(`input[data-key="${key}"]`);
      if (input) GB.setValue(input, res.path);
    } catch (error) {
      GB.notice(GB.errorText(error), false);
    }
  }

  function godotBaseName(path) {
    const parts = String(path || '').split(/[\\/]/).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : String(path || '');
  }

  function godotItems(state) {
    const g = state && state.godots;
    if (Array.isArray(g)) return g;
    return g && Array.isArray(g.items) ? g.items : [];
  }

  function godotLabel(item) {
    const version = item && item.version ? String(item.version) : '';
    return version || godotBaseName(item && item.path);
  }

  function renderGodotVersions(state) {
    const host = rootEl && rootEl.querySelector('[data-role="godot-versions"]');
    if (!host) return;
    const busy = !!(state && state.busy);
    const dis = busy ? ' disabled' : '';
    let h = '<div class="gb-fieldhead"><span class="gb-field-label">Godot versions</span></div>';
    const items = godotItems(state);
    if (!items.length) {
      h += '<div class="gb-small gb-muted">No Godot versions found.</div>';
    }
    for (const item of items) {
      if (!item || !item.path) continue;
      const isDefault = !!item.default;
      h += '<div class="gb-row gb-wrap gb-tool-row" data-role="godot-version-row">'
        + '<div class="gb-grow"><div>' + GB.esc(godotLabel(item)) + '</div>'
        + '<div class="gb-small gb-muted gb-trunc" title="' + GB.esc(item.path) + '">' + GB.esc(item.path) + '</div></div>';
      if (isDefault) h += '<span class="gb-badge gb-badge-ok">Default</span>';
      else h += '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="godot-make-default" data-path="' + GB.esc(item.path) + '"' + dis + '>Make default</button>';
      if (item.added && !isDefault) {
        h += '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="godot-remove" data-path="' + GB.esc(item.path) + '"' + dis + '>Remove</button>';
      }
      h += '</div>';
    }
    h += '<div class="gb-row gb-wrap">'
      + '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="godot-add-file"' + dis + '>Add version...</button>'
      + '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="godot-add-folder"' + dis + '>Add folder...</button>'
      + '</div>';
    GB.setHtml(host, h);
  }

  async function addGodotFromPicker(folder) {
    try {
      const res = folder
        ? await GB.rpc('game.pickFolder', undefined, 120000)
        : await GB.rpc('game.pickFile', { kind: 'godot' }, 120000);
      if (!res || !res.ok || !res.path) return;
      await GB.actions.godotVersionOp('godots.add', res.path);
    } catch (error) {
      GB.notice(GB.errorText(error), false);
    }
  }

  function mount(root) {
    rootEl = root;

    root.innerHTML = [
      '<div class="gb-row gb-row-between">',
      '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="back">← Back</button>',
      '<div class="gb-card-title">' + GB.icon('gear') + GB.helpButton('global-settings') + '<span>Global settings</span><span class="gb-row" data-role="language-buttons"><button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="language" data-lang="tr" data-no-i18n aria-pressed="false">TR</button><span aria-hidden="true">|</span><button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="language" data-lang="en" data-no-i18n aria-pressed="true">EN</button></span></div>',
      '<span data-role="global-summary" class="gb-badge gb-badge-warn"></span>',
      '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="detect">' + GB.icon('search') + '<span>Auto-Detect</span></button>',
      '</div>',
      '<div class="gb-card-sub">This computer only. Each tool appears once; a path you type or browse into a field is kept until you press Save Settings.</div>',

      '<div class="gb-card">',
      '<div class="gb-card-head"><div class="gb-card-title">' + GB.icon('wrench') + GB.helpButton('general') + '<span>General</span>' + '</div></div>',
      '<div data-role="prereqs-general"></div>',
      '</div>',

      '<div class="gb-card">',
      '<div class="gb-card-head"><div class="gb-card-title">' + GB.icon('godot') + GB.helpButton('godot-tools') + '<span>Godot</span>' + '</div></div>',
      '<div data-role="prereqs-godot"></div>',
      '<div data-role="godot-versions"></div>',
      '<div data-role="godot-templates"></div>',
      '</div>',

      '<div class="gb-card">',
      '<div class="gb-card-head"><div class="gb-card-title">' + GB.icon('box') + GB.helpButton('unity-tools') + '<span>Unity</span>' + '</div></div>',
      '<div data-role="prereqs-unity"></div>',
      '<div data-role="unity-modules"></div>',
      '</div>',

      '<div class="gb-row gb-row-end">',
      '<button type="button" class="gb-btn gb-btn-primary" data-action="save">' + GB.icon('save') + '<span>Save Settings</span></button>',
      '</div>'
    ].join('');

    if (GB.prereqsCard) {
      GB.prereqsCard.mount(rootEl.querySelector('[data-role="prereqs-general"]'), { group: 'general' });
      GB.prereqsCard.mount(rootEl.querySelector('[data-role="prereqs-godot"]'), { group: 'godot' });
      GB.prereqsCard.mount(rootEl.querySelector('[data-role="prereqs-unity"]'), { group: 'unity' });
    }
    if (GB.godotRequirementsCard) godotTemplatesCard = GB.godotRequirementsCard.mount(rootEl.querySelector('[data-role="godot-templates"]'), { global: true });
    if (GB.unityModulesCard) unityModulesCard = GB.unityModulesCard.mount(rootEl.querySelector('[data-role="unity-modules"]'), { global: true });

    root.addEventListener('input', (event) => {
      const input = event.target && event.target.closest ? event.target.closest('input[data-key]') : null;
      if (!input || !root.contains(input)) return;
      const key = input.getAttribute('data-key');
      if (!key) return;

      GB.set({ form: { ...(GB.state.form || {}), [key]: input.value } });
    });

    // Language is switched from the TR | EN buttons on the title row (click handler below).

    root.addEventListener('click', (event) => {
      const target = event.target && event.target.closest ? event.target : null;
      if (!target || !root.contains(target)) return;

      const back = target.closest('[data-action="back"]');
      if (back) {
        if (GB.shell && typeof GB.shell.goBack === 'function') GB.shell.goBack();
        return;
      }

      const detect = target.closest('[data-action="detect"]');
      if (detect) {
        GB.actions.detectTools();
        return;
      }

      const langBtn = target.closest('[data-action="language"]');
      if (langBtn) {
        const lang = langBtn.getAttribute('data-lang');
        if ((lang === 'tr' || lang === 'en') && GB.i18n && typeof GB.i18n.setLanguage === 'function') GB.i18n.setLanguage(lang);
        return;
      }
      const gvAddFile = target.closest('[data-action="godot-add-file"]');
      if (gvAddFile) { addGodotFromPicker(false); return; }
      const gvAddFolder = target.closest('[data-action="godot-add-folder"]');
      if (gvAddFolder) { addGodotFromPicker(true); return; }
      const gvDefault = target.closest('[data-action="godot-make-default"]');
      if (gvDefault) { GB.actions.godotVersionOp('godots.setDefault', gvDefault.getAttribute('data-path') || ''); return; }
      const gvRemove = target.closest('[data-action="godot-remove"]');
      if (gvRemove) { GB.actions.godotVersionOp('godots.remove', gvRemove.getAttribute('data-path') || ''); return; }

      const browse = target.closest('[data-action="browse"]');
      if (browse) {
        browseIntoField(browse);
        return;
      }

      const save = target.closest('[data-action="save"]');
      if (save) {
        GB.actions.saveGlobalSettings();
      }
    });
  }

  function update(state) {
    if (!rootEl) return;

    const form = state.form || {};
    const tools = state.tools || null;
    const busy = !!state.busy;

    rootEl.querySelectorAll('input[data-key]').forEach((input) => {
      const key = input.getAttribute('data-key');
      if (key) GB.setValue(input, form[key] == null ? '' : form[key]);
    });

    Object.keys(TOOL_KEYS).forEach((key) => {
      const tool = TOOL_KEYS[key];
      const info = tools && tools[tool] ? tools[tool] : null;
      const input = rootEl.querySelector(`input[data-key="${key}"]`);
      if (input) input.placeholder = (info && info.detected) || 'Not detected';

      let label = '';
      let className = '';
      if (info) {
        if (info.source === 'configured') {
          label = 'Manual';
          className = 'gb-badge-info';
        } else if (info.source === 'detected') {
          label = 'Auto';
          className = 'gb-badge-ok';
        } else {
          label = 'Not found';
          className = 'gb-badge-danger';
        }

        if (info.path && info.exists === false) {
          label = 'Missing';
          className = 'gb-badge-warn';
        }
      }

      setBadge(rootEl.querySelector(`[data-role="badge-${key}"]`), label, className);
      GB.setText(
        rootEl.querySelector(`[data-role="path-${key}"]`),
        info && info.path ? `Using: ${info.path}` : ''
      );
    });

    const currentLang = GB.i18n && typeof GB.i18n.language === 'function' ? GB.i18n.language() : 'en';
    rootEl.querySelectorAll('[data-action="language"]').forEach((btn) => {
      const pressed = btn.getAttribute('data-lang') === currentLang ? 'true' : 'false';
      if (btn.getAttribute('aria-pressed') !== pressed) btn.setAttribute('aria-pressed', pressed);
      GB.setClass(btn, 'gb-btn-primary', pressed === 'true');
    });

    GB.setDisabled(rootEl.querySelector('[data-action="detect"]'), busy);
    GB.setDisabled(rootEl.querySelector('[data-action="save"]'), busy);

    const items = GB.prereqsCard && GB.prereqsCard.getItems ? GB.prereqsCard.getItems() : [];
    const summary = GBLogic.globalToolSummary(items);
    const summaryEl = rootEl.querySelector('[data-role="global-summary"]');
    GB.setText(summaryEl, summary);
    GB.setClass(summaryEl, 'gb-badge-ok', summary === 'All ready');
    GB.setClass(summaryEl, 'gb-badge-warn', summary !== 'All ready');

    renderGodotVersions(state);
    if (!state.godots && GB.actions && GB.actions.refreshGodots) GB.actions.refreshGodots();
    if (godotTemplatesCard) godotTemplatesCard.update(state);
    if (unityModulesCard) unityModulesCard.update(state);
  }

  GB.registerView('settings', { mount, update });
})();
