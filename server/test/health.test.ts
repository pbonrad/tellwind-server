import { gunzipSync } from 'node:zlib'
import { afterAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.ts'
import { createPool } from '../src/db.ts'
import { testPool } from './helpers/db.ts'

const config = { logLevel: 'silent', trustProxy: false, maxBodyBytes: 2 ** 21, rateLimitPerMinute: 0 }

describe('health endpoints', () => {
  it('GET /healthz answers without a database', async () => {
    const pool = createPool('postgres://nobody@127.0.0.1:1/none')
    const app = buildApp({ config, pool, logger: false })
    const res = await app.inject('/healthz')
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ status: 'ok' })
    await app.close()
    await pool.end()
  })

  it('GET /readyz is 503 with Retry-After when the database is down', async () => {
    const pool = createPool('postgres://nobody@127.0.0.1:1/none')
    const app = buildApp({ config, pool, logger: false })
    const res = await app.inject('/readyz')
    expect(res.statusCode).toBe(503)
    expect(res.headers['retry-after']).toBe('30')
    await app.close()
    await pool.end()
  })

  it('JSON answers above 1 KB are gzipped when the client accepts it; small ones and others are not', async () => {
    const pool = createPool('postgres://nobody@127.0.0.1:1/none')
    const app = buildApp({ config, pool, logger: false })
    const spec = '/api/docs/specs/api.json'
    const plain = await app.inject(spec)
    expect(plain.headers['content-encoding']).toBeUndefined()
    const zipped = await app.inject({ url: spec, headers: { 'accept-encoding': 'gzip, br' } })
    expect(zipped.statusCode).toBe(200)
    expect(zipped.headers['content-encoding']).toBe('gzip')
    expect(zipped.headers.vary).toContain('Accept-Encoding')
    expect(zipped.rawPayload.length).toBeLessThan(plain.rawPayload.length / 3)
    expect(JSON.parse(gunzipSync(zipped.rawPayload).toString())).toEqual(plain.json())
    const small = await app.inject({ url: '/healthz', headers: { 'accept-encoding': 'gzip' } })
    expect(small.headers['content-encoding']).toBeUndefined()
    await app.close()
    await pool.end()
  })

  describe('with database', () => {
    afterAll(async () => (await testPool()).end())

    it('GET /readyz is 200', async () => {
      const app = buildApp({ config, pool: await testPool(), logger: false })
      const res = await app.inject('/readyz')
      expect(res.statusCode).toBe(200)
      await app.close()
    })
  })
})
