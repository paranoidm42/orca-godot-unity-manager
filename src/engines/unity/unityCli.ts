import { posix, win32 } from 'node:path'
import type { CommandResult, PathEnv } from '../../ports'

export const MIN_UNITY_CLI_VERSION = '1.3.0'

/** The CLI spells the same account fields in several ways, so match on the word. */
const SENSITIVE_KEY = /organi[sz]ation|genesis|foreignKey|machineId|email|cloudProjectId|localProjectId|token|secret/i

export interface UnityCliDeps {
  run(command: string, args: string[], timeoutMs?: number): Promise<CommandResult>
  env: PathEnv
  exists(path: string): boolean
  /** Explicit CLI path from settings; checked before PATH and known locations. */
  setting?: string
}

export interface UnityError {
  code: string
  message: string
  [key: string]: unknown
}

export interface UnityResult {
  ok: boolean
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: any
  code: string | null
  message: string | null
  warnings: unknown[]
  errors?: UnityError[]
}

export interface UnityVersionResult extends UnityResult {
  version: string | null
}

export interface UnityCli {
  locate(): string | null
  call(args: readonly string[], options?: { timeoutMs?: number }): Promise<UnityResult>
  version(options?: { timeoutMs?: number }): Promise<UnityVersionResult>
}

export function stripSensitive(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripSensitive)
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (!SENSITIVE_KEY.test(key)) out[key] = stripSensitive(val)
    }
    return out
  }
  return value
}

