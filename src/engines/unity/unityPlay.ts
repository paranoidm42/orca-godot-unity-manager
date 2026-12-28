import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { playCopyDir, syncPlayCopy, touchPlayKeepalive, type PlayCopyResult } from './playCopy'
import { createUnityEditor, UNITY_PLAY_EDITOR_KEY, type UnityEditor } from './unityEditor'
import type { UnityCli, UnityResult } from './unityCli'

// SOLID: this module only orchestrates synccopy -> background Editor -> build -> run.
// Sync, Editor, CLI, launch, state and timing are injected (dependency inversion).
// The background Editor stays warm across plays (a rebuild then takes seconds);
// only the explicit closeEditor(root) closes it.

export type UnityPlayPhase = 'idle' | 'sync' | 'unity' | 'build' | 'run' | 'ready' | 'failed' | 'stopped'

export type PlayOrientation = 'portrait' | 'landscape'

export interface UnityPlayJob {
  orientation: PlayOrientation | null
  root: string
  copyDir: string
  projectPath: string
  exePath: string
  phase: UnityPlayPhase
  running: boolean
  startedAt: number
  finishedAt: number
  firstTime: boolean
  expectedMs: number
  ok: boolean
  message: string
  errors: string[]
}

export interface PlayLaunchHandle {
  pid?: number
  kill(): void | Promise<void>
  exited?: Promise<unknown>
}

export type UnityPlayLaunch = (exe: string, args: string[]) => PlayLaunchHandle | Promise<PlayLaunchHandle>

export interface UnityEditorPort {
  start(projectPath: string, options?: { consentPipeline?: boolean }): Promise<{ ok: boolean; message: string; code?: string | null }>
  status(projectPath: string): Promise<{ state: string; message?: string }>
  stop(projectPath: string): Promise<{ ok: boolean; message: string }>
}

export interface UnityPlayState { builtOk: boolean; buildTimeMs: number }

export interface UnityBuildError { message?: string; file?: string; line?: number }

export interface UnityBuildStatus {
  status: 'queued' | 'running' | 'completed' | 'idle' | string
  buildId?: string | number
  result?: 'Succeeded' | 'Failed' | 'Cancelled' | string
  failed?: boolean
  errors?: UnityBuildError[]
  buildTimeMs?: number
}

export interface UnityPlayDeps {
  syncPlayCopy?(root: string, copyDir: string): Promise<PlayCopyResult>
  playCopyDir?(root: string): string
  cli?: Pick<UnityCli, 'call'>
  editor?: UnityEditorPort
  ensureEditor?(projectPath: string): Promise<{ ok: boolean; message: string; errors?: string[] }>
  stopEditor?(projectPath: string): Promise<unknown>
  launch?: UnityPlayLaunch
  launchArgs?: string[]
  now?(): number
  delay?(ms: number): Promise<void>
  buildPollMs?: number
  exeExists?(exePath: string): boolean
  storage?: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void>; delete?(key: string): Promise<void> }
  touchKeepalive?(copyDir: string): void | Promise<void>
  readState?(copyDir: string): UnityPlayState | null
  writeState?(copyDir: string, state: UnityPlayState): void | Promise<void>
}

export interface UnityPlay {
  play(root: string, orientation?: PlayOrientation | null): Promise<UnityPlayJob>
  prepare(root: string): Promise<UnityPlayJob>
  stop(): Promise<{ ok: boolean; message: string }>
  closeEditor(root: string): Promise<{ ok: boolean; message: string }>
  job(): UnityPlayJob | null
}

const idleJob = (): UnityPlayJob => ({
  orientation: null,
  root: '', copyDir: '', projectPath: '', exePath: '', phase: 'idle', running: false,
  startedAt: 0, finishedAt: 0, firstTime: false, expectedMs: 0, ok: false, message: '', errors: [],
})

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))
const formatBuildError = (e: UnityBuildError): string =>
  [e.file ? (e.line ? `${e.file}:${e.line}` : e.file) : '', e.message ?? ''].filter(Boolean).join(' ')

