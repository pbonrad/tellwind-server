import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool } from '../src/db.ts'
import { upsertBoat } from '../src/keys.ts'
import { OpenMeteo } from '../src/openmeteo.ts'
import {
  DEFAULT_PLANNING_SPEED,
  AFTER_HOURS,
  MARGIN_HOURS,
  MIN_SPACING,
  passage,
  ROUTE_POINTS,
  RouteForecasts,
  routePoints,
  between,
  type RouteWeatherValuesDto,
  lonBetween,
  SERIES_HOURS,
  type RoutePoint,
} from '../src/planned/weather.ts'
import { SimulatedWeather } from '../src/sim/fake-weather.ts'
import { haversine } from '../src/tracks/geo.ts'
import { KNOT } from '../src/tracks/params.ts'
import type { ForecastHour, ForecastSeries, WeatherService } from '../src/weather/provider.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'
import { weatherValues } from './helpers/weather.ts'

const HOUR = 3_600_000
const NOW = Date.UTC(2026, 5, 21, 10, 0)
const RAD = Math.PI / 180
const NM = 1852

/** Due north from 54° N, 10° E for `nm` nautical miles, as [lon, lat] (one minute of latitude ≈ 1 nm). */
const north = (nm: number, steps = 2) => Array.from({ length: steps }, (_, i) => [10, 54 + (nm / 60) * (i / (steps - 1))])

const hour = (at: Date, v: Partial<ForecastHour> = {}): ForecastHour => ({ ...weatherValues(at), precipitation: null, ...v })

/** A series of `hours` from NOW at each point, values from `at(point index, hour index)`. */
function series(points: RoutePoint[], hours: number, at: (p: number, h: number) => Partial<ForecastHour> = () => ({})): ForecastSeries {
  const times = Array.from({ length: hours }, (_, i) => new Date(NOW + i * HOUR))
  return { times, points: points.map((_, p) => times.map((t, h) => hour(t, at(p, h)))) }
}

describe('points along a route', () => {
  it('evenly spaced, at least a mile apart, first and last at the ends', () => {
    const pts = routePoints(north(10, 5))
    expect(pts).toHaveLength(11)
    expect(pts[0]).toMatchObject({ lat: 54, lon: 10, along: 0 })
    expect(pts.at(-1)!.lat).toBeCloseTo(54 + 10 / 60, 9)
    expect(pts[1]!.along).toBeCloseTo(pts.at(-1)!.along / 10, 6)
    expect(pts[1]!.along).toBeGreaterThanOrEqual(MIN_SPACING * 0.99)
    expect(pts.every((p) => Math.abs(p.bearing) < 1e-6 || Math.abs(p.bearing - 2 * Math.PI) < 1e-6)).toBe(true)
  })

  it('at most 50 on a long passage; scaled to the stored length; two on a short one', () => {
    const long = routePoints(north(300, 40), 560_000)
    expect(long).toHaveLength(ROUTE_POINTS)
    expect(long.at(-1)!.along).toBeCloseTo(560_000, 3)
    expect(routePoints(north(0.3))).toHaveLength(2)
  })

  it('a round trip: the way out and back are both covered', () => {
    const line = [
      [10, 54],
      [10, 54.1],
      [10, 54],
    ]
    const pts = routePoints(line)
    const middle = pts[Math.floor(pts.length / 2)]!
    expect(middle.lat).toBeCloseTo(54.1, 2)
    expect(pts.at(-1)!.lat).toBeCloseTo(54, 9)
    expect(pts.at(-1)!.bearing).toBeCloseTo(Math.PI, 6)
    expect(haversine(pts[0]!, pts.at(-1)!)).toBeLessThan(1)
  })

  it('across the 180° meridian the short way (0.18.1, QA review): through 180, not round the world', () => {
    const pts = routePoints([
      [179.5, -17],
      [-179.5, -17],
    ])
    expect(pts.length).toBeGreaterThan(2)
    expect(pts.every((p) => Math.abs(p.lon) >= 179.5 - 1e-9 && Math.abs(p.lon) <= 180)).toBe(true)
    const step = haversine(pts[0]!, pts[1]!)
    expect(pts.slice(1).every((p, i) => Math.abs(haversine(pts[i]!, p) - step) < 1)).toBe(true) // evenly apart, none a world away
    expect(pts[1]!.bearing).toBeCloseTo(Math.PI / 2, 1) // east
    expect(Math.abs(lonBetween(170, -170, 0.5))).toBe(180)
    expect(lonBetween(10.15, 10.52, 0)).toBe(10.15) // exact where it does not cross
    expect(lonBetween(-170, 170, 0.25)).toBeCloseTo(-175, 9)
    expect(lonBetween(10, 20, 0.5)).toBeCloseTo(15, 9)
  })
})

