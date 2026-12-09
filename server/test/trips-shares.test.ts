import { Writable } from 'node:stream'
import type { FastifyInstance } from 'fastify'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import type { Geocoder } from '../src/tracks/geocode.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { call, EventStream, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'
import { voyage, type VoyageRecord } from './helpers/voyage.ts'

const BOAT = 'urn:mrn:signalk:uuid:dddddddd-0000-0000-0000-000000000001'
const MIN = 60_000
const HOUR = 3_600_000

let pool: Pool
let app: FastifyInstance
let url: string
let cookie: string
let boatId: string
let keyId: string
let worker: BackgroundWorker
let logs: string

const geocoder: Geocoder = { reverse: async (lat) => ({ place: { name: `Place ${lat.toFixed(2)}`, country: 'DE' }, raw: {} }) }
const quiet = { info() {}, warn() {}, error() {}, debug() {} }

async function upload(records: VoyageRecord[]) {
  await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), records })
}

/** Three day trips (1–3 June), full instrument set including batteries. */
function threeDays(): VoyageRecord[] {
  return [1, 2, 3].flatMap((day) =>
    voyage(`2026-06-0${day}T08:00:00.000Z`, [{ stay: 30 }, { sail: 90, knots: 5, bearing: 45 }, { stay: 30 }], {
      instruments: { seed: day },
    }).records,
  )
}

const req = (template: string, opts: Parameters<typeof call>[2] = {}) =>
  call(url, template, { cookie, ...opts, params: { boatId, ...opts.params } })

async function newTrip(body: Record<string, unknown>) {
  const res = await req('/api/v1/boats/{boatId}/trips', { method: 'POST', body })
  expect(res.status).toBe(201)
  return res.body as any
}

async function share(kind: 'trips' | 'tracks', id: string, body?: unknown) {
  const template = kind === 'trips' ? '/api/v1/boats/{boatId}/trips/{tripId}/shares' : '/api/v1/boats/{boatId}/tracks/{trackId}/shares'
  const params: Record<string, string> = kind === 'trips' ? { tripId: id } : { trackId: id }
  return req(template, { method: 'POST', params, ...(body !== undefined ? { body } : {}) })
}

const pub = (token: string) => call(url, '/api/v1/shared/{token}', { params: { token } })

beforeAll(async () => {
  pool = await testPool()
})
afterAll(() => pool.end())

beforeEach(async () => {
  await resetData(pool)
  boatId = (await upsertBoat(pool, BOAT, 'Blue Haven')).id
  keyId = (await createKey(pool, BOAT)).key.id
  logs = ''
  const sink = new Writable({
    write(chunk, _e, cb) {
      logs += chunk.toString()
      cb()
    },
  })
  const server = await startServer(pool, {}, sink, undefined, { live: { debounceMs: 20, pingMs: 100 } })
  app = server.app
  url = server.url
  cookie = await login(url, pool)
  worker = new BackgroundWorker({ pool, log: quiet, geocoder, onRun: () => app.live.notifyAll() })
})
afterEach(async () => {
  await app.close()
})

