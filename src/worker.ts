import { execFile, spawn, type ChildProcess, type ChildProcessByStdio } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { Readable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import type { OrcaWorkerApi } from 'orca/worker'
import type {
  AndroidBuildJob,
  AndroidResult,
  AndroidState,
  AndroidVersion,
  GameOutput,
  GameProcess,
  GodotProjectState,
  GodotSummary,
  OperationResult,
  ProjectConfigInfo,
  ProjectEntry,
  ProjectResolution,
  SaveResult,
  ToolsInfo,
  WebBuildJob,
  WebResult,
  WebState
} from './protocol'
import { backupDir, ensureIgnoredDir } from './savedata'
import { explainFailure, webPresetHint, WEB_TEMPLATES_HINT, logcatForEngine, PACKAGE_RE } from './diagnostics'
import { addRun, compareRun, loadRuns, saveRuns, summarizeRun } from './fpsHistory'
import { formatOrphans, orphanCommand, parseOrphans } from './leftovers'
import { describeArtifact, parsePresetInfo, signerKind, signingWarning } from './artifact'
import { parseExportPresets, pickAndroidPreset, setPresetVersion } from './exportPresetParser'
import { readExportPresetNames, WEB_FILES, webBuildFiles, webTemplatesMissing, serveWeb, stopWeb, webServerUrl } from './web'
import { planWebExport, type ExportPlan } from './exportRunner'
import {
  appendFpsSample,
  isGodotPerfLine,
  parseGodotPerfFps,
  shouldSampleFps
} from './performance'
import { createCommandRunner, createDetectorDeps, nodeDirLister, nodeFileReader, nodeIsUnityPid, nodeKillProcessTree, nodePathEnv, nodePidAlive, nodeUnityBuildRun, nodeUnityCliRun, nodeUnityLockHeld } from './nodeAdapters'
import { createUnityBuild } from './engines/unity/unityBuild'
import { createUnityEditor } from './engines/unity/unityEditor'
import { parsePlayerSettings, playerSettingsPath } from './engines/unity/projectSettings'
import { createUnityCli } from './engines/unity/unityCli'
import { createUnityProjects } from './engines/unity/unityProjects'
import { createUnityPackages } from './engines/unity/unityPackages'
import { AdbDeviceProvider, parseAdbDevices, resolveAndroidDevice } from './deviceProvider'
import { createDeviceHosts, type HostsSaved } from './deviceHosts'
import { createDeviceUpload, findLocalFiles } from './deviceUpload'
import { createDeviceWireless } from './deviceWireless'
import { createSavedPhones, dropDuplicateDevices } from './savedPhones'
import { createMirrors, defaultExec } from './mirror'
import { createGitRepo } from './gitRepo.ts'
import { createServerSsh } from './serverSsh.ts'
import { activeProject, pickFile, pickFolder, rememberProject, resolvePicked } from './projectPicker'
import { detectEngines, parseProjectEngines, suggestRoots, PROJECT_ENGINES_KEY } from './engines/engine'
import { createProjectRegistry, parsePaths, RECENT_KEY } from './projectRegistry'
import { createProjectTrust, type ProjectTrust } from './projectTrust'
import { createProjectTrash } from './projectTrash'
import { createSaveOps, type SaveOps } from './saveOps'
import { detectTests, testArgs } from './testRunner'
import { detectTools, listGodots, type ToolDetection, type ToolName } from './toolDetector'
import { createPrereqs } from './prereqs'
import { createSkillInstaller } from './skillInstaller'
import { installServerSkill, serverSkillStatus } from './skillRemote'
import { ADDED_GODOTS_KEY, createGodotVersions, normalizeAddedGodots } from './godotVersions'
import { resolveTools, PROJECT_DEFAULTS, type ProjectConfig } from './configResolver'
import { discoverProject, loadProjectConfig, projectOverrideKey, saveProjectOverride, saveProjectOverrideToStorage } from './projectService'
import { artifactFileName, resolveOutputDir } from './artifactName'
import { createImportCache, type ImportCache } from './importCache'
import { createAutoImport, type AutoImport } from './autoImport'
import { createUnityPlay, type UnityPlay, type PlayOrientation } from './engines/unity/unityPlay'
import { createPlayScenes, type PlayScenes } from './playScenes'
import { playCopyDir, releasePlayEditors } from './engines/unity/playCopy'
import { createUnityAutoPrepare, type UnityAutoPrepare } from './engines/unity/autoPrepare'
import { defaultOtherUnityRun, otherUnityRunning } from './engines/unity/otherUnity'
import { createGodotRequirements, defaultGodotDataDir, templateGroupPresent } from './engines/godot/requirements'
import { CANCELLABLE_WORK, CANCELLED_STDERR, cancelWork, currentWorkScope, isWorkCancelled, killAllRegisteredChildren, registerChild, wasForceKilled, runWithWorkScope } from './workScope'

const SELECTED_PROJECT = 'selectedProject'
const KEEP_AWAKE_KEY = 'keepAwakeOriginal'
type OwnedChildProcess = ChildProcessByStdio<null, Readable, Readable>
const owned = new Map<string, { child: OwnedChildProcess; process: GameProcess; godotRoot?: string; godotExecutable?: string }>()
let toolDetection: ToolDetection | null = null
let saveOps: SaveOps | null = null
let deviceHosts: ReturnType<typeof createDeviceHosts> | null = null
let dropDeadTimer: ReturnType<typeof setInterval> | null = null
let activeUnityBuild: ReturnType<typeof createUnityBuild> | null = null
let autoImport: AutoImport | null = null
let activeUnityPlay: UnityPlay | null = null
let activeUnityAutoPrepare: UnityAutoPrepare | null = null
let pendingUnityPlayRoot = ''
let pendingUnityPlayOrientation: PlayOrientation | null = null
// Test seams (same pattern as setGodotProcessLister): keep tests off the real home folder.
let releasePlayEditorsImpl: typeof releasePlayEditors = releasePlayEditors
export function setReleasePlayEditorsForTest(fn: typeof releasePlayEditors | null): void { releasePlayEditorsImpl = fn ?? releasePlayEditors }
export function setActiveUnityPlayForTest(play: UnityPlay | null): void { activeUnityPlay = play }
let oneWayMirrorChecker: ((root: string) => Promise<boolean | 'unknown'>) | null = null
const oneWayCache = new Map<string, { at: number; value: Promise<boolean | 'unknown'> }>()
export function setOneWayMirrorCheckerForTest(fn: ((root: string) => Promise<boolean | 'unknown'>) | null): void { oneWayMirrorChecker = fn; oneWayCache.clear() }
// Settings are read very often and every check starts a mutagen process, so an answer is kept for 15 s.
async function isOneWayMirrorRoot(root: string): Promise<boolean | 'unknown'> {
  if (!oneWayMirrorChecker) return false
  const hit = oneWayCache.get(root)
  if (hit && Date.now() - hit.at < 15000) return hit.value
  const value = oneWayMirrorChecker(root).catch(() => 'unknown' as const)
  oneWayCache.set(root, { at: Date.now(), value })
  void value.then((v) => { if (v === 'unknown' && oneWayCache.get(root)?.value === value) oneWayCache.delete(root) })
  return value
}
const overrideStorage = (orca: OrcaWorkerApi) => ({
  get: (key: string) => orca.storage.get(key),
  set: async (key: string, value: unknown) => { await orca.storage.set(key, value as Parameters<typeof orca.storage.set>[1]) },
})
// Settles once the last finished import has stored its signature.
let importRecorded: Promise<unknown> = Promise.resolve()

function getImportCache(orca: OrcaWorkerApi): ImportCache {
  return createImportCache({
    get: (key) => orca.storage.get(key),
    set: (key, value) => orca.storage.set(key, value as Parameters<typeof orca.storage.set>[1])
  })
}

let playScenesSvc: PlayScenes | null = null
function getPlayScenes(orca: OrcaWorkerApi): PlayScenes {
  playScenesSvc ??= createPlayScenes({
    listFiles: async (root, ext) => {
      const out: string[] = []
      const SKIP_DIRS = new Set(['addons', 'node_modules', 'library', 'temp', 'logs', 'obj', 'builds', 'build'])
      const walk = (dir: string, rel: string) => {
        if (out.length >= 5000) return
        let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>
        try { entries = readdirSync(dir, { withFileTypes: true }) as unknown as typeof entries } catch { return }
        for (const e of entries) {
          const childRel = rel ? `${rel}/${e.name}` : e.name
          if (e.isDirectory()) {
            if (e.name.startsWith('.') || SKIP_DIRS.has(e.name.toLowerCase())) continue
            walk(join(dir, e.name), childRel)
          } else if (e.isFile() && e.name.toLowerCase().endsWith(ext.toLowerCase())) out.push(childRel)
        }
      }
      // Unity scenes live only under Assets; Godot scenes anywhere in the project.
      if (existsSync(join(root, 'project.godot'))) walk(root, '')
      else walk(join(root, 'Assets'), 'Assets')
      return out
    },
    readText: (p) => { try { return readFileSync(p, 'utf8') } catch { return null } },
    storage: {
      get: (key) => orca.storage.get(key),
      set: async (key, value) => { await orca.storage.set(key, value as Parameters<typeof orca.storage.set>[1]) },
      delete: async (key) => { await orca.storage.set(key, '' as Parameters<typeof orca.storage.set>[1]) },
    },
  })
  return playScenesSvc
}

let projectTrust: ProjectTrust | null = null
function getProjectTrust(orca: OrcaWorkerApi): ProjectTrust {
  projectTrust ??= createProjectTrust({
    get: (key) => orca.storage.get(key),
    set: async (key, value) => { await orca.storage.set(key, value as Parameters<typeof orca.storage.set>[1]) },
  })
  return projectTrust
}
async function knownRoots(orca: OrcaWorkerApi): Promise<string[]> {
  const recent = parsePaths(await orca.storage.get(RECENT_KEY).catch(() => null))
  const selected = await orca.storage.get(SELECTED_PROJECT).catch(() => null)
  return typeof selected === 'string' && selected ? [selected, ...recent] : recent
}
async function trustState(orca: OrcaWorkerApi, trusted?: boolean) {
  const trust = getProjectTrust(orca)
  const root = await activeRoot(orca).catch(() => '')
  const godotRoot = root && existsSync(join(root, 'project.godot')) ? root : ''
  await trust.seedKnownRoots(await knownRoots(orca))
  return { state: await trust.resolve(godotRoot || undefined, trusted) }
}
/** A user-started run/build explicitly trusts this project folder. */
async function trustActive(orca: OrcaWorkerApi, root: string): Promise<void> {
  if (root && existsSync(join(root, 'project.godot'))) await getProjectTrust(orca).set(root, true).catch(() => {})
}

function getAutoImport(orca: OrcaWorkerApi): AutoImport {
  autoImport ??= createAutoImport({
    storage: {
      get: (key) => orca.storage.get(key),
      set: (key, value) => orca.storage.set(key, value as Parameters<typeof orca.storage.set>[1])
    },
    cache: getImportCache(orca),
    activeGodotRoot: async () => {
      const root = await activeRoot(orca)
      return root && existsSync(join(root, 'project.godot')) ? root : ''
    },
    executable: async () => resolveGodotExecutable((await settings(orca)).godotExecutable),
    isBusy: async () => {
      if (godotBlocker() || godotJobs.size > 0) return true
      try {
        // Any Godot counts: agents run tests with `--path .`, which hides the project folder, and an import would disturb them.
        return (await godotProcessList()).trim() !== ''
      } catch {
        return true
      }
    },
    isTrusted: async (root) => { await getProjectTrust(orca).seedKnownRoots(await knownRoots(orca)); return getProjectTrust(orca).isTrusted(root) },
    startImport: (root, exe) => startGodot(orca, 'import', root, exe)
  })
  return autoImport
}
const MAX_OWNED_PROCESSES = 20
const OUTPUT_WINDOW_MS = 5000
const MAX_ROUTINE_LINES_PER_WINDOW = 20
const MAX_OUTPUT_LINE_LENGTH = 2000
const MAX_PENDING_LINE_LENGTH = 8192
const MAX_TEST_OUTPUT_CHARS = 128 * 1024
export const MAX_COMMAND_OUTPUT_CHARS = 128 * 1024
export const MAX_SCREENSHOT_BYTES = 16 * 1024 * 1024
export const SCREENSHOT_TIMEOUT_MS = 15000
const MAX_SCREENSHOT_ERROR_CHARS = 8 * 1024
const WEB_BUILD_TIMEOUT_MS = 10 * 60 * 1000
const WEB_SCRIPT_TIMEOUT_MS = 30 * 60 * 1000
function gitBashPath(): string | undefined {
  if (process.platform !== 'win32') return undefined
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs') : undefined]
  for (const base of roots) {
    if (!base) continue
    const candidate = join(base, 'Git', 'bin', 'bash.exe')
    if (existsSync(candidate)) return candidate
  }
  return undefined
}
const SSH = process.platform === 'win32' ? 'C:\\Windows\\System32\\OpenSSH\\ssh.exe' : 'ssh'
function processListArgs(platform: string): string[] {
  if (platform === 'win32') {
    return ['-NoProfile', '-NonInteractive', '-Command', `Get-CimInstance Win32_Process -Filter "Name='ssh.exe'" | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }`]
  }
  return ['-axo', 'pid=,command=']
}
type Settings = {
  godotExecutable: string
  adbPath: string
  scrcpyPath: string
  defaultProjectRoot: string
  packageName: string
  exportPreset: string
  webExportPreset: string
}

const DEFAULTS: Settings = {
  godotExecutable: '',
  adbPath: '',
  scrcpyPath: '',
  defaultProjectRoot: '',
  packageName: '',
  exportPreset: '',
  webExportPreset: '',
}

type CommandResult = { code: number; stdout: string; stderr: string }
type ScreenshotCapture = { code: number; image?: string; stderr: string; timedOut: boolean; tooLarge: boolean }
type AndroidArtifact = 'apk' | 'aab'
type OutputRateState = { windowStartedAt: number; routineLines: number; suppressedLines: number }

export function appendBoundedOutput(current: string, chunk: string, limit = MAX_COMMAND_OUTPUT_CHARS): string {
  const marker = '[... earlier output truncated ...]\n'
  const alreadyTruncated = current.startsWith(marker)
  const body = alreadyTruncated ? current.slice(marker.length) : current
  const combined = body + chunk
  if (!alreadyTruncated && combined.length <= limit) return combined
  const bodyLimit = Math.max(0, limit - marker.length)
  return marker.slice(0, limit) + (bodyLimit > 0 ? combined.slice(-bodyLimit) : '')
}

export function androidArtifactPath(root: string, artifact: AndroidArtifact): string {
  return join(root, 'build', `game-ops.${artifact}`)
}

export function godotExportArgs(root: string, preset: string, destination: string, artifact: AndroidArtifact = 'apk'): string[] {
  return ['--headless', '--path', root, artifact === 'aab' ? '--export-release' : '--export-debug', preset, destination]
}

export function apkInstallArgs(serial: string, apk: string): string[] {
  return ['-s', serial, 'install', '-r', apk]
}

export function reserveOutputSlot(state: OutputRateState, at: number): { emit: boolean; suppressed: number } {
  let suppressed = 0
  if (at - state.windowStartedAt >= OUTPUT_WINDOW_MS) {
    suppressed = state.suppressedLines
    state.suppressedLines = 0
    state.windowStartedAt = at
    state.routineLines = 0
  }
  if (state.routineLines >= MAX_ROUTINE_LINES_PER_WINDOW) {
    state.suppressedLines += 1
    return { emit: false, suppressed }
  }
  state.routineLines += 1
  return { emit: true, suppressed }
}

const ANSI_RE = /\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g
const IMPORTANT_RE = /ERROR|WARNING|[Ee]rror:|[Ff]ailed/
const GODOT_ERROR_RE = /^\s*(?:(?:SCRIPT |USER )?ERROR|[Ee]rror):/
export function stripAnsi(text: string): string { return text.replace(ANSI_RE, '') }
export type OutputLine = { text: string; important: boolean }
// Unity's analytics hosts are often blocked by an ad blocker, and boot settings are printed at every start; neither says anything about the game.
const UNITY_NOISE_RE = /^Curl error \d+: .*\b(cdp|config\.uca)\.cloud\.unity3d\.com|^\s*"memorysetup-[a-z-]+=\d+"$|^\[UnityMemory\] Configuration Parameters/

export function createOutputFilter(): (line: string) => OutputLine | null {
  const stages = new Map<string, number>()
  return (line: string) => {
    const text = stripAnsi(line).trimEnd()
    if (!text.trim() || UNITY_NOISE_RE.test(text)) return null
    if (IMPORTANT_RE.test(text)) return { text, important: true }
    const progress = /^\s*\[\s*(\d{1,3})%\s*\]\s*(.*)$/.exec(text)
    if (progress) {
      const pct = Math.min(100, Number(progress[1]))
      const stage = progress[2].split('|')[0].trim()
      const decile = Math.floor(pct / 10)
      if (stages.get(stage) === decile) return null
      stages.set(stage, decile)
      return { text: `[ ${pct}% ] ${stage}`.trimEnd(), important: false }
    }
    if (/Storing File/i.test(text)) return null
    return { text, important: false }
  }
}

export function jsonSafe<T>(value: T): T { return JSON.parse(JSON.stringify(value ?? null)) as T }

function emit(orca: OrcaWorkerApi, event: 'game.output' | 'game.process', payload: GameOutput | GameProcess) {
  orca.panels.post(event, payload)
}

function output(orca: OrcaWorkerApi, id: string, stream: GameOutput['stream'], text: string): void {
  if (text) emit(orca, 'game.output', { id, stream, text: text.slice(0, MAX_OUTPUT_LINE_LENGTH), at: Date.now() })
}

function createCommandOutputForwarder(orca: OrcaWorkerApi, id: string): {
  write: (stream: 'stdout' | 'stderr', chunk: string) => void
  flush: () => void
  errors: string[]
} {
  const filter = createOutputFilter()
  const seen = new Set<string>()
  const errors: string[] = []
  const pending: Record<'stdout' | 'stderr', string> = { stdout: '', stderr: '' }
  const states: Record<'stdout' | 'stderr', OutputRateState> = {
    stdout: { windowStartedAt: Date.now(), routineLines: 0, suppressedLines: 0 },
    stderr: { windowStartedAt: Date.now(), routineLines: 0, suppressedLines: 0 }
  }
  const writeLine = (stream: 'stdout' | 'stderr', line: string) => {
    const item = filter(line)
    if (!item) return
    if (item.important) {
      if (seen.has(item.text)) return
      if (seen.size < 1000) seen.add(item.text)
      if (GODOT_ERROR_RE.test(item.text) && errors.length < 5) errors.push(item.text.slice(0, 300))
      output(orca, id, stream, item.text)
      return
    }
    const slot = reserveOutputSlot(states[stream], Date.now())
    if (slot.suppressed > 0) output(orca, id, stream, `${slot.suppressed} command output lines suppressed`)
    if (slot.emit) output(orca, id, stream, item.text)
  }
  const write = (stream: 'stdout' | 'stderr', chunk: string) => {
    const lines = (pending[stream] + chunk).split(/\r\n|\n|\r/)
    pending[stream] = lines.pop() ?? ''
    for (const line of lines) if (line) writeLine(stream, line)
    if (pending[stream].length > MAX_PENDING_LINE_LENGTH) {
      writeLine(stream, pending[stream])
      pending[stream] = ''
    }
  }
  const flush = () => {
    for (const stream of ['stdout', 'stderr'] as const) {
      if (pending[stream]) writeLine(stream, pending[stream])
      pending[stream] = ''
      if (states[stream].suppressedLines > 0) {
        output(orca, id, stream, `${states[stream].suppressedLines} command output lines suppressed`)
        states[stream].suppressedLines = 0
      }
    }
  }
  return { write, flush, errors }
}

// The Orca worker process may start without USERPROFILE/HOME; ssh then cannot find keys and exits 255 silently.
export function childEnv(base: NodeJS.ProcessEnv = process.env, home: string = homedir()): NodeJS.ProcessEnv {
  const env = { ...base }
  if (!env.USERPROFILE) env.USERPROFILE = home
  if (!env.HOME) env.HOME = home
  if (process.platform === 'win32') {
    if (!env.APPDATA) env.APPDATA = join(home, 'AppData', 'Roaming')
    if (!env.LOCALAPPDATA) env.LOCALAPPDATA = join(home, 'AppData', 'Local')
    // OpenSSH exits 255 without output when ProgramData (its system config dir) is missing.
    if (!env.SystemRoot) env.SystemRoot = env.windir || 'C:\\Windows'
    if (!env.ProgramData) env.ProgramData = 'C:\\ProgramData'
    if (!env.ALLUSERSPROFILE) env.ALLUSERSPROFILE = env.ProgramData
  }
  return env
}

export function run(
  cmd: string,
  args: string[],
  cwd?: string,
  timeoutMs = 15000,
  onOutput?: (stream: 'stdout' | 'stderr', chunk: string) => void,
  env?: NodeJS.ProcessEnv
): Promise<CommandResult> {
  const scope = currentWorkScope()
  if (scope?.cancelled) return Promise.resolve({ code: -1, stdout: '', stderr: CANCELLED_STDERR })
  return new Promise((resolveResult) => {
    let child: OwnedChildProcess
    try {
      child = spawn(cmd, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: env ?? childEnv() })
    } catch (error) {
      resolveResult({ code: -1, stdout: '', stderr: error instanceof Error ? error.message : String(error) })
      return
    }
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false
    let forceKillTimer: ReturnType<typeof setTimeout> | undefined
    const cleanup = () => {
      clearTimeout(timer)
      if (forceKillTimer) clearTimeout(forceKillTimer)
      child.stdout.removeListener('data', onStdout)
      child.stderr.removeListener('data', onStderr)
      child.removeListener('error', onError)
      child.removeListener('close', onClose)
    }
    const finish = (result: CommandResult) => {
      if (settled) return
      settled = true
      cleanup()
      resolveResult(scope?.cancelled || wasForceKilled(child) ? { code: -1, stdout: result.stdout, stderr: CANCELLED_STDERR } : result)
    }
    registerChild(child)
    const stdoutDecoder = new StringDecoder('utf8')
    const stderrDecoder = new StringDecoder('utf8')
    const flushDecoders = () => {
      const outTail = stdoutDecoder.end()
      if (outTail) { stdout = appendBoundedOutput(stdout, outTail); onOutput?.('stdout', outTail) }
      const errTail = stderrDecoder.end()
      if (errTail) { stderr = appendBoundedOutput(stderr, errTail); onOutput?.('stderr', errTail) }
    }
    const onStdout = (data: Buffer) => {
      const text = stdoutDecoder.write(data)
      if (!text) return
      stdout = appendBoundedOutput(stdout, text)
      onOutput?.('stdout', text)
    }
    const onStderr = (data: Buffer) => {
      const text = stderrDecoder.write(data)
      if (!text) return
      stderr = appendBoundedOutput(stderr, text)
      onOutput?.('stderr', text)
    }
    const onError = (error: Error) => {
      flushDecoders()
      finish({ code: -1, stdout, stderr: timedOut ? appendBoundedOutput(stderr, 'Command timed out.') : stderr || error.message })
    }
    const onClose = (code: number | null) => {
      flushDecoders()
      finish({
        code: timedOut ? -1 : code ?? -1,
        stdout,
        stderr: timedOut ? appendBoundedOutput(stderr, 'Command timed out.') : stderr
      })
    }
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
      forceKillTimer = setTimeout(() => child.kill('SIGKILL'), 1000)
    }, timeoutMs)
    child.stdout.on('data', onStdout)
    child.stderr.on('data', onStderr)
    child.on('error', onError)
    child.on('close', onClose)
  })
}

