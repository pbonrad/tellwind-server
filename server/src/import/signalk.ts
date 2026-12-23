import type pg from 'pg'
import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import { reachable } from '../planned/course.ts'
import { withTrackLock } from '../tracks/lock.ts'
import type { OutlierParams } from '../tracks/outliers.ts'
import { DEFAULT_TRACK_PARAMS } from '../tracks/params.ts'
import { homeOf } from '../tracks/rebuild.ts'
import { previewTracks, storeImport, type ImportDto, type PreviewTrack } from './imports.ts'
import { prepareImport, type PreparedRecord } from './prepare.ts'

/**
 * Tracks the boat's Signal K recorded itself (release 0.29, owner's decisions 2026-12-23: Tellwind lists those it does
 * not have, the owner selects; only gaps are filled, Tellwind's own records always win). The plugin gets the gaps with
 * its plan and answers with positions (planned/signalk.ts); they wait in `track_request_points` until imported.
 */

/** Longer without records = a gap. Shorter ones are bridged by track detection anyway. */
const GAP = DEFAULT_TRACK_PARAMS.maxGap
/** Years of a recorder's track, thinned on board. More would take too much memory at once. */
const MAX_POINTS = 1_000_000
/** Coordinates per track in the list. */
const LINE_POINTS = 150
export const KEEP_DAYS = 7

export type TracksProblem = 'unsupported' | 'no_provider' | 'failed'

/** ms since epoch; from null = since the beginning. */
export interface Gap {
  from: number | null
  to: number
}

type Queryable = Pick<pg.PoolClient, 'query'>

/**
 * The times up to `until` that nothing covers: neither a record with a usable position (its whole interval) nor a hidden
 * range, so a track deleted in Tellwind does not come back.
 */
export async function gapsOf(db: Queryable, boatId: string, until: Date): Promise<Gap[]> {
  const { rows } = await db.query<{ from: Date | null; to: Date }>(
    `WITH covered AS (
       SELECT ts - make_interval(secs => interval_seconds) AS f, ts AS t FROM records
        WHERE boat_id = $1 AND position IS NOT NULL AND NOT position_outlier AND NOT is_hidden(boat_id, ts)
       UNION ALL SELECT start_ts, end_ts FROM hidden_ranges WHERE boat_id = $1
       UNION ALL SELECT $2::timestamptz, $2::timestamptz
     ), steps AS (
       SELECT f, max(t) OVER (ORDER BY f, t ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS before FROM covered WHERE f <= $2
     )
     SELECT before AS "from", f AS "to" FROM steps
      WHERE before IS NULL OR f - before > make_interval(secs => $3) ORDER BY f`,
    [boatId, until, GAP / 1000],
  )
  return rows.map((r) => ({ from: r.from?.getTime() ?? null, to: r.to.getTime() }))
}

