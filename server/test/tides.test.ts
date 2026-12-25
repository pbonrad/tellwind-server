import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool } from '../src/db.ts'
import { Lakes, type Water } from '../src/seascape/waters.ts'
import { SeascapeTiles } from '../src/seascape/tiles.ts'
import { TideGauges } from '../src/tides/gauges.ts'
import { TidalWeather } from '../src/tides/service.ts'
import { upsertBoat } from '../src/keys.ts'
import { fillMarineHistory } from '../src/weather/marine.ts'
import { WeatherNow } from '../src/weather/now.ts'
import { storeObservation } from '../src/weather/observe.ts'
import type { ForecastHour, WeatherService } from '../src/weather/provider.ts'
import { resetData, testPool } from './helpers/db.ts'
import { reading, weatherValues } from './helpers/weather.ts'

const HOUR = 3_600_000
const T0 = Date.parse('2026-06-01T08:00:00Z')
const M2 = 12.42 * HOUR
/** A tide of ±1 m with high water at T0 + `lag` hours. */
const tide = (t: number, lag = 0) => Math.cos((2 * Math.PI * (t - T0 - lag * HOUR)) / M2)
/** The ocean model's: two hours early and too low. */
const model = (t: number) => 0.6 * tide(t, -2)

interface Station { id: string; name?: string; lat: number; lon: number; range?: number; lag?: number }
const HARBOUR = { lat: 53.175, lon: 5.41 }

/** Open Waters' API with these gauges. */
function api(stations: Station[], state = { down: false }) {
  const calls: string[] = []
  const answer = (async (url: string | URL) => {
    calls.push(String(url))
    if (state.down) return new Response('', { status: 503 })
    const u = new URL(String(url))
    if (u.pathname.endsWith('/stations')) {
      return Response.json(stations.map((s) => ({ id: s.id, name: s.name ?? 'Here', latitude: s.lat, longitude: s.lon, predictions: true, astronomical_bounds: { lat: 0, hat: s.range ?? 2.8 } })))
    }
    const s = stations.find((x) => u.pathname.includes(`/stations/${x.id}/timeline`))!
    const [from, to] = [Date.parse(u.searchParams.get('start')!), Date.parse(u.searchParams.get('end')!)]
    const timeline = []
    for (let t = from; t <= to; t += 600_000) timeline.push({ time: new Date(t).toISOString(), level: tide(t, s.lag) })
    return Response.json({ timeline })
  }) as typeof fetch
  return { calls, state, fetch: answer }
}

/** Open-Meteo with its own, early tide. */
const openMeteo = (level: (t: number) => number | null = model): WeatherService => {
  const hours = (): ForecastHour[] => Array.from({ length: 48 }, (_, i) => ({ ...weatherValues(new Date(T0 + i * HOUR), { seaLevel: level(T0 + i * HOUR), windSpeed: 5 }), precipitation: null }))
  return {
    source: 'open-meteo',
    current: async () => reading(new Date(T0), { seaLevel: level(T0) }),
    forecast: async () => ({ hours: hours(), sun: { rise: null, set: null }, source: 'open-meteo' }),
    history: async (points) => points.map((p) => reading(p.at, { seaLevel: level(p.at.getTime()) })),
    marine: async (points) => points.map((p) => ({ waves: null, seaTemperature: 280, waterCurrent: { drift: 1, set: 2 }, seaLevel: level(p.at.getTime()) })),
    seaLevels: async (_lat, _lon, from) => {
      const times = Array.from({ length: 27 }, (_, i) => new Date(from.getTime() + i * HOUR))
      return { times, levels: times.map((t) => level(t.getTime())) }
    },
    wind: async () => ({ times: [], points: [] }),
    series: async (points) => ({ times: hours().map((h) => h.observedAt), points: points.map((_, i) => hours().map((h, k) => (i === 1 && k === 0 ? null : h))) }),
  }
}

let pool: Pool
beforeAll(async () => {
  pool = await testPool()
})
beforeEach(() => resetData(pool))
afterAll(() => pool.end())

