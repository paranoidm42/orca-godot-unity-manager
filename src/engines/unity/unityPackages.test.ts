import { test } from 'node:test'
import { deepEqual, equal, match } from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createUnityPackages, isAssetsPath, isUnityPackagePath, PACKAGE_TIMEOUT_MS } from './unityPackages'
import type { UnityResult } from './unityCli'

const ROOT = 'C:\\Games\\Snow'
const PKG = 'C:\\Pkgs\\cool.unitypackage'
const fixture = JSON.parse(readFileSync(new URL('./fixtures/assets-inspect.json', import.meta.url), 'utf8'))
const ok = (data: unknown): UnityResult => ({ ok: true, data, code: null, message: null, warnings: [] })

function fake(opts: { locked?: boolean; oneWay?: boolean; existing?: string[]; deferred?: boolean } = {}) {
  const calls: Array<{ args: string[]; timeoutMs?: number }> = []
  let release: ((r: UnityResult) => void) | null = null
  const cli = { async call(args: readonly string[], options?: { timeoutMs?: number }) {
    calls.push({ args: [...args], timeoutMs: options?.timeoutMs })
    if (opts.deferred) return new Promise<UnityResult>((res) => { release = res })
    return args[1] === 'inspect' ? ok(fixture.data) : ok({})
  } }
  const pkgs = createUnityPackages(cli, {
    lockHeld: () => !!opts.locked,
    isOneWayMirror: async () => !!opts.oneWay,
    exists: (p) => (opts.existing ?? []).includes(p),
    now: () => 1000,
  })
  return { pkgs, calls, release: (r: UnityResult) => release?.(r) }
}

test('inspect maps fixture and counts .cs/.dll entries as scripts', async () => {
  const { pkgs, calls } = fake()
  const res = await pkgs.inspect(PKG)
  equal(res.ok, true)
  deepEqual(calls[0].args, ['assets', 'inspect', PKG])
  equal(res.data?.count, 2)
  equal(res.data?.totalSize, 6)
  equal(res.data?.signed, false)
  equal(res.data?.scripts, 0)

  const withScripts = fake()
  // fixture clone with script entries via a fresh fake is covered by the deferred path below
  void withScripts
})

test('inspect counts scripts and refuses relative / wrong-extension files', async () => {
  const calls: string[][] = []
  const cli = { async call(args: readonly string[]) {
    calls.push([...args])
    return ok({ count: 3, totalSize: 9, signed: true, entries: [
      { path: 'Assets/a.cs', size: 1 }, { path: 'Assets/b.DLL', size: 2 }, { path: 'Assets/c.txt', size: 6 },
    ] })
  } }
  const pkgs = createUnityPackages(cli, {})
  const res = await pkgs.inspect(PKG)
  equal(res.data?.scripts, 2)
  equal(res.data?.signed, true)

  equal((await pkgs.inspect('relative\\x.unitypackage')).ok, false)
  equal((await pkgs.inspect('C:\\x.zip')).ok, false)
  equal(calls.length, 1)
  equal(isUnityPackagePath('/tmp/x.UnityPackage'), true)
  equal(isUnityPackagePath('C:\\x.unitypackage'), true)
})

test('import refuses unconfirmed, locked, one-way mirror and bad file without calling CLI', async () => {
  equal((await fake().pkgs.import(ROOT, PKG, false)).ok, false)
  match((await fake().pkgs.import(ROOT, PKG)).message, /Confirm/)
  match((await fake({ locked: true }).pkgs.import(ROOT, PKG, true)).message, /Editor/)
  match((await fake({ oneWay: true }).pkgs.import(ROOT, PKG, true)).message, /one-way mirror/)
  const bad = fake()
  equal((await bad.pkgs.import(ROOT, 'x.unitypackage', true)).ok, false)
  equal(bad.calls.length, 0)
})

test('import runs as one background job with 30 min timeout; second start refused', async () => {
  const { pkgs, calls, release } = fake({ deferred: true })
  const started = await pkgs.import(ROOT, PKG, true)
  equal(started.ok, true)
  equal(pkgs.job().running, true)
  equal(pkgs.job().action, 'import')
  deepEqual(calls[0].args, ['assets', 'import', PKG, '--project-path', ROOT])
  equal(calls[0].timeoutMs, PACKAGE_TIMEOUT_MS)
  equal(PACKAGE_TIMEOUT_MS, 30 * 60 * 1000)
  equal((await pkgs.import(ROOT, PKG, true)).ok, false)
  release(ok({}))
  await new Promise((r) => setTimeout(r, 0))
  equal(pkgs.job().running, false)
  equal(pkgs.job().ok, true)
})

test('export builds args with --no-sign and --no-dependencies only when false', async () => {
  const a = fake({ deferred: true })
  equal((await a.pkgs.export(ROOT, ['Assets/Foo', 'Assets/Bar.cs'], 'C:\\out\\p.unitypackage', false)).ok, true)
  deepEqual(a.calls[0].args, ['assets', 'export', 'Assets/Foo', 'Assets/Bar.cs', '-o', 'C:\\out\\p.unitypackage', '--project-path', ROOT, '--no-dependencies', '--no-sign'])
  a.release(ok({}))

  const b = fake()
  await b.pkgs.export(ROOT, ['Assets/Foo'], 'C:\\out\\p.unitypackage', true)
  equal(b.calls[0].args.includes('--no-dependencies'), false)
  equal(b.calls[0].args.at(-1), '--no-sign')
})

test('export refuses existing output, paths outside Assets/, ".." and locked editor', async () => {
  const existing = fake({ existing: ['C:\\out\\p.unitypackage'] })
  match((await existing.pkgs.export(ROOT, ['Assets/Foo'], 'C:\\out\\p.unitypackage')).message, /already exists/)
  equal(existing.calls.length, 0)

  for (const badPath of ['Packages/Foo', '../Foo', 'Assets/../Foo', 'C:\\Assets\\Foo', '']) {
    const f = fake()
    equal((await f.pkgs.export(ROOT, [badPath], 'C:\\out\\p.unitypackage')).ok, false, badPath)
    equal(f.calls.length, 0, badPath)
  }
  equal(isAssetsPath('Assets'), true)
  equal(isAssetsPath('Assets\\Foo\\a.cs'), true)
  equal(isAssetsPath('Assets/../x'), false)

  match((await fake({ locked: true }).pkgs.export(ROOT, ['Assets/Foo'], 'C:\\out\\p.unitypackage')).message, /Editor/)
  // One-way mirror does not block export (nothing is written into the project).
  equal((await fake({ oneWay: true }).pkgs.export(ROOT, ['Assets/Foo'], 'C:\\out\\p.unitypackage')).ok, true)
})
