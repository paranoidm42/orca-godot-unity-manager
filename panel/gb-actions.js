(function () {
  'use strict';

  const GB = window.GB;
  let webPoll;
  let processPoll;
  let androidJobPoll;
  let androidInspectSeq = 0;

  function setNotice(text, ok = true, hint = null) {
    GB.notice(text, ok, hint);
  }

  function recompute() {
    GB.set({ settings: GB.effectiveSettings() });
  }

  function syncForm() {
    if (!GB.state.projectConfig) return;
    const form = { ...GB.state.form };
    const override = GB.state.projectConfig.override || {};
    for (const key of GB.PROJECT_KEYS) form[key] = override[key] ?? '';
    GB.set({ form: { ...GB.state.form, ...form } });
  }

  function hasRunningProcess() {
    return (GB.state.processes || []).some((p) => p && p.status === 'running');
  }

  async function refreshProcesses() {
    try {
      const result = await GB.rpc('game.processes', undefined);
      if (result && Array.isArray(result.processes)) {
        // The worker lists only running processes. Keep finished ones (test results live there) and close those that vanished.
        const live = new Set(result.processes.map((p) => p.id));
        const ended = (GB.state.processes || []).filter((p) => !live.has(p.id));
        const justEnded = ended.some((p) => p.status === 'running');
        GB.set({ processes: GBLogic.boundedProcessList([...result.processes, ...ended.map((p) => (p.status === 'running' ? { ...p, status: 'exited' } : p))]) });
        if (justEnded) await refreshSaves(); // Fresh Run and Restore stay locked until the save info says the game is gone
      }
    } catch (error) {}
    return hasRunningProcess();
  }

  function scheduleProcessPoll() {
    clearTimeout(processPoll);
    processPoll = setTimeout(async () => {
      const running = await refreshProcesses();
      if (running) scheduleProcessPoll();
      else processPoll = undefined;
    }, 3000);
  }

  function upsertProcess(process) {
    GB.set({ processes: GBLogic.upsertProcessList(GB.state.processes, process) });
    if (process && process.status === 'running') scheduleProcessPoll();
  }

  function addOutput(line) {
    const kept = !GBLogic.isGodotPerfLine(line.text);
    GB.set({ output: GBLogic.appendConsoleOutput(GB.state.output, line) });
    if (kept && GB.console) {
      GB.console.append({ ...line, text: line.text.slice(0, GBLogic.MAX_OUTPUT_LINE_LENGTH) });
    }
  }

  function clearOutput() {
    GB.set({ output: [] });
    GB.console && GB.console.rebuild();
  }

  function setChecklistOpen(open) {
    GB.set({ checklistOpen: open });
    try {
      if (window.orca.storage) {
        const result = window.orca.storage.set('setupChecklistOpen', open);
        if (result && typeof result.catch === 'function') result.catch(() => {});
      }
    } catch (error) {}
  }

  function applyWebState(state) {
    const before = GB.state.web?.job;
    GB.set({ web: state });
    const job = state.job;
    if (before?.running && job && !job.running) setNotice(job.message, job.ok, job.hint);
    clearTimeout(webPoll);
    webPoll = job?.running ? setTimeout(() => { void refreshWeb(); }, 3000) : undefined;
  }

  async function refreshBuildJob() {
    clearTimeout(androidJobPoll);
    const previous = GB.state.androidJob;
    try {
      const r = await GB.rpc('android.job');
      GB.set({ androidJob: r.job });
      if (GB.state.androidVersion === null && r.version) GB.set({ androidVersion: { ...r.version } });
      if (GB.state.androidOutDir == null && r.outputDir != null) GB.set({ androidOutDir: r.outputDir });
      if (r.job) {
        const elapsed = Math.max(0, Math.round((Date.now() - r.job.startedAt) / 1000));
        GB.set({
          androidProgress: {
            operation: r.job.artifact === 'aab' ? 'aab-export' : 'apk-build',
            status: r.job.running ? 'running' : (r.job.ok ? 'succeeded' : 'failed'),
            message: r.job.running
              ? 'Exporting… (' + elapsed + ' s; a Gradle AAB takes a few minutes)'
              : r.job.message
          }
        });
      }
      if (previous?.running && r.job && !r.job.running) setNotice(r.job.message, r.job.ok);
      androidJobPoll = r.job?.running ? setTimeout(() => { void refreshBuildJob(); }, 3000) : undefined;
    } catch (error) {
      if (previous?.running) androidJobPoll = setTimeout(() => { void refreshBuildJob(); }, 3000);
    }
  }

  async function refreshProjects() {
    try {
      const result = await GB.rpc('game.projects', undefined);
      GB.set({ projects: result.projects });
      GB.set({ projectPath: result.activePath });
      GB.set({ resolution: result });
    } catch (error) {
      setNotice(GB.errorText(error), false);
    }
  }

  async function refreshTools(rescan = false) {
    try {
      const tools = await GB.rpc('tools.detect', { rescan }, 20000);
      GB.set({ tools });
      recompute();
    } catch (error) {
      setNotice(GB.errorText(error), false);
    }
  }

  async function refreshProjectConfig() {
    try {
      const projectConfig = await GB.rpc('project.config', undefined);
      GB.set({ projectConfig });
      const suites = projectConfig.tests?.suites || [];
      const ids = suites.map((suite) => suite.id);
      if (!ids.includes(GB.state.suite)) GB.set({ suite: ids[0] || '' });
      syncForm();
      recompute();
    } catch (error) {
      setNotice(GB.errorText(error), false);
    }
  }

  async function refreshSaves() {
    try {
      const saveInfo = await GB.rpc('save.inspect', undefined);
      GB.set({ saveInfo });
      const rels = new Set((saveInfo.files || []).map((file) => file.rel));
      const saveSel = {};
      for (const rel of Object.keys(GB.state.saveSel)) {
        if (rels.has(rel)) saveSel[rel] = GB.state.saveSel[rel];
      }
      GB.set({ saveSel });
    } catch (error) {
      setNotice(GB.errorText(error), false);
    }
  }

  async function refreshProject() {
    try {
      GB.set({ project: await GB.rpc('game.inspect', undefined) });
      await Promise.all([refreshProjectConfig(), refreshSaves()]);
    } catch (error) {
      setNotice(GB.errorText(error), false);
    }
  }

  async function selectProject(path, engine) {
    GB.set({ busy: true });
    try {
      const payload = engine ? { path: path, engine: engine } : { path: path };
      const result = await GB.rpc('game.selectProject', payload);
      if (!result.ok) {
        if (Array.isArray(result.needsEngine) && result.needsEngine.length) {
          GB.set({ enginePrompt: { path: path, engines: result.needsEngine.slice() }, suggestions: [], session: false, view: 'home' });
          return false;
        }
        if (Array.isArray(result.suggestions) && result.suggestions.length) {
          GB.set({ suggestions: result.suggestions.slice(), enginePrompt: null, session: false, view: 'home' });
          return false;
        }
        throw new Error(result.message);
      }
      const chosen = result.engine === 'godot' || result.engine === 'unity' ? result.engine
        : engine === 'godot' || engine === 'unity' ? engine : null;
      // Show the new project at once; until the refresh lands, the tabs would otherwise load the old one.
      const known = ((GB.state.resolution && GB.state.resolution.projects) || []).map((p) => ({ ...p, active: GB.pathKey(p.path) === GB.pathKey(path) }));
      GB.set({ projectPath: path, enginePrompt: null, suggestions: [], resolution: { projects: known, activePath: path, branch: '' } });
      GB.set({ engine: chosen });
      // The view is chosen here only: setting it again after the refreshes threw the user back from a tab they had just opened.
      GB.set({ androidJob: null, androidVersion: null, androidOutDir: null, session: true, view: GB.defaultViewForEngine(chosen || GB.activeEngine(GB.state)) });
      setNotice(result.message);
      await refreshProjects();
      await refreshProject();
      if (!chosen) GB.set({ engine: GB.activeEngine(GB.state) });
      return true;
    } catch (error) {
      setNotice(GB.errorText(error), false);
      return false;
    } finally {
      GB.set({ busy: false });
    }
  }

  function clearEnginePrompt() { GB.set({ enginePrompt: null }); }
  function clearSuggestions() { GB.set({ suggestions: [] }); }

  async function runGodot(mode) {
    GB.set({ busy: true });
    try {
      const result = await GB.rpc('game.run', { mode });
      if (result.process) upsertProcess(result.process);
      setNotice(result.message, result.ok);
      scheduleProcessPoll();
      await refreshProject();
    } catch (error) {
      setNotice(GB.errorText(error), false);
    } finally {
      GB.set({ busy: false });
    }
  }

  async function restartGodot() {
    GB.set({ busy: true });
    try {
      const result = await GB.rpc('game.restartGodot', undefined);
      if (result.process) upsertProcess(result.process);
      setNotice(result.message, result.ok);
      scheduleProcessPoll();
    } catch (error) {
      setNotice(GB.errorText(error), false);
    } finally {
      GB.set({ busy: false });
    }
  }

  async function runTests() {
    GB.set({ busy: true });
    try {
      const result = await GB.rpc('game.test', { suite: GB.state.suite });
      if (result.process) upsertProcess(result.process);
      setNotice(result.message, result.ok);
    } catch (error) {
      setNotice(GB.errorText(error), false);
    } finally {
      GB.set({ busy: false });
    }
  }

  async function freshRun(withLogcat = false) {
    GB.set({ busy: true });
    try {
      const files = Object.keys(GB.state.saveSel).filter((rel) => GB.state.saveSel[rel]);
      const result = await GB.rpc('game.freshRun', {
        confirmed: GB.state.freshConfirm,
        files
      });
      if (result.save) GB.set({ saveInfo: result.save });
      setNotice(result.message, result.ok);
      GB.set({ freshConfirm: false });
      if (result.ok) {
        GB.set({ saveSel: {} });
        await refreshSaves();
      }
      const serial = GB.state.androidSerial;
      if (result.ok && withLogcat && !serial) {
        setNotice(`${result.message} Logcat was not started: no Android device selected.`, false);
      } else if (result.ok && withLogcat) {
        const logcat = await GB.rpc('android.logcat', { enabled: true, serial });
        if (logcat.state) GB.set({ android: logcat.state });
        setNotice(`${result.message} ${logcat.message}`, logcat.ok);
      }
    } catch (error) {
      setNotice(GB.errorText(error), false);
    } finally {
      GB.set({ busy: false });
    }
  }

  async function detectTools() {
    GB.set({ busy: true });
    try {
      await refreshTools(true);
      const tools = GB.state.tools || {};
      const shortName = (tool) => {
        const path = tool && tool.path ? String(tool.path) : '';
        if (!path) return 'not found';
        const parts = path.split(/[\\/]/);
        return parts[parts.length - 1] || path;
      };
      setNotice(`Detected: Godot ${shortName(tools.godot)}, ADB ${shortName(tools.adb)}, scrcpy ${shortName(tools.scrcpy)}.`);
    } catch (error) {
      setNotice(GB.errorText(error), false);
    } finally {
      GB.set({ busy: false });
    }
  }

  async function createSnapshot() {
    GB.set({ busy: true });
    try {
      const result = await GB.rpc('save.snapshot', { name: GB.state.snapName });
      if (result.save) GB.set({ saveInfo: result.save });
      setNotice(result.message, result.ok);
      if (result.ok) GB.set({ snapName: '' });
    } catch (error) {
      setNotice(GB.errorText(error), false);
    } finally {
      GB.set({ busy: false });
    }
  }

  async function restoreSnapshot(id, mode) {
    GB.set({ busy: true });
    try {
      const result = await GB.rpc('save.restore', { id, mode, confirmed: GB.state.restoreConfirm });
      if (result.save) GB.set({ saveInfo: result.save });
      setNotice(result.message, result.ok);
    } catch (error) {
      setNotice(GB.errorText(error), false);
    } finally {
      GB.set({ busy: false });
      GB.set({ restoreConfirm: false });
    }
  }

  async function deleteSnapshot(id) {
    GB.set({ busy: true });
    try {
      const result = await GB.rpc('save.delete', { id });
      if (result.save) GB.set({ saveInfo: result.save });
      setNotice(result.message, result.ok);
    } catch (error) {
      setNotice(GB.errorText(error), false);
    } finally {
      GB.set({ busy: false });
    }
  }

  function toggleFile(rel, on) {
    const saveSel = { ...GB.state.saveSel };
    if (on) saveSel[rel] = true;
    else delete saveSel[rel];
    GB.set({ saveSel });
  }

  function selectFiles(mode) {
    const saveSel = {};
    if (mode === 'all' && GB.state.saveInfo) {
      for (const file of GB.state.saveInfo.files) saveSel[file.rel] = true;
    }
    GB.set({ saveSel });
  }

  async function stopProcess(id) {
    try {
      const result = await GB.rpc('game.stop', { id });
      if (result && typeof result.message === 'string' && result.message.includes('No owned child process')) {
        await refreshProcesses();
        setNotice('Already stopped.', true);
      } else {
        setNotice(result.message, result.ok);
      }
      scheduleProcessPoll();
    } catch (error) {
      setNotice(GB.errorText(error), false);
      scheduleProcessPoll();
    }
  }

  async function refreshAndroid(serial = GB.state.androidSerial) {
    const seq = ++androidInspectSeq;
    GB.set({ androidLoading: true });
    void refreshBuildJob();
    try {
      const state = await GB.rpc('android.inspect', { serial });
      if (seq !== androidInspectSeq) return;
      GB.set({ android: state });
      GB.set({ androidSerial: GBLogic.reconcileAndroidDevice(state.devices, serial) });
      GB.set({ keepAwake: state.keepAwake });
    } catch (error) {
      setNotice(GB.errorText(error), false);
    } finally {
      if (seq === androidInspectSeq) GB.set({ androidLoading: false });
    }
  }

  async function refreshWeb() {
    try {
      applyWebState(await GB.rpc('web.inspect', undefined));
    } catch (error) {
      setNotice(GB.errorText(error), false);
    }
  }

  async function webAction(fn) {
    GB.set({ busy: true });
    try {
      const result = await fn();
      setNotice(result.message, result.ok, result.hint);
      if (result.state) applyWebState(result.state);
    } catch (error) {
      setNotice(GB.errorText(error), false);
      await refreshWeb();
    } finally {
      GB.set({ busy: false });
    }
  }

  async function copyWebUrl(url) {
    try {
      const result = await GB.rpc('game.copyOutput', { text: url });
      setNotice(result.ok ? `Copied ${url}` : result.message, result.ok);
    } catch (error) {
      setNotice(GB.errorText(error), false);
    }
  }

  async function openWebUrl(url) {
    if (!(window.orca.shell && window.orca.shell.openExternal)) {
      GB.notice('Opening a browser is not available here. Use Copy URL: ' + url, false);
      return;
    }
    try {
      const result = await window.orca.shell.openExternal(url);
      if (result.opened) return;
      setNotice(`Browser not opened (${result.reason ?? 'cancelled'}). Use the link above or press Copy URL: ${url}`, false);
    } catch (error) {
      setNotice(`${GB.errorText(error)} Use the link above or press Copy URL: ${url}`, false);
    }
  }

  async function androidAction(name, action) {
    GB.set({ busy: true });
    const operation = name === 'build'
      ? 'apk-build'
      : name === 'buildAab'
        ? 'aab-export'
        : name === 'install'
          ? 'apk-deploy'
          : null;
    if (operation) {
      GB.set({
        androidProgress: {
          operation,
          status: 'running',
          message: operation === 'apk-build'
            ? 'Exporting a debug APK with the configured Godot preset…'
            : operation === 'aab-export'
              ? 'Exporting an Android App Bundle with the configured Godot preset…'
              : `Installing APK on ${GB.state.androidSerial}…`
        }
      });
    }
    try {
      const result = await action();
      if (result.state) {
        GB.set({ android: result.state });
        GB.set({ androidSerial: GBLogic.reconcileAndroidDevice(result.state.devices, GB.state.androidSerial) });
        GB.set({ keepAwake: result.state.keepAwake });
      }
      setNotice(result.message, result.ok);
      // The emulator boots and adb notices it tens of seconds after Start returns; keep refreshing until it is online.
      if (operation) {
        if ((name === 'build' || name === 'buildAab') && result.ok) {
          void refreshBuildJob();
        } else {
          GB.set({
            androidProgress: {
              operation,
              status: result.ok ? 'succeeded' : 'failed',
              message: result.message
            }
          });
        }
      }
    } catch (error) {
      setNotice(GB.errorText(error), false);
      if (operation) GB.set({ androidProgress: { operation, status: 'failed', message: GB.errorText(error) } });
    } finally {
      scheduleProcessPoll(); // logcat and scrcpy are processes too
      GB.set({ busy: false });
    }
  }

  async function refreshGodots() {
    try {
      const godots = await GB.rpc('tools.godots', undefined, 20000);
      GB.set({ godots });
    } catch (error) {
      setNotice(GB.errorText(error), false);
    }
  }

  async function godotVersionOp(method, path) {
    GB.set({ busy: true });
    try {
      const result = await GB.rpc(method, { path: path || '' }, 120000);
      if (result && Array.isArray(result.items)) {
        GB.set({ godots: GB.state.godots ? { ...GB.state.godots, items: result.items } : { items: result.items, selected: '' } });
      }
      if (result && result.message) setNotice(result.message, !!result.ok);
      if (result && result.ok) await refreshTools(false);
      return result;
    } catch (error) {
      setNotice(GB.errorText(error), false);
      return null;
    } finally {
      GB.set({ busy: false });
    }
  }

  async function setProjectGodot(path) {
    GB.set({ busy: true });
    try {
      const result = await GB.rpc('project.setGodot', { path: path || '' });
      setNotice(result.message, result.ok);
      if (result.ok) {
        GB.set({ godots: GB.state.godots ? { ...GB.state.godots, selected: result.selected || '' } : GB.state.godots });
        await refreshProjectConfig();
        await refreshTools(false);
      }
    } catch (error) {
      setNotice(GB.errorText(error), false);
    } finally {
      GB.set({ busy: false });
    }
  }

  async function saveGlobalSettings() {
    GB.set({ busy: true });
    try {
      const form = GB.state.form;
      const saved = {};
      for (const key of GB.SAVED_KEYS) {
        // The Godot version list owns the default (godots.setDefault) and the
        // default project root field is gone: never write stale form values over them.
        if (key === 'godotExecutable' || key === 'defaultProjectRoot') continue;
        const value = String(form[key] ?? '').trim();
        saved[key] = value;
        await window.orca.settings.set(key, value);
      }
      GB.set({ saved });
      await refreshTools(false);
      await refreshProjectConfig();
      recompute();
      const warnings = GBLogic.settingsWarnings(GB.state.settings);
      if (warnings.length > 0) GB.warn(`Settings saved with warnings: ${warnings.join(' ')}`);
      else setNotice('Global settings saved.');
      await refreshProjects();
      await refreshProject();
      if (GB.state.android !== null || GB.state.view === 'android') await refreshAndroid();
      if (GB.state.web !== null || GB.state.view === 'web') await refreshWeb();
    } catch (error) {
      setNotice(GB.errorText(error), false);
    } finally {
      GB.set({ busy: false });
    }
  }

  async function saveProjectSettings() {
    GB.set({ busy: true });
    try {
      if (!GB.state.projectConfig?.hasProject) return;
      const form = GB.state.form;
      const r = await GB.rpc('project.saveOverride', {
        values: {
          androidPackage: String(form.androidPackage ?? '').trim(),
          androidPreset: String(form.androidPreset ?? '').trim(),
          webPreset: String(form.webPreset ?? '').trim(),
          webOutputDir: String(form.webOutputDir ?? '').trim(),
          customWebBuildCmd: String(form.customWebBuildCmd ?? '').trim()
        }
      });
      if (!r.ok) { setNotice(r.message, false); return; }
      if (r.config) GB.set({ projectConfig: r.config });
      await refreshProjectConfig();
      recompute();
      setNotice('Project settings saved.');
      await refreshProject();
      if (GB.state.android !== null || GB.state.view === 'android') await refreshAndroid();
      if (GB.state.web !== null || GB.state.view === 'web') await refreshWeb();
    } catch (error) {
      setNotice(GB.errorText(error), false);
    } finally {
      GB.set({ busy: false });
    }
  }


  async function copyConsole() {
    const visible = GBLogic.filterConsoleOutput(GB.state.output, GB.state.logFilter, GB.state.logStream)
      .slice(-GBLogic.VISIBLE_CONSOLE_LINES)
      .map((line) => `[${line.id}:${line.stream}] ${line.text}`)
      .join('\n');
    try {
      const result = await GB.rpc('game.copyOutput', { text: visible });
      setNotice(result.message, result.ok);
    } catch (error) {
      setNotice(GB.errorText(error), false);
    }
  }

  async function bootstrap() {
    try {
      window.orca.plugin.on('game.output', addOutput);
    } catch (error) {}
    try {
      window.orca.plugin.on('game.process', upsertProcess);
    } catch (error) {}


    try {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') void refreshProjects().then(refreshProject);
      });
    } catch (error) {}

    try {
      const storedChecklistOpen = await window.orca.storage.get('setupChecklistOpen');
      if (typeof storedChecklistOpen === 'boolean') GB.set({ checklistOpen: storedChecklistOpen });
    } catch (error) {}

    try {
      const [storedSettings, processes] = await Promise.all([
        GB.retry(() => window.orca.settings.get(), 4),
        GB.rpc('game.processes', undefined)
      ]);
      const saved = {};
      for (const key of GB.SAVED_KEYS) {
        const raw = storedSettings[key];
        saved[key] = typeof raw === 'string' ? raw : '';
      }

      GB.set({ saved, form: { ...GB.state.form, ...saved } });
      GB.set({ processes: GBLogic.boundedProcessList(processes.processes) });
    } catch (error) {
      setNotice(GB.errorText(error), false);
    }

    void refreshTools(false);
    void refreshAndroid();
    void (async function () {
      void refreshProject();
      await refreshProjects();
      const resolution = GB.state.resolution;
      const activePath = resolution && resolution.activePath;
      const projects = resolution && Array.isArray(resolution.projects) ? resolution.projects : [];
      const hasProjectFile = projects.some(function (project) {
        return project && project.path === activePath && project.hasProjectFile;
      });
      if (activePath && hasProjectFile) { const eng = GB.activeEngine ? GB.activeEngine(GB.state) : null; const v = GB.defaultViewForEngine(eng); GB.set(['devices', 'settings'].includes(GB.state.view) ? { session: true, engine: eng, backView: v } : { session: true, engine: eng, view: v }); }
    })();
  }

  GB.actions = {
    refreshProjects,
    refreshProject,
    refreshTools,
    refreshProjectConfig,
    refreshSaves,
    detectTools,
    selectProject,
    clearEnginePrompt,
    clearSuggestions,
    runGodot,
    restartGodot,
    restartGles3: restartGodot,
    runTests,
    freshRun,
    createSnapshot,
    restoreSnapshot,
    deleteSnapshot,
    toggleFile,
    selectFiles,
    stopProcess,
    refreshProcesses,
    refreshAndroid,
    refreshWeb,
    webAction,
    copyWebUrl,
    openWebUrl,
    androidAction,
    saveGlobalSettings,
    saveProjectSettings,
    refreshGodots,
    godotVersionOp,
    setProjectGodot,
    copyConsole,
    setChecklistOpen,
    upsertProcess,
    addOutput,
    clearOutput,
    bootstrap
  };
})();