let godotRunner: typeof run = run
// Tests replace the Godot runner so no real export ever starts.
export function setGodotRunner(runner: typeof run | null): void { godotRunner = runner ?? run }
const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
async function defaultGodotProcessList(): Promise<string> {
  if (process.platform !== 'win32') return ''
  const result = await run(PS, ['-NoProfile', '-NonInteractive', '-Command', "Get-CimInstance Win32_Process -Filter \"Name LIKE 'godot%'\" | ForEach-Object { \"$($_.ProcessId)`t$($_.CommandLine)\" }"], undefined, 8000)
  if (result.code !== 0) throw new Error(result.stderr.trim() || `Godot process listing failed (exit ${result.code}).`)
  return result.stdout
}
let godotProcessList: () => Promise<string> = defaultGodotProcessList
export function setGodotProcessLister(lister: (() => Promise<string>) | null): void { godotProcessList = lister ?? defaultGodotProcessList }

const godotJobs = new Map<string, string>()
let androidJob: AndroidBuildJob | null = null
export function godotBlocker(): string | null {
  for (const { process } of owned.values()) {
    if ((process.id.startsWith('godot-') || process.id.startsWith('gdunit-')) && process.status === 'running') return process.label
  }
  for (const label of godotJobs.values()) return label
  return null
}

export function matchExternalGodot(listing: string, root: string): string | null {
  if (!root) return null
  const normalize = (s: string) => s.replace(/\\/g, '/').toLowerCase()
  const normalizedRoot = normalize(root).replace(/\/$/, '')
  if (!normalizedRoot) return null
  for (const line of listing.split(/\r?\n/)) {
    const tab = line.indexOf('\t')
    if (tab < 0) continue
    const pid = line.slice(0, tab).trim()
    const command = normalize(line.slice(tab + 1))
    let from = 0
    while (true) {
      const index = command.indexOf(normalizedRoot, from)
      if (index < 0) break
      const after = command.charAt(index + normalizedRoot.length)
      if (after === '' || after === '"' || after === "'" || after === ' ' || after === '/') return pid
      from = index + 1
    }
  }
  return null
}

export async function saveBlocker(root: string): Promise<string> {
  const owned = godotBlocker()
  if (owned) return owned
  let listing = ''
  try { listing = await godotProcessList() } catch { return 'a possible Godot process for this project (process list unavailable)' }
  const pid = matchExternalGodot(listing, root)
  return pid ? `a Godot process for this project (PID ${pid})` : ''
}

function getSaveOps(orca: OrcaWorkerApi): SaveOps {
  saveOps ??= createSaveOps({ activeRoot: () => activeRoot(orca), blocker: saveBlocker, now: () => Date.now() })
  return saveOps
}

function getDeviceHosts(orca: OrcaWorkerApi): ReturnType<typeof createDeviceHosts> {
  deviceHosts ??= createDeviceHosts({
    async ssh(target, command) {
      return run(SSH, ['-T', '-n', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '--', target, command], undefined, 30000)
    },
    async sshConfig(target) {
      return run(SSH, ['-G', '--', target], undefined, 10000)
    },
    async adb(args) {
      const config = await settings(orca)
      return run(config.adbPath, args, undefined, 20000)
    },
    startTunnel(args) {
      const child = spawn(SSH, args, { detached: true, stdio: 'ignore', windowsHide: true, env: childEnv() })
      child.on('error', (error) => orca.log(`Device host tunnel failed: ${error.message}`))
      child.unref()
    },
    async processListing() {
      const result = await run(process.platform === 'win32' ? PS : 'ps', processListArgs(process.platform), undefined, 8000)
      return result.stdout
    },
    kill(pid) {
      try {
        process.kill(pid)
      } catch {}
    },
    portOpen: isPortOpen,
    now: () => Date.now(),
    delay(ms) {
      return new Promise<void>((resolveDelay) => setTimeout(resolveDelay, ms))
    },
    async load() {
      const stored = await orca.storage.get('deviceHosts')
      return (
        stored &&
        typeof stored === 'object' &&
        Array.isArray((stored as { hosts?: unknown }).hosts) &&
        Array.isArray((stored as { links?: unknown }).links)
      ) ? stored as unknown as HostsSaved : { hosts: [], links: [] }
    },
    async save(value) {
      await orca.storage.set('deviceHosts', value as unknown as Parameters<typeof orca.storage.set>[1])
    }
  })
  return deviceHosts
}

function killWithFallback(child: ChildProcess, graceMs = 1500): void {
  try { child.kill() } catch {}
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill('SIGKILL') } catch {}
    }
  }, graceMs)
  timer.unref()
  child.once('close', () => clearTimeout(timer))
}

