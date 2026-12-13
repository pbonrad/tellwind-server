import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import type { Geocoder } from '../src/tracks/geocode.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { call, login, ownBoats } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { fakeWeather } from './helpers/weather.ts'
import { startServer } from './helpers/server.ts'
import { rec, voyage, type VoyageRecord } from './helpers/voyage.ts'

const MIN = 60_000
const DEG = Math.PI / 180

let pool: Pool
let url: string
let close: () => Promise<void>
let cookie: string
let boatId: string // the day-trip boat
let otherBoatId: string // a night trip across the month boundary
let anglesBoatId: string // headings around north, for circular means
let dayTrip: VoyageRecord[]

const quiet = { info() {}, warn() {}, error() {}, debug() {} }
const geocoder: Geocoder = {
  async reverse(lat) {
    return { place: { name: `Place ${lat.toFixed(2)}`, country: 'DE' }, raw: {} }
  },
}
const weather = fakeWeather((lat) => ({
  temperature: 280 + lat / 10,
  pressure: 101000,
  humidity: 0.8,
  windSpeed: 6,
  windDirection: (270 * Math.PI) / 180,
}))

async function addBoat(signalkId: string) {
  const boat = await upsertBoat(pool, signalkId, signalkId.slice(-4))
  await ownBoats(pool)
  const { key } = await createKey(pool, signalkId)
  const upload = (records: VoyageRecord[]) =>
    storeBatch(pool, { boatId: boat.id, apiKeyId: key.id, sentAt: new Date().toISOString(), records })
  return { id: boat.id, upload }
}

beforeAll(async () => {
  pool = await testPool()
  await resetData(pool)
  const server = await startServer(pool)
  url = server.url
  close = () => server.app.close()
  cookie = await login(url, pool)

  const worker = new BackgroundWorker({ pool, log: quiet, geocoder, weather })

  // Day trip out of Kiel, uploaded live: each snapshot right away, worker a minute later.
  const a = await addBoat('urn:mrn:signalk:uuid:aaaaaaaa-0000-0000-0000-000000000001')
  boatId = a.id
  dayTrip = voyage('2026-06-01T06:00:00.000Z', [
    { stay: 120 },
    { sail: 120, knots: 5, bearing: 0 },
    { stay: 120, jitter: 30 },
    { sail: 120, knots: 5, bearing: 180 },
    { stay: 120 },
  ]).records
  for (const r of dayTrip) {
    await a.upload([r])
    await worker.runOnce(new Date(Date.parse(r.ts) + MIN))
  }

  // Night trip starting 31 May 22:15 UTC = 1 June 00:15 in Berlin.
  const b = await addBoat('urn:mrn:imo:mmsi:211000002')
  otherBoatId = b.id
  await b.upload(voyage('2026-05-31T22:00:00.000Z', [{ stay: 15 }, { sail: 60, knots: 6, bearing: 90 }, { stay: 15 }]).records)

  // Headings alternating 350° / 10°, apparent wind ±170°, one per minute.
  const c = await addBoat('urn:mrn:imo:mmsi:211000003')
  anglesBoatId = c.id
  await c.upload(
    Array.from({ length: 20 }, (_, i) =>
      rec(
        new Date(Date.UTC(2026, 5, 2, 12, i)).toISOString(),
        {
          'navigation.headingTrue': (i % 2 ? 10 : 350) * DEG,
          'environment.wind.angleApparent': (i % 2 ? 170 : -170) * DEG,
          'navigation.speedOverGround': i % 2 ? 2 : 4,
        },
        60,
      ),
    ),
  )
  await worker.runOnce(new Date('2026-06-03T00:00:00Z'))
})

afterAll(async () => {
  await close()
  await pool.end()
})

const get = (template: string, params: Record<string, string> = {}, query?: Record<string, string>) =>
  call(url, template, { cookie, params: { boatId, ...params }, ...(query ? { query } : {}) })

