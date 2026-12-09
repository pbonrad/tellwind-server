import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import type { Geocoder } from '../src/tracks/geocode.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { call, EventStream, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'
import { rec, voyage, type VoyageRecord } from './helpers/voyage.ts'

const BOAT = 'urn:mrn:signalk:uuid:cccccccc-0000-0000-0000-000000000001'
const NM = 1852

let pool: Pool
let app: FastifyInstance
let url: string
let cookie: string
let boatId: string
let keyId: string
let worker: BackgroundWorker
let geocoderCalls = 0

const geocoder: Geocoder = {
  async reverse(lat) {
    geocoderCalls++
    return { place: { name: `Auto ${lat.toFixed(2)}`, country: 'DE' }, raw: {} }
  },
}
const quiet = { info() {}, warn() {}, error() {}, debug() {} }

/** Three legs north, split by 40-minute stops: three tracks. */
function threeLegs(): VoyageRecord[] {
  return voyage('2026-06-01T08:00:00.000Z', [
    { stay: 30 },
    { sail: 60, knots: 5, bearing: 0 },
    { stay: 40 },
    { sail: 60, knots: 5, bearing: 0 },
    { stay: 40 },
    { sail: 60, knots: 5, bearing: 0 },
    { stay: 30 },
  ]).records
}

async function upload(records: VoyageRecord[]) {
  await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), records })
}

async function runWorker() {
  await worker.runOnce(new Date('2026-06-02T00:00:00Z'))
}

const params = () => ({ boatId })
const req = (template: string, opts: Parameters<typeof call>[2] = {}) =>
  call(url, template, { cookie, ...opts, params: { boatId, ...opts.params } })

async function trackList(): Promise<any[]> {
  const res = await req('/api/v1/boats/{boatId}/tracks', { query: { from: '2026-06-01T00:00:00Z', to: '2026-06-02T00:00:00Z' } })
  return ((res.body as { tracks: any[] }).tracks).reverse() // oldest first
}

beforeAll(async () => {
  pool = await testPool()
})
afterAll(() => pool.end())

beforeEach(async () => {
  await resetData(pool)
  boatId = (await upsertBoat(pool, BOAT)).id
  keyId = (await createKey(pool, BOAT)).key.id
  if (app) await app.close()
  const server = await startServer(pool)
  app = server.app
  url = server.url
  cookie = await login(url, pool)
  worker = new BackgroundWorker({ pool, log: quiet, geocoder, onRun: () => app.live.notifyAll() })
  geocoderCalls = 0
  await upload(threeLegs())
  await runWorker()
})

afterAll(async () => {
  await app?.close()
})

