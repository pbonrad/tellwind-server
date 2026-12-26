import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import type { Forecast, ForecastHour, WaterCurrent, Waves, WeatherReading, WeatherService, WeatherSource } from './provider.ts'
import { isTidal, tideTurns, type TideTurn, type TideTurnDto } from './tide.ts'

export { TIDAL_RANGE, type TideTurnDto } from './tide.ts'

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
  /** Direction the waves come from (rad) and their mean period (s) at `ts`. */
  waveDirection: number | null
  wavePeriod: number | null
}

/** What the weather warnings read of a forecast hour: the values for the hour up to `ts`. */
export interface WarningHour {
  ts: string
  windGust: number | null
  windDirection: number | null
  conditionId: number | null
}

/** With the hours for the warnings (weather/warnings.ts), which are never sent to a browser: `weatherAt` leaves them out. */
export type WeatherWithHours = WeatherNowDto & { hours: WarningHour[] }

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
  /** The steps up to the current weather, about a day back: the past part of today's row. Not in `forecast`, whose readers (warnings, widget) look ahead. */
  earlier: ForecastStepDto[]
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

export const TIDE_STEADY = 0.02
export const TIDE_HOURS = 25

export function tideFrom(now: { at: Date; seaLevel: number | null }, hours: ForecastHour[]): TideDto | null {
  if (now.seaLevel === null) return null
  const ahead = hours.filter((h) => h.observedAt > now.at && h.observedAt.getTime() <= now.at.getTime() + TIDE_HOURS * 3_600_000)
  const series = [{ t: now.at.getTime(), v: now.seaLevel }, ...ahead.filter((h) => h.seaLevel !== null).map((h) => ({ t: h.observedAt.getTime(), v: h.seaLevel! }))]
  const next = series[1]
  const change = next ? next.v - now.seaLevel : 0
  const trend = Math.abs(change) < TIDE_STEADY ? 'steady' : change > 0 ? 'rising' : 'falling'
  const turns = isTidal(series) ? tideTurns(series) : []
  const first = (kind: TideTurn['kind']): TideTurnDto | null => {
    const turn = turns.find((x) => x.kind === kind)
    return turn ? { ts: turn.ts, height: turn.height } : null
  }
  return { trend, high: first('high'), low: first('low') }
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
 * Hourly forecast → 3-hour steps (the web app's forecast list): a step at each full 3 hours (UTC), those up
 * to `now` in `earlier`, the later ones in `ahead`; values of that hour, rain and snow summed over the 3 hours up to it, the
 * highest gust and chance of precipitation among them, and the sky of a thunderstorm hour among them (else of that
 * hour). In the step under way only the hours from the current one on count for those three: a gust that is over warns nobody.
 */
export function forecastSteps(hours: ForecastHour[], now: Date): { earlier: ForecastStepDto[]; ahead: ForecastStepDto[] } {
  const earlier: ForecastStepDto[] = []
  const ahead: ForecastStepDto[] = []
  const max = (vs: Array<number | null>) => (vs.some((v) => v !== null) ? Math.max(...vs.filter((v) => v !== null)) : null)
  const sum = (vs: Array<number | null>) => (vs.some((v) => v !== null) ? vs.reduce<number>((a, v) => a + (v ?? 0), 0) : null)
  for (const [i, h] of hours.entries()) {
    const t = h.observedAt.getTime()
    if (t % STEP !== 0) continue
    const past = t <= now.getTime()
    // the first hours' step would lack a part of its rain
    if (past && t - 2 * HOUR < hours[0]!.observedAt.getTime()) continue
    const span = hours.slice(Math.max(0, i - 2), i + 1).filter((x) => x.observedAt.getTime() > t - STEP)
    const rest = past ? span : span.filter((x) => x.observedAt.getTime() > now.getTime() - HOUR)
    // a thunderstorm in any of the 3 hours shows (and warns, weather/warnings.ts), not only one on the full hour
    const sky = rest.find((x) => x.conditionId !== null && x.conditionId >= 200 && x.conditionId < 300) ?? h
    ;(past ? earlier : ahead).push({
      ts: h.observedAt.toISOString(),
      temperature: h.temperature,
      windSpeed: h.windSpeed,
      windDirection: h.windDirection,
      windGust: max(rest.map((x) => x.windGust)),
      pressure: h.pressure,
      humidity: h.humidity,
      clouds: h.clouds,
      precipitation: max(rest.map((x) => x.precipitation)),
      rain3h: sum(span.map((x) => x.rain1h)),
      snow3h: sum(span.map((x) => x.snow1h)),
      conditionId: sky.conditionId,
      condition: sky.condition,
      description: sky.description,
      icon: sky.icon,
      waveHeight: h.waves?.height ?? null,
      waveDirection: h.waves?.direction ?? null,
      wavePeriod: h.waves?.period ?? null,
    })
  }
  return { earlier, ahead }
}

export function weatherNowDto(lat: number, lon: number, current: WeatherReading, forecast: Forecast): WeatherWithHours {
  const { observedAt, seaLevelLater: _, ...rest } = current.values
  // steps after the current weather (the service's clock, not ours)
  const { earlier, ahead } = forecastSteps(forecast.hours, observedAt)
  return {
    position: { latitude: lat, longitude: lon },
    current: { observedAt: observedAt.toISOString(), ...rest },
    sun: { rise: forecast.sun.rise?.toISOString() ?? null, set: forecast.sun.set?.toISOString() ?? null },
    forecast: ahead,
    earlier,
    hours: forecast.hours.map((h) => ({ ts: h.observedAt.toISOString(), windGust: h.windGust, windDirection: h.windDirection, conditionId: h.conditionId })),
    pressureTrend: forecastTrend(ahead),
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
  readonly #cache = new Map<string, { at: number; value: Promise<WeatherWithHours> }>()

  constructor(provider: Pick<WeatherService, 'current' | 'forecast'>, now: () => number = Date.now) {
    this.#provider = provider
    this.#now = now
  }

  at(lat: number, lon: number): Promise<WeatherWithHours> {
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
export async function weatherAt(...args: Parameters<typeof weatherWithHours>): Promise<WeatherNowDto> {
  const { hours: _, ...weather } = await weatherWithHours(...args)
  return weather
}

/** `weatherAt` with the hours the boat's warnings are worked out from. */
export async function weatherWithHours(
  weather: WeatherNow | undefined,
  p: { latitude: number; longitude: number },
  log?: { warn(obj: object, msg: string): void },
): Promise<WeatherWithHours> {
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
