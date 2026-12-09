import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { DEFAULT_TRACK_PARAMS } from '../src/tracks/params.ts'
import { getBoatStatus } from '../src/tracks/status.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'
import { voyage, type VoyageRecord } from './helpers/voyage.ts'

const BOAT = 'urn:mrn:signalk:uuid:eeeeeeee-0000-0000-0000-000000000001'
const MIN = 60

let pool: Pool
let app: FastifyInstance
let url: string
let cookie: string
let boatId: string
let keyId: string

const quiet = { info() {}, warn() {}, error() {}, debug() {} }

/**
 * One track: 30 minutes out of the harbour under engine, 60 minutes sailing, 30 minutes in under
 * engine. With instruments the simulator's starter battery shows the engine (≈ 14.1 V, else ≈ 12.75 V).
 * The seed and day are chosen so the wind stays above the simulator's light-wind motoring.
 */
function harbourToHarbour(): VoyageRecord[] {
  return voyage(
    '2026-06-01T08:00:00.000Z',
    [
      { stay: 30 },
      { sail: 30, knots: 5, bearing: 0, motor: true },
      { sail: 60, knots: 6, bearing: 20 },
      { sail: 30, knots: 5, bearing: 0, motor: true },
      { stay: 30 },
    ],
    { instruments: { seed: 7 } },
  ).records
}

const req = (template: string, opts: Parameters<typeof call>[2] = {}) =>
  call(url, template, { cookie, ...opts, params: { boatId, ...opts.params } })

async function onlyTrack(): Promise<any> {
  const res = await req('/api/v1/boats/{boatId}/tracks', { query: { from: '2026-06-01T00:00:00Z', to: '2026-06-02T00:00:00Z' } })
  const tracks = (res.body as { tracks: any[] }).tracks
  expect(tracks).toHaveLength(1)
  return tracks[0]
}

async function detail(id: string): Promise<any> {
  return (await req('/api/v1/boats/{boatId}/tracks/{trackId}', { params: { trackId: id } })).body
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
  await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), records: harbourToHarbour() })
  await new BackgroundWorker({ pool, log: quiet }).runOnce(new Date('2026-06-02T00:00:00Z'))
})
afterAll(async () => app?.close())

