import type { Pool } from '../db.ts'
import type { OwmCurrentWeather, WeatherProvider } from '../openweathermap.ts'
import { haversine } from '../tracks/geo.ts'

export interface WeatherParams {
  /** Only snapshots at most this old (ms) get weather: the API has current weather only. */
  maxAge: number
  /** At most one observation per boat per interval (ms) … */
  interval: number
  /** … unless the boat moved further than this (m) since the last observation. */
  distance: number
}

export const DEFAULT_WEATHER_PARAMS: WeatherParams = {
  maxAge: 15 * 60_000,
  interval: 15 * 60_000,
  distance: 5_000,
}

interface Candidate {
  boat_id: string
  ts: Date
  lat: number
  lon: number
  last_ts: Date | null
  last_lat: number | null
  last_lon: number | null
}

/** OpenWeatherMap standard units → Signal K units (see migration 0004). */
export function extractWeather(w: OwmCurrentWeather) {
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  const scale = (v: unknown, f: number) => {
    const n = num(v)
    return n === null ? null : n * f
  }
  const percent = (v: unknown) => {
    const n = num(v)
    return n === null ? null : n / 100 // division keeps 82 % exactly 0.82
  }
  const c = w.weather?.[0]
  return {
    observedAt: new Date(w.dt * 1000),
    temperature: num(w.main?.temp),
    feelsLike: num(w.main?.feels_like),
    pressure: scale(w.main?.pressure, 100), // hPa → Pa
    humidity: percent(w.main?.humidity), // % → ratio
    windSpeed: num(w.wind?.speed),
    windDirection: scale(w.wind?.deg, Math.PI / 180), // deg → rad
    windGust: num(w.wind?.gust),
    clouds: percent(w.clouds?.all), // % → ratio
    visibility: num(w.visibility),
    rain1h: num(w.rain?.['1h']),
    snow1h: num(w.snow?.['1h']),
    conditionId: num(c?.id),
    condition: c?.main ?? null,
    description: c?.description ?? null,
    icon: c?.icon ?? null,
  }
}

/**
 * Fetches current weather for every boat whose newest positioned snapshot is fresh, when the
 * boat's last observation is at least `interval` older or more than `distance` away.
 * Stops at the first failure (the caller backs off).
 */
export async function recordWeather(
  pool: Pool,
  provider: WeatherProvider,
  now: Date = new Date(),
  params: WeatherParams = DEFAULT_WEATHER_PARAMS,
): Promise<{ fetched: number }> {
  const { rows } = await pool.query<Candidate>(
    `SELECT b.id::text AS boat_id, r.ts, ST_Y(r.position::geometry) AS lat, ST_X(r.position::geometry) AS lon,
            w.record_ts AS last_ts, ST_Y(w.position::geometry) AS last_lat, ST_X(w.position::geometry) AS last_lon
       FROM boats b
       CROSS JOIN LATERAL (
         SELECT ts, position FROM records
          WHERE boat_id = b.id AND position IS NOT NULL AND NOT position_outlier AND NOT is_hidden(boat_id, ts)
          ORDER BY ts DESC LIMIT 1
       ) r
       LEFT JOIN LATERAL (
         SELECT record_ts, position FROM weather_observations
          WHERE boat_id = b.id ORDER BY record_ts DESC LIMIT 1
       ) w ON true
      WHERE r.ts >= $1`,
    [new Date(now.getTime() - params.maxAge)],
  )

  let fetched = 0
  for (const c of rows) {
    if (c.last_ts) {
      if (c.ts.getTime() <= c.last_ts.getTime()) continue
      const due = c.ts.getTime() - c.last_ts.getTime() >= params.interval
      const moved = haversine({ lat: c.lat, lon: c.lon }, { lat: c.last_lat!, lon: c.last_lon! }) > params.distance
      if (!due && !moved) continue
    }
    const raw = await provider.current(c.lat, c.lon)
    await storeObservation(pool, c.boat_id, c.ts, c.lat, c.lon, raw)
    fetched++
  }
  return { fetched }
}

/** Stores one observation for the record at `recordTs` (at most one per record); false if it had one. */
export async function storeObservation(pool: Pool, boatId: string, recordTs: Date, lat: number, lon: number, raw: OwmCurrentWeather): Promise<boolean> {
  const w = extractWeather(raw)
  const res = await pool.query(
    `INSERT INTO weather_observations
       (boat_id, record_ts, observed_at, position, temperature, feels_like, pressure, humidity, wind_speed,
        wind_direction, wind_gust, clouds, visibility, rain_1h, snow_1h, condition_id, condition, description, icon, data)
     VALUES ($1, $2, $3, ST_SetSRID(ST_MakePoint($5, $4), 4326)::geography, $6, $7, $8, $9, $10,
             $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
     ON CONFLICT (boat_id, record_ts) DO NOTHING`,
    [
      boatId, recordTs, w.observedAt, lat, lon, w.temperature, w.feelsLike, w.pressure, w.humidity, w.windSpeed,
      w.windDirection, w.windGust, w.clouds, w.visibility, w.rain1h, w.snow1h, w.conditionId, w.condition,
      w.description, w.icon, JSON.stringify(raw),
    ],
  )
  return (res.rowCount ?? 0) > 0
}

/**
 * Weather for past records, for the simulator only: the real API has current weather only, but
 * simulated weather exists for any time. Same rule as live recording (every `interval`, or after
 * more than `distance`), over the boat's visible good fixes in [from, to].
 */
export async function backfillWeather(
  pool: Pool,
  boatId: string,
  from: Date,
  to: Date,
  weatherAt: (lat: number, lon: number, at: Date) => OwmCurrentWeather,
  params: WeatherParams = DEFAULT_WEATHER_PARAMS,
): Promise<{ stored: number }> {
  const { rows } = await pool.query<{ ts: Date; lat: number; lon: number }>(
    `SELECT ts, ST_Y(position::geometry) AS lat, ST_X(position::geometry) AS lon FROM records
      WHERE boat_id = $1 AND ts BETWEEN $2 AND $3 AND position IS NOT NULL AND NOT position_outlier
        AND NOT is_hidden(boat_id, ts)
      ORDER BY ts`,
    [boatId, from, to],
  )
  let last: { ts: Date; lat: number; lon: number } | undefined
  let stored = 0
  for (const r of rows) {
    if (last && r.ts.getTime() - last.ts.getTime() < params.interval && haversine(r, last) <= params.distance) continue
    if (await storeObservation(pool, boatId, r.ts, r.lat, r.lon, weatherAt(r.lat, r.lon, r.ts))) stored++
    last = r
  }
  return { stored }
}
