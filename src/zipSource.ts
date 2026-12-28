import { closeSync, existsSync, mkdirSync, openSync, readSync, renameSync, rmSync, statSync } from 'node:fs';
import { createWriteStream } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { PassThrough, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw } from 'node:zlib';
import { randomUUID } from 'node:crypto';

/** Random-access byte source for a zip archive (local file or HTTPS URL). */
export interface ZipByteSource {
  readonly size: number;
  read(offset: number, length: number, opts?: { signal?: AbortSignal }): Promise<Buffer>;
}
export interface ZipSource extends ZipByteSource {}

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  crc32: number;
  localHeaderOffset: number;
  isDirectory: boolean;
}
export interface ZipProgress {
  entry?: string;
  entryDone: number;
  entryTotal: number;
  totalDone: number;
  totalSize: number;
}
export interface ExtractOptions {
  signal?: AbortSignal;
  onProgress?: (p: ZipProgress) => void;
  /** Map an archive entry name to a destination-relative path, or null to skip it. */
  mapName?: (name: string) => string | null;
}
export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; signal?: AbortSignal; redirect?: string }) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
  body?: unknown;
}>;

function abortErr(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
}
function check(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

// CRC-32 (IEEE) table.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32Update(state: number, buf: Buffer): number {
  let c = state >>> 0;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return c >>> 0;
}
export function crc32(buf: Buffer): number {
  return (crc32Update(0xffffffff, buf) ^ 0xffffffff) >>> 0;
}

/** Local-file source. Reads are positioned reads via a fresh stream per range. */
export class LocalZipSource implements ZipByteSource {
  readonly size: number;
  readonly path: string;
  constructor(path: string) {
    this.path = path;
    check(existsSync(path), `zip file not found: ${path}`);
    this.size = statSync(path).size;
  }
  async read(offset: number, length: number, opts: { signal?: AbortSignal } = {}): Promise<Buffer> {
    abortErr(opts.signal);
    check(offset >= 0 && length >= 0 && offset + length <= this.size, 'zip read out of range');
    if (length === 0) return Buffer.alloc(0);
    const buf = Buffer.alloc(length);
    const fd = openSync(this.path, 'r');
    try {
      let done = 0;
      while (done < length) {
        abortErr(opts.signal);
        const bytesRead = readSync(fd, buf as never, done, length - done, offset + done) as unknown as number;
        check(bytesRead > 0, 'short read on local zip file');
        done += bytesRead;
      }
    } finally {
      closeSync(fd);
    }
    return buf;
  }
}
export function createLocalZipSource(path: string): LocalZipSource {
  return new LocalZipSource(path);
}

