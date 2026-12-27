import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { legUnderway, matchLegs, type LegTrack } from '../src/trips/legs.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'
import { voyage } from './helpers/voyage.ts'

const BOAT = 'urn:mrn:signalk:uuid:dddddddd-0000-0000-0000-0000000000e0'
const NM = 1852
const HOUR = 3_600_000
const DAY = 24 * HOUR
const quiet = { info() {}, warn() {}, error() {}, debug() {} }

/** Harbours 10 nm apart, going north from A; A2 is a berth in A. */
const LAT = { A: 54, A2: 54.002, B: 54 + 10 / 60, C: 54 + 20 / 60, D: 54 + 30 / 60 }
type Harbour = keyof typeof LAT
const pos = (h: Harbour) => ({ latitude: LAT[h], longitude: 10 })
const miles = (a: Harbour, b: Harbour) => Math.abs(LAT[a] - LAT[b]) * 60 * NM

describe('which legs were sailed (pure)', () => {
  const end = (h: Harbour) => ({ place: null, position: pos(h), home: false })
  const leg = (s: string, distance?: number) => {
    const [a, b] = s.split('-') as [Harbour, Harbour]
    return { from: end(a), to: end(b), distance: distance ?? miles(a, b) }
  }
  const track = (s: string, i: number, distance?: number): LegTrack => {
    const [a, b] = s.split('-') as [Harbour, Harbour]
    return { id: String(i), start: pos(a), end: pos(b), startTs: new Date(i * DAY), distance: distance ?? miles(a, b) }
  }
  const match = (legs: string[], tracks: string[]) =>
    matchLegs(legs.map((l) => leg(l)), tracks.map((t, i) => track(t, i))).map((m) => m && [m.first, m.last])

  it('in order, in their direction, each track once', () => {
    expect(match(['A-B', 'B-C'], ['A-B'])).toEqual([[0, 0], null])
    expect(match(['A-B', 'B-A', 'A-B'], ['A-B', 'B-A'])).toEqual([[0, 0], [1, 1], null])
    expect(match(['A-B'], ['B-A'])).toEqual([null])
    expect(match(['A-B', 'A-B'], ['A-B'])).toEqual([[0, 0], null])
    expect(match(['A-B'], [])).toEqual([null])
    expect(match([], ['A-B'])).toEqual([])
  })

  it('a skipped leg does not stop the later ones', () => {
    expect(match(['A-B', 'B-C', 'C-D'], ['A-B', 'C-D'])).toEqual([[0, 0], null, [1, 1]])
    // the first leg sailed at the end only would cost the two others
    expect(match(['A-B', 'B-C', 'C-B'], ['B-C', 'C-B', 'A-B'])).toEqual([null, [0, 0], [1, 1]])
  })

  it('a leg over several tracks, from the last time it left; as few tracks as possible', () => {
    expect(match(['A-C', 'C-D'], ['A-B', 'B-C', 'C-D'])).toEqual([[0, 1], [2, 2]])
    expect(match(['A-C'], ['A-B', 'B-A', 'A-C'])).toEqual([[2, 2]])
    expect(match(['A-B', 'C-B'], ['A-C', 'C-B'])).toEqual([null, [1, 1]])
  })

  it('the leg being sailed: left from its start and near its line; the destination decides', () => {
    const line = (s: string) => {
      const [a, b] = s.split('-') as [Harbour, Harbour]
      return { ...leg(s), geometry: { type: 'LineString' as const, coordinates: [[10, LAT[a]], [10, LAT[b]]] } }
    }
    const legs = ['A-B', 'B-C', 'C-D', 'B-D'].map(line)
    const at = (from: Harbour, lat: number, lon = 10) => ({ start: pos(from), end: { latitude: lat, longitude: lon } })
    expect(legUnderway(legs, -1, [], null)).toBe(-1)
    expect(legUnderway(legs, -1, [at('A', 54.05)], null)).toBe(0)
    expect(legUnderway(legs, 0, [at('B', 54.2)], null)).toBe(1)
    // after a stop on the way; from somewhere else; far off the line; bound for another place
    expect(legUnderway(legs, 0, [at('B', 54.2), at('A2', 54.25)], null)).toBe(1)
    expect(legUnderway(legs, 0, [at('D', 54.4)], null)).toBe(-1)
    expect(legUnderway(legs, 0, [at('B', 54.2, 10.3)], null)).toBe(-1)
    expect(legUnderway(legs, 0, [at('B', 54.2)], pos('A'))).toBe(-1)
    // a later leg only when bound for its end
    expect(legUnderway(legs, 0, [at('C', 54.4)], null)).toBe(-1)
    expect(legUnderway(legs, 0, [at('C', 54.4)], pos('D'))).toBe(2)
    expect(legUnderway(legs, 0, [at('B', 54.2)], pos('D'))).toBe(3)
  })

  it('a round trip is not sailed by changing the berth where it starts', () => {
    const round = leg('A-A', 20 * NM)
    expect(matchLegs([round], [track('A-A2', 0)])).toEqual([null])
    expect(matchLegs([round], [track('A-A2', 0), track('A2-A', 1, 19 * NM)])).toEqual([{ first: 1, last: 1 }])
  })
})

