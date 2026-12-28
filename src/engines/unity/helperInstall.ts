import { lstatSync, mkdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const HELPER_PACKAGE = 'com.orcaplugins.unitybuilder'
export const HELPER_FILES = ['package.json', 'package.json.meta', 'Editor.meta', 'Editor/BuildCommand.cs', 'Editor/BuildCommand.cs.meta', 'Editor/OrcaUnityBuilder.Editor.asmdef', 'Editor/OrcaUnityBuilder.Editor.asmdef.meta'] as const

export function helperDir(root: string): string {
  return join(root, 'Packages', HELPER_PACKAGE)
}

export function helperSourceDir(): string {
  return fileURLToPath(new URL('../../../unity/com.orcaplugins.unitybuilder/', import.meta.url))
}

export function helperState(root: string): 'absent' | 'ours' | 'foreign' {
  const dir = helperDir(root)
  let stat
  try {
    stat = lstatSync(dir)
  } catch (error) {
    if (isENOENT(error)) return 'absent'
    return 'foreign'
  }

  if (stat.isSymbolicLink() || !stat.isDirectory()) return 'foreign'

  let text: string
  try {
    text = readFileSync(join(dir, 'package.json'), 'utf8')
  } catch {
    return 'foreign'
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    return 'foreign'
  }

  if (typeof parsed !== 'object' || parsed === null) return 'foreign'
  return (parsed as { name?: unknown }).name === HELPER_PACKAGE ? 'ours' : 'foreign'
}

export function installHelper(root: string, sourceDir = helperSourceDir()): { ok: boolean; message: string; changed: boolean } {
  const packagesDir = join(root, 'Packages')
  let packagesStat
  try {
    packagesStat = lstatSync(packagesDir)
  } catch (error) {
    if (isENOENT(error)) return { ok: false, message: 'This folder has no Packages/ folder; is it a Unity project?', changed: false }
    return { ok: false, message: `Could not check Packages folder: ${errorMessage(error)}`, changed: false }
  }

  if (packagesStat.isSymbolicLink() || !packagesStat.isDirectory()) {
    return { ok: false, message: 'This folder has no Packages/ folder; is it a Unity project?', changed: false }
  }

  const dir = helperDir(root)
  if (helperState(root) === 'foreign') {
    return { ok: false, message: `${dir} exists but is not Unity Builder's helper; it was not changed.`, changed: false }
  }

  let changed = false
  try {
    mkdirSync(dir, { recursive: true })
    const editorDir = join(dir, 'Editor')
    mkdirSync(editorDir, { recursive: true })

    const editorStat = lstatSync(editorDir)
    if (editorStat.isSymbolicLink() || !editorStat.isDirectory()) {
      return { ok: false, message: `Could not install build helper: ${editorDir} is not a directory.`, changed }
    }

    for (const file of HELPER_FILES) {
      const sourcePath = join(sourceDir, file)
      let source: Buffer
      try {
        source = readFileSync(sourcePath)
      } catch (error) {
        return { ok: false, message: `Could not read helper file ${file}: ${errorMessage(error)}`, changed }
      }

      const dest = join(dir, file)
      let destStat
      try {
        destStat = lstatSync(dest)
      } catch (error) {
        if (isENOENT(error)) {
          try {
            writeFileSync(dest, source)
          } catch (writeError) {
            return { ok: false, message: `Could not write ${dest}: ${errorMessage(writeError)}`, changed }
          }
          changed = true
          continue
        }
        return { ok: false, message: `Could not inspect ${dest}: ${errorMessage(error)}`, changed }
      }

      if (file.endsWith('.meta')) continue

      if (destStat.isFile() && !destStat.isSymbolicLink()) {
        let current: Buffer
        try {
          current = readFileSync(dest)
        } catch (error) {
          return { ok: false, message: `Could not read ${dest}: ${errorMessage(error)}`, changed }
        }

        if (current.equals(source)) continue

        try {
          writeFileSync(dest, source)
        } catch (error) {
          return { ok: false, message: `Could not write ${dest}: ${errorMessage(error)}`, changed }
        }
        changed = true
      } else {
        return { ok: false, message: `Could not install build helper: ${dest} exists and is not a regular file.`, changed }
      }
    }

    return { ok: true, message: changed ? `Build helper added to ${dir}.` : 'Build helper is up to date.', changed }
  } catch (error) {
    return { ok: false, message: `Could not install build helper: ${errorMessage(error)}`, changed }
  }
}

export function removeHelper(root: string): { ok: boolean; message: string } {
  const dir = helperDir(root)
  const state = helperState(root)

  if (state === 'absent') return { ok: true, message: 'Build helper is not installed.' }
  if (state === 'foreign') {
    return { ok: false, message: `${dir} exists but is not Unity Builder's helper; it was not changed.` }
  }

  let message = 'Build helper removed. Unity updates Packages/packages-lock.json the next time the project opens.'

  try {
    // A symlinked Editor/ would make the unlinks below delete files outside the project.
    const editorLink = (() => { try { return lstatSync(join(dir, 'Editor')).isSymbolicLink() } catch { return false } })()
    if (editorLink) return { ok: false, message: `${join(dir, 'Editor')} is a link; remove the helper by hand.` }
    const files = [...HELPER_FILES].reverse()
    for (const file of files) {
      const path = join(dir, file)
      let stat
      try {
        stat = lstatSync(path)
      } catch (error) {
        if (isENOENT(error)) continue
        throw error
      }

      if (stat.isFile() && !stat.isSymbolicLink()) {
        try {
          unlinkSync(path)
        } catch (error) {
          if (isENOENT(error)) continue
          throw error
        }
      }
    }

    const editorDir = join(dir, 'Editor')
    try {
      rmdirSync(editorDir)
    } catch (error) {
      if (!isENOENT(error)) {
        if (!hasCode(error, 'ENOTEMPTY')) throw error
        message += ` Other files remain in ${editorDir}, so the folder was kept.`
      }
    }

    try {
      rmdirSync(dir)
    } catch (error) {
      if (!isENOENT(error)) {
        if (!hasCode(error, 'ENOTEMPTY')) throw error
        message += ` Other files remain in ${dir}, so the folder was kept.`
      }
    }

    return { ok: true, message }
  } catch (error) {
    return { ok: false, message: `Could not remove build helper: ${errorMessage(error)}` }
  }
}

function hasCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === code
}

function isENOENT(error: unknown): boolean {
  return hasCode(error, 'ENOENT')
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
