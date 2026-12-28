import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as vm from 'node:vm'
import { explainFailure, logcatForEngine } from './diagnostics.ts'
import { isGodotPerfLine, parseGodotPerfFps } from './performance.ts'

const sandbox: Record<string, any> = {}
vm.runInNewContext(readFileSync(join(process.cwd(), 'panel', 'gb-logic.js'), 'utf8'), sandbox)
const js = sandbox.GBLogic as Record<string, any>

const same = (jsValue: unknown, tsValue: unknown) =>
  assert.deepEqual(JSON.parse(JSON.stringify(jsValue)), JSON.parse(JSON.stringify(tsValue)))
const eq = (actual: unknown, expected: unknown) =>
  assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected)

const emptySettings = {
  godotExecutable: '', adbPath: '', scrcpyPath: '', defaultProjectRoot: '',
  androidPackage: '', androidPreset: '', webPreset: '', webOutputDir: '', customWebBuildCmd: ''
}
const fullSettings = {
  godotExecutable: 'C:/g.exe', adbPath: 'C:/adb.exe', scrcpyPath: '', defaultProjectRoot: '',
  androidPackage: 'com.example.game', androidPreset: 'Android', webPreset: 'Web',
  webOutputDir: 'build/web', customWebBuildCmd: ''
}
const androidState = {
  connected: true,
  devices: [{ serial: 'emulator-5554', state: 'device', model: 'Pixel' }],
  scrcpyAvailable: false, keepAwake: false, adbFound: true, godotFound: true
}

test('setupChecklist (panel/gb-logic.js)', () => {
  eq(js.setupChecklist(emptySettings, null), [
    { id: 'godot', label: 'Godot executable', status: 'info', detail: 'Not checked yet; press Check.' },
    { id: 'preset', label: 'Godot Android export preset', status: 'action', detail: 'No Android export preset found. In Godot: Project > Export > Add > Android; install the export templates and set the Android SDK and JDK paths in Editor Settings.' },
    { id: 'package', label: 'Package name', status: 'action', detail: 'No Android package found. Add package/unique_name to the Android export preset or set it in the Project tab (e.g. com.example.game).' },
    { id: 'adb', label: 'ADB executable', status: 'info', detail: 'Not checked yet; press Check.' },
    { id: 'device', label: 'Android device', status: 'info', detail: 'Not checked yet; press Check.' }
  ])
  eq(js.setupChecklist(fullSettings, androidState), [
    { id: 'godot', label: 'Godot executable', status: 'ok', detail: 'Found.' },
    { id: 'preset', label: 'Godot Android export preset', status: 'ok', detail: 'Android' },
    { id: 'package', label: 'Package name', status: 'ok', detail: 'com.example.game' },
    { id: 'adb', label: 'ADB executable', status: 'ok', detail: 'Found.' },
    { id: 'device', label: 'Android device', status: 'ok', detail: 'Connected.' }
  ])
  eq(js.setupChecklist(fullSettings, androidState).map((row: any) => row.id), ['godot', 'preset', 'package', 'adb', 'device'])
})

test('globalToolGroups/Summary: group field, fallback, dedupe by id (panel/gb-logic.js)', () => {
  const items = [
    { id: 'git', label: 'Git', installed: true, group: 'general' },
    { id: 'git', label: 'Git duplicate', installed: false, group: 'general' },
    { id: 'godot', label: 'Godot', installed: false, group: 'godot' },
    { id: 'jdk', label: 'JDK', installed: true },
    { id: 'unityCli', label: 'Unity CLI', installed: false, group: 'unity' },
    { id: 'mystery', label: 'Mystery', installed: true }
  ]
  const g = js.globalToolGroups(items)
  eq(g.general.map((i: any) => i.id), ['git', 'mystery'])
  eq(g.godot.map((i: any) => i.id), ['godot', 'jdk'])
  eq(g.unity.map((i: any) => i.id), ['unityCli'])
  assert.equal(g.general[0].label, 'Git')
  eq(js.globalToolSummary(items), '2 missing')
  eq(js.globalToolSummary([]), 'All ready')
  eq(js.globalToolSummary([{ id: 'git', installed: true, group: 'general' }]), 'All ready')
})

test('actionGates (panel/gb-logic.js)', () => {
  const deviceMsg = 'No online device: connect a device by USB or start an emulator, then Refresh devices.'
  const scrcpyMsg = 'scrcpy is not installed or not on PATH.'
  eq(js.actionGates(emptySettings, null, '', false), { build: 'Open a Godot project first.', device: deviceMsg, packageAction: deviceMsg, scrcpy: deviceMsg })
  eq(js.actionGates(fullSettings, androidState, 'emulator-5554', true), { build: null, device: null, packageAction: null, scrcpy: scrcpyMsg })
  eq(js.actionGates(fullSettings, androidState, 'emulator-5554', false), { build: 'Open a Godot project first.', device: null, packageAction: null, scrcpy: scrcpyMsg })
  eq(js.actionGates(fullSettings, null, '', false), { build: 'Open a Godot project first.', device: deviceMsg, packageAction: deviceMsg, scrcpy: deviceMsg })
})