describe('delete a track', () => {
  it('removes the track and hides its snapshots and weather', async () => {
    const [, second] = await trackList()
    await pool.query(
      `INSERT INTO weather_observations (boat_id, record_ts, observed_at, position, data)
       VALUES ($1, $2, $2, ST_SetSRID(ST_MakePoint(10, 54), 4326)::geography, '{}')`,
      [boatId, second.start.ts],
    )
    const res = await req('/api/v1/boats/{boatId}/tracks/{trackId}', { method: 'DELETE', params: { trackId: second.id } })
    expect(res.status).toBe(204)

    expect((await req('/api/v1/boats/{boatId}/tracks/{trackId}', { params: { trackId: second.id } })).status).toBe(404)
    expect((await trackList()).map((t) => t.id)).not.toContain(second.id)

    const range = { from: second.start.ts, to: new Date(Date.parse(second.end.ts) + 1).toISOString() }
    const series = await req('/api/v1/boats/{boatId}/records', { query: { ...range, paths: 'navigation.speedOverGround' } })
    expect((series.body as any).ts).toEqual([])
    const weather = await req('/api/v1/boats/{boatId}/weather', { query: range })
    expect((weather.body as any).observations).toEqual([])
    // the snapshots are still stored, only hidden
    const stored = await pool.query('SELECT count(*)::int AS n FROM records WHERE ts BETWEEN $1 AND $2', [second.start.ts, second.end.ts])
    expect(stored.rows[0].n).toBeGreaterThan(0)
  })

  it('stays deleted when the worker runs again and when late data arrives inside the range', async () => {
    const [first, second, third] = await trackList()
    await req('/api/v1/boats/{boatId}/tracks/{trackId}', { method: 'DELETE', params: { trackId: second.id } })

    // a resend of everything plus a late snapshot inside the deleted range
    await upload(threeLegs())
    const inside = new Date(Date.parse(second.start.ts) + 7.5 * 60_000).toISOString()
    await upload([rec(inside, { 'navigation.position': { latitude: 54.4, longitude: 10.2 }, 'navigation.speedOverGround': 3 })])
    await runWorker()

    const after = await trackList()
    expect(after.map((t) => t.id)).toEqual([first.id, third.id])
    expect(after[1].start.ts).toBe(third.start.ts)
  })

  it('the dashboard falls back to the previous track and updates live', async () => {
    const [, , third] = await trackList()
    const dash = await req('/api/v1/boats/{boatId}/dashboard')
    expect((dash.body as any).track.id).toBe(third.id)

    const stream = await EventStream.open(`${url}/api/v1/boats/${boatId}/events`, cookie)
    await stream.next('dashboard')
    await req('/api/v1/boats/{boatId}/tracks/{trackId}', { method: 'DELETE', params: { trackId: third.id } })
    const track = (await stream.next('track')).data as any
    expect(track.id).not.toBe(third.id)
    await stream.close()
  })

  it('404 for unknown tracks, 403 cross-origin, 401 without session', async () => {
    const [first] = await trackList()
    expect((await req('/api/v1/boats/{boatId}/tracks/{trackId}', { method: 'DELETE', params: { trackId: '999999' } })).status).toBe(404)
    const evil = await req('/api/v1/boats/{boatId}/tracks/{trackId}', {
      method: 'DELETE',
      params: { trackId: first.id },
      headers: { origin: 'https://evil.example' },
    })
    expect(evil.status).toBe(403)
    const anon = await call(url, '/api/v1/boats/{boatId}/tracks/{trackId}', { method: 'DELETE', params: { ...params(), trackId: first.id } })
    expect(anon.status).toBe(401)
    expect(await trackList()).toHaveLength(3)
  })
})

describe('merge tracks', () => {
  it('merges consecutive tracks into one locked track keeping the first id', async () => {
    const [first, second, third] = await trackList()
    const res = await req('/api/v1/boats/{boatId}/tracks/merge', { method: 'POST', body: { trackIds: [second.id, first.id] } })
    expect(res.status).toBe(200)
    const merged = res.body as any
    expect(merged.id).toBe(first.id)
    expect(merged.locked).toBe(true)
    expect(merged.start.ts).toBe(first.start.ts)
    expect(merged.end.ts).toBe(second.end.ts)
    expect(merged.start.place).toEqual(first.start.place)
    expect(merged.end.place).toEqual(second.end.place)
    expect(merged.distance / (10 * NM)).toBeCloseTo(1, 2)
    expect(merged.pointCount).toBeGreaterThan(first.pointCount + second.pointCount) // includes the stop between

    expect((await req('/api/v1/boats/{boatId}/tracks/{trackId}', { params: { trackId: second.id } })).status).toBe(404)
    expect((await trackList()).map((t) => t.id)).toEqual([first.id, third.id])
  })

  it('a merged track survives later rebuilds', async () => {
    const [first, second, third] = await trackList()
    await req('/api/v1/boats/{boatId}/tracks/merge', { method: 'POST', body: { trackIds: [first.id, second.id] } })
    await upload(threeLegs()) // resend: rebuild of the whole day
    await runWorker()
    const after = await trackList()
    expect(after.map((t) => [t.id, t.locked])).toEqual([
      [first.id, true],
      [third.id, false],
    ])
    expect(after[0].end.ts).toBe(second.end.ts)
  })

  it('409 when another track lies between the selected ones; nothing changes', async () => {
    const [first, second, third] = await trackList()
    const res = await req('/api/v1/boats/{boatId}/tracks/merge', { method: 'POST', body: { trackIds: [first.id, third.id] } })
    expect(res.status).toBe(409)
    expect((res.body as any).message).toContain(`track ${second.id}`)
    expect(await trackList()).toHaveLength(3)
  })

  it('400 for fewer than two or repeated ids, 404 for unknown ones', async () => {
    const [first] = await trackList()
    const merge = (trackIds: unknown) => req('/api/v1/boats/{boatId}/tracks/merge', { method: 'POST', body: { trackIds } })
    expect((await merge([first.id])).status).toBe(400)
    expect((await merge([first.id, first.id])).status).toBe(400)
    expect((await merge([first.id, '999999'])).status).toBe(404)
    expect((await merge([first.id, 'abc'])).status).toBe(404)
  })

  it('a merged track can be deleted', async () => {
    const [first, second] = await trackList()
    await req('/api/v1/boats/{boatId}/tracks/merge', { method: 'POST', body: { trackIds: [first.id, second.id] } })
    expect((await req('/api/v1/boats/{boatId}/tracks/{trackId}', { method: 'DELETE', params: { trackId: first.id } })).status).toBe(204)
    expect(await trackList()).toHaveLength(1)
  })
})