export function collectScreenshot(
  child: OwnedChildProcess,
  maxBytes = MAX_SCREENSHOT_BYTES,
  timeoutMs = SCREENSHOT_TIMEOUT_MS
): Promise<ScreenshotCapture> {
  return new Promise((resolveCapture) => {
    const chunks: Buffer[] = []
    let size = 0
    let stderr = ''
    let timedOut = false
    let tooLarge = false
    let settled = false
    let forceKillTimer: ReturnType<typeof setTimeout> | undefined
    const cleanup = () => {
      clearTimeout(timer)
      if (forceKillTimer) clearTimeout(forceKillTimer)
      child.stdout.removeListener('data', onStdout)
      child.stderr.removeListener('data', onStderr)
      child.removeListener('error', onError)
      child.removeListener('close', onClose)
    }
    const finish = (result: ScreenshotCapture) => {
      if (settled) return
      settled = true
      cleanup()
      resolveCapture(result)
    }
    const terminate = () => {
      child.kill()
      forceKillTimer = setTimeout(() => child.kill('SIGKILL'), 1000)
    }
    const onStdout = (data: Buffer) => {
      if (tooLarge || timedOut) return
      if (size + data.length > maxBytes) {
        tooLarge = true
        terminate()
        return
      }
      chunks.push(data)
      size += data.length
    }
    const onStderr = (data: Buffer) => {
      stderr = appendBoundedOutput(stderr, data.toString(), MAX_SCREENSHOT_ERROR_CHARS)
    }
    const onError = (error: Error) => finish({
      code: -1,
      stderr: stderr || error.message,
      timedOut,
      tooLarge
    })
    const onClose = (code: number | null) => {
      const succeeded = code === 0 && !timedOut && !tooLarge
      finish({
        code: succeeded ? 0 : -1,
        image: succeeded ? Buffer.concat(chunks, size).toString('base64') : undefined,
        stderr: timedOut ? appendBoundedOutput(stderr, `Screenshot timed out after ${timeoutMs} ms.`, MAX_SCREENSHOT_ERROR_CHARS) : stderr,
        timedOut,
        tooLarge
      })
    }
    const timer = setTimeout(() => {
      timedOut = true
      terminate()
    }, timeoutMs)
    child.stdout.on('data', onStdout)
    child.stderr.on('data', onStderr)
    child.on('error', onError)
    child.on('close', onClose)
  })
}

async function detectedTools(rescan = false): Promise<ToolDetection> {
  if (rescan || toolDetection === null) {
    toolDetection = await detectTools(createDetectorDeps(run))
  }
  return toolDetection
}

async function rawSettings(orca: OrcaWorkerApi): Promise<Settings> {
  const stored = await orca.settings.get()
  const result = { ...DEFAULTS }
  for (const key of Object.keys(DEFAULTS) as Array<keyof Settings>) {
    const value = stored[key]
    if (typeof value === 'string') {
      (result as unknown as Record<string, string>)[key] = value
    }
  }
  return result
}

async function toolsInfo(orca: OrcaWorkerApi, rescan = false): Promise<ToolsInfo> {
  const raw = await rawSettings(orca)
  const detected = await detectedTools(rescan)
  const r = resolveTools({ godot: raw.godotExecutable, adb: raw.adbPath, scrcpy: raw.scrcpyPath }, detected, existsSync)
  const result = {} as ToolsInfo
  for (const name of ['godot', 'adb', 'scrcpy'] as ToolName[]) {
    result[name] = {
      name,
      path: r[name].path,
      source: r[name].source,
      configured: r[name].configured,
      detected: r[name].detected,
      exists: r[name].path !== '' && existsSync(r[name].path)
    }
  }
  return result
}

async function perProjectGodot(orca: OrcaWorkerApi): Promise<string> {
  // Called by settings() all the time: read storage instead of resolving projects, which starts git.
  const root = await orca.storage.get(SELECTED_PROJECT)
  if (typeof root !== 'string' || !root) return ''
  const stored = await orca.storage.get(`godotExecutable:${root}`)
  return typeof stored === 'string' && stored.trim() !== '' && existsSync(stored.trim()) ? stored.trim() : ''
}

async function settings(orca: OrcaWorkerApi, skipPerProject = false): Promise<Settings> {
  const raw = await rawSettings(orca)
  const detected = await detectedTools()
  const r = resolveTools({ godot: raw.godotExecutable, adb: raw.adbPath, scrcpy: raw.scrcpyPath }, detected, existsSync)
  const perProject = skipPerProject ? '' : await perProjectGodot(orca)
  return {
    ...raw,
    godotExecutable: perProject || r.godot.path,
    adbPath: r.adb.path,
    scrcpyPath: r.scrcpy.path
  }
}

function resolveGodotExecutable(configured?: string): string {
  const trimmed = configured?.trim() ?? ''
  return trimmed && existsSync(trimmed) ? trimmed : ''
}

function godotLaunchError(configured?: string): string {
  const trimmed = configured?.trim() ?? ''
  if (trimmed) {
    return `Godot executable not found at ${trimmed}. Fix the path in Global settings or press Auto-Detect Tools.`
  }
  return 'Godot executable not found. Press Auto-Detect Tools in Global settings or set the path.'
}

function basename(path: string): string {
  return path.split(/[\\/]/).pop() || path
}

async function resolveProjects(orca: OrcaWorkerApi): Promise<ProjectResolution> {
  return resolvePicked(orca.storage, (cmd, args) => run(cmd, args), (await settings(orca, true)).defaultProjectRoot.trim())
}

function getSummary(text: string): GodotSummary {
  const summary: GodotSummary = { passed: 0, errors: 0, failures: 0, orphans: 0 }
  const patterns: Array<[keyof GodotSummary, RegExp]> = [
    ['passed', /(?:passed|passes?)\s*[:=]?\s*(\d+)|(\d+)[ \t]+passed/ig],
    ['errors', /errors?\s*[:=]?\s*(\d+)|(\d+)[ \t]+errors?/ig],
    ['failures', /failures?\s*[:=]?\s*(\d+)|(\d+)[ \t]+failures?/ig],
    ['orphans', /orphans?\s*[:=]?\s*(\d+)|(\d+)[ \t]+orphans?/ig]
  ]
  for (const [key, pattern] of patterns) {
    let match: RegExpExecArray | null
    while ((match = pattern.exec(text))) summary[key] = Number(match[1] ?? match[2])
  }
  return summary
}

async function projectState(root: string): Promise<GodotProjectState> {
  const projectFileExists = existsSync(join(root, 'project.godot'))
  if (!projectFileExists) {
    return {
      projectRoot: root,
      projectFileExists: false,
      userDataDir: '',
      userDataError: 'Selected folder has no project.godot.'
    }
  }
  const discovery = discoverProject(root)
  return {
    projectRoot: root,
    projectFileExists,
    userDataDir: discovery.userDir,
    userDataError: discovery.userDirError
  }
}

async function activeRoot(orca: OrcaWorkerApi): Promise<string> {
  return activeProject(orca.storage, (await settings(orca, true)).defaultProjectRoot.trim())
}

async function projectConfigInfo(orca: OrcaWorkerApi): Promise<ProjectConfigInfo> {
  const root = await activeRoot(orca)
  const stored = await rawSettings(orca)
  const legacy = {
    androidPackage: stored.packageName,
    androidPreset: stored.exportPreset,
    webPreset: stored.webExportPreset
  }
  if (root) {
    if (await isOneWayMirrorRoot(root) === true) {
      const stored = await orca.storage.get(projectOverrideKey(root)).catch(() => null)
      return loadProjectConfig(root, legacy, stored)
    }
    return loadProjectConfig(root, legacy)
  }
  const sources = Object.fromEntries(
    Object.keys(PROJECT_DEFAULTS).map((key) => [key, 'default'])
  ) as ProjectConfigInfo['sources']
  return {
    projectRoot: '',
    hasProject: false,
    values: { ...PROJECT_DEFAULTS },
    sources,
    discovered: {},
    override: {},
    overrideError: '',
    presets: [],
    tests: { runner: null, runnerLabel: 'No test runner detected', suites: [] },
    userDirError: 'Select a project folder first.'
  }
}

async function projectValues(orca: OrcaWorkerApi): Promise<ProjectConfig> {
  return (await projectConfigInfo(orca)).values
}

async function inspect(orca: OrcaWorkerApi): Promise<GodotProjectState> {
  const root = await activeRoot(orca)
  return root ? projectState(root) : {
    projectRoot: '',
    projectFileExists: false,
    userDataDir: '',
    userDataError: 'Select a project folder first.'
  }
}

