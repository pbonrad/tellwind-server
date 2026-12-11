import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { KIEL } from '../src/sim/voyage.ts'
import { detectTracks, movingFlags } from '../src/tracks/detect.ts'
import { DEFAULT_TRACK_PARAMS, KNOT } from '../src/tracks/params.ts'
import { getBoatStatus } from '../src/tracks/status.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { setPassword } from '../src/auth/users.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'
import { rec, toPoints, voyage } from './helpers/voyage.ts'

const BOAT = 'urn:mrn:signalk:uuid:dddddddd-0000-0000-0000-0000000000a0'
const quiet = { info() {}, warn() {}, error() {}, debug() {} }

/** Out of the harbour and back: an hour north, an hour south, half an hour moored at each end. */
const dayTrip = (start: string) =>
  voyage(start, [{ stay: 30 }, { sail: 60, knots: 5, bearing: 0 }, { sail: 60, knots: 5, bearing: 180 }, { stay: 30 }], { from: KIEL }).records

/** Moving to the fuel dock and back, twice: about 740 m, never more than 200 m from the berth. */
const harbourMoves = (start: string) =>
  voyage(
    start,
    [
      { stay: 10 },
      { sail: 2, knots: 3, bearing: 90 },
      { sail: 2, knots: 3, bearing: 270 },
      { sail: 2, knots: 3, bearing: 90 },
      { sail: 2, knots: 3, bearing: 270 },
      { stay: 10 },
    ],
    { from: KIEL, interval: 1 },
  ).records

describe('home harbour in detection (pure)', () => {
  const home = KIEL

  it('within it only faster than 2 kn counts as moving; elsewhere the usual rules', () => {
    const at = (lat: number, sog: number, ts: number) => ({ ts, lat, lon: KIEL.lon, sog: sog * KNOT })
    // 1.5 kn and 120 m on: berthing at home, moving anywhere else
    const points = [at(KIEL.lat, 0, 0), at(KIEL.lat + 0.00108, 1.5, 300_000)]
    expect(movingFlags(points, DEFAULT_TRACK_PARAMS, home)).toEqual([false, false])
    expect(movingFlags(points, DEFAULT_TRACK_PARAMS)).toEqual([false, true])
    const away = points.map((p) => ({ ...p, lat: p.lat + 0.1 }))
    expect(movingFlags(away, DEFAULT_TRACK_PARAMS, home)).toEqual([false, true])
  })

  it('moves that never leave it are no tracks; a day trip from it stays whole', () => {
    const moves = toPoints(harbourMoves('2026-06-01T08:00:00Z'))
    expect(detectTracks(moves, DEFAULT_TRACK_PARAMS)).toHaveLength(1) // without home harbour: a track
    expect(detectTracks(moves, DEFAULT_TRACK_PARAMS, { home })).toEqual([])

    const trip = toPoints(dayTrip('2026-06-01T08:00:00Z'))
    const [plain] = detectTracks(trip, DEFAULT_TRACK_PARAMS)
    const [withHome] = detectTracks(trip, DEFAULT_TRACK_PARAMS, { home })
    expect(withHome).toBeDefined()
    // the same water: 5 kn leaves the harbour within the first interval
    expect(withHome!.distance / 1852).toBeCloseTo(plain!.distance / 1852, 0)
    expect(withHome!.ended).toBe(true)
  })
})