describe('the passage (pure)', () => {
  const pts = routePoints(north(10, 2))
  const length = pts.at(-1)!.along
  const speed = 5 * KNOT

  it('when the boat passes each point, and the forecast there then, between two hours', () => {
    // wind = point index + hour index / 100, so each value says where and when it came from
    const s = series(pts, 24, (p, h) => ({ windSpeed: p + h / 100 }))
    const p = passage(pts, s, { depart: new Date(NOW + 30 * 60_000), speed, reverse: false })
    expect(p.distance).toBeCloseTo(length, 6)
    expect(p.arrive.getTime()).toBeCloseTo(NOW + 30 * 60_000 + (length / speed) * 1000, -1)
    expect(p.points).toHaveLength(11)
    expect(p.points[0]).toMatchObject({ along: 0, ts: new Date(NOW + 30 * 60_000).toISOString() })
    // between the two hours around the passing time (0.18.1): 1 nm at 5 kn = 12 min, point 1 at 10:42, 0.7 of the way
    // from the 10:00 hour to the 11:00 one; its ts the nearer hour's
    const hoursIn = (x: { ts: string }) => (Date.parse(x.ts) - NOW) / HOUR
    expect(hoursIn(p.points[1]!)).toBeCloseTo(0.7, 1)
    expect(p.points[1]!.weather!.windSpeed).toBeCloseTo(1 + hoursIn(p.points[1]!) / 100, 6)
    expect(p.points[1]!.weather!.ts).toBe(new Date(NOW + HOUR).toISOString())
    for (const [k, x] of p.points.entries()) expect(x.weather!.windSpeed).toBeCloseTo(k + hoursIn(x) / 100, 6)
  })

  it('between two hours: amounts linearly, directions the short way round, the sky from the nearer (0.18.1)', () => {
    const v = (at: number, x: Partial<RouteWeatherValuesDto>): RouteWeatherValuesDto => ({
      ts: new Date(at).toISOString(), temperature: null, feelsLike: null, windSpeed: null, windDirection: null, windGust: null,
      precipitation: null, rain1h: null, conditionId: null, description: null, icon: null, visibility: null, waveHeight: null,
      waveDirection: null, wavePeriod: null, wavePeakPeriod: null, currentDrift: null, currentSet: null, seaLevel: null, ...x,
    })
    const a = v(NOW, { windSpeed: 4, windDirection: 350 * RAD, currentSet: 10 * RAD, conditionId: 800, icon: '01d', waveHeight: 1 })
    const b = v(NOW + HOUR, { windSpeed: 8, windDirection: 10 * RAD, currentSet: 350 * RAD, conditionId: 211, icon: '11d', waveHeight: null })
    const q = between(a, b, 0.25)
    expect(q.windSpeed).toBe(5)
    expect(q.windDirection! / RAD).toBeCloseTo(355, 9) // across north, not through south
    expect(q.currentSet! / RAD).toBeCloseTo(5, 9)
    expect(q).toMatchObject({ conditionId: 800, icon: '01d', ts: a.ts, waveHeight: 1 }) // the nearer hour's; a value one lacks: the nearer's
    expect(between(a, b, 0.5)).toMatchObject({ conditionId: 211, ts: b.ts, waveHeight: null })
    expect(between(a, b, 0.5).windDirection).toBeCloseTo(0, 9)
  })

  it('between two hours on a curve: through the hours, never past them, no corner (2026-12-26)', () => {
    const winds = [10, 6, 4, 9, 15, 15, 7, 8]
    const one = routePoints(north(0.3))
    const at = (h: number) =>
      passage(one, series(one, winds.length, (_, i) => ({ windSpeed: winds[i]! })), { depart: new Date(NOW + h * HOUR), speed, reverse: false }).points[0]!.weather!.windSpeed!
    winds.forEach((w, h) => expect(at(h)).toBeCloseTo(w, 9))
    for (let h = 0; h < winds.length - 1; h++)
      for (const f of [0.1, 0.25, 0.5, 0.75, 0.9]) {
        expect(at(h + f)).toBeGreaterThanOrEqual(Math.min(winds[h]!, winds[h + 1]!) - 1e-9)
        expect(at(h + f)).toBeLessThanOrEqual(Math.max(winds[h]!, winds[h + 1]!) + 1e-9)
      }
    // the same slope either side of an hour, flat at the low
    const e = 0.01
    for (const h of [1, 3]) expect((at(h) - at(h - e)) / e).toBeCloseTo((at(h + e) - at(h)) / e, 0)
    expect(Math.abs(at(2 + e) - at(2)) / e).toBeLessThan(0.3)
  })

  it('the other way: from the end, the points in the order sailed', () => {
    const s = series(pts, 24, (p) => ({ windSpeed: p }))
    const p = passage(pts, s, { depart: new Date(NOW), speed, reverse: true })
    expect(p.points[0]!.position.latitude).toBeCloseTo(54 + 10 / 60, 9)
    expect(p.points.map((x) => x.weather!.windSpeed)).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0])
    expect(p.timeline.find((x) => x.phase === 'passage')!.direction).toBeCloseTo(Math.PI, 6)
    for (const x of p.points) expect(x.direction).toBeCloseTo(Math.PI, 6) // each point too: south (0.17, the wind's angle)
  })

  it('no weather beyond the forecast', () => {
    const s = series(pts, 2)
    const p = passage(pts, s, { depart: new Date(NOW), speed, reverse: false })
    expect(p.points[0]!.weather).not.toBeNull()
    expect(p.points.at(-1)!.weather).toBeNull() // 12:00, the forecast ends at 11:00
  })

  it("alerts gusts from 26 kn, thunder and wind against tide by the rating's rules (0.18)", () => {
    const s = series(pts, 24, (p) =>
      p === 2
        ? { windGust: 26 * KNOT }
        : p === 3
          ? { windGust: 25.5 * KNOT } // the boat's moored setting (25 kn) is not used under way
          : p === 4
            ? { conditionId: 211 }
            : p === 6 // wind (16 kn) from 120°, the current flows towards 100°: against it, 1.6 kn
              ? { windSpeed: 16 * KNOT, windDirection: 120 * RAD, waterCurrent: { drift: 1.6 * KNOT, set: 100 * RAD } }
              : p === 7 // as strong a current against it, but only 0.8 kn (0.16 would have marked it)
                ? { windSpeed: 16 * KNOT, windDirection: 120 * RAD, waterCurrent: { drift: 0.8 * KNOT, set: 100 * RAD } }
                : p === 8 // with the current
                  ? { windSpeed: 16 * KNOT, windDirection: 300 * RAD, waterCurrent: { drift: 1.6 * KNOT, set: 100 * RAD } }
                  : {},
    )
    const p = passage(pts, s, { depart: new Date(NOW), speed, reverse: false })
    // the alerts' stretches (0.18.1: the points' own flags were dropped, nothing read them)
    const at = (kind: string) => p.rating.warnings.filter((w) => w.kind === kind).map((w) => [w.fromAlong, w.toAlong])
    const point = (i: number) => [p.points[i]!.along, p.points[i]!.along]
    expect(at('gusts')).toEqual([point(2)])
    expect(at('thunder')).toEqual([point(4)])
    expect(at('windAgainstTide')).toEqual([point(6)])
  })

  it("rates the passage: its level, each point's level and the alerts (0.18)", () => {
    // 12 kn everywhere (light, 2); 1.5 m waves at points 4–5 (moderate sea, 3); short chop at 5
    const s = series(pts, 24, (p) => ({
      windSpeed: 12 * KNOT,
      windDirection: 0, // from the north: on the nose, sailing north
      waves:
        p === 4 || p === 5
          ? { height: 1.5, direction: 0, period: 4, swellHeight: null, swellDirection: null, swellPeriod: null, peakPeriod: p === 5 ? 4.5 : 8 }
          : null,
    }))
    const p = passage(pts, s, { depart: new Date(NOW), speed, reverse: false })
    // 1.5 / 4.5² = 0.074 > 0.06 and not following: + 1
    expect(p.rating).toMatchObject({ level: 4, windLevel: 2, seaLevel: 3, broken: true, coveredUntil: null })
    expect(p.points.map((x) => x.level)).toEqual([2, 2, 2, 2, 3, 4, 2, 2, 2, 2, 2])
    expect(p.rating.warnings.map((w) => [w.kind, Math.round(w.fromAlong / NM), Math.round(w.toAlong / NM), w.counts])).toEqual([
      ['sea', 4, 5, true],
      ['shortChop', 5, 5, true],
      ['upwind', 0, 10, false], // on the nose all the way (2026-12-17): an alert, never the level
    ])
    expect(p.rating.warnings.map((w) => w.peak)).toEqual([1.5, 1.5, expect.closeTo(0, 1)])

    // the other way the wind is astern: the chop is following, an alert that does not count
    const back = passage(pts, s, { depart: new Date(NOW), speed, reverse: true })
    expect(back.rating).toMatchObject({ level: 3, broken: false })
    expect(back.rating.warnings.find((w) => w.kind === 'shortChop')).toMatchObject({ counts: false })
  })

  it('rates only what the forecast covers and says until when (0.18)', () => {
    const p = passage(pts, series(pts, 2, () => ({ windSpeed: 22 * KNOT })), { depart: new Date(NOW), speed, reverse: false })
    expect(p.rating.level).toBe(4)
    expect(p.rating.coveredUntil).toBe(p.points.filter((x) => x.weather).at(-1)!.ts)
    expect(p.points.at(-1)!.level).toBeNull()
    expect(p.rating.warnings[0]).toMatchObject({ kind: 'wind', counts: true, peak: 22 * KNOT })
    expect(passage(pts, series(pts, 0), { depart: new Date(NOW), speed, reverse: false }).rating).toMatchObject({ level: null, warnings: [] })
  })

  it('feels like, visibility, the peak period and the sea level with each hour (0.18)', () => {
    const s = series(pts, 24, () => ({
      feelsLike: 280,
      visibility: 1500,
      seaLevel: -0.3,
      waves: { height: 1, direction: 1, period: 4, swellHeight: null, swellDirection: null, swellPeriod: null, peakPeriod: 5.5 },
    }))
    const p = passage(pts, s, { depart: new Date(NOW), speed, reverse: false })
    expect(p.points[3]!.weather).toMatchObject({ feelsLike: 280, visibility: 1500, seaLevel: -0.3, wavePeriod: 4, wavePeakPeriod: 5.5 })
    expect(p.timeline[0]!.weather).toMatchObject({ feelsLike: 280, wavePeakPeriod: 5.5 })
    // no peak period (as the marine calls other than the route's give it): null
    expect(passage(pts, series(pts, 24), { depart: new Date(NOW), speed, reverse: false }).points[0]!.weather!.wavePeakPeriod).toBeNull()
  })

  it('high and low water around the departure and the arrival; none where the sea level hardly moves (0.18)', () => {
    // a semidiurnal tide of ±0.5 m at the start, high water at 3.105 h; ±0.1 m (no tide to speak of) at the end
    const tide = (amp: number) => (h: number) => amp * Math.sin((2 * Math.PI * h) / 12.42)
    const s = series(pts, 48, (p, h) => ({ seaLevel: (p === 0 ? tide(0.5) : tide(0.1))(h) }))
    const depart = new Date(NOW + 10 * HOUR)
    const p = passage(pts, s, { depart, speed, reverse: false })
    const { departure, arrival } = p.harbourTides
    // low water at 9.315 h before, high water at 15.525 h after
    expect(departure!.before).toMatchObject({ kind: 'low' })
    expect(Date.parse(departure!.before!.ts) - NOW).toBeCloseTo(9.315 * HOUR, -5)
    expect(departure!.before!.height).toBeCloseTo(-0.5, 1)
    expect(departure!.after).toMatchObject({ kind: 'high' })
    expect(Date.parse(departure!.after!.ts) - NOW).toBeCloseTo(15.525 * HOUR, -5)
    expect(arrival).toBeNull()

    // the other way: the end is where the boat sets out, the start where it arrives
    const back = passage(pts, s, { depart, speed, reverse: true })
    expect(back.harbourTides.departure).toBeNull()
    expect(back.harbourTides.arrival!.before!.kind).toBe('low')
    // no sea level at all (land, lakes): none
    expect(passage(pts, series(pts, 48), { depart, speed, reverse: false }).harbourTides).toEqual({ departure: null, arrival: null })
  })

  it('a timeline from hours before departure to hours after arrival, within the forecast', () => {
    const s = series(pts, SERIES_HOURS, (p) => ({ windSpeed: p }))
    const depart = new Date(NOW + 10 * HOUR)
    const p = passage(pts, s, { depart, speed, reverse: false })
    const t = p.timeline
    expect(t[0]).toMatchObject({ ts: new Date(NOW + (10 - MARGIN_HOURS) * HOUR).toISOString(), phase: 'before', along: 0 })
    expect(t[0]!.weather!.windSpeed).toBe(0) // at the start
    // the full hours, and the arrival itself (seconds after 12:00: the route is a little over 10 nm)
    const hourly = (x: { ts: string }) => Date.parse(x.ts) % HOUR === 0 || x.ts === p.arrive.toISOString()
    expect(t.filter((x) => x.phase === 'passage' && hourly(x)).map((x) => x.ts)).toEqual([
      ...[10, 11, 12].map((h) => new Date(NOW + h * HOUR).toISOString()),
      p.arrive.toISOString(),
    ])
    // and each point's passing time with that point's weather (0.18.1: a short stretch between two hours is drawn)
    for (const q of p.points.slice(1, -1)) {
      const x = t.find((y) => y.ts === q.ts)!
      expect(x.weather).toEqual(q.weather)
      expect(x.along).toBeCloseTo(q.along, 1)
    }
    expect(t.map((x) => x.ts)).toEqual([...t.map((x) => x.ts)].sort())
    const at11 = t.find((x) => x.ts === new Date(NOW + 11 * HOUR).toISOString())!
    expect(at11.along).toBeCloseTo(5 * NM, 0)
    expect(at11.position.latitude).toBeCloseTo(54 + 5 / 60, 3)
    expect(t.at(-1)).toMatchObject({ phase: 'after', along: p.distance })
    expect(t.at(-1)!.weather!.windSpeed).toBe(10) // at the end
    expect(t.at(-1)!.ts).toBe(new Date(NOW + (13 + AFTER_HOURS) * HOUR).toISOString())
    // departing now: no hours before the forecast's first
    expect(passage(pts, s, { depart: new Date(NOW), speed, reverse: false }).timeline[0]!.ts).toBe(new Date(NOW).toISOString())
  })

  it('a full hour between two points: the weather between theirs, no jump to the nearer (2026-12-26)', () => {
    const depart = new Date(NOW + 10 * HOUR + 20 * 60_000) // 10:20: at 11:00 3.33 nm along, between points 3 and 4
    const at11 = (s: ForecastSeries) => passage(pts, s, { depart, speed, reverse: false }).timeline.find((x) => x.ts === new Date(NOW + 11 * HOUR).toISOString())!
    const x = at11(series(pts, SERIES_HOURS, (p) => ({ windSpeed: p, conditionId: 800 + p })))
    const share = (x.along / length) * 10
    expect(share).toBeCloseTo(3.33, 1)
    expect(x.weather!.windSpeed).toBeCloseTo(share, 6)
    expect(x.weather!.conditionId).toBe(803) // the sky the nearer point's
    // one of the two without a forecast: the nearer point's as it is, never an invented value
    const s = series(pts, SERIES_HOURS, (p) => ({ windSpeed: p }))
    s.points[4] = s.points[4]!.map(() => null)
    expect(at11(s).weather!.windSpeed).toBe(3)
  })

  it('the departure and arrival themselves between two full hours (0.17)', () => {
    const s = series(pts, SERIES_HOURS, (p) => ({ windSpeed: p }))
    const depart = new Date(NOW + 10 * HOUR + 20 * 60_000) // 10:20, 2 h at 5 kn: arrival 12:20
    const p = passage(pts, s, { depart, speed, reverse: false })
    const t = p.timeline
    const at = (d: Date) => t.find((x) => x.ts === d.toISOString())
    expect(at(depart)).toMatchObject({ phase: 'passage', along: 0 })
    expect(at(p.arrive)).toMatchObject({ phase: 'passage' })
    expect(at(p.arrive)!.along).toBeCloseTo(p.distance, 3)
    expect(t.map((x) => x.ts)).toEqual([...t.map((x) => x.ts)].sort()) // in time order
    const passing = new Set(p.points.map((q) => q.ts).filter((ts) => ts !== depart.toISOString() && ts !== p.arrive.toISOString()))
    expect(t.filter((x) => x.phase === 'passage' && !passing.has(x.ts)).map((x) => x.ts)).toEqual([
      depart.toISOString(),
      new Date(NOW + 11 * HOUR).toISOString(),
      new Date(NOW + 12 * HOUR).toISOString(),
      p.arrive.toISOString(),
    ])
  })

  it('from between two points (0.28, under way): the first point is the boat, either way', () => {
    const s = series(pts, 24, (p) => ({ windSpeed: p }))
    const step = length / 10
    const p = passage(pts, s, { depart: new Date(NOW), speed, reverse: false, from: 3.3 * step })
    expect(p.points).toHaveLength(8) // the boat, then 4 … 10
    expect(p.points[0]).toMatchObject({ along: 0, weather: { windSpeed: 3 } }) // the nearer point's forecast
    expect(p.points[0]!.position.latitude).toBeCloseTo(54 + 3.3 / 60, 6)
    expect(p.points[1]!.along).toBeCloseTo(0.7 * step, 3)
    expect(p.timeline[0]!.position.latitude).toBeCloseTo(54 + 3.3 / 60, 6)
    const back = passage(pts, s, { depart: new Date(NOW), speed, reverse: true, from: 3.3 * step })
    expect(back.points).toHaveLength(8) // the boat, then 6 … 0
    expect(back.points[0]!.position.latitude).toBeCloseTo(54 + 6.7 / 60, 6)
    expect(back.points.map((x) => x.weather!.windSpeed)).toEqual([7, 6, 5, 4, 3, 2, 1, 0])
    expect(back.distance).toBeCloseTo(6.7 * step, 3)
  })

  it('from a point along the way', () => {
    const s = series(pts, 24)
    const p = passage(pts, s, { depart: new Date(NOW), speed, reverse: false, from: length / 2 })
    expect(p.points).toHaveLength(6)
    expect(p.distance).toBeCloseTo(length / 2, 6)
  })
})

