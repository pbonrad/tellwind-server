import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import type { NotifyEvent } from '../src/notify/events.ts'
import { getDestination, setDestination } from '../src/planned/destination.ts'
import { saveRoutes } from '../src/planned/routes.ts'
import { getCurrentTrack, getLatest } from '../src/api/queries.ts'
import { SeamapTiles, tileSource } from '../src/seamap/tiles.ts'
import { DEFAULT_TRACK_PARAMS, KNOT } from '../src/tracks/params.ts'
import { getBoatStatus } from '../src/tracks/status.ts'
import { nearLockOrBridge } from '../src/tracks/waiting.ts'
import { widgetStatus } from '../src/widget/status.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { resetData, testPool } from './helpers/db.ts'
import { rec } from './helpers/voyage.ts'

/** A short stop is not an arrival: records of one minute, as the plugin makes them under way (tracks/stop.ts, waiting.ts). */
const BOAT = 'urn:mrn:signalk:uuid:dddddddd-0000-0000-0000-0000000000c1'
const quiet = { info() {}, warn() {}, error() {}, debug() {} }
const MIN = 60_000
const M = 1 / 111_320
/** Beside the lock at Kornwerderzand (real tiles in the fixtures), and open water 3 km north of it. */
const LOCK = { lat: 53.0725, lon: 5.3355 }
const OPEN = { lat: LOCK.lat + 3000 * M, lon: LOCK.lon }

let pool: Pool
let boatId: string
let keyId: string
let events: NotifyEvent[]
let start: number
let fetches: number

const fixtures = tileSource(new URL('./fixtures/seamap', import.meta.url).href)
beforeAll(async () => {
  pool = await testPool()
})
afterAll(() => pool.end())
beforeEach(async () => {
  await resetData(pool)
  boatId = (await upsertBoat(pool, BOAT)).id
  keyId = (await createKey(pool, BOAT)).key.id
  events = []
  fetches = 0
  start = Math.floor(Date.now() / MIN) * MIN - 60 * MIN
})

const seamap = (broken = false) =>
  new SeamapTiles({
    pool,
    source: async (...args: Parameters<typeof fixtures>) => {
      fetches++
      if (broken) throw new Error('no tiles')
      return fixtures(...args)
    },
  })

/** A record at minute `m`, `north` of `at` (m), at `knots`. */
const at = (place: { lat: number; lon: number }, m: number, north: number, knots: number, seconds = 60) =>
  rec(new Date(start + m * MIN).toISOString(), { 'navigation.position': { latitude: place.lat + north * M, longitude: place.lon }, 'navigation.speedOverGround': knots * KNOT }, seconds)
/** Lying in open water, then 20 minutes at 5 kn towards `place`, there at minute 20. */
const sail = (place: { lat: number; lon: number }) => [at(place, 0, 3088, 0, 300), ...Array.from({ length: 20 }, (_, i) => at(place, i + 1, 3088 - (i + 1) * 154.4, 5))]
const still = (place: { lat: number; lon: number }, from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => at(place, from + i, 0, 0))

/** Uploads and lets the worker run as if it were minute `m`; the events since the last time. */
async function upTo(m: number, records: ReturnType<typeof at>[], tiles: SeamapTiles | undefined = seamap()) {
  const now = new Date(start + m * MIN + 2000)
  if (records.length) {
    const { rows } = await pool.query('SELECT coalesce(max(id), 0) AS id FROM ingest_batches')
    await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: now.toISOString(), records })
    await pool.query('UPDATE ingest_batches SET received_at = $1 WHERE id > $2', [now, rows[0].id])
  }
  const worker = new BackgroundWorker({ pool, log: quiet, ...(tiles ? { seamap: tiles } : {}), dispatchers: [{ send: async (_b, e) => void events.push(e), wants: async () => false }] })
  await worker.runOnce(now)
  await worker.stop()
  return events.splice(0).map((e) => e.kind)
}
const status = (m: number) => getBoatStatus(pool, boatId, DEFAULT_TRACK_PARAMS, new Date(start + m * MIN + 2000))
const tracks = async () => (await pool.query<{ ended: boolean }>('SELECT ended FROM tracks WHERE boat_id = $1 ORDER BY start_ts', [boatId])).rows

