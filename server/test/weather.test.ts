import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Pool } from '../src/db.ts'
import { alongTrack, listWeather } from '../src/api/queries.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { BudgetExceeded } from '../src/weather/budget.ts'
import { pickHistoryPoints } from '../src/weather/history.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { resetData, testPool } from './helpers/db.ts'
import { fakeWeather as fakeService } from './helpers/weather.ts'
import { rec, voyage, type VoyageRecord } from './helpers/voyage.ts'

const BOAT = 'urn:mrn:signalk:uuid:c0d79334-4e25-4245-8892-54e8ccc8021d'
const MIN = 60_000

/** What the service answers (Signal K units). */
const sample = {
  observedAt: new Date(1780300000 * 1000),
  temperature: 285.4,
  pressure: 101200,
  humidity: 0.82,
  windSpeed: 7.2,
  condition: 'Rain',
  icon: '10d',
  waves: { height: 0.6, direction: 4.4, period: 3.5, swellHeight: 0.2, swellDirection: 5.2, swellPeriod: 6, peakPeriod: 4.2 },
  seaTemperature: 287.1,
}

let pool: Pool
let boatId: string
let keyId: string

function fakeWeather(history?: Parameters<typeof fakeService>[1]) {
  let fail = false
  const provider = fakeService(() => {
    if (fail) throw new Error('Open-Meteo forecast failed: HTTP 429')
    return sample
  }, history)
  return { provider, calls: provider.calls, setFail: (v: boolean) => (fail = v) }
}

const log = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() })

async function upload(records: VoyageRecord[]) {
  await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), records })
}

async function observations() {
  const { rows } = await pool.query(
    `SELECT record_ts, observed_at, ST_Y(position::geometry) AS lat, ST_X(position::geometry) AS lon, temperature,
            pressure, humidity, wind_speed, wind_direction, wind_gust, clouds, visibility, rain_1h, snow_1h,
            condition_id, condition, description, icon, data, source, kind, wave_height, wave_direction, wave_period,
            swell_height, swell_direction, swell_period, sea_temperature, wave_peak_period
       FROM weather_observations ORDER BY record_ts`,
  )
  return rows
}

/** Live: each snapshot is uploaded right away and the worker runs a minute later. */
async function live(records: VoyageRecord[], worker: BackgroundWorker) {
  for (const r of records) {
    await upload([r])
    await worker.runOnce(new Date(Date.parse(r.ts) + MIN))
  }
}

beforeAll(async () => {
  pool = await testPool()
})
afterAll(() => pool.end())
beforeEach(async () => {
  await resetData(pool)
  boatId = (await upsertBoat(pool, BOAT)).id
  keyId = (await createKey(pool, BOAT)).key.id
})