describe('trips', () => {
  beforeEach(async () => {
    await upload(threeDays())
    await worker.runOnce(new Date('2026-06-10T00:00:00Z'))
  })

  it('contains the tracks lying entirely within its window', async () => {
    // 1 June 00:00 – 2 June 09:00: the 1 June track fits, the 2 June track (08:30–10:05) crosses the end
    const trip = await newTrip({ title: 'Kieler Woche', description: 'Race week', start: '2026-06-01T00:00:00Z', end: '2026-06-02T09:00:00Z' })
    expect(trip).toMatchObject({ title: 'Kieler Woche', description: 'Race week', state: 'past', shares: [] })
    expect(trip.tracks).toHaveLength(1)
    expect(trip.summary.trackCount).toBe(1)
    expect(trip.summary.distance).toBeCloseTo(trip.tracks[0].distance, 6)
    expect(trip.startPlace).toEqual(trip.tracks[0].start.place)
    expect(trip.geometry.type).toBe('MultiLineString')
    expect(trip.geometry.coordinates).toHaveLength(1)

    // extending the end takes in the second track
    const res = await req('/api/v1/boats/{boatId}/trips/{tripId}', { method: 'PATCH', params: { tripId: trip.id }, body: { end: '2026-06-02T23:59:00Z' } })
    expect((res.body as any).tracks).toHaveLength(2)

    // countries where its tracks started or ended, in the order first reached; empty without places
    expect((res.body as any).countries).toEqual(['DE'])
    const [first, second] = (res.body as any).tracks
    await pool.query(`UPDATE tracks SET end_place = '{"name":"Sønderborg","country":"dk"}' WHERE id = $1`, [first.id])
    await pool.query(`UPDATE tracks SET end_place = NULL WHERE id = $1`, [second.id])
    const list = (await req('/api/v1/boats/{boatId}/trips')).body as any
    expect(list.trips.find((t: any) => t.id === trip.id).countries).toEqual(['DE', 'DK'])
    const empty = await newTrip({ title: 'Later', start: '2026-07-01T00:00:00Z', end: '2026-07-02T00:00:00Z' })
    expect(empty.countries).toEqual([])
    expect((res.body as any).title).toBe('Kieler Woche')
  })

  it('lists trips newest first and validates input', async () => {
    await newTrip({ title: 'Early', start: '2026-06-01T00:00:00Z', end: '2026-06-02T00:00:00Z' })
    await newTrip({ title: 'Later', start: '2026-06-03T00:00:00Z', end: '2026-06-04T00:00:00Z' })
    const list = await req('/api/v1/boats/{boatId}/trips')
    expect((list.body as any).trips.map((t: any) => t.title)).toEqual(['Later', 'Early'])

    const post = (body: unknown) => req('/api/v1/boats/{boatId}/trips', { method: 'POST', body })
    expect((await post({ title: 'x', start: '2026-06-02T00:00:00Z', end: '2026-06-01T00:00:00Z' })).status).toBe(400)
    expect((await post({ title: 'x', start: '2026-06-01T00:00:00Z' })).status).toBe(400) // end required
    expect((await post({ title: '', start: '2026-06-01T00:00:00Z', end: '2026-06-02T00:00:00Z' })).status).toBe(400)
    expect((await post({ title: 'x', start: '2026-06-01T00:00:00Z', end: '2026-06-02T00:00:00Z', color: 'red' })).status).toBe(400)
  })

  it('a future trip is planned; an update may not put the end before the start', async () => {
    const trip = await newTrip({ title: 'Summer', start: '2099-07-01T00:00:00Z', end: '2099-07-20T00:00:00Z' })
    expect(trip.state).toBe('planned')
    expect(trip.geometry).toBeNull()
    const bad = await req('/api/v1/boats/{boatId}/trips/{tripId}', { method: 'PATCH', params: { tripId: trip.id }, body: { end: '2099-06-01T00:00:00Z' } })
    expect(bad.status).toBe(400)
    expect((await req('/api/v1/boats/{boatId}/trips/{tripId}', { method: 'PATCH', params: { tripId: '99999' }, body: { title: 'x' } })).status).toBe(404)
  })

  it('deleting a trip keeps its tracks and ends its links', async () => {
    const trip = await newTrip({ title: 'T', start: '2026-06-01T00:00:00Z', end: '2026-06-04T00:00:00Z' })
    const link = (await share('trips', trip.id)).body as any
    expect((await req('/api/v1/boats/{boatId}/trips/{tripId}', { method: 'DELETE', params: { tripId: trip.id } })).status).toBe(204)
    expect((await req('/api/v1/boats/{boatId}/trips/{tripId}', { params: { tripId: trip.id } })).status).toBe(404)
    expect((await pub(link.token)).status).toBe(404)
    const tracks = await req('/api/v1/boats/{boatId}/tracks', { query: { from: '2026-06-01T00:00:00Z', to: '2026-06-05T00:00:00Z' } })
    expect((tracks.body as any).tracks).toHaveLength(3)
  })
})

