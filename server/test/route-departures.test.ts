import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool } from '../src/db.ts'
import { upsertBoat } from '../src/keys.ts'
import { bestWindows, compareDepartures, departures, sailingOf, suggestable, type DepartureDto } from '../src/planned/departures.ts'
import { DEFAULT_PLANNING_SPEED, passage, routePoints, type RoutePoint } from '../src/planned/weather.ts'
import { SimulatedWeather } from '../src/sim/fake-weather.ts'
import { KNOT } from '../src/tracks/params.ts'
import type { ForecastHour, ForecastSeries, WeatherService } from '../src/weather/provider.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'
import { weatherValues } from './helpers/weather.ts'

const HOUR = 3_600_000
const NOW = Date.UTC(2026, 5, 21, 10, 0) // midsummer: at 54° N sunset ≈ 19:50 UTC, dark from ≈ 20:50 UTC
const NM = 1852

/** Due north from 54° N, 10° E for `nm` nautical miles, as [lon, lat]. */
const north = (nm: number) => [
  [10, 54],
  [10, 54 + nm / 60],
]

/** `hours` from NOW, the same at every point: `at(hour index)`. */
function series(points: RoutePoint[], hours: number, at: (h: number) => Partial<ForecastHour>): ForecastSeries {
  const times = Array.from({ length: hours }, (_, i) => new Date(NOW + i * HOUR))
  return { times, points: points.map(() => times.map((t, h) => ({ ...weatherValues(t), precipitation: null, ...at(h) }))) }
}

const dep = (h: number, v: Partial<DepartureDto> = {}): DepartureDto => ({
  depart: new Date(NOW + h * HOUR).toISOString(),
  arrive: new Date(NOW + (h + 2) * HOUR).toISOString(),
  level: 1,
  dark: 'day',
  departDark: false,
  broken: false,
  upwind: 0,
  lightWind: 0,
  goodWind: 0,
  sailing: 'ideal',
  sails: 1,
  covered: true,
  ...v,
})

