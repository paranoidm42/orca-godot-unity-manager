(function () {
  'use strict'

  let viewRoot = null

  // The cancellable work currently running, if any: build job wins over the progress line.
  function runningWorkName(state, progress) {
    const job = state && state.androidJob
    if (job && job.running) return job.artifact === 'aab' ? 'android.buildAab' : 'android.build'
    if (progress && progress.status === 'running') {
      if (progress.operation === 'apk-build') return 'android.build'
      if (progress.operation === 'aab-export') return 'android.buildAab'
      if (progress.operation === 'apk-deploy') return 'android.install'
    }
    return null
  }

  function mount(root) {
    viewRoot = root
    root.innerHTML = `
      <div class="gb-stack">
        <div class="gb-card">
          <div class="gb-card-head">
            <div class="gb-card-title"><span data-role="dot" class="gb-dot gb-dot-off"></span>${GB.helpButton('android')}<span>Android device</span></div>
            <span data-role="status" class="gb-badge gb-badge-info">Checking</span>
          </div>
          <div data-role="explain" class="gb-small gb-muted" hidden></div>
          <div class="gb-row">
            <select class="gb-select gb-grow" data-role="device" aria-label="Android device"></select>
            <button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="refresh">${GB.icon('refresh')}<span>Refresh Devices</span></button>
            <button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="manage-devices"><span>Manage devices</span></button>
          </div>
          <div data-role="devices"></div>
        </div>
        <div class="gb-card">
          <div class="gb-card-head">
            <div class="gb-card-title">${GB.helpButton('device-tools')}<span>Device tools</span></div>
          </div>
          <div class="gb-row gb-wrap">
            <button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="scrcpy">${GB.icon('eye')}<span>scrcpy</span></button>
            <button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="screencap">${GB.icon('camera')}<span>Screenshot</span></button>
            <button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="keep-awake"><span data-role="awake-label">Keep Awake</span></button>
            <button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="logcat">${GB.icon('terminal')}<span data-role="logcat-label">Godot / GLES3 logcat</span></button>
          </div>
          <div data-role="tool-hints"></div>
          <div data-role="drop"></div>
        </div>

        <div class="gb-card">
          <div class="gb-card-head">
            <div class="gb-card-title">${GB.icon('box')}${GB.helpButton('android-build')}<span>Build &amp; Deploy</span></div>
          </div>
          <div class="gb-card-sub" data-role="build-sub">Godot exports APKs and AABs locally through the Android export preset of the project. Install APK only; AABs are not installable with adb install.</div>
          <div data-role="unity-build" hidden></div>
          <div data-role="templates-callout"></div>
          <div data-role="godot-build-fields">
          <div data-role="progress"></div>
          <div class="gb-grid-2">
            <label class="gb-field">
              <span class="gb-field-label">Version name</span>
              <input class="gb-input gb-mono" data-role="ver-name" placeholder="0.9.5" />
            </label>
            <label class="gb-field">
              <span class="gb-field-label">Version code</span>
              <input class="gb-input gb-mono" data-role="ver-code" inputmode="numeric" />
            </label>
          </div>
          <label class="gb-field">
            <span class="gb-field-label">Output folder</span>
            <div class="gb-row">
              <input class="gb-input gb-mono" data-role="out-dir" placeholder="default: build/ inside the project" />
              <button type="button" class="gb-btn" data-action="pick-out">Choose…</button>
            </div>
          </label>
          <div class="gb-field-help">Files are named like Game-v0.9.5-b14.aab. Written into the export preset before building. Google Play needs a higher code for every upload.</div>
          <div class="gb-action-grid gb-action-grid-2">
            <button type="button" class="gb-btn gb-btn-primary" data-action="build">${GB.icon('box')}<span>Build APK</span></button>
            <button type="button" class="gb-btn gb-btn-ghost" data-action="build-aab">${GB.icon('box')}<span>Build AAB</span></button>
          </div>
          </div>
        </div>

        <div class="gb-card">
          <div class="gb-card-head">
            <div class="gb-card-title">${GB.icon('rocket')}${GB.helpButton('deploy')}<span>Deploy</span></div>
          </div>
          <div data-role="deploy">
            <div class="gb-action-grid gb-action-grid-2">
              <button type="button" class="gb-btn gb-btn-primary" data-action="install">${GB.icon('download')}<span>Install APK</span></button>
              <button type="button" class="gb-btn gb-btn-ghost" data-action="launch">${GB.icon('rocket')}<span>Launch</span></button>
              <button type="button" class="gb-btn gb-btn-ghost" data-action="force-stop">${GB.icon('stop')}<span>Force Stop</span></button>
              <button type="button" class="gb-btn gb-btn-danger" data-action="uninstall">${GB.icon('trash')}<span>Uninstall</span></button>
            </div>
            <div data-role="build-hints"></div>
          </div>
        </div>

        <div data-role="procs"></div>
      </div>
    `

    if (GB.unityBuildCard) GB.unityBuildCard.mount(GB.q(root, '[data-role="unity-build"]'), 'android')
    GB.dropZone.mount(GB.q(root, '[data-role="drop"]'))

    root.addEventListener('click', (event) => {
      const el = event.target instanceof Element ? event.target.closest('[data-action]') : null
      if (!el || !root.contains(el)) return
      const action = el.getAttribute('data-action')
      if (!action) return

      if (action === 'refresh') {
        GB.actions.refreshAndroid()
        return
      }

      if (action === 'open-requirements') {
        if (GB.shell && typeof GB.shell.openProjectSettings === 'function') GB.shell.openProjectSettings()
        return
      }

      if (action === 'manage-devices') {
        if (GB.shell && typeof GB.shell.openDevices === 'function') GB.shell.openDevices()
        return
      }

      if (action === 'build') {
        const version = GB.state.androidVersion || {}
        GB.actions.androidAction('build', () => GB.rpc('android.build', {
          versionName: version.name == null ? '' : version.name,
          versionCode: version.code == null ? '' : version.code,
          outputDir: GB.state.androidOutDir == null ? undefined : GB.state.androidOutDir
        }, 30000))
        return
      }

      if (action === 'build-aab') {
        const version = GB.state.androidVersion || {}
        GB.actions.androidAction('buildAab', () => GB.rpc('android.buildAab', {
          versionName: version.name == null ? '' : version.name,
          versionCode: version.code == null ? '' : version.code,
          outputDir: GB.state.androidOutDir == null ? undefined : GB.state.androidOutDir
        }, 30000))
        return
      }

      if (action === 'pick-out') {
        GB.rpc('game.pickFolder', undefined, 120000).then((res) => {
          if (res && res.ok && res.path) GB.set({ androidOutDir: res.path })
        }, () => {})
        return
      }

      if (action === 'install') {
        const serial = GB.state.androidSerial
        GB.actions.androidAction('install', () => GB.rpc('android.install', { serial }, 120000))
        return
      }

      if (action === 'launch') {
        const serial = GB.state.androidSerial
        GB.actions.androidAction('launch', () => GB.rpc('android.package', { action: 'launch', serial }))
        return
      }

      if (action === 'force-stop') {
        const serial = GB.state.androidSerial
        GB.actions.androidAction('stop', () => GB.rpc('android.package', { action: 'stop', serial }))
        return
      }

      if (action === 'uninstall') {
        const serial = GB.state.androidSerial
        GB.actions.androidAction('uninstall', () => GB.rpc('android.package', { action: 'uninstall', serial }))
        return
      }

      if (action === 'scrcpy') {
        const serial = GB.state.androidSerial
        GB.actions.androidAction('scrcpy', () => GB.rpc('android.scrcpy', { serial }))
        return
      }

      if (action === 'screencap') {
        const serial = GB.state.androidSerial
        GB.actions.androidAction('screencap', () => GB.rpc('android.screencap', { serial }))
        return
      }

      if (action === 'keep-awake') {
        const serial = GB.state.androidSerial
        const enabled = !GB.state.keepAwake
        GB.actions.androidAction('keepAwake', () => GB.rpc('android.keepAwake', { enabled, serial }))
        return
      }

      if (action === 'logcat') {
        const serial = GB.state.androidSerial
        const logcatRunning = GB.state.processes.some((process) =>
          process.status === 'running' && (process.id === `android-godot-gles3-logcat-${serial}` || process.id === `android-unity-logcat-${serial}`)
        )
        GB.actions.androidAction('logcat', () => GB.rpc('android.logcat', { enabled: !logcatRunning, serial }))
        return
      }

      if (action === 'work-cancel') {
        if (GB.cancelWork) GB.cancelWork(el.getAttribute('data-name') || 'android.build')
        return
      }

      if (action === 'stop') {
        const id = el.getAttribute('data-id')
        if (id) GB.actions.stopProcess(id)
      }
    })

    root.addEventListener('change', (event) => {
      const select = event.target instanceof Element ? event.target.closest('[data-role="device"]') : null
      if (!select || !root.contains(select)) return
      const value = select.value
      GB.set({ androidSerial: value })
      GB.actions.refreshAndroid(value)
    })

    root.addEventListener('input', (event) => {
      if (event.target instanceof Element && event.target.matches('[data-role="out-dir"]')) {
        GB.set({ androidOutDir: event.target.value })
        return
      }
      const input = event.target instanceof Element ? event.target.closest('[data-role="ver-name"], [data-role="ver-code"]') : null
      if (!input || !root.contains(input)) return
      const nameInput = GB.q(root, '[data-role="ver-name"]')
      const codeInput = GB.q(root, '[data-role="ver-code"]')
      GB.set({
        androidVersion: {
          name: nameInput ? nameInput.value : '',
          code: codeInput ? codeInput.value : ''
        }
      })
    })
  }

  function update(state) {
    const root = viewRoot
    if (!root) return

    const settings = state.settings || {}
    const android = state.android || null
    const devices = android?.devices || []
    const connected = Boolean(android?.connected)
    const loading = Boolean(state.androidLoading)
    const busy = Boolean(state.busy)
    const serial = state.androidSerial || ''
    const androidVersion = state.androidVersion || null
    GB.setValue(GB.q(root, '[data-role="ver-name"]'), androidVersion?.name == null ? '' : androidVersion.name)
    GB.setValue(GB.q(root, '[data-role="ver-code"]'), androidVersion?.code == null ? '' : androidVersion.code)
    GB.setValue(GB.q(root, '[data-role="out-dir"]'), state.androidOutDir == null ? '' : state.androidOutDir)
    const isUnityEngine = GB.activeEngine && GB.activeEngine(state) === 'unity'
    GB.show(GB.q(root, '[data-role="unity-build"]'), isUnityEngine)
    GB.show(GB.q(root, '[data-role="godot-build-fields"]'), !isUnityEngine)
    GB.setText(GB.q(root, '[data-role="build-sub"]'), isUnityEngine
      ? 'Unity builds APKs and AABs through the Unity CLI. Install APK only; AABs are not installable with adb install.'
      : 'Godot exports APKs and AABs locally through the Android export preset of the project. Install APK only; AABs are not installable with adb install.')
    if (isUnityEngine && GB.unityBuildCards) GB.unityBuildCards.forEach(function (c) { c.update(state) })
    const gates = GBLogic.actionGates(
      settings,
      android,
      serial,
      Boolean(state.project && state.project.projectFileExists),
      { engine: isUnityEngine ? 'unity' : 'godot', hasApk: android?.hasApk, hasAppId: android?.hasAppId }
    )
    const installGate = gates.device ?? (android && android.hasApk === false ? 'Build the APK first; the last built APK is remembered after a successful build.' : null)
    const logcatRunning = state.processes.some((process) =>
      process.status === 'running' && (process.id === `android-godot-gles3-logcat-${serial}` || process.id === `android-unity-logcat-${serial}`)
    )

    const disableAction = (action, disabled) => {
      GB.setDisabled(GB.q(root, `[data-action="${action}"]`), disabled)
    }

    const dot = GB.q(root, '[data-role="dot"]')
    GB.setClass(dot, 'gb-dot-busy', loading)
    GB.setClass(dot, 'gb-dot-ok', !loading && connected)
    GB.setClass(dot, 'gb-dot-off', !loading && !connected)

    const status = GB.q(root, '[data-role="status"]')
    GB.setText(status, loading ? 'Checking' : connected ? 'Connected' : 'Disconnected')
    GB.setClass(status, 'gb-badge-info', loading)
    GB.setClass(status, 'gb-badge-ok', !loading && connected)
    GB.setClass(status, 'gb-badge-danger', !loading && !connected)

    const explain = GB.q(root, '[data-role="explain"]')
    let explainText = ''
    if (loading) explainText = 'Checking devices…'
    else if (!connected) explainText = devices.length > 0
      ? 'ADB devices detected, but none are online or authorized.'
      : 'No ADB device connected. Connect a device by USB (enable USB debugging) or start an emulator.'
    GB.setText(explain, explainText)
    GB.show(explain, Boolean(explainText))

    const onlineDevices = devices.filter((device) => device.state === 'device')
    const deviceOptions = onlineDevices.length > 0
      ? onlineDevices.map((device) => ({
        value: device.serial,
        label: device.model ? `${device.model} · ${device.serial}` : device.serial
      }))
      : [{ value: '', label: 'No available devices' }]
    const deviceSelect = GB.q(root, '[data-role="device"]')
    GB.setOptions(deviceSelect, deviceOptions, serial)
    GB.setDisabled(deviceSelect, !connected || busy)
    GB.setDisabled(GB.q(root, '[data-action="refresh"]'), loading || busy)

    const devicesHtml = devices.map((device) => {
      const detail = device.model ? `${device.model} · ${device.state}` : device.state
      return `<div class="gb-kv"><span class="gb-kv-key gb-mono">${GB.esc(device.serial)}</span><span class="gb-kv-val">${GB.esc(detail)}</span></div>`
    }).join('')
    GB.setHtml(GB.q(root, '[data-role="devices"]'), devicesHtml)

    const progress = state.androidProgress
    const workName = runningWorkName(state, progress)
    if (!workName && GB.clearCancelling && GB.isCancelling) {
      ;['android.build', 'android.buildAab', 'android.install'].forEach(function (n) { if (GB.isCancelling(n)) GB.clearCancelling(n) })
    }
    if (workName && GB.ensureCancellable) GB.ensureCancellable()
    let progressHtml = ''
    if (!progress && workName && GB.workCancelHtml) {
      progressHtml = '<div class="gb-callout gb-callout-neutral"><div class="gb-callout-body">' + GB.workCancelHtml(workName) + '</div></div>'
    }
    if (progress) {
      const operation = progress.operation === 'apk-build'
        ? 'APK build'
        : progress.operation === 'aab-export'
          ? 'AAB export'
          : 'APK deploy'
      const progressStatus = progress.status === 'running' ? 'in progress' : progress.status
      const tone = progress.status === 'failed'
        ? 'gb-callout-danger'
        : progress.status === 'succeeded'
          ? 'gb-callout-success'
          : 'gb-callout-neutral'
      const cancelHtml = workName && GB.workCancelHtml ? ' ' + GB.workCancelHtml(workName) : ''
      progressHtml = `<div class="gb-callout ${tone}"><div class="gb-callout-body">${GB.esc(`${operation} · ${progressStatus} — ${progress.message}`)}${cancelHtml}</div></div>`
    }
    GB.setHtml(GB.q(root, '[data-role="progress"]'), progressHtml)

    const templatesMissing = !isUnityEngine && android && android.templatesMissing === true
    GB.setHtml(GB.q(root, '[data-role="templates-callout"]'), templatesMissing
      ? '<div class="gb-callout gb-callout-warning"><div class="gb-callout-title">Godot Android export templates missing</div><div class="gb-callout-body">Install the Android export templates (and the Android build template) in the Project tab under This project needs, then build. <button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="open-requirements">Open Requirements</button></div></div>'
      : '')

    disableAction('build', busy || Boolean(state.androidJob?.running) || gates.build !== null)
    disableAction('build-aab', busy || Boolean(state.androidJob?.running) || gates.build !== null)
    disableAction('install', busy || installGate !== null)
    disableAction('launch', busy || gates.packageAction !== null)
    disableAction('force-stop', busy || gates.packageAction !== null)
    disableAction('uninstall', busy || gates.packageAction !== null)

    const buildHints = GBLogic.gateHints([
      ['Build APK/AAB', gates.build],
      ['Install APK', installGate],
      ['Launch/Stop/Uninstall', gates.packageAction]
    ]).map((line) => `<div class="gb-hint">${GB.esc(line)}</div>`).join('')
    GB.setHtml(GB.q(root, '[data-role="build-hints"]'), buildHints)

    disableAction('scrcpy', busy || gates.scrcpy !== null)
    disableAction('screencap', busy || gates.device !== null)
    disableAction('keep-awake', busy || gates.device !== null)
    disableAction('logcat', busy || gates.device !== null)

    GB.setText(GB.q(root, '[data-role="awake-label"]'), state.keepAwake ? 'Restore screen timeout' : 'Keep Awake')
    const logcatCfg = GBLogic.logcatForEngine ? GBLogic.logcatForEngine(isUnityEngine ? 'unity' : 'godot') : { label: isUnityEngine ? 'Unity logcat' : 'Godot / GLES3 logcat' }
    GB.setText(GB.q(root, '[data-role="logcat-label"]'), logcatRunning ? 'Stop ' + logcatCfg.label : logcatCfg.label)

    const toolHints = GBLogic.gateHints([
      ['scrcpy', gates.scrcpy],
      ['Screenshot/Keep Awake/logcat', gates.device]
    ]).map((line) => `<div class="gb-hint">${GB.esc(line)}</div>`).join('')
    GB.setHtml(GB.q(root, '[data-role="tool-hints"]'), toolHints)

    const processRows = state.processes
      .filter((process) => process.status === 'running' && process.id.startsWith('android-'))
      .map((process) => `<div class="gb-proc"><span class="gb-dot gb-dot-ok"></span><span class="gb-proc-label">${GB.esc(`${process.label} · running`)}</span><button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="stop" data-id="${GB.esc(process.id)}">${GB.icon('stop')}<span>Stop</span></button></div>`)
      .join('')
    const procsHtml = processRows
      ? `<div class="gb-card"><div class="gb-card-head"><div class="gb-card-title">Running</div></div><div class="gb-proc-list">${processRows}</div></div>`
      : ''
    GB.setHtml(GB.q(root, '[data-role="procs"]'), procsHtml)
  }

  GB.registerView('android', { mount, update })
})();
