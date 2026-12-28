import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { basename, join, relative } from 'node:path'
import type { FailureHint } from '../../protocol'
import { signingWarning } from '../../artifact'
import { artifactFileName, resolveOutputDir } from '../../artifactName'
import { helperDir, helperState, installHelper, removeHelper as removeHelperFiles } from './helperInstall'
import { parsePlayerSettings, playerSettingsPath, type PlayerInfo } from './projectSettings'
import { redact, unityBuildCliArgs, validateVersionCode, validateVersionName, type UnityBuildFormat } from './buildPlan'
import { isImportantUnityLine, isUnityErrorLine, parseMarkers, summarizeFailure } from './unityLog'
import { removeCliLeftovers } from './cliLeftovers'

export interface UnityBuildJob {
  root: string
  format: UnityBuildFormat; running: boolean; startedAt: number; finishedAt: number
  ok: boolean; message: string; hint: FailureHint | null; output: string; changedFiles: string[]
}
export interface UnityBuildResult {
  ok: boolean; message: string; needsConsent?: boolean; helperPath?: string; hint?: FailureHint | null
  job: UnityBuildJob | null; changedFiles?: string[]
}
export type HelperState = ReturnType<typeof helperState>
export interface HelperStatus { state: HelperState; helperPath: string }
export interface HelperRemoveResult { ok: boolean; message: string; state: HelperState }
export interface BuildRequest {
  format: UnityBuildFormat; development?: boolean; versionName?: string; versionCode?: string
  outputDir?: string; keystorePass?: string; keyaliasPass?: string; acceptHelper?: boolean
}
export interface BuildRunResult { code: number; stdout: string; stderr: string }
export interface BuildChildHandle { pid?: number; kill(signal?: string): void }
export interface UnityBuildDeps {
  locateCli(): string | null
  runBuild(exe: string, args: string[], opts: { env: Record<string, string | undefined>; onData(stream: 'stdout' | 'stderr', chunk: string): void; onChild(child: BuildChildHandle): void }): Promise<BuildRunResult>
  storage: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> }
  lockHeld?(root: string): boolean
  isOneWayMirror?(root: string): Promise<boolean>
  gitStatus?(root: string): Promise<string[]>
  readText?(path: string): string | null
  exists?(path: string): boolean
  now?(): number
  onOutput?(stream: 'stdout' | 'stderr' | 'system', text: string): void
}

export function isEditorOpen(root: string, platform = process.platform): boolean {
  const file = join(root, 'Temp', 'UnityLockfile')
  if (!existsSync(file) || platform !== 'win32') return false
  try { closeSync(openSync(file, 'r')); return false } catch (e) { const c = (e as NodeJS.ErrnoException).code; return c === 'EBUSY' || c === 'EPERM' || c === 'EACCES' }
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))

