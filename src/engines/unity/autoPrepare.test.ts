import { test } from 'node:test'
import { equal, deepEqual } from 'node:assert/strict'
import { createUnityAutoPrepare, UNITY_AUTO_PREPARE_KEY, UNITY_AUTO_PREPARE_STABLE_MS, type UnityAutoPrepareWatch } from './autoPrepare'

function setup() {
  let enabled: unknown = undefined
  let busy = false
  const prepared: string[] = []
  const watched: Array<{ dir: string; recursive: boolean }> = []
  const closed: string[] = []
  const listeners: Array<() => void> = []
  let pendingTimer: { fn: () => void; ms: number } | null = null
  const watch: UnityAutoPrepareWatch = (dir, options, listener) => {
    watched.push({ dir, recursive: options.recursive }); listeners.push(listener)
    return { close: () => { closed.push(dir) } }
  }
  const auto = createUnityAutoPrepare({
    storage: { get: async (k) => (k === UNITY_AUTO_PREPARE_KEY ? enabled : undefined), set: async (_k, v) => { enabled = v } },
    prepare: async (r) => { prepared.push(r) },
    isBusy: () => busy,
    watch,
    setTimer: (fn, ms) => { pendingTimer = { fn, ms }; return pendingTimer },
    clearTimer: (h) => { if (pendingTimer === h) pendingTimer = null },
  })
  return {
    auto, prepared, watched, closed, listeners,
    setBusy: (b: boolean) => { busy = b },
    fireTimer: async () => { const t = pendingTimer; pendingTimer = null; t?.fn(); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)) },
    hasTimer: () => pendingTimer !== null,
    timerMs: () => pendingTimer?.ms,
  }
}

test('autoPrepare: watches Assets/Packages/ProjectSettings recursively on the last played root only', async () => {
  const { auto, watched, closed } = setup()
  auto.notePlay('C:\\g1')
  deepEqual(watched.map((w) => w.dir), ['C:\\g1\\Assets', 'C:\\g1\\Packages', 'C:\\g1\\ProjectSettings'])
  equal(watched.every((w) => w.recursive), true)
  auto.notePlay('C:\\g2')
  equal(closed.length, 3, 'previous root watchers closed')
  equal(watched.length, 6)
  deepEqual(auto.roots(), ['C:\\g2'])
})

test('autoPrepare: resume watches a fresh root (reload/switch) and schedules one prepare for edits made meanwhile', async () => {
  const { auto, prepared, watched, fireTimer, hasTimer, timerMs } = setup()
  auto.resume('C:\\g')
  deepEqual(watched.map((w) => w.dir), ['C:\\g\\Assets', 'C:\\g\\Packages', 'C:\\g\\ProjectSettings'])
  equal(hasTimer(), true, 'one prepare scheduled without any fs event')
  equal(timerMs(), UNITY_AUTO_PREPARE_STABLE_MS)
  await fireTimer()
  deepEqual(prepared, ['C:\\g'])
  equal(hasTimer(), false, 'no polling timer left behind')
  auto.resume('C:\\g2')
  equal(watched.length, 6)
  await fireTimer()
  deepEqual(prepared, ['C:\\g', 'C:\\g2'])
  auto.resume('  ')
  equal(hasTimer(), false, 'blank root is a no-op')
})

test('autoPrepare: prepares 60s after the last event, each event resets the timer', async () => {
  const { auto, prepared, listeners, fireTimer, hasTimer, timerMs } = setup()
  auto.notePlay('C:\\g')
  listeners[0](); equal(timerMs(), UNITY_AUTO_PREPARE_STABLE_MS); equal(UNITY_AUTO_PREPARE_STABLE_MS, 60_000)
  listeners[1](); listeners[2]() // burst resets the same single timer
  equal(hasTimer(), true)
  await fireTimer()
  deepEqual(prepared, ['C:\\g'])
  equal(hasTimer(), false, 'no polling timer left behind')
})

test('autoPrepare: busy at fire time retries on the next tick instead of preparing', async () => {
  const { auto, prepared, listeners, fireTimer, setBusy, hasTimer } = setup()
  auto.notePlay('C:\\g'); listeners[0]()
  setBusy(true); await fireTimer()
  deepEqual(prepared, []); equal(hasTimer(), true, 'retry scheduled')
  setBusy(false); await fireTimer()
  deepEqual(prepared, ['C:\\g'])
})

test('autoPrepare: disabled skips prepare and stop closes watchers without closing any Editor', async () => {
  const { auto, prepared, listeners, fireTimer, closed } = setup()
  equal(await auto.enabled(), true)
  equal(await auto.setEnabled(false), false)
  auto.notePlay('C:\\g'); listeners[0]()
  await fireTimer()
  deepEqual(prepared, [])
  await auto.stop()
  equal(closed.length, 3)
  deepEqual(auto.roots(), ['C:\\g'])
})
