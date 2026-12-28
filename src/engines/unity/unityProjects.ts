import { join } from 'node:path'
import type { UnityCli, UnityResult } from './unityCli'

export const CLEAN_FOLDERS = ['Library', 'Temp', 'Logs', 'obj', 'UserSettings'] as const
export const HEALTH_TIMEOUT_MS = 180_000
export const INSTALL_TIMEOUT_MS = 3 * 60 * 60 * 1000
export const UNITY_VERSION_RE = /^\d{4,}\.\d+\.\d+[abfp]\d+$/
export const UNITY_MODULE_RE = /^[a-z0-9][a-z0-9-]*$/

const SHORT: Record<string, string> = {
  CLI_MISSING: 'Unity CLI not found.',
  BAD_OUTPUT: 'Unity CLI returned invalid output.',
  TIMEOUT: 'Unity CLI timed out.',
  VERSION_TOO_OLD: 'Unity CLI is too old.',
  AUTH_ERROR: 'Not signed in to Unity.',
  NOT_FOUND: 'Not found.',
  NOT_A_PROJECT: 'Not a Unity project.',
  NETWORK_UNREACHABLE: 'Network unreachable.',
  INSTALL_LOCKED: 'Another install is running.',
  EDITOR_RUNNING: 'Unity Editor is running.',
  BAD_ARGS: 'Invalid arguments.',
  NEEDS_EULA: 'Accept the Unity terms first.',
  BAD_FOLDER: 'Folder cannot be cleaned.',
  CONFIRM_MISMATCH: 'Preview changed; review the folders and try again.',
}
export function shortMessage(code: string | null, fallback?: string | null): string {
  if (code && SHORT[code]) return SHORT[code]
  if (fallback) return fallback.length > 400 ? `${fallback.slice(0, 397)}...` : fallback
  return 'Unity CLI failed.'
}

export interface UnityProjectInfo { [k: string]: unknown }
export interface UnitySize { totalBytes?: number; folders?: Array<{ name: string; bytes?: number; [k: string]: unknown }>; [k: string]: unknown }
export interface UnityHealth { okChecks?: unknown; issues?: unknown[]; [k: string]: unknown }
export interface UnityLicense { active?: boolean; licenses?: Array<{ product?: string; type?: string; expires?: string; [k: string]: unknown }>; [k: string]: unknown }
export interface UnityEditor { version?: string; alias?: string; architecture?: string; location?: string; default?: boolean; [k: string]: unknown }
export interface UnityModule { id?: string; name?: string; [k: string]: unknown }

export interface BaseResult<T> { ok: boolean; code: string | null; message: string; data: T | null; warnings: unknown[]; needsEula?: boolean }
export type InspectResult = BaseResult<UnityProjectInfo>
export type HealthResult = BaseResult<UnityHealth>
export type SizeResult = BaseResult<UnitySize>
export type CleanResult = BaseResult<unknown> & { folders: string[] }
export interface UnityInstallJob { running: boolean; ok: boolean | null; message: string; startedAt: string | null }
export type LicensesResult = BaseResult<UnityLicense>
export type EditorsResult = BaseResult<{ items: UnityEditor[]; total?: number | null }>
export type ModulesResult = BaseResult<{ items: UnityModule[] } | UnityModule[] | unknown>
export type InstallResult = BaseResult<UnityInstallJob>

export interface UnityProjectsDeps {
  /** True when Temp/UnityLockfile exists and is held (Editor running). */
  lockHeld?(root: string): boolean
  exists?(path: string): boolean
  readText?(path: string): string | null
  /** Last known build target for the project, when it cannot be read from files. */
  lastKnownTarget?(root: string): string | null
}

export function projectVersionFrom(text: string | null): string | null {
  if (!text) return null
  const m = /^m_EditorVersion:\s*(\S+)/m.exec(text)
  return m ? m[1] : null
}

