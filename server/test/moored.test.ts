import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { createShare } from '../src/shares/shares.ts'
import { KIEL } from '../src/sim/voyage.ts'
import { detectTracks, movingFlags, type MooredMark, type TrackPoint } from '../src/tracks/detect.ts'
import { DEFAULT_TRACK_PARAMS, KNOT } from '../src/tracks/params.ts'
import { getBoatStatus } from '../src/tracks/status.ts'
import { createTrip } from '../src/trips/trips.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'
import { rec } from './helpers/voyage.ts'

const BOAT = 'urn:mrn:signalk:uuid:dddddddd-0000-0000-0000-0000000000b0'
const quiet = { info() {}, warn() {}, error() {}, debug() {} }
const MIN = 60_000
/** About 1 m in latitude. */
const M = 1 / 111_320

describe('moored mark in detection (pure)', () => {
  const T0 = Date.parse('2026-06-01T10:00:00Z')
  const at = (minutes: number, metresNorth: number, knots: number): TrackPoint => ({
    ts: T0 + minutes * MIN,
    lat: KIEL.lat + metresNorth * M,
    lon: KIEL.lon,
    sog: knots * KNOT,
  })
  const mark: MooredMark = { position: KIEL, from: T0, setAt: T0 + 10 * MIN }

  it('fixes there until the mark was set are still whatever their speed; later ones like in the home harbour', () => {
    const points = [at(0, 0, 3), at(5, 60, 3), at(10, 0, 3), at(15, 60, 1.5), at(20, 0, 3), at(25, 2000, 5)]
    expect(movingFlags(points, DEFAULT_TRACK_PARAMS)).toEqual([true, true, true, true, true, true])
    expect(movingFlags(points, DEFAULT_TRACK_PARAMS, null, mark)).toEqual([false, false, false, false, true, true])
  })

  it('fixes before the mark are not touched', () => {
    const points = [at(-10, 0, 3), at(-5, 60, 3)]
    expect(movingFlags(points, DEFAULT_TRACK_PARAMS, null, mark)).toEqual([true, true])
  })

  it('shifting about where the boat was marked moored is no track', () => {
    const points = [at(0, 0, 0), ...Array.from({ length: 12 }, (_, i) => at(15 + i * 5, i % 2 ? 250 : 0, 2.5))]
    expect(detectTracks(points, DEFAULT_TRACK_PARAMS)).toHaveLength(1)
    expect(detectTracks(points, DEFAULT_TRACK_PARAMS, { mark })).toEqual([])
  })
})

