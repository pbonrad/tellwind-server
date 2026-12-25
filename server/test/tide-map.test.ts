import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool } from '../src/db.ts'
import { upsertBoat } from '../src/keys.ts'
import { correctionFor, lowWaterAt } from '../src/seascape/datum.ts'
import { TideGauges } from '../src/tides/gauges.ts'
import { WaterLevels } from '../src/tides/levels.ts'
import { clearTurns } from '../src/tides/map.ts'
import { resetData, testPool } from './helpers/db.ts'
import { call, login } from './helpers/api.ts'
import { startServer } from './helpers/server.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const M2 = 12.42 * HOUR
const NOW = Math.ceil(Date.now() / HOUR) * HOUR
const BOAT = 'urn:mrn:signalk:uuid:c0a80101-0000-4000-8000-0000000000aa'
const AT = { lat: 53.175, lon: 5.41 }
const LOW = correctionFor(lowWaterAt(AT.lat, AT.lon), false)!.cm / 100
/** ±1 m, high water at NOW + 3 hours. */
const tide = (t: number) => Math.cos((2 * Math.PI * (t - NOW - 3 * HOUR)) / M2)

describe('tide gauges on the map', () => {
  let pool: Pool
  let bare: Awaited<ReturnType<typeof startServer>>
  let url: string
  let cookie: string
  let boatId: string
  let down = false
  const stations = [
    { id: 'ticon/harlingen-a', name: 'Harlingen', latitude: AT.lat, longitude: AT.lon },
    { id: 'ticon/harlingen-b', name: 'Harlingen', latitude: AT.lat + 0.01, longitude: AT.lon },
    { id: 'ticon/other', name: 'Kornwerderzand', latitude: 53.08, longitude: 5.33 },
    { id: 'ticon/lake', name: 'No tide', latitude: 53.1, longitude: 5.5, range: 0.2 },
    { id: 'ticon/far', name: 'Far', latitude: 53.9, longitude: 5.41 },
  ]
  const answer = (async (input: string | URL) => {
    if (down) return new Response('', { status: 503 })
    const u = new URL(String(input))
    if (u.pathname.endsWith('/stations')) return Response.json(stations.map(({ range, ...s }) => ({ ...s, predictions: true, astronomical_bounds: { lat: 0, hat: range ?? 2.8 } })))
    const [from, to] = [Date.parse(u.searchParams.get('start')!), Date.parse(u.searchParams.get('end')!)]
    return Response.json({ timeline: Array.from({ length: (to - from) / 600_000 + 1 }, (_, i) => ({ time: new Date(from + i * 600_000).toISOString(), level: tide(from + i * 600_000) })) })
  }) as typeof fetch
  /** 0.4 m less water than usual, until 7 days ahead. */
  const model = {
    seaLevels: async (_lat: number, _lon: number, from: Date, to: Date) => {
      const times = Array.from({ length: (to.getTime() - from.getTime()) / HOUR + 1 }, (_, i) => new Date(from.getTime() + i * HOUR))
      return { times, levels: times.map((t) => (t.getTime() > NOW + 7 * DAY ? null : t.getTime() >= NOW - 2 * DAY ? -0.4 : 0)) }
    },
  }
  const servers: FastifyInstance[] = []
  const start = async () => {
    const gauges = new TideGauges({ pool, url: 'https://tides.test', fetch: answer })
    const levels = new WaterLevels({ pool, gauges, model })
    const server = await startServer(pool, {}, false, undefined, { tideMap: { gauges, wind: levels.wind.bind(levels) } })
    servers.push(server.app)
    return server
  }

  beforeAll(async () => {
    pool = await testPool()
    bare = await startServer(pool)
    servers.push(bare.app)
  })
  beforeEach(async () => {
    down = false
    await resetData(pool)
    boatId = (await upsertBoat(pool, BOAT)).id
    ;({ url } = await start())
    cookie = await login(url, pool)
  })
  afterAll(async () => {
    await Promise.all(servers.map((s) => s.close()))
    await pool.end()
  })

  const box = { west: '5', south: '53', east: '5.6', north: '53.4' }
  const list = (query: Record<string, string> = box, base = url) => call(base, '/api/v1/boats/{boatId}/tides', { cookie, params: { boatId }, query })
  const curve = (query: Record<string, string> = {}) =>
    call(url, '/api/v1/boats/{boatId}/tides/gauge', {
      cookie,
      params: { boatId },
      query: { id: 'ticon/harlingen-a', lat: String(AT.lat), lon: String(AT.lon), from: new Date(NOW).toISOString(), to: new Date(NOW + DAY).toISOString(), ...query },
    })

  it('those in the area with a tide, one per harbour, at the moment asked for', async () => {
    const res = await list({ ...box, at: new Date(NOW).toISOString() })
    expect(res.status).toBe(200)
    const { gauges } = res.body as { gauges: { name: string; id: string; level: number; trend: string }[] }
    expect(gauges.map((g) => g.name).sort()).toEqual(['Harlingen', 'Kornwerderzand'])
    const here = gauges.find((g) => g.name === 'Harlingen')!
    expect(here).toMatchObject({ id: 'ticon/harlingen-a', trend: 'rising' })
    expect(here.level).toBeCloseTo((tide(NOW) + LOW) / 2.8, 1)
    const later = (await list({ ...box, at: new Date(NOW + 4 * HOUR).toISOString() })).body as typeof res.body & { gauges: { trend: string }[] }
    expect(later.gauges[0]!.trend).toBe('falling')
  })

  it('a day of one: above the lowest tide, with the wind, and the next turns', async () => {
    const res = await curve()
    expect(res.status).toBe(200)
    const c = res.body as { start: string; heights: number[]; turns: { kind: string; ts: string; height: number }[]; wind: boolean }
    const i = (NOW - Date.parse(c.start)) / 600_000
    expect(c.heights[i]).toBeCloseTo(tide(NOW) + LOW - 0.4, 1)
    expect(c.wind).toBe(true)
    expect(c.turns[0]).toMatchObject({ kind: 'high' })
    expect(Math.abs(Date.parse(c.turns[0]!.ts) - NOW - 3 * HOUR)).toBeLessThan(5 * 60_000)
    expect(c.turns[0]!.height).toBeCloseTo(1 + LOW - 0.4, 1)
    // one after the day's end, for a moment late in it
    expect(Date.parse(c.turns.at(-1)!.ts)).toBeGreaterThan(NOW + DAY)
  })

  it('no step where the wind forecast ends, and the tide alone after it', async () => {
    const day = async (n: number) => (await curve({ from: new Date(NOW + n * DAY).toISOString(), to: new Date(NOW + (n + 1) * DAY).toISOString() })).body as { heights: number[]; wind: boolean }
    for (const n of [5, 6, 7]) {
      const { heights } = await day(n)
      for (let i = 1; i < heights.length; i++) expect(Math.abs(heights[i]! - heights[i - 1]!)).toBeLessThan(0.12)
    }
    expect((await day(20)).wind).toBe(false)
  })

  it('refuses what makes no sense; strangers; no gauges, none of them', async () => {
    for (const q of [{ ...box, east: '5' }, { ...box, east: '20' }, { ...box, west: '' }, { ...box, at: 'x' }, { ...box, at: new Date(NOW + 90 * DAY).toISOString() }]) expect((await list(q)).status).toBe(400)
    expect((await curve({ to: new Date(NOW + 2 * DAY).toISOString() })).status).toBe(400)
    expect((await curve({ id: 'ticon/none' })).status).toBe(404)
    expect((await curve({ id: 'ticon/lake', lat: '53.1', lon: '5.5' })).status).toBe(404)
    const other = await upsertBoat(pool, `${BOAT}ff`)
    expect((await call(url, '/api/v1/boats/{boatId}/tides', { cookie, params: { boatId: other.id }, query: box })).status).toBe(404)
    expect((await call(url, '/api/v1/boats/{boatId}/tides', { params: { boatId }, query: box })).status).toBe(401)
    expect((await list(box, bare.url)).body).toEqual({ gauges: [] })
  })

  it('503 while the gauges are out of reach', async () => {
    down = true
    expect((await list()).status).toBe(503)
    expect((await curve()).status).toBe(503)
  })

  it('leaves out turns that are none', () => {
    const turn = (kind: 'high' | 'low', height: number) => ({ kind, height, ts: '' })
    expect(clearTurns([turn('low', 0.5), turn('high', 3), turn('low', 2.98), turn('high', 3.01), turn('low', 0.6)]).map((t) => t.height)).toEqual([0.5, 3.01, 0.6])
    // the Solent's double high water stays
    expect(clearTurns([turn('high', 3), turn('low', 2.8), turn('high', 3.1)])).toHaveLength(3)
  })
})