describe('share links (owner)', () => {
  let tripId: string
  let trackId: string

  beforeEach(async () => {
    await upload(threeDays())
    await worker.runOnce(new Date('2026-06-10T00:00:00Z'))
    tripId = (await newTrip({ title: 'June', start: '2026-06-01T00:00:00Z', end: '2026-06-04T00:00:00Z' })).id
    trackId = (await req('/api/v1/boats/{boatId}/trips/{tripId}', { params: { tripId } }).then((r) => (r.body as any).tracks[0].id)) as string
  })

  it('creates links with an unguessable token and an optional expiry', async () => {
    const res = await share('trips', tripId)
    expect(res.status).toBe(201)
    const link = res.body as any
    expect(link.token).toMatch(/^[\w-]{22}$/) // 128 bits
    expect(link.url).toBe(`${url}/share/${link.token}`)
    expect(link).toMatchObject({ kind: 'trip', tripId, trackId: null, expiresAt: null, expired: false })

    const until = new Date(Date.now() + 7 * 24 * HOUR).toISOString()
    expect(((await share('tracks', trackId, { expiresAt: until })).body as any).expiresAt).toBe(until)
    expect((await share('trips', tripId, { expiresAt: '2020-01-01T00:00:00Z' })).status).toBe(400)
  })

  it('shows the links on the trip and track, and lists them', async () => {
    const a = (await share('trips', tripId)).body as any
    const b = (await share('tracks', trackId)).body as any
    expect((await req('/api/v1/boats/{boatId}/trips/{tripId}', { params: { tripId } })).body).toMatchObject({ shares: [a] })
    expect((await req('/api/v1/boats/{boatId}/tracks/{trackId}', { params: { trackId } })).body).toMatchObject({ shares: [b] })
    const trips = await req('/api/v1/boats/{boatId}/trips')
    expect((trips.body as any).trips[0].shared).toBe(true)
    expect(((await req('/api/v1/boats/{boatId}/shares')).body as any).shares.map((s: any) => s.id)).toEqual([b.id, a.id])
  })

  it('the overview lists every link with what it shares, working ones first', async () => {
    const a = (await share('trips', tripId)).body as any
    const b = (await share('tracks', trackId)).body as any
    await pool.query("UPDATE share_links SET expires_at = now() - interval '1 second' WHERE id = $1", [b.id])
    const trip = (await req('/api/v1/boats/{boatId}/trips/{tripId}', { params: { tripId } })).body as any
    const track = (await req('/api/v1/boats/{boatId}/tracks/{trackId}', { params: { trackId } })).body as any
    const res = await req('/api/v1/boats/{boatId}/shares')
    expect(res.status).toBe(200)
    const [first, second] = (res.body as any).shares
    expect(first).toMatchObject({ id: a.id, kind: 'trip', expired: false, subject: { title: trip.title, start: trip.start, end: trip.end } })
    expect(second).toMatchObject({
      id: b.id,
      kind: 'track',
      expired: true,
      subject: { title: null, start: track.start.ts, end: track.end.ts, startPlace: track.start.place, endPlace: track.end.place },
    })
  })

  it('deleted and expired links stop working', async () => {
    const a = (await share('trips', tripId)).body as any
    const b = (await share('tracks', trackId)).body as any
    expect((await pub(a.token)).status).toBe(200)
    expect((await req('/api/v1/boats/{boatId}/shares/{shareId}', { method: 'DELETE', params: { shareId: a.id } })).status).toBe(204)
    expect((await pub(a.token)).status).toBe(404)

    await pool.query("UPDATE share_links SET expires_at = now() - interval '1 second' WHERE id = $1", [b.id])
    expect((await pub(b.token)).status).toBe(404)
    const listed = ((await req('/api/v1/boats/{boatId}/shares')).body as any).shares
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ id: b.id, expired: true })
    expect(((await req('/api/v1/boats/{boatId}/trips')).body as any).trips[0].shared).toBe(false)
  })

  it('one link per trip and per track: a second one is refused; the expiry can change, the URL stays', async () => {
    const a = (await share('trips', tripId)).body as any
    expect((await share('trips', tripId)).status).toBe(409)
    expect((await share('tracks', trackId)).status).toBe(201)
    expect((await share('tracks', trackId)).status).toBe(409)

    const patch = (shareId: string, expiresAt: string | null) =>
      req('/api/v1/boats/{boatId}/shares/{shareId}', { method: 'PATCH', params: { shareId }, body: { expiresAt } })
    const until = new Date(Date.now() + 2 * HOUR).toISOString()
    const changed = await patch(a.id, until)
    expect(changed.status).toBe(200)
    expect(changed.body).toMatchObject({ id: a.id, token: a.token, expiresAt: until, expired: false })
    expect((await patch(a.id, '2020-01-01T00:00:00Z')).status).toBe(400)
    expect((await patch('99999', null)).status).toBe(404)
    expect((await req('/api/v1/boats/{boatId}/shares/{shareId}', { method: 'PATCH', params: { shareId: a.id }, body: {} })).status).toBe(400)

    // an expired link comes back to life
    await pool.query("UPDATE share_links SET expires_at = now() - interval '1 second' WHERE id = $1", [a.id])
    expect((await pub(a.token)).status).toBe(404)
    expect(((await patch(a.id, null)).body as any).expired).toBe(false)
    expect((await pub(a.token)).status).toBe(200)

    // simultaneous requests still give one link
    await req('/api/v1/boats/{boatId}/shares/{shareId}', { method: 'DELETE', params: { shareId: a.id } })
    const both = await Promise.all([share('trips', tripId), share('trips', tripId)])
    expect(both.map((r) => r.status).sort()).toEqual([201, 409])
  })

  it('404 for unknown targets and links; 401 without login; 403 cross-origin', async () => {
    expect((await share('trips', '99999')).status).toBe(404)
    expect((await share('tracks', '99999')).status).toBe(404)
    expect((await req('/api/v1/boats/{boatId}/shares/{shareId}', { method: 'DELETE', params: { shareId: '99999' } })).status).toBe(404)
    expect((await pub('AAAAAAAAAAAAAAAAAAAAAA')).status).toBe(404)
    expect((await pub('x')).status).toBe(404)
    const anon = await call(url, '/api/v1/boats/{boatId}/trips/{tripId}/shares', { method: 'POST', params: { boatId, tripId } })
    expect(anon.status).toBe(401)
    const evil = await req('/api/v1/boats/{boatId}/trips/{tripId}/shares', { method: 'POST', params: { tripId }, headers: { origin: 'https://evil.example' } })
    expect(evil.status).toBe(403)
  })

  it('a track link keeps working when its track is merged into another', async () => {
    const tracks = (await req('/api/v1/boats/{boatId}/trips/{tripId}', { params: { tripId } })).body as any
    const [first, second] = tracks.tracks
    const link = (await share('tracks', second.id)).body as any
    const merged = await req('/api/v1/boats/{boatId}/tracks/merge', { method: 'POST', body: { trackIds: [first.id, second.id] } })
    expect(merged.status).toBe(200)
    const view = (await pub(link.token)).body as any
    expect(view.tracks[0].id).toBe(first.id)
    expect((merged.body as any).shares.map((s: any) => s.id)).toContain(link.id)
  })
})

