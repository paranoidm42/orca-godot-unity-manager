import { assert, test } from 'orca/testing'
import { createAutoImport, type AutoImportDeps } from './autoImport'

function harness(overrides: Partial<AutoImportDeps> = {}) {
  const store = new Map<string, unknown>()
  const state = { busy: false, needs: true, signature: 'sig1', imports: [] as string[] }
  const deps: AutoImportDeps = {
    storage: {
      async get(key) { return store.get(key) },
      async set(key, value) { store.set(key, value) }
    },
    cache: {
      async scan() { return { inputs: state.signature, all: state.signature } },
      async needsImport() { return state.needs },
      async record() { return true }
    },
    async activeGodotRoot() { return 'C:\\game' },
    async executable() { return 'C:\\godot.exe' },
    async isBusy() { return state.busy },
    async startImport(root, exe) { state.imports.push(`${root}|${exe}`) },
    ...overrides
  }
  return { autoImport: createAutoImport(deps), state, store }
}

test('autoImport waits for a stable signature, then imports once per signature', async () => {
  const { autoImport, state } = harness()
  assert.equal(await autoImport.tick(), false)
  assert.deepEqual(state.imports, [])
  assert.equal(await autoImport.tick(), true)
  assert.deepEqual(state.imports, ['C:\\game|C:\\godot.exe'])
  assert.equal(await autoImport.tick(), false)

  state.signature = 'sig2'
  assert.equal(await autoImport.tick(), false)
  assert.equal(await autoImport.tick(), true)
  assert.equal(state.imports.length, 2)
})

test('autoImport respects the stored toggle (default enabled)', async () => {
  const { autoImport, state, store } = harness()
  assert.equal(await autoImport.enabled(), true)
  assert.equal(await autoImport.setEnabled(false), false)
  assert.equal(store.get('autoImport'), false)
  assert.equal(await autoImport.tick(), false)
  assert.equal(await autoImport.tick(), false)
  assert.deepEqual(state.imports, [])
  assert.equal(await autoImport.setEnabled(true), true)
  assert.equal(await autoImport.tick(), false)
  assert.equal(await autoImport.tick(), true)
})

test('autoImport skips while busy, without a project, or when up to date', async () => {
  const busy = harness()
  busy.state.busy = true
  assert.equal(await busy.autoImport.tick(), false)
  assert.equal(await busy.autoImport.tick(), false)
  busy.state.busy = false
  // The busy ticks must not count as the stable first observation.
  assert.equal(await busy.autoImport.tick(), false)
  assert.equal(await busy.autoImport.tick(), true)

  const noProject = harness({ async activeGodotRoot() { return '' } })
  assert.equal(await noProject.autoImport.tick(), false)
  assert.equal(await noProject.autoImport.tick(), false)

  const fresh = harness()
  fresh.state.needs = false
  assert.equal(await fresh.autoImport.tick(), false)
  assert.equal(await fresh.autoImport.tick(), false)
  assert.deepEqual(fresh.state.imports, [])
})

test('autoImport stop clears the timer', async () => {
  const { autoImport, state } = harness({ intervalMs: 5 })
  autoImport.start()
  autoImport.start()
  for (let i = 0; i < 200 && state.imports.length === 0; i += 1) {
    await new Promise((resolveWait) => setTimeout(resolveWait, 5))
  }
  assert.equal(state.imports.length, 1)
  autoImport.stop()
  await new Promise((resolveWait) => setTimeout(resolveWait, 20))
  assert.equal(state.imports.length, 1)
})
