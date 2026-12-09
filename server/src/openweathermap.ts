import type { Geocoder, Place } from './tracks/geocode.ts'

/** OpenWeatherMap: place names only (track ends, home harbour); weather comes from Open-Meteo (0.13). */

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
