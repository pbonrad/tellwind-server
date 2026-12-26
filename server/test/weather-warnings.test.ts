import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import type { Dispatcher, NotifyEvent } from '../src/notify/events.ts'
import { messageFor } from '../src/notify/messages.ts'
import { WeatherAlerts, WEATHER_CHECK_MS } from '../src/notify/weather-alerts.ts'
import { KIEL } from '../src/sim/voyage.ts'
import { KNOT } from '../src/tracks/params.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { forecastSteps, type ForecastStepDto, type WeatherNow, type WeatherWithHours } from '../src/weather/now.ts'
import type { ForecastHour } from '../src/weather/provider.ts'
import { DEFAULT_WEATHER_ALERT, warnedPeriods, weatherWarnings } from '../src/weather/warnings.ts'
import { resetData, testPool } from './helpers/db.ts'
import { weatherValues } from './helpers/weather.ts'
import { rec } from './helpers/voyage.ts'

const NOW = new Date('2026-06-01T12:00:00Z')
const step = (hours: number, over: Partial<ForecastStepDto> = {}): ForecastStepDto => ({
  ts: new Date(NOW.getTime() + hours * 3600_000).toISOString(),
  temperature: 290,
  windSpeed: 5,
  windDirection: Math.PI, // from S
  windGust: 8,
  pressure: 101_300,
  humidity: 0.7,
  clouds: 0.5,
  precipitation: 0,
  rain3h: 0,
  snow3h: 0,
  conditionId: 800,
  condition: 'Clear',
  description: 'clear sky',
  icon: '01d',
  waveHeight: null,
  waveDirection: null,
  wavePeriod: null,
  ...over,
})

