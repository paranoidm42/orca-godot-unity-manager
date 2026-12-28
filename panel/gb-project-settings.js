(function () {
  'use strict';

  let rootEl = null;
  let unityModulesCard = null;
  let godotRequirementsCard = null;
  let unityPlayer = null;
  let unityPlayerFor = null;
  let unityVersion = '';
  const F = () => GB.settingsFields;
  const PROJECT_KEYS = () => F().PROJECT_KEYS;

  function mount(root) {
    rootEl = root;
    const { fieldHtml } = F();

    root.innerHTML = [
      '<div class="gb-stack">',
      '<div class="gb-card" data-role="project-card">',
      '<div class="gb-card-head">',
      '<div class="gb-card-title"><span data-role="icon-godot">' + GB.icon('godot') + '</span><span data-role="icon-unity" hidden>' + GB.icon('box') + '</span>' + GB.helpButton('project') + '<span>Project</span></div>',
      '</div>',
      '<div data-role="godot-fields">',
      '<div class="gb-card-sub">Detected from project.godot and export_presets.cfg. Leave a field empty to use the auto value; a value you type is saved to .godot-builder.json in the project.</div>',
      '<div class="gb-callout gb-callout-warning" data-role="project-warning" hidden>Open a Godot project first to see its settings.</div>',
      '<div class="gb-kv" data-role="project-appname-row" hidden><span class="gb-kv-key">App name</span><span class="gb-kv-val" data-role="project-appname"></span></div>',
      '<div class="gb-field"><div class="gb-fieldhead"><label class="gb-field-label" for="gb-set-godotVersion">Godot version</label></div>',
      '<select id="gb-set-godotVersion" class="gb-input gb-mono" data-role="godot-version"></select>',
      '<div class="gb-field-help">Executable used for this project only. "Global default" uses the path from Global settings.</div></div>',
      fieldHtml('androidPackage'),
      fieldHtml('androidPreset', { list: 'gb-dl-android' }),
      fieldHtml('webPreset', { list: 'gb-dl-web' }),
      fieldHtml('webOutputDir'),
      fieldHtml('customWebBuildCmd'),
      '<datalist id="gb-dl-android"></datalist>',
      '<datalist id="gb-dl-web"></datalist>',
      '<div class="gb-callout gb-callout-danger" data-role="override-error" hidden></div>',
      '<div class="gb-row gb-row-end">',
      '<button type="button" class="gb-btn gb-btn-primary" data-action="save">' + GB.icon('save') + '<span>Save Project Settings</span></button>',
      '</div>',
      '</div>',
      '<div data-role="unity-fields" hidden>',
      '<div class="gb-kv"><span class="gb-kv-key">Engine version</span><span class="gb-kv-val" data-role="unity-version">—</span></div>',
      '<div class="gb-kv"><span class="gb-kv-key">App name</span><span class="gb-kv-val" data-role="unity-appname">—</span></div>',
      '<div class="gb-kv"><span class="gb-kv-key">Android package</span><span class="gb-kv-val" data-role="unity-package">—</span></div>',
      '<div class="gb-kv"><span class="gb-kv-key">Version</span><span class="gb-kv-val" data-role="unity-versioncode">—</span></div>',
      '<div class="gb-kv"><span class="gb-kv-key">Web compression</span><span class="gb-kv-val" data-role="unity-web">—</span></div>',
      '<div class="gb-card-sub">Change in Unity: Player Settings</div>',
      '</div>',
      '</div>',
      '<div data-role="godot-requirements"></div>',
      '<div data-role="unity-modules"></div>',
      '<div class="gb-small">Tools for this computer: <button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="open-global-settings">Global settings</button></div>',
      '</div>'
    ].join('');

    if (GB.unityModulesCard) unityModulesCard = GB.unityModulesCard.mount(root.querySelector('[data-role="unity-modules"]'));
    if (GB.godotRequirementsCard) godotRequirementsCard = GB.godotRequirementsCard.mount(root.querySelector('[data-role="godot-requirements"]'));

    root.addEventListener('input', (event) => {
      const input = event.target && event.target.closest ? event.target.closest('input[data-key]') : null;
      if (!input || !root.contains(input)) return;
      const key = input.getAttribute('data-key');
      if (!key) return;
      GB.set({ form: { ...(GB.state.form || {}), [key]: input.value } });
    });

    root.addEventListener('change', (event) => {
      const select = event.target && event.target.closest ? event.target.closest('[data-role="godot-version"]') : null;
      if (!select || !root.contains(select)) return;
      GB.actions.setProjectGodot(select.value || '');
    });

    root.addEventListener('click', (event) => {
      const target = event.target && event.target.closest ? event.target : null;
      if (!target || !root.contains(target)) return;
      if (target.closest('[data-action="back"]')) {
        if (GB.shell && typeof GB.shell.goBack === 'function') GB.shell.goBack();
        return;
      }
      if (target.closest('[data-action="save"]')) GB.actions.saveProjectSettings();
      if (target.closest('[data-action="open-global-settings"]') && GB.shell && typeof GB.shell.openGlobalSettings === 'function') GB.shell.openGlobalSettings();
    });
  }

  function activeRoot(state) {
    return (state && state.resolution && state.resolution.activePath) || (state && (state.projectPath || state.root)) || '';
  }

  function loadUnityPlayer(state) {
    const rootPath = activeRoot(state);
    if (unityPlayerFor === rootPath) return;
    unityPlayerFor = rootPath; unityPlayer = null; unityVersion = '';
    const input = rootPath ? { root: rootPath } : undefined;
    GB.rpc('unity.player', input).then((r) => {
      if (unityPlayerFor !== rootPath) return;
      unityPlayer = r && r.player != null ? r.player : null;
      paintUnityPlayer();
    }).catch(() => {});
    GB.rpc('unity.inspect', input).then((r) => {
      if (unityPlayerFor !== rootPath) return;
      const d = r && r.data != null ? r.data : r;
      unityVersion = d && d.version ? String(d.version) : '';
      paintUnityPlayer();
    }).catch(() => {});
  }

  function paintUnityPlayer() {
    if (!rootEl) return;
    const p = unityPlayer || {};
    const dash = (v) => (v == null || v === '' ? '—' : String(v));
    GB.setText(rootEl.querySelector('[data-role="unity-version"]'), dash(unityVersion));
    GB.setText(rootEl.querySelector('[data-role="unity-appname"]'), dash(p.productName));
    GB.setText(rootEl.querySelector('[data-role="unity-package"]'), dash(p.androidPackage));
    GB.setText(rootEl.querySelector('[data-role="unity-versioncode"]'), dash(p.bundleVersion ? p.bundleVersion + (p.versionCode ? ' (' + p.versionCode + ')' : '') : ''));
    GB.setText(rootEl.querySelector('[data-role="unity-web"]'), dash(p.webCompression));
  }

  function update(state) {
    if (!rootEl) return;
    const { setBadge, autoPlaceholder } = F();
    const isUnity = GB.activeEngine ? GB.activeEngine(state) === 'unity' : false;
    const godotFields = rootEl.querySelector('[data-role="godot-fields"]');
    if (godotFields) GB.show(godotFields, !isUnity);
    const godotReqHost = rootEl.querySelector('[data-role="godot-requirements"]');
    if (godotReqHost) GB.show(godotReqHost, !isUnity);
    const unityHost = rootEl.querySelector('[data-role="unity-modules"]');
    if (unityHost) GB.show(unityHost, isUnity);
    rootEl.querySelectorAll('[data-role="icon-godot"]').forEach((el) => GB.show(el, !isUnity));
    rootEl.querySelectorAll('[data-role="icon-unity"]').forEach((el) => GB.show(el, isUnity));
    if (unityModulesCard) unityModulesCard.update(state);
    if (!isUnity && godotRequirementsCard) godotRequirementsCard.update(state);
    const unityFields = rootEl.querySelector('[data-role="unity-fields"]');
    if (unityFields) GB.show(unityFields, isUnity);
    if (isUnity) { loadUnityPlayer(state); paintUnityPlayer(); return; }
    const form = state.form || {};
    const projectConfig = state.projectConfig || null;
    const hasProject = !!(projectConfig && projectConfig.hasProject);
    const busy = !!state.busy;

    rootEl.querySelectorAll('input[data-key]').forEach((input) => {
      const key = input.getAttribute('data-key');
      if (key) GB.setValue(input, form[key] == null ? '' : form[key]);
    });

    const values = projectConfig && projectConfig.values ? projectConfig.values : {};
    const sources = projectConfig && projectConfig.sources ? projectConfig.sources : {};

    PROJECT_KEYS().forEach((key) => {
      const input = rootEl.querySelector(`input[data-key="${key}"]`);
      if (input) {
        GB.setDisabled(input, !hasProject);
        input.placeholder = hasProject ? autoPlaceholder(key, projectConfig) : '';
      }
      let label = '';
      let className = '';
      if (hasProject) {
        if (sources[key] === 'override') { label = 'Override'; className = 'gb-badge-info'; }
        else if (sources[key] === 'auto') { label = 'Auto'; className = 'gb-badge-ok'; }
        else if (sources[key] === 'legacy') { label = 'Legacy'; className = 'gb-badge-neutral'; }
        else if (sources[key] === 'default') { label = 'Default'; className = 'gb-badge-neutral'; }
      }
      setBadge(rootEl.querySelector(`[data-role="badge-${key}"]`), label, className);
      const value = values[key] == null ? '' : String(values[key]);
      GB.setText(rootEl.querySelector(`[data-role="path-${key}"]`), hasProject && value ? `Using: ${value}` : '');
    });

    GB.show(rootEl.querySelector('[data-role="project-warning"]'), !hasProject);
    GB.show(rootEl.querySelector('[data-role="project-appname-row"]'), hasProject);
    GB.setText(rootEl.querySelector('[data-role="project-appname"]'), hasProject ? (values.appName || 'unknown') : '');

    const overrideError = projectConfig && projectConfig.overrideError ? String(projectConfig.overrideError) : '';
    const overrideErrorEl = rootEl.querySelector('[data-role="override-error"]');
    GB.setText(overrideErrorEl, overrideError);
    GB.show(overrideErrorEl, Boolean(overrideError));

    const presets = projectConfig && Array.isArray(projectConfig.presets) ? projectConfig.presets : [];
    const presetOptions = (platform) => presets
      .filter((preset) => preset && String(preset.platform).toLowerCase() === platform)
      .map((preset) => `<option value="${GB.esc(preset.name)}"></option>`)
      .join('');
    GB.setHtml(rootEl.querySelector('#gb-dl-android'), presetOptions('android'));
    GB.setHtml(rootEl.querySelector('#gb-dl-web'), presetOptions('web'));

    // Godot version select: tools.godots { items:[{path,version}], selected }; first option = global default.
    const godots = state.godots || null;
    const items = godots && Array.isArray(godots.items) ? godots.items : [];
    const options = [{ value: '', label: 'Global default' }].concat(items.map((item) => ({
      value: item && item.path ? item.path : '',
      label: (item && item.version ? item.version + ' — ' : '') + (item && item.path ? (item.version ? item.path : (String(item.path).split(/[\\/]/).filter(Boolean).pop() || item.path)) : '')
    })));
    const select = rootEl.querySelector('[data-role="godot-version"]');
    GB.setOptions(select, options, godots && godots.selected ? godots.selected : '');
    GB.setDisabled(select, !hasProject || busy);

    GB.setDisabled(rootEl.querySelector('[data-action="save"]'), busy || !hasProject);
  }

  GB.registerView('project-settings', { mount, update });
})();
