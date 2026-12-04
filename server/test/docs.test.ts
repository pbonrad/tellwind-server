import { loadConfig } from '../src/config.ts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Pool } from '../src/db.ts'
import { testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'

let pool: Pool
let url: string
let close: () => Promise<void>

beforeAll(async () => {
  pool = await testPool()
  const server = await startServer(pool)
  url = server.url
  close = () => server.app.close()
})
afterAll(async () => {
  await close()
  await pool.end()
})

describe('/api/docs', () => {
  it('redirects to the trailing-slash page', async () => {
    const res = await fetch(`${url}/api/docs`, { redirect: 'manual' })
    await res.arrayBuffer() // read every body: an unread one keeps its connection busy and blocks close()
    expect(res.status).toBe(301)
    expect(res.headers.get('location')).toBe('/api/docs/')
  })

  it('serves the page with a strict CSP and only local resources', async () => {
    const res = await fetch(`${url}/api/docs/`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toMatch(/^text\/html/)
    const csp = res.headers.get('content-security-policy')!
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain("script-src 'self'")
    expect(csp).toContain("connect-src 'self'")
    const html = await res.text()
    expect(html).not.toMatch(/https?:\/\//)
    for (const src of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
      const asset = await fetch(new URL(src[1]!, `${url}/api/docs/`))
      await asset.arrayBuffer()
      expect(asset.status, src[1]).toBe(200)
    }
  })

  it('init script lists both specs and disables the external validator', async () => {
    const js = await (await fetch(`${url}/api/docs/init.js`)).text()
    expect(js).toContain('./specs/api.json')
    expect(js).toContain('./specs/ingest.json')
    expect(js).toContain('validatorUrl: null')
  })

  it.each(['api.json', 'ingest.json'])('serves %s pointing at this server', async (file) => {
    const res = await fetch(`${url}/api/docs/specs/${file}`)
    expect(res.headers.get('content-type')).toMatch(/^application\/json/)
    const spec = (await res.json()) as { openapi: string; servers: unknown; paths: object }
    expect(spec.openapi).toBe('3.1.0')
    expect(spec.servers).toEqual([{ url: '/', description: 'This Tellwind server' }])
    expect(Object.keys(spec.paths).length).toBeGreaterThan(0)
  })

  it('serves only the listed assets', async () => {
    const get = async (path: string) => {
      const res = await fetch(`${url}${path}`)
      await res.arrayBuffer()
      return res
    }
    expect((await get('/api/docs/assets/swagger-ui-bundle.js')).headers.get('content-type')).toMatch(/javascript/)
    expect((await get('/api/docs/assets/package.json')).status).toBe(404)
    expect((await get('/api/docs/assets/..%2F..%2Fpackage.json')).status).toBe(404)
    expect((await get('/api/docs/specs/secrets.json')).status).toBe(404)
  })

  it('never in production (swagger-ui-dist is a dev dependency, not in the image)', async () => {
    const env = { DATABASE_URL: 'postgres://x@localhost/x' }
    expect(loadConfig(env).apiDocs).toBe(true)
    expect(loadConfig({ ...env, NODE_ENV: 'production', API_DOCS: 'true' }).apiDocs).toBe(false)
  })

  it('is off when the config says so', async () => {
    const off = await startServer(pool, { apiDocs: false })
    try {
      const res = await fetch(`${off.url}/api/docs/`)
      await res.arrayBuffer()
      expect(res.status).toBe(404)
    } finally {
      await off.app.close()
    }
  })
})