// Records the FPS run (desktop Godot only) and reports processes the closed child left behind.
async function afterExit(orca: OrcaWorkerApi, game: GameProcess, pid: number | undefined, root?: string): Promise<void> {
  try {
    const fpsRun = root && game.id.startsWith('godot-') ? summarizeRun(game.id, game.label, game.fpsSamples, Date.now()) : null
    if (root && fpsRun) {
      const file = join(backupDir(root), 'fps-history.json')
      const previous = loadRuns(file)
      ensureIgnoredDir(backupDir(root))
      saveRuns(file, addRun(previous, fpsRun))
      output(orca, game.id, 'system', compareRun(previous.filter((item) => item.id === fpsRun.id), fpsRun).message)
    }
    if (pid && process.platform === 'win32') {
      await new Promise((resolveWait) => setTimeout(resolveWait, 3000))
      const listing = await run(PS, ['-NoProfile', '-NonInteractive', '-Command', orphanCommand(pid)], undefined, 8000)
      const text = formatOrphans(game.label, parseOrphans(listing.stdout))
      if (text) output(orca, game.id, 'system', text)
    }
  } catch (error) {
    orca.log(`afterExit failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function startOwned(
  orca: OrcaWorkerApi,
  id: string,
  label: string,
  cmd: string,
  args: string[],
  cwd?: string,
  summaryOnExit = false,
  showWindow = false // a GUI window started with windowsHide can stay invisible on Windows
): Promise<GameProcess> {
  if (owned.has(id)) throw new Error(`${label} is already running`)
  if (owned.size >= MAX_OWNED_PROCESSES) throw new Error('The maximum number of active Godot/Unity Manager processes is already running.')
  let child: OwnedChildProcess
  try {
    child = spawn(cmd, args, { cwd, windowsHide: !showWindow, stdio: ['ignore', 'pipe', 'pipe'], env: childEnv() })
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : String(error))
  }
  const process: GameProcess = { id, label, status: 'running', fpsSamples: [] }
  owned.set(id, { child, process })
  registerChild(child)
  let testOutput = ''
  let lastFpsSampleAt: number | null = null
  const filter = createOutputFilter()
  const streams: Record<'stdout' | 'stderr', OutputRateState & { pending: string }> = {
    stdout: { pending: '', windowStartedAt: Date.now(), routineLines: 0, suppressedLines: 0 },
    stderr: { pending: '', windowStartedAt: Date.now(), routineLines: 0, suppressedLines: 0 }
  }
  const isFpsSource = id.startsWith('godot-') || id.startsWith('android-godot-gles3-logcat-')

  const flushSuppressed = (stream: 'stdout' | 'stderr') => {
    const state = streams[stream]
    if (state.suppressedLines > 0) {
      output(orca, id, stream, `${state.suppressedLines} process log lines suppressed`)
      state.suppressedLines = 0
    }
  }

  const handleLine = (stream: 'stdout' | 'stderr', line: string) => {
    line = stripAnsi(line)
    if (isGodotPerfLine(line)) {
      const fps = parseGodotPerfFps(line)
      const at = Date.now()
      if (fps !== null && isFpsSource && shouldSampleFps(at, lastFpsSampleAt)) {
        process.fpsSamples = appendFpsSample(process.fpsSamples, { fps, at })
        lastFpsSampleAt = at
        emit(orca, 'game.process', process)
      }
      return
    }

    if (!line) return
    const item = filter(line)
    if (!item) return
    const visibleLine = item.text.length > MAX_OUTPUT_LINE_LENGTH
      ? `${item.text.slice(0, MAX_OUTPUT_LINE_LENGTH - 1)}…`
      : item.text
    const state = streams[stream]
    const slot = reserveOutputSlot(state, Date.now())
    if (slot.suppressed > 0) output(orca, id, stream, `${slot.suppressed} process log lines suppressed`)
    if (slot.emit) output(orca, id, stream, visibleLine)
  }

  const decoders: Record<'stdout' | 'stderr', StringDecoder> = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') }
  const handleText = (stream: 'stdout' | 'stderr', text: string) => {
    if (!text) return
    if (summaryOnExit) testOutput = (testOutput + text).slice(-MAX_TEST_OUTPUT_CHARS)
    const state = streams[stream]
    const lines = (state.pending + text).split(/\r\n|\n|\r/)
    state.pending = lines.pop() ?? ''
    for (const line of lines) handleLine(stream, line)
    if (state.pending.length > MAX_PENDING_LINE_LENGTH) {
      handleLine(stream, state.pending)
      state.pending = ''
    }
  }

  const handleChunk = (stream: 'stdout' | 'stderr', data: Buffer) => handleText(stream, decoders[stream].write(data))
  child.stdout.on('data', (data: Buffer) => handleChunk('stdout', data))
  child.stderr.on('data', (data: Buffer) => handleChunk('stderr', data))
  child.on('error', (error) => output(orca, id, 'system', error.message))
  let finished = false
  const finish = (code: number | null) => {
    if (finished) return
    finished = true
    for (const stream of ['stdout', 'stderr'] as const) {
      handleText(stream, decoders[stream].end())
      if (streams[stream].pending) handleLine(stream, streams[stream].pending)
      flushSuppressed(stream)
    }
    process.status = 'exited'
    process.exitCode = code ?? -1
    output(orca, id, 'system', `${label} exited with code ${process.exitCode}`)
    if (summaryOnExit) process.summary = getSummary(testOutput)
    owned.delete(id)
    emit(orca, 'game.process', process)
    void afterExit(orca, process, child.pid, cwd)
  }
  child.on('close', finish)
  // scrcpy leaves an adb daemon holding our pipes, so 'close' may never come: finish shortly after 'exit'.
  child.on('exit', (code) => { setTimeout(() => finish(code), 400) })
  try {
    await new Promise<void>((resolveStarted, rejectStarted) => {
      child.once('spawn', () => resolveStarted())
      child.once('error', rejectStarted)
    })
  } catch (error) {
    owned.delete(id)
    process.status = 'exited'
    process.exitCode = -1
    emit(orca, 'game.process', process)
    throw error
  }
  output(orca, id, 'system', `Started: ${cmd} ${args.join(' ')}`)
  emit(orca, 'game.process', process)
  return process
}

type GodotMode = 'gles3' | 'vulkan' | 'editor' | 'import'
const GODOT_LABELS: Record<GodotMode, string> = { gles3: 'GLES3 Play', vulkan: 'Vulkan Play', editor: 'Godot Editor', import: 'Import Project' }

async function startGodot(
  orca: OrcaWorkerApi,
  mode: GodotMode,
  root: string,
  executable: string,
  imported = false,
  onFailed?: (message: string) => void | Promise<void>
): Promise<OperationResult> {
  const id = `godot-${mode}`
  const label = GODOT_LABELS[mode]
  if (owned.has(id)) return { ok: false, message: `${label} is already running.` }
  // Free hidden Unity Play Editors (each can hold ~GBs) before a non-import
  // Godot launch, unless a Unity Play is actively syncing/building/running
  // its editor flow (phase other than 'run'); during 'run' the editor is idle.
  if (mode !== 'import') {
    const j = activeUnityPlay?.job()
    const unityBusy = !!j && (j.phase === 'sync' || j.phase === 'unity' || j.phase === 'build')
    if (!unityBusy) await releasePlayEditorsImpl().catch(() => {})
  }
  const fail = async (message: string): Promise<OperationResult> => {
    output(orca, id, 'system', message)
    await onFailed?.(message)
    return { ok: false, message }
  }
  // Import first only when the cache is stale: synced/pulled assets keep a stale .godot cache (old meshes, "invalid UID").
  if (!imported && (mode === 'gles3' || mode === 'vulkan')) {
    const cache = getImportCache(orca)
    await importRecorded
    const runningImport = owned.get('godot-import')
    if (!runningImport && !(await cache.needsImport(root, executable).catch(() => true))) {
      output(orca, id, 'system', `Import skipped: project assets unchanged (${label}).`)
      return startGodot(orca, mode, root, executable, true, onFailed)
    }
    const first = runningImport
      ? { ok: true, message: 'Import already running.' }
      : await startGodot(orca, 'import', root, executable)
    if (!first.ok) return fail(`${label} did not start: project import failed to start (${first.message}).`)
    const importChild = owned.get('godot-import')?.child
    if (!importChild) return fail(`${label} did not start: project import is not running.`)
    importChild.once('close', (code) => {
      void (async () => {
        if (code !== 0) {
          await fail(`${label} did not start: project import exited with code ${code ?? -1}.`)
          return
        }
        if (runningImport) {
          // That import may belong to another project or predate newer edits, so check again.
          await startGodot(orca, mode, root, executable, false, onFailed)
          return
        }
        const second = await startGodot(orca, mode, root, executable, true)
        if (!second.ok) {
          // startOwned failures already output on this id; the already-running early return does not.
          if (second.message === `${label} is already running.`) output(orca, id, 'system', second.message)
          await onFailed?.(second.message)
        }
      })().catch((error) => output(orca, id, 'system', `${label}: ${error instanceof Error ? error.message : String(error)}`))
    })
    return { ...first, message: `Importing the project first; Play starts when it finishes.` }
  }
  const args = ['--path', root]
  if (mode === 'gles3') args.push('--rendering-method', 'gl_compatibility')
  // Without this, Vulkan Play inherits a gl_compatibility project default and runs OpenGL.
  if (mode === 'vulkan') args.push('--rendering-method', 'forward_plus')
  if (mode === 'gles3' || mode === 'vulkan') {
    const scene = await getPlayScenes(orca).selected(root).catch(() => '')
    if (scene) args.push(scene.startsWith('res://') ? scene : `res://${scene.replace(/\\/g, '/')}`)
  }
  if (mode === 'editor') args.push('--editor')
  if (mode === 'import') args.push('--headless', '--editor', '--import', '--quit')
  const cache = getImportCache(orca)
  const beforeImport = mode === 'import' ? await cache.scan(root, executable).catch(() => null) : null
  try {
    const process = await startOwned(orca, id, label, executable, args, root, false, mode !== 'import')
    if (mode === 'gles3' || mode === 'vulkan') {
      const entry = owned.get(id)
      if (entry) { entry.godotRoot = root; entry.godotExecutable = executable }
    }
    if (mode === 'import' && beforeImport) {
      owned.get(id)?.child.once('close', (code) => {
        if (code === 0) importRecorded = cache.record(root, executable, beforeImport).catch(() => {})
      })
    }
    return { ok: true, message: `${label} started`, process }
  } catch (error) {
    const message = `Could not start Godot: ${error instanceof Error ? error.message : String(error)}`
    output(orca, id, 'system', message)
    // The post-import caller reports the failure that this throw caused.
    if (!imported) await onFailed?.(message)
    return { ok: false, message }
  }
}

async function runGodot(orca: OrcaWorkerApi, mode: 'gles3' | 'vulkan' | 'editor' | 'import'): Promise<OperationResult> {
  const config = await settings(orca)
  const root = await activeRoot(orca)
  if (!root || !existsSync(join(root, 'project.godot'))) return { ok: false, message: 'Select a project folder containing project.godot.' }
  const executable = resolveGodotExecutable(config.godotExecutable)
  if (!executable) return { ok: false, message: godotLaunchError(config.godotExecutable) }
  await trustActive(orca, root)
  return startGodot(orca, mode, root, executable)
}

async function restartGodot(orca: OrcaWorkerApi): Promise<OperationResult> {
  const running = (['gles3', 'vulkan'] as const).find((mode) => owned.has(`godot-${mode}`))
  if (!running) return { ok: false, message: 'No Godot game is running.' }
  const label = GODOT_LABELS[running]
  const current = owned.get(`godot-${running}`)!
  const stopped = await new Promise<boolean>((resolveStopped) => {
    const timer = setTimeout(() => resolveStopped(false), 10000)
    current.child.once('close', () => {
      clearTimeout(timer)
      resolveStopped(true)
    })
    killWithFallback(current.child)
  })
  if (!stopped) return { ok: false, message: `${label} did not stop; restart cancelled.` }
  if (current.godotRoot && current.godotExecutable) {
    const executable = resolveGodotExecutable(current.godotExecutable)
    if (!executable) return { ok: false, message: godotLaunchError(current.godotExecutable) }
    return startGodot(orca, running, current.godotRoot, executable)
  }
  return runGodot(orca, running)
}

async function runTests(orca: OrcaWorkerApi, suite: string): Promise<OperationResult> {
  const config = await settings(orca)
  const root = await activeRoot(orca)
  if (!root || !existsSync(join(root, 'project.godot'))) return { ok: false, message: 'Select a project folder containing project.godot.' }
  const executable = resolveGodotExecutable(config.godotExecutable)
  if (!executable) return { ok: false, message: godotLaunchError(config.godotExecutable) }
  await trustActive(orca, root)
  const found = detectTests({ ...nodeFileReader, ...nodeDirLister }, root)
  if (!found.runner) return { ok: false, message: 'No test runner detected. Install gdUnit4 or GUT in addons/.' }
  if (!found.suites.some((s) => s.id === suite)) return { ok: false, message: 'Unknown test suite.' }
  const args = testArgs(found.runner, root, suite)
  if (!args) return { ok: false, message: 'Unknown test suite.' }
  const id = `${found.runner}-${Date.now()}`
  try {
    return {
      ok: true,
      message: `Running ${suite} (${found.runnerLabel}).`,
      process: await startOwned(orca, id, `${found.runnerLabel} · ${suite}`, executable, args, root, true)
    }
  } catch (error) {
    return { ok: false, message: `Could not start ${found.runnerLabel}: ${error instanceof Error ? error.message : String(error)}` }
  }
}

async function freshRun(orca: OrcaWorkerApi, confirmed: boolean, files: string[]): Promise<SaveResult> {
  const ops = getSaveOps(orca)
  const root = await activeRoot(orca)
  if (!root || !existsSync(join(root, 'project.godot'))) return { ok: false, message: 'Select a Godot project first.' }
  const config = await settings(orca)
  const executable = resolveGodotExecutable(config.godotExecutable)
  if (!executable) return { ok: false, message: `Fresh Run could not start: ${godotLaunchError(config.godotExecutable)} No files were changed.` }
  await trustActive(orca, root)
  const prepared = await ops.freshRunPrepare(files, confirmed)
  if (!prepared.ok) {
    if (!prepared.safetyId) return prepared
    const undone = await ops.undoFreshRun(prepared.safetyId, root)
    return { ...prepared, message: `${prepared.message} ${undone.message}`, save: undone.save ?? prepared.save }
  }
  let undone: SaveResult | null = null
  const started = await startGodot(orca, 'gles3', root, executable, false, async () => {
    if (!prepared.safetyId) return
    undone = await ops.undoFreshRun(prepared.safetyId, root)
    output(orca, 'godot-gles3', 'system', undone.message)
  })
  if (!started.ok) {
    undone ??= prepared.safetyId ? await ops.undoFreshRun(prepared.safetyId, root) : null
    return { ok: false, message: `Fresh Run launch failed: ${started.message}${undone ? ` ${undone.message}` : ''}`, save: undone?.save ?? prepared.save, safetyId: prepared.safetyId }
  }
  return { ok: true, message: `Fresh Run: ${started.message} ${prepared.message}`, save: await ops.inspect(), safetyId: prepared.safetyId }
}



async function stopOwned(orca: OrcaWorkerApi, id: string): Promise<OperationResult> {
  const item = owned.get(id)
  if (!item) return { ok: false, message: 'No owned child process with that id is running.' }
  killWithFallback(item.child)
  output(orca, id, 'system', 'Stop requested for the process started by Godot/Unity Manager.')
  return { ok: true, message: `Stop requested: ${item.process.label}` }
}

export function unityPlayOrientation(root: string): PlayOrientation {
  let orientation: string | null = null
  try { orientation = /defaultScreenOrientation:\s*(\S+)/.exec(readFileSync(playerSettingsPath(root), 'utf8'))?.[1] ?? null } catch { orientation = null }
  // Unity ScreenOrientation: 0 Portrait, 1 PortraitUpsideDown, 2/3 landscape, 4 auto.
  return orientation === '0' || orientation === '1' || /portrait/i.test(orientation ?? '') ? 'portrait' : 'landscape'
}

export function unityPlayWindowSize(root: string, override?: PlayOrientation | null): { width: number; height: number } {
  const o = override === 'portrait' || override === 'landscape' ? override : unityPlayOrientation(root)
  return o === 'portrait' ? { width: 540, height: 960 } : { width: 1280, height: 720 }
}

async function isPortOpen(port: number): Promise<boolean> {
  const { createConnection } = await import('node:net')
  return new Promise((resolveResult) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    const done = (connected: boolean) => { socket.destroy(); resolveResult(connected) }
    socket.setTimeout(800)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })
}

async function androidState(
  orca: OrcaWorkerApi,
  serial?: string
): Promise<AndroidState> {
  const config = await settings(orca)
  const adb = new AdbDeviceProvider(createCommandRunner(run), config.adbPath)
  // A restarted adb server forgets connected device-server phones.
  // An unreachable server takes over 10 s to give up, so the list does not wait for it; the panel's restore timer refreshes later.
  const dh = getDeviceHosts(orca)
  if (dh.restorePending()) await Promise.race([dh.restore().catch(() => false), new Promise((done) => setTimeout(done, 1500))])
  const listing = await adb.listDevices()
  // A paired phone can appear twice (adb's own adb-<id>-… and our IP:port connection); show it once.
  const mdnsText = listing.devices.some((d) => d.serial.startsWith('adb-'))
    ? await run(config.adbPath, ['mdns', 'services'], undefined, 8000).then((r) => `${r.stdout}\n${r.stderr}`).catch(() => '')
    : ''
  const devices = dropDuplicateDevices(listing.devices, mdnsText, serial)
  const activeDevice = resolveAndroidDevice(devices, serial) ?? resolveAndroidDevice(devices)
  const awakeValue = activeDevice ? await orca.storage.get(`${KEEP_AWAKE_KEY}:${activeDevice.serial}`) : null
  const root = await activeRoot(orca).catch(() => '')
  let hasApk = false; let hasAppId = false
  if (root) {
    const rememberedApk = await orca.storage.get(`lastApk:${root}`).catch(() => null)
    hasApk = typeof rememberedApk === 'string' && rememberedApk.trim() !== '' && existsSync(rememberedApk)
    if (isUnityRoot(root)) {
      const stored = await orca.storage.get(`lastAppId:${root}`).catch(() => null)
      const player = parsePlayerSettings((() => { try { return readFileSync(playerSettingsPath(root), 'utf8') } catch { return null } })())
      const pkg = typeof stored === 'string' && stored.trim() ? stored.trim() : player?.androidPackage ?? ''
      hasAppId = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(pkg)
    } else {
      hasAppId = PACKAGE_RE.test((await projectValues(orca).catch(() => ({ androidPackage: '' }))).androidPackage ?? '')
    }
  }
  return {
    connected: listing.ok && devices.some((device) => device.state === 'device'),
    devices,
    scrcpyAvailable: config.scrcpyPath !== '',
    keepAwake: typeof awakeValue === 'string',
    adbFound: config.adbPath !== '' && existsSync(config.adbPath),
    templatesMissing: isUnityRoot(root) ? null : (!defaultGodotDataDir(childEnv()) ? null : !templateGroupPresent(defaultGodotDataDir(childEnv()), 'android')),
    godotFound: resolveGodotExecutable(config.godotExecutable) !== '',
    hasApk,
    hasAppId
  }
}

async function withDevice(
  orca: OrcaWorkerApi,
  serial: string | undefined,
  action: (config: Settings, serial: string) => Promise<AndroidResult>
): Promise<AndroidResult> {
  const config = await settings(orca)
  const listing = await new AdbDeviceProvider(createCommandRunner(run), config.adbPath).listDevices()
  const device = resolveAndroidDevice(listing.devices, serial)
  if (!device) {
    const message = serial
      ? `Selected Android device "${serial}" is no longer connected. Refresh devices.`
      : 'No connected Android device.'
    return { ok: false, message, state: await androidState(orca, serial) }
  }
  return action(config, device.serial)
}

