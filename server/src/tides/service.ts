import type { Water } from '../seascape/waters.ts'
import type { Forecast, ForecastSeries, HistoryPoint, MarineValues, WeatherReading, WeatherService, WindField } from '../weather/provider.ts'
import { REACH_M, TIDAL_M, type TideGauges } from './gauges.ts'

/**
 * The weather service with the sea level of tide gauges (0.36.0). Open-Meteo's ocean model has high water 1 to 1½ hours
 * early in the Wadden Sea, and a tide in the IJsselmeer. Compared on 2026-12-25 with measurements of 26 days: of 123 Dutch and German
 * gauges 118 predict the curve to within 10 minutes, the model at none of 93 (high water itself up to half an hour off at IJmuiden
 * and Lauwersoog, whose tops are flat). So:
 * - within FULL_M of a gauge its tide counts, from the three nearest, nearer ones more; from there to REACH_M more and more the model's
 * - in a lake beside tidal water there is no sea level
 * - where the nearest gauge has no tide (the Baltic) the model stays: it knows the wind
 * - inland (no sea or lake close by) only a gauge within INLAND_M counts, else the model stays
 * The gauges' tide knows no wind. Predictions, never for navigation.
 */
export const FULL_M = 20_000
export const INLAND_M = 10_000
const NEAREST = 3
const DAY = 86_400_000
const PLACES = 2000

export interface TideOptions {
  /** What water lies at a place; none: DEPTHS_ENABLED=false, lakes are not known. */
  water?: ((lat: number, lon: number) => Promise<Water>) | undefined
  log?: { warn(obj: object, msg: string): void } | undefined
}

/** The three nearest gauges with a tide, nearer ones count more; the weights add up to 1. */
export function weighed(near: { id: string; range: number; distance: number }[]): { id: string; weight: number }[] {
  const gauges = near.filter((g) => g.range >= TIDAL_M).slice(0, NEAREST).map((g) => ({ id: g.id, weight: 1 / Math.max(500, g.distance) ** 2 }))
  const sum = gauges.reduce((s, g) => s + g.weight, 0)
  return gauges.map((g) => ({ ...g, weight: g.weight / sum }))
}

/** `share`: how much the gauges count (1: only they do), the rest is the model's. */
type Place = 'model' | 'lake' | { share: number; gauges: { id: string; weight: number }[] }

export class TidalWeather implements WeatherService {
  readonly #service: WeatherService
  readonly #gauges: Pick<TideGauges, 'near' | 'levels'>
  readonly #opts: TideOptions
  readonly #places = new Map<string, { until: number; place: Promise<Place> }>()

  constructor(service: WeatherService, gauges: Pick<TideGauges, 'near' | 'levels'>, opts: TideOptions = {}) {
    this.#service = service
    this.#gauges = gauges
    this.#opts = opts
  }

  get source() {
    return this.#service.source
  }

  async current(lat: number, lon: number): Promise<WeatherReading> {
    const reading = await this.#service.current(lat, lon)
    return this.#reading(lat, lon, reading)
  }

  async forecast(lat: number, lon: number): Promise<Forecast> {
    const forecast = await this.#service.forecast(lat, lon)
    const levels = await this.#shown(lat, lon, forecast.hours.map((h) => h.observedAt), forecast.hours.map((h) => h.seaLevel))
    return { ...forecast, hours: forecast.hours.map((h, i) => ({ ...h, seaLevel: levels[i]! })) }
  }

