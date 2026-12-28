import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUnityBuild, type UnityBuildDeps } from './unityBuild'
import { unityBuildCliArgs, validateVersionCode, validateVersionName } from './buildPlan'
import { helperState, helperDir } from './helperInstall'
import { parsePlayerSettings } from './projectSettings'

function project(): string {
  const root = mkdtempSync(join(tmpdir(), 'unity-build-'))
  mkdirSync(join(root, 'ProjectSettings'), { recursive: true })
  writeFileSync(join(root, 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 6000.0.0f1\n')
  writeFileSync(join(root, 'ProjectSettings', 'ProjectSettings.asset'), '%YAML 1.1\n  productName: My Game\n  bundleVersion: 1.0.0\n  AndroidBundleVersionCode: 3\n')
  mkdirSync(join(root, 'Packages'), { recursive: true })
  mkdirSync(join(root, 'Assets'), { recursive: true })
  return root
}
function harness(root: string, over: Partial<UnityBuildDeps> = {}) {
  const store = new Map<string, unknown>()
  const calls: Array<{ exe: string; args: string[]; env: Record<string, string | undefined> }> = []
  let statusCalls = 0
  const deps: UnityBuildDeps = {
    locateCli: () => 'unity',
    storage: { get: async (k) => store.get(k), set: async (k, v) => { store.set(k, v) } },
    exists: existsSync,
    gitStatus: async () => (++statusCalls === 1 ? [] : ['Packages/com.orcaplugins.unitybuilder/package.json']),
    runBuild: async (exe, args, opts) => {
      calls.push({ exe, args, env: opts.env })
      opts.onChild({ pid: 123, kill() {} })
      const out = args.find((a) => a.includes('-ubOut')) ? null : null
      const m = /-ubOut (\S+)/.exec(args.join(' '))
      if (m) { const p = m[1].replace(/"/g, ''); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, 'apk-bytes') }
      opts.onData('stdout', '[UnityBuilder] APPID=com.example.game\n[UnityBuilder] RESULT ok=1 output=x bytes=9\n')
      void out
      return { code: 0, stdout: '[UnityBuilder] RESULT ok=1 output=x bytes=9\n', stderr: '' }
    },
    ...over,
  }
  return { deps, calls, store, build: createUnityBuild(deps) }
}
const tick = () => new Promise((r) => setImmediate(r))

test('cli args shape and validators', () => {
  const a = unityBuildCliArgs({ root: 'C:\\P\\My Game', target: 'android', format: 'aab', development: true, output: 'C:\\P\\My Game\\Builds\\x.aab', versionName: '1.2.3', versionCode: '7' })
  assert.deepEqual(a.slice(0, 6), ['build', 'C:\\P\\My Game', '--target', 'Android', '--execute-method', 'OrcaUnityBuilder.BuildCommand.Run'])
  assert.equal(a.at(-2), '--allow-dirty-build'); assert.equal(a.at(-1), '--no-provenance')
  assert.match(a[7], /-ubOut "C:\/P\/My Game\/Builds\/x\.aab"/); assert.match(a[7], /-ubFormat aab/); assert.match(a[7], /-ubCode 7/)
  assert.equal(validateVersionName('../x') !== null, true); assert.equal(validateVersionCode('0') !== null, true)
  assert.equal(parsePlayerSettings('%YAML 1.1\n  productName: X\n')?.productName, 'X')
})

test('consent before helper install; passwords only via env; success lists changed files', async () => {
  const root = project(); const h = harness(root)
  const first = await h.build.start(root, { format: 'apk', keystorePass: 'ks-secret', keyaliasPass: 'ka-secret' })
  assert.equal(first.needsConsent, true); assert.equal(helperState(root), 'absent'); assert.equal(h.calls.length, 0)
  const r = await h.build.start(root, { format: 'apk', acceptHelper: true, keystorePass: 'ks-secret', keyaliasPass: 'ka-secret' })
  assert.equal(r.ok, true); assert.equal(helperState(root), 'ours')
  await tick(); await tick()
  const job = h.build.job(); assert.equal(job?.ok, true); assert.equal(job?.running, false)
  assert.ok(job?.changedFiles.includes('Packages/com.orcaplugins.unitybuilder/package.json'))
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].env.UB_KEYSTORE_PASS, 'ks-secret'); assert.equal(h.calls[0].env.UB_KEYALIAS_PASS, 'ka-secret')
  assert.equal(h.calls[0].args.join(' ').includes('ks-secret'), false); assert.equal(h.calls[0].args.join(' ').includes('ka-secret'), false)
  assert.match(h.calls[0].args.join(' '), /--execute-method OrcaUnityBuilder\.BuildCommand\.Run/)
})

test('refuses one-way mirror, open editor, and a second concurrent job; cancel works', async () => {
  const root = project()
  const oneWay = harness(root, { isOneWayMirror: async () => true })
  assert.match((await oneWay.build.start(root, { format: 'apk', acceptHelper: true })).message, /one-way mirror/)
  const open = harness(root, { lockHeld: () => true })
  assert.match((await open.build.start(root, { format: 'apk', acceptHelper: true })).message, /open in the Unity Editor/)

  let release!: (v: { code: number; stdout: string; stderr: string }) => void
  const slow = harness(root, { runBuild: async (_e, _a, opts) => { opts.onChild({ pid: 9, kill() { release({ code: -1, stdout: '', stderr: '' }) } }); return new Promise((res) => { release = res }) } })
  await slow.build.start(root, { format: 'web', acceptHelper: true })
  assert.match((await slow.build.start(root, { format: 'web', acceptHelper: true })).message, /already running/)
  assert.equal((await slow.build.cancel()).ok, true)
  await tick(); assert.match(slow.build.job()?.message ?? '', /^Build cancelled\./)
  assert.equal((await slow.build.cancel()).ok, false)
})

test('foreign helper folder is refused untouched', async () => {
  const root = project(); const dir = join(root, 'Packages', 'com.orcaplugins.unitybuilder')
  mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'package.json'), '{"name":"someone-else"}')
  const h = harness(root)
  const r = await h.build.start(root, { format: 'apk', acceptHelper: true })
  assert.equal(r.ok, false); assert.match(r.message, /not Unity Builder's helper/); assert.equal(h.calls.length, 0)
})

test('helper status and removeHelper: success clears approval and files', async () => {
  const root = project(); const h = harness(root)
  assert.deepEqual(h.build.helper(root), { state: 'absent', helperPath: helperDir(root) })
  await h.build.start(root, { format: 'apk', acceptHelper: true }); await tick()
  assert.equal(h.build.helper(root).state, 'ours'); assert.equal(h.store.get(`helperApproved:${root}`), true)
  const r = await h.build.removeHelper(root)
  assert.equal(r.ok, true); assert.match(r.message, /removed/); assert.equal(r.state, 'absent')
  assert.equal(helperState(root), 'absent'); assert.equal(h.store.get(`helperApproved:${root}`), false)
})

test('removeHelper refuses while a build runs or the editor is open', async () => {
  const root = project()
  const open = harness(root, { lockHeld: () => true })
  // install helper files directly (build would refuse while locked)
  const h0 = harness(root); await h0.build.start(root, { format: 'apk', acceptHelper: true }); await tick()
  assert.equal(helperState(root), 'ours')
  const locked = await open.build.removeHelper(root)
  assert.equal(locked.ok, false); assert.match(locked.message, /open in the Unity Editor/); assert.equal(helperState(root), 'ours')

  let release!: (v: { code: number; stdout: string; stderr: string }) => void
  const slow = harness(root, { runBuild: async (_e, _a, opts) => { opts.onChild({ pid: 9, kill() { release({ code: -1, stdout: '', stderr: '' }) } }); return new Promise((res) => { release = res }) } })
  await slow.build.start(root, { format: 'web', acceptHelper: true })
  slow.store.set(`helperApproved:${root}`, true)
  const running = await slow.build.removeHelper(root)
  assert.equal(running.ok, false); assert.match(running.message, /while a build is running/); assert.equal(helperState(root), 'ours')
  assert.equal(slow.store.get(`helperApproved:${root}`), true)
  await slow.build.cancel(); await tick()
})
