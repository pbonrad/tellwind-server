import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { expectedDuration } from '../src/planned/history.ts'
import { previewRoutes } from '../src/planned/routes.ts'
import { parseRoutes } from '../src/planned/parse.ts'
import { arrivalRadius, averageSpeed, locate } from '../src/planned/progress.ts'
import { createShare } from '../src/shares/shares.ts'
import { SimulatedWeather } from '../src/sim/fake-weather.ts'
import { KIEL } from '../src/sim/voyage.ts'
import { KNOT } from '../src/tracks/params.ts'
import { createTrip } from '../src/trips/trips.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'
import { rec } from './helpers/voyage.ts'

const BOAT = 'urn:mrn:signalk:uuid:dddddddd-0000-0000-0000-0000000000d0'
const quiet = { info() {}, warn() {}, error() {}, debug() {} }
const MIN = 60_000
const NM = 1852
/** About 1 m in latitude. */
const M = 1 / 111_195
/** [lon, lat] so many nautical miles north and east of Kiel. */
const at = (north: number, east = 0): number[] => [KIEL.lon + (east * NM * M) / Math.cos((KIEL.lat * Math.PI) / 180), KIEL.lat + north * NM * M]
const boatAt = (north: number, east = 0) => ({ lat: at(north, east)[1]!, lon: at(north, east)[0]! })

describe('on a route (pure)', () => {
  const north = [at(0), at(4), at(10)]

  it('distance to the nearest point and along the route to its end, and only the line ahead', () => {
    const here = locate(north, boatAt(3, 1), 0)
    expect(here.offset / NM).toBeCloseTo(1, 1)
    expect(here.along / NM).toBeCloseTo(3, 1)
    expect(here.remaining / NM).toBeCloseTo(8, 1)
    expect(here.line).toHaveLength(4) // boat, nearest point, the two points ahead
    expect(here.line[0]).toEqual(at(3, 1))
    expect(here.line.slice(2)).toEqual([at(4), at(10)])
    expect(Math.min(...here.line.map((p) => p[1]!))).toBeGreaterThan(at(2.9)[1]!)
  })

  it('reversed, before the start, beyond the end, and scaled to the stored length', () => {
    expect(locate([...north].reverse(), boatAt(3), 0).remaining / NM).toBeCloseTo(3, 1)
    expect(locate(north, boatAt(-2), 0).remaining / NM).toBeCloseTo(12, 1)
    expect(locate(north, boatAt(12), 0).remaining / NM).toBeCloseTo(2, 1)
    expect(locate(north, boatAt(5), 0, 20 * NM).remaining / NM).toBeCloseTo(10, 1)
  })

  it('the same spot twice: what was sailed decides (out and back, round trip, crossing)', () => {
    const outAndBack = [at(0), at(10), at(10, 0.1), at(0, 0.1)]
    expect(locate(outAndBack, boatAt(3, 0.05), 3 * NM).remaining / NM).toBeCloseTo(17.2, 0)
    expect(locate(outAndBack, boatAt(3, 0.05), 17 * NM).remaining / NM).toBeCloseTo(3, 0)
    const round = [at(0), at(5), at(5, 5), at(0, 5), at(0)]
    expect(locate(round, boatAt(0), 0).remaining / NM).toBeCloseTo(20, 0)
    expect(locate(round, boatAt(0), 21 * NM).remaining / NM).toBeCloseTo(0, 0)
  })

  it('across the date line', () => {
    const line = [[179.9, 0], [-179.9, 0]]
    const here = locate(line, { lat: 0, lon: 179.95 }, 0)
    expect(here.offset).toBeLessThan(1)
    expect(here.remaining).toBeCloseTo(0.15 * 111_195, -2)
  })

  it('expected duration: the median, with the shortest and longest', () => {
    expect(expectedDuration([])).toBeNull()
    expect(expectedDuration([300])).toEqual({ medianSeconds: 300, minSeconds: 300, maxSeconds: 300, count: 1 })
    expect(expectedDuration([500, 100, 9000])).toMatchObject({ medianSeconds: 500, minSeconds: 100, maxSeconds: 9000, count: 3 })
    expect(expectedDuration([100, 200, 300, 401])?.medianSeconds).toBe(250)
  })

  it('a smaller arrival circle on short routes', () => {
    expect([arrivalRadius(20 * NM), arrivalRadius(2 * NM), arrivalRadius(500)]).toEqual([NM, NM / 2, 300])
  })
})

