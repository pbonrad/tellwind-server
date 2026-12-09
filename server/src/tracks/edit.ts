import type pg from 'pg'
import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import type { Place } from './geocode.ts'
import { withTrackLock } from './lock.ts'
import { DEFAULT_TRACK_PARAMS } from './params.ts'
import { joinDescriptions, writeTrack } from './rebuild.ts'

const ID = /^\d{1,18}$/

/**
 * Deletes a track and hides its time range: its records (and weather) disappear from every view
 * and from track detection, also when late data arrives inside the range. Returns false if the
 * boat has no such track.
 */
export async function deleteTrack(pool: Pool, boatId: string, trackId: string): Promise<boolean> {
  if (!ID.test(trackId)) return false
  return withTrackLock(pool, boatId, async (client) => {
    const { rows } = await client.query<{ start_ts: Date; end_ts: Date }>(
      'DELETE FROM tracks WHERE boat_id = $1 AND id = $2 RETURNING start_ts, end_ts',
      [boatId, trackId],
    )
    const t = rows[0]
    if (!t) return false
    await client.query(
      "INSERT INTO hidden_ranges (boat_id, start_ts, end_ts, reason) VALUES ($1, $2, $3, 'track deleted')",
      [boatId, t.start_ts, t.end_ts],
    )
    return true
  })
}

/**
 * Merges consecutive tracks (e.g. split by a wait at a lock) into one spanning the first start to
 * the last end. Keeps the first track's id and start place and the last one's end place, joins the
 * descriptions; the result is locked so automatic detection keeps it. Returns the merged track's id.
 */
export async function mergeTracks(pool: Pool, boatId: string, trackIds: string[]): Promise<string> {
  const ids = [...new Set(trackIds)]
  if (ids.length < 2) throw new HttpError(400, 'bad_request', 'trackIds: at least two different tracks')
  if (ids.some((id) => !ID.test(id))) throw new HttpError(404, 'not_found', 'Unknown track')

  return withTrackLock(pool, boatId, async (client) => {
    const { rows: tracks } = await client.query<{
      id: string
      start_ts: Date
      end_ts: Date
      ended: boolean
      end_place: Place | null
      end_place_key: string | null
      end_place_edited: boolean
      description: string
    }>(
      `SELECT id::text, start_ts, end_ts, ended, end_place, end_place_key, end_place_edited, description
         FROM tracks WHERE boat_id = $1 AND id = ANY($2::bigint[]) ORDER BY start_ts`,
      [boatId, ids],
    )
    if (tracks.length !== ids.length) throw new HttpError(404, 'not_found', 'Unknown track')
    const first = tracks[0]!
    const last = tracks[tracks.length - 1]!

    const { rows: between } = await client.query<{ id: string }>(
      `SELECT id::text FROM tracks
        WHERE boat_id = $1 AND NOT (id = ANY($2::bigint[])) AND start_ts <= $4 AND end_ts >= $3
        ORDER BY start_ts`,
      [boatId, ids, first.start_ts, last.end_ts],
    )
    if (between.length) {
      throw new HttpError(409, 'conflict', `Tracks must be consecutive; track ${between[0]!.id} lies between them`)
    }

    // share links of the merged-away tracks now point at the merged track
    await client.query('UPDATE share_links SET track_id = $3 WHERE boat_id = $1 AND track_id = ANY($2::bigint[])', [boatId, ids, first.id])
    await client.query('DELETE FROM tracks WHERE boat_id = $1 AND id = ANY($2::bigint[]) AND id <> $3', [boatId, ids, first.id])
    await client.query(
      `UPDATE tracks SET locked = true, end_place = $2, end_place_key = $3, end_place_edited = $4, description = $5 WHERE id = $1`,
      [
        first.id,
        last.end_place === null ? null : JSON.stringify(last.end_place),
        last.end_place_key,
        last.end_place_edited,
        joinDescriptions(tracks.map((t) => t.description)),
      ],
    )
    await writeTrack(client, boatId, { start: first.start_ts.getTime(), end: last.end_ts.getTime() }, last.ended, first.id)
    return first.id
  })
}

export interface TrackUpdate {
  /** A place sets the name (kept from now on); null returns to automatic reverse geocoding. */
  startPlace?: Place | null
  endPlace?: Place | null
  /** The description; trimmed, empty removes it. */
  description?: string
}

/** Sets or resets the start/end place names and/or the description. Returns false if the boat has no such track. */
export async function updateTrack(pool: Pool, boatId: string, trackId: string, update: TrackUpdate): Promise<boolean> {
  if (!ID.test(trackId)) return false
  const sets: string[] = []
  const params: unknown[] = [boatId, trackId]
  for (const side of ['start', 'end'] as const) {
    const value = update[`${side}Place`]
    if (value === undefined) continue
    if (value === null) {
      sets.push(`${side}_place = NULL, ${side}_place_key = NULL, ${side}_place_edited = false`)
    } else {
      params.push(JSON.stringify(value))
      sets.push(`${side}_place = $${params.length}, ${side}_place_edited = true`)
    }
  }
  if (update.description !== undefined) {
    params.push(update.description.trim())
    sets.push(`description = $${params.length}`)
  }
  if (!sets.length) throw new HttpError(400, 'bad_request', 'startPlace, endPlace and/or description required')
  const { rowCount } = await pool.query(
    `UPDATE tracks SET ${sets.join(', ')}, updated_at = now() WHERE boat_id = $1 AND id = $2`,
    params,
  )
  return (rowCount ?? 0) > 0
}

