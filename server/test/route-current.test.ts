import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool } from '../src/db.ts'
import { upsertBoat } from '../src/keys.ts'
import { currentAt, currentTimes, FAIR_S, lockBefore, MATTERS_S, STEP_MS } from '../src/planned/current.ts'
import { bestWindows, departures } from '../src/planned/departures.ts'
import { routeClock, type ClockOptions, type Stop } from '../src/planned/pace.ts'
import type { RoutePoint } from '../src/planned/weather.ts'
import { SimulatedWeather } from '../src/sim/fake-weather.ts'
import { KNOT } from '../src/tracks/params.ts'
import type { ForecastSeries, WaterCurrent, WeatherService } from '../src/weather/provider.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'
import { weatherValues } from './helpers/weather.ts'

const HOUR = 3_600_000
const NOW = Date.UTC(2026, 5, 21, 10)
const NM = 1852
const TIDE_H = 12.4
const speed = 5 * KNOT
const north = (nm: number): RoutePoint[] => Array.from({ length: nm + 1 }, (_, i) => ({ lat: 52 + i / 60, lon: 5, along: i * NM, bearing: 0 }))
/** A tide of `most` knots that flows north at its strongest `best` hours after NOW, from the point `first` on. */
const tide = (most: number, { best = 3, first = 0, hours = 168, ocean = (_h: number): boolean => false } = {}) => (points: RoutePoint[]): ForecastSeries => {
  const times = Array.from({ length: hours }, (_, h) => new Date(NOW + h * HOUR))
  return {
    times,
    points: points.map((_, p) => times.map((t, h) => {
      const v = most * KNOT * Math.cos((2 * Math.PI * (h - best)) / TIDE_H)
      const waterCurrent: WaterCurrent | null = p < first ? null : { drift: Math.abs(v), set: v < 0 ? Math.PI : 0, ...(ocean(h) ? { ocean: true } : {}) }
      return { ...weatherValues(t, { waterCurrent, windSpeed: 6, windDirection: Math.PI / 2 }), precipitation: null }
    })),
  }
}
const timesOf = (points: RoutePoint[], series: ForecastSeries, opts: Partial<ClockOptions> = {}, now = NOW) =>
  currentTimes(routeClock(points, series, { speed, reverse: false, ...opts }), now, series.times.at(-1)!.getTime())
const hour = (ms: number) => (ms - NOW) / HOUR
const lock = (nm: number): Stop => ({ along: nm * NM, kind: 'lock', seconds: 1200, ids: [`l${nm}`] })

