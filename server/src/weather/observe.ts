import type { Pool } from '../db.ts'
import { haversine } from '../tracks/geo.ts'
import type { WeatherReading, WeatherService } from './provider.ts'

export interface WeatherParams {
  /** Only snapshots at most this old (ms) get the current weather; older ones get it from the history. */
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

/**
 * Fetches current weather for every boat whose newest positioned snapshot is fresh, when the
 * boat's last observation is at least `interval` older or more than `distance` away.
 * Stops at the first failure (the caller backs off).
 */
export async function recordWeather(
  pool: Pool,
  provider: Pick<WeatherService, 'current'>,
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
    await storeObservation(pool, c.boat_id, c.ts, c.lat, c.lon, await provider.current(c.lat, c.lon), 'live')
    fetched++
  }
  return { fetched }
}

/** Stores one observation for the record at `recordTs` (at most one per record); false if it had one. */
export async function storeObservation(
  pool: Pool,
  boatId: string,
  recordTs: Date,
  lat: number,
  lon: number,
  reading: WeatherReading,
  kind: 'live' | 'history',
): Promise<boolean> {
  const w = reading.values
  const s = w.waves
  const res = await pool.query(
    `INSERT INTO weather_observations
       (boat_id, record_ts, observed_at, position, temperature, feels_like, pressure, humidity, wind_speed,
        wind_direction, wind_gust, clouds, visibility, rain_1h, snow_1h, condition_id, condition, description, icon, data,
        source, kind, wave_height, wave_direction, wave_period, swell_height, swell_direction, swell_period, sea_temperature,
        current_drift, current_set, sea_level, wave_peak_period, marine_checked_at)
     VALUES ($1, $2, $3, ST_SetSRID(ST_MakePoint($5, $4), 4326)::geography, $6, $7, $8, $9, $10,
             $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21,
             $22, $23, $24, $25, $26, $27, $28, $29, $30,
             $31, $32, $33, $34, CASE WHEN $35 THEN NULL ELSE now() END)
     ON CONFLICT (boat_id, record_ts) DO NOTHING`,
    [
      boatId, recordTs, w.observedAt, lat, lon, w.temperature, w.feelsLike, w.pressure, w.humidity, w.windSpeed,
      w.windDirection, w.windGust, w.clouds, w.visibility, w.rain1h, w.snow1h, w.conditionId, w.condition,
      w.description, w.icon, JSON.stringify(reading.raw ?? null),
      reading.source, kind, s?.height ?? null, s?.direction ?? null, s?.period ?? null, s?.swellHeight ?? null,
      s?.swellDirection ?? null, s?.swellPeriod ?? null, w.seaTemperature,
      w.waterCurrent?.drift ?? null, w.waterCurrent?.set ?? null, w.seaLevel, s?.peakPeriod ?? null,
      w.seaLevelLater ?? false,
    ],
  )
  return (res.rowCount ?? 0) > 0
}
