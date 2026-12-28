import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { UnityCli } from './unityCli'
import { removeCliLeftovers } from './cliLeftovers'
import { readEditorDescriptor, type EditorDescriptor } from './editorDescriptor'

export type UnityEditorState = 'closed' | 'starting' | 'ready' | 'window'
export interface UnityEditorStatus { ok: boolean; code: string | null; message: string; state: UnityEditorState; pid: number | null }
export type UnityEditorJobMode = 'background' | 'window'
export interface UnityEditorJob { root: string; running: boolean; startedAt: number; finishedAt: number; ok: boolean; message: string; mode: UnityEditorJobMode; lastReadyMs: number | null }
export interface UnityEditorStartResult { ok: boolean; code: string | null; message: string; needsPipeline?: boolean; needsConsent?: boolean; job: UnityEditorJob | null }
export interface UnityCompileError { file: string; line: number | null; code: string; message: string }
export interface UnityCompileResult { ok: boolean; code: string | null; message: string; errors: UnityCompileError[] }
export interface UnityConsoleEntry { seq?: number; timestampUtc?: string; level?: string; logType?: string; message?: string; stackTrace?: string; [k: string]: unknown }
export interface UnityConsoleResult { ok: boolean; code: string | null; message: string; entries: UnityConsoleEntry[]; counts?: Record<string, number>; compilationFailed?: boolean }
export interface UnityBackgroundRecord { root: string; pid: number; startedAt: number }
export interface UnityEditorDeps {
  readText?(path: string): string | null
  exists?(path: string): boolean
  isOneWayMirror?(root: string): Promise<boolean>
  lockHeld?(root: string): boolean
  now?(): number
  delay?(ms: number): Promise<void>
  storage?: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void>; delete?(key: string): Promise<void> }
  storageKey?: string
  pidAlive?(pid: number): boolean | Promise<boolean>
  isUnityPid?(pid: number): boolean | Promise<boolean>
  killTree?(pid: number): boolean | Promise<boolean>
  readDescriptor?(root: string): EditorDescriptor | null
}
export const UNITY_BACKGROUND_KEY = 'unityBackground'
export const UNITY_PLAY_EDITOR_KEY = 'unityPlayEditor'
export interface UnityEditor {
  status(root: string): Promise<UnityEditorStatus>
  start(root: string, options?: { consentPipeline?: boolean }): Promise<UnityEditorStartResult>
  openWindow(root: string, play?: boolean): Promise<UnityEditorStartResult>
  stop(root: string): Promise<{ ok: boolean; code: string | null; message: string }>
  compile(root: string): Promise<UnityCompileResult>
  console(root: string): Promise<UnityConsoleResult>
  needsPipeline(root: string): boolean
}

export function manifestNeedsPipeline(manifestText: string | null): boolean {
  if (!manifestText) return true
  try {
    const m = JSON.parse(manifestText) as { dependencies?: Record<string, unknown> }
    const deps = m.dependencies ?? {}
    return !Object.keys(deps).some((k) => k === 'com.unity.pipeline' || k.startsWith('com.unity.pipeline@'))
  } catch { return true }
}

/** Compiler errors in the console, e.g. `Assets\\A.cs(1,31): error CS1525: text`, without repeats. */
export function compileErrorsFrom(entries: UnityConsoleEntry[]): UnityCompileError[] {
  const found = new Map<string, UnityCompileError>()
  for (const { message = '' } of entries) {
    const m = /^(.+?)\((\d+),\d+\): error (\w+): (.+)$/m.exec(message)
    if (m) found.set(m[0], { file: m[1], line: Number(m[2]), code: m[3], message: m[4] })
  }
  return [...found.values()]
}

const norm = (s: unknown) => typeof s === 'string' ? s.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() : ''
const errMsg = (e: unknown) => e instanceof Error ? e.message : String(e)

