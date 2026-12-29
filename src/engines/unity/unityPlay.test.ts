import { test } from 'node:test'
import { deepEqual, equal, match } from 'node:assert/strict'
import { join } from 'node:path'
import { createUnityPlay, type UnityPlayState } from './unityPlay'
import type { UnityResult } from './unityCli'

const ROOT = 'C:\\Games\\Snow'
const COPY = 'C:\\copy'
const PROJECT = join(COPY, 'project')
const EXE = join(COPY, 'build', 'game.exe')
const ok = (data: unknown): UnityResult => ({ ok: true, data, code: null, message: null, warnings: [] })
const fail = (message: string): UnityResult => ({ ok: false, data: null, code: 'X', message, warnings: [] })
const flush = () => new Promise<void>((r) => setImmediate(r))

type StatusStep = UnityResult | 'never'
function setup(opts: { changed?: number; changedFn?: () => number; first?: boolean; statuses?: StatusStep[]; exe?: boolean; state?: UnityPlayState | null; delay?: () => Promise<void>; swapBuild?: () => void } = {}) {
  const calls: string[][] = []
  const launched: Array<{ exe: string; args: string[]; killed: boolean; exit: () => void }> = []
  const editorStops: string[] = []
  const keepaliveTouches: string[] = []
  const stateBox: { current: UnityPlayState | null; writes: UnityPlayState[] } = { current: opts.state ?? null, writes: [] }
  let statusIdx = 0
  const statuses: StatusStep[] = opts.statuses ?? [
    ok({ status: 'running', buildId: 'b1' }),
    ok({ status: 'completed', buildId: 'b1', result: 'Succeeded', failed: false, errors: [], buildTimeMs: 17000 }),
  ]
  const cli = {
    async call(args: readonly string[]) {
      calls.push([...args])
      if (args[0] === 'command' && args[1] === 'build' && args[2] === 'run') return ok({ status: 'queued', buildId: 'b1' })
      if (args[0] === 'command' && args[1] === 'build' && args[2] === 'status') return statuses[Math.min(statusIdx++, statuses.length - 1)] as UnityResult
      return ok({})
    },
  }
  const play = createUnityPlay({
    playCopyDir: () => COPY,
    syncPlayCopy: async () => ({ changed: opts.changedFn?.() ?? opts.changed ?? 3, removed: 0, first: opts.first ?? true }),
    swapBuild: opts.swapBuild ? () => opts.swapBuild?.() : undefined,
    readState: () => stateBox.current,
    writeState: (_dir, s) => { stateBox.current = s; stateBox.writes.push({ ...s }) },
    exeExists: () => opts.exe ?? true,
    cli,
    editor: {
      start: async () => ({ ok: true, message: 'starting' }),
      status: async () => ({ state: 'ready' }),
      stop: async (p: string) => { editorStops.push(p); return { ok: true, message: 'closed' } },
    },
    launch: (exe, args) => {
      let resolveExit: (v: unknown) => void = () => {}
      const rec = { exe, args, killed: false, exit: () => resolveExit(undefined) }
      launched.push(rec)
      return { pid: 42, kill: () => { rec.killed = true }, exited: new Promise((r) => { resolveExit = r }) }
    },
    touchKeepalive: (d) => { keepaliveTouches.push(d) },
    delay: opts.delay ?? (async () => {}),
    now: () => 1000,
  })
  return { play, calls, launched, editorStops, stateBox, keepaliveTouches }
}

test('(2) play: exact build run args, exact status args, buildId match, expectedMs from buildTimeMs', async () => {
  const { play, calls, launched } = setup({ statuses: [
    ok({ status: 'completed', buildId: 'stale', result: 'Succeeded', failed: false, buildTimeMs: 1 }),
    ok({ status: 'running', buildId: 'b1' }),
    ok({ status: 'completed', buildId: 'b1', result: 'Succeeded', failed: false, errors: [], buildTimeMs: 17000 }),
  ] })
  const j = await play.play(ROOT)
  equal(j.phase, 'run'); equal(j.firstTime, true); equal(j.expectedMs, 17000)
  deepEqual(calls[0], ['command', 'build', 'run', '--target', 'StandaloneWindows64', '--output-path', EXE, '--options', '["Development"]', '--confirm', 'true', '--project-path', PROJECT])
  deepEqual(calls[1], ['command', 'build', 'status', '--project-path', PROJECT])
  equal(calls.filter((c) => c[2] === 'status').length, 3, 'stale buildId completion is ignored')
  equal(launched.length, 1); equal(launched[0].exe, EXE)
})

