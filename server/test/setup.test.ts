import { DEFAULT_UNITS } from '../src/auth/units.ts'
import { VERSION } from '../src/version.ts'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { generateSetupCode, setupCodeMatches } from '../src/auth/setup.ts'
import { ConfigError, loadConfig } from '../src/config.ts'
import type { Pool } from '../src/db.ts'
import { upsertBoat } from '../src/keys.ts'
import { call } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'

const CODE = 'blue-haven-2026'

describe('setup code', () => {
  it('generated: 12 easy-to-read characters, typed in any case, with or without dashes', () => {
    const code = generateSetupCode()
    expect(code).toMatch(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/)
    const setup = { code, from: 'log' as const }
    expect(setupCodeMatches(setup, code)).toBe(true)
    expect(setupCodeMatches(setup, ` ${code.toLowerCase().replaceAll('-', '')} `)).toBe(true)
    expect(setupCodeMatches(setup, 'AAAA-BBBB-CCCC')).toBe(false)
  })

  it('chosen in .env: exactly as written (spaces around it aside)', () => {
    const setup = { code: CODE, from: 'env' as const }
    expect(setupCodeMatches(setup, ` ${CODE} `)).toBe(true)
    expect(setupCodeMatches(setup, CODE.toUpperCase())).toBe(false)
    expect(setupCodeMatches(setup, 'bluehaven2026')).toBe(false)
  })

  it('SETUP_CODE needs at least 8 characters; empty means "generate one"', () => {
    const env = { DATABASE_URL: 'postgres://x' }
    expect(loadConfig({ ...env, SETUP_CODE: CODE }).setupCode).toBe(CODE)
    expect(loadConfig({ ...env, SETUP_CODE: '' }).setupCode).toBeUndefined()
    expect(() => loadConfig({ ...env, SETUP_CODE: 'short' })).toThrow(ConfigError)
  })
})

describe('first-run setup API', () => {
  let pool: Pool
  let url: string
  let close: () => Promise<void>

  beforeAll(async () => {
    pool = await testPool()
    const server = await startServer(pool, {}, false, undefined, { setup: { code: CODE, from: 'env' }, loginAttemptsPer5Min: 3 })
    url = server.url
    close = () => server.app.close()
  })
  afterAll(async () => {
    await close()
    await pool.end()
  })
  beforeEach(() => resetData(pool))

  const setup = (body: Record<string, unknown>) => call(url, '/api/v1/setup', { method: 'POST', body })

  it('creates the first account with the code, logs it in, takes over ownerless boats; then it is closed', async () => {
    expect((await call(url, '/api/v1/setup')).body).toEqual({ needed: true, codeFrom: 'env' })
    const orphan = await upsertBoat(pool, 'urn:mrn:signalk:uuid:0000aaaa-0000-0000-0000-000000000001', 'Old Boat')

    const res = await setup({ code: CODE, username: 'skipper', password: 'a-long-password' })
    expect(res.status).toBe(201)
    expect(res.body).toEqual({ user: { username: 'skipper', units: DEFAULT_UNITS }, version: VERSION, suggestRoutes: false })
    const cookie = res.headers.get('set-cookie')!.split(';')[0]!
    expect((await call(url, '/api/v1/session', { cookie })).body).toEqual({ user: { username: 'skipper', units: DEFAULT_UNITS }, version: VERSION, suggestRoutes: false })
    const boats = (await call(url, '/api/v1/boats', { cookie })).body as { boats: Array<{ id: string }> }
    expect(boats.boats.map((b) => b.id)).toEqual([orphan.id])

    expect((await call(url, '/api/v1/setup')).body).toEqual({ needed: false, codeFrom: 'env' })
    const again = await setup({ code: CODE, username: 'intruder', password: 'another-password' })
    expect(again.status).toBe(409)
    expect((await pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n).toBe(1)
  })

  it('400 for a short password or an odd username, nothing created', async () => {
    const short = await setup({ code: CODE, username: 'skipper', password: 'short' })
    expect(short.status).toBe(400)
    expect((short.body as { message: string }).message).toMatch(/at least 10 characters/)
    expect((await setup({ code: CODE, username: 'two words', password: 'a-long-password' })).status).toBe(400)
    expect((await setup({ code: CODE })).status).toBe(400)
    expect((await call(url, '/api/v1/setup')).body).toMatchObject({ needed: true })
  })

  it('two setups at the same time: only one account', async () => {
    const results = await Promise.all(
      ['first', 'second', 'third'].map((u) => setup({ code: CODE, username: u, password: 'a-long-password' })),
    )
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409])
    expect((await pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n).toBe(1)
  })
  // last: the limiter stays used up for this server
  it('a wrong code is refused (403) and counted: after the limit 429, even with the right code', async () => {
    // sent at once: each guess is counted before the next one is checked, so only the limit gets through
    const guesses = await Promise.all(Array.from({ length: 6 }, () => setup({ code: 'guess-guess', username: 'x', password: 'a-long-password' })))
    expect(guesses.map((r) => r.status).sort()).toEqual([403, 403, 403, 429, 429, 429])
    const blocked = await setup({ code: CODE, username: 'skipper', password: 'a-long-password' })
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('retry-after')).toMatch(/^\d+$/)
    expect((await call(url, '/api/v1/setup')).body).toMatchObject({ needed: true })
  })
})
