import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'

/**
 * Serves the web app (`web/dist`, built by Vite) from this server, so app and API share one
 * origin: the session cookie and the same-origin check need no extra setup.
 *
 * - Files are read into memory at start (the build is small), gzipped once, with ETags.
 * - `/assets/*` names contain a content hash: cached for a year. Everything else: `no-cache`.
 * - Paths without a file extension that are no file (`/boats/1/tracks`, `/share/<token>`) get
 *   `index.html`; the app's router shows the page. Missing files with an extension (an old
 *   `/assets/…` after an update) are a real 404, so the browser never gets HTML for a script.
 * - API paths keep their JSON 404 (`/api/…` never falls back to the app).
 */

/** Default location: `<repo>/web/dist`, both from `server/src` and from `server/dist` (Docker). */
export const DEFAULT_WEB_DIR = fileURLToPath(new URL('../../../web/dist/', import.meta.url))

/**
 * Map hosts the app loads from: OpenFreeMap (base map style, vector tiles, fonts, sprites),
 * OpenSeaMap (seamark tiles), Open Waters (sea chart style, tiles, fonts, sprite) and VersaTiles
 * (the sea chart's base map, relief and sprite). Keep in sync with `MAP_HOSTS` in web/src/map/mapStyle.ts.
 */
export const MAP_HOSTS = ['https://tiles.openfreemap.org', 'https://tiles.openseamap.org', 'https://tiles.openwaters.io', 'https://tiles.versatiles.org', 'https://server.arcgisonline.com']

/**
 * Content-Security-Policy of the app's pages: code and styles from this server only; map data
 * from the map hosts. The map's worker is a file of the build (`worker-src 'self'`); MapLibre
 * may also create workers and images from blob: URLs.
 */
export const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  `img-src 'self' data: blob: ${MAP_HOSTS.join(' ')}`,
  `connect-src 'self' ${MAP_HOSTS.join(' ')}`,
  "font-src 'self'",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
}
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.map', '.webmanifest', '.svg', '.txt'])

interface WebFile {
  body: Buffer
  gzip: Buffer | undefined
  type: string
  etag: string
  immutable: boolean
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) walk(path, out)
    else out.push(path)
  }
  return out
}

/** All files of a build, by URL path (`/assets/index-abc.js`). */
export function loadWebFiles(dir: string): Map<string, WebFile> {
  const files = new Map<string, WebFile>()
  for (const path of walk(dir)) {
    const url = '/' + relative(dir, path).split(sep).join('/')
    const ext = extname(path).toLowerCase()
    const body = readFileSync(path)
    const gzip = COMPRESSIBLE.has(ext) && body.length > 1024 ? gzipSync(body, { level: 9 }) : undefined
    files.set(url, {
      body,
      gzip: gzip && gzip.length < body.length ? gzip : undefined,
      type: TYPES[ext] ?? 'application/octet-stream',
      etag: `"${createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`,
      immutable: url.startsWith('/assets/'),
    })
  }
  return files
}

const acceptsGzip = (req: FastifyRequest) => /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))

function send(req: FastifyRequest, reply: FastifyReply, file: WebFile) {
  void reply
    .header('Content-Type', file.type)
    .header('ETag', file.etag)
    .header('Cache-Control', file.immutable ? 'public, max-age=31536000, immutable' : 'no-cache')
    .header('X-Content-Type-Options', 'nosniff')
  if (file.type.startsWith('text/html')) {
    void reply
      .header('Content-Security-Policy', APP_CSP)
      // share links carry their token in the URL: never send it to other sites
      .header('Referrer-Policy', 'same-origin')
      .header('X-Frame-Options', 'DENY')
  }
  if (file.gzip) void reply.header('Vary', 'Accept-Encoding')
  if (req.headers['if-none-match'] === file.etag) return reply.code(304).send()
  if (file.gzip && acceptsGzip(req)) return reply.header('Content-Encoding', 'gzip').send(file.gzip)
  return reply.send(file.body)
}

export async function webRoutes(app: FastifyInstance, opts: { dir: string }): Promise<void> {
  if (!existsSync(join(opts.dir, 'index.html'))) {
    app.log.info({ dir: opts.dir }, 'web app not built: serving the API only')
    return
  }
  const files = loadWebFiles(opts.dir)
  const index = files.get('/index.html')!

  app.get('/*', { logLevel: 'warn' }, async (req, reply) => {
    const path = decodeURIComponentSafe(req.url.split('?')[0]!)
    if (path === undefined || path === '/api' || path.startsWith('/api/')) return reply.callNotFound()
    const file = files.get(path)
    if (file) return send(req, reply, file)
    const last = path.slice(path.lastIndexOf('/') + 1)
    if (last.includes('.')) return reply.callNotFound()
    return send(req, reply, index)
  })
}

function decodeURIComponentSafe(s: string): string | undefined {
  try {
    return decodeURIComponent(s)
  } catch {
    return undefined
  }
}
