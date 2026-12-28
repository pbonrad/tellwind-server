import { describe, expect, it } from 'vitest'
import { historyApi, nearestHour, OpenMeteo } from '../src/openmeteo.ts'
import { BudgetExceeded, CallBudget, callCost } from '../src/weather/budget.ts'
import { wmoCondition } from '../src/weather/wmo.ts'

const T = 1796824800 // 2026-12-09T13:00:00Z

/** Answers by API (host), recording the URLs asked for. */
function fakeFetch(answers: Record<string, (url: URL) => unknown>, status = 200) {
  const urls: URL[] = []
  const fn = (async (url: URL) => {
    urls.push(url)
    const api = url.hostname.split('.')[0]!.replace(/^customer-/, '')
    const body = answers[api]?.(url)
    if (body === undefined) return new Response(JSON.stringify({ error: true, reason: 'no fake' }), { status: 400 })
    return new Response(JSON.stringify(body), { status })
  }) as unknown as typeof fetch
  return { fn, urls }
}

const weatherRow = {
  temperature_2m: 8.1,
  apparent_temperature: 3.8,
  relative_humidity_2m: 91,
  pressure_msl: 1006.9,
  cloud_cover: 99,
  visibility: 15220,
  wind_speed_10m: 6.55,
  wind_direction_10m: 270,
  wind_gusts_10m: 8.9,
  rain: 0.1,
  showers: 0.2,
  snowfall: 0.7,
  weather_code: 80,
  is_day: 0,
}
const marineRow = {
  wave_height: 0.24,
  wave_direction: 270,
  wave_period: 2.15,
  swell_wave_height: 0.04,
  swell_wave_direction: 180,
  swell_wave_period: 2.35,
  wave_peak_period: 2.9,
  sea_surface_temperature: 5.4,
  ocean_current_velocity: 0.42,
  ocean_current_direction: 90,
  sea_level_height_msl: -0.31,
}
const hourly = (rows: Array<Record<string, number | null>>, times: number[]) => {
  const h: Record<string, unknown[]> = { time: times }
  for (const k of Object.keys(rows[0]!)) h[k] = rows.map((r) => r[k])
  return h
}

