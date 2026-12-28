import type { FailureHint } from './protocol'

export const PACKAGE_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/

const FAILURES: Array<[RegExp, string, string, string]> = [
  [/Permission denied \(publickey/i, 'SSH key rejected', 'The remote host refused this user/key (Permission denied (publickey)).', 'SSH rejected this user/key; set Remote SSH target to user@host and make sure your key is authorised on the host (~/.ssh/authorized_keys).'],
  [/Host key verification failed/i, 'Unknown SSH host key', 'SSH does not trust this host key yet and BatchMode cannot ask.', 'Connect once from a terminal (ssh user@host) and accept the host key, then retry.'],
  [/Connection timed out|Operation timed out|Command timed out/i, 'SSH connection timed out', 'The host did not answer within the timeout.', 'Check the host address, your network or VPN, and that sshd runs on the remote machine.'],
  [/Connection refused/i, 'SSH connection refused', 'The host is up but nothing accepted the SSH connection.', 'Start sshd on the remote machine or check the SSH port.'],
  [/No route to host|Could not resolve hostname|Name or service not known|Network is unreachable/i, 'Host unreachable', 'Your machine cannot reach this host.', 'Check the host name or IP in Remote SSH target and your network or VPN.'],
  [/adb(\.exe)?['"]?\s*(ENOENT|not found|is not recognized)|spawn \S*adb\S* ENOENT|ENOENT.*adb/i, 'ADB not found', 'The local adb executable could not be started.', 'Press Auto-Detect Tools in Global settings or set the ADB path.'],
  [/unauthorized/i, 'Device unauthorized', 'The device has not accepted this computer for USB debugging.', 'Accept the debugging prompt on the device, or run adb kill-server and reconnect.'],
  [/no devices\/emulators found|device not found|device offline|No connected Android device|is no longer connected/i, 'No device online', 'ADB has no online device to talk to.', 'Connect a device or start an emulator, then press Refresh devices.'],
  [/No export template found|export templates? (are )?(not found|missing)|Cannot find (the )?export template|Template file not found/i, 'Godot export templates missing', 'Godot cannot export this platform without the export templates for this Godot version.', 'In Godot open Editor > Manage Export Templates, press Download and Install, then build again.'],
  [/Invalid export preset name|Export preset .* not found|Unknown export preset/i, 'Export preset not found', 'Godot has no export preset with the configured name.', 'In Godot open Project > Export and add the preset (or fix the preset name in the Project tab), then build again.']
]

export function explainFailure(raw: string): FailureHint | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  for (const [re, title, what, todo] of FAILURES) {
    if (re.test(trimmed)) return { title, what, todo, raw: trimmed.slice(0, 2000) }
  }
  return null
}

export function logcatForEngine(engine?: string | null): { idPrefix: string; label: string; tags: string[] } {
  return engine === 'unity'
    ? { idPrefix: 'android-unity-logcat-', label: 'Unity logcat', tags: ['Unity:V', 'AndroidRuntime:V', 'CRASH:V'] }
    : { idPrefix: 'android-godot-gles3-logcat-', label: 'Godot / GLES3 logcat', tags: ['Godot:V', 'GLES3:V'] }
}

export function webPresetHint(preset: string, names: string[] | null): FailureHint {
  return {
    title: 'Web export preset missing',
    what: names === null ? 'The project has no export_presets.cfg yet.' : `export_presets.cfg has no preset named "${preset}"${names.length ? ` (found: ${names.join(', ')})` : ''}.`,
    todo: `In Godot open Project > Export, press Add... > Web and name it "${preset}" (or set Web export preset in the Project tab to an existing preset), then press Build Web again.`,
    raw: ''
  }
}
export const WEB_TEMPLATES_HINT: FailureHint = {
  title: 'Godot web export templates missing',
  what: 'No Web export templates were found for Godot on this computer.',
  todo: 'In Godot open Editor > Manage Export Templates, press Download and Install, then press Build Web again.',
  raw: ''
}
