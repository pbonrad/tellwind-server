import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'

const BOAT = 'urn:mrn:signalk:uuid:9a1a0000-0000-0000-0000-0000000000a1'
const lin = (v: number) => ({ avg: v, min: v, max: v, n: 300 })

let pool: Pool
let app: FastifyInstance
let url: string
let cookie: string
let boatId: string
let keyId: string

beforeAll(async () => {
  pool = await testPool()
})
afterAll(async () => {
  await app?.close()
  await pool.end()
})
beforeEach(async () => {
  await resetData(pool)
  boatId = (await upsertBoat(pool, BOAT)).id
  keyId = (await createKey(pool, BOAT)).key.id
  if (app) await app.close()
  const server = await startServer(pool)
  app = server.app
  url = server.url
  cookie = await login(url, pool)
})

const received = async (id = boatId) => call(url, '/api/v1/boats/{boatId}/received', { cookie, params: { boatId: id } })

describe('what the boat sends', () => {
  it('nothing before the first upload', async () => {
    const res = await received()
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ records: 0, from: null, to: null, values: [] })
  })

  it('every path with a value: in how many records, when last, the newest value; null-only paths left out', async () => {
    const start = Date.parse('2026-06-01T08:00:00Z')
    const records = Array.from({ length: 4 }, (_, i) => ({
      ts: new Date(start + i * 300_000).toISOString(),
      intervalSeconds: 300,
      samples: 300,
      values: {
        'navigation.position': { latitude: 54.3, longitude: 10.15 },
        'navigation.speedOverGround': lin(2 + i),
        'navigation.speedThroughWater': i < 2 ? lin(1.5) : null, // the log stopped
        'environment.wind.speedTrue': null, // known path, never sent
      },
    }))
    await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), records })
    const r = (await received()).body as any
    expect(r.records).toBe(4)
    expect(r.from).toBe('2026-06-01T08:00:00.000Z')
    expect(r.to).toBe('2026-06-01T08:15:00.000Z')
    const byPath = Object.fromEntries(r.values.map((v: any) => [v.path, v]))
    expect(Object.keys(byPath).sort()).toEqual(['navigation.position', 'navigation.speedOverGround', 'navigation.speedThroughWater'])
    expect(byPath['navigation.speedOverGround']).toEqual({ path: 'navigation.speedOverGround', records: 4, lastSeen: '2026-06-01T08:15:00.000Z', latest: lin(5) })
    expect(byPath['navigation.speedThroughWater']).toMatchObject({ records: 2, lastSeen: '2026-06-01T08:05:00.000Z' })
  })

  it('other boats: 404', async () => {
    expect((await received('999999')).status).toBe(404)
  })
})