describe('home harbour (API)', () => {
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

  const req = (method: string) => call(url, '/api/v1/boats/{boatId}/home', { cookie, method, params: { boatId } })
  const store = (records: ReturnType<typeof dayTrip>) => storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), records })
  /** A record ending `minutesAgo` before now, at a position (SOG in knots). */
  const recent = (minutesAgo: number, lat: number, lon: number, knots = 0) => {
    const ts = new Date(Date.now() - minutesAgo * 60_000)
    ts.setUTCSeconds(0, 0)
    return rec(ts.toISOString(), { 'navigation.position': { latitude: lat, longitude: lon }, 'navigation.speedOverGround': knots * KNOT })
  }

  it("set from the boat's newest position, removed again", async () => {
    await store([recent(10, 54.379, 10.16), recent(5, 54.3795, 10.1612)])
    const set = await req('PUT')
    expect(set.status).toBe(200)
    expect((set.body as any).home).toMatchObject({ latitude: 54.3795, longitude: 10.1612 })
    const cleared = await req('DELETE')
    expect((cleared.body as any).home).toBeNull()
  })

  const patchHomePort = (homePort: string | null) =>
    call(url, '/api/v1/boats/{boatId}/details', { cookie, method: 'PATCH', params: { boatId }, body: { homePort } })

  it('named from geocoding; the name is then fixed until the harbour is removed', async () => {
    await pool.query(`INSERT INTO geocode_cache (key, result) VALUES ('54.38,10.16', $1)`, [JSON.stringify({ name: 'Kiel', country: 'DE' })])
    await patchHomePort('Typed')
    await store([recent(5, 54.3795, 10.1612)])
    const set = await req('PUT')
    expect((set.body as any).details.homePort).toBe('Kiel')
    expect((await patchHomePort('Elsewhere')).status).toBe(409)
    expect((await patchHomePort('Kiel')).status).toBe(200) // unchanged is fine (the dialog may send it)
    const cleared = await req('DELETE')
    expect((cleared.body as any).details.homePort).toBeNull()
    expect((await patchHomePort('Laboe')).status).toBe(200)
  })

  it('without a geocoder: the name of its own tracks there; nothing known keeps a typed name', async () => {
    await store([recent(5, KIEL.lat, KIEL.lon)])
    await patchHomePort('Typed')
    expect(((await req('PUT')).body as any).details.homePort).toBe('Typed')
    await req('DELETE')
    await store(dayTrip('2026-06-01T08:00:00Z'))
    await new BackgroundWorker({ pool, log: quiet }).runOnce(new Date('2026-06-02T00:00:00Z'))
    await pool.query(`UPDATE tracks SET start_place = $2 WHERE boat_id = $1`, [boatId, JSON.stringify({ name: 'Kiel-Holtenau', country: 'DE' })])
    await store([recent(3, KIEL.lat, KIEL.lon)])
    expect(((await req('PUT')).body as any).details.homePort).toBe('Kiel-Holtenau')
  })

  it('a geocoder that is configured names it and fills the cache; one that fails falls back', async () => {
    const asked: string[] = []
    const ok = await startServer(pool, {}, false, undefined, {
      geocoder: { reverse: async (lat, lon) => (asked.push(`${lat},${lon}`), { place: { name: 'Düsternbrook', country: 'DE' }, raw: {} }) },
    })
    const failing = await startServer(pool, {}, false, undefined, {
      geocoder: {
        reverse: async () => {
          throw new Error('offline')
        },
      },
    })
    try {
      await store([recent(5, 54.3795, 10.1612)])
      const named = await call(ok.url, '/api/v1/boats/{boatId}/home', { cookie, method: 'PUT', params: { boatId } })
      expect((named.body as any).details.homePort).toBe('Düsternbrook')
      expect(asked).toEqual(['54.3795,10.1612'])
      expect((await pool.query(`SELECT 1 FROM geocode_cache WHERE key = '54.38,10.16'`)).rowCount).toBe(1)
      await call(ok.url, '/api/v1/boats/{boatId}/home', { cookie, method: 'DELETE', params: { boatId } })
      await pool.query('DELETE FROM geocode_cache')
      const res = await call(failing.url, '/api/v1/boats/{boatId}/home', { cookie, method: 'PUT', params: { boatId } })
      expect(res.status).toBe(200)
      expect((res.body as any).details.homePort).toBeNull()
    } finally {
      await ok.app.close()
      await failing.app.close()
    }
  })

  const pick = (body: unknown, c = cookie) => call(url, '/api/v1/boats/{boatId}/home', { cookie: c, method: 'PUT', params: { boatId }, body })

  it('a point picked on the map: also before any position; moving it drops a name not found there', async () => {
    await pool.query(`INSERT INTO geocode_cache (key, result) VALUES ('54.38,10.16', $1)`, [JSON.stringify({ name: 'Kiel', country: 'DE' })])
    // no record yet: a picked point needs none
    const set = await pick({ latitude: 54.3795, longitude: 10.1612 })
    expect(set.status).toBe(200)
    expect((set.body as any).home).toMatchObject({ latitude: 54.3795, longitude: 10.1612 })
    expect((set.body as any).details.homePort).toBe('Kiel')
    // moved to a place nothing is known about: "Kiel" would name the wrong place
    const moved = await pick({ latitude: 55.1, longitude: 10.9 })
    expect((moved.body as any).home).toMatchObject({ latitude: 55.1, longitude: 10.9 })
    expect((moved.body as any).details.homePort).toBeNull()
  })

  it('a picked point: 400 when impossible, 403 for crew', async () => {
    for (const body of [{ latitude: 91, longitude: 10 }, { latitude: 54 }, { latitude: 54, longitude: 10, extra: 1 }, { latitude: '54', longitude: 10 }]) {
      expect((await pick(body)).status, JSON.stringify(body)).toBe(400)
    }
    await setPassword(pool, 'crew', 'another long password')
    await pool.query(`INSERT INTO boat_crew (boat_id, user_id) SELECT $1, id FROM users WHERE username = 'crew'`, [boatId])
    const res = await call(url, '/api/v1/session', { method: 'POST', body: { username: 'crew', password: 'another long password' } })
    const crew = res.headers.get('set-cookie')!.split(';')[0]!
    expect((await pick({ latitude: 54.3795, longitude: 10.1612 }, crew)).status).toBe(403)
  })

  it("refused without any position; an offline boat gives its last one (the dashboard's)", async () => {
    const res = await req('PUT')
    expect(res.status).toBe(409)
    expect((res.body as any).error).toBe('conflict')
    // offline for two days: its last fix is still used
    await store([recent(2 * 24 * 60, 54.3795, 10.1612)])
    const ok = await req('PUT')
    expect(ok.status).toBe(200)
    expect((ok.body as any).home).toMatchObject({ latitude: 54.3795, longitude: 10.1612 })
  })

  it("tracks say which end lies in it (old tracks too: it is worked out when they're read)", async () => {
    await store(dayTrip('2026-06-01T08:00:00Z'))
    await new BackgroundWorker({ pool, log: quiet }).runOnce(new Date('2026-06-02T00:00:00Z'))
    const tracks = async () =>
      ((await call(url, '/api/v1/boats/{boatId}/tracks', { cookie, params: { boatId }, query: { from: '2026-06-01T00:00:00Z', to: '2026-06-02T00:00:00Z' } })).body as any)
        .tracks
    expect((await tracks())[0]).toMatchObject({ start: { home: false }, end: { home: false } })
    await pool.query('UPDATE boats SET home_position = ST_MakePoint($2, $3)::geography, home_set_at = now() WHERE id = $1', [boatId, KIEL.lon, KIEL.lat])
    expect((await tracks())[0]).toMatchObject({ start: { home: true }, end: { home: true } })
  })

  it('status: slow berthing in the home harbour is moored', async () => {
    await store([recent(10, KIEL.lat, KIEL.lon), recent(5, KIEL.lat + 0.00108, KIEL.lon, 1.5)])
    expect((await getBoatStatus(pool, boatId, DEFAULT_TRACK_PARAMS)).state).toBe('sailing')
    await pool.query('UPDATE boats SET home_position = ST_MakePoint($2, $3)::geography, home_set_at = now() WHERE id = $1', [boatId, KIEL.lon, KIEL.lat])
    expect((await getBoatStatus(pool, boatId, DEFAULT_TRACK_PARAMS)).state).toBe('moored')
  })
})
