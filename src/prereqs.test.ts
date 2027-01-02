import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createPrereqs } from './prereqs.ts';
import type { Exec } from './mirror.ts';

interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

interface ExecCall {
  file: string;
  args: string[];
}

interface FakeExec {
  (file: string, args: string[], env: NodeJS.ProcessEnv, timeout?: number): Promise<ExecResult>;
  calls: ExecCall[];
}

function makeExec(
  handler: (file: string, args: string[]) => ExecResult | Promise<ExecResult>,
): FakeExec {
  const calls: ExecCall[] = [];
  const fn = (async (file: string, args: string[]): Promise<ExecResult> => {
    calls.push({ file, args });
    return handler(file, args);
  }) as unknown as FakeExec;
  fn.calls = calls;
  return fn;
}

test('status on win32 reports installed tools correctly', async () => {
  const exec = makeExec((file, args) => {
    if (file === 'git' && args[0] === '--version') {
      return { code: 0, stdout: 'git version 2.50.0', stderr: '' };
    }
    if (file === 'ssh' && args[0] === '-V') {
      return { code: 0, stdout: '', stderr: 'OpenSSH_9.5' };
    }
    if (file === 'mutagen') {
      return { code: -1, stdout: '', stderr: '' };
    }
    if (file === 'mutagen.exe') {
      return { code: -1, stdout: '', stderr: '' };
    }
    return { code: -1, stdout: '', stderr: '' };
  });

  const detect = async (): Promise<Partial<Record<'godot' | 'adb' | 'scrcpy', { path: string }>>> => ({
    adb: { path: 'A' },
  });

  const exists = (_p: string): boolean => false;

  const prereqs = createPrereqs({
    env: {},
    home: '/h',
    platform: 'win32',
    exec,
    detect,
    exists,
  });

  const status = await prereqs.status();
  assert.equal(status.platform, 'win32');

  const byId = new Map(status.items.map((it) => [it.id, it]));

  const git = byId.get('git');
  assert.ok(git);
  assert.equal(git.installed, true);
  assert.ok(git.detail.includes('git version 2.50.0'));

  const ssh = byId.get('ssh');
  assert.ok(ssh);
  assert.equal(ssh.installed, true);
  assert.equal(ssh.canInstall, false);

  const adb = byId.get('adb');
  assert.ok(adb);
  assert.equal(adb.installed, true);
  assert.equal(adb.detail, 'A');
  assert.equal(adb.canInstall, true);

  const scrcpy = byId.get('scrcpy');
  assert.ok(scrcpy);
  assert.equal(scrcpy.installed, false);
  assert.equal(scrcpy.canInstall, true);

  const godot = byId.get('godot');
  assert.ok(godot);
  assert.equal(godot.installed, false);
  assert.equal(godot.canInstall, true);

  const mutagen = byId.get('mutagen');
  assert.ok(mutagen);
  assert.equal(mutagen.installed, false);
  assert.equal(mutagen.canInstall, true);
});

test('status on linux marks all canInstall false and gives hint for missing tool', async () => {
  const exec = makeExec(() => ({ code: -1, stdout: '', stderr: '' }));
  const detect = async (): Promise<Partial<Record<'godot' | 'adb' | 'scrcpy', { path: string }>>> => ({});
  const exists = (_p: string): boolean => false;

  const prereqs = createPrereqs({
    env: {},
    home: '/h',
    platform: 'linux',
    exec,
    detect,
    exists,
  });

  const status = await prereqs.status();
  assert.equal(status.platform, 'linux');
  for (const it of status.items) {
    assert.equal(it.canInstall, false);
  }

  const scrcpy = status.items.find((it) => it.id === 'scrcpy');
  assert.ok(scrcpy);
  assert.equal(scrcpy.installed, false);
  assert.ok(scrcpy.hint.length > 0);
});

