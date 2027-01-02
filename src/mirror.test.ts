import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createMirrors, type Exec } from './mirror.ts';
import { windowsProjectCheck } from './mirrorWindows.ts';

type Call = [file: string, args: string[], timeoutMs: number, detached: boolean, env: NodeJS.ProcessEnv];

function fakeExec(handler: (file: string, args: string[], env: NodeJS.ProcessEnv) => { code: number; stdout?: string; stderr?: string }) {
  const calls: Call[] = [];
  const exec: Exec = async (file, args, env, timeoutMs, detached) => {
    calls.push([file, args, timeoutMs, !!detached, env]);
    const r = handler(file, args, env);
    return { code: r.code, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
  return { exec, calls };
}

function makeHome() {
  const home = mkdtempSync(path.join(tmpdir(), 'mirror-test-'));
  return { home, cleanup: () => rmSync(home, { recursive: true, force: true }) };
}

const baseDeps = (exec: Exec, home: string, mutagenPath: string | null = '/x/mutagen') => ({
  env: {},
  home,
  exec,
  mutagenPath,
  platform: 'linux' as const,
});

const sessionJson = JSON.stringify([
  {
    name: 'gb-demo-abc123',
    status: 'watching',
    paused: false,
    conflicts: [{ root: 'a.txt' }, { root: 'b.txt' }],
    alpha: { path: '/home/u/GodotMirrors/demo', connected: true },
    beta: { user: 'user', host: 'host', path: '~/games/demo', connected: true },
  },
]);

test('not installed runs nothing', async () => {
  const { home, cleanup } = makeHome();
  try {
    const { exec, calls } = fakeExec(() => ({ code: 0 }));
    const m = createMirrors(baseDeps(exec, home, null));
    const r = await m.list();
    assert.equal(r.installed, false);
    assert.deepEqual(r.mirrors, []);
    assert.equal(calls.length, 0);
  } finally {
    cleanup();
  }
});

test('list maps a session', async () => {
  const { home, cleanup } = makeHome();
  try {
    const local = path.join(home, 'GodotMirrors', 'demo');
    mkdirSync(local, { recursive: true });
    writeFileSync(path.join(local, 'project.godot'), '');
    const stdout = JSON.stringify([
      {
        name: 'gb-demo-abc123',
        status: 'watching',
        paused: false,
        conflicts: [{ root: 'a.txt' }, { root: 'b.txt' }],
        alpha: { path: local, connected: true },
        beta: { user: 'user', host: 'host', path: '~/games/demo', connected: true },
      },
    ]);
    const { exec } = fakeExec((file, args) => {
      if (args[0] === 'sync' && args[1] === 'list') return { code: 0, stdout };
      return { code: 0 };
    });
    const m = createMirrors(baseDeps(exec, home));
    const r = await m.list();
    assert.equal(r.installed, true);
    assert.equal(r.mirrors.length, 1);
    const s = r.mirrors[0];
    assert.equal(s.target, 'user@host');
    assert.equal(s.remotePath, '~/games/demo');
    assert.equal(s.localPath, local);
    assert.equal(s.conflicts, 2);
    assert.deepEqual(s.conflictPaths, ['a.txt', 'b.txt']);
    assert.equal(s.ready, true);
  } finally {
    cleanup();
  }
});

test('failing list returns message', async () => {
  const { home, cleanup } = makeHome();
  try {
    const { exec } = fakeExec((file, args) => {
      if (args[0] === 'sync' && args[1] === 'list') return { code: 1, stderr: 'boom\nlist failed' };
      return { code: 0 };
    });
    const m = createMirrors(baseDeps(exec, home));
    const r = await m.list();
    assert.equal(r.installed, true);
    assert.equal(r.message, 'list failed');
    assert.deepEqual(r.mirrors, []);
  } finally {
    cleanup();
  }
});

test('add rejects bad inputs without exec', async () => {
  const { home, cleanup } = makeHome();
  try {
    const { exec, calls } = fakeExec(() => ({ code: 0 }));
    const m = createMirrors(baseDeps(exec, home));
    assert.equal((await m.add({ target: '-bad', remotePath: '~/games/demo' })).ok, false);
    assert.equal((await m.add({ target: 'user@host', remotePath: 'games/demo' })).ok, false);
    const nonEmpty = path.join(home, 'full');
    mkdirSync(nonEmpty, { recursive: true });
    writeFileSync(path.join(nonEmpty, 'x'), '');
    assert.equal((await m.add({ target: 'user@host', remotePath: '~/games/demo', localPath: nonEmpty })).ok, false);
    assert.equal(calls.length, 0);
  } finally {
    cleanup();
  }
});

test('add reports missing project.godot', async () => {
  const { home, cleanup } = makeHome();
  try {
    const { exec, calls } = fakeExec((file) => {
      if (file === 'ssh') return { code: 1 };
      return { code: 0 };
    });
    const m = createMirrors(baseDeps(exec, home));
    const local = path.join(home, 'GodotMirrors', 'demo');
    const r = await m.add({ target: 'user@host', remotePath: '~/games/demo', localPath: local, mode: 'two-way' });
    assert.equal(r.ok, false);
    assert.match(r.message, /No project\.godot/);
    assert.equal(calls.some((c) => c[0] === '/x/mutagen' && c[1][0] === 'sync' && c[1][1] === 'create'), false);
    assert.equal(calls.filter((c) => c[0] === 'ssh').length, 4);
  } finally {
    cleanup();
  }
});

test('add windows server uses powershell check', async () => {
  const { home, cleanup } = makeHome();
  try {
    const local = path.join(home, 'GodotMirrors', 'demo');
    let sshCalls = 0;
    const { exec, calls } = fakeExec((file, args) => {
      if (file === 'ssh') {
        sshCalls++;
        if (sshCalls === 1) return { code: 1 };
        if (args[args.length - 1].startsWith('powershell -NoProfile -NonInteractive -EncodedCommand ')) {
          return { code: 0, stdout: 'gb-present' };
        }
        if (args[args.length - 1].startsWith('powershell ')) return { code: 0 };
        return { code: 1 };
      }
      if (file === '/x/mutagen' && args[0] === 'version') return { code: 0, stdout: '0.18.1\n' };
      if (args[0] === 'sync' && args[1] === 'list') return { code: 0, stdout: '' };
      return { code: 0 };
    });
    const m = createMirrors(baseDeps(exec, home));
    const r = await m.add({ target: 'user@host', remotePath: 'C:\\Users\\me\\demo', localPath: local, mode: 'two-way' });
    assert.equal(r.ok, true);
    const create = calls.find((c) => c[0] === '/x/mutagen' && c[1][0] === 'sync' && c[1][1] === 'create');
    assert.ok(create);
    assert.equal(create![1][create![1].length - 1], 'user@host:C:/Users/me/demo');
    assert.equal(calls.some((c) => c[0] === 'scp'), false);
  } finally {
    cleanup();
  }
});

test('add windows server installs missing agent then syncs', async () => {
  const { home, cleanup } = makeHome();
  const tmp = mkdtempSync(path.join(tmpdir(), 'mutagen-dir-'));
  try {
    const mutagen = path.join(tmp, 'mutagen');
    writeFileSync(mutagen, '');
    writeFileSync(path.join(tmp, 'mutagen-agents.tar.gz'), '');
    const local = path.join(home, 'GodotMirrors', 'demo');
    let sshCalls = 0;
    const { exec, calls } = fakeExec((file, args) => {
      if (file === 'ssh') {
        sshCalls++;
        if (sshCalls <= 2) return { code: 1 };
        if (args[args.length - 1].startsWith('powershell -NoProfile -NonInteractive -EncodedCommand ')) {
          return { code: 0, stdout: 'gb-missing' };
        }
        return { code: 0 };
      }
      if (file === 'tar') return { code: 0 };
      if (file === 'scp') return { code: 0 };
      if (file === mutagen && args[0] === 'version') return { code: 0, stdout: '0.18.1\n' };
      if (args[0] === 'sync' && args[1] === 'list') return { code: 0, stdout: '' };
      return { code: 0 };
    });
    const m = createMirrors(baseDeps(exec, home, mutagen));
    const r = await m.add({ target: 'user@host', remotePath: 'C:\\Users\\me\\demo', localPath: local, mode: 'two-way' });
    assert.equal(r.ok, true);
    const scp = calls.find((c) => c[0] === 'scp');
    assert.ok(scp);
    assert.equal(
      scp![1][scp![1].length - 1],
      'user@host:.mutagen/agents/0.18.1/mutagen-agent.exe',
    );
    const create = calls.find((c) => c[0] === mutagen && c[1][0] === 'sync' && c[1][1] === 'create');
    assert.ok(create);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    cleanup();
  }
});

test('windowsProjectCheck quotes and encodes path', async () => {
  const { exec, calls } = fakeExec(() => ({ code: 0 }));
  const m = createMirrors(baseDeps(exec, '/tmp'));
  (m as any).windowsProjectCheck ??= windowsProjectCheck;
  const cmd = windowsProjectCheck("~/a b/it's");
  assert.ok(cmd.startsWith('powershell '));
  const b64 = cmd.trim().split(' ').pop()!;
  const decoded = Buffer.from(b64, 'base64').toString('utf16le');
  assert.ok(decoded.includes(`'~/a b/it''s'`));
  assert.ok(decoded.includes('USERPROFILE'));
  void calls;
});

test('add success calls sync create', async () => {
  const { home, cleanup } = makeHome();
  try {
    const local = path.join(home, 'GodotMirrors', 'demo');
    const { exec, calls } = fakeExec((file, args) => {
      if (file === 'ssh') return { code: 0 };
      if (args[0] === 'sync' && args[1] === 'list') return { code: 0, stdout: '' };
      return { code: 0 };
    });
    const m = createMirrors(baseDeps(exec, home));
    const r = await m.add({ target: 'user@host', remotePath: '~/games/demo', localPath: local, mode: 'two-way' });
    assert.equal(r.ok, true);
    assert.equal(r.localPath, local);
    const create = calls.find((c) => c[0] === '/x/mutagen' && c[1][0] === 'sync' && c[1][1] === 'create');
    assert.ok(create);
    const args = create![1];
    assert.ok(args.includes('two-way-safe'));
    assert.ok(args.includes('.godot/'));
    const li = args.indexOf(local);
    assert.equal(args[li + 1], 'user@host:~/games/demo');
    const ssh = calls.find((c) => c[0] === 'ssh');
    assert.ok(ssh);
    const cmd = ssh![1][ssh![1].length - 1];
    assert.ok(cmd.includes(`"$HOME"/'games/demo'/project.godot`));
  } finally {
    cleanup();
  }
});

test('add refuses already mirrored local folder', async () => {
  const { home, cleanup } = makeHome();
  try {
    const local = path.join(home, 'GodotMirrors', 'demo');
    const stdout = JSON.stringify([
      {
        name: 'gb-demo-abc123',
        status: 'watching',
        alpha: { path: local, connected: true },
        beta: { user: 'user', host: 'host', path: '~/games/demo', connected: true },
      },
    ]);
    const { exec, calls } = fakeExec((file, args) => {
      if (file === 'ssh') return { code: 0 };
      if (args[0] === 'sync' && args[1] === 'list') return { code: 0, stdout };
      return { code: 0 };
    });
    const m = createMirrors(baseDeps(exec, home));
    const r = await m.add({ target: 'user@host', remotePath: '~/games/demo', localPath: local, mode: 'two-way' });
    assert.equal(r.ok, false);
    assert.match(r.message, /already mirrored/);
    assert.equal(calls.some((c) => c[0] === '/x/mutagen' && c[1][0] === 'sync' && c[1][1] === 'create'), false);
  } finally {
    cleanup();
  }
});

test('remove validates name and calls terminate', async () => {
  const { home, cleanup } = makeHome();
  try {
    const { exec, calls } = fakeExec(() => ({ code: 0 }));
    const m = createMirrors(baseDeps(exec, home));
    const bad = await m.remove('../etc');
    assert.equal(bad.ok, false);
    assert.equal(calls.length, 0);
    const good = await m.remove('gb-demo-abc123');
    assert.equal(good.ok, true);
    const term = calls.find((c) => c[0] === '/x/mutagen' && c[1][0] === 'sync' && c[1][1] === 'terminate');
    assert.ok(term);
    assert.equal(term![1][2], 'gb-demo-abc123');
  } finally {
    cleanup();
  }
});

test('reset calls sync reset then resume and validates name', async () => {
  const { home, cleanup } = makeHome();
  try {
    const { exec, calls } = fakeExec(() => ({ code: 0 }));
    const m = createMirrors(baseDeps(exec, home));
    const bad = await m.reset('../etc');
    assert.equal(bad.ok, false);
    assert.equal(calls.length, 0);
    const good = await m.reset('gb-demo-abc123');
    assert.equal(good.ok, true);
    assert.equal(good.message, 'Sync history reset.');
    const idx = (verb: string) => calls.findIndex((c) => c[0] === '/x/mutagen' && c[1][0] === 'sync' && c[1][1] === verb && c[1][2] === 'gb-demo-abc123');
    const resetIdx = idx('reset');
    const resumeIdx = idx('resume');
    assert.ok(resetIdx >= 0);
    assert.ok(resumeIdx > resetIdx);

    const fail = fakeExec((_file, args) => args[1] === 'reset' ? { code: 1, stderr: 'unable to load archive' } : { code: 0 });
    const m2 = createMirrors(baseDeps(fail.exec, home));
    const r2 = await m2.reset('gb-demo-abc123');
    assert.equal(r2.ok, false);
    assert.match(r2.message, /unable to load archive/);
    assert.equal(fail.calls.some((c) => c[1][1] === 'resume'), false);
  } finally {
    cleanup();
  }
});

test('pauseDamaged pauses damaged mirrors without daemon autostart, shows error while paused, and forgets on resume/reset/remove', async () => {
  const { home, cleanup } = makeHome();
  try {
    const local = path.join(home, 'GodotMirrors', 'demo');
    let pausedMap: Record<string, boolean> = {
      'gb-damaged-a': false,
      'gb-damaged-b': false,
      'gb-damaged-c': false,
      'gb-already-paused': true,
      'gb-other-error': false,
    };
    let errorMap: Record<string, string> = {
      'gb-damaged-a': 'unable to load archive: unexpected EOF',
      'gb-damaged-b': 'Unable to Load Archive: corrupt header',
      'gb-damaged-c': 'unable to load archive',
      'gb-already-paused': 'unable to load archive',
      'gb-other-error': 'connection refused',
    };
    let failResume = false;
    let failReset = false;
    let failRemove = false;

    const currentSessions = () =>
      JSON.stringify(
        Object.keys(pausedMap).map((name) => ({
          name,
          status: pausedMap[name] ? 'paused' : 'watching',
          paused: pausedMap[name],
          lastError: pausedMap[name] ? '' : errorMap[name],
          alpha: { path: local, connected: true },
          beta: { user: 'user', host: 'host', path: '~/games/demo', connected: true },
        })),
      );

    const { exec, calls } = fakeExec((_file, args) => {
      if (args[0] === 'sync' && args[1] === 'list') return { code: 0, stdout: currentSessions() };
      if (args[0] === 'sync' && args[1] === 'pause') {
        pausedMap[args[2]] = true;
        return { code: 0 };
      }
      if (args[0] === 'sync' && args[1] === 'resume') {
        if (failResume) return { code: 1, stderr: 'resume failed' };
        return { code: 0 };
      }
      if (args[0] === 'sync' && args[1] === 'reset') {
        if (failReset) return { code: 1, stderr: 'reset failed' };
        return { code: 0 };
      }
      if (args[0] === 'sync' && args[1] === 'terminate') {
        if (failRemove) return { code: 1, stderr: 'remove failed' };
        return { code: 0 };
      }
      return { code: 0 };
    });

    const m = createMirrors(baseDeps(exec, home));
    const paused = await m.pauseDamaged();
    assert.deepEqual(paused, ['gb-damaged-a', 'gb-damaged-b', 'gb-damaged-c']);

    // No ensureDaemon (daemon start) and MUTAGEN_DISABLE_AUTOSTART=1 on list/pause.
    assert.equal(calls.some((c) => c[1][0] === 'daemon' && c[1][1] === 'start'), false);
    const listCall = calls.find((c) => c[1][0] === 'sync' && c[1][1] === 'list');
    assert.equal(listCall?.[4].MUTAGEN_DISABLE_AUTOSTART, '1');
    const pauseCalls = calls.filter((c) => c[1][0] === 'sync' && c[1][1] === 'pause');
    assert.deepEqual(pauseCalls.map((c) => c[1][2]), ['gb-damaged-a', 'gb-damaged-b', 'gb-damaged-c']);
    for (const c of pauseCalls) assert.equal(c[4].MUTAGEN_DISABLE_AUTOSTART, '1');

    // While paused, listings show the auto-paused error for remembered mirrors only.
    const expectedErr = 'unable to load archive: sync paused automatically. Press Reset history.';
    const listed1 = await m.list();
    const errOf = (res: Awaited<ReturnType<typeof m.list>>, name: string) =>
      res.mirrors.find((x) => x.name === name)?.error;
    assert.equal(errOf(listed1, 'gb-damaged-a'), expectedErr);
    assert.equal(errOf(listed1, 'gb-damaged-b'), expectedErr);
    assert.equal(errOf(listed1, 'gb-damaged-c'), expectedErr);
    assert.equal(errOf(listed1, 'gb-already-paused'), '');
    assert.equal(errOf(listed1, 'gb-other-error'), 'connection refused');

    // Failed resume/reset/remove do not forget.
    failResume = true;
    assert.equal((await m.resume('gb-damaged-a')).ok, false);
    failResume = false;
    failReset = true;
    assert.equal((await m.reset('gb-damaged-b')).ok, false);
    failReset = false;
    failRemove = true;
    assert.equal((await m.remove('gb-damaged-c')).ok, false);
    failRemove = false;

    const listedAfterFail = await m.list();
    assert.equal(errOf(listedAfterFail, 'gb-damaged-a'), expectedErr);
    assert.equal(errOf(listedAfterFail, 'gb-damaged-b'), expectedErr);
    assert.equal(errOf(listedAfterFail, 'gb-damaged-c'), expectedErr);

    // Successful resume, reset, remove forget each mirror.
    assert.equal((await m.resume('gb-damaged-a')).ok, true);
    assert.equal((await m.reset('gb-damaged-b')).ok, true);
    assert.equal((await m.remove('gb-damaged-c')).ok, true);

    const listedAfterOk = await m.list();
    assert.equal(errOf(listedAfterOk, 'gb-damaged-a'), '');
    assert.equal(errOf(listedAfterOk, 'gb-damaged-b'), '');
    assert.equal(errOf(listedAfterOk, 'gb-damaged-c'), '');
  } finally {
    cleanup();
  }
});

const oneWaySession = (local: string, paused = false) => JSON.stringify([{
  name: 'gb-demo-abc123', status: 'watching', paused,
  alpha: { user: 'user', host: 'host', path: '~/games/demo', connected: true },
  beta: { path: local, connected: true },
  ignore: { paths: ['.godot/', 'tmp/'] },
}]);

function retargetExec(local: string, opts: { sshCode?: number; termFail?: boolean; paused?: boolean } = {}) {
  return fakeExec((file, args) => {
    if (file === 'ssh') return { code: opts.sshCode ?? 0 };
    if (args[0] === 'sync' && args[1] === 'list') return { code: 0, stdout: oneWaySession(local, opts.paused) };
    if (args[0] === 'sync' && args[1] === 'terminate' && args[2] === 'gb-demo-abc123' && opts.termFail) return { code: 1, stderr: 'term failed' };
    return { code: 0 };
  });
}

test('sync calls flush and validates name', async () => {
  const { home, cleanup } = makeHome();
  try {
    const { exec, calls } = fakeExec(() => ({ code: 0 }));
    const m = createMirrors(baseDeps(exec, home));
    assert.equal((await m.sync('../etc')).ok, false);
    assert.equal(calls.length, 0);
    assert.equal((await m.sync('gb-demo-abc123')).ok, true);
    const flush = calls.find((c) => c[1][0] === 'sync' && c[1][1] === 'flush');
    assert.ok(flush);
    assert.equal(flush![1][2], 'gb-demo-abc123');
  } finally { cleanup(); }
});

test('retarget one-way recreates paused, terminates old, resumes', async () => {
  const { home, cleanup } = makeHome();
  try {
    const local = path.join(home, 'GodotMirrors', 'demo');
    const { exec, calls } = retargetExec(local);
    const m = createMirrors(baseDeps(exec, home));
    const r = await m.retarget({ name: 'gb-demo-abc123', remotePath: '~/games/other' });
    assert.equal(r.ok, true);
    const create = calls.find((c) => c[1][1] === 'create');
    assert.ok(create);
    assert.ok(create![1].includes('--paused'));
    assert.ok(create![1].includes('one-way-replica'));
    assert.ok(create![1].includes('tmp/'));
    assert.ok(create![1].includes('user@host:~/games/other'));
    assert.ok(create![1].includes(local));
    const idx = (verb: string, name?: string) => calls.findIndex((c) => c[1][0] === 'sync' && c[1][1] === verb && (!name || c[1].includes(name)));
    assert.ok(idx('create') < idx('terminate', 'gb-demo-abc123'));
    assert.ok(idx('terminate', 'gb-demo-abc123') < idx('resume'));
    const ssh = calls.find((c) => c[0] === 'ssh');
    assert.ok(ssh![1][ssh![1].length - 1].includes('games/other'));
  } finally { cleanup(); }
});

test('retarget refuses two-way, same path, bad path and missing project', async () => {
  const { home, cleanup } = makeHome();
  try {
    const local = path.join(home, 'GodotMirrors', 'demo');
    // two-way session (server is beta)
    const twoWay = JSON.stringify([{ name: 'gb-demo-abc123', alpha: { path: local }, beta: { user: 'user', host: 'host', path: '~/games/demo' } }]);
    const f1 = fakeExec((file, args) => {
      if (args[1] === 'list') return { code: 0, stdout: twoWay };
      return { code: 0 };
    });
    const m1 = createMirrors(baseDeps(f1.exec, home));
    const r1 = await m1.retarget({ name: 'gb-demo-abc123', remotePath: '~/games/other' });
    assert.equal(r1.ok, false);
    assert.match(r1.message, /add it as a new remote project/);
    assert.equal(f1.calls.some((c) => c[1][1] === 'create'), false);

    const { exec } = retargetExec(local);
    const m = createMirrors(baseDeps(exec, home));
    assert.equal((await m.retarget({ name: 'gb-demo-abc123', remotePath: '~/games/demo' })).ok, true);
    const same = await m.retarget({ name: 'gb-demo-abc123', remotePath: '~/games/demo' });
    assert.equal(same.message, 'Nothing changed.');
    assert.equal((await m.retarget({ name: 'gb-demo-abc123', remotePath: 'games/other' })).ok, false);

    const f2 = retargetExec(local, { sshCode: 1 });
    const m2 = createMirrors(baseDeps(f2.exec, home));
    const r2 = await m2.retarget({ name: 'gb-demo-abc123', remotePath: '~/games/other' });
    assert.equal(r2.ok, false);
    assert.match(r2.message, /No project\.godot/);
    assert.equal(f2.calls.some((c) => c[1][1] === 'create'), false);
  } finally { cleanup(); }
});

test('retarget rolls back new session when terminate fails; no resume when paused', async () => {
  const { home, cleanup } = makeHome();
  try {
    const local = path.join(home, 'GodotMirrors', 'demo');
    const f = retargetExec(local, { termFail: true });
    const m = createMirrors(baseDeps(f.exec, home));
    const r = await m.retarget({ name: 'gb-demo-abc123', remotePath: '~/games/other' });
    assert.equal(r.ok, false);
    const terms = f.calls.filter((c) => c[1][1] === 'terminate');
    assert.equal(terms.length, 2); // old failed, new rolled back
    assert.equal(f.calls.some((c) => c[1][1] === 'resume'), false);

    const f2 = retargetExec(local, { paused: true });
    const m2 = createMirrors(baseDeps(f2.exec, home));
    assert.equal((await m2.retarget({ name: 'gb-demo-abc123', remotePath: '~/games/other' })).ok, true);
    assert.equal(f2.calls.some((c) => c[1][1] === 'resume'), false);
  } finally { cleanup(); }
});

test('add accepts a Unity project and never syncs its generated folders', async () => {
  const { home, cleanup } = makeHome();
  try {
    const { exec, calls } = fakeExec((file, args) => {
      if (file === 'ssh') return { code: args[args.length - 1].includes('ProjectVersion.txt') ? 0 : 1 };
      return { code: 0 };
    });
    const r = await createMirrors(baseDeps(exec, home)).add({ target: 'user@host', remotePath: '~/games/snow', localPath: path.join(home, 'snow'), mode: 'one-way' });
    assert.equal(r.ok, true, r.message);
    const create = calls.find((c) => c[1][0] === 'sync' && c[1][1] === 'create')![1].join(' ');
    for (const folder of ['Library/', 'Temp/', 'Logs/', 'obj/', 'UserSettings/']) assert.ok(create.includes(folder), folder);
  } finally {
    cleanup();
  }
});

test('a failed SSH login is reported as such, not as a missing project', async () => {
  const { home, cleanup } = makeHome();
  try {
    const { exec, calls } = fakeExec((file) => (file === 'ssh' ? { code: 255, stderr: 'Permission denied (publickey).' } : { code: 0 }));
    const r = await createMirrors(baseDeps(exec, home)).add({ target: 'user@host', remotePath: '~/games/snow', localPath: path.join(home, 'snow'), mode: 'one-way' });
    assert.match(r.message, /SSH to user@host failed: Permission denied/);
    assert.equal(calls.filter((c) => c[0] === 'ssh').length, 1);
  } finally {
    cleanup();
  }
});
