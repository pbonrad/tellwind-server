import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool } from '../src/db.ts'
import { upsertBoat } from '../src/keys.ts'
import { highestWater, mostWater, mostWaterAt, settlesFor, waterAlong, waterAt as waterAtDeparture, type LevelsAt, type WaterChoice } from '../src/planned/water.ts'
import { stretches, type Depths, type DepthSamples } from '../src/seascape/along.ts'
import { SimulatedWeather } from '../src/sim/fake-weather.ts'
import { correctionFor, lowWaterAt } from '../src/seascape/datum.ts'
import { TideGauges } from '../src/tides/gauges.ts'
import { depthsAtHighWater } from '../src/seascape/routes.ts'
import { WaterLevels } from '../src/tides/levels.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const NOW = Date.parse('2026-06-01T08:00:00Z')
const M2 = 12.42 * HOUR
/** ±1 m, high water at NOW. */
const tide = (t: number) => Math.cos((2 * Math.PI * (t - NOW)) / M2)

/** 10 km in the Wadden Sea off Harlingen, a sample every 25 m, 5 m deep but where `at` says otherwise (km → cm). */
const LINE = [[5.2, 53.25], [5.35, 53.25]]
const LOW = lowWaterAt(53.25, 5.27)!.value
function samples(at: (km: number) => number | null, uncertainty = 20): DepthSamples {
  const depths = Array.from({ length: 401 }, (_, i) => at((i * 25) / 1000))
  return { length: 10_000, depths, uncertainty: depths.map(() => uncertainty) }
}
const bar = (from: number, to: number, cm: number) => (km: number) => (km >= from && km <= to ? cm : 500)
const levelsAt: LevelsAt = async (_lat, _lon, times) => ({ levels: times.map(tide), windUntil: null })
const choice: WaterChoice = { speed: 2.5, reverse: false, from: 0, depart: null, now: NOW }
const along = (s: DepthSamples, more: Partial<WaterChoice> = {}, levels = levelsAt, beside = [] as Parameters<typeof waterAlong>[2]) => waterAlong(s, LINE, beside, 1.8, levels, { ...choice, ...more })
/** Water on a bar at a departure (cm): it is passed `m` metres on at 2.5 m/s. */
const waterAt = (cm: number, depart: number, m: number) => cm + (tide(depart + (m / 2.5) * 1000) + LOW) * 100