test('unity actionGates do not require Godot preset/package (panel/gb-logic.js)', () => {
  eq(js.actionGates(emptySettings, androidState, 'emulator-5554', false, { engine: 'unity', hasAppId: true, hasApk: true }),
    { build: null, device: null, packageAction: null, scrcpy: 'scrcpy is not installed or not on PATH.' })
  assert.match(js.actionGates(emptySettings, androidState, 'emulator-5554', false, { engine: 'unity', hasAppId: false }).packageAction, /remembered/)
  eq(js.actionGates(emptySettings, androidState, 'emulator-5554', false, { engine: 'unity', hasAppId: false }),
    { build: null, device: null, packageAction: 'Build the Unity app first; its application id is remembered after a successful Android build.', scrcpy: 'scrcpy is not installed or not on PATH.' })
})

test('isValidTarget (panel/gb-logic.js)', () => {
  eq(['', 'user@10.0.0.5', '10.0.0.5', '-bad', 'bad target', 'a@b'].map((t) => js.isValidTarget(t)), [false, true, true, false, false, true])
})

test('gateHints (panel/gb-logic.js)', () => {
  eq(js.gateHints([['A', 'r1'], ['B', null], ['C', 'r1'], ['D', 'r2']]), ['A, C: r1', 'D: r2'])
})

test('settingsWarnings / SETTING_HELP (panel/gb-logic.js)', () => {
  eq(js.settingsWarnings(fullSettings), [])
  eq(js.SETTING_HELP, {
    godotExecutable: 'Godot executable used to run, test and export. Leave empty to use the auto-detected one.',
    adbPath: 'ADB executable. Leave empty to use the auto-detected one (PATH or Android SDK).',
    scrcpyPath: 'scrcpy executable for screen mirroring (optional). Leave empty to use the auto-detected one.',
    defaultProjectRoot: 'Folder with project.godot used when the focused workspace has none (optional).',
    androidPackage: 'Android application id. Leave empty to read it from the Android export preset (package/unique_name), e.g. com.example.game',
    androidPreset: 'Android export preset name. Leave empty to use the first Android preset in export_presets.cfg.',
    webPreset: 'Web export preset name. Leave empty to use the first Web preset in export_presets.cfg.',
    webOutputDir: 'Folder for Web builds, relative to the project. Default build/web.',
    customWebBuildCmd: 'Optional shell command that replaces the built-in Godot Web export, e.g. bash tools/web_build.sh. It runs in the project folder with GODOT, WEB_OUTPUT_DIR and WEB_PRESET set.'
  })
})

test('summarizeFpsSamples / buildFpsChart (panel/gb-logic.js)', () => {
  const samples = [{ fps: 60, at: 0 }, { fps: 45, at: 5000 }, { fps: 72, at: 10000 }]
  eq(js.summarizeFpsSamples([]), null)
  eq(js.buildFpsChart([]), null)
  eq(js.summarizeFpsSamples(samples), { current: 72, minimum: 45, average: 59, belowTarget: 1, windowMs: 10000 })
  const chart = js.buildFpsChart(samples)
  assert.equal(chart.maximum, 120)
  assert.equal(chart.upperHeight, 40)
  assert.equal(chart.lowerHeight, 40)
  assert.equal(chart.bars.length, 60)
  eq(chart.bars.slice(0, 57), Array.from({ length: 57 }, () => ({ fps: null, upper: 0, lower: 0, below: false })))
  eq(chart.bars.slice(57), [
    { fps: 60, upper: 0, lower: 40, below: false },
    { fps: 45, upper: 0, lower: 30, below: true },
    { fps: 72, upper: 8, lower: 40, below: false }
  ])
  eq(chart.ticks, ['-4m55s', '-3m40s', '-2m25s', '-1m15s', 'now'])
})

test('explainFailure parity', () => {
  for (const raw of ['Permission denied (publickey)', 'unauthorized', 'nothing matches', '']) {
    same(js.explainFailure(raw), explainFailure(raw))
  }
})

test('isGodotPerfLine / parseGodotPerfFps parity', () => {
  for (const line of ['PERF fps=60.5', 'Godot: PERF fps=0', 'PERF fps=-1', 'FPS 60']) {
    same(js.isGodotPerfLine(line), isGodotPerfLine(line))
    same(js.parseGodotPerfFps(line), parseGodotPerfFps(line))
  }
})

test('logcatForEngine parity', () => {
  assert.deepEqual(logcatForEngine('unity'), { idPrefix: 'android-unity-logcat-', label: 'Unity logcat', tags: ['Unity:V', 'AndroidRuntime:V', 'CRASH:V'] })
  same(js.logcatForEngine('unity'), logcatForEngine('unity'))
  same(js.logcatForEngine('godot'), logcatForEngine('godot'))
  assert.ok(!logcatForEngine('unity').tags.join(' ').includes('Godot'))
})