function resultErrors(r: UnityResult | null | undefined, fallback: string): string[] {
  if (!r) return [fallback]
  const out: string[] = []
  for (const e of r.errors ?? []) out.push(e.message || e.code || fallback)
  const data = r.data as { errors?: unknown; error?: unknown; message?: unknown } | null
  const collect = (v: unknown): void => {
    if (typeof v === 'string' && v) out.push(v)
    else if (Array.isArray(v)) v.forEach(collect)
    else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>
      const m = o.message ?? o.error ?? o.code
      if (typeof m === 'string' && m) out.push(m)
    }
  }
  collect(data?.errors); collect(data?.error)
  if (!out.length && r.message) out.push(r.message)
  if (!out.length) out.push(fallback)
  return out
}

const defaultLaunch: UnityPlayLaunch = (exe, args) => {
  const child = spawn(exe, args, { detached: false, stdio: 'ignore' })
  return {
    pid: child.pid,
    kill: () => { try { child.kill() } catch { /* already gone */ } },
    exited: new Promise((res) => { child.once('exit', res); child.once('error', res) }),
  }
}

function defaultReadState(copyDir: string): UnityPlayState | null {
  try {
    const raw = JSON.parse(readFileSync(join(copyDir, 'state.json'), 'utf8')) as Partial<UnityPlayState>
    return typeof raw.builtOk === 'boolean' ? { builtOk: raw.builtOk, buildTimeMs: Number(raw.buildTimeMs) || 0 } : null
  } catch { return null }
}

function defaultWriteState(copyDir: string, state: UnityPlayState): void {
  try { writeFileSync(join(copyDir, 'state.json'), JSON.stringify(state, null, 2) + '\n') } catch { /* best-effort */ }
}

