import { callCost, type CallBudget, type WeatherUse } from './weather/budget.ts'
import { PAST_HOURS } from './weather/provider.ts'
import type {
  Forecast,
  ForecastHour,
  ForecastSeries,
  HistoryPoint,
  MarineValues,
  Waves,
  WaterCurrent,
  WeatherReading,
  WeatherService,
  WeatherValues,
  WindField,
} from './weather/provider.ts'
import { windVector } from './weather/provider.ts'
import { wmoCondition } from './weather/wmo.ts'

/**
 * Open-Meteo (https://open-meteo.com, release 0.13): current weather, the hourly forecast, history for
 * late data and imports, waves (marine API) and wind for the map overlay. No key on the free plan
 * (non-commercial use); with `apiKey` the `customer-` hosts of the paid plans. Data under CC BY 4.0: the
 * web app credits "Weather data by Open-Meteo.com" wherever it shows it.
 */

const WEATHER_VARS = [
  'temperature_2m',
  'apparent_temperature',
  'relative_humidity_2m',
  'pressure_msl',
  'cloud_cover',
  'visibility',
  'wind_speed_10m',
  'wind_direction_10m',
  'wind_gusts_10m',
  'rain',
  'showers',
  'snowfall',
  'weather_code',
  'is_day',
] as const
const MARINE_VARS = [
  'wave_height',
  'wave_direction',
  'wave_period',
  'swell_wave_height',
  'swell_wave_direction',
  'swell_wave_period',
  'sea_surface_temperature',
  'ocean_current_velocity',
  'ocean_current_direction',
  'sea_level_height_msl',
] as const
/**
 * With the peak period, for short chop: along a route (0.18) and for every recorded observation (0.20, a track's
 * rating); the dashboard's forecast does without it.
 */
const PEAK_MARINE_VARS = [...MARINE_VARS, 'wave_peak_period'] as const
const RAIN_VARS = ['rain', 'showers', 'snowfall'] as const
const WIND_VARS = ['wind_speed_10m', 'wind_direction_10m'] as const

/** Hours of forecast (Open-Meteo's marine model reaches 8 days). */
export const FORECAST_HOURS = 7 * 24
/** Locations per request (keeps URLs short). */
export const MAX_LOCATIONS = 50
/** The forecast API takes start dates back to about 3 months; older days come from the archives. */
const FORECAST_API_DAYS = 85
const HISTORICAL_FORECAST_FROM = Date.UTC(2022, 0, 1)
const ARCHIVE_FROM = Date.UTC(1940, 0, 1)
/** Open-Meteo's marine archive has currents from 2022 (sea level from late 2022; waves earlier, unused). */
export const MARINE_FROM = Date.UTC(2022, 0, 1)
const DAY = 86_400_000

type Api = 'forecast' | 'marine' | 'historical' | 'archive'
const HOSTS: Record<Api, [host: string, path: string]> = {
  forecast: ['api', '/v1/forecast'],
  marine: ['marine-api', '/v1/marine'],
  historical: ['historical-forecast-api', '/v1/forecast'],
  archive: ['archive-api', '/v1/archive'],
}

