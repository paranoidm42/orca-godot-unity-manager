import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { ZipArchive, createLocalZipSource, crc32 } from './zipSource.ts';

function buildZip(entries: { name: string; data: Buffer; method?: number }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let off = 0;
  for (const e of entries) {
    const method = e.method ?? 8;
    const comp = method === 8 ? deflateRawSync(e.data) : e.data;
    const crc = crc32(e.data);
    const nameB = Buffer.from(e.name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(e.data.length, 22);
    lh.writeUInt16LE(nameB.length, 26);
    locals.push(lh, nameB, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(e.data.length, 24);
    ch.writeUInt16LE(nameB.length, 28); ch.writeUInt32LE(off, 42);
    centrals.push(Buffer.concat([ch, nameB]));
    off += 30 + nameB.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

async function rangeServer(buf: Buffer): Promise<{ url: string; close: () => void; ranges: string[] }> {
  const ranges: string[] = [];
  const srv: Server = createServer((req, res) => {
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'content-length': String(buf.length), 'accept-ranges': 'bytes' });
      res.end();
      return;
    }
    const range = req.headers.range ?? '';
    ranges.push(range);
    const m = range.match(/^bytes=(\d+)-(\d+)$/);
    if (!m) { res.writeHead(400); res.end(); return; }
    const body = buf.subarray(Number(m[1]), Number(m[2]) + 1);
    res.writeHead(206, { 'content-length': String(body.length), 'content-range': `bytes ${m[1]}-${m[2]}/${buf.length}` });
    res.end(body);
  });
  return new Promise<{ url: string; close: () => void; ranges: string[] }>((resolve) => {
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address() as { port: number };
      resolve({ url: `http://127.0.0.1:${addr.port}/x.zip`, close: () => srv.close(), ranges });
    });
  });
}

test('crc32 known vector', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
});

test('local zip: list + extract stored and deflate, CRC checked', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zip-test-'));
  try {
    const zip = buildZip([
      { name: 'a.txt', data: Buffer.from('hello stored'), method: 0 },
      { name: 'sub/b.txt', data: Buffer.from('hello deflate '.repeat(500)), method: 8 },
    ]);
    const zp = join(dir, 'a.zip');
    writeFileSync(zp, zip);
    const arc = await ZipArchive.open(createLocalZipSource(zp));
    assert.deepEqual(arc.list().map((e) => e.name), ['a.txt', 'sub/b.txt']);
    const out = join(dir, 'out');
    const progress: number[] = [];
    const written = await arc.extractAll(out, { onProgress: (p) => progress.push(p.totalDone) });
    assert.equal(written.length, 2);
    assert.equal(readFileSync(join(out, 'a.txt'), 'utf8'), 'hello stored');
    assert.equal(readFileSync(join(out, 'sub/b.txt'), 'utf8'), 'hello deflate '.repeat(500));
    assert.ok(progress.length > 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('remote zip via Range requests on local http server', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zip-test-'));
  const zip = buildZip([{ name: 'templates/version.txt', data: Buffer.from('4.7.2.stable\n'), method: 8 }]);
  const srv = await rangeServer(zip);
  try {
    const arc = await ZipArchive.openFrom(srv.url);
    assert.equal(arc.list()[0].name, 'templates/version.txt');
    const out = join(dir, 'out');
    await arc.extractAll(out);
    assert.equal(readFileSync(join(out, 'templates/version.txt'), 'utf8'), '4.7.2.stable\n');
    assert.ok(srv.ranges.length > 0 && srv.ranges.every((r) => /^bytes=\d+-\d+$/.test(r)));
  } finally { srv.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('corrupt CRC is rejected and temp file removed; abort works', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zip-test-'));
  try {
    const bad = buildZip([{ name: 'a.txt', data: Buffer.from('hello'), method: 0 }]);
    bad[30 + 5] ^= 0xff; // corrupt stored data (after local header+name "a.txt")
    const zp = join(dir, 'bad.zip');
    writeFileSync(zp, bad);
    const arc = await ZipArchive.open(createLocalZipSource(zp));
    const dest = join(dir, 'out', 'a.txt');
    await assert.rejects(() => arc.extractTo('a.txt', dest), /CRC/);
    assert.equal(existsSync(dest), false);

    const good = buildZip([{ name: 'b.txt', data: Buffer.from('x'.repeat(10000)), method: 8 }]);
    const zp2 = join(dir, 'g.zip');
    writeFileSync(zp2, good);
    const arc2 = await ZipArchive.open(createLocalZipSource(zp2));
    await assert.rejects(
      () => arc2.extractTo('b.txt', join(dir, 'b.txt'), { signal: AbortSignal.abort() }),
      /Abort/,
    );
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
