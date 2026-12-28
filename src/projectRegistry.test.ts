import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createProjectRegistry } from './projectRegistry.ts'
import { resolvePicked, rememberProject } from './projectPicker.ts'
import type { Run } from './projectPicker.ts'

function memStorage() {
  const map = new Map<string, unknown>()
  return {
    map,
    async get(k: string) { return map.get(k) },
    async set(k: string, v: any) { map.set(k, v); return v },
    async delete(k: string) { map.delete(k); return true },
  }
}

const noGit: Run = async () => ({ code: 1, stdout: '', stderr: '' })

test('rename trims, caps at 60, and empty resets; never touches files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pr-test-'))
  try {
    const proj = join(dir, 'proj')
    mkdirSync(proj)
    const storage = memStorage()
    const reg = createProjectRegistry(storage)
    await reg.rename(proj, '  My Game  ')
    assert.deepEqual(storage.map.get('projectLabels'), { [proj]: 'My Game' })
    await reg.rename(proj, 'x'.repeat(80))
    assert.equal((storage.map.get('projectLabels') as any)[proj].length, 60)
    await reg.rename(proj, '   ')
    assert.deepEqual(storage.map.get('projectLabels'), {})
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('forget removes from recent, clears selected if same, hides; resolvePicked drops hidden and applies labels', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pr-test-'))
  try {
    const a = join(dir, 'a'); const b = join(dir, 'b')
    mkdirSync(a); mkdirSync(b)
    const storage = memStorage()
    const reg = createProjectRegistry(storage)
    await rememberProject(storage, a)
    await rememberProject(storage, b)
    await reg.rename(a, 'Alpha')
    await reg.rename(b, 'Beta')
    let res = await resolvePicked(storage, noGit, '')
    assert.equal(res.projects.find((p) => p.path === a)?.label, 'Alpha')
    assert.equal(res.projects.find((p) => p.path === b)?.label, 'Beta')
    await reg.forget(a)
    assert.deepEqual(storage.map.get('recentProjects'), [b])
    assert.equal(storage.map.get('selectedProject'), b)
    assert.deepEqual(storage.map.get('hiddenProjects'), [a])
    res = await resolvePicked(storage, noGit, '')
    assert.equal(res.projects.some((p) => p.path === a), false)
    // forget selected clears it
    await reg.forget(b)
    assert.equal(storage.map.has('selectedProject'), false)
    assert.deepEqual(storage.map.get('recentProjects'), [])
    // rememberProject unhides
    await rememberProject(storage, a)
    assert.deepEqual(storage.map.get('hiddenProjects'), [b])
    res = await resolvePicked(storage, noGit, '')
    assert.equal(res.projects.some((p) => p.path === a), true)
    assert.equal(res.projects.find((p) => p.path === a)?.label, 'Alpha')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('forget is idempotent for hidden (no duplicates)', async () => {
  const storage = memStorage()
  const reg = createProjectRegistry(storage)
  await reg.forget('/some/proj')
  await reg.forget('/some/proj')
  assert.equal((storage.map.get('hiddenProjects') as string[]).length, 1)
})