type Row = Record<string, number | null | undefined>
interface Hourly {
  time: number[]
  [name: string]: Array<number | null> | number[]
}
interface Answer {
  current?: Row & { time: number }
  hourly?: Hourly
  daily?: { time: number[]; sunrise?: number[]; sunset?: number[] }
  [key: string]: unknown
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const scale = (v: unknown, f: number, add = 0) => {
  const n = num(v)
  return n === null ? null : add ? Math.round((n * f + add) * 100) / 100 : n * f // K without float noise
}
const ratio = (v: unknown) => {
  const n = num(v)
  return n === null ? null : n / 100 // division keeps 82 % exactly 0.82
}
const RAD = Math.PI / 180
const KELVIN = 273.15
/** Snowfall in cm of snow → mm of water (Open-Meteo: 7 cm of snow ≈ 10 mm of water). */
const snowWater = (cm: unknown) => scale(cm, 10 / 7)
const sum = (...vs: unknown[]) => {
  const ns = vs.map(num).filter((n) => n !== null)
  return ns.length ? ns.reduce((a, b) => a + b, 0) : null
}

/** One hour (or the current block) of the hourly arrays as a row. */
function rowAt(h: Hourly | undefined, i: number): Row {
  const row: Row = {}
  if (!h) return row
  for (const [k, arr] of Object.entries(h)) if (Array.isArray(arr)) row[k] = (arr as Array<number | null>)[i] ?? null
  return row
}

function wavesFrom(m: Row | undefined): Waves | null {
  if (!m) return null
  const waves: Waves = {
    height: num(m.wave_height),
    direction: scale(m.wave_direction, RAD),
    period: num(m.wave_period),
    swellHeight: num(m.swell_wave_height),
    swellDirection: scale(m.swell_wave_direction, RAD),
    swellPeriod: num(m.swell_wave_period),
    ...(m.wave_peak_period !== undefined && { peakPeriod: num(m.wave_peak_period) }),
  }
  return Object.values(waves).some((v) => v !== null) ? waves : null
}

/** Open-Meteo units (°C, hPa, %, m/s, °, m, mm, cm of snow) → Signal K units. */
export function valuesFrom(w: Row, m: Row | undefined, at: Date, rain?: Row): WeatherValues {
  const r = rain ?? w
  return {
    observedAt: at,
    temperature: scale(w.temperature_2m, 1, KELVIN),
    feelsLike: scale(w.apparent_temperature, 1, KELVIN),
    pressure: scale(w.pressure_msl, 100),
    humidity: ratio(w.relative_humidity_2m),
    windSpeed: num(w.wind_speed_10m),
    windDirection: scale(w.wind_direction_10m, RAD),
    windGust: num(w.wind_gusts_10m),
    clouds: ratio(w.cloud_cover),
    visibility: num(w.visibility),
    rain1h: sum(r.rain, r.showers),
    snow1h: snowWater(r.snowfall),
    ...wmoCondition(num(w.weather_code), num(w.is_day)),
    waves: wavesFrom(m),
    seaTemperature: scale(m?.sea_surface_temperature, 1, KELVIN),
    waterCurrent: currentFrom(m),
    seaLevel: num(m?.sea_level_height_msl),
  }
}

/** Velocity in m/s (`wind_speed_unit=ms` applies to it too) and the direction it flows to. */
function currentFrom(m: Row | undefined): WaterCurrent | null {
  if (!m) return null
  const current: WaterCurrent = { drift: num(m.ocean_current_velocity), set: scale(m.ocean_current_direction, RAD) }
  return current.drift !== null || current.set !== null ? current : null
}

/** Index of the hour nearest `at` in `times` (Unix seconds, ascending); -1 if none within an hour. */
export function nearestHour(times: number[], at: Date): number {
  const s = at.getTime() / 1000
  let best = -1
  for (let i = 0; i < times.length; i++) {
    if (best < 0 || Math.abs(times[i]! - s) < Math.abs(times[best]! - s)) best = i
  }
  return best >= 0 && Math.abs(times[best]! - s) <= 3600 ? best : -1
}

const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10)

/** Which archive answers for a day (UTC midnight, ms); undefined before every archive. */
export function historyApi(day: number, now: number): Api | undefined {
  if (day >= now - FORECAST_API_DAYS * DAY) return 'forecast'
  if (day >= HISTORICAL_FORECAST_FROM) return 'historical'
  if (day >= ARCHIVE_FROM) return 'archive'
  return undefined
}

export interface OpenMeteoOptions {
  apiKey?: string
  budget?: CallBudget
  fetch?: typeof fetch
  now?: () => number
}

export class OpenMeteo implements WeatherService {
  readonly source = 'open-meteo' as const
  readonly #apiKey: string | undefined
  readonly #budget: CallBudget | undefined
  readonly #fetch: typeof fetch
  readonly #now: () => number

  constructor(opts: OpenMeteoOptions = {}) {
    this.#apiKey = opts.apiKey
    this.#budget = opts.budget
    this.#fetch = opts.fetch ?? fetch
    this.#now = opts.now ?? Date.now
  }

