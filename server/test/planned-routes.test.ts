import { randomBytes } from 'node:crypto'
import { strToU8, zipSync } from 'fflate'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { setPassword } from '../src/auth/users.ts'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { MAX_ROUTES_PER_FILE, parseRoutes, ROUTE_KMZ_MAX_KML_BYTES } from '../src/planned/parse.ts'
import type { Geocoder } from '../src/tracks/geocode.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'
import { voyage } from './helpers/voyage.ts'

type Coord = [number, number]
const KIEL: Coord = [10.15, 54.35]
const LABOE: Coord = [10.22, 54.4]
const MARSTAL: Coord = [10.52, 54.85]

/** Like an export of the Navionics app: routes with a name and a time of their own (epoch seconds), points with made-up names. */
const navionics = (routes: Array<{ name: string; time: number; points: Coord[] }>) =>
  `<?xml version="1.0" encoding="UTF-8" ?><gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="Navionics Boating App"><metadata><link href="http://www.navionics.com" /></metadata>${routes
    .map((r) => `<rte><name>${r.name}</name><time>${r.time}</time>${r.points.map(([lon, lat], i) => `<rtept lat="${lat}" lon="${lon}"><name>WP1ab-${i}</name></rtept>`).join('')}</rte>`)
    .join('')}</gpx>`

const parse = (s: string) => parseRoutes(Buffer.from(s))

describe('reading route files', () => {
  it('Navionics: every route with its creator and own time; names in the file are not kept', () => {
    const file = navionics([
      { name: 'Kiel - Laboe', time: 1760000000, points: [KIEL, LABOE] },
      { name: 'Laboe &amp; Marstal', time: 1760000100, points: [LABOE, [10.4, 54.6], MARSTAL] },
    ])
    expect(parse(file)).toEqual([
      { creator: 'Navionics Boating App', externalKey: 'Navionics Boating App 2025-10-09T08:53:20.000Z', coordinates: [KIEL, LABOE] },
      expect.objectContaining({ coordinates: [LABOE, [10.4, 54.6], MARSTAL] }),
    ])
  })

  it('GPX without names or times, and routes written as tracks', () => {
    const bare = `<gpx version="1.1" creator="OpenLayers"><rte><rtept lat="54.35" lon="10.15"/><rtept lat="54.4" lon="10.22"/></rte></gpx>`
    expect(parse(bare)).toEqual([{ creator: 'OpenLayers', externalKey: null, coordinates: [KIEL, LABOE] }])
    const trk = `<gpx creator="x"><wpt lat="1" lon="2"/><trk><name>T</name><trkseg><trkpt lat="54.35" lon="10.15"/></trkseg><trkseg><trkpt lat="54.4" lon="10.22"/></trkseg></trk></gpx>`
    expect(parse(trk)[0]).toEqual({ creator: 'x', externalKey: null, coordinates: [KIEL, LABOE] })
  })

  it('a time shared by several routes (the export’s time) identifies none of them', () => {
    const file = navionics([
      { name: 'a', time: 1760000000, points: [KIEL, LABOE] },
      { name: 'b', time: 1760000000, points: [LABOE, MARSTAL] },
    ])
    expect(parse(file).map((r) => r.externalKey)).toEqual([null, null])
  })

  it('KML, KMZ, GeoJSON and CSV', () => {
    const kml = `<kml><Document><Folder><Placemark><name>K</name><LineString><coordinates>10.15,54.35,0 10.22,54.4,0</coordinates></LineString></Placemark></Folder></Document></kml>`
    expect(parse(kml)).toEqual([{ creator: null, externalKey: null, coordinates: [KIEL, LABOE] }])
    expect(parseRoutes(Buffer.from(zipSync({ 'doc.kml': strToU8(kml) })))[0]!.coordinates).toEqual([KIEL, LABOE])
    const feature = { type: 'Feature', properties: { name: 'G' }, geometry: { type: 'LineString', coordinates: [[...KIEL, 0], LABOE] } }
    expect(parse(JSON.stringify({ type: 'FeatureCollection', features: [feature] }))[0]).toEqual({ creator: null, externalKey: null, coordinates: [KIEL, LABOE] })
    expect(parse('name;Latitude;Longitude\na;54.35;10.15\nb;54.4;10.22\n')[0]!.coordinates).toEqual([KIEL, LABOE])
  })

  it('a route KMZ may unpack to 40 MiB at most, far less than an import (zip bomb, review X4)', () => {
    // random bytes don't compress, so the declared size stays possible for deflate (see import.test.ts)
    const kmz = Buffer.from(zipSync({ 'doc.kml': new Uint8Array(randomBytes(60_000)) }))
    kmz.writeUInt32LE(ROUTE_KMZ_MAX_KML_BYTES + 1, 22)
    kmz.writeUInt32LE(ROUTE_KMZ_MAX_KML_BYTES + 1, kmz.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 24)
    expect(() => parseRoutes(kmz)).toThrow(/too large/)
  })

  it('leaves out invalid and repeated points; refuses files without a route', () => {
    const odd = `<gpx creator="x"><rte><rtept lat="54.35" lon="10.15"/><rtept lat="54.35" lon="10.15"/><rtept lat="99" lon="10"/><rtept lat="" lon="10"/><rtept lat="54.4" lon="10.22"/></rte></gpx>`
    expect(parse(odd)[0]!.coordinates).toEqual([KIEL, LABOE])
    for (const bad of ['<gpx creator="x"/>', '<gpx><rte><rtept lat="1" lon="1"/></rte></gpx>', '<html></html>', '{"a":1}', '{', 'hello', '', '<gpx><rte></gpx>']) {
      expect(() => parse(bad), bad).toThrow(expect.objectContaining({ status: 422 }))
    }
    const many = Array.from({ length: MAX_ROUTES_PER_FILE + 1 }, (_, i) => ({ name: `${i}`, time: 1760000000 + i, points: [KIEL, [10 + i / 1000, 55] as Coord] }))
    expect(() => parse(navionics(many))).toThrow(/more than 100 routes/)
    const zigzag = Array.from({ length: 2000 }, (_, i) => [i % 2, 54] as Coord)
    expect(() => parse(navionics([{ name: 'z', time: 1760000000, points: zigzag }]))).toThrow(/longer than 50000 km/)
  })
})