describe('the speed under way (pure)', () => {
  const leg = (from: number, to: number, knots: number, minutes = 5) => ({ from: boatAt(from), to: boatAt(to), seconds: minutes * 60, sog: knots * KNOT })

  it('without the time at a lock; all of it with too little sailing elsewhere; none with too little at all', () => {
    const sailed = [leg(0, 0.5, 6), leg(0.5, 1, 6), leg(1, 1.5, 6)]
    const locked = [leg(1.5, 2, 3), leg(2, 2, 0), leg(2, 2, 0)]
    expect(averageSpeed([...sailed, ...locked], [boatAt(2)])! / KNOT).toBeCloseTo(6, 5)
    expect(averageSpeed([...sailed, ...locked], [])! / KNOT).toBeCloseTo(3.5, 5)
    expect(averageSpeed([sailed[0]!, ...locked], [boatAt(2)])! / KNOT).toBeCloseTo(2.25, 5)
    expect(averageSpeed([sailed[0]!], [])).toBeNull()
    // a record that passed the lock between two fixes
    expect(averageSpeed([leg(0, 1, 6, 10), leg(1, 3, 2, 10)], [boatAt(2)])! / KNOT).toBeCloseTo(6, 5)
  })
})

describe('destination (API)', () => {
  let pool: Pool
  let app: FastifyInstance
  let url: string
  let cookie: string
  let boatId: string
  let keyId: string

  beforeAll(async () => {
    pool = await testPool()
    const server = await startServer(pool, {}, false, undefined, { weather: new SimulatedWeather() })
    app = server.app
    url = server.url
  })
  afterAll(async () => {
    await app.close()
    await pool.end()
  })
  beforeEach(async () => {
    await resetData(pool)
    boatId = (await upsertBoat(pool, BOAT)).id
    keyId = (await createKey(pool, BOAT)).key.id
    cookie = await login(url, pool)
  })

  const req = (path: string, opts: Partial<Parameters<typeof call>[2]> = {}) =>
    call(url, `/api/v1/boats/{boatId}${path}`, { cookie, ...opts, params: { boatId, ...opts?.params } })
  const gpx = (...routes: number[][][]) =>
    `<gpx creator="x">${routes.map((r, i) => `<rte><name>r${i}</name>${r.map(([lon, lat]) => `<rtept lat="${lat}" lon="${lon}"/>`).join('')}</rte>`).join('')}</gpx>`
  const file = (body: string, path = '/routes', query: Record<string, string> = {}) =>
    req(path, { method: 'POST', body, query, headers: { 'content-type': 'application/gpx+xml' } } as never)
  const addRoute = async (...points: number[][]) => ((await file(gpx(points))).body as any).routes[0].route.id as string
  const set = (routeId: string, reverse = false) => req('/destination', { method: 'PUT', body: { routeId, reverse } })
  const dashboard = async () => (await req('/dashboard')).body as any
  const proposals = async () => ((await req('/destinations')).body as any).destinations as any[]
  const history = async () => (await pool.query('SELECT outcome, route_id FROM boat_destinations ORDER BY id')).rows.map((r) => r.outcome)

  /** A record ending `minutesAgo` before now, so many nm north and east of Kiel. */
  const recent = (minutesAgo: number, north: number, knots: number, east = 0) => {
    const ts = new Date(Date.now() - minutesAgo * MIN)
    ts.setUTCSeconds(0, 0)
    const p = boatAt(north, east)
    return rec(ts.toISOString(), { 'navigation.position': { latitude: p.lat, longitude: p.lon }, 'navigation.speedOverGround': knots * KNOT })
  }
  const store = async (...records: ReturnType<typeof recent>[]) => {
    await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), records })
    return new BackgroundWorker({ pool, log: quiet }).runOnce()
  }
  /** North at 6 kn, a record every 5 minutes: from `from` nm, the last `minutesAgo`. */
  const sail = (minutesAgo: number, from: number, count: number) =>
    Array.from({ length: count }, (_, i) => recent(minutesAgo + (count - 1 - i) * 5, from + (i + 1) * 0.5, 6))

  it('proposes the routes passing near the boat, in every direction that leads somewhere', async () => {
    expect(await proposals()).toEqual([]) // no position yet
    await store(recent(10, 0, 0), recent(5, 0, 0))
    const away = await addRoute(at(0), at(10))
    const past = await addRoute(at(-8, 1), at(8, 1))
    await addRoute(at(20), at(40))
    const found = await proposals()
    expect(found.map((p) => [p.routeId, p.reverse])).toEqual([[past, false], [past, true], [away, false]])
    expect(found[2]).toMatchObject({ home: false, position: { latitude: expect.closeTo(at(10)[1]!, 5) } })
    expect(found[2].distance / NM).toBeCloseTo(10, 0)
    expect(found[0].distance / NM).toBeCloseTo(9, 0)
  })

  it('refused where the boat is already, far from it, without a position, or without the route', async () => {
    const id = await addRoute(at(0), at(10))
    expect((await set(id)).status).toBe(409)
    await store(recent(10, 0, 0), recent(5, 0, 0))
    expect((await set(id, true)).status).toBe(409)
    expect((await set(await addRoute(at(20), at(40)))).status).toBe(409)
    expect((await set('999')).status).toBe(404)
    expect((await req('/destination', { method: 'PUT', body: { routeId: id } })).status).toBe(400)
    expect((await dashboard()).destination).toBeNull()
  })

  it('next destination while moored, then line, distance and ETA, then cleared on arrival', async () => {
    await store(recent(125, 0, 0), recent(120, 0, 0))
    const id = await addRoute(at(0), at(10))
    expect((await set(id)).status).toBe(204)
    expect((await set(id)).status).toBe(204) // again: nothing changes
    expect((await proposals()).map((p) => p.current)).toEqual([true])
    expect((await dashboard()).destination).toMatchObject({ routeId: id, reverse: false, eta: null, line: null, distance: expect.closeTo(10 * NM, -3) })

    await store(...sail(50, 0, 14)) // 7 nm
    const under = (await dashboard()).destination
    expect(under.distance / NM).toBeCloseTo(3, 1)
    expect(Date.parse(under.eta) - Date.parse(under.asOf)).toBeCloseTo(30 * MIN, -6)
    expect(under.line.coordinates[0][1]).toBeCloseTo(at(7)[1]!, 4)
    expect(under.line.coordinates).toHaveLength(3)

    expect((await store(...sail(20, 7, 5), recent(15, 9.6, 0), recent(10, 9.6, 0))).arrived).toEqual([boatId])
    expect((await dashboard()).destination).toBeNull()
    expect(await history()).toEqual(['arrived'])
  })

  it('history: tracks from one end to the other, either way, also from before the route; the usual duration', async () => {
    // out to 10 nm north in 100 min, a stop, back in 50 min (at 12 kn), then a short trip that ends elsewhere
    const back = (minutesAgo: number, from: number, count: number) =>
      Array.from({ length: count }, (_, i) => recent(minutesAgo + (count - 1 - i) * 5, from - (i + 1), 12))
    await store(recent(400, 0, 0), recent(395, 0, 0), ...sail(295, 0, 20), recent(290, 10, 0), recent(250, 10, 0))
    await store(...back(195, 10, 10), recent(190, 0, 0), recent(150, 0, 0))
    await store(...sail(105, 0, 6), recent(100, 3, 0), recent(60, 3, 0))
    const id = await addRoute(at(0), at(5, 0.3), at(10))
    const { status, body } = await req(`/routes/{routeId}/sailings`, { params: { routeId: id } } as never)
    expect(status).toBe(200)
    const h = body as any
    expect(h.sailings.map((s: any) => s.reverse)).toEqual([true, false]) // newest first: back, then out
    expect(h.sailings[0].track.end.position.latitude).toBeCloseTo(at(0)[1]!, 2)
    const [backTrack, outTrack] = h.sailings.map((s: any) => s.track.durationSeconds)
    expect(backTrack).toBeLessThan(outTrack) // back at twice the speed
    expect(h.expected).toEqual({ count: 2, minSeconds: backTrack, maxSeconds: outTrack, medianSeconds: Math.round((backTrack + outTrack) / 2) })

    // another way between the same ends, far longer than what was sailed: listed, but no word on the usual time
    const detour = await addRoute(at(0), at(5, 6), at(10))
    const around = (await req(`/routes/{routeId}/sailings`, { params: { routeId: detour } } as never)).body as any
    expect(around.sailings).toHaveLength(2)
    expect(around.expected).toBeNull()

    // as a file for a plotter: from start to end, every waypoint named
    const file = await call(url, '/api/v1/boats/{boatId}/routes/{routeId}/export', { cookie, params: { boatId, routeId: id } })
    expect(file.status).toBe(200)
    expect(file.headers.get('content-type')).toBe('application/gpx+xml; charset=utf-8')
    expect(file.headers.get('content-disposition')).toMatch(/^attachment; filename="tellwind-route-[a-z0-9-]+\.gpx"$/)
    const read = parseRoutes(Buffer.from(file.body as string))
    expect(read).toHaveLength(1)
    expect(read[0]!.coordinates).toHaveLength(3)
    expect(read[0]!.coordinates[1]![1]).toBeCloseTo(at(5)[1]!, 5)
    expect(file.body).toContain('<name>002</name>')
    expect((await call(url, '/api/v1/boats/{boatId}/routes/{routeId}/export', { cookie, params: { boatId, routeId: '999' } })).status).toBe(404)
    expect((await call(url, '/api/v1/boats/{boatId}/routes/{routeId}/export', { params: { boatId, routeId: id } })).status).toBe(401)

    // all of them in one file, the oldest first, with their full lines: here again nothing is new
    const all = await call(url, '/api/v1/boats/{boatId}/routes/export', { cookie, params: { boatId } })
    expect(all.status).toBe(200)
    expect(all.headers.get('content-disposition')).toMatch(/^attachment; filename="tellwind-routes-\d{4}-\d\d-\d\d\.gpx"$/)
    const list = ((await call(url, '/api/v1/boats/{boatId}/routes', { cookie, params: { boatId } })).body as any).routes
    const parsed = parseRoutes(Buffer.from(all.body as string))
    expect(parsed).toHaveLength(list.length)
    expect(parsed.map((r) => r.coordinates.length)).toEqual(list.map((r: any) => r.pointCount).reverse())
    expect((await previewRoutes(pool, boatId, parsed)).map((r) => r.outcome)).toEqual(list.map(() => 'unchanged'))
    expect((await call(url, '/api/v1/boats/{boatId}/routes/export', { params: { boatId } })).status).toBe(401)
    expect((await call(url, '/api/v1/boats/{boatId}/routes/export', { cookie, params: { boatId: '999999' } })).status).toBe(404)

    const elsewhere = await addRoute(at(20), at(40))
    expect((await req(`/routes/{routeId}/sailings`, { params: { routeId: elsewhere } } as never)).body).toEqual({ sailings: [], expected: null })
    expect((await req(`/routes/{routeId}/sailings`, { params: { routeId: '999' } } as never)).status).toBe(404)
  })

  it('the weather ahead (0.28): from the boat at its own speed, arriving at the ETA, in both directions', async () => {
    const ahead = () => req('/destination/weather')
    expect(await ahead()).toMatchObject({ status: 404, body: { error: 'no_destination' } })
    await store(recent(125, 0, 0), recent(120, 0, 0))
    const id = await addRoute(at(0), at(10))
    await set(id)
    expect(await ahead()).toMatchObject({ status: 409, body: { error: 'not_underway' } }) // moored

    await store(...sail(5, 0, 14)) // 7 nm at 6 kn
    const { destination } = await dashboard()
    expect(destination.along / NM).toBeCloseTo(7, 1)
    const { status, body } = (await ahead()) as { status: number; body: any }
    expect(status).toBe(200)
    expect(body).toMatchObject({ routeId: id, reverse: false, ownSpeed: true, asOf: destination.asOf })
    expect(body.from).toBeCloseTo(destination.along, 0)
    expect(body.speed / KNOT).toBeCloseTo(6, 1)
    expect(body.distance / NM).toBeCloseTo(3, 1)
    expect(Math.abs(Date.parse(body.arrive) - Date.parse(destination.eta))).toBeLessThan(5000)
    expect(body.points[0].position.latitude).toBeCloseTo(at(7)[1]!, 3)
    expect(body.points.at(-1).position.latitude).toBeCloseTo(at(10)[1]!, 3)

    // the same route the other way: drawn from the north, sailed from its end
    const other = await addRoute(at(12), at(0))
    await set(other, true)
    const back = (await ahead()).body as any
    expect(back).toMatchObject({ routeId: other, reverse: true })
    expect(back.from / NM).toBeCloseTo(7, 1)
    expect(back.points[0].position.latitude).toBeCloseTo(at(7)[1]!, 3)
    expect(back.points.at(-1).position.latitude).toBeCloseTo(at(12)[1]!, 3)

    await pool.query("UPDATE ingest_batches SET received_at = now() - interval '1 hour'") // offline
    expect(await ahead()).toMatchObject({ status: 409, body: { error: 'not_underway' } })
    expect((await dashboard()).destination.along).toBeNull()
  })

  it('locks and opening bridges ahead are in the ETA (0.37), those behind are not', async () => {
    await store(recent(125, 0, 0), recent(120, 0, 0))
    const [out, back] = [await addRoute(at(0), at(20)), await addRoute(at(20), at(0))]
    const place = (routeId: string, kind: string, north: number, distance: number, details: object) =>
      pool.query(`INSERT INTO route_features (route_id, kind, name, position, distance_m, details) VALUES ($1, $2, 'Here', ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography, $5, $6)`, [routeId, kind, ...at(north), distance * NM, JSON.stringify(details)])
    for (const [id, along] of [[out, (n: number) => n], [back, (n: number) => 20 - n]] as const) {
      await place(id, 'lock', 3, along(3), {})
      await place(id, 'lock', 10, along(10), {})
      await place(id, 'bridge', 10.1, along(10.1), { opens: true, clearance: 3 })
      await place(id, 'bridge', 15, along(15), { opens: true, clearance: 3 })
    }
    await req('/details', { method: 'PATCH', body: { airHeight: 17 } })
    await set(out)
    await store(...sail(5, 0, 14)) // 7 nm at 6 kn
    const plain = (await dashboard()).destination
    expect(plain.stops).toEqual([]) // the worker has not looked yet
    await pool.query('UPDATE planned_routes SET features_checked_at = now()')

    const { destination } = await dashboard()
    expect(destination.stops.map((s: any) => [s.kind, s.seconds, s.ids.length])).toEqual([['lock', 1200, 2], ['bridge', 600, 1]])
    expect(destination.stops.map((s: any) => Math.round(s.along / NM))).toEqual([3, 8])
    expect(Math.abs(Date.parse(destination.eta) - Date.parse(plain.eta) - 30 * MIN)).toBeLessThan(2 * MIN)
    // the weather ahead goes by the same clock
    const ahead = (await req('/destination/weather')).body as any
    expect(Math.abs(Date.parse(ahead.arrive) - Date.parse(destination.eta))).toBeLessThan(5000)

    // the same way on a route drawn from the other end
    await set(back, true)
    const other = (await dashboard()).destination
    expect(other.stops.map((s: any) => [s.kind, Math.round(s.along / NM)])).toEqual([['lock', 3], ['bridge', 8]])
    expect(Math.abs(Date.parse(other.eta) - Date.parse(destination.eta))).toBeLessThan(MIN)
  })

  it('a lock closed for longer than the boat waits (0.37): no ETA but until when; a short wait is in it; share pages say neither', async () => {
    const tripId = await createTrip(pool, boatId, { title: 'Now', start: new Date(Date.now() - 180 * MIN).toISOString(), end: new Date(Date.now() + 600 * MIN).toISOString() })
    const { token } = await createShare(pool, boatId, { tripId }, null)
    await store(recent(125, 0, 0), recent(120, 0, 0))
    const id = await addRoute(at(0), at(20))
    await pool.query(`INSERT INTO route_features (route_id, kind, name, position, distance_m, details) VALUES ($1, 'lock', 'Here', ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography, $4, '{"register": {"source": "nl", "ref": "lock-1", "parts": 1}}')`, [id, ...at(10), 10 * NM])
    await pool.query('UPDATE planned_routes SET features_checked_at = now()')
    await pool.query(`INSERT INTO waterway_objects (source, ref, kind, name, position, details) VALUES ('nl', 'lock-1', 'lock', 'Here', ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography, '{"phone": null, "note": null, "hours": "7"}')`, at(10))
    await set(id)
    await store(...sail(5, 0, 14)) // 7 nm at 6 kn: at the lock in half an hour
    const plain = (await dashboard()).destination
    expect(plain).toMatchObject({ closed: null, stops: [{ wait: 0, closed: null }] })

    // worked once a day for an hour, `minutes` from now on
    const opens = async (minutes: number) => {
      const t = new Date(Date.now() + minutes * MIN)
      const from = t.getUTCHours() * 60 + t.getUTCMinutes()
      const hours = { seasons: [{ from: '01-01', days: Array(7).fill([[from, from + 60, 'yes']]) }], holidays: [], dates: [] }
      await pool.query(`INSERT INTO waterway_schedules (source, ref, zone, hours) VALUES ('nl', '7', 'UTC', $1) ON CONFLICT (source, ref) DO UPDATE SET hours = excluded.hours`, [JSON.stringify(hours)])
    }
    await opens(85)
    const waits = (await dashboard()).destination
    expect(waits.stops[0].wait / 60).toBeGreaterThan(50)
    expect(Date.parse(waits.eta) - Date.parse(plain.eta)).toBeCloseTo(waits.stops[0].wait * 1000, -4)
    expect(Date.parse(((await req('/destination/weather')).body as any).arrive)).toBeCloseTo(Date.parse(waits.eta), -4)

    await opens(300)
    const shut = (await dashboard()).destination
    expect(shut).toMatchObject({ eta: null, closed: { until: expect.any(String) }, stops: [{ kind: 'lock', wait: 0, closed: { until: shut.closed.until } }] })
    expect(shut.distance).toBeGreaterThan(0)
    const shared = ((await call(url, '/api/v1/shared/{token}', { params: { token } })).body as any).destination
    expect(shared.eta).toBeNull()
    expect(Object.keys(shared).sort()).toEqual(['asOf', 'distance', 'eta', 'home', 'line', 'place', 'position'])
  })

  it('a stop short of it keeps the destination', async () => {
    await store(recent(125, 0, 0), recent(120, 0, 0))
    await set(await addRoute(at(0), at(10)))
    expect((await store(...sail(60, 0, 12), recent(55, 6, 0), recent(50, 6, 0))).arrived).toEqual([])
    expect((await dashboard()).destination.distance / NM).toBeCloseTo(4, 1)
  })

  it('a round trip is over only after leaving', async () => {
    await store(recent(125, 0, 0), recent(120, 0, 0))
    const round = await addRoute(at(0), at(4), at(4, 1), at(0, 0.05))
    expect((await set(round)).status).toBe(204)
    expect((await store(recent(110, 0, 0))).arrived).toEqual([])
    await store(...sail(60, 0, 8))
    expect((await dashboard()).destination).not.toBeNull()
    const back = Array.from({ length: 8 }, (_, i) => recent(50 - i * 5, 4 - (i + 1) * 0.5, 6, 0.5))
    expect((await store(...back, recent(10, 0, 0), recent(5, 0, 0))).arrived).toEqual([boatId])
  })

  it('off the route only the name; offline under way no distance', async () => {
    await store(...sail(50, 0, 6))
    const id = await addRoute(at(0), at(10))
    await set(id)
    await pool.query("UPDATE ingest_batches SET received_at = now() - interval '1 hour'")
    expect((await dashboard()).destination).toMatchObject({ distance: null, eta: expect.any(String), line: { type: 'LineString' }, asOf: expect.any(String) })
    const off = Array.from({ length: 7 }, (_, i) => recent(40 - i * 6, 3, 10, i + 1))
    await store(...off)
    expect((await dashboard()).destination).toMatchObject({ routeId: id, distance: null, eta: null, line: null })
  })

  it('replace, remove, and deleting the route', async () => {
    await store(recent(10, 0, 0), recent(5, 0, 0))
    const [a, b] = [await addRoute(at(0), at(10)), await addRoute(at(0), at(0, 10))]
    await set(a)
    await set(b)
    expect((await dashboard()).destination.routeId).toBe(b)
    expect((await req('/destination', { method: 'DELETE' })).status).toBe(204)
    expect((await req('/destination', { method: 'DELETE' })).status).toBe(204)
    await set(a)
    expect((await req('/routes/{routeId}', { method: 'DELETE', params: { routeId: a } })).status).toBe(204)
    expect((await dashboard()).destination).toBeNull()
    expect(await history()).toEqual(['replaced', 'removed', 'removed'])
    await set(b)
    await pool.query('DELETE FROM boats WHERE id = $1', [boatId]) // a deleted boat takes everything along
    expect(await history()).toEqual([])
  })

  it('import: the destination only when asked for, only with one route near the boat', async () => {
    await store(recent(10, 0, 0), recent(5, 0, 0))
    const near = gpx([at(0), at(10)])
    expect((await file(near, '/routes/preview')).body).toMatchObject({ destination: { ok: true, problem: null } })
    expect((await file(near)).body).toMatchObject({ destination: null })
    expect((await dashboard()).destination).toBeNull()
    // the same file again, now as the destination
    expect((await file(near, '/routes', { destination: 'true' })).body).toMatchObject({ routes: [{ outcome: 'unchanged' }], destination: { ok: true } })
    const { routeId } = (await dashboard()).destination

    const far = gpx([at(20), at(40)])
    expect((await file(far, '/routes/preview')).body).toMatchObject({ destination: { ok: false, problem: 'not_near' } })
    expect((await file(far, '/routes', { destination: 'true' })).body).toMatchObject({ routes: [{ outcome: 'added' }], destination: { ok: false, problem: 'not_near' } })
    const two = gpx([at(0), at(5)], [at(0), at(6)])
    expect((await file(two, '/routes', { destination: 'true' })).body).toMatchObject({ destination: { ok: false, problem: 'several_routes' } })
    expect((await dashboard()).destination.routeId).toBe(routeId)
  })

  it('share pages: only under way and only the way ahead, never the next destination', async () => {
    const iso = (minutes: number) => new Date(Date.now() + minutes * MIN).toISOString()
    const tripId = await createTrip(pool, boatId, { title: 'Now', start: iso(-180), end: iso(600) })
    const { token } = await createShare(pool, boatId, { tripId }, null)
    const view = async () => (await call(url, '/api/v1/shared/{token}', { params: { token } })).body as any
    await store(recent(125, 0, 0), recent(120, 0, 0))
    await set(await addRoute(at(0), at(10)))
    expect(await view()).toMatchObject({ live: true, destination: null, mooring: { marked: false } })
    await store(...sail(50, 0, 14))
    const { destination } = await view()
    expect(Object.keys(destination).sort()).toEqual(['asOf', 'distance', 'eta', 'home', 'line', 'place', 'position'])
    for (const [, lat] of destination.line.coordinates) expect(lat).toBeGreaterThan(at(6.9)[1]!)
  })
})
