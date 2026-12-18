import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { setPassword } from '../src/auth/users.ts'
import { clearBoatData } from '../src/boat-data.ts'
import type { Pool } from '../src/db.ts'
import { upsertBoat } from '../src/keys.ts'
import { checkPendingRoutes, checkPendingTracks } from '../src/seamap/features.ts'
import { SeamapTiles, tileSource } from '../src/seamap/tiles.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'

/**
 * Bridges and locks renamed or removed by the owner or crew, for the whole boat (owner's decisions 2026-12-18): matched
 * on every route and track passing them when read, also after the worker replaced the rows.
 */
const FIXTURES = new URL('./fixtures/seamap', import.meta.url).href
/** Wadden Sea → under the A7 bridge → through the Grote Lorentzsluis → IJsselmeer. */
const KORNWERDERZAND = [
  [5.333, 53.079],
  [5.3351, 53.0739],
  [5.3369, 53.0693],
  [5.342, 53.06],
]
const gpx = (points: number[][]) => `<gpx version="1.1" creator="Navionics Boating App"><rte>${points.map(([lon, lat]) => `<rtept lat="${lat}" lon="${lon}"/>`).join('')}</rte></gpx>`

describe('corrections to bridges and locks on the way', () => {
  const BOAT = 'urn:mrn:signalk:uuid:eeeeeeee-0000-0000-0000-000000000024'
  const LIST = '/api/v1/boats/{boatId}/routes'
  const ONE = '/api/v1/boats/{boatId}/routes/{routeId}'
  const ROUTE_WAY = '/api/v1/boats/{boatId}/routes/{routeId}/way/{featureId}'
  const TRACK_WAY = '/api/v1/boats/{boatId}/tracks/{trackId}/way/{featureId}'
  let pool: Pool
  let url: string
  let close: () => Promise<void>
  let cookie: string
  let boatId: string
  let tiles: SeamapTiles

  const req = (template: string, opts: Parameters<typeof call>[2] = {}) => call(url, template, { cookie, ...opts, params: { boatId, ...opts.params } })
  const importRoute = async (points: number[][]) => {
    const res = await req(LIST, { method: 'POST', body: gpx(points), headers: { 'content-type': 'application/octet-stream' } })
    expect(res.status).toBe(201)
    return (res.body as any).routes[0].route.id as string
  }
  const way = async (routeId: string) => ((await req(ONE, { params: { routeId } })).body as any).onTheWay
  const correct = (routeId: string, featureId: string, body: unknown, as = cookie) => req(ROUTE_WAY, { method: 'PATCH', cookie: as, params: { routeId, featureId }, body })
  const trackWay = async (trackId: string) => ((await req('/api/v1/boats/{boatId}/tracks/{trackId}', { params: { trackId } })).body as any).onTheWay
  const insertTrack = async (points: number[][]) => {
    const line = `LINESTRING(${points.map(([x, y]) => `${x} ${y}`).join(',')})`
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO tracks (boat_id, start_ts, end_ts, geom, point_count, distance_m, start_position, end_position, ended)
       SELECT $1, now() - interval '3 hours', now() - interval '2 hours', g, $3, ST_Length(g), ST_StartPoint(g::geometry)::geography, ST_EndPoint(g::geometry)::geography, true
         FROM (SELECT ST_GeomFromText($2, 4326)::geography AS g) l
       RETURNING id::text`,
      [boatId, line, points.length],
    )
    return rows[0]!.id
  }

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
    boatId = (await upsertBoat(pool, BOAT, 'Blue Haven')).id
    cookie = await login(url, pool)
    tiles = new SeamapTiles({ pool, source: tileSource(FIXTURES) })
  })

  it('a renamed lock is renamed on every route and track through it, also after the worker looked again; null maps it back', async () => {
    const a = await importRoute(KORNWERDERZAND)
    const b = await importRoute([...KORNWERDERZAND].reverse())
    const track = await insertTrack(KORNWERDERZAND)
    await checkPendingRoutes(pool, tiles)
    await checkPendingTracks(pool, tiles)
    const lock = (await way(a)).locks[0]
    expect(lock).toMatchObject({ name: 'Grote Lorentzsluis', mappedName: 'Grote Lorentzsluis' })

    const res = await correct(a, lock.id, { name: '  Lorentzsluizen  ' })
    expect(res.status).toBe(200)
    expect((res.body as any).locks[0]).toMatchObject({ name: 'Lorentzsluizen', mappedName: 'Grote Lorentzsluis' })
    expect((await way(b)).locks.map((l: any) => l.name)).toEqual(['Lorentzsluizen'])
    expect((await trackWay(track)).locks.map((l: any) => l.name)).toEqual(['Lorentzsluizen'])

    // the worker replaces the rows (a changed line): the correction still applies, also to a route saved later
    await pool.query('UPDATE planned_routes SET features_checked_at = NULL')
    const later = await importRoute(KORNWERDERZAND.slice(1))
    await checkPendingRoutes(pool, tiles)
    expect((await way(a)).locks[0].name).toBe('Lorentzsluizen')
    expect((await way(later)).locks[0].name).toBe('Lorentzsluizen')

    // renamed again from the track: still one correction
    const fromTrack = await req(TRACK_WAY, { method: 'PATCH', params: { trackId: track, featureId: (await trackWay(track)).locks[0].id }, body: { name: 'Lorentzsluis' } })
    expect(fromTrack.status).toBe(200)
    expect((await way(b)).locks[0].name).toBe('Lorentzsluis')
    expect((await pool.query('SELECT count(*)::int AS n FROM way_corrections')).rows[0].n).toBe(1)

    // back to the mapped name: the correction goes away
    expect((await correct(b, (await way(b)).locks[0].id, { name: null })).status).toBe(200)
    expect((await way(a)).locks[0].name).toBe('Grote Lorentzsluis')
    expect((await pool.query('SELECT count(*)::int AS n FROM way_corrections')).rows[0].n).toBe(0)
  })

  it('a removed bridge leaves the list for removed, no longer counts as too low, and can be restored', async () => {
    const a = await importRoute(KORNWERDERZAND)
    await checkPendingRoutes(pool, tiles)
    await pool.query(`UPDATE boats SET details = '{"airHeight": 14}' WHERE id = $1`, [boatId])
    await pool.query(`UPDATE route_features SET details = details || '{"opens": false, "category": "fixed"}' WHERE kind = 'bridge'`)
    const bridge = (await way(a)).bridges[0]
    expect((await way(a)).tooLow).toBe(1)

    const removed = (await correct(a, bridge.id, { hidden: true })).body as any
    expect(removed.bridges).toEqual([])
    expect(removed.removed).toEqual([{ id: bridge.id, kind: 'bridge', name: 'Kornwerderzand, brug in de A-7', distance: bridge.distance }])
    expect(removed.tooLow).toBe(0)
    expect(((await req(LIST)).body as any).routes[0].tooLow).toBe(0)

    // renamed while removed: the name is kept on restoring
    expect(((await correct(a, bridge.id, { name: 'A7 bridge' })).body as any).removed[0].name).toBe('A7 bridge')
    const restored = (await correct(a, bridge.id, { hidden: false })).body as any
    expect(restored).toMatchObject({ removed: [], tooLow: 1, bridges: [{ id: bridge.id, name: 'A7 bridge', mappedName: 'Kornwerderzand, brug in de A-7' }] })
  })

  it('a lock listed twice: removing one entry keeps the other (300 m apart); one 50 m off is the same lock', async () => {
    const a = await importRoute(KORNWERDERZAND)
    await checkPendingRoutes(pool, tiles)
    const lock = (await way(a)).locks[0]
    const at = (dLat: number) =>
      pool.query<{ id: string }>(
        `INSERT INTO route_features (route_id, kind, name, position, distance_m, details)
         SELECT route_id, 'lock', NULL, ST_Project(position, $2::float8, 0::float8), distance_m + $2,
                jsonb_build_object('anchor', jsonb_build_array(ST_X(p::geometry), ST_Y(p::geometry)))
           FROM route_features,
                LATERAL (SELECT ST_Project(ST_SetSRID(ST_MakePoint((details->'anchor'->>0)::float8, (details->'anchor'->>1)::float8), 4326)::geography, $2::float8, 0::float8) AS p) a
          WHERE id = $1 RETURNING id::text`,
        [lock.id, dLat],
      )
    const twin = (await at(300)).rows[0]!.id
    const near = (await at(50)).rows[0]!.id
    const body = (await correct(a, twin, { hidden: true })).body as any
    expect(body.removed.map((r: any) => r.id)).toEqual([twin])
    expect(body.locks.map((l: any) => l.id)).toEqual([lock.id, near])
    // the one 50 m off is the same lock as the named one
    const renamed = (await correct(a, lock.id, { name: 'Lorentzsluizen' })).body as any
    expect(renamed.locks.map((l: any) => l.name)).toEqual(['Lorentzsluizen', 'Lorentzsluizen'])
  })

  it('owner and crew may correct, others see nothing; harbours, blank names and unknown ids are refused; boat clear removes them', async () => {
    const a = await importRoute(KORNWERDERZAND)
    await checkPendingRoutes(pool, tiles)
    const lock = (await way(a)).locks[0]
    const as = async (username: string) => {
      await setPassword(pool, username, 'a long enough password')
      const res = await call(url, '/api/v1/session', { method: 'POST', body: { username, password: 'a long enough password' } })
      return res.headers.get('set-cookie')!.split(';')[0]!
    }
    const crew = await as('anna')
    const stranger = await as('mallory')
    await pool.query(`INSERT INTO boat_crew (boat_id, user_id) SELECT $1, id FROM users WHERE username = 'anna'`, [boatId])
    expect((await correct(a, lock.id, { hidden: true }, stranger)).status).toBe(404)
    expect((await correct(a, lock.id, { hidden: true }, crew)).status).toBe(200)

    const harbour = await pool.query<{ id: string }>(
      `INSERT INTO route_features (route_id, kind, name, position, distance_m, details) VALUES ($1, 'harbour', 'Somewhere', ST_GeogFromText('POINT(5.33 53.08)'), 0, '{"end": "start"}') RETURNING id::text`,
      [a],
    )
    expect((await correct(a, harbour.rows[0]!.id, { name: 'Elsewhere' })).status).toBe(422)
    expect((await correct(a, lock.id, { name: '   ' })).status).toBe(400)
    expect((await correct(a, lock.id, { name: 'x'.repeat(101) })).status).toBe(400)
    expect((await correct(a, lock.id, {})).status).toBe(400)
    expect((await correct(a, 'x', { hidden: true })).status).toBe(404)
    // a feature of another route is not this route's
    const b = await importRoute([...KORNWERDERZAND].reverse())
    expect((await correct(b, lock.id, { hidden: false })).status).toBe(404)

    expect((await pool.query('SELECT count(*)::int AS n FROM way_corrections')).rows[0].n).toBe(1)
    await clearBoatData(pool, boatId)
    expect((await pool.query('SELECT count(*)::int AS n FROM way_corrections')).rows[0].n).toBe(0)
  })
})
