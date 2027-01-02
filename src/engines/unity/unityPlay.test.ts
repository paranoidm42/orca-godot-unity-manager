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
function setup(opts: { changed?: number; changedFn?: () => number; first?: boolean; statuses?: StatusStep[]; exe?: boolean; state?: UnityPlayState | null; delay?: () => Promise<void>; swapBuild?: () => void; failOnBuildRun?: number; compileErrors?: Array<{ file: string; line: number | null; code: string; message: string }>; scenes?: () => Promise<{ key: string; list: string[] }> } = {}) {
  const calls: string[][] = []
  const launched: Array<{ exe: string; args: string[]; killed: boolean; exit: () => void }> = []
  const editorStops: string[] = []
  const compileCalls: string[] = []
  let buildRuns = 0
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
      if (args[0] === 'command' && args[1] === 'build' && args[2] === 'run') return ++buildRuns === opts.failOnBuildRun ? fail('Scripts have compiler errors') : ok({ status: 'queued', buildId: 'b1' })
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
    scenes: opts.scenes,
    cli,
    editor: {
      start: async () => ({ ok: true, message: 'starting' }),
      status: async () => ({ state: 'ready' }),
      stop: async (p: string) => { editorStops.push(p); return { ok: true, message: 'closed' } },
      compile: async (p: string) => { compileCalls.push(p); const errs = opts.compileErrors ?? []; return { ok: errs.length === 0, code: errs.length ? 'CS0323' : null, message: errs.length ? 'Compilation failed.' : 'No compile errors.', errors: errs } },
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
  return { play, calls, launched, editorStops, stateBox, keepaliveTouches, compileCalls }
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

test('build run refused + compile ok (stale errors): compile once, build once more, launch', async () => {
  const { play, calls, launched, compileCalls } = setup({ failOnBuildRun: 1 })
  const j = await play.play(ROOT)
  equal(j.phase, 'run'); equal(j.ok, true)
  deepEqual(compileCalls, [PROJECT])
  equal(calls.filter((c) => c[2] === 'run').length, 2)
  equal(launched.length, 1)
})

test('build run refused + real compile errors: fail listing file:line code message, no retry, no launch', async () => {
  const { play, calls, launched, compileCalls } = setup({ failOnBuildRun: 1, compileErrors: [{ file: 'Assets\\Broken.cs', line: 7, code: 'CS1525', message: "Invalid expression term ';'" }] })
  const j = await play.play(ROOT)
  equal(j.phase, 'failed')
  deepEqual(j.errors, ["Assets\\Broken.cs:7 CS1525 Invalid expression term ';'"])
  deepEqual(compileCalls, [PROJECT])
  equal(calls.filter((c) => c[2] === 'run').length, 1)
  equal(launched.length, 0)
})

test('bg: build run refused + real compile errors keeps game in run phase, lists errors, no relaunch', async () => {
  const { play, calls, launched, compileCalls } = setup({ failOnBuildRun: 2, compileErrors: [{ file: 'Assets\\Bg.cs', line: 3, code: 'CS1002', message: '; expected' }] })
  await play.play(ROOT)
  equal(launched.length, 1)
  const j = await play.prepare(ROOT)
  equal(j.phase, 'run'); equal(j.running, true)
  deepEqual(j.errors, ['Assets\\Bg.cs:3 CS1002 ; expected'])
  deepEqual(compileCalls, [PROJECT])
  equal(calls.filter((c) => c[2] === 'run').length, 2)
  equal(launched.length, 1)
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
    editor: { start: async () => ({ ok: true, message: '' }), status: async () => ({ state: 'ready' }), stop: async () => ({ ok: true, message: '' }), compile: async () => ({ ok: true, code: null, message: '', errors: [] }) },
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
  let state: UnityPlayState | null = null
  const cli = { async call(args: readonly string[]) {
    if (args[2] === 'run') { builds++; return ok({ status: 'queued', buildId: 'b1' }) }
    if (args[2] === 'status') return ok({ status: 'completed', buildId: 'b1', result: 'Succeeded', failed: false, buildTimeMs: 7 })
    return ok({})
  } }
  const launched: string[] = []
  const play = createUnityPlay({
    playCopyDir: () => COPY,
    syncPlayCopy: async () => holder.release ? { changed: 0, removed: 0, first: false } : new Promise((r) => { holder.release = () => r({ changed: 2, removed: 0, first: true }) }),
    readState: () => state,
    writeState: (_dir, s) => { state = s },
    exeExists: () => true,
    cli,
    editor: { start: async () => ({ ok: true, message: '' }), status: async () => ({ state: 'ready' }), stop: async () => ({ ok: true, message: '' }), compile: async () => ({ ok: true, code: null, message: '', errors: [] }) },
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

test('class layout incompatible build error: compile once, rebuild once, launch', async () => {
  const { play, calls, launched, compileCalls } = setup({ statuses: [
    ok({ status: 'completed', buildId: 'b1', result: 'Failed', failed: true, errors: [{ file: 'Assets\\A.cs', line: 1, message: 'class layout is incompatible (recompile the affected assets)' }] }),
    ok({ status: 'completed', buildId: 'b1', result: 'Succeeded', failed: false, errors: [], buildTimeMs: 5 }),
  ] })
  const j = await play.play(ROOT)
  equal(j.phase, 'run'); equal(j.auto, false)
  deepEqual(compileCalls, [PROJECT])
  equal(calls.filter((c) => c[2] === 'run').length, 2)
  equal(launched.length, 1)
})

test('class layout incompatible twice: compile once, rebuild once, then fail', async () => {
  const { play, calls, launched, compileCalls } = setup({ statuses: [
    ok({ status: 'completed', buildId: 'b1', result: 'Failed', failed: true, errors: [{ message: 'class layout is incompatible' }] }),
  ] })
  const j = await play.play(ROOT)
  equal(j.phase, 'failed')
  deepEqual(compileCalls, [PROJECT])
  equal(calls.filter((c) => c[2] === 'run').length, 2)
  equal(launched.length, 0)
})

test('scenes: --scenes JSON arg passed, scene stored in state', async () => {
  const scenes = async () => ({ key: 'Assets/B.unity', list: ['Assets/B.unity', 'Assets/A.unity'] })
  const { play, calls, stateBox } = setup({ scenes })
  equal((await play.play(ROOT)).phase, 'run')
  const run = calls.find((c) => c[2] === 'run')!
  equal(run[run.indexOf('--scenes') + 1], '["Assets/B.unity","Assets/A.unity"]')
  deepEqual(stateBox.writes, [
    { builtOk: false, buildTimeMs: 0, scene: 'Assets/B.unity' },
    { builtOk: true, buildTimeMs: 17000, scene: 'Assets/B.unity' },
  ])
})

test('scenes: different chosen scene rebuilds even when unchanged and builtOk', async () => {
  let key = 'Assets/A.unity'
  const scenes = async () => ({ key, list: [key, 'Assets/A.unity'].filter((v, i, a) => a.indexOf(v) === i) })
  const { play, calls } = setup({ changed: 0, first: false, exe: true, state: { builtOk: true, buildTimeMs: 5, scene: 'Assets/A.unity' }, scenes })
  await play.play(ROOT)
  equal(calls.some((c) => c[2] === 'run'), false, 'same scene skips build')
  key = 'Assets/B.unity'
  await play.play(ROOT)
  equal(calls.filter((c) => c[2] === 'run').length, 1, 'scene change rebuilds')
})

test('scenes: empty enabled list and nothing chosen passes no --scenes', async () => {
  const { play, calls } = setup({ scenes: async () => ({ key: '', list: [] }) })
  equal((await play.play(ROOT)).phase, 'run')
  const run = calls.find((c) => c[2] === 'run')!
  equal(run.includes('--scenes'), false)
})

test('scenes: play joining a prepare for another scene does not launch it; fresh flow rebuilds for the new scene', async () => {
  const holder: { release: (() => void) | null; block: boolean } = { release: null, block: true }
  let key = 'Assets/A.unity'
  let builds = 0
  const runArgs: string[][] = []
  const cli = { async call(args: readonly string[]) {
    if (args[2] === 'run') { builds++; runArgs.push([...args]); return ok({ status: 'queued', buildId: 'b1' }) }
    if (args[2] === 'status') return ok({ status: 'completed', buildId: 'b1', result: 'Succeeded', failed: false, errors: [], buildTimeMs: 7 })
    return ok({})
  } }
  const launched: string[] = []
  const play = createUnityPlay({
    playCopyDir: () => COPY,
    syncPlayCopy: async () => ({ changed: 3, removed: 0, first: true }),
    scenes: async () => ({ key, list: [key] }),
    readState: () => null,
    writeState: () => {},
    exeExists: () => true,
    cli,
    editor: { start: async () => ({ ok: true, message: '' }), status: async () => ({ state: 'ready' }), stop: async () => ({ ok: true, message: '' }), compile: async () => ({ ok: true, code: null, message: '', errors: [] }) },
    launch: (exe) => { launched.push(exe); return { kill: () => {}, exited: new Promise(() => {}) } },
    delay: () => holder.block ? new Promise<void>((r) => { holder.release = r }) : Promise.resolve(),
  })
  const prep = play.prepare(ROOT)
  await flush(); await flush(); await flush()
  equal(builds, 1, 'prepare build for scene A started (blocked in status poll)')
  key = 'Assets/B.unity' // user picks another scene while prepare is running
  const playing = play.play(ROOT)
  holder.block = false; holder.release?.()
  const [pj, lj] = await Promise.all([prep, playing])
  equal(lj.phase, 'run'); equal(lj.ok, true)
  equal(builds, 2, 'scene A build was not launched; a fresh flow rebuilt')
  equal(launched.length, 1, 'only the fresh scene B build launched')
  equal(runArgs[1][runArgs[1].indexOf('--scenes') + 1], '["Assets/B.unity"]')
  match(pj.phase, /ready|run/)
})

test('prepare sets job.auto, play does not', async () => {
  const { play } = setup()
  equal((await play.prepare(ROOT)).auto, true)
  equal((await play.play(ROOT)).auto, false)
})


test('concurrent same-root plays share one pending promise; latest orientation wins; waiting until launch', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const { play, launched } = setup({ delay: () => gate })
  const p1 = play.play(ROOT, 'portrait')
  await flush(); await flush()
  const p2 = play.play(ROOT, 'landscape')
  equal(p1, p2, 'same pending promise shared')
  equal(play.job()!.waiting, true, 'waiting from the Play press')
  equal(play.job()!.orientation, 'landscape', 'latest orientation wins while pending')
  release()
  const done = await p1
  equal(done.ok, true); equal(launched.length, 1, 'launched exactly once')
  equal(play.job()!.orientation, 'landscape')
  equal(play.job()!.waiting, false, 'waiting cleared after launch')
  equal(done.waiting, false)
})

test('stop() cancels a pending Play: no launch, waiting cleared', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const { play, launched } = setup({ delay: () => gate })
  const p1 = play.play(ROOT)
  await flush(); await flush()
  equal(play.job()!.waiting, true)
  await play.stop()
  equal(play.job()!.waiting, false, 'stop clears waiting')
  release()
  const done = await p1
  equal(launched.length, 0, 'cancelled Play never launches')
  equal(done.phase, 'stopped')
})

test('Play joining a failed prepare is never dropped: fresh flow (auto false) launches', async () => {
  const { play, launched } = setup({
    statuses: [
      ok({ status: 'completed', buildId: 'b1', result: 'Failed', failed: true, errors: [{ message: 'boom' }] }),
      ok({ status: 'completed', buildId: 'b1', result: 'Succeeded', failed: false, errors: [], buildTimeMs: 17000 }),
    ],
  })
  const prep = play.prepare(ROOT)
  const playing = play.play(ROOT)
  const [pj, lj] = await Promise.all([prep, playing])
  equal(pj.auto, true)
  equal(lj.ok, true, 'fresh flow after the failed prepare launched')
  equal(lj.auto, false, 'fresh flow is not auto')
  equal(launched.length, 1, 'launched once by the fresh flow')
})

test('edits made during a joined prepare are built before the game opens', async () => {
  const { play, calls, launched } = setup({ changed: 1 })
  const prep = play.prepare(ROOT)
  await Promise.all([prep, play.play(ROOT)])
  equal(calls.filter((c) => c[2] === 'run').length, 2); equal(launched.length, 1)
})

test('stop during a joined prepare: the waiting Play never opens the game', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const { play, launched } = setup({ delay: () => gate })
  void play.prepare(ROOT); await flush()
  const pressed = play.play(ROOT); await flush()
  await play.stop(); release(); await pressed; await flush()
  equal(launched.length, 0); equal(play.job()?.phase, 'stopped')
})
