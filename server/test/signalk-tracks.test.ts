import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { clearBoatData, countBoatData } from '../src/boat-data.ts'
import { ingestSpec } from '../src/contract.ts'
import type { Pool } from '../src/db.ts'
import { gapsOf } from '../src/import/signalk.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { KIEL } from '../src/sim/voyage.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'
import { expectDeclaredResponse } from './helpers/spec.ts'
import { rec } from './helpers/voyage.ts'

const BOAT = 'urn:mrn:signalk:uuid:dddddddd-0000-0000-0000-0000000000c1'
const MIN = 60_000
const HOUR = 60 * MIN
const T0 = Date.parse('2026-06-01T08:00:00Z')
const NOW = Math.floor(Date.now() / MIN) * MIN
const iso = (ms: number) => new Date(ms).toISOString()
type Point = [number, number, number]

let pool: Pool
let app: FastifyInstance
let url: string
let cookie: string
let boatId: string
let token: string
let keyId: string
const quiet = { info() {}, warn() {}, error() {}, debug() {} }

beforeAll(async () => {
  pool = await testPool()
  ;({ app, url } = await startServer(pool))
})
afterAll(async () => {
  await app.close()
  await pool.end()
})
beforeEach(async () => {
  await resetData(pool)
  boatId = (await upsertBoat(pool, BOAT)).id
  const key = await createKey(pool, BOAT)
  token = key.token
  keyId = key.key.id
  cookie = await login(url, pool)
})

