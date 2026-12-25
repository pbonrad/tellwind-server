import type { Pool } from '../db.ts'
import type { Water } from '../seascape/waters.ts'
import type { WeatherService } from '../weather/provider.ts'
import { Kept, TIDAL_M, type TideGauges } from './gauges.ts'
import { FULL_M, INLAND_M, weighed } from './service.ts'

/**
 * How high the water stands at a place in the next days (0.36.0), for the depths along a route: the tide of the nearest gauges, and
 * what the wind adds or takes. For the wind Open-Meteo's ocean model is good, though its tide is not: its average over 25 hours less
 * its average over a year. Compared on 2026-12-25 with Rijkswaterstaat's measurements at Den Helder, Harlingen and Lauwersoog in
 * September and December: forecasts of up to 3 days ahead halve the error of the tide alone (from about 0.3 m to 0.15 m), 5 days
 * ahead 0.2 m, 7 days ahead still a little better than none. In December the water at Harlingen was at worst 0.87 m lower than the
 * tide alone and 0.46 m lower than with the wind.
 * Unlike the sea level shown elsewhere (service.ts) there is nothing where no gauge is near: the model's tide is too far off
 * to say when a boat can pass. A forecast, never for navigation.
 */
const HOUR = 3_600_000
const DAY = 24 * HOUR
/** Squares of so many degrees share the wind's part: the model's own cells are about 8 km. */
const SQUARE = 0.2
const YEAR_MS = 365 * DAY
const MEAN_KEPT_MS = 180 * DAY
/** Fewer hours than this say nothing about a year. */
const YEAR_HOURS = 300 * 24
const FORECAST_MS = HOUR
const PAUSE_MS = 5 * 60_000
/** Half of the 25 hours an average is taken over: two tides. */
const HALF_DAY = 12

/** No tide there (the Baltic): the water stays at its lowest level; unknown: no gauge near enough. */
export type Levels = { levels: number[]; windUntil: number | null } | 'tideless' | 'unknown'
type Wind = { from: number; hours: (number | null)[] } | null

export interface WaterLevelOptions {
  pool: Pool
  gauges: Pick<TideGauges, 'near' | 'levels'>
  /** Open-Meteo as it answers, without the gauges; none: the tide alone. */
  model?: Pick<WeatherService, 'seaLevels'> | undefined
  water?: ((lat: number, lon: number) => Promise<Water>) | undefined
  log?: { warn(obj: object, msg: string): void } | undefined
  now?: () => number
}

export class WaterLevels {
  readonly #opts: WaterLevelOptions
  readonly #now: () => number
  readonly #winds = new Kept<{ until: number; wind: Wind }>()

  constructor(opts: WaterLevelOptions) {
    this.#opts = opts
    this.#now = opts.now ?? Date.now
  }