describe('ranking departures (pure)', () => {
  it('the group first, then a broken sea, then the most of the way sailed, then earlier; never the light (owner\'s decision 2026-12-19: the filters decide it)', () => {
    const sorted = (xs: DepartureDto[]) => [...xs].sort(compareDepartures).map((d) => (Date.parse(d.depart) - NOW) / HOUR)
    expect(sorted([dep(0, { level: 3 }), dep(1, { level: 2, dark: 'dark', broken: true, upwind: 9 * NM, sails: 0.1 })])).toEqual([1, 0])
    expect(sorted([dep(0, { dark: 'dark' }), dep(1, { dark: 'sunset', broken: true }), dep(2, { broken: true })])).toEqual([0, 1, 2])
    expect(sorted([dep(0, { dark: 'dark', departDark: true }), dep(1)])).toEqual([0, 1])
    expect(sorted([dep(0, { broken: true }), dep(1, { upwind: 20 * NM, lightWind: 5 * NM, sails: 0.5 })])).toEqual([1, 0])
    expect(sorted([dep(0, { upwind: 3 * NM, sails: 0.7 }), dep(1, { lightWind: 2 * NM, sails: 0.8 }), dep(2)])).toEqual([2, 1, 0])
    expect(sorted([dep(3), dep(1), dep(2)])).toEqual([1, 2, 3])
    expect(sorted([dep(0, { level: null }), dep(1, { level: 5 })])).toEqual([1, 0])
    // Easy and Light count the same (a sailor prefers force 4), the arrival's light not at all: the earlier
    expect(sorted([dep(0, { level: 1, dark: 'sunset' }), dep(1, { level: 2 })])).toEqual([0, 1])
  })

  it('Easy and Light first, then Sustained and harder; within them the sail (owner\'s decisions 2026-12-19)', () => {
    const sorted = (xs: DepartureDto[]) => [...xs].sort(compareDepartures).map((d) => (Date.parse(d.depart) - NOW) / HOUR)
    expect(
      sorted([
        dep(0, { level: 3 }),
        dep(1, { level: 1, sailing: 'poor' }),
        dep(2, { level: 2, dark: 'dark' }),
        dep(3, { level: 1 }),
        dep(4, { level: 2, sailing: 'poor', broken: true }),
        dep(5, { level: 3, sailing: 'poor' }),
        dep(6, { level: 4 }),
        dep(7, { level: 1, sailing: 'sailable' }),
        dep(8, { level: 2, sailing: 'sailable', dark: 'sunset' }),
      ]),
    ).toEqual([2, 3, 7, 8, 1, 4, 0, 5, 6])
    // windows split where the sailing changes
    expect(bestWindows([dep(0), dep(1, { sailing: 'sailable' }), dep(2, { sailing: 'poor' })], 5)).toHaveLength(3)
  })

  it('"Arrive in daylight": only those are suggested (the default); off, the others too', () => {
    const list = [dep(0, { sailing: 'sailable' }), dep(1, { dark: 'sunset' }), dep(2, { dark: 'dark' }), dep(3, { sailing: 'sailable' })]
    const at = (h: number) => new Date(NOW + h * HOUR).toISOString()
    expect(bestWindows(list, 5)).toEqual([
      { from: at(0), to: at(0), best: at(0) },
      { from: at(3), to: at(3), best: at(3) }, // the hours after sunset between them split the run
    ])
    expect(bestWindows(list, 5, { daylightOnly: true, departDaylight: false })).toEqual(bestWindows(list, 5))
    expect(bestWindows(list, 1, { daylightOnly: false, departDaylight: false })).toEqual([{ from: at(1), to: at(2), best: at(1) }]) // a good wind first; after sunset and after dark in one window
    expect(suggestable(dep(0, { dark: 'sunset' }))).toBe(false)
    expect(suggestable(dep(0, { dark: 'sunset' }), { daylightOnly: false, departDaylight: false })).toBe(true)
    expect(suggestable(dep(0, { covered: false }), { daylightOnly: false, departDaylight: false })).toBe(false)
    // "Depart in daylight" (off by default)
    expect(suggestable(dep(0, { departDark: true }))).toBe(true)
    expect(suggestable(dep(0, { departDark: true }), { daylightOnly: true, departDaylight: true })).toBe(false)
    expect(bestWindows([dep(0, { departDark: true }), dep(1)], 5, { daylightOnly: true, departDaylight: true })).toEqual([{ from: at(1), to: at(1), best: at(1) }])
  })

  it('windows join only neighbouring hours alike in group, sailing and broken sea; best first, at most three', () => {
    const list = [
      dep(0, { level: 2 }),
      dep(1, { level: 2, upwind: NM, sails: 0.9 }),
      dep(2, { level: 1, lightWind: 3 * NM, sails: 0.7 }),
      dep(3, { level: 1 }),
      dep(4, { level: 1, dark: 'sunset' }),
      dep(5, { level: 1, covered: false }), // never suggested, and it breaks the run
      dep(6, { level: 1, broken: true }),
      dep(7, { level: 3 }),
    ]
    const at = (h: number) => new Date(NOW + h * HOUR).toISOString()
    // arriving after sunset (4) is not suggested by default
    expect(bestWindows(list)).toEqual([
      { from: at(0), to: at(3), best: at(0) }, // Easy and Light alike
      { from: at(6), to: at(6), best: at(6) },
      { from: at(7), to: at(7), best: at(7) },
    ])
    expect(bestWindows(list, 3, { daylightOnly: false, departDaylight: false })).toEqual([
      { from: at(0), to: at(4), best: at(0) }, // the arrival after sunset joins the run
      { from: at(6), to: at(6), best: at(6) },
      { from: at(7), to: at(7), best: at(7) },
    ])
    expect(bestWindows([dep(0, { covered: false })])).toEqual([])
    // a missing hour splits a run too
    expect(bestWindows([dep(0), dep(2)], 5)).toHaveLength(2)
  })
})