  /**
   * GET one endpoint. Errors carry only the API, the HTTP status and Open-Meteo's reason, never the URL
   * (it holds the positions and, on paid plans, the key). The caller books the calls first, weather and sea together,
   * so that a spent budget never gives an answer without the sea.
   */
  async #get(api: Api, params: Record<string, string>): Promise<Answer[]> {
    const [host, path] = HOSTS[api]
    const url = new URL(path, `https://${this.#apiKey ? 'customer-' : ''}${host}.open-meteo.com`)
    url.search = new URLSearchParams({
      ...params,
      wind_speed_unit: 'ms',
      timeformat: 'unixtime',
      ...(this.#apiKey ? { apikey: this.#apiKey } : {}),
    }).toString()
    let res: Response
    try {
      res = await this.#fetch(url, { signal: AbortSignal.timeout(15_000) })
    } catch (err) {
      const cause = (err as { cause?: { code?: string } }).cause?.code ?? (err as Error).name
      throw new Error(`Open-Meteo ${api} request failed (${cause})`)
    }
    if (!res.ok) {
      const reason = await res
        .json()
        .then((b: unknown) => {
          const reason = (b as { reason?: unknown } | null)?.reason
          return typeof reason === 'string' ? `: ${reason.slice(0, 200)}` : ''
        })
        .catch(() => '')
      throw new Error(`Open-Meteo ${api} failed: HTTP ${res.status}${reason}`)
    }
    const body = (await res.json()) as Answer | Answer[]
    const list = Array.isArray(body) ? body : [body]
    if (!list.every((a) => a && typeof a === 'object')) throw new Error(`Open-Meteo ${api}: unexpected response`)
    return list
  }