  /**
   * The level (m above mean sea level) at each time (ms). `sea`: known not to be a lake. Throws when the gauges cannot be asked;
   * without the model it is the tide alone.
   */
  async at(lat: number, lon: number, times: number[], sea = false): Promise<Levels> {
    const { gauges, water: waterAt } = this.#opts
    const near = await gauges.near(lat, lon)
    const water = await (waterAt?.(lat, lon) ?? 'unknown')
    if (water === 'lake' && !sea) return 'tideless'
    // a gauge behind the dam may be the nearest
    const tidal = near.filter((g) => g.range >= TIDAL_M)
    const reach = water === 'inland' ? INLAND_M : FULL_M
    if (!tidal.length || tidal[0]!.distance > reach) return near.length && near[0]!.distance <= reach ? 'tideless' : 'unknown'
    const used = weighed(tidal)
    const [wind, ...tides] = await Promise.all([this.#wind(lat, lon), ...used.map((g) => gauges.levels(g.id, times))])
    let windUntil: number | null = null
    const levels = times.map((t, i) => {
      const tide = used.reduce((sum, g, k) => sum + g.weight * tides[k]![i]!, 0)
      const more = windAt(wind, t)
      if (more !== null) windUntil = Math.max(windUntil ?? t, t)
      return tide + (more ?? 0)
    })
    return { levels, windUntil }
  }

  /**
   * What the wind adds to the tide at a place at each time (m), for a curve: after its forecast's end it fades out over a day
   * rather than leave a step there; null before and after.
   */
  async wind(lat: number, lon: number, times: number[]): Promise<(number | null)[]> {
    const wind = await this.#wind(lat, lon)
    const last = wind ? wind.hours.findLastIndex((v) => v !== null) : -1
    if (!wind || last < 0) return times.map(() => null)
    const end = wind.from + last * HOUR
    return times.map((t) => (t > end && t < end + DAY ? wind.hours[last]! * (1 - (t - end) / DAY) : windAt(wind, t)))
  }

  async #wind(lat: number, lon: number): Promise<Wind> {
    const { model } = this.#opts
    if (!model) return null
    const [x, y] = [Math.floor(lon / SQUARE), Math.floor(lat / SQUARE)]
    const load = async () => {
      try {
        const mean = await this.#mean(model, x, y, lat, lon)
        const wind = mean === null ? null : await this.#forecast(model, mean, lat, lon)
        return { until: this.#now() + FORECAST_MS, wind }
      } catch (err) {
        this.#opts.log?.warn({ err: { message: (err as Error).message } }, 'wind on the water level failed, the tide alone')
        return { until: this.#now() + PAUSE_MS, wind: null }
      }
    }
    const key = `${x}/${y}`
    const known = await this.#winds.get(key, load)
    return (known.until > this.#now() ? known : await this.#winds.get(`${key}/${known.until}`, load)).wind
  }

  async #forecast(model: Pick<WeatherService, 'seaLevels'>, mean: number, lat: number, lon: number): Promise<Wind> {
    const { times, levels } = await model.seaLevels(lat, lon, new Date(this.#now() - DAY), new Date(this.#now() + 8 * DAY))
    if (!times.length) return null
    const hours = levels.map((_, i) => {
      const day = levels.slice(Math.max(0, i - HALF_DAY), i + HALF_DAY + 1)
      const known = day.filter((v) => v !== null)
      return known.length === 2 * HALF_DAY + 1 ? known.reduce((s, v) => s + v, 0) / known.length - mean : null
    })
    return { from: times[0]!.getTime(), hours }
  }

  async #mean(model: Pick<WeatherService, 'seaLevels'>, x: number, y: number, lat: number, lon: number): Promise<number | null> {
    const { pool } = this.#opts
    const { rows } = await pool.query<{ mean: number | null; fetched_at: Date }>('SELECT mean, fetched_at FROM tide_means WHERE x = $1 AND y = $2', [x, y])
    const old = rows[0]
    if (old && old.fetched_at.getTime() + MEAN_KEPT_MS > this.#now()) return old.mean
    try {
      const { levels } = await model.seaLevels(lat, lon, new Date(this.#now() - YEAR_MS), new Date(this.#now() - DAY))
      const known = levels.filter((v) => v !== null)
      const mean = known.length < YEAR_HOURS ? null : known.reduce((s, v) => s + v, 0) / known.length
      await pool.query(
        `INSERT INTO tide_means (x, y, mean, fetched_at) VALUES ($1, $2, $3, $4)
         ON CONFLICT (x, y) DO UPDATE SET mean = EXCLUDED.mean, fetched_at = EXCLUDED.fetched_at`,
        [x, y, mean, new Date(this.#now())],
      )
      return mean
    } catch (err) {
      if (!old) throw err
      return old.mean
    }
  }
}

/** What the wind adds at a time (m), between two hours; null outside the forecast. */
function windAt(wind: Wind, t: number): number | null {
  if (!wind) return null
  const k = (t - wind.from) / HOUR
  const [a, b] = [wind.hours[Math.floor(k)] ?? null, wind.hours[Math.ceil(k)] ?? null]
  return a === null || b === null ? null : a + (b - a) * (k - Math.floor(k))
}
