import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ConfigError, loadConfig } from '../src/config.ts'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { SimulatedGeocoder, SimulatedWeather, simulatedWeather } from '../src/sim/fake-weather.ts'
import { HARBOURS, ROUTES } from '../src/sim/scenarios.ts'
import { extractWeather } from '../src/weather/observe.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { resetData, testPool } from './helpers/db.ts'
import { voyage } from './helpers/voyage.ts'

const quiet = { info() {}, warn() {}, error() {}, debug() {} }

describe('simulated weather', () => {
  const at = (iso: string) => new Date(iso)

  it('looks like an OpenWeatherMap response, marked as simulated, and converts like one', () => {
    const raw = simulatedWeather(54.4, 10.2, at('2026-06-01T12:00:00Z'))
    expect(raw).toMatchObject({ dt: Date.parse('2026-06-01T12:00:00Z') / 1000, simulated: true })
    expect(raw.weather![0]!.description).toMatch(/\(simulated\)$/)
    const w = extractWeather(raw)
    expect(w.temperature).toBeGreaterThan(273)
    expect(w.pressure).toBeGreaterThan(98_000)
    expect(w.windDirection).toBeGreaterThanOrEqual(0)
    expect(w.windDirection).toBeLessThan(2 * Math.PI)
  })

  it('plausible and smooth over two days: no jumps between 15-minute observations', () => {
    let prev = simulatedWeather(54.4, 10.2, at('2026-06-01T00:00:00Z'))
    for (let i = 1; i <= 2 * 96; i++) {
      const w = simulatedWeather(54.4, 10.2, new Date(Date.parse('2026-06-01T00:00:00Z') + i * 15 * 60_000))
      expect(w.main!.temp!).toBeGreaterThan(273.15 + 3)
      expect(w.main!.temp!).toBeLessThan(273.15 + 25)
      expect(w.wind!.speed!).toBeGreaterThanOrEqual(0.5)
      expect(w.wind!.speed!).toBeLessThan(14)
      expect(w.wind!.gust!).toBeGreaterThan(w.wind!.speed!)
      expect(w.main!.humidity!).toBeLessThanOrEqual(98)
      expect(Math.abs(w.main!.temp! - prev.main!.temp!)).toBeLessThan(1.5)
      expect(Math.abs(w.wind!.speed! - prev.wind!.speed!)).toBeLessThan(2)
      expect(Math.abs(w.main!.pressure! - prev.main!.pressure!)).toBeLessThanOrEqual(2)
      prev = w
    }
  })

  it('warmer in the afternoon than at night; day and night icons', () => {
    const noon = simulatedWeather(54.4, 10.2, at('2026-06-01T13:00:00Z'))
    const night = simulatedWeather(54.4, 10.2, at('2026-06-01T01:00:00Z'))
    expect(noon.main!.temp!).toBeGreaterThan(night.main!.temp! + 4)
    expect(noon.weather![0]!.icon).toMatch(/d$/)
    expect(night.weather![0]!.icon).toMatch(/n$/)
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
    await storeBatch(pool, { boatId, apiKeyId: key.id, sentAt: new Date(endTs).toISOString(), schemaVersion: 1, records })

    const now = new Date(endTs + 60_000) // the data is fresh
    const worker = new BackgroundWorker({ pool, log: quiet, weather: new SimulatedWeather(() => now), geocoder: new SimulatedGeocoder() })
    const result = await worker.runOnce(now)
    expect(result.weather).toEqual({ fetched: 1 })
    expect(result.geocoded).toMatchObject({ lookedUp: 2 }) // start and end

    const w = await pool.query('SELECT description, temperature, wind_speed FROM weather_observations')
    expect(w.rows).toHaveLength(1)
    expect(w.rows[0].description).toMatch(/\(simulated\)$/)
    const { getLatestWeather } = await import('../src/api/queries.ts')
    expect(await getLatestWeather(pool, boatId)).toMatchObject({ simulated: true })
    const t = await pool.query(`SELECT start_place->>'name' AS start, end_place->>'name' AS end FROM tracks`)
    expect(t.rows).toEqual([{ start: 'Kiel', end: 'Laboe' }])
  })
})
