import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { windowsProjectCheck } from './mirrorWindows.ts';
import { installWindowsAgent } from './mirrorAgent.ts';
import { SSH_TARGET_RE } from './validate.ts';
import { detectEngines, type EngineId } from './engines/engine';

export type ExecResult = { code: number; stdout: string; stderr: string };
export type Exec = (file: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number, detachedOutput?: boolean) => Promise<ExecResult>;
export type MirrorInfo = { name: string; target: string; remotePath: string; localPath: string; status: string; paused: boolean; connected: boolean; conflicts: number; conflictPaths: string[]; error: string; ready: boolean; oneWay: boolean; excludes: string[] };
export type MirrorResult = { ok: boolean; message: string };

const CAP = 1024 * 1024;
const NAME_RE = /^gb-[a-z0-9-]+$/;
const DAMAGED_ARCHIVE_NEEDLE = 'unable to load archive';
const AUTO_PAUSED_DAMAGED_ERROR = 'unable to load archive: sync paused automatically. Press Reset history.';

function isDamagedArchiveError(error: string): boolean {
  return error.toLowerCase().includes(DAMAGED_ARCHIVE_NEEDLE);
}

export const DEFAULT_IGNORES = ['.godot/', '.game-ops-backups/', '/build/', '/android/build/'];
export const UNITY_IGNORES = ['Library/', 'Temp/', 'Logs/', 'obj/', 'UserSettings/'];
export const withUnityIgnores = (patterns: string[]): string[] => {
  const out = [...patterns];
  for (const p of UNITY_IGNORES) if (!out.includes(p)) out.push(p);
  return out;
};

export const defaultExec: Exec = (file, args, env, timeoutMs, detachedOutput) => {
  return new Promise((resolve) => {
    let settled = false;
    let code = -1;
    let stdout = '';
    let stderr = '';
    let timer: NodeJS.Timeout | null = null;

    const finish = (result: ExecResult) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };

    const append = (cur: string, chunk: Buffer): string => {
      if (cur.length >= CAP) return cur;
      const next = cur + chunk.toString('utf8');
      return next.length > CAP ? next.slice(0, CAP) : next;
    };

    let child;
    try {
      child = spawn(file, args, {
        env,
        windowsHide: true,
        stdio: detachedOutput ? 'ignore' : ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      finish({ code: -1, stdout: '', stderr: err instanceof Error ? err.message : String(err) });
      return;
    }

    if (!detachedOutput) {
      child.stdout?.on('data', (chunk: Buffer) => {
        stdout = append(stdout, chunk);
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr = append(stderr, chunk);
      });
    }

    child.on('error', (err) => {
      finish({ code: -1, stdout, stderr: err instanceof Error ? err.message : String(err) });
    });

    child.on('close', (exitCode) => {
      code = exitCode === null ? -1 : exitCode;
      finish({ code, stdout, stderr });
    });

    timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {}
      finish({ code: -1, stdout, stderr: stderr || 'Timed out' });
    }, timeoutMs);
  });
};

function lastNonEmptyLine(text: string): string {
  const lines = text.split(/[\r\n]+/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const s = lines[i].trim();
    if (s) return s;
  }
  return '';
}

