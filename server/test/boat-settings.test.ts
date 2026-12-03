import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { setPassword } from '../src/auth/users.ts'
import type { Pool } from '../src/db.ts'
import { authenticate, createKey, upsertBoat } from '../src/keys.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { postIngest, startServer } from './helpers/server.ts'
import { rec } from './helpers/voyage.ts'

const SIGNALK_ID = 'urn:mrn:signalk:uuid:dddddddd-0000-0000-0000-000000000001'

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

type BoatBody = { id: string; name: string | null; signalkId: string | null; status: { state: string; lastSeenAt: string | null } }

const create = (name: unknown, c = cookie) => call(url, '/api/v1/boats', { cookie: c, method: 'POST', body: { name } })
const boats = async (c = cookie) => ((await call(url, '/api/v1/boats', { cookie: c })).body as { boats: BoatBody[] }).boats

/** Logs in a second user. */
async function otherUser(): Promise<string> {
  await setPassword(pool, 'crew', 'another long password')
  const res = await call(url, '/api/v1/session', { method: 'POST', body: { username: 'crew', password: 'another long password' } })
  return res.headers.get('set-cookie')!.split(';')[0]!
}

describe('setting up a boat', () => {
  it('a new user has no boat; creating one gives a boat without Signal K id, offline', async () => {
    expect(await boats()).toEqual([])
    const res = await create('  Blue Haven ')
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({ name: 'Blue Haven', signalkId: null, status: { state: 'offline', lastSeenAt: null } })
    expect((await boats()).map((b) => b.name)).toEqual(['Blue Haven'])
  })

  it('one boat per user for now: a second one is a conflict', async () => {
    expect((await create('Blue Haven')).status).toBe(201)
    const again = await create('Second')
    expect(again.status).toBe(409)
    expect(await boats()).toHaveLength(1)
  })

  it.each([
    ['blank name', '   '],
    ['empty name', ''],
    ['no string', 42],
    ['too long', 'x'.repeat(101)],
  ])('400 for %s', async (_name, name) => {
    expect((await create(name)).status).toBe(400)
    expect(await boats()).toEqual([])
  })

  it('renames the boat at any time', async () => {
    const { id } = (await create('Blue Haven')).body as BoatBody
    const res = await call(url, '/api/v1/boats/{boatId}', { cookie, method: 'PATCH', params: { boatId: id }, body: { name: 'Blue Heaven' } })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ id, name: 'Blue Heaven' })
    expect((await boats())[0]!.name).toBe('Blue Heaven')
    const blank = await call(url, '/api/v1/boats/{boatId}', { cookie, method: 'PATCH', params: { boatId: id }, body: { name: ' ' } })
    expect(blank.status).toBe(400)
  })

  it('403 cross-origin, 401 without login', async () => {
    const foreign = await call(url, '/api/v1/boats', { cookie, method: 'POST', body: { name: 'X' }, headers: { origin: 'https://evil.example' } })
    expect(foreign.status).toBe(403)
    expect((await call(url, '/api/v1/boats', { method: 'POST', body: { name: 'X' } })).status).toBe(401)
    expect(await boats()).toEqual([])
  })
})

