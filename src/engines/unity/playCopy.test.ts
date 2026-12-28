import { test } from 'node:test'
import { deepEqual, equal, match, rejects } from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join, basename, resolve } from 'node:path'
import { syncPlayCopy, playCopyDir, touchPlayKeepalive, PLAY_IDLE_SCRIPT_REL, ORCA_PLAY_IDLE_CS } from './playCopy'

function fixture() {
  const base = mkdtempSync(join(tmpdir(), 'playcopy-'))
  const root = join(base, 'MyGame'); const copyDir = join(base, 'copy')
  mkdirSync(join(root, 'Assets'), { recursive: true }); mkdirSync(join(root, 'Packages'), { recursive: true }); mkdirSync(join(root, 'ProjectSettings'), { recursive: true })
  writeFileSync(join(root, 'Assets', 'A.cs'), 'a1'); writeFileSync(join(root, 'Assets', 'B.cs'), 'b1')
  writeFileSync(join(root, 'Packages', 'manifest.json'), JSON.stringify({ dependencies: { local: 'file:../LocalPkg', abs: 'file:C:/already/abs', upd: '1.0.0' } }))
  writeFileSync(join(root, 'ProjectSettings', 'ProjectVersion.txt'), '6000.0.0f1')
  return { base, root, copyDir }
}

test('first sync copies all + index, manifest file: made absolute, source untouched', async () => {
  const { base, root, copyDir } = fixture()
  try {
    const r = await syncPlayCopy(root, copyDir)
    equal(r.first, true); equal(r.changed, 4); equal(r.removed, 0)
    equal(readFileSync(join(copyDir, 'project', 'Assets', 'A.cs'), 'utf8'), 'a1')
    const idx = JSON.parse(readFileSync(join(copyDir, 'index.json'), 'utf8'))
    equal(typeof idx['Assets/A.cs'].size, 'number'); equal(typeof idx['Assets/A.cs'].mtimeMs, 'number')
    const man = JSON.parse(readFileSync(join(copyDir, 'project', 'Packages', 'manifest.json'), 'utf8'))
    equal(man.dependencies.local, `file:${resolve(join(root, 'Packages'), '../LocalPkg')}`)
    equal(man.dependencies.abs, 'file:C:/already/abs'); equal(man.dependencies.upd, '1.0.0')
    match(readFileSync(join(root, 'Packages', 'manifest.json'), 'utf8'), /\.\.\/LocalPkg/)
  } finally { rmSync(base, { recursive: true, force: true }) }
})

test('second sync no-op, change detected, removed file deleted but Unity .meta for existing file kept', async () => {
  const { base, root, copyDir } = fixture()
  try {
    await syncPlayCopy(root, copyDir)
    const r2 = await syncPlayCopy(root, copyDir)
    deepEqual(r2, { changed: 0, removed: 0, first: false })
    // Unity-generated .meta for A.cs in dest (not in source/index)
    writeFileSync(join(copyDir, 'project', 'Assets', 'A.cs.meta'), 'guid: x')
    writeFileSync(join(root, 'Assets', 'A.cs'), 'a2-changed-longer')
    rmSync(join(root, 'Assets', 'B.cs'))
    const r3 = await syncPlayCopy(root, copyDir)
    equal(r3.changed, 1); equal(r3.removed, 1); equal(r3.first, false)
    equal(existsSync(join(copyDir, 'project', 'Assets', 'B.cs')), false)
    equal(existsSync(join(copyDir, 'project', 'Assets', 'A.cs.meta')), true)
    equal(readFileSync(join(copyDir, 'project', 'Assets', 'A.cs'), 'utf8'), 'a2-changed-longer')
  } finally { rmSync(base, { recursive: true, force: true }) }
})

test('refuses copyDir inside root; playCopyDir shape', async () => {
  const { base, root } = fixture()
  try {
    await rejects(syncPlayCopy(root, join(root, 'copy')), /inside root/)
    await rejects(syncPlayCopy(root, root), /inside root/)
    const d = playCopyDir(root)
    equal(d.startsWith(join(homedir(), '.godot-builder', 'unity-play')), true)
    match(basename(d), /^MyGame-[0-9a-f]{8}$/)
    equal(playCopyDir(root), d)
  } finally { rmSync(base, { recursive: true, force: true }) }
})

test('sync writes OrcaPlayIdle.cs into the copy and never deletes it; keepalive touch works', async () => {
  const { base, root, copyDir } = fixture()
  try {
    await syncPlayCopy(root, copyDir)
    const idle = join(copyDir, 'project', ...PLAY_IDLE_SCRIPT_REL.split('/'))
    equal(readFileSync(idle, 'utf8'), ORCA_PLAY_IDLE_CS)
    equal(existsSync(join(root, 'project')), false)
    await syncPlayCopy(root, copyDir)
    equal(readFileSync(idle, 'utf8'), ORCA_PLAY_IDLE_CS, 'second sync keeps (and refreshes) the idle script')
    await touchPlayKeepalive(copyDir)
    equal(existsSync(join(copyDir, 'keepalive')), true)
  } finally { rmSync(base, { recursive: true, force: true }) }
})
