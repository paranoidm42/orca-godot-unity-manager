(function (root) {
  'use strict';

  const PACKAGE_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;

  function isValidTarget(target) {
    const t = target.trim();
    return t.length > 0 && /^(?!-)[^\s\x00-\x1f]+$/.test(t);
  }

  const FAILURES = [
    [/Permission denied \(publickey/i, 'SSH key rejected', 'The remote host refused this user/key (Permission denied (publickey)).', 'SSH rejected this user/key; set Remote SSH target to user@host and make sure your key is authorised on the host (~/.ssh/authorized_keys).'],
    [/Host key verification failed/i, 'Unknown SSH host key', 'SSH does not trust this host key yet and BatchMode cannot ask.', 'Connect once from a terminal (ssh user@host) and accept the host key, then retry.'],
    [/Connection timed out|Operation timed out|Command timed out/i, 'SSH connection timed out', 'The host did not answer within the timeout.', 'Check the host address, your network or VPN, and that sshd runs on the remote machine.'],
    [/Connection refused/i, 'SSH connection refused', 'The host is up but nothing accepted the SSH connection.', 'Start sshd on the remote machine or check the SSH port.'],
    [/No route to host|Could not resolve hostname|Name or service not known|Network is unreachable/i, 'Host unreachable', 'Your machine cannot reach this host.', 'Check the host name or IP in Remote SSH target and your network or VPN.'],
    [/adb(\.exe)?['"]?\s*(ENOENT|not found|is not recognized)|spawn \S*adb\S* ENOENT|ENOENT.*adb/i, 'ADB not found', 'The local adb executable could not be started.', 'Press Auto-Detect Tools in Global settings or set the ADB path.'],
    [/unauthorized/i, 'Device unauthorized', 'The device has not accepted this computer for USB debugging.', 'Accept the debugging prompt on the device, or run adb kill-server and reconnect.'],
    [/no devices\/emulators found|device not found|device offline|No connected Android device|is no longer connected/i, 'No device online', 'ADB has no online device to talk to.', 'Connect a device or start an emulator, then press Refresh devices.'],
    [/No export template found|export templates? (are )?(not found|missing)|Cannot find (the )?export template|Template file not found/i, 'Godot export templates missing', 'Godot cannot export this platform without the export templates for this Godot version.', 'In Godot open Editor > Manage Export Templates, press Download and Install, then build again.'],
    [/Invalid export preset name|Export preset .* not found|Unknown export preset/i, 'Export preset not found', 'Godot has no export preset with the configured name.', 'In Godot open Project > Export and add the preset (or fix the preset name in the Project tab), then build again.']
  ];

  function explainFailure(raw) {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    for (const [re, title, what, todo] of FAILURES) {
      if (re.test(trimmed)) return { title, what, todo, raw: trimmed.slice(0, 2000) };
    }
    return null;
  }

  function trimSettings(settings) {
    return {
      godotExecutable: settings.godotExecutable.trim(),
      adbPath: settings.adbPath.trim(),
      scrcpyPath: settings.scrcpyPath.trim(),
      defaultProjectRoot: settings.defaultProjectRoot.trim(),
      androidPackage: settings.androidPackage.trim(),
      androidPreset: settings.androidPreset.trim(),
      webPreset: settings.webPreset.trim(),
      webOutputDir: settings.webOutputDir.trim(),
      customWebBuildCmd: settings.customWebBuildCmd.trim()
    };
  }

  function setupChecklist(settings, state) {
    const s = trimSettings(settings);
    const pkg = s.androidPackage;
    const preset = s.androidPreset;
    const rows = [
      {
        id: 'godot',
        label: 'Godot executable',
        status: state?.godotFound === true ? 'ok' : state?.godotFound === false ? 'action' : 'info',
        detail: state?.godotFound === true ? 'Found.' : state?.godotFound === false ? 'Not found. Install Godot 4 (godotengine.org/download), then press Auto-Detect Tools in Global settings or set the Godot path.' : 'Not checked yet; press Check.'
      },
      {
        id: 'preset',
        label: 'Godot Android export preset',
        status: preset ? 'ok' : 'action',
        detail: preset ? preset : 'No Android export preset found. In Godot: Project > Export > Add > Android; install the export templates and set the Android SDK and JDK paths in Editor Settings.'
      },
      {
        id: 'package',
        label: 'Package name',
        status: PACKAGE_RE.test(pkg) ? 'ok' : 'action',
        detail: PACKAGE_RE.test(pkg) ? pkg : 'No Android package found. Add package/unique_name to the Android export preset or set it in the Project tab (e.g. com.example.game).'
      },
      {
        id: 'adb',
        label: 'ADB executable',
        status: state?.adbFound === true ? 'ok' : state?.adbFound === false ? 'action' : 'info',
        detail: state?.adbFound === true ? 'Found.' : state?.adbFound === false ? 'Not found. Install Android SDK Platform-Tools (developer.android.com/tools/releases/platform-tools), then press Auto-Detect Tools in Global settings or set the ADB path.' : 'Not checked yet; press Check.'
      },
      {
        id: 'device',
        label: 'Android device',
        status: state ? (state.connected ? 'ok' : 'action') : 'info',
        detail: state?.connected ? 'Connected.' : state ? 'No online device. Connect a device by USB (enable USB debugging) or start an emulator, then press Check.' : 'Not checked yet; press Check.'
      }
    ];

    return rows;
  }

  const GLOBAL_TOOL_FALLBACK_GROUPS = {
    git: 'general', ssh: 'general', adb: 'general', scrcpy: 'general', mutagen: 'general',
    godot: 'godot', jdk: 'godot', androidSdk: 'godot', unityCli: 'unity'
  };

  function globalToolGroups(items) {
    const groups = { general: [], godot: [], unity: [] };
    const seen = new Set();
    for (const item of items || []) {
      if (!item || !item.id || seen.has(item.id)) continue;
      seen.add(item.id);
      const group = groups[item.group] ? item.group : (GLOBAL_TOOL_FALLBACK_GROUPS[item.id] || 'general');
      groups[group].push(item);
    }
    return groups;
  }

  function globalToolSummary(items) {
    const groups = globalToolGroups(items);
    const all = [...groups.general, ...groups.godot, ...groups.unity];
    const missing = all.filter((item) => !item.installed).length;
    return missing === 0 ? 'All ready' : `${missing} missing`;
  }

  function logcatForEngine(engine) {
    return engine === 'unity'
      ? { idPrefix: 'android-unity-logcat-', label: 'Unity logcat', tags: ['Unity:V', 'AndroidRuntime:V', 'CRASH:V'] }
      : { idPrefix: 'android-godot-gles3-logcat-', label: 'Godot / GLES3 logcat', tags: ['Godot:V', 'GLES3:V'] };
  }

  function actionGates(settings, state, selectedSerial, projectReady, options) {
    const opts = options || {};
    const s = trimSettings(settings);
    const serial = selectedSerial.trim();
    const isUnity = opts.engine === 'unity';
    const build = isUnity ? null : !projectReady ? 'Open a Godot project first.' : state?.godotFound === false ? 'Godot executable not found; press Auto-Detect Tools in Global settings.' : !s.androidPreset ? 'No Android export preset found; see the Project tab.' : null;
    const device = !serial ? 'No online device: connect a device by USB or start an emulator, then Refresh devices.' : null;
    const packageAction = device ?? (isUnity ? (opts.hasAppId === false ? 'Build the Unity app first; its application id is remembered after a successful Android build.' : null) : (!PACKAGE_RE.test(s.androidPackage) ? 'No Android package found; see the Project tab.' : null));
    const scrcpy = device ?? (!state?.scrcpyAvailable ? 'scrcpy is not installed or not on PATH.' : null);
    return { build, device, packageAction, scrcpy };
  }

  function gateHints(pairs) {
    const groups = new Map();
    for (const [label, reason] of pairs) {
      if (reason === null) continue;
      const labels = groups.get(reason);
      if (labels) labels.push(label);
      else groups.set(reason, [label]);
    }
    return Array.from(groups, ([reason, labels]) => labels.join(', ') + ': ' + reason);
  }

  const SETTING_HELP = {
    godotExecutable: 'Godot executable used to run, test and export. Leave empty to use the auto-detected one.',
    adbPath: 'ADB executable. Leave empty to use the auto-detected one (PATH or Android SDK).',
    scrcpyPath: 'scrcpy executable for screen mirroring (optional). Leave empty to use the auto-detected one.',
    defaultProjectRoot: 'Folder with project.godot used when the focused workspace has none (optional).',
    androidPackage: 'Android application id. Leave empty to read it from the Android export preset (package/unique_name), e.g. com.example.game',
    androidPreset: 'Android export preset name. Leave empty to use the first Android preset in export_presets.cfg.',
    webPreset: 'Web export preset name. Leave empty to use the first Web preset in export_presets.cfg.',
    webOutputDir: 'Folder for Web builds, relative to the project. Default build/web.',
    customWebBuildCmd: 'Optional shell command that replaces the built-in Godot Web export, e.g. bash tools/web_build.sh. It runs in the project folder with GODOT, WEB_OUTPUT_DIR and WEB_PRESET set.'
  };

  function settingsWarnings(_values) {
    return [];
  }

  const FPS_HISTORY_LIMIT = 60;
  const FPS_SAMPLE_INTERVAL_MS = 5000;
  const FPS_TARGET = 60;
  const FPS_CHART_HEIGHT = 80;

  function isGodotPerfLine(line) {
    return /\bPERF\s+fps\s*=/i.test(line);
  }

  function parseGodotPerfFps(line) {
    const match = line.match(/\bPERF\s+fps\s*=\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)/i);
    if (!match) return null;
    const fps = Number(match[1]);
    return Number.isFinite(fps) && fps >= 0 ? fps : null;
  }

  function summarizeFpsSamples(samples) {
    const recent = samples.slice(-FPS_HISTORY_LIMIT);
    if (recent.length === 0) return null;
    const values = recent.map((sample) => sample.fps);
    return {
      current: values[values.length - 1],
      minimum: Math.min(...values),
      average: values.reduce((total, value) => total + value, 0) / values.length,
      belowTarget: values.filter((value) => value < FPS_TARGET).length,
      windowMs: recent[recent.length - 1].at - recent[0].at
    };
  }

  function chartElapsed(milliseconds) {
    const seconds = Math.max(0, Math.round(milliseconds / 1000));
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    const remaining = seconds % 60;
    return remaining === 0 ? `${minutes}m` : `${minutes}m${remaining}s`;
  }

  function buildFpsChart(samples, height = FPS_CHART_HEIGHT) {
    const recent = samples.slice(-FPS_HISTORY_LIMIT);
    if (recent.length === 0) return null;
    const maximum = Math.max(FPS_TARGET * 2, Math.ceil(Math.max(...recent.map((sample) => sample.fps)) / 30) * 30);
    const upperHeight = Math.round(height * (maximum - FPS_TARGET) / maximum);
    const lowerHeight = height - upperHeight;
    const empty = FPS_HISTORY_LIMIT - recent.length;
    const bars = Array.from({ length: empty }, () => ({ fps: null, upper: 0, lower: 0, below: false }));
    for (const sample of recent) {
      const fps = sample.fps;
      const lower = fps <= 0 ? 0 : Math.max(2, Math.round(lowerHeight * Math.min(fps, FPS_TARGET) / FPS_TARGET));
      const upper = fps <= FPS_TARGET ? 0 : Math.round(upperHeight * Math.min(fps - FPS_TARGET, maximum - FPS_TARGET) / (maximum - FPS_TARGET));
      bars.push({ fps, upper, lower, below: fps < FPS_TARGET });
    }
    const latestAt = recent[recent.length - 1].at;
    const timeOf = (index) => index >= empty ? recent[index - empty].at : recent[0].at - (empty - index) * FPS_SAMPLE_INTERVAL_MS;
    const tickSlots = Array.from({ length: 5 }, (_unused, k) => Math.round(k * (FPS_HISTORY_LIMIT - 1) / 4));
    const ticks = tickSlots.map((slot) => slot === FPS_HISTORY_LIMIT - 1 ? 'now' : `-${chartElapsed(latestAt - timeOf(slot))}`);
    return { maximum, upperHeight, lowerHeight, bars, ticks };
  }

  const MAX_CONSOLE_LINES = 500;
  const VISIBLE_CONSOLE_LINES = 80;
  const MAX_OUTPUT_LINE_LENGTH = 2000;
  const MAX_PROCESSES = 20;

  function boundedProcessList(processes) {
    const normalized = processes.map((process) => ({
      ...process,
      fpsSamples: (process.fpsSamples ?? []).slice(-FPS_HISTORY_LIMIT)
    }));
    const running = normalized.filter((process) => process.status === 'running').slice(-MAX_PROCESSES);
    const exited = normalized.filter((process) => process.status === 'exited');
    const exitedLimit = Math.max(0, MAX_PROCESSES - running.length);
    return [...(exitedLimit ? exited.slice(-exitedLimit) : []), ...running];
  }

  function upsertProcessList(processes, process) {
    return boundedProcessList([...processes.filter((item) => item.id !== process.id), process]);
  }

  function appendConsoleOutput(lines, line) {
    if (isGodotPerfLine(line.text)) return lines;
    return [
      ...lines,
      { ...line, text: line.text.slice(0, MAX_OUTPUT_LINE_LENGTH) }
    ].slice(-MAX_CONSOLE_LINES);
  }

  function describeSaveFile(info) {
    if (!info?.exists) return 'not present';
    const size = info.size === null ? '' : `${info.size} bytes`;
    const modified = info.modified === null ? '' : `modified ${new Date(info.modified).toLocaleString()}`;
    const details = [size, modified].filter(Boolean).join(', ');
    return details ? `present (${details})` : 'present';
  }

  function filterConsoleOutput(lines, search, stream) {
    const query = search.trim().toLowerCase();
    return lines.filter((line) =>
      (stream === 'all' || line.stream === stream) &&
      (!query || line.text.toLowerCase().includes(query))
    );
  }

  function reconcileAndroidDevice(devices, selectedSerial) {
    const available = devices.filter((device) => device.state === 'device');
    return available.find((device) => device.serial === selectedSerial)?.serial ?? available[0]?.serial ?? '';
  }

  function formatElapsed(ms) {
    if (ms < 0) return '00:00';
    const totalSeconds = Math.floor(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  function formatBytes(size) {
    const n = Number(size) || 0;
    if (n < 1024) return `${n} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let v = n / 1024;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return `${v.toFixed(1)} ${units[i]}`;
  }


  root.GBLogic = {
    PACKAGE_RE,
    isValidTarget,
    explainFailure,
    setupChecklist,
    globalToolGroups,
    globalToolSummary,
    actionGates,
    logcatForEngine,
    gateHints,
    SETTING_HELP,
    settingsWarnings,
    FPS_HISTORY_LIMIT,
    FPS_SAMPLE_INTERVAL_MS,
    FPS_TARGET,
    FPS_CHART_HEIGHT,
    isGodotPerfLine,
    parseGodotPerfFps,
    summarizeFpsSamples,
    buildFpsChart,
    MAX_CONSOLE_LINES,
    VISIBLE_CONSOLE_LINES,
    MAX_OUTPUT_LINE_LENGTH,
    MAX_PROCESSES,
    boundedProcessList,
    upsertProcessList,
    appendConsoleOutput,
    describeSaveFile,
    filterConsoleOutput,
    reconcileAndroidDevice,
    formatElapsed,
    formatBytes
  };
})(typeof window !== 'undefined' ? window : globalThis);
