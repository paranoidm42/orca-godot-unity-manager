import { test } from 'node:test'
import { deepEqual, equal } from 'node:assert/strict'
import { join } from 'node:path'
import { createPlayScenes } from './playScenes'

function setup(files: string[], texts: Record<string, string>) {
  const store = new Map<string, unknown>()
  const ps = createPlayScenes({
    listFiles: async (_root, ext) => files.filter((f) => f.endsWith(ext)),
    readText: (p) => {
      const n = p.replace(/\\/g, '/')
      if (n in texts) return texts[n]
      return files.some((f) => n.endsWith('/' + f)) ? '' : null
    },
    storage: { get: async (k) => store.get(k) ?? null, set: async (k, v) => { store.set(k, v) }, delete: async (k) => { store.delete(k) } },
  })
  return { ps, store }
}
const GODOT_ROOT = 'C:/Game'
const godotTexts = { 'C:/Game/project.godot': '[application]\nrun/main_scene="res://Main.tscn"\n' }

test('godot list: res:// paths sorted, addons/.godot/dot folders skipped, main from project.godot', async () => {
  const { ps } = setup(['b.tscn', 'a/Main.tscn', 'addons/x/y.tscn', '.godot/z.tscn', '.hidden/h.tscn', 'Main.tscn'], godotTexts)
  const info = await ps.list(GODOT_ROOT)
  deepEqual(info.scenes, ['res://Main.tscn', 'res://a/Main.tscn', 'res://b.tscn'])
  equal(info.main, 'res://Main.tscn'); equal(info.selected, '')
})

test('select: known scene stored and reported; empty resets; unknown refused', async () => {
  const { ps } = setup(['Main.tscn', 'Levels/L1.tscn'], godotTexts)
  equal((await ps.select(GODOT_ROOT, 'res://Levels/L1.tscn')).ok, true)
  equal(await ps.selected(GODOT_ROOT), 'res://Levels/L1.tscn')
  equal((await ps.list(GODOT_ROOT)).selected, 'res://Levels/L1.tscn')
  equal((await ps.select(GODOT_ROOT, 'res://Nope.tscn')).ok, false)
  equal(await ps.selected(GODOT_ROOT), 'res://Levels/L1.tscn', 'refusal keeps previous selection')
  equal((await ps.select(GODOT_ROOT, '')).ok, true)
  equal(await ps.selected(GODOT_ROOT), '')
})

test('selected returns empty when the stored file is gone', async () => {
  const { ps, store } = setup(['Main.tscn'], godotTexts)
  store.set('playScene:C:/Game', 'res://Gone.tscn')
  equal(await ps.selected(GODOT_ROOT), '')
})

test('unity list: .unity scenes, main = first enabled build scene; buildScenes parses enabled only', async () => {
  const asset = 'EditorBuildSettings:\n  m_Scenes:\n  - enabled: 0\n    path: Assets/Off.unity\n  - enabled: 1\n    path: Assets/Main.unity\n  - enabled: 1\n    path: Assets/Second.unity\n'
  const { ps } = setup(['Assets/Main.unity', 'Assets/Second.unity', 'Assets/Off.unity', 'Packages/p/P.unity'], {
    'C:/U/ProjectSettings/EditorBuildSettings.asset': asset,
  })
  deepEqual(ps.buildScenes('C:/U'), ['Assets/Main.unity', 'Assets/Second.unity'])
  const info = await ps.list('C:/U')
  deepEqual(info.scenes, ['Assets/Main.unity', 'Assets/Off.unity', 'Assets/Packages/p/P.unity'.slice(0, 0) + 'Assets/Second.unity', 'Packages/p/P.unity'])
  equal(info.main, 'Assets/Main.unity')
  equal((await ps.select('C:/U', 'Assets/Second.unity')).ok, true)
  equal(await ps.selected('C:/U'), 'Assets/Second.unity')
})

test('selected probes only the stored file, never lists', async () => {
  let listCalls = 0
  const store = new Map<string, unknown>([['playScene:C:/Game', 'res://Levels/L1.tscn']])
  const ps = createPlayScenes({
    listFiles: async () => { listCalls++; return [] },
    readText: (p) => p.replace(/\\/g, '/').endsWith('Levels/L1.tscn') ? 'x' : (p.endsWith('project.godot') ? '[application]\n' : null),
    storage: { get: async (k) => store.get(k) ?? null, set: async (k, v) => { store.set(k, v) } },
  })
  equal(await ps.selected(GODOT_ROOT), 'res://Levels/L1.tscn')
  equal(listCalls, 0)
})

test('list caps at 2000 scenes', async () => {
  const files = Array.from({ length: 2100 }, (_, i) => `s${String(i).padStart(4, '0')}.tscn`)
  const { ps } = setup(files, godotTexts)
  const info = await ps.list(GODOT_ROOT)
  equal(info.scenes.length, 2000)
})
