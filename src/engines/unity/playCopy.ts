import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, join, relative, resolve, sep, dirname, isAbsolute } from 'node:path'
import * as nodeFs from 'node:fs/promises'

export const PLAY_COPY_DIRS = ['Assets', 'Packages', 'ProjectSettings'] as const
export const PLAY_COPY_CONCURRENCY = 32
export const PLAY_IDLE_SCRIPT_REL = 'Assets/Editor/OrcaPlayIdle.cs'
export const PLAY_IDLE_KEEPALIVE_FILE = 'keepalive'
export const PLAY_IDLE_TIMEOUT_MS = 10 * 60_000
// Batchmode-only idle closer written into every play copy. It is never in the
// sync index, so sync never deletes it; play/prepare touch <copyDir>/keepalive.
export const ORCA_PLAY_IDLE_CS = `using System;
using System.IO;
using UnityEditor;
using UnityEngine;

[InitializeOnLoad]
public static class OrcaPlayIdle
{
    static OrcaPlayIdle()
    {
        if (!Application.isBatchMode || AssetDatabase.IsAssetImportWorkerProcess()) return;
        // Each idle import worker holds about 1.7 GB.
        EditorUserSettings.standbyImportWorkerCount = 0;
        EditorUserSettings.idleImportWorkerShutdownDelayMilliseconds = 5000;
        // A first import can outlast the keepalive: leave the caller time to start its build.
        nextCheck = Time.realtimeSinceStartup + 60f;
        EditorApplication.update += OnUpdate;
    }

    static float nextCheck;

    static void OnUpdate()
    {
        if (EditorApplication.isCompiling || EditorApplication.isUpdating || BuildPipeline.isBuildingPlayer) return;
        // An idle batchmode Editor loops without a frame limit and burns a whole CPU core.
        System.Threading.Thread.Sleep(50);
        if (Time.realtimeSinceStartup < nextCheck) return;
        nextCheck = Time.realtimeSinceStartup + 10f;
        var assets = Application.dataPath;
        var project = Directory.GetParent(assets);
        var copyDir = project != null ? project.Parent : null;
        if (copyDir == null) return;
        var keepalive = Path.Combine(copyDir.FullName, "keepalive");
        var stale = !File.Exists(keepalive) || (DateTime.UtcNow - File.GetLastWriteTimeUtc(keepalive)).TotalMinutes > 10;
        if (stale) EditorApplication.Exit(0);
    }
}
`

export interface PlayCopyStat { size: number; mtimeMs: number; isDirectory(): boolean; isFile(): boolean }
export interface PlayCopyFs {
  stat(path: string): Promise<PlayCopyStat>
  readdir(path: string): Promise<string[]>
  mkdir(path: string, options?: { recursive: boolean }): Promise<unknown>
  copyFile(src: string, dest: string): Promise<void>
  rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>
  readFile(path: string, encoding: 'utf8'): Promise<string>
  writeFile(path: string, data: string): Promise<void>
}
export type PlayCopyFsInput = Partial<PlayCopyFs>
export interface PlayCopyIndexEntry { size: number; mtimeMs: number }
export type PlayCopyIndex = Record<string, PlayCopyIndexEntry>
export interface PlayCopyResult { changed: number; removed: number; first: boolean }

const defaultFs: PlayCopyFs = { stat: (p) => nodeFs.stat(p), readdir: async (p) => nodeFs.readdir(p) as Promise<string[]>, mkdir: (p, o) => nodeFs.mkdir(p, o), copyFile: (s, d) => nodeFs.copyFile(s, d), rm: (p, o) => nodeFs.rm(p, o), readFile: (p, e) => nodeFs.readFile(p, e), writeFile: (p, d) => nodeFs.writeFile(p, d) }
const exists = async (fs: PlayCopyFs, p: string): Promise<boolean> => { try { await fs.stat(p); return true } catch { return false } }
const toPosix = (p: string) => p.split(sep).join('/')
const isInside = (parent: string, child: string) => { const r = relative(parent, child); return r === '' || (!r.startsWith(`..${sep}`) && r !== '..' && !isAbsolute(r)) }
const entryChanged = (a: PlayCopyIndexEntry | undefined, b: PlayCopyIndexEntry) => !a || a.size !== b.size || a.mtimeMs !== b.mtimeMs

// SOLID: single responsibility - one-way incremental sync root -> <copyDir>/project, index in <copyDir>/index.json.
// Dependency inversion: filesystem is injected (PlayCopyFs), defaulting to node:fs/promises.
export function playCopyDir(root: string): string {
  const abs = resolve(root)
  const folder = basename(abs).replace(/[^a-zA-Z0-9._-]/g, '_') || 'project'
  const hex = createHash('sha256').update(abs).digest('hex').slice(0, 8)
  return join(homedir(), '.godot-builder', 'unity-play', `${folder}-${hex}`)
}

/** Touch <copyDir>/keepalive so the copy's OrcaPlayIdle.cs keeps the Editor warm. */
export async function touchPlayKeepalive(copyDir: string, fsInput?: PlayCopyFsInput): Promise<void> {
  const fs: PlayCopyFs = { ...defaultFs, ...fsInput }
  await fs.mkdir(resolve(copyDir), { recursive: true })
  await fs.writeFile(join(resolve(copyDir), PLAY_IDLE_KEEPALIVE_FILE), `${Date.now()}\n`)
}

