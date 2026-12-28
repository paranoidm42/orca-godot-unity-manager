import { test } from 'node:test'
import { deepEqual, equal, match } from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createUnityProjects, shortMessage, HEALTH_TIMEOUT_MS, INSTALL_TIMEOUT_MS } from './unityProjects'
import type { UnityResult } from './unityCli'

const fixture = (n: string) => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'))
function fake(data: unknown, extra: Partial<UnityResult> = {}) {
  const calls: Array<{ args: string[]; timeoutMs?: number }> = []
  const cli = { async call(args: readonly string[], options?: { timeoutMs?: number }): Promise<UnityResult> {
    calls.push({ args: [...args], timeoutMs: options?.timeoutMs })
    return { ok: true, data, code: null, message: null, warnings: [], ...extra }
  } }
  return { cli, calls }
}

test('inspect reads version/pipeline/target from files with no CLI call; size/health use CLI, health 180s', async () => {
  const { cli, calls } = fake(fixture('editors.json').data)
  const files: Record<string, string> = {
    'ProjectVersion.txt': 'm_EditorVersion: 6000.7.0f1\nm_EditorVersionWithRevision: 6000.7.0f1 (abc)',
    'manifest.json': '{"dependencies":{"com.unity.render-pipelines.universal":"17.0.0"}}',
    'GraphicsSettings.asset': 'm_ScriptableRenderPipeline:\n  {fileID: 0}',
  }
  const readText = (path: string) => Object.entries(files).find(([k]) => path.replace(/\\/g, '/').endsWith(k))?.[1] ?? null
  const p = createUnityProjects(cli, { readText, lastKnownTarget: () => 'Android' })
  const ins = await p.inspect('C:\\Game')
  equal(ins.ok, true); equal(ins.data?.version, '6000.7.0f1')
  equal(ins.data?.renderPipeline, 'Universal Render Pipeline (URP)')
  equal(ins.data?.buildTarget, 'Android'); equal(ins.data?.target, 'Android')
  equal(calls.length, 0)
  await p.size('C:\\Game'); await p.health('C:\\Game')
  deepEqual(calls.map(c => c.args), [['projects','size','C:\\Game'], ['projects','verify','C:\\Game']])
  equal(calls[1].timeoutMs, HEALTH_TIMEOUT_MS); equal(HEALTH_TIMEOUT_MS, 180_000)
})

test('inspect is NOT_A_PROJECT without ProjectVersion.txt; pipeline falls back to GraphicsSettings then Built-in', async () => {
  const { cli, calls } = fake({})
  const bare = createUnityProjects(cli)
  equal((await bare.inspect('C:\\Game')).code, 'NOT_A_PROJECT'); equal(calls.length, 0)
  const gs = (t: string) => (p: string) => p.includes('ProjectVersion') ? 'm_EditorVersion: 2022.3.62f3' : p.includes('GraphicsSettings') ? t : '{"dependencies":{}}'
  const srp = await createUnityProjects(cli, { readText: gs('m_ScriptableRenderPipeline:\n  {fileID: 11500000, guid: abc123, type: 3}') }).inspect('C:\\Game')
  equal(srp.data?.renderPipeline, 'Scriptable Render Pipeline')
  const builtin = await createUnityProjects(cli, { readText: gs('m_ScriptableRenderPipeline:\n  {fileID: 0}') }).inspect('C:\\Game')
  equal(builtin.data?.renderPipeline, 'Built-in Render Pipeline')
  equal(builtin.data?.buildTarget, undefined)
})

test('recorded editors/license fixtures parse as typed results', async () => {
  equal((await createUnityProjects(fake(fixture('editors.json').data).cli).editors()).data?.items[0].version, '6000.7.0f1')
  const lic = await createUnityProjects(fake(fixture('license-status.json').data).cli).licenses()
  equal(lic.data?.active, true); equal(lic.data?.licenses?.[0].product, 'Unity Pro')
})

