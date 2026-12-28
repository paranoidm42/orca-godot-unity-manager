import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'

export interface ImportCacheStorage {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
}

export interface ImportCacheFileStat {
  isDirectory: boolean
  isFile: boolean
  size: number
  mtimeMs: number
}

export interface ImportCacheDirent {
  name: string
  isDirectory(): boolean
  isFile(): boolean
}

export interface ImportCacheFs {
  readdir(dir: string): Promise<Array<string | ImportCacheDirent>>
  stat(file: string): Promise<ImportCacheFileStat>
  readFile(file: string): Promise<string>
}

export interface ImportScan {
  inputs: string
  all: string
}

export interface ImportCache {
  scan(root: string, exe: string): Promise<ImportScan>
  needsImport(root: string, exe: string): Promise<boolean>
  record(root: string, exe: string, before: ImportScan | string): Promise<boolean>
}

const defaultFs: ImportCacheFs = {
  async readdir(dir) {
    return readdir(dir, { withFileTypes: true })
  },
  async stat(file) {
    const s = await stat(file)
    return { isDirectory: s.isDirectory(), isFile: s.isFile(), size: s.size, mtimeMs: s.mtimeMs }
  },
  async readFile(file) {
    return readFile(file, 'utf8')
  },
}

const GD_KEY_LINES = ['class_name', 'extends', '@icon']
const IGNORED_DIRS = new Set(['node_modules'])
const IGNORED_EXTS = new Set([
  '.md', '.txt', '.log', '.py', '.ts', '.js', '.mjs', '.map', '.sh', '.ps1', '.bat',
  '.html', '.yml', '.yaml', '.lock', '.java', '.kt', '.gradle', '.translation',
])
const CONTENT_EXTS = new Set(['.gd', '.tscn', '.tres'])
const CONCURRENCY = 32

function isSkippedDirName(name: string): boolean {
  return name.startsWith('.') || IGNORED_DIRS.has(name)
}

function extOf(rel: string): string {
  const dot = rel.lastIndexOf('.')
  return dot === -1 ? '' : rel.slice(dot).toLowerCase()
}

function gdKeyLines(content: string): string[] {
  const lines: string[] = []
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim()
    for (const key of GD_KEY_LINES) {
      if (line === key || line.startsWith(`${key} `) || line.startsWith(`${key}\t`) || line.startsWith(`${key}(`)) {
        lines.push(line)
        break
      }
    }
  }
  return lines
}

function firstLine(content: string): string {
  return content.split(/\r?\n/, 1)[0] ?? ''
}

/** Bounded-concurrency runner preserving input order in the output. */
async function mapBounded<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(Math.max(limit, 1), items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i]!)
    }
  })
  await Promise.all(workers)
  return out
}

interface CollectedFile {
  rel: string
  full: string
  ext: string
  hasImportSibling: boolean
}