describe('boats', () => {
  it('lists and gets boats', async () => {
    const list = await get('/api/v1/boats')
    const boats = (list.body as { boats: Array<{ id: string; status: { state: string; lastSeenAt: string | null } }> }).boats
    expect(boats).toHaveLength(3)
    // each with its status, as on the dashboard: this boat uploaded just now
    const mine = boats.find((b) => b.id === boatId)!
    expect(mine.status.state).not.toBe('offline')
    expect(mine.status.lastSeenAt).not.toBeNull()
    expect(boats.every((b) => ['sailing', 'moored', 'offline'].includes(b.status.state))).toBe(true)
    const one = await get('/api/v1/boats/{boatId}')
    expect(one.body).toEqual({ id: boatId, name: '0001', signalkId: 'urn:mrn:signalk:uuid:aaaaaaaa-0000-0000-0000-000000000001', source: 'signalk', role: 'owner', owner: 'skipper', engine: null,
      details: { model: null, homePort: null, yearBuilt: null, mmsi: null, callsign: null, length: null, beam: null, draft: null, airHeight: null },
      detailsFromSignalK: [],
      signalkDetails: null,
      home: null,
      planningSpeed: null,
      averageSpeed: expect.any(Number),
    })
  })

  it('404 for unknown or malformed boat ids', async () => {
    expect((await get('/api/v1/boats/{boatId}', { boatId: '999' })).status).toBe(404)
    expect((await get('/api/v1/boats/{boatId}', { boatId: 'abc' })).status).toBe(404)
    expect((await get('/api/v1/boats/{boatId}/dashboard', { boatId: '999' })).status).toBe(404)
  })
})

describe('dashboard', () => {
  it('has status, latest snapshot, latest weather and the last track', async () => {
    const res = await get('/api/v1/boats/{boatId}/dashboard')
    expect(res.status).toBe(200)
    const d = res.body as any
    const last = dayTrip[dayTrip.length - 1]!
    expect(d.boat.id).toBe(boatId)
    expect(d.status.state).toBe('moored') // uploaded just now, last snapshot not moving
    expect(d.status.lastRecordAt).toBe(last.ts)
    expect(d.latest.ts).toBe(last.ts)
    expect(d.latest.values).toEqual(last.values)
    expect(d.latest.position.ts).toBe(last.ts)
    expect(d.weather.recordTs).toBe(last.ts)
    expect(d.weather.pressure).toBe(101000)
    // the return leg, with places, full geometry and derived values
    expect(d.track.ended).toBe(true)
    expect(d.track.start.place).toEqual({ name: 'Place 54.49', country: 'DE' })
    expect(d.track.end.place).toEqual({ name: 'Place 54.32', country: 'DE' })
    expect(d.track.geometry.coordinates).toHaveLength(d.track.pointCount)
    expect(d.track.avgSpeed).toBeCloseTo(d.track.distance / d.track.durationSeconds, 9)
    expect(d.track.geometry.coordinates[0][0]).toBeCloseTo(d.track.start.position.longitude, 6) // [lon, lat]
    // the track's weather for the Weather tab, oldest first, only within the track
    expect(d.trackWeather.length).toBeGreaterThan(1)
    expect(d.trackWeather.every((w: any) => w.recordTs >= d.track.start.ts && w.recordTs <= d.track.end.ts)).toBe(true)
    expect(d.trackWeather[0].recordTs < d.trackWeather[1].recordTs).toBe(true)
    expect(d.motoring).toBeNull() // no engine detection
  })
})

