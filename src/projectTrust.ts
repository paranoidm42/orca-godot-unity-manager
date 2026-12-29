import { resolve } from 'node:path'
import { samePath } from './projectRegistry'

export const PROJECT_TRUST_KEY = 'projectTrust'
export const PROJECT_TRUST_SEEDED_KEY = 'projectTrustSeeded'

export type ProjectTrustState = 'ask' | 'trusted' | 'declined'

export interface ProjectTrustStorage {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
}

export interface ProjectTrust {
  state(root?: string, knownRoots?: string[]): Promise<ProjectTrustState>
  resolve(root: string | undefined, trusted?: boolean): Promise<ProjectTrustState>
  set(root: string, trusted: boolean): Promise<ProjectTrustState>
  seedKnownRoots(roots: string[]): Promise<void>
  isTrusted(root?: string): Promise<boolean>
}

function asTrustMap(v: unknown): Record<string, ProjectTrustState> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
  const out: Record<string, ProjectTrustState> = {}
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if ((val === 'trusted' || val === 'declined') && k) out[k] = val
  }
  return out
}

export function createProjectTrust(
  storage: ProjectTrustStorage,
  platform: NodeJS.Platform = process.platform,
): ProjectTrust {
  async function read(): Promise<Record<string, ProjectTrustState>> {
    return asTrustMap(await storage.get(PROJECT_TRUST_KEY).catch(() => null))
  }
  function lookup(map: Record<string, ProjectTrustState>, root: string): ProjectTrustState | undefined {
    const resolved = resolve(root)
    for (const [k, v] of Object.entries(map)) if (samePath(k, resolved, platform)) return v
    return undefined
  }
  async function write(root: string, value: ProjectTrustState): Promise<ProjectTrustState> {
    const resolved = resolve(root)
    const map = await read()
    for (const k of Object.keys(map)) if (samePath(k, resolved, platform)) delete map[k]
    map[resolved] = value
    await storage.set(PROJECT_TRUST_KEY, map)
    return value
  }
  async function seedKnownRoots(roots: string[]): Promise<void> {
    if ((await storage.get(PROJECT_TRUST_SEEDED_KEY).catch(() => null)) === true) return
    const map = await read()
    for (const root of roots) {
      if (!root?.trim() || lookup(map, root) !== undefined) continue
      map[resolve(root)] = 'trusted'
    }
    await storage.set(PROJECT_TRUST_KEY, map)
    await storage.set(PROJECT_TRUST_SEEDED_KEY, true)
  }
  return {
    seedKnownRoots,
    async state(root, knownRoots = []) {
      await seedKnownRoots(knownRoots)
      if (!root?.trim()) return 'ask'
      return lookup(await read(), root) ?? 'ask'
    },
    async set(root, trusted) {
      return write(root, trusted ? 'trusted' : 'declined')
    },
    async resolve(root, trusted) {
      if (trusted === undefined) return this.state(root)
      if (!root?.trim()) return 'ask'
      return write(root, trusted ? 'trusted' : 'declined')
    },
    async isTrusted(root) {
      return !!root && (await this.state(root)) === 'trusted'
    },
  }
}