export function createImportCache(storage: ImportCacheStorage, fs: ImportCacheFs = defaultFs): ImportCache {
  const keyFor = (root: string): string => `importSig:${root}`

  async function collect(root: string): Promise<CollectedFile[]> {
    const files: CollectedFile[] = []

    async function walk(dir: string, isRoot: boolean): Promise<void> {
      let entries: Array<string | ImportCacheDirent>
      try {
        entries = await fs.readdir(dir)
      } catch {
        return
      }
      const names = entries.map((e) => (typeof e === 'string' ? e : e.name))
      if (!isRoot && (names.includes('.gdignore') || names.includes('project.godot'))) return
      const nameSet = new Set(names)

      const subdirs: string[] = []
      const fileEntries: Array<{ name: string; full: string }> = []
      // Classify entries; Dirents avoid a stat per entry, plain names fall back to stat.
      const classified = await mapBounded(entries, CONCURRENCY, async (entry) => {
        if (typeof entry === 'string') {
          const full = path.join(dir, entry)
          try {
            const st = await fs.stat(full)
            return { name: entry, full, isDir: st.isDirectory, isFile: st.isFile }
          } catch {
            return null
          }
        }
        return { name: entry.name, full: path.join(dir, entry.name), isDir: entry.isDirectory(), isFile: entry.isFile() }
      })
      for (const c of classified) {
        if (!c) continue
        if (c.isDir) {
          if (!isSkippedDirName(c.name)) subdirs.push(c.full)
        } else if (c.isFile) {
          fileEntries.push({ name: c.name, full: c.full })
        }
      }
      for (const f of fileEntries) {
        const rel = path.relative(root, f.full).split(path.sep).join('/')
        const ext = extOf(f.name)
        if (IGNORED_EXTS.has(ext)) continue
        files.push({ rel, full: f.full, ext, hasImportSibling: nameSet.has(`${f.name}.import`) })
      }
      await Promise.all(subdirs.map((d) => walk(d, false)))
    }

    await walk(root, true)
    files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
    return files
  }

  async function scan(root: string, exe: string): Promise<ImportScan> {
    const collected = await collect(root)

    const entries = await mapBounded(collected, CONCURRENCY, async (file): Promise<{ rel: string; inputs: string | null; all: string | null }> => {
      const { rel, ext } = file
      const isProjectFile = rel === 'project.godot'
      const isGenerated = ext === '.import' || ext === '.uid'

      let entry: string
      if (ext === '.gd' || ext === '.tscn' || ext === '.tres') {
        const content = await fs.readFile(file.full).catch(() => null)
        if (ext === '.gd') entry = `${rel}\0${content === null ? '' : gdKeyLines(content).join('\n')}\0`
        else entry = `${rel}\0${content === null ? '' : firstLine(content)}\0`
      } else if (ext === '.gdshader') {
        entry = `${rel}\0`
      } else if (isProjectFile) {
        const content = await fs.readFile(file.full).catch(() => '')
        return { rel, inputs: null, all: `${rel}\0${content}\0` }
      } else {
        const st = await fs.stat(file.full).catch(() => null)
        const stamped = st ? `${rel}\0${st.size}\0${st.mtimeMs}\0` : `${rel}\0`
        // `inputs` must not depend on the .import sibling: the import itself creates it.
        return { rel, inputs: isGenerated ? null : stamped, all: isGenerated || file.hasImportSibling ? stamped : `${rel}\0` }
      }

      return { rel, inputs: entry, all: entry }
    })

    // Deterministic: collected is sorted and mapBounded preserves order.
    const inputsHash = createHash('sha256')
    const allHash = createHash('sha256')
    const exeLine = `exe\0${exe}\0`
    inputsHash.update(exeLine)
    allHash.update(exeLine)
    for (const e of entries) {
      if (e.inputs !== null) inputsHash.update(e.inputs)
      if (e.all !== null) allHash.update(e.all)
    }
    return { inputs: inputsHash.digest('hex'), all: allHash.digest('hex') }
  }

  async function needsImport(root: string, exe: string): Promise<boolean> {
    const stored = await storage.get(keyFor(root))
    if (typeof stored !== 'string' || stored.length === 0) return true
    let importedExists = true
    try {
      const st = await fs.stat(path.join(root, '.godot', 'imported'))
      importedExists = st.isDirectory || st.isFile
    } catch {
      importedExists = false
    }
    if (!importedExists) return true
    return stored !== (await scan(root, exe)).all
  }

  async function record(root: string, exe: string, before: ImportScan | string): Promise<boolean> {
    const beforeInputs = typeof before === 'string' ? before : before.inputs
    const current = await scan(root, exe)
    // The import itself creates .import/.uid files (part of `all` but not `inputs`);
    // only trust the new signature when the inputs did not change underneath the import.
    if (current.inputs !== beforeInputs) return false
    await storage.set(keyFor(root), current.all)
    return true
  }

  return { scan, needsImport, record }
}
