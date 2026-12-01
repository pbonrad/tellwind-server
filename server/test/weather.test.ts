import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { OpenWeatherMapWeather, type OwmCurrentWeather, type WeatherProvider } from '../src/openweathermap.ts'
import { extractWeather } from '../src/weather/observe.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { resetData, testPool } from './helpers/db.ts'
import { voyage, type VoyageRecord } from './helpers/voyage.ts'

const BOAT = 'urn:mrn:signalk:uuid:c0d79334-4e25-4245-8892-54e8ccc8021d'
const MIN = 60_000

/** A real-looking Current Weather API response (standard units). */
const owmSample = (dt: number): OwmCurrentWeather => ({
  coord: { lon: 10.14, lat: 54.32 },
  weather: [{ id: 500, main: 'Rain', description: 'light rain', icon: '10d' }],
  base: 'stations',
  main: { temp: 285.4, feels_like: 284.6, temp_min: 284.1, temp_max: 286.2, pressure: 1012, humidity: 82, sea_level: 1012 },
  visibility: 10000,
  wind: { speed: 7.2, deg: 250, gust: 11.3 },
  rain: { '1h': 0.4 },
  clouds: { all: 75 },
  dt,
  sys: { country: 'DE', sunrise: 1780282000, sunset: 1780343000 },
  timezone: 7200,
  id: 2891122,
  name: 'Kiel',
  cod: 200,
})

let pool: Pool
let boatId: string
let keyId: string

function fakeWeather() {
  const calls: Array<{ lat: number; lon: number }> = []
  let fail = false
  const provider: WeatherProvider = {
    async current(lat, lon) {
      calls.push({ lat, lon })
      if (fail) throw new Error('OpenWeatherMap weather failed: HTTP 401')
      return owmSample(1780300000)
    },
  }
  return { provider, calls, setFail: (v: boolean) => (fail = v) }
}

const log = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() })

async function upload(records: VoyageRecord[]) {
  await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), schemaVersion: 1, records })
}

async function observations() {
  const { rows } = await pool.query(
    `SELECT record_ts, observed_at, ST_Y(position::geometry) AS lat, ST_X(position::geometry) AS lon, temperature,
            pressure, humidity, wind_speed, wind_direction, wind_gust, clouds, visibility, rain_1h, snow_1h,
            condition_id, condition, description, icon, data
       FROM weather_observations ORDER BY record_ts`,
  )
  return rows
}

/** Live: each snapshot is uploaded right away and the worker runs a minute later. */
async function live(records: VoyageRecord[], worker: BackgroundWorker) {
  for (const r of records) {
    await upload([r])
    await worker.runOnce(new Date(Date.parse(r.ts) + MIN))
  }
}

beforeAll(async () => {
  pool = await testPool()
})
afterAll(() => pool.end())
beforeEach(async () => {
  await resetData(pool)
  boatId = (await upsertBoat(pool, BOAT)).id
  keyId = (await createKey(pool, BOAT)).key.id
})

