import { join } from 'node:path'

// SOLID: scene discovery/parsing/persistence only; filesystem, file listing and
// storage are injected so tests (and the worker) supply their own adapters.

export interface PlayScenesInfo { scenes: string[]; main: string; selected: string }
export interface PlaySceneStorage { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void>; delete?(key: string): Promise<void> }
export interface PlayScenesDeps {
  listFiles(root: string, ext: string): Promise<string[]>
  readText(path: string): string | null
  storage: PlaySceneStorage
}
export interface PlayScenes {
  list(root: string): Promise<PlayScenesInfo>
  select(root: string, scene: string): Promise<{ ok: boolean; message: string }>
  selected(root: string): Promise<string>
  buildScenes(root: string): string[]
}

export const PLAY_SCENE_KEY = (root: string) => `playScene:${root}`
const MAX_SCENES = 2000

const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\.\//, '')

function toRel(root: string, file: string): string {
  let f = norm(file)
  const r = norm(root).replace(/\/$/, '')
  if (r && f.toLowerCase().startsWith(r.toLowerCase() + '/')) f = f.slice(r.length + 1)
  return f.replace(/^\.\//, '')
}

function skipped(rel: string): boolean {
  return rel.split('/').some((seg) => seg === 'addons' || seg.startsWith('.'))
}

/** Enabled scenes from ProjectSettings/EditorBuildSettings.asset, in file order. */
export function parseUnityBuildScenes(text: string | null): string[] {
  if (!text) return []
  const out: string[] = []
  let enabled = false
  let pending = false
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*-\s*enabled:/.test(line)) { enabled = /enabled:\s*1\b|enabled:\s*true/i.test(line); pending = true; continue }
    if (pending) {
      const m = /^\s*path:\s*(.+?)\s*$/.exec(line)
      if (m) { if (enabled) out.push(m[1].replace(/^"|"$/g, '')); pending = false }
    }
  }
  return out
}

/** run/main_scene from project.godot (application section), '' when absent. */
export function parseGodotMainScene(text: string | null): string {
  if (!text) return ''
  let inApp = false
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith('[')) { inApp = line === '[application]'; continue }
    if (!inApp) continue
    const m = /^run\/main_scene\s*=\s*"((?:\\.|[^"\\])*)"/.exec(line)
    if (m) return m[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\')
  }
  return ''
}

export function createPlayScenes(deps: PlayScenesDeps): PlayScenes {
  const key = (root: string) => PLAY_SCENE_KEY((root ?? '').trim())

  const buildScenes = (root: string): string[] =>
    parseUnityBuildScenes(deps.readText(join(root, 'ProjectSettings', 'EditorBuildSettings.asset')))

  const isGodot = (root: string) => deps.readText(join(root, 'project.godot')) !== null

  async function collect(root: string): Promise<{ scenes: string[]; main: string; godot: boolean }> {
    const godot = isGodot(root)
    const ext = godot ? '.tscn' : '.unity'
    const files = await deps.listFiles(root, ext).catch(() => [] as string[])
    let scenes = files
      .map((f) => toRel(root, f))
      .filter((rel) => rel.toLowerCase().endsWith(ext) && !skipped(rel))
      .map((rel) => (godot ? `res://${rel}` : rel))
    scenes = [...new Set(scenes)].sort()
    if (scenes.length > MAX_SCENES) scenes = scenes.slice(0, MAX_SCENES)
    const main = godot
      ? parseGodotMainScene(deps.readText(join(root, 'project.godot')))
      : (buildScenes(root)[0] ?? '')
    return { scenes, main, godot }
  }

  async function stored(root: string): Promise<string> {
    try { const v = await deps.storage.get(key(root)); return typeof v === 'string' ? v : '' } catch { return '' }
  }

  async function selected(root: string): Promise<string> {
    const want = (await stored(root)).trim()
    if (!want) return ''
    // Probe just the one stored file; never list the whole project here.
    const rel = want.startsWith('res://') ? want.slice('res://'.length) : want
    if (skipped(rel) || !rel.toLowerCase().endsWith(isGodot(root) ? '.tscn' : '.unity')) return ''
    return deps.readText(join(root, ...rel.split('/'))) !== null ? want : ''
  }

  async function list(root: string): Promise<PlayScenesInfo> {
    const { scenes, main } = await collect(root)
    const want = (await stored(root)).trim()
    return { scenes, main, selected: want && scenes.includes(want) ? want : '' }
  }

  async function select(root: string, scene: string): Promise<{ ok: boolean; message: string }> {
    const want = (scene ?? '').trim()
    if (!want) {
      if (deps.storage.delete) await deps.storage.delete(key(root)).catch(() => {})
      else await deps.storage.set(key(root), '')
      return { ok: true, message: 'Play scene reset to the main scene.' }
    }
    const { scenes } = await collect(root)
    if (!scenes.includes(want)) return { ok: false, message: `Unknown scene: ${want}` }
    await deps.storage.set(key(root), want)
    return { ok: true, message: `Play scene set to ${want}.` }
  }

  return { list, select, selected, buildScenes }
}