describe('when a route has enough water (pure)', () => {
  it('windows round high water when the boat is at the bar, enough within just enough', async () => {
    const w = await along(samples(bar(6, 6.3, 100)))
    expect(w).toMatchObject({ status: 'ready', from: new Date(NOW).toISOString(), windUntil: null, passing: null })
    expect(w.decides).toMatchObject({ depth: 1 })
    expect(w.decides!.distance).toBeGreaterThanOrEqual(6000)
    expect(w.decides!.distance).toBeLessThanOrEqual(6300)
    const enough = w.windows.filter((x) => x.kind === 'enough')
    // two tides a day
    expect(enough.length).toBeGreaterThanOrEqual(13)
    for (const x of w.windows) {
      const least = x.kind === 'enough' ? 180 + 50 + 20 : 180
      for (const t of [x.from, x.to]) expect(waterAt(100, Date.parse(t), 6150)).toBeGreaterThan(least - 5)
    }
    // the second one lies round a high water at the bar, not at the start
    const middle = (Date.parse(enough[1]!.from) + Date.parse(enough[1]!.to)) / 2 + (6150 / 2.5) * 1000
    expect(Math.abs(((middle - NOW) / M2) - Math.round((middle - NOW) / M2)) * M2).toBeLessThan(20 * 60_000)
  })

  it('the other way round it is passed at another time; a place behind the boat does not count', async () => {
    const s = samples(bar(1, 1.3, 100))
    const [there, back] = [await along(s), await along(s, { reverse: true })]
    const second = (w: typeof there) => Date.parse(w.windows.filter((x) => x.kind === 'enough')[1]!.from)
    // 7.7 km further on: 51 minutes later at the bar, so to leave as much earlier
    expect(((second(there) - second(back)) % M2) / 60_000).toBeCloseTo(51, -1.5)
    const past = await along(s, { from: 2000 })
    expect(past.windows).toEqual([{ from: past.from, to: past.to, kind: 'enough' }])
    expect(past.decides).toBeNull()
  })

  it('what is unsure at a harbour is no part of the windows, and marked at every departure', async () => {
    const s = samples(bar(9.2, 9.2, -100))
    const harbour = [{ at: 10_000, reach: 500, harbour: true as const }]
    const w = await along({ ...s, sounded: s.depths.map(() => false) }, { depart: new Date(NOW) }, levelsAt, harbour)
    expect(w).toMatchObject({ windows: [{ from: w.from, to: w.to, kind: 'enough' }], always: null, passing: { tooShallow: 0, stretches: [{ kind: 'unsure' }] } })
    expect((await along({ ...s, sounded: s.depths.map(() => true) }, {}, levelsAt, harbour)).windows).toEqual([])
  })

  it('a line being drawn is judged by the same gauges: red only where no departure of the week has enough (owner, 2026-12-28)', async () => {
    const drawn = async (s: DepthSamples, levels = levelsAt) => depthsAtHighWater(s, LINE, 1.8, [], await highestWater(s, LINE, 1.8, levels, NOW))
    const [fits, never] = [samples(bar(6, 6.3, 0)), samples(bar(6, 6.3, -300))]
    // 1.5 m more than the astronomical tide of the others: only a gauge knows
    const high: LevelsAt = async (_lat, _lon, times) => ({ levels: times.map((t) => tide(t) + 1.5), windUntil: null })
    expect((await along(fits, {}, high)).windows.length).toBeGreaterThan(0)
    expect(await drawn(fits, high)).toMatchObject({ tooShallow: 0, tide: 1.8, stretches: [{ kind: 'tide' }] })
    expect((await along(never, {}, high)).windows).toEqual([])
    expect(await drawn(never, high)).toMatchObject({ stretches: [{ kind: 'shallow', highWater: true }] })
    // no tide there; no gauge, or none that answers: the estimate
    expect(await drawn(fits, async () => 'tideless')).toMatchObject({ stretches: [{ kind: 'shallow' }] })
    expect(await drawn(never, async () => 'unknown')).toEqual(depthsAtHighWater(never, LINE, 1.8))
    expect(await drawn(never, () => Promise.reject(new Error('down')))).toEqual(depthsAtHighWater(never, LINE, 1.8))
    // the berth, as for a saved route
    expect((await drawn(samples((km) => (km > 9.95 ? -300 : 500)))).stretches).toEqual([])
  })

  it('never, always, and a lake that keeps its level', async () => {
    const never = await along(samples(bar(6, 6.3, -100)))
    expect(never.windows).toEqual([])
    expect(never.atBest).toBeCloseTo((LOW + 1 - 1), 1)
    const always = await along(samples(() => 500))
    expect(always.most).toEqual([])
    expect(always.atBest).toBeNull()
    expect(always.windows).toEqual([{ from: always.from, to: always.to, kind: 'enough' }])
    const lake = await along(samples(bar(6, 6.3, 200), 10), {}, async () => {
      throw new Error('no gauge is asked for a lake')
    })
    // no departure changes a lake: no part of the windows, told apart where it is too shallow
    expect(lake).toMatchObject({ windows: [{ from: lake.from, to: lake.to, kind: 'enough' }], always: null })
    const low = await along(samples(bar(6, 6.3, 80), 10))
    expect(low).toMatchObject({ windows: [{ kind: 'enough' }], always: { depth: 0.8 } })
    expect(waterAtDeparture(low, NOW)).toBeNull()
  })

  it('never enough: the times with the most water, tide by tide (owner 2026-12-26)', async () => {
    const w = await along(samples(bar(6, 6.3, -100 - Math.round(LOW * 100) + 150))) // at best 1.5 m, the boat draws 1.8
    expect(w.windows).toEqual([])
    expect(w.atBest).toBeCloseTo(1.5, 1)
    expect(settlesFor(w)).toBe('most')
    expect(w.most.length).toBeGreaterThanOrEqual(13)
    for (const x of w.most.slice(1, -1)) {
      expect(x.depth).toBeCloseTo(1.5, 1)
      const quarters = (Date.parse(x.to) - Date.parse(x.from)) / 900_000
      expect(x.depths).toHaveLength(quarters + 1)
      expect(quarters).toBeGreaterThanOrEqual(4) // a whole hour lies within
      expect(Math.min(...x.depths)).toBeGreaterThanOrEqual(1.38)
      expect(mostWaterAt(w, Date.parse(x.best))).toBe(x.depth)
      expect(waterAtDeparture(w, Date.parse(x.best))).toBe('shallow')
      expect(mostWaterAt(w, Date.parse(x.from) - 1)).toBeNull()
    }
    // dry at high water too: no times
    expect((await along(samples(bar(6, 6.3, -400)))).most).toEqual([])
    const some = await along(samples(bar(6, 6.3, 80 - Math.round(LOW * 100) + 10)))
    expect(some.most).toEqual([])
    expect(some.windows.every((x) => x.kind === 'tight')).toBe(true)
    expect(settlesFor(some)).toBe('tight')
  })

  it('the most water: a steep tide half an hour either side, a double high water once, none where the week cuts a tide', () => {
    const HOURLY = 4
    const curve = (f: (h: number) => number) => Array.from({ length: 24 * HOURLY + 1 }, (_, i) => f(i / HOURLY))
    const steep = mostWater(curve((h) => 100 + 400 * Math.cos((2 * Math.PI * (h - 6)) / 12.42)), NOW)
    expect(steep.map((x) => x.best)).toEqual([6, 18.5].map((h) => new Date(NOW + h * HOUR).toISOString()))
    expect(steep[0]).toMatchObject({ from: new Date(NOW + 5.5 * HOUR).toISOString(), to: new Date(NOW + 6.5 * HOUR).toISOString(), depth: 5 })
    const double = mostWater(curve((h) => 200 - 30 * Math.min(Math.abs(h - 10), Math.abs(h - 12)) - (h > 11 ? 5 : 0)), NOW)
    expect(double.map((x) => x.depth)).toEqual([2])
    expect(mostWater(curve((h) => 300 - 10 * h), NOW)).toEqual([expect.objectContaining({ from: new Date(NOW).toISOString() })])
    expect(mostWater(curve((h) => 2000 - 50 * h), NOW)).toEqual([])
  })

  it('a tight place shorter than 100 m, the berth itself and too little water beside a lock do not count', async () => {
    const one = (km: number, cm: number) => bar(km - 0.01, km + 0.01, cm)
    const lake = (at: (km: number) => number | null) => along(samples(at, 10))
    expect((await lake(one(6, 200))).windows).toMatchObject([{ kind: 'enough' }])
    expect((await lake(one(0, -50))).windows).toMatchObject([{ kind: 'enough' }])
    // too shallow is never too short
    expect((await lake(one(6, 170))).always).toMatchObject({ depth: 1.7 })
    const lock = [{ at: 5500, reach: 500, outer: 1000 }]
    expect((await along(samples(one(6, 170), 10), {}, levelsAt, lock)).always).toBeNull()
  })

  it('wind off the land can take the water below the lowest tide', async () => {
    const s = samples(bar(6, 6.3, 260))
    expect((await along(s)).windows).toHaveLength(1)
    const windy = await along(s, {}, async (_lat, _lon, times) => ({ levels: times.map((t) => tide(t) - 1.2), windUntil: NOW + 3 * DAY }))
    expect(windy.windows.length).toBeGreaterThan(1)
    expect(windy.windUntil).toBe(new Date(NOW + 3 * DAY).toISOString())
  })

  it("the tide model's margin does not count at a known level, only where the depth was taken down to the lowest tide", async () => {
    // off Harwich, 0.5 m below mean sea level: at high water 1 m more
    const line = [[1.35, 51.9], [1.5, 51.9]]
    const correction = correctionFor(lowWaterAt(51.9, 1.44), false)!
    expect(correction.uncertainty).not.toBe(20) // the model's, not an official grid's
    const surveyed = await waterAlong(samples(bar(6, 6.3, 50 - correction.cm), correction.uncertainty), line, [], 1.8, levelsAt, choice)
    expect(surveyed.atBest).toBeCloseTo(1.5, 1)
    // a survey from the lowest tide never had it taken off
    const low = await waterAlong(samples(bar(6, 6.3, -150), 0), line, [], 1.8, levelsAt, choice)
    expect(low.atBest).toBeCloseTo(-1.5 + lowWaterAt(51.9, 1.44)!.value + 1, 1)
  })

  it('no gauge near a shallow place: nothing is said; near enough water it does no harm', async () => {
    const unknown: LevelsAt = async () => 'unknown'
    expect(await along(samples(bar(6, 6.3, 100)), {}, unknown)).toMatchObject({ status: 'no_tide', windows: [] })
    expect(await along(samples(bar(6, 6.3, 300)), {}, unknown)).toMatchObject({ status: 'ready', windows: [{ kind: 'enough' }] })
  })

  it('the marks at a departure: the depth when the boat is there', async () => {
    const s = samples(bar(6, 6.3, 100))
    const high = new Date(NOW + M2 - (6150 / 2.5) * 1000)
    expect((await along(s, { depart: high })).passing).toMatchObject({ depart: high.toISOString(), stretches: [], tooShallow: 0 })
    const low = (await along(s, { depart: new Date(high.getTime() + M2 / 2) })).passing!
    expect(low.stretches).toMatchObject([{ kind: 'shallow' }])
    expect(low.stretches[0]!.depth * 100).toBeCloseTo(waterAt(100, high.getTime() + M2 / 2, 6150), -1)
    expect(low.tooShallow).toBeGreaterThan(280)
  })

  it('beside a lock: a short shallow stretch after a deeper gap belongs to it, one that goes on is a shoal', () => {
    const lock = [{ at: 5000, reach: 500, outer: 1000 }]
    const kinds = (at: (km: number) => number) => stretches(samples(at, 10), 1.8, lock).stretches.map((x) => x.kind)
    // 100 m behind the 500, 125 m long (Kornwerderzand)
    expect(kinds(bar(5.6, 5.72, 170))).toEqual([])
    expect(kinds(bar(5.6, 6.8, 170))).toEqual(['shallow'])
    // further off it stands alone
    expect(kinds(bar(5.9, 6, 170))).toEqual(['shallow'])
  })
})