describe('forecasts along routes (cache)', () => {
  function counting() {
    const sim = new SimulatedWeather(() => new Date(NOW))
    const service = {
      source: 'simulated' as const,
      calls: 0,
      fail: false,
      async series(points: Array<{ lat: number; lon: number }>, hours: number) {
        service.calls++
        if (service.fail) throw new Error('Open-Meteo forecast failed: HTTP 500')
        return sim.series(points, hours)
      },
    }
    return service
  }

  it('one fetch per route and hour; failures are not kept', async () => {
    let now = NOW + 5 * 60_000
    const service = counting()
    const cache = new RouteForecasts(service, () => now)
    const pts = routePoints(north(10))
    const f = await cache.forecast(pts)
    expect(f.series.times).toHaveLength(SERIES_HOURS)
    expect(f.series.points).toHaveLength(pts.length)
    await cache.forecast(routePoints(north(10)))
    expect(service.calls).toBe(1)
    now += 60 * 60_000 // the next hour
    await cache.forecast(pts)
    expect(service.calls).toBe(2)
    service.fail = true
    now += 60 * 60_000
    await expect(cache.forecast(pts)).rejects.toThrow(/HTTP 500/)
    service.fail = false
    await cache.forecast(pts)
    expect(service.calls).toBe(4)
  })
})