async function buildAndroidArtifact(
  orca: OrcaWorkerApi,
  artifact: AndroidArtifact,
  input: { versionName?: string; versionCode?: string; outputDir?: string } = {}
): Promise<AndroidResult> {
  if (godotJobs.has('android-build')) return { ok: false, message: 'An Android build is already running.', state: await androidState(orca) }
  const config = await settings(orca)
  const root = await activeRoot(orca)
  if (!root || !existsSync(join(root, 'project.godot'))) return { ok: false, message: 'Select a Godot project before building.', state: await androidState(orca) }
  const executable = resolveGodotExecutable(config.godotExecutable)
  if (!executable) return { ok: false, message: godotLaunchError(config.godotExecutable), state: await androidState(orca) }
  await trustActive(orca, root)
  const values = await projectValues(orca)
  if (!values.androidPreset) return { ok: false, message: 'No Android export preset found. Create one in Godot (Project > Export) or set it in the Project tab.', state: await androidState(orca) }
  let cfg = (() => { try { return readFileSync(join(root, 'export_presets.cfg'), 'utf8') } catch { return '' } })()
  const preset = pickAndroidPreset(parseExportPresets(cfg), values.androidPreset, artifact === 'aab')
  if (preset === null) {
    const message = artifact === 'aab'
      ? 'No Android preset exports AAB. In Godot: Project > Export, duplicate the Android preset, enable "Use Gradle Build" and set "Export Format" to "Export AAB".'
      : 'No Android preset exports APK. In Godot: Project > Export, add an Android preset with "Export Format" set to "Export APK".'
    return { ok: false, message, state: await androidState(orca) }
  }
  const versionCode = (input.versionCode ?? '').trim()
  const versionName = (input.versionName ?? '').trim()
  if (versionCode || versionName) {
    try {
      cfg = setPresetVersion(cfg, preset, versionCode, versionName)
      writeFileSync(join(root, 'export_presets.cfg'), cfg)
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error), state: await androidState(orca) }
    }
  }
  const outDir = resolveOutputDir(root, input.outputDir ?? (await orca.storage.get(`androidOutDir:${root}`) as string | null) ?? '')
  if (outDir === null) return { ok: false, message: 'Output folder must be an absolute path, or a folder inside the project (no "..").', state: await androidState(orca) }
  const info = parsePresetInfo(cfg, preset)
  const destination = join(outDir, artifactFileName(values.appName || basename(root), info?.versionName ?? '', info?.versionCode ?? '', artifact))
  try {
    mkdirSync(outDir, { recursive: true })
  } catch (error) {
    return { ok: false, message: `Cannot create output folder: ${error instanceof Error ? error.message : String(error)}`, state: await androidState(orca) }
  }
  if (input.outputDir !== undefined) {
    await orca.storage.set(`androidOutDir:${root}`, input.outputDir.trim())
  }
  const startedAt = Date.now()
  androidJob = { artifact, running: true, startedAt, finishedAt: 0, ok: false, message: `Android ${artifact.toUpperCase()} export started` }
  godotJobs.set('android-build', 'Android export')
  void (async () => {
    const liveOutput = createCommandOutputForwarder(orca, 'android-build')
    output(orca, 'android-build', 'system', `Exporting Android ${artifact.toUpperCase()} with Godot preset "${preset}"…`)
    let result: CommandResult = { code: -1, stdout: '', stderr: '' }
    let exported = false
    let message = ''
    let details = ''
    try {
      result = await godotRunner(
        executable,
        godotExportArgs(root, preset, destination, artifact),
        root,
        20 * 60 * 1000,
        liveOutput.write,
        // A leftover Gradle daemon keeps Godot's output pipe open, so headless Godot never exits.
        childEnv({ ...process.env, GRADLE_OPTS: [process.env.GRADLE_OPTS, '-Dorg.gradle.daemon=false'].filter(Boolean).join(' ') })
      )
      exported = result.code === 0 && (() => {
        try { return statSync(destination).mtimeMs >= startedAt - 2000 } catch { return false }
      })()
      message = result.stderr.trim() === CANCELLED_STDERR
        ? CANCELLED_STDERR
        : exported
        ? `Android ${artifact.toUpperCase()} exported to ${destination}`
        : result.code !== 0
          ? result.stderr.trim() || `Android ${artifact.toUpperCase()} export failed.`
          : `Godot finished without creating the Android ${artifact.toUpperCase()}.`
      if (exported) {
        // shortcut: package/version come from export_presets.cfg, not the artifact (no aapt2/bundletool here); read the artifact manifest if presets drift
        const rawSigner = signerKind(await run('jarsigner', ['-verify', '-certs', '-verbose', destination], undefined, 30000).then((r) => `${r.stdout}\n${r.stderr}`, () => ''))
        // v2-only APKs are signed but jarsigner (v1) reports them unsigned.
        const signer = artifact === 'apk' && rawSigner === 'unsigned' ? 'unknown' : rawSigner
        details = ` (${describeArtifact(statSync(destination).size, parsePresetInfo(cfg, preset), signer)}).${signingWarning(artifact, signer)}`
        if (artifact === 'apk') await orca.storage.set(`lastApk:${root}`, destination)
      }
    } catch (error) {
      exported = false
      message = `Android ${artifact.toUpperCase()} export failed: ${error instanceof Error ? error.message : String(error)}`
    } finally {
      liveOutput.flush()
      godotJobs.delete('android-build')
    }
    const finalMessage = message + details
    androidJob = { artifact, running: false, startedAt, finishedAt: Date.now(), ok: exported, message: finalMessage }
    output(orca, 'android-build', 'system', finalMessage)
  })()
  return { ok: true, message: `Android ${artifact.toUpperCase()} export started…`, state: await androidState(orca) }
}

let webJob: WebBuildJob | null = null

function isUnityRoot(root: string): boolean {
  return !!root && existsSync(join(root, 'ProjectSettings', 'ProjectVersion.txt')) && !existsSync(join(root, 'project.godot'))
}

// After a reload or project switch no Unity Play has run in this worker yet, so
// nothing watches the root. Resume background preparation only for a Unity root
// that already has a play copy (state.json): edits made meanwhile then rebuild.
// Never throws: a missing copy or a stopped watcher must not disturb activate.
function resumeUnityAutoPrepare(root: string): void {
  try {
    const t = root?.trim()
    if (!t || !activeUnityAutoPrepare || !isUnityRoot(t)) return
    if (!existsSync(join(playCopyDir(t), 'state.json'))) return
    activeUnityAutoPrepare.resume(t)
  } catch { /* resume is best-effort background work */ }
}

async function unityWebOutputDir(orca: OrcaWorkerApi, root: string): Promise<string> {
  const stored = await orca.storage.get(`unityOutDir:web:${root}`)
  return resolveOutputDir(root, (typeof stored === 'string' && stored.trim() ? stored.trim() : 'Builds/Web')) ?? join(root, 'Builds', 'Web')
}

async function webState(orca: OrcaWorkerApi): Promise<WebState> {
  const unityRootPath = await activeRoot(orca)
  if (isUnityRoot(unityRootPath)) {
    const outputDir = await unityWebOutputDir(orca, unityRootPath)
    const files = webBuildFiles(outputDir)
    return {
      projectRoot: unityRootPath,
      outputDir,
      preset: '',
      presetFound: null,
      presetNames: [],
      script: false,
      runner: 'unity-web',
      customCommand: '',
      job: webJob,
      templatesMissing: null,
      built: files.some((file) => file.name === 'index.html'),
      files,
      serving: Boolean(webServerUrl()),
      url: webServerUrl()
    }
  }
  const cfg = await projectConfigInfo(orca)
  const root = cfg.projectRoot
  const hasProject = cfg.hasProject
  const preset = cfg.values.webPreset
  const custom = cfg.values.customWebBuildCmd.trim()
  const outputDir = hasProject ? join(root, cfg.values.webOutputDir) : ''
  const names = hasProject ? readExportPresetNames(root) : null
  const files = hasProject ? webBuildFiles(outputDir) : []
  return {
    projectRoot: hasProject ? root : '',
    outputDir,
    preset,
    presetFound: hasProject ? Boolean(names?.includes(preset)) : null,
    presetNames: names ?? [],
    script: custom !== '',
    runner: custom ? 'custom-web' : 'godot-web',
    customCommand: custom,
    job: webJob,
    templatesMissing: webTemplatesMissing(),
    built: files.some((file) => file.name === 'index.html'),
    files,
    serving: Boolean(webServerUrl()),
    url: webServerUrl()
  }
}

// A command from the project's own .godot-builder.json is untrusted (git/server mirrors): ask once per command.
let pendingWebCmd = ''

async function buildWeb(orca: OrcaWorkerApi): Promise<WebResult> {
  if (isUnityRoot(await activeRoot(orca))) {
    return { ok: false, message: 'This is a Unity project. Use Build Web on this tab, which builds with the Unity CLI (format web).', state: await webState(orca) }
  }
  const cfg = await projectConfigInfo(orca)
  const values = cfg.values
  const cmd = values.customWebBuildCmd.trim()
  if (cmd !== '' && cfg.sources.customWebBuildCmd === 'override') {
    const key = `webCmdApproved:${cfg.projectRoot}`
    if (await orca.storage.get(key) !== cmd) {
      const marker = `${cfg.projectRoot}\n${cmd}`
      if (pendingWebCmd !== marker) {
        pendingWebCmd = marker
        return { ok: false, message: `This project's .godot-builder.json wants to run a shell command: ${cmd}\nOnly continue if you trust the project. Press Build Web again to approve it.`, state: await webState(orca) }
      }
      await orca.storage.set(key, cmd)
      pendingWebCmd = ''
    }
  }
  const config = await settings(orca)
  const root = await activeRoot(orca)
  if (!root || !existsSync(join(root, 'project.godot'))) {
    return { ok: false, message: 'Select a Godot project before building.', state: await webState(orca) }
  }
  const executable = resolveGodotExecutable(config.godotExecutable)
  if (!executable) {
    return { ok: false, message: godotLaunchError(config.godotExecutable), state: await webState(orca) }
  }
  await trustActive(orca, root)
  const preset = values.webPreset
  if (values.customWebBuildCmd.trim() === '') {
    if (!preset) {
      return { ok: false, message: 'No Web export preset found. Create one in Godot (Project > Export > Add > Web) or set it in the Project tab.', state: await webState(orca) }
    }
    const names = readExportPresetNames(root)
    if (!names?.includes(preset)) {
      const hint = webPresetHint(preset, names)
      return { ok: false, message: hint.what, hint, state: await webState(orca) }
    }
  }
  if (godotJobs.has('web-build')) return { ok: false, message: 'A Web build is already running.', state: await webState(orca) }
  const plan = planWebExport({
    platform: process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux',
    projectRoot: root, godot: executable, preset: values.webPreset, outputDir: values.webOutputDir,
    customCommand: values.customWebBuildCmd, gitBash: gitBashPath(), comSpec: process.env.ComSpec
  })
  if (plan.error) return { ok: false, message: plan.error, state: await webState(orca) }
  mkdirSync(plan.outputDir, { recursive: true })
  const script = values.customWebBuildCmd.trim() !== ''
  const startedAt = Date.now()
  godotJobs.set('web-build', 'Web build')
  webJob = { running: true, startedAt, finishedAt: 0, ok: false, message: 'Web build started', hint: null, script }
  void runWebBuild(orca, { plan, script, startedAt })
  const message = script
    ? 'Web build started with your Custom Web build command.'
    : `Web build started with Godot preset "${preset}" (import, then export).`
  return { ok: true, message, state: await webState(orca) }
}

async function runWebBuild(orca: OrcaWorkerApi, job: { plan: ExportPlan; script: boolean; startedAt: number }): Promise<void> {
  const { plan, script, startedAt } = job
  const liveOutput = createCommandOutputForwarder(orca, 'web-build')
  let result: CommandResult = { code: 0, stdout: '', stderr: '' }
  try {
    for (const step of plan.steps) {
      if (isWorkCancelled()) {
        result = { code: -1, stdout: '', stderr: CANCELLED_STDERR }
        break
      }
      output(orca, 'web-build', 'system', `${step.label}…`)
      result = await godotRunner(step.command, step.args, step.cwd, script ? WEB_SCRIPT_TIMEOUT_MS : WEB_BUILD_TIMEOUT_MS, liveOutput.write, childEnv({ ...process.env, ...step.env }))
      if (result.code !== 0) break
    }
  } catch (error) {
    const message = `Web build crashed: ${error instanceof Error ? error.message : String(error)}`
    webJob = { running: false, startedAt, finishedAt: Date.now(), ok: false, message, hint: null, script }
    output(orca, 'web-build', 'system', message)
    return
  } finally {
    godotJobs.delete('web-build')
  }
  liveOutput.flush()
  const missing = WEB_FILES.filter((name) => {
    try {
      return statSync(join(plan.outputDir, name)).mtimeMs < startedAt - 2000
    } catch {
      return true
    }
  })
  const timedOut = result.code === -1 && result.stderr.trimEnd().endsWith('Command timed out.')
  const cancelled = result.stderr.trim() === CANCELLED_STDERR
  const exported = result.code === 0 && missing.length === 0 && !cancelled
  const errors = liveOutput.errors
  const errorLines = errors
  let message: string
  if (cancelled) {
    message = CANCELLED_STDERR
  } else if (exported) {
    message = `Web build exported to ${plan.outputDir} (exit 0; ${WEB_FILES.join(', ')} present).`
  } else {
    message = `Web export failed (${timedOut ? 'timed out' : `exit ${result.code}`}).` +
      (missing.length ? ` Missing after build: ${missing.join(', ')}.` : '') +
      (errorLines.length ? ` Godot errors: ${errorLines.slice(0, 3).join(' | ')}` : '')
    if (script) message += ' Check the console output above and your Custom Web build command.'
    message = message.slice(0, 2000)
  }
  let hint: WebResult['hint']
  if (!exported && !cancelled) {
    hint = explainFailure(`${result.stderr}\n${result.stdout}\n`.slice(-20000)) ??
      (webTemplatesMissing() === true
        ? { ...WEB_TEMPLATES_HINT, raw: message }
        : errorLines.length
          ? { title: 'Godot reported errors during the Web export', what: message, todo: 'Fix the first ERROR lines (for example a missing res:// resource used by an export plugin), then press Build Web again.', raw: errorLines.join('\n') }
          : undefined)
  }
  webJob = { running: false, startedAt, finishedAt: Date.now(), ok: exported, message, hint: hint ?? null, script }
  output(orca, 'web-build', 'system', message)
}