describe('how high the water stands at a place', () => {
  let pool: Pool
  beforeAll(async () => {
    pool = await testPool()
  })
  beforeEach(() => resetData(pool))
  afterAll(() => pool.end())

  const gauge = (range = 2.8, lat = 53.175) => new TideGauges({
    pool,
    url: 'https://tides.test',
    now: () => NOW,
    fetch: (async (url: string | URL) => {
      const u = new URL(String(url))
      if (u.pathname.endsWith('/stations')) return Response.json([{ id: 'ticon/here', latitude: lat, longitude: 5.41, predictions: true, astronomical_bounds: { lat: 0, hat: range } }])
      const [from, to] = [Date.parse(u.searchParams.get('start')!), Date.parse(u.searchParams.get('end')!)]
      return Response.json({ timeline: Array.from({ length: (to - from) / 600_000 + 1 }, (_, i) => ({ time: new Date(from + i * 600_000).toISOString(), level: tide(from + i * 600_000) })) })
    }) as typeof fetch,
  })
  /** The model: its own mean −0.3 m, and `wind` more from NOW on. */
  const model = (wind: number, asked: number[] = []) => ({
    seaLevels: async (_lat: number, _lon: number, from: Date, to: Date) => {
      asked.push(to.getTime() - from.getTime())
      const times = Array.from({ length: (to.getTime() - from.getTime()) / HOUR + 1 }, (_, i) => new Date(from.getTime() + i * HOUR))
      return { times, levels: times.map((t) => -0.3 + (t.getTime() >= NOW ? wind : 0)) }
    },
  })
  const HERE = [53.175, 5.41] as const
  const TIMES = [NOW + 2 * DAY, NOW + 2.2 * DAY]

  it('the gauges\' tide and the wind, as far as its forecast goes; the year is asked for once', async () => {
    const asked: number[] = []
    const levels = () => new WaterLevels({ pool, gauges: gauge(), model: model(-0.5, asked), now: () => NOW })
    const at = await levels().at(...HERE, [...TIMES, NOW + 12 * DAY])
    if (typeof at === 'string') throw new Error(at)
    expect(at.levels[0]).toBeCloseTo(tide(TIMES[0]!) - 0.5, 2)
    expect(at.levels[2]).toBeCloseTo(tide(NOW + 12 * DAY), 2)
    expect(at.windUntil).toBe(TIMES[1])
    await levels().at(...HERE, TIMES)
    expect(asked.filter((ms) => ms > 300 * DAY)).toHaveLength(1)
  })

  it('without the model the tide alone; a lake and a gauge without a tide keep their level; far off nothing is known', async () => {
    const broken = { seaLevels: () => Promise.reject(new Error('offline')) }
    const alone = await new WaterLevels({ pool, gauges: gauge(), model: broken, now: () => NOW }).at(...HERE, TIMES)
    expect(alone).toMatchObject({ windUntil: null })
    const lake = new WaterLevels({ pool, gauges: gauge(), water: async () => 'lake', now: () => NOW })
    expect(await lake.at(...HERE, TIMES)).toBe('tideless')
    // the depths know better beside a dam
    expect(await lake.at(...HERE, TIMES, true)).toMatchObject({ windUntil: null })
    await resetData(pool)
    expect(await new WaterLevels({ pool, gauges: gauge(0.2), now: () => NOW }).at(...HERE, TIMES)).toBe('tideless')
    await resetData(pool)
    expect(await new WaterLevels({ pool, gauges: gauge(2.8, 53.45), now: () => NOW }).at(...HERE, TIMES)).toBe('unknown')
  })

  it('GET …/water: pending, no draft, windows and marks; odd choices and strangers refused', async () => {
    const boat = await upsertBoat(pool, 'urn:mrn:imo:mmsi:244000001', 'Blue Haven')
    const now = Date.now()
    let down = false
    const server = await startServer(pool, {}, false, undefined, {
      depths: {} as Depths,
      weather: new SimulatedWeather(),
      waterLevels: async (_lat, _lon, times) => {
        if (down) throw new Error('offline')
        return { levels: times.map(tide), windUntil: null }
      },
    })
    try {
      const cookie = await login(server.url, pool)
      await pool.query('UPDATE boats SET user_id = (SELECT id FROM users LIMIT 1)')
      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO planned_routes (boat_id, geom, point_count, distance_m, start_position, end_position, source, geom_hash)
         SELECT $1, g, 2, ST_Length(g), ST_StartPoint(g::geometry)::geography, ST_EndPoint(g::geometry)::geography, 'file', 'x' FROM (SELECT ST_GeomFromText($2, 4326)::geography AS g) AS l RETURNING id::text`,
        [boat.id, `LINESTRING(${LINE.map((p) => p.join(' ')).join(', ')})`],
      )
      const get = (query: Record<string, string> = {}, opts: { cookie?: string; routeId?: string } = { cookie }) =>
        call(server.url, '/api/v1/boats/{boatId}/routes/{routeId}/water', { ...(opts.cookie ? { cookie: opts.cookie } : {}), params: { boatId: boat.id, routeId: opts.routeId ?? rows[0]!.id }, query })
      expect((await get()).body).toMatchObject({ status: 'pending' })
      const s = samples(bar(6, 6.3, 100))
      await pool.query('INSERT INTO route_depths (route_id, geom_hash, length_m, depths, uncertainty) VALUES ($1, $2, $3, $4, $5)', [rows[0]!.id, 'x', s.length, s.depths, s.uncertainty])
      expect((await get()).body).toMatchObject({ status: 'no_draft' })
      await pool.query(`UPDATE boats SET details = '{"draft": 1.8}'`)
      const depart = new Date(now + DAY).toISOString()
      const { status, body } = await get({ depart, speed: '2.5' })
      expect(status).toBe(200)
      expect(body).toMatchObject({ status: 'ready', speed: 2.5, current: true, passing: { depart } })
      expect((body as { windows: unknown[] }).windows.length).toBeGreaterThan(5)
      // the best departures know it
      const best = await call(server.url, '/api/v1/boats/{boatId}/routes/{routeId}/departures', { cookie, params: { boatId: boat.id, routeId: rows[0]!.id }, query: { daylight: 'false', speed: '2.5' } })
      const { enoughWater, departures, best: windows } = best.body as { enoughWater: boolean; departures: Array<{ depart: string; water: string }>; best: Array<{ best: string }> }
      expect(enoughWater).toBe(true)
      expect(new Set(departures.map((d) => d.water)).size).toBeGreaterThan(1)
      expect(windows.length).toBeGreaterThan(0)
      for (const w of windows) expect(departures.find((d) => d.depart === w.best)!.water).toBe('enough')
      expect((await get({ depart: new Date(now + 9 * DAY).toISOString() })).status).toBe(400)
      expect((await get({ depart: 'soon' })).status).toBe(400)
      expect((await get({}, {})).status).toBe(401)
      expect((await get({}, { cookie, routeId: '999999' })).status).toBe(404)
      down = true
      expect((await get()).body).toMatchObject({ status: 'failed', windows: [] })
    } finally {
      await server.app.close()
    }
  })
})
