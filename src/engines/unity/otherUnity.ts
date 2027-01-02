import { execFile } from 'node:child_process'

export type OtherUnityRun = (file: string, args: string[]) => Promise<{ code: number | null; stdout: string }>

// SOLID: single responsibility - report whether the user's own (non-play-copy,
// non-import-worker) Unity editor is running, so background prepares can defer.
// Privacy: the PowerShell query filters command lines in-process and prints
// only a count; command lines never reach stdout.
// -projectPath: the Unity CLI's own helper is also called unity.exe and stays running.
export const OTHER_UNITY_PS_SCRIPT =
  `Get-CimInstance Win32_Process -Filter "Name='Unity.exe'" | Where-Object { $_.CommandLine -like '*-projectPath*' -and $_.CommandLine -notlike '*unity-play*' -and $_.CommandLine -notlike '*AssetImportWorker*' } | Measure-Object | Select-Object -ExpandProperty Count`

export const defaultOtherUnityRun: OtherUnityRun = (file, args) =>
  new Promise((resolveRun) => {
    execFile(file, args, { windowsHide: true, timeout: 15000 }, (error, stdout) => {
      const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : null) : 0
      resolveRun({ code, stdout: String(stdout ?? '') })
    })
  })

export async function otherUnityRunning(
  run: OtherUnityRun,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  if (platform !== 'win32') return false
  try {
    const { code, stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', OTHER_UNITY_PS_SCRIPT])
    if (code !== 0) return false
    return Number.parseInt(stdout.trim(), 10) > 0
  } catch {
    return false
  }
}
