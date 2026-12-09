import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import type { LatestDto, TrackDto } from '../api/queries.ts'
import { atHome } from './detect.ts'
import { haversine } from './geo.ts'
import { placeAt, type Geocoder, type Place } from './geocode.ts'
import { withTrackLock } from './lock.ts'
import { DEFAULT_TRACK_PARAMS, HOME_RADIUS } from './params.ts'
import { clearMooredMark, homeOf, rebuildTracks, writeTrack } from './rebuild.ts'
import { getBoatStatus, type BoatStatus } from './status.ts'

/**
 * Mooring mode (release 0.12): while the boat lies still, online or offline, the dashboards show
 * where it is, since when and the weather there instead of a track.
 */
export interface MooringDto {
  /** The boat's newest good fix. */
  position: { latitude: number; longitude: number; ts: string }
  /** The last track's end place when the boat lies there, else the place at the position. */
  place: Place | null
  /** Within the home harbour. */
  home: boolean
  /** When the last track ended here; null when the boat lies elsewhere (or never had a track). */
  arrivedAt: string | null
  /** The boat's newest track. */
  lastTrackId: string | null
  /** The owner or crew marked the boat moored ("Mark as moored"). */
  marked: boolean
}

/**
 * The mooring details when the newest positioned snapshot is still (status moored, or offline after
 * stopping), else null (under way, or offline without a known stop). The place comes from the
 * geocoder only on a cache miss (geocode.ts placeAt).
 */
export async function getMooring(
  pool: Pool,
  boatId: string,
  status: Pick<BoatStatus, 'moving'>,
  latest: LatestDto | null,
  track: TrackDto | null,
  geocoder?: Geocoder,
): Promise<MooringDto | null> {
  const position = latest?.position
  if (status.moving !== false || !position) return null
  const here = { lat: position.latitude, lon: position.longitude }
  const end = track && { lat: track.end.position.latitude, lon: track.end.position.longitude }
  // the last track ended where the boat lies: it arrived then
  const arrived = track && end && haversine(here, end) <= HOME_RADIUS ? track : null
  const { rows } = await pool.query<{ marked: boolean }>('SELECT moored_from IS NOT NULL AS marked FROM boats WHERE id = $1', [boatId])
  return {
    position,
    place: arrived?.end.place ?? (await placeAt(pool, geocoder, boatId, here.lat, here.lon, HOME_RADIUS)),
    home: atHome(here, await homeOf(pool, boatId)),
    arrivedAt: arrived?.end.ts ?? null,
    lastTrackId: track?.id ?? null,
    marked: rows[0]?.marked ?? false,
  }
}

/**
 * "Mark as moored" (owner and crew): for a boat that detection still has under way. The boat stopped
 * at the earliest fix from which every later one lies within HOME_RADIUS of the newest; the newest
 * track is ended there (and locked, so detection keeps that end), the fixes after it stay visible.
 * The mark (detect.ts MooredMark) keeps the boat moored there until it really leaves. 409 when the
 * boat is not under way or has no position.
 */
export async function markMoored(pool: Pool, boatId: string, now = new Date()): Promise<void> {
  const status = await getBoatStatus(pool, boatId, DEFAULT_TRACK_PARAMS, now)
  if (status.moving === null) throw new HttpError(409, 'conflict', 'The boat has reported no position')
  if (!status.moving) throw new HttpError(409, 'conflict', 'The boat is moored already')
  await withTrackLock(pool, boatId, async (client) => {
    const { rows: tracks } = await client.query<{ id: string; start_ts: Date; end_ts: Date; locked: boolean }>(
      'SELECT id::text, start_ts, end_ts, locked FROM tracks WHERE boat_id = $1 ORDER BY start_ts DESC LIMIT 1',
      [boatId],
    )
    const track = tracks[0]
    // newest first, back to the newest track's start (a stop lies after it)
    const { rows: fixes } = await client.query<{ ts: Date; lat: number; lon: number }>(
      `SELECT ts, ST_Y(position::geometry) AS lat, ST_X(position::geometry) AS lon FROM records
        WHERE boat_id = $1 AND position IS NOT NULL AND NOT position_outlier AND NOT is_hidden(boat_id, ts) AND ts >= $2
        ORDER BY ts DESC LIMIT 5000`,
      [boatId, track?.start_ts ?? new Date(0)],
    )
    const newest = fixes[0]
    if (!newest) throw new HttpError(409, 'conflict', 'The boat has reported no position')
    let from = newest
    for (const f of fixes) {
      if (haversine(f, newest) > HOME_RADIUS) break
      from = f
    }

    let cut: string | null = null
    if (track && track.start_ts < from.ts && track.end_ts >= from.ts) {
      const before = fixes.filter((f) => f.ts >= track.start_ts && f.ts <= from.ts).length
      if (before >= 2) {
        await writeTrack(client, boatId, { start: track.start_ts.getTime(), end: from.ts.getTime() }, true, track.id)
        await client.query('UPDATE tracks SET locked = true WHERE id = $1', [track.id])
        // "Under way again" gives an automatic track back to detection, never one the user edited
        if (!track.locked) cut = track.id
      }
    }
    await client.query(
      `UPDATE boats SET moored_from = $2, moored_position = ST_MakePoint($4, $3)::geography, moored_set_at = $5, moored_track_id = $6
        WHERE id = $1`,
      // every fix known now counts as still, also one stamped later than the server's clock (clock skew)
      [boatId, from.ts, newest.lat, newest.lon, new Date(Math.max(now.getTime(), newest.ts.getTime())), cut],
    )
  })
}

/**
 * "Under way again": removes the mark; the track it ended (when detection had made it) is unlocked
 * and detected again, so it continues as the data says. Nothing to do without a mark.
 */
export async function clearMoored(pool: Pool, boatId: string, now = new Date()): Promise<void> {
  await withTrackLock(pool, boatId, async (client) => {
    const { rows } = await client.query<{ track_id: string | null; start_ts: Date | null }>(
      `SELECT b.moored_track_id::text AS track_id, t.start_ts FROM boats b LEFT JOIN tracks t ON t.id = b.moored_track_id
        WHERE b.id = $1 AND b.moored_from IS NOT NULL`,
      [boatId],
    )
    const mark = rows[0]
    if (!mark) return
    await clearMooredMark(client, boatId)
    if (mark.track_id && mark.start_ts) {
      await client.query('UPDATE tracks SET locked = false WHERE id = $1', [mark.track_id])
      await rebuildTracks(client, boatId, mark.start_ts, now, DEFAULT_TRACK_PARAMS, now)
    }
  })
}
