import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { FpsSample } from './protocol'
import * as workerModule from './worker'
import {
  appendBoundedOutput,
  collectScreenshot,
  createOutputFilter,
  jsonSafe,
  matchExternalGodot,
  setGodotProcessLister,
  setGodotRunner,
  stripAnsi,
  getSummary,
  MAX_COMMAND_OUTPUT_CHARS,
  MAX_SCREENSHOT_BYTES,
  androidArtifactPath,
  apkInstallArgs,
  godotExportArgs,
  parseAdbDevices,
  resolveAndroidDevice,
  resolveGodotExecutable,
  reserveOutputSlot,
  run,
  saveBlocker,
  SCREENSHOT_TIMEOUT_MS,
} from './worker'
import { appendFpsSample, parseGodotPerfFps, shouldSampleFps } from './performance'
import { createImportCache } from './importCache'
import { parseExportPresetNames, readExportPresetNames, resolveStaticPath, serveWeb, startStaticServer, stopWeb, webServerUrl } from './web'
const WEB_DIR = join('build', 'web') // default Web output folder (project setting webOutputDir)

const TEST_APPDATA = mkdtempSync(join(tmpdir(), 'game-ops-appdata-'))
process.env.GAME_OPS_APPDATA_OVERRIDE = TEST_APPDATA
setGodotProcessLister(async () => '')

test('saveBlocker: failed Godot process listing blocks instead of allowing saves', async () => {
  setGodotProcessLister(async () => { throw new Error('listing failed') })
  try {
    const blocker = await saveBlocker(join(tmpdir(), 'some-project'))
    assert.ok(blocker.length > 0, blocker)
    assert.match(blocker, /process list unavailable/)
  } finally {
    setGodotProcessLister(async () => '')
  }
})

test('game.freshRun: failed prepare with safetyId undoes the deletion', async () => {
  const root = mkdtempSync(join(tmpdir(), 'game-ops-freshrun-'))
  writeFileSync(join(root, 'project.godot'), '[application]\nconfig/name="Fresh Run Game"\n')
  writeFileSync(join(root, 'fake-godot.exe'), '')
  const userDir = join(TEST_APPDATA, 'Godot', 'app_userdata', 'Fresh Run Game')
  mkdirSync(userDir, { recursive: true })
  writeFileSync(join(userDir, 'save1.cfg'), 'keep-me')
  const host = mockHost({ settings: { defaultProjectRoot: root, godotExecutable: join(root, 'fake-godot.exe') } })
  const worker = await mountWorker(workerModule, { host })
  try {
    const result = await worker.request('game.freshRun', { confirmed: true, files: ['save1.cfg', 'missing.cfg'] })
    assert.equal(result.ok, false)
    assert.match(result.message, /Skipped 1 file\(s\): missing\.cfg/)
    assert.match(result.message, /Restored 1 file\(s\)/)
    assert.equal(readFileSync(join(userDir, 'save1.cfg'), 'utf8'), 'keep-me')
  } finally {
    await worker.deactivate()
    rmSync(root, { recursive: true, force: true })
    rmSync(userDir, { recursive: true, force: true })
  }
})

