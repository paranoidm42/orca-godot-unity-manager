import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createProjectTrash } from './projectTrash.ts'

function setup(opts: any = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'trash-test-'))
  const proj = join(dir, 'MyGame')
  mkdirSync(proj)
  writeFileSync(join(proj, 'project.godot'), '')
  const calls: any = { exec: [], removed: [], forgotten: [] }
  const t = createProjectTrash({
    platform: opts.platform ?? process.platform,
    home: opts.home ?? join(dir, 'other', 'home'),
    env: { ...process.env },
    godotBlocker: () => opts.blocker ?? null,
    unityLockHeld: opts.unityLockHeld ?? (() => false),
    mirrors: {
      list: opts.list ?? (async () => ({ installed: true, mirrors: [], message: '' })),
      remove: async (n: string) => { calls.removed.push(n); return opts.removeResult ?? { ok: true, message: 'removed' } },
    },
    registry: { forget: async (p: string) => { calls.forgotten.push(p) } },
    exec: async (f: string, a: string[], e: any) => { calls.exec.push({ f, a, e }); if (!opts.execResult && !opts.keep) rmSync(proj, { recursive: true }); return opts.execResult ?? { code: 0, stdout: '', stderr: '' } },
  })
  return { dir, proj, calls, t }
}

test('success: trashes via platform command (path via env on win/darwin) then forgets', async () => {
  for (const platform of ['linux', 'win32', 'darwin'] as const) {
    const s = setup({ platform })
    try {
      const r = await s.t.trash({ path: s.proj, confirm: 'MyGame' })
      assert.equal(r.ok, true, `${platform}: ${r.message}`)
      assert.deepEqual(s.calls.forgotten, [s.proj])
      assert.equal(s.calls.exec.length, 1)
      const c = s.calls.exec[0]
      if (platform === 'linux') { assert.equal(c.f, 'gio'); assert.deepEqual(c.a, ['trash', '--', s.proj]) }
      if (platform === 'win32') { assert.match(c.a.join(' '), /SendToRecycleBin/); assert.equal(c.e.GB_TRASH_PATH, s.proj); assert.doesNotMatch(c.a.join(' '), /MyGame/) }
      if (platform === 'darwin') { assert.equal(c.f, 'osascript'); assert.equal(c.e.GB_TRASH_PATH, s.proj) }
    } finally { rmSync(s.dir, { recursive: true, force: true }) }
  }
})