describe('mooring mode (API)', () => {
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

  /** A record ending `minutesAgo` before now, `metresNorth` of Kiel (SOG in knots). */
  const recent = (minutesAgo: number, metresNorth: number, knots: number) => {
    const ts = new Date(Date.now() - minutesAgo * MIN)
    ts.setUTCSeconds(0, 0)
    return rec(ts.toISOString(), {
      'navigation.position': { latitude: KIEL.lat + metresNorth * M, longitude: KIEL.lon },
      'navigation.speedOverGround': knots * KNOT,
    })
  }
  const store = async (records: ReturnType<typeof recent>[], now = new Date()) => {
    await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), records })
    await new BackgroundWorker({ pool, log: quiet }).runOnce(now)
  }
  /** An hour north at 5 kn (ending `minutesAgo`), at most 5 km out. */
  const sail = (minutesAgo: number) => Array.from({ length: 12 }, (_, i) => recent(minutesAgo + 55 - i * 5, i * 772, 5))
  /** Swinging about a spot 8.5 km north at 1 kn (detection takes it for moving). */
  const swing = (fromAgo: number, count: number) =>
    Array.from({ length: count }, (_, i) => recent(fromAgo - i * 5, 8500 + (i % 2 ? 40 : 0), 1))

  const dashboard = async () => (await call(url, '/api/v1/boats/{boatId}/dashboard', { cookie, params: { boatId } })).body as any
  const mark = (method: 'POST' | 'DELETE') => call(url, '/api/v1/boats/{boatId}/moored', { cookie, method, params: { boatId } })
  const tracks = async () =>
    (await pool.query<{ id: string; end_ts: Date; ended: boolean; locked: boolean }>(
      'SELECT id::text, end_ts, ended, locked FROM tracks WHERE boat_id = $1 ORDER BY start_ts',
      [boatId],
    )).rows

  it('under way: no mooring; moored after the track: where it arrived and when', async () => {
    await store(sail(20))
    expect(await dashboard()).toMatchObject({ status: { state: 'sailing' }, mooring: null })
    await store([recent(15, 8500, 0), recent(10, 8500, 0), recent(5, 8500, 0)])
    const [t] = await tracks()
    await pool.query(`UPDATE tracks SET end_place = $2 WHERE id = $1`, [t!.id, JSON.stringify({ name: 'Strande', country: 'DE' })])
    const d = await dashboard()
    expect(d.status.state).toBe('moored')
    expect(d.mooring).toMatchObject({ place: { name: 'Strande' }, home: false, arrivedAt: t!.end_ts.toISOString(), lastTrackId: t!.id, marked: false })
  })

  it('offline: mooring mode when the boat had stopped, not when it went silent under way', async () => {
    const silent = () => pool.query("UPDATE ingest_batches SET received_at = now() - interval '1 hour' WHERE boat_id = $1", [boatId])
    await store(sail(90))
    await silent()
    let d = await dashboard()
    expect(d.status.state).toBe('offline')
    expect(d.mooring).toBeNull()
    await store([recent(30, 8500, 0), recent(25, 8500, 0)])
    await silent()
    d = await dashboard()
    expect(d.status.state).toBe('offline')
    expect(d.mooring).toMatchObject({ position: { latitude: expect.closeTo(KIEL.lat + 8500 * M, 6) }, place: null })
    expect((await getBoatStatus(pool, boatId, DEFAULT_TRACK_PARAMS)).moving).toBe(false)
  })

  it('a place away from the last track comes from the geocode cache (or the tracks there)', async () => {
    await pool.query(`INSERT INTO geocode_cache (key, result) VALUES ($1, $2)`, [
      `${(KIEL.lat + 20_000 * M).toFixed(2)},${KIEL.lon.toFixed(2)}`,
      JSON.stringify({ name: 'Bülk', country: 'DE' }),
    ])
    await store([recent(10, 20_000, 0), recent(5, 20_000, 0)])
    expect((await dashboard()).mooring).toMatchObject({ place: { name: 'Bülk' }, arrivedAt: null, lastTrackId: null })
  })

  it('"Mark as moored" ends the track where the boat stopped; swinging there starts no track', async () => {
    await store([...sail(50), ...swing(30, 6)])
    expect((await dashboard()).status.state).toBe('sailing')
    const before = await tracks()
    expect(before).toHaveLength(1)
    expect(before[0]!.ended).toBe(false)

    expect((await mark('POST')).status).toBe(204)
    const [t] = await tracks()
    expect(t).toMatchObject({ ended: true, locked: true })
    expect(t!.end_ts.getTime()).toBeLessThanOrEqual(Date.now() - 29 * MIN) // the first fix at the spot
    const d = await dashboard()
    expect(d.status.state).toBe('moored')
    expect(d.mooring).toMatchObject({ marked: true, lastTrackId: t!.id })
    expect((await mark('POST')).status).toBe(409) // moored already

    // more swinging: still moored, no new track
    await store([recent(3, 8540, 1.2), recent(1, 8500, 1.5)])
    expect(await tracks()).toHaveLength(1)
    expect((await dashboard()).status.state).toBe('moored')
  })

  it('fixes stamped ahead of the server clock (clock skew) count as still too', async () => {
    await store([...sail(40), recent(10, 8500, 5), recent(-2, 8560, 5)])
    expect((await dashboard()).status.state).toBe('sailing')
    await mark('POST')
    expect((await dashboard()).status.state).toBe('moored')
  })

  it('leaving the spot ends the mark', async () => {
    await store([...sail(80), ...swing(60, 4)])
    await mark('POST')
    const away = Array.from({ length: 6 }, (_, i) => recent(30 - i * 5, 8500 + (i + 1) * 772, 5))
    await store(away)
    expect(await tracks()).toHaveLength(2)
    expect((await pool.query('SELECT moored_from FROM boats WHERE id = $1', [boatId])).rows[0].moored_from).toBeNull()
    expect((await dashboard()).mooring).toBeNull()
  })

  it('"Under way again" gives the track back to detection', async () => {
    await store([...sail(50), ...swing(30, 6)])
    const [whole] = await tracks()
    await mark('POST')
    expect((await tracks())[0]!.end_ts.getTime()).toBeLessThan(whole!.end_ts.getTime())
    expect((await mark('DELETE')).status).toBe(204)
    const [again] = await tracks()
    expect(again).toMatchObject({ id: whole!.id, locked: false })
    expect(again!.end_ts.getTime()).toBe(whole!.end_ts.getTime())
    expect((await dashboard()).status.state).toBe('sailing')
    expect((await mark('DELETE')).status).toBe(204) // nothing to remove: fine
  })

  it('a track the user had edited stays locked after "Under way again"', async () => {
    await store([...sail(50), ...swing(30, 6)])
    await pool.query('UPDATE tracks SET locked = true WHERE boat_id = $1', [boatId])
    await mark('POST')
    await mark('DELETE')
    expect((await tracks())[0]!.locked).toBe(true)
  })

  it('refused without a position', async () => {
    expect((await mark('POST')).status).toBe(409)
  })

  it('share pages: a current trip shows the mooring, a past one does not', async () => {
    await store([recent(10, 8500, 0), recent(5, 8500, 0)])
    const tripId = await createTrip(pool, boatId, { title: 'Now', start: new Date(Date.now() - 86_400_000).toISOString(), end: new Date(Date.now() + 86_400_000).toISOString() })
    const share = await createShare(pool, boatId, { tripId }, null)
    const view = async (token: string) => (await call(url, '/api/v1/shared/{token}', { params: { token } })).body as any
    expect((await view(share.token)).mooring).toMatchObject({ position: { latitude: expect.any(Number) }, marked: false })

    const pastId = await createTrip(pool, boatId, { title: 'Past', start: '2026-01-01T00:00:00Z', end: '2026-01-10T00:00:00Z' })
    const past = await createShare(pool, boatId, { tripId: pastId }, null)
    expect((await view(past.token)).mooring).toBeNull()
  })
})
