import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { Pool } from '../src/db.ts'
import { cleanClient, createKey, upsertBoat } from '../src/keys.ts'
import { VERSION } from '../src/version.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { postIngest, startServer } from './helpers/server.ts'

const BOAT = 'urn:mrn:signalk:uuid:feedface-0000-0000-0000-000000000001'

let pool: Pool
let app: FastifyInstance
let url: string
let cookie: string
let boatId: string
let token: string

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
  token = (await createKey(pool, BOAT)).token
  if (app) await app.close()
  const server = await startServer(pool)
  app = server.app
  url = server.url
  cookie = await login(url, pool)
})

const upload = (userAgent?: string) =>
  postIngest(
    url,
    {
      schemaVersion: 2,
      boatId: BOAT,
      sentAt: new Date().toISOString(),
      records: [{ ts: new Date().toISOString(), intervalSeconds: 300, samples: 300, values: { 'navigation.position': { latitude: 54.3, longitude: 10.1 } } }],
    },
    { token, ...(userAgent ? { userAgent } : {}) },
  )

describe('versions', () => {
  it("the app's version only for logged-in users", async () => {
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+/)
    expect(((await call(url, '/api/v1/session', { cookie })).body as { version: string }).version).toBe(VERSION)
    expect((await call(url, '/api/v1/session')).status).toBe(401)
    for (const path of ['/healthz', '/readyz']) expect(await (await fetch(`${url}${path}`)).text()).not.toContain(VERSION)
  })

  it("the plugin's version from its uploads, shown with the API key", async () => {
    const key = async () => ((await call(url, '/api/v1/boats/{boatId}/api-key', { cookie, params: { boatId } })).body as any).apiKey
    expect((await key()).client).toBeNull()
    expect((await upload('signalk-tellwind/0.2.3')).status).toBe(200)
    expect((await key()).client).toBe('signalk-tellwind/0.2.3')
    await upload('signalk-tellwind/0.2.4')
    expect((await key()).client).toBe('signalk-tellwind/0.2.4')
  })

  it('stored clean: printable, trimmed, at most 200 characters', () => {
    expect(cleanClient('  OwnTracks/2.5\u0007\n ')).toBe('OwnTracks/2.5')
    expect(cleanClient('x'.repeat(300))).toHaveLength(200)
    expect(cleanClient('')).toBeUndefined()
    expect(cleanClient(undefined)).toBeUndefined()
  })
})
