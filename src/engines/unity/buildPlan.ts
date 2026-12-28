export type UnityBuildFormat = 'apk' | 'aab' | 'web'
export const BUILD_EXECUTE_METHOD = 'OrcaUnityBuilder.BuildCommand.Run'

export function validateVersionName(v: string): string | null {
  if (v === '') return null
  if (/^[0-9A-Za-z][0-9A-Za-z._+-]{0,39}$/.test(v)) return null
  return 'Version name may use letters, digits, ".", "_", "+", "-" (max 40).'
}
export function validateVersionCode(v: string): string | null {
  if (v === '') return null
  if (/^\d{1,9}$/.test(v) && Number(v) > 0) return null
  return 'Version code must be a whole number from 1 to 999999999.'
}
export function redact(text: string, secrets: Array<string | undefined>): string {
  let r = text
  for (const s of secrets.filter((x): x is string => !!x).sort((a, b) => b.length - a.length)) r = r.split(s).join('***')
  return r
}
function quote(a: string): string { return /[\s"']/.test(a) ? '"' + a.replace(/"/g, '\\"') + '"' : a }

/** Editor args passed through `--args`, consumed by BuildCommand.cs. Passwords are never here: env only. */
export function unityHelperArgs(o: { format: UnityBuildFormat; development: boolean; output: string; versionName?: string; versionCode?: string }): string[] {
  // The CLI splits --args like a shell, which would swallow Windows backslashes.
  const a = ['-ubOut', o.output.replace(/\\/g, '/'), '-ubFormat', o.format, '-ubDev', o.development ? '1' : '0']
  if (o.versionName?.trim()) a.push('-ubVersion', o.versionName.trim())
  if (o.versionCode?.trim()) a.push('-ubCode', o.versionCode.trim())
  return a
}

export function unityBuildCliArgs(o: { root: string; target: 'android' | 'web'; format: UnityBuildFormat; development: boolean; output: string; versionName?: string; versionCode?: string }): string[] {
  return ['build', o.root, '--target', o.target === 'web' ? 'WebGL' : 'Android', '--execute-method', BUILD_EXECUTE_METHOD,
    '--args', unityHelperArgs(o).map(quote).join(' '), '--allow-dirty-build', '--no-provenance']
}