async function serveWebBuild(orca: OrcaWorkerApi, action: 'start' | 'stop'): Promise<WebResult> {
  if (action === 'stop') {
    const stopped = await stopWeb()
    return { ok: true, message: stopped ? 'Local web server stopped.' : 'Local web server was not running.', state: await webState(orca) }
  }
  const state = await webState(orca)
  if (!state.projectRoot) return { ok: false, message: 'Select a project first.', state }
  if (!state.built) return { ok: false, message: `Build Web first: no index.html in ${state.outputDir} yet.`, state }
  try {
    const isolate = isUnityRoot(state.projectRoot)
      ? (parsePlayerSettings((() => { try { return readFileSync(playerSettingsPath(state.projectRoot), 'utf8') } catch { return null } })())?.webThreads ?? false)
      : true
    const { url } = await serveWeb(state.outputDir, 8060, isolate)
    output(orca, 'web-server', 'system', `Serving ${state.outputDir} at ${url}`)
    return { ok: true, message: `Serving ${url}`, state: await webState(orca) }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error), state }
  }
}

async function installApk(orca: OrcaWorkerApi, serial?: string): Promise<AndroidResult> {
  const config = await settings(orca)
  const root = await activeRoot(orca)
  if (!root) return { ok: false, message: 'Select a project first.', state: await androidState(orca, serial) }
  return withDevice(orca, serial, async (_cfg, selectedSerial) => {
    const remembered = await orca.storage.get(`lastApk:${root}`)
    const apk = typeof remembered === 'string' && existsSync(remembered) ? remembered : androidArtifactPath(root, 'apk')
    if (!existsSync(apk)) return { ok: false, message: 'Build the APK before installing.', state: await androidState(orca, selectedSerial) }
    const liveOutput = createCommandOutputForwarder(orca, 'android-install')
    output(orca, 'android-install', 'system', `Installing APK on ${selectedSerial}…`)
    const result = await run(config.adbPath, apkInstallArgs(selectedSerial, apk), undefined, 120000, liveOutput.write)
    liveOutput.flush()
    const message = (result.stdout + result.stderr).trim() || (result.code === 0 ? `APK installed on ${selectedSerial}.` : 'APK install failed.')
    output(orca, 'android-install', 'system', message)
    return { ok: result.code === 0, message, state: await androidState(orca, selectedSerial) }
  })
}

async function androidPackage(orca: OrcaWorkerApi, action: 'launch' | 'stop' | 'uninstall', serial?: string): Promise<AndroidResult> {
  const config = await settings(orca)
  const root = await activeRoot(orca)
  let pkg = ''
  if (isUnityRoot(root)) {
    const stored = await orca.storage.get(`lastAppId:${root}`)
    const player = parsePlayerSettings((() => { try { return readFileSync(playerSettingsPath(root), 'utf8') } catch { return null } })())
    pkg = (typeof stored === 'string' && stored.trim() ? stored.trim() : player?.androidPackage ?? '')
  } else {
    pkg = (await projectValues(orca)).androidPackage
  }
  if (!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(pkg)) {
    return { ok: false, message: isUnityRoot(root) ? 'No Unity Android package found yet. Build the Unity app first (its application id is remembered), or check Player Settings.' : 'No Android package found. Add package/unique_name to your Android export preset or set it in the Project tab.', state: await androidState(orca, serial) }
  }
  return withDevice(orca, serial, async (_cfg, selectedSerial) => {
    const args = action === 'launch'
      ? ['-s', selectedSerial, 'shell', 'monkey', '-p', pkg, '1']
      : action === 'stop'
        ? ['-s', selectedSerial, 'shell', 'am', 'force-stop', pkg]
        : ['-s', selectedSerial, 'uninstall', pkg]
    const result = await run(config.adbPath, args, undefined, 20000)
    const combined = (result.stdout + result.stderr).trim()
    let ok = false
    let fallback = ''
    if (action === 'launch') {
      ok = result.code === 0 && !/monkey aborted|No activities found/i.test(combined)
      fallback = ok ? 'Package launched.' : 'Package launch failed.'
    } else if (action === 'stop') {
      ok = result.code === 0 && !/\b(error|exception|failure)\b/i.test(combined)
      fallback = ok ? 'Package force-stopped.' : 'Package stop failed.'
    } else {
      ok = result.code === 0 && !/Failure\s*\[/i.test(combined)
      fallback = ok ? 'Package uninstalled.' : 'Package uninstall failed.'
    }
    return { ok, message: combined || fallback, state: await androidState(orca, selectedSerial) }
  })
}

async function startAndroidProcess(orca: OrcaWorkerApi, label: string, serial?: string): Promise<AndroidResult> {
  return withDevice(orca, serial, async (config, selectedSerial) => {
    try {
      const id = `android-scrcpy-${selectedSerial}`
      await startOwned(orca, id, label, config.scrcpyPath || 'scrcpy', ['-s', selectedSerial], undefined, false, true)
      return { ok: true, message: `${label} started.`, state: await androidState(orca, selectedSerial) }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error), state: await androidState(orca, selectedSerial) }
    }
  })
}

