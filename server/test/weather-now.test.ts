import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import type { WeatherNowProvider } from '../src/openweathermap.ts'
import { createShare } from '../src/shares/shares.ts'
import { SimulatedWeather } from '../src/sim/fake-weather.ts'
import { KIEL } from '../src/sim/voyage.ts'
import { createTrip } from '../src/trips/trips.ts'
import { forecastTrend, WEATHER_NOW_TTL, WeatherNow, type ForecastStepDto } from '../src/weather/now.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'
import { rec } from './helpers/voyage.ts'

const BOAT = 'urn:mrn:signalk:uuid:dddddddd-0000-0000-0000-0000000000c0'
const NOW = new Date('2026-06-21T10:00:00Z')

/** The simulator, counting its calls; `fail` makes the next ones throw. */
function counting() {
  const sim = new SimulatedWeather(() => NOW)
  const provider = {
    calls: 0,
    fail: false,
    async current(lat: number, lon: number) {
      provider.calls++
      if (provider.fail) throw new Error('offline')
      return sim.current(lat, lon)
    },
    forecast: (lat: number, lon: number) => sim.forecast(lat, lon),
  }
  return provider satisfies WeatherNowProvider
}

describe('WeatherNow', () => {
  it('converts to Signal K units, with sunrise, sunset and 40 forecast steps', async () => {
    const w = await new WeatherNow(counting()).at(KIEL.lat, KIEL.lon)
    expect(w.simulated).toBe(true)
    expect(w.current.temperature).toBeGreaterThan(250) // K
    expect(w.current.pressure).toBeGreaterThan(90_000) // Pa
    expect(w.sun.rise).toMatch(/^2026-06-21T02:4\d/)
    expect(w.sun.set).toMatch(/^2026-06-21T19:5\d/)
    expect(w.forecast).toHaveLength(40)
    expect(w.forecast[0]!.ts).toBe('2026-06-21T12:00:00.000Z')
    expect(w.forecast[0]!.precipitation).toBeGreaterThanOrEqual(0)
    expect(w.forecast[0]!.windDirection).toBeLessThanOrEqual(2 * Math.PI) // rad
  })

  it('answers the same place from memory for a while; failures are not kept', async () => {
    let now = 0
    const provider = counting()
    const weather = new WeatherNow(provider, () => now)
    await weather.at(54.321, 10.141)
    await weather.at(54.324, 10.139) // same 0.01° place
    expect(provider.calls).toBe(1)
    await weather.at(54.4, 10.141)
    expect(provider.calls).toBe(2)
    now += WEATHER_NOW_TTL
    provider.fail = true
    await expect(weather.at(54.321, 10.141)).rejects.toThrow('offline')
    provider.fail = false
    await weather.at(54.321, 10.141)
    expect(provider.calls).toBe(4)
  })

  it('polar night: no sunrise or sunset', async () => {
    const sim = new SimulatedWeather(() => new Date('2026-12-21T12:00:00Z'))
    const w = await new WeatherNow(sim).at(78.2, 15.6) // Longyearbyen
    expect(w.sun).toEqual({ rise: null, set: null })
  })
})

describe('pressure trend from the forecast', () => {
  const step = (h: number, pressure: number | null) =>
    ({ ts: new Date(NOW.getTime() + h * 3_600_000).toISOString(), pressure }) as ForecastStepDto
  it('first step to the one 3 hours later, per 3 hours', () => {
    expect(forecastTrend([step(1, 101_300), step(4, 101_000), step(7, 100_500)])).toEqual({ change: -300, basis: 'forecast' })
    // a missing pressure is skipped: 6 hours apart, scaled to 3
    expect(forecastTrend([step(1, 101_300), step(4, null), step(7, 101_900)])).toEqual({ change: 300, basis: 'forecast' })
  })
  it('unknown without two pressures', () => {
    expect(forecastTrend([])).toBeNull()
    expect(forecastTrend([step(1, 101_300), step(4, null)])).toBeNull()
  })
})

describe('weather now (API)', () => {
  let pool: Pool
  let app: FastifyInstance
  let url: string
  let bare: { app: FastifyInstance; url: string }
  let cookie: string
  let boatId: string
  let keyId: string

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
    keyId = (await createKey(pool, BOAT)).key.id
    cookie = await login(url, pool)
  })

  const moored = async () => {
    const ts = new Date(Date.now() - 5 * 60_000)
    ts.setUTCSeconds(0, 0)
    await storeBatch(pool, {
      boatId,
      apiKeyId: keyId,
      sentAt: new Date().toISOString(),
      records: [rec(ts.toISOString(), { 'navigation.position': { latitude: KIEL.lat, longitude: KIEL.lon }, 'navigation.speedOverGround': 0 })],
    })
  }
  const own = (base = url) => call(base, '/api/v1/boats/{boatId}/weather/now', { cookie, params: { boatId } })

  it("the boat's position: current weather and forecast", async () => {
    expect((await own()).status).toBe(404) // no position yet
    await moored()
    const res = await own()
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ position: { latitude: KIEL.lat, longitude: KIEL.lon }, simulated: true })
  })

  it('pressure trend: observed from the stored weather 3 hours ago nearby, else the forecast', async () => {
    await moored()
    const first = (await own()).body as { current: { observedAt: string; pressure: number }; pressureTrend: { basis: string } }
    expect(first.pressureTrend.basis).toBe('forecast')
    const at = Date.parse(first.current.observedAt)
    const store = (hoursAgo: number, lat: number, pressure: number) =>
      pool.query(
        `INSERT INTO weather_observations (boat_id, record_ts, observed_at, position, pressure, data)
         VALUES ($1, $2, $2, ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography, $5, '{}')`,
        [boatId, new Date(at - hoursAgo * 3_600_000), KIEL.lon, lat, pressure],
      )
    await store(3, KIEL.lat + 0.2, first.current.pressure + 900) // 22 km away: another place
    await store(6, KIEL.lat, first.current.pressure + 900) // too long ago
    expect(((await own()).body as typeof first).pressureTrend.basis).toBe('forecast')
    await store(2.9, KIEL.lat, first.current.pressure + 200) // falling 200 Pa in 2.9 h
    const trend = ((await own()).body as { pressureTrend: { change: number; basis: string } }).pressureTrend
    expect(trend.basis).toBe('observed')
    expect(trend.change).toBeCloseTo((-200 * 3) / 2.9, 0)
  })

  it('without a weather service: 503', async () => {
    await moored()
    const res = await own(bare.url)
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('60')
  })

  it('share pages: only in mooring mode of a current trip', async () => {
    const tripId = await createTrip(pool, boatId, {
      title: 'Now',
      start: new Date(Date.now() - 86_400_000).toISOString(),
      end: new Date(Date.now() + 86_400_000).toISOString(),
    })
    const { token } = await createShare(pool, boatId, { tripId }, null)
    const shared = () => call(url, '/api/v1/shared/{token}/weather', { params: { token } })
    expect((await shared()).status).toBe(404) // no position, no mooring
    await moored()
    expect((await shared()).status).toBe(200)
    const pastId = await createTrip(pool, boatId, { title: 'Past', start: '2026-01-01T00:00:00Z', end: '2026-01-10T00:00:00Z' })
    const past = await createShare(pool, boatId, { tripId: pastId }, null)
    expect((await call(url, '/api/v1/shared/{token}/weather', { params: { token: past.token } })).status).toBe(404)
  })
})