test('unityPlayWindowSize: portrait orientation is 540x960, anything else 1280x720', () => {
  const root = mkdtempSync(join(tmpdir(), 'unity-play-size-'))
  try {
    mkdirSync(join(root, 'ProjectSettings'), { recursive: true })
    const write = (v: string) => writeFileSync(join(root, 'ProjectSettings', 'ProjectSettings.asset'), `%YAML 1.1\n  defaultScreenOrientation: ${v}\n`)
    write('0'); assert.deepEqual(workerModule.unityPlayWindowSize(root), { width: 540, height: 960 })
    write('1'); assert.deepEqual(workerModule.unityPlayWindowSize(root), { width: 540, height: 960 })
    write('2'); assert.deepEqual(workerModule.unityPlayWindowSize(root), { width: 1280, height: 720 })
    write('4'); assert.deepEqual(workerModule.unityPlayWindowSize(root), { width: 1280, height: 720 })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('parses Godot PERF FPS values and rejects malformed or negative samples', () => {
  assert.equal(parseGodotPerfFps('PERF fps=60.5'), 60.5)
  assert.equal(parseGodotPerfFps('Godot: PERF fps=0'), 0)
  assert.equal(parseGodotPerfFps('PERF fps=NaN'), null)
  assert.equal(parseGodotPerfFps('PERF fps=-1'), null)
  assert.equal(parseGodotPerfFps('FPS 60'), null)
})

test('bounds FPS history, test output, and sample cadence', () => {
  let samples: FpsSample[] = []
  for (let index = 0; index < 80; index += 1) {
    samples = appendFpsSample(samples, { fps: index, at: index * 5000 })
  }
  assert.equal(samples.length, 60)
  assert.deepEqual(samples[0], { fps: 20, at: 100000 })
  assert.deepEqual(samples[59], { fps: 79, at: 395000 })

  assert.equal(shouldSampleFps(1000, null), true)
  assert.equal(shouldSampleFps(5999, 1000), false)
  assert.equal(shouldSampleFps(6000, 1000), true)
})

test('bounds command stdout and stderr with truncation markers', async () => {
  const command = await run(process.execPath, [
    '-e',
    'process.stdout.write("o".repeat(140000)); process.stderr.write("e".repeat(140000))'
  ])
  assert.equal(command.code, 0)
  assert.equal(MAX_COMMAND_OUTPUT_CHARS, 128 * 1024)
  assert.ok(command.stdout.length <= MAX_COMMAND_OUTPUT_CHARS)
  assert.ok(command.stderr.length <= MAX_COMMAND_OUTPUT_CHARS)
  assert.ok(command.stdout.startsWith('[... earlier output truncated ...]'))
  assert.ok(command.stderr.startsWith('[... earlier output truncated ...]'))
  assert.ok(command.stdout.endsWith('o'.repeat(100)))
  assert.ok(command.stderr.endsWith('e'.repeat(100)))
  assert.ok(appendBoundedOutput('', 'x'.repeat(100), 32).startsWith('[... earlier output trunca'))
})

test('exports APK and AAB through the configured Godot preset and installs only the APK artifact', () => {
  const root = 'C:\\games\\demo'
  const apk = androidArtifactPath(root, 'apk')
  const aab = androidArtifactPath(root, 'aab')

  assert.equal(apk, join(root, 'build', 'game-ops.apk'))
  assert.equal(aab, join(root, 'build', 'game-ops.aab'))
  assert.deepEqual(godotExportArgs(root, 'Android', apk, 'apk'), [
    '--headless',
    '--path',
    root,
    '--export-debug',
    'Android',
    apk
  ])
  assert.deepEqual(godotExportArgs(root, 'Android', aab, 'aab'), [
    '--headless',
    '--path',
    root,
    '--export-release',
    'Android',
    aab
  ])
  assert.deepEqual(apkInstallArgs('emulator-5554', apk), [
    '-s',
    'emulator-5554',
    'install',
    '-r',
    apk
  ])
  assert.ok(!apkInstallArgs('emulator-5554', apk).some((argument) => argument.endsWith('.aab')))
})

test('caps emitted process log updates during diagnostic bursts and reports suppressed lines', () => {
  const state = { windowStartedAt: 1000, routineLines: 0, suppressedLines: 0 }
  let emitted = 0
  for (let index = 0; index < 1000; index += 1) {
    if (reserveOutputSlot(state, 1000).emit) emitted += 1
  }
  assert.equal(emitted, 20)
  assert.equal(state.suppressedLines, 980)

  const nextWindow = reserveOutputSlot(state, 6000)
  assert.deepEqual(nextWindow, { emit: true, suppressed: 980 })
  assert.equal(state.routineLines, 1)
  assert.equal(state.suppressedLines, 0)
})

test('streams command output while retaining its completed result', async () => {
  const chunks: Array<{ stream: 'stdout' | 'stderr'; text: string }> = []
  const result = await run(
    process.execPath,
    ['-e', 'process.stdout.write("export started\\n"); process.stderr.write("warning\\n")'],
    undefined,
    15000,
    (stream, text) => chunks.push({ stream, text })
  )

  assert.equal(result.code, 0)
  assert.equal(result.stdout, 'export started\n')
  assert.equal(result.stderr, 'warning\n')
  assert.ok(chunks.some((chunk) => chunk.stream === 'stdout' && chunk.text.includes('export started')))
  assert.ok(chunks.some((chunk) => chunk.stream === 'stderr' && chunk.text.includes('warning')))
})

test('run keeps a UTF-8 letter split between chunks whole', async () => {
  const script = 'const b=Buffer.from("café\\n","utf8");process.stdout.write(b.subarray(0,4));setTimeout(()=>process.stdout.write(b.subarray(4)),50)'
  const result = await run(process.execPath, ['-e', script], undefined, 15000)
  assert.equal(result.code, 0)
  assert.equal(result.stdout, 'café\n')
})

test('terminates timed-out commands and releases their child events', async () => {
  const command = await run(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], undefined, 250)
  assert.equal(command.code, -1)
  assert.ok(command.stderr.includes('Command timed out.'))
})

test('caps screenshot bytes and elapsed time before encoding image data', async () => {
  assert.equal(MAX_SCREENSHOT_BYTES, 16 * 1024 * 1024)
  assert.equal(SCREENSHOT_TIMEOUT_MS, 15000)

  const atLimitChild = spawn(process.execPath, ['-e', 'process.stdout.write(Buffer.alloc(8, 65))'], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const atLimit = await collectScreenshot(atLimitChild, 8, 5000)
  assert.equal(atLimit.code, 0)
  assert.equal(atLimit.image, Buffer.alloc(8, 65).toString('base64'))
  assert.equal(atLimitChild.stdout.listenerCount('data'), 0)
  assert.equal(atLimitChild.listenerCount('close'), 0)

  const tooLargeChild = spawn(process.execPath, ['-e', 'process.stdout.write(Buffer.alloc(9, 65))'], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const tooLarge = await collectScreenshot(tooLargeChild, 8, 5000)
  assert.equal(tooLarge.tooLarge, true)
  assert.equal(tooLarge.image, undefined)
  assert.equal(tooLargeChild.stdout.listenerCount('data'), 0)

  const slowChild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const timedOut = await collectScreenshot(slowChild, 8, 250)
  assert.equal(timedOut.timedOut, true)
  assert.ok(timedOut.stderr.includes('Screenshot timed out after 250 ms.'))
})


test('resolveGodotExecutable accepts only an existing configured path and never falls back to a personal default', () => {
  assert.equal(resolveGodotExecutable(''), '')
  assert.equal(resolveGodotExecutable('godot'), '')
  assert.equal(resolveGodotExecutable('C:\\missing\\godot.exe'), '')
  assert.equal(resolveGodotExecutable(process.execPath), process.execPath)
})

test('summarizes gdUnit passed, error, failure, and orphan counts', () => {
  assert.deepEqual(
    getSummary('Tests passed: 21\nErrors: 2\nFailures: 3\nOrphans: 1'),
    { passed: 21, errors: 2, failures: 3, orphans: 1 }
  )
  assert.deepEqual(
    getSummary('5 passed, 1 failure, 1 error, 0 orphans'),
    { passed: 5, errors: 1, failures: 1, orphans: 0 }
  )
})

test('parses adb device records, including an empty device list', () => {
  assert.deepEqual(parseAdbDevices('List of devices attached\nemulator-5554 device product:foo model:Pixel_8\nunauthorized unauthorized'), [
    { serial: 'emulator-5554', state: 'device', model: 'Pixel_8' },
    { serial: 'unauthorized', state: 'unauthorized', model: '' }
  ])
  assert.deepEqual(parseAdbDevices('List of devices attached\n'), [])
  const devices = [
    { serial: 'emulator-5554', state: 'device', model: 'Pixel_8' },
    { serial: 'usb-1', state: 'unauthorized', model: 'usb-1' },
    { serial: 'device-2', state: 'device', model: 'Pixel_9' }
  ]
  assert.equal(resolveAndroidDevice(devices, 'device-2')?.serial, 'device-2')
  assert.equal(resolveAndroidDevice(devices, 'usb-1'), undefined)
  assert.equal(resolveAndroidDevice(devices)?.serial, 'emulator-5554')
})

test('Android inspect tolerates an omitted request payload', async () => {
  const host = mockHost({
    settings: {
      adbPath: join(tmpdir(), 'missing-adb.exe'),
      godotExecutable: '',
      defaultProjectRoot: '',
      packageName: '',
      exportPreset: 'Android'
    }
  })
  const worker = await mountWorker(workerModule, { host })
  try {
    const state = await worker.request('android.inspect', undefined)
    assert.equal(state.connected, false)
    assert.deepEqual(state.devices, [])
  } finally {
    await worker.deactivate()
  }
})



test('startOwned cleans up a failed Godot launch and allows a retry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'game-ops-spawn-'))
  const invalidGodot = join(root, 'invalid-godot.exe')
  writeFileSync(join(root, 'project.godot'), 'config_version=5\n')
  writeFileSync(invalidGodot, 'not a Windows executable')
  const host = mockHost({
    settings: {
      defaultProjectRoot: root,
      godotExecutable: invalidGodot
    }
  })
  const worker = await mountWorker(workerModule, { host })
  try {
    const first = await worker.request('game.run', { mode: 'gles3' })
    assert.equal(first.ok, false)
    const { processes } = await worker.request('game.processes', undefined)
    assert.equal(processes.some((process) => process.id === 'godot-gles3' && process.status === 'running'), false)

    const second = await worker.request('game.run', { mode: 'gles3' })
    assert.equal(second.ok, false)
    assert.ok(!second.message.includes('already running'))
  } finally {
    await worker.deactivate()
    rmSync(root, { recursive: true, force: true })
  }
})

test('game.copyOutput rejects empty or whitespace-only text', async () => {
  const host = mockHost()
  const worker = await mountWorker(workerModule, { host })
  try {
    assert.equal((await worker.request('game.copyOutput', { text: '' })).ok, false)
    assert.equal((await worker.request('game.copyOutput', { text: '   ' })).ok, false)
  } finally {
    await worker.deactivate()
  }
})





test('work.cancellable lists the allowed names and work.cancel rejects everything else', async () => {
  const host = mockHost()
  const worker = await mountWorker(workerModule, { host })
  try {
    const { names } = await worker.request('work.cancellable', undefined)
    assert.deepEqual(names, ['android.build', 'android.buildAab', 'web.build', 'android.install', 'android.connect', 'android.pair', 'android.goWireless', 'phones.connect', 'phones.pair', 'hosts.scan', 'hosts.connect', 'server.connect', 'tools.detect', 'game.test'])
    assert.equal((await worker.request('work.cancel', { name: 'save.restore' })).cancelled, false)
    assert.equal((await worker.request('work.cancel', { name: 'mirror.sync' })).ok, false)
    assert.equal((await worker.request('work.cancel', { name: 'android.build' })).cancelled, false)
  } finally {
    await worker.deactivate()
  }
})

test('childEnv fills in home variables missing from the worker environment', () => {
  const env = workerModule.childEnv({ PATH: 'x' }, 'C:\\Users\\tester')
  assert.equal(env.USERPROFILE, 'C:\\Users\\tester')
  assert.equal(env.HOME, 'C:\\Users\\tester')
  if (process.platform === 'win32') assert.equal(env.ProgramData, 'C:\\ProgramData')
  assert.equal(workerModule.childEnv({ USERPROFILE: 'keep', HOME: 'keep2' }, 'other').USERPROFILE, 'keep')
})

test('parses Web preset names from export_presets.cfg and ignores option sections', () => {
  const text = '[preset.0]\r\nname="Android"\r\nplatform="Android"\r\n[preset.0.options]\r\nname="not a preset"\r\n[preset.1]\r\n  name = "Web"\r\nplatform="Web"\r\n'
  assert.deepEqual(parseExportPresetNames(text), ['Android', 'Web'])
  const dir = mkdtempSync(join(tmpdir(), 'game-ops-web-'))
  try {
    assert.equal(readExportPresetNames(dir), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('static path resolution refuses traversal and encoded escapes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'game-ops-web-'))
  try {
    assert.equal(resolveStaticPath(dir, '/'), join(resolve(dir), 'index.html'))
    for (const path of [
      '/../secret.txt',
      '/..%2F..%2Fsecret.txt',
      '/%2e%2e/secret.txt',
      '/a%00b',
      '/%E0%A4%A',
      '/..\\secret.txt',
      '/sub/..%5C..%5Csecret.txt'
    ]) {
      assert.equal(resolveStaticPath(dir, path), null)
    }
    assert.equal(resolveStaticPath(dir, '/index.wasm?v=1'), join(resolve(dir), 'index.wasm'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('local web server serves Godot files with COOP/COEP, no-store and no directory listing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'game-ops-web-'))
  const webDir = join(root, 'web')
  mkdirSync(join(webDir, 'sub'), { recursive: true })
  writeFileSync(join(webDir, 'index.html'), '<html>v1</html>')
  writeFileSync(join(webDir, 'index.wasm'), Buffer.from([0, 97, 115, 109]))
  writeFileSync(join(webDir, 'index.pck'), 'pck')
  writeFileSync(join(webDir, 'sub', 'a.txt'), 'a')
  writeFileSync(join(root, 'secret.txt'), 'secret')
  const { server, port } = await startStaticServer(webDir, 0)
  try {
    const index = await fetch(`http://127.0.0.1:${port}/`)
    assert.equal(index.status, 200)
    assert.ok(index.headers.get('content-type')?.startsWith('text/html'))
    assert.equal(index.headers.get('cross-origin-opener-policy'), 'same-origin')
    assert.equal(index.headers.get('cross-origin-embedder-policy'), 'require-corp')
    assert.equal(index.headers.get('cache-control'), 'no-store')
    assert.equal(await index.text(), '<html>v1</html>')

    const wasm = await fetch(`http://127.0.0.1:${port}/index.wasm`)
    assert.equal(wasm.headers.get('content-type'), 'application/wasm')
    const pck = await fetch(`http://127.0.0.1:${port}/index.pck`)
    assert.equal(pck.headers.get('content-type'), 'application/octet-stream')

    assert.equal((await fetch(`http://127.0.0.1:${port}/sub/`)).status, 404)
    assert.equal((await fetch(`http://127.0.0.1:${port}/sub`)).status, 404)
    assert.equal((await fetch(`http://127.0.0.1:${port}/..%2Fsecret.txt`)).status, 403)
    assert.equal((await fetch(`http://127.0.0.1:${port}/`, { method: 'POST' })).status, 405)

    writeFileSync(join(webDir, 'index.html'), '<html>v2</html>')
    const rebuilt = await fetch(`http://127.0.0.1:${port}/`)
    assert.equal(await rebuilt.text(), '<html>v2</html>')

    const head = await fetch(`http://127.0.0.1:${port}/index.pck`, { method: 'HEAD' })
    assert.equal(head.status, 200)
    assert.equal(head.headers.get('content-length'), '3')
    assert.equal((server.address() as { address: string }).address, '127.0.0.1')
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
    rmSync(root, { recursive: true, force: true })
  }
})

test('local web server falls back to the next free port', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'game-ops-web-'))
  const blocker = createServer()
  let started: { server: import('node:http').Server; port: number } | undefined
  try {
    await new Promise<void>((resolveListen, rejectListen) => {
      blocker.once('error', rejectListen)
      blocker.listen(0, '127.0.0.1', () => resolveListen())
    })
    const busyPort = (blocker.address() as { port: number }).port
    started = await startStaticServer(dir, busyPort, 5)
    if (busyPort !== 65535) assert.ok(started.port !== busyPort)
  } finally {
    if (started) {
      started.server.closeAllConnections()
      await new Promise<void>((resolveClose) => started!.server.close(() => resolveClose()))
    }
    blocker.closeAllConnections()
    await new Promise<void>((resolveClose) => blocker.close(() => resolveClose()))
    rmSync(dir, { recursive: true, force: true })
  }
})

test('serveWeb reuses one server and worker deactivation stops it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'game-ops-web-'))
  writeFileSync(join(dir, 'index.html'), '<html></html>')
  try {
    const first = await serveWeb(dir, 0)
    const again = await serveWeb(dir, 0)
    assert.equal(again.port, first.port)
    assert.equal(webServerUrl(), `http://127.0.0.1:${first.port}/`)

    await workerModule.deactivate()
    assert.equal(webServerUrl(), '')
    let threw = false
    try {
      await fetch(`http://127.0.0.1:${first.port}/`)
    } catch {
      threw = true
    }
    assert.equal(threw, true)
  } finally {
    await stopWeb()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('web.build explains a missing Web preset without starting Godot', async () => {
  const root = mkdtempSync(join(tmpdir(), 'game-ops-web-'))
  writeFileSync(join(root, 'project.godot'), 'config_version=5\n')
  writeFileSync(join(root, 'export_presets.cfg'), '[preset.0]\nname="Android"\n')
  const host = mockHost({
    settings: {
      defaultProjectRoot: root,
      godotExecutable: process.execPath,
      webExportPreset: 'Web'
    }
  })
  const worker = await mountWorker(workerModule, { host })
  try {
    const result = await worker.request('web.build', undefined)
    assert.equal(result.ok, false)
    assert.equal(result.hint?.title, 'Web export preset missing')
    assert.match(result.hint!.what, /no preset named "Web" \(found: Android\)/)
    assert.equal(existsSync(join(root, WEB_DIR)), false)

    const state = await worker.request('web.inspect', undefined) as {
      presetFound: boolean
      built: boolean
      serving: boolean
      presetNames: string[]
    }
    assert.equal(state.presetFound, false)
    assert.equal(state.built, false)
    assert.equal(state.serving, false)
    assert.deepEqual(state.presetNames, ['Android'])

    const serve = await worker.request('web.serve', { action: 'start' })
    assert.equal(serve.ok, false)
    assert.match(serve.message, /Build Web first/)
  } finally {
    await worker.deactivate()
    rmSync(root, { recursive: true, force: true })
  }
})

test('web.build with a fake Godot fails cleanly and reports the build files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'game-ops-web-'))
  writeFileSync(join(root, 'project.godot'), 'config_version=5\n')
  writeFileSync(join(root, 'export_presets.cfg'), '[preset.0]\nname="Web"\n')
  writeFileSync(join(root, 'fake-godot.exe'), 'not a Windows executable')
  const host = mockHost({
    settings: {
      defaultProjectRoot: root,
      godotExecutable: join(root, 'fake-godot.exe'),
      webExportPreset: 'Web'
    }
  })
  const worker = await mountWorker(workerModule, { host })
  try {
    const result = await worker.request('web.build', undefined)
    assert.equal(result.ok, true)
    const done = await waitWebJob(worker)
    assert.equal(done.job?.ok, false)

    mkdirSync(join(root, WEB_DIR), { recursive: true })
    writeFileSync(join(root, WEB_DIR, 'index.html'), 'x')
    writeFileSync(join(root, WEB_DIR, 'index.wasm'), 'yy')
    const inspect = await worker.request('web.inspect', undefined) as {
      built: boolean
      files: Array<{ name: string; size: number }> | Record<string, { size: number }>
    }
    assert.equal(inspect.built, true)
    const files = inspect.files
    const names = Array.isArray(files) ? files.map((file) => file.name) : Object.keys(files)
    assert.ok(names.includes('index.html'))
    assert.ok(names.includes('index.wasm'))
    const wasm = Array.isArray(files) ? files.find((file) => file.name === 'index.wasm') : files['index.wasm']
    assert.equal(wasm?.size, 2)
  } finally {
    await worker.deactivate()
    rmSync(root, { recursive: true, force: true })
  }
})

test('output filter strips ANSI and collapses Godot export progress', () => {
  const filter = createOutputFilter()
  const results = []
  for (let percent = 0; percent <= 100; percent += 1) {
    const result = filter(`\x1b[90m[ ${percent}% ] savepack | Storing File: res://f${percent}.png\x1b[0m`)
    if (result) results.push(result)
  }
  assert.equal(results.length, 11)
  for (const result of results) {
    assert.match(result.text, /^\[ \d+% \] savepack$/)
    assert.equal(result.text.includes('\x1b'), false)
  }
  assert.equal(filter('Storing File: res://x.png'), null)
  assert.deepEqual(
    filter('\x1b[1mERROR: Resource file not found: res://assets/data/a.tres\x1b[0m'),
    { text: 'ERROR: Resource file not found: res://assets/data/a.tres', important: true }
  )
  assert.equal(stripAnsi('\x1b[90mhi\x1b[0m'), 'hi')
})

test('jsonSafe drops undefined fields', () => {
  assert.deepEqual(jsonSafe({ ok: true, hint: undefined, n: 1 }), { ok: true, n: 1 })
  assert.equal('hint' in jsonSafe({ hint: undefined }), false)
})

type MountedWorker = Awaited<ReturnType<typeof mountWorker>>
type GodotRunner = NonNullable<Parameters<typeof setGodotRunner>[0]>

function assertPlainJson(value: unknown) {
  const seen = new Set<unknown>()
  const walk = (current: unknown) => {
    assert.notEqual(current, undefined)
    if (typeof current === 'number') assert.equal(Number.isFinite(current), true)
    if (Array.isArray(current)) {
      for (const child of current) walk(child)
      return
    }
    if (current && typeof current === 'object') {
      if (seen.has(current)) throw new Error('cycle in JSON value')
      seen.add(current)
      for (const child of Object.values(current as Record<string, unknown>)) walk(child)
    }
  }
  walk(value)
  const json = JSON.stringify(value)
  if (json === undefined) throw new Error('value is not JSON serializable')
  assert.ok(json.length < 1048576)
}

function writeWebFiles(dest: string, names = ['index.html', 'index.js', 'index.wasm', 'index.pck']) {
  if (dest.startsWith('--')) return // the --import step has no output path
  const dir = dirname(dest)
  mkdirSync(dir, { recursive: true })
  for (const name of names) writeFileSync(join(dir, name), name)
}

async function withWebProject(runner: GodotRunner, body: (worker: MountedWorker, root: string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'game-ops-webbuild-'))
  writeFileSync(join(root, 'project.godot'), 'config_version=5\n')
  writeFileSync(join(root, 'export_presets.cfg'), '[preset.0]\nname="Web"\n')
  writeFileSync(join(root, 'fake-godot.exe'), '')
  const host = mockHost({
    settings: {
      defaultProjectRoot: root,
      godotExecutable: join(root, 'fake-godot.exe'),
      webExportPreset: 'Web'
    }
  })
  const worker = await mountWorker(workerModule, { host })
  setGodotRunner(runner)
  try {
    await body(worker, root)
  } finally {
    setGodotRunner(null)
    await worker.deactivate()
    rmSync(root, { recursive: true, force: true })
  }
}

type WebInspect = { built: boolean; files: Array<{ name: string }>; outputDir: string; script: boolean; job: { running: boolean; ok: boolean; message: string; hint: { title: string } | null; startedAt: number; finishedAt: number; script: boolean } | null }
async function waitWebJob(worker: MountedWorker): Promise<WebInspect> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const state = await worker.request('web.inspect', undefined) as unknown as WebInspect
    if (state.job && !state.job.running) return state
    await new Promise((resolveWait) => setTimeout(resolveWait, 10))
  }
  throw new Error('web build did not finish')
}

test('web.build success returns plain JSON and refreshes build info', async () => {
  const calls: string[][] = []
  await withWebProject(async (_cmd, args, _cwd, _timeoutMs, onOutput) => {
    calls.push(args)
    onOutput?.('stdout', '\x1b[90m[ 24% ] savepack | Storing File: res://a.png\x1b[0m\n')
    writeWebFiles(args[args.length - 1])
    return { code: 0, stdout: '', stderr: '' }
  }, async (worker, root) => {
    const result = await worker.request('web.build', undefined)
    assert.equal(result.ok, true)
    assert.match(result.message, /^Web build started/)
    assertPlainJson(result)
    const state = await waitWebJob(worker)
    assert.equal(state.job?.ok, true)
    assert.match(state.job?.message ?? '', /exit 0; index\.html, index\.js, index\.wasm, index\.pck present/)
    assert.equal(state.job?.hint, null)
    assert.equal(state.built, true)
    assert.equal(state.files.length, 4)
    assertPlainJson(state)
    // calls[0] is the --import step
    assert.ok(calls[1].includes('--export-release'))
    assert.ok(calls[1].includes('Web'))
  })
})

test('work.cancel stops a background web.build and the job message is Cancelled.', async () => {
  let calls = 0
  await withWebProject(async (_cmd, _args, cwd, timeoutMs, onOutput, env) => {
    calls += 1
    return run(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], cwd, timeoutMs, onOutput, env)
  }, async (worker) => {
    const result = await worker.request('web.build', undefined)
    assert.equal(result.ok, true)
    assert.equal((await worker.request('work.cancel', { name: 'web.build' })).cancelled, true)
    const state = await waitWebJob(worker)
    assert.equal(state.job?.ok, false)
    assert.equal(state.job?.message, 'Cancelled.')
    assert.equal(calls, 1)
  })
})

test('work.cancel stops a background android.build and the job message is Cancelled.', async () => {
  const root = mkdtempSync(join(tmpdir(), 'game-ops-androidbuild-'))
  writeFileSync(join(root, 'project.godot'), 'config_version=5\n')
  writeFileSync(join(root, 'export_presets.cfg'), '[preset.0]\nname="Android"\nplatform="Android"\n')
  writeFileSync(join(root, 'fake-godot.exe'), '')
  const host = mockHost({
    settings: {
      defaultProjectRoot: root,
      godotExecutable: join(root, 'fake-godot.exe'),
      adbPath: join(tmpdir(), 'missing-adb.exe'),
      exportPreset: 'Android'
    }
  })
  const worker = await mountWorker(workerModule, { host })
  setGodotRunner(async (_cmd, _args, cwd, timeoutMs, onOutput, env) =>
    run(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], cwd, timeoutMs, onOutput, env))
  try {
    const result = await worker.request('android.build', undefined)
    assert.equal(result.ok, true)
    assert.equal((await worker.request('work.cancel', { name: 'android.build' })).cancelled, true)
    let job: { running: boolean; ok: boolean; message: string } | null = null
    for (let attempt = 0; attempt < 500; attempt += 1) {
      job = (await worker.request('android.job', undefined)).job
      if (job && !job.running) break
      await new Promise((resolveWait) => setTimeout(resolveWait, 10))
    }
    assert.ok(job)
    assert.equal(job.ok, false)
    assert.equal(job.message, 'Cancelled.')
  } finally {
    setGodotRunner(null)
    await worker.deactivate()
    rmSync(root, { recursive: true, force: true })
  }
})

test('web.build non-zero exit surfaces deduped Godot errors', async () => {
  await withWebProject(async (_cmd, _args, _cwd, _timeoutMs, onOutput) => {
    const error = '\x1b[1mERROR: Resource file not found: res://assets/data/x.tres (expected type: Resource)\x1b[0m\n   at: _export_customize (res://addons/a.gd:10)\n'
    onOutput?.('stderr', error)
    onOutput?.('stderr', error)
    return { code: 1, stdout: '', stderr: '...' }
  }, async (worker) => {
    const result = await worker.request('web.build', undefined)
    assert.equal(result.ok, true)
    assert.match(result.message, /^Web build started/)
    assertPlainJson(result)
    const state = await waitWebJob(worker)
    const job = state.job
    assert.ok(job)
    assert.equal(job.ok, false)
    assertPlainJson(state)
    assert.match(job.message, /^Web export failed \(exit 1\)\./)
    assert.match(job.message, /Missing after build: index\.html, index\.js, index\.wasm, index\.pck\./)
    assert.equal(job.message.split('Resource file not found').length - 1, 1)
    assert.ok(job.hint)
    assert.equal(state.built, false)
  })
})

test('web.build with exit 0 but a missing file fails', async () => {
  await withWebProject(async (_cmd, args) => {
    writeWebFiles(args[args.length - 1], ['index.html', 'index.js', 'index.wasm'])
    return { code: 0, stdout: '', stderr: '' }
  }, async (worker) => {
    const result = await worker.request('web.build', undefined)
    assert.equal(result.ok, true)
    assert.match(result.message, /^Web build started/)
    assertPlainJson(result)
    const state = await waitWebJob(worker)
    const job = state.job
    assert.ok(job)
    assert.equal(job.ok, false)
    assert.match(job.message, /exit 0\)\. Missing after build: index\.pck\./)
    assertPlainJson(state)
  })
})

test('web.build timeout is reported', async () => {
  await withWebProject(async () => {
    return { code: -1, stdout: '', stderr: 'Command timed out.' }
  }, async (worker) => {
    const result = await worker.request('web.build', undefined)
    assert.equal(result.ok, true)
    assert.match(result.message, /^Web build started/)
    assertPlainJson(result)
    const state = await waitWebJob(worker)
    const job = state.job
    assert.ok(job)
    assert.equal(job.ok, false)
    assert.match(job.message, /timed out/)
    assertPlainJson(state)
  })
})

test('web.build huge output stays bounded', async () => {
  await withWebProject(async (_cmd, args, _cwd, _timeoutMs, onOutput) => {
    for (let index = 0; index < 2000; index += 1) {
      let chunk = ''
      for (let line = 0; line < 50; line += 1) {
        chunk += `[ ${index % 100}% ] savepack | Storing File: res://big/${index}.png\n`
      }
      if (index % 100 === 0) chunk += 'N'.repeat(10000) + '\n'
      onOutput?.('stdout', chunk)
    }
    writeWebFiles(args[args.length - 1])
    return { code: 0, stdout: 'x'.repeat(200000), stderr: '' }
  }, async (worker) => {
    const result = await worker.request('web.build', undefined)
    assert.equal(result.ok, true)
    assert.match(result.message, /^Web build started/)
    assertPlainJson(result)
    const state = await waitWebJob(worker)
    assert.equal(state.job?.ok, true)
    assertPlainJson(state)
  })
})

test('web.build refuses a second start and reports the running job', async () => {
  let release: (() => void) | undefined
  let started = false
  let released = false
  const runner: GodotRunner = async () => {
    started = true
    // The export has two steps (import, export): hold only until the first release.
    if (!released) await new Promise<void>((resolveWait) => {
      release = () => { released = true; resolveWait() }
    })
    return { code: 0, stdout: '', stderr: '' }
  }
  await withWebProject(runner, async (worker, root) => {
    let pending: Promise<unknown> | undefined
    try {
      pending = worker.request('web.build', undefined)
      for (let attempt = 0; attempt < 200 && !started; attempt += 1) {
        await new Promise((resolveWait) => setTimeout(resolveWait, 10))
      }
      assert.equal(started, true)
      const second = await worker.request('web.build', undefined)
      assert.equal(second.ok, false)
      assert.match(second.message, /already running/)
      const running = await worker.request('web.inspect', undefined) as unknown as WebInspect
      assert.equal(running.job?.running, true)
      assert.equal(running.job?.finishedAt, 0)
      assert.equal(running.job?.hint, null)
      assertPlainJson(running)
    } finally {
      release?.()
      await pending
      await waitWebJob(worker)
    }
  })
})

// Windows keeps a killed child's working folder locked for a moment, and rmSync does not retry that EPERM.
async function removeWhenFree(dir: string): Promise<void> {
  for (let left = 50; ; left--) {
    try { rmSync(dir, { recursive: true, force: true }); return } catch (error) { if (!left) throw error }
    await new Promise((done) => setTimeout(done, 100))
  }
}

test('Play skips the import step when the import cache is fresh', async () => {
  const root = mkdtempSync(join(tmpdir(), 'game-ops-skip-import-'))
  writeFileSync(join(root, 'project.godot'), 'config_version=5\n')
  mkdirSync(join(root, '.godot', 'imported'), { recursive: true })
  const exe = process.execPath
  const store = new Map<string, unknown>()
  const storage = {
    async get(key: string) { return store.get(key) },
    async set(key: string, value: unknown) { store.set(key, value) }
  }
  const cache = createImportCache(storage)
  const signature = (await cache.scan(root, exe)).all
  const host = mockHost({
    storage: { [`importSig:${root}`]: signature },
    settings: { defaultProjectRoot: root, godotExecutable: exe }
  })
  const worker = await mountWorker(workerModule, { host })
  try {
    const result = await worker.request('game.run', { mode: 'gles3' })
    assert.equal(result.ok, true)
    assert.match(result.message, /^GLES3 Play started$/)
  } finally {
    await worker.deactivate()
    await removeWhenFree(root)
  }
})

async function mountGodotWorkerWithFakeRelease(calls: { count: number }) {
  const root = mkdtempSync(join(tmpdir(), 'game-ops-release-editors-'))
  writeFileSync(join(root, 'project.godot'), 'config_version=5\n')
  mkdirSync(join(root, '.godot', 'imported'), { recursive: true })
  const exe = process.execPath
  const store = new Map<string, unknown>()
  const storage = {
    async get(key: string) { return store.get(key) },
    async set(key: string, value: unknown) { store.set(key, value) }
  }
  const cache = createImportCache(storage)
  const signature = (await cache.scan(root, exe)).all
  const host = mockHost({
    storage: { [`importSig:${root}`]: signature },
    settings: { defaultProjectRoot: root, godotExecutable: exe }
  })
  workerModule.setReleasePlayEditorsForTest(async () => { calls.count++ })
  const worker = await mountWorker(workerModule, { host })
  const cleanup = async () => {
    workerModule.setReleasePlayEditorsForTest(null)
    workerModule.setActiveUnityPlayForTest(null)
    await worker.deactivate()
    await removeWhenFree(root)
  }
  return { root, worker, cleanup }
}

test('starting Godot releases play editors', async () => {
  const calls = { count: 0 }
  const { worker, cleanup } = await mountGodotWorkerWithFakeRelease(calls)
  try {
    const result = await worker.request('game.run', { mode: 'gles3' })
    assert.equal(result.ok, true)
    assert.ok(calls.count >= 1, 'releasePlayEditors called')
  } finally { await cleanup() }
})

test('starting Godot does not release play editors while a Unity job is in phase build', async () => {
  const calls = { count: 0 }
  const { worker, cleanup } = await mountGodotWorkerWithFakeRelease(calls)
  try {
    workerModule.setActiveUnityPlayForTest({
      job: () => ({ phase: 'build', running: true, root: '', orientation: null, errors: [] })
    } as never)
    const result = await worker.request('game.run', { mode: 'gles3' })
    assert.equal(result.ok, true)
    assert.equal(calls.count, 0)
  } finally { await cleanup() }
})

test('godot.autoImport defaults to enabled and persists toggles', async () => {
  const host = mockHost()
  const worker = await mountWorker(workerModule, { host })
  try {
    assert.deepEqual(await worker.request('godot.autoImport', undefined), { enabled: true })
    assert.deepEqual(await worker.request('godot.autoImport', { enabled: false }), { enabled: false })
    assert.deepEqual(await worker.request('godot.autoImport', {}), { enabled: false })
    assert.deepEqual(await worker.request('godot.autoImport', { enabled: true }), { enabled: true })
  } finally {
    await worker.deactivate()
  }
})

test('restart relaunches the running game project after the active project switches', async () => {
  if (process.platform !== 'win32') return // the fake Godot is built with the Windows C# compiler
  const csc = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'
  assert.equal(existsSync(csc), true, 'csc.exe is needed for the fake Godot executable')
  const dir = mkdtempSync(join(tmpdir(), 'game-ops-restart-'))
  const firstRoot = join(dir, 'first')
  const secondRoot = join(dir, 'second')
  const exe = join(dir, 'fake-godot.exe')
  const log = join(dir, 'launches.txt')
  let worker: MountedWorker | undefined
  try {
    for (const root of [firstRoot, secondRoot]) {
      mkdirSync(join(root, '.godot', 'imported'), { recursive: true })
      writeFileSync(join(root, 'project.godot'), 'config_version=5\n')
    }
    const source = join(dir, 'fake-godot.cs')
    writeFileSync(source, 'using System; using System.IO; class P { static void Main(string[] a) { File.AppendAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "launches.txt"), string.Join("\\t", a) + "\\n"); while (true) System.Threading.Thread.Sleep(1000); } }')
    assert.equal(spawnSync(csc, ['/nologo', `/out:${exe}`, source]).status, 0)
    const cache = createImportCache({
      async get() { return undefined },
      async set() {}
    })
    const storage: Record<string, string> = {}
    for (const root of [firstRoot, secondRoot]) storage[`importSig:${root}`] = (await cache.scan(root, exe)).all
    worker = await mountWorker(workerModule, {
      host: mockHost({ storage, settings: { defaultProjectRoot: firstRoot, godotExecutable: exe } })
    })
    const readLaunches = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split(/\r?\n/).filter(Boolean) : []
    const waitLaunches = async (count: number) => {
      for (let attempt = 0; attempt < 600; attempt += 1) {
        if (readLaunches().length >= count) return
        await new Promise((resolveWait) => setTimeout(resolveWait, 50))
      }
    }
    assert.equal((await worker.request('game.run', { mode: 'gles3' })).ok, true)
    await waitLaunches(1)
    assert.equal((await worker.request('game.selectProject', { path: secondRoot })).ok, true)
    assert.equal((await worker.request('game.restartGodot', undefined)).ok, true)
    await waitLaunches(2)
    const launches = readLaunches()
    assert.equal(launches.length, 2)
    assert.equal(launches[0].split('\t')[1], firstRoot)
    assert.equal(launches[1].split('\t')[0], '--path')
    assert.equal(launches[1].split('\t')[1], firstRoot)
  } finally {
    if (worker) await worker.deactivate()
    await removeWhenFree(dir)
  }
})

test('matchExternalGodot needs the project path on a boundary', () => {
  const listing = '123\tC:\\Godot\\godot.exe --path "C:\\Games\\MyGame"\r\n456\tgodot.exe --path C:\\Games\\MyGame2'
  assert.equal(matchExternalGodot(listing, 'C:\\Games\\MyGame'), '123')
  assert.equal(matchExternalGodot(listing, 'c:/games/mygame2'), '456')
  assert.equal(matchExternalGodot(listing, 'C:\\Games\\Other'), null)
  assert.equal(matchExternalGodot('456\tgodot.exe --path C:\\Games\\MyGame2', 'C:\\Games\\MyGame'), null)
})


test('project.saveOverride on one-way mirror stores in orca.storage and survives file overwrite; two-way/local use file', async () => {
  for (const oneWay of [true, false]) {
    const root = mkdtempSync(join(tmpdir(), 'game-ops-override-'))
    writeFileSync(join(root, 'project.godot'), 'config_version=5\n')
    const storage: Record<string, string> = {}
    const host = mockHost({ storage, settings: { defaultProjectRoot: root } })
    const worker = await mountWorker(workerModule, { host })
    workerModule.setOneWayMirrorCheckerForTest(async () => oneWay)
    try {
      const saved = await worker.request('project.saveOverride', { values: { appName: 'Saved Name' } }) as any
      assert.equal(saved.ok, true)
      if (oneWay) {
        assert.equal(saved.message, 'Saved on this computer (this folder is a read-only copy).')
        assert.equal(existsSync(join(root, '.godot-builder.json')), false)
        const cfg = await worker.request('project.config', undefined) as any
        assert.equal(cfg.values.appName, 'Saved Name')
      } else {
        assert.equal(existsSync(join(root, '.godot-builder.json')), true)
        const cfg = await worker.request('project.config', undefined) as any
        assert.equal(cfg.values.appName, 'Saved Name')
      }
    } finally {
      workerModule.setOneWayMirrorCheckerForTest(null)
      await worker.deactivate()
      rmSync(root, { recursive: true, force: true })
    }
  }
})

test('project.saveOverride refuses when sync state is unknown and saves nothing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'game-ops-override-unknown-'))
  writeFileSync(join(root, 'project.godot'), 'config_version=5\n')
  const storage: Record<string, string> = {}
  const host = mockHost({ storage, settings: { defaultProjectRoot: root } })
  const worker = await mountWorker(workerModule, { host })
  workerModule.setOneWayMirrorCheckerForTest(async () => 'unknown')
  try {
    const saved = await worker.request('project.saveOverride', { values: { appName: 'Should Not Save' } }) as any
    assert.equal(saved.ok, false)
    assert.equal(saved.message, 'Could not read the sync state; nothing was saved. Try again.')
    assert.equal(existsSync(join(root, '.godot-builder.json')), false)
    assert.equal(Object.values(storage).some((v) => typeof v === 'string' && v.includes('Should Not Save')), false)
  } finally {
    workerModule.setOneWayMirrorCheckerForTest(null)
    await worker.deactivate()
    rmSync(root, { recursive: true, force: true })
  }
})

test('Unity analytics and boot noise is hidden, the game\'s own network errors are not', () => {
  const filter = createOutputFilter()
  assert.equal(filter('Curl error 6: Could not resolve host: cdp.cloud.unity3d.com'), null)
  assert.equal(filter('    "memorysetup-temp-allocator-size-gfx=262144"'), null)
  assert.ok(filter('Curl error 6: Could not resolve host: api.mygame.com'))
})
