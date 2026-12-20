import type { FastifyInstance } from 'fastify'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { WeatherDto } from '../src/api/queries.ts'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { storeObservation } from '../src/weather/observe.ts'
import { fillTrackLevels } from '../src/tracks/levels.ts'
import { KNOT } from '../src/tracks/params.ts'
import { destination, haversine } from '../src/tracks/geo.ts'
import { alongAtSamples, madeGood, MADE_GOOD_M, modelAt, observationValues, PATHS, TrackTides, trackPassage, type TrackForWeather } from '../src/tracks/weather.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'
import { voyage } from './helpers/voyage.ts'
import { reading } from './helpers/weather.ts'

const HOUR = 3_600_000
const T0 = Date.parse('2026-06-01T08:00:00Z')
const iso = (t: number) => new Date(t).toISOString()

/** A stored observation at `t` with the given values (Signal K units). */
function obs(t: number, v: Partial<WeatherDto> = {}): WeatherDto {
  return {
    recordTs: iso(t), observedAt: iso(t), position: { latitude: 54.4, longitude: 10.2 }, along: 0,
    temperature: 290, feelsLike: 289, pressure: 101300, humidity: 0.7, windSpeed: 5, windDirection: 0, windGust: 8,
    clouds: 0.2, visibility: 20000, rain1h: 0.4, snow1h: null, conditionId: 500, condition: 'Rain', description: 'light rain',
    icon: '10d', waves: { height: 0.5, direction: 0, period: 3, swellHeight: null, swellDirection: null, swellPeriod: null, peakPeriod: 3.6 },
    seaTemperature: 288, waterCurrent: { drift: 0.2, set: 1 }, seaLevel: 0.1, source: 'open-meteo', kind: 'live', simulated: false,
    ...v,
  } as WeatherDto
}

const track = (weather: WeatherDto[], ended = true): TrackForWeather => ({
  start: { ts: iso(T0), position: { latitude: 54.4, longitude: 10.2 } },
  end: { ts: iso(T0 + 2 * HOUR), position: { latitude: 54.5, longitude: 10.3 } },
  ended,
  distance: 18520,
  weather,
})

/** A series of `n` samples 10 minutes apart heading north, with the boat's wind where `tws` gives one. */
function series(n: number, tws: (i: number) => number | null, extra: Partial<Record<string, Array<number | null>>> = {}) {
  const ts = Array.from({ length: n }, (_, i) => iso(T0 + i * 600_000))
  return {
    ts,
    values: {
      [PATHS.tws]: ts.map((_, i) => tws(i)),
      [PATHS.twd]: ts.map((_, i) => (tws(i) === null ? null : Math.PI)),
      [PATHS.twa]: ts.map((_, i) => (tws(i) === null ? null : Math.PI)),
      [PATHS.cog]: ts.map(() => 0),
      [PATHS.heading]: ts.map(() => 0),
      ...extra,
    },
    max: { [PATHS.tws]: ts.map((_, i) => (tws(i) === null ? null : tws(i)! + 3)) },
    positions: ts.map((_, i) => [54.4 + i * 0.01, 10.2] as [number, number]),
  }
}