describe('edit place names', () => {
  it('keeps an edited name, also when reverse geocoding runs again', async () => {
    const [first] = await trackList()
    expect(first.start.place).toEqual({ name: 'Auto 54.32', country: 'DE' })
    const res = await req('/api/v1/boats/{boatId}/tracks/{trackId}', {
      method: 'PATCH',
      params: { trackId: first.id },
      body: { startPlace: { name: 'Kiel-Holtenau', state: 'Schleswig-Holstein', country: 'DE' } },
    })
    expect(res.status).toBe(200)
    expect((res.body as any).start).toMatchObject({ place: { name: 'Kiel-Holtenau', state: 'Schleswig-Holstein', country: 'DE' }, placeEdited: true })
    expect((res.body as any).end.placeEdited).toBe(false)

    // force a new lookup of every place: edited ones must stay
    await pool.query('UPDATE tracks SET start_place_key = NULL, end_place_key = NULL')
    await runWorker()
    const [after] = await trackList()
    expect(after.start.place.name).toBe('Kiel-Holtenau')
    expect(after.end.place.name).toMatch(/^Auto /)
  })

  it('null returns a place to automatic reverse geocoding', async () => {
    const [first] = await trackList()
    await req('/api/v1/boats/{boatId}/tracks/{trackId}', { method: 'PATCH', params: { trackId: first.id }, body: { endPlace: { name: 'Somewhere', country: 'DK' } } })
    const reset = await req('/api/v1/boats/{boatId}/tracks/{trackId}', { method: 'PATCH', params: { trackId: first.id }, body: { endPlace: null } })
    expect((reset.body as any).end).toMatchObject({ place: null, placeEdited: false })
    await runWorker()
    const [after] = await trackList()
    expect(after.end.place.name).toMatch(/^Auto /)
  })

  it.each<[unknown, string]>([
    [{}, 'empty'],
    [{ startPlace: { name: 'Kiel', country: 'Germany' } }, 'country not ISO-2'],
    [{ startPlace: { name: '', country: 'DE' } }, 'empty name'],
    [{ startPlace: { name: 'Kiel' } }, 'country missing'],
    [{ title: 'x' }, 'unknown field'],
    [{ startPlace: 'Kiel' }, 'not an object'],
  ])('400 for %j (%s)', async (body) => {
    const [first] = await trackList()
    const res = await req('/api/v1/boats/{boatId}/tracks/{trackId}', { method: 'PATCH', params: { trackId: first.id }, body })
    expect(res.status).toBe(400)
  })

  it('404 for unknown tracks', async () => {
    const res = await req('/api/v1/boats/{boatId}/tracks/{trackId}', {
      method: 'PATCH',
      params: { trackId: '999999' },
      body: { startPlace: { name: 'Kiel', country: 'DE' } },
    })
    expect(res.status).toBe(404)
  })
})

const plus = (ts: string, minutes: number) => new Date(Date.parse(ts) + minutes * 60_000).toISOString()

