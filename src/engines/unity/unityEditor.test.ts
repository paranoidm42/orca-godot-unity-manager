import { test } from 'node:test'
import { deepEqual, equal, match } from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createUnityEditor, manifestNeedsPipeline } from './unityEditor'
import type { UnityResult } from './unityCli'

const ROOT = 'C:\\Games\\Snow'
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'))
const ok = (data: unknown): UnityResult => ({ ok: true, data, code: null, message: null, warnings: [] })

function memStorage(initial?: Record<string, unknown>) {
  const map = new Map(Object.entries(initial ?? {}))
  return { map, storage: { async get(k: string) { return map.get(k) ?? null }, async set(k: string, v: unknown) { map.set(k, v) }, async delete(k: string) { map.delete(k) } } }
}

function fake(responses: Record<string, UnityResult>, opts: { manifest?: string; oneWay?: boolean; locked?: boolean | (() => boolean); alive?: boolean; unityPid?: boolean; killed?: number[]; store?: ReturnType<typeof memStorage>; descriptor?: { pid: number; mode: 'batchmode' | 'other'; lastHeartbeat: string | number | null } | null } = {}) {
  const calls: string[][] = []
  const cli = { async call(args: readonly string[]) {
    calls.push([...args])
    const key = args[0] === 'command' ? (args[1] === 'editor.playmode' ? 'playmode' : 'console') : args[0]
    return responses[key] ?? ok({})
  } }
  const store = opts.store ?? memStorage()
  const ed = createUnityEditor(cli, {
    exists: () => true,
    readText: () => opts.manifest ?? '{"dependencies":{"com.unity.pipeline":"file:../x"}}',
    isOneWayMirror: async () => !!opts.oneWay,
    lockHeld: () => typeof opts.locked === 'function' ? opts.locked() : opts.locked ?? true,
    readDescriptor: () => opts.descriptor ?? null,
    now: () => 1000,
    delay: async () => {},
    storage: store.storage,
    pidAlive: () => opts.alive ?? false,
    isUnityPid: () => opts.unityPid ?? true,
    killTree: async (pid: number) => { opts.killed?.push(pid); return true },
  })
  return { ed, calls, store }
}

// A real windowed Editor reports no `batchmode` at all (CLI 1.3.0).
const windowed = ({ batchmode: _batchmode, ...rest }: Record<string, unknown>) => rest

test('status is starting, not closed, while the project loads', async () => {
  const notReady: UnityResult = { ok: false, data: null, code: 'STATUS_NOT_READY', message: 'main thread', warnings: [] }
  equal((await fake({ status: notReady }, { locked: true }).ed.status(ROOT)).state, 'starting')
  equal((await fake({ status: notReady }, { locked: false }).ed.status(ROOT)).state, 'closed')
})

test('status maps fixture ready/batchmode to ready+pid, window when batchmode is absent, closed when none', async () => {
  const ready = fixture('editor-status.json')
  const a = fake({ status: ok(ready.data) })
  deepEqual(await a.ed.status(ROOT), { ok: true, code: null, message: 'Editor is ready.', state: 'ready', pid: 29788 })
  deepEqual(a.calls[0], ['status'])

  const win = fake({ status: ok({ instances: [windowed(ready.data.instances[0])] }) })
  equal((await win.ed.status(ROOT)).state, 'window')

  const closed = fake({ status: ok({ instances: [] }) }, { locked: false })
  deepEqual(await closed.ed.status(ROOT), { ok: true, code: null, message: 'Editor is closed.', state: 'closed', pid: null })

  const starting = fake({ status: ok({ instances: [{ pid: 1, state: 'starting', batchmode: true, projectPath: ROOT }] }) })
  equal((await starting.ed.status(ROOT)).state, 'starting')
})

test('start needs consent when pipeline missing, installs with consent+--no-skill, then opens as job', async () => {
  const { ed, calls } = fake({ open: ok({}), pipeline: ok({}) }, { manifest: '{"dependencies":{}}', locked: false })
  const refused = await ed.start(ROOT)
  equal(refused.ok, false); equal(refused.needsPipeline, true); deepEqual(calls.map((call) => call[0]), [])
  calls.length = 0
  const started = await ed.start(ROOT, { consentPipeline: true })
  equal(started.ok, true); equal(started.job?.running, true)
  deepEqual(calls[0], ['pipeline', 'install', '--project-path', ROOT, '--no-skill'])
  deepEqual(calls[1], ['open', ROOT, '--batchmode'])
  await new Promise<void>((r) => setImmediate(r))
  equal((await ed.status(ROOT)).state, 'closed')
})