describe('weather', () => {
  it('stores an observation for fresh data, at the snapshot position and time', async () => {
    const fake = fakeWeather()
    const worker = new BackgroundWorker({ pool, log: log(), weather: fake.provider })
    const { records } = voyage('2026-06-01T08:00:00.000Z', [{ stay: 30 }])
    await upload(records)
    const last = records[records.length - 1]!
    await worker.runOnce(new Date(Date.parse(last.ts) + 2 * MIN))

    const [obs, ...rest] = await observations()
    expect(rest).toEqual([])
    expect(obs.record_ts.toISOString()).toBe(last.ts)
    expect(obs.observed_at).toEqual(new Date(1780300000 * 1000))
    expect(obs.lat).toBeCloseTo(54.3233, 6)
    expect(fake.calls[0]).toEqual({ lat: obs.lat, lon: obs.lon })
    expect(obs).toMatchObject({ temperature: 285.4, pressure: 101200, humidity: 0.82, condition: 'Rain', icon: '10d' })
    expect(obs).toMatchObject({ source: 'open-meteo', kind: 'live', wave_height: 0.6, wave_period: 3.5, swell_height: 0.2, sea_temperature: 287.1 })
    expect(obs.wave_peak_period).toBe(4.2)
    expect(obs.data).toEqual({ test: true })
  })

  it('fetches no current weather for late data (catch-up after time offline)', async () => {
    const fake = fakeWeather()
    const worker = new BackgroundWorker({ pool, log: log(), weather: fake.provider })
    const { records } = voyage('2026-06-01T08:00:00.000Z', [{ sail: 600, knots: 5, bearing: 0 }])
    await upload(records)
    await worker.runOnce(new Date(Date.parse(records[records.length - 1]!.ts) + 16 * MIN))
    expect(fake.calls).toEqual([])
  })

  it('samples every 15 minutes while live', async () => {
    const fake = fakeWeather()
    const worker = new BackgroundWorker({ pool, log: log(), weather: fake.provider })
    await live(voyage('2026-06-01T08:00:00.000Z', [{ stay: 60 }]).records, worker)
    const times = (await observations()).map((o) => o.record_ts.toISOString().slice(11, 16))
    expect(times).toEqual(['08:00', '08:15', '08:30', '08:45', '09:00'])
  })

  it('samples sooner when the boat moved more than 5 km', async () => {
    const fake = fakeWeather()
    const worker = new BackgroundWorker({ pool, log: log(), weather: fake.provider })
    // 25 kn motorboat: 3.9 km per 5 minutes
    await live(voyage('2026-06-01T08:00:00.000Z', [{ sail: 30, knots: 25, bearing: 90 }]).records, worker)
    const times = (await observations()).map((o) => o.record_ts.toISOString().slice(11, 16))
    expect(times).toEqual(['08:00', '08:10', '08:20', '08:30'])
  })

  it('does not fetch again without a new snapshot', async () => {
    const fake = fakeWeather()
    const worker = new BackgroundWorker({ pool, log: log(), weather: fake.provider })
    const { records } = voyage('2026-06-01T08:00:00.000Z', [{ stay: 5 }])
    await upload(records)
    const t = Date.parse(records[records.length - 1]!.ts)
    await worker.runOnce(new Date(t + MIN))
    await worker.runOnce(new Date(t + 14 * MIN))
    expect(fake.calls).toHaveLength(1)
  })

  it('backs off for 5 minutes after a failure and logs no key', async () => {
    const fake = fakeWeather()
    const l = log()
    const worker = new BackgroundWorker({ pool, log: l, weather: fake.provider })
    const { records } = voyage('2026-06-01T08:00:00.000Z', [{ stay: 5 }])
    await upload(records)
    const t = Date.parse(records[records.length - 1]!.ts)
    fake.setFail(true)
    await worker.runOnce(new Date(t + MIN))
    expect(l.warn).toHaveBeenCalledWith({ err: { message: 'Open-Meteo forecast failed: HTTP 429' } }, 'weather failed; retrying later')
    fake.setFail(false)
    await worker.runOnce(new Date(t + 3 * MIN))
    expect(fake.calls).toHaveLength(1) // paused
    await worker.runOnce(new Date(t + 7 * MIN))
    expect(await observations()).toHaveLength(1)
  })

  it('ignores boats without positions', async () => {
    const fake = fakeWeather()
    const worker = new BackgroundWorker({ pool, log: log(), weather: fake.provider })
    await upload([rec('2026-06-01T08:00:00.000Z', { 'navigation.speedOverGround': 1 })])
    await worker.runOnce(new Date('2026-06-01T08:01:00Z'))
    expect(fake.calls).toEqual([])
  })

})

