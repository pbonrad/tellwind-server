import type pg from 'pg'
import { detectTracks, movingFlags, type MooredMark, type TrackPoint } from './detect.ts'
import type { LatLon } from './geo.ts'
import type { TrackParams } from './params.ts'

type Client = pg.PoolClient

interface Range {
  start: number
  end: number
}

interface ExistingTrack extends Range {
  id: string
  locked: boolean
}

export interface RebuildResult {
  created: number
  updated: number
  deleted: number
  /** The window that was recomputed (grown until both ends are quiet). */
  window: { from: Date; to: Date }
}

const DAY = 86_400_000

/** Positioned snapshots in [lo, hi], preceded by the last one before lo (context for "moved since"). */
async function loadPoints(client: Client, boatId: string, lo: number, hi: number) {
  const { rows } = await client.query<{
    ts: Date
    lat: number
    lon: number
    sog: number | null
    ctx: boolean
    hidden: boolean
  }>(
    `(SELECT ts, ST_Y(position::geometry) AS lat, ST_X(position::geometry) AS lon, sog, true AS ctx,
             is_hidden(boat_id, ts) AS hidden
        FROM records WHERE boat_id = $1 AND position IS NOT NULL AND NOT position_outlier AND ts < $2
       ORDER BY ts DESC LIMIT 1)
     UNION ALL
     (SELECT ts, ST_Y(position::geometry), ST_X(position::geometry), sog, false, is_hidden(boat_id, ts)
        FROM records WHERE boat_id = $1 AND position IS NOT NULL AND NOT position_outlier AND ts >= $2 AND ts <= $3)
     ORDER BY ts`,
    [boatId, new Date(lo), new Date(hi)],
  )
  const points: TrackPoint[] = rows.map((r) => ({ ts: r.ts.getTime(), lat: r.lat, lon: r.lon, sog: r.sog }))
  const hidden = rows.map((r) => r.hidden)
  return { points, hidden, firstIndex: rows[0]?.ctx ? 1 : 0 }
}

async function loadTracks(client: Client, boatId: string, lo: number, hi: number): Promise<ExistingTrack[]> {
  const { rows } = await client.query<{ id: string; start_ts: Date; end_ts: Date; locked: boolean }>(
    `SELECT id::text, start_ts, end_ts, locked FROM tracks
      WHERE boat_id = $1 AND start_ts <= $3 AND end_ts >= $2 ORDER BY start_ts`,
    [boatId, new Date(lo), new Date(hi)],
  )
  return rows.map((r) => ({ id: r.id, start: r.start_ts.getTime(), end: r.end_ts.getTime(), locked: r.locked }))
}

/**
 * Before tracks disappear in a rebuild (late data joined them to another): their descriptions go
 * to the track now covering their time (the earliest, as with share links), joined with its own
 * text in time order. Without such a track the text goes with its track.
 */
async function handOverDescriptions(client: Client, stale: string[]): Promise<void> {
  const { rows } = await client.query<{ target: string | null; start_ts: Date; description: string }>(
    `SELECT (SELECT n.id::text FROM tracks n
              WHERE n.boat_id = old.boat_id AND NOT (n.id = ANY($1::bigint[]))
                AND n.start_ts <= old.end_ts AND n.end_ts >= old.start_ts
              ORDER BY n.start_ts LIMIT 1) AS target, old.start_ts, old.description
       FROM tracks old WHERE old.id = ANY($1::bigint[]) AND old.description <> ''`,
    [stale],
  )
  const byTarget = new Map<string, Array<{ start_ts: Date; description: string }>>()
  for (const r of rows) if (r.target !== null) byTarget.set(r.target, [...(byTarget.get(r.target) ?? []), r])
  for (const [target, texts] of byTarget) {
    const { rows: own } = await client.query<{ start_ts: Date; description: string }>(
      'SELECT start_ts, description FROM tracks WHERE id = $1',
      [target],
    )
    const all = [...own, ...texts].sort((a, b) => a.start_ts.getTime() - b.start_ts.getTime())
    await client.query('UPDATE tracks SET description = $2 WHERE id = $1', [target, joinDescriptions(all.map((t) => t.description))])
  }
}

/** Descriptions of several tracks as one text, in the given order, separated by a blank line. */
export function joinDescriptions(texts: string[]): string {
  return texts
    .map((t) => t.trim())
    .filter((t) => t !== '')
    .join('\n\n')
}

