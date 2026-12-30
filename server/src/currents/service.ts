import type { Water } from '../seascape/waters.ts'
import type { Forecast, ForecastSeries, HistoryPoint, MarineValues, WaterCurrent, WeatherReading, WeatherService, WindField } from '../weather/provider.ts'
import { inSound } from './bsh.ts'
import type { TidalAtlas } from './atlas.ts'
import type { TidalConstants } from './constants.ts'
import type { CurrentForecast } from './forecast.ts'
import type { Flow } from './grid.ts'

/**
 * The weather service with better currents. Open-Meteo's ocean model (8 km) is no good inshore. Compared on 2026-12-27 with
 * measurements of two weeks at five stations, hours with at least 0.5 kn: at Den Helder and in the Ems it flowed the wrong way half
 * of the time, Rijkswaterstaat's model in 1 hour of about 1300; that one is within 0.2 to 0.45 kn and 20 minutes. So, for each hour:
 * 1. Rijkswaterstaat's forecast (forecast.ts), 48 hours ahead; in the western Baltic BSH's, 3 days (bsh.ts)
 * 2. the tidal current from constants, in the Wadden Sea and the Zeeland delta (constants.ts) and along the German coast (bight.ts)
 * 3. the tidal current from SHOM's atlas (atlas.ts), from the Channel Islands to Brest and off the English coast west of 2° W
 * 4. Open-Meteo's
 * In the narrow Sound there is none: every model compared is too far off there (bsh.ts).
 * In lakes, and on land beside tidal water, there is none, rather than the one of the water next to it. Estimates, never for navigation.
 */
export interface CurrentOptions {
  forecast: Pick<CurrentForecast, 'at'>
  constants: Pick<TidalConstants, 'at'>
  /** None without the tide gauges (TIDES_ENABLED=false). */
  atlas?: Pick<TidalAtlas, 'at'> | undefined
  /** What water lies at a place; none: DEPTHS_ENABLED=false, lakes are not known. */
  water?: ((lat: number, lon: number) => Promise<Water>) | undefined
  log?: { warn(obj: object, msg: string): void } | undefined
  now?: () => number
}

type Model = WaterCurrent | null

const HOUR = 3_600_000
/** Forecasts along routes kept as Open-Meteo gave them. */
const SERIES_KEPT = 50

export class CurrentWeather implements WeatherService {
  readonly #service: WeatherService
  readonly #opts: CurrentOptions
  /** By points: when better currents arrive only those are worked out again, a long route's forecast costs 130 calls. */
  readonly #series = new Map<string, { hour: number; value: Promise<ForecastSeries> }>()

  constructor(service: WeatherService, opts: CurrentOptions) {
    this.#service = service
    this.#opts = opts
  }

  get source() {
    return this.#service.source
  }

  async current(lat: number, lon: number): Promise<WeatherReading> {
    return this.#reading(lat, lon, await this.#service.current(lat, lon), false)
  }

  async forecast(lat: number, lon: number): Promise<Forecast> {
    const forecast = await this.#service.forecast(lat, lon)
    const { currents } = await this.#shown(lat, lon, forecast.hours.map((h) => h.observedAt), forecast.hours.map((h) => h.waterCurrent))
    return { ...forecast, hours: forecast.hours.map((h, i) => ({ ...h, waterCurrent: currents[i]! })) }
  }