/** Looks for tracks: replaces the search before, with everything it found. */
export async function requestTracks(pool: Pool, boatId: string, now = new Date()): Promise<void> {
  const { rows } = await pool.query<{ ok: boolean }>(
    `SELECT c.tracks_seen_at IS NOT NULL AND b.source = 'signalk' AS ok FROM boat_course c JOIN boats b ON b.id = c.boat_id WHERE c.boat_id = $1`,
    [boatId],
  )
  if (!rows[0]?.ok) throw new HttpError(409, 'conflict', 'The boat has no Tellwind Logger 0.6.0 or newer')
  const gaps = (await gapsOf(pool, boatId, now)).map((g) => ({ from: g.from === null ? null : new Date(g.from).toISOString(), to: new Date(g.to).toISOString() }))
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('DELETE FROM track_requests WHERE boat_id = $1', [boatId])
    // two presses at once: the first one counts
    await client.query('INSERT INTO track_requests (boat_id, gaps, requested_at) VALUES ($1, $2, $3) ON CONFLICT (boat_id) DO NOTHING', [
      boatId,
      JSON.stringify(gaps),
      now,
    ])
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

/** The open search as the plugin's plan names it. */
export async function openRequest(pool: Pool, boatId: string): Promise<{ requestId: string; gaps: Array<{ from: string | null; to: string }> } | null> {
  const { rows } = await pool.query<{ requestId: string; gaps: Array<{ from: string | null; to: string }> }>(
    'SELECT id::text AS "requestId", gaps FROM track_requests WHERE boat_id = $1 AND done_at IS NULL',
    [boatId],
  )
  return rows[0] ?? null
}

/** As in contract/ingest.yaml (BoatTracksRequest). */
export interface TracksPart {
  requestId: string
  points: Array<[number, number, number]>
  done: boolean
  problem: TracksProblem | null
}

/** Stores a part of the plugin's answer; the same part again changes nothing. */
export async function storePoints(pool: Pool, boatId: string, part: TracksPart): Promise<void> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const { rows } = await client.query<{ received: number }>(
      'SELECT received FROM track_requests WHERE boat_id = $1 AND id = $2 AND done_at IS NULL FOR UPDATE',
      [boatId, part.requestId],
    )
    if (!rows[0]) throw new HttpError(409, 'conflict', 'This request is no longer open')
    const { rowCount } = await client.query(
      `INSERT INTO track_request_points (boat_id, ts, lon, lat)
       SELECT $1, to_timestamp(p.ms / 1000.0), p.lon, p.lat FROM unnest($2::float8[], $3::float8[], $4::float8[]) AS p(ms, lon, lat)
       ON CONFLICT DO NOTHING`,
      [boatId, part.points.map((p) => p[0]), part.points.map((p) => p[1]), part.points.map((p) => p[2])],
    )
    const received = rows[0].received + (rowCount ?? 0)
    const full = !part.done && received >= MAX_POINTS
    await client.query('UPDATE track_requests SET received = $2, done_at = CASE WHEN $3 THEN now() END, problem = $4 WHERE boat_id = $1', [
      boatId,
      received,
      part.done || full,
      full ? 'failed' : part.problem,
    ])
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

/** What the boat sent, as records, without the times Tellwind has records for by now. */
async function missingRecords(db: Queryable, boatId: string, now: Date, outliers: OutlierParams | undefined): Promise<PreparedRecord[]> {
  const { rows } = await db.query<{ ts: Date; lat: number; lon: number }>(
    'SELECT ts, lat, lon FROM track_request_points WHERE boat_id = $1 ORDER BY ts',
    [boatId],
  )
  if (!rows.length) return []
  const gaps = await gapsOf(db, boatId, now)
  let g = 0
  const points = []
  for (const r of rows) {
    const ts = r.ts.getTime()
    while (g < gaps.length && ts >= gaps[g]!.to) g++
    if (g === gaps.length) break
    if (gaps[g]!.from === null || ts > gaps[g]!.from!) points.push({ ts, lat: r.lat, lon: r.lon })
  }
  // recorders leave out positions on a straight line: speed across anything that still counts as one track
  return prepareImport(points, 0, { now, maxGapSeconds: GAP / 1000, ...(outliers ? { outliers } : {}) }).records
}

export interface OfferedTrack extends PreviewTrack {
  /** Next to a track Tellwind has: importing completes that one. */
  completes: boolean
}

export interface SignalKTracksDto {
  /** The plugin on board can answer a search (0.6.0 or newer). */
  canSearch: boolean
  /** It answers now; else a search waits until the boat is online. */
  reachable: boolean
  search: { requestedAt: string; done: boolean; problem: TracksProblem | null } | null
  /** Tracks Tellwind does not have, newest first; empty until the search is done. */
  tracks: OfferedTrack[]
}

export async function offeredTracks(pool: Pool, boatId: string, outliers?: OutlierParams, now = new Date()): Promise<SignalKTracksDto> {
  const { rows } = await pool.query<{ can: boolean | null; seen_at: Date | null; requested_at: Date | null; done_at: Date | null; problem: TracksProblem | null }>(
    `SELECT c.tracks_seen_at IS NOT NULL AND b.source = 'signalk' AS can, c.tracks_seen_at AS seen_at, q.requested_at, q.done_at, q.problem
       FROM boats b LEFT JOIN boat_course c ON c.boat_id = b.id LEFT JOIN track_requests q ON q.boat_id = b.id WHERE b.id = $1`,
    [boatId],
  )
  const r = rows[0]
  const state = {
    canSearch: r?.can ?? false,
    reachable: reachable(r?.seen_at ?? null, now),
    search: r?.requested_at ? { requestedAt: r.requested_at.toISOString(), done: r.done_at !== null, problem: r.problem } : null,
  }
  if (!r?.done_at) return { ...state, tracks: [] }
  const found = previewTracks(await missingRecords(pool, boatId, now, outliers), { maxPoints: LINE_POINTS, home: await homeOf(pool, boatId) })
  const near = await pool.query<{ completes: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM tracks t WHERE t.boat_id = $1 AND t.start_ts <= n.e + $4::interval AND t.end_ts >= n.s - $4::interval) AS completes
       FROM unnest($2::timestamptz[], $3::timestamptz[]) WITH ORDINALITY AS n(s, e, i) ORDER BY i`,
    [boatId, found.map((t) => t.start), found.map((t) => t.end), `${GAP / 1000} seconds`],
  )
  return { ...state, tracks: found.map((t, i) => ({ ...t, completes: near.rows[i]!.completes })).reverse() }
}

/** Imports the chosen tracks as one import. What Tellwind has got records for since the search is left out. */
export async function importOffered(pool: Pool, boatId: string, chosen: Array<{ start: string; end: string }>, outliers?: OutlierParams, now = new Date()): Promise<ImportDto> {
  const ranges = chosen.map((c) => [Date.parse(c.start), Date.parse(c.end)] as const)
  return withTrackLock(pool, boatId, async (client) => {
    const records = (await missingRecords(client, boatId, now, outliers)).filter((r) => {
      const ts = Date.parse(r.ts)
      return ranges.some(([start, end]) => ts >= start && ts <= end)
    })
    return storeImport(client, boatId, { fileName: 'Signal K', format: 'signalk', records, ...(outliers ? { outliers } : {}) })
  })
}

/** Searches and what they found go after a week. */
export async function dropOldRequests(pool: Pool, now: Date): Promise<void> {
  await pool.query('DELETE FROM track_requests WHERE requested_at < $1', [new Date(now.getTime() - KEEP_DAYS * 86_400_000)])
}
