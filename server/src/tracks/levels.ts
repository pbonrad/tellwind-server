/**
 * Each finished track's level in `track_levels` (release 0.20, owner's wish 2026-12-18: the level badge in every
 * track list, to compare tracks), and its Sail index beside it (owner's decision 2026-12-20). Worked out exactly as the track page does (`trackWeather`), so list and page agree,
 * and stored, because rating a track reads its records and weather: too much for a list of a month's tracks.
 *
 * A level is due for a finished track without one, after the track changed (`tracks.updated_at`: rebuild, merge,
 * trim), after weather in its time was fetched or filled later (history, marine), and once for a row stored before
 * the Sail index (`sail_rated`). The lists show a level only
 * while it belongs to the track as it is (`trackSelect`). Newest tracks first, `LIMIT` per run, so a server with
 * years of tracks catches up over a few runs without holding up the others.
 */
import { getTrack } from '../api/queries.ts'
import type { Pool } from '../db.ts'
import { DEFAULT_TRACK_PARAMS } from './params.ts'
import { trackWeather } from './weather.ts'

/** Tracks rated per worker run. */
export const LEVELS_PER_RUN = 20

/** Rates the tracks whose level is missing or stale; returns how many it stored. */
export async function fillTrackLevels(pool: Pool, now: Date = new Date(), limit = LEVELS_PER_RUN): Promise<number> {
  const finishedBefore = new Date(now.getTime() - DEFAULT_TRACK_PARAMS.maxGap)
  const { rows } = await pool.query<{ id: string; boat_id: string; updated_at: string }>(
    // updated_at as text: microseconds, which a JS Date would cut and the lists' comparison then never match
    `SELECT t.id::text, t.boat_id::text, t.updated_at::text
       FROM tracks t
       LEFT JOIN track_levels l ON l.track_id = t.id
      WHERE (t.ended OR t.end_ts < $1)
        AND (l.track_id IS NULL OR l.track_updated_at <> t.updated_at OR NOT l.sail_rated
             OR EXISTS (SELECT 1 FROM weather_observations w
                         WHERE w.boat_id = t.boat_id AND w.record_ts BETWEEN t.start_ts AND t.end_ts
                           AND (w.fetched_at > l.computed_at OR w.marine_checked_at > l.computed_at)))
      ORDER BY t.end_ts DESC
      LIMIT $2`,
    [finishedBefore, limit],
  )
  let stored = 0
  for (const r of rows) {
    // before reading: weather stored while this runs makes the level due again
    const computedAt = new Date()
    const track = await getTrack(pool, r.boat_id, r.id, now)
    if (!track) continue // gone since
    const { timeline, rating, sailIndex } = await trackWeather(pool, r.boat_id, track)
    const level = timeline.some((s) => s.weather) ? rating.level : null
    const sail = level === null ? null : sailIndex
    await pool.query(
      `INSERT INTO track_levels (track_id, track_updated_at, level, sail_index, upwind_m, light_wind_m, sail_rated, computed_at)
       VALUES ($1, $2::timestamptz, $3, $4, $5, $6, true, $7)
       ON CONFLICT (track_id) DO UPDATE SET track_updated_at = $2, level = $3, sail_index = $4, upwind_m = $5,
         light_wind_m = $6, sail_rated = true, computed_at = $7`,
      [r.id, r.updated_at, level, sail?.sailIndex ?? null, sail?.upwind ?? null, sail?.lightWind ?? null, computedAt],
    )
    stored++
  }
  return stored
}