test('start skips pipeline install when manifest has com.unity.pipeline; one-way mirrors refused', async () => {
  const { ed, calls } = fake({ open: ok({}) }, { locked: false })
  equal(manifestNeedsPipeline('{"dependencies":{"com.unity.pipeline":"1"}}'), false)
  equal(manifestNeedsPipeline('{"dependencies":{}}'), true)
  equal((await ed.start(ROOT)).ok, true)
  equal(calls[0][0], 'open')

  const mirror = fake({}, { oneWay: true })
  match((await mirror.ed.start(ROOT)).message, /one-way mirror/)
  match((await mirror.ed.compile(ROOT)).message, /one-way mirror/)
  equal(mirror.calls.length, 0)
})

test('stop closes background and window Editors via close --if-saved, never with unsaved work', async () => {
  const ready = fixture('editor-status.json')
  const { ed, calls } = fake({ status: ok(ready.data), close: ok(fixture('editor-close.json').data) })
  equal((await ed.stop(ROOT)).ok, true)
  deepEqual(calls[1], ['close', ROOT, '--if-saved', '--timeout', '60'])

  const instances = [windowed(ready.data.instances[0])]
  const win = fake({ status: ok({ instances }), close: ok({ closed: true }) })
  equal((await win.ed.stop(ROOT)).ok, true)
  deepEqual(win.calls[1], ['close', ROOT, '--if-saved', '--timeout', '60'])

  const unsaved: UnityResult = { ok: false, data: null, code: 'PROJECTS_CLOSE_UNSAVED', message: 'x', warnings: [] }
  const refused = await fake({ status: ok({ instances }), close: unsaved }).ed.stop(ROOT)
  equal(refused.ok, false); match(refused.message, /unsaved changes/)
})

test('compile maps fixture errors to file/line/code/message even on failure; console passes entries through', async () => {
  const broken = fixture('editor-broken.json')
  const { ed, calls } = fake({
    recompile: { ok: false, data: broken.data, code: 'CS1525', message: 'Invalid expression', warnings: [] },
    console: ok(fixture('editor-console.json')),
  })
  const c = await ed.compile(ROOT)
  equal(c.ok, false)
  deepEqual(c.errors, [{ file: 'Assets\\Broken.cs', line: 1, code: 'CS1525', message: "Invalid expression term ';'" }])
  deepEqual(calls[0].slice(0, 2), ['recompile', ROOT])
  equal(c.message, 'Compilation failed with 1 error(s).')

  const con = await ed.console(ROOT)
  equal(con.ok, true); equal(con.entries.length, 1); equal(con.entries[0].level, 'error'); equal(con.compilationFailed, true)
  deepEqual(calls[1], ['command', 'console', 'get', '--project-path', ROOT])
})

test('no reported instance means closed, or another Unity when the project is locked', async () => {
  const none: UnityResult = { ok: false, data: null, code: 'STATUS_NO_INSTANCES', message: 'No Unity Editor instances found', warnings: [] }
  equal((await fake({ status: none }, { locked: false }).ed.status(ROOT)).state, 'closed')
  const locked = fake({ status: none }, { locked: true })
  equal((await locked.ed.status(ROOT)).state, 'window')
  equal((await locked.ed.start(ROOT)).code, 'EDITOR_WINDOW')
  equal((await locked.ed.stop(ROOT)).ok, false)
})

test('a second check of still broken code reads the errors from the console', async () => {
  const { ed } = fake({
    recompile: { ok: false, data: null, code: 'COMMAND_FAILED', message: 'Scripts still have compile errors; nothing was recompiled.', warnings: [] },
    console: ok(fixture('editor-console.json')),
  })
  deepEqual((await ed.compile(ROOT)).errors, [{ file: 'Assets\\Broken.cs', line: 1, code: 'CS1525', message: "Invalid expression term ';'" }])
})

const flush = () => new Promise<void>((r) => setImmediate(r))

