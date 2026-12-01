import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { apiSpec, ingestSpec, type Spec } from '../contract.ts'

/**
 * Interactive API reference at /api/docs (Swagger UI), generated from the same OpenAPI files the
 * tests check. All assets are served from this server (swagger-ui-dist); the page loads nothing
 * from elsewhere, enforced by its Content-Security-Policy.
 */

const require = createRequire(import.meta.url)
const DIST = (require('swagger-ui-dist') as { getAbsoluteFSPath(): string }).getAbsoluteFSPath()

/** The only files served from swagger-ui-dist. */
const ASSETS: Record<string, string> = {
  'swagger-ui.css': 'text/css; charset=utf-8',
  'swagger-ui-bundle.js': 'text/javascript; charset=utf-8',
  'swagger-ui-standalone-preset.js': 'text/javascript; charset=utf-8',
  'favicon-32x32.png': 'image/png',
  'favicon-16x16.png': 'image/png',
}

const SPECS: Record<string, { spec: Spec; name: string }> = {
  'api.json': { spec: apiSpec, name: 'Read API (web app)' },
  'ingest.json': { spec: ingestSpec, name: 'Ingest API (boat plugin)' },
}

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'", // Swagger UI sets inline styles
  "img-src 'self' data:",
  "connect-src 'self'", // specs and "Try it out" calls go to this server only
  "font-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')

const INDEX_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Tellwind API</title>
  <link rel="stylesheet" href="assets/swagger-ui.css">
  <link rel="icon" type="image/png" href="assets/favicon-32x32.png" sizes="32x32">
  <link rel="icon" type="image/png" href="assets/favicon-16x16.png" sizes="16x16">
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="assets/swagger-ui-bundle.js"></script>
  <script src="assets/swagger-ui-standalone-preset.js"></script>
  <script src="init.js"></script>
</body>
</html>
`

const INIT_JS = `window.ui = SwaggerUIBundle({
  urls: ${JSON.stringify(Object.entries(SPECS).map(([file, s]) => ({ url: `./specs/${file}`, name: s.name })))},
  dom_id: '#swagger-ui',
  deepLinking: true,
  presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset],
  layout: 'StandaloneLayout',
  validatorUrl: null, // no external validator badge
  withCredentials: true, // "Try it out" uses the session cookie from POST /api/v1/session
  displayRequestDuration: true,
  docExpansion: 'list',
})
`

/** The spec as JSON, with `servers` pointing at this server so "Try it out" calls it. */
function specJson(spec: Spec): string {
  return JSON.stringify({ ...spec.doc, servers: [{ url: '/', description: 'This Tellwind server' }] })
}

export async function docsRoutes(app: FastifyInstance): Promise<void> {
  const specs = Object.fromEntries(Object.entries(SPECS).map(([file, s]) => [file, specJson(s.spec)]))
  const assets = new Map<string, Buffer>()

  app.get('/api/docs', async (_req, reply) => reply.redirect('/api/docs/', 301))

  app.get('/api/docs/', async (_req, reply) =>
    reply
      .type('text/html; charset=utf-8')
      .header('Content-Security-Policy', CSP)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', 'no-referrer')
      .send(INDEX_HTML),
  )

  app.get('/api/docs/init.js', async (_req, reply) => reply.type('text/javascript; charset=utf-8').send(INIT_JS))

  app.get('/api/docs/specs/:file', async (req, reply) => {
    const body = specs[(req.params as { file: string }).file]
    if (!body) return reply.code(404).send({ error: 'not_found' })
    return reply.type('application/json; charset=utf-8').send(body)
  })

  app.get('/api/docs/assets/:file', async (req, reply) => {
    const file = (req.params as { file: string }).file
    const type = ASSETS[file]
    if (!type) return reply.code(404).send({ error: 'not_found' })
    let content = assets.get(file)
    if (!content) {
      content = await readFile(join(DIST, file))
      assets.set(file, content)
    }
    return reply
      .type(type)
      .header('Cache-Control', 'public, max-age=86400')
      .header('X-Content-Type-Options', 'nosniff')
      .send(content)
  })
}
