import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { clearBoatData } from '../src/boat-data.ts'
import type { Pool } from '../src/db.ts'
import { upsertBoat } from '../src/keys.ts'
import { verdictOf } from '../src/seamap/on-the-way.ts'
import { bridgeDetails, checkPendingRoutes, checkPendingTracks, decodeTile, groupFound, lockNameFrom, metres, pastTheEnd, withinHarbour, type BridgeDetails, type Found } from '../src/seamap/features.ts'
import { SeamapTiles, tileSource, tilesAlong, type TileSource } from '../src/seamap/tiles.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'

/** Real Seamap tiles around Kornwerderzand, Harlingen and Enkhuizen (test/fixtures/seamap, © OpenStreetMap contributors). */
const FIXTURES = new URL('./fixtures/seamap', import.meta.url).href
/** Wadden Sea → under the A7 bridge → through the Grote Lorentzsluis → IJsselmeer. */
const KORNWERDERZAND = [
  [5.333, 53.079],
  [5.3351, 53.0739],
  [5.3369, 53.0693],
  [5.342, 53.06],
]
/** From the Noorderhaven in Harlingen (in its basin) to just north of the Buyshaven in Enkhuizen (about 130 m off). */
const HARLINGEN_ENKHUIZEN = [
  [5.417, 53.1758],
  [5.4, 53.17],
  [5.2866, 52.701],
]
const gpx = (points: number[][], creator = 'Navionics Boating App') =>
  `<gpx version="1.1" creator="${creator}"><rte>${points.map(([lon, lat]) => `<rtept lat="${lat}" lon="${lon}"/>`).join('')}</rte></gpx>`

