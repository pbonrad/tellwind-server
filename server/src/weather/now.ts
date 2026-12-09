import type { OwmCurrentWeather, OwmForecast, WeatherNowProvider } from '../openweathermap.ts'
import { HttpError } from '../errors.ts'
import { extractWeather } from './observe.ts'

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
}

/**
 * The weather at the boat's position now (mooring mode, release 0.12): fetched when a page asks,
 * never stored. Waves (Open-Meteo, 0.13) and tides may join it later.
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
  }
  /** Today's sunrise and sunset at the position; null during polar day or night. */
  sun: { rise: string | null; set: string | null }
  forecast: ForecastStepDto[]
  /** Test data (SIMULATED_WEATHER), not OpenWeatherMap. */
  simulated: boolean
}

/** Answers are kept this long per place (the free OpenWeatherMap plan allows 60 calls a minute, 1M a month). */
export const WEATHER_NOW_TTL = 10 * 60_000
/** Places are rounded to 0.01° (~1 km) for the cache: the weather is no finer. */
const key = (lat: number, lon: number) => `${lat.toFixed(2)},${lon.toFixed(2)}`
const MAX_ENTRIES = 1000

const unix = (s: unknown) => (typeof s === 'number' && Number.isFinite(s) ? new Date(s * 1000).toISOString() : null)
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

export function weatherNowDto(lat: number, lon: number, current: OwmCurrentWeather, forecast: OwmForecast): WeatherNowDto {
  const { observedAt, ...rest } = extractWeather(current)
  const sys = current.sys as { sunrise?: number; sunset?: number } | undefined
  return {
    position: { latitude: lat, longitude: lon },
    current: { observedAt: observedAt.toISOString(), ...rest },
    sun: { rise: unix(sys?.sunrise ?? forecast.city?.sunrise), set: unix(sys?.sunset ?? forecast.city?.sunset) },
    forecast: forecast.list.map((step) => {
      const w = extractWeather(step)
      return {
        ts: w.observedAt.toISOString(),
        temperature: w.temperature,
        windSpeed: w.windSpeed,
        windDirection: w.windDirection,
        windGust: w.windGust,
        pressure: w.pressure,
        humidity: w.humidity,
        clouds: w.clouds,
        precipitation: num(step.pop),
        rain3h: num(step.rain?.['3h']),
        snow3h: num(step.snow?.['3h']),
        conditionId: w.conditionId,
        condition: w.condition,
        description: w.description,
        icon: w.icon,
      }
    }),
    simulated: current.simulated === true,
  }
}

/**
 * Current weather and forecast by place, cached for WEATHER_NOW_TTL; requests for the same place
 * while one is under way share it. Failures are not cached (the next page load tries again).
 */
export class WeatherNow {
  readonly #provider: WeatherNowProvider
  readonly #now: () => number
  readonly #cache = new Map<string, { at: number; value: Promise<WeatherNowDto> }>()

  constructor(provider: WeatherNowProvider, now: () => number = Date.now) {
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
    // the clients' errors never contain the key or the URL (openweathermap.ts)
    log?.warn({ err: { message: (err as Error).message } }, 'weather now failed')
    throw unavailable()
  }
}