async function screencap(orca: OrcaWorkerApi, serial?: string): Promise<AndroidResult> {
  return withDevice(orca, serial, async (config, selectedSerial) => {
    const state = await androidState(orca, selectedSerial)
    const child = spawn(config.adbPath, ['-s', selectedSerial, 'exec-out', 'screencap', '-p'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const capture = await collectScreenshot(child)
    if (capture.tooLarge) return { ok: false, message: `Screenshot exceeds the ${MAX_SCREENSHOT_BYTES}-byte limit.`, state }
    if (capture.timedOut) return { ok: false, message: capture.stderr, state }
    if (capture.code !== 0 || !capture.image) return { ok: false, message: capture.stderr || 'Screenshot failed.', state }
    // Saved here: the panel's save dialog needs a fresh click, which is gone once adb has answered.
    const folder = join(homedir(), 'Downloads')
    const file = join(folder, `android-${new Date().toISOString().replace(/[:.]/g, '-')}.png`)
    mkdirSync(folder, { recursive: true })
    writeFileSync(file, Buffer.from(capture.image, 'base64'))
    return { ok: true, message: `Screenshot saved to ${file}`, state }
  })
}

async function keepAwake(orca: OrcaWorkerApi, enabled: boolean, serial?: string): Promise<AndroidResult> {
  return withDevice(orca, serial, async (config, selectedSerial) => {
    const key = `${KEEP_AWAKE_KEY}:${selectedSerial}`
    const stored = await orca.storage.get(key)
    if (enabled) {
      if (typeof stored === 'string') return { ok: true, message: 'Keep-Awake is already enabled.', state: await androidState(orca, selectedSerial) }
      const current = await run(config.adbPath, ['-s', selectedSerial, 'shell', 'settings', 'get', 'system', 'screen_off_timeout'])
      const currentValue = current.stdout.trim()
      if (current.code !== 0 || !/^\d+$/.test(currentValue)) {
        return { ok: false, message: current.stderr.trim() || 'Could not read the original screen timeout.', state: await androidState(orca, selectedSerial) }
      }
      const changed = await run(config.adbPath, ['-s', selectedSerial, 'shell', 'settings', 'put', 'system', 'screen_off_timeout', '2147483647'])
      if (changed.code === 0) await orca.storage.set(key, currentValue)
      return { ok: changed.code === 0, message: changed.code === 0 ? 'Keep-Awake enabled; original timeout saved for restore.' : changed.stderr.trim() || 'Could not enable Keep-Awake.', state: await androidState(orca, selectedSerial) }
    }
    if (typeof stored !== 'string') return { ok: false, message: 'No original screen timeout is saved for this device.', state: await androidState(orca, selectedSerial) }
    if (!/^\d+$/.test(stored)) return { ok: false, message: 'Saved screen timeout is invalid; clear and re-enable Keep-Awake.', state: await androidState(orca, selectedSerial) }
    const changed = await run(config.adbPath, ['-s', selectedSerial, 'shell', 'settings', 'put', 'system', 'screen_off_timeout', stored])
    if (changed.code === 0) await orca.storage.delete(key)
    return { ok: changed.code === 0, message: changed.code === 0 ? `Original screen timeout restored (${stored} ms).` : changed.stderr.trim() || 'Could not restore the screen timeout.', state: await androidState(orca, selectedSerial) }
  })
}

async function logcat(orca: OrcaWorkerApi, enabled: boolean, serial?: string): Promise<AndroidResult> {
  const root = await activeRoot(orca).catch(() => '')
  const cfg = logcatForEngine(isUnityRoot(root) ? 'unity' : 'godot')
  if (!enabled) {
    const processId = serial ? `${cfg.idPrefix}${serial}` : undefined
    const item = processId
      ? (owned.has(processId) ? [processId, owned.get(processId)!] as const : undefined)
      : [...owned.entries()].find(([id]) => id.startsWith(cfg.idPrefix) || id.startsWith('android-godot-gles3-logcat') || id.startsWith('android-unity-logcat'))
    return item
      ? stopOwned(orca, item[0]).then(async (result) => ({ ...result, state: await androidState(orca, serial) }))
      : { ok: true, message: 'Logcat is not running.', state: await androidState(orca, serial) }
  }
  return withDevice(orca, serial, async (config, selectedSerial) => {
    try {
      await startOwned(orca, `${cfg.idPrefix}${selectedSerial}`, cfg.label, config.adbPath, ['-s', selectedSerial, 'logcat', '-v', 'time', '-s', ...cfg.tags])
      return { ok: true, message: `${cfg.label} started.`, state: await androidState(orca, selectedSerial) }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error), state: await androidState(orca, selectedSerial) }
    }
  })
}
export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  // Orca validates panel answers as strict JSON; undefined fields would make it reject the whole answer.
  const handle = ((name: string, fn: (input: never, context: never) => unknown) =>
    orca.panels.handle(name, async (input, context) => jsonSafe(await runWithWorkScope(name, () => fn(input as never, context as never))))) as OrcaWorkerApi['panels']['handle']
  handle('work.cancellable', async () => ({ names: [...CANCELLABLE_WORK] }))
  handle('work.cancel', async (input: { name?: string }) => {
    const name = input?.name ?? ''
    const cancelled = cancelWork(name)
    return cancelled
      ? { ok: true, message: `Cancelled ${name}.`, name, cancelled }
      : { ok: false, message: CANCELLABLE_WORK.includes(name as (typeof CANCELLABLE_WORK)[number]) ? `No running ${name} work to cancel.` : `${name || 'That work'} cannot be cancelled.`, name, cancelled }
  })
  // A server mirror has no .git: ask the server for its branch.
  handle('game.projects', async () => {
    const resolution = await resolveProjects(orca)
    const git = resolution.activePath ? await gitRepo.info(resolution.activePath) : null
    return git ? { ...resolution, ...git } : resolution
  })
  handle('game.switchBranch', async ({ branch }) => {
    const blocker = godotBlocker()
    if (blocker) return { ok: false, message: `Stop ${blocker} before switching branches.` }
    const { activePath } = await resolveProjects(orca)
    return activePath ? gitRepo.switchTo(activePath, branch) : { ok: false, message: 'No project folder selected.' }
  })
  handle('game.selectProject', async ({ path, engine }) => {
    if (!path.trim()) {
      await orca.storage.delete(SELECTED_PROJECT)
      return { ok: true, message: 'Project folder cleared.' }
    }
    const selected = resolve(path)
    if (!existsSync(selected)) return { ok: false, message: 'Project folder does not exist.' }
    const detected = detectEngines(selected)
    if (detected.length === 0) {
      const suggestions = suggestRoots(selected)
      return { ok: false, message: suggestions.length ? 'No project in this folder; suggested subfolders.' : 'No project.godot or Unity project in this folder.', suggestions }
    }
    if (engine !== undefined && engine !== 'godot' && engine !== 'unity') return { ok: false, message: 'Engine must be godot or unity.' }
    let chosen = engine
    if (!chosen) {
      const stored = parseProjectEngines(await orca.storage.get(PROJECT_ENGINES_KEY))
      const storedFor = stored[selected] ?? Object.entries(stored).find(([k]) => resolve(k) === selected)?.[1]
      if (storedFor && detected.includes(storedFor)) chosen = storedFor
    }
    if (!chosen && detected.length > 1) {
      return { ok: false, message: 'This folder contains both a Godot and a Unity project; choose an engine.', needsEngine: detected }
    }
    if (chosen && !detected.includes(chosen)) return { ok: false, message: `This folder has no ${chosen} project.` }
    await rememberProject(orca.storage, selected, chosen ?? detected[0])
    if ((chosen ?? detected[0]) === 'unity') resumeUnityAutoPrepare(selected)
    return { ok: true, message: selected }
  })
  handle('project.rename', async ({ path, name }) => {
    if (!path.trim()) return { ok: false, message: 'Project path is required.' }
    await createProjectRegistry(orca.storage).rename(path, name)
    return { ok: true, message: name.trim().slice(0, 60) }
  })
  handle('project.forget', async ({ path }) => {
    if (!path.trim()) return { ok: false, message: 'Project path is required.' }
    await createProjectRegistry(orca.storage).forget(path)
    return { ok: true, message: 'Project forgotten.' }
  })
  // The dialog stays open while the user browses, hence the long timeout.
  handle('game.pickFolder', async () => pickFolder((cmd, args) => run(cmd, args, undefined, 115000)))
  handle('game.pickFile', async (input?: { kind?: string }) => {
    const kind = input?.kind === 'godot' || input?.kind === 'adb' || input?.kind === 'scrcpy' ? input.kind : 'unitypackage'
    return pickFile((cmd, args) => run(cmd, args, undefined, 115000), kind)
  })
  handle('game.inspect', async () => inspect(orca))
  handle('game.run', async ({ mode }) => runGodot(orca, mode))
  handle('godot.autoImport', async (input?: { enabled?: boolean }) => ({ enabled: await getAutoImport(orca).setEnabled(input?.enabled) }))
  handle('project.trust', async (input?: { trusted?: boolean }) => trustState(orca, input?.trusted))
  await getProjectTrust(orca).seedKnownRoots(await knownRoots(orca)).catch(() => {})
  getAutoImport(orca).start()
  handle('game.restartGodot', async () => restartGodot(orca))
  handle('game.freshRun', async ({ confirmed, files }) => freshRun(orca, confirmed, files))
  handle('game.test', async ({ suite }) => runTests(orca, suite))
  handle('save.inspect', async () => getSaveOps(orca).inspect())
  handle('save.snapshot', async ({ name }) => getSaveOps(orca).snapshot(name))
  handle('save.restore', async ({ id, mode, confirmed }) => getSaveOps(orca).restore(id, mode, confirmed))
  handle('save.delete', async ({ id }) => getSaveOps(orca).remove(id))
  handle('game.stop', async ({ id }) => stopOwned(orca, id))
  handle('game.processes', async () => ({ processes: [...owned.values()].map((item) => item.process) }))
  handle('game.copyOutput', async ({ text }) => {
    if (!text.trim()) return { ok: false, message: 'No visible console output to copy.' }
    const [command, args]: [string, string[]] = process.platform === 'win32'
      ? [PS, ['-NoProfile', '-Command', '[Console]::InputEncoding = [System.Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())']]
      : process.platform === 'darwin' ? ['pbcopy', []]
      : process.env.WAYLAND_DISPLAY ? ['wl-copy', []] : ['xclip', ['-selection', 'clipboard']]
    const result = await new Promise<boolean>((resolveResult) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const settle = (value: boolean) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        resolveResult(value)
      }
      const child = spawn(command, args, { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] })
      child.stdin.on('error', () => {})
      child.on('error', () => settle(false))
      child.on('close', (code) => settle(code === 0))
      timer = setTimeout(() => {
        try { child.kill() } catch {}
        settle(false)
      }, 5000)
      child.stdin.write(text)
      child.stdin.end()
    })
    return { ok: result, message: result ? 'Console output copied.' : 'Clipboard is unavailable.' }
  })
  handle('android.inspect', async (data?: { serial?: string }) =>
    androidState(orca, data?.serial)
  )
  handle('tools.detect', async ({ rescan }) => toolsInfo(orca, rescan === true))
  const godotVersions = () => createGodotVersions({
    storage: {
      get: (key) => orca.storage.get(key),
      set: async (key, value) => { await orca.storage.set(key, value as Parameters<typeof orca.storage.set>[1]) }
    },
    detected: async () => {
      const selected = await perProjectGodot(orca)
      // Versions are usually kept side by side, so look next to the ones already in use.
      const inUse = [selected, (await settings(orca, true)).godotExecutable].filter(Boolean)
      const addedNow = normalizeAddedGodots(await orca.storage.get(ADDED_GODOTS_KEY).catch(() => null))
      return listGodots(createDetectorDeps(run), [...inUse.map((path) => dirname(path)), ...addedNow.map((path) => dirname(path))])
    },
    defaultPath: async () => (await rawSettings(orca)).godotExecutable,
    setDefault: async (path) => { await orca.settings.set('godotExecutable', path); toolDetection = null },
    exists: existsSync,
    isDirectory: (path) => { try { return statSync(path).isDirectory() } catch { return false } },
    scanFolder: async (folder) => {
      const prefix = folder.replace(/[\\/]+$/, '').toLowerCase()
      const found = await listGodots(createDetectorDeps(run), [folder])
      return found.map((g) => g.path).filter((path) => {
        const lower = path.toLowerCase()
        return lower.startsWith(`${prefix}\\`) || lower.startsWith(`${prefix}/`)
      })
    }
  })
  handle('tools.godots', async () => {
    const selected = await perProjectGodot(orca)
    return { items: await godotVersions().list(), selected }
  })
  handle('godots.add', async (input: { path?: string }) => godotVersions().add(input?.path ?? ''))
  handle('godots.remove', async (input: { path?: string }) => godotVersions().remove(input?.path ?? ''))
  handle('godots.setDefault', async (input: { path?: string }) => godotVersions().setDefault(input?.path ?? ''))
  handle('project.setGodot', async ({ path }) => {
    const root = await activeRoot(orca)
    if (!root) return { ok: false, message: 'No project folder selected.', selected: '' }
    const key = `godotExecutable:${root}`
    const trimmed = path.trim()
    if (trimmed === '') {
      await orca.storage.delete(key)
      return { ok: true, message: 'Project Godot reset to the global path.', selected: (await settings(orca)).godotExecutable }
    }
    if (!existsSync(trimmed) || !statSync(trimmed).isFile()) {
      return { ok: false, message: `Godot executable does not exist: ${trimmed}`, selected: (await settings(orca)).godotExecutable }
    }
    await orca.storage.set(key, trimmed)
    return { ok: true, message: trimmed, selected: trimmed }
  })
  const prereqs = createPrereqs({
    env: childEnv(),
    godotDataDir: defaultGodotDataDir(childEnv()),
    detect: async () => {
      const t = await toolsInfo(orca, true)
      const out: Partial<Record<'godot' | 'adb' | 'scrcpy' | 'jdk' | 'androidSdk' | 'unityCli', { path: string }>> = {}
      for (const n of ['godot', 'adb', 'scrcpy'] as const) if (t[n].exists) out[n] = { path: t[n].path }
      // Same lookup as the Unity CLI itself (PATH, UNITY_CLI_PATH, %LOCALAPPDATA%\Unity\bin):
      // Orca may run without it on PATH.
      const cliPath = createUnityCli({ run: nodeUnityCliRun, env: nodePathEnv(), exists: existsSync }).locate()
      if (cliPath) out.unityCli = { path: cliPath }
      return out
    }
  })
  handle('prereq.status', async () => prereqs.status())
  const skillInstaller = createSkillInstaller()
  try { skillInstaller.sync() } catch { /* never block startup */ }
  handle('skill.status', async () => skillInstaller.status())
  handle('skill.install', async (input?: { id?: string }) => skillInstaller.install(input?.id))
  handle('skill.installServer', async (input: { target?: string }) => installServerSkill({ target: input?.target ?? '', exec: defaultExec, env: childEnv() }))
  handle('skill.serverStatus', async (input: { target?: string }) => serverSkillStatus({ target: input?.target ?? '', exec: defaultExec, env: childEnv() }))
  handle('prereq.install', async (input: { id: string }) => {
    const r = await prereqs.install(input?.id ?? '')
    toolDetection = null
    return r
  })
  handle('project.config', async () => projectConfigInfo(orca))
  handle('project.saveOverride', async ({ values }) => {
    const root = await activeRoot(orca)
    if (!root) return { ok: false, message: 'Select a project folder first.' }
    const oneWay = await isOneWayMirrorRoot(root)
    if (oneWay === 'unknown') return { ok: false, message: 'Could not read the sync state; nothing was saved. Try again.', config: await projectConfigInfo(orca) }
    const saved = oneWay
      ? await saveProjectOverrideToStorage(root, values, overrideStorage(orca))
      : saveProjectOverride(root, values)
    return { ...saved, config: await projectConfigInfo(orca) }
  })
  handle('android.build', async (input?: { versionName?: string; versionCode?: string; outputDir?: string }) => buildAndroidArtifact(orca, 'apk', input))
  handle('android.buildAab', async (input?: { versionName?: string; versionCode?: string; outputDir?: string }) => buildAndroidArtifact(orca, 'aab', input))
  handle('android.job', async () => {
    let version: AndroidVersion | null = null
    let outputDir = ''
    try {
      const root = await activeRoot(orca)
      if (root) {
        const stored = await orca.storage.get(`androidOutDir:${root}`)
        outputDir = typeof stored === 'string' ? stored : ''
        const values = await projectValues(orca)
        const cfg = readFileSync(join(root, 'export_presets.cfg'), 'utf8')
        const parsed = parseExportPresets(cfg)
        const preset = pickAndroidPreset(parsed, values.androidPreset, true) ?? pickAndroidPreset(parsed, values.androidPreset, false)
        const found = preset ? parsed.find((item) => item.name === preset) : undefined
        if (found) version = { name: found.versionName, code: found.versionCode }
      }
    } catch {}
    return { job: androidJob, version, outputDir }
  })
  handle('android.install', async ({ serial }) => installApk(orca, serial))
  handle('android.package', async ({ action, serial }) => androidPackage(orca, action, serial))
  handle('android.scrcpy', async ({ serial }) => startAndroidProcess(orca, 'scrcpy', serial))
  const wireless = createDeviceWireless({
    async adb(args) {
      const config = await settings(orca)
      return run(config.adbPath, args, undefined, 8000)
    },
    delay(ms) {
      return new Promise<void>((resolveDelay) => setTimeout(resolveDelay, ms))
    }
  })
  const savedPhones = createSavedPhones({
    get: (key) => orca.storage.get(key),
    set: (key, value) => orca.storage.set(key, value as Parameters<typeof orca.storage.set>[1]),
    adb: async (args) => {
      const config = await settings(orca)
      return run(config.adbPath, args, undefined, 8000)
    },
    connect: (address) => wireless.connect(address),
    pair: (address, code) => wireless.pair(address, code),
    delay: (ms) => new Promise<void>((resolveDelay) => setTimeout(resolveDelay, ms)),
  })
  handle('android.connect', async (input: { address: string }) => savedPhones.saveOnSuccess(await wireless.connect(input?.address ?? '')))
  handle('android.pair', async (input: { address: string; code: string }) => savedPhones.pairAndConnect(input?.address ?? '', input?.code ?? ''))
  handle('android.goWireless', async (input: { serial: string }) => savedPhones.saveOnSuccess(await wireless.goWireless(input?.serial ?? '')))
  handle('phones.list', async () => savedPhones.list())
  handle('phones.pair', async (input: { id: string; code: string }) => savedPhones.pair(input?.id ?? '', input?.code ?? ''))
  handle('phones.connect', async (input: { address?: string; id?: string }) => input?.id ? savedPhones.connectById(input.id) : savedPhones.connect(input?.address ?? ''))
  handle('phones.forget', async (input: { address: string }) => savedPhones.forget(input?.address ?? ''))
  handle('android.screencap', async ({ serial }) => screencap(orca, serial))
  handle('android.keepAwake', async ({ enabled, serial }) => keepAwake(orca, enabled, serial))
  handle('android.logcat', async ({ enabled, serial }) => logcat(orca, enabled, serial))
  const upload = createDeviceUpload({
    // execFile rather than run(): a cancelled upload has to kill its adb.
    adb: async (args, signal) => {
      const { adbPath } = await settings(orca)
      return new Promise((done) => {
        execFile(adbPath, args, { signal, windowsHide: true, timeout: 15 * 60_000, env: childEnv() }, (error, stdout, stderr) => {
          done({ code: error ? 1 : 0, stdout: String(stdout), stderr: String(stderr) || error?.message || '' })
        })
      })
    },
    // A dropped file has no path in the sandbox; finding it on disk skips the slow panel transfer.
    findLocal: async (name, size, modified) => findLocalFiles([await activeRoot(orca), join(homedir(), 'Downloads'), homedir()], name, size, modified),
    tmpRoot: join(tmpdir(), 'godot-builder-upload')
  })
  handle('android.upload', async (input: Parameters<typeof upload.chunk>[0]) => upload.chunk(input))
  handle('android.uploadStatus', async (input: { id: string }) => upload.status(input))
  handle('android.uploadCancel', async (input: { id: string }) => upload.cancel(input))
  handle('server.connect', async (input: { host: string; port?: string; key?: string; jump?: string }) => serverSsh.connect(input))
  handle('server.browse', async (input: { target: string; os: 'posix' | 'windows'; path?: string }) => serverSsh.browse(input))
  const projectServers = async () => (await mirrors.list().catch(() => ({ mirrors: [] }))).mirrors.map((m) => m.target).filter(Boolean)
  handle('hosts.list', async () => getDeviceHosts(orca).list(await projectServers()))
  handle('hosts.add', async (input?: { target?: string }) => getDeviceHosts(orca).add(input?.target ?? ''))
  handle('hosts.remove', async (input?: { target?: string }) => (await projectServers()).includes(input?.target ?? '')
    ? { ok: false, message: 'A synced project still uses this server. Remove that project first.' }
    : getDeviceHosts(orca).remove(input?.target ?? ''))
  handle('hosts.scan', async (input?: { target?: string }) => getDeviceHosts(orca).scan(input?.target ?? '', await projectServers()))
  handle('hosts.connect', async (input?: { target?: string; serial?: string }) => getDeviceHosts(orca).connect(input?.target ?? '', input?.serial ?? '', await projectServers()))
  handle('hosts.disconnect', async (input?: { target?: string; serial?: string }) => getDeviceHosts(orca).disconnect(input?.target ?? '', input?.serial ?? ''))
  handle('hosts.restore', async () => ({ restored: await getDeviceHosts(orca).restore() }))
  const mirrors = createMirrors({ env: childEnv() })
  if (dropDeadTimer) clearInterval(dropDeadTimer)
  dropDeadTimer = setInterval(() => {
    void getDeviceHosts(orca).dropDead().catch(() => {})
    void mirrors.pauseDamaged().catch(() => {})
  }, 60000)
  dropDeadTimer.unref?.()
  // run() registers children in the work scope, so work.cancel can kill server.connect ssh children.
  const serverSsh = createServerSsh({ env: childEnv(), exec: (file, args, env, timeoutMs) => run(file, args, undefined, timeoutMs, undefined, env) })
  const gitRepo = createGitRepo({ list: () => mirrors.list(), exec: defaultExec, env: childEnv() })
  handle('mirror.draft', async (input?: { draft?: { [key: string]: string | boolean } }) => {
    if (input?.draft) await orca.storage.set('mirrorDraft', input.draft)
    return { draft: (await orca.storage.get('mirrorDraft')) ?? null }
  })
  handle('mirror.list', async () => mirrors.list())
  handle('mirror.add', async (input: Parameters<typeof mirrors.add>[0]) => mirrors.add(input))
  handle('mirror.exclude', async (input: { name: string; exclude: string }) => mirrors.exclude(input))
  handle('mirror.sync', async (input: { name: string }) => mirrors.sync(input.name))
  handle('mirror.retarget', async (input: { name: string; remotePath: string }) => mirrors.retarget(input))
  handle('mirror.pause', async (input: { name: string }) => mirrors.pause(input.name))
  handle('mirror.resume', async (input: { name: string }) => mirrors.resume(input.name))
  handle('mirror.reset', async (input: { name: string }) => mirrors.reset(input.name))
  handle('mirror.remove', async (input: { name: string }) => mirrors.remove(input.name))
  const projectTrash = createProjectTrash({
    godotBlocker,
    unityLockHeld: nodeUnityLockHeld,
    mirrors,
    registry: createProjectRegistry(orca.storage),
    env: childEnv(),
    exec: (file, args, env, timeoutMs) => run(file, args, undefined, timeoutMs, undefined, env),
  })
  handle('project.trash', async (input: { path: string; confirm: string }) => projectTrash.trash(input))
  handle('web.inspect', async () => webState(orca))
  handle('web.build', async () => buildWeb(orca))
  handle('web.serve', async ({ action }) => serveWebBuild(orca, action === 'stop' ? 'stop' : 'start'))
  const unityCli = createUnityCli({ run: nodeUnityCliRun, env: nodePathEnv(), exists: existsSync })
  const unityProjects = createUnityProjects(unityCli, { lockHeld: nodeUnityLockHeld, readText: (p) => { try { return readFileSync(p, 'utf8') } catch { return null } } })
  const oneWayMirrorState = async (root: string): Promise<boolean | 'unknown'> => {
    try {
      const listed = await mirrors.list()
      // Installed but with a message: the session list could not be read reliably.
      if (listed.installed && listed.message?.trim()) return 'unknown'
      return listed.mirrors.some((m) => { const r = relative(m.localPath, root); return !r.startsWith('..') && !isAbsolute(r) && m.oneWay })
    } catch { return 'unknown' }
  }
  const isOneWayMirror = async (root: string) => (await oneWayMirrorState(root)) === true
  oneWayMirrorChecker = oneWayMirrorState
  const unityEditor = createUnityEditor(unityCli, {
    lockHeld: nodeUnityLockHeld,
    isOneWayMirror,
    readText: (p) => { try { return readFileSync(p, 'utf8') } catch { return null } },
    exists: existsSync,
    storage: orca.storage,
    pidAlive: nodePidAlive,
    isUnityPid: nodeIsUnityPid,
    killTree: nodeKillProcessTree,
  })
  const unityBuild = createUnityBuild({
    locateCli: () => unityCli.locate(),
    runBuild: (exe, args, opts) => nodeUnityBuildRun(exe, args, { ...opts, env: { ...childEnv(), ...opts.env } }),
    storage: orca.storage,
    lockHeld: nodeUnityLockHeld,
    isOneWayMirror,
    gitStatus: async (root) => {
      try { const r = await defaultExec('git', ['-C', root, 'status', '--porcelain'], childEnv(), 30000); return r.code === 0 ? r.stdout.split(/\r?\n/).map((l) => l.slice(3).trim()).filter(Boolean) : [] } catch { return [] }
    },
    onOutput: (stream, text) => output(orca, 'unity-build', stream, text),
  })
  activeUnityBuild = unityBuild
  const unityPlayStorage = {
    get: (key: string) => orca.storage.get(key),
    set: (key: string, value: unknown) => orca.storage.set(key, value as Parameters<typeof orca.storage.set>[1])
  }
  const unityPlay = createUnityPlay({
    cli: unityCli,
    storage: unityPlayStorage,
    scenes: async (root) => {
      const ps = getPlayScenes(orca)
      const chosen = await ps.selected(root).catch(() => '')
      const enabled = ps.buildScenes(root)
      const list = chosen ? [chosen, ...enabled.filter((s) => s !== chosen)] : enabled
      return { key: chosen || list[0] || '', list }
    },
    launch: async (exe) => {
      const { width, height } = unityPlayWindowSize(pendingUnityPlayRoot, pendingUnityPlayOrientation)
      const args = ['-screen-fullscreen', '0', '-screen-width', String(width), '-screen-height', String(height), '-logFile', '-']
      const process = await startOwned(orca, 'unity-play', 'Unity Play', exe, args, pendingUnityPlayRoot || undefined, false, true)
      const child = owned.get(process.id)?.child
      const exited = new Promise<unknown>((resolveExit) => { if (child) { child.once('close', resolveExit); child.once('error', resolveExit) } else resolveExit(undefined) })
      return {
        pid: child?.pid,
        // Waits for the exit: the next Play needs the exe unlocked and the process slot free.
        kill: async () => {
          if (child && owned.get(process.id)?.child === child) killWithFallback(child)
          await Promise.race([exited, new Promise((done) => setTimeout(done, 5000))])
        },
        exited
      }
    }
  })
  activeUnityPlay = unityPlay
  const unityAutoPrepare = createUnityAutoPrepare({
    storage: unityPlayStorage,
    prepare: async (root) => {
      pendingUnityPlayRoot = root
      await unityPlay.prepare(root)
      // Free the hidden Play Editor after a background prepare unless a Play is waiting on it.
      if (!unityPlay.job()?.waiting) await releasePlayEditorsImpl().catch(() => {})
    },
    isBusy: async () => {
      const j = unityPlay.job()
      // Phase 'run' is ignored: a running game must not block background build-next prepares.
      if (j?.running && j.phase !== 'run') return true
      if (owned.has('godot-gles3') || owned.has('godot-vulkan') || owned.has('godot-editor')) return true
      // The agent's own Unity Editor on this 16 GB PC must never compete with a background prepare.
      return otherUnityRunning(defaultOtherUnityRun)
    }
  })
  activeUnityAutoPrepare = unityAutoPrepare
  unityAutoPrepare.start()
  // Detached: reloading must not wait on the active-root lookup or the copy check.
  void activeRoot(orca).then((root) => resumeUnityAutoPrepare(root)).catch(() => {})
  handle('unity.build', async (input: { root?: string; format: 'apk' | 'aab' | 'web'; development?: boolean; versionName?: string; versionCode?: string; outputDir?: string; keystorePass?: string; keyaliasPass?: string; acceptHelper?: boolean }) => unityBuild.start(input?.root?.trim() || (await activeRoot(orca)), input))
  handle('unity.buildJob', async () => ({ job: unityBuild.job() }))
  handle('unity.buildCancel', async () => unityBuild.cancel())
  handle('unity.player', async (input?: { root?: string }) => ({ player: unityBuild.player(input?.root?.trim() || (await activeRoot(orca))) }))
  const unityPlayJobWithOrientation = async () => {
    const j = unityPlay.job()
    if (!j) return j
    const active = (await activeRoot(orca)) || ''
    const jRoot = j.root?.trim() || ''
    // A job orientation only describes the active project when the job is for it;
    // otherwise report the active project's own setting.
    if ((j.orientation === 'portrait' || j.orientation === 'landscape') && active && jRoot && resolve(jRoot) === resolve(active)) return j
    const root = active || jRoot || pendingUnityPlayRoot
    return { ...j, orientation: root ? unityPlayOrientation(root) : 'landscape' as PlayOrientation }
  }
  // Play requests return at once; the sync/build/launch flow runs detached and is polled via unity.play.job.
  handle('unity.play.start', async (input?: { root?: string; orientation?: PlayOrientation | null }) => {
    const root = input?.root?.trim() || (await activeRoot(orca))
    const orientation: PlayOrientation | null = input?.orientation === 'portrait' || input?.orientation === 'landscape' ? input.orientation : null
    if (root) { pendingUnityPlayRoot = root; pendingUnityPlayOrientation = orientation; unityAutoPrepare.notePlay(root) }
    void unityPlay.play(root, orientation).then(() => { if (root) unityAutoPrepare.markActive(root) }).catch((error) => orca.log(`unity.play.start failed: ${error instanceof Error ? error.message : String(error)}`))
    return { job: await unityPlayJobWithOrientation() }
  })
  handle('unity.play.prepare', async (input?: { root?: string }) => {
    const root = input?.root?.trim() || (await activeRoot(orca))
    if (root) { pendingUnityPlayRoot = root; unityAutoPrepare.markActive(root) }
    void unityPlay.prepare(root).then(() => { if (root) unityAutoPrepare.markActive(root) }).catch((error) => orca.log(`unity.play.prepare failed: ${error instanceof Error ? error.message : String(error)}`))
    return { job: unityPlay.job() }
  })
  handle('unity.play.stop', async () => ({ ...(await unityPlay.stop()), job: await unityPlayJobWithOrientation() }))
  handle('unity.play.job', async () => ({ job: await unityPlayJobWithOrientation() }))
  handle('unity.play.auto', async (input?: { enabled?: boolean }) => ({ enabled: await unityAutoPrepare.setEnabled(input?.enabled) }))
  handle('play.scenes', async (input?: { root?: string }) => {
    const root = input?.root?.trim() || (await activeRoot(orca))
    return { root, ...(await getPlayScenes(orca).list(root)) }
  })
  handle('play.setScene', async (input: { scene: string; root?: string }) => {
    const root = input?.root?.trim() || (await activeRoot(orca))
    const result = await getPlayScenes(orca).select(root, input?.scene ?? '')
    if (result.ok && !existsSync(join(root, 'project.godot'))) activeUnityAutoPrepare?.resume(root)
    return result
  })
  handle('unity.helper.status', async (input?: { root?: string }) => unityBuild.helper(input?.root?.trim() || (await activeRoot(orca))))
  handle('unity.helper.remove', async (input?: { root?: string }) => unityBuild.removeHelper(input?.root?.trim() || (await activeRoot(orca))))
  handle('unity.editor.status', async (input?: { root?: string }) => unityEditor.status(input?.root?.trim() || (await activeRoot(orca))))
  handle('unity.editor.start', async (input: { root?: string; consentPipeline?: boolean }) => unityEditor.start(input?.root?.trim() || (await activeRoot(orca)), input))
  handle('unity.editor.open', async (input?: { root?: string; play?: boolean }) => unityEditor.openWindow(input?.root?.trim() || (await activeRoot(orca)), input?.play === true))
  handle('unity.editor.stop', async (input?: { root?: string }) => unityEditor.stop(input?.root?.trim() || (await activeRoot(orca))))
  handle('unity.editor.compile', async (input?: { root?: string }) => unityEditor.compile(input?.root?.trim() || (await activeRoot(orca))))
  handle('unity.editor.console', async (input?: { root?: string }) => unityEditor.console(input?.root?.trim() || (await activeRoot(orca))))
  const unityRoot = async (root?: string) => root?.trim() || (await activeRoot(orca))
  handle('unity.inspect', async (input?: { root?: string }) => unityProjects.inspect(await unityRoot(input?.root)))
  handle('unity.health', async (input?: { root?: string }) => unityProjects.health(await unityRoot(input?.root)))
  handle('unity.size', async (input?: { root?: string }) => unityProjects.size(await unityRoot(input?.root)))
  handle('unity.cleanPreview', async (input?: { root?: string }) => unityProjects.cleanPreview(await unityRoot(input?.root)))
  handle('unity.clean', async (input?: { root?: string; folders?: string[]; confirmed?: string[] }) => unityProjects.clean(await unityRoot(input?.root), input?.confirmed ?? input?.folders ?? []))
  handle('unity.installPlan', async (input: { version: string; modules?: string[] }) => unityProjects.installPlan(input?.version ?? '', input?.modules ?? []))
  handle('unity.installJob', async () => unityProjects.installJob())
  handle('unity.licenses', async () => unityProjects.licenses())
  handle('unity.editors', async () => unityProjects.editors())
  handle('unity.modules', async (input: { version: string }) => unityProjects.modules(input?.version ?? ''))
  handle('unity.installModules', async (input: { version: string; modules?: string[]; acceptEula?: boolean }) => unityProjects.installModules(input?.version ?? '', input?.modules ?? [], { acceptEula: input?.acceptEula }))
  const unityPackages = createUnityPackages(unityCli, { lockHeld: nodeUnityLockHeld, isOneWayMirror, exists: existsSync })
  handle('unity.package.inspect', async (input: { file: string }) => unityPackages.inspect(input?.file ?? ''))
  handle('unity.package.import', async (input: { root?: string; file: string; confirmed?: boolean }) => unityPackages.import(input?.root?.trim() || (await activeRoot(orca)), input?.file ?? '', input?.confirmed))
  handle('unity.package.export', async (input: { root?: string; paths: string[]; output: string; dependencies?: boolean }) => unityPackages.export(input?.root?.trim() || (await activeRoot(orca)), input?.paths ?? [], input?.output ?? '', input?.dependencies))
  handle('unity.package.job', async () => ({ job: unityPackages.job() }))
  const godotRequirements = createGodotRequirements({
    godotDataDir: defaultGodotDataDir(childEnv()),
    env: childEnv(),
    exec: (file, args, env, timeoutMs) => run(file, args, undefined, timeoutMs, undefined, env),
  })
  const requirementsExe = async () => resolveGodotExecutable((await settings(orca)).godotExecutable) || undefined
  handle('godot.requirements.status', async () => godotRequirements.status(await activeRoot(orca), await requirementsExe()))
  handle('godot.requirements.install', async (input: { target: string; root?: string }) => godotRequirements.install(input?.root?.trim() || (await activeRoot(orca)), await requirementsExe(), input?.target ?? ''))
  handle('godot.requirements.cancel', async () => godotRequirements.cancel())
  handle('godot.requirements.job', async () => ({ job: godotRequirements.job() }))
}

export async function deactivate(): Promise<void> {
  if (dropDeadTimer) { clearInterval(dropDeadTimer); dropDeadTimer = null }
  autoImport?.stop()
  autoImport = null
  try { await activeUnityAutoPrepare?.stop() } catch {}
  activeUnityAutoPrepare = null
  activeUnityPlay = null
  try { await activeUnityBuild?.cancel() } catch {}
  const ownedChildren = new Set([...owned.values()].map(({ child }) => child))
  for (const { child } of owned.values()) killWithFallback(child)
  owned.clear()
  killAllRegisteredChildren(ownedChildren)
  await stopWeb()
}

export { getSummary, parseAdbDevices, resolveGodotExecutable, resolveProjects }
export { resolveAndroidDevice }