const underWay = async (place: { lat: number; lon: number }) => {
  const [first, ...rest] = sail(place)
  expect(await upTo(0, [first!])).toEqual([])
  expect(await upTo(20, rest)).toEqual(['departed'])
}

describe('a boat that stops in open water', () => {
  it('goes on as it was for 5 minutes, then it has arrived: once', async () => {
    await underWay(OPEN)
    expect(await upTo(21, still(OPEN, 21, 21))).toEqual([])
    expect(await status(21)).toMatchObject({ state: 'sailing', moving: true })
    expect(await upTo(24, still(OPEN, 22, 24))).toEqual([])
    expect(await tracks()).toEqual([{ ended: false }])
    expect(await upTo(25, still(OPEN, 25, 25))).toEqual(['arrived'])
    expect(await status(25)).toMatchObject({ state: 'moored', moving: false })
    expect(await tracks()).toEqual([{ ended: true }])
    expect(await upTo(26, still(OPEN, 26, 26))).toEqual([])
  })

  it('a stop of 3 minutes says nothing, and the track goes on', async () => {
    await underWay(OPEN)
    expect(await upTo(23, still(OPEN, 21, 23))).toEqual([])
    expect(await upTo(33, Array.from({ length: 10 }, (_, i) => at(OPEN, 24 + i, -(i + 1) * 154.4, 5)))).toEqual([])
    expect(await tracks()).toEqual([{ ended: false }])
  })

  it('one record of 5 minutes is enough, as before', async () => {
    await underWay(OPEN)
    expect(await upTo(25, [at(OPEN, 25, 0, 0, 300)])).toEqual(['arrived'])
  })

  it('switched off right after it stopped: arrived without another record, and not offline before 10 minutes', async () => {
    await underWay(OPEN)
    expect(await upTo(22, still(OPEN, 21, 22))).toEqual([])
    expect(await upTo(26, [])).toEqual(['arrived'])
    expect(await tracks()).toEqual([{ ended: true }])
    expect((await status(31)).state).toBe('moored')
    expect(await upTo(33, [])).toEqual(['offline'])
  })

  it('no gap between the last record of a minute and the first of five', async () => {
    await underWay(OPEN)
    await upTo(30, still(OPEN, 21, 30))
    expect(await upTo(35, [])).toEqual([])
    expect((await status(36)).online).toBe(true)
  })
})

