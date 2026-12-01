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