async function boat(method: string, path: string, opts: { body?: Record<string, unknown>; query?: Record<string, string> } = {}) {
  const res = await fetch(`${url}/api/v1/boat/${path}?${new URLSearchParams(opts.body ? {} : { boatId: BOAT, ...opts.query })}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
    ...(opts.body ? { body: JSON.stringify({ boatId: BOAT, ...opts.body }) } : {}),
  })
  const text = await res.text()
  const result = { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : undefined }
  expectDeclaredResponse(ingestSpec, `/api/v1/boat/${path}`, method, result)
  return result
}
const web = (path: string, opts: Partial<Parameters<typeof call>[2]> = {}) => call(url, `/api/v1/boats/{boatId}${path}`, { cookie, ...opts, params: { boatId, ...opts?.params } })
const plan = async (query: Record<string, string> = { features: 'tracks' }) => (await boat('GET', 'plan', { query })).body
const state = async () => (await web('/imports/signalk')).body as any
const search = () => web('/imports/signalk', { method: 'POST' })
const take = (tracks: any[]) => web('/imports/signalk/import', { method: 'POST', body: { tracks: tracks.map(({ start, end }) => ({ start, end })) } })
const part = (requestId: string, points: Point[], over: Record<string, unknown> = {}) => boat('PUT', 'tracks', { body: { requestId, points, done: true, problem: null, ...over } })

/** North at 5 knots, a point per minute; `offset` = minutes sailed since `from` already. */
const sail = (from: number, minutes: number, everyMinutes = 1, east = 0): Point[] =>
  Array.from({ length: Math.floor(minutes / everyMinutes) + 1 }, (_, i) => {
    const m = i * everyMinutes
    return [from + m * MIN, KIEL.lon + east, KIEL.lat + (m / 60) * (5 / 60)]
  })
/** The same passage as Tellwind's own records, one per 5 minutes. */
const own = (points: Point[]) =>
  storeBatch(pool, {
    boatId, apiKeyId: keyId, sentAt: iso(NOW),
    records: points.map(([ts, longitude, latitude]) => rec(iso(ts), { 'navigation.position': { latitude, longitude }, 'navigation.speedOverGround': 2.57 })),
  })
const rebuild = () => new BackgroundWorker({ pool, log: quiet }).runOnce()
const tracks = async () => (await pool.query('SELECT start_ts, end_ts, distance_m FROM tracks WHERE boat_id = $1 ORDER BY start_ts', [boatId])).rows
/** The whole exchange: search, the plugin's answer with what lies in the gaps, the list. */
async function find(recorded: Point[]) {
  await plan()
  expect((await search()).status).toBe(202)
  const { tracks: wanted } = await plan()
  const inside = recorded.filter(([ts]) => wanted.gaps.some((g: any) => (g.from === null || ts >= Date.parse(g.from)) && ts <= Date.parse(g.to)))
  expect((await part(wanted.requestId, inside)).status).toBe(204)
  return (await state()).tracks as any[]
}

describe('gaps', () => {
  const gaps = async () => (await gapsOf(pool, boatId, new Date(T0 + 24 * HOUR))).map((g) => [g.from === null ? null : (g.from - T0) / MIN, (g.to - T0) / MIN])

  it('everything without records; before, between and after them', async () => {
    expect(await gaps()).toEqual([[null, 24 * 60]])
    await own([...sail(T0, 60, 5), ...sail(T0 + 3 * HOUR, 60, 5)])
    expect(await gaps()).toEqual([[null, -5], [60, 175], [240, 24 * 60]])
  })

  it('30 minutes without records are no gap, a minute more is', async () => {
    await own([...sail(T0, 60, 5), ...sail(T0 + 95 * MIN, 60, 5)])
    expect(await gaps()).toHaveLength(2)
    await resetData(pool)
    boatId = (await upsertBoat(pool, BOAT)).id
    keyId = (await createKey(pool, BOAT)).key.id
    await own([...sail(T0, 60, 5), ...sail(T0 + 96 * MIN, 60, 5)])
    expect(await gaps()).toHaveLength(3)
  })

  it('a hidden range is covered; records without a usable position are not', async () => {
    await own([...sail(T0, 60, 5), ...sail(T0 + 3 * HOUR, 60, 5)])
    await pool.query("INSERT INTO hidden_ranges (boat_id, start_ts, end_ts, reason) VALUES ($1, $2, $3, 'track deleted')", [boatId, new Date(T0 + HOUR), new Date(T0 + 3 * HOUR)])
    expect(await gaps()).toEqual([[null, -5], [240, 24 * 60]])
    await pool.query('UPDATE records SET position_outlier = true WHERE boat_id = $1 AND ts > $2', [boatId, new Date(T0 + 2 * HOUR)])
    expect(await gaps()).toEqual([[null, -5], [180, 24 * 60]])
  })
})

describe('the search', () => {
  it('only with a plugin that can answer; the plan names it until it is answered', async () => {
    expect(await state()).toEqual({ canSearch: false, reachable: false, search: null, tracks: [] })
    expect((await search()).status).toBe(409)
    await plan({}) // plugin 0.5
    expect(await state()).toMatchObject({ canSearch: false, reachable: false })
    expect((await search()).status).toBe(409)
    expect((await plan()).tracks).toBeNull()
    expect((await search()).body).toMatchObject({ canSearch: true, search: { done: false, problem: null }, tracks: [] })
    const { tracks: wanted } = await plan()
    expect(wanted.gaps).toHaveLength(1)
    expect((await part(wanted.requestId, [], { problem: 'no_provider' })).status).toBe(204)
    expect((await plan()).tracks).toBeNull()
    expect((await state()).search).toMatchObject({ done: true, problem: 'no_provider' })
  })

  it('works while routes are not shared; the course then counts as out of reach', async () => {
    const only = { features: 'tracks', only: 'tracks' }
    const { rev } = await plan(only)
    expect(await state()).toMatchObject({ canSearch: true, reachable: true })
    expect((await pool.query('SELECT seen_at FROM boat_course')).rows).toEqual([{ seen_at: null }])
    const waiting = boat('GET', 'plan', { query: { ...only, rev, wait: '20' } })
    await new Promise((r) => setTimeout(r, 100))
    await search()
    const { body } = await waiting
    expect(body).toMatchObject({ routes: [], deleted: [], destination: null, command: null })
    expect((await part(body.tracks.requestId, sail(T0, 120))).status).toBe(204)
    expect((await state()).tracks).toHaveLength(1)
  })

  it('reaches the waiting plugin', async () => {
    const { rev } = await plan()
    const waiting = boat('GET', 'plan', { query: { rev, wait: '20', features: 'tracks' } })
    await new Promise((r) => setTimeout(r, 100))
    await search()
    expect((await waiting).body.tracks.gaps).toHaveLength(1)
  })

  it('takes parts in any repetition; refuses an outdated request, odd points and another boat', async () => {
    await plan()
    await search()
    const first = (await plan()).tracks.requestId
    const line = sail(T0, 120)
    await part(first, line.slice(0, 60), { done: false })
    await part(first, line.slice(0, 60), { done: false })
    expect((await state()).tracks).toEqual([])
    await part(first, line.slice(60))
    expect((await state()).tracks).toHaveLength(1)
    expect((await part(first, line)).status).toBe(409)
    await search()
    expect((await part(first, line)).status).toBe(409)
    const second = (await plan()).tracks.requestId
    expect((await state()).tracks).toEqual([])
    expect((await part(second, [[T0, 10, 95]])).status).toBe(422)
    expect((await boat('PUT', 'tracks', { body: { boatId: 'urn:other', requestId: second, points: [], done: true, problem: null } })).status).toBe(403)
  })

  it("is the owner's; goes with the boat's data and after a week", async () => {
    await find(sail(T0, 120))
    const other = await call(url, '/api/v1/boats/{boatId}/imports/signalk', { params: { boatId } })
    expect(other.status).toBe(401)
    expect((await countBoatData(pool, boatId)).find((c) => c.table === 'track_request_points')!.count).toBe(121)
    await new BackgroundWorker({ pool, log: quiet }).runOnce(new Date(Date.now() + 8 * 24 * HOUR))
    expect((await state()).search).toBeNull()
    await find(sail(T0, 120))
    await clearBoatData(pool, boatId)
    expect((await pool.query('SELECT 1 FROM track_request_points')).rowCount).toBe(0)
  })
})

describe('list and import', () => {
  it('lists the tracks, imports the chosen ones only, and does not list them again', async () => {
    const found = await find([...sail(T0, 120), ...sail(T0 + 24 * HOUR, 60), ...sail(T0 + 48 * HOUR, 180)])
    expect(found.map((t) => t.start)).toEqual([iso(T0 + 48 * HOUR), iso(T0 + 24 * HOUR), iso(T0)])
    expect(found[2]).toMatchObject({ durationSeconds: 7200, completes: false })
    expect(found[2].distance / 1852).toBeCloseTo(10, 0)
    expect(await tracks()).toEqual([])
    const res = await take([found[2], found[0]])
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({ fileName: 'Signal K', format: 'signalk', duplicates: 0 })
    await rebuild()
    expect((await tracks()).map((t) => t.start_ts.getTime())).toEqual([T0, T0 + 48 * HOUR])
    expect((await state()).tracks.map((t: any) => t.start)).toEqual([iso(T0 + 24 * HOUR)])
    // the same once more: nothing left to import
    expect((await take([found[0]])).status).toBe(422)
    expect(await find([...sail(T0, 120), ...sail(T0 + 48 * HOUR, 180)])).toEqual([])
  })

  it('undone, it is offered again', async () => {
    const found = await find(sail(T0, 120))
    const { id } = (await take(found)).body as any
    expect((await state()).tracks).toEqual([])
    expect((await web('/imports/{importId}', { method: 'DELETE', params: { importId: id } })).status).toBe(204)
    expect(await tracks()).toEqual([])
    expect((await state()).tracks).toHaveLength(1)
  })

  it('undone after another search, which did not ask for its times: look again', async () => {
    const line = sail(T0, 120)
    const { id } = (await take(await find(line))).body as any
    expect(await find(line)).toEqual([])
    await web('/imports/{importId}', { method: 'DELETE', params: { importId: id } })
    expect((await state()).search).toBeNull()
    expect(await find(line)).toHaveLength(1)
  })

  it("what Tellwind has is never offered; a deleted track neither", async () => {
    const line = sail(T0, 120)
    await own(line.filter((_, i) => i % 5 === 0))
    await rebuild()
    expect(await find(line)).toEqual([])
    const [track] = (await pool.query<{ id: string }>('SELECT id::text FROM tracks WHERE boat_id = $1', [boatId])).rows
    expect((await web('/tracks/{trackId}', { method: 'DELETE', params: { trackId: track!.id } })).status).toBe(204)
    expect(await find(line)).toEqual([])
  })

  it('completes a half-recorded trip: one track, only the missing part added', async () => {
    const line = sail(T0, 240)
    await own(line.filter(([ts]) => ts <= T0 + HOUR).filter((_, i) => i % 5 === 0))
    await rebuild()
    const found = await find(line)
    expect(found).toHaveLength(1)
    expect(found[0].completes).toBe(true)
    await take(found)
    await rebuild()
    const all = await tracks()
    expect(all).toHaveLength(1)
    expect(all[0].end_ts.getTime()).toBe(T0 + 4 * HOUR)
    expect(all[0].distance_m / 1852).toBeCloseTo(20, 0)
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM records r JOIN ingest_batches b ON b.id = r.batch_id WHERE b.import_id IS NOT NULL AND r.ts <= $1', [new Date(T0 + HOUR)])
    expect(rows[0].n).toBe(0)
  })

  it('records that arrive between list and import win', async () => {
    const line = sail(T0, 240)
    const found = await find(line)
    await own(line.filter(([ts]) => ts >= T0 + 2 * HOUR).filter((_, i) => i % 5 === 0)) // the plugin catches up
    const res = await take(found)
    expect(res.status).toBe(201)
    expect(Date.parse((res.body as any).to)).toBeLessThanOrEqual(T0 + 2 * HOUR)
    await rebuild()
    expect(await tracks()).toHaveLength(1)
  })

  it('a straight leg with few points stays one track with its speed', async () => {
    const found = await find(sail(T0, 200, 25))
    expect(found).toHaveLength(1)
    await take(found)
    await rebuild()
    expect(await tracks()).toHaveLength(1)
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM records WHERE boat_id = $1 AND sog IS NULL', [boatId])
    expect(rows[0].n).toBe(1) // the first point only
  })

  it('refuses a choice it does not understand', async () => {
    await find(sail(T0, 60))
    for (const body of [{}, { tracks: [] }, { tracks: [{ start: 'yesterday', end: iso(T0) }] }]) {
      expect((await web('/imports/signalk/import', { method: 'POST', body })).status).toBe(400)
    }
  })
})