describe('tracks', () => {
  it('lists tracks starting in a range, newest first, with simplified geometry', async () => {
    const res = await get('/api/v1/boats/{boatId}/tracks', {}, { from: '2026-06-01T00:00:00Z', to: '2026-06-02T00:00:00Z' })
    const tracks = (res.body as { tracks: any[] }).tracks
    expect(tracks).toHaveLength(2)
    expect(tracks[0].start.ts > tracks[1].start.ts).toBe(true)
    // a straight leg simplifies to (almost) its end points
    expect(tracks[1].geometry.coordinates.length).toBeLessThan(tracks[1].pointCount)
    expect(tracks[1].start.ts).toBe('2026-06-01T08:00:00.000Z')
  })

  it('range is half-open on the start time', async () => {
    const from = '2026-06-01T08:00:00.000Z'
    const incl = await get('/api/v1/boats/{boatId}/tracks', {}, { from, to: '2026-06-01T09:00:00Z' })
    expect((incl.body as { tracks: unknown[] }).tracks).toHaveLength(1)
    const excl = await get('/api/v1/boats/{boatId}/tracks', {}, { from: '2026-06-01T07:00:00Z', to: from })
    expect((excl.body as { tracks: unknown[] }).tracks).toHaveLength(0)
  })

  it.each<[Record<string, string>, string]>([
    [{}, 'missing range'],
    [{ from: '2026-06-02T00:00:00Z', to: '2026-06-01T00:00:00Z' }, 'from after to'],
    [{ from: 'yesterday', to: '2026-06-01T00:00:00Z' }, 'not a date'],
    [{ from: '2026-06-01', to: '2026-06-02' }, 'date without time'],
  ])('400 for %j (%s)', async (query) => {
    expect((await get('/api/v1/boats/{boatId}/tracks', {}, query)).status).toBe(400)
  })

  it('groups months in the browser time zone', async () => {
    const months = async (tz: string) =>
      (await get('/api/v1/boats/{boatId}/tracks/months', { boatId: otherBoatId }, { tz })).body as { months: any[] }
    expect((await months('UTC')).months).toEqual([{ year: 2026, month: 5, count: 1, distance: expect.any(Number) }])
    expect((await months('Europe/Berlin')).months).toEqual([{ year: 2026, month: 6, count: 1, distance: expect.any(Number) }])
    const day = await get('/api/v1/boats/{boatId}/tracks/months', {}, { tz: 'Europe/Berlin' })
    expect((day.body as any).months).toEqual([{ year: 2026, month: 6, count: 2, distance: expect.any(Number) }])
  })

  it('400 for an unknown time zone', async () => {
    expect((await get('/api/v1/boats/{boatId}/tracks/months', {}, { tz: 'Mars/Olympus' })).status).toBe(400)
    expect((await get('/api/v1/boats/{boatId}/tracks/months')).status).toBe(400)
  })

  it('track detail has the full route and the weather observed during the track', async () => {
    const list = await get('/api/v1/boats/{boatId}/tracks', {}, { from: '2026-06-01T00:00:00Z', to: '2026-06-02T00:00:00Z' })
    const out = (list.body as { tracks: any[] }).tracks[1]
    const res = await get('/api/v1/boats/{boatId}/tracks/{trackId}', { trackId: out.id })
    const t = res.body as any
    expect(t.geometry.coordinates).toHaveLength(t.pointCount)
    // 08:00 … 10:05 → observations every 15 minutes from 08:00 to 10:00
    expect(t.weather.map((w: any) => w.recordTs.slice(11, 16))).toEqual([
      '08:00', '08:15', '08:30', '08:45', '09:00', '09:15', '09:30', '09:45', '10:00',
    ])
    expect(t.weather[4].position.latitude).toBeGreaterThan(t.weather[0].position.latitude) // sailing north
  })

  it('track detail names the track before and after it (by start); none before the first, none after the last', async () => {
    const list = await get('/api/v1/boats/{boatId}/tracks', {}, { from: '2026-06-01T00:00:00Z', to: '2026-06-02T00:00:00Z' })
    const [back, out] = (list.body as { tracks: any[] }).tracks
    const first = (await get('/api/v1/boats/{boatId}/tracks/{trackId}', { trackId: out.id })).body as any
    expect(first.previous).toBeNull()
    expect(first.next).toEqual({ id: back.id, start: back.start.ts, startPlace: back.start.place, endPlace: back.end.place })
    const second = (await get('/api/v1/boats/{boatId}/tracks/{trackId}', { trackId: back.id })).body as any
    expect(second.previous.id).toBe(out.id)
    expect(second.next).toBeNull() // another boat's tracks don't count
  })

  it('track records: every snapshot of the track, oldest first, as `latest` shows them; glitches keep the last good fix', async () => {
    const list = await get('/api/v1/boats/{boatId}/tracks', {}, { from: '2026-06-01T00:00:00Z', to: '2026-06-02T00:00:00Z' })
    const out = (list.body as { tracks: any[] }).tracks[1]
    const res = await get('/api/v1/boats/{boatId}/tracks/{trackId}/records', { trackId: out.id })
    expect(res.status).toBe(200)
    const records = (res.body as { records: any[] }).records
    expect(records[0].ts).toBe(out.start.ts)
    expect(records.at(-1).ts).toBe(out.end.ts)
    expect(records.map((r) => r.ts)).toEqual([...records.map((r) => r.ts)].sort())
    expect(records.filter((r) => r.values['navigation.position']).length).toBe(out.pointCount)

    // a GPS glitch in the middle: its position is not shown, the fix before it stays
    const mid = records[Math.floor(records.length / 2)]
    await pool.query('UPDATE records SET position_outlier = true WHERE ts = $1', [mid.ts])
    try {
      const again = ((await get('/api/v1/boats/{boatId}/tracks/{trackId}/records', { trackId: out.id })).body as any).records
      const i = again.findIndex((r: any) => r.ts === mid.ts)
      expect(again[i].values['navigation.position']).toBeNull()
      expect(again[i].position).toEqual(again[i - 1].position)
    } finally {
      await pool.query('UPDATE records SET position_outlier = false WHERE ts = $1', [mid.ts])
    }
    expect((await get('/api/v1/boats/{boatId}/tracks/{trackId}/records', { trackId: '999999' })).status).toBe(404)
  })

  it('404 for unknown tracks and tracks of another boat', async () => {
    expect((await get('/api/v1/boats/{boatId}/tracks/{trackId}', { trackId: '999999' })).status).toBe(404)
    expect((await get('/api/v1/boats/{boatId}/tracks/{trackId}', { trackId: 'x' })).status).toBe(404)
    const other = await get('/api/v1/boats/{boatId}/tracks', { boatId: otherBoatId }, { from: '2026-05-01T00:00:00Z', to: '2026-07-01T00:00:00Z' })
    const otherId = (other.body as { tracks: any[] }).tracks[0].id
    expect((await get('/api/v1/boats/{boatId}/tracks/{trackId}', { trackId: otherId })).status).toBe(404)
  })
})

