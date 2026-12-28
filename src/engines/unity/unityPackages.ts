import { existsSync } from 'node:fs'
import type { UnityCli, UnityResult } from './unityCli'
import { shortMessage } from './unityProjects'
import { removeCliLeftovers } from './cliLeftovers'

export const PACKAGE_TIMEOUT_MS = 30 * 60 * 1000

export interface UnityPackageEntry {
  path: string
  guid?: string
  size?: number
  hasPreview?: boolean
  [key: string]: unknown
}

export interface UnityPackageInfo {
  count: number
  totalSize: number
  signed: boolean
  entries: UnityPackageEntry[]
  scripts: number
}

export interface UnityPackageJob {
  action: 'import' | 'export' | null
  running: boolean
  ok: boolean | null
  message: string
  startedAt: number
  finishedAt: number
}

export interface UnityPackageInspectResult {
  ok: boolean
  code: string | null
  message: string
  data: UnityPackageInfo | null
  warnings: unknown[]
}

export interface UnityPackageOperationResult {
  ok: boolean
  code: string | null
  message: string
  job: UnityPackageJob
  warnings: unknown[]
}

export interface UnityPackagesDeps {
  lockHeld?(root: string): boolean
  isOneWayMirror?(root: string): Promise<boolean>
  exists?(path: string): boolean
  now?(): number
}

export interface UnityPackages {
  inspect(file: string): Promise<UnityPackageInspectResult>
  import(root: string, file: string, confirmed?: boolean): Promise<UnityPackageOperationResult>
  export(root: string, paths: readonly string[], output: string, dependencies?: boolean): Promise<UnityPackageOperationResult>
  job(): UnityPackageJob
}

/** Absolute on any platform (Windows drive/UNC or POSIX), so validation is portable. */
export function isAbsoluteAnyPlatform(p: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\') || p.startsWith('/')
}

export function isUnityPackagePath(p: string): boolean {
  const trimmed = (p ?? '').trim()
  return trimmed !== '' && isAbsoluteAnyPlatform(trimmed) && /\.unitypackage$/i.test(trimmed)
}

export function isAssetsPath(p: string): boolean {
  const raw = (p ?? '').trim()
  if (raw === '' || isAbsoluteAnyPlatform(raw)) return false
  const normalized = raw.replace(/\\/g, '/')
  const segments = normalized.split('/')
  if (segments.some((s) => s === '..')) return false
  return normalized === 'Assets' || normalized.startsWith('Assets/')
}

function countScripts(entries: UnityPackageEntry[]): number {
  return entries.filter((e) => /\.cs$|\.dll$/i.test(e.path ?? '')).length
}

function toInfo(data: unknown): UnityPackageInfo {
  const obj = (data !== null && typeof data === 'object' ? data : {}) as Record<string, unknown>
  const entries = (Array.isArray(obj.entries) ? obj.entries : []) as UnityPackageEntry[]
  const totalSize = typeof obj.totalSize === 'number'
    ? obj.totalSize
    : entries.reduce((sum, e) => sum + (typeof e.size === 'number' ? e.size : 0), 0)
  return {
    count: typeof obj.count === 'number' ? obj.count : entries.length,
    totalSize,
    signed: obj.signed === true,
    entries,
    scripts: countScripts(entries),
  }
}

