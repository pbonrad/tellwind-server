import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { SimulatedWeather } from '../src/sim/fake-weather.ts'
import { KIEL } from '../src/sim/voyage.ts'
import { KNOT } from '../src/tracks/params.ts'
import { statusText, widgetStatus, type WidgetStatusDto } from '../src/widget/status.ts'
import { WeatherNow } from '../src/weather/now.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { call, login, USER } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'
import { rec } from './helpers/voyage.ts'

const BOAT = 'urn:mrn:signalk:uuid:dddddddd-0000-0000-0000-0000000000f0'
const MIN = 60_000
const geocoder = { reverse: async () => ({ place: { name: 'Kiel', country: 'DE' }, raw: {} }) }

describe('boat status for the widget', () => {
  let pool: Pool
  let app: FastifyInstance
  let url: string
  let cookie: string
  let boatId: string
  let apiKeyId: string
  let plugin: string
  const sim = new SimulatedWeather()
  let weatherFails = false
  const weather = {
    current: (lat: number, lon: number) => (weatherFails ? Promise.reject(new Error('down')) : sim.current(lat, lon)),
    forecast: (lat: number, lon: number) => sim.forecast(lat, lon),
  }

  beforeAll(async () => {
    pool = await testPool()
    const server = await startServer(pool)
    app = server.app
    url = server.url
  })
  afterAll(async () => {
    await app.close()
    await pool.end()
  })
  beforeEach(async () => {
    weatherFails = false
    await resetData(pool)
    boatId = (await upsertBoat(pool, BOAT)).id
    await pool.query("UPDATE boats SET name = 'Blue Haven' WHERE id = $1", [boatId])
    const created = await createKey(pool, BOAT)
    apiKeyId = created.key.id
    plugin = created.token
    cookie = await login(url, pool)
  })

  const key = (method = 'GET', name = 'widget') => call(url, `/api/v1/boats/{boatId}/${name}-key`, { cookie, method, params: { boatId } })
  const newKey = async (name = 'widget') => ((await key('POST', name)).body as { token: string }).token
  const status = (token?: string, format?: 'text') =>
    call(url, '/api/v1/boat-status', { ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}), ...(format ? { query: { format } } : {}) })
  const build = (now = new Date()) => widgetStatus(pool, boatId, { weatherNow: new WeatherNow(weather), geocoder, now })

  /** Two records, the newest `minutesAgo` before now, sailing north at `knots` from Kiel. */
  const send = async (knots: number, values: Record<string, unknown> = {}, minutesAgo = 1) => {
    const at = (i: number) => {
      const ts = new Date(Date.now() - (minutesAgo + 5 * (1 - i)) * MIN)
      ts.setUTCMilliseconds(0)
      return rec(ts.toISOString(), {
        'navigation.position': { latitude: KIEL.lat + (i * knots * 5) / 60 / 60, longitude: KIEL.lon },
        'navigation.speedOverGround': knots * KNOT,
        ...values,
      })
    }
    await storeBatch(pool, { boatId, apiKeyId, sentAt: new Date().toISOString(), records: [at(0), at(1)] })
  }

  it('moored: place, wind and what is coming; the house battery', async () => {
    await send(0, { 'electrical.batteries.house.voltage': 12.7, 'electrical.batteries.house.capacity.stateOfCharge': 0.82, 'electrical.batteries.starter.voltage': 12.6 })
    const s = await build()
    expect(s).toMatchObject({ boat: 'Blue Haven', state: 'moored', home: false, title: 'Moored in Kiel', last: null, passage: null })
    expect(s.wind).toMatchObject({ speed: expect.any(Number), direction: expect.stringMatching(/^[NESW]{1,2}$/) })
    expect(s.sky).toEqual({ icon: expect.stringMatching(/^\d\d[dn]$/), text: expect.stringMatching(/./) })
    expect(s.forecast).toHaveLength(8)
    expect(s.peak!.gust).toBe(`${Math.max(...s.forecast.map((f) => f.gust!))} kn`)
    expect(s.battery).toEqual({ name: 'House battery', text: '82 % · 12.7 V', low: false })
    expect(statusText(s)).toMatch(/^Blue Haven: moored in Kiel\. Wind [NESW]+ \d+ kn, gusts up to \d+ kn .*Data from 1 minute ago\.$/)
  })

  it('a low battery comes first, whichever it is, and the owner’s gust limit warns', async () => {
    await send(0, { 'electrical.batteries.house.voltage': 12.7, 'electrical.batteries.starter.voltage': 11.5 })
    await pool.query(`UPDATE boats SET weather_alert = '{"gustKn": 1, "thunder": false}' WHERE id = $1`, [boatId])
    const s = await build()
    expect(s.battery).toEqual({ name: 'Starter battery', text: '11.5 V', low: true })
    expect(s.warnings.map((w) => w.kind)).toEqual(['battery', 'gusts'])
    expect(s.warnings[0]).toEqual({ kind: 'battery', text: 'Starter battery low: 11.5 V', short: 'Starter battery low', at: null })
    expect(s.warnings[1]!.text).toMatch(/^Strong gusts: \d+ kn$/)
    expect(statusText(s)).toContain('Starter battery low: 11.5 V.')
  })

  it('strong gusts still rising after 12 h: the warning names the strongest within 24 h, moored the one in the chart', async () => {
    const now = new Date()
    const rising = {
      ...weather,
      forecast: async (lat: number, lon: number) => {
        const f = await sim.forecast(lat, lon)
        const ahead = (at: Date) => Math.max(0, Math.ceil((at.getTime() - now.getTime()) / 3600_000)) // the current hour: 0
        return { ...f, hours: f.hours.map((h) => ({ ...h, windGust: (30 + Math.min(ahead(h.observedAt), 16) / 2) * KNOT })) }
      },
    }
    const gusts = async () => {
      const s = await widgetStatus(pool, boatId, { weatherNow: new WeatherNow(rising), geocoder, now })
      return { peak: s.peak!, warning: s.warnings.find((w) => w.kind === 'gusts')! }
    }
    const hoursAhead = (ts: string | null) => (Date.parse(ts!) - now.getTime()) / 3600_000

    await send(0)
    const moored = await gusts()
    expect(moored.peak.gust).toBe('38 kn')
    expect(hoursAhead(moored.peak.ts)).toBeGreaterThan(12)
    expect(moored.warning).toMatchObject({ text: 'Strong gusts: 38 kn', at: moored.peak.ts })

    await resetData(pool)
    boatId = (await upsertBoat(pool, BOAT)).id
    apiKeyId = (await createKey(pool, BOAT)).key.id
    await send(6)
    const sailing = await gusts()
    expect(hoursAhead(sailing.warning.at)).toBeGreaterThan(12)
    expect(hoursAhead(sailing.warning.at)).toBeLessThanOrEqual(24)
    expect(sailing.warning.text).toBe('Strong gusts: 38 kn')
  })

  it('under way: the wind measured on board; with a destination the way to go and the ETA', async () => {
    await send(6, { 'environment.wind.speedTrue': 10 * KNOT, 'environment.wind.directionTrue': (225 * Math.PI) / 180 })
    let s = await build()
    expect(s).toMatchObject({ state: 'sailing', title: 'Sailing', wind: { speed: 10, from: 225, direction: 'SW' } })
    expect(s.passage).toMatchObject({ speed: '6.0 kn', destination: null, toGo: null, eta: null, progress: null })

    const gpx = `<gpx creator="x"><rte><rtept lat="${KIEL.lat}" lon="${KIEL.lon}"/><rtept lat="${KIEL.lat + 10 / 60}" lon="${KIEL.lon}"/></rte></gpx>`
    const added = await call(url, '/api/v1/boats/{boatId}/routes', { cookie, method: 'POST', params: { boatId }, body: gpx, headers: { 'content-type': 'application/gpx+xml' } })
    const routeId = (added.body as any).routes[0].route.id as string
    await call(url, '/api/v1/boats/{boatId}/destination', { cookie, method: 'PUT', params: { boatId }, body: { routeId, reverse: false } })
    await pool.query(`UPDATE planned_routes SET end_place = '{"name": "Laboe", "country": "DE"}' WHERE id = $1`, [routeId])
    await new BackgroundWorker({ pool, log: { info() {}, warn() {}, error() {}, debug() {} } }).runOnce() // the track, for the speed made good
    s = await build()
    expect(s).toMatchObject({ title: 'Sailing to Laboe', passage: { destination: 'Laboe', sailed: '0.5 nm' } })
    expect(s.passage!.toGo).toBe('9.5 nm')
    expect(s.passage!.progress).toBeCloseTo(0.05, 2)
    expect((Date.parse(s.passage!.eta!) - Date.now()) / 3600_000).toBeCloseTo(1.6, 0)
    expect(statusText(s)).toMatch(/There in about 2 hours, 9\.5 nm to go\. Speed 6\.0 kn\. Wind SW 10 kn/)
  })

  it('offline: since when and what it did last, no passage', async () => {
    await send(0)
    const later = await build(new Date(Date.now() + 3 * 3600_000))
    expect(later).toMatchObject({ state: 'offline', title: 'Offline', last: 'Moored in Kiel', passage: null })
    expect(statusText(later, new Date(Date.now() + 3 * 3600_000))).toMatch(/^Blue Haven is offline: nothing received for 3 hours\. Last known: moored in Kiel\./)
    expect(statusText(await widgetStatus(pool, (await upsertBoat(pool, `${BOAT.slice(0, -1)}1`)).id))).toBe('Boat is offline: nothing received yet.')
  })

  it('the weather service failing costs only the weather; hidden records are not used', async () => {
    weatherFails = true
    await send(0, { 'electrical.batteries.house.voltage': 11 })
    expect(await build()).toMatchObject({ state: 'moored', wind: null, forecast: [], peak: null, temperature: null, sky: null, warnings: [{ kind: 'battery' }] })
    await pool.query("INSERT INTO hidden_ranges (boat_id, start_ts, end_ts, reason) VALUES ($1, now() - interval '1 day', now(), 'test')", [boatId])
    expect(await build()).toMatchObject({ battery: null, warnings: [] })
  })

  it('answers with the widget key only, as JSON or plain text, without coordinates', async () => {
    await send(0)
    expect((await key()).body).toEqual({ key: null })
    const token = await newKey()
    const res = await status(token)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect((res.body as WidgetStatusDto).boat).toBe('Blue Haven')
    expect(JSON.stringify(res.body)).not.toMatch(/latitude|longitude|coordinates|(?<!:)54\.\d{2}/) // not a time's seconds, ":54.000Z"
    const text = await status(token, 'text')
    expect(text.headers.get('content-type')).toMatch(/^text\/plain/)
    expect(text.body).toMatch(/^Blue Haven: moored\..*\.\n$/)
    expect(((await key()).body as any).key.lastUsedAt).not.toBeNull()

    const wrong = 'The key does not work: create a new one in Tellwind’s Settings.\n'
    expect(await status(undefined, 'text')).toMatchObject({ status: 401, body: wrong })
    expect(await status(plugin)).toMatchObject({ status: 401, body: { error: 'unauthorized' } })
    expect((await status(await newKey('routes'))).status).toBe(401)
    expect((await status(token)).status).toBe(200) // a routes key leaves the widget key alone
    const upload = await call(url, '/api/v1/route-upload', { method: 'POST', body: '<gpx/>', headers: { authorization: `Bearer ${token}` } })
    expect(upload.status).toBe(401)

    const second = await newKey()
    expect((await status(token)).status).toBe(401)
    await pool.query('UPDATE users SET disabled_at = now() WHERE username = $1', [USER])
    expect((await status(second)).status).toBe(401)
    await pool.query('UPDATE users SET disabled_at = NULL WHERE username = $1', [USER])
    await pool.query('UPDATE boats SET user_id = NULL WHERE id = $1', [boatId])
    expect((await status(second)).status).toBe(401)
  })

  it('is rate-limited per address, wrong keys too', async () => {
    const limited = await startServer(pool, { rateLimitPerMinute: 2 })
    try {
      const ask = () => call(limited.url, '/api/v1/boat-status', { headers: { authorization: 'Bearer tw_wrong' } })
      expect([(await ask()).status, (await ask()).status]).toEqual([401, 401])
      const third = await ask()
      expect(third.status).toBe(429)
      expect(third.headers.get('retry-after')).toMatch(/^\d+$/)
    } finally {
      await limited.app.close()
    }
  })
})