describe('when the current is with the boat (pure, owner 2026-12-29)', () => {
  it('a window every tide, round the fastest departure; against it, how much longer', () => {
    const points = north(10)
    const c = timesOf(points, tide(2)(points))!
    // the passage is under way about 1.5 h: strongest half way
    const [first, second] = c.windows
    expect(hour((first!.from + first!.to) / 2)).toBeCloseTo(2.3, 0)
    expect((second!.from + second!.to - first!.from - first!.to) / 2 / HOUR).toBeCloseTo(TIDE_H, 0)
    for (const w of c.windows) for (let t = w.from; t <= w.to; t += STEP_MS) expect(currentAt(c, t)!.longer).toBeLessThanOrEqual(FAIR_S)
    const against = currentAt(c, NOW + 8.5 * HOUR)!
    expect(against.fair).toBe(false)
    expect(against.longer).toBeGreaterThan(HOUR / 1000)
    // the last quarter of a window counts, the next no more
    expect(currentAt(c, first!.to + STEP_MS - 1)!.fair).toBe(true)
    expect(currentAt(c, first!.to + STEP_MS)!.fair).toBe(false)
  })
  it('nothing where it makes less than 20 minutes, or without a current', () => {
    const points = north(10)
    expect(timesOf(points, tide(0.3)(points))).toBeNull()
    expect(timesOf(points, tide(0)(points))).toBeNull()
    expect(currentTimes(routeClock(points, null, { speed, reverse: false }), NOW, NOW + 100 * HOUR)).toBeNull()
    expect(MATTERS_S).toBe(1200)
  })
  it('now, some hours after the best time, is compared with the next tide, not with the turning one', () => {
    const points = north(10)
    const c = timesOf(points, tide(2, { best: -1.5 })(points))! // the best time to leave was 2 h ago
    expect(currentAt(c, NOW + HOUR)!.fair).toBe(false)
    expect(currentAt(c, NOW + HOUR)!.longer).toBeGreaterThan(MATTERS_S)
  })
  it('a route that is tidal only in part (Lelystad to Texel): the lake costs the same whenever, the lock is where the time counts', () => {
    const points = north(40)
    const series = tide(2, { first: 30 })(points)
    const stops = [lock(12), lock(29.5)]
    const c = timesOf(points, series, { stops })!
    const clock = routeClock(points, series, { speed, reverse: false, stops })
    expect(c.windows.length).toBeGreaterThan(10)
    const w = c.windows[1]!
    const before = lockBefore(points, series, stops, { reverse: false, from: 0 })!
    expect(before.ids).toEqual(['l29.5']) // not the one half way over the lake
    const there = (w.from + w.to) / 2 + clock.leave((w.from + w.to) / 2).at(before.along) * 1000
    // about the strongest current, half way through the 10 tidal miles
    const phase = (((hour(there) + 1 - 3) % TIDE_H) + TIDE_H) % TIDE_H
    expect(Math.min(phase, TIDE_H - phase)).toBeLessThan(1)
    // the other way the current comes first, and beside the lock the departure says it all
    expect(lockBefore(points, series, [lock(10.5)], { reverse: true, from: 0 })).toBeNull()
    expect(lockBefore(points, series, [lock(1)], { reverse: false, from: 28.5 * NM })).toBeNull()
  })
  it("the ocean model's current counts like the better ones, also past their end (owner, 2026-12-31); the pace says how much of the way", () => {
    const points = north(10)
    const known = timesOf(points, tide(2)(points))
    expect(timesOf(points, tide(2, { ocean: () => true })(points))).toEqual(known)
    const later = tide(2, { ocean: (h) => h > 48 })(points)
    expect(timesOf(points, later)).toEqual(known)
    const clock = routeClock(points, later, { speed, reverse: false })
    expect(clock.leave(NOW + 10 * HOUR).ocean).toBe(0)
    expect(clock.leave(NOW + 60 * HOUR).ocean).toBe(1)
  })
  it('waiting for a lock to be worked is not the current', () => {
    const points = north(10)
    const night: Stop = { ...lock(5), hours: [{ id: 'l5', windows: Array.from({ length: 8 }, (_, d) => ({ from: NOW + d * 24 * HOUR, to: NOW + (d * 24 + 10) * HOUR, call: false })) }] }
    expect(timesOf(points, tide(0.1)(points), { stops: [night] })).toBeNull()
  })
})

describe('departures with the current', () => {
  const points = north(10)
  const series = tide(2)(points)
  const c = timesOf(points, series)!
  const list = departures(points, series, { speed, reverse: false, now: NOW, current: (t) => currentAt(c, t) })
  const all = { daylightOnly: false, departDaylight: false, enoughWater: false }
  it('only those are suggested when asked for; the ranking stays', () => {
    const best = bestWindows(list, 3, { ...all, withCurrent: true })
    expect(best.length).toBeGreaterThan(0)
    for (const w of best) expect(currentAt(c, Date.parse(w.best))!.fair).toBe(true)
    expect(bestWindows(list, 1, all)[0]!.from).toBe(list[0]!.depart) // all alike: a run from the first hour
  })
  it('where it is not known they stay', () => {
    const unknown = list.map((d) => ({ ...d, current: null }))
    expect(bestWindows(unknown, 3, { ...all, withCurrent: true })).toEqual(bestWindows(unknown, 3, all))
  })
})

