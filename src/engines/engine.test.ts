import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { detectEngines, suggestRoots } from './engine.ts'

function tmp() { return mkdtempSync(join(tmpdir(), 'eng-')) }
function unity(root: string) { mkdirSync(join(root, 'ProjectSettings'), { recursive: true }); mkdirSync(join(root, 'Assets')); writeFileSync(join(root, 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 2022.3.0f1\n') }

test('detect godot, unity, both, none; unity needs Assets', () => {
  const d = tmp()
  try {
    assert.deepEqual(detectEngines(d), [])
    writeFileSync(join(d, 'project.godot'), '')
    assert.deepEqual(detectEngines(d), ['godot'])
    unity(d)
    assert.deepEqual(detectEngines(d), ['godot', 'unity'])
    const u = join(d, 'u'); mkdirSync(u); mkdirSync(join(u, 'ProjectSettings')); writeFileSync(join(u, 'ProjectSettings', 'ProjectVersion.txt'), '')
    assert.deepEqual(detectEngines(u), [])
    mkdirSync(join(u, 'Assets'))
    assert.deepEqual(detectEngines(u), ['unity'])
  } finally { rmSync(d, { recursive: true, force: true }) }
})

test('suggestRoots one level down only', () => {
  const d = tmp()
  try {
    const a = join(d, 'a'); mkdirSync(a); writeFileSync(join(a, 'project.godot'), '')
    const b = join(d, 'b'); mkdirSync(b); unity(b)
    const deep = join(a, 'deep'); mkdirSync(deep); unity(deep)
    const s = suggestRoots(d)
    assert.deepEqual(s.map((x) => x.path).sort(), [a, b].sort())
    assert.equal(s.find((x) => x.path === b)?.engine, 'unity')
  } finally { rmSync(d, { recursive: true, force: true }) }
})