describe('weather history', () => {
  /** History: the hour's weather, temperature = hour of day so tests can tell them apart. */
  const hourly = (p: { at: Date }) => ({ temperature: 273 + p.at.getUTCHours(), waves: sample.waves })

  it('late data gets weather from the history, hourly, and the batch is done', async () => {
    const fake = fakeWeather(hourly)
    const worker = new BackgroundWorker({ pool, log: log(), weather: fake.provider })
    const { records } = voyage('2026-06-01T08:00:00.000Z', [{ stay: 180 }])
    await upload(records)
    const r = await worker.runOnce(new Date('2026-06-03T12:00:00Z'))
    expect(fake.calls).toEqual([]) // no current weather for old data
    expect(r.history).toEqual({ stored: 4, batches: 1, more: false })
    const obs = await observations()
    expect(obs.map((o) => o.record_ts.toISOString().slice(11, 16))).toEqual(['08:00', '09:00', '10:00', '11:00'])
    expect(obs[1]).toMatchObject({ kind: 'history', source: 'open-meteo', temperature: 282, wave_height: 0.6 })
    const again = await worker.runOnce(new Date('2026-06-03T12:01:00Z'))
    expect(again.history).toEqual({ stored: 0, batches: 0, more: false })
  })

  it('leaves fixes near existing observations alone, and fresh ones to the live weather', async () => {
    const fake = fakeWeather(hourly)
    const worker = new BackgroundWorker({ pool, log: log(), weather: fake.provider })
    // live while online: 08:00 … 09:00 get current weather
    await live(voyage('2026-06-01T08:00:00.000Z', [{ stay: 60 }]).records, worker)
    // then two hours offline, uploaded at 11:05 in one batch
    const late = voyage('2026-06-01T09:05:00.000Z', [{ stay: 120 }]).records
    await upload(late)
    await worker.runOnce(new Date('2026-06-01T11:06:00Z'))
    const obs = await observations()
    const history = obs.filter((o) => o.kind === 'history').map((o) => o.record_ts.toISOString().slice(11, 16))
    expect(history).toEqual(['10:00']) // 09:05 … 09:55 are within the hour of 09:00, 10:55+ is fresh
    expect(obs.filter((o) => o.kind === 'live').at(-1)!.record_ts.toISOString()).toBe(late.at(-1)!.ts)
  })

  it('skips hidden and glitched fixes; stops at the per-run limit and goes on next run', async () => {
    const fake = fakeWeather(hourly)
    const worker = new BackgroundWorker({
      pool,
      log: log(),
      weather: fake.provider,
      historyParams: { interval: 60 * MIN, distance: 5000, maxPoints: 2, maxBatches: 50 },
    })
    await upload(voyage('2026-06-01T08:00:00.000Z', [{ stay: 300 }]).records)
    await pool.query(
      `INSERT INTO hidden_ranges (boat_id, start_ts, end_ts, reason) VALUES ($1, '2026-06-01T09:30:00Z', '2026-06-01T10:30:00Z', 'test')`,
      [boatId],
    )
    const first = await worker.runOnce(new Date('2026-06-05T00:00:00Z'))
    expect(first.history).toEqual({ stored: 2, batches: 0, more: true })
    const second = await worker.runOnce(new Date('2026-06-05T00:01:00Z'))
    expect(second.history).toMatchObject({ stored: 2, more: true })
    await worker.runOnce(new Date('2026-06-05T00:02:00Z'))
    const times = (await observations()).map((o) => o.record_ts.toISOString().slice(11, 16))
    expect(times).toEqual(['08:00', '09:00', '10:35', '11:35', '12:35'])
  })

  it('what the live weather missed is filled from the history once the upload is older (0.13.1)', async () => {
    const fake = fakeWeather(hourly)
    fake.setFail(true) // Open-Meteo down while the boat was online
    const worker = new BackgroundWorker({ pool, log: log(), weather: fake.provider })
    await live(voyage('2026-06-01T08:00:00.000Z', [{ stay: 10 }]).records, worker)
    expect(await observations()).toEqual([])
    const pending = async () =>
      (await pool.query('SELECT count(*)::int AS n FROM ingest_batches WHERE weather_processed_at IS NULL')).rows[0].n
    expect(await pending()).toBeGreaterThan(0) // not marked done while fresh
    fake.setFail(false)
    const later = await worker.runOnce(new Date('2026-06-01T08:40:00Z'))
    expect(later.history).toMatchObject({ stored: 1, more: false })
    expect((await observations()).map((o) => [o.record_ts.toISOString().slice(11, 16), o.kind])).toEqual([['08:10', 'history']]) // newest batch first; it covers the hour
    expect(await pending()).toBe(0)
  })

  it('an answer with waves but no weather is no reading; the batch is asked again after 6, 12, 24, 48 hours', async () => {
    let empty = true
    const fake = fakeWeather((p) => (empty && p.at.getUTCHours() >= 9 ? { waves: sample.waves } : hourly(p)))
    const worker = new BackgroundWorker({ pool, log: log(), weather: fake.provider })
    await upload(voyage('2026-06-01T08:00:00.000Z', [{ stay: 180 }]).records)
    const batch = async () =>
      (await pool.query('SELECT weather_processed_at, weather_attempts, weather_retry_at FROM ingest_batches')).rows[0]
    const times = async () => (await observations()).map((o) => o.record_ts.toISOString().slice(11, 16))

    let at = new Date('2026-06-03T12:00:00Z')
    expect((await worker.runOnce(at)).history).toEqual({ stored: 1, batches: 0, more: false })
    expect(await times()).toEqual(['08:00']) // 09:00 … 11:00 came back without weather
    expect(await batch()).toMatchObject({ weather_processed_at: null, weather_attempts: 1, weather_retry_at: new Date('2026-06-03T18:00:00Z') })
    // not before the retry is due
    expect((await worker.runOnce(new Date('2026-06-03T17:59:00Z'))).history).toEqual({ stored: 0, batches: 0, more: false })
    for (const [hours, attempts] of [[6, 2], [12, 3], [24, 4]] as const) {
      at = new Date(at.getTime() + hours * 3_600_000)
      await worker.runOnce(at)
      expect(await batch()).toMatchObject({ weather_processed_at: null, weather_attempts: attempts })
    }
    // the gap closed on Open-Meteo's side: the missing hours come, the batch is done
    empty = false
    at = new Date(at.getTime() + 48 * 3_600_000)
    expect((await worker.runOnce(at)).history).toEqual({ stored: 3, batches: 1, more: false })
    expect(await times()).toEqual(['08:00', '09:00', '10:00', '11:00'])
  })

  it('after the last retry the batch is done with what it has', async () => {
    const fake = fakeWeather(() => ({ waves: sample.waves }))
    const worker = new BackgroundWorker({ pool, log: log(), weather: fake.provider })
    await upload(voyage('2026-06-01T08:00:00.000Z', [{ stay: 60 }]).records)
    await pool.query(`UPDATE ingest_batches SET weather_attempts = 4`)
    expect((await worker.runOnce(new Date('2026-06-03T12:00:00Z'))).history).toEqual({ stored: 0, batches: 1, more: false })
    expect(await observations()).toEqual([])
  })

  it('old live uploads of one record each get weather from the history (min = max, 0.13.1)', async () => {
    const fake = fakeWeather(hourly)
    const worker = new BackgroundWorker({ pool, log: log(), weather: fake.provider })
    for (const r of voyage('2026-06-01T08:00:00.000Z', [{ stay: 120 }]).records) await upload([r])
    const r = await worker.runOnce(new Date('2026-06-05T00:00:00Z'))
    expect(r.history).toMatchObject({ batches: 25, more: false })
    expect(r.history!.stored).toBeGreaterThanOrEqual(2) // about one an hour; before 0.13.1 none
  })

  it('history failures back off like the live weather', async () => {
    const l = log()
    const fake = fakeWeather(() => {
      throw new Error('Open-Meteo historical failed: HTTP 500')
    })
    const worker = new BackgroundWorker({ pool, log: l, weather: fake.provider })
    await upload(voyage('2026-06-01T08:00:00.000Z', [{ stay: 30 }]).records)
    await worker.runOnce(new Date('2026-06-05T00:00:00Z'))
    expect(l.warn).toHaveBeenCalledWith({ err: { message: 'Open-Meteo historical failed: HTTP 500' } }, 'history failed; retrying later')
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM ingest_batches WHERE weather_processed_at IS NULL')
    expect(rows[0].n).toBe(1)
  })

  it('pickHistoryPoints: one per hour or 5 km, looking both ways', () => {
    const at = (h: number, lat = 54) => ({ ts: new Date(Date.UTC(2026, 5, 1, 0, h * 60)), lat, lon: 10 })
    const fixes = [0, 0.25, 0.5, 0.75, 1, 1.25, 2].map((h) => at(h))
    expect(pickHistoryPoints(fixes, [], { interval: 60 * MIN, distance: 5000 }).map((f) => f.ts.getUTCHours() * 60 + f.ts.getUTCMinutes())).toEqual([0, 60, 120])
    // an observation at 01:30 covers 00:30 … 02:30 (exclusive)
    expect(pickHistoryPoints(fixes, [at(1.5)], { interval: 60 * MIN, distance: 5000 }).map((f) => f.ts.getUTCMinutes() + f.ts.getUTCHours() * 60)).toEqual([0])
    // far away counts as new
    expect(pickHistoryPoints([at(0), at(0.25, 54.1)], [], { interval: 60 * MIN, distance: 5000 })).toHaveLength(2)
  })

  it('pickHistoryPoints: a track gets weather at its start and end, not from the berth', () => {
    const at = (h: number) => ({ ts: new Date(Date.UTC(2026, 5, 1, 0, h * 60)), lat: 54, lon: 10 })
    const minutes = (fs: { ts: Date }[]) => fs.map((f) => f.ts.getUTCHours() * 60 + f.ts.getUTCMinutes())
    const params = { interval: 60 * MIN, distance: 5000 }
    // berth 00:00 … 00:30, under way 00:40 … 02:20, berth again until 03:00 (all fixes within 5 km)
    const fixes = [0, 0.25, 0.5, 40 / 60, 1, 1.5, 2, 140 / 60, 2.5, 3].map(at)
    const track = { start: at(40 / 60).ts, end: at(140 / 60).ts, ended: true }
    expect(minutes(pickHistoryPoints(fixes, [], params))).toEqual([0, 60, 120, 180])
    expect(minutes(pickHistoryPoints(fixes, [], params, [track]))).toEqual([0, 40, 120, 140, 150])
    // an observation inside the track within 15 min of its start covers it; one at the berth does not
    expect(minutes(pickHistoryPoints(fixes, [at(0.5), at(50 / 60)], params, [track]))).toEqual([120, 140, 150])
    // a track still under way: its end is not one
    expect(minutes(pickHistoryPoints(fixes.slice(0, 8), [], params, [{ ...track, ended: false }]))).toEqual([0, 40, 120])
  })
})