/** (Re)computes geometry and statistics of a track from the (visible) records in its range. */
export async function writeTrack(
  client: Client,
  boatId: string,
  range: Range,
  ended: boolean,
  id?: string,
): Promise<void> {
  const agg = `WITH pts AS (
      SELECT ts, position, sog, sog_max FROM records
       WHERE boat_id = $1 AND ts BETWEEN $2 AND $3 AND position IS NOT NULL AND NOT position_outlier
         AND NOT is_hidden(boat_id, ts)
    ), agg AS (
      SELECT ST_MakeLine(position::geometry ORDER BY ts)::geography AS geom, count(*)::int AS n,
             max(coalesce(sog_max, sog)) AS max_sog, -- the highest SOG within the intervals (peak, not average)
             (array_agg(position ORDER BY ts))[1] AS sp, (array_agg(position ORDER BY ts DESC))[1] AS ep
        FROM pts
    )`
  const params = [boatId, new Date(range.start), new Date(range.end), ended]
  if (id === undefined) {
    await client.query(
      `${agg}
       INSERT INTO tracks (boat_id, start_ts, end_ts, geom, point_count, distance_m, max_sog, start_position, end_position, ended)
       SELECT $1, $2, $3, geom, n, ST_Length(geom), max_sog, sp, ep, $4 FROM agg`,
      params,
    )
  } else {
    await client.query(
      `${agg}
       UPDATE tracks t SET start_ts = $2, end_ts = $3, geom = agg.geom, point_count = agg.n,
              distance_m = ST_Length(agg.geom), max_sog = agg.max_sog, start_position = agg.sp,
              end_position = agg.ep, ended = $4, updated_at = now()
         FROM agg WHERE t.id = $5`,
      [...params, id],
    )
  }
}

/**
 * Recomputes the tracks of one boat after records in [from, to] were added. Must run inside a
 * transaction. The window grows until it holds every unlocked track it touches and no moving
 * snapshot lies within `maxGap` of either edge, so tracks touching the new data are always
 * recomputed whole (also for multi-day passages).
 * Existing tracks are updated in place where they overlap a detected track (ids stay stable);
 * locked tracks keep their range and only get their statistics refreshed.
 */
