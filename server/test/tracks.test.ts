import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { OpenWeatherMapGeocoder } from '../src/openweathermap.ts'
import type { Geocoder, Place } from '../src/tracks/geocode.ts'
import { DEFAULT_TRACK_PARAMS, OFFLINE_AFTER, offlineAfter } from '../src/tracks/params.ts'
import { getBoatStatus } from '../src/tracks/status.ts'
import { BackgroundWorker as TrackWorker } from '../src/worker.ts'
import { resetData, testPool } from './helpers/db.ts'
import { postIngest, startServer } from './helpers/server.ts'
import { KIEL, rec, voyage, type VoyageRecord } from './helpers/voyage.ts'

const BOAT = 'urn:mrn:signalk:uuid:c0d79334-4e25-4245-8892-54e8ccc8021d'
const NM = 1852
const HOUR = 3600_000

let pool: Pool
let boatId: string
let keyId: string
let token: string

const log = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() })

/** Uploads like the plugin: batches of `size` records, oldest first. */
async function upload(records: VoyageRecord[], size = 100) {
  for (let i = 0; i < records.length; i += size) {
    await storeBatch(pool, {
      boatId,
      apiKeyId: keyId,
      sentAt: new Date().toISOString(),
      records: records.slice(i, i + size),
    })
  }
}

interface TrackRow {
  id: string
  start_ts: Date
  end_ts: Date
  point_count: number
  distance_m: number
  max_sog: number
  ended: boolean
  locked: boolean
  slat: number
  slon: number
  elat: number
  elon: number
  start_place: Place | null
  end_place: Place | null
}

async function tracks(): Promise<TrackRow[]> {
  const { rows } = await pool.query<TrackRow>(
    `SELECT id::text, start_ts, end_ts, point_count, distance_m, max_sog, ended, locked, start_place, end_place,
            ST_Y(start_position::geometry) AS slat, ST_X(start_position::geometry) AS slon,
            ST_Y(end_position::geometry) AS elat, ST_X(end_position::geometry) AS elon
       FROM tracks ORDER BY start_ts`,
  )
  return rows
}

/** Fake geocoder: names places by rounded latitude; `null` beyond 55°N ("at sea"). */
function fakeGeocoder() {
  const calls: Array<[number, number]> = []
  let fail = false
  const geocoder: Geocoder = {
    async reverse(lat, lon) {
      calls.push([lat, lon])
      if (fail) throw new Error('boom')
      if (lat > 55) return { place: null, raw: null }
      return { place: { name: `Place ${lat.toFixed(2)}`, country: 'DE' }, raw: {} }
    },
  }
  return { geocoder, calls, setFail: (v: boolean) => (fail = v) }
}

beforeAll(async () => {
  pool = await testPool()
})
afterAll(() => pool.end())
beforeEach(async () => {
  await resetData(pool)
  boatId = (await upsertBoat(pool, BOAT)).id
  const k = await createKey(pool, BOAT)
  keyId = k.key.id
  token = k.token
})

// A day out of Kiel: 2 h north at 5 kn, lunch at anchor (2 h), 2 h back south.
const dayTrip = () =>
  voyage('2026-06-01T06:00:00.000Z', [
    { stay: 120 },
    { sail: 120, knots: 5, bearing: 0 },
    { stay: 120, jitter: 30 },
    { sail: 120, knots: 5, bearing: 180 },
    { stay: 120 },
  ])