describe('engine detection', () => {
  it('lists the batteries the boat reports', async () => {
    const res = await req('/api/v1/boats/{boatId}/batteries')
    expect(res.status).toBe(200)
    const batteries = (res.body as { batteries: Array<{ id: string; voltage: number }> }).batteries
    expect(batteries.map((b) => b.id)).toEqual(['house', 'starter'])
    expect(batteries.find((b) => b.id === 'starter')!.voltage).toBeGreaterThan(12)
  })

  it('off by default: no split', async () => {
    const boat = await req('/api/v1/boats/{boatId}')
    expect((boat.body as any).engine).toBeNull()
    const track = await onlyTrack()
    expect(track.engine).toBeNull()
    expect((await detail(track.id)).motoring).toBeNull()
  })

  it('splits sailed and motored by the starter battery, and draws the motored stretches', async () => {
    const set = await req('/api/v1/boats/{boatId}/engine', { method: 'PUT', body: { battery: 'starter', threshold: 13.3 } })
    expect(set.status).toBe(200)
    expect((set.body as any).engine).toEqual({ battery: 'starter', threshold: 13.3 })

    const track = await onlyTrack()
    const e = track.engine
    // 2 × 30 minutes under engine, 60 minutes sailing (5-minute steps; the first minutes after
    // stopping still count as sailing, since the surface charge stays below 13.3 V on average)
    expect(e.motorSeconds).toBeGreaterThanOrEqual(55 * MIN)
    expect(e.motorSeconds).toBeLessThanOrEqual(65 * MIN)
    expect(e.sailSeconds).toBeGreaterThanOrEqual(55 * MIN)
    expect(e.sailSeconds).toBeLessThanOrEqual(65 * MIN)
    expect(e.motorSeconds + e.sailSeconds).toBeLessThanOrEqual(track.durationSeconds)
    // 2 × 2.5 nm under engine, 6 nm sailed
    expect(e.motorDistance / 1852).toBeCloseTo(5, 0)
    expect(e.sailDistance / 1852).toBeCloseTo(6, 0)

    const d = await detail(track.id)
    expect(d.engine).toEqual(e)
    expect(d.motoring.type).toBe('MultiLineString')
    expect(d.motoring.coordinates).toHaveLength(2) // out of and into the harbour
    // the dashboard's map shows them too
    const dash = (await req('/api/v1/boats/{boatId}/dashboard')).body as any
    expect(dash.track.id).toBe(track.id)
    expect(dash.motoring).toEqual(d.motoring)
  })

  it('a battery the track has no values for: no split; a high threshold: all sailed', async () => {
    await req('/api/v1/boats/{boatId}/engine', { method: 'PUT', body: { battery: 'genset', threshold: 13.3 } })
    expect((await onlyTrack()).engine).toBeNull()
    await req('/api/v1/boats/{boatId}/engine', { method: 'PUT', body: { battery: 'starter', threshold: 20 } })
    const track = await onlyTrack()
    expect(track.engine.motorSeconds).toBe(0)
    expect((await detail(track.id)).motoring).toBeNull()
  })

  it('switched off again', async () => {
    await req('/api/v1/boats/{boatId}/engine', { method: 'PUT', body: { battery: 'starter', threshold: 13.3 } })
    const off = await req('/api/v1/boats/{boatId}/engine', { method: 'DELETE' })
    expect(off.status).toBe(200)
    expect((off.body as any).engine).toBeNull()
    expect((await onlyTrack()).engine).toBeNull()
  })

  it('refuses invalid settings', async () => {
    for (const body of [{ battery: 'a.b', threshold: 13 }, { battery: 'starter', threshold: 2 }, { battery: '', threshold: 13 }, { battery: 'starter' }]) {
      expect((await req('/api/v1/boats/{boatId}/engine', { method: 'PUT', body })).status).toBe(400)
    }
  })

  it('on share pages too, without battery values', async () => {
    await req('/api/v1/boats/{boatId}/engine', { method: 'PUT', body: { battery: 'starter', threshold: 13.3 } })
    const track = await onlyTrack()
    const share = await req('/api/v1/boats/{boatId}/tracks/{trackId}/shares', { method: 'POST', params: { trackId: track.id }, body: {} })
    const token = (share.body as { token: string }).token
    const view = await call(url, '/api/v1/shared/{token}', { params: { token } })
    expect((view.body as any).tracks[0].engine).toEqual(track.engine)
    expect((view.body as any).motoring.coordinates).toHaveLength(2) // the shared track's map
    expect(JSON.stringify(view.body)).not.toContain('electrical.')
    const shared = await call(url, '/api/v1/shared/{token}/tracks/{trackId}', { params: { token, trackId: track.id } })
    expect((shared.body as any).engine).toEqual(track.engine)
    expect((shared.body as any).motoring.coordinates).toHaveLength(2)
    const records = await call(url, '/api/v1/shared/{token}/tracks/{trackId}/records', { params: { token, trackId: track.id } })
    expect(JSON.stringify(records.body)).not.toContain('electrical.')
  })

  it('status: motoring while under way with the engine running, sailing without', async () => {
    const status = () => getBoatStatus(pool, boatId, DEFAULT_TRACK_PARAMS)
    const later = (start: string, motor: boolean) =>
      voyage(start, [{ sail: 20, knots: 5, bearing: 0, motor }], { instruments: { seed: 7 }, from: { lat: 54.5, lon: 10.2 } }).records.slice(1)
    await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), records: later('2026-06-01T11:05:00.000Z', true) })
    expect((await status()).state).toBe('sailing') // engine detection off
    await req('/api/v1/boats/{boatId}/engine', { method: 'PUT', body: { battery: 'starter', threshold: 13.3 } })
    expect((await status()).state).toBe('motoring')
    await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), records: later('2026-06-01T11:35:00.000Z', false) })
    expect((await status()).state).toBe('sailing')
  })

  it('trips and statistics add up the tracks; null without engine detection', async () => {
    const trip = await req('/api/v1/boats/{boatId}/trips', { method: 'POST', body: { title: 'Day', start: '2026-06-01T00:00:00Z', end: '2026-06-01T23:59:00Z' } })
    const tripId = (trip.body as { id: string }).id
    const summary = async () => ((await req('/api/v1/boats/{boatId}/trips/{tripId}', { params: { tripId } })).body as any).summary
    const totals = async () => ((await req('/api/v1/boats/{boatId}/stats', { query: { tz: 'UTC', year: '2026' } })).body as any).totals
    expect((await summary()).engine).toBeNull()
    expect((await totals()).engine).toBeNull()

    await req('/api/v1/boats/{boatId}/engine', { method: 'PUT', body: { battery: 'starter', threshold: 13.3 } })
    const track = await onlyTrack()
    expect((await summary()).engine).toEqual(track.engine)
    expect((await totals()).engine).toEqual(track.engine)
    const list = (await req('/api/v1/boats/{boatId}/trips')).body as { trips: any[] }
    expect(list.trips[0].summary.engine).toEqual(track.engine)

    const share = await req('/api/v1/boats/{boatId}/trips/{tripId}/shares', { method: 'POST', params: { tripId }, body: {} })
    const view = await call(url, '/api/v1/shared/{token}', { params: { token: (share.body as { token: string }).token } })
    expect((view.body as any).summary.engine).toEqual(track.engine)
  })
})