describe('a track weather (pure)', () => {
  it('the model between two observations, the nearest across a short edge, none across a long gap', () => {
    const times = [T0, T0 + HOUR, T0 + 6 * HOUR]
    const values = [obs(T0, { windSpeed: 4 }), obs(T0 + HOUR, { windSpeed: 8 }), obs(T0 + 6 * HOUR, { windSpeed: 2 })].map(observationValues)
    expect(modelAt(times, values, T0 + HOUR / 4)?.windSpeed).toBeCloseTo(5)
    expect(modelAt(times, values, T0 - HOUR)?.windSpeed).toBe(4) // before the first, within 1.5 h
    expect(modelAt(times, values, T0 - 2 * HOUR)).toBeNull()
    expect(modelAt(times, values, T0 + 2 * HOUR)?.windSpeed).toBe(8) // a 5 h gap: the nearest within 1.5 h
    expect(modelAt(times, values, T0 + 3.5 * HOUR)).toBeNull()
  })

  it('rain and snow together, no chance of rain, the peak period kept', () => {
    const v = observationValues(obs(T0, { rain1h: 0.5, snow1h: 1 }))
    expect(v).toMatchObject({ rain1h: 1.5, precipitation: null, wavePeakPeriod: 3.6, currentDrift: 0.2, seaLevel: 0.1 })
  })

  it("the boat's wind where it measured one (gust = its highest TWS), the model's elsewhere", () => {
    const s = series(12, (i) => (i < 6 ? 6 : null))
    const along = s.ts.map((_, i) => i * 1500)
    const { timeline } = trackPassage(s, along, track([obs(T0), obs(T0 + HOUR), obs(T0 + 2 * HOUR)]))
    expect(timeline).toHaveLength(12)
    expect(timeline[0]).toMatchObject({ phase: 'passage', windSource: 'boat', twa: Math.PI, model: { windSpeed: 5, windGust: 8 } })
    expect(timeline[0]!.weather).toMatchObject({ windSpeed: 6, windGust: 9, windDirection: Math.PI, temperature: 290 })
    expect(timeline[7]).toMatchObject({ windSource: 'model', model: null, twa: null })
    expect(timeline[7]!.weather).toMatchObject({ windSpeed: 5, windGust: 8, windDirection: 0 })
  })

  it('without TWD the wind comes from the heading and TWA; without weather and wind no values', () => {
    const s = series(2, () => 6, { [PATHS.twd]: [null, null], [PATHS.twa]: [Math.PI / 2, Math.PI / 2], [PATHS.heading]: [0, 0] })
    const { timeline } = trackPassage(s, [0, 100], track([]))
    expect(timeline[0]!.weather?.windDirection).toBeCloseTo(Math.PI / 2)
    expect(timeline[0]!.weather?.temperature).toBeNull()
    expect(timeline[0]!.model).toBeNull()
    const none = trackPassage(series(2, () => null), [0, 100], track([])).timeline
    expect(none[0]).toMatchObject({ weather: null, windSource: null, level: null })
  })

  it('samples without a fix or distance are left out', () => {
    const s = series(3, () => 6)
    s.positions[1] = null as unknown as [number, number]
    expect(trackPassage(s, [0, 10, null], track([obs(T0)])).timeline.map((x) => x.along)).toEqual([0])
  })

  it('levels and alerts like a route: strong measured wind counts, an ended track after dark too', () => {
    const s = series(12, () => 24 * KNOT)
    const along = s.ts.map((_, i) => i * 1500)
    const night = { ...track([obs(T0)]), end: { ts: '2026-06-01T23:30:00Z', position: { latitude: 54.5, longitude: 10.3 } } }
    const ended = trackPassage(s, along, night)
    expect(ended.rating.level).toBe(4)
    expect(ended.timeline.every((x) => x.level === 4)).toBe(true)
    expect(ended.rating.warnings.map((w) => w.kind)).toContain('darkArrival')
    // under way: no arrival yet
    expect(trackPassage(s, along, { ...night, ended: false }).rating.warnings.map((w) => w.kind)).not.toContain('darkArrival')
  })

  /** A track tacking north against a northerly: legs of `leg` m at 50° and 310° (close-hauled on each), 250 m a sample. */
  function beat(n: number, leg: number, tws = 12 * KNOT) {
    const pos: Array<[number, number]> = [[54.4, 10.2]]
    const cog: number[] = []
    for (let i = 0; i < n; i++) {
      const deg = Math.floor((i * 250) / leg) % 2 ? 310 : 50
      cog.push((deg * Math.PI) / 180)
      if (i < n - 1) {
        const p = destination({ lat: pos[i]![0], lon: pos[i]![1] }, deg, 250)
        pos.push([p.lat, p.lon])
      }
    }
    const s = series(n, () => tws, { [PATHS.twd]: Array(n).fill(0), [PATHS.twa]: Array(n).fill(null), [PATHS.cog]: cog, [PATHS.heading]: cog })
    s.positions = pos
    const along = pos.map((_, i) => i * 250)
    return { s, along, distance: along.at(-1)! }
  }

  it('the course made good over 2 nm either side; its own course where the boat went round in a small space', () => {
    const { s, along } = beat(60, 1852)
    const samples = along.map((a, i) => ({ along: a, position: { latitude: s.positions[i]![0], longitude: s.positions[i]![1] }, direction: s.values[PATHS.cog]![i]! }))
    const made = madeGood(samples)
    // tacking at 50° and 310°, the boat makes good about north: well within the beat's 45°, wherever the window ends
    for (let k = 0; k < made.length; k++) expect(Math.min(made[k]!, 2 * Math.PI - made[k]!)).toBeLessThan((30 * Math.PI) / 180)
    expect(MADE_GOOD_M).toBe(3704)
    // round in circles of 100 m: each sample's own course
    const round = Array.from({ length: 40 }, (_, i) => {
      const p = destination({ lat: 54.4, lon: 10.2 }, i * 36, 50)
      return { along: i * 30, position: { latitude: p.lat, longitude: p.lon }, direction: i / 10 }
    })
    expect(madeGood(round)).toEqual(round.map((r) => r.direction))
  })

  it('the Sail index like a route: a beat sailed by tacking is upwind, running sails, a calm does not (owner 2026-12-20)', () => {
    const tacked = beat(60, 1852)
    const up = trackPassage(tacked.s, tacked.along, { ...track([]), distance: tacked.distance })
    // against each sample's own course every one would be close-hauled (50° off): against the course made good a beat
    expect(up.sailIndex!.sailIndex).toBeLessThan(0.1)
    expect(up.sailIndex!.upwind).toBeGreaterThan(0.9 * tacked.distance)
    expect(up.rating.warnings.map((w) => w.kind)).toContain('upwind')
    // north before a southerly: all of it sails
    const run = series(12, () => 12 * KNOT)
    const along = run.positions.map((p, i) => (i ? haversine({ lat: run.positions[0]![0], lon: p[1] }, { lat: p[0], lon: p[1] }) : 0))
    const down = trackPassage(run, along, track([]))
    expect(down.sailIndex).toEqual({ sailIndex: 1, upwind: 0, lightWind: 0 })
    // under 7 kn all the way: none of it
    const calm = trackPassage(series(12, () => 4 * KNOT), along, track([]))
    expect(calm.sailIndex).toMatchObject({ sailIndex: 0, upwind: 0, lightWind: 18520 })
    // without any wind or weather: none
    expect(trackPassage(series(12, () => null), along, track([])).sailIndex).toBeNull()
  })

  it('the distance at the first fix inside each bucket', () => {
    const fixes = { times: [T0, T0 + 60_000, T0 + 300_000, T0 + 360_000], along: [0, 100, 500, 600] }
    expect(alongAtSamples([iso(T0), iso(T0 + 300_000)], 300, fixes)).toEqual([0, 500])
    expect(alongAtSamples([iso(T0 + 60_000)], 0, fixes)).toEqual([100]) // records as they are
    expect(alongAtSamples([iso(T0 - 60_000)], 0, fixes)).toEqual([null])
  })
})