describe('Open-Meteo series', () => {
  it('forecast and marine data in chunks of 50; a failing marine request leaves out only the sea', async () => {
    const asked: Array<{ host: string; n: number }> = []
    const fetch = (async (url: URL) => {
      const n = url.searchParams.get('latitude')!.split(',').length
      asked.push({ host: url.hostname, n })
      if (url.hostname.startsWith('marine')) return new Response(JSON.stringify({ reason: 'down' }), { status: 500 })
      const time = [NOW / 1000, NOW / 1000 + 3600]
      const one = { hourly: { time, wind_speed_10m: [5, 6], wind_gusts_10m: [8, 9], precipitation_probability: [10, 80], weather_code: [3, 95], is_day: [1, 1] } }
      return new Response(JSON.stringify(n === 1 ? one : Array.from({ length: n }, () => one)))
    }) as unknown as typeof globalThis.fetch
    const om = new OpenMeteo({ fetch })
    const points = Array.from({ length: 60 }, (_, i) => ({ lat: 54 + i / 100, lon: 10 }))
    const s = await om.series(points, 2)
    expect(asked.filter((a) => a.host.startsWith('api')).map((a) => a.n)).toEqual([50, 10])
    expect(s.times.map((t) => t.getTime())).toEqual([NOW, NOW + HOUR])
    expect(s.points).toHaveLength(60)
    expect(s.points[59]![1]).toMatchObject({ windSpeed: 6, windGust: 9, precipitation: 0.8, conditionId: 211, waves: null, waterCurrent: null })
  })
})