describe('weatherWarnings (pure)', () => {
  it('gusts from the threshold within 12 h, the strongest as the peak', () => {
    const forecast = [step(3), step(6, { windGust: 26 * KNOT }), step(9, { windGust: 31 * KNOT, windDirection: (225 * Math.PI) / 180 }), step(15, { windGust: 40 * KNOT })]
    expect(weatherWarnings(forecast, DEFAULT_WEATHER_ALERT, NOW)).toEqual([
      { kind: 'gusts', from: step(5).ts, to: step(9).ts, peakAt: step(9).ts, gust: 31 * KNOT, direction: (225 * Math.PI) / 180 },
    ])
    expect(weatherWarnings(forecast, { gustKn: 35, thunder: true }, NOW)).toEqual([])
  })

  it('a gust warning stays until 3 kn below the threshold', () => {
    const forecast = [step(3, { windGust: 23 * KNOT })]
    expect(weatherWarnings(forecast, DEFAULT_WEATHER_ALERT, NOW)).toEqual([])
    expect(weatherWarnings(forecast, DEFAULT_WEATHER_ALERT, NOW, ['gusts'])).toHaveLength(1)
  })

  it('thunderstorms unless switched off', () => {
    const forecast = [step(3), step(6, { conditionId: 211 }), step(9, { conditionId: 202 })]
    expect(weatherWarnings(forecast, DEFAULT_WEATHER_ALERT, NOW)).toEqual([
      { kind: 'thunder', from: step(5).ts, to: step(9).ts, peakAt: step(6).ts, gust: 8, direction: Math.PI },
    ])
    expect(weatherWarnings(forecast, { gustKn: 25, thunder: false }, NOW)).toEqual([])
  })

  it('by the hour: a thunderstorm from 16 to 18 is told so, not at 19 where its 3-hour step ends', () => {
    const at = (h: number, over: Partial<ForecastHour> = {}): ForecastHour => ({ ...weatherValues(new Date(Date.UTC(2026, 5, 1, h)), { windGust: 8, conditionId: 800, ...over }), precipitation: null })
    const hours = [13, 14, 15, 16, 17, 18, 19].map((h) => at(h, h === 17 || h === 18 ? { conditionId: 211 } : {}))
    expect(forecastSteps(hours, NOW).ahead.map((s) => s.conditionId)).toEqual([800, 211])
    const read = hours.map((h) => ({ ts: h.observedAt.toISOString(), windGust: h.windGust, windDirection: h.windDirection, conditionId: h.conditionId }))
    const period = { from: '2026-06-01T16:00:00.000Z', to: '2026-06-01T18:00:00.000Z' }
    expect(weatherWarnings(read, DEFAULT_WEATHER_ALERT, NOW)).toMatchObject([{ kind: 'thunder', ...period, peakAt: '2026-06-01T17:00:00.000Z' }])
    expect(warnedPeriods(read, DEFAULT_WEATHER_ALERT, NOW)).toEqual([period])
  })

  it('the running hour counts, one that is over does not', () => {
    const now = new Date(NOW.getTime() + 20 * 60_000)
    expect(weatherWarnings([step(0, { windGust: 30 * KNOT })], DEFAULT_WEATHER_ALERT, now)).toEqual([])
    expect(weatherWarnings([step(1, { windGust: 30 * KNOT })], DEFAULT_WEATHER_ALERT, now)).toMatchObject([{ from: step(0).ts, to: step(1).ts }])
  })

  it('periods of such gusts or thunderstorms, hours in a row as one, also beyond 12 h', () => {
    const forecast = [step(-1, { windGust: 30 * KNOT }), step(3, { windGust: 26 * KNOT }), step(4, { conditionId: 211 }), step(5, { windGust: 23 * KNOT }), step(15, { windGust: 25 * KNOT })]
    const period = (from: number, to: number) => ({ from: step(from).ts, to: step(to).ts })
    expect(warnedPeriods(forecast, DEFAULT_WEATHER_ALERT, NOW)).toEqual([period(2, 4), period(14, 15)])
    expect(warnedPeriods(forecast, { gustKn: 25, thunder: false }, NOW, ['gusts'])).toEqual([period(2, 3), period(4, 5), period(14, 15)])
  })

  it('the dashboard marks what its warning says: a lull inside, and a spell going on after 12 h to its end', () => {
    const hours = Array.from({ length: 24 }, (_, i) => step(i + 1, { windGust: [3, 4, 7, 10, 11, 12, 13, 14, 20].includes(i + 1) ? (i + 1 === 14 ? 33 : 27) * KNOT : 8 }))
    const span = { from: step(2).ts, to: step(14).ts }
    const warnings = weatherWarnings(hours, DEFAULT_WEATHER_ALERT, NOW, [], { wholeSpell: true })
    expect(warnings).toMatchObject([{ kind: 'gusts', ...span, peakAt: step(14).ts, gust: 33 * KNOT }])
    expect(warnedPeriods(hours, DEFAULT_WEATHER_ALERT, NOW, [], warnings)).toEqual([span, { from: step(19).ts, to: step(20).ts }])
    // notifications and the widget: the next 12 hours only
    expect(weatherWarnings(hours, DEFAULT_WEATHER_ALERT, NOW)).toMatchObject([{ to: step(12).ts, gust: 27 * KNOT }])
  })

  it('messages say how strong, from where and when', () => {
    const gusts = messageFor('Blue Haven', { kind: 'weather', warning: { kind: 'gusts', from: step(6).ts, to: step(6).ts, peakAt: step(5).ts, gust: 31 * KNOT, direction: (225 * Math.PI) / 180 }, place: { name: 'Kiel', country: 'DE' } }, 'https://b/boats/1?tab=weather', NOW)
    expect(gusts).toMatchObject({ title: 'Gusts up to 31 kn SW', body: 'Blue Haven, Kiel: strongest in about 5 hours.', priority: 'high' })
    const stronger = messageFor('Blue Haven', { kind: 'weather', stronger: true, warning: { kind: 'gusts', from: step(6).ts, to: step(6).ts, peakAt: step(5).ts, gust: 40 * KNOT, direction: null } }, undefined, NOW)
    expect(stronger.title).toBe('Stronger gusts: up to 40 kn')
    const thunder = messageFor('Blue Haven', { kind: 'weather', warning: { kind: 'thunder', from: step(1).ts, to: step(2).ts, peakAt: step(2).ts, gust: null, direction: null } }, undefined, NOW)
    expect(thunder.title).toBe('Thunderstorms expected')
    expect(thunder.body).toBe('Blue Haven: first in about 1 hour.')
  })
})