describe('API key', () => {
  it('generates a key shown once; a new one replaces it; the first upload links the boat', async () => {
    const { id } = (await create('Blue Haven')).body as BoatBody
    const params = { boatId: id }
    expect((await call(url, '/api/v1/boats/{boatId}/api-key', { cookie, params })).body).toEqual({ apiKey: null, activeKeys: 0 })

    const first = await call(url, '/api/v1/boats/{boatId}/api-key', { cookie, method: 'POST', params })
    expect(first.status).toBe(201)
    const { token, apiKey } = first.body as { token: string; apiKey: { prefix: string } }
    expect(token.startsWith(apiKey.prefix)).toBe(true)
    const shown = await call(url, '/api/v1/boats/{boatId}/api-key', { cookie, params })
    expect(shown.body).toMatchObject({ apiKey: { prefix: apiKey.prefix, lastUsedAt: null }, activeKeys: 1 })
    expect(JSON.stringify(shown.body)).not.toContain(token)

    const second = await call(url, '/api/v1/boats/{boatId}/api-key', { cookie, method: 'POST', params })
    const newToken = (second.body as { token: string }).token
    expect(await authenticate(pool, token)).toBeUndefined() // the old key stops working
    expect((await call(url, '/api/v1/boats/{boatId}/api-key', { cookie, params })).body).toMatchObject({ activeKeys: 1 })

    const batch = { schemaVersion: 2, boatId: SIGNALK_ID, sentAt: new Date().toISOString(), records: [rec(new Date().toISOString(), {})] }
    expect((await postIngest(url, batch, { token })).status).toBe(401)
    expect((await postIngest(url, batch, { token: newToken })).status).toBe(200)
    const [boat] = await boats()
    expect(boat).toMatchObject({ signalkId: SIGNALK_ID, status: { state: 'moored' } })
    expect(boat!.status.lastSeenAt).not.toBeNull()
    expect(((await call(url, '/api/v1/boats/{boatId}/api-key', { cookie, params })).body as any).apiKey.lastUsedAt).not.toBeNull()
  })

  it('replaces keys the CLI created as well', async () => {
    const boat = await upsertBoat(pool, SIGNALK_ID, 'Blue Haven')
    await pool.query("UPDATE boats SET user_id = (SELECT id FROM users WHERE username = 'skipper')")
    const a = await createKey(pool, SIGNALK_ID, 'pi')
    await createKey(pool, SIGNALK_ID, 'spare')
    expect((await call(url, '/api/v1/boats/{boatId}/api-key', { cookie, params: { boatId: boat.id } })).body).toMatchObject({ activeKeys: 2 })
    await call(url, '/api/v1/boats/{boatId}/api-key', { cookie, method: 'POST', params: { boatId: boat.id } })
    expect(await authenticate(pool, a.token)).toBeUndefined()
    expect((await call(url, '/api/v1/boats/{boatId}/api-key', { cookie, params: { boatId: boat.id } })).body).toMatchObject({ activeKeys: 1 })
  })
})

describe('ownership', () => {
  it("users see only their own boats; another user's boat is not found", async () => {
    const { id } = (await create('Blue Haven')).body as BoatBody
    const crew = await otherUser()
    expect(await boats(crew)).toEqual([])
    const params = { boatId: id }
    expect((await call(url, '/api/v1/boats/{boatId}', { cookie: crew, params })).status).toBe(404)
    expect((await call(url, '/api/v1/boats/{boatId}/dashboard', { cookie: crew, params })).status).toBe(404)
    expect((await call(url, '/api/v1/boats/{boatId}/imports', { cookie: crew, params })).status).toBe(404)
    expect((await call(url, '/api/v1/boats/{boatId}/api-key', { cookie: crew, params })).status).toBe(404)
    expect((await call(url, '/api/v1/boats/{boatId}/api-key', { cookie: crew, method: 'POST', params })).status).toBe(404)
    const rename = await call(url, '/api/v1/boats/{boatId}', { cookie: crew, method: 'PATCH', params, body: { name: 'Mine now' } })
    expect(rename.status).toBe(404)
    expect((await boats())[0]!.name).toBe('Blue Haven')

    // the other user sets up their own boat
    expect((await create('Crew Boat', crew)).status).toBe(201)
    expect((await boats(crew)).map((b) => b.name)).toEqual(['Crew Boat'])
    expect((await boats()).map((b) => b.name)).toEqual(['Blue Haven'])
  })

  it('boats without an owner are shown to nobody', async () => {
    await pool.query('INSERT INTO boats (signalk_id, name) VALUES ($1, $2)', [SIGNALK_ID, 'Orphan'])
    expect(await boats()).toEqual([])
  })
})
