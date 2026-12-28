import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createImportCache } from './importCache.ts'

const EXE = '/opt/godot/Godot_v4'
const EXE2 = '/opt/godot/Godot_v4.3'

function setup() {
  const root = mkdtempSync(path.join(tmpdir(), 'import-cache-test-'))
  const store = new Map<string, unknown>()
  const storage = {
    get: async (k: string) => store.get(k),
    set: async (k: string, v: unknown) => {
      store.set(k, v)
    },
  }
  const cache = createImportCache(storage)
  const write = (rel: string, content: string) => {
    const full = path.join(root, rel)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
  write('project.godot', '; Engine configuration\nconfig_version=5\n')
  write('main.gd', 'extends Node\n\nfunc _ready():\n\tpass\n')
  return { root, store, cache, write, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('scan: same tree gives same inputs and all; a different exe differs', async () => {
  const { root, cache, cleanup } = setup()
  try {
    const a = await cache.scan(root, EXE)
    assert.deepEqual(await cache.scan(root, EXE), a)
    assert.notEqual((await cache.scan(root, EXE2)).inputs, a.inputs)
    assert.notEqual((await cache.scan(root, EXE2)).all, a.all)
  } finally {
    cleanup()
  }
})

test('.gd: body changes are ignored, class_name/extends/@icon lines are not', async () => {
  const { root, cache, write, cleanup } = setup()
  try {
    const before = await cache.scan(root, EXE)
    write('main.gd', 'extends Node\n\nfunc _ready():\n\tprint("hello")\n')
    assert.equal((await cache.scan(root, EXE)).inputs, before.inputs)

    write('main.gd', 'extends Node2D\nfunc _ready():\n\tprint("hello")\n')
    const afterExtends = await cache.scan(root, EXE)
    assert.notEqual(afterExtends.inputs, before.inputs)

    write('main.gd', 'extends Node2D\nclass_name Hero\n')
    assert.notEqual((await cache.scan(root, EXE)).inputs, afterExtends.inputs)

    const withClass = await cache.scan(root, EXE)
    write('main.gd', '@icon("res://hero.svg")\nextends Node2D\nclass_name Hero\n')
    assert.notEqual((await cache.scan(root, EXE)).inputs, withClass.inputs)
  } finally {
    cleanup()
  }
})

test('.tscn/.tres: only the first line matters', async () => {
  const { root, cache, write, cleanup } = setup()
  try {
    write('level.tscn', '[gd_scene load_steps=2]\n[node name="L"]\n')
    write('data.tres', '[gd_resource type="Resource"]\nfoo = 1\n')
    const before = await cache.scan(root, EXE)
    write('level.tscn', '[gd_scene load_steps=2]\n[node name="Changed"]\n')
    write('data.tres', '[gd_resource type="Resource"]\nfoo = 2\n')
    assert.equal((await cache.scan(root, EXE)).inputs, before.inputs)

    write('level.tscn', '[gd_scene load_steps=3]\n[node name="Changed"]\n')
    assert.notEqual((await cache.scan(root, EXE)).inputs, before.inputs)
  } finally {
    cleanup()
  }
})

test('.gdshader: content changes are ignored but the path is not', async () => {
  const { root, cache, write, cleanup } = setup()
  try {
    write('glow.gdshader', 'shader_type canvas_item;\n')
    const before = await cache.scan(root, EXE)
    write('glow.gdshader', 'shader_type canvas_item;\nvoid fragment() {}\n')
    assert.equal((await cache.scan(root, EXE)).inputs, before.inputs)
    rmSync(path.join(root, 'glow.gdshader'))
    write('pulse.gdshader', 'shader_type canvas_item;\nvoid fragment() {}\n')
    assert.notEqual((await cache.scan(root, EXE)).inputs, before.inputs)
  } finally {
    cleanup()
  }
})

test('other files without .import sibling: only path matters', async () => {
  const { root, cache, write, cleanup } = setup()
  try {
    write('icon.png', 'hello\n')
    const before = await cache.scan(root, EXE)
    write('icon.png', 'hello!\n')
    assert.equal((await cache.scan(root, EXE)).all, before.all)
    const when = new Date(Date.now() + 5000)
    utimesSync(path.join(root, 'icon.png'), when, when)
    assert.equal((await cache.scan(root, EXE)).all, before.all)
  } finally {
    cleanup()
  }
})

test('an import that only adds the .import sibling keeps inputs, so it is recorded', async () => {
  const { root, cache, write, cleanup } = setup()
  try {
    write('icon.png', 'hello\n')
    const before = await cache.scan(root, EXE)
    write('icon.png.import', '[remap]\n')
    assert.equal((await cache.scan(root, EXE)).inputs, before.inputs)
    assert.equal(await cache.record(root, EXE, before), true)
  } finally {
    cleanup()
  }
})

test('other files with .import sibling: size and mtime matter', async () => {
  const { root, cache, write, cleanup } = setup()
  try {
    write('icon.png', 'hello\n')
    write('icon.png.import', '[remap]\n')
    const before = await cache.scan(root, EXE)
    write('icon.png', 'hello!\n')
    assert.notEqual((await cache.scan(root, EXE)).inputs, before.inputs)

    write('icon.png', 'hello\n')
    const sameSize = await cache.scan(root, EXE)
    const when = new Date(Date.now() + 5000)
    utimesSync(path.join(root, 'icon.png'), when, when)
    assert.notEqual((await cache.scan(root, EXE)).inputs, sameSize.inputs)
  } finally {
    cleanup()
  }
})

test('ignored extensions are excluded entirely', async () => {
  const { root, cache, write, cleanup } = setup()
  try {
    const before = await cache.scan(root, EXE)
    for (const ext of ['md', 'txt', 'log', 'py', 'ts', 'js', 'mjs', 'map', 'sh', 'ps1', 'bat', 'html', 'yml', 'yaml', 'lock', 'java', 'kt', 'gradle', 'translation']) {
      write(`junk.${ext}`, 'junk\n')
    }
    assert.deepEqual(await cache.scan(root, EXE), before)
    write('junk.txt', 'changed and bigger\n')
    assert.deepEqual(await cache.scan(root, EXE), before)
  } finally {
    cleanup()
  }
})

test('project.godot is never in inputs, only in all', async () => {
  const { root, cache, write, cleanup } = setup()
  try {
    const before = await cache.scan(root, EXE)
    write('project.godot', '; Engine configuration\nconfig_version=99\n[application]\n')
    const after = await cache.scan(root, EXE)
    assert.equal(after.inputs, before.inputs)
    assert.notEqual(after.all, before.all)
  } finally {
    cleanup()
  }
})

test('.import/.uid files are in `all` but not in `inputs`', async () => {
  const { root, cache, write, cleanup } = setup()
  try {
    const before = await cache.scan(root, EXE)
    write('icon.png.import', '[remap]\n')
    write('script.gd.uid', 'uid://abc\n')
    const after = await cache.scan(root, EXE)
    assert.equal(after.inputs, before.inputs)
    assert.notEqual(after.all, before.all)
  } finally {
    cleanup()
  }
})

test('project.godot content is part of `all` even at the same size and mtime', async () => {
  const { root, cache, write, cleanup } = setup()
  try {
    const before = await cache.scan(root, EXE)
    const stamp = new Date(1700000000000)
    write('project.godot', '; Engine configuration\nconfig_version=6\n')
    utimesSync(path.join(root, 'project.godot'), stamp, stamp)
    const after = await cache.scan(root, EXE)
    assert.notEqual(after.all, before.all)
  } finally {
    cleanup()
  }
})

test('scan skips dot-folders, node_modules, .gdignore folders and nested projects', async () => {
  const { root, cache, write, cleanup } = setup()
  try {
    const before = await cache.scan(root, EXE)
    write('.hidden/secret.gd', 'class_name Secret\n')
    write('node_modules/pkg/index.gd', 'class_name Pkg\n')
    write('vendor/.gdignore', '')
    write('vendor/lib.gd', 'class_name Vendor\n')
    write('subproject/project.godot', '[application]\n')
    write('subproject/game.gd', 'class_name Nested\n')
    assert.deepEqual(await cache.scan(root, EXE), before)

    // Changing a file inside a skipped folder still changes nothing.
    write('vendor/lib.gd', 'class_name Changed\n')
    write('.hidden/new.txt', 'x')
    assert.deepEqual(await cache.scan(root, EXE), before)
  } finally {
    cleanup()
  }
})

test('needsImport: missing signature, stale signature and missing .godot/imported all need import', async () => {
  const { root, store, cache, write, cleanup } = setup()
  try {
    assert.equal(await cache.needsImport(root, EXE), true)

    const scan = await cache.scan(root, EXE)
    store.set(`importSig:${root}`, scan.all)
    assert.equal(await cache.needsImport(root, EXE), true) // .godot/imported missing

    mkdirSync(path.join(root, '.godot', 'imported'), { recursive: true })
    assert.equal(await cache.needsImport(root, EXE), false)

    write('extra.png', 'new file\n')
    assert.equal(await cache.needsImport(root, EXE), true) // signature is stale
  } finally {
    cleanup()
  }
})

test('record: stores the post-import signature only when inputs are unchanged', async () => {
  const { root, store, cache, write, cleanup } = setup()
  try {
    const before = await cache.scan(root, EXE)
    // Simulate the import run: generated files appear, inputs stay the same.
    write('main.gd.import', '[remap]\n')
    mkdirSync(path.join(root, '.godot', 'imported'), { recursive: true })
    assert.equal(await cache.record(root, EXE, before), true)
    assert.equal(store.get(`importSig:${root}`), (await cache.scan(root, EXE)).all)
    assert.equal(await cache.needsImport(root, EXE), false)

    // An input changed during the import: nothing new is stored.
    const mid = await cache.scan(root, EXE)
    write('main.gd', 'extends CharacterBody2D\n')
    const storedBefore = store.get(`importSig:${root}`)
    assert.equal(await cache.record(root, EXE, mid), false)
    assert.equal(store.get(`importSig:${root}`), storedBefore)
    assert.equal(await cache.needsImport(root, EXE), true)
  } finally {
    cleanup()
  }
})

test('record accepts a bare inputs hash as `before`', async () => {
  const { root, store, cache, cleanup } = setup()
  try {
    const before = await cache.scan(root, EXE)
    assert.equal(await cache.record(root, EXE, before.inputs), true)
    assert.equal(store.get(`importSig:${root}`), before.all)
  } finally {
    cleanup()
  }
})