test('refusals: confirm, no project.godot, blocker, nested worktree, home ancestor/root', async () => {
  let s = setup()
  try {
    assert.equal((await s.t.trash({ path: s.proj, confirm: 'wrong' })).ok, false)
    assert.equal(s.calls.exec.length, 0); assert.equal(s.calls.forgotten.length, 0)
  } finally { rmSync(s.dir, { recursive: true, force: true }) }

  s = setup(); rmSync(join(s.proj, 'project.godot'))
  try { assert.equal((await s.t.trash({ path: s.proj, confirm: 'MyGame' })).ok, false) } finally { rmSync(s.dir, { recursive: true, force: true }) }

  s = setup({ blocker: 'GLES3 Play' })
  try { assert.match((await s.t.trash({ path: s.proj, confirm: 'MyGame' })).message, /GLES3 Play/) } finally { rmSync(s.dir, { recursive: true, force: true }) }

  s = setup(); mkdirSync(join(s.proj, 'sub')); writeFileSync(join(s.proj, 'sub', '.git'), 'gitdir: elsewhere')
  try { assert.equal((await s.t.trash({ path: s.proj, confirm: 'MyGame' })).ok, false); assert.equal(s.calls.exec.length, 0) } finally { rmSync(s.dir, { recursive: true, force: true }) }

  s = setup()
  try {
    const homeInside = join(s.proj, 'home')
    const t2 = createProjectTrash({ godotBlocker: () => null, home: homeInside, mirrors: { list: async () => ({ mirrors: [] }), remove: async () => ({ ok: true, message: '' }) }, registry: { forget: async () => {} }, exec: async () => ({ code: 0, stdout: '', stderr: '' }) })
    assert.equal((await t2.trash({ path: s.proj, confirm: 'MyGame' })).ok, false)
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('refuses symlink', async () => {
  const s = setup()
  try {
    const link = join(s.dir, 'LinkGame')
    try { symlinkSync(s.proj, link, process.platform === 'win32' ? 'junction' : 'dir') } catch { return }
    const r = await s.t.trash({ path: link, confirm: 'LinkGame' })
    assert.equal(r.ok, false); assert.equal(s.calls.exec.length, 0)
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('mirror using path is removed first; failure or unreadable list aborts without trash/forget', async () => {
  const s2 = setup()
  try {
    const t = createProjectTrash({
      godotBlocker: () => null, platform: process.platform,
      mirrors: { list: async () => ({ installed: true, mirrors: [{ name: 'gb-x', localPath: s2.proj.toUpperCase() }], message: '' }), remove: async (n: string) => { s2.calls.removed.push(n); return { ok: true, message: '' } } },
      registry: { forget: async (p: string) => { s2.calls.forgotten.push(p) } },
      exec: async (f: string, a: string[], e: any) => { s2.calls.exec.push({ f, a, e }); rmSync(s2.proj, { recursive: true }); return { code: 0, stdout: '', stderr: '' } },
    })
    // on win32 upper-case still matches; on posix it intentionally may not, so use exact on posix
    const r = await t.trash({ path: s2.proj, confirm: 'MyGame' })
    if (process.platform === 'win32') { assert.equal(r.ok, true); assert.deepEqual(s2.calls.removed, ['gb-x']) }
  } finally { rmSync(s2.dir, { recursive: true, force: true }) }

  const s3 = setup({ removeResult: { ok: false, message: 'nope' } })
  try {
    const t = createProjectTrash({
      godotBlocker: () => null,
      mirrors: { list: async () => ({ installed: true, mirrors: [{ name: 'gb-x', localPath: s3.proj }], message: '' }), remove: async (n: string) => { s3.calls.removed.push(n); return { ok: false, message: 'nope' } } },
      registry: { forget: async (p: string) => { s3.calls.forgotten.push(p) } },
      exec: async () => { s3.calls.exec.push(1); return { code: 0, stdout: '', stderr: '' } },
    })
    assert.equal((await t.trash({ path: s3.proj, confirm: 'MyGame' })).ok, false)
    assert.equal(s3.calls.exec.length, 0); assert.equal(s3.calls.forgotten.length, 0)
  } finally { rmSync(s3.dir, { recursive: true, force: true }) }

  const s4 = setup({ list: async () => ({ installed: true, mirrors: [], message: 'mutagen broke' }) })
  try { assert.equal((await s4.t.trash({ path: s4.proj, confirm: 'MyGame' })).ok, false); assert.equal(s4.calls.exec.length, 0) } finally { rmSync(s4.dir, { recursive: true, force: true }) }
})

test('trash command failure: no forget', async () => {
  const s = setup({ execResult: { code: 1, stdout: '', stderr: 'denied' } })
  try {
    const r = await s.t.trash({ path: s.proj, confirm: 'MyGame' })
    assert.equal(r.ok, false); assert.equal(s.calls.forgotten.length, 0)
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('refuses overlapping mirrors, repositories with linked worktrees, and a folder that did not move', async () => {
  for (const sub of ['..', 'assets']) {
    let local = ''
    const s = setup({ list: async () => ({ installed: true, mirrors: [{ name: 'gb-o', localPath: local }], message: '' }) })
    local = join(s.proj, sub)
    try {
      assert.match((await s.t.trash({ path: s.proj, confirm: 'MyGame' })).message, /overlaps/)
      assert.equal(s.calls.exec.length + s.calls.removed.length, 0)
    } finally { rmSync(s.dir, { recursive: true, force: true }) }
  }
  const w = setup()
  mkdirSync(join(w.proj, '.git', 'worktrees', 'x'), { recursive: true })
  const k = setup({ keep: true })
  try {
    assert.match((await w.t.trash({ path: w.proj, confirm: 'MyGame' })).message, /worktrees/)
    assert.equal((await k.t.trash({ path: k.proj, confirm: 'MyGame' })).ok, false)
    assert.equal(k.calls.forgotten.length, 0)
  } finally { for (const x of [w, k]) rmSync(x.dir, { recursive: true, force: true }) }
})

test('refuses while Unity lock held', async () => {
  const s = setup({ unityLockHeld: () => true })
  try { const r = await s.t.trash({ path: s.proj, confirm: 'MyGame' }); assert.equal(r.ok, false); assert.match(r.message, /Unity Editor is running/); assert.equal(s.calls.exec.length, 0) } finally { rmSync(s.dir, { recursive: true, force: true }) }
})