describe('track worker', () => {
  it('builds two tracks from a day trip with a long stop, with distance and positions', async () => {
    const worker = new TrackWorker({ pool, log: log() })
    await upload(dayTrip().records)
    const run = await worker.runOnce(new Date('2026-06-01T20:00:00Z'))
    expect(run.rebuilt).toHaveLength(1)

    const [out, back] = await tracks()
    expect(out!.start_ts.toISOString()).toBe('2026-06-01T08:00:00.000Z')
    expect(out!.end_ts.toISOString()).toBe('2026-06-01T10:05:00.000Z')
    expect(out!.point_count).toBe(26)
    expect(out!.distance_m / (10 * NM)).toBeCloseTo(1, 2) // PostGIS (spheroid) vs. generator (sphere)
    expect(out!.max_sog).toBeCloseTo(5 * (NM / 3600), 3) // the highest SOG max, rounded like the plugin
    expect(out!.slat).toBeCloseTo(KIEL.lat, 6)
    expect(out!.ended).toBe(true)
    expect(back!.elat).toBeCloseTo(KIEL.lat, 3)
    expect(back!.start_ts.getTime()).toBeGreaterThan(out!.end_ts.getTime())

    const pending = await pool.query('SELECT count(*)::int AS n FROM ingest_batches WHERE tracks_processed_at IS NULL')
    expect(pending.rows[0].n).toBe(0)
  })

  it('is idempotent: rerunning changes nothing', async () => {
    const worker = new TrackWorker({ pool, log: log() })
    await upload(dayTrip().records)
    await worker.runOnce()
    const before = await tracks()
    await pool.query('UPDATE ingest_batches SET tracks_processed_at = NULL')
    const run = await worker.runOnce()
    expect(run.rebuilt[0]).toMatchObject({ created: 0, deleted: 0, updated: 2 })
    expect((await tracks()).map((t) => [t.id, t.start_ts, t.end_ts])).toEqual(before.map((t) => [t.id, t.start_ts, t.end_ts]))
  })

  it('extends a live track in place as snapshots arrive one by one', async () => {
    const worker = new TrackWorker({ pool, log: log() })
    const { records } = voyage('2026-06-01T08:00:00.000Z', [{ stay: 30 }, { sail: 120, knots: 6, bearing: 45 }, { stay: 30 }])
    const half = 20
    await upload(records.slice(0, half), 1)
    await worker.runOnce(new Date(Date.parse(records[half - 1]!.ts) + 60_000))
    const [live] = await tracks()
    expect(live!.ended).toBe(false)

    await upload(records.slice(half), 1)
    await worker.runOnce(new Date(Date.parse(records[records.length - 1]!.ts) + 60_000))
    const [done, ...rest] = await tracks()
    expect(rest).toEqual([])
    expect(done!.id).toBe(live!.id)
    expect(done!.ended).toBe(true)
    expect(done!.distance_m / (12 * NM)).toBeCloseTo(1, 2)
  })

  it('merges two tracks when late data fills the gap between them (catch-up out of order)', async () => {
    const worker = new TrackWorker({ pool, log: log() })
    const { records } = voyage('2026-06-01T08:00:00.000Z', [{ stay: 30 }, { sail: 240, knots: 5, bearing: 90 }, { stay: 30 }])
    const holeStart = 20
    const holeEnd = 40 // 100 minutes of snapshots arrive late
    await upload([...records.slice(0, holeStart), ...records.slice(holeEnd)])
    await worker.runOnce()
    const split = await tracks()
    expect(split).toHaveLength(2)

    await upload(records.slice(holeStart, holeEnd))
    await worker.runOnce()
    const merged = await tracks()
    expect(merged).toHaveLength(1)
    expect(split.map((t) => t.id)).toContain(merged[0]!.id)
    expect(merged[0]!.distance_m / (20 * NM)).toBeCloseTo(1, 2)
  })

  it('recomputes a multi-day passage whole, even when late data arrives in its middle', async () => {
    const worker = new TrackWorker({ pool, log: log() })
    const { records } = voyage('2026-06-01T00:00:00.000Z', [{ stay: 30 }, { sail: 3 * 24 * 60, knots: 6, bearing: 270 }, { stay: 30 }], {
      from: { lat: 50, lon: -5 },
    })
    const mid = Math.floor(records.length / 2)
    await upload([...records.slice(0, mid), ...records.slice(mid + 12)])
    await worker.runOnce()
    expect(await tracks()).toHaveLength(2)

    await upload(records.slice(mid, mid + 12)) // one hour, ~1.5 days away from both ends
    const run = await worker.runOnce()
    const [passage, ...rest] = await tracks()
    expect(rest).toEqual([])
    expect(passage!.end_ts.getTime() - passage!.start_ts.getTime()).toBeGreaterThan(72 * HOUR)
    expect(run.rebuilt[0]!.window.to.getTime() - run.rebuilt[0]!.window.from.getTime()).toBeGreaterThan(72 * HOUR)
  })

  it('leaves locked tracks alone but refreshes their statistics', async () => {
    const worker = new TrackWorker({ pool, log: log() })
    const trip = voyage('2026-06-01T08:00:00.000Z', [{ stay: 30 }, { sail: 60, knots: 5, bearing: 0 }, { stay: 30 }])
    const missing = trip.records.splice(10, 1) // one snapshot inside the trip arrives late
    await upload(trip.records)
    await worker.runOnce()
    const [locked] = await tracks()
    await pool.query('UPDATE tracks SET locked = true WHERE id = $1', [locked!.id])

    // a second trip starting 10 minutes after the first ended, plus the late snapshot
    const second = voyage(new Date(trip.endTs + 10 * 60_000).toISOString(), [{ sail: 60, knots: 5, bearing: 90 }, { stay: 30 }], {
      from: trip.end,
    })
    await upload([...missing, ...second.records])
    await worker.runOnce()
    const [first, next] = await tracks()
    expect(first!.id).toBe(locked!.id)
    expect(first!.start_ts).toEqual(locked!.start_ts)
    expect(first!.end_ts).toEqual(locked!.end_ts)
    expect(first!.point_count).toBe(locked!.point_count + 1)
    expect(next!.locked).toBe(false)
    expect(next!.start_ts.getTime()).toBeGreaterThan(first!.end_ts.getTime())
  })

  it('handles a boat without positions', async () => {
    const worker = new TrackWorker({ pool, log: log() })
    await upload([rec('2026-06-01T08:00:00.000Z', { 'navigation.speedOverGround': 2 })])
    await worker.runOnce()
    expect(await tracks()).toEqual([])
  })
})