function shellQuoteSingle(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function quoteRemote(rawPath: string): string {
  if (rawPath.startsWith('~/')) {
    const rest = rawPath.slice(2);
    return `"$HOME"/${shellQuoteSingle(rest)}`;
  }
  return shellQuoteSingle(rawPath);
}

type MutagenSession = {
  name?: string;
  mode?: string;
  paused?: boolean;
  status?: string;
  lastError?: string;
  conflicts?: { root?: string; alphaChanges?: { path?: string }[]; betaChanges?: { path?: string }[] }[];
  alpha?: { user?: string; host?: string; path?: string; connected?: boolean; scanProblems?: unknown[]; transitionProblems?: unknown[] };
  beta?: { user?: string; host?: string; path?: string; connected?: boolean; scanProblems?: unknown[]; transitionProblems?: unknown[] };
  ignore?: { paths?: unknown };
};

export function createMirrors(deps: {
  env: NodeJS.ProcessEnv;
  home?: string;
  exec?: Exec;
  mutagenPath?: string | null;
  platform?: NodeJS.Platform;
}) {
  const env = deps.env;
  const home = deps.home ?? homedir();
  const platform = deps.platform ?? process.platform;
  const exec = deps.exec ?? defaultExec;
  const isWin = platform === 'win32';
  const exeName = isWin ? 'mutagen.exe' : 'mutagen';

  const callEnv: NodeJS.ProcessEnv = { ...env };
  if (isWin && !callEnv.MUTAGEN_SSH_PATH) {
    callEnv.MUTAGEN_SSH_PATH = `${env.SystemRoot || 'C:\\Windows'}\\System32\\OpenSSH`;
  }

  const defaultRoot = path.join(home, 'GodotMirrors');
  const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const installedDir = path.join(localAppData, 'Programs', 'mutagen');
  const legacyDir = path.join(home, '.godot-builder', 'mutagen');
  const installHint =
    'Install Mutagen (github.com/mutagen-io/mutagen/releases) and put mutagen and mutagen-agents.tar.gz on PATH or in ' +
    (isWin ? installedDir : legacyDir);

  let resolvedMutagen: string | null | undefined = undefined;
  const resolveMutagen = (): string | null => {
    if (resolvedMutagen !== undefined) return resolvedMutagen;
    if (deps.mutagenPath !== undefined) {
      resolvedMutagen = deps.mutagenPath;
      return resolvedMutagen;
    }
    const dirs = (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
    const candidates: string[] = [];
    for (const dir of dirs) candidates.push(path.join(dir, exeName));
    if (isWin) candidates.push(path.join(installedDir, exeName));
    candidates.push(path.join(legacyDir, exeName));
    for (const candidate of candidates) {
      try {
        if (existsSync(candidate) && statSync(candidate).isFile()) {
          resolvedMutagen = candidate;
          return resolvedMutagen;
        }
      } catch {}
    }
    resolvedMutagen = null;
    return resolvedMutagen;
  };

  const sshExe = (): string => {
    if (isWin) return `${env.SystemRoot || 'C:\\Windows'}\\System32\\OpenSSH\\ssh.exe`;
    return 'ssh';
  };

  const ensureDaemon = async (): Promise<void> => {
    const mg = resolveMutagen();
    if (!mg) return;
    try {
      await exec(mg, ['daemon', 'start'], callEnv, 30000, true);
    } catch {}
  };

  const parseSessions = (stdout: string): MutagenSession[] => {
    const trimmed = stdout.trim();
    if (!trimmed) return [];
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parsed as MutagenSession[];
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as { sessions?: unknown };
      if (Array.isArray(obj.sessions)) return obj.sessions as MutagenSession[];
    }
    throw new Error('Unexpected JSON');
  };

  const mapSession = (s: MutagenSession): MirrorInfo => {
    // A one-way mirror has the server as alpha; from here on beta = server, alpha = this PC.
    const oneWay = !!s.alpha?.host;
    const beta = (oneWay ? s.alpha : s.beta) ?? {};
    const alpha = (oneWay ? s.beta : s.alpha) ?? {};
    const user = beta.user ?? '';
    const host = beta.host ?? '';
    const target = user ? `${user}@${host}` : host;
    const remotePath = beta.path ?? '';
    const localPath = alpha.path ?? '';
    const connected = !!beta.connected;
    const conflictList = Array.isArray(s.conflicts) ? s.conflicts : [];
    const conflicts = conflictList.length;
    const conflictPaths: string[] = [];
    for (let i = 0; i < conflictList.length && conflictPaths.length < 5; i++) {
      const c = conflictList[i];
      let p = c.root ?? '';
      if (!p) {
        const first =
          (Array.isArray(c.alphaChanges) && c.alphaChanges[0]?.path) ||
          (Array.isArray(c.betaChanges) && c.betaChanges[0]?.path) ||
          '';
        p = first;
      }
      conflictPaths.push(p);
    }
    let problemCount = 0;
    const scanA = Array.isArray(alpha.scanProblems) ? alpha.scanProblems.length : 0;
    const transA = Array.isArray(alpha.transitionProblems) ? alpha.transitionProblems.length : 0;
    const scanB = Array.isArray(beta.scanProblems) ? beta.scanProblems.length : 0;
    const transB = Array.isArray(beta.transitionProblems) ? beta.transitionProblems.length : 0;
    problemCount = scanA + transA + scanB + transB;
    let error = s.lastError ?? '';
    if (!error && problemCount > 0) {
      error = `${problemCount} file problem(s)`;
    }
    const status = typeof s.status === 'string' ? s.status : '';
    let ready = false;
    if (localPath) {
      try {
        ready = detectEngines(localPath).length > 0;
      } catch {}
    }
    return {
      name: s.name ?? '',
      target,
      remotePath,
      localPath,
      status,
      paused: !!s.paused,
      connected,
      conflicts,
      conflictPaths,
      error,
      ready,
      oneWay,
      excludes: sessionExcludes(s),
    };
  };

  const parseExcludes = (input?: string): { ok: true; patterns: string[] } | { ok: false; message: string } => {
    const raw = (input ?? '').split(/[\r\n,]+/);
    const seen = new Set<string>();
    const patterns: string[] = [];
    for (const item of raw) {
      const p = item.trim();
      if (!p) continue;
      if (p.startsWith('!')) return { ok: false, message: 'Exclude patterns cannot start with !' };
      if (p.length > 200) return { ok: false, message: 'Exclude pattern is too long (max 200 characters)' };
      if (/[\u0000-\u001f\u007f]/.test(p)) return { ok: false, message: 'Exclude pattern contains control characters' };
      if (DEFAULT_IGNORES.includes(p)) continue;
      if (seen.has(p)) continue;
      seen.add(p);
      patterns.push(p);
      if (patterns.length > 50) return { ok: false, message: 'Too many exclude patterns (max 50)' };
    }
    return { ok: true, patterns };
  };

  const sessionExcludes = (s: MutagenSession): string[] => {
    const raw = s.ignore && Array.isArray(s.ignore.paths) ? s.ignore.paths : [];
    const out: string[] = [];
    for (const p of raw) {
      if (typeof p !== 'string') continue;
      if (DEFAULT_IGNORES.includes(p) || UNITY_IGNORES.includes(p)) continue;
      out.push(p);
    }
    return out;
  };

  const buildCreateArgs = (opts: {
    name: string;
    target: string;
    remotePath: string;
    localPath: string;
    mode?: string;
    patterns: string[];
    paused?: boolean;
  }): string[] => {
    const args = ['sync', 'create', '--name', opts.name, '--label', 'godot-builder=1'];
    if (opts.paused) args.push('--paused');
    args.push(
      '--sync-mode',
      opts.mode === 'two-way' ? 'two-way-safe' : 'one-way-replica',
      '--ignore-vcs',
    );
    for (const p of DEFAULT_IGNORES) args.push('--ignore', p);
    for (const p of opts.patterns) args.push('--ignore', p);
    if (opts.mode === 'two-way') {
      args.push(opts.localPath, `${opts.target}:${opts.remotePath}`);
    } else {
      args.push(`${opts.target}:${opts.remotePath}`, opts.localPath);
    }
    return args;
  };

  const normalizeRemotePath = (input?: string): { ok: true; remotePath: string } | { ok: false; message: string } => {
    let remotePath = (input ?? '').trim();
    if (/^([A-Za-z]:|~)\\/.test(remotePath)) remotePath = remotePath.replace(/\\/g, '/');
    remotePath = remotePath.replace(/\/+$/, '');
    if (!/^(~\/|\/|[A-Za-z]:\/)/.test(remotePath)) {
      return { ok: false, message: 'Remote path must start with ~/, / or a drive like C:\\' };
    }
    if (/[\u0000-\u001f\u007f]/.test(remotePath)) {
      return { ok: false, message: 'Remote path contains control characters' };
    }
    if (remotePath === '~' || remotePath === '/') {
      return { ok: false, message: 'Remote path must be a folder inside the home directory or root' };
    }
    return { ok: true, remotePath };
  };

  const windowsUnityCheck = (remotePath: string): string => {
    const quotedPath = "'" + remotePath.replace(/['\u2018\u2019\u201A\u201B]/g, (c) => c + c) + "'";
    const script =
      "$p=" + quotedPath + "; if ($p.StartsWith('~/')) { $p = Join-Path $env:USERPROFILE $p.Substring(2) }; if ((Test-Path -LiteralPath (Join-Path (Join-Path $p 'ProjectSettings') 'ProjectVersion.txt')) -and (Test-Path -LiteralPath (Join-Path $p 'Assets'))) { exit 0 } else { exit 1 }";
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    return 'powershell -NoProfile -NonInteractive -EncodedCommand ' + encoded;
  };

  const checkRemoteProject = async (target: string, remotePath: string): Promise<{ ok: true; isWindows: boolean; engine: EngineId } | { ok: false; message: string }> => {
    const remote = (command: string) =>
      exec(sshExe(), ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', target, command], callEnv, 30000);
    const q = quoteRemote(remotePath);
    // A Windows server has no `test`, so the same questions follow in PowerShell. 255 means SSH itself failed.
    const checks: { command: string; isWindows: boolean; engine: EngineId }[] = [
      { command: `test -f ${q}/project.godot`, isWindows: false, engine: 'godot' },
      { command: `test -f ${q}/ProjectSettings/ProjectVersion.txt && test -d ${q}/Assets`, isWindows: false, engine: 'unity' },
      { command: windowsProjectCheck(remotePath), isWindows: true, engine: 'godot' },
      { command: windowsUnityCheck(remotePath), isWindows: true, engine: 'unity' },
    ];
    let answeredNo = false;
    let detail = '';
    for (const { command, isWindows, engine } of checks) {
      const res = await remote(command);
      if (res.code === 0) return { ok: true, isWindows, engine };
      if (res.code === 1) answeredNo = true;
      detail ||= lastNonEmptyLine(res.stderr);
      if (res.code === 255 || res.code === -1) { answeredNo = false; break; }
    }
    if (answeredNo) return { ok: false, message: `No project.godot or Unity project (ProjectSettings/ProjectVersion.txt with Assets/) in ${remotePath} on ${target}` };
    return { ok: false, message: `SSH to ${target} failed: ${detail || 'unknown error'}` };
  };

  const deriveName = (target: string, remotePath: string, localPath: string, patterns: string[], avoid?: string): string => {
    const baseName = path.basename(remotePath);
    let slug = baseName.toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/^-+|-+$/g, '');
    if (slug.length > 30) slug = slug.slice(0, 30);
    if (!slug) slug = 'project';
    const hashInput = patterns.length
      ? `${target}\n${remotePath}\n${localPath}\n${patterns.join('\n')}`
      : `${target}\n${remotePath}\n${localPath}`;
    const hex = createHash('sha256').update(hashInput).digest('hex').slice(0, 6);
    let name = `gb-${slug}-${hex}`;
    if (name === avoid) name = `gb-${slug}-${hex.slice(0, 5)}0`;
    return name;
  };

  const findCurrent = async (name: string): Promise<{ ok: true; current: MirrorInfo } | { ok: false; message: string }> => {
    const sessions = await listSessions();
    if (!sessions.ok) return { ok: false, message: sessions.message || 'Could not read mirrors' };
    const current = sessions.mirrors.find((m) => m.name === name);
    if (!current) return { ok: false, message: 'Mirror not found' };
    return { ok: true, current };
  };

  const replaceSession = async (opts: {
    current: MirrorInfo;
    newName: string;
    remotePath: string;
    patterns: string[];
    successMessage: string;
  }): Promise<MirrorResult> => {
    const mg = resolveMutagen();
    if (!mg) return { ok: false, message: installHint };
    const mode = opts.current.oneWay ? 'one-way' : 'two-way';
    const createRes = await exec(
      mg,
      buildCreateArgs({
        name: opts.newName,
        target: opts.current.target,
        remotePath: opts.remotePath,
        localPath: opts.current.localPath,
        mode,
        patterns: opts.patterns,
        paused: true,
      }),
      callEnv,
      300000,
    );
    if (createRes.code !== 0) {
      const detail = lastNonEmptyLine(createRes.stderr) || lastNonEmptyLine(createRes.stdout) || 'Sync create failed';
      return { ok: false, message: detail };
    }
    const termRes = await exec(mg, ['sync', 'terminate', opts.current.name], callEnv, 60000);
    if (termRes.code !== 0) {
      await exec(mg, ['sync', 'terminate', opts.newName], callEnv, 60000);
      const detail = lastNonEmptyLine(termRes.stderr) || lastNonEmptyLine(termRes.stdout) || 'Could not remove the old mirror';
      return { ok: false, message: detail };
    }
    if (!opts.current.paused) {
      const resumeRes = await exec(mg, ['sync', 'resume', opts.newName], callEnv, 60000);
      if (resumeRes.code !== 0) {
        const detail = lastNonEmptyLine(resumeRes.stderr) || lastNonEmptyLine(resumeRes.stdout) || 'Could not resume the new mirror';
        return { ok: false, message: detail };
      }
    }
    return { ok: true, message: opts.successMessage };
  };

  const autoPausedDamaged = new Set<string>();
  const decorateMirror = (m: MirrorInfo): MirrorInfo =>
    m.paused && autoPausedDamaged.has(m.name) ? { ...m, error: AUTO_PAUSED_DAMAGED_ERROR } : m;

  const listSessions = async (execEnv: NodeJS.ProcessEnv = callEnv): Promise<{ mirrors: MirrorInfo[]; message: string; ok: boolean }> => {
    const mg = resolveMutagen();
    if (!mg) return { mirrors: [], message: '', ok: false };
    const res = await exec(
      mg,
      ['sync', 'list', '--label-selector', 'godot-builder=1', '--template', '{{json .}}'],
      execEnv,
      30000,
    );
    if (res.code !== 0) {
      const msg = lastNonEmptyLine(res.stderr) || 'Could not read mirrors';
      return { mirrors: [], message: msg, ok: false };
    }
    try {
      const sessions = parseSessions(res.stdout);
      return { mirrors: sessions.map((s) => decorateMirror(mapSession(s))), message: '', ok: true };
    } catch {
      const fallback = lastNonEmptyLine(res.stderr) || 'Could not read mirrors';
      return { mirrors: [], message: fallback, ok: false };
    }
  };

  const list = async (): Promise<{
    installed: boolean;
    installHint: string;
    defaultRoot: string;
    mirrors: MirrorInfo[];
    message: string;
  }> => {
    const mg = resolveMutagen();
    if (!mg) {
      return { installed: false, installHint, defaultRoot, mirrors: [], message: '' };
    }
    await ensureDaemon();
    const r = await listSessions();
    return { installed: true, installHint, defaultRoot, mirrors: r.mirrors, message: r.message };
  };

  const add = async (input: { target: string; remotePath: string; localPath?: string; mode?: string; exclude?: string }): Promise<MirrorResult & { localPath: string | null; exclude?: string }> => {
    const mg = resolveMutagen();
    if (!mg) {
      return { ok: false, message: installHint, localPath: null };
    }
    const parsedExcludes = parseExcludes(input.exclude);
    if (!parsedExcludes.ok) {
      return { ok: false, message: parsedExcludes.message, localPath: null };
    }
    let patterns = parsedExcludes.patterns;
    const target = (input.target ?? '').trim();
    if (!SSH_TARGET_RE.test(target)) {
      return { ok: false, message: 'Invalid target', localPath: null };
    }
    const normalized = normalizeRemotePath(input.remotePath);
    if (!normalized.ok) return { ok: false, message: normalized.message, localPath: null };
    const remotePath = normalized.remotePath;
    let localPath: string;
    if (input.localPath && input.localPath.trim()) {
      localPath = input.localPath.trim();
    } else {
      const base = path.basename(remotePath);
      localPath = path.join(defaultRoot, base);
    }
    if (!path.isAbsolute(localPath)) {
      return { ok: false, message: 'Local folder must be an absolute path', localPath: null };
    }
    try {
      if (existsSync(localPath)) {
        const st = statSync(localPath);
        if (!st.isDirectory()) {
          return { ok: false, message: `Choose a new or empty folder: ${localPath}`, localPath: null };
        }
        const entries = readdirSync(localPath);
        if (entries.length > 0) {
          return { ok: false, message: `Choose a new or empty folder: ${localPath}`, localPath: null };
        }
      }
    } catch {
      return { ok: false, message: `Choose a new or empty folder: ${localPath}`, localPath: null };
    }

    await ensureDaemon();

    const checked = await checkRemoteProject(target, remotePath);
    if (!checked.ok) return { ok: false, message: checked.message, localPath: null };
    const isWindows = checked.isWindows;
    if (checked.engine === 'unity') patterns = withUnityIgnores(patterns);

    const existing = await listSessions();
    const norm = (p: string): string => {
      const r = path.resolve(p);
      return isWin ? r.toLowerCase() : r;
    };
    const targetLocal = norm(localPath);
    for (const m of existing.mirrors) {
      if (m.localPath && norm(m.localPath) === targetLocal) {
        return { ok: false, message: 'That folder is already mirrored', localPath: null };
      }
    }

    const name = deriveName(target, remotePath, localPath, patterns);

    try {
      mkdirSync(localPath, { recursive: true });
    } catch (err) {
      return {
        ok: false,
        message: `Could not create local folder: ${err instanceof Error ? err.message : String(err)}`,
        localPath: null,
      };
    }

    if (isWindows) {
      const agent = await installWindowsAgent({ exec, env: callEnv, mutagen: mg, ssh: sshExe(), target, platform });
      if (!agent.ok) return { ok: false, message: agent.message, localPath: null };
    }

    const createRes = await exec(
      mg,
      buildCreateArgs({ name, target, remotePath, localPath, mode: input.mode, patterns }),
      callEnv,
      300000,
    );
    if (createRes.code !== 0) {
      const detail = lastNonEmptyLine(createRes.stderr) || lastNonEmptyLine(createRes.stdout) || 'Sync create failed';
      const hint = isWindows ? ' (A Windows server needs PowerShell as its SSH default shell; see the README.)' : '';
      return { ok: false, message: detail + hint, localPath: null };
    }
    return {
      ok: true,
      message: `Mirroring ${target}:${remotePath} into ${localPath}${input.mode === 'two-way' ? '' : ' (read-only copy: local changes are overwritten)'}. The first copy can take a while.`,
      localPath,
      exclude: input.exclude,
    };
  };

  const runSyncCommand = async (verb: string, name: string, successMessage: string, timeoutMs = 60000): Promise<MirrorResult> => {
    if (!NAME_RE.test(name)) {
      return { ok: false, message: 'Invalid mirror name' };
    }
    const mg = resolveMutagen();
    if (!mg) {
      return { ok: false, message: installHint };
    }
    await ensureDaemon();
    const res = await exec(mg, ['sync', verb, name], callEnv, timeoutMs);
    if (res.code !== 0) {
      const detail = lastNonEmptyLine(res.stderr) || lastNonEmptyLine(res.stdout) || 'Command failed';
      return { ok: false, message: detail };
    }
    return { ok: true, message: successMessage };
  };

  const exclude = async (input: { name: string; exclude: string }): Promise<MirrorResult> => {
    const name = (input.name ?? '').trim();
    if (!NAME_RE.test(name)) {
      return { ok: false, message: 'Invalid mirror name' };
    }
    const parsedExcludes = parseExcludes(input.exclude);
    if (!parsedExcludes.ok) {
      return { ok: false, message: parsedExcludes.message };
    }
    const patterns = parsedExcludes.patterns;
    const mg = resolveMutagen();
    if (!mg) {
      return { ok: false, message: installHint };
    }
    await ensureDaemon();
    const sessions = await listSessions();
    if (!sessions.ok) {
      return { ok: false, message: sessions.message || 'Could not read mirrors' };
    }
    let current: MirrorInfo | undefined;
    for (const m of sessions.mirrors) {
      if (m.name === name) { current = m; break; }
    }
    if (!current) {
      return { ok: false, message: 'Mirror not found' };
    }
    const effectivePatterns = detectEngines(current.localPath).includes('unity') ? withUnityIgnores(patterns) : patterns;
    const same =
      current.excludes.length === patterns.length &&
      current.excludes.every((p, i) => p === patterns[i]);
    if (same) {
      return { ok: true, message: 'Nothing changed.' };
    }
    const newName = deriveName(current.target, current.remotePath, current.localPath, patterns, name);
    return replaceSession({
      current,
      newName,
      remotePath: current.remotePath,
      patterns: effectivePatterns,
      successMessage: 'Excludes saved. Files already copied here are not deleted.',
    });
  };

  const retarget = async (input: { name: string; remotePath: string }): Promise<MirrorResult> => {
    const name = (input.name ?? '').trim();
    if (!NAME_RE.test(name)) return { ok: false, message: 'Invalid mirror name' };
    const normalized = normalizeRemotePath(input.remotePath);
    if (!normalized.ok) return { ok: false, message: normalized.message };
    const remotePath = normalized.remotePath;
    const mg = resolveMutagen();
    if (!mg) return { ok: false, message: installHint };
    await ensureDaemon();
    const found = await findCurrent(name);
    if (!found.ok) return { ok: false, message: found.message };
    const current = found.current;
    if (!current.oneWay) {
      return { ok: false, message: 'Two-way mirrors cannot be retargeted; add it as a new remote project.' };
    }
    if (remotePath === current.remotePath) {
      return { ok: true, message: 'Nothing changed.' };
    }
    const checked = await checkRemoteProject(current.target, remotePath);
    if (!checked.ok) return { ok: false, message: checked.message };
    const localEngines = detectEngines(current.localPath);
    if (localEngines.length > 0 && !localEngines.includes(checked.engine)) {
      return { ok: false, message: `Remote project is ${checked.engine} but the local folder is a ${localEngines[0]} project; refusing to retarget to a different engine.` };
    }
    if (checked.isWindows) {
      const agent = await installWindowsAgent({ exec, env: callEnv, mutagen: mg, ssh: sshExe(), target: current.target, platform });
      if (!agent.ok) return { ok: false, message: agent.message };
    }
    const retargetPatterns = checked.engine === 'unity' ? withUnityIgnores(current.excludes) : current.excludes;
    const newName = deriveName(current.target, remotePath, current.localPath, retargetPatterns, name);
    return replaceSession({
      current,
      newName,
      remotePath,
      patterns: retargetPatterns,
      successMessage: `Now mirroring ${current.target}:${remotePath}. The local copy is being made identical to that folder; local files that are not there are deleted.`,
    });
  };

  const pauseDamaged = async (): Promise<string[]> => {
    const mg = resolveMutagen();
    if (!mg) return [];
    const noAutostartEnv: NodeJS.ProcessEnv = { ...callEnv, MUTAGEN_DISABLE_AUTOSTART: '1' };
    const listed = await listSessions(noAutostartEnv);
    if (!listed.ok) return [];
    const paused: string[] = [];
    for (const m of listed.mirrors) {
      if (m.paused || !isDamagedArchiveError(m.error) || !NAME_RE.test(m.name)) continue;
      const res = await exec(mg, ['sync', 'pause', m.name], noAutostartEnv, 60000);
      if (res.code === 0) {
        autoPausedDamaged.add(m.name);
        paused.push(m.name);
      }
    }
    return paused;
  };

  const sync = async (name: string): Promise<MirrorResult> => runSyncCommand('flush', name, 'Sync flushed');
  const pause = async (name: string): Promise<MirrorResult> => runSyncCommand('pause', name, 'Sync paused');
  const resume = async (name: string): Promise<MirrorResult> => {
    const res = await runSyncCommand('resume', name, 'Sync resumed');
    if (res.ok) autoPausedDamaged.delete(name);
    return res;
  };
  const remove = async (name: string): Promise<MirrorResult> => {
    const res = await runSyncCommand('terminate', name, 'Sync removed. The local folder was kept.');
    if (res.ok) autoPausedDamaged.delete(name);
    return res;
  };
  const reset = async (name: string): Promise<MirrorResult> => {
    const cleaned = (name ?? '').trim();
    const cleared = await runSyncCommand('reset', cleaned, 'Sync history reset.', 150000);
    if (!cleared.ok) return cleared;
    const resumed = await runSyncCommand('resume', cleaned, 'Sync resumed');
    if (!resumed.ok) {
      return { ok: false, message: `History reset, but the sync could not be resumed: ${resumed.message}` };
    }
    autoPausedDamaged.delete(cleaned);
    return cleared;
  };

  return { list, add, pause, resume, remove, exclude, sync, retarget, reset, pauseDamaged };
}
