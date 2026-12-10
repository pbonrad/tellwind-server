import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import type { Forecast, ForecastHour, WaterCurrent, Waves, WeatherReading, WeatherService, WeatherSource } from './provider.ts'

/** One forecast step (3 hours), Signal K units like stored weather. */
export interface ForecastStepDto {
  ts: string
  temperature: number | null
  windSpeed: number | null
  windDirection: number | null
  windGust: number | null
  pressure: number | null
  humidity: number | null
  clouds: number | null
  /** Probability of precipitation, 0..1. */
  precipitation: number | null
  /** Rain and snow in the 3 hours up to `ts` (mm). */
  rain3h: number | null
  snow3h: number | null
  conditionId: number | null
  condition: string | null
  description: string | null
  icon: string | null
  /** Significant wave height at `ts` (m); null without marine data. */
  waveHeight: number | null
}

/**
 * The weather at the boat's position now (mooring mode, release 0.12; under way too since 0.13): fetched
 * when a page asks, never stored. Water current and tide since 0.13.1.
 */
export interface WeatherNowDto {
  position: { latitude: number; longitude: number }
  current: {
    observedAt: string
    temperature: number | null
    feelsLike: number | null
    pressure: number | null
    humidity: number | null
    windSpeed: number | null
    windDirection: number | null
    windGust: number | null
    clouds: number | null
    visibility: number | null
    rain1h: number | null
    snow1h: number | null
    conditionId: number | null
    condition: string | null
    description: string | null
    icon: string | null
    waves: Waves | null
    seaTemperature: number | null
    waterCurrent: WaterCurrent | null
    seaLevel: number | null
  }
  /** The sea level's way and the next high and low water, from the hourly forecast; null without sea level. */
  tide: TideDto | null
  /** Today's sunrise and sunset at the position; null during polar day or night. */
  sun: { rise: string | null; set: string | null }
  forecast: ForecastStepDto[]
  /** How the air pressure changes, as the barometric tendency over TREND_HOURS; null when unknown. */
  pressureTrend: PressureTrendDto | null
  source: WeatherSource
  /** Test data (SIMULATED_WEATHER), not Open-Meteo. */
  simulated: boolean
}

/**
 * `trend`: the sea level in the next hour against now (steady within TIDE_STEADY). `high` / `low`: the next
 * turn of each within TIDE_HOURS, only where the sea level moves at least TIDAL_RANGE there (else, as in the
 * Baltic, it is mostly wind and the turns say little); times between the hours by a parabola through three.
 */
export interface TideDto {
  trend: 'rising' | 'falling' | 'steady'
  high: TideTurnDto | null
  low: TideTurnDto | null
}
export interface TideTurnDto {
  ts: string
  /** m above mean sea level */
  height: number
}

export const TIDE_STEADY = 0.02
export const TIDAL_RANGE = 0.3
export const TIDE_HOURS = 25

export function tideFrom(now: { at: Date; seaLevel: number | null }, hours: ForecastHour[]): TideDto | null {
  if (now.seaLevel === null) return null
  const ahead = hours.filter((h) => h.observedAt > now.at && h.observedAt.getTime() <= now.at.getTime() + TIDE_HOURS * 3_600_000)
  const series = [{ t: now.at.getTime(), v: now.seaLevel }, ...ahead.filter((h) => h.seaLevel !== null).map((h) => ({ t: h.observedAt.getTime(), v: h.seaLevel! }))]
  const next = series[1]
  const change = next ? next.v - now.seaLevel : 0
  const trend = Math.abs(change) < TIDE_STEADY ? 'steady' : change > 0 ? 'rising' : 'falling'
  const values = series.map((p) => p.v)
  const tidal = values.length > 2 && Math.max(...values) - Math.min(...values) >= TIDAL_RANGE
  let high: TideTurnDto | null = null
  let low: TideTurnDto | null = null
  if (tidal) {
    for (let i = 1; i < series.length - 1; i++) {
      const [a, b, c] = [series[i - 1]!, series[i]!, series[i + 1]!]
      const isHigh = b.v > a.v && b.v >= c.v
      const isLow = b.v < a.v && b.v <= c.v
      if (!isHigh && !isLow) continue
      // vertex of the parabola through the three: shift (in steps) and height
      const curve = a.v - 2 * b.v + c.v
      const shift = curve === 0 ? 0 : (0.5 * (a.v - c.v)) / curve
      const step = (c.t - a.t) / 2
      const turn = { ts: new Date(b.t + shift * step).toISOString(), height: Math.round((b.v - 0.25 * (a.v - c.v) * shift) * 100) / 100 }
      if (isHigh && !high) high = turn
      if (isLow && !low) low = turn
      if (high && low) break
    }
  }
  return { trend, high, low }
}

