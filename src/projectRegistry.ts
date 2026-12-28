import { resolve } from 'node:path'
import type { PickerStorage } from './projectPicker'

export const SELECTED_KEY = 'selectedProject'
export const RECENT_KEY = 'recentProjects'
export const LABELS_KEY = 'projectLabels'
export const HIDDEN_KEY = 'hiddenProjects'
export const MAX_LABEL_LENGTH = 60

export function normalizePath(p: string, platform: NodeJS.Platform): string {
  const r = resolve(p)
  return platform === 'win32' ? r.toLowerCase() : r
}

export function samePath(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  return normalizePath(a, platform) === normalizePath(b, platform)
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : []
}

function asLabelMap(v: unknown): Record<string, string> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
  const out: Record<string, string> = {}
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (typeof val === 'string' && val.length > 0) out[k] = val
  }
  return out
}

export function findLabel(labels: Record<string, string>, path: string, platform: NodeJS.Platform = process.platform): string | undefined {
  for (const [k, v] of Object.entries(labels)) {
    if (samePath(k, path, platform)) return v
  }
  return undefined
}

export function isHidden(hidden: string[], path: string, platform: NodeJS.Platform = process.platform): boolean {
  return hidden.some((h) => samePath(h, path, platform))
}

export interface ProjectRegistry {
  rename(path: string, name: string): Promise<void>
  forget(path: string): Promise<void>
}

export function createProjectRegistry(storage: PickerStorage, platform: NodeJS.Platform = process.platform): ProjectRegistry {
  return {
    async rename(path, name) {
      const resolved = resolve(path)
      const label = name.trim().slice(0, MAX_LABEL_LENGTH)
      const labels = asLabelMap(await storage.get(LABELS_KEY))
      for (const k of Object.keys(labels)) {
        if (samePath(k, resolved, platform)) delete labels[k]
      }
      if (label !== '') labels[resolved] = label
      await storage.set(LABELS_KEY, labels)
    },
    async forget(path) {
      const resolved = resolve(path)
      const recent = asStringArray(await storage.get(RECENT_KEY)).filter((p) => !samePath(p, resolved, platform))
      await storage.set(RECENT_KEY, recent)
      const selected = await storage.get(SELECTED_KEY)
      if (typeof selected === 'string' && samePath(selected, resolved, platform)) {
        await storage.delete(SELECTED_KEY)
      }
      const hidden = asStringArray(await storage.get(HIDDEN_KEY))
      if (!isHidden(hidden, resolved, platform)) hidden.push(resolved)
      await storage.set(HIDDEN_KEY, hidden)
    },
  }
}

export { asLabelMap as parseLabels, asStringArray as parsePaths }
