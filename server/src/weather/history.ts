import type { Pool } from '../db.ts'
import { haversine } from '../tracks/geo.ts'
import { DEFAULT_TRACK_PARAMS } from '../tracks/params.ts'
import { BudgetExceeded } from './budget.ts'
import { DEFAULT_WEATHER_PARAMS, storeObservation, type WeatherParams } from './observe.ts'
import type { HistoryPoint, WeatherReading, WeatherService } from './provider.ts'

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

/** A track's time, so that its weather comes from within it. */
export interface TrackSpan {
  start: Date
  end: Date
  /** Finished: its end is fixed and gets weather too. */
  ended: boolean
}

/** At a track's start and end a reading at most this far inside it (ms): the live weather's interval. */
export const TRACK_EDGE = 15 * 60_000

/**
 * The fixes of [from, to] that need weather: none within `interval` and `distance`, in either direction.
 * A track only shows the observations within its own time, so an observation counts only for fixes on the
 * same side of each track's start and end; and a track's first fix (and, once finished, its last) needs one
 * within `TRACK_EDGE` of it inside the track. Before, a pick at the berth covered the first hour under way and
 * nothing made sure of the last, so imported tracks lacked weather at both ends.
 */
export function pickHistoryPoints(
  fixes: Fix[],
  existing: Fix[],
  params: Pick<HistoryParams, 'interval' | 'distance'>,
  tracks: TrackSpan[] = [],
): Fix[] {
  const spans = [...tracks].sort((a, b) => a.start.getTime() - b.start.getTime())
  // the stretch a time lies in: inside track i = 2i + 1, before it (after track i − 1) = 2i
  const segment = (t: number) => {
    let s = 0
    for (const span of spans) {
      if (t < span.start.getTime()) return s
      if (t <= span.end.getTime()) return s + 1
      s += 2
    }
    return s
  }
  const edges = new Set<Fix>()
  for (const span of spans) {
    const inside = fixes.filter((f) => f.ts >= span.start && f.ts <= span.end)
    const first = inside[0]
    const last = inside[inside.length - 1]
    if (first && first.ts.getTime() === span.start.getTime()) edges.add(first)
    if (span.ended && last && last.ts.getTime() === span.end.getTime()) edges.add(last)
  }
  const taken = [...existing].sort((a, b) => a.ts.getTime() - b.ts.getTime()).map((f) => ({ f, s: segment(f.ts.getTime()) }))
  const picked: { f: Fix; s: number }[] = []
  let i = 0
  for (const f of fixes) {
    const t = f.ts.getTime()
    const s = segment(t)
    const within = edges.has(f) ? TRACK_EDGE : params.interval
    const near = (o: { f: Fix; s: number }) =>
      o.s === s && Math.abs(t - o.f.ts.getTime()) < within && haversine(f, o.f) <= params.distance
    while (i < taken.length && taken[i]!.f.ts.getTime() <= t - params.interval) i++
    let covered = picked.length > 0 && near(picked[picked.length - 1]!)
    for (let j = i; !covered && j < taken.length && taken[j]!.f.ts.getTime() < t + params.interval; j++) covered = near(taken[j]!)
    if (!covered) picked.push({ f, s })
  }
  return picked.map((p) => p.f)
}

export interface HistoryResult {
  stored: number
  batches: number
  /** Stopped for the call budget or the per-run limit; the rest follows on later runs. */
  more: boolean
}

/**
 * Waits before asking again for points that got no weather (h): the archives answer later or a gap on their side
 * closes (owner's production data: a day of the forecast API's past with waves but every weather value empty).
 * After the last one the batch is done with what it has.
 */
export const RETRY_HOURS = [6, 12, 24, 48]

/** A reading with weather in it: wind or temperature. Waves alone (the marine API answered, the weather API sent
 * empty values) are no reading; storing them would count as weather there and nothing would ask again. */
export function hasWeather(r: WeatherReading | null): r is WeatherReading {
  return r !== null && (r.values.windSpeed !== null || r.values.temperature !== null)
}

export async function fillWeatherHistory(
  pool: Pool,
  service: Pick<WeatherService, 'history'>,
  now: Date = new Date(),
  params: HistoryParams = DEFAULT_HISTORY_PARAMS,
  live: WeatherParams = DEFAULT_WEATHER_PARAMS,
): Promise<HistoryResult> {
  const freshFrom = new Date(now.getTime() - live.maxAge)
  const { rows: batches } = await pool.query<{ id: string; boat_id: string; min_ts: Date; max_ts: Date; weather_attempts: number }>(
    `SELECT id::text, boat_id::text, min_ts, max_ts, weather_attempts FROM ingest_batches
      WHERE weather_processed_at IS NULL AND min_ts < $2 AND (weather_retry_at IS NULL OR weather_retry_at <= $3)
      ORDER BY id DESC LIMIT $1`,
    [params.maxBatches, freshFrom, now],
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
      const tracks = await pool.query<TrackSpan>(
        `SELECT start_ts AS start, end_ts AS "end", (ended OR end_ts < $4) AS ended FROM tracks
          WHERE boat_id = $1 AND start_ts <= $3 AND end_ts >= $2`,
        [b.boat_id, b.min_ts, b.max_ts, new Date(now.getTime() - DEFAULT_TRACK_PARAMS.maxGap)],
      )
      points = pickHistoryPoints(fixes.rows, existing.rows, params, tracks.rows)
    }
    const chunk = points.slice(0, budget)
    let missed = 0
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
        if (!hasWeather(r)) missed++
        else if (await storeObservation(pool, b.boat_id, p.ts, p.lat, p.lon, r, 'history')) result.stored++
      }
      budget -= chunk.length
    }
    // the rest next run, as long as this part found something (else the same points would come first again)
    if (chunk.length < points.length && missed < chunk.length) return { ...result, more: true }
    if (missed > 0 || chunk.length < points.length) {
      // points without weather: asked again later, a few times
      const attempt = b.weather_attempts
      if (attempt < RETRY_HOURS.length) {
        await pool.query('UPDATE ingest_batches SET weather_attempts = $2, weather_retry_at = $3 WHERE id = $1', [
          b.id,
          attempt + 1,
          new Date(now.getTime() + RETRY_HOURS[attempt]! * 3_600_000),
        ])
        if (budget <= 0) return { ...result, more: true }
        continue
      }
    }
    if (b.max_ts >= freshFrom) continue // its fresh fixes: the live weather's turn first
    await pool.query('UPDATE ingest_batches SET weather_processed_at = now(), weather_retry_at = NULL WHERE id = $1', [b.id])
    result.batches++
    if (budget <= 0) return { ...result, more: batches.length > result.batches }
  }
  return { ...result, more: batches.length === params.maxBatches }
}