test('install scrcpy on win32 runs winget with correct args and succeeds', async () => {
  const exec = makeExec((file, args) => {
    if (file === 'winget' && args.includes('Genymobile.scrcpy')) {
      return { code: 0, stdout: '', stderr: '' };
    }
    return { code: -1, stdout: '', stderr: '' };
  });
  const detect = async (): Promise<Partial<Record<'godot' | 'adb' | 'scrcpy', { path: string }>>> => ({});
  const exists = (_p: string): boolean => false;

  const prereqs = createPrereqs({
    env: {},
    home: '/h',
    platform: 'win32',
    exec,
    detect,
    exists,
  });

  const res = await prereqs.install('scrcpy');
  assert.equal(res.ok, true);

  const wingetCall = exec.calls.find((c) => c.file === 'winget');
  assert.ok(wingetCall);
  assert.equal(wingetCall.file, 'winget');
  assert.ok(wingetCall.args.includes('Genymobile.scrcpy'));
  assert.ok(wingetCall.args.includes('--silent'));
});

test('install scrcpy winget edge cases', async () => {
  // no available upgrade => ok
  {
    const exec = makeExec((file, args) => {
      if (file === 'winget' && args.includes('Genymobile.scrcpy')) {
        return { code: 1, stdout: 'No available upgrade found', stderr: '' };
      }
      return { code: -1, stdout: '', stderr: '' };
    });
    const detect = async (): Promise<Partial<Record<'godot' | 'adb' | 'scrcpy', { path: string }>>> => ({});
    const prereqs = createPrereqs({
      env: {},
      home: '/h',
      platform: 'win32',
      exec,
      detect,
      exists: () => false,
    });
    const res = await prereqs.install('scrcpy');
    assert.equal(res.ok, true);
  }

  // stderr boom => ok false, message includes boom
  {
    const exec = makeExec((file, args) => {
      if (file === 'winget' && args.includes('Genymobile.scrcpy')) {
        return { code: 1, stdout: '', stderr: 'boom' };
      }
      return { code: -1, stdout: '', stderr: '' };
    });
    const detect = async (): Promise<Partial<Record<'godot' | 'adb' | 'scrcpy', { path: string }>>> => ({});
    const prereqs = createPrereqs({
      env: {},
      home: '/h',
      platform: 'win32',
      exec,
      detect,
      exists: () => false,
    });
    const res = await prereqs.install('scrcpy');
    assert.equal(res.ok, false);
    assert.ok(res.message.includes('boom'));
  }

  // code -1 empty => winget not found
  {
    const exec = makeExec((file, args) => {
      if (file === 'winget' && args.includes('Genymobile.scrcpy')) {
        return { code: -1, stdout: '', stderr: '' };
      }
      return { code: -1, stdout: '', stderr: '' };
    });
    const detect = async (): Promise<Partial<Record<'godot' | 'adb' | 'scrcpy', { path: string }>>> => ({});
    const prereqs = createPrereqs({
      env: {},
      home: '/h',
      platform: 'win32',
      exec,
      detect,
      exists: () => false,
    });
    const res = await prereqs.install('scrcpy');
    assert.equal(res.ok, false);
    assert.ok(res.message.toLowerCase().includes('winget was not found'));
  }
});

test('install adb when detected returns Already installed and no winget', async () => {
  const exec = makeExec(() => ({ code: -1, stdout: '', stderr: '' }));
  const detect = async (): Promise<Partial<Record<'godot' | 'adb' | 'scrcpy', { path: string }>>> => ({
    adb: { path: 'A' },
  });
  const prereqs = createPrereqs({
    env: {},
    home: '/h',
    platform: 'win32',
    exec,
    detect,
    exists: () => false,
  });
  const res = await prereqs.install('adb');
  assert.equal(res.ok, true);
  assert.equal(res.message, 'Already installed');
  const wingetCall = exec.calls.find((c) => c.file === 'winget');
  assert.equal(wingetCall, undefined);
});

test('install bogus returns Unknown tool; install ssh win32 returns false with hint', async () => {
  const exec = makeExec(() => ({ code: -1, stdout: '', stderr: '' }));
  const detect = async (): Promise<Partial<Record<'godot' | 'adb' | 'scrcpy', { path: string }>>> => ({});
  const prereqs = createPrereqs({
    env: {},
    home: '/h',
    platform: 'win32',
    exec,
    detect,
    exists: () => false,
  });

  const bogus = await prereqs.install('bogus');
  assert.equal(bogus.ok, false);
  assert.equal(bogus.message, 'Unknown tool');

  const ssh = await prereqs.install('ssh');
  assert.equal(ssh.ok, false);
  assert.ok(ssh.message.length > 0);
});