interface EditedTrack {
  start_ts: Date
  end_ts: Date
  ended: boolean
  end_place: Place | null
  end_place_key: string | null
  end_place_edited: boolean
}

/**
 * The track to trim or split, locked for the edit. Only finished tracks (owner's decision): one
 * still under way (`ended` false and extended within the last 30 min, as the read API counts it)
 * → 409.
 */
async function finishedTrack(client: pg.PoolClient, boatId: string, trackId: string): Promise<EditedTrack> {
  if (!ID.test(trackId)) throw new HttpError(404, 'not_found', 'Unknown track')
  const { rows } = await client.query<EditedTrack>(
    `SELECT start_ts, end_ts, (ended OR end_ts < $3) AS ended, end_place, end_place_key, end_place_edited
       FROM tracks WHERE boat_id = $1 AND id = $2 FOR UPDATE`,
    [boatId, trackId, new Date(Date.now() - DEFAULT_TRACK_PARAMS.maxGap)],
  )
  const t = rows[0]
  if (!t) throw new HttpError(404, 'not_found', 'Unknown track')
  if (!t.ended) throw new HttpError(409, 'conflict', 'The track is still under way; trim or split it once it has ended')
  return t
}

/** Visible positions of the boat in [from, to], oldest first (what a track is drawn from). */
async function fixTimes(client: pg.PoolClient, boatId: string, from: Date, to: Date): Promise<number[]> {
  const { rows } = await client.query<{ ts: Date }>(
    `SELECT ts FROM records WHERE boat_id = $1 AND ts BETWEEN $2 AND $3 AND position IS NOT NULL
        AND NOT position_outlier AND NOT is_hidden(boat_id, ts) ORDER BY ts`,
    [boatId, from, to],
  )
  return rows.map((r) => r.ts.getTime())
}

const MS = 1

/**
 * Moves a track's start and/or end inwards (e.g. a phone left tracking on ashore): the parts cut
 * off are hidden like a deleted track (hidden ranges: gone from every view, records kept), the
 * track keeps its id and links and is locked, so detection leaves its new range alone. Finished
 * tracks only (409). Times outside the track or start ≥ end → 400.
 */
export async function trimTrack(pool: Pool, boatId: string, trackId: string, cut: { start?: Date; end?: Date }): Promise<void> {
  await withTrackLock(pool, boatId, async (client) => {
    const t = await finishedTrack(client, boatId, trackId)
    const start = cut.start ?? t.start_ts
    const end = cut.end ?? t.end_ts
    if (start < t.start_ts || end > t.end_ts || start >= end) {
      throw new HttpError(400, 'bad_request', 'start and end must lie within the track, start before end')
    }
    if ((await fixTimes(client, boatId, start, end)).length < 2) {
      throw new HttpError(400, 'bad_request', 'the trimmed track needs at least two positions')
    }
    const hide = (from: Date, to: Date) =>
      client.query("INSERT INTO hidden_ranges (boat_id, start_ts, end_ts, reason) VALUES ($1, $2, $3, 'track trimmed')", [boatId, from, to])
    if (start > t.start_ts) await hide(t.start_ts, new Date(start.getTime() - MS))
    if (end < t.end_ts) await hide(new Date(end.getTime() + MS), t.end_ts)
    await client.query('UPDATE tracks SET locked = true WHERE id = $1', [trackId])
    await writeTrack(client, boatId, { start: start.getTime(), end: end.getTime() }, true, trackId)
  })
}

/**
 * Splits a track in two at a moment inside it: the first part ends with the last position at or
 * before `at` and keeps the id (so its links), the second starts with the next position and keeps
 * the end place. Both are locked and keep the description. Each part needs two positions, else 400.
 * Returns both ids.
 */
export async function splitTrack(pool: Pool, boatId: string, trackId: string, at: Date): Promise<[string, string]> {
  return withTrackLock(pool, boatId, async (client) => {
    const t = await finishedTrack(client, boatId, trackId)
    const fixes = await fixTimes(client, boatId, t.start_ts, t.end_ts)
    const before = fixes.filter((ms) => ms <= at.getTime())
    const after = fixes.filter((ms) => ms > at.getTime())
    if (before.length < 2 || after.length < 2) {
      throw new HttpError(400, 'bad_request', 'both parts need at least two positions')
    }
    const firstEnd = before[before.length - 1]!
    const secondStart = after[0]!
    // the first part ends somewhere new: its end place is looked up again, even a hand-edited one
    await client.query(
      'UPDATE tracks SET locked = true, end_place = NULL, end_place_key = NULL, end_place_edited = false WHERE id = $1',
      [trackId],
    )
    await writeTrack(client, boatId, { start: t.start_ts.getTime(), end: firstEnd }, true, trackId)
    await writeTrack(client, boatId, { start: secondStart, end: t.end_ts.getTime() }, true)
    const { rows } = await client.query<{ id: string }>(
      `UPDATE tracks SET locked = true, end_place = $3, end_place_key = $4, end_place_edited = $5,
              description = (SELECT description FROM tracks WHERE id = $6)
        WHERE boat_id = $1 AND start_ts = $2 RETURNING id::text`,
      [boatId, new Date(secondStart), t.end_place === null ? null : JSON.stringify(t.end_place), t.end_place_key, t.end_place_edited, trackId],
    )
    return [trackId, rows[0]!.id]
  })
}