describe('weather warnings (worker step)', () => {
  const BOAT = 'urn:mrn:signalk:uuid:dddddddd-0000-0000-0000-0000000000w1'
  const quiet = { info() {}, warn() {}, error() {}, debug() {} }
  let pool: Pool
  let boatId: string
  let sent: NotifyEvent[]
  let forecast: ForecastStepDto[]
  let wants = true
  const fakeNow = { at: async () => ({ hours: forecast }) as unknown as WeatherWithHours } as unknown as WeatherNow
  const capture: Dispatcher = {
    async send(_boat, event) {
      sent.push(event)
    },
    async wants(_boat, kind) {
      return wants && kind === 'weather'
    },
  }

  beforeAll(async () => {
    pool = await testPool()
  })
  afterAll(async () => {
    await pool.end()
  })
  beforeEach(async () => {
    await resetData(pool)
    boatId = (await upsertBoat(pool, BOAT)).id
    const keyId = (await createKey(pool, BOAT)).key.id
    await storeBatch(pool, {
      boatId,
      apiKeyId: keyId,
      sentAt: NOW.toISOString(),
      records: [rec('2026-06-01T11:55:00Z', { 'navigation.position': { latitude: KIEL.lat, longitude: KIEL.lon }, 'navigation.speedOverGround': 0 })],
    })
    // the first look records the boat's state (boat_alerts)
    await new BackgroundWorker({ pool, log: quiet }).runOnce(NOW)
    sent = []
    wants = true
  })

  it('once per episode, again after the forecast was clear; every 30 min at most; only when wanted', async () => {
    const alerts = new WeatherAlerts(pool, fakeNow, { reverse: async () => ({ place: { name: 'Kiel', country: 'DE' }, raw: null }) })
    const run = (at: Date) => alerts.run({ dispatchers: [capture], log: quiet, now: at })
    const later = (n: number) => new Date(NOW.getTime() + n * WEATHER_CHECK_MS)
    forecast = [step(3, { windGust: 30 * KNOT })]
    expect(await run(NOW)).toBe(1)
    expect(sent.map((e) => e.kind === 'weather' && e.warning.kind)).toEqual(['gusts'])
    expect(sent[0]).toMatchObject({ place: { name: 'Kiel' } }) // the place of the fix the forecast is for
    forecast = [step(3, { windGust: 35 * KNOT, conditionId: 211 })]
    expect(await run(new Date(NOW.getTime() + 60_000))).toBe(0) // checked 1 min ago
    expect(await run(later(1))).toBe(1) // thunder is new, gusts go on
    forecast = [step(3)]
    expect(await run(later(2))).toBe(0)
    forecast = [step(3, { windGust: 30 * KNOT })]
    expect(await run(later(3))).toBe(1) // a new episode
    wants = false
    forecast = [step(3, { conditionId: 211 })]
    expect(await run(later(4))).toBe(0)
  })

  it('again in the same spell when the gusts are forecast 8 kn stronger than told, also in small steps; easing is no news', async () => {
    let covered = false
    const alerts = new WeatherAlerts(pool, fakeNow, undefined, () => covered)
    const audiences: unknown[] = []
    const dispatcher: Dispatcher = {
      ...capture,
      async send(boat, event, audience) {
        audiences.push(audience)
        await capture.send(boat, event)
      },
    }
    let n = 0
    const run = async (kn: number) => {
      sent = []
      audiences.length = 0
      forecast = [step(20, { windGust: kn * KNOT })].map((s) => ({ ...s, ts: new Date(NOW.getTime() + n * WEATHER_CHECK_MS + 5 * 3600_000).toISOString() }))
      await alerts.run({ dispatchers: [dispatcher], log: quiet, now: new Date(NOW.getTime() + n++ * WEATHER_CHECK_MS) })
      return sent.map((e) => (e.kind === 'weather' ? [Math.round(e.warning.gust! / KNOT), e.stronger ?? false] : null))
    }
    expect(await run(26)).toEqual([[26, false]])
    expect(await run(30)).toEqual([])
    expect(await run(34)).toEqual([[34, true]])
    expect(await run(26)).toEqual([])
    expect(await run(41)).toEqual([])
    // during a watched passage only those without "gets worse"; the others when it is over
    covered = true
    expect(await run(42)).toEqual([[42, true]])
    expect(audiences).toEqual([{ kind: 'passageWorse', on: false }])
    covered = false
    expect(await run(42)).toEqual([[42, false]])
    expect(audiences).toEqual([{ kind: 'passageWorse', on: true }])
    // told before the strongest gust was kept: not again because of the update
    await pool.query(`UPDATE boat_alerts SET weather = '{"kinds": ["gusts"]}' WHERE boat_id = $1`, [boatId])
    expect(await run(50)).toEqual([])
    expect(await run(58)).toEqual([[58, true]])
  })
})
