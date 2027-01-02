import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.ts'
import type { Pool } from '../src/db.ts'
import { APP_CSP } from '../src/web/routes.ts'
import { onBoardOrigin } from '../src/web/on-board.ts'
import { defaultTestConfig } from './helpers/server.ts'

// The web routes never touch the database.
const pool = {} as Pool

const INDEX = '<!doctype html><html><head><script type="module" src="/assets/index-abc123.js"></script></head><body><div id="root"></div></body></html>'
const SCRIPT = `console.log(${JSON.stringify('x'.repeat(5000))})`

let dir: string
let app: FastifyInstance

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tellwind-web-'))
  mkdirSync(join(dir, 'assets'))
  writeFileSync(join(dir, 'index.html'), INDEX)
  writeFileSync(join(dir, 'assets', 'index-abc123.js'), SCRIPT)
  writeFileSync(join(dir, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  app = buildApp({ config: defaultTestConfig, pool, logger: false, webDir: dir })
  await app.ready()
})
afterAll(async () => {
  await app.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('web app', () => {
  it.each(['/', '/login', '/boats/1/tracks', '/share/AbC-dEf_123'])('%s → index.html with security headers', async (url) => {
    const res = await app.inject({ url })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8')
    expect(res.body).toBe(INDEX)
    expect(res.headers['cache-control']).toBe('no-cache')
    expect(res.headers['content-security-policy']).toBe(APP_CSP)
    expect(res.headers['referrer-policy']).toBe('same-origin')
    expect(res.headers['x-frame-options']).toBe('DENY')
    expect(res.headers['x-content-type-options']).toBe('nosniff')
  })

  it('the boat’s Signal K of this device: its stream allowed on the app’s pages, never on share pages', async () => {
    const cookie = `tellwind_on_board=${encodeURIComponent('https://boat.local:3443')}`
    const plain = await app.inject({ url: '/boats/1' })
    const res = await app.inject({ url: '/boats/1', headers: { cookie } })
    const csp = String(res.headers['content-security-policy'])
    expect(csp).toContain("connect-src 'self' wss://boat.local:3443 https://")
    expect(csp.replace(' wss://boat.local:3443', '')).toBe(APP_CSP)
    expect(res.headers['set-cookie']).toMatch(/^tellwind_on_board=https%3A%2F%2Fboat\.local%3A3443; .*Max-Age=34560000/)
    // the policy is part of the page: no 304 for a page kept with another one
    expect(res.headers.etag).not.toBe(plain.headers.etag)
    expect((await app.inject({ url: '/boats/1', headers: { cookie, 'if-none-match': String(plain.headers.etag) } })).statusCode).toBe(200)
    expect((await app.inject({ url: '/boats/1', headers: { cookie, 'if-none-match': String(res.headers.etag) } })).statusCode).toBe(304)

    const share = await app.inject({ url: '/share/abc', headers: { cookie } })
    expect(share.headers['content-security-policy']).toBe(APP_CSP)
    expect(share.headers['set-cookie']).toBeUndefined()
    expect((await app.inject({ url: '/boats/1', headers: { cookie: `tellwind_on_board=${encodeURIComponent("https://x.y; script-src *")}` } })).headers['content-security-policy']).toBe(APP_CSP)
  })

  it.each([
    ['http://boat.local:3000', undefined],
    ['wss://boat.local', undefined],
    ['https://boat.local:3443/signalk', undefined],
    ['https://me:secret@boat.local', undefined],
    ['https://*.local', undefined],
    ["https://boat.local;script-src", undefined],
    ["https://boat.local 'self'", undefined],
    ['boat.local', undefined],
    ['https://Boat.local:3443', 'https://boat.local:3443'],
    ['https://192.168.1.5:3443/', 'https://192.168.1.5:3443'],
  ])('only a plain https origin goes into the policy: %s', (address, origin) => {
    expect(onBoardOrigin(address)).toBe(origin)
  })

  it('hashed assets: long cache, gzip when accepted, ETag → 304', async () => {
    const plain = await app.inject({ url: '/assets/index-abc123.js' })
    expect(plain.statusCode).toBe(200)
    expect(plain.headers['content-type']).toBe('text/javascript; charset=utf-8')
    expect(plain.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    expect(plain.headers['content-encoding']).toBeUndefined()
    expect(plain.headers['vary']).toBe('Accept-Encoding')
    expect(plain.body).toBe(SCRIPT)
    expect(plain.headers['content-security-policy']).toBeUndefined() // only on pages

    const gz = await app.inject({ url: '/assets/index-abc123.js', headers: { 'accept-encoding': 'br, gzip' } })
    expect(gz.headers['content-encoding']).toBe('gzip')
    expect(gunzipSync(gz.rawPayload).toString()).toBe(SCRIPT)
    expect(gz.rawPayload.length).toBeLessThan(SCRIPT.length / 10)

    const again = await app.inject({ url: '/assets/index-abc123.js', headers: { 'if-none-match': String(plain.headers.etag) } })
    expect(again.statusCode).toBe(304)
    expect(again.body).toBe('')
  })

  it('other files: revalidated on every use', async () => {
    const res = await app.inject({ url: '/favicon.svg' })
    expect(res.headers['content-type']).toBe('image/svg+xml')
    expect(res.headers['cache-control']).toBe('no-cache')
  })

  it('missing files with an extension are a 404, not the app (old assets after an update)', async () => {
    const res = await app.inject({ url: '/assets/index-old999.js' })
    expect(res.statusCode).toBe(404)
    expect(res.json()).toEqual({ error: 'not_found' })
  })

  it('API paths keep their JSON answers', async () => {
    expect((await app.inject({ url: '/api/v1/nope' })).json()).toEqual({ error: 'not_found' })
    expect((await app.inject({ url: '/api' })).statusCode).toBe(404)
    expect((await app.inject({ url: '/healthz' })).json()).toEqual({ status: 'ok' })
  })

  it('no path tricks: only files of the build are served', async () => {
    for (const url of ['/../package.json', '/assets/..%2F..%2Fpackage.json', '/%2e%2e/%2e%2e/etc/passwd', '/%E0%A4%A']) {
      const res = await app.inject({ url })
      expect(res.body).not.toContain('"name"')
      expect([200, 400, 404]).toContain(res.statusCode) // 400: Fastify rejects broken encodings
      if (res.statusCode === 200) expect(res.body).toBe(INDEX)
    }
  })

  it('without a build: API only, unknown paths 404', async () => {
    const apiOnly = buildApp({ config: defaultTestConfig, pool, logger: false, webDir: join(dir, 'missing') })
    expect((await apiOnly.inject({ url: '/' })).statusCode).toBe(404)
    expect((await apiOnly.inject({ url: '/healthz' })).statusCode).toBe(200)
    await apiOnly.close()
  })
})