describe('Open-Meteo series: the peak period (0.18)', () => {
  it('the route asks the marine model for the peak period as well', async () => {
    const asked: URL[] = []
    const fetch = (async (url: URL) => {
      asked.push(url)
      const time = [NOW / 1000]
      const body = url.hostname.startsWith('marine')
        ? { hourly: { time, wave_height: [1.2], wave_period: [4], wave_peak_period: [5.6], sea_level_height_msl: [0.4] } }
        : { hourly: { time, wind_speed_10m: [5], apparent_temperature: [12], visibility: [900], is_day: [1] } }
      return new Response(JSON.stringify(body))
    }) as unknown as typeof globalThis.fetch
    const s = await new OpenMeteo({ fetch }).series([{ lat: 54, lon: 10 }], 1)
    expect(asked.find((u) => u.hostname.startsWith('marine'))!.searchParams.get('hourly')).toContain('wave_peak_period')
    expect(s.points[0]![0]).toMatchObject({ visibility: 900, seaLevel: 0.4, waves: { height: 1.2, period: 4, peakPeriod: 5.6 } })
    expect(s.points[0]![0]!.feelsLike).toBeCloseTo(285.15, 6)
  })
})

describe('GET …/routes/{routeId}/weather', () => {
  const BOAT = 'urn:mrn:signalk:uuid:eeeeeeee-0000-0000-0000-000000000016'
  let pool: Pool
  let url: string
  let bare: { url: string; close: () => Promise<void> }
  let close: () => Promise<void>
  let cookie: string
  let boatId: string
  let routeId: string
  const gpx = `<gpx version="1.1" creator="test"><rte><rtept lat="54.35" lon="10.15"/><rtept lat="54.5" lon="10.3"/><rtept lat="54.85" lon="10.52"/></rte></gpx>`
  const ask = (query: Record<string, string> = {}, base = url, c = cookie, id = routeId) =>
    call(base, '/api/v1/boats/{boatId}/routes/{routeId}/weather', { cookie: c, params: { boatId, routeId: id }, query })

  beforeAll(async () => {
    pool = await testPool()
    const server = await startServer(pool, {}, false, undefined, { weather: new SimulatedWeather() })
    url = server.url
    close = () => server.app.close()
    const b = await startServer(pool)
    bare = { url: b.url, close: () => b.app.close() }
  })
  afterAll(async () => {
    await close()
    await bare.close()
    await pool.end()
  })
  beforeEach(async () => {
    await resetData(pool)
    boatId = (await upsertBoat(pool, BOAT, 'Blue Haven')).id
    cookie = await login(url, pool)
    const res = await call(url, '/api/v1/boats/{boatId}/routes', { cookie, method: 'POST', params: { boatId }, body: gpx, headers: { 'content-type': 'application/octet-stream' } })
    routeId = (res.body as { routes: Array<{ route: { id: string } }> }).routes[0]!.route.id
  })

  it("now at the boat's planning speed (5 kn while unset), points and a timeline, as the contract says", async () => {
    const res = await ask()
    expect(res.status).toBe(200)
    const body = res.body as any
    expect(body).toMatchObject({ reverse: false, speed: DEFAULT_PLANNING_SPEED, simulated: true, settings: { gustKn: 26, thunder: true } })
    expect(body.rating.level).toEqual(expect.any(Number))
    expect(body.points.every((p: any) => p.level >= 1 && p.level <= 5)).toBe(true)
    expect(body.points.length).toBeGreaterThan(20)
    expect(body.points[0].position).toEqual({ latitude: 54.35, longitude: 10.15 })
    expect(body.points.every((p: any) => p.weather !== null)).toBe(true)
    expect(Date.parse(body.arrive) - Date.parse(body.depart)).toBeCloseTo((body.distance / DEFAULT_PLANNING_SPEED + body.pace.current) * 1000, -4)
    // the simulator has a current everywhere (0.37); the locks and bridges are not looked up yet
    expect(body.pace).toMatchObject({ current: expect.any(Number), currentKnown: 1, currentRough: false, locks: { count: 0, seconds: 0 }, stops: [], way: 'pending', airHeight: false })
    expect(body.pace.current).not.toBe(0)
    // the simulator's tide (±0.4 m, 0.18): high and low water at both harbours
    expect(body.harbourTides.departure.before ?? body.harbourTides.departure.after).toMatchObject({ kind: expect.stringMatching(/^(high|low)$/) })
    expect(body.harbourTides.arrival).not.toBeNull()
    expect(body.points[0].weather).toMatchObject({ seaLevel: expect.any(Number), wavePeakPeriod: expect.any(Number) })

    await call(url, '/api/v1/boats/{boatId}/details', { cookie, method: 'PATCH', params: { boatId }, body: { planningSpeed: 3 } })
    expect(((await ask()).body as any).speed).toBe(3)
    const reverse = (await ask({ reverse: 'true', speed: '4', depart: new Date(Date.now() + 24 * HOUR).toISOString() })).body as any
    expect(reverse).toMatchObject({ reverse: true, speed: 4 })
    expect(reverse.points[0].position).toEqual({ latitude: 54.85, longitude: 10.52 })
    expect(reverse.timeline[0].phase).toBe('before')
  })

  it('400 for odd choices, 404 for unknown routes and boats, crew may look', async () => {
    const odd: Array<Record<string, string>> = [{ speed: '0.1' }, { speed: 'x' }, { reverse: 'yes' }, { depart: 'soon' }, { depart: new Date(Date.now() - 3 * HOUR).toISOString() }, { depart: new Date(Date.now() + 9 * 86_400_000).toISOString() }]
    for (const q of odd) {
      expect((await ask(q)).status, JSON.stringify(q)).toBe(400)
    }
    expect((await ask({}, url, cookie, '999999')).status).toBe(404)
    const other = await upsertBoat(pool, `${BOAT}ff`)
    expect((await call(url, '/api/v1/boats/{boatId}/routes/{routeId}/weather', { cookie, params: { boatId: other.id, routeId } })).status).toBe(404)
  })

  it('from a place along the route (0.28): only the rest of the way, no hours before; past the end it is there already', async () => {
    const whole = (await ask()).body as any
    const half = (await ask({ from: String(whole.distance / 2) })).body as any
    expect(half.from).toBeCloseTo(whole.distance / 2, 3)
    expect(half.distance).toBeCloseTo(whole.distance / 2, 3)
    expect(half.points[0].along).toBe(0)
    expect(half.timeline.some((s: any) => s.phase === 'before')).toBe(false)
    expect(Date.parse(half.arrive) - Date.parse(half.depart)).toBeCloseTo((half.distance / DEFAULT_PLANNING_SPEED + half.pace.current) * 1000, -4)
    const past = await ask({ from: '99999999' })
    expect(past.status).toBe(200)
    expect((past.body as any).arrive).toBe((past.body as any).depart)
    for (const from of ['-1', 'x']) expect((await ask({ from })).status, from).toBe(400)
  })

  it('locks and bridges take time (0.37): in the arrival, the departures and the way back', async () => {
    const before = (await ask()).body as any
    const at = async (kind: string, distance: number, details: object) => (await pool.query<{ id: string }>(
      `INSERT INTO route_features (route_id, kind, name, position, distance_m, details) VALUES ($1, $2, 'Here', ST_GeogFromText('POINT(10.3 54.5)'), $3, $4) RETURNING id::text`, [routeId, kind, distance, JSON.stringify(details)])).rows[0]!.id
    const lock = await at('lock', 10_000, {})
    const beside = await at('bridge', 10_200, { opens: true, clearance: 3 })
    await at('bridge', 20_000, { opens: true, clearance: 3 })
    await at('bridge', 21_000, { opens: false, clearance: 30 })
    await pool.query('UPDATE planned_routes SET features_checked_at = now()')
    // without an air height no bridge counts
    expect(((await ask()).body as any).pace).toMatchObject({ way: 'ready', airHeight: false, locks: { count: 1, seconds: 1200 }, bridges: { count: 0, seconds: 0 } })
    await call(url, '/api/v1/boats/{boatId}/details', { cookie, method: 'PATCH', params: { boatId }, body: { airHeight: 17 } })
    const body = (await ask()).body as any
    expect(body.pace).toMatchObject({ airHeight: true, locks: { count: 1, seconds: 1200 }, bridges: { count: 1, seconds: 600 }, stops: [{ kind: 'lock', ids: [lock, beside] }, { kind: 'bridge' }] })
    expect(body.pace.stops[0].along).toBeCloseTo(10_000, 0)
    expect(Date.parse(body.arrive) - Date.parse(body.depart)).toBeCloseTo((body.distance / DEFAULT_PLANNING_SPEED + body.pace.current + 1800) * 1000, -4)
    expect(Date.parse(body.arrive)).toBeGreaterThan(Date.parse(before.arrive) + 20 * 60_000)
    const list = (await call(url, '/api/v1/boats/{boatId}/routes/{routeId}/departures', { cookie, params: { boatId, routeId } })).body as any
    const depart = list.departures[5].depart
    expect(((await ask({ depart })).body as any).arrive).toBe(list.departures[5].arrive)
    expect(((await ask({ reverse: 'true' })).body as any).pace.stops.map((s: any) => s.kind)).toEqual(['bridge', 'lock'])
  })

  it('past the forecast: its own code and the forecast\'s end (0.18.1)', async () => {
    const res = await ask({ depart: new Date(Date.now() + 9 * 86_400_000).toISOString() })
    expect(res.status).toBe(400)
    const body = res.body as { error: string; forecastEnd: string }
    expect(body.error).toBe('beyond_forecast')
    const end = Date.parse(body.forecastEnd)
    expect(end).toBeGreaterThan(Date.now() + 6 * 86_400_000)
    expect(end % HOUR).toBe(0) // the last forecast hour
    expect(((await ask({ depart: new Date(Date.now() - 3 * HOUR).toISOString() })).body as { error: string }).error).toBe('bad_request')
  })

  it('a departure before the forecast\'s first hour starts at that hour (0.18.1)', async () => {
    // a forecast that begins two hours from now
    const ahead = await startServer(pool, {}, false, undefined, { weather: new SimulatedWeather(() => new Date(Date.now() + 2 * HOUR)) })
    try {
      const first = Math.floor((Date.now() + 2 * HOUR) / HOUR) * HOUR
      const res = await ask({}, ahead.url)
      expect(res.status).toBe(200)
      const body = res.body as { depart: string; rating: { coveredUntil: string | null } }
      expect(Date.parse(body.depart)).toBe(first)
      expect(body.rating.coveredUntil).toBeNull() // the whole passage is rated
    } finally {
      await ahead.app.close()
    }
  })

  /** A server whose forecast is `at(hours from the first forecast hour)` at every point, `hours` long from the current hour. */
  async function fixedServer(hours: number, at: (h: number, t: Date) => Partial<ForecastHour>) {
    const service = {
      source: 'simulated' as const,
      series: async (p: Array<{ lat: number; lon: number }>): Promise<ForecastSeries> => {
        const first = Math.floor(Date.now() / HOUR) * HOUR
        const times = Array.from({ length: hours }, (_, i) => new Date(first + i * HOUR))
        return { times, points: p.map(() => times.map((t, h) => hour(t, at(h, t)))) }
      },
    }
    return startServer(pool, {}, false, undefined, { weather: service as unknown as WeatherService })
  }

  it('every alert kind, as the contract says (0.18.1, QA review): thunder and a dark arrival without a peak', async () => {
    // depart at 18:00 UTC, at least an hour ahead: 54° N is dark at the arrival ≈ 01:00 UTC any time of year
    let depart = Math.floor(Date.now() / 86_400_000) * 86_400_000 + 18 * HOUR
    if (depart < Date.now() + HOUR) depart += 86_400_000
    const north = 0 // the route sails north-north-east: wind from the north is on the bow (chop not following)
    const values = (k: number): Partial<ForecastHour> => {
      const kn = (x: number) => x * KNOT
      const calm: Partial<ForecastHour> = { windSpeed: kn(8), windDirection: north, waves: { height: 0.3, direction: north, period: 3, peakPeriod: 4, swellHeight: null, swellDirection: null, swellPeriod: null } }
      switch (k) {
        case 0: // strong wind with gusts
          return { ...calm, windSpeed: kn(24), windGust: kn(30) }
        case 1: // a moderate sea, short and steep: 1.5 m / 4² = 0.094
          return { ...calm, windSpeed: kn(12), waves: { ...calm.waves!, height: 1.5, period: 3.5, peakPeriod: 4 } }
        case 2: // thunder with heavy rain
          return { ...calm, conditionId: 211, rain1h: 6 }
        case 3: // poor visibility
          return { ...calm, visibility: 900 }
        case 4: // 16 kn from the north over 1.2 kn flowing north
          return { ...calm, windSpeed: kn(16), waterCurrent: { drift: kn(1.2), set: north } }
        case 5: // too little wind to sail (2026-12-17)
        case 6:
          return { ...calm, windSpeed: kn(3) }
        default:
          return calm
      }
    }
    const first = Math.floor(Date.now() / HOUR) * HOUR
    const fixed = await fixedServer(SERIES_HOURS, (h) => values(h - (depart - first) / HOUR))
    try {
      const res = await ask({ depart: new Date(depart).toISOString() }, fixed.url) // checked against the contract by call()
      expect(res.status).toBe(200)
      const { rating, arrive } = res.body as { rating: { level: number; broken: boolean; warnings: any[] }; arrive: string }
      expect(Date.parse(arrive) - depart).toBeGreaterThan(5 * HOUR)
      const kinds = rating.warnings.map((w) => w.kind)
      expect(new Set(kinds)).toEqual(new Set(['wind', 'sea', 'windAgainstTide', 'shortChop', 'gusts', 'thunder', 'rain', 'visibility', 'darkArrival', 'upwind', 'lightWind']))
      // the ones that count first, then thunder, a beat, gusts, too little wind, rain, visibility, darkness
      expect(kinds.slice(4)).toEqual(['thunder', 'upwind', 'gusts', 'lightWind', 'rain', 'visibility', 'darkArrival'])
      expect(rating.warnings.slice(0, 4).every((w) => w.counts)).toBe(true)
      const by = Object.fromEntries(rating.warnings.map((w) => [w.kind, w]))
      expect(by.thunder).toMatchObject({ peak: null, counts: false })
      expect(by.darkArrival).toMatchObject({ peak: null, from: arrive, to: arrive })
      expect(Date.parse(by.darkArrival.peakAt)).toBeLessThan(Date.parse(arrive)) // the sunset before it
      // the points are passed between the hours, so the peaks lie between the hours' values (0.18.1)
      const within = (x: number, lo: number, hi: number) => expect(x >= lo - 1e-9 && x <= hi + 1e-9, `${x} in ${lo}…${hi}`).toBe(true)
      within(by.gusts.peak, 26 * KNOT, 30 * KNOT)
      within(by.gusts.wind, 8 * KNOT, 24 * KNOT)
      within(by.visibility.peak, 900, 1852)
      within(by.sea.peak, 1.25, 1.5)
      within(by.windAgainstTide.peak, 1 * KNOT, 1.2 * KNOT)
      for (const w of rating.warnings) expect(w.fromAlong).toBeLessThanOrEqual(w.toAlong)
      expect(rating.broken).toBe(true)
      // 24 kn = level 4; the broken sea is at 12 / 16 kn and 1.5 m, so it raises those stretches to 3, not the passage
      expect(rating.level).toBe(4)
    } finally {
      await fixed.app.close()
    }
  })

  it('a forecast that ends before the arrival: rated up to its end, the rest without weather (0.18.1)', async () => {
    const fixed = await fixedServer(3, () => ({ windSpeed: 10 * KNOT, windDirection: 0 }))
    try {
      const res = await ask({}, fixed.url)
      expect(res.status).toBe(200)
      const body = res.body as any
      expect(Date.parse(body.forecastEnd)).toBe(Math.floor(Date.now() / HOUR) * HOUR + 2 * HOUR)
      expect(Date.parse(body.arrive)).toBeGreaterThan(Date.parse(body.forecastEnd) + HOUR)
      expect(body.points[0].weather).not.toBeNull()
      expect(body.points.at(-1).weather).toBeNull()
      expect(body.points.at(-1).level).toBeNull()
      expect(Date.parse(body.rating.coveredUntil)).toBeLessThanOrEqual(Date.parse(body.forecastEnd) + HOUR / 2)
      expect(body.rating.level).toBe(1)
      expect(body.timeline.every((s: any) => Date.parse(s.ts) <= Date.parse(body.forecastEnd))).toBe(true)
    } finally {
      await fixed.app.close()
    }
  })

  it('503 without a weather service', async () => {
    const c = await login(bare.url, pool)
    const res = await ask({}, bare.url, c)
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('60')
  })

  it('another speed, direction or departure costs no new call; at most 30 a minute per user', async () => {
    const sim = new SimulatedWeather()
    let calls = 0
    const service = { source: 'simulated' as const, series: (p: Array<{ lat: number; lon: number }>, h: number) => (calls++, sim.series(p, h)) }
    const counted = await startServer(pool, {}, false, undefined, { weather: { ...sim, current: sim.current.bind(sim), forecast: sim.forecast.bind(sim), ...service } as unknown as WeatherService })
    try {
      const c = await login(counted.url, pool)
      const q = (query: Record<string, string>) => ask(query, counted.url, c)
      expect((await q({})).status).toBe(200)
      expect((await q({ speed: '2' })).status).toBe(200)
      expect((await q({ reverse: 'true' })).status).toBe(200)
      expect(calls).toBe(1)
      for (let i = 3; i < 30; i++) expect((await q({})).status).toBe(200)
      const res = await q({})
      expect(res.status).toBe(429)
      expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0)
    } finally {
      await counted.app.close()
    }
  })
})