test('(2) failed status call is retried up to 10 times, then succeeds', async () => {
  const steps: StatusStep[] = Array.from({ length: 10 }, () => fail('editor busy'))
  steps.push(ok({ status: 'completed', buildId: 'b1', result: 'Succeeded', failed: false, buildTimeMs: 5 }))
  const { play, calls } = setup({ statuses: steps })
  equal((await play.play(ROOT)).phase, 'run')
  equal(calls.filter((c) => c[2] === 'status').length, 11)
})

test('(2) >10 failed status calls fail the job', async () => {
  const { play, launched } = setup({ statuses: [fail('busy')] })
  const j = await play.play(ROOT)
  equal(j.phase, 'failed'); match(j.errors.join(' '), /busy/); equal(launched.length, 0)
})

test('(2) failed build errors become "file:line message"', async () => {
  const { play, launched } = setup({ statuses: [ok({ status: 'completed', buildId: 'b1', result: 'Failed', failed: true, errors: [{ file: 'Assets\\A.cs', line: 12, message: 'CS1002 ; expected' }] })] })
  const j = await play.play(ROOT)
  equal(j.phase, 'failed'); deepEqual(j.errors, ['Assets\\A.cs:12 CS1002 ; expected']); equal(launched.length, 0)
})

test('(1) play/prepare/stop/second play never close the Editor; closeEditor does', async () => {
  const { play, editorStops } = setup()
  await play.prepare(ROOT)
  await play.play(ROOT)
  await play.stop()
  await play.play(ROOT)
  deepEqual(editorStops, [])
  equal((await play.closeEditor(ROOT)).ok, true)
  deepEqual(editorStops, [PROJECT])
})

test('(1) stop during build only cancels the flow; Editor keeps running', async () => {
  const holder: { release: (() => void) | null } = { release: null }
  const { play, editorStops } = setup({
    statuses: ['never'],
    delay: () => new Promise<void>((r) => { holder.release = r }),
  })
  // 'never' statuses are unreachable: delay blocks before the first poll
  const pending = play.play(ROOT)
  await flush(); await flush(); await flush()
  equal(play.job()?.phase, 'build')
  await play.stop()
  holder.release?.()
  await pending
  equal(play.job()?.phase, 'stopped'); deepEqual(editorStops, [])
})

test('(3) builtOk=false persisted before build; true after success with buildTimeMs', async () => {
  const { play, stateBox } = setup()
  await play.play(ROOT)
  deepEqual(stateBox.writes, [
    { builtOk: false, buildTimeMs: 0 },
    { builtOk: true, buildTimeMs: 17000 },
  ])
})

test('(3) cancelled build leaves builtOk=false, so unchanged next play rebuilds instead of launching old game', async () => {
  const holder: { release: (() => void) | null; block: boolean } = { release: null, block: true }
  let changed = 4
  const stateBox: { current: UnityPlayState | null } = { current: null }
  let builds = 0
  const cli = { async call(args: readonly string[]) {
    if (args[2] === 'run') { builds++; return ok({ status: 'queued', buildId: 'b1' }) }
    if (args[2] === 'status') return holder.block
      ? ok({ status: 'running', buildId: 'b1' })
      : ok({ status: 'completed', buildId: 'b1', result: 'Succeeded', failed: false, buildTimeMs: 9 })
    return ok({})
  } }
  const launched: string[] = []
  const play = createUnityPlay({
    playCopyDir: () => COPY,
    syncPlayCopy: async () => ({ changed, removed: 0, first: builds === 0 }),
    readState: () => stateBox.current,
    writeState: (_d, s) => { stateBox.current = s },
    exeExists: () => true,
    cli,
    editor: { start: async () => ({ ok: true, message: '' }), status: async () => ({ state: 'ready' }), stop: async () => ({ ok: true, message: '' }) },
    launch: (exe) => { launched.push(exe); return { kill: () => {}, exited: new Promise(() => {}) } },
    delay: () => holder.block ? new Promise<void>((r) => { holder.release = r }) : Promise.resolve(),
  })
  const pending = play.play(ROOT)
  await flush(); await flush(); await flush()
  await play.stop(); holder.release?.(); await pending
  equal(stateBox.current?.builtOk, false)
  holder.block = false; changed = 0
  const j = await play.play(ROOT)
  equal(j.phase, 'run'); equal(builds, 2, 'rebuilt despite changed=0'); equal(launched.length, 1)
})

test('(3)+(4) plugin restart: seeded state builtOk + exe + unchanged skips unity/build and launches instantly, expectedMs restored', async () => {
  const { play, calls, launched } = setup({ changed: 0, first: false, exe: true, state: { builtOk: true, buildTimeMs: 17000 } })
  const j = await play.play(ROOT)
  equal(j.phase, 'run'); equal(j.expectedMs, 17000)
  deepEqual(calls, []); equal(launched.length, 1)
})

