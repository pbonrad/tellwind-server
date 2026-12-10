import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { KIEL } from '../src/sim/voyage.ts'
import { call, login, USER } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { postIngest, startServer } from './helpers/server.ts'
import { rec } from './helpers/voyage.ts'

const BOAT = 'urn:mrn:signalk:uuid:dddddddd-0000-0000-0000-0000000000e0'
const NM = 1852
const M = 1 / 111_195
const at = (north: number): [number, number] => [KIEL.lon, KIEL.lat + north * NM * M]

describe('sending routes from other apps (route upload)', () => {
  let pool: Pool
  let app: FastifyInstance
  let url: string
  let cookie: string
  let boatId: string
  let plugin: string

  beforeAll(async () => {
    pool = await testPool()
    const server = await startServer(pool)
    app = server.app
    url = server.url
  })
  afterAll(async () => {
    await app.close()
    await pool.end()
  })
  beforeEach(async () => {
    await resetData(pool)
    boatId = (await upsertBoat(pool, BOAT)).id
    const created = await createKey(pool, BOAT)
    plugin = created.token
    cookie = await login(url, pool)
    const ts = new Date(Date.now() - 5 * 60_000)
    ts.setUTCSeconds(0, 0)
    const fix = rec(ts.toISOString(), { 'navigation.position': { latitude: KIEL.lat, longitude: KIEL.lon }, 'navigation.speedOverGround': 0 })
    await storeBatch(pool, { boatId, apiKeyId: created.key.id, sentAt: new Date().toISOString(), records: [fix] })
  })

  const key = (method = 'GET') => call(url, '/api/v1/boats/{boatId}/routes-key', { cookie, method, params: { boatId } })
  const newKey = async () => ((await key('POST')).body as { token: string }).token
  const gpx = (...routes: Array<Array<[number, number]>>) =>
    `<?xml version="1.0"?><gpx version="1.1" creator="Navionics Boating App">${routes
      .map((r, i) => `<rte><name>r${i}</name>${r.map(([lon, lat]) => `<rtept lat="${lat}" lon="${lon}"/>`).join('')}</rte>`)
      .join('')}</gpx>`
  const upload = (token: string | undefined, body: string, destination = false) =>
    call(url, '/api/v1/route-upload', {
      method: 'POST',
      body,
      ...(destination ? { query: { destination: 'true' } } : {}),
      headers: { 'content-type': 'application/x-www-form-urlencoded', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    })

  it('one key per user and boat, shown once; a new one ends the old one, removing ends it', async () => {
    expect((await key()).body).toEqual({ key: null })
    const first = await newKey()
    expect(first).toMatch(/^tw_/)
    expect((await key()).body).toMatchObject({ key: { prefix: first.slice(0, 9), lastUsedAt: null } })
    expect((await upload(first, gpx([at(0), at(5)]))).status).toBe(201)
    expect(((await key()).body as any).key.lastUsedAt).not.toBeNull()
    const second = await newKey()
    expect(await upload(first, gpx([at(0), at(6)]))).toMatchObject({ status: 401, body: 'The key does not work: create a new one in Tellwind’s Settings.\n' })
    expect((await upload(second, gpx([at(0), at(6)]))).status).toBe(201)
    expect((await key('DELETE')).status).toBe(204)
    expect((await upload(second, gpx([at(0), at(7)]))).status).toBe(401)
  })

  it('answers in one sentence of plain text: added, already there, set as destination or why not', async () => {
    const token = await newKey()
    const near = gpx([at(0), at(5)])
    const first = await upload(token, near, true)
    expect(first.status).toBe(201)
    expect(first.headers.get('content-type')).toMatch(/^text\/plain/)
    expect(first.body).toBe('The route added and set as destination.\n')
    expect((await call(url, '/api/v1/boats/{boatId}/dashboard', { cookie, params: { boatId } })).body).toMatchObject({ destination: { routeId: expect.any(String) } })
    expect(await upload(token, near)).toMatchObject({ status: 200, body: 'The route already there.\n' })
    expect((await upload(token, gpx([at(20), at(30)]), true)).body).toBe('The route added, but not set as destination: it does not pass near the boat.\n')
    expect((await upload(token, gpx([at(0), at(8)], [at(0), at(9)]), true)).body).toBe(
      '2 routes: 2 added, but not set as destination: the file has several routes.\n',
    )
  })

  it('errors in plain text too; keys stay apart: the plugin key is no routes key and the other way round', async () => {
    const token = await newKey()
    expect(await upload(undefined, gpx([at(0), at(5)]))).toMatchObject({ status: 401, body: expect.stringMatching(/^No key: .*\.\n$/) })
    expect((await upload(plugin, gpx([at(0), at(5)]))).status).toBe(401)
    expect(await upload(token, '')).toMatchObject({ status: 400, body: 'No file arrived: send the route file as the request’s body.\n' })
    expect(await upload(token, '<gpx creator="x"></gpx>')).toMatchObject({ status: 422, body: 'No route found in the file.\n' })
    const ingest = await postIngest(url, { schemaVersion: 2, boatId: BOAT, sentAt: new Date().toISOString(), records: [] }, { token })
    expect(ingest.status).toBe(401)
  })

  it('works only while its user is owner or crew and not deactivated', async () => {
    const token = await newKey()
    await pool.query('UPDATE users SET disabled_at = now() WHERE username = $1', [USER])
    expect((await upload(token, gpx([at(0), at(5)]))).status).toBe(401)
    await pool.query('UPDATE users SET disabled_at = NULL WHERE username = $1', [USER])
    await pool.query('UPDATE boats SET user_id = NULL WHERE id = $1', [boatId])
    expect((await upload(token, gpx([at(0), at(5)]))).status).toBe(401)
  })
})
