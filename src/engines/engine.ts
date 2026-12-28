import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export type EngineId = 'godot' | 'unity'

export interface EngineFs {
  exists(path: string): boolean
  /** Entry names, or [] when the folder cannot be read. */
  listDir(path: string): string[]
}

const nodeFs: EngineFs = {
  exists: existsSync,
  listDir(path) { try { return readdirSync(path) } catch { return [] } },
}

export interface EngineSuggestion {
  path: string
  engine: EngineId
  engines: EngineId[]
}

const isEngineId = (v: unknown): v is EngineId => v === 'godot' || v === 'unity'

export const ENGINE_DETECTORS: Record<EngineId, (root: string, fs: EngineFs) => boolean> = {
  godot: (root, fs) => fs.exists(join(root, 'project.godot')),
  unity: (root, fs) => fs.exists(join(root, 'ProjectSettings', 'ProjectVersion.txt')) && fs.exists(join(root, 'Assets')),
}

export function detectEngines(root: string, fs: EngineFs = nodeFs): EngineId[] {
  if (!root) return []
  return (Object.keys(ENGINE_DETECTORS) as EngineId[]).filter((id) => ENGINE_DETECTORS[id](root, fs))
}

/** Projects one level below a folder that is not a project itself. */
export function suggestRoots(root: string, fs: EngineFs = nodeFs): EngineSuggestion[] {
  return fs.listDir(root).flatMap((name) => {
    const path = join(root, name)
    const engines = detectEngines(path, fs)
    return engines.length > 0 ? [{ path, engine: engines[0], engines }] : []
  })
}

export function parseProjectEngines(raw: unknown): Record<string, EngineId> {
  const out: Record<string, EngineId> = {}
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (isEngineId(v)) out[k] = v
    }
  }
  return out
}

export function pickEngine(detected: EngineId[], stored?: unknown): EngineId | null {
  if (isEngineId(stored) && detected.includes(stored)) return stored
  return detected.length === 1 ? detected[0] : null
}

export const PROJECT_ENGINES_KEY = 'projectEngines'
