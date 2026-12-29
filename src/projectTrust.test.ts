import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createProjectTrust } from './projectTrust'

function store(initial: Record<string, unknown> = {}) {
  const m = new Map(Object.entries(initial))
  return { async get(k: string) { return m.get(k) ?? null }, async set(k: string, v: unknown) { m.set(k, v) }, map: m }
}

test('unknown project asks', async () => {
  const t = createProjectTrust(store(), 'linux')
  assert.equal(await t.state('/tmp/new-game'), 'ask')
  assert.equal(await t.isTrusted('/tmp/new-game'), false)
})

test('set trusted and declined persist per root', async () => {
  const s = store()
  const t = createProjectTrust(s, 'linux')
  assert.equal(await t.set('/tmp/a', true), 'trusted')
  assert.equal(await t.set('/tmp/b', false), 'declined')
  assert.equal(await createProjectTrust(s, 'linux').state('/tmp/a'), 'trusted')
  assert.equal(await (await createProjectTrust(s, 'linux')).state('/tmp/b'), 'declined')
  assert.equal(await t.state('/tmp/c'), 'ask')
})

test('resolve without flag never changes state', async () => {
  const t = createProjectTrust(store(), 'linux')
  assert.equal(await t.resolve('/tmp/a'), 'ask')
  assert.equal(await t.resolve('/tmp/a', true), 'trusted')
  assert.equal(await t.resolve('/tmp/a'), 'trusted')
})

test('first seed trusts known recent roots only once', async () => {
  const s = store()
  const t = createProjectTrust(s, 'linux')
  await t.seedKnownRoots(['/tmp/old'])
  assert.equal(await t.state('/tmp/old'), 'trusted')
  assert.equal(await t.state('/tmp/new'), 'ask')
  await t.set('/tmp/old', false)
  await t.seedKnownRoots(['/tmp/old', '/tmp/other'])
  assert.equal(await t.state('/tmp/old'), 'declined')
  assert.equal(await t.state('/tmp/other'), 'ask')
})

test('seed does not overwrite an explicit choice', async () => {
  const t = createProjectTrust(store(), 'linux')
  await t.set('/tmp/a', false)
  await t.seedKnownRoots(['/tmp/a', '/tmp/b'])
  assert.equal(await t.state('/tmp/a'), 'declined')
  assert.equal(await t.state('/tmp/b'), 'trusted')
})
