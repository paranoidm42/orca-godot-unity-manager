import type { Exec } from './mirror.ts';

// Exact text of .specs/userpath.ps1, inlined so the plugin works when packaged.
const USER_PATH_PS1 = String.raw`$ErrorActionPreference='Stop'
$d=$env:GB_PATH_DIR
$k=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment',$true)
$p=[string]$k.GetValue('Path','','DoNotExpandEnvironmentNames')
$parts=@($p -split ';' | Where-Object { $_ })
if (-not ($parts | Where-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\') -eq $d.TrimEnd('\') })) {
  $k.SetValue('Path',(($parts+$d) -join ';'),'ExpandString')
  [Environment]::SetEnvironmentVariable('GB_PATH_REFRESH',$null,'User')
}`;

export async function addToUserPath(
  exec: Exec,
  env: NodeJS.ProcessEnv,
  dir: string,
): Promise<{ ok: boolean; message: string }> {
  const encoded = Buffer.from(USER_PATH_PS1, 'utf16le').toString('base64');
  try {
    const r = await exec(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { ...env, GB_PATH_DIR: dir },
      30000,
    );
    if (r.code === 0) return { ok: true, message: '' };
    return { ok: false, message: (r.stderr || r.stdout).trim() || `powershell.exe exited with code ${r.code}` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}