describe("a track's harbour tides (0.20)", () => {
  let pool: Pool
  let boatId: string
  beforeAll(async () => {
    pool = await testPool() // shared within the file: the API tests below end it
  })
  beforeEach(async () => {
    await resetData(pool)
    boatId = (await upsertBoat(pool, 'urn:mrn:signalk:uuid:77ea0000-0000-4000-8000-0000000000f1')).id
  })

  let calls = 0
  const service = {
    seaLevels: async (_lat: number, _lon: number, from: Date) => {
      calls++
      const times = Array.from({ length: 27 }, (_, i) => new Date(from.getTime() + i * HOUR))
      return { times, levels: times.map((t) => Math.sin(((t.getTime() - T0) / HOUR / 12.4) * 2 * Math.PI)) }
    },
  }
  const at = { latitude: 54.4, longitude: 10.2 }

  it('asked once and stored: a restart (a new TrackTides) reads them back without asking (owner\'s decision 2026-12-18)', async () => {
    calls = 0
    const first = await new TrackTides(service, pool).at(boatId, at, iso(T0))
    expect(first?.before?.kind ?? first?.after?.kind).toBeDefined()
    const again = new TrackTides(service, pool)
    expect(await again.at(boatId, { latitude: 54.40004, longitude: 10.19996 }, iso(T0 + 10_000))).toEqual(first) // the same place and minute
    expect(calls).toBe(1)
    const { rows } = await pool.query('SELECT latitude::float8 AS lat, cardinality(levels) AS n FROM harbour_sea_levels WHERE boat_id = $1', [boatId])
    expect(rows).toEqual([{ lat: 54.4, n: 27 }])
    // two looks at once ask once
    calls = 0
    const tides = new TrackTides(service, pool)
    await Promise.all([tides.at(boatId, at, iso(T0 + HOUR)), tides.at(boatId, at, iso(T0 + HOUR))])
    expect(calls).toBe(1)
  })

  it('an answer without a tide is kept too; a failure is not, the next look asks again', async () => {
    calls = 0
    const dry = { seaLevels: async (_a: number, _b: number, from: Date) => (calls++, { times: [from], levels: [null] }) }
    expect(await new TrackTides(dry, pool).at(boatId, at, iso(T0))).toBeNull()
    expect(await new TrackTides(dry, pool).at(boatId, at, iso(T0))).toBeNull()
    expect(calls).toBe(1)
    const failing = { seaLevels: async () => Promise.reject(new Error('HTTP 429')) }
    const later = iso(T0 + 2 * HOUR)
    expect(await new TrackTides(failing, pool).at(boatId, at, later)).toBeNull()
    expect((await pool.query('SELECT 1 FROM harbour_sea_levels WHERE at = $1', [later])).rowCount).toBe(0)
    expect(await new TrackTides(service, pool).at(boatId, at, later)).not.toBeNull()
  })

  it('none before the marine archive or without a service; nothing stored', async () => {
    expect(await new TrackTides(service, pool).at(boatId, at, '2021-06-01T08:00:00Z')).toBeNull()
    expect(await new TrackTides(undefined, pool).at(boatId, at, iso(T0))).toBeNull()
    expect((await pool.query('SELECT 1 FROM harbour_sea_levels')).rowCount).toBe(0)
  })
})

