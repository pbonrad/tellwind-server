import type { Pool } from '../db.ts'

/** A reverse-geocoded place. `country` is the ISO 3166-1 alpha-2 code. */
export interface Place {
  name: string
  state?: string
  country: string
}

export interface Geocoder {
  /** Nearest place, or null if there is none (e.g. far out at sea). Throws on transient failures. */
  reverse(lat: number, lon: number): Promise<{ place: Place | null; raw: unknown }>
}

interface OwmPlace {
  name: string
  state?: string
  country: string
  local_names?: Record<string, string>
}

/** OpenWeatherMap Geocoding API (https://openweathermap.org/api/geocoding-api), reverse lookup. */
export class OpenWeatherMapGeocoder implements Geocoder {
  readonly #apiKey: string
  readonly #fetch: typeof fetch

  constructor(apiKey: string, fetchFn: typeof fetch = fetch) {
    this.#apiKey = apiKey
    this.#fetch = fetchFn
  }

  async reverse(lat: number, lon: number): Promise<{ place: Place | null; raw: unknown }> {
    const url = new URL('https://api.openweathermap.org/geo/1.0/reverse')
    url.search = new URLSearchParams({ lat: String(lat), lon: String(lon), limit: '1', appid: this.#apiKey }).toString()
    let res: Response
    try {
      res = await this.#fetch(url, { signal: AbortSignal.timeout(10_000) })
    } catch (err) {
      // Never pass on the original error: its message could contain the URL with the API key.
      const cause = (err as { cause?: { code?: string } }).cause?.code ?? (err as Error).name
      throw new Error(`OpenWeatherMap geocoding request failed (${cause})`)
    }
    if (!res.ok) throw new Error(`OpenWeatherMap geocoding failed: HTTP ${res.status}`)
    const body = (await res.json()) as OwmPlace[]
    const r = Array.isArray(body) ? body[0] : undefined
    if (!r?.name || !r.country) return { place: null, raw: null }
    return { place: { name: r.name, ...(r.state ? { state: r.state } : {}), country: r.country }, raw: r }
  }
}

interface PendingLookup {
  id: string
  side: 'start' | 'end'
  lat: number
  lon: number
  key: string
}

/**
 * Looks up start places of all tracks and end places of finished tracks whose endpoint has no
 * place yet (or moved to other rounded coordinates). Results are cached by rounded coordinates
 * (~1 km), so rebuilt or nearby tracks cost no extra API calls. Stops at the first failure;
 * the next run retries.
 */
export async function geocodePending(
  pool: Pool,
  geocoder: Geocoder,
  opts: { finishedBefore: Date; limit?: number },
): Promise<{ lookedUp: number; apiCalls: number }> {
  const key = (col: string) =>
    `round(ST_Y(${col}::geometry)::numeric, 2)::text || ',' || round(ST_X(${col}::geometry)::numeric, 2)::text`
  const { rows } = await pool.query<PendingLookup>(
    `WITH t AS (
       SELECT id, start_place_key, end_place_key, (ended OR end_ts < $1) AS finished,
              ST_Y(start_position::geometry) AS slat, ST_X(start_position::geometry) AS slon,
              ST_Y(end_position::geometry) AS elat, ST_X(end_position::geometry) AS elon,
              ${key('start_position')} AS skey, ${key('end_position')} AS ekey
         FROM tracks
     )
     SELECT id::text, 'start' AS side, slat AS lat, slon AS lon, skey AS key FROM t
      WHERE start_place_key IS DISTINCT FROM skey
     UNION ALL
     SELECT id::text, 'end', elat, elon, ekey FROM t
      WHERE finished AND end_place_key IS DISTINCT FROM ekey
     LIMIT $2`,
    [opts.finishedBefore, opts.limit ?? 50],
  )

  let apiCalls = 0
  for (const job of rows) {
    const cached = await pool.query<{ result: Place | null }>('SELECT result FROM geocode_cache WHERE key = $1', [job.key])
    let place: Place | null
    if (cached.rowCount) {
      place = cached.rows[0]!.result
    } else {
      apiCalls++
      place = (await geocoder.reverse(job.lat, job.lon)).place
      await pool.query('INSERT INTO geocode_cache (key, result) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING', [
        job.key,
        place === null ? null : JSON.stringify(place),
      ])
    }
    const col = job.side === 'start' ? 'start' : 'end'
    await pool.query(`UPDATE tracks SET ${col}_place = $2, ${col}_place_key = $3 WHERE id = $1`, [
      job.id,
      place === null ? null : JSON.stringify(place),
      job.key,
    ])
  }
  return { lookedUp: rows.length, apiCalls }
}
