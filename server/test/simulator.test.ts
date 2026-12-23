import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ingestSpec } from '../src/contract.ts'
import type { Pool } from '../src/db.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { instrumentValues, trueWind } from '../src/sim/instruments.ts'
import { offeredTracks, requestTracks } from '../src/import/signalk.ts'
import { startCourse, stopCourse } from '../src/planned/course.ts'
import { SimulatedCourse } from '../src/sim/course.ts'
import { DEMO_BOAT, runSimulator } from '../src/sim/cli.ts'
import { ROUTES, SCENARIOS } from '../src/sim/scenarios.ts'
import { SimulatedWeather } from '../src/sim/fake-weather.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'
import { validateIngestRequest } from '../src/contract.ts'

const validRecord = ingestSpec.compile({ $ref: '#/components/schemas/Record' })
const quiet = { info() {}, warn() {}, error() {}, debug() {} }

describe('scenarios', () => {
  it.each(Object.keys(SCENARIOS))('%s: valid plugin records, unique ordered timestamps, reproducible', (name) => {
    const build = () => SCENARIOS[name]!.build(new Date('2026-11-01T00:00:00Z'), { interval: 5, seed: 7 })
    const records = build()
    expect(records.length).toBeGreaterThan(10)
    for (const r of records) expect(validRecord(r), JSON.stringify(validRecord.errors)).toBe(true)
    const ts = records.map((r) => Date.parse(r.ts))
    expect(ts.every((t, i) => i === 0 || t - ts[i - 1]! === 5 * 60_000)).toBe(true)
    expect(build()).toEqual(records)
  })

  it('records are valid against the upload contract (schemaVersion 2) and stay in physical ranges', () => {
    const records = SCENARIOS['week']!.build(new Date('2026-11-01T00:00:00Z'), { interval: 5, seed: 3 })
    for (let i = 0; i < records.length; i += 1000) {
      const body = { schemaVersion: 2, boatId: DEMO_BOAT, sentAt: '2026-11-10T00:00:00.000Z', records: records.slice(i, i + 1000) }
      expect(validateIngestRequest(body), JSON.stringify(validateIngestRequest.errors?.[0])).toBe(true)
    }
    type L = { avg: number; min: number; max: number; n: number }
    type C = { mean: number; spread: number; n: number }
    for (const r of records) {
      expect(r.intervalSeconds).toBe(300)
      const v = r.values as Record<string, L & C>
      for (const x of Object.values(v)) {
        if (x && 'avg' in x) {
          expect(x.min).toBeLessThanOrEqual(x.avg)
          expect(x.avg).toBeLessThanOrEqual(x.max)
          expect(x.n).toBeLessThanOrEqual(r.intervalSeconds)
        }
      }
      expect(v['environment.wind.speedApparent']!.min).toBeGreaterThanOrEqual(0)
      expect(Math.abs(v['environment.wind.angleApparent']!.mean)).toBeLessThanOrEqual(Math.PI)
      expect(v['navigation.headingTrue']!.mean).toBeGreaterThanOrEqual(0)
      expect(v['navigation.headingTrue']!.mean).toBeLessThan(2 * Math.PI)
      expect(Math.abs(v['navigation.attitude.roll']!.max)).toBeLessThanOrEqual(0.45)
      expect(v['electrical.batteries.house.capacity.stateOfCharge']!.min).toBeGreaterThanOrEqual(0.2)
      expect(v['electrical.batteries.house.capacity.stateOfCharge']!.max).toBeLessThanOrEqual(1)
      expect(v['environment.depth.belowTransducer']!.avg).toBeLessThan(v['environment.depth.belowSurface']!.avg)
      // moored: no course, like the plugin (COG is noise below 0.15 m/s)
      if (v['navigation.speedOverGround']!.max < 0.15) expect(v['navigation.courseOverGroundTrue']).toBeNull()
    }
  })

  it('apparent wind is true wind plus boat speed (head to wind)', () => {
    const t = Date.UTC(2026, 10, 1, 12)
    const wind = trueWind(t, 5)
    // moored: apparent = true; the heading noise is zero when not moving
    const moored = instrumentValues({ t, pos: { lat: 54.4, lon: 10.2 }, sog: 0, cog: wind.direction, moving: false }, 5)
    expect(moored['environment.wind.speedApparent']).toBeCloseTo(wind.speed, 2)
    expect(moored['environment.wind.angleApparent']).toBeCloseTo(0, 3)
    // under way head to wind at 5 kn: apparent ≈ true + boat speed (heading noise ≤ 3°)
    const sog = 5 * (1852 / 3600)
    const going = instrumentValues({ t, pos: { lat: 54.4, lon: 10.2 }, sog, cog: wind.direction, moving: true }, 5)
    const stw = going['navigation.speedThroughWater'] as number
    expect(going['environment.wind.speedApparent']).toBeGreaterThan(wind.speed + stw - 0.05)
    expect(going['environment.wind.speedApparent']).toBeLessThanOrEqual(wind.speed + stw + 0.01)
    expect(Math.abs(going['environment.wind.angleApparent'] as number)).toBeLessThan((3 * Math.PI) / 180)
  })
})

