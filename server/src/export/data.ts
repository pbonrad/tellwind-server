import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import { listTracksByIds, listTracksWithin, type BoatDto, type TrackDto } from '../api/queries.ts'
import { getTripRow, type TripRow } from '../trips/trips.ts'

export interface ExportRecord {
  /** End of the interval. */
  ts: Date
  intervalSeconds: number
  samples: number
  values: Record<string, unknown>
  /** The position is a GPS glitch. */
  positionOutlier: boolean
}

export interface ExportTrack extends TrackDto {
  records: ExportRecord[]
}

export interface ExportData {
  boat: BoatDto
  trip: TripRow | null
  tracks: ExportTrack[]
  exportedAt: Date
}

export const MAX_EXPORT_TRACKS = 500

/**
 * The selected tracks (by id, or a trip's tracks) with their visible snapshots, oldest first.
 * Hidden ranges (deleted tracks) are never exported.
 */
export async function loadExport(
  pool: Pool,
  boat: BoatDto,
  selection: { trackIds: string[] } | { tripId: string },
  now = new Date(),
): Promise<ExportData> {
  let trip: TripRow | null = null
  let tracks: TrackDto[]
  if ('tripId' in selection) {
    trip = (await getTripRow(pool, boat.id, selection.tripId)) ?? null
    if (!trip) throw new HttpError(404, 'not_found', 'Unknown trip')
    tracks = await listTracksWithin(pool, boat.id, trip.start_ts, trip.end_ts, 'simplified', now)
  } else {
    const ids = [...new Set(selection.trackIds)]
    if (ids.length === 0 || ids.length > MAX_EXPORT_TRACKS || ids.some((id) => !/^\d{1,18}$/.test(id))) {
      throw new HttpError(400, 'bad_request', `tracks: 1–${MAX_EXPORT_TRACKS} comma-separated track ids`)
    }
    tracks = await listTracksByIds(pool, boat.id, ids, now)
    if (tracks.length !== ids.length) throw new HttpError(404, 'not_found', 'Unknown track')
  }
  if (tracks.length > MAX_EXPORT_TRACKS) throw new HttpError(400, 'bad_request', `at most ${MAX_EXPORT_TRACKS} tracks per export`)

  const withRecords: ExportTrack[] = []
  for (const t of tracks) {
    const { rows } = await pool.query<{
      ts: Date
      interval_seconds: number
      samples: number
      data: Record<string, unknown>
      position_outlier: boolean
    }>(
      `SELECT ts, interval_seconds, samples, data, position_outlier FROM records
        WHERE boat_id = $1 AND ts BETWEEN $2 AND $3 AND NOT is_hidden(boat_id, ts) ORDER BY ts`,
      [boat.id, t.start.ts, t.end.ts],
    )
    withRecords.push({
      ...t,
      records: rows.map((r) => ({
        ts: r.ts,
        intervalSeconds: r.interval_seconds,
        samples: r.samples,
        values: r.data,
        positionOutlier: r.position_outlier,
      })),
    })
  }
  return { boat, trip, tracks: withRecords, exportedAt: now }
}