export function createUnityBuild(deps: UnityBuildDeps) {
  const exists = deps.exists ?? existsSync
  const now = deps.now ?? Date.now
  const lockHeld = deps.lockHeld ?? ((r: string) => isEditorOpen(r))
  const readText = deps.readText ?? ((p: string) => { try { return readFileSync(p, 'utf8') } catch { return null } })
  let job: UnityBuildJob | null = null
  let child: BuildChildHandle | null = null
  let cancelled = false

  function player(root: string): PlayerInfo | null { return parsePlayerSettings(readText(playerSettingsPath(root))) }

  async function start(rootRaw: string, req: BuildRequest): Promise<UnityBuildResult> {
    const fail = (message: string): UnityBuildResult => ({ ok: false, message, job, changedFiles: job?.changedFiles ?? [] })
    if (job?.running) return fail('A Unity build is already running.')
    const root = (rootRaw ?? '').trim()
    if (!root || !exists(join(root, 'ProjectSettings', 'ProjectVersion.txt'))) return fail('Select a Unity project first.')
    if (await deps.isOneWayMirror?.(root)) return fail('This project is on a one-way mirror (read-only copy); build from the original folder instead.')
    if (lockHeld(root)) return fail('This project is open in the Unity Editor. Close it, then build again.')
    removeCliLeftovers(root)
    const exe = deps.locateCli()
    if (!exe) return fail('Unity CLI not found.')
    const target: 'android' | 'web' = req.format === 'web' ? 'web' : 'android'
    const vn = (req.versionName ?? '').trim(); const vc = (req.versionCode ?? '').trim()
    const vnErr = validateVersionName(vn); if (vnErr) return fail(vnErr)
    if (target === 'android') { const e = validateVersionCode(vc); if (e) return fail(e) }

    const p = player(root)
    const outKey = `unityOutDir:${target}:${root}`
    const storedRaw = await deps.storage.get(outKey)
    const fallback = target === 'web' ? 'Builds/Web' : 'Builds/Android'
    const outDir = resolveOutputDir(root, (req.outputDir?.trim() || (typeof storedRaw === 'string' ? storedRaw : '') || fallback))
    if (!outDir) return fail('Output folder must be an absolute path or a folder inside the project (no "..").')
    const rel = relative(root, outDir)
    if (rel === 'Assets' || rel.startsWith('Assets/') || rel.startsWith('Assets\\')) return fail('Choose an output folder outside Assets/.')
    if (req.outputDir?.trim()) await deps.storage.set(outKey, req.outputDir.trim())

    const androidFmt: 'apk' | 'aab' = req.format === 'aab' ? 'aab' : 'apk'
    const outputPath = target === 'android'
      ? join(outDir, artifactFileName(p?.productName || basename(root), vn || p?.bundleVersion || '', vc || p?.versionCode || '', androidFmt))
      : outDir

    const state = helperState(root)
    if (state === 'foreign') return fail(installHelper(root).message)
    const approved = (await deps.storage.get(`helperApproved:${root}`)) === true
    if (state !== 'ours' && !approved && !req.acceptHelper) {
      return { ok: false, needsConsent: true, helperPath: helperDir(root), message: `The build helper will be added to ${helperDir(root)} (removable later). Allow it and build?`, job, changedFiles: [] }
    }
    if (job?.running) return fail('A Unity build is already running.')
    if (req.acceptHelper) await deps.storage.set(`helperApproved:${root}`, true)
    const installed = installHelper(root); if (!installed.ok) return fail(installed.message)
    try { mkdirSync(outDir, { recursive: true }) } catch (e) { return fail(`Cannot create output folder: ${errMsg(e)}`) }

    const before = await deps.gitStatus?.(root).catch(() => []) ?? []
    const startedAt = now(); cancelled = false
    const label = req.format === 'web' ? 'Web' : req.format === 'aab' ? 'AAB' : 'APK'
    const secrets = [req.keystorePass, req.keyaliasPass]
    job = { root, format: req.format, running: true, startedAt, finishedAt: 0, ok: false, message: 'Build started…', hint: null, output: '', changedFiles: [] }
    const startedJob = job
    const isFresh = (path: string) => { try { return statSync(path).mtimeMs >= startedAt - 2000 } catch { return false } }
    // A file that already had uncommitted edits keeps the same git status, so its time decides.
    const touched = (before: string[], after: string[]) => after.filter((file) => !before.includes(file) || isFresh(join(root, file)))
    const errors: string[] = []
    let markerText = ''; const pending: Record<string, string> = { stdout: '', stderr: '' }

    void (async () => {
      try {
        const env: Record<string, string | undefined> = {
          ...process.env,
          GRADLE_OPTS: [process.env.GRADLE_OPTS, '-Dorg.gradle.daemon=false'].filter(Boolean).join(' '),
          UB_KEYSTORE_PASS: req.keystorePass ?? '', UB_KEYALIAS_PASS: req.keyaliasPass ?? '',
        }
        let result: BuildRunResult
        try {
          result = await deps.runBuild(exe, unityBuildCliArgs({ root, target, format: req.format, development: !!req.development, output: outputPath, versionName: vn || undefined, versionCode: vc || undefined }),
            { env, onChild: (c) => { child = c }, onData: (s, c) => {
                const parts = (pending[s] + c).split(/\r?\n/); pending[s] = parts.pop() ?? ''
                for (const line of parts) { if (isImportantUnityLine(line) || isUnityErrorLine(line)) deps.onOutput?.(s, redact(line, secrets)); if (line.includes('[UnityBuilder]')) markerText += line + '\n'; if (isUnityErrorLine(line)) errors.push(line) }
              } })
        } finally { child = null }
        const markers = parseMarkers(markerText)
        let artifact = ''
        if (target === 'android') {
          if (isFresh(outputPath) || (markers.ok && exists(outputPath))) artifact = outputPath
          else if (p?.splitApks) { try { for (const n of readdirSync(outDir)) if (n.startsWith(basename(outputPath, '.apk')) && n.toLowerCase().endsWith('.apk') && isFresh(join(outDir, n))) { artifact = join(outDir, n); break } } catch { /* ignore */ } }
        } else if (exists(join(outDir, 'index.html')) && (isFresh(join(outDir, 'index.html')) || markers.ok)) artifact = outDir

        const success = !cancelled && result.code === 0 && markers.ok && artifact !== ''
        let message: string; let hint: FailureHint | null = null
        if (success) {
          message = target === 'android' ? `${label} built: ${artifact}.${req.format === 'aab' && !p?.customKeystore ? signingWarning('aab', 'debug') : ''}` : `Web build ready in ${outDir}.`
          if (req.format === 'apk') await deps.storage.set(`lastApk:${root}`, artifact)
          if (target === 'android') { if (markers.appId) await deps.storage.set(`lastAppId:${root}`, markers.appId) }
        } else if (cancelled) message = 'Build cancelled.'
        else {
          hint = summarizeFailure(result.stdout + '\n' + result.stderr + '\n' + markerText, [...errors], result.code)
          if (result.code === 0 && markers.ok && !artifact) hint = { ...hint, title: 'Build output missing', what: `Unity reported success but no fresh build was found in ${outDir}.` }
          message = `${hint.title}: ${hint.what}`
        }
        message = redact(message, secrets)
        if (hint) hint = { ...hint, what: redact(hint.what, secrets), raw: redact(hint.raw, secrets) }
        const after = await deps.gitStatus?.(root).catch(() => []) ?? []
        const changed = touched(before, after)
        if (changed.length) message += ` Project files changed during build: ${changed.join(', ')}.`
        job = { ...startedJob, running: false, finishedAt: now(), ok: success, message, hint, output: artifact, changedFiles: changed }
        deps.onOutput?.('system', message)
      } catch (e) {
        const msg = redact(`Build failed: ${errMsg(e)}`, secrets)
        const after = await deps.gitStatus?.(root).catch(() => []) ?? []
        job = { ...startedJob, running: false, finishedAt: now(), ok: false, message: msg, hint: null, output: '', changedFiles: touched(before, after) }
        child = null; deps.onOutput?.('system', msg)
      }
    })()
    return { ok: true, message: `${label} build started.`, job, changedFiles: [] }
  }

  function helper(rootRaw: string): HelperStatus {
    const root = (rootRaw ?? '').trim()
    if (!root) return { state: 'absent', helperPath: '' }
    return { state: helperState(root), helperPath: helperDir(root) }
  }

  async function removeHelper(rootRaw: string): Promise<HelperRemoveResult> {
    const root = (rootRaw ?? '').trim()
    if (!root) return { ok: false, message: 'Select a Unity project first.', state: 'absent' }
    const fail = (message: string): HelperRemoveResult => ({ ok: false, message, state: helperState(root) })
    if (job?.running) return fail('Cannot remove the build helper while a build is running.')
    if (lockHeld(root)) return fail('This project is open in the Unity Editor. Close it, then remove the helper.')
    const removed = removeHelperFiles(root)
    if (!removed.ok) return fail(removed.message)
    await deps.storage.set(`helperApproved:${root}`, false)
    return { ok: true, message: removed.message, state: helperState(root) }
  }

  async function cancel(runningChildKill?: () => void): Promise<{ ok: boolean; message: string }> {
    if (!job?.running || !child) return { ok: false, message: 'No Unity build is running.' }
    cancelled = true
    if (runningChildKill) runningChildKill()
    else if (process.platform === 'win32' && child.pid !== undefined) { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { timeout: 15000 }) } catch { child.kill() } }
    else child.kill()
    return { ok: true, message: 'Cancelling the Unity build…' }
  }
  return { start, cancel, job: () => (job ? { ...job } : null), player, helper, removeHelper }
}
