import type { ImportCache } from './importCache'

export const AUTO_IMPORT_KEY = 'autoImport'
export const AUTO_IMPORT_INTERVAL_MS = 60_000

export interface AutoImportStorage {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
}

export interface AutoImportDeps {
  storage: AutoImportStorage
  cache: ImportCache
  activeGodotRoot(): Promise<string>
  executable(): Promise<string>
  isBusy(root: string): Promise<boolean>
  isTrusted?(root: string): Promise<boolean>
  startImport(root: string, exe: string): Promise<unknown>
  intervalMs?: number
}

export interface AutoImport {
  tick(): Promise<boolean>
  start(): void
  stop(): void
  enabled(): Promise<boolean>
  setEnabled(enabled?: boolean): Promise<boolean>
}

export function createAutoImport(deps: AutoImportDeps): AutoImport {
  let previous: string | null = null
  let attempted: string | null = null
  let timer: ReturnType<typeof setInterval> | null = null

  async function enabled(): Promise<boolean> {
    return (await deps.storage.get(AUTO_IMPORT_KEY)) !== false
  }

  async function setEnabled(enabledFlag?: boolean): Promise<boolean> {
    if (typeof enabledFlag === 'boolean') {
      await deps.storage.set(AUTO_IMPORT_KEY, enabledFlag)
      previous = null
    }
    return enabled()
  }

  async function tick(): Promise<boolean> {
    if (!(await enabled())) {
      previous = null
      return false
    }
    const root = await deps.activeGodotRoot()
    if (!root) {
      previous = null
      return false
    }
    const exe = await deps.executable()
    if (!exe) {
      previous = null
      return false
    }
    if (deps.isTrusted && !(await deps.isTrusted(root))) {
      previous = null
      return false
    }
    if (await deps.isBusy(root)) {
      previous = null
      return false
    }
    if (!(await deps.cache.needsImport(root, exe))) {
      previous = null
      return false
    }
    const signature = `${root}\0${(await deps.cache.scan(root, exe)).all}`
    if (signature !== previous) {
      previous = signature
      return false
    }
    if (signature === attempted) return false
    attempted = signature
    await deps.startImport(root, exe)
    return true
  }

  return {
    tick,
    enabled,
    setEnabled,
    start() {
      if (timer) return
      timer = setInterval(() => {
        void tick().catch(() => {})
      }, deps.intervalMs ?? AUTO_IMPORT_INTERVAL_MS)
      timer.unref?.()
    },
    stop() {
      if (timer) clearInterval(timer)
      timer = null
    }
  }
}