export function pipelineFrom(manifestText: string | null, graphicsSettingsText: string | null): string {
  try {
    const deps = (JSON.parse(manifestText ?? '{}') as { dependencies?: Record<string, unknown> }).dependencies ?? {}
    if ('com.unity.render-pipelines.universal' in deps) return 'Universal Render Pipeline (URP)'
    if ('com.unity.render-pipelines.high-definition' in deps) return 'High Definition Render Pipeline (HDRP)'
  } catch { /* fall through to GraphicsSettings */ }
  const m = graphicsSettingsText ? /m_ScriptableRenderPipeline:\s*\n?\s*(?:\{[^}]*guid:\s*([0-9a-fA-F]+)|(\{[^}]*\}))/.exec(graphicsSettingsText) : null
  if (m && (m[1] ? !/^0+$/.test(m[1]) : m[2] && !/fileID:\s*0/.test(m[2]))) return 'Scriptable Render Pipeline'
  return 'Built-in Render Pipeline'
}

export interface InstallModulesOptions { acceptEula?: boolean; timeoutMs?: number }

export interface UnityProjects {
  inspect(root: string): Promise<InspectResult>
  health(root: string): Promise<HealthResult>
  size(root: string): Promise<SizeResult>
  cleanPreview(root: string): Promise<CleanResult>
  clean(root: string, confirmed?: readonly string[]): Promise<CleanResult>
  installJob(): UnityInstallJob
  installPlan(version: string, modules?: readonly string[]): Promise<InstallResult>
  licenses(): Promise<LicensesResult>
  editors(): Promise<EditorsResult>
  modules(version: string): Promise<ModulesResult>
  installModules(version: string, modules: readonly string[], options?: InstallModulesOptions): Promise<InstallResult>
}

function map<T>(r: UnityResult): BaseResult<T> {
  return { ok: r.ok, code: r.code, message: r.ok ? 'OK' : shortMessage(r.code, r.message), data: (r.data ?? null) as T | null, warnings: r.warnings }
}
function fail<T>(code: string, folders?: string[]): BaseResult<T> & { folders?: string[] } {
  return { ok: false, code, message: shortMessage(code), data: null, warnings: [], ...(folders ? { folders } : {}) }
}

function folderName(v: unknown): string {
  if (typeof v === 'string') return v.split(/[\/]/).filter(Boolean).pop() ?? v
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    const raw = o.name ?? o.folder ?? o.path ?? o.directory
    return typeof raw === 'string' ? folderName(raw) : ''
  }
  return ''
}
function extractFolders(data: unknown): string[] {
  if (Array.isArray(data)) return data.map(folderName).filter(Boolean)
  if (!data || typeof data !== 'object') return []
  const o = data as Record<string, unknown>
  for (const k of ['folders', 'items', 'files', 'deleted', 'entries', 'cleaned', 'targets']) {
    if (Array.isArray(o[k])) return (o[k] as unknown[]).map(folderName).filter(Boolean)
  }
  return []
}
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join('\0') === [...b].sort().join('\0')
const normalizeTarget = (v: string | null): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)
const badVersion = (v: string) => !UNITY_VERSION_RE.test(v)
const badModules = (ms: readonly string[]) => ms.find((m) => !UNITY_MODULE_RE.test(m))