describe('planned routes', () => {
  const BOAT = 'urn:mrn:signalk:uuid:eeeeeeee-0000-0000-0000-000000000015'
  const quiet = { info() {}, warn() {}, error() {}, debug() {} }
  // nothing at sea: the place is named by its latitude, none north of 55
  const geocoder: Geocoder = { reverse: async (lat) => ({ place: lat > 55 ? null : { name: `Place ${lat.toFixed(2)}`, country: 'DE' }, raw: {} }) }
  let pool: Pool
  let url: string
  let close: () => Promise<void>
  let cookie: string
  let boatId: string

  const LIST = '/api/v1/boats/{boatId}/routes'
  const ONE = '/api/v1/boats/{boatId}/routes/{routeId}'
  const req = (template: string, opts: Parameters<typeof call>[2] = {}) => call(url, template, { cookie, ...opts, params: { boatId, ...opts.params } })
  const send = (body: string, path = LIST, as = cookie) =>
    req(path, { method: 'POST', body, headers: { 'content-type': 'application/octet-stream' }, cookie: as })
  const list = async () => ((await req(LIST)).body as { routes: any[] }).routes

  beforeAll(async () => {
    pool = await testPool()
    const server = await startServer(pool, {}, false, undefined, { geocoder })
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
  })

  const v1 = navionics([{ name: 'Kiel - Laboe', time: 1760000000, points: [KIEL, LABOE] }])
  const v2 = navionics([{ name: 'Kiel - Marstal', time: 1760000000, points: [KIEL, [10.3, 54.6], MARSTAL] }])

  it('preview stores nothing; importing adds the route with its places and length', async () => {
    const preview = await send(v1, `${LIST}/preview`)
    expect(preview.status).toBe(200)
    expect((preview.body as any).routes).toEqual([
      expect.objectContaining({ creator: 'Navionics Boating App', outcome: 'added', pointCount: 2, end: { position: { latitude: 54.4, longitude: 10.22 }, place: { name: 'Place 54.40', country: 'DE' } } }),
    ])
    expect(await list()).toEqual([])

    const res = await send(v1)
    expect(res.status).toBe(201)
    const [{ outcome, route }] = (res.body as any).routes
    expect(outcome).toBe('added')
    expect(route).toMatchObject({ source: 'file', start: { place: { name: 'Place 54.35' }, placeEdited: false, home: false } })
    expect(route.distance).toBeGreaterThan(7000)
    expect(route.distance).toBeLessThan(7500)
    expect(Math.abs(route.distance - (preview.body as any).routes[0].distance)).toBeLessThan(50)
    expect((await req(ONE, { params: { routeId: route.id } })).body).toMatchObject({ id: route.id, geometry: { coordinates: [KIEL, LABOE] } })
  })

  it('the same line again changes nothing; a newer version updates the route and keeps place names typed by a user', async () => {
    const id = ((await send(v1)).body as any).routes[0].route.id
    expect(((await send(v1)).body as any).routes[0]).toMatchObject({ outcome: 'unchanged', route: { id } })
    const edited = await req(ONE, { method: 'PATCH', params: { routeId: id }, body: { startPlace: { name: 'Home', country: 'DE' } } })
    expect(edited.body).toMatchObject({ start: { place: { name: 'Home' }, placeEdited: true } })

    expect(((await send(v2, `${LIST}/preview`)).body as any).routes[0].outcome).toBe('updated')
    expect(((await send(v2)).body as any).routes[0]).toMatchObject({
      outcome: 'updated',
      route: { id, pointCount: 3, start: { place: { name: 'Home' } }, end: { place: { name: 'Place 54.85' } } },
    })
    expect(await list()).toHaveLength(1)
    expect((await list())[0]).not.toHaveProperty('name')
  })

  it('lists the newest first; the worker names the ends of larger files, and a name set back to automatic', async () => {
    await send(v1)
    const six = Array.from({ length: 6 }, (_, i) => ({ name: `r${i}`, time: 1761000000 + i, points: [LABOE, [10.5, 54.5 + i / 8] as Coord] }))
    const res = (await send(navionics(six))).body as any
    const ids = res.routes.map((r: any) => r.route.id)
    expect(ids).toHaveLength(6)
    expect(res.routes[0].route.end.place).toBeNull()
    expect((await list()).slice(0, 6).map((r) => r.id)).toEqual([...ids].reverse())

    const worker = new BackgroundWorker({ pool, log: quiet, geocoder })
    await worker.runOnce()
    const named = (await list()).find((r) => r.id === ids[0])
    expect(named.end.place).toEqual({ name: 'Place 54.50', country: 'DE' })
    expect((await list()).find((r) => r.id === ids[5]).end.place).toBeNull() // nothing there
    expect((await worker.runOnce()).geocoded).toEqual({ lookedUp: 0, apiCalls: 0 }) // and not asked again

    const params = { routeId: named.id }
    await req(ONE, { method: 'PATCH', params, body: { endPlace: { name: 'X', country: 'DK' } } })
    expect((await req(ONE, { method: 'PATCH', params, body: { endPlace: null } })).body).toMatchObject({ end: { place: null, placeEdited: false } })
    await worker.runOnce()
    expect((await req(ONE, { params })).body).toMatchObject({ end: { place: { name: 'Place 54.50' } } })
  })

  it('saves a finished track as a route, once; not one still under way', async () => {
    const keyId = (await createKey(pool, BOAT)).key.id
    const upload = (records: ReturnType<typeof voyage>['records']) => storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), records })
    const worker = new BackgroundWorker({ pool, log: quiet, geocoder })
    await upload(voyage('2026-06-01T08:00:00.000Z', [{ stay: 30 }, { sail: 90, knots: 5, bearing: 45 }, { stay: 30 }]).records)
    await worker.runOnce()
    const { rows } = await pool.query<{ id: string; distance_m: number }>('SELECT id::text, distance_m FROM tracks')
    const save = (trackId: string) => req(`${LIST}/from-track`, { method: 'POST', body: { trackId } })
    const saved = await save(rows[0]!.id)
    expect(saved.status).toBe(201)
    expect(saved.body).toMatchObject({ outcome: 'added', route: { source: 'track', creator: 'Tellwind', start: { place: { country: 'DE' } } } })
    expect(Math.abs((saved.body as any).route.distance - rows[0]!.distance_m)).toBeLessThan(100)
    expect((await save(rows[0]!.id)).body).toMatchObject({ outcome: 'unchanged' })
    expect((await save('999')).status).toBe(404)

    const start = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 60 * 60_000).toISOString()
    await upload(voyage(start, [{ stay: 10 }, { sail: 50, knots: 5, bearing: 45 }]).records)
    await worker.runOnce()
    const running = await pool.query<{ id: string }>('SELECT id::text FROM tracks WHERE NOT ended')
    expect((await save(running.rows[0]!.id)).status).toBe(409)
  })

  describe('drawn on the map', () => {
    const DRAWN = `${LIST}/drawn`
    const LINE = `${ONE}/line`
    const draw = (coordinates: unknown, more: object = {}, as = cookie) => req(DRAWN, { method: 'POST', body: { coordinates, ...more }, cookie: as })
    const change = (routeId: string, coordinates: unknown, updatedAt: string, as = cookie) =>
      req(LINE, { method: 'PUT', params: { routeId }, body: { coordinates, updatedAt }, cookie: as })
    const rename = async (routeId: string, body: object) => expect((await req(ONE, { method: 'PATCH', params: { routeId }, body })).status).toBe(200)
    const BERTH: Coord = [10.221, 54.4005] // under 300 m from LABOE

    it('stores a drawn line as a route, once, and looks its places up', async () => {
      const res = await draw([KIEL, KIEL, LABOE])
      expect(res.status).toBe(201)
      expect(res.body).toMatchObject({ outcome: 'added', route: { source: 'drawn', creator: 'Tellwind', lineEditable: true, onBoard: false, pointCount: 2, start: { place: { name: 'Place 54.35' } } } })
      expect((await draw([KIEL, LABOE])).body).toMatchObject({ outcome: 'unchanged', route: { id: (res.body as any).route.id } })
      expect(await list()).toHaveLength(1)
    })

    it('a changed line: length, places and the lookups along it follow; typed names stay only with ends that stay', async () => {
      const { route } = (await draw([KIEL, LABOE])).body as any
      await rename(route.id, { startPlace: { name: 'My berth', country: 'DE' }, endPlace: { name: 'The club', country: 'DE' } })
      await pool.query('UPDATE planned_routes SET features_checked_at = now()')
      const named = (await req(ONE, { params: { routeId: route.id } })).body as any
      const near = await change(route.id, [KIEL, [10.2, 54.36], BERTH], named.updatedAt)
      expect(near.status).toBe(200)
      expect(near.body).toMatchObject({ id: route.id, pointCount: 3, start: { place: { name: 'My berth' } }, end: { place: { name: 'The club' }, placeEdited: true } })
      expect((near.body as any).distance).toBeGreaterThan(route.distance)
      expect((await pool.query('SELECT features_checked_at FROM planned_routes')).rows[0].features_checked_at).toBeNull()
      const far = await change(route.id, [KIEL, [10.4, 54.6]], (near.body as any).updatedAt)
      expect(far.body).toMatchObject({ start: { place: { name: 'My berth' } }, end: { place: { name: 'Place 54.60' }, placeEdited: false } })
    })

    it('refuses a change of an older version, of a route stored on board, and a line another route has', async () => {
      const { route } = (await draw([KIEL, LABOE])).body as any
      const other = ((await draw([LABOE, MARSTAL])).body as any).route
      expect((await change(route.id, [LABOE, MARSTAL], route.updatedAt)).body).toMatchObject({ error: 'same_line' })
      expect((await change(route.id, [KIEL, MARSTAL], route.updatedAt)).status).toBe(200)
      const late = await change(route.id, [KIEL, [10.3, 54.5], MARSTAL], route.updatedAt)
      expect(late.status).toBe(409)
      expect(late.body).toMatchObject({ error: 'changed' })
      await pool.query(`UPDATE planned_routes SET signalk_provider = 'resources-provider' WHERE id = $1`, [other.id])
      expect((await req(ONE, { params: { routeId: other.id } })).body).toMatchObject({ lineEditable: false })
      expect((await change(other.id, [LABOE, KIEL], other.updatedAt)).body).toMatchObject({ error: 'on_board' })
    })

    it('keeps the points a suggested route has to pass, those on its line only; another line takes them along or away', async () => {
      const MID: Coord = [10.2, 54.36]
      const { route } = (await draw([KIEL, MID, LABOE], { through: [MID, [10.5, 54.5], LABOE] })).body as any
      expect(route.through).toEqual([MID])
      const save = async (coordinates: Coord[], through: Coord[] | undefined, updatedAt: string) => {
        const res = await req(LINE, { method: 'PUT', params: { routeId: route.id }, body: { coordinates, updatedAt, ...(through ? { through } : {}) } })
        expect(res.status).toBe(200)
        return res.body as any
      }
      // the same line without its point, and with it again
      const without = await save([KIEL, MID, LABOE], [], route.updatedAt)
      expect(without).not.toHaveProperty('through')
      const again = await save([KIEL, MID, LABOE], [MID], without.updatedAt)
      expect(again.through).toEqual([MID])
      const moved = await save([KIEL, [10.21, 54.37], LABOE], [[10.21, 54.37]], again.updatedAt)
      expect(moved.through).toEqual([[10.21, 54.37]])
      expect(await save([KIEL, MARSTAL], undefined, moved.updatedAt)).not.toHaveProperty('through')
      expect((await draw([KIEL, LABOE], { through: Array(26).fill(MID) })).status).toBe(400)
    })

    it('importing the old file again adds a route and leaves the change alone', async () => {
      const { route } = ((await send(v1)).body as any).routes[0]
      const changed = [KIEL, [10.2, 54.36], LABOE]
      expect((await change(route.id, changed, route.updatedAt)).status).toBe(200)
      expect((await send(v1)).body).toMatchObject({ routes: [{ outcome: 'added' }] })
      expect((await req(ONE, { params: { routeId: route.id } })).body).toMatchObject({ geometry: { coordinates: changed } })
    })

    it('saved as a new route: the old one stays, typed names come along where the end has not moved', async () => {
      const { route } = (await draw([KIEL, LABOE])).body as any
      await rename(route.id, { startPlace: { name: 'My berth', country: 'DE' }, endPlace: { name: 'The club', country: 'DE' } })
      const copy = (await draw([KIEL, MARSTAL], { copyOf: route.id })).body as any
      expect(copy).toMatchObject({ outcome: 'added', route: { start: { place: { name: 'My berth' }, placeEdited: true }, end: { place: { name: 'Place 54.85' }, placeEdited: false } } })
      expect(await list()).toHaveLength(2)
      expect((await draw([KIEL, LABOE], { copyOf: '999999' })).status).toBe(404)
    })

    it("needs a line, the boat's owner or crew", async () => {
      expect((await draw([KIEL])).status).toBe(400)
      expect((await draw([KIEL, KIEL])).status).toBe(422)
      expect((await draw([KIEL, ['a', 1]])).status).toBe(400)
      const { route } = (await draw([KIEL, LABOE])).body as any
      expect((await change('x', [KIEL, MARSTAL], route.updatedAt)).status).toBe(404)
      await setPassword(pool, 'mallory', 'a long enough password')
      const res = await call(url, '/api/v1/session', { method: 'POST', body: { username: 'mallory', password: 'a long enough password' } })
      const stranger = res.headers.get('set-cookie')!.split(';')[0]!
      expect((await draw([KIEL, MARSTAL], {}, stranger)).status).toBe(404)
      expect((await change(route.id, [KIEL, MARSTAL], route.updatedAt, stranger)).status).toBe(404)
      await pool.query(`INSERT INTO boat_crew (boat_id, user_id) SELECT $1, id FROM users WHERE username = 'mallory'`, [boatId])
      expect((await change(route.id, [KIEL, MARSTAL], route.updatedAt, stranger)).status).toBe(200)
    })
  })

  it('crew may do everything with routes, others see nothing; unknown and invalid requests', async () => {
    const id = ((await send(v1)).body as any).routes[0].route.id
    const as = async (username: string) => {
      await setPassword(pool, username, 'a long enough password')
      const res = await call(url, '/api/v1/session', { method: 'POST', body: { username, password: 'a long enough password' } })
      return res.headers.get('set-cookie')!.split(';')[0]!
    }
    const crew = await as('anna')
    const stranger = await as('mallory')
    await pool.query(`INSERT INTO boat_crew (boat_id, user_id) SELECT $1, id FROM users WHERE username = 'anna'`, [boatId])
    expect((await req(LIST, { cookie: stranger })).status).toBe(404)
    expect((await send(v2, LIST, stranger)).status).toBe(404)
    expect((await req(ONE, { cookie: stranger, method: 'DELETE', params: { routeId: id } })).status).toBe(404)
    expect((await call(url, LIST, { params: { boatId } })).status).toBe(401)
    expect((await send(v2, LIST, crew)).status).toBe(201)
    expect((await req(ONE, { cookie: crew, method: 'DELETE', params: { routeId: id } })).status).toBe(204)
    expect((await req(ONE, { params: { routeId: id } })).status).toBe(404)
    expect((await req(ONE, { params: { routeId: 'x' } })).status).toBe(404)
    expect((await send('<html/>')).status).toBe(422)
    const other = ((await send(v1)).body as any).routes[0].route.id
    expect((await req(ONE, { method: 'PATCH', params: { routeId: other }, body: { color: 'red' } })).status).toBe(400)
    expect((await req(ONE, { method: 'PATCH', params: { routeId: other }, body: { name: 'My way' } })).status).toBe(400) // named by its ends only
  })
})
