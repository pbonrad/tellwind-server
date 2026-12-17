import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ConfigError, loadConfig } from '../src/config.ts'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { NARROWS, SimulatedGeocoder, SimulatedWeather, simulatedWeather } from '../src/sim/fake-weather.ts'
import { againstTide, shortChop, type RatingValues } from '../src/weather/rating.ts'
import { HARBOURS, ROUTES } from '../src/sim/scenarios.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { resetData, testPool } from './helpers/db.ts'
import { voyage } from './helpers/voyage.ts'

const quiet = { info() {}, warn() {}, error() {}, debug() {} }

describe('simulated weather', () => {
  const at = (iso: string) => new Date(iso)

  it('Signal K units, waves and sea temperature, marked as simulated', async () => {
    const w = simulatedWeather(54.4, 10.2, at('2026-06-01T12:00:00Z'))
    expect(w.observedAt).toEqual(at('2026-06-01T12:00:00Z'))
    expect(w.description).toMatch(/\(simulated\)$/)
    expect(w.temperature).toBeGreaterThan(273)
    expect(w.pressure).toBeGreaterThan(98_000)
    expect(w.windDirection).toBeGreaterThanOrEqual(0)
    expect(w.windDirection).toBeLessThan(2 * Math.PI)
    expect(w.waves!.height).toBeGreaterThan(0.1)
    expect(w.seaTemperature).toBeGreaterThan(273)
    const r = await new SimulatedWeather(() => at('2026-06-01T12:00:00Z')).current(54.4, 10.2)
    expect(r).toMatchObject({ source: 'simulated', raw: { simulated: true } })
  })

  it('the narrows off Sønderborg: wind against tide and short chop on some hours of a week, elsewhere neither (0.18.1)', () => {
    const rated = (lat: number, lon: number) => {
      const week = Array.from({ length: 7 * 24 }, (_, h) => new Date(Date.parse('2026-06-01T00:00:00Z') + h * 3_600_000))
      const series = week.map((t) => simulatedWeather(lat, lon, t)).map((w): RatingValues => ({
        windSpeed: w.windSpeed, windDirection: w.windDirection, windGust: w.windGust, waveHeight: w.waves!.height, wavePeriod: w.waves!.period,
        wavePeakPeriod: w.waves!.period === null ? null : Math.round(w.waves!.period * 12.5) / 10, // as SimulatedWeather.series
        currentDrift: w.waterCurrent!.drift, currentSet: w.waterCurrent!.set, rain1h: w.rain1h, visibility: w.visibility, conditionId: w.conditionId,
      }))
      return { against: series.filter(againstTide).length, chop: series.filter(shortChop).length }
    }
    const narrows = rated(NARROWS.lat, NARROWS.lon)
    expect(narrows.against).toBeGreaterThan(3)
    expect(narrows.chop).toBeGreaterThan(3)
    expect(narrows.against).toBeLessThan(7 * 24 / 3) // a feature of some hours, not the weather there
    expect(rated(54.4, 10.2)).toEqual({ against: 0, chop: 0 }) // Kiel Bight
  })

  it('a squall now and then: gusts far above the wind, a heavy shower, a few hours in two days (0.19.1)', () => {
    const week = Array.from({ length: 7 * 24 }, (_, h) => simulatedWeather(54.4, 10.2, new Date(Date.parse('2026-06-01T00:00:00Z') + h * 3_600_000)))
    const squally = week.filter((w) => w.windGust! >= 1.7 * w.windSpeed!)
    expect(squally.length).toBeGreaterThanOrEqual(3)
    expect(squally.length).toBeLessThan(7 * 24 / 8)
    expect(squally.every((w) => w.rain1h! >= 4 && w.conditionId === 521)).toBe(true)
    expect(week.filter((w) => w.windGust! < 1.46 * w.windSpeed!).length).toBeGreaterThan(7 * 24 * 0.75) // most hours as before
  })

  it('plausible and smooth over two days: no jumps between 15-minute observations', () => {
    let prev = simulatedWeather(54.4, 10.2, at('2026-06-01T00:00:00Z'))
    for (let i = 1; i <= 2 * 96; i++) {
      const w = simulatedWeather(54.4, 10.2, new Date(Date.parse('2026-06-01T00:00:00Z') + i * 15 * 60_000))
      expect(w.temperature!).toBeGreaterThan(273.15 + 3)
      expect(w.temperature!).toBeLessThan(273.15 + 25)
      expect(w.windSpeed!).toBeGreaterThanOrEqual(0.5)
      expect(w.windSpeed!).toBeLessThan(14)
      expect(w.windGust!).toBeGreaterThan(w.windSpeed!)
      expect(w.humidity!).toBeLessThanOrEqual(0.98)
      expect(Math.abs(w.temperature! - prev.temperature!)).toBeLessThan(1.5)
      expect(Math.abs(w.windSpeed! - prev.windSpeed!)).toBeLessThan(2)
      expect(Math.abs(w.pressure! - prev.pressure!)).toBeLessThanOrEqual(200)
      expect(Math.abs(w.waves!.height! - prev.waves!.height!)).toBeLessThan(0.5)
      prev = w
    }
  })

  it('warmer in the afternoon than at night; day and night icons', () => {
    const noon = simulatedWeather(54.4, 10.2, at('2026-06-01T13:00:00Z'))
    const night = simulatedWeather(54.4, 10.2, at('2026-06-01T01:00:00Z'))
    expect(noon.temperature!).toBeGreaterThan(night.temperature! + 4)
    expect(noon.icon).toMatch(/d$/)
    expect(night.icon).toMatch(/n$/)
  })

  it('history at the nearest hour; wind as u/v for the map', async () => {
    const sim = new SimulatedWeather(() => at('2026-06-01T12:20:00Z'))
    const [h] = await sim.history([{ lat: 54.4, lon: 10.2, at: at('2026-05-01T08:40:00Z') }])
    expect(h!.values.observedAt).toEqual(at('2026-05-01T09:00:00Z'))
    const field = await sim.wind([{ lat: 54.4, lon: 10.2 }], 3)
    expect(field.times).toEqual([at('2026-06-01T12:00:00Z'), at('2026-06-01T13:00:00Z'), at('2026-06-01T14:00:00Z')])
    const w = simulatedWeather(54.4, 10.2, field.times[0]!)
    const { u, v } = { u: field.points[0]!.u[0]!, v: field.points[0]!.v[0]! }
    expect(Math.hypot(u, v)).toBeCloseTo(w.windSpeed!, 6)
    // westerly wind blows towards the east
    expect(u).toBeGreaterThan(0)
  })

  it('the same place and time always give the same weather', () => {
    expect(simulatedWeather(54.4, 10.2, at('2026-06-01T09:10:00Z'))).toEqual(simulatedWeather(54.4, 10.2, at('2026-06-01T09:10:00Z')))
  })
})