describe('every departure (pure)', () => {
  const pts = routePoints(north(10)) // 10 nm: 2 hours at 5 kn
  const speed = 5 * KNOT

  it('each whole hour from the next to the forecast\'s last, rated as the passage would be', () => {
    // 24 kn for the first 6 hours (level 4), then 8 kn (level 1)
    const s = series(pts, 24, (h) => ({ windSpeed: (h < 6 ? 24 : 8) * KNOT, windDirection: Math.PI / 2 }))
    const list = departures(pts, s, { speed, reverse: false, now: NOW + 30 * 60_000 })
    expect(list).toHaveLength(23)
    expect(list[0]!.depart).toBe(new Date(NOW + HOUR).toISOString())
    expect(list.at(-1)!.depart).toBe(new Date(NOW + 23 * HOUR).toISOString())
    expect(Date.parse(list[0]!.arrive) - Date.parse(list[0]!.depart)).toBeCloseTo((pts.at(-1)!.along / speed) * 1000, -3)
    expect(list[0]!.level).toBe(4)
    expect(list[6]!.level).toBe(1) // leaves at 7 h
    // the forecast ends before the last ones arrive
    expect(list.at(-1)!.covered).toBe(false)
    expect(list.filter((d) => !d.covered).length).toBeGreaterThanOrEqual(2)
    expect(list.at(-1)!.level).not.toBeNull() // rated in part
    // 8 kn: sailable (the level says it is light: Level 1)
    expect(list[6]!.sailing).toBe('sailable')
    expect(list[6]!.goodWind).toBe(0)
    // the best: the first hour of 8 kn all the way that arrives in daylight
    expect(bestWindows(list)[0]!.best).toBe(new Date(NOW + 6 * HOUR).toISOString())
  })

  it('ideal needs 80 % sailed, poor is below half (owner\'s decision 2026-12-19)', () => {
    // 10 points heading north at 13 kn: `beats` of them with the wind from ahead, the rest from abeam
    const grade = (beats: number, kn = 13) => {
      const points = Array.from({ length: 10 }, (_, i) => ({
        direction: 0,
        weather: { windSpeed: kn * KNOT, windDirection: i < beats ? 0 : Math.PI / 2 },
      }))
      return sailingOf({ points, distance: 10 * NM } as unknown as Parameters<typeof sailingOf>[0])
    }
    expect(grade(0)).toMatchObject({ sailing: 'ideal', sails: 1 })
    expect(grade(2)).toMatchObject({ sailing: 'ideal', sails: 0.8 })
    // the wind is ideal, but too little of the way is sailed: sailable
    expect(grade(3)).toMatchObject({ sailing: 'sailable', sails: 0.7 })
    expect(grade(5)).toMatchObject({ sailing: 'sailable', sails: 0.5 }) // a third or half on the wind: a normal cruise
    expect(grade(6)).toMatchObject({ sailing: 'poor', sails: 0.4 })
    // held back by the wind: sailable all the way
    expect(grade(0, 8)).toMatchObject({ sailing: 'sailable', sails: 1 })
  })

  it('sailable: lighter or fresher than ideal, the level telling which (2026-12-19)', () => {
    const at = (kn: number) => departures(pts, series(pts, 24, () => ({ windSpeed: kn * KNOT, windDirection: Math.PI / 2 })), { speed, reverse: false, now: NOW })[0]!
    expect(at(13)).toMatchObject({ sailing: 'ideal', level: 2 })
    expect(at(8)).toMatchObject({ sailing: 'sailable', level: 1 })
    // 18 kn is no light wind (owner's report: it was called "light airs"): sailable, and Level 3 says it is fresh
    expect(at(18)).toMatchObject({ sailing: 'sailable', level: 3 })
  })

  it('daylight, the twilight after sunset or dark at the arrival', () => {
    const s = series(pts, 24, () => ({ windSpeed: 10 * KNOT, windDirection: Math.PI / 2 }))
    const list = departures(pts, s, { speed, reverse: false, now: NOW })
    const by = (h: number) => list.find((d) => d.depart === new Date(NOW + h * HOUR).toISOString())!
    expect(by(0).dark).toBe('day') // arrives 12:00 UTC
    expect(by(0).departDark).toBe(false) // leaves 10:00 UTC
    expect(by(12).departDark).toBe(true) // leaves 22:00 UTC
    expect(by(0).sailing).toBe('ideal') // 10 kn all the way
    expect(by(0).goodWind).toBeCloseTo(10 * NM, -2)
    expect(by(8).dark).toBe('sunset') // arrives 20:00 UTC
    expect(by(11).dark).toBe('dark') // arrives 23:00 UTC
  })

  it('the other direction: upwind one way, not the other', () => {
    // 12 kn from the north: a beat sailing north, downwind sailing south
    const s = series(pts, 12, () => ({ windSpeed: 12 * KNOT, windDirection: 0 }))
    const there = departures(pts, s, { speed, reverse: false, now: NOW })
    const back = departures(pts, s, { speed, reverse: true, now: NOW })
    expect(there[0]!.upwind).toBeGreaterThan(9 * NM)
    expect(back[0]!.upwind).toBe(0)
    // a beat counts like too little wind: a poor sail (owner's decision 2026-12-19); 12 kn downwind sails well
    expect(there[0]!.sailing).toBe('poor')
    expect(back[0]!.sailing).toBe('ideal')
  })

  it('the miles upwind by the points, short stretches too: at least every alert run together; the share sailed counts each point once', () => {
    // 30 nm north: from the north in even hours, from the east in odd ones; a beat in several runs
    const long = routePoints(north(30))
    const s = series(long, 12, (h) => ({ windSpeed: 12 * KNOT, windDirection: h % 2 ? Math.PI / 2 : 0 }))
    const [first] = departures(long, s, { speed, reverse: false, now: NOW })
    const p = passage(long, s, { depart: new Date(NOW), speed, reverse: false })
    const runs = p.rating.warnings.filter((w) => w.kind === 'upwind')
    expect(runs.length).toBeGreaterThan(1)
    expect(first!.upwind).toBeGreaterThanOrEqual(runs.reduce((m, w) => m + w.distance!, 0))
    expect(first!.upwind).toBeGreaterThan(runs[0]!.distance!)
    // owner's decision 2026-12-19: 10 nm of 100 upwind or becalmed sails 90 %; a point is one or the other
    expect(first!.sails).toBeCloseTo(1 - (first!.upwind + first!.lightWind) / p.distance, 6)
  })

  it('a poor sail where too little wind leaves less than half of the way sailed', () => {
    // 3 kn for the first 2 hours, then 12 kn: leaving at once is calm all the way, an hour later half of it
    const s = series(pts, 12, (h) => ({ windSpeed: (h < 2 ? 3 : 12) * KNOT, windDirection: Math.PI / 2 }))
    const list = departures(pts, s, { speed, reverse: false, now: NOW })
    expect(list[0]!.sailing).toBe('poor')
    expect(list[0]!.lightWind).toBeGreaterThan(5 * NM) // the wind rises between the hours
    expect(list[3]!.sailing).toBe('ideal')
    expect(list[3]!.lightWind).toBe(0)
    // an hour later the calm is shorter than an alert (2 nm) but still counts in the share sailed (owner's decision
    // 2026-12-19): an ideal sail, yet not the best; the best sails all the way
    expect(list[1]!.sailing).toBe('ideal')
    expect(list[1]!.lightWind).toBeGreaterThan(0)
    expect(list[1]!.lightWind).toBeLessThan(2 * NM)
    expect(list[1]!.sails).toBeLessThan(1)
    expect(list[0]!.sails).toBeLessThan(list[1]!.sails)
    const best = list.find((d) => d.depart === bestWindows(list)[0]!.best)!
    expect(best.sails).toBe(1)
  })

  it('none without a forecast', () => {
    expect(departures(pts, { times: [], points: [] }, { speed, reverse: false, now: NOW })).toEqual([])
  })
})