test('status groups and new items jdk/androidSdk/unityCli', async () => {
  const exec = makeExec(() => ({ code: -1, stdout: '', stderr: '' }));
  const prereqs = createPrereqs({
    env: {}, home: '/h', platform: 'win32', exec,
    detect: async () => ({ jdk: { path: '/jdk' }, unityCli: { path: '/unity' } }),
    exists: () => false, godotDataDir: '/nonexistent-gb-test',
  });
  const s = await prereqs.status();
  const byId = new Map(s.items.map((it) => [it.id, it]));
  assert.equal(byId.get('git')?.group, 'general');
  assert.equal(byId.get('godot')?.group, 'godot');
  assert.equal(byId.get('jdk')?.group, 'godot');
  assert.equal(byId.get('jdk')?.installed, true);
  assert.equal(byId.get('jdk')?.detail, '/jdk');
  assert.equal(byId.get('jdk')?.canInstall, false);
  assert.equal(byId.get('androidSdk')?.group, 'godot');
  assert.equal(byId.get('androidSdk')?.installed, false);
  assert.ok((byId.get('androidSdk')?.hint.length ?? 0) > 0);
  assert.equal(byId.get('unityCli')?.group, 'unity');
  assert.equal(byId.get('unityCli')?.installed, true);
  assert.equal(byId.get('unityCli')?.detail, '/unity');
  assert.equal(byId.get('unityCli')?.canInstall, true);
});

test('unityCli comes only from detect() path (same locate() as unityCli.ts), never exec fallback', async () => {
  // Even if `unity --version` would succeed via PATH, without a detect() path
  // (worker.ts passes createUnityCli(...).locate(), incl. LOCALAPPDATA\Unity\bin)
  // the item stays not installed; with a path, that path is shown.
  const exec = makeExec((file, args) => file === 'unity' && args[0] === '--version'
    ? { code: 0, stdout: '1.0.0', stderr: '' } : { code: -1, stdout: '', stderr: '' });
  const missing = createPrereqs({
    env: {}, home: '/h', platform: 'win32', exec,
    detect: async () => ({}), exists: () => false, godotDataDir: '/nonexistent-gb-test',
  });
  const s1 = await missing.status();
  const item1 = s1.items.find((it) => it.id === 'unityCli');
  assert.equal(item1?.installed, false);
  assert.equal(item1?.detail, '');
  assert.ok(!exec.calls.some((c) => c.file === 'unity'));

  const foundPath = 'C:\\Users\\x\\AppData\\Local\\Unity\\bin\\unity.exe';
  const found = createPrereqs({
    env: {}, home: '/h', platform: 'win32', exec,
    detect: async () => ({ unityCli: { path: foundPath } }), exists: () => false, godotDataDir: '/nonexistent-gb-test',
  });
  const s2 = await found.status();
  const item2 = s2.items.find((it) => it.id === 'unityCli');
  assert.equal(item2?.installed, true);
  assert.equal(item2?.detail, foundPath);
});

test('install unityCli on win32 uses winget Unity.CLI', async () => {
  const exec = makeExec((file, args) => file === 'winget' && args.includes('Unity.CLI')
    ? { code: 0, stdout: '', stderr: '' } : { code: -1, stdout: '', stderr: '' });
  const prereqs = createPrereqs({
    env: {}, home: '/h', platform: 'win32', exec,
    detect: async () => ({}), exists: () => false, godotDataDir: '/nonexistent-gb-test',
  });
  const res = await prereqs.install('unityCli');
  assert.equal(res.ok, true);
  assert.ok(exec.calls.some((c) => c.file === 'winget' && c.args.includes('Unity.CLI')));
});