describe('a boat that stops at a lock', () => {
  it('waits, for up to 30 minutes', async () => {
    await underWay(LOCK)
    await upTo(21, still(LOCK, 21, 21))
    expect((await status(21)).state).toBe('sailing')
    expect(await upTo(26, still(LOCK, 22, 26))).toEqual([])
    expect(await status(26)).toMatchObject({ state: 'waiting', activity: 'waiting', online: true, moving: true })
    expect(await widgetStatus(pool, boatId, { now: new Date(start + 26 * MIN) })).toMatchObject({ state: 'waiting', title: 'Waiting', passage: {} })
    expect(await tracks()).toEqual([{ ended: false }])
    const once = fetches
    expect(await upTo(45, still(LOCK, 27, 45))).toEqual([])
    expect(fetches).toBe(once) // looked up once for each stop
    // on again: the same track, nothing announced
    expect(await upTo(55, Array.from({ length: 10 }, (_, i) => at(LOCK, 46 + i, -(i + 1) * 154.4, 5)))).toEqual([])
    expect((await status(55)).state).toBe('sailing')
    expect(await tracks()).toEqual([{ ended: false }])
  })

  it('longer than that it is moored', async () => {
    await underWay(LOCK)
    expect(await upTo(49, still(LOCK, 21, 49))).toEqual([])
    expect((await status(49)).state).toBe('waiting')
    expect(await upTo(51, still(LOCK, 50, 51))).toEqual(['arrived'])
    expect((await status(51)).state).toBe('moored')
    expect(await tracks()).toEqual([{ ended: true }])
  })

  it('with records of 5 minutes too', async () => {
    await underWay(LOCK)
    expect(await upTo(25, [at(LOCK, 25, 0, 0, 300)])).toEqual([])
    expect((await status(25)).state).toBe('waiting')
    expect(await tracks()).toEqual([{ ended: false }])
  })

  it('silent there: moored once it is offline', async () => {
    await underWay(LOCK)
    await upTo(26, still(LOCK, 21, 26))
    expect(await upTo(37, [])).toEqual(['offline', 'arrived'])
    expect(await status(37)).toMatchObject({ state: 'offline', activity: 'moored', moving: false })
    expect(await tracks()).toEqual([{ ended: true }])
  })

  it('not in the home harbour, nor at the end of its route', async () => {
    await pool.query('UPDATE boats SET home_position = ST_MakePoint($2, $3)::geography WHERE id = $1', [boatId, LOCK.lon, LOCK.lat])
    await underWay(LOCK)
    expect(await upTo(26, still(LOCK, 21, 26))).toEqual(['arrived'])

    await resetData(pool)
    boatId = (await upsertBoat(pool, BOAT)).id
    keyId = (await createKey(pool, BOAT)).key.id
    const [first, ...rest] = sail(LOCK)
    await upTo(0, [first!])
    const [saved] = await saveRoutes(pool, boatId, [{ creator: null, externalKey: null, coordinates: [[LOCK.lon, LOCK.lat + 3088 * M], [LOCK.lon, LOCK.lat]] }])
    await setDestination(pool, boatId, saved!.route.id, false)
    await upTo(20, rest)
    expect(await upTo(26, still(LOCK, 21, 26))).toEqual(['arrived'])
  })

  it('without tiles no boat waits, and it is not tried again', async () => {
    await underWay(LOCK)
    expect(await upTo(26, still(LOCK, 21, 26), seamap(true))).toEqual(['arrived'])
    expect(await upTo(27, still(LOCK, 27, 27))).toEqual([])
    expect((await status(27)).state).toBe('moored')
  })

  it('keeps its way ahead and its ETA', async () => {
    const [first, ...rest] = sail(LOCK)
    await upTo(0, [first!])
    const [saved] = await saveRoutes(pool, boatId, [{ creator: null, externalKey: null, coordinates: [[LOCK.lon, LOCK.lat + 3088 * M], [LOCK.lon, LOCK.lat - 20_000 * M]] }])
    await setDestination(pool, boatId, saved!.route.id, false)
    await upTo(20, rest)
    await upTo(28, still(LOCK, 21, 28))
    const now = new Date(start + 28 * MIN + 2000)
    const s = await status(28)
    expect(s.state).toBe('waiting')
    const d = await getDestination(pool, boatId, s, (await getLatest(pool, boatId))!.position, await getCurrentTrack(pool, boatId, now))
    expect(d!.distance! / 1000).toBeCloseTo(20, 0)
    expect(d!.eta).not.toBeNull()
  })

  it('a phone is moored at once, as before', async () => {
    await underWay(LOCK)
    await pool.query(`UPDATE boats SET source = 'phone' WHERE id = $1`, [boatId])
    await upTo(21, still(LOCK, 21, 21))
    expect((await status(21)).state).toBe('moored')
  })
})

describe('what counts as near', () => {
  it('locks and bridges that have to open, in the tiles and the register; fixed or high enough ones not', async () => {
    const tiles = seamap()
    expect(await nearLockOrBridge(pool, tiles, LOCK, 15)).toBe(true)
    expect(await nearLockOrBridge(pool, tiles, OPEN, 15)).toBe(false)
    const bridge = (opens: boolean) =>
      pool.query(
        `INSERT INTO waterway_objects (source, ref, kind, name, position, details) VALUES ('test', 'b', 'bridge', 'Brug', ST_MakePoint($1, $2)::geography, $3)
         ON CONFLICT (source, ref) DO UPDATE SET details = $3`,
        [OPEN.lon, OPEN.lat + 200 * M, JSON.stringify({ opens, openings: [{ ref: '1', at: [OPEN.lon, OPEN.lat + 200 * M], clearance: 5, clearanceOpen: null, width: 12, opens }] })],
      )
    await bridge(true)
    expect(await nearLockOrBridge(pool, tiles, OPEN, 15)).toBe(true)
    expect(await nearLockOrBridge(pool, tiles, OPEN, null)).toBe(true)
    expect(await nearLockOrBridge(pool, tiles, OPEN, 4)).toBe(false)
    await bridge(false)
    expect(await nearLockOrBridge(pool, tiles, OPEN, 15)).toBe(false)
    await pool.query(`DELETE FROM waterway_objects WHERE source = 'test'`)
  })
})