/** HTTPS source using Range requests. Total size comes from HEAD (required). */
export class RemoteZipSource implements ZipByteSource {
  size = -1;
  private ready: Promise<number> | null = null;
  readonly url: string;
  private readonly fetchFn: FetchLike;
  constructor(url: string, fetchFn: FetchLike = globalThis.fetch as FetchLike) {
    this.url = url;
    this.fetchFn = fetchFn;
    check(/^https?:\/\//i.test(url), 'remote zip source requires an http(s) URL');
  }
  private init(signal?: AbortSignal): Promise<number> {
    if (this.size >= 0) return Promise.resolve(this.size);
    this.ready ??= (async () => {
      const res = await this.fetchFn(this.url, { method: 'HEAD', signal, redirect: 'follow' });
      check(res.status >= 200 && res.status < 300, `HEAD ${this.url} failed: HTTP ${res.status}`);
      const len = res.headers.get('content-length');
      check(len && /^\d+$/.test(len.trim()), `HEAD ${this.url} returned no Content-Length; cannot size remote zip`);
      this.size = Number(len.trim());
      return this.size;
    })();
    return this.ready;
  }
  async resolveSize(signal?: AbortSignal): Promise<number> {
    return this.init(signal);
  }
  async read(offset: number, length: number, opts: { signal?: AbortSignal } = {}): Promise<Buffer> {
    abortErr(opts.signal);
    await this.init(opts.signal);
    check(offset >= 0 && length >= 0 && offset + length <= this.size, 'zip read out of range');
    if (length === 0) return Buffer.alloc(0);
    const end = offset + length - 1;
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      abortErr(opts.signal);
      try {
        const res = await this.fetchFn(this.url, {
          method: 'GET',
          headers: { Range: `bytes=${offset}-${end}` },
          signal: opts.signal,
          redirect: 'follow',
        });
        if (res.status >= 500 && attempt < 2) { lastErr = new Error(`HTTP ${res.status}`); continue; }
        check(res.status === 206, `Range request failed for ${this.url}: HTTP ${res.status} (suffix ranges/whole-file fallback unsupported)`);
        const cr = res.headers.get('content-range') ?? '';
        const m = cr.match(/^bytes (\d+)-(\d+)\/(\d+|\*)$/i);
        check(m && Number(m[1]) === offset && Number(m[2]) === end, `unexpected Content-Range "${cr}" for bytes=${offset}-${end}`);
        const buf = Buffer.from(await res.arrayBuffer());
        check(buf.length === length, `short range read: got ${buf.length}, wanted ${length}`);
        return buf;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        if (opts.signal?.aborted) throw err;
        lastErr = err;
        if (attempt === 2) throw err;
        // retry on network errors (and 5xx handled above)
        if (!(err instanceof Error && /Range request failed|unexpected Content-Range|short range/.test(err.message))) continue;
        throw err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('range read failed');
  }
}
export function createRemoteZipSource(url: string, fetchFn?: FetchLike): RemoteZipSource {
  return new RemoteZipSource(url, fetchFn);
}
export function zipSourceFromPathOrUrl(p: string, fetchFn?: FetchLike): ZipByteSource {
  return /^https?:\/\//i.test(p) ? createRemoteZipSource(p, fetchFn) : createLocalZipSource(p);
}

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

export class ZipArchive {
  readonly source: ZipByteSource;
  private readonly entries_: ZipEntry[];
  private constructor(source: ZipByteSource, entries_: ZipEntry[]) {
    this.source = source;
    this.entries_ = entries_;
  }
  static async open(source: ZipByteSource, opts: { signal?: AbortSignal } = {}): Promise<ZipArchive> {
    if (source.size < 0 && 'resolveSize' in source) await (source as RemoteZipSource).resolveSize(opts.signal);
    check(source.size >= 22, 'file too small to be a zip');
    const tailLen = Math.min(source.size, 22 + 65536);
    const tailStart = source.size - tailLen;
    const tail = await source.read(tailStart, tailLen, opts);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === EOCD_SIG && tailStart + i + 22 + tail.readUInt16LE(i + 20) === source.size) {
        eocd = i;
        break;
      }
    }
    check(eocd >= 0, 'zip end-of-central-directory not found');
    const count = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    check(count !== 0xffff && cdSize !== 0xffffffff && cdOffset !== 0xffffffff, 'ZIP64 archives are not supported');
    check(cdOffset + cdSize <= source.size, 'central directory out of range');
    const cd = await source.read(cdOffset, cdSize, opts);
    const entries: ZipEntry[] = [];
    let p = 0;
    for (let n = 0; n < count; n++) {
      check(p + 46 <= cd.length && cd.readUInt32LE(p) === CENTRAL_SIG, 'bad central directory entry');
      const method = cd.readUInt16LE(p + 10);
      const crc = cd.readUInt32LE(p + 16);
      const cSize = cd.readUInt32LE(p + 20);
      const uSize = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      const localOff = cd.readUInt32LE(p + 42);
      check(cSize !== 0xffffffff && uSize !== 0xffffffff && localOff !== 0xffffffff, 'ZIP64 entries are not supported');
      const name = cd.subarray(p + 46, p + 46 + nameLen).toString('utf8');
      entries.push({ name, method, compressedSize: cSize, uncompressedSize: uSize, crc32: crc, localHeaderOffset: localOff, isDirectory: name.endsWith('/') });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return new ZipArchive(source, entries);
  }
  static async openFrom(pathOrUrl: string, opts: { signal?: AbortSignal; fetchFn?: FetchLike } = {}): Promise<ZipArchive> {
    return ZipArchive.open(zipSourceFromPathOrUrl(pathOrUrl, opts.fetchFn), opts);
  }

  list(): ZipEntry[] {
    return this.entries_.map((e) => ({ ...e }));
  }

  private async dataOffset(entry: ZipEntry, signal?: AbortSignal): Promise<number> {
    const h = await this.source.read(entry.localHeaderOffset, 30, { signal });
    check(h.readUInt32LE(0) === LOCAL_SIG, `bad local header for ${entry.name}`);
    return entry.localHeaderOffset + 30 + h.readUInt16LE(26) + h.readUInt16LE(28);
  }

  /** Extract one entry to destPath (temp file in same dir, then rename). CRC verified. */
  async extractTo(entry: ZipEntry | string, destPath: string, opts: ExtractOptions = {}): Promise<string> {
    const e = typeof entry === 'string' ? this.entries_.find((x) => x.name === entry) : entry;
    check(e, `zip entry not found: ${String(entry)}`);
    check(e.method === 0 || e.method === 8, `unsupported compression method ${e.method} for ${e.name}`);
    abortErr(opts.signal);
    mkdirSync(dirname(destPath), { recursive: true });
    if (e.isDirectory) {
      mkdirSync(destPath, { recursive: true });
      return destPath;
    }
    const ent = e;
    const tmp = join(dirname(destPath), `.zip-${randomUUID()}.tmp`);
    try {
      const start = await this.dataOffset(e, opts.signal);
      const CHUNK = 16 * 1024 * 1024;
      const source = this.source;
      const signal = opts.signal;
      async function* gen(): AsyncGenerator<Buffer> {
        for (let off = 0; off < ent.compressedSize; off += CHUNK) {
          abortErr(signal);
          yield await source.read(start + off, Math.min(CHUNK, ent.compressedSize - off), { signal });
        }
      }
      let crcState = 0xffffffff;
      let produced = 0;
      const meter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          abortErr(signal);
          crcState = crc32Update(crcState, chunk);
          produced += chunk.length;
          opts.onProgress?.({ entry: e.name, entryDone: produced, entryTotal: e.uncompressedSize, totalDone: produced, totalSize: e.uncompressedSize });
          cb(null, chunk);
        },
      });
      const decompress = e.method === 8 ? createInflateRaw() : new PassThrough();
      await pipeline(gen(), decompress, meter, createWriteStream(tmp), { signal });
      check(produced === e.uncompressedSize, `size mismatch for ${e.name}: got ${produced}, expected ${e.uncompressedSize}`);
      check(((crcState ^ 0xffffffff) >>> 0) === (e.crc32 >>> 0), `CRC mismatch for ${e.name}`);
      renameSync(tmp, destPath);
      return destPath;
    } catch (err) {
      abortErr(opts.signal);
      try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
      throw err;
    }
  }

  /** Extract matching entries under destDir. Returns written paths. Path-traversal safe. */
  async extractAll(destDir: string, opts: ExtractOptions & { filter?: (name: string) => boolean } = {}): Promise<string[]> {
    const root = resolve(destDir);
    mkdirSync(root, { recursive: true });
    const selected = this.entries_.filter((e) => !opts.filter || opts.filter(e.name));
    const total = selected.reduce((s, e) => s + e.uncompressedSize, 0);
    let doneBase = 0;
    const written: string[] = [];
    for (const e of selected) {
      abortErr(opts.signal);
      const rel = opts.mapName ? opts.mapName(e.name) : e.name;
      if (rel === null) continue;
      check(rel && !rel.startsWith('/') && !/^[a-zA-Z]:/.test(rel), `unsafe zip entry path: ${e.name}`);
      const dest = resolve(root, rel);
      check(dest === root || dest.startsWith(root + sep), `zip entry escapes destination: ${e.name}`);
      await this.extractTo(e, dest, {
        signal: opts.signal,
        onProgress: opts.onProgress
          ? (p) => opts.onProgress!({ ...p, totalDone: doneBase + p.entryDone, totalSize: total })
          : undefined,
      });
      doneBase += e.uncompressedSize;
      written.push(dest);
    }
    return written;
  }
}

export async function listZipEntries(source: ZipByteSource | string, opts: { signal?: AbortSignal; fetchFn?: FetchLike } = {}): Promise<ZipEntry[]> {
  const src = typeof source === 'string' ? zipSourceFromPathOrUrl(source, opts.fetchFn) : source;
  return (await ZipArchive.open(src, opts)).list();
}
export async function extractZip(source: ZipByteSource | string, destDir: string, opts: ExtractOptions & { filter?: (name: string) => boolean; fetchFn?: FetchLike } = {}): Promise<string[]> {
  const src = typeof source === 'string' ? zipSourceFromPathOrUrl(source, opts.fetchFn) : source;
  return (await ZipArchive.open(src, opts)).extractAll(destDir, opts);
}