describe('records', () => {
  const series = (query: Record<string, string>, id = boatId) => get('/api/v1/boats/{boatId}/records', { boatId: id }, query)

  it('returns snapshots as recorded when few', async () => {
    const res = await series({ from: '2026-06-01T07:55:00Z', to: '2026-06-01T08:20:00Z', paths: 'navigation.speedOverGround,environment.depth.belowSurface' })
    const s = res.body as any
    expect(s.bucketSeconds).toBe(0)
    expect(s.ts.map((t: string) => t.slice(11, 16))).toEqual(['07:55', '08:00', '08:05', '08:10', '08:15'])
    expect(s.values['navigation.speedOverGround'][0]).toBe(0)
    expect(s.values['navigation.speedOverGround'][2]).toBeCloseTo((5 * 1852) / 3600, 3) // avg, rounded like the plugin
    expect(s.min['navigation.speedOverGround']![2]).toBeCloseTo((5 * 1852) / 3600, 3)
    expect(s.max['navigation.speedOverGround']![2]).toBeCloseTo((5 * 1852) / 3600, 3)
    expect(s.values['environment.depth.belowSurface']).toEqual([null, null, null, null, null])
    // each record's own fix, for the map under a chart's crosshair (0.17)
    expect(s.positions).toHaveLength(5)
    for (const p of s.positions) expect(p).toEqual([expect.any(Number), expect.any(Number)])
  })

  it('averages into buckets above maxPoints', async () => {
    const res = await series({ from: '2026-06-01T06:00:00Z', to: '2026-06-01T16:00:00Z', paths: 'navigation.speedOverGround', maxPoints: '10' })
    const s = res.body as any
    expect(s.bucketSeconds).toBe(3600)
    expect(s.ts).toHaveLength(10)
    expect(s.ts[0]).toBe('2026-06-01T06:00:00.000Z')
    expect(s.values['navigation.speedOverGround'][0]).toBe(0) // moored
    expect(s.values['navigation.speedOverGround'][3]).toBeCloseTo((5 * 1852) / 3600, 3) // 09:00–10:00 all under way
    expect(s.values['navigation.speedOverGround'][2]).toBeCloseTo((11 / 12) * ((5 * 1852) / 3600), 3) // 08:00 still moored
    // the bucket's range: from moored (0) to under way
    expect(s.min['navigation.speedOverGround']![2]).toBe(0)
    expect(s.max['navigation.speedOverGround']![2]).toBeCloseTo((5 * 1852) / 3600, 3)
    // a bucket's first fix: moored all of 06:00–07:00, under way and further on by 10:00
    expect(s.positions).toHaveLength(10)
    expect(s.positions[0]).toEqual(s.positions[1])
    expect(s.positions[4]).not.toEqual(s.positions[3])
  })

  it('averages angles circularly', async () => {
    const res = await series(
      { from: '2026-06-02T12:00:00Z', to: '2026-06-02T12:20:00Z', paths: 'navigation.headingTrue,environment.wind.angleApparent,navigation.speedOverGround', maxPoints: '10' },
      anglesBoatId,
    )
    const s = res.body as any
    expect(s.bucketSeconds).toBe(120)
    for (const h of s.values['navigation.headingTrue']) expect(Math.min(h, 2 * Math.PI - h)).toBeLessThan(1e-9) // north, not 180°
    for (const a of s.values['environment.wind.angleApparent']) expect(Math.abs(a)).toBeCloseTo(Math.PI, 9) // dead aft
    for (const v of s.values['navigation.speedOverGround']) expect(v).toBe(3)
    expect(s.min['environment.wind.angleApparent']).toBeUndefined() // angles have no min/max
  })

  it.each([
    ['', 'no paths'],
    ['navigation.position', 'positions'],
    ["navigation.speedOverGround');DROP TABLE records;--", 'injection attempt'],
    [Array.from({ length: 21 }, (_, i) => `a.b${i}`).join(','), 'too many'],
  ])('400 for paths=%j (%s)', async (paths) => {
    expect((await series({ from: '2026-06-01T06:00:00Z', to: '2026-06-01T07:00:00Z', paths })).status).toBe(400)
  })

  it('400 for maxPoints out of range', async () => {
    expect((await series({ from: '2026-06-01T06:00:00Z', to: '2026-06-01T07:00:00Z', paths: 'a.b', maxPoints: '3' })).status).toBe(400)
  })
})

describe('weather', () => {
  it('lists observations in a range', async () => {
    const res = await get('/api/v1/boats/{boatId}/weather', {}, { from: '2026-06-01T08:00:00Z', to: '2026-06-01T09:00:00Z' })
    const obs = (res.body as { observations: any[] }).observations
    expect(obs.map((o) => o.recordTs.slice(11, 16))).toEqual(['08:00', '08:15', '08:30', '08:45'])
    expect(obs[0]).toMatchObject({ humidity: 0.8, windSpeed: 6, windDirection: expect.closeTo(270 * DEG, 9) })
  })
})