  #book(use: WeatherUse, weather: number, marine: number): void {
    this.#budget?.take({ ...(weather ? { weather } : {}), ...(marine ? { marine } : {}) }, use)
  }

  /** Marine data where the sea has it; a failure only leaves out the waves. */
  async #marine(params: Record<string, string>): Promise<Answer[] | undefined> {
    try {
      return await this.#get('marine', params)
    } catch {
      return undefined
    }
  }

  async current(lat: number, lon: number): Promise<WeatherReading> {
    const at = { latitude: String(lat), longitude: String(lon) }
    this.#book('current', callCost(1, WEATHER_VARS.length + RAIN_VARS.length), callCost(1, PEAK_MARINE_VARS.length))
    const [[w], m] = await Promise.all([
      this.#get('forecast', { ...at, current: WEATHER_VARS.join(','), hourly: RAIN_VARS.join(','), past_hours: '1', forecast_hours: '1' }),
      this.#marine({ ...at, current: PEAK_MARINE_VARS.join(',') }),
    ])
    const cur = w?.current
    if (!cur || typeof cur.time !== 'number') throw new Error('Open-Meteo forecast: unexpected response')
    // rain and snow of the last full hour (the current block covers only 15 minutes)
    const h = w.hourly
    const i = h ? h.time.findLastIndex((t) => t <= cur.time) : -1
    const marine = m?.[0]?.current
    return {
      values: valuesFrom(cur, marine, new Date(cur.time * 1000), i >= 0 ? rowAt(h, i) : {}),
      source: 'open-meteo',
      raw: { weather: w, ...(m ? { marine: m[0] } : {}) },
    }
  }

  async forecast(lat: number, lon: number): Promise<Forecast> {
    const at = { latitude: String(lat), longitude: String(lon), past_hours: String(PAST_HOURS), forecast_hours: String(FORECAST_HOURS) }
    const vars = [...WEATHER_VARS, 'precipitation_probability']
    this.#book('current', callCost(1, vars.length + 2), callCost(1, MARINE_VARS.length))
    const [[w], m] = await Promise.all([
      this.#get('forecast', { ...at, hourly: vars.join(','), daily: 'sunrise,sunset', timezone: 'auto', forecast_days: '2' }),
      this.#marine({ ...at, hourly: MARINE_VARS.join(',') }),
    ])
    const h = w?.hourly
    if (!h || !Array.isArray(h.time)) throw new Error('Open-Meteo forecast: unexpected response')
    const mh = m?.[0]?.hourly
    const hours = h.time.map((t, i): ForecastHour => {
      const row = rowAt(h, i)
      const j = mh ? mh.time.indexOf(t) : -1
      return {
        ...valuesFrom(row, j >= 0 ? rowAt(mh, j) : undefined, new Date(t * 1000)),
        precipitation: ratio(row.precipitation_probability),
      }
    })
    const d = w.daily
    const unix = (v: unknown) => (num(v) === null ? null : new Date(num(v)! * 1000))
    return { hours, sun: { rise: unix(d?.sunrise?.[0]), set: unix(d?.sunset?.[0]) }, source: 'open-meteo' }
  }

  async history(points: HistoryPoint[]): Promise<Array<WeatherReading | null>> {
    const out: Array<WeatherReading | null> = points.map(() => null)
    // one request per archive and day, for up to MAX_LOCATIONS points
    const groups = new Map<string, { api: Api; day: string; idx: number[] }>()
    const now = this.#now()
    points.forEach((p, i) => {
      const day = Math.floor(p.at.getTime() / DAY) * DAY
      const api = historyApi(day, now)
      if (!api) return
      const k = `${api} ${day}`
      const g = groups.get(k) ?? { api, day: isoDay(day), idx: [] }
      g.idx.push(i)
      groups.set(k, g)
    })
    const asked = [...groups.values()].reduce((n, g) => n + g.idx.length, 0)
    if (!asked) return out
    // all at once: stopped part way, the caller would throw away what was already paid for
    this.#book('history', callCost(asked, WEATHER_VARS.length), callCost(asked, PEAK_MARINE_VARS.length))
    for (const g of groups.values()) {
      for (let s = 0; s < g.idx.length; s += MAX_LOCATIONS) {
        const idx = g.idx.slice(s, s + MAX_LOCATIONS)
        const params = {
          latitude: idx.map((i) => points[i]!.lat).join(','),
          longitude: idx.map((i) => points[i]!.lon).join(','),
          start_date: g.day,
          end_date: g.day,
        }
        const [weather, marine] = await Promise.all([
          this.#get(g.api, { ...params, hourly: WEATHER_VARS.join(',') }),
          this.#marine({ ...params, hourly: PEAK_MARINE_VARS.join(',') }),
        ])
        idx.forEach((pi, n) => {
          const h = weather[n]?.hourly
          if (!h || !Array.isArray(h.time)) return
          const k = nearestHour(h.time, points[pi]!.at)
          if (k < 0) return
          const row = rowAt(h, k)
          const mh = marine?.[n]?.hourly
          const j = mh ? mh.time.indexOf(h.time[k]!) : -1
          const mrow = j >= 0 ? rowAt(mh, j) : undefined
          out[pi] = {
            values: valuesFrom(row, mrow, new Date(h.time[k]! * 1000)),
            source: 'open-meteo',
            raw: { api: g.api, time: h.time[k], weather: row, ...(mrow ? { marine: mrow } : {}) },
          }
        })
      }
    }
    return out
  }

  async seaLevels(lat: number, lon: number, from: Date, to: Date): Promise<{ times: Date[]; levels: Array<number | null> }> {
    const [first, last] = [from, to].map((d) => Math.floor(d.getTime() / DAY) * DAY) as [number, number]
    this.#book('history', 0, callCost(1, 1, (last - first) / DAY + 1))
    const [answer] = await this.#get(
      'marine',
      {
        latitude: String(lat),
        longitude: String(lon),
        start_date: isoDay(first),
        end_date: isoDay(last),
        hourly: 'sea_level_height_msl',
      },
    )
    const h = answer?.hourly
    if (!h || !Array.isArray(h.time)) return { times: [], levels: [] }
    const levels = (h.sea_level_height_msl as Array<number | null> | undefined) ?? []
    return { times: h.time.map((t) => new Date(t * 1000)), levels: h.time.map((_, i) => num(levels[i])) }
  }

  async marine(points: HistoryPoint[]): Promise<Array<MarineValues | null>> {
    const out: Array<MarineValues | null> = points.map(() => null)
    const days = new Map<number, number[]>()
    points.forEach((p, i) => {
      const day = Math.floor(p.at.getTime() / DAY) * DAY
      if (day < MARINE_FROM) return
      days.set(day, [...(days.get(day) ?? []), i])
    })
    const asked = [...days.values()].reduce((n, idx) => n + idx.length, 0)
    if (!asked) return out
    this.#book('history', 0, callCost(asked, PEAK_MARINE_VARS.length)) // all at once, as `history`
    for (const [day, all] of days) {
      for (let s = 0; s < all.length; s += MAX_LOCATIONS) {
        const idx = all.slice(s, s + MAX_LOCATIONS)
        const answers = await this.#get(
          'marine',
          {
            latitude: idx.map((i) => points[i]!.lat).join(','),
            longitude: idx.map((i) => points[i]!.lon).join(','),
            start_date: isoDay(day),
            end_date: isoDay(day),
            hourly: PEAK_MARINE_VARS.join(','),
          },
        )
        idx.forEach((pi, n) => {
          const h = answers[n]?.hourly
          if (!h || !Array.isArray(h.time)) return
          const k = nearestHour(h.time, points[pi]!.at)
          if (k < 0) return
          const m = rowAt(h, k)
          out[pi] = { waves: wavesFrom(m), seaTemperature: scale(m.sea_surface_temperature, 1, KELVIN), waterCurrent: currentFrom(m), seaLevel: num(m.sea_level_height_msl) }
        })
      }
    }
    return out
  }

  /**
   * The hourly forecast at many points (weather along a planned route): forecast and marine API, chunks of
   * MAX_LOCATIONS. A failing marine request only leaves out the sea values.
   */
  async series(points: Array<{ lat: number; lon: number }>, hours: number): Promise<ForecastSeries> {
    const out: ForecastSeries = { times: [], points: [] }
    const vars = [...WEATHER_VARS, 'precipitation_probability']
    for (let s = 0; s < points.length; s += MAX_LOCATIONS) {
      const chunk = points.slice(s, s + MAX_LOCATIONS)
      const params = {
        latitude: chunk.map((p) => p.lat).join(','),
        longitude: chunk.map((p) => p.lon).join(','),
        forecast_hours: String(hours),
      }
      this.#book('route', callCost(chunk.length, vars.length), callCost(chunk.length, PEAK_MARINE_VARS.length))
      const [weather, marine] = await Promise.all([
        this.#get('forecast', { ...params, hourly: vars.join(',') }),
        this.#marine({ ...params, hourly: PEAK_MARINE_VARS.join(',') }),
      ])
      chunk.forEach((_, n) => {
        const h = weather[n]?.hourly
        if (!out.times.length && h && Array.isArray(h.time)) out.times = h.time.map((t) => new Date(t * 1000))
        const mh = marine?.[n]?.hourly
        out.points.push(
          out.times.map((t) => {
            const sec = t.getTime() / 1000
            const i = h && Array.isArray(h.time) ? h.time.indexOf(sec) : -1
            if (i < 0) return null
            const row = rowAt(h, i)
            const j = mh && Array.isArray(mh.time) ? mh.time.indexOf(sec) : -1
            const values = valuesFrom(row, j >= 0 ? rowAt(mh, j) : undefined, t)
            return { ...values, waterCurrent: values.waterCurrent && { ...values.waterCurrent, ocean: true }, precipitation: ratio(row.precipitation_probability) }
          }),
        )
      })
    }
    return out
  }

  async wind(points: Array<{ lat: number; lon: number }>, hours: number): Promise<WindField> {
    const field: WindField = { times: [], points: [] }
    for (let s = 0; s < points.length; s += MAX_LOCATIONS) {
      const chunk = points.slice(s, s + MAX_LOCATIONS)
      this.#book('wind', callCost(chunk.length, WIND_VARS.length), 0)
      const answers = await this.#get(
        'forecast',
        {
          latitude: chunk.map((p) => p.lat).join(','),
          longitude: chunk.map((p) => p.lon).join(','),
          hourly: WIND_VARS.join(','),
          forecast_hours: String(hours),
        },
      )
      chunk.forEach((_, n) => {
        const h = answers[n]?.hourly
        if (!field.times.length && h) field.times = h.time.map((t) => new Date(t * 1000))
        const u: Array<number | null> = []
        const v: Array<number | null> = []
        field.times.forEach((t, i) => {
          const k = h ? h.time.indexOf(t.getTime() / 1000) : -1
          const r = k >= 0 ? rowAt(h, k) : {}
          const vec = windVector(num(r.wind_speed_10m), scale(r.wind_direction_10m, RAD))
          u[i] = vec.u
          v[i] = vec.v
        })
        field.points.push({ u, v })
      })
    }
    return field
  }
}