describe('reading Seamap tiles', () => {
  it('tiles along a line: only those near it, not its bounding box', () => {
    expect(tilesAlong(KORNWERDERZAND, 150)).toHaveLength(4)
    // a diagonal of about 60 km touches far fewer tiles than its box (about 40 × 25)
    const diagonal = tilesAlong([[5.0, 53.0], [5.5, 53.3]], 150)
    expect(diagonal.length).toBeGreaterThan(40)
    expect(diagonal.length).toBeLessThan(200)
  })

  it('clearances as mapped: decimals with a comma, a leading point, a unit; nonsense is none', () => {
    expect([metres('5.15'), metres('.89'), metres('7,1'), metres('3 m'), metres('high'), metres('0'), metres(undefined)]).toEqual([5.15, 0.89, 7.1, 3, null, null, null])
  })

  it('a bridge: fixed or opening from its category, else from which clearance is mapped', () => {
    expect(bridgeDetails({ 'seamark:bridge:category': 'bascule', 'seamark:bridge:clearance_height_closed': '0.7', vhf: '18' })).toMatchObject({ opens: true, clearance: 0.7, vhf: '18' })
    expect(bridgeDetails({ 'seamark:bridge:category': 'fixed', 'seamark:bridge:clearance_height': '1.65' })).toMatchObject({ opens: false, clearance: 1.65 })
    expect(bridgeDetails({ 'seamark:bridge:clearance_height': '3' })).toMatchObject({ category: null, opens: false, clearance: 3 })
    expect(bridgeDetails({ 'seamark:bridge:clearance_height_closed': '2' }).opens).toBe(true)
    expect(bridgeDetails({ 'seamark:bridge:opening_hours': 'Mo-Su 09:00-17:00', 'seamark:information': 'no operation when windforce ≥ 7 Beaufort' })).toMatchObject({
      opens: null,
      openingHours: 'Mo-Su 09:00-17:00',
      note: 'no operation when windforce ≥ 7 Beaufort',
    })
  })

  it('a real tile: the A7 bridge at Kornwerderzand and the Lorentzsluizen; an unreadable tile has none', async () => {
    const data = await tileSource(FIXTURES)(14, 8434, 5331)
    const found = decodeTile(data!, 8434, 5331)
    expect(found.filter((c) => c.kind === 'bridge' && c.name === 'Kornwerderzand, brug in de A-7')).toHaveLength(4)
    expect(found.find((c) => c.name === 'Grote Lorentzsluis')).toMatchObject({ kind: 'lock' })
    expect(decodeTile(new Uint8Array([7, 7, 7]), 0, 0)).toEqual([])
    expect(await tileSource(FIXTURES)(14, 1, 1)).toBeNull()
  })

  it('unnamed lock chambers named from the canal, gates or bridge there, only with a lock word (owner\'s wish 2026-12-18)', async () => {
    const lelystad = decodeTile((await tileSource(FIXTURES)(14, 8439, 5372))!, 8439, 5372).filter((c) => c.kind === 'lock')
    expect(lelystad.map((l) => l.name).sort()).toEqual(['Oostkolk Houtribsluis', 'Westkolk Houtribsluis'])
    const harlingen = decodeTile((await tileSource(FIXTURES)(14, 8438, 5323))!, 8438, 5323).filter((c) => c.kind === 'lock')
    // the Grote Sluis from its bridge ("Grote Sluis, Harlingen, brug over binnenhoofd"), not Rommelhaven or Leeuwenbrug;
    // the Tsjerk Hiddessluizen's bridge has no "<lock>, <part>" name, so its chambers stay unnamed
    expect(harlingen.map((l) => l.name).sort()).toEqual(['Grote Sluis', null, null, null])
    // a chamber's own name first
    const kornwerderzand = decodeTile((await tileSource(FIXTURES)(14, 8434, 5331))!, 8434, 5331).filter((c) => c.kind === 'lock')
    expect(new Set(kornwerderzand.map((l) => l.name))).toEqual(new Set(['Kleine Lorentzsluis', 'Grote Lorentzsluis', 'Lorentzsluis']))
  })

  it('a lock name from a nearby name: a lock word, cut at the comma; parts only as "<lock>, <part>"', () => {
    expect(lockNameFrom('Westkolk Houtribsluis', 'water')).toBe('Westkolk Houtribsluis')
    expect(lockNameFrom('Houtribsluizen, brug over midden sluiskolk', 'part')).toBe('Houtribsluizen')
    expect(lockNameFrom('Tsjerk Hiddessluizen brug over buitenhoofd', 'part')).toBeNull()
    expect(lockNameFrom('Rommelhaven', 'water')).toBeNull()
    expect(lockNameFrom('Schleuse Brunsbüttel', 'water')).toBe('Schleuse Brunsbüttel')
    expect(lockNameFrom('Écluse de Bougival, porte aval', 'part')).toBe('Écluse de Bougival')
    expect(lockNameFrom('Śluza Kościuszko', 'water')).toBe('Śluza Kościuszko')
    expect(lockNameFrom(null, 'water')).toBeNull()
  })

  it('how much of a line from its end on lies in a harbour: over a short gap, at most 2 km, none of a mere point', () => {
    // 0.001° of longitude is 67 m here
    const box = (west: number, east: number) => ({ geometry: { type: 'Polygon', coordinates: [[[west, 52.999], [east, 52.999], [east, 53.001], [west, 53.001], [west, 52.999]]] } })
    const line = [[5, 53], [5.1, 53]]
    expect(withinHarbour(line, [box(4.99, 5.006)])).toBe(400)
    expect(withinHarbour(line, [box(4.99, 5.003), box(5.004, 5.006)])).toBe(400)
    expect(withinHarbour(line, [box(4.99, 5.003), box(5.006, 5.009)])).toBe(200)
    expect(withinHarbour(line, [box(4.99, 5.09)])).toBe(2000)
    expect(withinHarbour(line, [box(5.05, 5.06)])).toBe(0)
    expect(withinHarbour(line, [{ geometry: { type: 'Point', coordinates: [5, 53] } }])).toBe(0)
  })

  it('harbours: polygon and point, with name and kind', async () => {
    const data = await tileSource(FIXTURES)(14, 8432, 5359)
    const harbours = decodeTile(data!, 8432, 5359).filter((c) => c.kind === 'harbour')
    expect(harbours.map((h) => [h.name, (h.geometry as { type: string }).type, h.details])).toEqual(
      expect.arrayContaining([
        ['Buyshaven', 'Polygon', { category: 'marina', osmType: 'way' }],
        ['Buyshaven', 'Point', { category: 'marina', osmType: 'node' }],
        ['Krabbershaven', 'Point', { category: 'marina', osmType: 'node' }],
      ]),
    )
  })

  it('spans of one bridge and chambers of one lock become one entry, nearest to the line, in route order', () => {
    const at = (lat: number, lon: number) => ({ latitude: lat, longitude: lon })
    const bridge = (name: string | null, osmId: number | null, along: number, off: number, position = at(53, 5), details = {}): Found => ({
      kind: 'bridge',
      osmId,
      name,
      details: { ...bridgeDetails({}), ...details },
      geometry: {},
      off,
      along,
      position,
    })
    const found = groupFound([
      bridge('A7', 1, 100, 30, at(53, 5), { clearance: 5.15 }),
      bridge('A7', 2, 110, 5, at(53.0003, 5), { vhf: '18' }),
      bridge('A7', 2, 110, 8),
      bridge(null, 3, 900, 10, at(53.01, 5)),
      bridge(null, 4, 2000, 10, at(53.02, 5)),
      { ...bridge('Grote sluis', null, 500, 3, at(53.005, 5)), kind: 'lock', details: {} },
      { ...bridge(null, null, 520, 40, at(53.0052, 5)), kind: 'lock', details: {} },
    ])
    expect(found.map((f) => [f.kind, f.name, f.osmId])).toEqual([
      ['bridge', 'A7', 2],
      ['lock', 'Grote sluis', null],
      ['bridge', null, 3],
      ['bridge', null, 4],
    ])
    // the nearest span's values, gaps filled from the others
    expect(found[0]!.details).toMatchObject({ vhf: '18', clearance: 5.15 })
  })

  it('a fixed span on the line right beside one that opens is not too low; further off it is (0.34)', () => {
    const span = (osmId: number, off: number, lat: number, details: object): Found => ({ kind: 'bridge', osmId, name: 'Schweitzerbrug', details: { ...bridgeDetails({}), ...details }, geometry: {}, off, along: 100, position: { latitude: lat, longitude: 4.6 } })
    const fixed = span(1, 0, 52, { opens: false, clearance: 6 })
    const opens = { opens: true, clearance: 5.5, vhf: '18' }
    expect(groupFound([fixed, span(2, 34, 52.0003, opens)])).toMatchObject([{ osmId: 1, details: { opens: true, clearance: 5.5 } }])
    expect(groupFound([fixed, span(2, 55, 52.002, opens)])).toMatchObject([{ osmId: 1, details: { opens: false, clearance: 6 } }])
  })

  it('a seamark on a bridge named otherwise is the same bridge where the line passes', () => {
    // Sonderborg: the road's way "Kong Christian D. X's Bro" says nothing, the seamark node "Kong Christian X's Bro" opens
    const at = { latitude: 54.911, longitude: 9.783025 }
    const one = (name: string, osmId: number, off: number, details: Partial<BridgeDetails>, position = at): Found => ({ kind: 'bridge', osmId, name, details: { ...bridgeDetails({}), ...details }, geometry: {}, off, along: 1000, position })
    const found = groupFound([
      one("Kong Christian D. X's Bro", 293658770, 0, { osmType: 'way' }),
      one("Kong Christian X's Bro", 11159242267, 2, { category: 'opening', opens: true, clearance: 5, osmType: 'node' }, { latitude: 54.91101, longitude: 9.78303 }),
      // another bridge 100 m on stays one of its own
      one('Next', 5, 1, { category: 'fixed', opens: false }, { latitude: 54.9119, longitude: 9.783025 }),
    ])
    expect(found).toHaveLength(2)
    expect(found[0]!.details).toMatchObject({ category: 'opening', opens: true, clearance: 5 })
  })

  it('verdicts against the air height', () => {
    expect(verdictOf({ clearance: 5.15, opens: true }, 4)).toBe('fits')
    expect(verdictOf({ clearance: 5.15, opens: true }, 14)).toBe('mustOpen')
    expect(verdictOf({ clearance: 3.2, opens: false }, 14)).toBe('tooLow')
    expect(verdictOf({ clearance: 3.2, opens: null }, 14)).toBe('unknown')
    expect(verdictOf({ clearance: null, opens: false }, 14)).toBe('unknown')
    expect(verdictOf({ clearance: null, opens: null }, 14)).toBe('unknown')
    expect(verdictOf({ clearance: null, opens: true }, 14)).toBe('mustOpen')
    expect(verdictOf({ clearance: null, opens: true }, null)).toBe('unknown')
    expect(verdictOf({ clearance: 3.2, opens: false }, null)).toBe('unknown')
  })
})

