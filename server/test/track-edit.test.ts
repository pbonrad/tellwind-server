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
import { voyage, type VoyageRecord } from './helpers/voyage.ts'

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
  await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), schemaVersion: 1, records })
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
    await upload([{ ts: inside, values: { 'navigation.position': { latitude: 54.4, longitude: 10.2 }, 'navigation.speedOverGround': 3 } }])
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