describe('GET …/routes/{routeId}/current', () => {
  let pool: Pool
  let url: string
  let close: () => Promise<void>
  let cookie: string
  let boatId: string
  let routeId: string
  const sim = new SimulatedWeather()
  /** The simulator's weather with a tide of 2 kn. */
  const weather = {
    source: 'simulated', current: sim.current.bind(sim), forecast: sim.forecast.bind(sim),
    series: async (p: Array<{ lat: number; lon: number }>, hours: number) => {
      const s = await sim.series(p, hours)
      return { ...s, points: s.points.map((row) => row.map((h, k) => h && { ...h, waterCurrent: { drift: Math.abs(2 * KNOT * Math.cos((2 * Math.PI * k) / TIDE_H)), set: Math.cos((2 * Math.PI * k) / TIDE_H) < 0 ? Math.PI : 0 } })) }
    },
  } as unknown as WeatherService
  const gpx = '<gpx version="1.1" creator="test"><rte><rtept lat="54.35" lon="10.15"/><rtept lat="54.65" lon="10.15"/></rte></gpx>'
  const ask = (path: 'current' | 'departures', query: Record<string, string> = {}, id = routeId, boat = boatId) =>
    call(url, `/api/v1/boats/{boatId}/routes/{routeId}/${path}`, { cookie, params: { boatId: boat, routeId: id }, query })
  beforeAll(async () => {
    pool = await testPool()
    const server = await startServer(pool, {}, false, undefined, { weather })
    url = server.url
    close = () => server.app.close()
  })
  afterAll(async () => {
    await close()
    await pool.end()
  })
  beforeEach(async () => {
    await resetData(pool)
    boatId = (await upsertBoat(pool, 'urn:mrn:signalk:uuid:eeeeeeee-0000-0000-0000-000000000039', 'Blue Haven')).id
    cookie = await login(url, pool)
    const res = await call(url, '/api/v1/boats/{boatId}/routes', { cookie, method: 'POST', params: { boatId }, body: gpx, headers: { 'content-type': 'application/octet-stream' } })
    routeId = (res.body as { routes: Array<{ route: { id: string } }> }).routes[0]!.route.id
  })

  it('the windows, and the best departures by them, as the contract says', async () => {
    const res = await ask('current')
    expect(res.status).toBe(200)
    const body = res.body as { from: string; longer: Array<number | null>; lock: unknown; windows: Array<{ from: string; to: string; atLock: unknown }> }
    expect(body.windows.length).toBeGreaterThan(8)
    expect(body).toMatchObject({ lock: null })
    expect(Math.max(...body.longer.map(Number))).toBeGreaterThan(HOUR / 1000)
    const inside = (iso: string) => body.windows.some((w) => iso >= w.from && Date.parse(iso) < Date.parse(w.to) + STEP_MS)
    const best = (await ask('departures', { daylight: 'false' })).body as { withCurrent: boolean; noneWithCurrent: boolean; best: Array<{ best: string }>; departures: Array<{ depart: string; current: { fair: boolean } | null }> }
    expect(best).toMatchObject({ withCurrent: true, noneWithCurrent: false })
    expect(best.best.every((w) => inside(w.best))).toBe(true)
    for (const d of best.departures) if (d.current) expect(d.current.fair).toBe(inside(d.depart))
    expect((await ask('departures', { withCurrent: 'false' })).body).toMatchObject({ withCurrent: false, noneWithCurrent: false })
  })
  it('400 for odd choices, 404 for unknown routes and other boats', async () => {
    expect((await ask('current', { speed: 'x' })).status).toBe(400)
    expect((await ask('departures', { withCurrent: 'x' })).status).toBe(400)
    expect((await ask('current', {}, '999999')).status).toBe(404)
    const other = await upsertBoat(pool, 'urn:mrn:signalk:uuid:eeeeeeee-0000-0000-0000-000000000040')
    expect((await ask('current', {}, routeId, other.id)).status).toBe(404)
  })
})