describe('current and sea level for older observations (0.13.1)', () => {
  const sea = { waves: sample.waves, seaTemperature: 287.1, waterCurrent: { drift: 0.4, set: 2.1 }, seaLevel: -0.3 }

  /** Observations stored before 0.13.1: no current, no sea level, not checked; `owm` without waves too. */
  async function oldObservations(times: string[], owm = false) {
    await upload(voyage(times[0]!, [{ stay: 5 }]).records)
    for (const ts of times) {
      await pool.query(
        `INSERT INTO weather_observations (boat_id, record_ts, observed_at, position, temperature, data, source, kind, wave_height)
         VALUES ($1, $2, $2, ST_SetSRID(ST_MakePoint(10.2, 54.4), 4326)::geography, 280, '{}', $3, 'live', $4)`,
        [boatId, ts, owm ? 'openweathermap' : 'open-meteo', owm ? null : 0.9],
      )
    }
    await pool.query('UPDATE ingest_batches SET weather_processed_at = now()')
  }
  const rows = async () =>
    (
      await pool.query(
        `SELECT record_ts, current_drift, current_set, sea_level, wave_height, swell_period, sea_temperature, marine_checked_at
           FROM weather_observations ORDER BY record_ts`,
      )
    ).rows

  it('fills them in from the marine archive, newest first, keeps what is there, and marks every row checked', async () => {
    await oldObservations(['2025-06-01T08:00:00Z', '2025-06-01T09:00:00Z'], true)
    const service = fakeService(() => sample, undefined, (p) => (p.at.getUTCHours() === 9 ? sea : null))
    const worker = new BackgroundWorker({ pool, log: log(), weather: service })
    const r = await worker.runOnce(new Date('2026-06-05T00:00:00Z'))
    expect(r.marine).toEqual({ updated: 1, more: false })
    expect(service.marineCalls[0]!.map((p) => p.at.toISOString())).toEqual(['2025-06-01T09:00:00.000Z', '2025-06-01T08:00:00.000Z'])
    const [eight, nine] = await rows()
    // nothing in the archive (on land): checked, so it is not asked again
    expect(eight).toMatchObject({ current_drift: null, sea_level: null, wave_height: null })
    expect(eight.marine_checked_at).not.toBeNull()
    // an old OpenWeatherMap row gets the waves and water temperature too
    expect(nine).toMatchObject({ current_drift: 0.4, current_set: 2.1, sea_level: -0.3, wave_height: 0.6, swell_period: 6, sea_temperature: 287.1 })
    expect((await worker.runOnce(new Date('2026-06-05T00:01:00Z'))).marine).toEqual({ updated: 0, more: false })
    expect(service.marineCalls).toHaveLength(1)
  })

  it('keeps waves a row already has; skips hidden rows; new observations are stored checked', async () => {
    await oldObservations(['2025-06-01T08:00:00Z', '2025-06-01T09:00:00Z'])
    await pool.query(
      `INSERT INTO hidden_ranges (boat_id, start_ts, end_ts, reason) VALUES ($1, '2025-06-01T08:30:00Z', '2025-06-01T09:30:00Z', 'test')`,
      [boatId],
    )
    const service = fakeService(() => sample, undefined, () => sea)
    const worker = new BackgroundWorker({ pool, log: log(), weather: service })
    await worker.runOnce(new Date('2026-06-05T00:00:00Z'))
    expect(service.marineCalls[0]!.map((p) => p.at.toISOString())).toEqual(['2025-06-01T08:00:00.000Z'])
    const [eight, nine] = await rows()
    expect(eight).toMatchObject({ current_drift: 0.4, wave_height: 0.9 }) // its own waves stay
    expect(nine.marine_checked_at).toBeNull()

    await live(voyage('2026-06-01T08:00:00.000Z', [{ stay: 0 }]).records, worker)
    const fresh = (await rows()).at(-1)!
    expect(fresh.record_ts.toISOString()).toBe('2026-06-01T08:00:00.000Z')
    expect(fresh.marine_checked_at).not.toBeNull()
  })

  it('stops at the budget and backs off after a failure; the rows stay pending', async () => {
    await oldObservations(['2025-06-01T08:00:00Z'])
    const l = log()
    let error: Error = new BudgetExceeded('history', 'hour')
    const service = {
      ...fakeService(() => sample),
      async marine(): Promise<never> {
        throw error
      },
    }
    const worker = new BackgroundWorker({ pool, log: l, weather: service })
    expect((await worker.runOnce(new Date('2026-06-05T00:00:00Z'))).marine).toEqual({ updated: 0, more: true })
    error = new Error('Open-Meteo marine failed: HTTP 500')
    expect((await worker.runOnce(new Date('2026-06-05T00:01:00Z'))).marine).toBeUndefined()
    expect(l.warn).toHaveBeenCalledWith({ err: { message: 'Open-Meteo marine failed: HTTP 500' } }, 'marine failed; retrying later')
    expect((await rows())[0].marine_checked_at).toBeNull()
  })
})

