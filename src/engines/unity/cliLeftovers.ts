import { lstatSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

export const CLI_LEFTOVER_RE = /^UnityCliTemp-[0-9a-f]{32}(\.meta)?$/

/**
 * Removes leftovers an interrupted Unity CLI run leaves in Assets/Editor:
 * `UnityCliTemp-<32 hex>` and its `.meta`. Only real files/folders directly
 * in that folder are deleted; links are never followed or removed, and a
 * missing folder is fine. Returns the removed entry names.
 */
export function removeCliLeftovers(root: string): string[] {
  const dir = join(root, 'Assets', 'Editor')
  let names: string[]
  try {
    if (lstatSync(dir).isSymbolicLink()) return []
    names = readdirSync(dir)
  } catch {
    return []
  }
  const removed: string[] = []
  for (const name of names) {
    if (!CLI_LEFTOVER_RE.test(name)) continue
    const target = join(dir, name)
    try {
      const stat = lstatSync(target)
      if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) continue
      rmSync(target, { recursive: stat.isDirectory(), force: true })
      removed.push(name)
    } catch { /* leave it; a later run retries */ }
  }
  return removed.sort()
}