export function createUnityProjects(cli: Pick<UnityCli, 'call'>, deps: UnityProjectsDeps = {}): UnityProjects {
  const lockHeld = deps.lockHeld ?? ((root: string) => deps.exists ? deps.exists(join(root, 'Temp', 'UnityLockfile')) : false)
  const readText = deps.readText ?? (() => null)
  const lastTargets = new Map<string, string>()
  let job: UnityInstallJob = { running: false, ok: null, message: 'No install has run.', startedAt: null }

  async function cleanPreview(root: string): Promise<CleanResult> {
    if (root && lockHeld(root)) return fail<unknown>('EDITOR_RUNNING', []) as CleanResult
    const r = map(await cli.call(['projects', 'clean', root, '--dry-run']))
    return { ...r, folders: r.ok ? extractFolders(r.data) : [] }
  }

  function startInstall(run: () => Promise<UnityResult>): InstallResult {
    if (job.running) return fail<UnityInstallJob>('INSTALL_LOCKED')
    job = { running: true, ok: null, message: 'Install running.', startedAt: new Date().toISOString() }
    void (async () => {
      try {
        const r = await run()
        job = { running: false, ok: r.ok, message: r.ok ? 'Install finished.' : shortMessage(r.code, r.message), startedAt: job.startedAt }
      } catch (e) {
        job = { running: false, ok: false, message: shortMessage('INSTALL_FAILED', e instanceof Error ? e.message : String(e)), startedAt: job.startedAt }
      }
    })()
    return { ok: true, code: null, message: 'Install started.', data: { ...job }, warnings: [] }
  }

  return {
    installJob: () => ({ ...job }),
    async inspect(root) {
      // No CLI wait: version, pipeline and (last known) target all come from project files.
      const version = projectVersionFrom(readText(join(root, 'ProjectSettings', 'ProjectVersion.txt')))
      if (!version) return fail<UnityProjectInfo>('NOT_A_PROJECT')
      const pipeline = pipelineFrom(
        readText(join(root, 'Packages', 'manifest.json')),
        readText(join(root, 'ProjectSettings', 'GraphicsSettings.asset')),
      )
      const target = normalizeTarget(deps.lastKnownTarget?.(root) ?? lastTargets.get(root) ?? null)
      if (target) lastTargets.set(root, target)
      return {
        ok: true, code: null, message: 'OK',
        data: { version, unityVersion: version, editorVersion: version, renderPipeline: pipeline, pipeline, ...(target ? { buildTarget: target, target } : {}) },
        warnings: [],
      }
    },
    async health(root) { return map(await cli.call(['projects', 'verify', root], { timeoutMs: HEALTH_TIMEOUT_MS })) },
    async size(root) { return map(await cli.call(['projects', 'size', root])) },
    cleanPreview,
    async clean(root, confirmed = []) {
      const bad = confirmed.find((f) => !(CLEAN_FOLDERS as readonly string[]).includes(f))
      if (bad) return fail<unknown>('BAD_FOLDER', [...confirmed]) as CleanResult
      const preview = await cleanPreview(root)
      if (!preview.ok) return preview
      if (!sameSet(preview.folders, confirmed)) return fail<unknown>('CONFIRM_MISMATCH', preview.folders) as CleanResult
      const r = map(await cli.call(['projects', 'clean', root, '--yes']))
      return { ...r, folders: preview.folders }
    },
    async licenses() { return map(await cli.call(['license', 'status'])) },
    async editors() { return map(await cli.call(['editors', '--installed'])) },
    async modules(version) {
      if (badVersion(version)) return fail('BAD_ARGS')
      return map(await cli.call(['modules', version]))
    },
    async installPlan(version, modules = []) {
      if (badVersion(version) || badModules(modules)) return fail<UnityInstallJob>('BAD_ARGS')
      const args = ['install-modules', '--editor-version', version, '--dry-run']
      if (modules.length) args.push('-m', ...modules)
      return map(await cli.call(args)) as InstallResult
    },
    async installModules(version, modules, options = {}) {
      if (badVersion(version) || badModules(modules)) return fail<UnityInstallJob>('BAD_ARGS')
      if (options.acceptEula !== true) return { ...fail<UnityInstallJob>('NEEDS_EULA'), needsEula: true }
      const args = ['install-modules', '--editor-version', version, '--accept-eula']
      if (modules.length) args.push('-m', ...modules)
      const timeoutMs = options.timeoutMs ?? INSTALL_TIMEOUT_MS
      return startInstall(() => cli.call(args, { timeoutMs }))
    },
  }
}
