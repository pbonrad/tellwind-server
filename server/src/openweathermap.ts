import type { Geocoder, Place } from './tracks/geocode.ts'

const BASE = 'https://api.openweathermap.org'

/**
 * GET an OpenWeatherMap endpoint. Errors never carry the request URL (it contains the API key):
 * only the HTTP status or the network error code.
 */
async function owmGet(
  fetchFn: typeof fetch,
  path: string,
  params: Record<string, string>,
  apiKey: string,
  what: string,
): Promise<unknown> {
  const url = new URL(path, BASE)
  url.search = new URLSearchParams({ ...params, appid: apiKey }).toString()
  let res: Response
  try {
    res = await fetchFn(url, { signal: AbortSignal.timeout(10_000) })
  } catch (err) {
    const cause = (err as { cause?: { code?: string } }).cause?.code ?? (err as Error).name
    throw new Error(`OpenWeatherMap ${what} request failed (${cause})`)
  }
  if (!res.ok) throw new Error(`OpenWeatherMap ${what} failed: HTTP ${res.status}`)
  return res.json()
}

interface OwmPlace {
  name: string
  state?: string
  country: string
  local_names?: Record<string, string>
}

/** Geocoding API (https://openweathermap.org/api/geocoding-api), reverse lookup. */
export class OpenWeatherMapGeocoder implements Geocoder {
  readonly #apiKey: string
  readonly #fetch: typeof fetch

  constructor(apiKey: string, fetchFn: typeof fetch = fetch) {
    this.#apiKey = apiKey
    this.#fetch = fetchFn
  }

  async reverse(lat: number, lon: number): Promise<{ place: Place | null; raw: unknown }> {
    const body = await owmGet(
      this.#fetch,
      '/geo/1.0/reverse',
      { lat: String(lat), lon: String(lon), limit: '1' },
      this.#apiKey,
      'geocoding',
    )
    const r = Array.isArray(body) ? (body[0] as OwmPlace | undefined) : undefined
    if (!r?.name || !r.country) return { place: null, raw: null }
    return { place: { name: r.name, ...(r.state ? { state: r.state } : {}), country: r.country }, raw: r }
  }
}

/** Current weather in OpenWeatherMap's "standard" units (K, hPa, %, m/s, deg, m, mm). */
export interface OwmCurrentWeather {
  dt: number
  weather?: Array<{ id: number; main: string; description: string; icon: string }>
  main?: { temp?: number; feels_like?: number; pressure?: number; humidity?: number; [key: string]: unknown }
  wind?: { speed?: number; deg?: number; gust?: number; [key: string]: unknown }
  clouds?: { all?: number; [key: string]: unknown }
  visibility?: number
  rain?: { '1h'?: number }
  snow?: { '1h'?: number }
  [key: string]: unknown
}

export interface WeatherProvider {
  current(lat: number, lon: number): Promise<OwmCurrentWeather>
}

/** 5 day / 3 hour forecast (https://openweathermap.org/forecast5), standard units. */
export interface OwmForecast {
  list: Array<
    OwmCurrentWeather & {
      /** Probability of precipitation, 0..1. */
      pop?: number
      rain?: { '3h'?: number }
      snow?: { '3h'?: number }
    }
  >
  city?: { sunrise?: number; sunset?: number; timezone?: number; [key: string]: unknown }
  [key: string]: unknown
}

/** Weather fetched when a page asks for it (mooring mode), never stored: current weather and the forecast. */
export interface WeatherNowProvider extends WeatherProvider {
  forecast(lat: number, lon: number): Promise<OwmForecast>
}

/** Current Weather API (https://openweathermap.org/current) and the free 5 day / 3 hour forecast. */
export class OpenWeatherMapWeather implements WeatherNowProvider {
  readonly #apiKey: string
  readonly #fetch: typeof fetch

  constructor(apiKey: string, fetchFn: typeof fetch = fetch) {
    this.#apiKey = apiKey
    this.#fetch = fetchFn
  }

  async current(lat: number, lon: number): Promise<OwmCurrentWeather> {
    const body = (await owmGet(
      this.#fetch,
      '/data/2.5/weather',
      { lat: String(lat), lon: String(lon) },
      this.#apiKey,
      'weather',
    )) as OwmCurrentWeather
    if (typeof body?.dt !== 'number') throw new Error('OpenWeatherMap weather: unexpected response')
    return body
  }

  async forecast(lat: number, lon: number): Promise<OwmForecast> {
    const body = (await owmGet(
      this.#fetch,
      '/data/2.5/forecast',
      { lat: String(lat), lon: String(lon) },
      this.#apiKey,
      'forecast',
    )) as OwmForecast
    if (!Array.isArray(body?.list)) throw new Error('OpenWeatherMap forecast: unexpected response')
    return body
  }
}
