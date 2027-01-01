import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { setPassword } from '../src/auth/users.ts'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { storeReport, type CourseReport } from '../src/planned/course.ts'
import { dropTemporary, sailTo } from '../src/planned/sail-to.ts'
import { SimulatedWeather } from '../src/sim/fake-weather.ts'
import { KIEL } from '../src/sim/voyage.ts'
import { KNOT } from '../src/tracks/params.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'
import { rec } from './helpers/voyage.ts'

const BOAT = 'urn:mrn:signalk:uuid:dddddddd-0000-0000-0000-0000000000d1'
const quiet = { info() {}, warn() {}, error() {}, debug() {} }
const MIN = 60_000
const NM = 1852
const M = 1 / 111_195
/** [lon, lat] so many nautical miles north and east of Kiel. */
const at = (north: number, east = 0): [number, number] => [KIEL.lon + (east * NM * M) / Math.cos((KIEL.lat * Math.PI) / 180), KIEL.lat + north * NM * M]

describe('another destination under way', () => {
  let pool: Pool
  let app: FastifyInstance
  let url: string
  let cookie: string
  let boatId: string
  let keyId: string

  beforeAll(async () => {
    pool = await testPool()
    const server = await startServer(pool)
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
  const save = async (...coordinates: number[][]) => ((await req('/routes/drawn', { method: 'POST', body: { coordinates } })).body as any).route.id as string
  const name = (id: string, which: 'startPlace' | 'endPlace', place: string) => req('/routes/{routeId}', { method: 'PATCH', params: { routeId: id }, body: { [which]: { name: place, country: 'DE' } } })
  const places = async () => (await req('/destination/places')).body as any
  const to = (...coordinates: number[][]) => req('/destination', { method: 'POST', body: { coordinates } })
  const destination = async () => ((await req('/dashboard')).body as any).destination
  const listed = async () => ((await req('/routes')).body as any).routes.map((r: any) => r.id) as string[]
  const stored = async () => (await pool.query('SELECT id::text, temporary FROM planned_routes ORDER BY id')).rows as Array<{ id: string; temporary: boolean }>
  const recent = (minutesAgo: number, north: number, knots: number, east = 0) => {
    const ts = new Date(Date.now() - minutesAgo * MIN)
    ts.setUTCSeconds(0, 0)
    const [longitude, latitude] = at(north, east)
    return rec(ts.toISOString(), { 'navigation.position': { latitude, longitude }, 'navigation.speedOverGround': knots * KNOT })
  }
  const store = async (...records: ReturnType<typeof recent>[]) => {
    await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), records })
    return new BackgroundWorker({ pool, log: quiet }).runOnce()
  }
  const work = () => new BackgroundWorker({ pool, log: quiet }).runOnce()
  /** From Kiel 4 nm to the north at 6 kn, there now. */
  const sailed = () => store(recent(45, 0, 0), ...Array.from({ length: 8 }, (_, i) => recent(35 - i * 5, (i + 1) * 0.5, 6)))

  it('the places the boat knows, each once: the destination first, then the nearest, with the saved route that leads there', async () => {
    expect(await places()).toMatchObject({ places: [], ownSpeed: false })
    await sailed()
    const there = await save(at(0), at(20))
    await save(at(0.05), at(20.05)) // the same two harbours
    const far = await save(at(40), at(30, 10))
    await name(there, 'startPlace', 'Kiel')
    await name(there, 'endPlace', 'Marstal')
    await name(far, 'startPlace', 'Assens')
    await name(far, 'endPlace', 'Faaborg')
    expect((await req('/home', { method: 'PUT', body: { latitude: at(0)[1], longitude: at(0)[0] } })).status).toBe(200)
    await req('/destination', { method: 'PUT', body: { routeId: there, reverse: false } })
    const { places: found, speed, ownSpeed } = await places()
    expect(found.map((p: any) => [p.place.name, p.current, p.home])).toEqual([['Marstal', true, false], ['Kiel', false, true], ['Faaborg', false, false], ['Assens', false, false]])
    expect(ownSpeed).toBe(true)
    expect(speed / KNOT).toBeCloseTo((await destination()).speed / KNOT, 5)
    // turning back: the saved route the other way, what is left of it
    expect(found[1].route).toMatchObject({ reverse: true })
    expect(found[1].route.distance / NM).toBeCloseTo(4, 0)
    expect(found[1].route.line.coordinates[0][1]).toBeCloseTo(at(4)[1], 4)
    expect([found[2].route, found[3].route]).toEqual([null, null])
  })

  it('a round trip is no way back to where it began', async () => {
    await sailed()
    await save(at(0), at(20), at(20, 5), at(0, 0.01))
    const { places: found } = await places()
    expect(found).toHaveLength(1)
    // the other way round it is 4 nm
    expect(found[0].route.distance / NM).toBeCloseTo(4, 0)
    await pool.query('DELETE FROM planned_routes')
    await save(at(2, 4), at(20, 4), at(20, 9), at(2, 9), at(2, 4.01))
    expect((await places()).places[0].route).toBeNull()
  })

  it('a new route from the boat is the destination, and temporary: nowhere in the lists', async () => {
    await sailed()
    const kept = await save(at(0), at(20))
    await req('/destination', { method: 'PUT', body: { routeId: kept, reverse: false } })
    const answer = await to(at(4), at(8, 6))
    expect(answer.status).toBe(201)
    const { routeId } = answer.body as any
    expect(await destination()).toMatchObject({ routeId, reverse: false })
    expect((await destination()).distance / NM).toBeCloseTo(7.2, 0)
    expect(await listed()).toEqual([kept])
    expect(((await req('/routes/{routeId}', { params: { routeId } })).body as any).temporary).toBe(true)
    // its start at sea is no place to go to
    expect((await places()).places.filter((p: any) => p.route?.routeId === routeId).map((p: any) => [p.current, p.route.reverse])).toEqual([[true, false]])
    expect(((await req('/destinations')).body as any).destinations.filter((d: any) => d.routeId === routeId)).toMatchObject([{ reverse: false, current: true }])
  })

  it('kept (planned while moored) it is an ordinary route, also when it was temporary before', async () => {
    const own = await startServer(pool) // the requests a minute are counted for each server
    try {
      await store(recent(20, 0, 0), recent(15, 0, 0), recent(10, 0, 0), recent(5, 0, 0))
      const go = async (keep: boolean, ...coordinates: number[][]) =>
        ((await call(own.url, '/api/v1/boats/{boatId}/destination', { cookie, params: { boatId }, method: 'POST', body: { coordinates, keep } })).body as any).routeId as string
      const made = await go(true, at(0), at(8, 6))
      expect(await destination()).toMatchObject({ routeId: made, reverse: false })
      expect(await listed()).toEqual([made])
      const other = await go(false, at(0), at(9, -6))
      await work()
      expect(await listed()).toEqual([made])
      expect(await go(true, at(0), at(9, -6))).toBe(other)
      expect((await stored()).every((r) => !r.temporary)).toBe(true)
    } finally {
      await own.app.close()
    }
  })

  it('refused: nothing is saved, and the destination stays', async () => {
    expect((await to(at(4), at(8))).status).toBe(409) // no position
    await sailed()
    const kept = await save(at(0), at(20))
    await req('/destination', { method: 'PUT', body: { routeId: kept, reverse: false } })
    expect((await to(at(30), at(40))).status).toBe(409) // far away
    expect((await to(at(0), at(4))).status).toBe(409) // there already
    expect((await to(at(4))).status).toBe(400)
    expect((await to(at(4), at(4))).status).toBe(422)
    expect(await stored()).toEqual([{ id: kept, temporary: false }])
    expect((await destination()).routeId).toBe(kept)
  })

  it('the stretch to the next point is only looked at when it is not far (security review X1)', async () => {
    await sailed()
    const looked: number[][][] = []
    const isClear = async (line: number[][]) => (looked.push(line), false)
    await sailTo(pool, boatId, [at(3.5), at(70)], { isClear })
    expect(looked).toHaveLength(0)
    await sailTo(pool, boatId, [at(3.5), at(40)], { isClear })
    expect(looked).toHaveLength(1)
  })

  it('at most 15 a minute for each user', async () => {
    const limited = await startServer(pool) // a count of its own
    try {
      const answers: number[] = []
      for (let i = 0; i < 16; i++) answers.push((await call(limited.url, '/api/v1/boats/{boatId}/destination', { cookie, params: { boatId }, method: 'POST', body: { coordinates: [at(4), at(8)] } })).status)
      expect(answers).toEqual([...Array(15).fill(409), 429])
    } finally {
      await limited.app.close()
    }
  })

  it('another user cannot, nor see the places', async () => {
    await sailed()
    await setPassword(pool, 'stranger', 'another-password-123')
    const session = await call(url, '/api/v1/session', { method: 'POST', body: { username: 'stranger', password: 'another-password-123' } })
    const other = session.headers.get('set-cookie')!.split(';')[0]!
    expect((await req('/destination/places', { cookie: other })).status).toBe(404)
    expect((await req('/destination', { cookie: other, method: 'POST', body: { coordinates: [at(4), at(8)] } })).status).toBe(404)
  })

  it('a line saved before is used and stays; a temporary one drawn again is kept', async () => {
    await sailed()
    const kept = await save(at(4), at(12))
    expect(((await to(at(4), at(12))).body as any).routeId).toBe(kept)
    await req('/destination', { method: 'DELETE' })
    await work()
    expect(await stored()).toEqual([{ id: kept, temporary: false }])
    const made = ((await to(at(4), at(9, 3))).body as any).routeId
    expect(await save(at(4), at(9, 3))).toBe(made)
    expect(await listed()).toEqual([made, kept])
  })

  it('goes after another change, after arriving and when removed; kept, renamed, changed or in a trip it stays', async () => {
    await sailed()
    const first = ((await to(at(4), at(8, 6))).body as any).routeId
    const second = ((await to(at(4), at(8, -6))).body as any).routeId
    await work()
    expect((await stored()).map((r) => r.id)).toEqual([second])
    expect((await pool.query('SELECT 1 FROM route_deletions')).rowCount).toBe(1) // the boat deletes it too
    expect(first).not.toBe(second)

    const patch = (id: string, body: object) => req('/routes/{routeId}', { method: 'PATCH', params: { routeId: id }, body })
    expect(((await patch(second, { temporary: false })).body as any).temporary).toBeUndefined()
    const renamed = ((await to(at(4), at(9, 5))).body as any).routeId
    await name(renamed, 'endPlace', 'Bagenkop')
    const changed = ((await to(at(4), at(10, 5))).body as any).routeId
    const { updatedAt } = (await req('/routes/{routeId}', { params: { routeId: changed } })).body as any
    expect((await req('/routes/{routeId}/line', { method: 'PUT', params: { routeId: changed }, body: { coordinates: [at(4), at(11, 5)], updatedAt } })).status).toBe(200)
    const leg = ((await to(at(4), at(12, 5))).body as any).routeId
    const trip = ((await req('/trips', { method: 'POST', body: { title: 'T', start: new Date().toISOString(), end: new Date(Date.now() + 864e5).toISOString() } })).body as any).id
    expect((await req('/trips/{tripId}/legs', { method: 'PUT', params: { tripId: trip }, body: { legs: [{ routeId: leg, reverse: false }] } })).status).toBeLessThan(300)
    const last = ((await to(at(4), at(7))).body as any).routeId
    await work()
    expect(await stored()).toEqual([second, renamed, changed, leg].map((id) => ({ id, temporary: false })).concat({ id: last, temporary: true }))

    // arrived: lies still at its end
    await store(recent(1, 6.9, 5))
    await pool.query("UPDATE records SET ts = ts - interval '30 minutes' WHERE boat_id = $1", [boatId])
    await pool.query("UPDATE boat_destinations SET fix_ts = fix_ts - interval '30 minutes', set_at = set_at - interval '30 minutes' WHERE boat_id = $1", [boatId])
    await store(recent(20, 7, 0), recent(15, 7, 0), recent(10, 7, 0), recent(5, 7, 0), recent(0, 7, 0))
    expect(await destination()).toBeNull()
    await work()
    expect((await stored()).map((r) => r.id)).not.toContain(last)
  })

  it('stays while the instruments follow it, unless the boat has been silent for a day', async () => {
    await sailed()
    const made = ((await to(at(4), at(8, 6))).body as any).routeId
    const onBoard = (await pool.query('SELECT signalk_id::text AS id FROM planned_routes WHERE id = $1', [made])).rows[0].id as string
    const report = (course: CourseReport['course']): CourseReport => ({ control: true, pilotInTrackMode: false, pilotModeUnknown: false, course, command: null })
    await storeReport(pool, boatId, report({ source: 'signalk', routeId: onBoard, reverse: false, pointIndex: 1, pointTotal: 2, position: null, name: null, distance: null, timeToGo: null }))
    await req('/destination', { method: 'DELETE' })
    expect(await dropTemporary(pool)).toEqual([])
    await storeReport(pool, boatId, report(null))
    await pool.query(`UPDATE boat_course SET command = $2, command_at = now() WHERE boat_id = $1`, [boatId, { id: 'x', action: 'start', routeId: onBoard, reverse: false, replace: false }])
    expect(await dropTemporary(pool)).toEqual([]) // about to be followed
    await pool.query('UPDATE boat_course SET command = NULL, command_at = NULL WHERE boat_id = $1', [boatId])
    await storeReport(pool, boatId, report({ source: 'signalk', routeId: onBoard, reverse: true, pointIndex: 1, pointTotal: 2, position: null, name: null, distance: null, timeToGo: null }))
    await req('/destination', { method: 'DELETE' })
    await pool.query("UPDATE boat_course SET reported_at = now() - interval '25 hours' WHERE boat_id = $1", [boatId])
    expect(await dropTemporary(pool)).toEqual([made])
  })

  it('how demanding a line from the boat is, before it is saved: as the dashboard says once it is', async () => {
    const weather = await startServer(pool, {}, false, undefined, { weather: new SimulatedWeather() })
    try {
      await sailed()
      const rate = (coordinates: number[][], as = cookie) => call(weather.url, '/api/v1/boats/{boatId}/routes/drawn/weather', { cookie: as, method: 'POST', params: { boatId }, body: { coordinates } })
      const coordinates = [at(4), at(8, 6), at(25, 6)]
      const rated = await rate(coordinates)
      expect(rated.status).toBe(200)
      expect((rated.body as any).rating.level).toBeGreaterThan(0)
      expect(await stored()).toEqual([])
      await to(...coordinates)
      const ahead = await call(weather.url, '/api/v1/boats/{boatId}/destination/weather', { cookie, params: { boatId } })
      expect((ahead.body as any).rating.level).toBe((rated.body as any).rating.level)
      expect((await rate([at(4)])).status).toBe(400)
      let status = 200
      for (let i = 0; i < 16 && status === 200; i++) status = (await rate(coordinates)).status
      expect(status).toBe(429)
    } finally {
      await weather.app.close()
    }
    expect((await req('/routes/drawn/weather', { method: 'POST', body: { coordinates: [at(4), at(8)] } })).status).toBe(503) // no weather service
  })

  it('the boat has sailed on meanwhile: from where it is now, if the way to the line is clear', async () => {
    await sailed()
    const line = async (from: number[], isClear: boolean) => {
      const asked: number[][][] = []
      const id = await sailTo(pool, boatId, [from as [number, number], at(4.5, 0.5), at(8, 6)], { isClear: async (l) => (asked.push(l), isClear) })
      const { rows } = await pool.query('SELECT ST_AsGeoJSON(geom)::json AS line FROM planned_routes WHERE id = $1', [id])
      return { asked, start: rows[0].line.coordinates[0] as number[], points: rows[0].line.coordinates.length as number }
    }
    const near = await line(at(3.9), false)
    expect(near.asked).toEqual([]) // not worth it
    const blocked = await line(at(3.2), false)
    expect(blocked.asked).toHaveLength(1)
    expect(blocked.start[1]).toBeCloseTo(at(3.2)[1], 5)
    const clear = await line(at(3.1), true)
    expect(clear.start[1]).toBeCloseTo(at(4)[1], 5)
    expect(clear.points).toBe(3)
  })
})