  async history(points: HistoryPoint[]): Promise<Array<WeatherReading | null>> {
    const readings = await this.#service.history(points)
    return Promise.all(readings.map((r, i) => (r ? this.#reading(points[i]!.lat, points[i]!.lon, r) : null)))
  }

  /** Stored for good, so it throws when the gauges cannot be asked: the rows wait for a later run. */
  async marine(points: HistoryPoint[]): Promise<Array<MarineValues | null>> {
    const values = await this.#service.marine(points)
    return Promise.all(
      values.map(async (m, i) => {
        const { lat, lon, at } = points[i]!
        return m && { ...m, seaLevel: (await this.#levels(lat, lon, [at], [m.seaLevel]))[0]! }
      }),
    )
  }

  /** As `marine`: throws rather than answering with the model's tide. */
  async seaLevels(lat: number, lon: number, from: Date, to: Date): Promise<{ times: Date[]; levels: Array<number | null> }> {
    const { times, levels } = await this.#service.seaLevels(lat, lon, from, to)
    return { times, levels: await this.#levels(lat, lon, times, levels) }
  }

  wind(points: Array<{ lat: number; lon: number }>, hours: number): Promise<WindField> {
    return this.#service.wind(points, hours)
  }

  async series(points: Array<{ lat: number; lon: number }>, hours: number): Promise<ForecastSeries> {
    const series = await this.#service.series(points, hours)
    return {
      ...series,
      points: await Promise.all(
        series.points.map(async (row, i) => {
          const levels = await this.#shown(points[i]!.lat, points[i]!.lon, series.times, row.map((h) => h?.seaLevel ?? null))
          return row.map((h, k) => h && { ...h, seaLevel: levels[k]! })
        }),
      ),
    }
  }

  async #reading(lat: number, lon: number, reading: WeatherReading): Promise<WeatherReading> {
    const { values } = reading
    try {
      const [seaLevel] = await this.#levels(lat, lon, [values.observedAt], [values.seaLevel])
      return { ...reading, values: { ...values, seaLevel: seaLevel! } }
    } catch (err) {
      this.#failed(err)
      return { ...reading, values: { ...values, seaLevel: null, seaLevelLater: true } }
    }
  }

  /** For what is shown now: no sea level rather than a wrong one when the gauges cannot be asked. */
  async #shown(lat: number, lon: number, times: Date[], model: Array<number | null>): Promise<Array<number | null>> {
    try {
      return await this.#levels(lat, lon, times, model)
    } catch (err) {
      this.#failed(err)
      return model.map(() => null)
    }
  }

  #failed(err: unknown): void {
    this.#opts.log?.warn({ err: { message: (err as Error).message } }, 'tide gauges failed')
  }

  async #levels(lat: number, lon: number, times: Date[], model: Array<number | null>): Promise<Array<number | null>> {
    // on land and far up rivers the model has none either
    if (!model.some((v) => v !== null)) return model
    const place = await this.#place(lat, lon)
    if (place === 'model') return model
    if (place === 'lake') return model.map(() => null)
    const t = times.map((d) => d.getTime())
    const tides = await Promise.all(place.gauges.map((g) => this.#gauges.levels(g.id, t)))
    return model.map((v, i) => {
      if (v === null) return null
      const tide = tides.reduce((sum, levels, k) => sum + levels[i]! * place.gauges[k]!.weight, 0)
      return tide * place.share + v * (1 - place.share)
    })
  }

  /** Per 0.01° (about 1 km), for a day. */
  #place(lat: number, lon: number): Promise<Place> {
    const key = `${lat.toFixed(2)},${lon.toFixed(2)}`
    const known = this.#places.get(key)
    if (known && known.until > Date.now()) return known.place
    const place = this.#find(lat, lon)
    this.#places.delete(key)
    this.#places.set(key, { until: Date.now() + DAY, place })
    place.catch(() => this.#places.get(key)?.place === place && this.#places.delete(key))
    if (this.#places.size > PLACES) this.#places.delete(this.#places.keys().next().value!)
    return place
  }

  async #find(lat: number, lon: number): Promise<Place> {
    const near = await this.#gauges.near(lat, lon)
    if (!near.length || near[0]!.range < TIDAL_M) return 'model'
    const water = await (this.#opts.water?.(lat, lon) ?? 'unknown')
    if (water === 'lake') return 'lake'
    const first = near[0]!.distance
    if (water === 'inland' && first > INLAND_M) return 'model'
    return { share: Math.min(1, (REACH_M - first) / (REACH_M - FULL_M)), gauges: weighed(near) }
  }
}
