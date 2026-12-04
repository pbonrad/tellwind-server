import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import type { Geocoder } from '../src/tracks/geocode.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'
import { voyage, type VoyageRecord } from './helpers/voyage.ts'

const BOAT = 'urn:mrn:signalk:uuid:dddddddd-0000-0000-0000-00000000057a'
const NM = 1852

let pool: Pool
let app: FastifyInstance
let url: string
let cookie: string
let boatId: string
let keyId: string

// west of 10.4° is Kiel (Germany), east of it Marstal (Denmark)
const geocoder: Geocoder = {
  reverse: async (_lat, lon) => ({
    place: lon < 10.4 ? { name: 'Kiel', country: 'DE' } : { name: 'Marstal', country: 'DK' },
    raw: {},
  }),
}
const quiet = { info() {}, warn() {}, error() {}, debug() {} }

async function upload(records: VoyageRecord[]) {
  await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), records })
}

const stats = (query: Record<string, string>) =>
  call(url, '/api/v1/boats/{boatId}/stats', { cookie, params: { boatId }, query: { tz: 'Europe/Berlin', ...query } })

beforeAll(async () => {
  pool = await testPool()
})
afterAll(() => pool.end())

beforeEach(async () => {
  await resetData(pool)
  boatId = (await upsertBoat(pool, BOAT, 'Blue Haven')).id
  keyId = (await createKey(pool, BOAT)).key.id
  const server = await startServer(pool)
  app = server.app
  url = server.url
  cookie = await login(url, pool)
})
afterEach(() => app.close())

/** 2025: one short sail in Kiel. 2026: a day sail Kiel → Denmark, and a night passage back over midnight. */
async function season() {
  const short = voyage('2025-08-10T08:00:00Z', [{ stay: 30 }, { sail: 60, knots: 4, bearing: 0 }, { stay: 30 }], { instruments: { seed: 1 } })
  const out = voyage('2026-06-01T07:00:00Z', [{ stay: 30 }, { sail: 150, knots: 6, bearing: 90 }, { stay: 30 }], { instruments: { seed: 2 } })
  // 20:00–03:00 UTC = 22:00–05:00 in Berlin: two calendar days
  const back = voyage('2026-07-10T19:30:00Z', [{ stay: 30 }, { sail: 420, knots: 7.5, bearing: 270 }, { stay: 30 }], {
    from: out.end,
    instruments: { seed: 3 },
  })
  await upload([...short.records, ...out.records, ...back.records])
  await new BackgroundWorker({ pool, log: quiet, geocoder }).runOnce(new Date('2026-12-01T00:00:00Z'))
}

describe('statistics', () => {
  it('a year: totals, days by local date, records, countries, places, months', async () => {
    await season()
    const res = await stats({ year: '2026' })
    expect(res.status).toBe(200)
    const s = res.body as any
    expect(s.years).toEqual([2026, 2025])
    expect(s.year).toBe(2026)
    expect(s.totals.tracks).toBe(2)
    expect(s.totals.days).toBe(3) // 1 June, and 10 + 11 July in Berlin
    expect(s.totals.distance / NM).toBeGreaterThan(60)
    expect(s.totals.underwaySeconds).toBeGreaterThan(9 * 3600)

    // the passage is the longest and the fastest
    const passage = s.records.longestDistance
    expect(passage.start.startsWith('2026-07-10')).toBe(true)
    expect(s.records.topSpeed.track.id).toBe(passage.id)
    expect(s.records.topSpeed.value).toBeGreaterThan(7 * (NM / 3600))
    expect(s.records.strongestWind.value).toBeGreaterThan(0)
    expect(s.records.strongestGust.value).toBeGreaterThanOrEqual(s.records.strongestWind.value)
    expect(passage.startPlace).toEqual({ name: 'Marstal', country: 'DK' })

    expect(s.countries).toEqual([
      { code: 'DE', tracks: 2 },
      { code: 'DK', tracks: 2 },
    ])
    expect(s.places.map((p: any) => [p.name, p.tracks])).toEqual([
      ['Kiel', 2],
      ['Marstal', 2],
    ])
    expect(s.periods.map((p: any) => [p.year, p.month, p.tracks, p.days])).toEqual([
      [2026, 6, 1, 1],
      [2026, 7, 1, 2],
    ])
    expect(s.lines.coordinates).toHaveLength(2)
  })

  it('all years: one row per year; an empty year or boat has zeros and nulls', async () => {
    await season()
    const all = (await stats({})).body as any
    expect(all.year).toBeNull()
    expect(all.totals.tracks).toBe(3)
    expect(all.periods.map((p: any) => [p.year, p.month, p.tracks])).toEqual([
      [2025, null, 1],
      [2026, null, 2],
    ])
    const empty = (await stats({ year: '2024' })).body as any
    expect(empty.totals).toEqual({ tracks: 0, distance: 0, underwaySeconds: 0, days: 0, engine: null })
    expect(empty.records).toEqual({ topSpeed: null, strongestWind: null, strongestGust: null, longestDistance: null })
    expect(empty.lines).toBeNull()
  })

  it('a deleted track no longer counts', async () => {
    await season()
    const s = (await stats({ year: '2026' })).body as any
    await call(url, '/api/v1/boats/{boatId}/tracks/{trackId}', { cookie, method: 'DELETE', params: { boatId, trackId: s.records.longestDistance.id } })
    const after = (await stats({ year: '2026' })).body as any
    expect(after.totals.tracks).toBe(1)
    expect(after.totals.days).toBe(1)
  })

  it('400 for a bad year or time zone; 404 for a stranger', async () => {
    expect((await stats({ year: '26' })).status).toBe(400)
    expect((await stats({ tz: 'Mars/Olympus' })).status).toBe(400)
    expect((await call(url, '/api/v1/boats/{boatId}/stats', { params: { boatId }, query: { tz: 'UTC' } })).status).toBe(401)
    expect((await call(url, '/api/v1/boats/{boatId}/stats', { cookie, params: { boatId: '999999' }, query: { tz: 'UTC' } })).status).toBe(404)
  })
})
