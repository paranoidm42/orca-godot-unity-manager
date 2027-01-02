import { spawn } from 'node:child_process'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { playCopyDir, syncPlayCopy, touchPlayKeepalive, type PlayCopyResult } from './playCopy'
import { createUnityEditor, UNITY_PLAY_EDITOR_KEY, type UnityCompileResult, type UnityEditor } from './unityEditor'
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
  auto: boolean
  waiting: boolean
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
  compile(projectPath: string): Promise<UnityCompileResult>
}

export interface UnityPlayState { builtOk: boolean; buildTimeMs: number; scene?: string }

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
  /** Chosen Play scene for a root: key is stored in state.json, list is passed as --scenes JSON. */
  scenes?(root: string): Promise<{ key: string; list: string[] }>
  /** Swap build-next into build. */
  swapBuild?(copyDir: string, nextDir: string, buildDir: string): Promise<void> | void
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
  startedAt: 0, finishedAt: 0, firstTime: false, expectedMs: 0, ok: false, auto: false, waiting: false, message: '', errors: [],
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
    return typeof raw.builtOk === 'boolean' ? { builtOk: raw.builtOk, buildTimeMs: Number(raw.buildTimeMs) || 0, ...(typeof raw.scene === 'string' ? { scene: raw.scene } : {}) } : null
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
  let inFlight: { root: string; withRun: boolean; gen: number; background: boolean; promise: Promise<UnityPlayJob> } | null = null
  // A successfully built build-next awaiting the next Play. Cleared on any
  // failure, cancellation, stop, or newer flow, so it can never launch stale.
  let nextReady: { root: string; gen: number; buildTimeMs: number; scene?: string } | null = null
  // One pending Play per root: concurrent play() calls share this promise;
  // the latest orientation wins. Cleared on launch/failure/stop (in play()).
  let pendingPlay: { root: string; orientation: PlayOrientation | null; promise: Promise<UnityPlayJob> | null } | null = null
  const validOrientation = (o?: PlayOrientation | null): PlayOrientation | null => (o === 'portrait' || o === 'landscape' ? o : null)
  const latestOrientation = (fallback?: PlayOrientation | null): PlayOrientation | null => pendingPlay?.orientation ?? validOrientation(fallback)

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
    nextReady = null
    job = { ...job, phase: 'failed', running: false, finishedAt: now(), ok: false, message, errors }
    return { ...job }
  }

  // Background build failed/cancelled: the running game keeps phase 'run';
  // only the (never-to-launch) build-next is discarded.
  function failBackground(gen: number, message: string, errors: string[]): UnityPlayJob {
    if (cancelled(gen)) { nextReady = null; return { ...job } }
    nextReady = null
    job = { ...job, phase: 'run', ok: false, message, errors }
    return { ...job }
  }

  const customSwap = deps.swapBuild

  async function defaultSwap(nextDir: string, buildDir: string): Promise<void> {
    const staleDir = `${buildDir}-stale`
    if (existsSync(staleDir)) rmSync(staleDir, { recursive: true, force: true })
    if (existsSync(buildDir)) renameSync(buildDir, staleDir)
    renameSync(nextDir, buildDir)
    if (existsSync(staleDir)) rmSync(staleDir, { recursive: true, force: true })
  }

  // Swap build-next into build, retrying while the old game/files lock it (5 s budget).
  async function swapNextIntoBuild(copyDir: string): Promise<boolean> {
    const nextDir = join(copyDir, 'build-next')
    const buildDir = join(copyDir, 'build')
    if (!customSwap) {
      // A missing build-next is a failure, never a silent success.
      if (!existsSync(join(nextDir, 'game.exe')) && !exeExists(join(nextDir, 'game.exe'))) return false
    }
    let waited = 0
    for (;;) {
      try {
        if (customSwap) await customSwap(copyDir, nextDir, buildDir)
        else await defaultSwap(nextDir, buildDir)
        return true
      } catch {
        if (waited >= 5000) return false
        await delay(100); waited += 100
      }
    }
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
      // Rely on game===launched only: a background prepare bumps generation,
      // which must not break this handler.
      if (game === launched) {
        game = null
        if (job.phase === 'run') {
          job = { ...job, running: false, finishedAt: now(), ok: true, message: 'Game closed.' }
        }
      }
    }).catch(() => {})
    return { ...job }
  }

  async function runFlow(rootRaw: string, gen: number, withRun: boolean, orientation: PlayOrientation | null = null, background = false, auto = false): Promise<UnityPlayJob> {
    const root = (rootRaw ?? '').trim()
    const copyDir = copyDirOf(root)
    const projectPath = join(copyDir, 'project')
    const exePath = join(copyDir, 'build', 'game.exe')
    const buildExePath = background ? join(copyDir, 'build-next', 'game.exe') : exePath
    const failFlow = (message: string, errors: string[]): UnityPlayJob =>
      background ? failBackground(gen, message, errors) : fail(gen, message, errors)
    if (background) {
      nextReady = null
      job = { ...job, root, copyDir, projectPath, exePath, phase: 'run', running: true, auto, message: 'Preparing next build…', errors: [] }
    } else {
      nextReady = null
      job = {
        orientation,
        root, copyDir, projectPath, exePath, phase: 'sync', running: true,
        startedAt: now(), finishedAt: 0, firstTime: false, expectedMs: 0, ok: false, auto, waiting: false,
        message: 'Syncing project copy…', errors: [],
      }
    }

    try {
      const synced = await sync(root, copyDir)
      keepWarm(copyDir)
      if (cancelled(gen)) return { ...job }
      const state = readState(copyDir)
      const exeOk = exeExists(exePath)
      job = { ...job, firstTime: synced.first, expectedMs: state?.buildTimeMs ?? 0 }
      const sceneInfo = deps.scenes ? await deps.scenes(root).catch(() => null) : null
      if (cancelled(gen)) return { ...job }
      const sceneKey = sceneInfo ? (sceneInfo.key || sceneInfo.list[0] || '') : undefined
      const sceneState = (builtOk: boolean, buildTimeMs: number): UnityPlayState =>
        sceneInfo ? { builtOk, buildTimeMs, scene: sceneKey } : { builtOk, buildTimeMs }
      const sceneMatches = !sceneInfo || (state?.scene ?? '') === sceneKey
      const changed = synced.changed + synced.removed
      const canSkip = changed === 0 && state?.builtOk === true && exeOk && sceneMatches

      if (background && canSkip) {
        nextReady = null
        job = { ...job, phase: 'run', running: game !== null, ok: true, message: 'Game running.', errors: [] }
        return { ...job }
      }
      if (!canSkip) {
        // Persist builtOk=false BEFORE building so a cancelled/failed build
        // can never launch the previous (stale) game on the next play.
        // Background builds write it too; builtOk:true waits until the swap.
        if (changed > 0 || !exeOk || synced.first || !state?.builtOk || !sceneMatches) {
          await writeState(copyDir, sceneState(false, state?.buildTimeMs ?? 0))
        }

        job = { ...job, phase: background ? 'run' : 'unity', message: background ? 'Preparing next build…' : 'Starting Unity Editor…' }
        const ed = await ensureEditor(projectPath, gen)
        if (cancelled(gen)) { if (background) nextReady = null; return { ...job } }
        if (!ed.ok) return failFlow(ed.message, ed.errors.length ? ed.errors : [ed.message])

        job = { ...job, phase: background ? 'run' : 'build', message: background ? 'Preparing next build…' : 'Building game…' }
        if (!deps.cli) return failFlow('Unity CLI is not available.', ['Unity CLI is not available.'])
        keepWarm(copyDir) // right before the build command; non-blocking
        let buildStartedAt = now()
        const scenesArgs = sceneInfo && sceneInfo.list.length ? ['--scenes', JSON.stringify(sceneInfo.list)] : []
        const startBuild = () => deps.cli!.call([
          'command', 'build', 'run',
          '--target', 'StandaloneWindows64',
          '--output-path', buildExePath,
          '--options', '["Development"]',
          ...scenesArgs,
          '--confirm', 'true',
          '--project-path', projectPath,
        ])
        // A "class layout is incompatible" build failure is stale serialized
        // state after new fields: compile once, then rebuild exactly once.
        let layoutRetried = false
        let built = false
        while (!built) {
          let started = await startBuild()
          if (cancelled(gen)) return { ...job }
          if (!started.ok) {
            let compileErrors: string[] = []
            if (editor) {
              try {
                const c = await editor.compile(projectPath)
                if (cancelled(gen)) return { ...job }
                if (!c.ok && c.errors.length) {
                  compileErrors = c.errors.map((e) => [e.file ? (e.line ? `${e.file}:${e.line}` : e.file) : '', e.code, e.message].filter(Boolean).join(' '))
                }
              } catch { /* retry the build below */ }
            }
            if (cancelled(gen)) return { ...job }
            if (compileErrors.length) return failFlow(compileErrors[0], compileErrors)
            if (!editor) return failFlow(started.message ?? 'Build failed to start.', resultErrors(started, 'Build failed to start.'))
            buildStartedAt = now()
            started = await startBuild()
            if (cancelled(gen)) return { ...job }
            if (!started.ok) return failFlow(started.message ?? 'Build failed to start.', resultErrors(started, 'Build failed to start.'))
          }
          const buildId = (started.data as UnityBuildStatus | null)?.buildId
          let failures = 0
          for (;;) {
            if (cancelled(gen)) return { ...job }
            await delay(pollMs)
            if (cancelled(gen)) return { ...job }
            const st = await deps.cli.call(['command', 'build', 'status', '--project-path', projectPath])
            if (cancelled(gen)) return { ...job }
            if (!st.ok) {
              failures++
              if (failures > 10) return failFlow(st.message ?? 'Build failed.', resultErrors(st, 'Build failed.'))
              continue
            }
            failures = 0
            const data = (st.data ?? {}) as UnityBuildStatus
            const mine = buildId === undefined || data.buildId === undefined || String(data.buildId) === String(buildId)
            if (!mine || data.status !== 'completed') continue
            const errors = (data.errors ?? []).map(formatBuildError).filter(Boolean)
            if (data.result === 'Succeeded' && !data.failed) {
              const buildTimeMs = data.buildTimeMs ?? (now() - buildStartedAt)
              if (background) {
                nextReady = { root, gen, buildTimeMs, scene: sceneKey }
              } else {
                await writeState(copyDir, sceneState(true, buildTimeMs))
              }
              keepWarm(copyDir)
              job = { ...job, expectedMs: buildTimeMs }
              built = true
              break
            }
            const errs = errors.length ? errors : [`Build ${data.result ?? 'failed'}.`]
            if (!layoutRetried && /class layout is incompatible/.test(errs.join(' '))) {
              layoutRetried = true
              if (editor) {
                try { await editor.compile(projectPath) } catch { /* rebuild anyway */ }
              }
              if (cancelled(gen)) return { ...job }
              buildStartedAt = now()
              break
            }
            return failFlow(errs[0], errs)
          }
        }
      }

      if (!withRun) {
        if (background) {
          job = { ...job, phase: 'run', running: game !== null, ok: true, message: 'Next build ready.', errors: [] }
          return { ...job }
        }
        job = { ...job, phase: 'ready', running: false, finishedAt: now(), ok: true, message: 'Ready to play.' }
        return { ...job }
      }
      return launchGame(gen)
    } catch (e) {
      if (cancelled(gen)) { if (background) nextReady = null; return { ...job } }
      return failFlow(errMsg(e), [errMsg(e)])
    }
  }

  function startFlow(root: string, withRun: boolean, orientation: PlayOrientation | null = null, background = false, auto = false): Promise<UnityPlayJob> {
    const gen = ++generation
    const promise = runFlow(root, gen, withRun, orientation, background, auto)
    inFlight = { root, withRun, gen, background, promise }
    void promise.finally(() => { if (inFlight?.gen === gen) inFlight = null }).catch(() => {})
    return promise
  }

  // Close the running game, swap build-next into build, then launch it.
  async function launchNext(root: string, gen: number, orientation?: PlayOrientation | null): Promise<UnityPlayJob> {
    const copyDir = copyDirOf(root)
    await closeGame()
    if (cancelled(gen)) return { ...job }
    if (!(await swapNextIntoBuild(copyDir))) {
      nextReady = null
      return fail(gen, 'Could not replace the previous build (files locked).', ['Could not replace the previous build (files locked).'])
    }
    if (cancelled(gen)) return { ...job }
    const ready = nextReady; nextReady = null
    await writeState(copyDir, ready?.scene !== undefined ? { builtOk: true, buildTimeMs: ready?.buildTimeMs ?? job.expectedMs, scene: ready.scene } : { builtOk: true, buildTimeMs: ready?.buildTimeMs ?? job.expectedMs })
    job = {
      ...job, orientation: orientation === 'portrait' || orientation === 'landscape' ? orientation : job.orientation,
      root, copyDir, projectPath: join(copyDir, 'project'), exePath: join(copyDir, 'build', 'game.exe'),
    }
    return launchGame(gen)
  }

  // play() syncs first: a ready build-next is used only when this sync changed nothing.
  async function syncUnchanged(root: string, copyDir: string): Promise<boolean> {
    try {
      const s = await sync(root, copyDir)
      keepWarm(copyDir)
      return s.changed + s.removed === 0
    } catch { return false }
  }

  async function nextReadyForScene(root: string, ready: { scene?: string }): Promise<boolean> {
    if (ready.scene === undefined || !deps.scenes) return true
    const info = await deps.scenes(root).catch(() => null)
    if (!info) return true
    return ready.scene === (info.key || info.list[0] || '')
  }

  async function playInternal(rootRaw: string, orientation?: PlayOrientation | null): Promise<UnityPlayJob> {
    const root = rootRaw?.trim() ? resolve(rootRaw.trim()) : '' // C:/x and C:\\x are one project
    if (!root) {
      job = { ...idleJob(), phase: 'failed', message: 'Select a Unity project first.', errors: ['Select a Unity project first.'] }
      return { ...job }
    }
    const press = pendingPlay
    // Same root already being prepared: join that work, then launch.
    if (inFlight && inFlight.root === root && !cancelled(inFlight.gen)) {
      const joined = inFlight
      await joined.promise
      if (joined.withRun) return { ...job }
      if (cancelled(joined.gen)) return { ...job }
      if (joined.background) {
        if (!nextReady || nextReady.root !== root || nextReady.gen !== joined.gen) {
          // Failed/cancelled build-next never launches; fall through to a fresh normal flow.
          if (joined.gen !== generation) return { ...job }
        } else if (await nextReadyForScene(root, nextReady) && await syncUnchanged(root, copyDirOf(root)) && !cancelled(joined.gen)) {
          return launchNext(root, joined.gen, latestOrientation(orientation))
        } else {
          nextReady = null // outdated: edits landed after the background sync
        }
      }
      // Otherwise the flow below syncs again: it launches at once when that prepare still matches, rebuilds when it does not.
    }
    // A completed background build for this root: sync first, then swap and
    // launch without rebuilding only when that sync changed nothing.
    if (nextReady && nextReady.root === root && !cancelled(nextReady.gen)) {
      const ready = nextReady
      if (await nextReadyForScene(root, ready) && await syncUnchanged(root, copyDirOf(root)) && !cancelled(ready.gen)) {
        return launchNext(root, ready.gen, latestOrientation(orientation))
      }
      nextReady = null // outdated build-next never launches
    }
    // A second play (different root, or a finished run) restarts: close the game only.
    await closeGame()
    if (press !== pendingPlay) return { ...job } // Stop, or a Play of another project, came meanwhile
    return startFlow(root, true, latestOrientation(orientation))
  }

  // Public play(): same-root calls while one is pending share the very same
  // promise (latest orientation wins); stop() clears it. A different root
  // (or a finished press) starts a new pending Play.
  function play(rootRaw: string, orientation?: PlayOrientation | null): Promise<UnityPlayJob> {
    const root = rootRaw?.trim() ? resolve(rootRaw.trim()) : ''
    if (!root) return playInternal(rootRaw, orientation)
    if (pendingPlay && pendingPlay.root === root) {
      const orient = validOrientation(orientation)
      if (orient) {
        pendingPlay.orientation = orient
        if (job.root && resolve(job.root) === root) job = { ...job, orientation: orient }
      }
      return pendingPlay.promise!
    }
    const entry: { root: string; orientation: PlayOrientation | null; promise: Promise<UnityPlayJob> | null } = { root, orientation: validOrientation(orientation), promise: null }
    pendingPlay = entry
    entry.promise = (async () => {
      try {
        const done = await playInternal(rootRaw, orientation)
        return { ...done, errors: [...done.errors], waiting: false }
      } finally {
        if (pendingPlay === entry) pendingPlay = null
      }
    })()
    return entry.promise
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
    // While a game runs, build into build-next in the background (job stays 'run');
    // the next Play swaps it in. Never close the game being played.
    if (game) return startFlow(root, false, null, true, true)
    return startFlow(root, false, null, false, true)
  }

  async function stop(): Promise<{ ok: boolean; message: string }> {
    // Cancel at any phase and close the game; the Editor stays warm.
    generation++
    pendingPlay = null
    inFlight = null
    nextReady = null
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
    job: () => ({ ...job, errors: [...job.errors], waiting: pendingPlay !== null && (!job.root || resolve(job.root) === pendingPlay.root) }),
  }
}
