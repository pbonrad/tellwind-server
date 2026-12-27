import { readFileSync } from 'node:fs'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { currentMap, type CurrentMapSource } from '../src/currents/map.ts'
import type { CurrentForecast } from '../src/currents/forecast.ts'
import type { Flow } from '../src/currents/grid.ts'
import type { Pool } from '../src/db.ts'
import { upsertBoat } from '../src/keys.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const FROM = Math.ceil(Date.now() / HOUR) * HOUR
const BOAT = 'urn:mrn:signalk:uuid:c0a80101-0000-4000-8000-0000000000ab'

interface Answer {
  start: string
  stepSeconds: number
  pending: boolean
  places: { position: { latitude: number }; east: (number | null)[]; north: (number | null)[]; forecast: { from: string; to: string } | null }[]
}

describe('current arrows on the map', () => {
  let pool: Pool
  let url: string
  let bare: string
  let cookie: string
  let boatId: string
  let asked: number[] = []
  const servers: FastifyInstance[] = []
  /** By latitude: 53.1 strong, 53.2 weak but for the hours after the day, 53.3 stronger, 53.4 unknown. */
  const speed = (lat: number, t: number): number | null => (lat === 53.1 ? 1 : lat === 53.2 ? (t > FROM + DAY ? 2 : 0.2) : lat === 53.3 ? 1.234 : null)
  const source: CurrentMapSource = {
    places: async (_area, parts) => {
      asked.push(parts)
      return { places: [53.1, 53.2, 53.3, 53.4].map((lat) => ({ lat, lon: 5 })), pending: true }
    },
    flows: async (lat, _lon, times) => ({ flows: times.map((t): Flow | null => { const v = speed(lat, t); return v === null ? null : [v, 0] }), forecast: { from: FROM - DAY, to: FROM + DAY } }),
  }

  beforeAll(async () => {
    pool = await testPool()
    const [a, b] = [await startServer(pool, {}, false, undefined, { currentMap: source }), await startServer(pool)]
    servers.push(a.app, b.app)
    ;[url, bare] = [a.url, b.url]
  })
  beforeEach(async () => {
    asked = []
    await resetData(pool)
    boatId = (await upsertBoat(pool, BOAT)).id
    cookie = await login(url, pool)
  })
  afterAll(async () => {
    await Promise.all(servers.map((s) => s.close()))
    await pool.end()
  })

  const day = { from: new Date(FROM).toISOString(), to: new Date(FROM + DAY).toISOString() }
  const box = { west: '5', south: '53', east: '5.6', north: '53.4', zoom: '9.4', ...day }
  const list = (query: Record<string, string> = {}, base = url) => call(base, '/api/v1/boats/{boatId}/currents', { cookie, params: { boatId }, query: { ...box, ...query } })
  const place = (query: Record<string, string> = {}) => call(url, '/api/v1/boats/{boatId}/currents/place', { cookie, params: { boatId }, query: { lat: '53.1', lon: '5', ...day, ...query } })

  it('the strongest first, none where it stays weak that day; the hours around the day too', async () => {
    const res = await list()
    expect(res.status).toBe(200)
    const body = res.body as Answer
    expect(body.places.map((p) => p.position.latitude)).toEqual([53.3, 53.1])
    expect([Date.parse(body.start), body.stepSeconds, body.pending]).toEqual([FROM - 7 * HOUR, 3600, true])
    expect(body.places[0]!.east).toHaveLength(39)
    expect([body.places[0]!.east[0], body.places[0]!.north[0]]).toEqual([1.23, 0])
    await list({ zoom: '11', west: '5', east: '5.6', south: '53', north: '53.4' })
    await list({ zoom: '16', west: '5', east: '5.1', south: '53', north: '53.1' })
    expect(asked).toEqual([2, 8, 16])
    expect((await list({}, bare)).body).toMatchObject({ places: [], pending: false })
  })
  it('one place’s day every 10 minutes', async () => {
    const res = await place()
    expect(res.status).toBe(200)
    const body = res.body as { start: string; stepSeconds: number; place: Answer['places'][0] }
    expect([Date.parse(body.start), body.stepSeconds, body.place.east.length]).toEqual([FROM - 7 * HOUR, 600, 38 * 6 + 1])
  })
  it('refuses areas and days too large, and other boats', async () => {
    const bad: Record<string, string>[] = [{ zoom: '7.9' }, { zoom: '13' }, { west: '6' }, { from: new Date(FROM - 5 * DAY).toISOString() }, { to: new Date(FROM + 2 * DAY).toISOString() }]
    for (const q of bad) expect((await list(q)).status, JSON.stringify(q)).toBe(400)
    expect((await place({ from: day.to, to: day.from })).status).toBe(400)
    expect((await call(url, '/api/v1/boats/{boatId}/currents', { cookie, params: { boatId: '999999' }, query: box })).status).toBe(404)
    expect((await call(url, '/api/v1/boats/{boatId}/currents', { params: { boatId }, query: box })).status).toBe(401)
  })
  it('the forecast, then the tide alone; nothing where the model has no water', async () => {
    const span = { from: FROM, to: FROM + HOUR }
    const forecast = (at: unknown) => ({ at: async () => at, span: async () => span }) as unknown as CurrentForecast
    const constants = { at: async (_a: number, _b: number, times: number[]) => times.map((t): Flow => [t === FROM ? 5 : 9, 0]) }
    const times = [FROM, FROM + HOUR, FROM + 2 * HOUR]
    expect(await currentMap(forecast([null, [1, 0], null]), constants).flows(53, 5, times)).toEqual({ flows: [[5, 0], [1, 0], [9, 0]], forecast: span })
    expect(await currentMap(forecast([[1, 0], null, null]), { at: async () => null }).flows(53, 5, times)).toEqual({ flows: [[1, 0], null, null], forecast: span })
    expect(await currentMap(forecast('dry'), constants).flows(53, 5, times)).toEqual({ flows: [null, null, null], forecast: null })
  })
  it('migration 0071: currents stored with older tracks are asked for again where the constants reach', async () => {
    const add = (ts: string, lat: number, lon: number, drift: number | null) =>
      pool.query(
        `INSERT INTO weather_observations (boat_id, record_ts, observed_at, position, current_drift, data, source, kind, marine_checked_at)
         VALUES ($1, $2, $2, ST_SetSRID(ST_MakePoint($4, $3), 4326)::geography, $5, '{}', 'open-meteo', 'live', now())`,
        [boatId, ts, lat, lon, drift],
      )
    await add('2026-06-01T10:00Z', 53.2, 5.2, 0.3)
    await add('2026-06-01T11:00Z', 51.6, 3.8, 0.3)
    await add('2026-06-01T12:00Z', 54.5, 10.2, 0.3)
    await add('2026-06-01T13:00Z', 53.2, 5.2, null)
    await pool.query(readFileSync(new URL('../migrations/0071_currents_again.sql', import.meta.url), 'utf8'))
    const { rows } = await pool.query('SELECT marine_checked_at IS NULL AS again FROM weather_observations ORDER BY record_ts')
    expect(rows.map((r) => r.again)).toEqual([true, true, false, false])
  })
})