describe('a track\'s weather with the distance sailed (0.17)', () => {
  it('sums the steps between good fixes up to each observation, also back over the same water', async () => {
    // out 30 min north at 6 kn, back 30 min south: 6 nm, passing the middle twice
    const { records } = voyage('2026-06-01T08:00:00.000Z', [{ sail: 30, knots: 6, bearing: 0 }, { sail: 30, knots: 6, bearing: 180 }])
    await upload(records)
    for (const ts of ['2026-06-01T07:00:00Z', '2026-06-01T08:15:00Z', '2026-06-01T08:45:00Z', '2026-06-01T09:00:00Z']) {
      await pool.query(
        `INSERT INTO weather_observations (boat_id, record_ts, observed_at, position, temperature, data)
         VALUES ($1, $2, $2, ST_SetSRID(ST_MakePoint(10.2, 54.4), 4326)::geography, 280, '{}')`,
        [boatId, ts],
      )
    }
    const from = new Date('2026-06-01T07:00:00Z')
    const to = new Date('2026-06-01T09:00:00Z')
    const along = (await alongTrack(pool, boatId, from, to, await listWeather(pool, boatId, from, new Date(to.getTime() + 1)))).map((w) => w.along)
    expect(along[0]).toBeNull() // before the first fix
    const nm = along.slice(1).map((m) => m! / 1852)
    // 15, 45 and 60 minutes at 6 kn
    expect(nm[0]).toBeCloseTo(1.5, 1)
    expect(nm[1]! - nm[0]!).toBeCloseTo(3, 1) // back over the same water still adds up
    expect(nm[2]! - nm[1]!).toBeCloseTo(1.5, 1)
  })

  it('without weather: nothing asked', async () => {
    expect(await alongTrack(pool, boatId, new Date(0), new Date(), [])).toEqual([])
  })
})