/**
 * Pressure change over TREND_HOURS (Pa). `observed`: the current pressure against the boat's own stored
 * weather from about that long ago at the same place (recorded while the boat is online); `forecast`:
 * the forecast's first steps, when no such observation exists (e.g. the boat has been offline).
 */
export interface PressureTrendDto {
  change: number
  basis: 'observed' | 'forecast'
}

/** The barometric tendency is read over 3 hours (as in shipping forecasts). */
export const TREND_HOURS = 3
const HOUR = 3_600_000
/** Stored observations this close count as the same place. */
const TREND_RADIUS_M = 5000

/** The trend from the forecast's first step to the one TREND_HOURS later, scaled to TREND_HOURS. */
export function forecastTrend(forecast: ForecastStepDto[]): PressureTrendDto | null {
  const steps = forecast.filter((s) => s.pressure !== null)
  const first = steps[0]
  if (!first) return null
  const t0 = Date.parse(first.ts)
  const later = steps.find((s) => Date.parse(s.ts) - t0 >= TREND_HOURS * HOUR * 0.99)
  if (!later) return null
  const hours = (Date.parse(later.ts) - t0) / HOUR
  return { change: ((later.pressure! - first.pressure!) * TREND_HOURS) / hours, basis: 'forecast' }
}

/**
 * The weather with the observed trend when the boat's stored weather has one (2.5–4 hours before the
 * current observation, within TREND_RADIUS_M, outside hidden ranges); else the forecast's trend stays.
 * Per boat, so applied after the per-place cache.
 */
export async function withObservedTrend(pool: Pool, boatId: number | string, w: WeatherNowDto): Promise<WeatherNowDto> {
  const now = w.current.pressure
  if (now === null) return w
  const at = Date.parse(w.current.observedAt)
  const { rows } = await pool.query<{ observed_at: Date; pressure: number }>(
    `SELECT observed_at, pressure FROM weather_observations
      WHERE boat_id = $1 AND pressure IS NOT NULL AND NOT is_hidden(boat_id, record_ts)
        AND observed_at BETWEEN $2 AND $3
        AND ST_DWithin(position, ST_SetSRID(ST_MakePoint($4, $5), 4326)::geography, $6)
      ORDER BY abs(extract(epoch FROM observed_at - $7::timestamptz))
      LIMIT 1`,
    [
      boatId,
      new Date(at - (TREND_HOURS + 1) * HOUR),
      new Date(at - (TREND_HOURS - 0.5) * HOUR),
      w.position.longitude,
      w.position.latitude,
      TREND_RADIUS_M,
      new Date(at - TREND_HOURS * HOUR),
    ],
  )
  const old = rows[0]
  if (!old) return w
  const hours = (at - old.observed_at.getTime()) / HOUR
  return { ...w, pressureTrend: { change: ((now - old.pressure) * TREND_HOURS) / hours, basis: 'observed' } }
}

/** Answers are kept this long per place (Open-Meteo updates its models hourly; 10,000 calls a day). */
export const WEATHER_NOW_TTL = 10 * 60_000
/** Places are rounded to 0.01° (~1 km) for the cache: the weather is no finer. */
const key = (lat: number, lon: number) => `${lat.toFixed(2)},${lon.toFixed(2)}`
const MAX_ENTRIES = 1000
const STEP = 3 * 3_600_000

/**
 * Hourly forecast → 3-hour steps (the web app's forecast list): a step at each full 3 hours (UTC) after
 * `now`; values of that hour, rain and snow summed over the 3 hours up to it, the highest gust and chance
 * of precipitation among them, and the sky of a thunderstorm hour among them (else of that hour).
 */