describe('share links and automatic rebuilds', () => {
  it('a track link moves along when late data merges its track into the one before', async () => {
    const { records } = voyage('2026-06-01T08:00:00.000Z', [{ stay: 30 }, { sail: 240, knots: 5, bearing: 90 }, { stay: 30 }])
    await upload([...records.slice(0, 20), ...records.slice(40)]) // 100 minutes arrive late
    await worker.runOnce(new Date('2026-06-10T00:00:00Z'))
    const list = await req('/api/v1/boats/{boatId}/tracks', { query: { from: '2026-06-01T00:00:00Z', to: '2026-06-02T00:00:00Z' } })
    const [later, earlier] = (list.body as any).tracks
    const link = (await share('tracks', later.id)).body as any

    await upload(records.slice(20, 40))
    await worker.runOnce(new Date('2026-06-10T00:00:00Z'))
    const v = await pub(link.token)
    expect(v.status).toBe(200)
    expect((v.body as any).tracks[0].id).toBe(earlier.id) // the surviving, merged track
    expect((v.body as any).tracks[0].start.ts).toBe(earlier.start.ts)
  })
})

describe('shared page (public)', () => {
  it('a past trip: its tracks and weather only, no live data, no electrical values', async () => {
    await upload(threeDays())
    await worker.runOnce(new Date('2026-06-10T00:00:00Z'))
    for (const ts of ['2026-06-01T08:00:00Z', '2026-06-01T09:00:00Z', '2026-06-05T09:00:00Z']) {
      await pool.query(
        `INSERT INTO weather_observations (boat_id, record_ts, observed_at, position, temperature, data)
         VALUES ($1, $2, $2, ST_SetSRID(ST_MakePoint(10, 54), 4326)::geography, 290, '{}')`,
        [boatId, ts],
      )
    }
    const trip = await newTrip({ title: 'Two days', description: 'd', start: '2026-06-01T00:00:00Z', end: '2026-06-02T23:00:00Z' })
    const link = (await share('trips', trip.id)).body as any

    const res = await pub(link.token)
    expect(res.status).toBe(200)
    const v = res.body as any
    expect(v).toMatchObject({ kind: 'trip', live: false, boat: { name: 'Blue Haven' }, status: null, latest: null, track: null })
    expect(v.trip).toMatchObject({ title: 'Two days', state: 'past' })
    expect(v.tracks).toHaveLength(2)
    expect(v.summary.trackCount).toBe(2)
    // only the newest inside the window (the page shows that one; not the one on 5 June)
    expect(v.weather.map((w: any) => w.recordTs)).toEqual(['2026-06-01T09:00:00.000Z'])
    // the owner's trip page gets no weather at all (a season would be thousands)
    expect((await req('/api/v1/boats/{boatId}/trips/{tripId}', { params: { tripId: trip.id } })).body).not.toHaveProperty('weather')
    expect(JSON.stringify(v)).not.toContain('electrical')

    // not live: no event stream
    const events = await call(url, '/api/v1/shared/{token}/events', { params: { token: link.token } })
    expect(events.status).toBe(409)
  })

  it('a shared past track', async () => {
    await upload(threeDays())
    await worker.runOnce(new Date('2026-06-10T00:00:00Z'))
    const list = await req('/api/v1/boats/{boatId}/tracks', { query: { from: '2026-06-02T00:00:00Z', to: '2026-06-03T00:00:00Z' } })
    const track = (list.body as any).tracks[0]
    await req('/api/v1/boats/{boatId}/tracks/{trackId}', { method: 'PATCH', params: { trackId: track.id }, body: { description: 'A fine day.' } })
    const link = (await share('tracks', track.id)).body as any
    const v = (await pub(link.token)).body as any
    expect(v).toMatchObject({ kind: 'track', live: false, trip: null, track: null })
    expect(v.tracks.map((t: any) => t.id)).toEqual([track.id])
    expect(v.tracks[0].description).toBe('A fine day.') // visitors see it, like a trip's description
  })

  it('opening a track of a shared trip: its page and charts, only tracks of the trip, only when allowed', async () => {
    await upload(threeDays())
    await worker.runOnce(new Date('2026-06-10T00:00:00Z'))
    await pool.query(
      `INSERT INTO weather_observations (boat_id, record_ts, observed_at, position, temperature, data)
       VALUES ($1, '2026-06-01T09:00:00Z', '2026-06-01T09:00:00Z', ST_SetSRID(ST_MakePoint(10, 54), 4326)::geography, 290, '{}')`,
      [boatId],
    )
    const trip = await newTrip({ title: 'Two days', start: '2026-06-01T00:00:00Z', end: '2026-06-02T23:00:00Z' })
    const link = (await share('trips', trip.id)).body as any
    expect(link.trackDetails).toBe(true) // the default
    const v = (await pub(link.token)).body as any
    expect(v.trackDetails).toBe(true)
    const [first] = v.tracks
    const outside = ((await req('/api/v1/boats/{boatId}/tracks', { query: { from: '2026-06-03T00:00:00Z', to: '2026-06-04T00:00:00Z' } })).body as any).tracks[0]

    const open = (trackId: string, token = link.token) => call(url, '/api/v1/shared/{token}/tracks/{trackId}', { params: { token, trackId } })
    const series = (trackId: string, paths = 'navigation.speedOverGround,environment.wind.speedTrue') =>
      call(url, '/api/v1/shared/{token}/tracks/{trackId}/records', { params: { token: link.token, trackId }, query: { paths } })

    const page = await open(first.id)
    expect(page.status).toBe(200)
    const t = page.body as any
    expect(t.id).toBe(first.id)
    expect(t.geometry.coordinates.length).toBeGreaterThanOrEqual(first.geometry.coordinates.length) // full, not simplified
    expect(t.weather.map((w: any) => w.recordTs)).toEqual(['2026-06-01T09:00:00.000Z'])

    const s = await series(first.id)
    expect(s.status).toBe(200)
    const body = s.body as any
    expect(body.ts.length).toBeGreaterThan(10)
    // exactly the track's time: nothing from before or after it
    expect(Date.parse(body.ts[0])).toBeGreaterThanOrEqual(Date.parse(t.start.ts))
    expect(Date.parse(body.ts.at(-1))).toBeLessThanOrEqual(Date.parse(t.end.ts))
    expect((await series(first.id, 'electrical.batteries.house.voltage')).status).toBe(400)

    // a track outside the trip, an unknown one, a bad token: not found
    expect((await open(outside.id)).status).toBe(404)
    expect((await series(outside.id)).status).toBe(404)
    expect((await open('99999')).status).toBe(404)
    expect((await open(first.id, 'AAAAAAAAAAAAAAAAAAAAAA')).status).toBe(404)

    // the owner turns it off: tracks can no longer be opened, the trip page still works
    const off = await req('/api/v1/boats/{boatId}/shares/{shareId}', { method: 'PATCH', params: { shareId: link.id }, body: { trackDetails: false } })
    expect(off.body).toMatchObject({ trackDetails: false, expiresAt: null })
    expect((await pub(link.token)).body).toMatchObject({ trackDetails: false })
    expect((await open(first.id)).status).toBe(404)
    expect((await series(first.id)).status).toBe(404)
  })

  it('a link can be created without track details', async () => {
    await upload(threeDays())
    await worker.runOnce(new Date('2026-06-10T00:00:00Z'))
    const list = await req('/api/v1/boats/{boatId}/tracks', { query: { from: '2026-06-02T00:00:00Z', to: '2026-06-03T00:00:00Z' } })
    const track = (list.body as any).tracks[0]
    const link = (await share('tracks', track.id, { trackDetails: false })).body as any
    expect(link.trackDetails).toBe(false)
    expect((await call(url, '/api/v1/shared/{token}/tracks/{trackId}', { params: { token: link.token, trackId: track.id } })).status).toBe(404)
    const on = await req('/api/v1/boats/{boatId}/shares/{shareId}', { method: 'PATCH', params: { shareId: link.id }, body: { trackDetails: true } })
    expect((on.body as any).trackDetails).toBe(true)
    expect((await call(url, '/api/v1/shared/{token}/tracks/{trackId}', { params: { token: link.token, trackId: track.id } })).status).toBe(200)
  })

  it('never logs share tokens', async () => {
    await upload(threeDays())
    await worker.runOnce(new Date('2026-06-10T00:00:00Z'))
    const trip = await newTrip({ title: 'T', start: '2026-06-01T00:00:00Z', end: '2026-06-02T00:00:00Z' })
    const link = (await share('trips', trip.id)).body as any
    await pub(link.token)
    expect(logs).toContain('/api/v1/shared/***')
    expect(logs).not.toContain(link.token)
  })

  it('is rate-limited per IP', async () => {
    const server = await startServer(pool, {}, false, undefined, { sharedPerMinute: 3 })
    try {
      for (let i = 0; i < 3; i++) expect((await call(server.url, '/api/v1/shared/{token}', { params: { token: 'AAAAAAAAAAAAAAAAAAAAAA' } })).status).toBe(404)
      const limited = await call(server.url, '/api/v1/shared/{token}', { params: { token: 'AAAAAAAAAAAAAAAAAAAAAA' } })
      expect(limited.status).toBe(429)
    } finally {
      await server.app.close()
    }
  })
})