export function createUnityEditor(cli: Pick<UnityCli, 'call'>, deps: UnityEditorDeps = {}): UnityEditor {
  const readText = deps.readText ?? ((p: string) => { try { return readFileSync(p, 'utf8') } catch { return null } })
  const exists = deps.exists ?? existsSync
  const now = deps.now ?? Date.now
  const delay = deps.delay ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)))
  let job: UnityEditorJob | null = null
  let lastReadyMs: number | null = null
  let jobGen = 0
  let memSaved: UnityBackgroundRecord | null = null
  const pidAlive = deps.pidAlive ?? ((pid: number) => { try { process.kill(pid, 0); return true } catch { return false } })
  async function readSaved(): Promise<UnityBackgroundRecord | null> {
    let raw: unknown = memSaved
    if (deps.storage) { try { raw = await deps.storage.get(deps.storageKey ?? UNITY_BACKGROUND_KEY) } catch { raw = memSaved } }
    if (!raw || typeof raw !== 'object') return null
    const r = raw as Partial<UnityBackgroundRecord>
    return typeof r.root === 'string' && typeof r.pid === 'number' && r.pid > 0 ? { root: r.root, pid: r.pid, startedAt: typeof r.startedAt === 'number' ? r.startedAt : 0 } : null
  }
  async function saveSaved(rec: UnityBackgroundRecord): Promise<void> {
    memSaved = rec
    if (deps.storage) { try { await deps.storage.set(deps.storageKey ?? UNITY_BACKGROUND_KEY, rec) } catch { /* memory fallback above */ } }
  }
  async function clearSaved(): Promise<void> {
    memSaved = null
    if (deps.storage) { try { if (deps.storage.delete) await deps.storage.delete(deps.storageKey ?? UNITY_BACKGROUND_KEY); else await deps.storage.set(deps.storageKey ?? UNITY_BACKGROUND_KEY, null) } catch { /* ignore */ } }
  }
  async function savedLiveFor(root: string): Promise<UnityBackgroundRecord | null> {
    const saved = await readSaved()
    if (!saved || norm(saved.root) !== norm(root)) return null
    const alive = await Promise.resolve().then(() => pidAlive(saved.pid)).catch(() => false)
    const unity = alive && deps.isUnityPid ? await Promise.resolve().then(() => deps.isUnityPid!(saved.pid)).catch(() => false) : alive
    if (!unity) { await clearSaved(); return null }
    return saved
  }
  async function killSavedTree(pid: number): Promise<boolean> {
    if (deps.isUnityPid && !(await Promise.resolve().then(() => deps.isUnityPid!(pid)).catch(() => false))) return true // reused/dead pid: not ours to kill
    if (!deps.killTree) return false
    return Promise.resolve().then(() => deps.killTree!(pid)).catch(() => false)
  }

  function launchJob(root: string, mode: UnityEditorJobMode, message: string, work: () => Promise<{ ok: boolean; message: string }>): UnityEditorJob {
    const startedAt = now()
    const gen = ++jobGen
    const started: UnityEditorJob = { root, running: true, startedAt, finishedAt: 0, ok: false, message, mode, lastReadyMs }
    job = started
    void (async () => {
      let result: { ok: boolean; message: string }
      try { result = await work() } catch (e) { result = { ok: false, message: errMsg(e) } }
      if (gen !== jobGen || job !== started) return // cancelled by stop(): ignore the late result
      const finishedAt = now()
      if (result.ok && mode === 'background') lastReadyMs = finishedAt - startedAt
      job = { ...started, running: false, finishedAt, ok: result.ok, message: result.message, lastReadyMs }
    })()
    return started
  }

  function needsPipeline(root: string): boolean {
    return manifestNeedsPipeline(readText(join(root, 'Packages', 'manifest.json')))
  }
  async function mirrorRefused(root: string) {
    return !!(await deps.isOneWayMirror?.(root).catch(() => false))
  }
  const mirrorMsg = 'This project is on a one-way mirror (read-only copy); open the Editor from the original folder instead.'

  function exitReason(root: string): string {
    const log = readText(join(root, 'Logs', 'Editor.log')) ?? ''
    const errors = [...new Set(log.match(/^.*\(\d+,\d+\): error CS.*$/gm) ?? [])].slice(0, 5)
    return errors.length ? errors.join('\n') : 'Unity closed while starting. See Logs/Editor.log in the project.'
  }

  async function status(root: string): Promise<UnityEditorStatus> {
    const starting = job?.running === true && norm(job.root) === norm(root)
    const saved = await savedLiveFor(root)
    // Fast path, no CLI wait: a live Pipeline descriptor settles ready/window at once;
    // no descriptor with a free lock and nothing starting settles closed at once.
    // The CLI is only consulted while a start is pending or the lock is held without a descriptor.
    try {
      const descriptor = deps.readDescriptor ? deps.readDescriptor(root) : readEditorDescriptor(root, readText)
      // The file appears while the project is still importing, so a pending start is judged by the CLI below.
      if (descriptor && !(descriptor.mode === 'batchmode' && (starting || saved))) {
        const alive = await Promise.resolve().then(() => pidAlive(descriptor.pid)).catch(() => false)
        const unity = alive && deps.isUnityPid ? await Promise.resolve().then(() => deps.isUnityPid!(descriptor.pid)).catch(() => false) : alive
        if (unity) {
          if (descriptor.mode === 'batchmode') {
            return { ok: true, code: null, message: 'Editor is ready.', state: 'ready', pid: descriptor.pid }
          }
          return { ok: true, code: null, message: 'Unity is open in a window.', state: 'window', pid: descriptor.pid }
        }
      }
    } catch { /* fall through to the CLI path below */ }
    if (!starting && !saved && !deps.lockHeld?.(root)) {
      const failed = job && !job.running && !job.ok && norm(job.root) === norm(root) ? (job.message === 'Start cancelled.' ? job.message : `Last start failed: ${job.message}`) : ''
      return { ok: true, code: null, message: failed || 'Editor is closed.', state: 'closed', pid: null }
    }
    const savedStatus = (): UnityEditorStatus => ({ ok: true, code: null, message: 'Unity is loading the project…', state: 'starting', pid: saved?.pid ?? null })
    // The CLI only sees Editors with the Pipeline package; the lock file shows any other Unity using the project.
    const unseen = (): UnityEditorStatus => {
      if (saved) return savedStatus()
      const state: UnityEditorState = starting ? 'starting' : deps.lockHeld?.(root) ? 'window' : 'closed'
      const failed = state === 'closed' && job && !job.running && !job.ok && norm(job.root) === norm(root) ? (job.message === 'Start cancelled.' ? job.message : `Last start failed: ${job.message}`) : ''
      return { ok: true, code: null, message: failed || (state === 'window' ? 'Another Unity is using this project (a window or a build).' : `Editor is ${state}.`), state, pid: null }
    }
    const r = await cli.call(['status'])
    if (!r.ok) {
      if (r.code === 'STATUS_NO_INSTANCES') return unseen()
      // Any project's loading Editor causes this answer, so the lock file decides whether it is this one.
      if (r.code === 'STATUS_NOT_READY') return saved ? savedStatus() : starting || deps.lockHeld?.(root) ? { ok: true, code: null, message: 'Unity is loading the project…', state: 'starting', pid: null } : unseen()
      if (saved) return savedStatus()
      return { ok: false, code: r.code, message: r.message ?? 'Unity CLI failed.', state: 'closed', pid: null }
    }
    const data = (r.data ?? {}) as { instances?: unknown[]; items?: unknown[] }
    const list = (Array.isArray(data.instances) ? data.instances : Array.isArray(data.items) ? data.items : []) as Array<Record<string, unknown>>
    const wanted = norm(root)
    const inst = list.find((i) => norm(i.projectPath ?? i.project) === wanted) 
    if (!inst) return unseen()
    const pid = typeof inst.pid === 'number' ? inst.pid : null
    const raw = String(inst.state ?? '').toLowerCase()
    // Only a background Editor reports `batchmode`; a window leaves it out and must never be closed from here.
    const state: UnityEditorState = inst.batchmode !== true ? 'window' : raw === 'ready' ? 'ready' : raw === '' ? 'ready' : 'starting'
    // A live saved background pid means ours is still starting: never 'window', until a batchmode instance reports ready.
    if (saved && state !== 'ready') return { ...savedStatus(), pid: saved.pid }
    if (saved && state === 'ready') await clearSaved()
    return { ok: true, code: null, message: state === 'window' ? 'Unity is open in a window.' : `Editor is ${state}.`, state, pid }
  }

  async function start(rootRaw: string, options?: { consentPipeline?: boolean }): Promise<UnityEditorStartResult> {
    const root = (rootRaw ?? '').trim()
    const fail = (message: string, code: string | null = null, extra?: Partial<UnityEditorStartResult>): UnityEditorStartResult => ({ ok: false, code, message, job, ...extra })
    if (!root || !exists(join(root, 'ProjectSettings', 'ProjectVersion.txt'))) return fail('Select a Unity project first.', 'NOT_A_PROJECT')
    if (await mirrorRefused(root)) return fail(mirrorMsg, 'ONE_WAY_MIRROR')
    const current = await status(root)
    if (current.state === 'ready') return { ok: true, code: null, message: 'Editor ready.', job }
    if (current.state === 'window') return fail(current.message, 'EDITOR_WINDOW')
    if (job?.running || current.state === 'starting') return fail('The Unity Editor is already starting.', 'EDITOR_STARTING')
    removeCliLeftovers(root)
    const consent = options?.consentPipeline === true
    if (needsPipeline(root) && !consent) {
      return fail('This project is missing com.unity.pipeline. Installing it changes Packages/manifest.json. Allow it and start the Editor?', 'NEEDS_PIPELINE', { needsPipeline: true, needsConsent: true })
    }
    if (needsPipeline(root) && consent) {
      const r = await cli.call(['pipeline', 'install', '--project-path', root, '--no-skill'], { timeoutMs: 300_000 })
      if (!r.ok) return fail(r.message ?? 'Pipeline install failed.', r.code)
    }
    const started = launchJob(root, 'background', 'Editor starting…', async () => {
      const r = await cli.call(['open', root, '--batchmode'])
      if (!r.ok) return { ok: false, message: r.message ?? 'Editor failed to start.' }
      const data = (r.data ?? {}) as { launchedPid?: unknown; pid?: unknown }
      const pid = typeof data.launchedPid === 'number' ? data.launchedPid : typeof data.pid === 'number' ? data.pid : null
      if (!pid) return { ok: false, message: 'Unity did not report the launched Editor pid.' }
      if (!started.running) { await killSavedTree(pid).catch(() => false); return { ok: false, message: 'Start cancelled.' } }
      const startedAt = now()
      await saveSaved({ root, pid, startedAt })
      const deadline = startedAt + 1_800_000 // the first import of a big project takes long
      let gone = 0
      for (let polls = 0; polls < 900 && now() < deadline; polls++) {
        if (!started.running) return { ok: false, message: 'Start cancelled.' }
        const s = await status(root)
        if (s.state === 'ready') return { ok: true, message: 'Editor ready.' }
        if (!started.running) return { ok: false, message: 'Start cancelled.' }
        // The record disappears when the process dies (or, for a moment, when another call saw it ready), hence twice.
        gone = (await readSaved()) ? 0 : gone + 1
        if (gone >= 2) return { ok: false, message: exitReason(root) }
        await delay(2000)
      }
      if (!started.running) return { ok: false, message: 'Start cancelled.' }
      await clearSaved()
      return { ok: false, message: 'Editor did not become ready within 30 minutes.' }
    })
    return { ok: true, code: null, message: 'Editor starting…', job: started }
  }

  async function openWindow(rootRaw: string, play = false): Promise<UnityEditorStartResult> {
    const root = (rootRaw ?? '').trim()
    const fail = (message: string, code: string | null = null): UnityEditorStartResult => ({ ok: false, code, message, job })
    if (!root || !exists(join(root, 'ProjectSettings', 'ProjectVersion.txt'))) return fail('Select a Unity project first.', 'NOT_A_PROJECT')
    if (await mirrorRefused(root)) return fail(mirrorMsg, 'ONE_WAY_MIRROR')
    if (job?.running && norm(job.root) === norm(root)) return fail('The Unity Editor is already starting.', 'EDITOR_STARTING')
    let current = await status(root)
    if (current.state === 'ready') {
      const stopped = await stop(root)
      if (!stopped.ok) return fail(stopped.message, stopped.code)
      current = await status(root)
      if (current.state === 'window') return fail(current.message, 'EDITOR_WINDOW')
    }
    if (current.state === 'window') {
      if (!play) return { ok: true, code: null, message: 'Editor window already open.', job }
      const started = launchJob(root, 'window', 'Starting play…', async () => {
        const r = await cli.call(['command', 'editor.playmode', 'start', '--project-path', root])
        return { ok: r.ok, message: r.ok ? 'Play started.' : (r.message ?? 'Could not start play.') }
      })
      return { ok: true, code: null, message: 'Starting play…', job: started }
    }
    if (current.state === 'starting') return fail('The Unity Editor is already starting.', 'EDITOR_STARTING')
    const started = launchJob(root, 'window', 'Opening Unity…', async () => {
      const args = play ? ['open', root, '--until-ready', '--timeout', '600'] : ['open', root]
      const r = await cli.call(args, play ? { timeoutMs: 630_000 } : undefined)
      if (!r.ok) return { ok: false, message: r.message ?? 'Could not open the Editor window.' }
      if (!play) return { ok: true, message: 'Unity Editor window opening.' }
      const p = await cli.call(['command', 'editor.playmode', 'start', '--project-path', root])
      return { ok: p.ok, message: p.ok ? 'Play started.' : (p.message ?? 'Could not start play.') }
    })
    return { ok: true, code: null, message: 'Opening Unity…', job: started }
  }

  async function stop(rootRaw: string) {
    const root = (rootRaw ?? '').trim()
    if (!root) return { ok: false, code: 'NOT_A_PROJECT', message: 'Select a Unity project first.' }
    // Forgets the saved process once the Editor is ready, so a loaded Editor is closed properly below and never killed.
    if (await readSaved()) await status(root)
    const saved = await readSaved()
    const savedForRoot = saved && norm(saved.root) === norm(root) ? saved : null
    // The real state decides: a loaded Editor is closed properly, only one that is still loading is cancelled.
    const s = await status(root)
    const startingHere = job?.running === true && norm(job.root) === norm(root)
    if (job && startingHere) {
      jobGen++
      job.running = false; job.finishedAt = now(); job.ok = s.state === 'ready'; job.message = s.state === 'ready' ? 'Editor ready.' : 'Start cancelled.'
    }
    if (s.state === 'starting') {
      // Without a saved process the launch has not returned its pid yet; the start job ends it when it does.
      const saved = await savedLiveFor(root)
      if (!saved && !startingHere) return { ok: false, code: 'EDITOR_STARTING', message: 'Unity is still loading and was not started from here. Try again when it is ready.' }
      if (saved && !(await killSavedTree(saved.pid).catch(() => false))) return { ok: false, code: 'STOP_FAILED', message: 'Could not cancel the starting Editor.' }
      await clearSaved()
      return { ok: true, code: null, message: 'Start cancelled.' }
    }
    if (!s.ok) return { ok: false, code: s.code, message: s.message }
    if (s.state === 'closed') return { ok: true, code: null, message: 'Editor is not running.' }
    // No pid: a Unity without the Pipeline package, or a running build. It cannot be asked about unsaved work.
    if (s.state === 'window' && s.pid === null) return { ok: false, code: 'EDITOR_WINDOW', message: 'Another Unity (a window or a build) is using this project. Close it there.' }
    // Stop also closes a window; --if-saved makes Unity refuse while scenes have unsaved work.
    const r = await cli.call(['close', root, '--if-saved', '--timeout', '60'], { timeoutMs: 90_000 })
    // Unity sometimes reports "not verified" and still exits a few seconds later.
    for (let i = 0; !r.ok && r.code === 'PROJECTS_CLOSE_UNSAVED_UNVERIFIED' && i < 5; i++) {
      await delay(3000)
      if ((await status(root)).state === 'closed') return { ok: true, code: null, message: 'Editor closed.' }
    }
    if (!r.ok && /UNSAVED/.test(r.code ?? '')) return { ok: false, code: r.code, message: 'Unity has unsaved changes, so it was left open. Save them there, then press Stop again.' }
    return r.ok ? { ok: true, code: null, message: 'Editor closed.' } : { ok: false, code: r.code, message: r.message ?? 'Could not close the Editor.' }
  }

  async function compile(rootRaw: string): Promise<UnityCompileResult> {
    const root = (rootRaw ?? '').trim()
    if (!root) return { ok: false, code: 'NOT_A_PROJECT', message: 'Select a Unity project first.', errors: [] }
    if (await mirrorRefused(root)) return { ok: false, code: 'ONE_WAY_MIRROR', message: mirrorMsg, errors: [] }
    const recompile = () => cli.call(['recompile', root, '--timeout', '300'], { timeoutMs: 330_000 })
    let r = await recompile()
    // Unity lists the errors only once; while they remain, it points to the console.
    if (!r.ok && /still have compile errors/i.test(r.message ?? '')) {
      const errors = compileErrorsFrom((await console(root)).entries)
      return { ok: false, code: 'COMPILE_ERRORS', message: `Compilation failed with ${errors.length} error(s).`, errors }
    }
    // Right after a file is deleted, Unity can answer with the errors from before it noticed.
    const reported = (r.data as { errors?: { file?: string }[] } | null)?.errors ?? []
    if (!r.ok && reported.some((e) => e.file && !exists(join(root, e.file)))) { await delay(1500); r = await recompile() }
    const raw = (r.data && Array.isArray((r.data as { errors?: unknown }).errors) ? (r.data as { errors: unknown[] }).errors : Array.isArray(r.errors) ? r.errors : []) as Array<Record<string, unknown>>
    const errors: UnityCompileError[] = raw.map((e) => ({
      file: String(e.file ?? ''), line: typeof e.line === 'number' ? e.line : null,
      code: String(e.code ?? ''), message: String(e.message ?? ''),
    }))
    return { ok: r.ok && errors.length === 0, code: r.ok ? null : r.code, message: errors.length ? `Compilation failed with ${errors.length} error(s).` : r.ok ? 'No compile errors.' : (r.message ?? 'Recompile failed.'), errors }
  }

  async function console(rootRaw: string): Promise<UnityConsoleResult> {
    const root = (rootRaw ?? '').trim()
    const r = await cli.call(['command', 'console', 'get', '--project-path', root])
    if (!r.ok) return { ok: false, code: r.code, message: r.message ?? 'Could not read the Editor console.', entries: [] }
    const data = r.data as { entries?: UnityConsoleEntry[]; counts?: Record<string, number>; groundTruth?: { compilationFailed?: boolean } } | UnityConsoleEntry[]
    const entries = Array.isArray(data) ? data : (data?.entries ?? [])
    return { ok: true, code: null, message: 'OK', entries, counts: Array.isArray(data) ? undefined : data?.counts, compilationFailed: Array.isArray(data) ? undefined : data?.groundTruth?.compilationFailed }
  }

  return { status, start, openWindow, stop, compile, console, needsPipeline }
}
