import { existsSync, readFileSync, readdirSync, statSync, createReadStream, promises as fs } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { homedir } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'
import { createBrotliDecompress, createGunzip } from 'node:zlib'
import { parseExportPresets, presetNames } from './exportPresetParser'
import type { WebFileInfo } from './protocol'

export const WEB_FILES = ['index.html', 'index.js', 'index.wasm', 'index.pck']

let current: { server: Server; port: number; dir: string; isolate: boolean } | null = null

export function acceptsEncoding(header: string | string[] | undefined, token: 'br' | 'gzip'): boolean {
  if (!header) return false
  const value = Array.isArray(header) ? header.join(',') : header
  return value.split(',').some((part) => part.trim().split(';')[0].trim().toLowerCase() === token)
}

export function encodingOf(path: string): { encoding: 'br' | 'gzip' | ''; inner: string } {
  const lower = path.toLowerCase()
  if (lower.endsWith('.br')) return { encoding: 'br', inner: path.slice(0, -3) }
  if (lower.endsWith('.gz')) return { encoding: 'gzip', inner: path.slice(0, -3) }
  return { encoding: '', inner: path }
}

export function parseExportPresetNames(text: string): string[] {
  return presetNames(parseExportPresets(text))
}

export function readExportPresetNames(root: string): string[] | null {
  try {
    return parseExportPresetNames(readFileSync(join(root, 'export_presets.cfg'), 'utf8'))
  } catch {
    return null
  }
}

function defaultGodotDataDir(): string {
  if (process.platform === 'win32') return process.env.APPDATA ? join(process.env.APPDATA, 'Godot') : ''
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Godot')
  return join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'godot')
}

export function webTemplatesMissing(godotDataDir = defaultGodotDataDir()): boolean | null {
  if (!godotDataDir) return null
  const dir = join(godotDataDir, 'export_templates')
  if (!existsSync(dir)) return true
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const files = readdirSync(join(dir, entry.name), { withFileTypes: true })
      if (files.some((f) => f.isFile() && /^web.*\.zip$/i.test(f.name))) return false
    }
    return true
  } catch {
    return null
  }
}

export function webBuildFiles(dir: string): WebFileInfo[] {
  const out: WebFileInfo[] = []
  for (const name of WEB_FILES) {
    try {
      const st = statSync(join(dir, name))
      if (st.isFile()) out.push({ name, size: st.size, modified: st.mtimeMs })
    } catch {}
  }
  return out
}

export function contentType(path: string): string {
  switch (extname(path).toLowerCase()) {
    case '.html': return 'text/html; charset=utf-8'
    case '.js': return 'text/javascript; charset=utf-8'
    case '.mjs': return 'text/javascript; charset=utf-8'
    case '.wasm': return 'application/wasm'
    case '.pck':
    case '.data':
    case '.unityweb': return 'application/octet-stream'
    case '.txt': return 'text/plain; charset=utf-8'
    case '.json': return 'application/json'
    case '.png': return 'image/png'
    case '.svg': return 'image/svg+xml'
    case '.ico': return 'image/x-icon'
    case '.css': return 'text/css; charset=utf-8'
    case '.webp': return 'image/webp'
    case '.jpg':
    case '.jpeg': return 'image/jpeg'
    default: return 'application/octet-stream'
  }
}