test('openWindow from closed opens plain, or with --until-ready --timeout 600 then playmode start', async () => {
  const ready = fixture('editor-status.json')
  const closed = fake({ status: ok({ instances: [] }), open: ok({}), playmode: ok({}) }, { locked: false })
  const r1 = await closed.ed.openWindow(ROOT)
  equal(r1.ok, true); equal(r1.job?.mode, 'window')
  await flush()
  deepEqual(closed.calls[0], ['open', ROOT])

  const withPlay = fake({ status: ok({ instances: [] }), open: ok({}), playmode: ok({}) }, { locked: false })
  await withPlay.ed.openWindow(ROOT, true)
  await flush(); await flush()
  deepEqual(withPlay.calls[0], ['open', ROOT, '--until-ready', '--timeout', '600'])
  deepEqual(withPlay.calls[1], ['command', 'editor.playmode', 'start', '--project-path', ROOT])
  equal(ready.data.instances[0].pid > 0, true)
})

test('openWindow stops a ready background Editor first; on a window it only sends play', async () => {
  const ready = fixture('editor-status.json')
  const bg = fake({ status: ok(ready.data), close: ok({}), open: ok({}), playmode: ok({}) })
  await bg.ed.openWindow(ROOT, true)
  await flush(); await flush()
  deepEqual(bg.calls.map((c) => c[0]), ['status', 'status', 'close', 'status', 'open', 'command'])
  deepEqual(bg.calls[4], ['open', ROOT, '--until-ready', '--timeout', '600'])

  const win = fake({ status: ok({ instances: [windowed(ready.data.instances[0])] }), playmode: ok({}) })
  await win.ed.openWindow(ROOT, true)
  await flush()
  deepEqual(win.calls[1], ['command', 'editor.playmode', 'start', '--project-path', ROOT])
  equal(win.calls.some((c) => c[0] === 'open'), false)
})

test('stop during a start cancels the job, kills the launched pid tree, Start works again and keeps lastReadyMs', async () => {
  let now = 1000
  let alive = true
  let ready = false
  const delayHolder: { release: (() => void) | null } = { release: null }
  const killed: number[] = []
  const store = memStorage()
  const readyData = fixture('editor-status.json').data
  const cli = { async call(args: readonly string[]) {
    if (args[0] === 'open') return ok({ launchedPid: 4242 })
    if (args[0] === 'status') return ready ? ok(readyData) : ok({ instances: [] })
    return ok({})
  } }
  const ed = createUnityEditor(cli, {
    exists: () => true,
    readText: () => '{"dependencies":{"com.unity.pipeline":"1"}}',
    now: () => now,
    delay: () => new Promise<void>((r) => { delayHolder.release = r }),
    storage: store.storage,
    pidAlive: () => alive,
    isUnityPid: () => true,
    killTree: async (pid: number) => { killed.push(pid); alive = false; return true },
  })
  const started = await ed.start(ROOT)
  equal(started.job?.running, true); equal(started.job?.mode, 'background'); equal(started.job?.lastReadyMs, null)
  await flush(); await flush()
  deepEqual(store.map.get('unityBackground'), { root: ROOT, pid: 4242, startedAt: 1000 })
  const stopped = await ed.stop(ROOT)
  equal(stopped.ok, true); match(stopped.message, /Start cancelled\./)
  deepEqual(killed, [4242]); equal(store.map.has('unityBackground'), false)
  equal(started.job?.running, false); equal(started.job?.message, 'Start cancelled.')
  equal((await ed.status(ROOT)).state, 'closed')
  delayHolder.release?.(); await flush()
  equal(started.job?.message, 'Start cancelled.')
  // Start works again; a ready poll finishes the job and records lastReadyMs.
  alive = true; ready = false; now = 1000
  const done = await ed.start(ROOT)
  equal(done.ok, true)
  await flush(); await flush()
  ready = true; now = 46000; delayHolder.release?.(); await flush()
  equal(store.map.has('unityBackground'), false)
  const next = await ed.start(ROOT)
  equal(next.ok, true); equal(next.job?.lastReadyMs, 45000)
})