/** Ask every hidden Play Editor to close: without its keepalive it exits within seconds, never mid-build. */
export async function releasePlayEditors(base = join(homedir(), '.godot-builder', 'unity-play')): Promise<void> {
  const copies = await nodeFs.readdir(base).catch(() => [] as string[])
  await Promise.all(copies.map((copy) => nodeFs.rm(join(base, copy, PLAY_IDLE_KEEPALIVE_FILE), { force: true })))
}

async function walk(fs: PlayCopyFs, srcDir: string, relBase: string, out: Map<string, PlayCopyIndexEntry>): Promise<void> {
  let names: string[]
  try { names = await fs.readdir(srcDir) } catch { return }
  for (const name of names) {
    const src = join(srcDir, name)
    const rel = `${relBase}/${name}`
    // Agents and editors save while this runs; a file that vanished between listing and stat is simply gone.
    const st = await fs.stat(src).catch(() => null)
    if (!st) continue
    if (st.isDirectory()) await walk(fs, src, rel, out)
    else if (st.isFile()) out.set(rel, { size: st.size, mtimeMs: st.mtimeMs })
  }
}

async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => { while (i < items.length) { const cur = items[i++]; await fn(cur) } }))
}

export async function syncPlayCopy(root: string, copyDir: string, fsInput?: PlayCopyFsInput): Promise<PlayCopyResult> {
  const fs: PlayCopyFs = { ...defaultFs, ...fsInput }
  const srcRoot = resolve(root)
  const destRootBase = resolve(copyDir)
  if (isInside(srcRoot, destRootBase)) throw new Error(`copyDir must not be inside root: ${destRootBase}`)
  const destProject = join(destRootBase, 'project')
  const indexPath = join(destRootBase, 'index.json')
  const first = !(await exists(fs, indexPath))
  let oldIndex: PlayCopyIndex = {}
  if (!first) { try { oldIndex = JSON.parse(await fs.readFile(indexPath, 'utf8')) as PlayCopyIndex } catch { oldIndex = {} } }

  const current = new Map<string, PlayCopyIndexEntry>()
  for (const dir of PLAY_COPY_DIRS) await walk(fs, join(srcRoot, dir), dir, current)

  const toCopy = [...current.entries()].filter(([rel, st]) => entryChanged(oldIndex[rel], st))
  // Also copy if dest file vanished despite matching index.
  const copyList: Array<[string, PlayCopyIndexEntry]> = []
  for (const e of toCopy) { if (!(await exists(fs, join(destProject, ...e[0].split('/'))))) { /* still copy */ } copyList.push(e) }
  // Files whose index matches but dest missing:
  for (const [rel, st] of current.entries()) {
    if (!entryChanged(oldIndex[rel], st) && copyList.every(([r]) => r !== rel) && !(await exists(fs, join(destProject, ...rel.split('/'))))) copyList.push([rel, st])
  }

  await fs.mkdir(destProject, { recursive: true })
  await pool(copyList, PLAY_COPY_CONCURRENCY, async ([rel]) => {
    const dest = join(destProject, ...rel.split('/'))
    await fs.mkdir(dirname(dest), { recursive: true })
    await fs.copyFile(join(srcRoot, ...rel.split('/')), dest)
  })

  // Deletions: in old index, no longer in source. Never delete a .meta whose base exists in dest.
  const currentSet = new Set(current.keys())
  const removedRels = Object.keys(oldIndex).filter((rel) => !currentSet.has(rel))
  let removed = 0
  for (const rel of removedRels) {
    if (rel.endsWith('.meta')) {
      const baseRel = rel.slice(0, -'.meta'.length)
      if (currentSet.has(baseRel) || (await exists(fs, join(destProject, ...baseRel.split('/'))))) continue
    }
    const dest = join(destProject, ...rel.split('/'))
    if (await exists(fs, dest)) { await fs.rm(dest, { force: true }); removed++ }
  }

  // Rewrite relative file: deps in copied manifest.json to absolute (resolved against source Packages dir).
  const manifestRel = 'Packages/manifest.json'
  const destManifest = join(destProject, 'Packages', 'manifest.json')
  if (currentSet.has(manifestRel) && (await exists(fs, destManifest))) {
    try {
      const text = await fs.readFile(destManifest, 'utf8')
      const json = JSON.parse(text) as { dependencies?: Record<string, string> }
      if (json.dependencies) {
        let dirty = false
        for (const [k, v] of Object.entries(json.dependencies)) {
          if (typeof v !== 'string' || !v.startsWith('file:')) continue
          let p = v.slice('file:'.length)
          if (p.startsWith('//')) p = p.slice(2)
          if (!p || isAbsolute(p)) continue
          json.dependencies[k] = `file:${resolve(join(srcRoot, 'Packages'), p)}`
          dirty = true
        }
        if (dirty) await fs.writeFile(destManifest, JSON.stringify(json, null, 2) + '\n')
      }
    } catch { /* leave manifest as copied on parse failure */ }
  }

  // Idle closer lives only in the copy: written every sync, never indexed or deleted.
  const idleDest = join(destProject, ...PLAY_IDLE_SCRIPT_REL.split('/'))
  await fs.mkdir(dirname(idleDest), { recursive: true })
  // Rewriting the same text would still make Unity recompile on every Play.
  if ((await fs.readFile(idleDest, 'utf8').catch(() => '')) !== ORCA_PLAY_IDLE_CS) await fs.writeFile(idleDest, ORCA_PLAY_IDLE_CS)

  await fs.mkdir(destRootBase, { recursive: true })
  const newIndex: PlayCopyIndex = {}
  for (const [rel, st] of current) newIndex[rel] = st
  await fs.writeFile(indexPath, JSON.stringify(newIndex, null, 2) + '\n')
  return { changed: copyList.length, removed, first }
}
