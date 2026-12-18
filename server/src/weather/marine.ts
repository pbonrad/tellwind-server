import type { Pool } from '../db.ts'
import { BudgetExceeded } from './budget.ts'
import type { WeatherService } from './provider.ts'

/**
 * Release 0.13.1: water current and sea level for observations stored before they were fetched (and
 * waves and water temperature for old OpenWeatherMap rows, which had none). Rows wait in
 * `weather_observations.marine_checked_at IS NULL` (migration 0024), newest first; each run asks
 * Open-Meteo's marine archive for up to `maxRows` of them at their own place and hour and marks them
 * checked, also where the archive has nothing (on land, before 2022). New observations are written checked.
 */
export interface MarineResult {
  updated: number
  /** Stopped for the call budget or the per-run limit; the rest follows on later runs. */
  more: boolean
}

export const MARINE_MAX_ROWS = 100

export async function fillMarineHistory(
  pool: Pool,
  service: Pick<WeatherService, 'marine'>,
  maxRows: number = MARINE_MAX_ROWS,
): Promise<MarineResult> {
  const { rows } = await pool.query<{ id: string; ts: Date; lat: number; lon: number }>(
    `SELECT id::text, record_ts AS ts, ST_Y(position::geometry) AS lat, ST_X(position::geometry) AS lon
       FROM weather_observations
      WHERE marine_checked_at IS NULL AND NOT is_hidden(boat_id, record_ts)
      ORDER BY record_ts DESC LIMIT $1`,
    [maxRows],
  )
  if (!rows.length) return { updated: 0, more: false }
  let answers
  try {
    answers = await service.marine(rows.map((r) => ({ lat: r.lat, lon: r.lon, at: r.ts })))
  } catch (err) {
    if (err instanceof BudgetExceeded) return { updated: 0, more: true }
    throw err
  }
  let updated = 0
  for (const [i, m] of answers.entries()) {
    const w = m?.waves
    // what the row has stays (waves of a newer reading); current and sea level are new to every row here
    const res = await pool.query(
      `UPDATE weather_observations SET
         current_drift = $2, current_set = $3, sea_level = $4,
         wave_height = COALESCE(wave_height, $5), wave_direction = COALESCE(wave_direction, $6),
         wave_period = COALESCE(wave_period, $7), swell_height = COALESCE(swell_height, $8),
         swell_direction = COALESCE(swell_direction, $9), swell_period = COALESCE(swell_period, $10),
         sea_temperature = COALESCE(sea_temperature, $11),
         wave_peak_period = COALESCE(wave_peak_period, $12), marine_checked_at = now()
       WHERE id = $1`,
      [
        rows[i]!.id, m?.waterCurrent?.drift ?? null, m?.waterCurrent?.set ?? null, m?.seaLevel ?? null,
        w?.height ?? null, w?.direction ?? null, w?.period ?? null, w?.swellHeight ?? null, w?.swellDirection ?? null,
        w?.swellPeriod ?? null, m?.seaTemperature ?? null, w?.peakPeriod ?? null,
      ],
    )
    if (m && (m.waterCurrent || m.seaLevel !== null || m.waves)) updated += res.rowCount ?? 0
  }
  return { updated, more: rows.length === maxRows }
}
