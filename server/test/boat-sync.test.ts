import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { clearBoatData } from '../src/boat-data.ts'
import { ingestSpec } from '../src/contract.ts'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { createShare } from '../src/shares/shares.ts'
import { KIEL } from '../src/sim/voyage.ts'
import { createTrip } from '../src/trips/trips.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'
import { expectDeclaredResponse } from './helpers/spec.ts'
import { rec } from './helpers/voyage.ts'

const BOAT = 'urn:mrn:signalk:uuid:dddddddd-0000-0000-0000-0000000000c0'
const NM = 1852
const M = 1 / 111_195
const at = (north: number, east = 0): number[] => [KIEL.lon + (east * NM * M) / Math.cos((KIEL.lat * Math.PI) / 180), KIEL.lat + north * NM * M]

let pool: Pool
let app: FastifyInstance
let url: string
let cookie: string
let boatId: string
let token: string
let keyId: string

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

/** The plugin's request, its answer checked against the contract. */
async function boat(method: string, path: string, opts: { body?: unknown; query?: Record<string, string>; key?: string; base?: string } = {}) {
  const res = await fetch(`${opts.base ?? url}/api/v1/boat/${path}?${new URLSearchParams(opts.query ?? (opts.body ? {} : { boatId: BOAT }))}`, {
    method,
    headers: { Authorization: `Bearer ${opts.key ?? token}`, ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
    ...(opts.body ? { body: JSON.stringify(opts.body) } : {}),
  })
  const text = await res.text()
  const result = { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : undefined }
  expectDeclaredResponse(ingestSpec, `/api/v1/boat/${path.replace(/^routes\/.*/, 'routes/{id}')}`, method, result)
  return result
}
const web = (path: string, opts: Partial<Parameters<typeof call>[2]> = {}) => call(url, `/api/v1/boats/{boatId}${path}`, { cookie, ...opts, params: { boatId, ...opts?.params } })
const plan = async (query: Record<string, string> = {}) => (await boat('GET', 'plan', { query: { boatId: BOAT, ...query } })).body
const put = async (id: string, coordinates: number[][], provider: string | null = 'resources-provider') =>
  (await boat('PUT', `routes/${id}`, { body: { boatId: BOAT, provider, coordinates } })).body
const routes = async () => ((await web('/routes')).body as any).routes as any[]
const dashboard = async () => (await web('/dashboard')).body as any
const addRoute = async (...points: number[][]) => {
  const gpx = `<gpx creator="x"><rte>${points.map(([lon, lat]) => `<rtept lat="${lat}" lon="${lon}"/>`).join('')}</rte></gpx>`
  const res = await web('/routes', { method: 'POST', body: gpx, headers: { 'content-type': 'application/gpx+xml' } } as never)
  return (res.body as any).routes[0].route.id as string
}
const course = (over: Record<string, unknown> = {}) => ({
  source: 'signalk', routeId: null, reverse: false, pointIndex: 0, pointTotal: 2, position: { latitude: at(5)[1], longitude: at(5)[0] }, name: 'WP1', distance: 1000, timeToGo: 400, ...over,
})
const report = (c: unknown = null, over: Record<string, unknown> = {}) =>
  boat('PUT', 'course', { body: { boatId: BOAT, control: true, pilotInTrackMode: false, pilotModeUnknown: false, course: c, command: null, ...over } })
const fix = (north: number, minutesAgo = 1) => {
  const [longitude, latitude] = at(north)
  return storeBatch(pool, {
    boatId, apiKeyId: keyId, sentAt: new Date().toISOString(),
    records: [rec(new Date(Date.now() - minutesAgo * 60_000).toISOString(), { 'navigation.position': { latitude, longitude }, 'navigation.speedOverGround': 0 })],
  })
}
const start = (routeId: string, over: Record<string, unknown> = {}) => web('/course', { method: 'POST', body: { routeId, reverse: false, ...over } })

describe('access', () => {
  it('needs the key of this boat', async () => {
    expect((await boat('GET', 'plan', { key: 'tw_wrong' })).status).toBe(401)
    expect((await boat('GET', 'plan', { query: {} })).status).toBe(422)
    for (const [method, path] of [['GET', 'plan'], ['GET', `routes/${randomUUID()}`], ['DELETE', `routes/${randomUUID()}`]] as const) {
      expect((await boat(method, path, { query: { boatId: 'urn:other' } })).status).toBe(403)
    }
    expect((await boat('PUT', 'course', { body: { boatId: 'urn:other', control: true, pilotInTrackMode: false, pilotModeUnknown: false, course: null, command: null } })).status).toBe(403)
    expect((await boat('PUT', `routes/${randomUUID()}`, { body: { boatId: 'urn:other', provider: null, coordinates: [at(0), at(1)] } })).status).toBe(403)
  })

  it('refuses odd requests', async () => {
    expect((await boat('GET', 'plan', { query: { boatId: BOAT, wait: '500' } })).status).toBe(422)
    expect((await boat('GET', 'routes/12')).status).toBe(422)
    expect((await boat('GET', `routes/${randomUUID()}`)).status).toBe(404)
    for (const coordinates of [[at(0)], [at(0), at(0)], [[0, 95], [1, 95]], Array.from({ length: 2000 }, (_, i) => [i % 2, 54])]) {
      expect((await boat('PUT', `routes/${randomUUID()}`, { body: { boatId: BOAT, provider: 'x', coordinates } })).status).toBe(422)
    }
    expect((await boat('PUT', 'course', { body: { boatId: BOAT, control: 'yes' } })).status).toBe(422)
  })
})

describe('routes', () => {
  it("gives the boat Tellwind's routes with their line", async () => {
    await addRoute(at(0), at(5), at(10))
    const p = await plan()
    expect(p).toMatchObject({ deleted: [], destination: null, command: null })
    expect(p.routes).toEqual([{ id: expect.any(String), name: expect.stringMatching(/.+ - .+/), hash: expect.any(String), provider: null }])
    const r = (await boat('GET', `routes/${p.routes[0].id}`)).body
    expect(r.coordinates).toHaveLength(3)
    expect(r.distance / NM).toBeCloseTo(10, 0)
  })

  it('gives the boat a route drawn or changed on the map: another hash and line under the same id', async () => {
    const { route } = (await web('/routes/drawn', { method: 'POST', body: { coordinates: [at(0), at(5)] } } as never)).body as any
    const before = await plan()
    expect(before.routes).toHaveLength(1)
    await web('/routes/{routeId}/line', { method: 'PUT', params: { routeId: route.id }, body: { coordinates: [at(0), at(5), at(9)], updatedAt: route.updatedAt } } as never)
    const after = await plan({ rev: before.rev })
    expect(after.routes[0].id).toBe(before.routes[0].id)
    expect(after.routes[0].hash).not.toBe(before.routes[0].hash)
    expect((await boat('GET', `routes/${after.routes[0].id}`)).body.coordinates).toHaveLength(3)
  })

  it('takes routes from the boat, and their later edits', async () => {
    const id = randomUUID()
    expect(await put(id, [at(0), at(5)])).toEqual({ id, outcome: 'added' })
    expect(await put(id, [at(0), at(5)])).toEqual({ id, outcome: 'unchanged' })
    expect(await put(id, [at(0), at(5), at(6)])).toEqual({ id, outcome: 'updated' })
    expect(await routes()).toMatchObject([{ creator: 'Signal K', source: 'signalk', onBoard: true, pointCount: 3 }])
    expect((await plan()).routes).toMatchObject([{ id, provider: 'resources-provider' }])
  })

  it('stores the same line once: linked to the one on board, or answered with the one that counts', async () => {
    await addRoute(at(0), at(5))
    const [first, second] = [randomUUID(), randomUUID()]
    expect(await put(first, [at(0), at(5)])).toEqual({ id: first, outcome: 'unchanged' })
    expect(await put(second, [at(0), at(5)])).toEqual({ id: first, outcome: 'unchanged' })
    expect(await routes()).toMatchObject([{ onBoard: true, source: 'file' }])
  })

  it('a route deleted in Tellwind is deleted on board and stays away until then', async () => {
    const id = randomUUID()
    await put(id, [at(0), at(5)])
    await web('/routes/{routeId}', { method: 'DELETE', params: { routeId: (await routes())[0].id } } as never)
    expect(await plan()).toMatchObject({ routes: [], deleted: [{ id, provider: 'resources-provider' }] })
    expect(await put(id, [at(0), at(5)])).toEqual({ id, outcome: 'deleted' })
    expect(await routes()).toEqual([])
    expect((await boat('DELETE', `routes/${id}`)).status).toBe(204)
    expect((await plan()).deleted).toEqual([])
    expect((await put(id, [at(0), at(5)])).outcome).toBe('added') // made again on board
  })

  it("Tellwind's own deleted route never comes back, and needs no confirmation", async () => {
    const routeId = await addRoute(at(0), at(5))
    const { id } = (await plan()).routes[0]
    await web('/routes/{routeId}', { method: 'DELETE', params: { routeId } } as never)
    expect(await plan()).toMatchObject({ routes: [], deleted: [] })
    expect((await put(id, [at(0), at(5)], null)).outcome).toBe('deleted')
  })

  it('deleted on board: gone here too, with its destination; clearing a boat deletes nothing on board', async () => {
    await fix(0)
    await addRoute(at(0), at(10))
    const { id } = (await plan()).routes[0]
    await web('/destination', { method: 'PUT', body: { routeId: (await routes())[0].id, reverse: false } })
    await boat('DELETE', `routes/${id}`)
    expect(await routes()).toEqual([])
    expect((await dashboard()).destination).toBeNull()
    await put(randomUUID(), [at(0), at(5)])
    await clearBoatData(pool, boatId)
    expect(await plan()).toMatchObject({ routes: [], deleted: [] })
  })
})

describe('waiting for a change', () => {
  it('204 when nothing changes, the new plan as soon as something does', async () => {
    const { rev } = await plan()
    expect((await boat('GET', 'plan', { query: { boatId: BOAT, rev } })).status).toBe(204)
    expect((await boat('GET', 'plan', { query: { boatId: BOAT, rev, wait: '1' } })).status).toBe(204)
    const waiting = plan({ rev, wait: '20' })
    await expect.poll(() => app.live.subscriberCount(boatId)).toBe(1)
    await addRoute(at(0), at(5))
    expect((await waiting).routes).toHaveLength(1)
    await expect.poll(() => app.live.subscriberCount(boatId)).toBe(0)
  })

  it('a record alone does not end the wait; the server shutting down does', async () => {
    const other = await startServer(pool)
    const { rev } = await plan()
    let done = false
    const waiting = boat('GET', 'plan', { query: { boatId: BOAT, rev, wait: '20' }, base: other.url }).then((r) => ((done = true), r))
    await expect.poll(() => other.app.live.subscriberCount(boatId)).toBe(1)
    await fix(0)
    other.app.live.notify(boatId)
    await other.app.live.settled()
    expect(done).toBe(false)
    await other.app.close()
    expect((await waiting).status).toBe(204)
  })
})

describe('course', () => {
  let routeId: string
  let id: string
  beforeEach(async () => {
    await fix(0)
    routeId = await addRoute(at(0), at(5), at(10))
    id = (await plan()).routes[0].id
  })

  it('a route started on board becomes the destination, once', async () => {
    expect((await dashboard()).course).toBeNull()
    await report(course({ routeId: id, pointTotal: 3 }))
    let d = await dashboard()
    expect(d.destination).toMatchObject({ routeId, reverse: false })
    expect(d.course).toMatchObject({ control: true, reachable: true, pending: null, problem: null, following: { source: 'signalk', routeId, point: 1, pointTotal: 3, distance: 1000 } })
    // removed in Tellwind while the course goes on to its next waypoint: stays removed
    await web('/destination', { method: 'DELETE' })
    await report(course({ routeId: id, pointIndex: 1, pointTotal: 3 }))
    d = await dashboard()
    expect(d.destination).toBeNull()
    expect(d.course.following.point).toBe(2)
  })

  it('stopping it on board keeps the destination; another course changes nothing', async () => {
    await report(course({ routeId: id }))
    await report(null)
    expect((await dashboard()).destination).toMatchObject({ routeId })
    await report(course({ source: 'plotter', pointIndex: null, pointTotal: null }))
    const d = await dashboard()
    expect(d.destination).toMatchObject({ routeId })
    expect(d.course.following).toMatchObject({ source: 'plotter', routeId: null })
  })

  it('old numbers are not shown', async () => {
    await report(course({ routeId: id }))
    await pool.query(`UPDATE boat_course SET reported_at = now() - interval '6 minutes', seen_at = now() - interval '6 minutes'`)
    expect((await dashboard()).course).toMatchObject({ reachable: false, following: { distance: null, timeToGo: null, position: null } })
  })

  it('a start reaches the waiting plugin and its answer the dashboard', async () => {
    await report()
    const { rev } = await plan()
    const waiting = plan({ rev, wait: '20' })
    await expect.poll(() => app.live.subscriberCount(boatId)).toBe(1)
    expect((await start(routeId)).status).toBe(202)
    const { command } = await waiting
    expect(command).toMatchObject({ action: 'start', routeId: id, reverse: false, replace: false, along: expect.closeTo(0, -2) })
    expect(command.expiresInSeconds).toBeGreaterThan(100)
    expect((await dashboard()).course.pending).toBe('start')
    await report(null, { command: { id: command.id, result: 'plotter_course' } })
    expect((await plan()).command).toBeNull()
    expect((await dashboard()).course).toMatchObject({ pending: null, problem: 'plotter_course' })
    await report(null)
    expect((await dashboard()).course.problem).toBe('plotter_course') // nothing changed on board
    await report(course({ routeId: null }))
    expect((await dashboard()).course.problem).toBeNull() // the instruments follow something now
    await report(null)
    expect((await web('/course', { method: 'DELETE' })).status).toBe(202)
    expect((await plan()).command).toMatchObject({ action: 'stop' })
  })

  it('a command is void after two minutes', async () => {
    await report()
    await start(routeId)
    await pool.query(`UPDATE boat_course SET command_at = now() - interval '121 seconds'`)
    expect((await plan()).command).toBeNull()
    expect((await dashboard()).course).toMatchObject({ pending: null, problem: 'expired' })
  })

  it('refused at once: switched off, out of reach, pilot in Track mode, plotter course, unknown route', async () => {
    expect((await start(routeId)).status).toBe(409)
    await report(null, { control: false })
    expect((await start(routeId)).status).toBe(409)
    await report(null, { pilotInTrackMode: true })
    expect((await start(routeId)).status).toBe(409)
    expect((await web('/course', { method: 'DELETE' })).status).toBe(409)
    await report(course({ source: 'plotter' }))
    expect((await start(routeId, { replace: true })).status).toBe(409)
    await report()
    expect((await start('999999')).status).toBe(404)
    expect((await web('/course', { method: 'POST', body: { routeId } })).status).toBe(400)
    await pool.query(`UPDATE boat_course SET seen_at = now() - interval '5 minutes'`)
    expect((await start(routeId)).status).toBe(409)
    expect((await plan()).command).toBeNull()
  })

  it("the pilot's mode unknown on the boat: no start, and the dashboard knows; stopping is possible", async () => {
    await report(null, { pilotModeUnknown: true })
    const res = await start(routeId)
    expect(res.status).toBe(409)
    expect((await dashboard()).course).toMatchObject({ pilotModeUnknown: true, pending: null })
    await report(course({}), { pilotModeUnknown: true })
    expect((await web('/course', { method: 'DELETE' })).status).toBe(202)
  })

  it('share pages show nothing of it', async () => {
    await report(course({ routeId: id, name: 'SECRET' }))
    const tripId = await createTrip(pool, boatId, { title: 'Now', start: new Date(Date.now() - 3_600_000).toISOString(), end: new Date(Date.now() + 3_600_000).toISOString() })
    const share = await createShare(pool, boatId, { tripId }, null)
    const res = await fetch(`${url}/api/v1/shared/${share.token}`)
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).not.toContain('SECRET')
    expect(JSON.parse(text)).not.toHaveProperty('course')
  })
})