test('(3) missing exe forces rebuild even when unchanged and builtOk', async () => {
  const { play, calls } = setup({ changed: 0, first: false, exe: false, state: { builtOk: true, buildTimeMs: 3 } })
  equal((await play.play(ROOT)).phase, 'run')
  equal(calls.some((c) => c[2] === 'run'), true)
})

test('(5) play during prepare of same root joins it and launches, building once', async () => {
  const holder: { release: (() => void) | null } = { release: null }
  let builds = 0
  const cli = { async call(args: readonly string[]) {
    if (args[2] === 'run') { builds++; return ok({ status: 'queued', buildId: 'b1' }) }
    if (args[2] === 'status') return ok({ status: 'completed', buildId: 'b1', result: 'Succeeded', failed: false, buildTimeMs: 7 })
    return ok({})
  } }
  const launched: string[] = []
  const play = createUnityPlay({
    playCopyDir: () => COPY,
    syncPlayCopy: async () => new Promise((r) => { holder.release = () => r({ changed: 2, removed: 0, first: true }) }),
    readState: () => null,
    writeState: () => {},
    exeExists: () => true,
    cli,
    editor: { start: async () => ({ ok: true, message: '' }), status: async () => ({ state: 'ready' }), stop: async () => ({ ok: true, message: '' }) },
    launch: (exe) => { launched.push(exe); return { kill: () => {}, exited: new Promise(() => {}) } },
    delay: async () => {},
  })
  const prep = play.prepare(ROOT)
  await flush()
  const playing = play.play(ROOT)
  holder.release?.()
  const [pj, lj] = await Promise.all([prep, playing])
  equal(builds, 1); equal(launched.length, 1)
  equal(lj.phase, 'run'); match(pj.phase, /ready|run/)
})

test('prepare stops before run; stop closes running game', async () => {
  const { play, launched } = setup()
  equal((await play.prepare(ROOT)).phase, 'ready'); equal(launched.length, 0)
  await play.play(ROOT)
  await play.stop()
  equal(launched[0].killed, true); equal(play.job()?.phase, 'stopped')
})

test('play and prepare touch the copy keepalive', async () => {
  // Building flow: after sync, right before the build command, after the build.
  const building = setup()
  await building.play.prepare(ROOT)
  deepEqual(building.keepaliveTouches, [COPY, COPY, COPY])

  // Skipped build (unchanged + builtOk + exe): only the post-sync touch.
  const skipped = setup({ changed: 0, first: false, exe: true, state: { builtOk: true, buildTimeMs: 17000 } })
  await skipped.play.play(ROOT)
  deepEqual(skipped.keepaliveTouches, [COPY])
})

test('bg(1) failed background build writes builtOk=false, so the old game cannot launch next', async () => {
  const { play, launched, stateBox } = setup({ statuses: [
    ok({ status: 'running', buildId: 'b1' }),
    ok({ status: 'completed', buildId: 'b1', result: 'Succeeded', failed: false, buildTimeMs: 17000 }),
    ok({ status: 'completed', buildId: 'b1', result: 'Failed', failed: true, errors: [{ message: 'CS1002' }] }),
  ] })
  await play.play(ROOT)
  equal(stateBox.current?.builtOk, true)
  const j = await play.prepare(ROOT)
  equal(j.phase, 'run')
  equal(stateBox.current?.builtOk, false, 'background build persisted builtOk=false before building')
  equal(launched.length, 1)
})

test('bg(2) play syncs first: edits after background build discard build-next and rebuild', async () => {
  let changed = 3
  let swaps = 0
  const { play, calls, launched } = setup({ changedFn: () => changed, swapBuild: () => { swaps++ } })
  await play.play(ROOT)
  await play.prepare(ROOT) // background build-next ready
  changed = 2 // edits land after the background sync
  const j = await play.play(ROOT)
  equal(j.phase, 'run'); equal(swaps, 0, 'outdated build-next was not swapped in')
  equal(calls.filter((c) => c[2] === 'run').length, 3, 'play rebuilt instead of launching build-next')
  equal(launched.length, 2)
})

test('bg(3) game exit still updates the job after a background prepare bumped generation', async () => {
  const { play, launched } = setup({ swapBuild: () => {} })
  await play.play(ROOT)
  await play.prepare(ROOT) // background: ++generation
  launched[0].exit()
  await flush(); await flush()
  equal(play.job()?.phase, 'run'); equal(play.job()?.running, false, 'exit handler ran and background did not resurrect running:true')
})

test('bg(4) missing build-next on disk is a failure, never a launch', async () => {
  let changed = 3
  const { play, launched } = setup({ changedFn: () => changed, exe: false })
  await play.play(ROOT)
  await play.prepare(ROOT) // background build-next "succeeds" in the mock CLI
  changed = 0
  const j = await play.play(ROOT)
  equal(j.phase, 'failed'); equal(launched.length, 1, 'no launch when build-next/game.exe is missing and no swapBuild is given')
})
