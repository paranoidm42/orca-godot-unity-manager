import {
  existsSync,
  readFileSync,
  readdirSync,
  lstatSync,
  mkdirSync,
  copyFileSync,
  unlinkSync,
  writeFileSync,
  rmSync,
  realpathSync
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { closeSync, openSync } from 'node:fs'
import type {
  Platform,
  PathEnv,
  FileReader,
  DirLister,
  DirEntry,
  CommandResult,
  CommandRunner
} from './ports'
import type { SnapshotFs, FileEntry } from './saveSnapshotManager'
import type { DetectorDeps } from './toolDetector'

export function nodePathEnv(): PathEnv {
  const platform: Platform =
    process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux'

  return {
    platform,
    home: homedir(),
    env: process.env
  }
}

export const nodeFileReader: FileReader = {
  readText(path: string): string | null {
    try {
      return readFileSync(path, 'utf8')
    } catch {
      return null
    }
  },
  exists(path: string): boolean {
    return existsSync(path)
  }
}

export const nodeDirLister: DirLister = {
  listDir(path: string): DirEntry[] | null {
    try {
      return readdirSync(path, { withFileTypes: true }).map((entry) => ({
        name: entry.name,
        isDir: entry.isDirectory()
      }))
    } catch {
      return null
    }
  }
}

function walkInto(dir: string, prefix: string, out: FileEntry[]): void {
  let entries

  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }

  for (const entry of entries) {
    const fullPath = join(dir, entry.name)
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`

    let stat

    try {
      stat = lstatSync(fullPath)
    } catch {
      continue
    }

    if (entry.isSymbolicLink()) {
      out.push({
        rel,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        isSymlink: true
      })
      continue
    }

    if (entry.isDirectory()) {
      walkInto(fullPath, rel, out)
      continue
    }

    if (entry.isFile()) {
      out.push({
        rel,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        isSymlink: false
      })
    }
  }
}

export const nodeSnapshotFs: SnapshotFs = {
  walk(root: string): FileEntry[] | null {
    let rootStat

    try {
      rootStat = lstatSync(root)
    } catch {
      return null
    }

    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
      return null
    }

    const out: FileEntry[] = []
    walkInto(root, '', out)
    return out
  },

  copyFile(src: string, dst: string): void {
    mkdirSync(dirname(dst), { recursive: true })
    copyFileSync(src, dst)
  },

  removeFile(path: string): void {
    unlinkSync(path)
  },

  readText(path: string): string | null {
    try {
      return readFileSync(path, 'utf8')
    } catch {
      return null
    }
  },

  writeText(path: string, text: string): void {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text, 'utf8')
  },

  listDirs(path: string): string[] | null {
    try {
      return readdirSync(path, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
        .map((entry) => entry.name)
    } catch {
      return null
    }
  },

  removeDir(path: string): void {
    rmSync(path, { recursive: true, force: true })
  },

  realpath(path: string): string | null {
    try {
      return realpathSync.native(path)
    } catch {
      return null
    }
  }
}

export function nodeDirNames(path: string): string[] | null {
  try {
    return readdirSync(path)
  } catch {
    return null
  }
}

/** Runner for the Unity CLI port: execFile, 32 MB buffer, utf8, hidden window. */
export function nodeUnityCliRun(command: string, args: string[], timeoutMs?: number): Promise<CommandResult> {
  return new Promise((resolveRun) => {
    execFile(command, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true, timeout: timeoutMs ?? 120_000 }, (error, stdout, stderr) => {
      const err = error as (Error & { code?: unknown; killed?: boolean; signal?: string }) | null
      const timedOut = Boolean(err?.killed && err.signal === 'SIGTERM')
      const code = typeof err?.code === 'number' ? err.code : err ? -1 : 0
      resolveRun({ code, stdout: String(stdout ?? ''), stderr: `${String(stderr ?? '')}${timedOut ? 'Command timed out.' : ''}` })
    })
  })
}

/** Streaming, killable runner for long Unity builds (env carries keystore passwords, never argv). */
export function nodeUnityBuildRun(
  command: string, args: string[],
  opts: { env: Record<string, string | undefined>; onData(stream: 'stdout' | 'stderr', chunk: string): void; onChild(child: { pid?: number; kill(signal?: string): void }): void },
): Promise<CommandResult> {
  return new Promise((resolveRun) => {
    const child = spawn(command, args, { windowsHide: true, env: opts.env, stdio: ['ignore', 'pipe', 'pipe'] })
    opts.onChild(child as never)
    let stdout = ''; let stderr = ''; let settled = false
    const done = (code: number) => { if (!settled) { settled = true; resolveRun({ code, stdout, stderr }) } }
    child.stdout?.on('data', (c: Buffer) => { const s = c.toString('utf8'); stdout += s; if (stdout.length > 32 * 1024 * 1024) stdout = stdout.slice(-32 * 1024 * 1024); opts.onData('stdout', s) })
    child.stderr?.on('data', (c: Buffer) => { const s = c.toString('utf8'); stderr += s; if (stderr.length > 32 * 1024 * 1024) stderr = stderr.slice(-32 * 1024 * 1024); opts.onData('stderr', s) })
    child.on('error', (e) => { stderr += String(e); done(-1) })
    child.on('close', (code) => done(typeof code === 'number' ? code : -1))
  })
}

/** True when a process with this pid exists. */
export function nodePidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

/** True when pid is the Unity Editor process (`Unity` / `Unity.exe`), never a reused pid. */
const unityPids = new Map<number, { at: number; unity: boolean }>()
/** The process list costs ~200 ms and blocks the worker, so an answer is kept for 30 s (killing always asks again). */
export function nodeIsUnityPid(pid: number): boolean {
  const known = unityPids.get(pid)
  if (known && Date.now() - known.at < 30_000) return known.unity
  const unity = readIsUnityPid(pid)
  unityPids.set(pid, { at: Date.now(), unity })
  return unity
}

function readIsUnityPid(pid: number): boolean {
  try {
    if (process.platform === 'win32') {
      const out = execFileSyncSafe('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'])
      const name = out.split(',')[0]?.replace(/^"|"$/g, '').trim().toLowerCase() ?? ''
      return name === 'unity' || name === 'unity.exe'
    }
    const out = execFileSyncSafe('ps', ['-p', String(pid), '-o', 'comm=']).trim()
    const base = out.split('/').pop()?.trim().toLowerCase() ?? ''
    return base === 'unity' || base === 'unity.exe'
  } catch { return false }
}

function execFileSyncSafe(file: string, args: string[]): string {
  return String(execFileSync(file, args, { encoding: 'utf8', timeout: 5000, windowsHide: true }))
}

/** Kill pid's whole process tree, only when pid is a Unity Editor process. */
export function nodeKillProcessTree(pid: number): boolean {
  if (!readIsUnityPid(pid)) return false
  try {
    if (process.platform === 'win32') execFileSyncSafe('taskkill', ['/PID', String(pid), '/T', '/F'])
    else process.kill(pid, 'SIGTERM')
    return true
  } catch { return false }
}

/** True when <root>/Temp/UnityLockfile exists and cannot be opened (Editor holds it). */
export function nodeUnityLockHeld(root: string): boolean {
  const path = join(root, 'Temp', 'UnityLockfile')
  try { const fd = openSync(path, 'r+'); closeSync(fd); return false } catch { return existsSync(path) }
}

export function createCommandRunner(
  run: (command: string, args: string[], cwd?: string, timeoutMs?: number) => Promise<CommandResult>
): CommandRunner {
  return {
    run: (command, args, timeoutMs) => run(command, args, undefined, timeoutMs)
  }
}

export function createDetectorDeps(
  run: (command: string, args: string[], cwd?: string, timeoutMs?: number) => Promise<CommandResult>
): DetectorDeps {
  return {
    env: nodePathEnv(),
    exists: existsSync,
    listDir: nodeDirNames,

    async which(name: string): Promise<string | null> {
      try {
        const result = await run(
          process.platform === 'win32' ? 'where.exe' : 'which',
          [name],
          undefined,
          3000
        )

        if (result.code !== 0) {
          return null
        }

        const line = result.stdout
          .split(/\r?\n/)
          .map((part) => part.trim())
          .find((part) => part.length > 0)

        return line ?? null
      } catch {
        return null
      }
    }
  }
}
