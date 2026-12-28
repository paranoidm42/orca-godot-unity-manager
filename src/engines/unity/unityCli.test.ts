import { test } from 'node:test'
import { deepEqual, equal, match } from 'node:assert/strict'
import { createUnityCli, compareVersions, stripSensitive } from './unityCli'
import type { UnityCliDeps } from './unityCli'
import type { CommandResult, PathEnv } from '../../ports'

const winEnv = (env: Record<string, string | undefined> = {}): PathEnv => ({
  platform: 'win32',
  home: 'C:\\Users\\tester',
  env: { LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local', ...env },
})

function makeCli(opts: {
  env?: PathEnv
  existing?: Iterable<string>
  setting?: string
  run: UnityCliDeps['run']
}): UnityCliDeps & { calls: Array<{ cmd: string; args: string[] }> } {
  const existing = new Set(opts.existing ?? [])
  const calls: Array<{ cmd: string; args: string[] }> = []
  return {
    env: opts.env ?? winEnv(),
    exists: (path) => existing.has(path),
    setting: opts.setting,
    calls,
    run: async (cmd, args, timeoutMs) => {
      calls.push({ cmd, args: [...args] })
      return opts.run(cmd, args, timeoutMs)
    },
  }
}

const EXE = 'C:\\Users\\tester\\AppData\\Local\\Unity\\bin\\unity.exe'
const okRun = (data: unknown, extra: object = {}): UnityCliDeps['run'] =>
  async () => ({ code: 0, stdout: JSON.stringify({ success: true, data, warnings: [], ...extra }), stderr: '' })

test('locate prefers setting, then PATH, then LOCALAPPDATA Unity bin', () => {
  const settingExe = 'D:\\tools\\unity.exe'
  const pathExe = 'C:\\bin\\unity.exe'
  const env = winEnv({ PATH: 'C:\\bin' })

  equal(createUnityCli(makeCli({ env, existing: [EXE, pathExe, settingExe], setting: settingExe, run: okRun(null) })).locate(), settingExe)
  equal(createUnityCli(makeCli({ env, existing: [EXE, pathExe], run: okRun(null) })).locate(), pathExe)
  equal(createUnityCli(makeCli({ env, existing: [EXE], run: okRun(null) })).locate(), EXE)
  equal(createUnityCli(makeCli({ env, existing: [], run: okRun(null) })).locate(), null)
})

test('call appends flags, passes timeout, parses envelope and strips sensitive keys recursively', async () => {
  let seenTimeout: number | undefined
  const deps = makeCli({
    existing: [EXE],
    run: async (_c, _a, t) => {
      seenTimeout = t
      return {
        code: 0,
        stdout: JSON.stringify({
          success: true,
          data: { name: 'Game', organizationId: 'org-1', nested: [{ email: 'a@b.c', machineId: 'm', keep: 1 }] },
          warnings: [{ organizationName: 'Acme', text: 'hi' }],
        }),
        stderr: '',
      }
    },
  })
  const cli = createUnityCli(deps)
  const res = await cli.call(['projects', 'info'], { timeoutMs: 1234 })
  equal(res.ok, true)
  equal(res.code, null)
  deepEqual(res.data, { name: 'Game', nested: [{ keep: 1 }] })
  deepEqual(res.warnings, [{ text: 'hi' }])
  equal(seenTimeout, 1234)
  deepEqual(deps.calls[0].args, ['projects', 'info', '--json', '--no-banner', '--non-interactive'])
})

test('call parses envelope even when exit code is non-zero', async () => {
  const cli = createUnityCli(makeCli({
    existing: [EXE],
    run: async () => ({
      code: 8,
      stdout: JSON.stringify({ success: false, data: null, errors: [{ code: 'BUILD_FAILED', message: 'boom' }], warnings: ['w'] }),
      stderr: '',
    }),
  }))
  const res = await cli.call(['build'])
  equal(res.ok, false)
  equal(res.code, 'BUILD_FAILED')
  equal(res.message, 'boom')
  deepEqual(res.warnings, ['w'])
})

test('missing CLI and bad JSON map to CLI_MISSING and BAD_OUTPUT without leaking args', async () => {
  const missing = await createUnityCli(makeCli({ existing: [], run: okRun(null) })).call(['projects', 'info'])
  equal(missing.code, 'CLI_MISSING')

  const bad = await createUnityCli(makeCli({
    existing: [EXE],
    run: async () => ({ code: 0, stdout: 'not json secret-arg-value', stderr: '' }),
  })).call(['projects', 'info'])
  equal(bad.code, 'BAD_OUTPUT')
  equal(bad.message?.includes('secret-arg-value'), false)
})

test('version requires >= 1.3.0', async () => {
  const good = await createUnityCli(makeCli({ existing: [EXE], run: okRun({ version: '1.3.0' }) })).version()
  equal(good.ok, true)
  equal(good.version, '1.3.0')

  const old = await createUnityCli(makeCli({ existing: [EXE], run: okRun({ version: '1.2.9' }) })).version()
  equal(old.ok, false)
  equal(old.code, 'VERSION_TOO_OLD')
  equal(old.version, '1.2.9')

  const missing = await createUnityCli(makeCli({ existing: [], run: okRun(null) })).version()
  equal(missing.code, 'CLI_MISSING')
})

test('compareVersions and stripSensitive handle dotted versions and all listed keys', () => {
  equal(compareVersions('1.3.0', '1.3.0'), 0)
  equal(compareVersions('1.10.0', '1.3.0'), 1)
  equal(compareVersions('1.2', '1.3.0'), -1)
  deepEqual(
    stripSensitive({ a: 1, genesisOrgId: 'g', cloudProjectId: 'c', localProjectId: 'l', organizationId: 'o', organizationName: 'n', machineId: 'm', email: 'e', deep: { email: 'x', y: 2 } }),
    { a: 1, deep: { y: 2 } },
  )
  match('x', /x/)
})

test('locate skips the Editor, which is also named Unity.exe, and reads a `Path` variable', () => {
  const editor = 'C:\\Unity\\Editor\\unity.exe'
  const cli = 'C:\\bin\\unity.exe'
  const env = winEnv({ Path: 'C:\\Unity\\Editor;C:\\bin' })
  equal(createUnityCli(makeCli({ env, existing: [editor, 'C:\\Unity\\Editor\\Data', cli], run: okRun(null) })).locate(), cli)
})

test('empty stdout with exit code 0 is ok (play command prints nothing)', async () => {
  const res = await createUnityCli(makeCli({ existing: [EXE], run: async () => ({ code: 0, stdout: '', stderr: '' }) })).call(['command', 'editor.playmode', 'start', '--project-path', 'C:\\Games\\Snow'])
  equal(res.ok, true); equal(res.data, null); equal(res.code, null)
})

test('a killed call reports TIMEOUT', async () => {
  const res = await createUnityCli(makeCli({ existing: [EXE], run: async () => ({ code: -1, stdout: '', stderr: 'Command timed out.' }) })).call(['status'])
  equal(res.code, 'TIMEOUT')
})