export function resolveStaticPath(dir: string, urlPath: string): string | null {
  const raw = urlPath.split(/[?#]/)[0]
  let decoded: string
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    return null
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null
  if (decoded.endsWith('/')) decoded += 'index.html'
  const base = resolve(dir)
  const target = resolve(base, '.' + decoded.replace(/\\/g, '/'))
  if (!target.startsWith(base + sep)) return null
  return target
}

const FRAME_HTML = '<!doctype html><meta charset="utf-8"><title>Game</title>' +
  '<body style="margin:0;height:100vh;display:grid;place-items:center;background:#1d1b2a" oncontextmenu="return false">' +
  '<iframe src="index.html" allow="autoplay; fullscreen" style="border:0;border-radius:24px;height:96vh;aspect-ratio:9/18;max-width:100vw"></iframe>'

export function startStaticServer(
  dir: string,
  preferredPort = 8060,
  attempts = 20,
  isolate = true
): Promise<{ server: Server; port: number }> {
  const handler = async (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => {
    const errHeaders = { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...errHeaders, Allow: 'GET, HEAD' })
      res.end('Method not allowed')
      return
    }
    const path = resolveStaticPath(dir, req.url ?? '/')
    if (!path) {
      res.writeHead(403, errHeaders)
      res.end('Forbidden')
      return
    }
    let st
    try {
      st = await fs.stat(path)
    } catch {
      // The game's index.html sends desktop browsers to frame.html, which only its own web_build.sh writes.
      if (/^\/frame\.html(\?|$)/.test(req.url ?? '')) {
        res.writeHead(200, { ...errHeaders, 'Content-Type': 'text/html; charset=utf-8' })
        res.end(req.method === 'HEAD' ? undefined : FRAME_HTML)
        return
      }
      res.writeHead(404, errHeaders)
      res.end('Not found')
      return
    }
    if (!st.isFile()) {
      res.writeHead(404, errHeaders)
      res.end('Not found')
      return
    }
    const info = encodingOf(path)
    const headers: Record<string, string> = {
      'Content-Type': contentType(info.inner),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    }
    if (isolate) {
      headers['Cross-Origin-Opener-Policy'] = 'same-origin'
      headers['Cross-Origin-Embedder-Policy'] = 'require-corp'
      headers['Cross-Origin-Resource-Policy'] = 'same-origin'
    }
    let serveEncoded = false
    if (info.encoding) {
      headers.Vary = 'Accept-Encoding'
      if (acceptsEncoding(req.headers['accept-encoding'], info.encoding)) {
        headers['Content-Encoding'] = info.encoding
        headers['Content-Length'] = String(st.size)
        serveEncoded = true
      }
    } else {
      headers['Content-Length'] = String(st.size)
    }
    res.writeHead(200, headers)
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    const stream = createReadStream(path)
    if (info.encoding && !serveEncoded) {
      const decompressor = info.encoding === 'br' ? createBrotliDecompress() : createGunzip()
      const onError = () => res.destroy()
      stream.on('error', onError)
      decompressor.on('error', onError)
      stream.pipe(decompressor).pipe(res)
      return
    }
    stream.on('error', () => res.destroy())
    stream.pipe(res)
  }
  const server = createServer(handler)
  return new Promise((resolvePromise, reject) => {
    let left = preferredPort === 0 ? 1 : Math.max(1, attempts)
    let port = preferredPort
    const tryListen = () => {
      const onError = (err: NodeJS.ErrnoException) => {
        server.removeListener('listening', onListening)
        if (err.code === 'EADDRINUSE' && preferredPort !== 0 && left > 1) {
          left--
          port++
          tryListen()
          return
        }
        reject(err)
      }
      const onListening = () => {
        server.removeListener('error', onError)
        const addr = server.address()
        resolvePromise({ server, port: typeof addr === 'object' && addr ? addr.port : port })
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(port, '127.0.0.1')
    }
    tryListen()
  })
}

export async function serveWeb(
  dir: string,
  preferredPort = 8060,
  isolate = true
): Promise<{ port: number; url: string }> {
  const key = resolve(dir)
  if (current && current.dir === key && current.isolate === isolate) return { port: current.port, url: webServerUrl() }
  if (current) await stopWeb()
  const { server, port } = await startStaticServer(dir, preferredPort, 20, isolate)
  current = { server, port, dir: key, isolate }
  return { port, url: webServerUrl() }
}

export async function stopWeb(): Promise<boolean> {
  if (!current) return false
  const server = current.server
  current = null
  server.closeAllConnections?.()
  await new Promise<void>((r) => server.close(() => r()))
  return true
}

export function webServerUrl(): string {
  return current ? `http://127.0.0.1:${current.port}/` : ''
}