test('recorded NOT_A_PROJECT error maps to a short message', async () => {
  const e = fixture('projects-size-not-a-project.json')
  const { cli } = fake(null, { ok: false, code: e.errors[0].code, message: e.errors[0].message })
  const r = await createUnityProjects(cli).size('.')
  equal(r.ok, false); equal(r.code, 'NOT_A_PROJECT'); equal(r.message, 'Not a Unity project.')
  equal(shortMessage('CLI_MISSING'), 'Unity CLI not found.')
})

test('cleanPreview dry-runs; clean reruns preview, refuses mismatch, then --yes', async () => {
  const calls: string[][] = []
  const cli = { async call(args: readonly string[]): Promise<UnityResult> {
    calls.push([...args])
    const dry = args.includes('--dry-run')
    return { ok: true, data: dry ? { folders: ['Library', 'Temp'] } : {}, code: null, message: null, warnings: [] }
  } }
  const p = createUnityProjects(cli)
  const prev = await p.cleanPreview('C:\Game')
  deepEqual(prev.folders, ['Library', 'Temp'])
  deepEqual(calls[0], ['projects','clean','C:\Game','--dry-run'])
  const mismatch = await p.clean('C:\Game', ['Library'])
  equal(mismatch.ok, false); equal(mismatch.code, 'CONFIRM_MISMATCH'); deepEqual(mismatch.folders, ['Library','Temp'])
  equal(calls.some(c => c.includes('--yes')), false)
  const ok = await p.clean('C:\Game', ['Temp','Library'])
  equal(ok.ok, true); deepEqual(ok.folders, ['Library','Temp'])
  deepEqual(calls.at(-1), ['projects','clean','C:\Game','--yes'])
  // lock refusal: no CLI call
  const before = calls.length
  const locked = createUnityProjects(cli, { lockHeld: () => true })
  equal((await locked.cleanPreview('C:\Game')).code, 'EDITOR_RUNNING')
  equal(calls.length, before)
  equal((await p.clean('C:\Game', ['Assets'])).code, 'BAD_FOLDER')
})

test('installs are one background job: immediate reply, 3h timeout, second refused, validation, plan', async () => {
  let release!: () => void
  const gate = new Promise<void>(r => { release = r })
  const calls: Array<{ args: string[]; timeoutMs?: number }> = []
  const cli = { async call(args: readonly string[], options?: { timeoutMs?: number }): Promise<UnityResult> {
    calls.push({ args: [...args], timeoutMs: options?.timeoutMs })
    await gate
    return { ok: true, data: {}, code: null, message: null, warnings: [] }
  } }
  const p = createUnityProjects(cli)
  equal((await p.installModules('bad-version', [], { acceptEula: true })).code, 'BAD_ARGS')
  equal((await p.installModules('6000.0.0f1', ['WebGL!'], { acceptEula: true })).code, 'BAD_ARGS')
  equal((await p.installModules('6000.0.0f1', [])).needsEula, true); equal((await p.installModules('6000.0.0f1', [])).code, 'NEEDS_EULA')
  equal(calls.length, 0)
  const started = await p.installModules('6000.0.0f1', ['webgl'], { acceptEula: true })
  equal(started.ok, true); equal(started.data?.running, true); equal(typeof started.data?.startedAt, 'string')
  equal(calls[0].timeoutMs, INSTALL_TIMEOUT_MS); equal(INSTALL_TIMEOUT_MS, 3 * 60 * 60 * 1000)
  deepEqual(calls[0].args, ['install-modules','--editor-version','6000.0.0f1','--accept-eula','-m','webgl'])
  equal((await p.installModules('6000.0.0f1', ['webgl'], { acceptEula: true })).code, 'INSTALL_LOCKED')
  equal(p.installJob().running, true)
  release()
  await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r))
  equal(p.installJob().running, false); equal(p.installJob().ok, true)
  const plan = await p.installPlan('6000.0.0f1', ['webgl'])
  equal(plan.ok, true)
  deepEqual(calls.at(-1)?.args, ['install-modules','--editor-version','6000.0.0f1','--dry-run','-m','webgl'])
  equal((await p.installPlan('nope')).code, 'BAD_ARGS')
})