describe('trim a track', () => {
  it('cuts off start and end: hidden like a deleted track, the track keeps its id and is locked', async () => {
    const [first] = await trackList()
    const start = plus(first.start.ts, 15)
    const end = plus(first.end.ts, -15)
    const res = await req('/api/v1/boats/{boatId}/tracks/{trackId}/trim', { method: 'POST', params: { trackId: first.id }, body: { start, end } })
    expect(res.status).toBe(200)
    const trimmed = res.body as any
    expect(trimmed.id).toBe(first.id)
    expect(trimmed.locked).toBe(true)
    expect(trimmed.start.ts).toBe(start)
    expect(trimmed.end.ts).toBe(end)
    expect(trimmed.distance).toBeLessThan(first.distance * 0.7)

    // the cut-off parts are hidden, also from the charts
    const cut = await req('/api/v1/boats/{boatId}/records', {
      query: { from: first.start.ts, to: plus(first.start.ts, 14), paths: 'navigation.speedOverGround' },
    })
    expect((cut.body as any).ts).toEqual([])
    // and stay so after a resend and a rebuild; the hidden snapshots make no track of their own
    await upload(threeLegs())
    await runWorker()
    const after = await trackList()
    expect(after).toHaveLength(3)
    expect([after[0].id, after[0].start.ts, after[0].end.ts]).toEqual([first.id, start, end])
  })

  it('409 for a track still under way, trimmed or split; nothing changes', async () => {
    const [, , third] = await trackList()
    // under way: not ended and extended just now
    const end = new Date(Date.now() - 60_000)
    await pool.query('UPDATE tracks SET ended = false, end_ts = $2 WHERE id = $1', [third.id, end])
    const trim = await req('/api/v1/boats/{boatId}/tracks/{trackId}/trim', { method: 'POST', params: { trackId: third.id }, body: { start: plus(third.start.ts, 10) } })
    expect(trim.status).toBe(409)
    const split = await req('/api/v1/boats/{boatId}/tracks/{trackId}/split', { method: 'POST', params: { trackId: third.id }, body: { at: plus(third.start.ts, 30) } })
    expect(split.status).toBe(409)
    const hidden = await pool.query('SELECT count(*)::int AS n FROM hidden_ranges WHERE boat_id = $1', [boatId])
    expect(hidden.rows[0].n).toBe(0)
  })

  it('400 outside the track, start not before end, or too little left; 404 for unknown tracks', async () => {
    const [first] = await trackList()
    const trim = (body: object, trackId = first.id) =>
      req('/api/v1/boats/{boatId}/tracks/{trackId}/trim', { method: 'POST', params: { trackId }, body })
    expect((await trim({ start: plus(first.start.ts, -5) })).status).toBe(400)
    expect((await trim({ start: plus(first.start.ts, 30), end: plus(first.start.ts, 20) })).status).toBe(400)
    expect((await trim({ start: plus(first.start.ts, 1), end: plus(first.start.ts, 2) })).status).toBe(400)
    expect((await trim({})).status).toBe(400)
    expect((await trim({ end: 'yesterday' })).status).toBe(400)
    expect((await trim({ end: first.end.ts }, '999999')).status).toBe(404)
  })
})

describe('split a track', () => {
  it('makes two locked tracks: the first keeps the id and share links, the second the end place', async () => {
    const [first, second] = await trackList()
    await req('/api/v1/boats/{boatId}/tracks/{trackId}/shares', { method: 'POST', params: { trackId: first.id }, body: {} })
    const at = plus(first.start.ts, 30)
    const res = await req('/api/v1/boats/{boatId}/tracks/{trackId}/split', { method: 'POST', params: { trackId: first.id }, body: { at } })
    expect(res.status).toBe(200)
    const [a, b] = (res.body as { trackIds: string[] }).trackIds
    expect(a).toBe(first.id)

    const one = (await req('/api/v1/boats/{boatId}/tracks/{trackId}', { params: { trackId: a! } })).body as any
    const two = (await req('/api/v1/boats/{boatId}/tracks/{trackId}', { params: { trackId: b! } })).body as any
    expect([one.locked, two.locked, one.ended]).toEqual([true, true, true])
    expect(one.start.ts).toBe(first.start.ts)
    expect(Date.parse(one.end.ts)).toBeLessThanOrEqual(Date.parse(at))
    expect(Date.parse(two.start.ts)).toBeGreaterThan(Date.parse(at))
    expect(two.end.ts).toBe(first.end.ts)
    expect(two.end.place).toEqual(first.end.place)
    expect(one.shares).toHaveLength(1)
    expect(two.shares).toHaveLength(0)
    expect((one.distance + two.distance) / first.distance).toBeGreaterThan(0.9)

    // survives a rebuild; the new first end gets a place of its own
    await upload(threeLegs())
    await runWorker()
    const after = await trackList()
    expect(after.map((t) => t.id)).toEqual([a, b, second.id, after[3].id])
    expect(after[0].end.place?.name).toMatch(/^Auto /)
  })

  it('400 when a part would have fewer than two positions', async () => {
    const [first] = await trackList()
    const split = (at: string) => req('/api/v1/boats/{boatId}/tracks/{trackId}/split', { method: 'POST', params: { trackId: first.id }, body: { at } })
    expect((await split(first.start.ts)).status).toBe(400)
    expect((await split(first.end.ts)).status).toBe(400)
    expect((await split(plus(first.start.ts, -60))).status).toBe(400)
  })
})

