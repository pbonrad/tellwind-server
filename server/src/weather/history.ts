import type { Pool } from '../db.ts'
import { haversine } from '../tracks/geo.ts'
import { BudgetExceeded } from './budget.ts'
import { DEFAULT_WEATHER_PARAMS, storeObservation, type WeatherParams } from './observe.ts'
import type { HistoryPoint, WeatherService } from './provider.ts'

/**
 * Weather from the archives for data that arrived late (release 0.13): catch-up uploads after time
 * offline, imports, and once every batch stored before 0.13. Batches wait in
 * `ingest_batches.weather_processed_at IS NULL`; each run takes the newest first, fetches weather for
 * their fixes that have none nearby and marks them done. Fixes younger than the live rule's `maxAge` are
 * left to `recordWeather` (current weather); a batch is only done once its newest fix is older than that
 * (0.13.1; before, live uploads were marked done at once), so what the live weather missed (a failure, the
 * budget) is filled from the history later. Batches with no fix that old yet are not looked at.
 */
export interface HistoryParams {
  /** At most one observation per interval (ms; the archives are hourly) … */
  interval: number
  /** … unless the boat moved further than this (m). */
  distance: number
  /** Fixes fetched per run (the free plan's calls are shared with the live weather). */
  maxPoints: number
  /** Pending batches looked at per run. */
  maxBatches: number
}

export const DEFAULT_HISTORY_PARAMS: HistoryParams = {
  interval: 60 * 60_000,
  distance: 5_000,
  maxPoints: 100,
  maxBatches: 50,
}

interface Fix {
  ts: Date
  lat: number
  lon: number
}

/** The fixes of [from, to] that need weather: none within `interval` and `distance`, in either direction. */
export function pickHistoryPoints(fixes: Fix[], existing: Fix[], params: Pick<HistoryParams, 'interval' | 'distance'>): Fix[] {
  const taken = [...existing].sort((a, b) => a.ts.getTime() - b.ts.getTime())
  const near = (f: Fix, o: Fix) => Math.abs(f.ts.getTime() - o.ts.getTime()) < params.interval && haversine(f, o) <= params.distance
  const picked: Fix[] = []
  let i = 0
  for (const f of fixes) {
    const t = f.ts.getTime()
    while (i < taken.length && taken[i]!.ts.getTime() <= t - params.interval) i++
    let covered = picked.length > 0 && near(f, picked[picked.length - 1]!)
    for (let j = i; !covered && j < taken.length && taken[j]!.ts.getTime() < t + params.interval; j++) covered = near(f, taken[j]!)
    if (!covered) picked.push(f)
  }
  return picked
}

export interface HistoryResult {
  stored: number
  batches: number
  /** Stopped for the call budget or the per-run limit; the rest follows on later runs. */
  more: boolean
}

export async function fillWeatherHistory(
  pool: Pool,
  service: Pick<WeatherService, 'history'>,
  now: Date = new Date(),
  params: HistoryParams = DEFAULT_HISTORY_PARAMS,
  live: WeatherParams = DEFAULT_WEATHER_PARAMS,
): Promise<HistoryResult> {
  const freshFrom = new Date(now.getTime() - live.maxAge)
  const { rows: batches } = await pool.query<{ id: string; boat_id: string; min_ts: Date; max_ts: Date }>(
    `SELECT id::text, boat_id::text, min_ts, max_ts FROM ingest_batches
      WHERE weather_processed_at IS NULL AND min_ts < $2 ORDER BY id DESC LIMIT $1`,
    [params.maxBatches, freshFrom],
  )
  const result: HistoryResult = { stored: 0, batches: 0, more: false }
  let budget = params.maxPoints
  for (const b of batches) {
    const to = b.max_ts < freshFrom ? b.max_ts : freshFrom
    let points: Fix[] = []
    if (b.min_ts <= to) { // `<=`: a batch of one record (the plugin's usual upload) has min = max (fixed in 0.13.1)
      const fixes = await pool.query<Fix>(
        `SELECT ts, ST_Y(position::geometry) AS lat, ST_X(position::geometry) AS lon FROM records
          WHERE boat_id = $1 AND ts BETWEEN $2 AND $3 AND ts < $4 AND position IS NOT NULL
            AND NOT position_outlier AND NOT is_hidden(boat_id, ts)
          ORDER BY ts`,
        [b.boat_id, b.min_ts, b.max_ts, freshFrom],
      )
      const existing = await pool.query<Fix>(
        `SELECT record_ts AS ts, ST_Y(position::geometry) AS lat, ST_X(position::geometry) AS lon FROM weather_observations
          WHERE boat_id = $1 AND record_ts > $2 AND record_ts < $3`,
        [b.boat_id, new Date(b.min_ts.getTime() - params.interval), new Date(b.max_ts.getTime() + params.interval)],
      )
      points = pickHistoryPoints(fixes.rows, existing.rows, params)
    }
    const chunk = points.slice(0, budget)
    let found = true
    if (chunk.length) {
      let readings
      try {
        readings = await service.history(chunk.map((p): HistoryPoint => ({ lat: p.lat, lon: p.lon, at: p.ts })))
      } catch (err) {
        if (err instanceof BudgetExceeded) return { ...result, more: true }
        throw err
      }
      for (const [i, r] of readings.entries()) {
        const p = chunk[i]!
        if (r && (await storeObservation(pool, b.boat_id, p.ts, p.lat, p.lon, r, 'history'))) result.stored++
      }
      budget -= chunk.length
      found = readings.some((r) => r !== null)
    }
    // the rest next run, unless no archive reaches these fixes (they would come first again)
    if (chunk.length < points.length && found) return { ...result, more: true }
    if (b.max_ts >= freshFrom) continue // its fresh fixes: the live weather's turn first
    await pool.query('UPDATE ingest_batches SET weather_processed_at = now() WHERE id = $1', [b.id])
    result.batches++
    if (budget <= 0) return { ...result, more: batches.length > result.batches }
  }
  return { ...result, more: batches.length === params.maxBatches }
}
