import { test } from 'node:test'
import { deepEqual, equal } from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeCliLeftovers } from './cliLeftovers'

const HEX = '0123456789abcdef0123456789abcdef'
const leftover = `UnityCliTemp-${HEX}`

function project(): { root: string; editor: string } {
  const root = mkdtempSync(join(tmpdir(), 'cli-leftovers-'))
  const editor = join(root, 'Assets', 'Editor')
  mkdirSync(editor, { recursive: true })
  return { root, editor }
}

test('removes leftover and its .meta, keeps everything else', () => {
  const { root, editor } = project()
  try {
    mkdirSync(join(editor, leftover))
    writeFileSync(join(editor, `${leftover}.cs`), '')
    writeFileSync(join(editor, `${leftover}.meta`), '')
    writeFileSync(join(editor, 'Keep.cs'), '')
    mkdirSync(join(editor, `UnityCliTemp-${HEX.slice(1)}`)) // 31 hex: keep
    writeFileSync(join(editor, `UnityCliTemp-${'A'.repeat(32)}`), '') // uppercase hex: keep
    writeFileSync(join(editor, `${leftover}.cs.meta`), '') // not the bare .meta name: keep

    deepEqual(removeCliLeftovers(root), [leftover, `${leftover}.meta`])
    equal(existsSync(join(editor, leftover)), false)
    equal(existsSync(join(editor, `${leftover}.meta`)), false)
    equal(existsSync(join(editor, 'Keep.cs')), true)
    equal(existsSync(join(editor, `${leftover}.cs`)), true)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('missing Assets/Editor is fine', () => {
  const root = mkdtempSync(join(tmpdir(), 'cli-leftovers-'))
  try { deepEqual(removeCliLeftovers(root), []) } finally { rmSync(root, { recursive: true, force: true }) }
})

test('never removes a link', () => {
  const { root, editor } = project()
  try {
    const target = join(root, 'real-target')
    mkdirSync(target)
    const link = join(editor, leftover)
    try { symlinkSync(target, link, 'dir') } catch { return } // links unavailable here
    deepEqual(removeCliLeftovers(root), [])
    equal(existsSync(link), true)
    equal(existsSync(target), true)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
