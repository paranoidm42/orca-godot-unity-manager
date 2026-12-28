import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { detectEngines, parseProjectEngines, pickEngine, PROJECT_ENGINES_KEY, type EngineId } from './engines/engine.ts'
import type { PickFileKind, ProjectEntry, ProjectResolution } from './protocol'
export type { PickFileKind }
import { findLabel, isHidden, normalizePath, parseLabels, parsePaths, samePath, HIDDEN_KEY, LABELS_KEY } from './projectRegistry.ts'

export type Run = (cmd: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>

export interface PickerStorage {
  get(key: string): Promise<unknown>
  set(key: string, value: any): Promise<unknown>
  delete(key: string): Promise<unknown>
}

const SELECTED_KEY = 'selectedProject'
const RECENT_KEY = 'recentProjects'
const LEGACY_KEY = 'lastGodotProject'
const MAX_RECENT = 8

function folderName(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, '')
  const idx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed
}

export function hasProjectFile(folder: string): boolean {
  return detectEngines(folder).length > 0
}
// Walks up from folder to a `.git` file whose gitdir is `<main>/.git/worktrees/<id>`
// (a linked worktree). Returns main joined with the subfolder below the worktree
// root, else undefined (main checkout, submodule, or no git repo). No git run.
export function mainWorktreePath(folder: string): string | undefined {
  const start = resolve(folder)
  let dir = start
  for (;;) {
    const gitPath = join(dir, '.git')
    if (existsSync(gitPath)) {
      let isFile = false
      try { isFile = statSync(gitPath).isFile() } catch { return undefined }
      if (!isFile) return undefined
      let content = ''
      try { content = readFileSync(gitPath, 'utf8') } catch { return undefined }
      const line = content.split('\n').map((l) => l.replace(/\r$/, '')).find((l) => l.startsWith('gitdir:'))
      if (line === undefined) return undefined
      const raw = line.slice('gitdir:'.length).trim()
      if (raw === '') return undefined
      const gitdir = isAbsolute(raw) ? resolve(raw) : resolve(dir, raw)
      const worktreesDir = dirname(gitdir)
      if (basename(worktreesDir) !== 'worktrees') return undefined
      const gitDir = dirname(worktreesDir)
      if (basename(gitDir) !== '.git') return undefined
      const main = dirname(gitDir)
      const sub = relative(dir, start)
      return sub === '' || sub === '.' ? main : join(main, sub)
    }
    const parent = dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

function mainPathFor(folder: string): string | undefined {
  const main = mainWorktreePath(folder)
  return main !== undefined && hasProjectFile(main) ? main : undefined
}

function engineFor(folder: string, stored: Record<string, EngineId>, platform: string): EngineId | null {
  const detected = detectEngines(folder)
  const key = Object.keys(stored).find((k) => samePath(k, folder, platform as NodeJS.Platform))
  return pickEngine(detected, key ? stored[key] : undefined)
}

interface WorktreeInfo {
  path: string
  branch: string
}

function parseWorktreePorcelain(stdout: string): WorktreeInfo[] {
  const result: WorktreeInfo[] = []
  let currentPath: string | null = null
  let currentBranch = ''
  const flush = () => {
    if (currentPath !== null) {
      result.push({ path: currentPath, branch: currentBranch })
    }
    currentPath = null
    currentBranch = ''
  }
  for (const raw of stdout.split('\n')) {
    const line = raw.replace(/\r$/, '')
    if (line.startsWith('worktree ')) {
      flush()
      currentPath = line.slice('worktree '.length)
    } else if (line.startsWith('branch ')) {
      const ref = line.slice('branch '.length)
      if (ref.startsWith('refs/heads/')) {
        currentBranch = ref.slice('refs/heads/'.length)
      } else {
        currentBranch = ref
      }
    } else if (line === '') {
      flush()
    }
  }
  flush()
  return result
}

export async function activeProject(storage: PickerStorage, configuredRoot: string): Promise<string> {
  let active = ''
  const storedSelected = await storage.get(SELECTED_KEY)
  if (typeof storedSelected === 'string' && storedSelected.length > 0) {
    if (existsSync(storedSelected)) {
      active = storedSelected
    } else {
      await storage.delete(SELECTED_KEY)
    }
  }
  if (active === '') {
    const legacy = await storage.get(LEGACY_KEY)
    if (typeof legacy === 'string' && legacy.length > 0 && hasProjectFile(legacy)) {
      active = legacy
    }
  }
  if (active === '' && configuredRoot !== '' && existsSync(configuredRoot)) {
    active = configuredRoot
  }
  return active
}

export async function resolvePicked(
  storage: PickerStorage,
  run: Run,
  configuredRoot: string
): Promise<ProjectResolution> {
  const platform = process.platform

  const active = await activeProject(storage, configuredRoot)

  const storedEngines = parseProjectEngines(await storage.get(PROJECT_ENGINES_KEY))
  const entries: ProjectEntry[] = []

  if (active !== '') {
    let subfolder = ''
    const topResult = await run('git', ['-C', active, 'rev-parse', '--show-toplevel'])
    if (topResult.code === 0) {
      const toplevel = topResult.stdout.trim()
      if (toplevel !== '') {
        const rel = relative(toplevel, active)
        if (rel !== '' && rel !== '.') {
          subfolder = rel
        }
      }
    }

    const wtResult = await run('git', ['-C', active, 'worktree', 'list', '--porcelain'])
    if (wtResult.code === 0) {
      const worktrees = parseWorktreePorcelain(wtResult.stdout)
      for (const wt of worktrees) {
        const target = subfolder === '' ? wt.path : join(wt.path, subfolder)
        if (!existsSync(target)) {
          continue
        }
        entries.push({
          path: resolve(target),
          label: folderName(wt.path),
          branch: wt.branch,
          source: 'worktree',
          active: false,
          hasProjectFile: hasProjectFile(target), engine: engineFor(target, storedEngines, platform),
          mainPath: mainPathFor(target),
        })
      }
    }
  }

  const storedRecent = await storage.get(RECENT_KEY)
  if (Array.isArray(storedRecent)) {
    for (const item of storedRecent) {
      if (typeof item !== 'string' || item.length === 0) {
        continue
      }
      if (!existsSync(item)) {
        continue
      }
      const already = entries.some((e) => samePath(e.path, item, platform))
      if (already) {
        continue
      }
      entries.push({
        path: item,
        label: folderName(item),
        branch: '',
        source: 'recent',
        active: false,
        hasProjectFile: hasProjectFile(item), engine: engineFor(item, storedEngines, platform),
        mainPath: mainPathFor(item),
      })
    }
  }

  if (active !== '') {
    const already = entries.some((e) => samePath(e.path, active, platform))
    if (!already) {
      entries.push({
        path: active,
        label: folderName(active),
        branch: '',
        source: 'configured',
        active: false,
        hasProjectFile: hasProjectFile(active), engine: engineFor(active, storedEngines, platform),
        mainPath: mainPathFor(active),
      })
    }
  }

  // Add the main counterpart of any linked-worktree entry that is not already
  // listed (hidden mains are filtered out with the rest below).
  for (const entry of [...entries]) {
    if (entry.mainPath === undefined) continue
    if (entries.some((e) => samePath(e.path, entry.mainPath as string, platform))) continue
    if (!existsSync(entry.mainPath)) continue
    entries.push({
      path: entry.mainPath,
      label: folderName(entry.mainPath),
      branch: '',
      source: 'recent',
      active: false,
      hasProjectFile: hasProjectFile(entry.mainPath), engine: engineFor(entry.mainPath, storedEngines, platform),
    })
  }

  const deduped: ProjectEntry[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    const key = normalizePath(entry.path, platform)
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    deduped.push(entry)
  }

  const labels = parseLabels(await storage.get(LABELS_KEY))
  const hidden = parsePaths(await storage.get(HIDDEN_KEY))
  const visible = deduped.filter((e) => !isHidden(hidden, e.path, platform))
  for (const entry of visible) {
    const custom = findLabel(labels, entry.path, platform)
    if (custom !== undefined) entry.label = custom
  }

  let branch = ''
  for (const entry of visible) {
    if (active !== '' && samePath(entry.path, active, platform)) {
      entry.active = true
      branch = entry.branch
    } else {
      entry.active = false
    }
  }

  return {
    projects: visible,
    activePath: active,
    branch,
  }
}

export async function rememberProject(storage: PickerStorage, path: string, engine?: EngineId): Promise<void> {
  const resolved = resolve(path)
  await storage.set(SELECTED_KEY, resolved)
  if (engine === 'godot' || engine === 'unity') {
    const prev = parseProjectEngines(await storage.get(PROJECT_ENGINES_KEY))
    prev[resolved] = engine
    await storage.set(PROJECT_ENGINES_KEY, prev)
  }

  const storedRecent = await storage.get(RECENT_KEY)
  const next: string[] = [resolved]
  if (Array.isArray(storedRecent)) {
    for (const item of storedRecent) {
      if (typeof item !== 'string' || item.length === 0) {
        continue
      }
      if (samePath(item, resolved, process.platform)) {
        continue
      }
      next.push(item)
      if (next.length >= MAX_RECENT) {
        break
      }
    }
  }
  await storage.set(RECENT_KEY, next)

  const main = mainWorktreePath(resolved)
  const hidden = parsePaths(await storage.get(HIDDEN_KEY)).filter(
    (p) => !samePath(p, resolved, process.platform) && (main === undefined || !samePath(p, main, process.platform))
  )
  await storage.set(HIDDEN_KEY, hidden)
}

export async function pickFolder(
  run: Run,
  platform: NodeJS.Platform = process.platform
): Promise<{ ok: boolean; path: string; message: string }> {
  if (platform === 'win32') {
    const script = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      'Add-Type -AssemblyName System.Windows.Forms',
      '$owner = New-Object System.Windows.Forms.Form',
      '$owner.TopMost = $true',
      '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
      '$dialog.Description = "Choose a project folder"',
      '$result = $dialog.ShowDialog($owner)',
      'if ($result -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dialog.SelectedPath }',
    ].join('; ')
    const exe = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
    const result = await run(exe, ['-NoProfile', '-STA', '-Command', script])
    return interpret(result)
  }

  if (platform === 'darwin') {
    const result = await run('osascript', [
      '-e',
      'POSIX path of (choose folder with prompt "Choose a project folder")',
    ])
    return interpret(result)
  }

  const zenity = await run('zenity', [
    '--file-selection',
    '--directory',
    '--title=Choose a project folder',
  ])
  const zenityMissing = zenity.code !== 0 && zenity.code !== 1
  if (zenityMissing) {
    const kdialog = await run('kdialog', ['--getexistingdirectory', '.'])
    return interpret(kdialog)
  }
  return interpret(zenity)
}

// Fixed table only: titles/filters go into a PowerShell string, never user input.
// zenityFilter/glob are null for executable kinds: on macOS/Linux they have no
// .exe, so no file filter there (the *.exe filter applies on win32 only).
export const PICK_FILE_KINDS: Record<PickFileKind, { title: string; filter: string; zenityFilter: string | null; glob: string | null }> = {
  unitypackage: {
    title: 'Choose a .unitypackage file',
    filter: 'Unity packages (*.unitypackage)|*.unitypackage|All files (*.*)|*.*',
    zenityFilter: 'Unity packages | *.unitypackage',
    glob: '*.unitypackage',
  },
  godot: {
    title: 'Choose the Godot executable',
    filter: 'Godot executable (*.exe)|*.exe|All files (*.*)|*.*',
    zenityFilter: null,
    glob: null,
  },
  adb: {
    title: 'Choose the adb executable',
    filter: 'adb executable (*.exe)|*.exe|All files (*.*)|*.*',
    zenityFilter: null,
    glob: null,
  },
  scrcpy: {
    title: 'Choose the scrcpy executable',
    filter: 'scrcpy executable (*.exe)|*.exe|All files (*.*)|*.*',
    zenityFilter: null,
    glob: null,
  },
}

export async function pickFile(
  run: Run,
  kind: PickFileKind = 'unitypackage',
  platform: NodeJS.Platform = process.platform
): Promise<{ ok: boolean; path: string; message: string }> {
  const spec = PICK_FILE_KINDS[kind]
  const title = spec.title
  const filter = spec.filter
  if (platform === 'win32') {
    const script = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      'Add-Type -AssemblyName System.Windows.Forms',
      '$owner = New-Object System.Windows.Forms.Form',
      '$owner.TopMost = $true',
      '$dialog = New-Object System.Windows.Forms.OpenFileDialog',
      `$dialog.Title = "${title}"`,
      `$dialog.Filter = "${filter}"`,
      '$result = $dialog.ShowDialog($owner)',
      'if ($result -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dialog.FileName }',
    ].join('; ')
    const exe = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
    const result = await run(exe, ['-NoProfile', '-STA', '-Command', script])
    return interpret(result, 'file')
  }

  if (platform === 'darwin') {
    const result = await run('osascript', [
      '-e',
      `POSIX path of (choose file with prompt "${title}")`,
    ])
    return interpret(result, 'file')
  }

  const zenityArgs = ['--file-selection', `--title=${title}`]
  if (spec.zenityFilter !== null) zenityArgs.push(`--file-filter=${spec.zenityFilter}`)
  const zenity = await run('zenity', zenityArgs)
  const zenityMissing = zenity.code !== 0 && zenity.code !== 1
  if (zenityMissing) {
    const kdialogArgs = ['--getopenfilename', '.']
    if (spec.glob !== null) kdialogArgs.push(spec.glob)
    const kdialog = await run('kdialog', kdialogArgs)
    return interpret(kdialog, 'file')
  }
  return interpret(zenity, 'file')
}

function interpret(result: { code: number; stdout: string; stderr: string }, kind: 'folder' | 'file' = 'folder'): {
  ok: boolean
  path: string
  message: string
} {
  const trimmed = result.stdout.trim()
  if (trimmed !== '') {
    return { ok: true, path: trimmed, message: trimmed }
  }
  if (result.code === 0 || result.code === 1) {
    return { ok: false, path: '', message: kind === 'file' ? 'No file chosen.' : 'No folder chosen.' }
  }
  return { ok: false, path: '', message: 'No folder dialog available; type the path instead.' }
}
