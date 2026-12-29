import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { CANCELLABLE_WORK, cancelWork, isCancellableWork, registerChild, runWithWorkScope } from './workScope'
import { deactivate, run } from './worker'

const LONG_CHILD = 'setTimeout(() => {}, 30000)'

test('workScope: only the allowed names are cancellable', () => {
  for (const name of CANCELLABLE_WORK) assert.equal(isCancellableWork(name), true, name)
  for (const name of ['save.restore', 'save.delete', 'mirror.sync', 'game.switchBranch', 'prereq.install', 'skill.install', 'unity.installModules', 'android.uploadCancel', '']) {
    assert.equal(isCancellableWork(name), false, name)
    assert.equal(cancelWork(name), false, name)
  }
})

test('workScope: cancel kills registered children and marks the scope', async () => {
  const killed: string[] = []
  let release!: () => void
  const pending = new Promise<void>((resolvePromise) => { release = resolvePromise })
  const work = runWithWorkScope('web.build', async () => {
    const fake = new EventEmitter() as EventEmitter & { kill: () => boolean }
    fake.kill = () => { killed.push('killed'); queueMicrotask(() => fake.emit('close')); return true }
    registerChild(fake)
    await pending
    return 'done'
  })
  assert.equal(cancelWork('web.build'), true)
  assert.deepEqual(killed, ['killed'])
  assert.equal(cancelWork('android.build'), false)
  release()
  assert.equal(await work, 'done')
  assert.equal(cancelWork('web.build'), false)
})

test('workScope: run() under a cancelled scope returns Cancelled.', async () => {
  let started!: () => void
  const startedPromise = new Promise<void>((resolvePromise) => { started = resolvePromise })
  const work = runWithWorkScope('game.test', async () => {
    const running = run(process.execPath, ['-e', LONG_CHILD], undefined, 30000)
    started()
    return running
  })
  await startedPromise
  assert.equal(cancelWork('game.test'), true)
  const result = await work
  assert.equal(result.code, -1)
  assert.equal(result.stderr, 'Cancelled.')
})

test('workScope: a background child outlives its handler and stays cancellable', async () => {
  const bgResults: Array<{ code: number; stderr: string }> = []
  let bgDone!: () => void
  const bgSettled = new Promise<void>((resolvePromise) => { bgDone = resolvePromise })
  const answer = await runWithWorkScope('android.build', async () => {
    void (async () => {
      bgResults.push(await run(process.execPath, ['-e', LONG_CHILD], undefined, 30000))
      // No further step may start after a cancel.
      bgResults.push(await run(process.execPath, ['-e', 'process.stdout.write("x")'], undefined, 5000))
      bgDone()
    })()
    return 'started'
  })
  assert.equal(answer, 'started')
  assert.equal(cancelWork('android.build'), true)
  await bgSettled
  assert.equal(bgResults[0].code, -1)
  assert.equal(bgResults[0].stderr, 'Cancelled.')
  assert.equal(bgResults[1].code, -1)
  assert.equal(bgResults[1].stderr, 'Cancelled.')
  assert.equal(cancelWork('android.build'), false)
})

test('workScope: cancel on win32 kills the grandchild tree (taskkill /T first)', async () => {
  if (process.platform !== 'win32') return
  const dir = mkdtempSync(join(tmpdir(), 'game-ops-tree-'))
  const pidFile = join(dir, 'grandchild.pid')
  const parentScript = [
    "const { spawn } = require('node:child_process')",
    "const fs = require('node:fs')",
    `const gc = spawn(process.execPath, ['-e', '${LONG_CHILD}'], { stdio: 'ignore' })`,
    'fs.writeFileSync(process.argv[1], String(gc.pid))',
    LONG_CHILD
  ].join('; ')
  try {
    let started!: () => void
    const startedPromise = new Promise<void>((resolvePromise) => { started = resolvePromise })
    const work = runWithWorkScope('web.build', async () => {
      const running = run(process.execPath, ['-e', parentScript, pidFile], undefined, 30000)
      started()
      return running
    })
    await startedPromise
    let grandchildPid = 0
    for (let attempt = 0; attempt < 200 && !grandchildPid; attempt += 1) {
      if (existsSync(pidFile)) grandchildPid = Number(readFileSync(pidFile, 'utf8').trim()) || 0
      if (!grandchildPid) await new Promise((resolveWait) => setTimeout(resolveWait, 25))
    }
    assert.ok(grandchildPid > 0, 'grandchild pid written')
    assert.equal(cancelWork('web.build'), true)
    const result = await work
    assert.equal(result.stderr, 'Cancelled.')
    let alive = true
    for (let attempt = 0; attempt < 200 && alive; attempt += 1) {
      try {
        process.kill(grandchildPid, 0)
      } catch {
        alive = false
      }
      if (alive) await new Promise((resolveWait) => setTimeout(resolveWait, 25))
    }
    assert.equal(alive, false, `grandchild ${grandchildPid} should be dead`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('deactivate kills run() children started outside any work scope', async () => {
  let started!: () => void
  const running = run(process.execPath, ['-e', LONG_CHILD], undefined, 30000)
  started = () => {}
  void started
  await deactivate()
  const result = await running
  assert.equal(result.code, -1)
})

test('killAllRegisteredChildren skips excluded (owned) children', async () => {
  const { killAllRegisteredChildren } = await import('./workScope')
  const killed: string[] = []
  const owned = new EventEmitter() as EventEmitter & { kill: () => boolean }
  owned.kill = () => { killed.push('owned'); return true }
  const other = new EventEmitter() as EventEmitter & { kill: () => boolean }
  other.kill = () => { killed.push('other'); queueMicrotask(() => other.emit('close')); return true }
  registerChild(owned); registerChild(other)
  const count = killAllRegisteredChildren(new Set([owned]))
  assert.equal(count, 1)
  assert.deepEqual(killed, ['other'])
})
