import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { crc32 } from '../../zipSource.ts';
import { parseGodotVersion, templatesUrl, createExportTemplates, REQUIRED_TEMPLATE_FILES } from './exportTemplates.ts';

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

function serve(buf: Buffer): Promise<{ url: string; close: () => void }> {
  const srv: Server = createServer((req, res) => {
    if (req.method === 'HEAD') { res.writeHead(200, { 'content-length': String(buf.length) }); res.end(); return; }
    const m = (req.headers.range ?? '').match(/^bytes=(\d+)-(\d+)$/);
    if (!m) { res.writeHead(400); res.end(); return; }
    const body = buf.subarray(Number(m[1]), Number(m[2]) + 1);
    res.writeHead(206, { 'content-length': String(body.length), 'content-range': `bytes ${m[1]}-${m[2]}/${buf.length}` });
    res.end(body);
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => {
    const a = srv.address() as { port: number };
    resolve({ url: `http://127.0.0.1:${a.port}`, close: () => srv.close() });
  }));
}

const execOk = async () => ({ code: 0, stdout: '4.7.2.stable.official.x\n', stderr: '' });

test('parseGodotVersion: stable, mono, garbage', () => {
  const v = parseGodotVersion('4.7.2.stable.official.x');
  assert.equal(v.folder, '4.7.2.stable');
  assert.equal(v.mono, false);
  assert.equal(v.releaseTag, '4.7.2-stable');
  const mono = parseGodotVersion('4.7.2.stable.mono.official.abc');
  assert.equal(mono.mono, true);
  assert.equal(mono.folder, '4.7.2.stable.mono');
  assert.equal(templatesUrl(v), 'https://github.com/godotengine/godot-builds/releases/download/4.7.2-stable/Godot_v4.7.2-stable_export_templates.tpz');
  assert.ok(templatesUrl(mono).includes('_mono_export_templates.tpz'));
  assert.throws(() => parseGodotVersion('hello'));
});

test('status reflects required files; install downloads via range server', async () => {
  const data = mkdtempSync(join(tmpdir(), 'godot-tpl-'));
  const zip = buildZip([
    ...REQUIRED_TEMPLATE_FILES.web.map((n) => ({ name: `templates/${n}`, data: Buffer.from(n) })),
    { name: 'templates/version.txt', data: Buffer.from('4.7.2.stable\n') },
    { name: 'templates/windows_release_x86_64.exe', data: Buffer.from('nope') },
  ]);
  const srv = await serve(zip);
  try {
    const tpl = createExportTemplates({ godotDataDir: data, env: {}, exec: execOk as never, baseUrl: `${srv.url}/rel` });
    let st = await tpl.status();
    assert.equal(st.folder, '4.7.2.stable');
    assert.equal(st.groups.find((g) => g.group === 'web')?.installed, false);

    // pre-place one android file
    const vdir = join(data, 'export_templates', '4.7.2.stable');
    mkdirSync(vdir, { recursive: true });
    writeFileSync(join(vdir, 'android_debug.apk'), '');

    const res = await tpl.install('web');
    assert.equal(res.ok, true, res.message);
    st = await tpl.status();
    assert.equal(st.groups.find((g) => g.group === 'web')?.installed, true);
    assert.equal(st.groups.find((g) => g.group === 'windows')?.installed, false);
    assert.equal(readFileSync(join(vdir, 'version.txt'), 'utf8'), '4.7.2.stable\n');
    assert.equal(existsSync(join(vdir, 'windows_release_x86_64.exe')), false); // filtered out
  } finally { srv.close(); rmSync(data, { recursive: true, force: true }); }
});

test('install: one job at a time and cancel', async () => {
  const data = mkdtempSync(join(tmpdir(), 'godot-tpl-'));
  const zip = buildZip(REQUIRED_TEMPLATE_FILES.web.map((n) => ({ name: `templates/${n}`, data: Buffer.from(n) })));
  const srv = await serve(zip);
  try {
    const tpl = createExportTemplates({ godotDataDir: data, env: {}, exec: execOk as never, baseUrl: `${srv.url}/rel` });
    const p1 = tpl.install('web');
    const second = await tpl.install('web');
    assert.equal(second.ok, false);
    assert.match(second.message, /already running/);
    tpl.cancel();
    const first = await p1;
    assert.equal(first.ok, false);
  } finally { srv.close(); rmSync(data, { recursive: true, force: true }); }
});
