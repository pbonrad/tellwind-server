import type { FastifyInstance } from 'fastify'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { apiSpec } from '../src/contract.ts'
import type { Pool } from '../src/db.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import type { WeatherProvider } from '../src/openweathermap.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { call, EventStream, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { postIngest, startServer } from './helpers/server.ts'
import { voyage, type VoyageRecord } from './helpers/voyage.ts'

const BOAT = 'urn:mrn:signalk:uuid:bbbbbbbb-0000-0000-0000-000000000001'
const MIN = 60_000

const schemas: Record<string, ReturnType<typeof apiSpec.compile>> = {
  dashboard: apiSpec.compile({ $ref: '#/components/schemas/Dashboard' }),
  status: apiSpec.compile({ $ref: '#/components/schemas/Status' }),
  latest: apiSpec.compile({ $ref: '#/components/schemas/Latest' }),
  weather: apiSpec.compile({ oneOf: [{ type: 'null' }, { $ref: '#/components/schemas/WeatherObservation' }] }),
  track: apiSpec.compile({ oneOf: [{ type: 'null' }, { $ref: '#/components/schemas/Track' }] }),
}

/** Next event of that name, checked against its schema in contract/api.yaml. */
async function expectEvent(stream: EventStream, name: string): Promise<any> {
  const e = await stream.next(name)
  const validate = schemas[name]!
  expect(validate(e.data), `${name}: ${JSON.stringify(validate.errors)}`).toBe(true)
  return e.data
}

let pool: Pool
let app: FastifyInstance
let url: string
let cookie: string
let boatId: string
let token: string
const streams: EventStream[] = []

const quiet = { info() {}, warn() {}, error() {}, debug() {} }
const weather: WeatherProvider = { current: async () => ({ dt: 1780300000, main: { temp: 288 } }) }

async function open(id = boatId, c: string | undefined = cookie): Promise<EventStream> {
  const s = await EventStream.open(`${url}/api/v1/boats/${id}/events`, c)
  streams.push(s)
  return s
}

const ingest = (records: VoyageRecord[]) =>
  postIngest(url, { schemaVersion: 2, boatId: BOAT, sentAt: new Date().toISOString(), records }, { token })

beforeAll(async () => {
  pool = await testPool()
})

beforeEach(async () => {
  await resetData(pool)
  boatId = (await upsertBoat(pool, BOAT, 'Blue Haven')).id
  token = (await createKey(pool, BOAT)).token
  const server = await startServer(pool, {}, false, undefined, { live: { debounceMs: 20, pingMs: 100 } })
  app = server.app
  url = server.url
  cookie = await login(url, pool)
})

afterEach(async () => {
  await Promise.all(streams.splice(0).map((s) => s.close()))
  await app.close()
})

describe('live dashboard (Server-Sent Events)', () => {
  it('sends the full dashboard on connect', async () => {
    const stream = await open()
    expect(stream.status).toBe(200)
    const d = await expectEvent(stream, 'dashboard')
    expect(d).toMatchObject({ boat: { id: boatId, name: 'Blue Haven' }, status: { state: 'offline' }, latest: null, track: null })
  })

  it('pushes a newer snapshot: position and values, and the status', async () => {
    const stream = await open()
    await stream.next('dashboard')
    const { records } = voyage('2026-06-01T08:00:00.000Z', [{ sail: 10, knots: 5, bearing: 0 }])
    await ingest(records)

    const latest = await expectEvent(stream, 'latest')
    expect(latest.ts).toBe(records[records.length - 1]!.ts)
    expect(latest.position.latitude).toBeCloseTo((records[2]!.values['navigation.position'] as any).latitude, 9)
    const status = await expectEvent(stream, 'status')
    expect(status.state).toBe('sailing')
  })

  it('does not push "latest" for late, older snapshots (catch-up)', async () => {
    const { records } = voyage('2026-06-01T08:00:00.000Z', [{ stay: 30 }])
    await ingest(records.slice(-1))
    const stream = await open()
    await stream.next('dashboard')

    await ingest(records.slice(0, 3)) // older than what the dashboard shows
    await app.live.settled()
    await new Promise((r) => setTimeout(r, 100))
    expect(stream.drain().map((e) => e.event)).not.toContain('latest')
  })

  it('combines a burst of uploads into few events', async () => {
    const stream = await open()
    await stream.next('dashboard')
    const { records } = voyage('2026-06-01T08:00:00.000Z', [{ sail: 100, knots: 5, bearing: 0 }])
    await Promise.all(records.map((r) => ingest([r])))
    await app.live.settled()
    await new Promise((r) => setTimeout(r, 100))
    const latest = stream.drain().filter((e) => e.event === 'latest')
    expect(latest.length).toBeGreaterThan(0)
    expect(latest.length).toBeLessThan(records.length / 2)
    expect((latest[latest.length - 1]!.data as any).ts).toBe(records[records.length - 1]!.ts)
  })

  it('pushes track and weather changes made by the background worker', async () => {
    const worker = new BackgroundWorker({ pool, log: quiet, weather, onRun: () => app.live.notifyAll() })
    const stream = await open()
    await stream.next('dashboard')

    // recent times: "ended" is judged against the real clock
    const start = new Date(Math.floor(Date.now() / MIN) * MIN - 90 * MIN).toISOString()
    const { records } = voyage(start, [{ stay: 10 }, { sail: 60, knots: 5, bearing: 0 }])
    await ingest(records)
    await worker.runOnce(new Date(Date.parse(records[records.length - 1]!.ts) + MIN))

    const track = await expectEvent(stream, 'track')
    expect(track.ended).toBe(false) // still under way
    const w = await expectEvent(stream, 'weather')
    expect(w.temperature).toBe(288)

    // the track grows with the next snapshots
    const more = voyage(new Date(Date.parse(records[records.length - 1]!.ts) + 5 * MIN).toISOString(), [{ sail: 15, knots: 5, bearing: 0 }], {
      from: (() => {
        const p = records[records.length - 1]!.values['navigation.position'] as any
        return { lat: p.latitude, lon: p.longitude }
      })(),
    }).records
    await ingest(more)
    await worker.runOnce(new Date(Date.parse(more[more.length - 1]!.ts) + MIN))
    const grown = await expectEvent(stream, 'track')
    expect(grown.id).toBe(track.id)
    expect(grown.distance).toBeGreaterThan(track.distance)
  })

  it('pushes "offline" when the boat stops uploading', async () => {
    await ingest(voyage('2026-06-01T08:00:00.000Z', [{ stay: 5 }]).records)
    const stream = await open()
    expect((await stream.next('dashboard')).data).toMatchObject({ status: { state: 'moored' } })

    await pool.query("UPDATE ingest_batches SET received_at = now() - interval '2 hours'")
    app.live.notifyAll() // what the 30-second timer does
    expect((await expectEvent(stream, 'status')).state).toBe('offline')
  })

  it('serves several dashboards and forgets closed ones', async () => {
    const a = await open()
    const b = await open()
    await a.next('dashboard')
    await b.next('dashboard')
    expect(app.live.subscriberCount(boatId)).toBe(2)
    await ingest(voyage('2026-06-01T08:00:00.000Z', [{ stay: 5 }]).records)
    await a.next('latest')
    await b.next('latest')
    await a.close()
    await expect.poll(() => app.live.subscriberCount(boatId)).toBe(1)
  })

  it('needs a session and a known boat', async () => {
    expect((await call(url, '/api/v1/boats/{boatId}/events', { params: { boatId } })).status).toBe(401)
    expect((await call(url, '/api/v1/boats/{boatId}/events', { cookie, params: { boatId: '999' } })).status).toBe(404)
  })

  it('ends the stream after logout', async () => {
    const stream = await open()
    await stream.next('dashboard')
    await call(url, '/api/v1/session', { method: 'DELETE', cookie })
    await stream.closed()
  })

  it('ends open streams when the server shuts down', async () => {
    const stream = await open()
    await stream.next('dashboard')
    const started = Date.now()
    await app.close()
    await stream.closed()
    expect(Date.now() - started).toBeLessThan(2000)
    // restart for afterEach
    const server = await startServer(pool)
    app = server.app
  })
})