describe('Open-Meteo client', () => {
  it('current weather in Signal K units, with the last full hour of rain and the waves', async () => {
    const f = fakeFetch({
      api: () => ({
        current: { time: T + 2700, interval: 900, ...weatherRow, rain: 0, showers: 0, snowfall: 0 },
        hourly: hourly([{ rain: 9, showers: 9, snowfall: 9 }, { rain: 0.1, showers: 0.2, snowfall: 0.7 }], [T - 3600, T]),
      }),
      'marine-api': () => ({ current: { time: T + 2700, ...marineRow } }),
    })
    const r = await new OpenMeteo({ fetch: f.fn }).current(54.45, 10.25)
    expect(r.source).toBe('open-meteo')
    expect(r.values).toEqual({
      observedAt: new Date((T + 2700) * 1000),
      temperature: 281.25,
      feelsLike: 276.95,
      pressure: 100690,
      humidity: 0.91,
      windSpeed: 6.55,
      windDirection: (270 * Math.PI) / 180,
      windGust: 8.9,
      clouds: 0.99,
      visibility: 15220,
      rain1h: expect.closeTo(0.3, 9),
      snow1h: expect.closeTo(1, 9), // 0.7 cm of snow ≈ 1 mm of water
      conditionId: 520,
      condition: 'Rain',
      description: 'light rain showers',
      icon: '09n',
      waves: {
        height: 0.24,
        direction: (270 * Math.PI) / 180,
        period: 2.15,
        swellHeight: 0.04,
        swellDirection: Math.PI,
        swellPeriod: 2.35,
        peakPeriod: 2.9, // recorded since 0.20 (short chop on a track)
      },
      seaTemperature: 278.55,
      waterCurrent: { drift: 0.42, set: Math.PI / 2 }, // flowing to the east
      seaLevel: -0.31,
    })
    const [weather, marine] = f.urls
    expect(weather!.origin + weather!.pathname).toBe('https://api.open-meteo.com/v1/forecast')
    expect(weather!.searchParams.get('wind_speed_unit')).toBe('ms')
    expect(weather!.searchParams.get('timeformat')).toBe('unixtime')
    expect(weather!.searchParams.get('apikey')).toBeNull()
    expect(marine!.origin + marine!.pathname).toBe('https://marine-api.open-meteo.com/v1/marine')
  })

  it('no waves on land or when the marine API fails; the weather still comes', async () => {
    const land = fakeFetch({
      api: () => ({ current: { time: T, ...weatherRow } }),
      'marine-api': () => ({ current: { time: T, wave_height: null, sea_surface_temperature: null } }),
    })
    expect((await new OpenMeteo({ fetch: land.fn }).current(52.5, 13.4)).values).toMatchObject({ waves: null, seaTemperature: null, waterCurrent: null, seaLevel: null })
    const broken = fakeFetch({ api: () => ({ current: { time: T, ...weatherRow } }) })
    expect((await new OpenMeteo({ fetch: broken.fn }).current(54.45, 10.25)).values.waves).toBeNull()
  })

  it('paid plans: customer hosts with the key, which never shows in errors', async () => {
    const f = fakeFetch({}, 400)
    const err = await new OpenMeteo({ fetch: f.fn, apiKey: 'SECRET' }).current(1, 2).catch((e: Error) => e)
    expect(f.urls[0]!.hostname).toBe('customer-api.open-meteo.com')
    expect(f.urls[0]!.searchParams.get('apikey')).toBe('SECRET')
    expect((err as Error).message).toBe('Open-Meteo forecast failed: HTTP 400: no fake')
    expect((err as Error).message).not.toMatch(/SECRET|latitude/)
    const down = new OpenMeteo({
      fetch: (async () => {
        throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } })
      }) as unknown as typeof fetch,
    })
    await expect(down.current(1, 2)).rejects.toThrow('Open-Meteo forecast request failed (ENOTFOUND)')
  })

  it('forecast: hourly with the chance of rain and wave height, sunrise and sunset', async () => {
    const f = fakeFetch({
      api: () => ({
        hourly: hourly(
          [
            { ...weatherRow, precipitation_probability: 40 },
            { ...weatherRow, precipitation_probability: 100 },
          ],
          [T, T + 3600],
        ),
        daily: { time: [T], sunrise: [T - 20000], sunset: [T + 7000] },
      }),
      'marine-api': () => ({ hourly: hourly([marineRow], [T + 3600]) }),
    })
    const fc = await new OpenMeteo({ fetch: f.fn }).forecast(54.45, 10.25)
    expect(fc.hours).toHaveLength(2)
    expect(fc.hours[0]).toMatchObject({ precipitation: 0.4, waves: null })
    expect(fc.hours[1]).toMatchObject({ precipitation: 1, waves: { height: 0.24 }, seaLevel: -0.31 })
    expect(fc.sun).toEqual({ rise: new Date((T - 20000) * 1000), set: new Date((T + 7000) * 1000) })
    expect(f.urls[0]!.searchParams.get('forecast_hours')).toBe('168')
    expect(f.urls[0]!.searchParams.get('past_hours')).toBe('30')
  })

  it('marine: only the sea at past moments, per day, none before 2022; failures throw', async () => {
    const f = fakeFetch({
      'marine-api': (url) => {
        const day = Date.parse(`${url.searchParams.get('start_date')}T00:00:00Z`) / 1000
        const lats = url.searchParams.get('latitude')!.split(',')
        return lats.map((lat) => ({
          hourly: hourly(
            Number(lat) === 55 ? [{ wave_height: null, ocean_current_velocity: null }] : [{ ...marineRow, sea_level_height_msl: Number(lat) / 100 }],
            [day + 9 * 3600],
          ),
        }))
      },
    })
    const om = new OpenMeteo({ fetch: f.fn })
    const r = await om.marine([
      { lat: 54, lon: 10, at: new Date('2024-06-01T09:20:00Z') },
      { lat: 55, lon: 10, at: new Date('2024-06-01T09:00:00Z') }, // on land
      { lat: 56, lon: 10, at: new Date('2024-06-01T12:00:00Z') }, // no such hour in the answer
      { lat: 57, lon: 10, at: new Date('2021-06-01T09:00:00Z') }, // before the archive: not asked
    ])
    expect(r[0]).toEqual({
      waves: expect.objectContaining({ height: 0.24 }),
      seaTemperature: 278.55,
      waterCurrent: { drift: 0.42, set: Math.PI / 2 },
      seaLevel: 0.54,
    })
    expect(r[1]).toEqual({ waves: null, seaTemperature: null, waterCurrent: null, seaLevel: null })
    expect(r.slice(2)).toEqual([null, null])
    expect(f.urls.map((u) => [u.hostname, u.searchParams.get('latitude'), u.searchParams.get('start_date'), u.searchParams.get('wind_speed_unit')])).toEqual([
      ['marine-api.open-meteo.com', '54,55,56', '2024-06-01', 'ms'],
    ])
    await expect(new OpenMeteo({ fetch: fakeFetch({}).fn }).marine([{ lat: 54, lon: 10, at: new Date('2024-06-01T09:00:00Z') }])).rejects.toThrow(
      'Open-Meteo marine failed: HTTP 400: no fake',
    )
  })

  it('history: one request per archive and day, the nearest hour per point', async () => {
    const now = Date.parse('2026-12-09T15:00:00Z')
    const f = fakeFetch({
      api: (url) => {
        const lats = url.searchParams.get('latitude')!.split(',')
        const day = Date.parse(`${url.searchParams.get('start_date')}T00:00:00Z`) / 1000
        const times = Array.from({ length: 24 }, (_, h) => day + h * 3600)
        return lats.map((lat) => ({ hourly: hourly(times.map((t) => ({ ...weatherRow, temperature_2m: Number(lat) + (t - day) / 3600 })), times) }))
      },
      'historical-forecast-api': (url) => {
        const day = Date.parse(`${url.searchParams.get('start_date')}T00:00:00Z`) / 1000
        return { hourly: hourly([{ ...weatherRow, temperature_2m: 1 }], [day + 10 * 3600]) }
      },
    })
    const om = new OpenMeteo({ fetch: f.fn, now: () => now })
    const r = await om.history([
      { lat: 50, lon: 10, at: new Date('2026-12-01T10:20:00Z') },
      { lat: 51, lon: 10, at: new Date('2026-12-01T10:40:00Z') },
      { lat: 52, lon: 10, at: new Date('2024-06-01T10:10:00Z') },
      { lat: 53, lon: 10, at: new Date('1900-06-01T10:10:00Z') }, // before every archive
    ])
    expect(r.map((x) => x?.values.temperature)).toEqual([333.15, 335.15, 274.15, undefined]) // lat + hour (°C): 50 + 10, 51 + 11
    expect(r[0]!.values.observedAt).toEqual(new Date('2026-12-01T10:00:00Z'))
    expect(r[0]!.raw).toMatchObject({ api: 'forecast' })
    expect(r[2]!.raw).toMatchObject({ api: 'historical' })
    const weatherUrls = f.urls.filter((u) => !u.hostname.startsWith('marine'))
    expect(weatherUrls.map((u) => [u.hostname, u.searchParams.get('latitude'), u.searchParams.get('start_date')])).toEqual([
      ['api.open-meteo.com', '50,51', '2026-12-01'],
      ['historical-forecast-api.open-meteo.com', '52', '2024-06-01'],
    ])
  })

  it('archives by age', () => {
    const now = Date.parse('2026-12-09T15:00:00Z')
    expect(historyApi(Date.parse('2026-10-01'), now)).toBe('forecast')
    expect(historyApi(Date.parse('2026-08-01'), now)).toBe('historical')
    expect(historyApi(Date.parse('2022-01-01'), now)).toBe('historical')
    expect(historyApi(Date.parse('2021-12-31'), now)).toBe('archive')
    expect(historyApi(Date.parse('1939-12-31'), now)).toBeUndefined()
    expect(nearestHour([0, 3600, 7200], new Date(5000_000))).toBe(1)
    expect(nearestHour([0], new Date(4000_000))).toBe(-1)
  })

  it('wind: u/v per point and hour, many points in few requests', async () => {
    const f = fakeFetch({
      api: (url) =>
        url.searchParams
          .get('latitude')!
          .split(',')
          .map(() => ({ hourly: hourly([{ wind_speed_10m: 10, wind_direction_10m: 270 }, { wind_speed_10m: 5, wind_direction_10m: 0 }], [T, T + 3600]) })),
    })
    const points = Array.from({ length: 60 }, (_, i) => ({ lat: 54 + i / 100, lon: 10 }))
    const field = await new OpenMeteo({ fetch: f.fn }).wind(points, 2)
    expect(f.urls).toHaveLength(2) // 50 + 10
    expect(field.times).toEqual([new Date(T * 1000), new Date((T + 3600) * 1000)])
    expect(field.points).toHaveLength(60)
    expect(field.points[0]!.u[0]).toBeCloseTo(10) // from the west → towards the east
    expect(field.points[0]!.v[1]).toBeCloseTo(-5) // from the north → towards the south
  })

  it('stays inside its call budget', async () => {
    const f = fakeFetch({ api: () => ({ current: { time: T, ...weatherRow } }), 'marine-api': () => ({ current: { time: T } }) })
    const budget = new CallBudget(10) // 0.6 a minute
    await expect(new OpenMeteo({ fetch: f.fn, budget }).current(1, 2)).rejects.toBeInstanceOf(BudgetExceeded)
    expect(f.urls).toEqual([])
  })
})