export async function rebuildTracks(
  client: Client,
  boatId: string,
  from: Date,
  to: Date,
  params: TrackParams,
  now: Date = new Date(),
): Promise<RebuildResult> {
  const { rows: bounds } = await client.query<{ min: Date | null; max: Date | null }>(
    'SELECT min(ts) AS min, max(ts) AS max FROM records WHERE boat_id = $1 AND position IS NOT NULL AND NOT position_outlier',
    [boatId],
  )
  const result: RebuildResult = { created: 0, updated: 0, deleted: 0, window: { from, to } }
  const home = await homeOf(client, boatId)
  const mark = await mooredMarkOf(client, boatId)
  // Without any records (e.g. the only import was deleted) the window is just [from, to]: tracks
  // there are removed because nothing makes them anymore.
  const minTs = bounds[0]?.min?.getTime() ?? from.getTime()
  const maxTs = bounds[0]?.max?.getTime() ?? to.getTime()

  // Grow the window until (1) every unlocked track it touches lies wholly inside it and
  // (2) no moving snapshot lies within maxGap of either edge. Then everything that new data can
  // influence is inside, and detection over the window gives complete tracks.
  let growLo = DAY
  let growHi = DAY
  // the window always covers [from, to], even where no records are left
  let lo = Math.min(from.getTime(), Math.max(from.getTime() - growLo, minTs))
  let hi = Math.max(to.getTime(), Math.min(to.getTime() + growHi, maxTs))
  let points: TrackPoint[]
  let hidden: boolean[]
  let firstIndex: number
  let tracks: ExistingTrack[]
  for (;;) {
    ;({ points, hidden, firstIndex } = await loadPoints(client, boatId, lo, hi))
    tracks = await loadTracks(client, boatId, lo, hi)
    const unlocked = tracks.filter((t) => !t.locked)
    const coverLo = Math.min(lo, ...unlocked.map((t) => t.start))
    const coverHi = Math.max(hi, ...unlocked.map((t) => t.end))
    if (coverLo < lo || coverHi > hi) {
      lo = coverLo
      hi = coverHi
      continue
    }
    // Locked tracks are kept as they are, hidden snapshots (deleted tracks) never join a track:
    // both are protected, which also splits tracks around them.
    const locked = tracks.filter((t) => t.locked)
    points.forEach((p, i) => {
      p.protected = hidden[i]! || locked.some((r) => p.ts >= r.start && p.ts <= r.end)
    })

    const moving = movingFlags(points, params, home, mark)
    const movingNear = (a: number, b: number) =>
      points.some((p, i) => i >= firstIndex && moving[i] && !p.protected && p.ts >= a && p.ts <= b)
    const quietLo = lo <= minTs || !movingNear(lo, lo + params.maxGap)
    const quietHi = hi >= maxTs || !movingNear(hi - params.maxGap, hi)
    if (quietLo && quietHi) break
    if (!quietLo) lo = Math.min(lo, Math.max(lo - (growLo *= 2), minTs))
    if (!quietHi) hi = Math.max(hi, Math.min(hi + (growHi *= 2), maxTs))
  }
  result.window = { from: new Date(lo), to: new Date(hi) }

  const detected = detectTracks(points, params, { firstIndex, isLatest: hi >= maxTs, now: now.getTime(), home, mark })
  // the boat left where it was marked moored: the mark has done its job
  if (mark && detected.some((d) => points[d.end]!.ts > mark.from)) await clearMooredMark(client, boatId)
  const candidates = tracks.filter((t) => !t.locked)
  const used = new Set<string>()

  for (const d of detected) {
    const range = { start: points[d.start]!.ts, end: points[d.end]!.ts }
    const match = candidates.find((t) => !used.has(t.id) && t.start <= range.end && t.end >= range.start)
    if (match) {
      used.add(match.id)
      await writeTrack(client, boatId, range, d.ended, match.id)
      result.updated++
    } else {
      await writeTrack(client, boatId, range, d.ended)
      result.created++
    }
  }
  const stale = candidates.filter((t) => !used.has(t.id)).map((t) => t.id)
  if (stale.length) {
    // Share links of a track that disappears (e.g. late data merged it into another) move to the
    // track that now covers its time, so the link keeps working; without one they go with it.
    await client.query(
      `UPDATE share_links s SET track_id = (
         SELECT t.id FROM tracks t, tracks old
          WHERE old.id = s.track_id AND t.boat_id = old.boat_id AND NOT (t.id = ANY($1::bigint[]))
            AND t.start_ts <= old.end_ts AND t.end_ts >= old.start_ts
          ORDER BY t.start_ts LIMIT 1)
        WHERE s.track_id = ANY($1::bigint[])
          AND EXISTS (SELECT 1 FROM tracks t, tracks old
                       WHERE old.id = s.track_id AND t.boat_id = old.boat_id AND NOT (t.id = ANY($1::bigint[]))
                         AND t.start_ts <= old.end_ts AND t.end_ts >= old.start_ts)`,
      [stale],
    )
    await handOverDescriptions(client, stale)
    await client.query('DELETE FROM tracks WHERE id = ANY($1::bigint[])', [stale])
    result.deleted = stale.length
  }

  // Records changed inside a locked track: refresh its geometry and statistics, keep its range;
  // if its data is gone (a deleted import), the track goes too.
  for (const t of tracks.filter((x) => x.locked && x.start <= to.getTime() && x.end >= from.getTime())) {
    const { rows } = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM records
        WHERE boat_id = $1 AND ts BETWEEN $2 AND $3 AND position IS NOT NULL AND NOT position_outlier
          AND NOT is_hidden(boat_id, ts)`,
      [boatId, new Date(t.start), new Date(t.end)],
    )
    if (rows[0]!.n >= 2) await writeTrack(client, boatId, t, true, t.id)
    else {
      await client.query('DELETE FROM tracks WHERE id = $1', [t.id])
      result.deleted++
    }
  }
  return result
}

/** The boat's home harbour (null: not set). Only new data is detected with it; tracks stay as they were (owner's decision). */
export async function homeOf(client: Pick<pg.PoolClient, 'query'>, boatId: string): Promise<LatLon | null> {
  const { rows } = await client.query<{ lat: number | null; lon: number | null }>(
    'SELECT ST_Y(home_position::geometry) AS lat, ST_X(home_position::geometry) AS lon FROM boats WHERE id = $1',
    [boatId],
  )
  const r = rows[0]
  return r && r.lat !== null && r.lon !== null ? { lat: r.lat, lon: r.lon } : null
}

/** The boat's "moored" mark (null: none). */
export async function mooredMarkOf(client: Pick<pg.PoolClient, 'query'>, boatId: string): Promise<MooredMark | null> {
  const { rows } = await client.query<{ lat: number | null; lon: number | null; from_ts: Date | null; set_at: Date | null }>(
    `SELECT ST_Y(moored_position::geometry) AS lat, ST_X(moored_position::geometry) AS lon, moored_from AS from_ts, moored_set_at AS set_at
       FROM boats WHERE id = $1`,
    [boatId],
  )
  const r = rows[0]
  return r && r.lat !== null && r.lon !== null && r.from_ts && r.set_at
    ? { position: { lat: r.lat, lon: r.lon }, from: r.from_ts.getTime(), setAt: r.set_at.getTime() }
    : null
}

export async function clearMooredMark(client: Pick<pg.PoolClient, 'query'>, boatId: string): Promise<void> {
  await client.query(
    'UPDATE boats SET moored_from = NULL, moored_position = NULL, moored_set_at = NULL, moored_track_id = NULL WHERE id = $1',
    [boatId],
  )
}