describe('reverse geocoding', () => {
  it('looks up the start at once and the end when the track has ended; uses the cache', async () => {
    const fake = fakeGeocoder()
    const worker = new TrackWorker({ pool, log: log(), geocoder: fake.geocoder })
    const { records } = voyage('2026-06-01T08:00:00.000Z', [{ stay: 30 }, { sail: 60, knots: 5, bearing: 0 }])
    await upload(records)
    await worker.runOnce(new Date(Date.parse(records[records.length - 1]!.ts) + 60_000))
    let [t] = await tracks()
    expect(t!.ended).toBe(false)
    expect(t!.start_place).toEqual({ name: 'Place 54.32', country: 'DE' })
    expect(t!.end_place).toBeNull()
    expect(fake.calls).toHaveLength(1)

    // an hour later without new data: the track counts as finished, the end is looked up
    await worker.runOnce(new Date(Date.parse(records[records.length - 1]!.ts) + HOUR))
    ;[t] = await tracks()
    expect(t!.end_place).toEqual({ name: 'Place 54.41', country: 'DE' })
    expect(fake.calls).toHaveLength(2)

    // rerunning does not call the API again
    await worker.runOnce(new Date(Date.parse(records[records.length - 1]!.ts) + HOUR))
    expect(fake.calls).toHaveLength(2)

    // a second trip back to the same harbour: both ends come from the cache
    const back = voyage(new Date(Date.parse(records[records.length - 1]!.ts) + 2 * HOUR).toISOString(), [{ stay: 30 }, { sail: 60, knots: 5, bearing: 180 }, { stay: 30 }], {
      from: { lat: t!.elat, lon: t!.elon },
    })
    await upload(back.records)
    await worker.runOnce(new Date(back.endTs + HOUR))
    expect((await tracks())[1]!.end_place).toEqual({ name: 'Place 54.32', country: 'DE' })
    expect(fake.calls).toHaveLength(2)
  })

  it('stores "nothing found" (at sea) without asking again', async () => {
    const fake = fakeGeocoder()
    const worker = new TrackWorker({ pool, log: log(), geocoder: fake.geocoder })
    await upload(voyage('2026-06-01T08:00:00.000Z', [{ stay: 30 }, { sail: 60, knots: 5, bearing: 0 }, { stay: 30 }], { from: { lat: 56, lon: 5 } }).records)
    await worker.runOnce(new Date('2026-06-02T00:00:00Z'))
    await worker.runOnce(new Date('2026-06-02T00:00:00Z'))
    const [t] = await tracks()
    expect(t!.start_place).toBeNull()
    expect(fake.calls).toHaveLength(2) // start + end, once each
  })

  it('backs off for 5 minutes after a failure, then retries', async () => {
    const fake = fakeGeocoder()
    const l = log()
    const worker = new TrackWorker({ pool, log: l, geocoder: fake.geocoder })
    await upload(dayTrip().records)
    fake.setFail(true)
    await worker.runOnce(new Date('2026-06-02T00:00:00Z'))
    expect(l.warn).toHaveBeenCalledOnce()
    expect((await tracks())[0]!.start_place).toBeNull()
    fake.setFail(false)
    const calls = fake.calls.length
    await worker.runOnce(new Date('2026-06-02T00:04:00Z')) // still backing off: no call
    expect(fake.calls).toHaveLength(calls)
    await worker.runOnce(new Date('2026-06-02T00:06:00Z'))
    expect((await tracks()).every((t) => t.start_place && t.end_place)).toBe(true)
  })

  it('OpenWeatherMapGeocoder maps the API response and never leaks the key in errors', async () => {
    const urls: string[] = []
    const ok = new OpenWeatherMapGeocoder('SECRET', (async (url: URL) => {
      urls.push(String(url))
      return new Response(JSON.stringify([{ name: 'Kiel', state: 'Schleswig-Holstein', country: 'DE', local_names: {} }]))
    }) as typeof fetch)
    expect((await ok.reverse(54.32, 10.14)).place).toEqual({ name: 'Kiel', state: 'Schleswig-Holstein', country: 'DE' })
    expect(urls[0]).toBe('https://api.openweathermap.org/geo/1.0/reverse?lat=54.32&lon=10.14&limit=1&appid=SECRET')

    const empty = new OpenWeatherMapGeocoder('SECRET', (async () => new Response('[]')) as unknown as typeof fetch)
    expect((await empty.reverse(56, 5)).place).toBeNull()

    const unauthorized = new OpenWeatherMapGeocoder('SECRET', (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch)
    await expect(unauthorized.reverse(1, 2)).rejects.toThrow('HTTP 401')

    const down = new OpenWeatherMapGeocoder('SECRET', (async (url: URL) => {
      throw new TypeError(`fetch failed for ${url}`, { cause: { code: 'ECONNREFUSED' } })
    }) as unknown as typeof fetch)
    const err = await down.reverse(1, 2).catch((e: Error) => e)
    expect((err as Error).message).toBe('OpenWeatherMap geocoding request failed (ECONNREFUSED)')
    expect((err as Error).message).not.toContain('SECRET')
  })
})

describe('boat status', () => {
  it('is offline without uploads, sailing while moving, moored when still', async () => {
    const now = (iso: string) => new Date(iso)
    expect(await getBoatStatus(pool, boatId, DEFAULT_TRACK_PARAMS)).toMatchObject({ state: 'offline', online: false, activity: null })

    const { records } = voyage('2026-06-01T08:00:00.000Z', [{ stay: 30 }, { sail: 60, knots: 5, bearing: 0 }])
    await upload(records)
    const received = (await pool.query('SELECT max(received_at) AS t FROM ingest_batches')).rows[0].t as Date
    const soon = new Date(received.getTime() + 60_000)
    expect(await getBoatStatus(pool, boatId, DEFAULT_TRACK_PARAMS, soon)).toMatchObject({
      state: 'sailing',
      online: true,
      activity: 'sailing',
      lastRecordAt: now(records[records.length - 1]!.ts),
    })
    // went silent under way: offline, still under way (not sailing: old data)
    expect(await getBoatStatus(pool, boatId, DEFAULT_TRACK_PARAMS, new Date(received.getTime() + HOUR))).toMatchObject({
      state: 'offline',
      online: false,
      activity: 'underway',
    })

    await upload(voyage(new Date(Date.parse(records[records.length - 1]!.ts) + 300_000).toISOString(), [{ stay: 10 }], {
      from: (() => {
        const p = records[records.length - 1]!.values['navigation.position'] as { latitude: number; longitude: number }
        return { lat: p.latitude, lon: p.longitude }
      })(),
    }).records)
    expect(await getBoatStatus(pool, boatId, DEFAULT_TRACK_PARAMS, new Date(Date.now() + 60_000))).toMatchObject({
      state: 'moored',
      online: true,
      activity: 'moored',
    })
    // offline while still: moored, offline
    expect(await getBoatStatus(pool, boatId, DEFAULT_TRACK_PARAMS, new Date(Date.now() + 2 * HOUR))).toMatchObject({
      state: 'offline',
      online: false,
      activity: 'moored',
    })
  })
})

describe('offline by the boat\'s rhythm', () => {
  it('offlineAfter: one interval plus max(interval, 5 min), at least 10 min; without one the fixed 30 min', () => {
    expect(offlineAfter(300)).toBe(10 * 60_000)
    expect(offlineAfter(60)).toBe(10 * 60_000)
    expect(offlineAfter(600)).toBe(20 * 60_000)
    expect(offlineAfter(3600)).toBe(2 * HOUR)
    expect(offlineAfter(null)).toBe(OFFLINE_AFTER)
    expect(offlineAfter(0)).toBe(OFFLINE_AFTER)
  })

  const stateAfter = async (minutes: number) => {
    const received = (await pool.query('SELECT max(received_at) AS t FROM ingest_batches')).rows[0].t as Date
    return (await getBoatStatus(pool, boatId, DEFAULT_TRACK_PARAMS, new Date(received.getTime() + minutes * 60_000))).state
  }
  const still = (start: number, count: number, seconds: number) =>
    Array.from({ length: count }, (_, i) =>
      rec(new Date(start + i * seconds * 1000).toISOString(), { 'navigation.position': { latitude: KIEL.lat, longitude: KIEL.lon }, 'navigation.speedOverGround': 0 }, seconds),
    )

  it('a Signal K boat at 5 min is offline after 10 min, not 30', async () => {
    await upload(still(Date.parse('2026-06-01T08:00:00Z'), 4, 300))
    expect(await stateAfter(9)).toBe('moored')
    expect(await stateAfter(11)).toBe('offline')
  })

  it('a Signal K boat at 60 min stays online for two hours; the short first record does not count', async () => {
    const start = Date.parse('2026-06-01T08:00:00Z')
    await upload([rec(new Date(start).toISOString(), { 'navigation.position': { latitude: KIEL.lat, longitude: KIEL.lon } }, 15), ...still(start + 3600_000, 2, 3600)])
    expect(await stateAfter(100)).toBe('moored')
    expect(await stateAfter(121)).toBe('offline')
  })

  it('a phone keeps the fixed 30 min', async () => {
    await pool.query(`UPDATE boats SET source = 'phone' WHERE id = $1`, [boatId])
    await upload(still(Date.parse('2026-06-01T08:00:00Z'), 4, 60))
    expect(await stateAfter(29)).toBe('moored')
    expect(await stateAfter(31)).toBe('offline')
  })
})

describe('ingest → track worker', () => {
  it('an upload over HTTP kicks the worker', async () => {
    const worker = new TrackWorker({ pool, log: log() })
    const { app, url } = await startServer(pool, {}, false, () => worker.kick())
    try {
      const body = { schemaVersion: 2, boatId: BOAT, sentAt: new Date().toISOString(), records: dayTrip().records }
      expect((await postIngest(url, body, { token })).status).toBe(200)
      await worker.idle()
      expect(await tracks()).toHaveLength(2)
    } finally {
      await app.close()
      await worker.stop()
    }
  })
})