describe('call budget', () => {
  it('costs what Open-Meteo says (its X-RateLimit-Cost, 2026-12-28)', () => {
    expect(callCost(1, 17)).toBeCloseTo(1.7)
    expect(callCost(5, 15)).toBeCloseTo(7.5)
    expect(callCost(5, 2)).toBe(5)
    expect(callCost(1, 1, 365)).toBeCloseTo(2.607, 3)
    expect(callCost(1, 1, 9)).toBe(1)
  })

  const LONG_ROUTE = { weather: callCost(50, 15), marine: callCost(50, 11) }

  it('several long routes and a full wind map fit in a minute, the live weather keeps its part', () => {
    let now = 0
    const b = new CallBudget(10_000, { now: () => now })
    for (let i = 0; i < 7; i++) b.take(LONG_ROUTE, 'route')
    expect(() => b.take(LONG_ROUTE, 'route')).toThrow('(route, limit per minute)')
    expect(b.allows({ weather: 60, marine: 60 }, 'current')).toBe(true)
    now += 60_000
    b.take({ weather: 256 }, 'wind')
    expect(b.allows(LONG_ROUTE, 'route')).toBe(true)
  })

  it('a history fill leaves the routes, the wind and the live weather their day', () => {
    let now = 0
    const b = new CallBudget(10_000, { now: () => now })
    const spend = (use: 'history' | 'route' | 'wind' | 'current') => {
      let n = 0
      for (now = 0; now < 86_400_000; now += 60_000) if (b.allows({ weather: 10 }, use)) (b.take({ weather: 10 }, use), (n += 10))
      return n
    }
    // one after the other over the same day
    expect([spend('history'), spend('route'), spend('wind')]).toEqual([2500, 3500, 2500])
    now = 86_399_999
    expect(b.allows({ weather: 100 }, 'current')).toBe(true)
    expect(b.allows({ weather: 1 }, 'route')).toBe(false)
    now += 1
    expect(b.allows({ weather: 1 }, 'route')).toBe(true)
  })

  it('books all or nothing, and logs a refusal once per window with what was used', () => {
    let now = 0
    const logged: object[] = []
    const b = new CallBudget(1000, { now: () => now, log: { warn: (o) => logged.push(o) } }) // 60 a minute
    b.take({ marine: 50 }, 'route')
    for (let i = 0; i < 2; i++) expect(() => b.take({ weather: 20, marine: 20 }, 'route')).toThrow(BudgetExceeded)
    expect(logged).toEqual([{ use: 'route', limit: 'minute marine', of: 60, asked: 20, used: { current: 0, wind: 0, history: 0, route: 50 } }])
    b.take({ weather: 54 }, 'route') // nothing of the refused ones was booked
    now += 60_000
    b.take({ weather: 20, marine: 20 }, 'route')
  })

  it('a route whose sea part does not fit is refused, not answered without waves', async () => {
    const f = fakeFetch({})
    const budget = new CallBudget(1000)
    budget.take({ marine: 50 }, 'route')
    const points = Array.from({ length: 10 }, (_, i) => ({ lat: 54 + i, lon: 10 }))
    await expect(new OpenMeteo({ fetch: f.fn, budget }).series(points, 1)).rejects.toBeInstanceOf(BudgetExceeded)
    expect(f.urls).toEqual([])
  })
})

describe('WMO codes', () => {
  it('map onto OpenWeatherMap-style conditions and day/night icons', () => {
    expect(wmoCondition(0, 1)).toEqual({ conditionId: 800, condition: 'Clear', description: 'clear sky', icon: '01d' })
    expect(wmoCondition(0, 0).icon).toBe('01n')
    expect(wmoCondition(63, null).icon).toBe('10d')
    expect(wmoCondition(95, 1).condition).toBe('Thunderstorm')
    expect(wmoCondition(45, 1).icon).toBe('50d')
    expect(wmoCondition(42, 1)).toEqual({ conditionId: null, condition: null, description: null, icon: null })
    expect(wmoCondition(null).conditionId).toBeNull()
  })
})
