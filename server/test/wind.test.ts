import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { Pool } from '../src/db.ts'
import { upsertBoat } from '../src/keys.ts'
import { SimulatedWeather } from '../src/sim/fake-weather.ts'
import { BudgetExceeded } from '../src/weather/budget.ts'
import { WIND_HOURS, WIND_MAX_HOURS, WindFields, windGrid } from '../src/weather/wind.ts'
import { SERIES_HOURS } from '../src/planned/weather.ts'
import type { WindField } from '../src/weather/provider.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'

const BOAT = 'urn:mrn:signalk:uuid:dddddddd-0000-0000-0000-0000000000d1'
const NOW = Date.parse('2026-06-21T10:20:00Z')

describe('wind grid', () => {
  it('the finest spacing with at most 16 points a side, snapped to multiples of it', () => {
    expect(windGrid({ west: 10.12, south: 54.31, east: 10.33, north: 54.48 })).toEqual({ lat0: 54.3, lon0: 10.1, step: 0.05, nx: 6, ny: 5 })
    expect(windGrid({ west: 9, south: 54, east: 12, north: 56 })).toMatchObject({ step: 0.25, nx: 13, ny: 9 })
    expect(windGrid({ west: -40, south: 30, east: 20, north: 70 })).toMatchObject({ step: 2, nx: 16, ny: 16 }) // cut around the centre
    expect(windGrid({ west: 10, south: 54, east: 10, north: 55 })).toBeUndefined()
    expect(windGrid({ west: Number.NaN, south: 54, east: 11, north: 55 })).toBeUndefined()
  })
})

describe('wind fields', () => {
  /** A service that counts the points it was asked for. */
  function counting() {
    const sim = new SimulatedWeather(() => new Date(NOW))
    const asked: number[] = []
    let fail = false
    /** Points still allowed, like the call budget's share of a minute. */
    let allowance = Infinity
    return {
      asked,
      setFail: (v: boolean) => (fail = v),
      setAllowance: (n: number) => (allowance = n),
      async wind(points: Array<{ lat: number; lon: number }>, hours: number): Promise<WindField> {
        asked.push(points.length)
        if (fail) throw new Error('Open-Meteo forecast failed: HTTP 429')
        if (points.length > allowance) throw new BudgetExceeded('wind', 'minute')
        allowance -= points.length
        return sim.wind(points, hours)
      },
    }
  }

  it('hourly u/v per point for 48 hours; points are fetched once an hour and shared', async () => {
    let now = NOW
    const service = counting()
    const fields = new WindFields(service, () => now)
    const box = { west: 10.12, south: 54.31, east: 10.33, north: 54.48 }
    const f = (await fields.field(box))!
    expect(f.times).toHaveLength(WIND_HOURS)
    expect(f.times[0]).toBe('2026-06-21T10:00:00.000Z')
    expect(f.u).toHaveLength(WIND_HOURS)
    expect(f.u[0]).toHaveLength(30)
    expect(f.u[0]!.every((x) => typeof x === 'number')).toBe(true)
    expect(service.asked).toEqual([30])
    // panned a little east: only the new column is fetched
    await fields.field({ ...box, west: 10.17, east: 10.38 })
    expect(service.asked).toEqual([30, 5])
    // the next hour: fetched again
    now += 3_600_000
    await fields.field(box)
    expect(service.asked).toEqual([30, 5, 30])
  })

  it('up to 7 days when asked (a route, 0.21), from the same calls: each point is fetched for 7 days once', async () => {
    const service = counting()
    const fields = new WindFields(service, () => NOW)
    const box = { west: 10.12, south: 54.31, east: 10.33, north: 54.48 }
    expect((await fields.field(box))!.times).toHaveLength(WIND_HOURS)
    const week = (await fields.field(box, WIND_MAX_HOURS))!
    expect(week.times).toHaveLength(168)
    expect(week.u[167]!.every((x) => typeof x === 'number')).toBe(true)
    expect(service.asked).toEqual([30])
    // as far as a route's forecast
    expect(WIND_MAX_HOURS).toBe(SERIES_HOURS)
  })

  it('a large grid in chunks; what came before the budget ran out is kept', async () => {
    const service = counting()
    const fields = new WindFields(service, () => NOW)
    const box = { west: -40, south: 30, east: 20, north: 70 } // 16 × 16 = 256 points
    service.setAllowance(180) // the wind's share of a minute on the free plan
    await expect(fields.field(box)).rejects.toBeInstanceOf(BudgetExceeded)
    expect(service.asked).toEqual([50, 50, 50, 50])
    service.setAllowance(180) // the next minute: only the rest
    const f = (await fields.field(box))!
    expect(service.asked.slice(4)).toEqual([50, 50, 6])
    expect(f.u[0]!.every((x) => typeof x === 'number')).toBe(true)
  })

  it('a failure is not kept', async () => {
    const service = counting()
    const fields = new WindFields(service, () => NOW)
    const box = { west: 10.12, south: 54.31, east: 10.33, north: 54.48 }
    service.setFail(true)
    await expect(fields.field(box)).rejects.toThrow('HTTP 429')
    service.setFail(false)
    expect(await fields.field(box)).toBeDefined()
  })
})

describe('wind (API)', () => {
  let pool: Pool
  let app: FastifyInstance
  let url: string
  let bare: { app: FastifyInstance; url: string }
  let cookie: string
  let boatId: string

  beforeAll(async () => {
    pool = await testPool()
    const server = await startServer(pool, {}, false, undefined, { weather: new SimulatedWeather() })
    app = server.app
    url = server.url
    bare = await startServer(pool)
  })
  afterAll(async () => {
    await app.close()
    await bare.app.close()
    await pool.end()
  })
  beforeEach(async () => {
    await resetData(pool)
    boatId = (await upsertBoat(pool, BOAT)).id
    cookie = await login(url, pool)
  })

  const wind = (query: Record<string, string>, base = url) => call(base, '/api/v1/boats/{boatId}/weather/wind', { cookie, params: { boatId }, query })
  const box = { west: '10.1', south: '54.3', east: '10.4', north: '54.5' }

  it('the field over the map; 400 for no area; 503 without a weather service', async () => {
    const res = await wind(box)
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ step: 0.05, nx: 7, ny: 5 })
    expect((await wind({ ...box, east: '10.1' })).status).toBe(400)
    expect((await wind(box, bare.url)).status).toBe(503)
  })

  it('hours: 48 unless asked, up to 168; anything else 400', async () => {
    expect(((await wind(box)).body as { times: string[] }).times).toHaveLength(48)
    expect(((await wind({ ...box, hours: '168' })).body as { times: string[] }).times).toHaveLength(168)
    for (const hours of ['0', '169', '2.5', 'x']) expect((await wind({ ...box, hours })).status).toBe(400)
  })

  it('only for the boat’s owner and crew', async () => {
    const other = await upsertBoat(pool, `${BOAT}ff`)
    const res = await call(url, '/api/v1/boats/{boatId}/weather/wind', { cookie, params: { boatId: other.id }, query: box })
    expect(res.status).toBe(404)
    expect((await call(url, '/api/v1/boats/{boatId}/weather/wind', { params: { boatId }, query: box })).status).toBe(401)
  })
})