describe('simulate command', () => {
  let pool: Pool
  let url: string
  let close: () => Promise<void>
  let lines: string[]
  const out = (l: string) => lines.push(l)

  beforeAll(async () => {
    pool = await testPool()
    const server = await startServer(pool)
    url = server.url
    close = () => server.app.close()
  })
  afterAll(async () => {
    await close()
    await pool.end()
  })
  beforeEach(async () => {
    await resetData(pool)
    lines = []
  })

  const count = async (sql: string, params: unknown[] = []) => (await pool.query<{ n: number }>(sql, params)).rows[0]!.n

  it('uploads a past scenario for the Demo Boat; the worker turns it into tracks', async () => {
    const code = await runSimulator(['day-trip', '--url', url, '--from', '2026-11-20'], { pool, out })
    expect(code).toBe(0)
    expect(lines.at(-1)).toMatch(/^done: 169 new, 0 already stored/)
    expect(await count(`SELECT count(*)::int AS n FROM boats WHERE signalk_id = '${DEMO_BOAT}' AND name = 'Demo Boat'`)).toBe(1)

    await new BackgroundWorker({ pool, log: quiet, weather: new SimulatedWeather() }).runOnce()
    // Kiel → lighthouse → Laboe, lunch, Laboe → Kiel
    expect(await count('SELECT count(*)::int AS n FROM tracks')).toBe(2)
    // past data gets its weather from the history (0.13), about hourly
    const history = await count(`SELECT count(*)::int AS n FROM weather_observations WHERE kind = 'history' AND source = 'simulated'`)
    expect(history).toBeGreaterThan(10)
    expect(history).toBeLessThan(40)

    // running it again: everything is a duplicate, and the old simulator key is revoked
    await runSimulator(['day-trip', '--url', url, '--from', '2026-11-20'], { pool, out })
    expect(lines.at(-1)).toMatch(/^done: 0 new, 169 already stored/)
    expect(await count("SELECT count(*)::int AS n FROM api_keys WHERE revoked_at IS NULL AND label = 'simulator'")).toBe(1)
    // every simulator route is a planned route of the Demo Boat, once (0.15)
    expect(await count("SELECT count(*)::int AS n FROM planned_routes WHERE creator = 'Tellwind simulator'")).toBe(Object.keys(ROUTES).length)
  })

  it('--reset deletes the boat data first, but never for a boat with real keys', async () => {
    await runSimulator(['lock', '--url', url, '--from', '2026-11-20'], { pool, out })
    const before = await count('SELECT id::int AS n FROM boats WHERE signalk_id = $1', [DEMO_BOAT])
    await pool.query(
      `INSERT INTO trips (boat_id, title, start_ts, end_ts) SELECT id, 'Old', '2026-11-20', '2026-11-21' FROM boats WHERE signalk_id = $1`,
      [DEMO_BOAT],
    )
    await runSimulator(['lock', '--url', url, '--from', '2026-11-21', '--reset'], { pool, out })
    expect(await count("SELECT count(*)::int AS n FROM records WHERE ts < '2026-11-21'")).toBe(0)
    expect(await count('SELECT count(*)::int AS n FROM trips')).toBe(0)
    expect(await count('SELECT count(*)::int AS n FROM api_keys WHERE revoked_at IS NULL')).toBe(1) // the new simulator key
    // the boat itself stays: same id, so open dashboards and URLs keep working
    expect(await count('SELECT id::int AS n FROM boats WHERE signalk_id = $1', [DEMO_BOAT])).toBe(before)

    const real = 'urn:mrn:imo:mmsi:211999999'
    await upsertBoat(pool, real)
    await createKey(pool, real, 'plugin')
    await expect(runSimulator(['lock', '--url', url, '--boat', real, '--reset'], { pool, out })).rejects.toThrow(/refusing --reset/)
  })

  it('live: sends one snapshot at a time, starting now', async () => {
    const now = new Date('2026-12-01T10:03:30Z')
    const code = await runSimulator(['live', '--url', url, '--route', 'kiel-laboe', '--knots', '6'], {
      pool,
      out,
      now: () => now,
      sleep: async () => {}, // no waiting in the test
    })
    expect(code).toBe(0)
    const { rows } = await pool.query<{ ts: Date; n: number }>('SELECT min(ts) AS ts, count(*)::int AS n FROM records')
    expect(rows[0]!.ts.toISOString()).toBe('2026-12-01T10:03:00.000Z') // rounded down to the 1-minute interval
    expect(await count('SELECT count(*)::int AS n FROM ingest_batches')).toBe(rows[0]!.n) // one upload per snapshot
    expect(lines.at(-1)).toBe('done')
    // bound for the route's end from the first position on (0.15)
    expect(lines).toContain('destination: the end of kiel-laboe')
    expect(await count(`SELECT count(*)::int AS n FROM boat_destinations d JOIN planned_routes r ON r.id = d.route_id
                         WHERE d.ended_at IS NULL AND r.external_key = 'Tellwind simulator kiel-laboe' AND NOT d.reverse`)).toBe(1)
  })

  it('live: the instruments follow the route, stop and start again when asked (0.26)', async () => {
    const steps: Array<{ status: number; body: { course: { pointIndex: number; pointTotal: number } | null; command: { result: string } | null } }> = []
    const boatId = async () => (await pool.query<{ id: string }>('SELECT id::text FROM boats WHERE signalk_id = $1', [DEMO_BOAT])).rows[0]!.id
    const key = await (async () => {
      await runSimulator(['live', '--url', url, '--route', 'kiel-laboe'], { pool, out, now: () => new Date('2026-12-01T10:03:30Z'), sleep: async () => {} })
      return (await createKey(pool, DEMO_BOAT, 'simulator')).token
    })()
    let clock = 0
    const fetchFn: typeof fetch = async (input, init) => {
      const res = await fetch(input, init)
      if (init?.method === 'PUT') steps.push({ status: res.status, body: JSON.parse(String(init.body)) })
      return res
    }
    const sim = new SimulatedCourse({ url, key, boat: DEMO_BOAT, fetchFn, now: () => (clock += 60_000) })
    const boat = await boatId()
    const route = (await pool.query<{ id: string; c: [number, number][] }>(
      `SELECT r.id::text, ST_AsGeoJSON(geom::geometry)::json->'coordinates' AS c FROM planned_routes r WHERE r.external_key = 'Tellwind simulator kiel-laboe'`,
    )).rows[0]!
    const pos = (c: [number, number]) => ({ latitude: c[1], longitude: c[0] })
    await pool.query('UPDATE boat_destinations SET set_at = now(), ended_at = NULL WHERE boat_id = $1', [boat])

    await sim.step(pos(route.c[0]!), 3, false)
    await sim.step(pos(route.c[1]!), 3, false)
    expect(steps.map((s) => s.status)).toEqual([204, 204])
    expect(steps[1]!.body.course!.pointTotal).toBe(route.c.length)
    expect(steps[1]!.body.course!.pointIndex).toBeGreaterThanOrEqual(steps[0]!.body.course!.pointIndex)

    await stopCourse(pool, boat)
    await sim.step(pos(route.c[1]!), 3, false)
    expect(steps[2]!.body).toMatchObject({ course: null, command: { result: 'stopped' } })
    await sim.step(pos(route.c[1]!), 3, false)
    expect(steps[3]!.body.course).toBeNull() // stays stopped
    await startCourse(pool, boat, route.id, false, false)
    await sim.step(pos(route.c[1]!), 3, false)
    expect(steps[4]!.body.command!.result).toBe('started')
    await sim.step(pos(route.c.at(-1)!), 3, true)
    expect(steps[5]!.body.course).toBeNull() // arrived
  })

  it('live: the boat answers a search for tracks with an older passage (0.29)', async () => {
    await runSimulator(['live', '--url', url, '--route', 'kiel-laboe'], { pool, out, now: () => new Date('2026-12-01T10:03:30Z'), sleep: async () => {} })
    const boat = (await pool.query<{ id: string }>('SELECT id::text FROM boats WHERE signalk_id = $1', [DEMO_BOAT])).rows[0]!.id
    await requestTracks(pool, boat, new Date('2026-12-01T12:00:00Z'))
    await runSimulator(['live', '--url', url, '--route', 'kiel-laboe'], { pool, out, now: () => new Date('2026-12-01T12:03:30Z'), sleep: async () => {} })
    const { search, tracks } = await offeredTracks(pool, boat)
    expect(search).toMatchObject({ done: true, problem: null })
    expect(tracks).toHaveLength(1)
    expect(tracks[0]!.start).toMatch(/^2026-10-02T09/)
  })

  it("a sped-up boat does not miss a turning point between two questions", async () => {
    const points = [[10, 54], [10, 54.1], [10.001, 54]]
    let clock = 0
    let course: { pointIndex: number } | null = null
    const fetchFn = (async (input: URL, init: RequestInit) => {
      if (init.method === 'PUT') course = (JSON.parse(String(init.body)) as { course: typeof course }).course
      const plan = { rev: '1', destination: { routeId: 'r', reverse: false, along: 0 }, command: null }
      return init.method === 'PUT' ? new Response(null, { status: 204 }) : Response.json(input.pathname.includes('/routes/') ? { coordinates: points } : plan)
    }) as unknown as typeof fetch
    const sim = new SimulatedCourse({ url: 'http://x', key: 'k', boat: 'b', fetchFn, now: () => clock })
    const sail = async (latitude: number, ms: number) => {
      clock += ms
      await sim.step({ latitude, longitude: 10 }, 3, false)
    }
    await sail(54.05, 3000)
    expect(course!.pointIndex).toBe(1)
    await sail(54.0975, 100) // no question here …
    await sail(54.0995, 100) // … nor at the mark, 55 m on
    await sail(54.0975, 100)
    await sail(54.08, 3000) // on the way back
    expect(course!.pointIndex).toBe(2)
  })

  it('moored: lies at a berth from now on, one still snapshot per minute in real time', async () => {
    const now = new Date('2026-12-01T10:03:30Z')
    const code = await runSimulator(['moored', '--url', url, '--harbour', 'laboe', '--minutes', '10'], {
      pool,
      out,
      now: () => now,
      sleep: async () => {},
    })
    expect(code).toBe(0)
    const { rows } = await pool.query<{ n: number; places: number; fastest: number }>(
      `SELECT count(*)::int AS n, count(DISTINCT round(ST_Y(position::geometry)::numeric, 3))::int AS places, max(sog) AS fastest FROM records`,
    )
    expect(rows[0]).toMatchObject({ n: 11, places: 1 }) // 10:03 … 10:13, all at Laboe
    expect(rows[0]!.fastest).toBeLessThan(0.3) // still
    expect(lines).not.toContain('destination: the end of kiel-laboe') // no route, no destination
    expect(await runSimulator(['moored', '--url', url, '--harbour', 'atlantis'], { pool, out })).toBe(1)
  })

  it('uses a given key without database access', async () => {
    await upsertBoat(pool, DEMO_BOAT)
    const { token } = await createKey(pool, DEMO_BOAT, 'simulator')
    const code = await runSimulator(['lock', '--url', url, '--key', token, '--from', '2026-11-20'], { out })
    expect(code).toBe(0)
    expect(await count('SELECT count(*)::int AS n FROM records')).toBe(80) // follows the canal's bends
  })

  it('explains unknown scenarios and routes', async () => {
    expect(await runSimulator(['sail-to-mars', '--url', url], { pool, out })).toBe(1)
    expect(await runSimulator(['live', '--url', url, '--route', 'nowhere'], { pool, out })).toBe(1)
    expect(await runSimulator(['list'], { out })).toBe(0)
    expect(lines.join('\n')).toContain('kiel-oslo')
  })
})