const BOAT = 'urn:mrn:signalk:uuid:77ea0000-0000-4000-8000-000000000001'
const quiet = { info() {}, warn() {}, error() {}, debug() {} }

describe('a track weather (API)', () => {
  let pool: Pool
  let app: FastifyInstance
  let url: string
  let cookie: string
  let boatId: string
  let trackId: string

  beforeAll(async () => {
    pool = await testPool()
  })
  afterAll(() => pool.end())
  beforeEach(async () => {
    await resetData(pool)
    boatId = (await upsertBoat(pool, BOAT)).id
    const keyId = (await createKey(pool, BOAT)).key.id
    const { records } = voyage('2026-06-01T08:00:00.000Z', [{ stay: 20 }, { sail: 120, knots: 5, bearing: 30 }, { stay: 20 }], { instruments: { seed: 3 } })
    await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), records })
    // the weather stored with it, every half hour
    for (const r of records.filter((_, i) => i % 6 === 0)) {
      const p = r.values['navigation.position'] as { latitude: number; longitude: number }
      await storeObservation(pool, boatId, new Date(r.ts), p.latitude, p.longitude, reading(new Date(r.ts), { windSpeed: 3, windGust: 5, windDirection: 1, temperature: 290 }), 'history')
    }
    await new BackgroundWorker({ pool, log: quiet }).runOnce(new Date('2026-06-10T00:00:00Z'))
    trackId = (await pool.query<{ id: string }>('SELECT id::text FROM tracks WHERE boat_id = $1', [boatId])).rows[0]!.id
    const server = await startServer(pool)
    app = server.app
    url = server.url
    cookie = await login(url, pool)
  })
  afterEach(async () => {
    await app.close()
  })

  const get = (id = trackId, boat = boatId) =>
    call(url, '/api/v1/boats/{boatId}/tracks/{trackId}/weather', { cookie, params: { boatId: boat, trackId: id } })

  it("the boat's measured wind, the model's values, a level; as the contract says", async () => {
    const res = await get()
    expect(res.status).toBe(200)
    const body = res.body as any
    expect(body).toMatchObject({ ended: true, sources: ['open-meteo'], simulated: false })
    expect(body.timeline.length).toBeGreaterThan(20)
    expect(body.timeline.every((s: any) => s.windSource === 'boat')).toBe(true)
    expect(body.timeline[3].weather.temperature).toBe(290)
    expect(body.timeline[3].model.windSpeed).toBe(3)
    expect(body.timeline.at(-1).along).toBeLessThanOrEqual(body.distance + 1)
    expect(body.rating.level).toBeGreaterThanOrEqual(1)
  })

  it('leaves out a hidden range', async () => {
    const all = ((await get()).body as any).timeline
    const mid = all[Math.floor(all.length / 2)].ts
    await pool.query(`INSERT INTO hidden_ranges (boat_id, start_ts, end_ts, reason) VALUES ($1, $2, $2, 'test')`, [boatId, mid])
    const left = ((await get()).body as any).timeline
    expect(left.map((s: any) => s.ts)).not.toContain(mid)
  })

  it("unknown tracks and other users' boats answer 404", async () => {
    expect((await get('999999')).status).toBe(404)
    const other = (await upsertBoat(pool, 'urn:mrn:signalk:uuid:77ea0000-0000-4000-8000-000000000002')).id
    expect((await get(trackId, other)).status).toBe(404)
  })

  it('on a shared track too; never for a track the link does not show', async () => {
    const share = await call(url, '/api/v1/boats/{boatId}/tracks/{trackId}/shares', { cookie, method: 'POST', params: { boatId, trackId }, body: {} })
    const token = (share.body as { token: string }).token
    const shared = await call(url, '/api/v1/shared/{token}/tracks/{trackId}/weather', { params: { token, trackId } })
    expect(shared.status).toBe(200)
    expect((shared.body as any).timeline).toEqual(((await get()).body as any).timeline)
    expect((await call(url, '/api/v1/shared/{token}/tracks/{trackId}/weather', { params: { token, trackId: '999999' } })).status).toBe(404)
  })

  it("the track lists carry the level the worker stored, only while it belongs to the track as it is (0.20)", async () => {
    const list = async () =>
      ((await call(url, '/api/v1/boats/{boatId}/tracks', { cookie, params: { boatId }, query: { from: '2026-06-01T00:00:00Z', to: '2026-06-02T00:00:00Z' } })).body as any)
        .tracks[0].level
    // the setup's worker run rated it, as the Weather tab does
    const page = ((await get()).body as any).rating.level
    expect(page).toBeGreaterThanOrEqual(1)
    expect(await list()).toBe(page)
    // the Sail index beside it, as the page's (owner's decision 2026-12-20)
    const sail = ((await call(url, '/api/v1/boats/{boatId}/tracks', { cookie, params: { boatId }, query: { from: '2026-06-01T00:00:00Z', to: '2026-06-02T00:00:00Z' } })).body as any).tracks[0].sailIndex
    const pageSail = ((await get()).body as any).sailIndex
    expect(pageSail).not.toBeNull()
    expect(sail.sailIndex).toBeCloseTo(pageSail.sailIndex, 5)
    expect(sail.upwind).toBeCloseTo(pageSail.upwind, 0)
    expect(sail.lightWind).toBeCloseTo(pageSail.lightWind, 0)
    // a row stored before the Sail index is worked out again
    await pool.query('UPDATE track_levels SET sail_rated = false, sail_index = NULL WHERE track_id = $1', [trackId])
    expect(await fillTrackLevels(pool, new Date('2026-06-10T00:00:00Z'))).toBe(1)
    expect((await pool.query('SELECT sail_index FROM track_levels WHERE track_id = $1', [trackId])).rows[0].sail_index).toBeCloseTo(pageSail.sailIndex, 5)
    // nothing more due
    expect(await fillTrackLevels(pool, new Date('2026-06-10T00:00:00Z'))).toBe(0)
    // the track changed (a rebuild, merge or trim): no level until rated again
    await pool.query('UPDATE tracks SET updated_at = now() WHERE id = $1', [trackId])
    expect(await list()).toBeNull()
    expect(await fillTrackLevels(pool, new Date('2026-06-10T00:00:00Z'))).toBe(1)
    expect(await list()).toBe(page)
    // weather fetched or filled in later makes it due again
    await pool.query("UPDATE weather_observations SET marine_checked_at = now() + interval '1 minute' WHERE boat_id = $1", [boatId])
    expect(await fillTrackLevels(pool, new Date('2026-06-10T00:00:00Z'))).toBe(1)
    // without stored weather the boat's own wind still rates it, as on the page
    await pool.query('DELETE FROM weather_observations WHERE boat_id = $1', [boatId])
    await pool.query('UPDATE tracks SET updated_at = now() WHERE id = $1', [trackId])
    await fillTrackLevels(pool, new Date('2026-06-10T00:00:00Z'))
    expect(await list()).toBe(((await get()).body as any).rating.level)
    // without the boat's wind either: none, and no badge
    await pool.query("UPDATE records SET data = data - 'environment.wind.speedTrue' - 'environment.wind.directionTrue' - 'environment.wind.angleTrueWater' WHERE boat_id = $1", [boatId])
    await pool.query('UPDATE tracks SET updated_at = now() WHERE id = $1', [trackId])
    await fillTrackLevels(pool, new Date('2026-06-10T00:00:00Z'))
    expect((await pool.query('SELECT level FROM track_levels WHERE track_id = $1', [trackId])).rows[0].level).toBeNull()
    expect(await list()).toBeNull()
  })
})