describe('weather', () => {
  it('converts OpenWeatherMap units to Signal K units', () => {
    expect(extractWeather(owmSample(1780300000))).toEqual({
      observedAt: new Date(1780300000 * 1000),
      temperature: 285.4,
      feelsLike: 284.6,
      pressure: 101200,
      humidity: 0.82,
      windSpeed: 7.2,
      windDirection: expect.closeTo((250 * Math.PI) / 180, 12),
      windGust: 11.3,
      clouds: 0.75,
      visibility: 10000,
      rain1h: 0.4,
      snow1h: null,
      conditionId: 500,
      condition: 'Rain',
      description: 'light rain',
      icon: '10d',
    })
    expect(extractWeather({ dt: 1 })).toMatchObject({ temperature: null, condition: null, pressure: null })
  })

  it('stores an observation for fresh data, at the snapshot position and time', async () => {
    const fake = fakeWeather()
    const worker = new BackgroundWorker({ pool, log: log(), weather: fake.provider })
    const { records } = voyage('2026-06-01T08:00:00.000Z', [{ stay: 30 }])
    await upload(records)
    const last = records[records.length - 1]!
    await worker.runOnce(new Date(Date.parse(last.ts) + 2 * MIN))

    const [obs, ...rest] = await observations()
    expect(rest).toEqual([])
    expect(obs.record_ts.toISOString()).toBe(last.ts)
    expect(obs.observed_at).toEqual(new Date(1780300000 * 1000))
    expect(obs.lat).toBeCloseTo(54.3233, 6)
    expect(fake.calls[0]).toEqual({ lat: obs.lat, lon: obs.lon })
    expect(obs).toMatchObject({ temperature: 285.4, pressure: 101200, humidity: 0.82, condition: 'Rain', icon: '10d' })
    expect(obs.data).toEqual(owmSample(1780300000))
  })

  it('fetches nothing for late data (catch-up after time offline)', async () => {
    const fake = fakeWeather()
    const worker = new BackgroundWorker({ pool, log: log(), weather: fake.provider })
    const { records } = voyage('2026-06-01T08:00:00.000Z', [{ sail: 600, knots: 5, bearing: 0 }])
    await upload(records)
    await worker.runOnce(new Date(Date.parse(records[records.length - 1]!.ts) + 16 * MIN))
    expect(fake.calls).toEqual([])
  })

  it('samples every 15 minutes while live', async () => {
    const fake = fakeWeather()
    const worker = new BackgroundWorker({ pool, log: log(), weather: fake.provider })
    await live(voyage('2026-06-01T08:00:00.000Z', [{ stay: 60 }]).records, worker)
    const times = (await observations()).map((o) => o.record_ts.toISOString().slice(11, 16))
    expect(times).toEqual(['08:00', '08:15', '08:30', '08:45', '09:00'])
  })

  it('samples sooner when the boat moved more than 5 km', async () => {
    const fake = fakeWeather()
    const worker = new BackgroundWorker({ pool, log: log(), weather: fake.provider })
    // 25 kn motorboat: 3.9 km per 5 minutes
    await live(voyage('2026-06-01T08:00:00.000Z', [{ sail: 30, knots: 25, bearing: 90 }]).records, worker)
    const times = (await observations()).map((o) => o.record_ts.toISOString().slice(11, 16))
    expect(times).toEqual(['08:00', '08:10', '08:20', '08:30'])
  })

  it('does not fetch again without a new snapshot', async () => {
    const fake = fakeWeather()
    const worker = new BackgroundWorker({ pool, log: log(), weather: fake.provider })
    const { records } = voyage('2026-06-01T08:00:00.000Z', [{ stay: 5 }])
    await upload(records)
    const t = Date.parse(records[records.length - 1]!.ts)
    await worker.runOnce(new Date(t + MIN))
    await worker.runOnce(new Date(t + 14 * MIN))
    expect(fake.calls).toHaveLength(1)
  })

  it('backs off for 5 minutes after a failure and logs no key', async () => {
    const fake = fakeWeather()
    const l = log()
    const worker = new BackgroundWorker({ pool, log: l, weather: fake.provider })
    const { records } = voyage('2026-06-01T08:00:00.000Z', [{ stay: 5 }])
    await upload(records)
    const t = Date.parse(records[records.length - 1]!.ts)
    fake.setFail(true)
    await worker.runOnce(new Date(t + MIN))
    expect(l.warn).toHaveBeenCalledWith({ err: { message: 'OpenWeatherMap weather failed: HTTP 401' } }, 'weather failed; retrying later')
    fake.setFail(false)
    await worker.runOnce(new Date(t + 3 * MIN))
    expect(fake.calls).toHaveLength(1) // paused
    await worker.runOnce(new Date(t + 7 * MIN))
    expect(await observations()).toHaveLength(1)
  })

  it('ignores boats without positions', async () => {
    const fake = fakeWeather()
    const worker = new BackgroundWorker({ pool, log: log(), weather: fake.provider })
    await upload([{ ts: '2026-06-01T08:00:00.000Z', values: { 'navigation.speedOverGround': 1 } }])
    await worker.runOnce(new Date('2026-06-01T08:01:00Z'))
    expect(fake.calls).toEqual([])
  })

  it('OpenWeatherMapWeather calls the Current Weather API in standard units', async () => {
    const urls: string[] = []
    const client = new OpenWeatherMapWeather('SECRET', (async (url: URL) => {
      urls.push(String(url))
      return new Response(JSON.stringify(owmSample(1)))
    }) as typeof fetch)
    expect((await client.current(54.32, 10.14)).main?.temp).toBe(285.4)
    expect(urls[0]).toBe('https://api.openweathermap.org/data/2.5/weather?lat=54.32&lon=10.14&appid=SECRET')

    const broken = new OpenWeatherMapWeather('SECRET', (async () => new Response('{"cod":"500"}')) as unknown as typeof fetch)
    await expect(broken.current(1, 2)).rejects.toThrow('unexpected response')
    const denied = new OpenWeatherMapWeather('SECRET', (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch)
    const err = await denied.current(1, 2).catch((e: Error) => e)
    expect((err as Error).message).toBe('OpenWeatherMap weather failed: HTTP 401')
  })
})
