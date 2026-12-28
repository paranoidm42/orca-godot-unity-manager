import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Exec } from './mirror.ts';

import { SSH_TARGET_RE } from './validate.ts';

export type ServerSkillStatus = 'missing' | 'outdated' | 'current';

export interface ServerSkillStatusResult {
  target: string;
  status: ServerSkillStatus;
  ok: boolean;
  message: string;
}

const SERVER_SKILL_DIRS = ['.claude/skills/godot-mobile-test-server', '.agents/skills/godot-mobile-test-server'];

function normalizeSkillContent(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

/**
 * Read-only status check: cats the installed SKILL.md on the server (never
 * writes) and compares it with the local copy.
 */
export async function serverSkillStatus(opts: {
  target: string;
  exec: Exec;
  env: NodeJS.ProcessEnv;
  ssh?: string;
  source?: string;
}): Promise<ServerSkillStatusResult> {
  const target = (opts.target ?? '').trim();
  if (!SSH_TARGET_RE.test(target)) {
    return { target, status: 'missing', ok: false, message: 'Invalid server' };
  }
  const source =
    opts.source ?? fileURLToPath(new URL('../skills/godot-mobile-test-server/SKILL.md', import.meta.url));
  let local: string;
  try {
    local = normalizeSkillContent(readFileSync(source, 'utf8'));
  } catch {
    return { target, status: 'missing', ok: false, message: 'The server skill file is missing from this plugin install.' };
  }
  const command = SERVER_SKILL_DIRS.map((dir) => `cat "$HOME/${dir}/SKILL.md"`).join(' 2>/dev/null || ');
  const ssh = opts.ssh ?? 'ssh';
  try {
    const res = await opts.exec(
      ssh,
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '--', target, command],
      opts.env,
      30000,
    );
    const remote = normalizeSkillContent(res.stdout ?? '');
    // ssh itself exits 255 when it cannot connect or log in.
    if (res.code === 255) {
      return { target, status: 'missing', ok: false, message: `Could not reach ${target}.` };
    }
    if (res.code !== 0 || remote === '') {
      return { target, status: 'missing', ok: true, message: `Skill not installed on ${target}.` };
    }
    return remote === local
      ? { target, status: 'current', ok: true, message: `Skill is up to date on ${target}.` }
      : { target, status: 'outdated', ok: true, message: `Skill update available for ${target}.` };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { target, status: 'missing', ok: false, message: `Could not check ${target}: ${detail}` };
  }
}

export async function installServerSkill(opts: {
  target: string;
  exec: Exec;
  env: NodeJS.ProcessEnv;
  ssh?: string;
  source?: string;
}): Promise<{ ok: boolean; message: string }> {
  const target = (opts.target ?? '').trim();
  if (!SSH_TARGET_RE.test(target)) {
    return { ok: false, message: 'Invalid server' };
  }

  const source =
    opts.source ?? fileURLToPath(new URL('../skills/godot-mobile-test-server/SKILL.md', import.meta.url));

  let content: string;
  try {
    content = readFileSync(source, 'utf8');
  } catch {
    return { ok: false, message: 'The server skill file is missing from this plugin install.' };
  }

  const base64 = Buffer.from(content, 'utf8').toString('base64');
  const dirs = ['.claude/skills/godot-mobile-test-server', '.agents/skills/godot-mobile-test-server'];
  const command = dirs
    .map(
      (dir) =>
        `mkdir -p "$HOME/${dir}" && printf %s '${base64}' | base64 -d > "$HOME/${dir}/SKILL.md"`,
    )
    .join(' && ');

  const ssh = opts.ssh ?? 'ssh';

  try {
    const res = await opts.exec(
      ssh,
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '--', target, command],
      opts.env,
      30000,
    );
    if (res.code === 0) {
      return {
        ok: true,
        message: `Installed godot-mobile-test-server on ${target} (~/.claude and ~/.agents).`,
      };
    }
    let detail = (res.stderr || res.stdout || '').trim();
    if (detail.length > 200) detail = detail.slice(-200);
    if (!detail) detail = 'ssh failed';
    let message = `Could not install on ${target}: ${detail}`;
    if (/Permission denied|Host key verification failed/i.test(res.stderr)) {
      message += ' Check key login for this server.';
    }
    return { ok: false, message };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `Could not install on ${target}: ${detail}` };
  }
}
