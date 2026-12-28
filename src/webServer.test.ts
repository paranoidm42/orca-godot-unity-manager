import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, gzipSync, gunzipSync } from 'node:zlib';
import { get } from 'node:http';
import { acceptsEncoding, contentType, encodingOf, serveWeb, stopWeb } from './web.ts';

function fetch(port: number, path: string, headers: Record<string,string> = {}): Promise<{status:number, headers:any, body:Buffer}> {
  return new Promise((resolve, reject) => {
    get({ host:'127.0.0.1', port, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c as Buffer));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

test('encoding helpers and Unity types', () => {
  assert.deepEqual(encodingOf('x.wasm.br'), { encoding:'br', inner:'x.wasm' });
  assert.deepEqual(encodingOf('x.data.GZ'), { encoding:'gzip', inner:'x.data' });
  assert.equal(acceptsEncoding('gzip, br;q=0.8', 'br'), true);
  assert.equal(acceptsEncoding('gzip', 'br'), false);
  assert.equal(contentType('game.data'), 'application/octet-stream');
  assert.equal(contentType('game.unityweb'), 'application/octet-stream');
});

test('br/gzip headers, decompress fallback, isolate on/off', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'webserver-'));
  const wasm = Buffer.from('hello wasm '.repeat(20));
  writeFileSync(join(dir,'index.html'), '<h1>hi</h1>');
  writeFileSync(join(dir,'index.wasm.br'), brotliCompressSync(wasm));
  writeFileSync(join(dir,'index.data.gz'), gzipSync(Buffer.from('data-payload')));
  try {
    let { port } = await serveWeb(dir, 0, true);
    let r = await fetch(port, '/index.wasm.br', { 'accept-encoding':'br' });
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-encoding'], 'br');
    assert.equal(r.headers['vary'], 'Accept-Encoding');
    assert.equal(r.headers['content-type'], 'application/wasm');
    assert.equal(r.headers['cross-origin-opener-policy'], 'same-origin');
    assert.deepEqual(r.body, brotliCompressSync(wasm));

    r = await fetch(port, '/index.data.gz', { 'accept-encoding':'gzip' });
    assert.equal(r.headers['content-encoding'], 'gzip');
    assert.equal(r.headers['content-type'], 'application/octet-stream');
    assert.equal(gunzipSync(r.body).toString(), 'data-payload');

    // Fallback: client does not accept br -> decompressed body, no Content-Encoding, still Vary
    r = await fetch(port, '/index.wasm.br', { 'accept-encoding':'identity' });
    assert.equal(r.headers['content-encoding'], undefined);
    assert.equal(r.headers['vary'], 'Accept-Encoding');
    assert.deepEqual(r.body, wasm);

    // isolate off -> restart (same dir, changed flag) and no COOP/COEP
    ({ port } = await serveWeb(dir, 0, false));
    r = await fetch(port, '/index.html');
    assert.equal(r.status, 200);
    assert.equal(r.headers['cross-origin-opener-policy'], undefined);
    assert.equal(r.headers['cross-origin-embedder-policy'], undefined);

    // back on
    ({ port } = await serveWeb(dir, 0, true));
    r = await fetch(port, '/index.html');
    assert.equal(r.headers['cross-origin-embedder-policy'], 'require-corp');

    // frame.html fallback preserved
    r = await fetch(port, '/frame.html');
    assert.equal(r.status, 200);
    assert.match(r.body.toString(), /<iframe/);
  } finally { await stopWeb(); }
});