export function createUnityPackages(cli: Pick<UnityCli, 'call'>, deps: UnityPackagesDeps = {}): UnityPackages {
  const exists = deps.exists ?? existsSync
  const now = deps.now ?? Date.now
  const lockHeld = deps.lockHeld ?? (() => false)
  let job: UnityPackageJob = { action: null, running: false, ok: null, message: 'No package operation has run.', startedAt: 0, finishedAt: 0 }

  const failInspect = (code: string, message?: string): UnityPackageInspectResult =>
    ({ ok: false, code, message: message ?? shortMessage(code), data: null, warnings: [] })
  const failOp = (code: string, message?: string): UnityPackageOperationResult =>
    ({ ok: false, code, message: message ?? shortMessage(code), job: { ...job }, warnings: [] })

  function start(action: 'import' | 'export', run: () => Promise<UnityResult>): UnityPackageOperationResult {
    if (job.running) return failOp('PACKAGE_BUSY', 'A package import or export is already running.')
    const startedAt = now()
    job = { action, running: true, ok: null, message: action === 'import' ? 'Package import started.' : 'Package export started.', startedAt, finishedAt: 0 }
    const current = job
    void (async () => {
      try {
        const r = await run()
        current.running = false
        current.ok = r.ok
        current.finishedAt = now()
        current.message = r.ok
          ? (action === 'import' ? 'Package imported.' : 'Package exported.')
          : shortMessage(r.code, r.message)
      } catch (e) {
        current.running = false
        current.ok = false
        current.finishedAt = now()
        current.message = shortMessage('RUN_FAILED', e instanceof Error ? e.message : String(e))
      }
    })()
    return { ok: true, code: null, message: current.message, job: { ...current }, warnings: [] }
  }

  async function preflight(rootRaw: string): Promise<{ root: string } | { error: UnityPackageOperationResult }> {
    const root = (rootRaw ?? '').trim()
    if (root === '') return { error: failOp('BAD_ARGS', 'Select a Unity project first.') }
    if (lockHeld(root)) return { error: failOp('EDITOR_RUNNING', 'This project is open in the Unity Editor. Close it, then try again.') }
    return { root }
  }

  return {
    job: () => ({ ...job }),

    async inspect(file) {
      const target = (file ?? '').trim()
      if (!isUnityPackagePath(target)) {
        return failInspect('BAD_ARGS', 'Choose an absolute .unitypackage file.')
      }
      const r = await cli.call(['assets', 'inspect', target])
      if (!r.ok) return { ...failInspect(r.code ?? 'CLI_ERROR', shortMessage(r.code, r.message)), warnings: r.warnings }
      return { ok: true, code: null, message: 'OK', data: toInfo(r.data), warnings: r.warnings }
    },

    async import(root, file, confirmed) {
      if (confirmed !== true) return failOp('CONFIRM_REQUIRED', 'Confirm the package import first.')
      const target = (file ?? '').trim()
      if (!isUnityPackagePath(target)) return failOp('BAD_ARGS', 'Choose an absolute .unitypackage file.')
      const checked = await preflight(root)
      if ('error' in checked) return checked.error
      if (await deps.isOneWayMirror?.(checked.root).catch(() => false)) {
        return failOp('BAD_ARGS', 'This project is on a one-way mirror (read-only copy); import into the original folder instead.')
      }
      if (job.running) return failOp('PACKAGE_BUSY', 'A package import or export is already running.')
      removeCliLeftovers(checked.root)
      return start('import', () => cli.call(
        ['assets', 'import', target, '--project-path', checked.root],
        { timeoutMs: PACKAGE_TIMEOUT_MS },
      ))
    },

    async export(root, paths, output, dependencies) {
      const out = (output ?? '').trim()
      if (!isUnityPackagePath(out)) return failOp('BAD_ARGS', 'Choose an absolute .unitypackage output path.')
      if (exists(out)) return failOp('OUTPUT_EXISTS', `Output already exists: ${out}`)
      const list = (paths ?? []).map((p) => (p ?? '').trim()).filter(Boolean)
      if (list.length === 0) return failOp('BAD_ARGS', 'Choose at least one asset to export.')
      const bad = list.find((p) => !isAssetsPath(p))
      if (bad) return failOp('BAD_ARGS', `Export paths must be inside Assets/ without "..": ${bad}`)
      const checked = await preflight(root)
      if ('error' in checked) return checked.error
      if (job.running) return failOp('PACKAGE_BUSY', 'A package import or export is already running.')
      removeCliLeftovers(checked.root)
      const args = ['assets', 'export', ...list, '-o', out, '--project-path', checked.root]
      if (dependencies === false) args.push('--no-dependencies')
      args.push('--no-sign')
      return start('export', () => cli.call(args, { timeoutMs: PACKAGE_TIMEOUT_MS }))
    },
  }
}