export function createUnityPlay(deps: UnityPlayDeps = {}): UnityPlay {
  const now = deps.now ?? Date.now
  const delay = deps.delay ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)))
  const pollMs = deps.buildPollMs ?? 500
  const sync = deps.syncPlayCopy ?? ((root: string, copyDir: string) => syncPlayCopy(root, copyDir))
  const copyDirOf = deps.playCopyDir ?? playCopyDir
  const launch = deps.launch ?? defaultLaunch
  const exeExists = deps.exeExists ?? existsSync
  const readState = deps.readState ?? defaultReadState
  const writeState = deps.writeState ?? defaultWriteState

  let editor: UnityEditorPort | undefined = deps.editor
  if (!editor && deps.cli) {
    const ed: UnityEditor = createUnityEditor(deps.cli, { storage: deps.storage, storageKey: UNITY_PLAY_EDITOR_KEY })
    editor = ed
  }

  let job: UnityPlayJob = idleJob()
  let generation = 0
  let game: PlayLaunchHandle | null = null
  let inFlight: { root: string; withRun: boolean; gen: number; promise: Promise<UnityPlayJob> } | null = null

  const cancelled = (gen: number) => gen !== generation

  // Fire-and-forget: a slow keepalive write must never delay sync/build/launch.
  // Touched after sync, right before the build command and after a successful
  // build: a first import can outlast the 10-minute idle timeout.
  function keepWarm(copyDir: string): void {
    try {
      const r = (deps.touchKeepalive ?? ((d: string) => touchPlayKeepalive(d)))(copyDir)
      void Promise.resolve(r).catch(() => {})
    } catch { /* best-effort */ }
  }

  async function closeGame(): Promise<void> {
    const g = game; game = null
    if (g) { try { await g.kill() } catch { /* already gone */ } }
  }

  async function ensureEditor(projectPath: string, gen: number): Promise<{ ok: boolean; message: string; errors: string[] }> {
    if (deps.ensureEditor) {
      const r = await deps.ensureEditor(projectPath)
      return { ok: r.ok, message: r.message, errors: r.errors ?? (r.ok ? [] : [r.message]) }
    }
    if (!editor) return { ok: false, message: 'Unity Editor is not available.', errors: ['Unity Editor is not available.'] }
    const started = await editor.start(projectPath, { consentPipeline: true })
    // Already starting (an earlier Play, or before a plugin restart): wait for that one below.
    if (!started.ok && started.code !== 'EDITOR_STARTING') return { ok: false, message: started.message, errors: [started.message] }
    for (;;) {
      if (cancelled(gen)) return { ok: false, message: 'Cancelled.', errors: [] }
      const s = await editor.status(projectPath)
      if (s.state === 'ready') return { ok: true, message: 'Editor ready.', errors: [] }
      if (s.state === 'closed' || s.state === 'window') {
        return { ok: false, message: s.message ?? `Editor is ${s.state}.`, errors: [s.message ?? `Editor is ${s.state}.`] }
      }
      await delay(pollMs)
    }
  }

  function fail(gen: number, message: string, errors: string[]): UnityPlayJob {
    if (cancelled(gen)) return { ...job }
    job = { ...job, phase: 'failed', running: false, finishedAt: now(), ok: false, message, errors }
    return { ...job }
  }

  async function launchGame(gen: number): Promise<UnityPlayJob> {
    job = { ...job, phase: 'run', message: 'Running game…' }
    try {
      game = await launch(job.exePath, deps.launchArgs ?? [])
    } catch (e) {
      return fail(gen, errMsg(e), [errMsg(e)])
    }
    if (cancelled(gen)) { await closeGame(); return { ...job } }
    job = { ...job, running: true, ok: true, message: 'Game running.' }
    const launched = game
    void Promise.resolve(launched.exited).then(() => {
      if (game === launched && !cancelled(gen) && job.phase === 'run') {
        game = null
        job = { ...job, running: false, finishedAt: now(), ok: true, message: 'Game closed.' }
      }
    }).catch(() => {})
    return { ...job }
  }

  async function runFlow(rootRaw: string, gen: number, withRun: boolean, orientation: PlayOrientation | null = null): Promise<UnityPlayJob> {
    const root = (rootRaw ?? '').trim()
    const copyDir = copyDirOf(root)
    const projectPath = join(copyDir, 'project')
    const exePath = join(copyDir, 'build', 'game.exe')
    job = {
      orientation,
      root, copyDir, projectPath, exePath, phase: 'sync', running: true,
      startedAt: now(), finishedAt: 0, firstTime: false, expectedMs: 0, ok: false,
      message: 'Syncing project copy…', errors: [],
    }

    try {
      const synced = await sync(root, copyDir)
      keepWarm(copyDir)
      if (cancelled(gen)) return { ...job }
      const state = readState(copyDir)
      const exeOk = exeExists(exePath)
      job = { ...job, firstTime: synced.first, expectedMs: state?.buildTimeMs ?? 0 }
      const changed = synced.changed + synced.removed
      const canSkip = changed === 0 && state?.builtOk === true && exeOk

      if (!canSkip) {
        // Persist builtOk=false BEFORE building so a cancelled/failed build
        // can never launch the previous (stale) game on the next play.
        if (changed > 0 || !exeOk || synced.first || !state?.builtOk) {
          await writeState(copyDir, { builtOk: false, buildTimeMs: state?.buildTimeMs ?? 0 })
        }

        job = { ...job, phase: 'unity', message: 'Starting Unity Editor…' }
        const ed = await ensureEditor(projectPath, gen)
        if (cancelled(gen)) return { ...job }
        if (!ed.ok) return fail(gen, ed.message, ed.errors.length ? ed.errors : [ed.message])

        job = { ...job, phase: 'build', message: 'Building game…' }
        if (!deps.cli) return fail(gen, 'Unity CLI is not available.', ['Unity CLI is not available.'])
        keepWarm(copyDir) // right before the build command; non-blocking
        const buildStartedAt = now()
        const started = await deps.cli.call([
          'command', 'build', 'run',
          '--target', 'StandaloneWindows64',
          '--output-path', exePath,
          '--options', '["Development"]',
          '--confirm', 'true',
          '--project-path', projectPath,
        ])
        if (cancelled(gen)) return { ...job }
        if (!started.ok) return fail(gen, started.message ?? 'Build failed to start.', resultErrors(started, 'Build failed to start.'))
        const buildId = (started.data as UnityBuildStatus | null)?.buildId
        // `command build run` returns {status:'queued', buildId}: poll the exact
        // `command build status` until OUR buildId completes. A failed status
        // call while the Editor is busy is retried up to 10 times.
        let failures = 0
        for (;;) {
          if (cancelled(gen)) return { ...job }
          await delay(pollMs)
          if (cancelled(gen)) return { ...job }
          const st = await deps.cli.call(['command', 'build', 'status', '--project-path', projectPath])
          if (cancelled(gen)) return { ...job }
          if (!st.ok) {
            failures++
            if (failures > 10) return fail(gen, st.message ?? 'Build failed.', resultErrors(st, 'Build failed.'))
            continue
          }
          failures = 0
          const data = (st.data ?? {}) as UnityBuildStatus
          const mine = buildId === undefined || data.buildId === undefined || String(data.buildId) === String(buildId)
          if (!mine || data.status !== 'completed') continue
          const errors = (data.errors ?? []).map(formatBuildError).filter(Boolean)
          if (data.result === 'Succeeded' && !data.failed) {
            const buildTimeMs = data.buildTimeMs ?? (now() - buildStartedAt)
            await writeState(copyDir, { builtOk: true, buildTimeMs })
            keepWarm(copyDir)
            job = { ...job, expectedMs: buildTimeMs }
            break
          }
          const errs = errors.length ? errors : [`Build ${data.result ?? 'failed'}.`]
          return fail(gen, errs[0], errs)
        }
      }

      if (!withRun) {
        job = { ...job, phase: 'ready', running: false, finishedAt: now(), ok: true, message: 'Ready to play.' }
        return { ...job }
      }
      return launchGame(gen)
    } catch (e) {
      if (cancelled(gen)) return { ...job }
      return fail(gen, errMsg(e), [errMsg(e)])
    }
  }

  function startFlow(root: string, withRun: boolean, orientation: PlayOrientation | null = null): Promise<UnityPlayJob> {
    const gen = ++generation
    const promise = runFlow(root, gen, withRun, orientation)
    inFlight = { root, withRun, gen, promise }
    void promise.finally(() => { if (inFlight?.gen === gen) inFlight = null }).catch(() => {})
    return promise
  }

  async function play(rootRaw: string, orientation?: PlayOrientation | null): Promise<UnityPlayJob> {
    const root = rootRaw?.trim() ? resolve(rootRaw.trim()) : '' // C:/x and C:\\x are one project
    if (!root) {
      job = { ...idleJob(), phase: 'failed', message: 'Select a Unity project first.', errors: ['Select a Unity project first.'] }
      return { ...job }
    }
    // Same root already being prepared: join that work, then launch.
    if (inFlight && inFlight.root === root && !cancelled(inFlight.gen)) {
      const joined = inFlight
      const done = await joined.promise
      if (joined.withRun) return { ...job }
      if (cancelled(joined.gen) || !done.ok) return { ...job }
      if (job.phase !== 'ready') return { ...job }
      return launchGame(joined.gen)
    }
    // A second play (different root, or a finished run) restarts: close the game only.
    await closeGame()
    return startFlow(root, true, orientation === 'portrait' || orientation === 'landscape' ? orientation : null)
  }

  async function prepare(rootRaw: string): Promise<UnityPlayJob> {
    const root = rootRaw?.trim() ? resolve(rootRaw.trim()) : '' // C:/x and C:\\x are one project
    if (!root) {
      job = { ...idleJob(), phase: 'failed', message: 'Select a Unity project first.', errors: ['Select a Unity project first.'] }
      return { ...job }
    }
    if (inFlight && inFlight.root === root && !cancelled(inFlight.gen)) {
      await inFlight.promise
      return { ...job }
    }
    // Never close a game someone is playing; its files are locked anyway. The next Play prepares it.
    if (game) return { ...job }
    return startFlow(root, false)
  }

  async function stop(): Promise<{ ok: boolean; message: string }> {
    // Cancel at any phase and close the game; the Editor stays warm.
    generation++
    inFlight = null
    await closeGame()
    job = { ...job, phase: 'stopped', running: false, finishedAt: now(), ok: false, message: 'Stopped.' }
    return { ok: true, message: 'Stopped.' }
  }

  async function closeEditor(rootRaw: string): Promise<{ ok: boolean; message: string }> {
    const root = (rootRaw ?? '').trim()
    if (!root) return { ok: false, message: 'Select a Unity project first.' }
    const projectPath = join(copyDirOf(root), 'project')
    try {
      if (deps.stopEditor) await deps.stopEditor(projectPath)
      else if (editor) await editor.stop(projectPath)
      else return { ok: false, message: 'Unity Editor is not available.' }
      return { ok: true, message: 'Editor closed.' }
    } catch (e) {
      return { ok: false, message: errMsg(e) }
    }
  }

  return {
    play,
    prepare,
    stop,
    closeEditor,
    job: () => ({ ...job, errors: [...job.errors] }),
  }
}
