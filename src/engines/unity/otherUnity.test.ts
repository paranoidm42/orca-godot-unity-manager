import { test } from 'node:test'
import { equal, match } from 'node:assert/strict'
import { otherUnityRunning, OTHER_UNITY_PS_SCRIPT, type OtherUnityRun } from './otherUnity'

const runReturning = (stdout: string, code: number | null = 0): OtherUnityRun => async () => ({ code, stdout })

test('otherUnityRunning: Windows only, failure yields false', async () => {
  let called = false
  const run: OtherUnityRun = async () => { called = true; return { code: 0, stdout: '3\n' } }
  equal(await otherUnityRunning(run, 'linux'), false)
  equal(called, false)
  equal(await otherUnityRunning(runReturning('', 1), 'win32'), false)
  equal(await otherUnityRunning(async () => { throw new Error('no powershell') }, 'win32'), false)
  equal(await otherUnityRunning(runReturning('not-a-count'), 'win32'), false)
})

test('otherUnityRunning: true only when the printed count is positive', async () => {
  equal(await otherUnityRunning(runReturning('0\n'), 'win32'), false)
  equal(await otherUnityRunning(runReturning('2\r\n'), 'win32'), true)
})

test('otherUnityRunning: query filters play copies and import workers and prints only a count', async () => {
  let file = ''
  let args: string[] = []
  await otherUnityRunning(async (f, a) => { file = f; args = a; return { code: 0, stdout: '1' } }, 'win32')
  equal(file, 'powershell.exe')
  match(OTHER_UNITY_PS_SCRIPT, /Get-CimInstance Win32_Process/)
  match(OTHER_UNITY_PS_SCRIPT, /-like '\*-projectPath\*'/)
  match(OTHER_UNITY_PS_SCRIPT, /unity-play/)
  match(OTHER_UNITY_PS_SCRIPT, /AssetImportWorker/)
  match(OTHER_UNITY_PS_SCRIPT, /Measure-Object/)
  equal(/CommandLine/.test(args.join(' ')) && /ForEach-Object.*CommandLine/.test(args.join(' ')), false, 'command lines are never printed')
})
