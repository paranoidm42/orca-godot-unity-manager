import { existsSync, lstatSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { detectEngines } from './engines/engine.ts'

export interface TrashResult { ok: boolean; message: string }
export type TrashExec = (file: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number) => Promise<{ code: number; stdout: string; stderr: string }>
export interface TrashMirrorList { installed?: boolean; mirrors: Array<{ name: string; localPath: string }>; message?: string }
export interface ProjectTrashDeps {
  godotBlocker: () => string | null
  unityLockHeld?: (path: string) => boolean
  mirrors: { list: () => Promise<TrashMirrorList>; remove: (name: string) => Promise<{ ok: boolean; message: string }> }
  registry: { forget: (path: string) => Promise<void> }
  exec?: TrashExec
  platform?: NodeJS.Platform
  home?: string
  env?: NodeJS.ProcessEnv
}

const norm = (p: string, platform: string) => {
  const r = path.resolve(p)
  return platform === 'win32' ? r.toLowerCase() : r
}

function hasNestedWorktreeGitFile(root: string): boolean {
  const stack = [root]
  while (stack.length) {
    const dir = stack.pop() as string
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return true }
    for (const e of entries) {
      const full = path.join(dir, e.name)
      if (e.name === '.git' && e.isFile()) return true
      if (e.isDirectory() && !e.isSymbolicLink()) stack.push(full)
    }
  }
  return false
}

export function trashCommand(platform: string, target: string, env: NodeJS.ProcessEnv): { file: string; args: string[]; env: NodeJS.ProcessEnv } {
  const e = { ...env, GB_TRASH_PATH: target }
  if (platform === 'win32') return {
    file: env.SystemRoot ? path.join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-Command', [
      "$ErrorActionPreference = 'Stop'",
      'if ($env:GB_TRASH_PATH.StartsWith("\\\\") -or ([IO.DriveInfo][IO.Path]::GetPathRoot($env:GB_TRASH_PATH)).DriveType -ne "Fixed") { [Console]::Error.WriteLine("This drive has no Recycle Bin."); exit 3 }',
      'Add-Type -AssemblyName Microsoft.VisualBasic',
      // AllDialogs: Windows asks first when a folder is too big for the bin instead of deleting it for good.
      "[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($env:GB_TRASH_PATH, 'AllDialogs', 'SendToRecycleBin')",
    ].join('; ')],
    env: e,
  }
  if (platform === 'darwin') return {
    file: 'osascript',
    args: ['-e', 'tell application "Finder" to delete (POSIX file (system attribute "GB_TRASH_PATH"))'],
    env: e,
  }
  return { file: 'gio', args: ['trash', '--', target], env: e }
}

export function createProjectTrash(deps: ProjectTrashDeps) {
  const platform = deps.platform ?? process.platform
  const home = deps.home ?? homedir()
  const env = deps.env ?? process.env
  const exec = deps.exec

  async function trash(input: { path: string; confirm: string }): Promise<TrashResult> {
    const fail = (message: string): TrashResult => ({ ok: false, message })
    const raw = (input?.path ?? '').trim()
    if (!raw) return fail('Project path is required.')
    const resolved = path.resolve(raw)
    const folderName = path.basename(resolved)
    if (!folderName || (input?.confirm ?? '') !== folderName) {
      return fail(`Type the folder name "${folderName}" to confirm moving it to trash.`)
    }
    let st
    try { st = lstatSync(resolved) } catch { return fail('Project folder does not exist.') }
    if (st.isSymbolicLink()) return fail('Refusing to trash a symlink.')
    if (!st.isDirectory()) return fail('Project path is not a folder.')
    if (detectEngines(resolved).length === 0) return fail('Folder has no project.godot or Unity project (ProjectSettings/ProjectVersion.txt + Assets/); refusing to trash it.')

    const nTarget = norm(resolved, platform)
    const nHome = norm(home, platform)
    if (nTarget === norm(path.parse(resolved).root, platform)) return fail('Refusing to trash a drive root.')
    if (nTarget === nHome) return fail('Refusing to trash your home folder.')
    if (nHome.startsWith(nTarget + path.sep)) return fail('Refusing to trash a folder that contains your home folder.')

    if (deps.unityLockHeld?.(resolved)) return fail('Unity Editor is running for this project; close it before moving this project to trash.')
    const blocker = deps.godotBlocker()
    if (blocker) return fail(`Stop ${blocker} before moving this project to trash.`)

    if (hasNestedWorktreeGitFile(resolved)) {
      return fail('Project contains a linked git worktree (.git file); refusing to trash it.')
    }

    try {
      if (readdirSync(path.join(resolved, '.git', 'worktrees')).length) return fail('Other git worktrees depend on this repository; remove them first.')
    } catch { /* no linked worktrees */ }

    let list: TrashMirrorList
    try { list = await deps.mirrors.list() } catch (e) {
      return fail(`Could not read mirrors; nothing was trashed. ${e instanceof Error ? e.message : String(e)}`)
    }
    if (list?.installed && list.message) return fail(`Could not read mirrors; nothing was trashed. ${list.message}`)
    if (!Array.isArray(list?.mirrors)) return fail('Could not read mirrors; nothing was trashed.')
    // Deleting inside a synced folder would delete the files on the server too.
    const overlapping = list.mirrors.find((m) => {
      const local = m.localPath ? norm(m.localPath, platform) : ''
      return local !== '' && local !== nTarget && (local.startsWith(nTarget + path.sep) || nTarget.startsWith(local + path.sep))
    })
    if (overlapping) return fail(`This folder overlaps the synced folder of mirror "${overlapping.name}"; remove that mirror first.`)
    for (const m of list.mirrors) {
      if (m.localPath && norm(m.localPath, platform) === nTarget) {
        const removed = await deps.mirrors.remove(m.name)
        if (!removed?.ok) return fail(`Could not remove mirror "${m.name}"; nothing was trashed. ${removed?.message ?? ''}`.trim())
      }
    }

    if (!exec) return fail('Trash command is not available; nothing was trashed.')
    const cmd = trashCommand(platform, resolved, env)
    let res
    try { res = await exec(cmd.file, cmd.args, cmd.env, 300000) } catch (e) {
      return fail(`Could not move project to trash: ${e instanceof Error ? e.message : String(e)}`)
    }
    if (!res || res.code !== 0) {
      const detail = (res?.stderr || res?.stdout || '').trim()
      return fail(`Could not move project to trash.${detail ? ` ${detail}` : ''}`)
    }
    if (existsSync(resolved)) return fail('The folder is still there; it was not moved to trash.')
    await deps.registry.forget(resolved)
    return { ok: true, message: `Moved "${folderName}" to trash.` }
  }
  return { trash }
}