describe('trip legs (API)', () => {
  let pool: Pool
  let app: FastifyInstance
  let url: string
  let cookie: string
  let boatId: string
  let keyId: string

  beforeAll(async () => {
    pool = await testPool()
    ;({ app, url } = await startServer(pool))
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
  const addRoute = async (a: Harbour, b: Harbour) => {
    const body = `<gpx creator="Planner"><rte>${[a, b].map((h) => `<rtept lat="${LAT[h]}" lon="10"/>`).join('')}</rte></gpx>`
    const res = await req('/routes', { method: 'POST', body, headers: { 'content-type': 'application/gpx+xml' } } as never)
    return (res.body as any).routes[0].route.id as string
  }
  const newTrip = async (from: number, to: number, title = 'Summer') =>
    ((await req('/trips', { method: 'POST', body: { title, start: new Date(from).toISOString(), end: new Date(to).toISOString() } })).body as any).id as string
  const put = (tripId: string, legs: Array<[string, boolean]>) =>
    req('/trips/{tripId}/legs', { method: 'PUT', params: { tripId }, body: { legs: legs.map(([routeId, reverse]) => ({ routeId, reverse })) } })
  const trip = async (tripId: string) => (await req('/trips/{tripId}', { params: { tripId } })).body as any
  const states = async (tripId: string) => (await trip(tripId)).legs.map((l: any) => l.state)
  /** Lies in A, sails 10 nm north to B and lies there; ended hours ago. */
  const sailToB = async (start: number) => {
    const { records } = voyage(new Date(Math.floor(start / 300_000) * 300_000).toISOString(), [{ stay: 30 }, { sail: 100, knots: 6, bearing: 0 }, { stay: 60 }], {
      from: { lat: LAT.A, lon: 10 },
    })
    await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), records })
    await new BackgroundWorker({ pool, log: quiet }).runOnce()
  }

  it('a planned trip: legs in order and direction, gaps, summed up in the list', async () => {
    const [ab, cb, cd] = [await addRoute('A', 'B'), await addRoute('C', 'B'), await addRoute('C', 'D')]
    const id = await newTrip(Date.now() + 100 * DAY, Date.now() + 120 * DAY)
    expect(await trip(id)).toMatchObject({ legs: [], plan: null })
    const res = await put(id, [[ab, false], [cb, true], [cd, false]])
    expect(res.status).toBe(200)
    const { legs, plan } = res.body as any
    expect(legs.map((l: any) => [l.routeId, l.reverse, l.gap, l.state])).toEqual([
      [ab, false, false, 'next'],
      [cb, true, false, 'open'],
      [cd, false, false, 'open'],
    ])
    expect(legs[1].from.position.latitude).toBeCloseTo(LAT.B, 5)
    expect(legs[1].geometry.coordinates.at(-1)[1]).toBeCloseTo(LAT.C, 5)
    expect(plan).toMatchObject({ legs: 3, sailed: 0, sailedDistance: 0, routeIds: [ab, cb, cd] })
    expect(plan.distance / NM).toBeCloseTo(30, 0)
    expect(((await req('/trips')).body as any).trips[0].plan).toEqual(plan)

    // the time at locks and bridges (0.37), on the trip's own page
    await pool.query(`INSERT INTO route_features (route_id, kind, name, position, distance_m, details) VALUES ($1, 'lock', 'Here', ST_GeogFromText('POINT(10 54.1)'), 11000, '{}')`, [cb])
    await pool.query('UPDATE planned_routes SET features_checked_at = now()')
    expect((await trip(id)).legs.map((l: any) => l.stopSeconds)).toEqual([0, 1200, 0])

    // turned round and shortened: the list is replaced
    const second = (await put(id, [[ab, true], [cd, false]])).body as any
    expect(second.legs.map((l: any) => l.gap)).toEqual([false, true])

    // deleting a route takes its legs along; the trip stays
    expect((await req('/routes/{routeId}', { method: 'DELETE', params: { routeId: ab } })).status).toBe(204)
    expect((await trip(id)).legs.map((l: any) => l.routeId)).toEqual([cd])
    expect(((await put(id, [])).body as any).plan).toBeNull()
  })

  it('refuses unknown routes and keeps the old legs; 404 for an unknown trip; at most 100', async () => {
    const ab = await addRoute('A', 'B')
    const id = await newTrip(Date.now() + DAY, Date.now() + 9 * DAY)
    await put(id, [[ab, false]])
    const other = (await upsertBoat(pool, `${BOAT.slice(0, -1)}1`)).id
    const { rows } = await pool.query(
      `INSERT INTO planned_routes (boat_id, geom, point_count, distance_m, start_position, end_position, source, geom_hash)
       SELECT $1, geom, point_count, distance_m, start_position, end_position, source, geom_hash FROM planned_routes WHERE id = $2 RETURNING id::text`,
      [other, ab],
    )
    expect((await put(id, [[ab, false], [rows[0].id, false]])).status).toBe(422)
    expect((await put(id, [['x', false]])).status).toBe(422)
    expect((await trip(id)).legs).toHaveLength(1)
    expect((await put('999999', [[ab, false]])).status).toBe(404)
    expect((await put(id, Array.from({ length: 101 }, () => [ab, false] as [string, boolean]))).status).toBe(400)
  })

  it('under way: sailed legs with their track, the next one proposed first, nothing next once over', async () => {
    const [bc, ab] = [await addRoute('B', 'C'), await addRoute('A', 'B')]
    await addRoute('B', 'D') // newest: would come first
    const start = Date.now() - 6 * HOUR
    const id = await newTrip(start - HOUR, Date.now() + 5 * DAY)
    await put(id, [[ab, false], [bc, false], [bc, true]])
    expect(await states(id)).toEqual(['next', 'open', 'open'])
    await sailToB(start)
    const t = await trip(id)
    expect(t.legs.map((l: any) => l.state)).toEqual(['sailed', 'next', 'open'])
    expect(t.legs[0].trackIds).toEqual([t.tracks[0].id])
    expect(t.legs[0].sailedAt).toBe(t.tracks[0].start.ts)
    const { destinations } = (await req('/destinations')).body as any
    expect(destinations[0]).toMatchObject({ routeId: bc, reverse: false, nextLegOf: 'Summer' })
    expect(destinations.slice(1).every((d: any) => d.nextLegOf === null)).toBe(true)
    // suggested, never set
    expect(((await req('/dashboard')).body as any).destination).toBeNull()

    await req('/trips/{tripId}', { method: 'PATCH', params: { tripId: id }, body: { end: new Date(Date.now() - 1000).toISOString() } })
    expect(await states(id)).toEqual(['sailed', 'skipped', 'skipped'])
    expect(((await req('/destinations')).body as any).destinations.every((d: any) => d.nextLegOf === null)).toBe(true)
  })

  it('the leg being sailed is under way until its track is finished, also for visitors', async () => {
    const [ab, bc, ba] = [await addRoute('A', 'B'), await addRoute('B', 'C'), await addRoute('B', 'A')]
    const id = await newTrip(Date.now() - DAY, Date.now() + 5 * DAY)
    await put(id, [[ab, false], [bc, false]])
    const link = (await req('/trips/{tripId}/shares', { method: 'POST', params: { tripId: id }, body: { showPlan: true } })).body as any
    // half an hour in A, then an hour to the north, up to now
    const { records } = voyage(new Date(Math.floor((Date.now() - 90 * 60_000) / 300_000) * 300_000).toISOString(), [{ stay: 30 }, { sail: 60, knots: 6, bearing: 0 }], { from: { lat: LAT.A, lon: 10 } })
    await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), records })
    await new BackgroundWorker({ pool, log: quiet }).runOnce()
    expect(await states(id)).toEqual(['underway', 'open'])
    const { plan } = (await call(url, '/api/v1/shared/{token}', { params: { token: link.token } })).body as any
    expect(plan.map((l: any) => l.state)).toEqual(['underway', 'open'])
    expect(((await req('/destinations')).body as any).destinations[0]).toMatchObject({ routeId: ab, reverse: false, nextLegOf: 'Summer' })

    const bound = (routeId: string) => req('/destination', { method: 'PUT', body: { routeId, reverse: false } })
    expect((await bound(ab)).status).toBeLessThan(300)
    expect(await states(id)).toEqual(['underway', 'open'])
    expect((await bound(ba)).status).toBeLessThan(300) // turning back
    expect(await states(id)).toEqual(['next', 'open'])
  })

  it('a track outside the dates sails nothing; a trip starting later than in a week suggests nothing', async () => {
    const ab = await addRoute('A', 'B')
    await sailToB(Date.now() - 6 * HOUR)
    const id = await newTrip(Date.now() - HOUR, Date.now() + 5 * DAY)
    await put(id, [[ab, false]])
    expect(await states(id)).toEqual(['next'])
    await req('/trips/{tripId}', { method: 'PATCH', params: { tripId: id }, body: { start: new Date(Date.now() + 8 * DAY).toISOString(), end: new Date(Date.now() + 20 * DAY).toISOString() } })
    await put(id, [[ab, true]])
    expect(((await req('/destinations')).body as any).destinations.some((d: any) => d.nextLegOf)).toBe(false)
  })

  it('share links: the plan only where chosen and until the trip is over, without the routes behind it', async () => {
    const ab = await addRoute('A', 'B')
    const id = await newTrip(Date.now() + 30 * DAY, Date.now() + 40 * DAY)
    await put(id, [[ab, false]])
    const link = (await req('/trips/{tripId}/shares', { method: 'POST', params: { tripId: id }, body: {} })).body as any
    expect(link.showPlan).toBe(false)
    const view = async () => (await call(url, '/api/v1/shared/{token}', { params: { token: link.token } })).body as any
    const change = (showPlan: boolean) => req('/shares/{shareId}', { method: 'PATCH', params: { shareId: link.id }, body: { showPlan } })
    expect((await view()).plan).toBeNull()

    expect(((await change(true)).body as any).showPlan).toBe(true)
    const { plan } = await view()
    expect(plan).toHaveLength(1)
    expect(Object.keys(plan[0]).sort()).toEqual(['distance', 'from', 'gap', 'geometry', 'state', 'to'])
    expect(JSON.stringify(await view())).not.toContain('Planner')

    await req('/trips/{tripId}', { method: 'PATCH', params: { tripId: id }, body: { start: new Date(Date.now() - 9 * DAY).toISOString(), end: new Date(Date.now() - DAY).toISOString() } })
    expect((await view()).plan).toBeNull()
    await req('/trips/{tripId}', { method: 'PATCH', params: { tripId: id }, body: { end: new Date(Date.now() + DAY).toISOString() } })
    expect((await view()).plan).toHaveLength(1)
    await change(false)
    expect((await view()).plan).toBeNull()
  })

  it('a track link has no plan to show', async () => {
    await sailToB(Date.now() - 6 * HOUR)
    const { rows } = await pool.query('SELECT id::text FROM tracks WHERE boat_id = $1', [boatId])
    const link = (await req('/tracks/{trackId}/shares', { method: 'POST', params: { trackId: rows[0].id }, body: { showPlan: true } })).body as any
    expect(link.showPlan).toBe(false)
    expect(((await req('/shares/{shareId}', { method: 'PATCH', params: { shareId: link.id }, body: { showPlan: true } })).body as any).showPlan).toBe(false)
  })
})
