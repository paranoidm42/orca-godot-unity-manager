import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { activeProject, mainWorktreePath, resolvePicked, rememberProject, pickFile, pickFolder } from './projectPicker.ts'
import type { Run } from './projectPicker.ts'

function memStorage(): { get(k: string): Promise<unknown>; set(k: string, v: any): Promise<unknown>; delete(k: string): Promise<unknown>; map: Map<string, unknown> } {
  const map = new Map<string, unknown>()
  return {
    map,
    async get(k) { return map.get(k) },
    async set(k, v) { map.set(k, v); return v },
    async delete(k) { map.delete(k); return true },
  }
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'pp-test-'))
}

test('empty storage and no configured root resolves empty and run never called', async () => {
  const storage = memStorage()
  let calls = 0
  const run: Run = async () => { calls++; return { code: 0, stdout: '', stderr: '' } }
  const res = await resolvePicked(storage, run, '')
  assert.deepEqual(res.projects, [])
  assert.equal(res.activePath, '')
  assert.equal(res.branch, '')
  assert.equal(calls, 0)
})

test('missing selectedProject is deleted and legacy lastGodotProject with project.godot is used', async () => {
  const dir = tempDir()
  try {
    const valid = join(dir, 'legacy')
    mkdirSync(valid)
    writeFileSync(join(valid, 'project.godot'), '')
    const storage = memStorage()
    storage.map.set('selectedProject', join(dir, 'gone'))
    storage.map.set('lastGodotProject', valid)
    const run: Run = async () => ({ code: 1, stdout: '', stderr: '' })
    const res = await resolvePicked(storage, run, '')
    assert.equal(storage.map.has('selectedProject'), false)
    assert.equal(res.activePath, valid)
    assert.equal(res.projects.length, 1)
    assert.equal(res.projects[0].path, valid)
    assert.equal(res.projects[0].active, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('git worktrees listed with branch and active branch returned', async () => {
  const dir = tempDir()
  try {
    const repo = join(dir, 'repo')
    const wt2 = join(dir, 'wt2')
    mkdirSync(repo)
    mkdirSync(wt2)
    const porcelain = [
      `worktree ${repo}`,
      'HEAD abc',
      'branch refs/heads/main',
      '',
      `worktree ${wt2}`,
      'HEAD def',
      'branch refs/heads/feature',
      '',
    ].join('\n')
    const run: Run = async (cmd, args) => {
      if (cmd === 'git' && args[2] === 'rev-parse') {
        return { code: 0, stdout: repo + '\n', stderr: '' }
      }
      if (cmd === 'git' && args[2] === 'worktree') {
        return { code: 0, stdout: porcelain, stderr: '' }
      }
      return { code: 1, stdout: '', stderr: '' }
    }
    const storage = memStorage()
    storage.map.set('selectedProject', repo)
    const res = await resolvePicked(storage, run, '')
    assert.equal(res.activePath, repo)
    assert.equal(res.branch, 'main')
    assert.equal(res.projects.length, 2)
    const byPath = new Map(res.projects.map((p) => [p.path, p]))
    assert.equal(byPath.get(repo)?.branch, 'main')
    assert.equal(byPath.get(repo)?.active, true)
    assert.equal(byPath.get(wt2)?.branch, 'feature')
    assert.equal(byPath.get(wt2)?.active, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('rememberProject keeps newest first without duplicates max 8', async () => {
  const storage = memStorage()
  const dirs: string[] = []
  const dir = tempDir()
  try {
    for (let i = 0; i < 10; i++) {
      const p = join(dir, `p${i}`)
      mkdirSync(p)
      dirs.push(p)
    }
    for (const p of dirs) {
      await rememberProject(storage, p)
    }
    const recent = storage.map.get('recentProjects') as string[]
    assert.equal(recent.length, 8)
    assert.equal(recent[0], dirs[9])
    assert.equal(recent[1], dirs[8])
    assert.equal(recent[7], dirs[2])
    await rememberProject(storage, dirs[5])
    const recent2 = storage.map.get('recentProjects') as string[]
    assert.equal(recent2.length, 8)
    assert.equal(recent2[0], dirs[5])
    const uniq = new Set(recent2)
    assert.equal(uniq.size, recent2.length)
    assert.equal(storage.map.get('selectedProject'), dirs[5])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('activeProject equals resolvePicked().activePath in all branches', async () => {
  const noopRun: Run = async () => ({ code: 1, stdout: '', stderr: '' })
  const check = async (setup: (s: ReturnType<typeof memStorage>, dirs: { selected: string; legacy: string; configured: string; missing: string }) => void) => {
    const dir = tempDir()
    try {
      const dirs = { selected: join(dir, 'selected'), legacy: join(dir, 'legacy'), configured: join(dir, 'configured'), missing: join(dir, 'missing') }
      mkdirSync(dirs.selected); mkdirSync(dirs.legacy); mkdirSync(dirs.configured)
      writeFileSync(join(dirs.legacy, 'project.godot'), '')
      // Same setup on two fresh storages: resolvePicked mutates (deletes stale key).
      const s1 = memStorage(); setup(s1, dirs)
      const s2 = memStorage(); setup(s2, dirs)
      assert.equal(await activeProject(s1, dirs.configured), (await resolvePicked(s2, noopRun, dirs.configured)).activePath)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }
  // selected exists
  await check((s, d) => { s.map.set('selectedProject', d.selected); s.map.set('lastGodotProject', d.legacy) })
  // selected missing (deleted), legacy with project file
  await check((s, d) => { s.map.set('selectedProject', d.missing); s.map.set('lastGodotProject', d.legacy) })
  // selected missing, legacy without project file -> configured root
  await check((s, d) => { s.map.set('selectedProject', d.missing) })
  // nothing stored, configured root exists
  await check(() => {})
  // nothing, configured root missing -> ''
  await check((s, d) => { d.configured = d.missing })
})

function linkedWorktreeFixture() {
  const dir = tempDir()
  const main = join(dir, 'mainRepo')
  const gitdir = join(main, '.git', 'worktrees', 'wt1')
  const wt = join(dir, 'wt1')
  mkdirSync(gitdir, { recursive: true })
  mkdirSync(join(wt, 'sub'), { recursive: true })
  mkdirSync(join(main, 'sub'), { recursive: true })
  writeFileSync(join(wt, '.git'), `gitdir: ${gitdir}\n`)
  writeFileSync(join(main, 'project.godot'), '')
  writeFileSync(join(wt, 'project.godot'), '')
  writeFileSync(join(wt, 'sub', 'project.godot'), '')
  return { dir, main, wt }
}

test('mainWorktreePath maps linked worktree subfolder to main, main and submodule to undefined', () => {
  const { dir, main, wt } = linkedWorktreeFixture()
  try {
    assert.equal(mainWorktreePath(wt), main)
    assert.equal(mainWorktreePath(join(wt, 'sub')), join(main, 'sub'))
    // main checkout: .git is a directory
    assert.equal(mainWorktreePath(join(main, 'sub')), undefined)
    // submodule: gitdir under .git/modules, not worktrees
    const sub = join(dir, 'submod')
    mkdirSync(sub)
    writeFileSync(join(sub, '.git'), `gitdir: ${join(main, '.git', 'modules', 'submod')}\n`)
    assert.equal(mainWorktreePath(sub), undefined)
    // no git at all
    const plain = join(dir, 'plain'); mkdirSync(plain)
    assert.equal(mainWorktreePath(plain), undefined)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('resolvePicked labels by folder (not branch), sets mainPath, adds missing main unless hidden', async () => {
  const { dir, main, wt } = linkedWorktreeFixture()
  try {
    const porcelain = [`worktree ${wt}`, 'HEAD def', 'branch refs/heads/feature-x', ''].join('\n')
    const run: Run = async (_c, args) => {
      if (args[2] === 'rev-parse') return { code: 0, stdout: wt + '\n', stderr: '' }
      if (args[2] === 'worktree') return { code: 0, stdout: porcelain, stderr: '' }
      return { code: 1, stdout: '', stderr: '' }
    }
    const storage = memStorage(); storage.map.set('selectedProject', wt)
    const res = await resolvePicked(storage, run, '')
    const wtEntry = res.projects.find((p) => p.path === wt)
    assert.equal(wtEntry?.label, 'wt1')
    assert.equal(wtEntry?.branch, 'feature-x')
    assert.equal(wtEntry?.mainPath, main)
    const mainEntry = res.projects.find((p) => p.path === main)
    assert.ok(mainEntry, 'main entry added')
    assert.equal(mainEntry?.label, 'mainRepo')
    assert.equal(mainEntry?.mainPath, undefined)
    // hidden main is not listed
    const s2 = memStorage(); s2.map.set('selectedProject', wt); s2.map.set('hiddenProjects', [main])
    const res2 = await resolvePicked(s2, run, '')
    assert.equal(res2.projects.some((p) => p.path === main), false)
    assert.ok(res2.projects.some((p) => p.path === wt))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('mainPath omitted when main folder has no project file', async () => {
  const { dir, main, wt } = linkedWorktreeFixture()
  try {
    rmSync(join(main, 'project.godot'))
    const porcelain = [`worktree ${wt}`, 'HEAD def', 'branch refs/heads/f', ''].join('\n')
    const run: Run = async (_c, args) =>
      args[2] === 'rev-parse' ? { code: 0, stdout: wt + '\n', stderr: '' }
      : args[2] === 'worktree' ? { code: 0, stdout: porcelain, stderr: '' }
      : { code: 1, stdout: '', stderr: '' }
    const storage = memStorage(); storage.map.set('selectedProject', wt)
    const res = await resolvePicked(storage, run, '')
    assert.equal(res.projects.find((p) => p.path === wt)?.mainPath, undefined)
    assert.equal(res.projects.some((p) => p.path === main), false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('rememberProject also unhides the main worktree', async () => {
  const { dir, main, wt } = linkedWorktreeFixture()
  try {
    const storage = memStorage(); storage.map.set('hiddenProjects', [wt, main])
    await rememberProject(storage, wt)
    assert.deepEqual(storage.map.get('hiddenProjects'), [])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('pickFolder on linux uses kdialog only when zenity returns code -1', async () => {
  const calls: string[] = []
  const run: Run = async (cmd) => {
    calls.push(cmd)
    if (cmd === 'zenity') return { code: -1, stdout: '', stderr: '' }
    if (cmd === 'kdialog') return { code: 0, stdout: '/picked\n', stderr: '' }
    return { code: 1, stdout: '', stderr: '' }
  }
  const res = await pickFolder(run, 'linux')
  assert.deepEqual(calls, ['zenity', 'kdialog'])
  assert.equal(res.ok, true)
  assert.equal(res.path, '/picked')
})

test('pickFolder on linux code 1 with empty stdout means No folder chosen', async () => {
  const calls: string[] = []
  const run: Run = async (cmd) => {
    calls.push(cmd)
    return { code: 1, stdout: '', stderr: '' }
  }
  const res = await pickFolder(run, 'linux')
  assert.deepEqual(calls, ['zenity'])
  assert.equal(res.ok, false)
  assert.equal(res.path, '')
  assert.equal(res.message, 'No folder chosen.')
})

test('pickFile kinds use fixed titles and filters (win32), default unitypackage', async () => {
  const seen: string[] = []
  const run: Run = async (_cmd, args) => { seen.push(args.join(' ')); return { code: 0, stdout: 'C:\picked.exe\n', stderr: '' } }
  const cases: Array<[string, string, string]> = [
    ['unitypackage', 'Choose a .unitypackage file', '*.unitypackage'],
    ['godot', 'Choose the Godot executable', '*.exe'],
    ['adb', 'Choose the adb executable', '*.exe'],
    ['scrcpy', 'Choose the scrcpy executable', '*.exe'],
  ]
  for (const [kind, title, pat] of cases) {
    seen.length = 0
    const res = await pickFile(run, kind as any, 'win32')
    assert.equal(res.ok, true)
    assert.ok(seen[0].includes(title), kind)
    assert.ok(seen[0].includes(pat), kind)
  }
  seen.length = 0
  await pickFile(run, 'unitypackage', 'win32')
  assert.ok(seen[0].includes('Choose a .unitypackage file'))
  // Default kind is unitypackage.
  seen.length = 0
  await pickFile(run, undefined, 'win32')
  assert.ok(seen[0].includes('Choose a .unitypackage file'))
})

test('pickFile executable kinds have no .exe filter on linux/darwin, unitypackage keeps its filter', async () => {
  const seen: string[] = []
  const run: Run = async (cmd, args) => {
    seen.push(`${cmd} ${args.join(' ')}`)
    if (cmd === 'zenity') return { code: -1, stdout: '', stderr: '' }
    return { code: 0, stdout: '/picked\n', stderr: '' }
  }
  for (const kind of ['godot', 'adb', 'scrcpy'] as const) {
    seen.length = 0
    const res = await pickFile(run, kind, 'linux')
    assert.equal(res.ok, true, kind)
    assert.ok(seen[0].includes('--title='), kind)
    assert.ok(!seen[0].includes('--file-filter'), `${kind} zenity must have no filter: ${seen[0]}`)
    assert.ok(!seen[0].includes('*.exe'), kind)
    const kdialog = seen[1] ?? ''
    assert.ok(kdialog.startsWith('kdialog --getopenfilename .'), kind)
    assert.ok(!kdialog.includes('*.exe'), `${kind} kdialog must have no pattern: ${kdialog}`)
  }
  // unitypackage still filters on linux.
  seen.length = 0
  await pickFile(run, 'unitypackage', 'linux')
  assert.ok(seen[0].includes('--file-filter=Unity packages | *.unitypackage'))
  assert.ok((seen[1] ?? '').includes('*.unitypackage'))
  // darwin: prompt only, no filter/type for executable kinds.
  seen.length = 0
  const macRun: Run = async (cmd, args) => { seen.push(`${cmd} ${args.join(' ')}`); return { code: 0, stdout: '/picked\n', stderr: '' } }
  await pickFile(macRun, 'godot', 'darwin')
  assert.ok(seen[0].includes('choose file with prompt "Choose the Godot executable"'))
  assert.ok(!seen[0].includes('*.exe'))
})
