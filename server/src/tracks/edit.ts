import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import type { Place } from './geocode.ts'
import { withTrackLock } from './lock.ts'
import { writeTrack } from './rebuild.ts'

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
 * the last end. Keeps the first track's id and start place and the last one's end place; the result
 * is locked so automatic detection keeps it. Returns the merged track's id.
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
    }>(
      `SELECT id::text, start_ts, end_ts, ended, end_place, end_place_key, end_place_edited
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
      `UPDATE tracks SET locked = true, end_place = $2, end_place_key = $3, end_place_edited = $4 WHERE id = $1`,
      [first.id, last.end_place === null ? null : JSON.stringify(last.end_place), last.end_place_key, last.end_place_edited],
    )
    await writeTrack(client, boatId, { start: first.start_ts.getTime(), end: last.end_ts.getTime() }, last.ended, first.id)
    return first.id
  })
}

export interface PlaceUpdate {
  /** A place sets the name (kept from now on); null returns to automatic reverse geocoding. */
  startPlace?: Place | null
  endPlace?: Place | null
}

/** Sets or resets the start/end place names. Returns false if the boat has no such track. */
export async function updatePlaces(pool: Pool, boatId: string, trackId: string, update: PlaceUpdate): Promise<boolean> {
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
  if (!sets.length) throw new HttpError(400, 'bad_request', 'startPlace and/or endPlace required')
  const { rowCount } = await pool.query(
    `UPDATE tracks SET ${sets.join(', ')}, updated_at = now() WHERE boat_id = $1 AND id = $2`,
    params,
  )
  return (rowCount ?? 0) > 0
}