describe('bridges and locks along a route', () => {
  const BOAT = 'urn:mrn:signalk:uuid:eeeeeeee-0000-0000-0000-000000000022'
  const LIST = '/api/v1/boats/{boatId}/routes'
  const ONE = '/api/v1/boats/{boatId}/routes/{routeId}'
  let pool: Pool
  let url: string
  let close: () => Promise<void>
  let cookie: string
  let boatId: string
  let fetched: string[]
  let tiles: SeamapTiles

  const req = (template: string, opts: Parameters<typeof call>[2] = {}) => call(url, template, { cookie, ...opts, params: { boatId, ...opts.params } })
  const importRoute = async (points: number[][]) => {
    const res = await req(LIST, { method: 'POST', body: gpx(points), headers: { 'content-type': 'application/octet-stream' } })
    expect(res.status).toBe(201)
    return (res.body as any).routes[0].route.id as string
  }
  const route = async (routeId: string) => (await req(ONE, { params: { routeId } })).body as any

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
    fetched = []
    const files = tileSource(FIXTURES)
    const source: TileSource = async (z, x, y) => {
      fetched.push(`${z}/${x}/${y}`)
      return files(z, x, y)
    }
    tiles = new SeamapTiles({ pool, source })
  })

  it('pending after saving; the worker finds them; checked against the air height as it is now', async () => {
    const routeId = await importRoute(KORNWERDERZAND)
    expect((await route(routeId)).onTheWay).toEqual({ status: 'pending', bridges: [], locks: [], harbours: [], borders: [], removed: [], tooLow: 0 })

    const changed: string[][] = []
    const worker = new BackgroundWorker({ pool, log: { info() {}, warn() {}, error() {}, debug() {} } as never, seamap: tiles, onRoutesChecked: (b) => changed.push(b) })
    await worker.runOnce()
    await worker.idle()
    expect(changed).toEqual([[boatId]])

    const way = (await route(routeId)).onTheWay
    expect(way.status).toBe('ready')
    expect(way.bridges).toEqual([
      expect.objectContaining({ name: 'Kornwerderzand, brug in de A-7', category: 'opening', opens: true, clearance: 5.15, width: 15.74, vhf: '18', verdict: 'unknown' }),
    ])
    expect(way.locks.map((l: any) => l.name)).toEqual(['Grote Lorentzsluis'])
    // in route order: the bridge comes before the lock from the Wadden Sea
    expect(way.bridges[0].distance).toBeLessThan(way.locks[0].distance)
    // both ends in open water: no harbour
    expect(way.harbours).toEqual([])

    // a tall mast: the bridge has to open; a fixed bridge as low would be too low (counted in the list too)
    await pool.query(`UPDATE boats SET details = '{"airHeight": 14}' WHERE id = $1`, [boatId])
    expect((await route(routeId)).onTheWay.bridges[0].verdict).toBe('mustOpen')
    await pool.query(`UPDATE route_features SET details = details || '{"opens": false, "category": "fixed"}' WHERE kind = 'bridge'`)
    expect((await route(routeId)).onTheWay).toMatchObject({ tooLow: 1, bridges: [{ verdict: 'tooLow' }] })
    expect(((await req(LIST)).body as any).routes[0].tooLow).toBe(1)
  })

  it('a line that stops before a bridge or lock does not pass it, one that ends in the lock does (2026-12-25, Workum)', async () => {
    const line = async (points: number[][]) => {
      const id = await importRoute(points)
      await checkPendingRoutes(pool, tiles)
      const { bridges, locks } = (await route(id)).onTheWay
      return { bridges, locks }
    }
    const { bridges, locks } = await line(KORNWERDERZAND)
    const [a, b] = [KORNWERDERZAND[1]!, KORNWERDERZAND[2]!]
    /** The point of the leg through bridge and lock at a latitude. */
    const at = (lat: number) => [a[0]! + ((b[0]! - a[0]!) * (lat - a[1]!)) / (b[1]! - a[1]!), lat]
    const M = 1 / 111_320
    const before = [KORNWERDERZAND[0]!, at(bridges[0].position.latitude + 45 * M)]
    expect(await line(before)).toEqual({ bridges: [], locks: [] })
    expect(await line([...before].reverse())).toEqual({ bridges: [], locks: [] })
    const inside = await line([KORNWERDERZAND[0]!, a, at(locks[0].position.latitude - 20 * M)])
    expect([inside.bridges.length, inside.locks.length]).toEqual([1, 1])
  })

  it('past the end: only what the line does not reach', () => {
    expect(pastTheEnd({ off: 50, along: 1000 }, 1000)).toBe(true)
    expect(pastTheEnd({ off: 50, along: 0 }, 1000)).toBe(true)
    expect(pastTheEnd({ off: 50, along: 985 }, 1000)).toBe(true) // a last bend into a berth
    expect(pastTheEnd({ off: 50, along: 960 }, 1000)).toBe(false) // passed, then on
    expect(pastTheEnd({ off: 10, along: 1000 }, 1000)).toBe(false) // ends under it
  })

  it('the harbour at each end: the one the start lies in, the nearest within 300 m of the end, at its point', async () => {
    const routeId = await importRoute(HARLINGEN_ENKHUIZEN)
    await checkPendingRoutes(pool, tiles)
    const { harbours } = (await route(routeId)).onTheWay
    expect(harbours).toEqual([
      expect.objectContaining({ name: 'Jachthaven De Leeuwenbrug — Noorderhaven', category: 'marina', end: 'start', distance: 0, osmId: 17702087, osmType: 'way' }),
      expect.objectContaining({ name: 'Buyshaven', category: 'marina', end: 'end', osmId: 238556672, osmType: 'way' }),
    ])
    // at the harbour's own point, not at the route's end
    expect(harbours[1].position.latitude).toBeCloseTo(52.69874, 4)
    expect(harbours[1].distance).toBeGreaterThan(50_000)
    expect(await pool.query("SELECT count(*)::int AS n FROM route_features WHERE kind = 'harbour'")).toMatchObject({ rows: [{ n: 2 }] })

    // an end more than 300 m from any harbour has none
    const offshore = await importRoute([[5.417, 53.1758], [5.33, 52.75]])
    await checkPendingRoutes(pool, tiles)
    expect((await route(offshore)).onTheWay.harbours.map((h: any) => h.end)).toEqual(['start'])
  })

  it('tiles are fetched once and shared by routes in the same waters; a changed line is looked at again', async () => {
    const first = await importRoute(KORNWERDERZAND)
    await checkPendingRoutes(pool, tiles)
    const count = fetched.length
    // the line's four, and one more within 300 m of an end (for its harbour); and the nine at zoom 11 within 5 nm (for traffic lanes)
    expect(count).toBe(5 + 9)
    const second = await importRoute([...KORNWERDERZAND].reverse().slice(0, 3))
    await checkPendingRoutes(pool, tiles)
    expect(fetched).toHaveLength(count)
    expect((await route(second)).onTheWay.status).toBe('ready')

    // a newer version of the first route (same creator and time) changes its line: pending again
    await pool.query("UPDATE planned_routes SET external_key = 'k' WHERE id = $1", [first])
    const { saveRoutes } = await import('../src/planned/routes.ts')
    await saveRoutes(pool, boatId, [{ creator: 'x', externalKey: 'k', coordinates: [[5.342, 53.06], [5.35, 53.05]] }])
    expect((await route(first)).onTheWay.status).toBe('pending')
    await checkPendingRoutes(pool, tiles)
    expect((await route(first)).onTheWay).toMatchObject({ status: 'ready', bridges: [], locks: [] })
  })

  it('a tile that cannot be fetched leaves the route pending; boat clear removes the features with the routes', async () => {
    const routeId = await importRoute(KORNWERDERZAND)
    const failing = new SeamapTiles({
      pool,
      source: async () => {
        throw new Error('offline')
      },
    })
    await expect(checkPendingRoutes(pool, failing)).rejects.toThrow('offline')
    expect((await route(routeId)).onTheWay.status).toBe('pending')

    await checkPendingRoutes(pool, tiles)
    expect((await pool.query('SELECT count(*)::int AS n FROM route_features')).rows[0].n).toBeGreaterThan(0)
    await clearBoatData(pool, boatId)
    expect((await pool.query('SELECT count(*)::int AS n FROM route_features')).rows[0].n).toBe(0)
  })

  describe('a line being drawn (2026-12-24)', () => {
    const CHECK = '/api/v1/boats/{boatId}/routes/drawn/way'
    const withServer = async (extra: Parameters<typeof startServer>[4], run: (check: (coordinates: number[][], opts?: object) => Promise<any>) => Promise<void>, config = {}) => {
      const server = await startServer(pool, config, false, undefined, extra)
      try {
        await run((coordinates, opts = {}) => call(server.url, CHECK, { cookie, method: 'POST', body: { coordinates }, params: { boatId }, ...opts }))
      } finally {
        await server.app.close()
      }
    }

    it('answers at once what the saved route will show, with the boat\'s corrections, and stores nothing', async () => {
      const routeId = await importRoute(KORNWERDERZAND)
      await checkPendingRoutes(pool, tiles)
      const saved = (await route(routeId)).onTheWay
      const plain = (way: any) => ({ ...way, ...Object.fromEntries(['bridges', 'locks', 'harbours', 'borders', 'land'].map((k) => [k, way[k].map(({ id: _, ...x }: any) => x)])) })
      await withServer({ seamapTiles: tiles }, async (check) => {
        const res = await check(KORNWERDERZAND)
        expect(res.status).toBe(200)
        // and how long the lock and the bridge take, for an arrival before it is saved
        expect(plain(res.body)).toEqual({ ...plain(saved), stopSeconds: 20 * 60 })
        expect(new Set([...res.body.bridges, ...res.body.locks].map((f: any) => f.id)).size).toBe(2)

        await req('/api/v1/boats/{boatId}/routes/{routeId}/way/{featureId}', { method: 'PATCH', params: { routeId, featureId: saved.locks[0].id }, body: { name: 'Our lock' } })
        await req('/api/v1/boats/{boatId}/routes/{routeId}/way/{featureId}', { method: 'PATCH', params: { routeId, featureId: saved.bridges[0].id }, body: { hidden: true } })
        const after = (await check(KORNWERDERZAND)).body
        expect(after.locks[0]).toMatchObject({ name: 'Our lock', mappedName: 'Grote Lorentzsluis' })
        expect(after.bridges).toEqual([])
      })
      expect((await pool.query('SELECT count(*)::int AS n FROM planned_routes')).rows[0].n).toBe(1)
    })

    it('passes the same bridge twice: two entries with ids of their own; borders at sea', async () => {
      await withServer({ seamapTiles: tiles }, async (check) => {
        const back = (await check([...KORNWERDERZAND, ...[...KORNWERDERZAND].reverse().slice(1)])).body
        const ids = [...back.bridges, ...back.locks, ...back.borders].map((f: any) => f.id)
        expect(new Set(ids).size).toBe(ids.length)
        const abroad = (await check([[10.2, 54.5], [10.4, 54.9]])).body
        expect(abroad.borders.map((b: any) => [b.from, b.to])).toEqual([['DE', 'DK']])
      })
    })

    it('slow tiles: pending, and the next request goes on from those fetched; no tiles: 503', async () => {
      const files = tileSource(FIXTURES)
      const slow = new SeamapTiles({
        pool,
        concurrency: 1,
        source: async (z, x, y) => {
          await new Promise((r) => setTimeout(r, 60))
          return files(z, x, y)
        },
      })
      await withServer({ seamapTiles: slow, wayCheckMs: 100 }, async (check) => {
        expect((await check(KORNWERDERZAND)).body).toMatchObject({ status: 'pending', bridges: [] })
        await expect.poll(async () => (await check(KORNWERDERZAND)).body.status, { timeout: 5000 }).toBe('ready')
      })
      const failing = new SeamapTiles({ pool, source: async () => Promise.reject(new Error('offline')) })
      await withServer({ seamapTiles: failing }, async (check) => expect((await check([[5, 53], [5.1, 53]])).status).toBe(503))
    })

    it('refuses what it should', async () => {
      await withServer({ seamapTiles: tiles }, async (check) => {
        expect((await check([[5, 53]])).status).toBe(400)
        expect((await check([[5, 53], [5, 53]])).status).toBe(422)
        expect((await check([[-60, 40], [-10, 50]])).body).toMatchObject({ error: 'too_long' })
        expect((await check(KORNWERDERZAND, { params: { boatId: '999999' } })).status).toBe(404)
        expect((await check(KORNWERDERZAND, { cookie: undefined })).status).toBe(401)
      })
      await withServer({ seamapTiles: tiles }, async (check) => expect((await check(KORNWERDERZAND)).status).toBe(404), { seamapEnabled: false })
    })
  })

  it('switched off (SEAMAP_ENABLED=false): routes have no onTheWay and no tooLow', async () => {
    const off = await startServer(pool, { seamapEnabled: false })
    try {
      const routeId = await importRoute(KORNWERDERZAND)
      const one = await call(off.url, ONE, { cookie, params: { boatId, routeId } })
      expect(one.body).not.toHaveProperty('onTheWay')
      const all = await call(off.url, LIST, { cookie, params: { boatId } })
      expect((all.body as any).routes[0]).not.toHaveProperty('tooLow')
    } finally {
      await off.app.close()
    }
  })

  describe('what a track passed (0.23) and borders', () => {
    const TRACK = '/api/v1/boats/{boatId}/tracks/{trackId}'
    const track = async (trackId: string) => {
      const res = await call(url, TRACK, { cookie, params: { boatId, trackId } })
      expect(res.status).toBe(200)
      return res.body as any
    }
    /** A track along `points`, ending `endedAgo` minutes ago (0: still under way). */
    const insertTrack = async (points: number[][], endedAgo = 120) => {
      const line = `LINESTRING(${points.map(([x, y]) => `${x} ${y}`).join(',')})`
      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO tracks (boat_id, start_ts, end_ts, geom, point_count, distance_m, start_position, end_position, ended)
         SELECT $1, now() - make_interval(mins => $3 + 60), now() - make_interval(mins => $3), g, $4, ST_Length(g),
                ST_StartPoint(g::geometry)::geography, ST_EndPoint(g::geometry)::geography, $3 > 0
           FROM (SELECT ST_GeomFromText($2, 4326)::geography AS g) l
         RETURNING id::text`,
        [boatId, line, endedAgo, points.length],
      )
      return rows[0]!.id
    }

    it('under way, then pending, then its bridges (not checked: the boat passed them), locks and end harbours', async () => {
      await pool.query(`UPDATE boats SET details = '{"airHeight": 14}' WHERE id = $1`, [boatId])
      const id = await insertTrack(KORNWERDERZAND, 0)
      expect((await track(id)).onTheWay.status).toBe('underway')
      await checkPendingTracks(pool, tiles)
      expect((await track(id)).onTheWay).toMatchObject({ status: 'underway', bridges: [], locks: [] })

      await pool.query('UPDATE tracks SET ended = true WHERE id = $1', [id])
      expect((await track(id)).onTheWay).toEqual({ status: 'pending', bridges: [], locks: [], harbours: [], borders: [], removed: [], tooLow: 0 })
      expect(await checkPendingTracks(pool, tiles)).toEqual([boatId])
      const way = (await track(id)).onTheWay
      expect(way.status).toBe('ready')
      // the boat has passed it: no verdict against the air height, the clearance only
      expect(way.bridges).toEqual([expect.objectContaining({ name: 'Kornwerderzand, brug in de A-7', clearance: 5.15, verdict: 'unknown' })])
      expect(way.tooLow).toBe(0)
      expect(way.locks.map((l: any) => l.name)).toEqual(['Grote Lorentzsluis'])
      // done: not looked at again
      expect(await checkPendingTracks(pool, tiles)).toEqual([])
    })

    it('under way: the harbour it started in, once, while the line grows; both when it has ended', async () => {
      const id = await insertTrack(HARLINGEN_ENKHUIZEN, 0)
      expect((await track(id)).onTheWay.harbours).toEqual([])
      expect(await checkPendingTracks(pool, tiles)).toEqual([boatId])
      const start = expect.objectContaining({ name: 'Jachthaven De Leeuwenbrug — Noorderhaven', end: 'start' })
      let t = await track(id)
      expect(t.onTheWay).toMatchObject({ status: 'underway', harbours: [start], bridges: [], locks: [], borders: [] })
      expect(t.start.harbour).toEqual(start)
      expect(t.end.harbour).toBeNull()

      // sailed on: the same start, not looked up again
      await pool.query('UPDATE tracks SET geom = ST_AddPoint(geom::geometry, ST_SetSRID(ST_MakePoint(5.3, 52.7), 4326), 1)::geography WHERE id = $1', [id])
      expect(await checkPendingTracks(pool, tiles)).toEqual([])
      expect((await track(id)).onTheWay.harbours).toEqual([start])

      await pool.query('UPDATE tracks SET ended = true WHERE id = $1', [id])
      expect((await track(id)).onTheWay.status).toBe('pending')
      expect(await checkPendingTracks(pool, tiles)).toEqual([boatId])
      t = await track(id)
      expect(t.onTheWay.harbours.map((h: any) => h.end)).toEqual(['start', 'end'])
    })

    it('the harbours at its ends on its pins; a changed line is looked at again; switched off: no onTheWay', async () => {
      const id = await insertTrack(HARLINGEN_ENKHUIZEN)
      expect((await track(id)).start.harbour).toBeNull()
      await checkPendingTracks(pool, tiles)
      const t = await track(id)
      expect(t.start.harbour).toEqual(expect.objectContaining({ name: 'Jachthaven De Leeuwenbrug — Noorderhaven', category: 'marina', end: 'start' }))
      expect(t.end.harbour).toEqual(expect.objectContaining({ name: 'Buyshaven', end: 'end' }))
      expect(t.onTheWay.harbours.map((h: any) => h.end)).toEqual(['start', 'end'])
      // in the month's list too (dashboard, trips and share pages read the same)
      const range = { from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date().toISOString() }
      const list = await call(url, '/api/v1/boats/{boatId}/tracks', { cookie, params: { boatId }, query: range })
      expect((list.body as any).tracks[0].end.harbour.name).toBe('Buyshaven')

      // trimmed (another line): pending again, and its old harbours are not shown meanwhile
      await pool.query(`UPDATE tracks SET geom = ST_GeomFromText('LINESTRING(5.417 53.1758, 5.4 53.17, 5.35 53.0)', 4326)::geography WHERE id = $1`, [id])
      const trimmed = await track(id)
      expect(trimmed.onTheWay.status).toBe('pending')
      expect(trimmed.end.harbour).toBeNull()
      expect(await checkPendingTracks(pool, tiles)).toEqual([boatId])
      expect((await track(id)).end.harbour).toBeNull()

      const off = await startServer(pool, { seamapEnabled: false })
      try {
        expect((await call(off.url, TRACK, { cookie, params: { boatId, trackId: id } })).body).not.toHaveProperty('onTheWay')
      } finally {
        await off.app.close()
      }
    })

    it('borders along a route and a track: where the line enters the next country', async () => {
      // Harlingen out to sea and east into German waters off Borkum
      const toBorkum = [[5.41, 53.17], [5.0, 53.35], [5.5, 53.55], [6.4, 53.6], [6.75, 53.58]]
      const id = await insertTrack(toBorkum)
      await checkPendingTracks(pool, tiles)
      const { borders } = (await track(id)).onTheWay
      expect(borders).toEqual([expect.objectContaining({ from: 'NL', to: 'DE' })])
      expect(borders[0].distance).toBeGreaterThan(100_000)

      const res = await call(url, '/api/v1/boats/{boatId}/routes', {
        cookie,
        params: { boatId },
        method: 'POST',
        body: gpx(toBorkum),
        headers: { 'content-type': 'application/octet-stream' },
      })
      const routeId = (res.body as any).routes[0].route.id
      await checkPendingRoutes(pool, tiles)
      const route = (await call(url, '/api/v1/boats/{boatId}/routes/{routeId}', { cookie, params: { boatId, routeId } })).body as any
      expect(route.onTheWay.borders.map((b: any) => `${b.from}→${b.to}`)).toEqual(['NL→DE'])
    })
  })
})