export function forecastSteps(hours: ForecastHour[], now: Date): ForecastStepDto[] {
  const steps: ForecastStepDto[] = []
  const max = (vs: Array<number | null>) => (vs.some((v) => v !== null) ? Math.max(...vs.filter((v) => v !== null)) : null)
  const sum = (vs: Array<number | null>) => (vs.some((v) => v !== null) ? vs.reduce<number>((a, v) => a + (v ?? 0), 0) : null)
  for (const [i, h] of hours.entries()) {
    const t = h.observedAt.getTime()
    if (t <= now.getTime() || t % STEP !== 0) continue
    const span = hours.slice(Math.max(0, i - 2), i + 1).filter((x) => x.observedAt.getTime() > t - STEP)
    // a thunderstorm in any of the 3 hours shows (and warns, weather/warnings.ts), not only one on the full hour
    const sky = span.find((x) => x.conditionId !== null && x.conditionId >= 200 && x.conditionId < 300) ?? h
    steps.push({
      ts: h.observedAt.toISOString(),
      temperature: h.temperature,
      windSpeed: h.windSpeed,
      windDirection: h.windDirection,
      windGust: max(span.map((x) => x.windGust)),
      pressure: h.pressure,
      humidity: h.humidity,
      clouds: h.clouds,
      precipitation: max(span.map((x) => x.precipitation)),
      rain3h: sum(span.map((x) => x.rain1h)),
      snow3h: sum(span.map((x) => x.snow1h)),
      conditionId: sky.conditionId,
      condition: sky.condition,
      description: sky.description,
      icon: sky.icon,
      waveHeight: h.waves?.height ?? null,
    })
  }
  return steps
}

export function weatherNowDto(lat: number, lon: number, current: WeatherReading, forecast: Forecast): WeatherNowDto {
  const { observedAt, ...rest } = current.values
  // steps after the current weather (the service's clock, not ours)
  const steps = forecastSteps(forecast.hours, observedAt)
  return {
    position: { latitude: lat, longitude: lon },
    current: { observedAt: observedAt.toISOString(), ...rest },
    sun: { rise: forecast.sun.rise?.toISOString() ?? null, set: forecast.sun.set?.toISOString() ?? null },
    forecast: steps,
    pressureTrend: forecastTrend(steps),
    tide: tideFrom({ at: observedAt, seaLevel: current.values.seaLevel }, forecast.hours),
    source: current.source,
    simulated: current.source === 'simulated',
  }
}

/**
 * Current weather and forecast by place, cached for WEATHER_NOW_TTL; requests for the same place
 * while one is under way share it. Failures are not cached (the next page load tries again).
 */
export class WeatherNow {
  readonly #provider: Pick<WeatherService, 'current' | 'forecast'>
  readonly #now: () => number
  readonly #cache = new Map<string, { at: number; value: Promise<WeatherNowDto> }>()

  constructor(provider: Pick<WeatherService, 'current' | 'forecast'>, now: () => number = Date.now) {
    this.#provider = provider
    this.#now = now
  }

  at(lat: number, lon: number): Promise<WeatherNowDto> {
    const k = key(lat, lon)
    const now = this.#now()
    const hit = this.#cache.get(k)
    if (hit && now - hit.at < WEATHER_NOW_TTL) return hit.value
    const value = Promise.all([this.#provider.current(lat, lon), this.#provider.forecast(lat, lon)]).then(([c, f]) =>
      weatherNowDto(lat, lon, c, f),
    )
    this.#cache.delete(k)
    this.#cache.set(k, { at: now, value })
    value.catch(() => {
      if (this.#cache.get(k)?.value === value) this.#cache.delete(k)
    })
    // oldest first in a Map: drop the oldest beyond the limit
    while (this.#cache.size > MAX_ENTRIES) this.#cache.delete(this.#cache.keys().next().value!)
    return value
  }
}

/** For the routes: the weather at a position, or 503 without a weather service or when it fails. */
export async function weatherAt(
  weather: WeatherNow | undefined,
  p: { latitude: number; longitude: number },
  log?: { warn(obj: object, msg: string): void },
): Promise<WeatherNowDto> {
  const unavailable = () => new HttpError(503, 'unavailable', 'Weather is not available', { 'Retry-After': '60' })
  if (!weather) throw unavailable()
  try {
    return await weather.at(p.latitude, p.longitude)
  } catch (err) {
    // the client's errors never contain the URL or a key (openmeteo.ts)
    log?.warn({ err: { message: (err as Error).message } }, 'weather now failed')
    throw unavailable()
  }
}