  async history(points: HistoryPoint[]): Promise<Array<WeatherReading | null>> {
    const readings = await this.#service.history(points)
    return Promise.all(readings.map((r, i) => (r ? this.#reading(points[i]!.lat, points[i]!.lon, r, true) : null)))
  }

  /** Stored for good, so it throws when the constants cannot be had: the rows wait for a later run. */
  async marine(points: HistoryPoint[]): Promise<Array<MarineValues | null>> {
    const values = await this.#service.marine(points)
    return Promise.all(
      values.map(async (m, i) => {
        const { lat, lon, at } = points[i]!
        return m && { ...m, waterCurrent: (await this.#currents(lat, lon, [at], [m.waterCurrent], true)).currents[0]! }
      }),
    )
  }

  seaLevels(lat: number, lon: number, from: Date, to: Date): Promise<{ times: Date[]; levels: Array<number | null> }> {
    return this.#service.seaLevels(lat, lon, from, to)
  }

  wind(points: Array<{ lat: number; lon: number }>, hours: number): Promise<WindField> {
    return this.#service.wind(points, hours)
  }

  async series(points: Array<{ lat: number; lon: number }>, hours: number): Promise<ForecastSeries> {
    const series = await this.#raw(points, hours)
    return {
      ...series,
      points: await Promise.all(
        series.points.map(async (row, i) => {
          const { currents } = await this.#shown(points[i]!.lat, points[i]!.lon, series.times, row.map((h) => h?.waterCurrent ?? null))
          return row.map((h, k) => h && { ...h, waterCurrent: currents[k]! })
        }),
      ),
    }
  }

  /** The service's own answer, kept until the next full hour (its forecast starts at the hour asked). Failures are not kept. */
  #raw(points: Array<{ lat: number; lon: number }>, hours: number): Promise<ForecastSeries> {
    const key = `${hours} ${points.map((p) => `${p.lat},${p.lon}`).join(';')}`
    const hour = Math.floor((this.#opts.now ?? Date.now)() / HOUR)
    for (const [k, s] of this.#series) if (s.hour !== hour) this.#series.delete(k)
    const known = this.#series.get(key)
    if (known) return known.value
    const value = this.#service.series(points, hours)
    this.#series.set(key, { hour, value })
    value.catch(() => {
      if (this.#series.get(key)?.value === value) this.#series.delete(key)
    })
    if (this.#series.size > SERIES_KEPT) this.#series.delete(this.#series.keys().next().value!)
    return value
  }

  async #reading(lat: number, lon: number, reading: WeatherReading, wait: boolean): Promise<WeatherReading> {
    const { values } = reading
    const { currents, later } = await this.#shown(lat, lon, [values.observedAt], [values.waterCurrent], wait)
    // stored with Open-Meteo's for now; `marine` asks again
    return { ...reading, values: { ...values, waterCurrent: currents[0]!, ...(later ? { marineLater: true } : {}) } }
  }

  /** For what is shown now: Open-Meteo's current when ours fails. */
  async #shown(lat: number, lon: number, times: Date[], model: Model[], wait = false): Promise<{ currents: Model[]; later: boolean }> {
    try {
      return await this.#currents(lat, lon, times, model, wait)
    } catch (err) {
      this.#opts.log?.warn({ err: { message: (err as Error).message } }, 'currents failed')
      return { currents: model, later: true }
    }
  }

  async #currents(lat: number, lon: number, dates: Date[], model: Model[], wait: boolean): Promise<{ currents: Model[]; later: boolean }> {
    const none = { currents: model.map(() => null), later: false }
    if (inSound(lat, lon)) return none
    const times = dates.map((d) => d.getTime())
    const found = await this.#opts.forecast.at(lat, lon, times)
    const dry = found === 'dry'
    const forecast = dry ? null : found
    if (forecast?.every((f) => f)) return { currents: forecast.map((f) => currentOf(f!)), later: false }
    const tide = dry ? null : await this.#opts.constants.at(lat, lon, times, wait)
    if (!Array.isArray(tide)) {
      // also where the forecast has no water: its model ends in the middle of the Alderney Race
      const atlas = (await this.#opts.atlas?.at(lat, lon, times, wait)) ?? null
      const later = tide === 'later' || atlas === 'later'
      if (Array.isArray(atlas)) return { currents: atlas.map((a, i) => currentOf(forecast?.[i] ?? a)), later }
      if (dry || (atlas === 'dry' && !forecast)) return { ...none, later }
      // Open-Meteo's until the high waters are here
      if (atlas === 'later') return { currents: model.map((m, i) => (forecast?.[i] ? currentOf(forecast[i]!) : m)), later }
    }
    // the constants' points lie on the other side of a dike too
    const water = Array.isArray(tide) && !forecast ? await (this.#opts.water?.(lat, lon) ?? 'unknown') : 'sea'
    if (tide === 'far' && !forecast) return none
    if (water === 'lake' || water === 'inland') return none
    // Open-Meteo's reaches into lakes where neither is known, as in the middle of the IJsselmeer; without the depths it stays
    if (tide === null && !forecast && model.some((m) => m) && (await this.#opts.water?.(lat, lon).catch(() => 'unknown')) === 'lake') return none
    return {
      currents: model.map((m, i) => {
        const flow = forecast?.[i] ?? (Array.isArray(tide) ? tide[i] : null)
        // beyond a forecast that Open-Meteo's is no match for
        return flow ? currentOf(flow) : tide === 'far' ? null : m && forecast ? { ...m, rough: true } : m
      }),
      later: tide === 'later',
    }
  }
}

const currentOf = ([u, v]: Flow): WaterCurrent => ({ drift: Math.hypot(u, v), set: (Math.atan2(u, v) + 2 * Math.PI) % (2 * Math.PI) })
