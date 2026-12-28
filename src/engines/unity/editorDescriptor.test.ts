import { test } from 'node:test'
import { deepEqual, equal } from 'node:assert/strict'
import { parseEditorDescriptor, readEditorDescriptor, editorDescriptorPath } from './editorDescriptor'

test('parses pid/mode/lastHeartbeat and never exposes evalToken', () => {
  const d = parseEditorDescriptor('{"pid":123,"mode":"batchmode","lastHeartbeat":"2026-01-01T00:00:00Z","evalToken":"secret","port":9999}')
  deepEqual(d, { pid: 123, mode: 'batchmode', lastHeartbeat: '2026-01-01T00:00:00Z' })
  equal(JSON.stringify(d).includes('secret'), false)
  equal(JSON.stringify(d).includes('evalToken'), false)
})

test('rejects garbage and bad pid; any mode but batchmode is a window', () => {
  equal(parseEditorDescriptor(null), null)
  equal(parseEditorDescriptor('not json'), null)
  equal(parseEditorDescriptor('{"pid":0,"mode":"other"}'), null)
  equal(parseEditorDescriptor('{"pid":1.5,"mode":"other"}'), null)
  equal(parseEditorDescriptor('{"pid":5}'), null)
  equal(parseEditorDescriptor('{"pid":5,"mode":"editor"}')?.mode, 'other')
  deepEqual(parseEditorDescriptor('{"pid":5,"mode":"other"}'), { pid: 5, mode: 'other', lastHeartbeat: null })
})

test('reads from Library/Pipeline/.unity-pipeline-port', () => {
  const seen: string[] = []
  const d = readEditorDescriptor('C:\\Game', (p) => { seen.push(p); return '{"pid":7,"mode":"other","evalToken":"x"}' })
  equal(d?.pid, 7)
  equal(seen[0], editorDescriptorPath('C:\\Game'))
  matchPath(seen[0])
  function matchPath(p: string) { equal(p.endsWith('Library\\Pipeline\\.unity-pipeline-port') || p.endsWith('Library/Pipeline/.unity-pipeline-port'), true) }
})