describe('shared page (live)', () => {
  // recent data: "current" is judged against the real clock
  const minute = () => Math.floor(Date.now() / MIN) * MIN
  let records: VoyageRecord[]

  beforeEach(async () => {
    records = voyage(new Date(minute() - 70 * MIN).toISOString(), [{ stay: 10 }, { sail: 55, knots: 5, bearing: 90 }], {
      instruments: { seed: 9 },
    }).records
    await upload(records)
    await worker.runOnce(new Date(minute()))
  })

  it('a current trip is live: current track, status and newest snapshot without electrical values', async () => {
    const trip = await newTrip({ title: 'Now', start: new Date(minute() - 2 * HOUR).toISOString(), end: new Date(minute() + 2 * HOUR).toISOString() })
    const link = (await share('trips', trip.id)).body as any
    const v = (await pub(link.token)).body as any
    expect(v.live).toBe(true)
    expect(v.trip.state).toBe('current')
    expect(v.track.ended).toBe(false)
    expect(v.tracks).toEqual([])
    expect(v.status.state).toBe('sailing')
    expect(v.latest.ts).toBe(records.at(-1)!.ts)
    expect(Object.keys(v.latest.values).some((k) => k.startsWith('electrical.'))).toBe(false)
    expect(v.latest.values['navigation.speedOverGround'].avg).toBeGreaterThan(0)
  })

  it('shows no position from before the trip started', async () => {
    // the newest snapshot is older than the trip's start
    const trip = await newTrip({ title: 'Later today', start: new Date(minute() + MIN).toISOString(), end: new Date(minute() + 3 * HOUR).toISOString() })
    await pool.query('UPDATE trips SET start_ts = $2 WHERE id = $1', [trip.id, new Date(Date.parse(records.at(-1)!.ts) + 1000)])
    const link = (await share('trips', trip.id)).body as any
    const v = (await pub(link.token)).body as any
    expect(v.live).toBe(true)
    expect(v.latest).toBeNull()
    expect(v.track).toBeNull()
  })

  it('streams updates while current, then a final update when the trip ends', async () => {
    const trip = await newTrip({ title: 'Now', start: new Date(minute() - 2 * HOUR).toISOString(), end: new Date(minute() + 2 * HOUR).toISOString() })
    const link = (await share('trips', trip.id)).body as any
    const stream = await EventStream.open(`${url}/api/v1/shared/${link.token}/events`)
    expect(stream.status).toBe(200)
    expect(((await stream.next('shared')).data as any).live).toBe(true)

    // the boat sails on
    const last = records.at(-1)!
    const pos = last.values['navigation.position'] as any
    const more = voyage(new Date(Date.parse(last.ts) + 5 * MIN).toISOString(), [{ sail: 5, knots: 5, bearing: 90 }], {
      from: { lat: pos.latitude, lon: pos.longitude },
      instruments: { seed: 9 },
    }).records.slice(1)
    await upload(more)
    await worker.runOnce(new Date(minute()))
    const latest = (await stream.next('latest')).data as any
    expect(latest.ts).toBe(more.at(-1)!.ts)
    expect(JSON.stringify(latest)).not.toContain('electrical')
    await stream.next('track')

    // the owner ends the trip: final update, then the stream closes
    await req('/api/v1/boats/{boatId}/trips/{tripId}', { method: 'PATCH', params: { tripId: trip.id }, body: { end: new Date(minute() - MIN).toISOString() } })
    expect((await stream.next('live')).data).toBe(false)
    await stream.next('end')
    await stream.closed()
  })

  it('a deleted link ends open pages at once', async () => {
    const trip = await newTrip({ title: 'Now', start: new Date(minute() - 2 * HOUR).toISOString(), end: new Date(minute() + 2 * HOUR).toISOString() })
    const link = (await share('trips', trip.id)).body as any
    const stream = await EventStream.open(`${url}/api/v1/shared/${link.token}/events`)
    await stream.next('shared')
    await req('/api/v1/boats/{boatId}/shares/{shareId}', { method: 'DELETE', params: { shareId: link.id } })
    await stream.closed()
  })

  it('a shared track is live while under way and ends when the boat arrives', async () => {
    const dash = (await req('/api/v1/boats/{boatId}/dashboard')).body as any
    const link = (await share('tracks', dash.track.id)).body as any
    const v = (await pub(link.token)).body as any
    expect(v).toMatchObject({ kind: 'track', live: true, tracks: [] })
    expect(v.track.id).toBe(dash.track.id)

    const stream = await EventStream.open(`${url}/api/v1/shared/${link.token}/events`)
    await stream.next('shared')
    // arrival: stationary snapshots after the last moving one
    const last = records.at(-1)!
    const pos = last.values['navigation.position'] as any
    const arrival = voyage(last.ts, [{ stay: 10 }], { from: { lat: pos.latitude, lon: pos.longitude } }).records.slice(1)
    await upload(arrival)
    await worker.runOnce(new Date(minute()))
    expect((await stream.next('live')).data).toBe(false)
    await stream.next('end')
    await stream.closed()
    const after = (await pub(link.token)).body as any
    expect(after).toMatchObject({ live: false, track: null })
    expect(after.tracks).toHaveLength(1)
  })
})