test('install mutagen on win32 downloads and extracts into temp home', async () => {
  const home = mkdtempSync(join(tmpdir(), 'prereqs-test-'));
  try {
    const exec = makeExec((file, args) => {
      if (file === 'powershell.exe') return { code: 0, stdout: '', stderr: '' };
      if (file === 'curl.exe') {
        const outIndex = args.indexOf('-o');
        const zipPath = outIndex >= 0 ? args[outIndex + 1] : '';
        if (zipPath) { mkdirSync(join(zipPath, '..'), { recursive: true }); writeFileSync(zipPath, 'fake-zip'); }
        return { code: 0, stdout: '', stderr: '' };
      }
      if (file === 'tar') {
        const cIndex = args.indexOf('-C');
        const targetDir = cIndex >= 0 ? args[cIndex + 1] : '';
        if (targetDir) {
          mkdirSync(targetDir, { recursive: true });
          writeFileSync(join(targetDir, 'mutagen.exe'), '');
          writeFileSync(join(targetDir, 'mutagen-agents.tar.gz'), '');
        }
        return { code: 0, stdout: '', stderr: '' };
      }
      return { code: -1, stdout: '', stderr: '' };
    });
    const detect = async (): Promise<Partial<Record<'godot' | 'adb' | 'scrcpy', { path: string }>>> => ({});

    const prereqs = createPrereqs({
      env: {},
      home,
      platform: 'win32',
      exec,
      detect,
      exists: existsSync,
      mutagenZipSha256: createHash('sha256').update('fake-zip').digest('hex'),
    });

    const res = await prereqs.install('mutagen');
    assert.equal(res.ok, true);

    const curlCall = exec.calls.find((c) => c.file === 'curl.exe');
    assert.ok(curlCall);
    const joined = curlCall.args.join(' ');
    assert.ok(joined.includes('v0.18.1'));
    assert.ok(joined.includes('mutagen_windows_amd64_v0.18.1.zip'));
    assert.ok(joined.includes('https://github.com/mutagen-io/mutagen/releases/download/'));

    const expectedDir = join(home, 'AppData', 'Local', 'Programs', 'mutagen');
    assert.ok(existsSync(join(expectedDir, 'mutagen.exe')));
    const pathIdx = exec.calls.findIndex((c) => c.file === 'powershell.exe');
    const curlIdx = exec.calls.findIndex((c) => c.file === 'curl.exe');
    assert.ok(pathIdx >= 0 && pathIdx < curlIdx);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('install mutagen aborts before download when user PATH fails', async () => {
  const home = mkdtempSync(join(tmpdir(), 'prereqs-test-'));
  try {
    const seen: { file: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
    const exec = ((file: string, args: string[], env: NodeJS.ProcessEnv) => {
      seen.push({ file, args, env });
      return Promise.resolve(file === 'powershell.exe'
        ? { code: 1, stdout: '', stderr: 'registry denied' }
        : { code: -1, stdout: '', stderr: '' });
    }) as unknown as Exec;
    const prereqs = createPrereqs({
      env: { LOCALAPPDATA: 'D:\\Local' }, home, platform: 'win32', exec,
      detect: async () => ({}), exists: existsSync,
    });
    const res = await prereqs.install('mutagen');
    assert.equal(res.ok, false);
    assert.ok(res.message.includes('registry denied'));
    assert.equal(seen.some((c) => c.file === 'curl.exe' || c.file === 'tar'), false);
    const ps = seen.find((c) => c.file === 'powershell.exe');
    assert.ok(ps && ps.env.GB_PATH_DIR === 'D:\\Local\\Programs\\mutagen');
    const encIdx = ps.args.indexOf('-EncodedCommand');
    assert.ok(encIdx >= 0);
    const script = Buffer.from(ps.args[encIdx + 1], 'base64').toString('utf16le');
    assert.ok(script.includes('GB_PATH_DIR'));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('install mutagen deletes zip and fails when SHA-256 does not match', async () => {
  const home = mkdtempSync(join(tmpdir(), 'prereqs-test-'));
  try {
    const exec = makeExec((file, args) => {
      if (file === 'powershell.exe') return { code: 0, stdout: '', stderr: '' };
      if (file === 'curl.exe') {
        const outIndex = args.indexOf('-o');
        const zipPath = outIndex >= 0 ? args[outIndex + 1] : '';
        if (zipPath) writeFileSync(zipPath, 'tampered-zip');
        return { code: 0, stdout: '', stderr: '' };
      }
      return { code: -1, stdout: '', stderr: '' };
    });
    const prereqs = createPrereqs({
      env: {}, home, platform: 'win32', exec,
      detect: async () => ({}), exists: existsSync,
    });
    const res = await prereqs.install('mutagen');
    assert.equal(res.ok, false);
    assert.equal(res.message, 'The Mutagen download could not be verified and was deleted. Try again.');
    assert.equal(existsSync(join(home, '.godot-builder', 'mutagen', 'mutagen-download.zip')), false);
    assert.equal(exec.calls.some((c) => c.file === 'tar'), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
