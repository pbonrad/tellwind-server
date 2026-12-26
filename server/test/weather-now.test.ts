import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import type { WeatherService } from '../src/weather/provider.ts'
import { createShare } from '../src/shares/shares.ts'
import { SimulatedWeather } from '../src/sim/fake-weather.ts'
import { KIEL } from '../src/sim/voyage.ts'
import { createTrip } from '../src/trips/trips.ts'
import { forecastSteps, forecastTrend, tideFrom, WEATHER_NOW_TTL, WeatherNow, type ForecastStepDto } from '../src/weather/now.ts'
import { weatherValues } from './helpers/weather.ts'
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
  return provider satisfies Pick<WeatherService, 'current' | 'forecast'>
}

describe('WeatherNow', () => {
  it('Signal K units, waves, sunrise, sunset and a week of 3-hour forecast steps', async () => {
    const w = await new WeatherNow(counting()).at(KIEL.lat, KIEL.lon)
    expect(w.simulated).toBe(true)
    expect(w.current.temperature).toBeGreaterThan(250) // K
    expect(w.current.pressure).toBeGreaterThan(90_000) // Pa
    expect(w.sun.rise).toMatch(/^2026-06-21T02:4\d/)
    expect(w.sun.set).toMatch(/^2026-06-21T19:5\d/)
    expect(w.current.waves!.height).toBeGreaterThan(0)
    expect(w.current.seaTemperature).toBeGreaterThan(273)
    expect(w.source).toBe('simulated')
    expect(w.forecast).toHaveLength(56)
    expect(w.forecast[0]!.ts).toBe('2026-06-21T12:00:00.000Z')
    expect(w.forecast[0]!.waveHeight).toBeGreaterThan(0)
    expect(w.forecast[0]!.wavePeriod).toBeGreaterThan(0)
    expect(w.forecast[0]!.waveDirection).toBeLessThanOrEqual(2 * Math.PI) // rad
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

describe('forecast steps', () => {
  it('every full 3 hours after now: rain summed, highest gust and chance of rain of the 3 hours', () => {
    const hour = (h: number, v: Partial<Parameters<typeof weatherValues>[1]> & { precipitation?: number }) => ({
      ...weatherValues(new Date(Date.UTC(2026, 5, 21, h)), v),
      precipitation: v.precipitation ?? null,
    })
    const hours = [
      hour(9, { rain1h: 9, windGust: 20 }), // before the first step's 3 hours
      hour(11, { rain1h: 1, windGust: 12, precipitation: 0.9 }),
      hour(12, { rain1h: 2, windGust: 8, windSpeed: 5, precipitation: 0.2, temperature: 290 }),
      hour(13, { rain1h: null }),
      hour(14, { rain1h: null }),
      hour(15, { rain1h: null, windGust: 7 }),
    ]
    const { ahead: steps, earlier } = forecastSteps(hours, new Date('2026-06-21T10:30:00Z'))
    expect(steps.map((s) => s.ts)).toEqual(['2026-06-21T12:00:00.000Z', '2026-06-21T15:00:00.000Z'])
    expect(steps[0]).toMatchObject({ rain3h: 3, windGust: 12, windSpeed: 5, precipitation: 0.9, temperature: 290 })
    expect(steps[1]).toMatchObject({ rain3h: null, windGust: 7, precipitation: null })
    expect(earlier).toEqual([]) // 09:00 lacks two of its hours
  })

  it('the step under way: all its rain, but no gust, chance or thunderstorm that is over; passed steps apart', () => {
    const hours = Array.from({ length: 12 }, (_, i) => ({
      // 04:00 … 15:00; at 10:00 a thunderstorm
      ...weatherValues(new Date(Date.UTC(2026, 5, 21, 4 + i)), i === 6 ? { rain1h: 4, windGust: 25, conditionId: 211 } : { rain1h: 1, windGust: 8, conditionId: 500 }),
      precipitation: i === 6 ? 1 : 0.3,
    }))
    const { earlier, ahead } = forecastSteps(hours, new Date('2026-06-21T11:20:00Z'))
    expect(earlier.map((s) => s.ts)).toEqual(['2026-06-21T06:00:00.000Z', '2026-06-21T09:00:00.000Z'])
    expect(ahead[0]).toMatchObject({ ts: '2026-06-21T12:00:00.000Z', rain3h: 6, windGust: 8, precipitation: 0.3, conditionId: 500 })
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

describe('tide from the forecast sea level', () => {
  const at = new Date('2026-06-21T10:00:00Z')
  // semidiurnal tide of ±0.8 m, high water at 12:30
  const level = (h: number) => 0.8 * Math.cos((2 * Math.PI * (h - 2.5)) / 12.42)
  const hours = Array.from({ length: 30 }, (_, i) => ({
    ...weatherValues(new Date(at.getTime() + (i + 1) * 3_600_000), { seaLevel: level(i + 1) }),
    precipitation: null,
  }))
  it('trend from the next hour, the next high and low water between the hours', () => {
    const tide = tideFrom({ at, seaLevel: level(0) }, hours)!
    expect(tide.trend).toBe('rising')
    expect(Date.parse(tide.high!.ts)).toBeCloseTo(Date.parse('2026-06-21T12:30:00Z'), -5) // within ~2 min
    expect(tide.high!.height).toBeCloseTo(0.8, 1)
    expect(Date.parse(tide.low!.ts)).toBeCloseTo(Date.parse('2026-06-21T18:43:00Z'), -5)
    expect(tide.low!.height).toBeCloseTo(-0.8, 1)
  })
  it('no times where the sea level hardly moves (Baltic), steady within 2 cm, nothing without a sea level', () => {
    const flat = hours.map((h, i) => ({ ...h, seaLevel: 0.1 + 0.05 * Math.sin(i / 3) }))
    expect(tideFrom({ at, seaLevel: 0.1 }, flat)).toEqual({ trend: 'steady', high: null, low: null })
    expect(tideFrom({ at, seaLevel: null }, hours)).toBeNull()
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
    // owner and crew: the warnings by the boat's thresholds (an array, often empty)
    expect(Array.isArray((res.body as { warnings: unknown }).warnings)).toBe(true)
    expect(Array.isArray((res.body as { warnedPeriods: unknown }).warnedPeriods)).toBe(true)
    expect(res.body).not.toHaveProperty('hours') // only read by the warnings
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

  const at = (query: Record<string, string>, base = url, id = boatId) =>
    call(base, '/api/v1/boats/{boatId}/weather/at', { cookie, params: { boatId: id }, query })

  it('a point on the map: weather and forecast there, without warnings, also before any position', async () => {
    const res = await at({ lat: '54.5', lon: '10.9' })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ position: { latitude: 54.5, longitude: 10.9 }, simulated: true, pressureTrend: { basis: 'forecast' } })
    expect((res.body as { forecast: unknown[] }).forecast.length).toBeGreaterThan(0)
    expect(res.body).not.toHaveProperty('warnings')
    expect(res.body).not.toHaveProperty('hours')
    // another user's boat; not logged in
    const other = await upsertBoat(pool, `${BOAT}ff`)
    expect((await at({ lat: '54.5', lon: '10.9' }, url, other.id)).status).toBe(404)
    expect((await call(url, '/api/v1/boats/{boatId}/weather/at', { params: { boatId }, query: { lat: '54.5', lon: '10.9' } })).status).toBe(401)
  })

  it('400 for a missing or impossible point; 503 without a weather service', async () => {
    for (const q of [{ lat: '54.5' }, { lat: '91', lon: '10' }, { lat: '54', lon: '181' }, { lat: 'x', lon: '10' }, { lat: '', lon: '10' }]) {
      expect((await at(q as Record<string, string>)).status).toBe(400)
    }
    const res = await at({ lat: '54.5', lon: '10.9' }, bare.url)
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('60')
  })

  it('at most 30 a minute per user', async () => {
    const limited = await startServer(pool, {}, false, undefined, { weather: new SimulatedWeather() })
    try {
      const c = await login(limited.url, pool)
      const ask = () => call(limited.url, '/api/v1/boats/{boatId}/weather/at', { cookie: c, params: { boatId }, query: { lat: '54.5', lon: '10.9' } })
      for (let i = 0; i < 30; i++) expect((await ask()).status).toBe(200)
      const res = await ask()
      expect(res.status).toBe(429)
      expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0)
    } finally {
      await limited.app.close()
    }
  })

  it("shares the boat's weather cache: one fetch for the same place", async () => {
    const provider = counting()
    const counted = await startServer(pool, {}, false, undefined, { weather: provider as unknown as WeatherService })
    try {
      const c = await login(counted.url, pool)
      await moored()
      expect((await call(counted.url, '/api/v1/boats/{boatId}/weather/now', { cookie: c, params: { boatId } })).status).toBe(200)
      const res = await call(counted.url, '/api/v1/boats/{boatId}/weather/at', {
        cookie: c,
        params: { boatId },
        query: { lat: String(KIEL.lat + 0.001), lon: String(KIEL.lon) },
      })
      expect(res.status).toBe(200)
      expect(provider.calls).toBe(1)
    } finally {
      await counted.app.close()
    }
  })

  it('share pages: also while live under way, with the position inside the trip', async () => {
    const tripId = await createTrip(pool, boatId, {
      title: 'Now',
      start: new Date(Date.now() - 86_400_000).toISOString(),
      end: new Date(Date.now() + 86_400_000).toISOString(),
    })
    const { token } = await createShare(pool, boatId, { tripId }, null)
    const t0 = Math.floor((Date.now() - 20 * 60_000) / 60_000) * 60_000
    const records = [0, 1, 2, 3].map((i) =>
      rec(new Date(t0 + i * 5 * 60_000).toISOString(), {
        'navigation.position': { latitude: KIEL.lat + i * 0.01, longitude: KIEL.lon },
        'navigation.speedOverGround': 3,
      }),
    )
    await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), records })
    const res = await call(url, '/api/v1/shared/{token}/weather', { params: { token } })
    expect(res.status).toBe(200)
    expect((res.body as { position: { latitude: number } }).position.latitude).toBeCloseTo(KIEL.lat + 0.03, 6)
    // never on share pages
    expect(res.body).not.toHaveProperty('warnings')
    expect(res.body).not.toHaveProperty('hours')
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