/** Compare dotted versions; returns -1, 0 or 1. Non-numeric parts are ignored. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0)
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d > 0 ? 1 : -1
  }
  return 0
}

export function extractVersion(data: unknown): string | null {
  if (typeof data === 'string') {
    const m = data.match(/\d+\.\d+(?:\.\d+)?/)
    return m ? m[0] : null
  }
  if (data !== null && typeof data === 'object') {
    const obj = data as Record<string, unknown>
    for (const key of ['version', 'cliVersion', 'unityVersion', 'cli_version']) {
      const v = extractVersion(obj[key])
      if (v) return v
    }
  }
  return null
}

function parseEnvelope(stdout: string): Record<string, unknown> | null {
  const text = stdout.trim()
  if (!text) return null
  const candidates = [text]
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) candidates.push(text.slice(start, end + 1))
  for (const c of candidates) {
    try {
      const parsed: unknown = JSON.parse(c)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch { /* try next */ }
  }
  return null
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function createUnityCli(deps: UnityCliDeps): UnityCli {
  const p = deps.env.platform === 'win32' ? win32 : posix
  const isWin = deps.env.platform === 'win32'
  const exeNames = isWin ? ['unity.exe'] : ['unity']
  const sep = isWin ? ';' : ':'

  function envVal(name: string): string | undefined {
    // Windows spells it `Path`; a copied environment object is case-sensitive.
    const key = isWin ? Object.keys(deps.env.env).find((k) => k.toUpperCase() === name) ?? name : name
    const v = deps.env.env[key]
    return v === undefined || v === '' ? undefined : v
  }

  // The Editor is also named Unity.exe; running it by mistake would open its window. Only the Editor has a Data folder beside it.
  function isCli(path: string): boolean {
    return deps.exists(path) && !deps.exists(p.join(p.dirname(path), 'Data'))
  }

  function locate(): string | null {
    // 1. Explicit setting (deps.setting, else UNITY_CLI_PATH env).
    const setting = deps.setting?.trim() || envVal('UNITY_CLI_PATH')
    if (setting) {
      if (!/[\\/]/.test(setting)) return setting // bare command name: trust PATH lookup by OS
      if (isCli(setting)) return setting
      // setting is a directory?
      for (const name of exeNames) {
        const candidate = p.join(setting, name)
        if (isCli(candidate)) return candidate
      }
      // Fall through when a stale setting points nowhere.
    }

    // 2. PATH
    const pathVar = envVal('PATH')
    if (pathVar) {
      for (const dir of pathVar.split(sep)) {
        if (!dir) continue
        for (const name of exeNames) {
          const candidate = p.join(dir, name)
          if (isCli(candidate)) return candidate
        }
      }
    }

    // 3. %LOCALAPPDATA%\Unity\bin
    const localAppData = envVal('LOCALAPPDATA')
    if (localAppData) {
      const bin = p.join(localAppData, 'Unity', 'bin')
      for (const name of exeNames) {
        const candidate = p.join(bin, name)
        if (isCli(candidate)) return candidate
      }
    }
    return null
  }

  async function call(args: readonly string[], options?: { timeoutMs?: number }): Promise<UnityResult> {
    const exe = locate()
    if (exe === null) {
      return { ok: false, data: null, code: 'CLI_MISSING', message: 'Unity CLI not found', warnings: [] }
    }

    let result: CommandResult
    try {
      result = await deps.run(exe, [...args, '--json', '--no-banner', '--non-interactive'], options?.timeoutMs)
    } catch (err) {
      const msg = errorMessage(err)
      const missing = /ENOENT|not found|No such file/i.test(msg)
      return {
        ok: false,
        data: null,
        code: missing ? 'CLI_MISSING' : 'RUN_FAILED',
        message: missing ? 'Unity CLI not found' : 'Unity CLI failed to run',
        warnings: [],
      }
    }

    const envelope = parseEnvelope(result.stdout)
    if (envelope === null) {
      // Some commands (e.g. editor.playmode start) print nothing and exit 0.
      if (result.code === 0 && result.stdout.trim() === '') return { ok: true, data: null, code: null, message: null, warnings: [] }
      if (/timed out/i.test(result.stderr)) return { ok: false, data: null, code: 'TIMEOUT', message: 'Unity CLI did not answer in time', warnings: [] }
      return { ok: false, data: null, code: 'BAD_OUTPUT', message: 'Unity CLI returned invalid JSON', warnings: [] }
    }

    const hasSuccess = 'success' in envelope
    const warningsRaw = hasSuccess && Array.isArray(envelope.warnings) ? envelope.warnings : []
    const warnings = stripSensitive(warningsRaw) as unknown[]
    const errorsRaw = hasSuccess && Array.isArray(envelope.errors) ? (envelope.errors as UnityError[]) : []
    const errors = stripSensitive(errorsRaw) as UnityError[]
    const success = typeof envelope.success === 'boolean' ? envelope.success : result.code === 0
    const ok = success && result.code === 0
    // Without a `success` key there is no envelope: the whole object is the data.
    const payload = hasSuccess ? envelope.data ?? null : envelope

    if (!ok) {
      const first = errors[0]
      return {
        ok: false,
        data: stripSensitive(payload),
        code: first?.code ?? 'CLI_ERROR',
        message: first?.message ?? `Unity CLI failed with exit code ${result.code}`,
        warnings,
        errors,
      }
    }

    return { ok: true, data: stripSensitive(payload), code: null, message: null, warnings }
  }

  async function version(options?: { timeoutMs?: number }): Promise<UnityVersionResult> {
    let res = await call(['version'], options)
    let versionStr = extractVersion(res.data)
    if (!res.ok && res.code !== 'CLI_MISSING' && versionStr === null) {
      // Some builds only answer `unity --version` (possibly plain text).
      const exe = locate()
      if (exe !== null) {
        try {
          const raw = await deps.run(exe, ['--version', '--json', '--no-banner', '--non-interactive'], options?.timeoutMs)
          const env = parseEnvelope(raw.stdout)
          versionStr = extractVersion(env?.data) ?? raw.stdout.match(/\d+\.\d+(?:\.\d+)?/)?.[0] ?? null
          if (versionStr !== null && res.code === 'BAD_OUTPUT') {
            res = { ok: true, data: stripSensitive(env?.data ?? versionStr), code: null, message: null, warnings: [] }
          }
        } catch { /* keep original result */ }
      }
    }
    if (!res.ok) return { ...res, version: versionStr }
    if (versionStr === null) {
      return { ...res, ok: false, code: 'BAD_OUTPUT', message: 'Unity CLI version not found in output', version: null }
    }
    if (compareVersions(versionStr, MIN_UNITY_CLI_VERSION) < 0) {
      return { ...res, ok: false, code: 'VERSION_TOO_OLD', message: `Unity CLI ${versionStr} is below required ${MIN_UNITY_CLI_VERSION}`, version: versionStr }
    }
    return { ...res, version: versionStr }
  }

  return { locate, call, version }
}