test('stop trusts the Editor state when Unity could not verify unsaved work', async () => {
  const unverified: UnityResult = { ok: false, data: null, code: 'PROJECTS_CLOSE_UNSAVED_UNVERIFIED', message: 'not closed', warnings: [] }
  const responses: Record<string, UnityResult> = { status: ok(fixture('editor-status.json').data), close: unverified }
  let locked = true
  const { ed } = fake(responses, { locked: () => locked })
  equal((await ed.stop(ROOT)).ok, false)
  const closing = ed.stop(ROOT)
  await Promise.resolve()
  locked = false
  responses.status = ok({ instances: [] })
  equal((await closing).ok, true)
})

test('saved live background pid is starting (never window), ready clears it, dead pid clears it', async () => {
  const ready = fixture('editor-status.json')
  const store = memStorage({ unityBackground: { root: ROOT, pid: 777, startedAt: 1000 } })
  const win = fake({ status: ok({ instances: [windowed(ready.data.instances[0])] }) }, { alive: true, store })
  const s = await win.ed.status(ROOT)
  equal(s.state, 'starting'); equal(s.pid, 777)

  const readyStore = memStorage({ unityBackground: { root: ROOT, pid: 777, startedAt: 1000 } })
  const bg = fake({ status: ok(ready.data) }, { alive: true, store: readyStore })
  equal((await bg.ed.status(ROOT)).state, 'ready')
  equal(readyStore.map.has('unityBackground'), false)

  const deadStore = memStorage({ unityBackground: { root: ROOT, pid: 777, startedAt: 1000 } })
  const dead = fake({ status: ok({ instances: [windowed(ready.data.instances[0])] }) }, { alive: false, store: deadStore })
  equal((await dead.ed.status(ROOT)).state, 'window')
  equal(deadStore.map.has('unityBackground'), false)
})

test('stop while starting after a plugin restart kills only a Unity pid and clears the record', async () => {
  const killed: number[] = []
  const store = memStorage({ unityBackground: { root: ROOT, pid: 777, startedAt: 1000 } })
  const ed = fake({ status: ok({ instances: [] }) }, { alive: true, unityPid: true, killed, store, locked: false }).ed
  const r = await ed.stop(ROOT)
  equal(r.ok, true); match(r.message, /Start cancelled\./); deepEqual(killed, [777])
  equal(store.map.has('unityBackground'), false)
  equal((await ed.status(ROOT)).state, 'closed')
  equal((await ed.start(ROOT)).ok, true)

  const killed2: number[] = []
  const store2 = memStorage({ unityBackground: { root: ROOT, pid: 777, startedAt: 1000 } })
  const notUnity = fake({ status: ok({ instances: [] }) }, { alive: true, unityPid: false, killed: killed2, store: store2, locked: false }).ed
  equal((await notUnity.stop(ROOT)).ok, true)
  deepEqual(killed2, []); equal(store2.map.has('unityBackground'), false)
})

test('descriptor with live pid: batchmode ready, other window, no CLI call, token never exposed', async () => {
  const ready = fake({}, { alive: true, descriptor: { pid: 42, mode: 'batchmode', lastHeartbeat: 1 } })
  deepEqual(await ready.ed.status(ROOT), { ok: true, code: null, message: 'Editor is ready.', state: 'ready', pid: 42 })
  equal(ready.calls.length, 0)
  const win = fake({}, { alive: true, descriptor: { pid: 43, mode: 'other', lastHeartbeat: null } })
  equal((await win.ed.status(ROOT)).state, 'window')
  equal(win.calls.length, 0)
})

test('dead or non-Unity descriptor pid falls through; no descriptor + free lock is closed without CLI', async () => {
  const dead = fake({ status: ok({ instances: [] }) }, { alive: false, locked: false, descriptor: { pid: 42, mode: 'batchmode', lastHeartbeat: null } })
  equal((await dead.ed.status(ROOT)).state, 'closed')
  equal(dead.calls.length, 0)
  const reused = fake({ status: ok({ instances: [] }) }, { alive: true, unityPid: false, locked: false, descriptor: { pid: 42, mode: 'batchmode', lastHeartbeat: null } })
  equal((await reused.ed.status(ROOT)).state, 'closed')
  const closed = fake({}, { locked: false })
  deepEqual(await closed.ed.status(ROOT), { ok: true, code: null, message: 'Editor is closed.', state: 'closed', pid: null })
  equal(closed.calls.length, 0)
})
