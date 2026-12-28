import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { crc32 } from '../../zipSource.ts';
import { createGodotRequirements, editorToolPaths } from './requirements.ts';

function buildZip(entries: { name: string; data: Buffer }[]): Buffer {
  const locals: Buffer[] = []; const centrals: Buffer[] = []; let off = 0;
  for (const e of entries) {
    const comp = deflateRawSync(e.data); const crc = crc32(e.data); const nameB = Buffer.from(e.name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(e.data.length, 22); lh.writeUInt16LE(nameB.length, 26);
    locals.push(lh, nameB, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(e.data.length, 24); ch.writeUInt16LE(nameB.length, 28); ch.writeUInt32LE(off, 42);
    centrals.push(Buffer.concat([ch, nameB])); off += 30 + nameB.length + comp.length;
  }
  const cd = Buffer.concat(centrals); const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const execOk = async () => ({ code: 0, stdout: '4.7.2.stable.official.x\n', stderr: '' });

const WEB_ENTRY_DATA = Buffer.from('web-debug-payload web-debug-payload web-debug-payload');
const IOS_ENTRY_DATA = Buffer.from('ios-payload ios-payload ios-payload ios-payload ios-payload');

/** Serves one built templates zip over HEAD + Range requests, like the real release asset. */
function zipFetch(buf: Buffer) {
  return async (url: string, init?: { method?: string; headers?: Record<string, string> }) => {
    if (init?.method === 'HEAD') {
      return { status: 200, headers: { get: (n: string) => (n.toLowerCase() === 'content-length' ? String(buf.length) : null) }, arrayBuffer: async () => new ArrayBuffer(0) };
    }
    const m = (init?.headers?.Range ?? init?.headers?.range ?? '').match(/^bytes=(\d+)-(\d+)$/);
    assert.ok(m, `range request expected, got ${JSON.stringify(init?.headers)}`);
    const [a, b] = [Number(m[1]), Number(m[2])];
    const body = Buffer.from(buf.subarray(a, b + 1));
    return {
      status: 206,
      headers: { get: (n: string) => (n.toLowerCase() === 'content-range' ? `bytes ${a}-${b}/${buf.length}` : n.toLowerCase() === 'content-length' ? String(body.length) : null) },
      arrayBuffer: async () => new Uint8Array(body).buffer as ArrayBuffer,
    };
  };
}
const templatesZip = () => buildZip([
  { name: 'templates/web_debug.zip', data: WEB_ENTRY_DATA },
  { name: 'templates/ios.zip', data: IOS_ENTRY_DATA },
]);
const failingFetch = async () => { throw new Error('no network in test'); };

test('status: version, groups with download size, JDK/SDK from newest tres that exists', async () => {
  const data = mkdtempSync(join(tmpdir(), 'godot-req-'));
  const root = mkdtempSync(join(tmpdir(), 'godot-req-proj-'));
  try {
    const jdk = join(data, 'jdk-home');
    mkdirSync(jdk);
    writeFileSync(join(data, 'editor_settings-4.2.tres'), '[export]\nexport/android/java_sdk_path="C:/missing/jdk"\nexport/android/android_sdk_path="C:/missing/sdk"\n');
    // newest wins by mtime via file name order fallback: write SDK/JDK into newest-dated file with real JDK + missing SDK
    writeFileSync(join(data, 'editor_settings-4.7.tres'), `[export]\nexport/android/java_sdk_path="${jdk.replace(/\\/g, '/')}"\nexport/android/android_sdk_path="C:/missing/sdk"\n`);
    const req = createGodotRequirements({ godotDataDir: data, env: {}, exec: execOk as never, fetchFn: zipFetch(templatesZip()) as never });
    const st = await req.status(root, 'godot');
    assert.equal(st.godotVersion?.folder, '4.7.2.stable');
    assert.equal(st.groups.length, 6);
    // Per-group size: only the group's own compressed entries from the archive list count.
    const expectedWebSize = deflateRawSync(WEB_ENTRY_DATA).length;
    const expectedIosSize = deflateRawSync(IOS_ENTRY_DATA).length;
    assert.equal(st.groups.find((g) => g.group === 'web')?.downloadSize, expectedWebSize);
    assert.equal(st.groups.find((g) => g.group === 'ios')?.downloadSize, expectedIosSize);
    assert.notEqual(st.groups.find((g) => g.group === 'web')?.downloadSize, expectedWebSize + expectedIosSize);
    assert.equal(st.groups.find((g) => g.group === 'web')?.installed, false);
    assert.equal(st.jdk.path, jdk.replace(/\\/g, '/'));
    assert.equal(st.jdk.hint, null);
    assert.equal(st.androidSdk.path, null);
    assert.match(st.androidSdk.hint ?? '', /Editor Settings/);
    assert.equal(st.androidBuild.canInstall, false);
    assert.equal(st.androidBuild.buildPresent, false);
  } finally { rmSync(data, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); }
});

test('editorToolPaths: no tres files -> hints', () => {
  const data = mkdtempSync(join(tmpdir(), 'godot-req-'));
  try {
    const t = editorToolPaths(data);
    assert.equal(t.jdk.path, null);
    assert.ok(t.jdk.hint);
    assert.ok(t.androidSdk.hint);
  } finally { rmSync(data, { recursive: true, force: true }); }
});

test('android build template: installs only when android/build missing, writes markers', async () => {
  const data = mkdtempSync(join(tmpdir(), 'godot-req-'));
  const root = mkdtempSync(join(tmpdir(), 'godot-req-proj-'));
  try {
    const vdir = join(data, 'export_templates', '4.7.2.stable');
    mkdirSync(vdir, { recursive: true });
    const srcZip = buildZip([
      { name: 'build.gradle', data: Buffer.from('gradle') },
      { name: 'src/MainActivity.java', data: Buffer.from('java') },
    ]);
    writeFileSync(join(vdir, 'android_source.zip'), srcZip);
    const req = createGodotRequirements({ godotDataDir: data, env: {}, exec: execOk as never, fetchFn: zipFetch(templatesZip()) as never });

    let st = await req.status(root, 'godot');
    assert.equal(st.androidBuild.canInstall, true);

    const started = req.install(root, 'godot', 'android-build');
    assert.equal(started.ok, true);
    // wait for the background job
    for (let i = 0; i < 50 && req.job().running; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(req.job().ok, true, req.job().message);
    assert.equal(readFileSync(join(root, 'android', 'build', 'build.gradle'), 'utf8'), 'gradle');
    assert.equal(existsSync(join(root, 'android', 'build', '.gdignore')), true);
    assert.equal(readFileSync(join(root, 'android', '.build_version'), 'utf8').trim(), '4.7.2.stable');

    st = await req.status(root, 'godot');
    assert.equal(st.androidBuild.installed, true);
    assert.equal(st.androidBuild.canInstall, false);

    const again = await req.installAndroidBuild(root, 'godot');
    assert.equal(again.ok, false);
    assert.match(again.message, /already exists/);
  } finally { rmSync(data, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); }
});

test('install: unknown target rejected, cancel with no job', async () => {
  const data = mkdtempSync(join(tmpdir(), 'godot-req-'));
  try {
    const req = createGodotRequirements({ godotDataDir: data, env: {}, exec: execOk as never, fetchFn: failingFetch as never });
    const bad = req.install('', 'godot', 'nope');
    assert.equal(bad.ok, false);
    assert.equal(req.cancel().ok, false);
    assert.equal(req.job().running, false);
  } finally { rmSync(data, { recursive: true, force: true }); }
});
