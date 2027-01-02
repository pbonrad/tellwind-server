import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { DEFAULT_UNITS } from '../src/auth/units.ts'
import type { Pool } from '../src/db.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'

let pool: Pool
let url: string
let close: () => Promise<void>
let cookie: string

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

beforeEach(async () => {
  await resetData(pool)
  cookie = await login(url, pool)
})

const IMPERIAL = { speed: 'kn', wind: 'ms', distance: 'mi', depth: 'ft', temperature: 'f', pressure: 'inhg' }
const session = async (c = cookie) => (await call(url, '/api/v1/session', { cookie: c })).body as { user: { units: unknown } }

describe('display units', () => {
  it('the default is the contract default: knots, nautical miles, metres, °C, hPa', () => {
    const spec = parse(readFileSync(new URL('../../contract/api.yaml', import.meta.url), 'utf8'))
    expect(spec.components.schemas.Units.default).toEqual(DEFAULT_UNITS)
  })

  it('a new user has the default; saved units come with the session from then on', async () => {
    expect((await session()).user.units).toEqual(DEFAULT_UNITS)
    const res = await call(url, '/api/v1/session/units', { cookie, method: 'PUT', body: IMPERIAL })
    expect(res.status).toBe(200)
    expect(res.body).toEqual(IMPERIAL)
    expect((await session()).user.units).toEqual(IMPERIAL)
  })

  it.each([
    ['an unknown unit', { ...IMPERIAL, wind: 'beaufort' }],
    ['a missing kind', { speed: 'kn' }],
    ['an extra key', { ...IMPERIAL, volume: 'l' }],
  ])('400 for %s', async (_name, body) => {
    expect((await call(url, '/api/v1/session/units', { cookie, method: 'PUT', body })).status).toBe(400)
    expect((await session()).user.units).toEqual(DEFAULT_UNITS)
  })

  it('needs a login', async () => {
    expect((await call(url, '/api/v1/session/units', { method: 'PUT', body: IMPERIAL })).status).toBe(401)
  })
})

describe('live on board', () => {
  const put = (body: unknown, c: string | undefined = cookie) => call(url, '/api/v1/session/on-board', { ...(c ? { cookie: c } : {}), method: 'PUT', body })

  it('keeps the address in this device’s cookie, and takes it away', async () => {
    const res = await put({ address: 'https://Boat.local:3443/' })
    expect([res.status, res.body]).toEqual([200, { address: 'https://boat.local:3443' }])
    expect(res.headers.get('set-cookie')).toMatch(/^tellwind_on_board=https%3A%2F%2Fboat\.local%3A3443; Path=\/; SameSite=Lax; Max-Age=\d+$/)
    const off = await put({ address: null })
    expect(off.body).toEqual({ address: null })
    expect(off.headers.get('set-cookie')).toContain('Max-Age=0')
  })

  it('400 for anything but an https address, 401 without a login', async () => {
    for (const body of [{ address: 'http://boat.local' }, { address: '' }, {}, { address: 'https://b.local', more: 1 }]) expect((await put(body)).status).toBe(400)
    expect((await call(url, '/api/v1/session/on-board', { method: 'PUT', body: { address: null } })).status).toBe(401)
  })
})
