import { watch as fsWatch } from 'node:fs'
import { join } from 'node:path'

// SOLID: one responsibility - watch the last played root (injected fs.watch) and,
// 60 s after the last change, re-prepare it when enabled and idle. No polling,
// no fingerprinting, no Editor closing (the copy's OrcaPlayIdle.cs owns that).
export const UNITY_AUTO_PREPARE_KEY = 'unityAutoPrepare'
export const UNITY_AUTO_PREPARE_STABLE_MS = 60_000
export const UNITY_AUTO_PREPARE_WATCH_DIRS = ['Assets', 'Packages', 'ProjectSettings'] as const

export interface UnityAutoPrepareStorage {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
}
export interface UnityAutoPrepareWatchHandle { close(): void }
export type UnityAutoPrepareWatch = (
  dir: string,
  options: { recursive: true },
  listener: () => void,
) => UnityAutoPrepareWatchHandle

export interface UnityAutoPrepareDeps {
  storage: UnityAutoPrepareStorage
  prepare(root: string): Promise<unknown>
  isBusy?(root: string): Promise<boolean> | boolean
  watch?: UnityAutoPrepareWatch
  stableMs?: number
  setTimer?(fn: () => void, ms: number): unknown
  clearTimer?(handle: unknown): void
}
export interface UnityAutoPrepare {
  start(): void
  stop(): Promise<void>
  enabled(): Promise<boolean>
  setEnabled(enabled?: boolean): Promise<boolean>
  notePlay(root: string): void
  markActive(root: string): void
  resume(root: string): void
  roots(): string[]
}

const defaultWatch: UnityAutoPrepareWatch = (dir, options, listener) => {
  const watcher = fsWatch(dir, options, () => listener())
  watcher.on('error', () => watcher.close()) // a removed or unplugged folder must not crash the worker
  return { close: () => watcher.close() }
}

export function createUnityAutoPrepare(deps: UnityAutoPrepareDeps): UnityAutoPrepare {
  const stableMs = deps.stableMs ?? UNITY_AUTO_PREPARE_STABLE_MS
  const watch = deps.watch ?? defaultWatch
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => {
    const t = setTimeout(fn, ms)
    t.unref?.()
    return t
  })
  const clearTimer = deps.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>))

  let root: string | null = null
  let watchers: UnityAutoPrepareWatchHandle[] = []
  let timer: unknown = null
  let stopped = false

  async function enabled(): Promise<boolean> {
    return (await deps.storage.get(UNITY_AUTO_PREPARE_KEY)) !== false
  }
  async function setEnabled(flag?: boolean): Promise<boolean> {
    if (typeof flag === 'boolean') await deps.storage.set(UNITY_AUTO_PREPARE_KEY, flag)
    return enabled()
  }
  function clearPendingTimer(): void {
    if (timer !== null) { clearTimer(timer); timer = null }
  }
  function closeWatchers(): void {
    for (const w of watchers) { try { w.close() } catch { /* already closed */ } }
    watchers = []
  }
  function onEvent(): void {
    if (stopped || !root) return
    schedule()
  }
  function schedule(): void {
    clearPendingTimer()
    timer = setTimer(() => { void fire().catch(() => {}) }, stableMs)
  }
  async function fire(): Promise<void> {
    timer = null
    if (stopped || !root) return
    if (!(await enabled())) return
    if (deps.isBusy && await deps.isBusy(root)) { schedule(); return } // busy: retry on the next idle tick
    if (stopped || !root) return
    await deps.prepare(root)
  }
  function watchRoot(next: string): void {
    closeWatchers()
    clearPendingTimer()
    root = next
    if (stopped) return
    for (const dir of UNITY_AUTO_PREPARE_WATCH_DIRS) {
      try { watchers.push(watch(join(next, dir), { recursive: true }, onEvent)) } catch { /* missing dir: nothing to watch yet */ }
    }
  }

  return {
    enabled,
    setEnabled,
    notePlay: (r) => { const t = r.trim(); if (t && t !== root) watchRoot(t) },
    markActive: (r) => { const t = r.trim(); if (t && t !== root) watchRoot(t) },
    resume: (r) => {
      const t = r.trim()
      if (!t || stopped) return
      if (t !== root) watchRoot(t)
      else if (watchers.length === 0) watchRoot(t)
      schedule()
    },
    roots: () => (root ? [root] : []),
    start() {
      stopped = false
      if (root && watchers.length === 0) watchRoot(root)
    },
    async stop() {
      stopped = true
      clearPendingTimer()
      closeWatchers()
    },
  }
}
