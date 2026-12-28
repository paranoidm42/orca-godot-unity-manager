import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export type EditorDescriptorMode = 'batchmode' | 'other'

/** Public view of `<root>/Library/Pipeline/.unity-pipeline-port`; the eval token is never copied out. */
export interface EditorDescriptor {
  pid: number
  mode: EditorDescriptorMode
  lastHeartbeat: string | number | null
}

export function editorDescriptorPath(root: string): string {
  return join(root, 'Library', 'Pipeline', '.unity-pipeline-port')
}

export function parseEditorDescriptor(text: string | null): EditorDescriptor | null {
  if (!text) return null
  let raw: unknown
  try { raw = JSON.parse(text) } catch { return null }
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const pid = typeof o.pid === 'number' && Number.isInteger(o.pid) && o.pid > 0 ? o.pid : null
  if (pid === null || typeof o.mode !== 'string') return null
  const hb = o.lastHeartbeat
  // Whatever a windowed Editor calls itself, only 'batchmode' is ours to close.
  return { pid, mode: o.mode === 'batchmode' ? 'batchmode' : 'other', lastHeartbeat: typeof hb === 'string' || typeof hb === 'number' ? hb : null }
}

export function readEditorDescriptor(
  root: string,
  readText: (path: string) => string | null = (p) => { try { return readFileSync(p, 'utf8') } catch { return null } },
): EditorDescriptor | null {
  return parseEditorDescriptor(readText(editorDescriptorPath(root)))
}