describe('search tracks by place', () => {
  it('finds tracks by start or end place, case-insensitive, newest first; wildcards are plain text', async () => {
    const [first, second, third] = await trackList()
    await pool.query(`UPDATE tracks SET start_place = '{"name":"Sønderborg","country":"DK"}' WHERE id = $1`, [first.id])
    await pool.query(`UPDATE tracks SET end_place = '{"name":"Sønderborg","country":"DK"}' WHERE id = $1`, [third.id])
    const search = async (q: string) => {
      const res = await req('/api/v1/boats/{boatId}/tracks/search', { query: { q } })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      return (res.body as any).tracks.map((t: any) => t.id)
    }
    expect(await search('sønder')).toEqual([third.id, first.id])
    expect(await search('SØNDERBORG')).toEqual([third.id, first.id])
    expect(await search('%_')).toEqual([])
    expect(await search('Marstal')).toEqual([])
    expect(second.id).toBeDefined()
    const short = await req('/api/v1/boats/{boatId}/tracks/search', { query: { q: 'S' } })
    expect(short.status).toBe(400)
  })
})

describe('track description', () => {
  const describeTrack = (trackId: string, description: unknown) =>
    req('/api/v1/boats/{boatId}/tracks/{trackId}', { method: 'PATCH', params: { trackId }, body: { description } })
  const descriptionOf = async (trackId: string) =>
    ((await req('/api/v1/boats/{boatId}/tracks/{trackId}', { params: { trackId } })).body as any).description

  it('is set trimmed, kept by rebuilds, emptied with an empty text, found by search', async () => {
    const [first] = await trackList()
    expect(first.description).toBe('')
    const res = await describeTrack(first.id, '  Reefed at noon.\nDolphins!  ')
    expect(res.status).toBe(200)
    expect((res.body as any).description).toBe('Reefed at noon.\nDolphins!')

    await upload(threeLegs())
    await runWorker()
    expect(await descriptionOf(first.id)).toBe('Reefed at noon.\nDolphins!')
    const found = await req('/api/v1/boats/{boatId}/tracks/search', { query: { q: 'dolphin' } })
    expect((found.body as any).tracks.map((t: any) => t.id)).toEqual([first.id])

    expect((await describeTrack(first.id, '')).status).toBe(200)
    expect(await descriptionOf(first.id)).toBe('')
  })

  it('400 for a text too long or not a string', async () => {
    const [first] = await trackList()
    expect((await describeTrack(first.id, 'x'.repeat(10_001))).status).toBe(400)
    expect((await describeTrack(first.id, 42)).status).toBe(400)
    expect(await descriptionOf(first.id)).toBe('')
  })

  it('merging joins the texts in time order; both parts of a split keep it', async () => {
    const [first, second] = await trackList()
    await describeTrack(second.id, 'Second leg.')
    await describeTrack(first.id, 'First leg.')
    const merged = await req('/api/v1/boats/{boatId}/tracks/merge', { method: 'POST', body: { trackIds: [second.id, first.id] } })
    expect((merged.body as any).description).toBe('First leg.\n\nSecond leg.')

    const res = await req('/api/v1/boats/{boatId}/tracks/{trackId}/split', {
      method: 'POST',
      params: { trackId: first.id },
      body: { at: plus(first.start.ts, 30) },
    })
    const [a, b] = (res.body as { trackIds: string[] }).trackIds
    expect(await descriptionOf(a!)).toBe('First leg.\n\nSecond leg.')
    expect(await descriptionOf(b!)).toBe('First leg.\n\nSecond leg.')
  })

  it('a track joined to another by late data hands its text over', async () => {
    const [first, second, third] = await trackList()
    await describeTrack(first.id, 'Morning.')
    await describeTrack(second.id, 'Afternoon.')
    // late data (between the stored records): the boat kept moving during the stop between the first two tracks
    const at = first.end.position
    const late: VoyageRecord[] = []
    for (let ms = Date.parse(first.end.ts) + 150_000; ms < Date.parse(second.start.ts); ms += 150_000) {
      late.push(rec(new Date(ms).toISOString(), { 'navigation.position': at, 'navigation.speedOverGround': 2 }))
    }
    await upload(late)
    await runWorker()
    const after = await trackList()
    expect(after.map((t) => t.id)).toEqual([first.id, third.id])
    expect(after[0].description).toBe('Morning.\n\nAfternoon.')
  })
})
