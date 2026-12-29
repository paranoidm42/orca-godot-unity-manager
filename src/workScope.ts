import { AsyncLocalStorage } from 'node:async_hooks'
import { spawn } from 'node:child_process'

export const CANCELLABLE_WORK = [
  'android.build',
  'android.buildAab',
  'web.build',
  'android.install',
  'android.connect',
  'android.pair',
  'android.goWireless',
  'phones.connect',
  'phones.pair',
  'hosts.scan',
  'hosts.connect',
  'server.connect',
  'tools.detect',
  'game.test'
] as const

export type CancellableWork = (typeof CANCELLABLE_WORK)[number]
export const CANCELLED_STDERR = 'Cancelled.'

export interface KillableChild {
  pid?: number
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  kill(...args: any[]): boolean
  once?(event: string, listener: () => void): unknown
}

export interface WorkScope {
  name: string
  cancelled: boolean
  pending: boolean
  children: Set<KillableChild>
}

const storage = new AsyncLocalStorage<WorkScope>()
const active = new Map<string, Set<WorkScope>>()
const allChildren = new Set<KillableChild>()
const forceKilled = new Set<KillableChild>()

function addActive(scope: WorkScope): void {
  let scopes = active.get(scope.name)
  if (!scopes) {
    scopes = new Set()
    active.set(scope.name, scopes)
  }
  scopes.add(scope)
}

function prune(scope: WorkScope): void {
  if (scope.pending || scope.children.size > 0) return
  const scopes = active.get(scope.name)
  if (!scopes) return
  scopes.delete(scope)
  if (scopes.size === 0) active.delete(scope.name)
}

export function isCancellableWork(name: string): name is CancellableWork {
  return (CANCELLABLE_WORK as readonly string[]).includes(name)
}

export function currentWorkScope(): WorkScope | undefined {
  return storage.getStore()
}

export function runWithWorkScope<T>(name: string, fn: () => Promise<T> | T): Promise<T> {
  const scope: WorkScope = { name, cancelled: false, pending: true, children: new Set() }
  addActive(scope)
  const done = () => {
    scope.pending = false
    prune(scope)
  }
  try {
    return Promise.resolve(storage.run(scope, fn)).finally(done)
  } catch (error) {
    done()
    throw error
  }
}

export function registerChild(child: KillableChild): WorkScope | undefined {
  const scope = storage.getStore()
  allChildren.add(child)
  child.once?.('close', () => {
    allChildren.delete(child)
    queueMicrotask(() => forceKilled.delete(child))
  })
  if (!scope) return undefined
  scope.children.add(child)
  addActive(scope)
  child.once?.('close', () => {
    scope.children.delete(child)
    prune(scope)
  })
  return scope
}

export function wasForceKilled(child: KillableChild): boolean { return forceKilled.has(child) }

export function killAllRegisteredChildren(exclude?: ReadonlySet<KillableChild>): number {
  for (const scopes of active.values()) {
    for (const scope of scopes) scope.cancelled = true
  }
  const children = [...allChildren].filter((child) => !exclude?.has(child))
  for (const child of children) { forceKilled.add(child); killChildTree(child) }
  return children.length
}

export function killChildTree(child: KillableChild): void {
  if (process.platform === 'win32' && child.pid) {
    try {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      let fellBack = false
      const fallback = () => {
        if (fellBack) return
        fellBack = true
        try {
          child.kill()
        } catch {}
      }
      killer.on('error', fallback)
      killer.on('close', (code) => {
        if (code !== 0) fallback()
      })
      return
    } catch {
      try {
        child.kill()
      } catch {}
      return
    }
  }
  try {
    child.kill()
  } catch {}
  if (child.pid && process.platform !== 'win32') {
    try {
      process.kill(child.pid, 'SIGKILL')
    } catch {}
  }
}

export function cancelWork(name: string): boolean {
  if (!isCancellableWork(name)) return false
  const scopes = active.get(name)
  if (!scopes || scopes.size === 0) return false
  for (const scope of scopes) {
    scope.cancelled = true
    for (const child of [...scope.children]) killChildTree(child)
  }
  return true
}

export function isWorkCancelled(scope: WorkScope | undefined = storage.getStore()): boolean {
  return scope?.cancelled === true
}