describe('GET …/routes/{routeId}/departures', () => {
  const BOAT = 'urn:mrn:signalk:uuid:eeeeeeee-0000-0000-0000-000000000019'
  let pool: Pool
  let url: string
  let bare: { url: string; close: () => Promise<void> }
  let close: () => Promise<void>
  let cookie: string
  let boatId: string
  let routeId: string
  const gpx = `<gpx version="1.1" creator="test"><rte><rtept lat="54.35" lon="10.15"/><rtept lat="54.5" lon="10.3"/><rtept lat="54.85" lon="10.52"/></rte></gpx>`
  const ask = (query: Record<string, string> = {}, base = url, c = cookie, id = routeId, boat = boatId) =>
    call(base, '/api/v1/boats/{boatId}/routes/{routeId}/departures', { cookie: c, params: { boatId: boat, routeId: id }, query })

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

  it("every hour to the forecast's end and the best windows, as the contract says", async () => {
    const res = await ask() // checked against the contract by call()
    expect(res.status).toBe(200)
    const body = res.body as { reverse: boolean; speed: number; forecastEnd: string; departures: DepartureDto[]; best: Array<{ from: string; to: string; best: string }>; simulated: boolean }
    expect(body).toMatchObject({ reverse: false, speed: DEFAULT_PLANNING_SPEED, daylightOnly: true, departDaylight: false, simulated: true })
    const first = Date.parse(body.departures[0]!.depart)
    expect(first % HOUR).toBe(0)
    expect(first).toBeGreaterThanOrEqual(Date.now() - HOUR)
    expect(first).toBeLessThanOrEqual(Date.now() + HOUR)
    expect(body.departures.at(-1)!.depart).toBe(body.forecastEnd)
    expect(body.departures.length).toBeGreaterThan(150)
    expect(body.best.length).toBeGreaterThan(0)
    const covered = new Set(body.departures.filter((d) => d.covered).map((d) => d.depart))
    for (const w of body.best) {
      expect(covered.has(w.best)).toBe(true)
      expect(Date.parse(w.from)).toBeLessThanOrEqual(Date.parse(w.best))
      expect(Date.parse(w.best)).toBeLessThanOrEqual(Date.parse(w.to))
    }
    // the route card grades the chosen departure as the strip does (owner's wish 2026-12-19: why one is not suggested)
    const chosen = body.departures.find((d) => d.covered)!
    const card = await call(url, '/api/v1/boats/{boatId}/routes/{routeId}/weather', { cookie, params: { boatId, routeId }, query: { depart: chosen.depart } })
    expect(card.status).toBe(200)
    expect((card.body as { sailing: unknown }).sailing).toEqual({ sailing: chosen.sailing, sails: chosen.sails, goodWind: chosen.goodWind, upwind: chosen.upwind, lightWind: chosen.lightWind })

    await call(url, '/api/v1/boats/{boatId}/details', { cookie, method: 'PATCH', params: { boatId }, body: { planningSpeed: 3 } })
    expect(((await ask()).body as { speed: number }).speed).toBe(3)
    expect((await ask({ reverse: 'true', speed: '4' })).body).toMatchObject({ reverse: true, speed: 4 })
    expect((await ask({ daylight: 'false', departDaylight: 'true' })).body).toMatchObject({ daylightOnly: false, departDaylight: true })
  })

  it('400 for odd choices, 404 for unknown routes and boats', async () => {
    const odd: Array<Record<string, string>> = [{ speed: '0.1' }, { speed: 'x' }, { reverse: 'yes' }, { daylight: 'maybe' }, { departDaylight: '1' }]
    for (const q of odd) expect((await ask(q)).status, JSON.stringify(q)).toBe(400)
    expect((await ask({}, url, cookie, '999999')).status).toBe(404)
    const other = await upsertBoat(pool, `${BOAT}ff`)
    expect((await ask({}, url, cookie, routeId, other.id)).status).toBe(404)
  })

  it('503 without a weather service', async () => {
    const c = await login(bare.url, pool)
    const res = await ask({}, bare.url, c)
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('60')
  })

  it('uses the forecast the weather along the route fetched, and counts against the same limit', async () => {
    const sim = new SimulatedWeather()
    let calls = 0
    const service = { source: 'simulated' as const, series: (p: Array<{ lat: number; lon: number }>, h: number) => (calls++, sim.series(p, h)) }
    const counted = await startServer(pool, {}, false, undefined, { weather: { ...sim, current: sim.current.bind(sim), forecast: sim.forecast.bind(sim), ...service } as unknown as WeatherService })
    try {
      const c = await login(counted.url, pool)
      const weather = await call(counted.url, '/api/v1/boats/{boatId}/routes/{routeId}/weather', { cookie: c, params: { boatId, routeId } })
      expect(weather.status).toBe(200)
      expect((await ask({}, counted.url, c)).status).toBe(200)
      expect(calls).toBe(1)
      for (let i = 2; i < 30; i++) expect((await ask({}, counted.url, c)).status).toBe(200)
      expect((await ask({}, counted.url, c)).status).toBe(429)
    } finally {
      await counted.app.close()
    }
  })
})