describe('simulated place names', () => {
  const geocoder = new SimulatedGeocoder()
  it('the nearest simulator harbour, none at sea', async () => {
    expect((await geocoder.reverse(HARBOURS.laboe.lat + 0.01, HARBOURS.laboe.lon)).place).toEqual({
      name: 'Laboe',
      state: 'Schleswig-Holstein',
      country: 'DE',
    })
    expect((await geocoder.reverse(HARBOURS.sonderborg.lat, HARBOURS.sonderborg.lon)).place).toMatchObject({ name: 'Sønderborg', country: 'DK' })
    expect((await geocoder.reverse(54.6, 10.4)).place).toBeNull() // middle of the Baltic
  })
})

describe('SIMULATED_WEATHER setting', () => {
  const env = { DATABASE_URL: 'postgres://x@localhost/x' }
  it('off by default, on when asked, refused in production', () => {
    expect(loadConfig(env).simulatedWeather).toBe(false)
    expect(loadConfig({ ...env, SIMULATED_WEATHER: 'true' }).simulatedWeather).toBe(true)
    expect(() => loadConfig({ ...env, SIMULATED_WEATHER: 'true', NODE_ENV: 'production' })).toThrow(ConfigError)
    expect(loadConfig({ ...env, NODE_ENV: 'production' }).simulatedWeather).toBe(false)
  })
})

describe('through the worker (as the dev server runs it)', () => {
  let pool: Pool
  beforeAll(async () => {
    pool = await testPool()
    await resetData(pool)
  })
  afterAll(() => pool.end())

  it('fresh uploads get weather every 15 minutes; finished tracks get harbour names', async () => {
    const boat = 'urn:mrn:signalk:uuid:5e000000-0000-4000-8000-00000000000a'
    const { id: boatId } = await upsertBoat(pool, boat, 'Sim')
    const { key } = await createKey(pool, boat)
    const route = ROUTES['kiel-laboe']!
    const { records, endTs } = voyage('2026-06-01T08:00:00.000Z', [{ stay: 20 }, { route: route.via, knots: 5 }, { stay: 40 }], {
      from: route.from,
      instruments: { seed: 3 },
    })
    await storeBatch(pool, { boatId, apiKeyId: key.id, sentAt: new Date(endTs).toISOString(), records })

    const now = new Date(endTs + 60_000) // the data is fresh
    const worker = new BackgroundWorker({ pool, log: quiet, weather: new SimulatedWeather(() => now), geocoder: new SimulatedGeocoder() })
    const result = await worker.runOnce(now)
    expect(result.weather).toEqual({ fetched: 1 })
    // the older fixes of the upload (more than 15 minutes old) come from the history, hourly or every 5 km
    // and at the track's ends; the batch stays pending until its newest fix is that old too
    expect(result.history).toEqual({ stored: 4, batches: 0, more: false })
    const h = await pool.query(`SELECT record_ts FROM weather_observations WHERE kind = 'history' ORDER BY 1`)
    // the berth, the track's start, 5 km on, the track's end
    expect(h.rows.map((r) => r.record_ts.toISOString().slice(11, 16))).toEqual(['08:00', '08:20', '08:55', '09:30'])
    expect(result.geocoded).toMatchObject({ lookedUp: 2 }) // start and end

    const w = await pool.query(`SELECT description, temperature, wind_speed FROM weather_observations WHERE kind = 'live'`)
    expect(w.rows).toHaveLength(1)
    expect(w.rows[0].description).toMatch(/\(simulated\)$/)
    const { getLatestWeather } = await import('../src/api/queries.ts')
    expect(await getLatestWeather(pool, boatId)).toMatchObject({ simulated: true })
    const t = await pool.query(`SELECT start_place->>'name' AS start, end_place->>'name' AS end FROM tracks`)
    expect(t.rows).toEqual([{ start: 'Kiel', end: 'Laboe' }])
  })
})