const gauges = (a: ReturnType<typeof api>, now?: () => number) => new TideGauges({ pool, url: 'https://tides.test', fetch: a.fetch, ...(now ? { now } : {}) })
const tidal = (stations: Station[], water?: Water, service = openMeteo()) => {
  const a = api(stations)
  return { ...a, weather: new TidalWeather(service, gauges(a), water ? { water: async () => water } : {}) }
}
const HERE = { id: 'ticon/here', ...HARBOUR }

describe('tides from gauges', () => {
  it('high water when the gauge has it, not two hours early', async () => {
    const { weather } = tidal([HERE])
    const now = await new WeatherNow(weather).at(HARBOUR.lat, HARBOUR.lon)
    expect(now.current.seaLevel).toBeCloseTo(1, 2)
    expect(now.current).not.toHaveProperty('seaLevelLater')
    expect(now.tide!.trend).toBe('falling')
    expect(Math.abs(Date.parse(now.tide!.high!.ts) - (T0 + M2)) / 60_000).toBeLessThan(5)
    expect(now.tide!.high!.height).toBeCloseTo(1, 1)
  })

  it('leaves the rest of the weather alone, and hours without a forecast', async () => {
    const { weather } = tidal([HERE])
    const s = await weather.series([HARBOUR, HARBOUR], 48)
    expect(s.points[1]![0]).toBeNull()
    expect(s.points[1]![1]).toMatchObject({ windSpeed: 5 })
    expect(s.points[1]![1]!.seaLevel).toBeCloseTo(tide(T0 + HOUR), 2)
    const [m] = await weather.marine([{ ...HARBOUR, at: new Date(T0) }])
    expect(m).toMatchObject({ seaTemperature: 280, waterCurrent: { drift: 1, set: 2 } })
    expect(m!.seaLevel).toBeCloseTo(1, 2)
  })

  it('between gauges the nearer one counts more; further out more and more the model', async () => {
    const at = async (stations: Station[]) => {
      await resetData(pool)
      return (await tidal(stations).weather.current(HARBOUR.lat, HARBOUR.lon)).values.seaLevel!
    }
    const km = (n: number) => HARBOUR.lat + n / 111.2
    // 5 km from one with high water now, 10 km from one with it three hours later
    const mixed = await at([{ ...HERE, lat: km(5) }, { id: 'ticon/late', lat: km(-10), lon: HARBOUR.lon, lag: 3 }])
    expect(mixed).toBeCloseTo(0.8 + 0.2 * tide(T0, 3), 2)
    expect(await at([{ ...HERE, lat: km(30) }])).toBeCloseTo(0.5 + 0.5 * model(T0), 1)
    expect(await at([{ ...HERE, lat: km(41) }])).toBeCloseTo(model(T0), 6)
  })

  it('no sea level in a lake beside tidal water; without a tide the model stays, which knows the wind', async () => {
    const at = async (stations: Station[], water: Water) => {
      await resetData(pool)
      return (await tidal(stations, water).weather.current(HARBOUR.lat, HARBOUR.lon)).values.seaLevel
    }
    expect(await at([HERE], 'lake')).toBeNull()
    expect(await at([HERE], 'sea')).toBeCloseTo(1, 2)
    expect(await at([{ ...HERE, range: 0.2 }], 'sea')).toBeCloseTo(model(T0), 6)
    expect(await at([{ ...HERE, lat: HARBOUR.lat + 0.15 }], 'inland')).toBeCloseTo(model(T0), 6)
    // on land the model has none, and no gauge is asked for
    const land = tidal([HERE], 'sea', openMeteo(() => null))
    expect((await land.weather.current(HARBOUR.lat, HARBOUR.lon)).values.seaLevel).toBeNull()
    expect(land.calls).toEqual([])
  })

  it('asks for whole squares and 8 days, once, also after a restart; never for the boat\'s position', async () => {
    const a = api([HERE])
    const ask = () => new TidalWeather(openMeteo(), gauges(a)).forecast(HARBOUR.lat, HARBOUR.lon)
    await Promise.all([ask(), ask()])
    const first = a.calls.length
    await ask()
    expect(a.calls).toHaveLength(first)
    expect(a.calls.join()).not.toMatch(/5\.41|53\.17/)
    expect(new Set(a.calls.map((c) => new URL(c).pathname))).toEqual(new Set(['/stations', '/stations/ticon/here/timeline']))
  })

  it('out of reach: no tide rather than a wrong one, and a pause before asking again', async () => {
    const state = { down: true }
    const a = api([HERE], state)
    let now = T0
    const weather = new TidalWeather(openMeteo(), gauges(a, () => now))
    expect((await weather.current(HARBOUR.lat, HARBOUR.lon)).values).toMatchObject({ seaLevel: null, seaLevelLater: true })
    expect((await weather.forecast(HARBOUR.lat, HARBOUR.lon)).hours[0]).toMatchObject({ seaLevel: null, windSpeed: 5 })
    expect(a.calls).toHaveLength(1)
    // what is stored for good is asked for again later
    await expect(weather.seaLevels(HARBOUR.lat, HARBOUR.lon, new Date(T0), new Date(T0 + HOUR))).rejects.toThrow()
    await expect(weather.marine([{ ...HARBOUR, at: new Date(T0) }])).rejects.toThrow()
    state.down = false
    now += 6 * 60_000
    expect((await weather.current(HARBOUR.lat, HARBOUR.lon)).values.seaLevel).toBeCloseTo(1, 2)
  })

  it('an old list of gauges is used while a new one cannot be fetched', async () => {
    await gauges(api([HERE])).near(HARBOUR.lat, HARBOUR.lon)
    await pool.query("UPDATE tide_squares SET fetched_at = now() - interval '31 days'")
    const down = api([], { down: true })
    expect(await gauges(down).near(HARBOUR.lat, HARBOUR.lon)).toHaveLength(1)
    expect(down.calls).toHaveLength(1)
  })

  it('the Dutch IJ in names, which the service splits', async () => {
    const [g] = await gauges(api([{ ...HERE, name: 'I Jmuiden Buitenhaven' }])).near(HARBOUR.lat, HARBOUR.lon)
    expect(g!.name).toBe('IJmuiden Buitenhaven')
  })

  it('an answer with gaps is not kept', async () => {
    const a = api([HERE])
    const cut = (async (url: string, init?: RequestInit) => {
      const res = await a.fetch(url, init)
      const body = (await res.json()) as { timeline: unknown[] }
      return Response.json({ timeline: body.timeline.slice(0, 100) })
    }) as typeof fetch
    await expect(new TideGauges({ pool, fetch: cut }).levels('ticon/here', [T0])).rejects.toThrow('missing')
    expect((await pool.query('SELECT 1 FROM tide_levels')).rowCount).toBe(0)
  })

  it('weather stored while the gauges were out of reach gets its sea level later', async () => {
    const boat = await upsertBoat(pool, 'urn:mrn:signalk:uuid:00000000-0000-4000-8000-000000000001')
    const id = String((boat as { id?: unknown }).id ?? boat)
    const at = new Date(T0)
    await storeObservation(pool, id, at, HARBOUR.lat, HARBOUR.lon, reading(at, { seaLevel: null, seaLevelLater: true }), 'live')
    const { weather } = tidal([HERE])
    expect(await fillMarineHistory(pool, weather)).toMatchObject({ updated: 1 })
    expect((await pool.query('SELECT sea_level FROM weather_observations')).rows[0].sea_level).toBeCloseTo(1, 2)
  })
})

describe('the water at a place', () => {
  it('tells the IJsselmeer from the Wadden Sea', async () => {
    const lakes = new Lakes(SeascapeTiles.from(pool, new URL('./fixtures/seascape', import.meta.url).href))
    expect(await lakes.at(52.965, 5.15)).toBe('lake')
    expect(await lakes.at(53.1, 5.32)).toBe('sea')
    expect(await lakes.at(HARBOUR.lat, HARBOUR.lon)).toBe('sea')
    // no depth tile there: not known
    expect(await lakes.at(48, -5)).toBe('unknown')
  })
})
