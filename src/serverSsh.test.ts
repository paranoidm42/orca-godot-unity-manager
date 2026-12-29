import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServerSsh } from './serverSsh.ts';
import type { Exec } from './mirror.ts';

type Call = [file: string, args: string[], timeoutMs: number];

function fakeExec(handler: (file: string, args: string[]) => { code: number; stdout?: string; stderr?: string }) {
  const calls: Call[] = [];
  const exec: Exec = async (file, args, _env, timeoutMs) => {
    calls.push([file, args, timeoutMs]);
    const r = handler(file, args);
    return { code: r.code, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
  return { exec, calls };
}

function makeHome() {
  const home = mkdtempSync(path.join(tmpdir(), 'server-ssh-test-'));
  return { home, cleanup: () => rmSync(home, { recursive: true, force: true }) };
}

const deps = (exec: Exec, home: string) => ({
  env: {},
  home,
  exec,
  platform: 'linux' as const,
});

test('connect without port or key does not write config', async () => {
  const { home, cleanup } = makeHome();
  try {
    const { exec, calls } = fakeExec((file, args) => {
      const cmd = args[args.length - 1];
      if (cmd === 'uname -s') return { code: 0, stdout: 'Linux\n' };
      if (cmd.includes('$HOME')) return { code: 0, stdout: '/home/remoteuser\n' };
      return { code: 0 };
    });
    const s = createServerSsh(deps(exec, home));
    const r = await s.connect({ host: 'user@host' });
    assert.equal(r.ok, true);
    assert.equal(r.target, 'user@host');
    assert.equal(r.os, 'posix');
    assert.equal(r.home, '/home/remoteuser');
    assert.equal(existsSync(path.join(home, '.ssh', 'config')), false);
    assert.equal(calls.length, 2);
    assert.equal(calls[0][1][calls[0][1].length - 2], 'user@host');
    assert.equal(calls[1][1][calls[1][1].length - 2], 'user@host');
  } finally {
    cleanup();
  }
});

test('connect with port and key writes managed block and reuses alias', async () => {
  const { home, cleanup } = makeHome();
  try {
    const keyPath = path.join(home, 'id_ed25519');
    writeFileSync(keyPath, 'key');
    const { exec } = fakeExec((file, args) => {
      const cmd = args[args.length - 1];
      if (cmd === 'uname -s') return { code: 0, stdout: 'Linux\n' };
      return { code: 0, stdout: '/home/remoteuser\n' };
    });
    const s = createServerSsh(deps(exec, home));
    const r1 = await s.connect({ host: 'user@host', port: '2222', key: keyPath });
    assert.equal(r1.ok, true);
    assert.ok(r1.target.startsWith('gb-'));
    const cfg1 = readFileSync(path.join(home, '.ssh', 'config'), 'utf8');
    assert.ok(cfg1.includes(`Host ${r1.target}`));
    assert.ok(cfg1.includes('HostName host'));
    assert.ok(cfg1.includes('User user'));
    assert.ok(cfg1.includes('Port 2222'));
    assert.ok(cfg1.includes(`IdentityFile "${keyPath.replace(/\\/g, '/')}"`));
    assert.ok(cfg1.includes('IdentitiesOnly yes'));
    assert.ok(cfg1.includes(`# >>> godot-builder alias ${r1.target}`));
    assert.ok(cfg1.includes(`# <<< godot-builder alias ${r1.target}`));
    writeFileSync(
      path.join(home, '.ssh', 'config'),
      'Host other\n  HostName example.com\n\n' + cfg1 + '\n# trailing comment\n',
    );
    const r2 = await s.connect({ host: 'user@host', port: '2222', key: keyPath });
    assert.equal(r2.ok, true);
    assert.equal(r2.target, r1.target);
    const cfg2 = readFileSync(path.join(home, '.ssh', 'config'), 'utf8');
    assert.ok(cfg2.includes('Host other'));
    assert.ok(cfg2.includes('# trailing comment'));
    assert.ok(cfg2.includes('Port 2222'));
    assert.equal(cfg2.split('Host gb-').length, 2);
  } finally {
    cleanup();
  }
});

test('invalid host, port and missing key fail without any exec', async () => {
  const { home, cleanup } = makeHome();
  try {
    const { exec, calls } = fakeExec(() => ({ code: 0 }));
    const s = createServerSsh(deps(exec, home));
    const r1 = await s.connect({ host: 'a b' });
    assert.equal(r1.ok, false);
    const r2 = await s.connect({ host: 'user@host', port: '70000' });
    assert.equal(r2.ok, false);
    const r3 = await s.connect({ host: 'user@host', key: path.join(home, 'missing_key') });
    assert.equal(r3.ok, false);
    assert.equal(calls.length, 0);
  } finally {
    cleanup();
  }
});

test('ssh exit 255 with permission denied includes key hint', async () => {
  const { home, cleanup } = makeHome();
  try {
    const { exec } = fakeExec(() => ({ code: 255, stderr: 'Permission denied (publickey).\n' }));
    const s = createServerSsh(deps(exec, home));
    const r = await s.connect({ host: 'user@host' });
    assert.equal(r.ok, false);
    assert.ok(r.message.includes('Permission denied (publickey).'));
    assert.ok(/key file/i.test(r.message));
  } finally {
    cleanup();
  }
});

test('windows fallback via powershell', async () => {
  const { home, cleanup } = makeHome();
  try {
    const { exec, calls } = fakeExec((file, args) => {
      const cmd = args[args.length - 1];
      if (cmd === 'uname -s') return { code: 1, stderr: 'uname: not found\n' };
      if (cmd.startsWith('powershell -NoProfile')) return { code: 0, stdout: 'C:\\Users\\me\r\n' };
      return { code: 1 };
    });
    const s = createServerSsh(deps(exec, home));
    const r = await s.connect({ host: 'user@host' });
    assert.equal(r.ok, true);
    assert.equal(r.os, 'windows');
    assert.equal(r.home, 'C:/Users/me');
    const psCall = calls.find((c) => c[1][c[1].length - 1].startsWith('powershell -NoProfile'));
    assert.ok(psCall);
  } finally {
    cleanup();
  }
});

test('browse posix parses entries sorted with projects first, skips dot names', async () => {
  const { home, cleanup } = makeHome();
  try {
    const stdout = ['/srv/games', 'N', 'P:game', 'D:aaa', 'D:.hidden', 'P:zgame', 'D:bbb', 'U:unitygame'].join('\n');
    const { exec, calls } = fakeExec(() => ({ code: 0, stdout }));
    const s = createServerSsh(deps(exec, home));
    const r = await s.browse({ target: 'user@host', os: 'posix' });
    assert.equal(r.ok, true);
    assert.equal(r.path, '/srv/games');
    assert.equal(r.parent, '/srv');
    assert.equal(r.isProject, false);
    const names = r.entries.map((e) => e.name);
    assert.deepEqual(names, ['game', 'unitygame', 'zgame', 'aaa', 'bbb']);
    assert.equal(r.entries[1].engine, 'unity');
    assert.equal(r.entries[1].isProject, true);
    assert.equal(r.entries[0].isProject, true);
    assert.equal(r.entries[0].path, '/srv/games/game');
    assert.equal(r.entries[3].isProject, false);
    assert.equal(calls.length, 1);
  } finally {
    cleanup();
  }
});

test('browse posix exit code 3 gives folder not found', async () => {
  const { home, cleanup } = makeHome();
  try {
    const { exec } = fakeExec(() => ({ code: 3, stderr: '' }));
    const s = createServerSsh(deps(exec, home));
    const r = await s.browse({ target: 'user@host', os: 'posix', path: '/nope' });
    assert.equal(r.ok, false);
    assert.equal(r.message, 'Folder not found on the server');
  } finally {
    cleanup();
  }
});

test('browse windows normalises path and builds entries', async () => {
  const { home, cleanup } = makeHome();
  try {
    const stdout = ['C:\\Users\\me', 'P', 'P:game', 'D:.hidden'].join('\r\n');
    const { exec } = fakeExec(() => ({ code: 0, stdout }));
    const s = createServerSsh(deps(exec, home));
    const r = await s.browse({ target: 'user@host', os: 'windows' });
    assert.equal(r.ok, true);
    assert.equal(r.path, 'C:/Users/me');
    assert.equal(r.parent, 'C:/Users');
    assert.equal(r.isProject, true);
    assert.equal(r.entries.length, 1);
    assert.equal(r.entries[0].name, 'game');
    assert.equal(r.entries[0].path, 'C:/Users/me/game');
  } finally {
    cleanup();
  }
});

test('jump host writes ProxyJump alias even without port or key; bad jump rejected', async () => {
  const { home, cleanup } = makeHome();
  try {
    const { exec } = fakeExec((_f, args) => {
      const cmd = args[args.length - 1];
      if (cmd === 'uname -s') return { code: 0, stdout: 'Linux\n' };
      if (cmd.includes('$HOME')) return { code: 0, stdout: '/home/u\n' };
      return { code: 0 };
    });
    const ssh = createServerSsh(deps(exec, home));
    const bad = await ssh.connect({ host: 'u@10.0.0.2', jump: 'a b' });
    assert.equal(bad.ok, false);
    const r = await ssh.connect({ host: 'u@10.0.0.2', jump: 'dev@bastion.example' });
    assert.equal(r.ok, true);
    assert.ok(readFileSync(path.join(home, '.ssh', 'config'), 'utf8').includes('ProxyJump dev@bastion.example'));
  } finally { cleanup(); }
});

test('connect: hosts slugifying to one alias do not overwrite each other', async () => {
  const { home, cleanup } = makeHome();
  try {
    const { exec } = fakeExec((file, args) => {
      const cmd = args[args.length - 1];
      if (cmd === 'uname -s') return { code: 0, stdout: 'Linux\n' };
      return { code: 0, stdout: '/home/remoteuser\n' };
    });
    const s = createServerSsh(deps(exec, home));
    const r1 = await s.connect({ host: 'user@a-b.example', port: '2222' });
    const r2 = await s.connect({ host: 'user@a.b-example', port: '2222' });
    assert.equal(r1.ok, true); assert.equal(r2.ok, true);
    assert.notEqual(r2.target, r1.target);
    assert.match(r2.target, /^gb-.+-[0-9a-f]{6}$/);
    const cfg = readFileSync(path.join(home, '.ssh', 'config'), 'utf8');
    assert.ok(cfg.includes('HostName a-b.example'));
    assert.ok(cfg.includes('HostName a.b-example'));
    assert.equal(cfg.split(`
Host ${r1.target}
`).length - 1, 1);
    const r3 = await s.connect({ host: 'user@a-b.example', port: '2222' });
    assert.equal(r3.target, r1.target);
    const cfg2 = readFileSync(path.join(home, '.ssh', 'config'), 'utf8');
    assert.ok(cfg2.includes('HostName a-b.example'));
    assert.ok(cfg2.includes('HostName a.b-example'));
  } finally { cleanup(); }
});

test('connect: marker search matches whole line (gb-x does not match gb-x-2222 block)', async () => {
  const { home, cleanup } = makeHome();
  try {
    const keyPath = path.join(home, 'id_ed25519');
    writeFileSync(keyPath, 'key');
    mkdirSync(path.join(home, '.ssh'), { recursive: true });
    writeFileSync(path.join(home, '.ssh', 'config'),
      '# >>> godot-builder alias gb-x-2222\nHost gb-x-2222\n  HostName other.example\n  Port 2222\n# <<< godot-builder alias gb-x-2222\n');
    const { exec } = fakeExec((file, args) => {
      const cmd = args[args.length - 1];
      if (cmd === 'uname -s') return { code: 0, stdout: 'Linux\n' };
      return { code: 0, stdout: '/home/remoteuser\n' };
    });
    const s = createServerSsh(deps(exec, home));
    const r = await s.connect({ host: 'x', key: keyPath });
    assert.equal(r.ok, true);
    assert.equal(r.target, 'gb-x');
    const cfg = readFileSync(path.join(home, '.ssh', 'config'), 'utf8');
    assert.ok(cfg.includes('HostName other.example'));
    assert.ok(cfg.includes('\nHost gb-x\n'));
    assert.ok(cfg.includes('# >>> godot-builder alias gb-x-2222'));
    assert.ok(cfg.includes('# >>> godot-builder alias gb-x\n'));
  } finally { cleanup(); }
});

test('connect: the previous ssh config is kept as a copy, and nothing is written when nothing changed', async () => {
  const { home, cleanup } = makeHome();
  try {
    const cfg = path.join(home, '.ssh', 'config');
    mkdirSync(path.dirname(cfg), { recursive: true });
    writeFileSync(cfg, 'Host mine\n  HostName own.example\n');
    const { exec } = fakeExec(() => ({ code: 0, stdout: 'Linux\n' }));
    const s = createServerSsh(deps(exec, home));
    await s.connect({ host: 'user@host.example', port: '2222' });
    await s.connect({ host: 'user@host.example', port: '2222' });
    assert.match(readFileSync(cfg, 'utf8'), /own\.example[\s\S]*HostName host\.example/);
    assert.equal(readFileSync(`${cfg}.godot-builder-backup`, 'utf8'), 'Host mine\n  HostName own.example\n');
  } finally { cleanup(); }
});
